"""4M-context management, token/cost estimation, folder ingestion, and Needle generator."""

from __future__ import annotations

import base64
import json
import mimetypes
import random
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

MAX_CONTEXT_TOKENS = 4_000_000
PRICE_INPUT_PER_M = 0.10
PRICE_CACHED_PER_M = 0.01
PRICE_OUTPUT_PER_M = 0.50

SYSTEM_PRESETS: dict[str, str] = {
    "標準 (空)": "",
    "コード解析": (
        "あなたはシニアソフトウェアエンジニアです。提供されたコードベースやログを正確に読み取り、"
        "ファイルパスや具体的な根拠を示しながら日本語でわかりやすく回答してください。"
    ),
    "長文調査": (
        "あなたは精密なリサーチアナリストです。提供された長文ドキュメントの内容のみに基づいて事実を整理し、"
        "推測と本文記載事項を明確に分けて回答してください。"
    ),
    "簡潔回答": "結論から簡潔に答えてください。箇条書きを活用し、余計な前置きは省いてください。",
}

IGNORED_DIRS: frozenset[str] = frozenset(
    {
        ".git",
        ".venv",
        "venv",
        "node_modules",
        "__pycache__",
        ".pytest_cache",
        ".mypy_cache",
        ".ruff_cache",
        "dist",
        "build",
        "out",
        "target",
        ".next",
        ".nuxt",
        ".idea",
        ".vscode",
        "coverage",
    }
)

TEXT_EXTENSIONS: frozenset[str] = frozenset(
    {
        ".txt", ".md", ".mdx", ".json", ".jsonl", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf",
        ".csv", ".tsv", ".xml", ".html", ".htm", ".css", ".scss", ".sass", ".less", ".svg",
        ".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".mts", ".cts",
        ".py", ".pyi", ".rb", ".php", ".java", ".kt", ".kts", ".scala", ".go", ".rs",
        ".c", ".h", ".cpp", ".hpp", ".cc", ".cs", ".swift",
        ".sh", ".bash", ".zsh", ".ps1", ".bat", ".cmd", ".sql", ".graphql", ".gql", ".proto",
        ".gitignore", ".gitattributes", ".editorconfig", ".r", ".lua", ".dart", ".zig",
        ".ex", ".exs", ".erl", ".clj", ".hs", ".ml", ".tex", ".log",
    }
)

IMAGE_EXTENSIONS: frozenset[str] = frozenset({".png", ".jpg", ".jpeg", ".webp"})
DOC_UPLOAD_EXTENSIONS: frozenset[str] = frozenset({".pdf", ".doc", ".docx"})


@dataclass(slots=True)
class ContextItem:
    id: str
    name: str
    kind: Literal["text", "image", "file_id", "file_data"]
    bytes: int = 0
    est_tokens: int = 0
    text: str | None = None
    data_url: str | None = None
    file_id: str | None = None
    mime_type: str | None = None


@dataclass(slots=True)
class TurnRecord:
    role: Literal["user", "assistant"]
    content: str
    model: str | None = None
    reasoning: str = ""
    encrypted_reasoning: bool = False
    metrics: dict[str, Any] = field(default_factory=dict)


def new_id() -> str:
    return uuid.uuid4().hex[:10]


def estimate_tokens(text: str | None) -> int:
    """Fast heuristic token estimator for mixed ASCII/Japanese text."""
    if not text:
        return 0
    length = len(text)
    if length > 40_000:
        sample = 20_000
        step = max(1, length // sample)
        sampled = text[::step]
        non_ascii = sum(1 for ch in sampled if ord(ch) > 127)
        ratio = non_ascii / max(1, len(sampled))
        non_ascii_chars = length * ratio
        ascii_chars = length - non_ascii_chars
        return int(-(-ascii_chars // 4) + -(-non_ascii_chars // 1.35))
    ascii_chars = sum(1 for ch in text if ord(ch) <= 127)
    non_ascii_chars = length - ascii_chars
    return int(-(-ascii_chars // 4) + -(-non_ascii_chars // 1.35))


def format_tokens(n: int) -> str:
    if n >= 1_000_000:
        return f"{n / 1_000_000:.2f}M"
    if n >= 10_000:
        return f"{n / 1_000:.1f}K"
    return f"{n:,}"


def format_bytes(b: int) -> str:
    if b >= 1024 * 1024:
        return f"{b / (1024 * 1024):.2f} MB"
    if b >= 1024:
        return f"{b / 1024:.1f} KB"
    return f"{b} B"


def compute_cost_usd(
    prompt_tokens: int = 0,
    cached_tokens: int = 0,
    completion_tokens: int = 0,
) -> float:
    uncached = max(0, prompt_tokens - cached_tokens)
    return (
        (uncached / 1_000_000) * PRICE_INPUT_PER_M
        + (cached_tokens / 1_000_000) * PRICE_CACHED_PER_M
        + (completion_tokens / 1_000_000) * PRICE_OUTPUT_PER_M
    )


def estimate_total_tokens(
    system_prompt: str,
    context_items: list[ContextItem],
    turns: list[TurnRecord],
    draft_prompt: str = "",
) -> int:
    total = estimate_tokens(system_prompt)
    total += sum(item.est_tokens for item in context_items)
    total += sum(estimate_tokens(t.content) for t in turns)
    total += estimate_tokens(draft_prompt)
    return total


def is_likely_text(path: Path, sample: bytes) -> bool:
    name_low = path.name.lower()
    if name_low in {"dockerfile", "makefile", "readme", "license"}:
        return True
    if path.suffix.lower() in TEXT_EXTENSIONS:
        return True
    return b"\x00" not in sample[:4096]


def scan_local_folder(
    dir_path: str,
    *,
    max_files: int = 300,
    max_total_mb: float = 15.0,
    max_file_mb: float = 2.0,
) -> tuple[ContextItem, int]:
    """Recursively scan a local file or directory into a single text ContextItem."""
    root = Path(dir_path).expanduser().resolve()
    if not root.exists():
        raise FileNotFoundError(f"パスが見つかりません: {root}")

    max_files = max(1, min(int(max_files), 2000))
    max_total_bytes = int(max(1.0, min(float(max_total_mb), 40.0)) * 1024 * 1024)
    max_file_bytes = int(max(0.1, min(float(max_file_mb), 10.0)) * 1024 * 1024)

    collected: list[tuple[str, str]] = []
    total_bytes = 0
    skipped = 0

    def try_add(file_path: Path, rel_label: str) -> None:
        nonlocal total_bytes, skipped
        if len(collected) >= max_files or total_bytes >= max_total_bytes:
            skipped += 1
            return
        name = file_path.name
        if name == ".env" or name.startswith(".env.local") or name.endswith((".key", ".pem")):
            skipped += 1
            return
        try:
            size = file_path.stat().st_size
            if size == 0 or size > max_file_bytes or total_bytes + size > max_total_bytes:
                skipped += 1
                return
            raw = file_path.read_bytes()
        except OSError:
            skipped += 1
            return
        if not is_likely_text(file_path, raw):
            skipped += 1
            return
        text = raw.decode("utf-8", errors="replace")
        total_bytes += len(raw)
        collected.append((rel_label, text))

    if root.is_file():
        try_add(root, root.name)
    else:
        stack = [root]
        while stack and len(collected) < max_files and total_bytes < max_total_bytes:
            current = stack.pop()
            try:
                entries = sorted(current.iterdir(), key=lambda p: p.name.lower())
            except OSError:
                continue
            subdirs: list[Path] = []
            for entry in entries:
                if entry.is_dir():
                    if entry.name not in IGNORED_DIRS:
                        subdirs.append(entry)
                elif entry.is_file():
                    rel = entry.relative_to(root).as_posix()
                    try_add(entry, rel)
            stack.extend(reversed(subdirs))

    if not collected:
        raise ValueError("読み込めるテキストファイルが見つかりませんでした。")

    combined = "\n\n".join(f"--- {rel} ---\n{content}" for rel, content in collected)
    label = f"📁 {root.name} ({len(collected)} files)"
    item = ContextItem(
        id=new_id(),
        name=label,
        kind="text",
        text=combined,
        bytes=total_bytes,
        est_tokens=estimate_tokens(combined),
    )
    return item, skipped


def file_to_data_url(file_path: Path) -> tuple[str, str]:
    mime, _ = mimetypes.guess_type(file_path.name)
    mime = mime or "application/octet-stream"
    b64 = base64.b64encode(file_path.read_bytes()).decode("ascii")
    return f"data:{mime};base64,{b64}", mime


def random_needle_secret() -> str:
    words = ["COBALT", "SOLARIS", "LANTERN", "ORBITAL", "VERDANT", "QUARTZ", "POLARIS", "ZENITH"]
    code = f"{random.choice(words)}-{random.randint(100000, 999999)}"
    return f"Project Aurora の非常用解除コードは「{code}」（担当: 佐藤美咲、承認日: 2026-11-18）である。"


def generate_needle_item(target_tokens: int, depth_pct: int, secret_text: str) -> tuple[ContextItem, str]:
    """Generate a large synthetic haystack with an embedded secret needle."""
    target_chars = max(4_000, int(target_tokens * 4))
    paragraphs = [
        "System telemetry report: distributed sparse-attention cluster node completed routine checkpoint verification with nominal memory bandwidth and balanced shard utilization across all racks.",
        "Architecture review notes: ingestion pipelines normalize incoming document streams into deterministic UTF-8 segments while preserving structural headings, timestamps, and immutable audit hashes.",
        "Operations digest: scheduled cache compaction finished within the allotted maintenance window; latency percentiles remained stable across regional gateways with zero packet loss recorded.",
        "Engineering log: benchmark harness evaluated throughput across sequential and interleaved batch workloads, confirming predictable linear scaling under extended context window saturation.",
        "Compliance memo: archival snapshots are retained in redundant cold storage zones and validated periodically using checksum manifests and automated integrity probes.",
    ]

    insert_at = int(target_chars * max(1, min(99, depth_pct)) / 100)
    blocks: list[str] = []
    char_count = 0
    entry_id = 1000
    inserted = False

    while char_count < target_chars:
        if not inserted and char_count >= insert_at:
            needle = f"\n[ENTRY #{entry_id} | PRIORITY NOTE]\n{secret_text}\n"
            entry_id += 1
            blocks.append(needle)
            char_count += len(needle)
            inserted = True
            continue
        p = paragraphs[entry_id % len(paragraphs)]
        line = (
            f"[ENTRY #{entry_id} | 2026-11-{(entry_id % 28) + 1:02d}"
            f"T{entry_id % 24:02d}:15:00Z] {p}\n"
        )
        entry_id += 1
        blocks.append(line)
        char_count += len(line)

    if not inserted:
        blocks.append(f"\n[ENTRY #{entry_id} | PRIORITY NOTE]\n{secret_text}\n")

    text = "".join(blocks)
    est = estimate_tokens(text)
    item = ContextItem(
        id=new_id(),
        name=f"⚡ Needle {format_tokens(target_tokens)} @ {depth_pct}%",
        kind="text",
        text=text,
        bytes=len(text.encode("utf-8")),
        est_tokens=est,
    )
    suggested_prompt = (
        "添付された大量のログ（ENTRY一覧）の中から、Project Aurora の非常用解除コード・担当者・承認日、"
        "およびその記載があった ENTRY 番号を探して答えてください。"
    )
    return item, suggested_prompt


def build_context_parts(context_items: list[ContextItem]) -> list[dict[str, Any]]:
    parts: list[dict[str, Any]] = []
    text_blocks: list[str] = []

    for item in context_items:
        if item.kind == "text" and item.text is not None:
            text_blocks.append(
                f"===== FILE: {item.name} =====\n{item.text}\n===== END FILE: {item.name} ====="
            )
        elif item.kind == "image" and item.data_url:
            parts.append({"type": "image_url", "image_url": {"url": item.data_url}})
        elif item.kind == "file_id" and item.file_id:
            parts.append({"type": "file", "file": {"file_id": item.file_id}})
        elif item.kind == "file_data" and item.data_url:
            parts.append(
                {
                    "type": "file",
                    "file": {"filename": item.name, "file_data": item.data_url},
                }
            )

    if text_blocks:
        parts.insert(
            0,
            {
                "type": "text",
                "text": "<attached_context>\n" + "\n\n".join(text_blocks) + "\n</attached_context>",
            },
        )
    return parts


def build_chat_payload(
    *,
    model: str,
    reasoning_effort: str,
    system_prompt: str,
    context_items: list[ContextItem],
    turns: list[TurnRecord],
    max_tokens: int | None = None,
) -> dict[str, Any]:
    """Build OpenAI-compatible payload placing contextItems in the first user turn for prompt caching."""
    messages: list[dict[str, Any]] = []
    if system_prompt.strip():
        messages.append({"role": "system", "content": system_prompt.strip()})

    context_attached = False
    for turn in turns:
        if turn.role == "user" and not context_attached and context_items:
            context_attached = True
            parts = build_context_parts(context_items)
            parts.append({"type": "text", "text": turn.content})
            messages.append({"role": "user", "content": parts})
        else:
            messages.append({"role": turn.role, "content": turn.content})

    payload: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "reasoning_effort": reasoning_effort,
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    if max_tokens is not None and max_tokens > 0:
        payload["max_tokens"] = int(max_tokens)
    return payload


def format_inspector_views(payload: dict[str, Any] | None, base_url: str) -> tuple[str, str]:
    """Return (curl_text, json_text) with huge fields safely truncated."""
    if not payload:
        placeholder = "まだリクエストは送信されていません。メッセージを1回送ると表示されます。"
        return placeholder, placeholder

    trimmed = json.loads(json.dumps(payload))
    for msg in trimmed.get("messages", []):
        content = msg.get("content")
        if isinstance(content, str) and len(content) > 2000:
            msg["content"] = f"{content[:1200]}\n... [truncated {len(content) - 1200} chars] ..."
        elif isinstance(content, list):
            for part in content:
                if part.get("type") == "text" and len(part.get("text", "")) > 2000:
                    t = part["text"]
                    part["text"] = f"{t[:1200]}\n... [truncated {len(t) - 1200} chars] ..."
                if part.get("type") == "image_url":
                    url = part.get("image_url", {}).get("url", "")
                    if len(url) > 120:
                        part["image_url"]["url"] = f"{url[:80]}... [base64 omitted]"
                if part.get("type") == "file":
                    fd = part.get("file", {}).get("file_data", "")
                    if len(fd) > 120:
                        part["file"]["file_data"] = f"{fd[:80]}... [base64 omitted]"

    pretty_json = json.dumps(trimmed, ensure_ascii=False, indent=2)
    escaped = pretty_json.replace("'", "'\\''")
    curl_cmd = (
        f"curl -X POST {base_url.rstrip('/')}/chat/completions \\\n"
        f'  -H "Authorization: Bearer $SUBQ_API_KEY" \\\n'
        f'  -H "Content-Type: application/json" \\\n'
        f"  -d '{escaped}'"
    )
    return curl_cmd, pretty_json


def export_turns_markdown(turns: list[TurnRecord]) -> str:
    if not turns:
        return ""
    sections: list[str] = []
    for t in turns:
        heading = "User" if t.role == "user" else (t.model or "Assistant")
        sections.append(f"## {heading}\n\n{t.content}\n")
    return "\n---\n\n".join(sections)
