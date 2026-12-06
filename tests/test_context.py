from pathlib import Path

from subq_playground.app import create_demo
from subq_playground.client import SubQClient
from subq_playground.context import (
    ContextItem,
    TurnRecord,
    build_chat_payload,
    compute_cost_usd,
    estimate_tokens,
    export_turns_markdown,
    format_inspector_views,
    generate_needle_item,
    scan_local_folder,
)


def test_estimate_tokens_ascii_and_japanese():
    assert estimate_tokens("") == 0
    assert estimate_tokens("hello world!") > 0
    # Japanese text should have higher token density per char than ASCII
    jp = estimate_tokens("日本語のテスト文字列です")
    en = estimate_tokens("abcdefghijkl")
    assert jp > en


def test_compute_cost_usd():
    cost = compute_cost_usd(prompt_tokens=1_000_000, cached_tokens=500_000, completion_tokens=100_000)
    # 0.5M uncached ($0.05) + 0.5M cached ($0.005) + 0.1M output ($0.05) = $0.105
    assert abs(cost - 0.105) < 1e-9


def test_scan_local_folder_excludes_env_and_binary(tmp_path: Path):
    (tmp_path / "main.py").write_text("print('ok')\n", encoding="utf-8")
    (tmp_path / ".env").write_text("SUBQ_API_KEY=secret_value\n", encoding="utf-8")
    (tmp_path / "bin.dat").write_bytes(b"\x00\x01\x02\x03")
    git_dir = tmp_path / ".git"
    git_dir.mkdir()
    (git_dir / "config").write_text("[core]\n", encoding="utf-8")

    item, skipped = scan_local_folder(str(tmp_path))
    assert item.kind == "text"
    assert item.text is not None
    assert "print('ok')" in item.text
    assert "secret_value" not in item.text
    assert "[core]" not in item.text
    assert skipped >= 2


def test_generate_needle_item_embeds_secret():
    secret = "Project Aurora SECRET-999999"
    item, suggested = generate_needle_item(target_tokens=5000, depth_pct=50, secret_text=secret)
    assert item.text is not None
    assert secret in item.text
    assert item.est_tokens > 3000
    assert "Project Aurora" in suggested


def test_build_chat_payload_places_context_on_first_user_turn():
    items = [
        ContextItem(id="1", name="a.py", kind="text", text="x = 1", bytes=5, est_tokens=2),
        ContextItem(id="2", name="img.png", kind="image", data_url="data:image/png;base64,AAAA", bytes=4, est_tokens=1200),
        ContextItem(id="3", name="doc.pdf", kind="file_id", file_id="file_123", bytes=100, est_tokens=25),
    ]
    turns = [
        TurnRecord(role="user", content="first question"),
        TurnRecord(role="assistant", content="first answer"),
        TurnRecord(role="user", content="follow-up"),
    ]
    payload = build_chat_payload(
        model="subq-savant-latest",
        reasoning_effort="high",
        system_prompt="Be concise.",
        context_items=items,
        turns=turns,
        max_tokens=4096,
    )
    assert payload["model"] == "subq-savant-latest"
    assert payload["reasoning_effort"] == "high"
    assert payload["max_tokens"] == 4096
    msgs = payload["messages"]
    assert msgs[0] == {"role": "system", "content": "Be concise."}
    assert isinstance(msgs[1]["content"], list)
    types = [p["type"] for p in msgs[1]["content"]]
    assert types == ["text", "image_url", "file", "text"]
    assert msgs[3] == {"role": "user", "content": "follow-up"}


def test_inspector_masks_key_and_truncates():
    huge_payload = {
        "model": "subq-savant-latest",
        "messages": [{"role": "user", "content": "A" * 5000}],
    }
    curl_txt, json_txt = format_inspector_views(huge_payload, "https://api.subq.ai/v1")
    assert "$SUBQ_API_KEY" in curl_txt
    assert "truncated" in json_txt


def test_export_turns_markdown():
    md = export_turns_markdown(
        [
            TurnRecord(role="user", content="hi"),
            TurnRecord(role="assistant", content="hello", model="subq-savant-latest"),
        ]
    )
    assert "## User" in md
    assert "## subq-savant-latest" in md


def test_create_demo_builds_without_network():
    client = SubQClient(api_key="", base_url="https://api.subq.ai/v1")
    demo = create_demo(client=client)
    assert demo is not None
