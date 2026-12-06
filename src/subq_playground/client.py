"""SubQ API client (OpenAI-compatible streaming chat, models, and Files API)."""

from __future__ import annotations

import json
import os
import time
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
from dotenv import load_dotenv

DEFAULT_BASE_URL = "https://api.subq.ai/v1"
DEFAULT_MODEL = "subq-savant-latest"


@dataclass(slots=True)
class StreamEvent:
    kind: str  # "reasoning_tick" | "reasoning_text" | "encrypted_reasoning" | "content" | "usage" | "error"
    text: str = ""
    usage: dict[str, Any] | None = None


class SubQClient:
    """Thin, transparent HTTP client for SubQ Savant (4M context) API."""

    def __init__(self, api_key: str | None = None, base_url: str | None = None) -> None:
        load_dotenv(override=False)
        self.api_key = (api_key if api_key is not None else os.getenv("SUBQ_API_KEY", "")).strip()
        self.base_url = (base_url or os.getenv("SUBQ_BASE_URL", DEFAULT_BASE_URL)).rstrip("/")

    @property
    def has_api_key(self) -> bool:
        return bool(self.api_key)

    def _headers(self) -> dict[str, str]:
        if not self.api_key:
            raise RuntimeError("SUBQ_API_KEY が .env に設定されていません。")
        return {"Authorization": f"Bearer {self.api_key}"}

    def list_models(self) -> list[str]:
        """Fetch available model IDs, prioritizing subq-savant-latest first."""
        fallback = [DEFAULT_MODEL, "subq-savant-1.4"]
        if not self.has_api_key:
            return fallback
        try:
            with httpx.Client(timeout=15.0) as client:
                res = client.get(f"{self.base_url}/models", headers=self._headers())
                res.raise_for_status()
                data = res.json().get("data", [])
                ids = [m["id"] for m in data if isinstance(m, dict) and "id" in m]
                if not ids:
                    return fallback

                def rank(model_id: str) -> tuple[int, str]:
                    if model_id == DEFAULT_MODEL:
                        return (0, model_id)
                    if "savant" in model_id:
                        return (1, model_id)
                    return (2, model_id)

                ids.sort(key=rank)
                return ids
        except Exception:
            return fallback

    def stream_chat(self, payload: dict[str, Any]) -> Iterator[StreamEvent]:
        """Stream SSE chunks from /v1/chat/completions."""
        req_payload = dict(payload)
        req_payload["stream"] = True
        req_payload["stream_options"] = {"include_usage": True}
        # SubQ Savant requires temperature omitted or fixed at 1
        if "temperature" in req_payload and req_payload["temperature"] != 1:
            req_payload.pop("temperature")

        timeout = httpx.Timeout(connect=30.0, read=600.0, write=120.0, pool=30.0)
        with httpx.Client(timeout=timeout) as client:
            with client.stream(
                "POST",
                f"{self.base_url}/chat/completions",
                headers={**self._headers(), "Content-Type": "application/json"},
                json=req_payload,
            ) as res:
                if res.status_code >= 400:
                    body = res.read().decode("utf-8", errors="replace")
                    try:
                        parsed = json.loads(body)
                        msg = parsed.get("error", {}).get("message") or parsed.get("error") or body
                    except Exception:
                        msg = body
                    yield StreamEvent(kind="error", text=f"HTTP {res.status_code}: {msg}")
                    return

                for raw_line in res.iter_lines():
                    line = raw_line.strip()
                    if not line.startswith("data:"):
                        continue
                    data_str = line[5:].strip()
                    if not data_str or data_str == "[DONE]":
                        continue
                    try:
                        chunk = json.loads(data_str)
                    except json.JSONDecodeError:
                        continue

                    if "error" in chunk:
                        err = chunk["error"]
                        msg = err.get("message", str(err)) if isinstance(err, dict) else str(err)
                        yield StreamEvent(kind="error", text=msg)
                        return

                    if chunk.get("usage"):
                        yield StreamEvent(kind="usage", usage=chunk["usage"])

                    choices = chunk.get("choices") or []
                    if not choices:
                        continue
                    delta = choices[0].get("delta") or {}

                    reasoning = delta.get("reasoning")
                    if isinstance(reasoning, str) and reasoning:
                        if reasoning.startswith("rt1.0."):
                            yield StreamEvent(kind="encrypted_reasoning")
                        else:
                            yield StreamEvent(kind="reasoning_text", text=reasoning)
                    elif "reasoning" in delta and reasoning is None:
                        yield StreamEvent(kind="reasoning_tick")

                    r_content = delta.get("reasoning_content")
                    if isinstance(r_content, str) and r_content:
                        yield StreamEvent(kind="reasoning_text", text=r_content)

                    content = delta.get("content")
                    if isinstance(content, str) and content:
                        yield StreamEvent(kind="content", text=content)

    def list_files(self) -> list[dict[str, Any]]:
        if not self.has_api_key:
            return []
        with httpx.Client(timeout=20.0) as client:
            res = client.get(f"{self.base_url}/files", headers=self._headers())
            res.raise_for_status()
            data = res.json().get("data", [])
            return data if isinstance(data, list) else []

    def upload_file(self, file_path: Path, mime_type: str = "application/octet-stream") -> dict[str, Any]:
        """Upload a document to /v1/files with purpose='assistants' and poll until processed."""
        with httpx.Client(timeout=120.0) as client:
            with file_path.open("rb") as fp:
                res = client.post(
                    f"{self.base_url}/files",
                    headers=self._headers(),
                    data={"purpose": "assistants"},
                    files={"file": (file_path.name, fp, mime_type)},
                )
            res.raise_for_status()
            file_obj: dict[str, Any] = res.json()

            file_id = file_obj.get("id")
            if file_id and file_obj.get("status") not in {"processed", "error", None}:
                for _ in range(20):
                    time.sleep(0.5)
                    check = client.get(f"{self.base_url}/files/{file_id}", headers=self._headers())
                    if check.status_code == 200:
                        file_obj = check.json()
                        if file_obj.get("status") in {"processed", "error"}:
                            break
                    else:
                        break
            return file_obj

    def delete_file(self, file_id: str) -> None:
        with httpx.Client(timeout=20.0) as client:
            res = client.delete(f"{self.base_url}/files/{file_id}", headers=self._headers())
            res.raise_for_status()
