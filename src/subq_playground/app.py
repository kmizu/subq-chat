"""Gradio 6 UI for SubQ Savant 4M Playground."""

from __future__ import annotations

import os
import tempfile
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import gradio as gr
from gradio import ChatMessage

from subq_playground.client import DEFAULT_MODEL, SubQClient
from subq_playground.context import (
    DOC_UPLOAD_EXTENSIONS,
    IMAGE_EXTENSIONS,
    MAX_CONTEXT_TOKENS,
    PRICE_INPUT_PER_M,
    SYSTEM_PRESETS,
    ContextItem,
    TurnRecord,
    build_chat_payload,
    compute_cost_usd,
    estimate_tokens,
    estimate_total_tokens,
    export_turns_markdown,
    file_to_data_url,
    format_bytes,
    format_inspector_views,
    format_tokens,
    generate_needle_item,
    new_id,
    random_needle_secret,
    scan_local_folder,
)

CUSTOM_CSS = """
.context-meter-card {
  border: 1px solid var(--border-color-primary);
  border-radius: 10px;
  padding: 10px 14px;
  background: var(--background-fill-secondary);
}
.context-meter-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  font-size: 13px;
  margin-bottom: 6px;
  flex-wrap: wrap;
}
.context-meter-bar {
  width: 100%;
  height: 7px;
  border-radius: 999px;
  background: var(--background-fill-primary);
  overflow: hidden;
  border: 1px solid var(--border-color-primary);
}
.context-meter-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #5b8cff, #2dd4bf);
  transition: width 0.2s ease;
}
.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  padding: 2px 9px;
  border-radius: 999px;
}
.status-pill.ok {
  background: rgba(45, 212, 191, 0.14);
  color: #14b8a6;
}
.status-pill.err {
  background: rgba(244, 63, 94, 0.14);
  color: #f43f5e;
}
.metrics-line {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  opacity: 0.78;
}
"""


def render_meter_html(
    client: SubQClient,
    model: str,
    effort: str,
    system_prompt: str,
    context_items: list[ContextItem],
    turns: list[TurnRecord],
    draft_prompt: str = "",
) -> str:
    est = estimate_total_tokens(system_prompt, context_items, turns, draft_prompt)
    pct = min(100.0, (est / MAX_CONTEXT_TOKENS) * 100.0)
    pct_label = "<0.01%" if est > 0 and pct < 0.01 else f"{pct:.2f}%"
    bar_width = max(0.6 if est > 0 else 0.0, pct)
    est_cost = (est / 1_000_000) * PRICE_INPUT_PER_M
    status_cls = "ok" if client.has_api_key else "err"
    status_txt = "API ready (.env)" if client.has_api_key else "SUBQ_API_KEY missing"

    return f"""
    <div class="context-meter-card">
      <div class="context-meter-top">
        <div>
          <strong>{model}</strong> · effort: <code>{effort}</code>
          <span class="status-pill {status_cls}" style="margin-left:8px;">● {status_txt}</span>
        </div>
        <div class="metrics-line">
          {format_tokens(est)} / 4.00M tokens ({pct_label}) · est. ${est_cost:.4f}
        </div>
      </div>
      <div class="context-meter-bar">
        <div class="context-meter-fill" style="width:{bar_width:.2f}%"></div>
      </div>
    </div>
    """


def render_context_table(items: list[ContextItem]) -> str:
    if not items:
        return "_コンテキストバケットは空です（テキスト・コード・画像・PDF を追加できます）_"
    lines: list[str] = []
    for idx, it in enumerate(items, 1):
        kind_badge = {
            "text": "TEXT",
            "image": "IMG",
            "file_id": "CLOUD",
            "file_data": "FILE",
        }.get(it.kind, it.kind.upper())
        lines.append(
            f"{idx}. **`{kind_badge}`** {it.name}  \n"
            f"   <sub>`{format_bytes(it.bytes)} · ~{format_tokens(it.est_tokens)} tok`</sub>"
        )
    return "\n".join(lines)


def format_metrics_footer(metrics: dict[str, Any]) -> str:
    if not metrics:
        return ""
    parts: list[str] = []
    if metrics.get("ttft_s") is not None:
        parts.append(f"TTFT {metrics['ttft_s']:.2f}s")
    if metrics.get("total_s") is not None:
        parts.append(f"Total {metrics['total_s']:.2f}s")
    if metrics.get("prompt_tokens") is not None:
        cached = metrics.get("cached_tokens", 0)
        cached_str = f" ({format_tokens(cached)} cached)" if cached else ""
        parts.append(f"In {format_tokens(metrics['prompt_tokens'])}{cached_str}")
    if metrics.get("completion_tokens") is not None:
        reason = metrics.get("reasoning_tokens", 0)
        r_str = f" ({format_tokens(reason)} reasoning)" if reason else ""
        parts.append(f"Out {format_tokens(metrics['completion_tokens'])}{r_str}")
    if metrics.get("cost_usd") is not None:
        parts.append(f"${metrics['cost_usd']:.5f}")
    if not parts:
        return ""
    return "\n\n---\n<sub>`" + " · ".join(parts) + "`</sub>"


def turns_to_chatbot_messages(turns: list[TurnRecord]) -> list[ChatMessage]:
    out: list[ChatMessage] = []
    for t in turns:
        if t.role == "user":
            out.append(ChatMessage(role="user", content=t.content))
        else:
            if t.reasoning or t.encrypted_reasoning or t.metrics.get("reasoning_tokens"):
                r_tok = t.metrics.get("reasoning_tokens", 0)
                sec = t.metrics.get("thinking_s")
                sec_txt = f" · {sec:.1f}s" if sec is not None else ""
                tok_txt = f" · {format_tokens(r_tok)} reasoning tokens" if r_tok else ""
                title = f"Thought process{sec_txt}{tok_txt}"
                body = t.reasoning if t.reasoning else "_(SubQ encrypted reasoning trace)_"
                out.append(
                    ChatMessage(
                        role="assistant",
                        content=body,
                        metadata={"title": title, "status": "done"},
                    )
                )
            footer = format_metrics_footer(t.metrics)
            out.append(ChatMessage(role="assistant", content=(t.content or "") + footer))
    return out


def create_demo(client: SubQClient | None = None) -> gr.Blocks:
    client = client or SubQClient()
    initial_models = client.list_models()
    default_model = DEFAULT_MODEL if DEFAULT_MODEL in initial_models else initial_models[0]

    with gr.Blocks(title="SubQ 4M Playground — Gradio Workbench") as demo:
        # Per-session state
        turns_state = gr.State([])
        context_state = gr.State([])
        last_payload_state = gr.State(None)

        with gr.Row():
            # Left controls column
            with gr.Column(scale=1, min_width=320):
                gr.Markdown("### SubQ 4M Playground\n`Python 3.14 + uv + Gradio`")

                with gr.Row():
                    model_dd = gr.Dropdown(
                        choices=initial_models,
                        value=default_model,
                        label="Model",
                        allow_custom_value=True,
                        scale=4,
                    )
                    refresh_models_btn = gr.Button("↻", scale=1, min_width=40)

                effort_radio = gr.Radio(
                    choices=["low", "high", "max"],
                    value="high",
                    label="Reasoning Effort",
                )

                max_tokens_num = gr.Number(
                    value=0,
                    label="Max Tokens (0 で自動 / 推論トークン込み)",
                    precision=0,
                    minimum=0,
                    maximum=1_000_000,
                )

                with gr.Accordion("System Prompt", open=False):
                    preset_dd = gr.Dropdown(
                        choices=list(SYSTEM_PRESETS.keys()),
                        value="標準 (空)",
                        label="プリセット",
                    )
                    system_tb = gr.Textbox(
                        value="",
                        lines=4,
                        label="System Prompt",
                        placeholder="モデルの役割や出力ルールを指定...",
                    )

                with gr.Accordion("Context Bucket（ファイル / 画像 / PDF）", open=True):
                    file_uploader = gr.File(
                        file_count="multiple",
                        label="ファイル・画像(PNG/JPG/WebP)・PDF/Word を追加",
                        type="filepath",
                    )
                    context_md = gr.Markdown(render_context_table([]))
                    clear_ctx_btn = gr.Button("コンテキストを空にする", size="sm")

                with gr.Accordion("📁 ローカルフォルダ一括読込", open=False):
                    folder_path_tb = gr.Textbox(
                        label="フォルダ / ファイルパス",
                        placeholder=r"例: D:\projects\my-app",
                    )
                    with gr.Row():
                        folder_max_files = gr.Number(value=300, label="最大ファイル数", precision=0)
                        folder_max_mb = gr.Number(value=15, label="最大サイズ (MB)", precision=1)
                    load_folder_btn = gr.Button("フォルダを読み込む", variant="secondary", size="sm")
                    folder_status_md = gr.Markdown("")

                with gr.Accordion("⚡ 4M 長文テスト（Needle in a Haystack）", open=False):
                    needle_size = gr.Radio(
                        choices=[
                            ("50K", 50_000),
                            ("200K", 200_000),
                            ("500K", 500_000),
                            ("1M", 1_000_000),
                            ("2M", 2_000_000),
                        ],
                        value=200_000,
                        label="ターゲット規模 (tokens)",
                    )
                    needle_depth = gr.Slider(
                        minimum=5,
                        maximum=95,
                        value=50,
                        step=5,
                        label="埋め込み位置 (%)",
                    )
                    needle_secret = gr.Textbox(
                        value=random_needle_secret(),
                        label="秘密メモ（編集可）",
                    )
                    gen_needle_btn = gr.Button("生成してコンテキストに添付", variant="secondary", size="sm")

                with gr.Accordion("☁ SubQ Cloud Files (/v1/files)", open=False):
                    refresh_cloud_btn = gr.Button("一覧を更新", size="sm")
                    cloud_files_dd = gr.Dropdown(choices=[], label="保存済みファイル", interactive=True)
                    with gr.Row():
                        attach_cloud_btn = gr.Button("コンテキストに添付", size="sm")
                        delete_cloud_btn = gr.Button("クラウドから削除", size="sm", variant="stop")
                    cloud_status_md = gr.Markdown("")

            # Right chat workspace
            with gr.Column(scale=3, min_width=480):
                meter_html = gr.HTML(
                    render_meter_html(client, default_model, "high", "", [], [])
                )

                chatbot = gr.Chatbot(
                    value=[],
                    label="Chat",
                    height=540,
                    buttons=["copy", "copy_all"],
                    placeholder=(
                        "## SubQ Savant 4M Playground\n"
                        "テキスト・画像・PDF・ローカルフォルダや 4M 長文テストを左から添付して、"
                        "そのまま質問してみてください。"
                    ),
                )

                with gr.Row():
                    prompt_tb = gr.Textbox(
                        show_label=False,
                        placeholder="プロンプトを入力... (Shift+Enter で改行 / Enter で送信)",
                        lines=2,
                        max_lines=8,
                        scale=8,
                    )
                    send_btn = gr.Button("Send", variant="primary", scale=1, min_width=88)
                    stop_btn = gr.Button("Stop", variant="stop", scale=1, min_width=72)

                with gr.Row():
                    reset_chat_btn = gr.Button("会話リセット (コンテキスト維持)", size="sm")
                    regen_btn = gr.Button("再生成 (Regenerate)", size="sm")
                    undo_btn = gr.Button("直前の発言をやり直す", size="sm")
                    reset_all_btn = gr.Button("全リセット", size="sm", variant="stop")
                    quick_hello_btn = gr.Button("疎通テスト", size="sm")

                with gr.Accordion("Request Inspector (cURL / JSON) & Markdown 書き出し", open=False):
                    with gr.Tabs():
                        with gr.Tab("cURL"):
                            curl_code = gr.Code(
                                value="まだリクエストは送信されていません。",
                                language="shell",
                                label="cURL ($SUBQ_API_KEY マスク済み)",
                            )
                        with gr.Tab("Request JSON"):
                            json_code = gr.Code(
                                value="まだリクエストは送信されていません。",
                                language="json",
                                label="Request Payload",
                            )
                    export_btn = gr.DownloadButton("会話を Markdown で保存", size="sm")

        # ---- Event Handlers ----

        def refresh_meter(model, effort, sys_prompt, ctx_items, turns, draft=""):
            return render_meter_html(client, model, effort, sys_prompt, ctx_items, turns, draft)

        def on_refresh_models(current_model):
            models = client.list_models()
            chosen = current_model if current_model in models else models[0]
            gr.Info(f"{len(models)} 件のモデルを取得しました")
            return gr.update(choices=models, value=chosen)

        def on_preset_change(preset_name):
            return SYSTEM_PRESETS.get(preset_name, "")

        def on_files_uploaded(filepaths, ctx_items, model, effort, sys_prompt, turns):
            items = list(ctx_items)
            if not filepaths:
                return (
                    items,
                    render_context_table(items),
                    refresh_meter(model, effort, sys_prompt, items, turns),
                    None,
                )

            paths = filepaths if isinstance(filepaths, list) else [filepaths]
            for fp in paths:
                p = Path(fp)
                if not p.exists():
                    continue
                size = p.stat().st_size
                ext = p.suffix.lower()

                if ext in IMAGE_EXTENSIONS:
                    if size > 10 * 1024 * 1024:
                        gr.Warning(f"{p.name}: 画像は 10 MB 以下にしてください")
                        continue
                    data_url, mime = file_to_data_url(p)
                    items.append(
                        ContextItem(
                            id=new_id(),
                            name=p.name,
                            kind="image",
                            bytes=size,
                            est_tokens=1200,
                            data_url=data_url,
                            mime_type=mime,
                        )
                    )
                    gr.Info(f"画像 {p.name} を添付しました")
                elif ext in DOC_UPLOAD_EXTENSIONS:
                    if size > 50 * 1024 * 1024:
                        gr.Warning(f"{p.name}: 50 MB を超えています")
                        continue
                    data_url, mime = file_to_data_url(p)
                    try:
                        uploaded = client.upload_file(p, mime_type=mime)
                        items.append(
                            ContextItem(
                                id=new_id(),
                                name=p.name,
                                kind="file_id",
                                bytes=size,
                                est_tokens=max(1, size // 4),
                                file_id=uploaded["id"],
                                mime_type=mime,
                            )
                        )
                        gr.Info(f"{p.name} を SubQ Files API にアップロード＆添付しました")
                    except Exception as exc:
                        items.append(
                            ContextItem(
                                id=new_id(),
                                name=p.name,
                                kind="file_data",
                                bytes=size,
                                est_tokens=max(1, size // 4),
                                data_url=data_url,
                                mime_type=mime,
                            )
                        )
                        gr.Warning(f"Files API 失敗のためインライン添付に切替え: {exc}")
                else:
                    text = p.read_text(encoding="utf-8", errors="replace")
                    items.append(
                        ContextItem(
                            id=new_id(),
                            name=p.name,
                            kind="text",
                            bytes=size,
                            est_tokens=estimate_tokens(text),
                            text=text,
                        )
                    )

            return (
                items,
                render_context_table(items),
                refresh_meter(model, effort, sys_prompt, items, turns),
                None,
            )

        def on_clear_context(model, effort, sys_prompt, turns):
            gr.Info("コンテキストバケットを空にしました")
            return [], render_context_table([]), refresh_meter(model, effort, sys_prompt, [], turns)

        def on_load_folder(dir_path, max_files, max_mb, ctx_items, model, effort, sys_prompt, turns):
            if not (dir_path or "").strip():
                return (
                    ctx_items,
                    render_context_table(ctx_items),
                    refresh_meter(model, effort, sys_prompt, ctx_items, turns),
                    "パスを入力してください。",
                )
            try:
                item, skipped = scan_local_folder(
                    dir_path.strip(),
                    max_files=int(max_files or 300),
                    max_total_mb=float(max_mb or 15),
                )
                items = [*ctx_items, item]
                msg = f"✅ {item.name}（{format_bytes(item.bytes)} / ~{format_tokens(item.est_tokens)} tok、除外 {skipped} 件）を読み込みました"
                gr.Info(msg)
                return (
                    items,
                    render_context_table(items),
                    refresh_meter(model, effort, sys_prompt, items, turns),
                    msg,
                )
            except Exception as exc:
                return (
                    ctx_items,
                    render_context_table(ctx_items),
                    refresh_meter(model, effort, sys_prompt, ctx_items, turns),
                    f"❌ {exc}",
                )

        def on_generate_needle(target_tokens, depth_pct, secret, ctx_items, model, effort, sys_prompt, turns):
            secret_str = (secret or "").strip() or random_needle_secret()
            item, suggested = generate_needle_item(int(target_tokens), int(depth_pct), secret_str)
            items = [*ctx_items, item]
            gr.Info(f"約 {format_tokens(item.est_tokens)} トークンの長文テストを添付しました")
            return (
                items,
                render_context_table(items),
                refresh_meter(model, effort, sys_prompt, items, turns, suggested),
                suggested,
                random_needle_secret(),
            )

        def on_refresh_cloud_files():
            try:
                files = client.list_files()
                choices = [
                    (f"{f.get('filename', f['id'])} ({format_bytes(f.get('bytes', 0))})", f["id"])
                    for f in files
                    if isinstance(f, dict) and "id" in f
                ]
                return gr.update(choices=choices, value=choices[0][1] if choices else None), f"{len(choices)} 件取得"
            except Exception as exc:
                return gr.update(choices=[], value=None), f"❌ {exc}"

        def on_attach_cloud_file(file_id, ctx_items, model, effort, sys_prompt, turns):
            if not file_id:
                return (
                    ctx_items,
                    render_context_table(ctx_items),
                    refresh_meter(model, effort, sys_prompt, ctx_items, turns),
                    "ファイルを選択してください",
                )
            if any(c.file_id == file_id for c in ctx_items):
                return (
                    ctx_items,
                    render_context_table(ctx_items),
                    refresh_meter(model, effort, sys_prompt, ctx_items, turns),
                    "すでに添付済みです",
                )
            items = [
                *ctx_items,
                ContextItem(id=new_id(), name=file_id, kind="file_id", file_id=file_id, bytes=0, est_tokens=0),
            ]
            return (
                items,
                render_context_table(items),
                refresh_meter(model, effort, sys_prompt, items, turns),
                f"✅ {file_id} を添付しました",
            )

        def on_delete_cloud_file(file_id, ctx_items, model, effort, sys_prompt, turns):
            if not file_id:
                return (
                    gr.update(),
                    ctx_items,
                    render_context_table(ctx_items),
                    refresh_meter(model, effort, sys_prompt, ctx_items, turns),
                    "ファイルを選択してください",
                )
            try:
                client.delete_file(file_id)
                items = [c for c in ctx_items if c.file_id != file_id]
                dd_upd, _ = on_refresh_cloud_files()
                return (
                    dd_upd,
                    items,
                    render_context_table(items),
                    refresh_meter(model, effort, sys_prompt, items, turns),
                    f"🗑 {file_id} を削除しました",
                )
            except Exception as exc:
                return (
                    gr.update(),
                    ctx_items,
                    render_context_table(ctx_items),
                    refresh_meter(model, effort, sys_prompt, ctx_items, turns),
                    f"❌ {exc}",
                )

        def _stream_completion(
            turns: list[TurnRecord],
            ctx_items: list[ContextItem],
            model: str,
            effort: str,
            max_tokens: float | None,
            sys_prompt: str,
        ) -> Iterator[tuple[list[TurnRecord], list[ChatMessage], str, Any, str, str]]:
            max_tok = int(max_tokens) if max_tokens and max_tokens > 0 else None
            payload = build_chat_payload(
                model=model,
                reasoning_effort=effort,
                system_prompt=sys_prompt or "",
                context_items=ctx_items,
                turns=turns,
                max_tokens=max_tok,
            )
            curl_txt, json_txt = format_inspector_views(payload, client.base_url)

            assistant_turn = TurnRecord(role="assistant", content="", model=model)
            current_turns = [*turns, assistant_turn]

            start = time.perf_counter()
            ttft_s: float | None = None
            thinking_s: float | None = None
            usage: dict[str, Any] = {}
            is_thinking = True

            def make_live_messages() -> list[ChatMessage]:
                msgs = turns_to_chatbot_messages(turns)
                elapsed = time.perf_counter() - start
                if is_thinking or assistant_turn.reasoning or assistant_turn.encrypted_reasoning:
                    title = (
                        f"Reasoning ({elapsed:.1f}s)..."
                        if is_thinking
                        else f"Thought process · {(thinking_s or elapsed):.1f}s"
                    )
                    body = (
                        assistant_turn.reasoning
                        if assistant_turn.reasoning
                        else ("_Thinking..._" if is_thinking else "_(SubQ encrypted reasoning trace)_")
                    )
                    msgs.append(
                        ChatMessage(
                            role="assistant",
                            content=body,
                            metadata={"title": title, "status": "pending" if is_thinking else "done"},
                        )
                    )
                if assistant_turn.content or not is_thinking:
                    msgs.append(ChatMessage(role="assistant", content=assistant_turn.content))
                return msgs

            yield (
                current_turns,
                make_live_messages(),
                refresh_meter(model, effort, sys_prompt, ctx_items, current_turns),
                payload,
                curl_txt,
                json_txt,
            )

            last_tick = start
            try:
                for event in client.stream_chat(payload):
                    now = time.perf_counter()
                    if event.kind == "error":
                        is_thinking = False
                        assistant_turn.content = f"⚠️ **API Error**: {event.text}"
                        break
                    elif event.kind == "usage" and event.usage:
                        usage = event.usage
                    elif event.kind == "encrypted_reasoning":
                        assistant_turn.encrypted_reasoning = True
                    elif event.kind == "reasoning_text":
                        assistant_turn.reasoning += event.text
                        if now - last_tick >= 0.08:
                            last_tick = now
                            yield (
                                current_turns,
                                make_live_messages(),
                                refresh_meter(model, effort, sys_prompt, ctx_items, current_turns),
                                payload,
                                curl_txt,
                                json_txt,
                            )
                    elif event.kind == "reasoning_tick":
                        if now - last_tick >= 0.35:
                            last_tick = now
                            yield (
                                current_turns,
                                make_live_messages(),
                                refresh_meter(model, effort, sys_prompt, ctx_items, current_turns),
                                payload,
                                curl_txt,
                                json_txt,
                            )
                    elif event.kind == "content":
                        if ttft_s is None:
                            ttft_s = now - start
                            thinking_s = ttft_s
                            is_thinking = False
                        assistant_turn.content += event.text
                        if now - last_tick >= 0.05:
                            last_tick = now
                            yield (
                                current_turns,
                                make_live_messages(),
                                refresh_meter(model, effort, sys_prompt, ctx_items, current_turns),
                                payload,
                                curl_txt,
                                json_txt,
                            )
            except Exception as exc:
                is_thinking = False
                assistant_turn.content = f"⚠️ **Error**: {exc}"

            total_s = time.perf_counter() - start
            prompt_tok = usage.get("prompt_tokens")
            cached_tok = (usage.get("prompt_tokens_details") or {}).get("cached_tokens", 0)
            comp_tok = usage.get("completion_tokens")
            reason_tok = (usage.get("completion_tokens_details") or {}).get("reasoning_tokens", 0)
            cost_usd = (
                compute_cost_usd(prompt_tok or 0, cached_tok or 0, comp_tok or 0)
                if usage
                else None
            )
            assistant_turn.metrics = {
                "ttft_s": ttft_s,
                "total_s": total_s,
                "thinking_s": thinking_s if thinking_s is not None else total_s,
                "prompt_tokens": prompt_tok,
                "cached_tokens": cached_tok,
                "completion_tokens": comp_tok,
                "reasoning_tokens": reason_tok,
                "cost_usd": cost_usd,
            }

            yield (
                current_turns,
                turns_to_chatbot_messages(current_turns),
                refresh_meter(model, effort, sys_prompt, ctx_items, current_turns),
                payload,
                curl_txt,
                json_txt,
            )

        def on_send(prompt, turns, ctx_items, model, effort, max_tokens, sys_prompt):
            text = (prompt or "").strip()
            if not text:
                yield (
                    "",
                    turns,
                    turns_to_chatbot_messages(turns),
                    refresh_meter(model, effort, sys_prompt, ctx_items, turns),
                    None,
                    gr.update(),
                    gr.update(),
                )
                return
            updated_turns = [*turns, TurnRecord(role="user", content=text)]
            for t_state, msgs, meter, payload, c_txt, j_txt in _stream_completion(
                updated_turns, ctx_items, model, effort, max_tokens, sys_prompt
            ):
                yield "", t_state, msgs, meter, payload, c_txt, j_txt

        def on_quick_hello(turns, ctx_items, model, effort, max_tokens, sys_prompt):
            sample = "SubQ Savant 4Mモデルの特徴と、どんなタスクに強いかを3行で簡潔に教えて。"
            yield from on_send(sample, turns, ctx_items, model, effort, max_tokens, sys_prompt)

        def on_regen(turns, ctx_items, model, effort, max_tokens, sys_prompt):
            if not turns:
                gr.Info("再生成する会話がありません")
                yield (
                    turns,
                    turns_to_chatbot_messages(turns),
                    refresh_meter(model, effort, sys_prompt, ctx_items, turns),
                    None,
                    gr.update(),
                    gr.update(),
                )
                return
            trimmed = list(turns)
            while trimmed and trimmed[-1].role == "assistant":
                trimmed.pop()
            if not trimmed:
                yield (
                    [],
                    [],
                    refresh_meter(model, effort, sys_prompt, ctx_items, []),
                    None,
                    gr.update(),
                    gr.update(),
                )
                return
            yield from _stream_completion(trimmed, ctx_items, model, effort, max_tokens, sys_prompt)

        def on_reset_chat(ctx_items, model, effort, sys_prompt):
            msg = (
                "会話をリセットしました（添付コンテキストは保持）"
                if ctx_items
                else "会話をリセットしました"
            )
            gr.Info(msg)
            placeholder = "まだリクエストは送信されていません。"
            return (
                [],
                [],
                refresh_meter(model, effort, sys_prompt, ctx_items, []),
                None,
                placeholder,
                placeholder,
            )

        def on_reset_all(model, effort, sys_prompt):
            gr.Info("会話と添付コンテキストをすべてリセットしました")
            placeholder = "まだリクエストは送信されていません。"
            return (
                [],
                [],
                [],
                render_context_table([]),
                refresh_meter(model, effort, sys_prompt, [], []),
                None,
                placeholder,
                placeholder,
            )

        def on_undo(turns, ctx_items, model, effort, sys_prompt):
            if not turns:
                gr.Info("巻き戻す発言がありません")
                return "", turns, [], refresh_meter(model, effort, sys_prompt, ctx_items, [])
            trimmed = list(turns)
            while trimmed and trimmed[-1].role == "assistant":
                trimmed.pop()
            restored = trimmed.pop().content if trimmed else ""
            gr.Info("直前の発言を入力欄に戻しました")
            return (
                restored,
                trimmed,
                turns_to_chatbot_messages(trimmed),
                refresh_meter(model, effort, sys_prompt, ctx_items, trimmed, restored),
            )

        def on_export_markdown(turns):
            md = export_turns_markdown(turns)
            if not md:
                gr.Warning("書き出す会話がありません")
                return None
            tmp = Path(tempfile.gettempdir()) / f"subq-chat-{int(time.time())}.md"
            tmp.write_text(md, encoding="utf-8")
            return str(tmp)

        # ---- Wiring ----
        refresh_models_btn.click(on_refresh_models, inputs=[model_dd], outputs=[model_dd])
        preset_dd.change(on_preset_change, inputs=[preset_dd], outputs=[system_tb])

        for comp in (model_dd, effort_radio, system_tb, prompt_tb):
            comp.change(
                refresh_meter,
                inputs=[model_dd, effort_radio, system_tb, context_state, turns_state, prompt_tb],
                outputs=[meter_html],
            )

        file_uploader.upload(
            on_files_uploaded,
            inputs=[file_uploader, context_state, model_dd, effort_radio, system_tb, turns_state],
            outputs=[context_state, context_md, meter_html, file_uploader],
        )
        clear_ctx_btn.click(
            on_clear_context,
            inputs=[model_dd, effort_radio, system_tb, turns_state],
            outputs=[context_state, context_md, meter_html],
        )
        load_folder_btn.click(
            on_load_folder,
            inputs=[
                folder_path_tb,
                folder_max_files,
                folder_max_mb,
                context_state,
                model_dd,
                effort_radio,
                system_tb,
                turns_state,
            ],
            outputs=[context_state, context_md, meter_html, folder_status_md],
        )
        gen_needle_btn.click(
            on_generate_needle,
            inputs=[
                needle_size,
                needle_depth,
                needle_secret,
                context_state,
                model_dd,
                effort_radio,
                system_tb,
                turns_state,
            ],
            outputs=[context_state, context_md, meter_html, prompt_tb, needle_secret],
        )

        refresh_cloud_btn.click(on_refresh_cloud_files, outputs=[cloud_files_dd, cloud_status_md])
        attach_cloud_btn.click(
            on_attach_cloud_file,
            inputs=[cloud_files_dd, context_state, model_dd, effort_radio, system_tb, turns_state],
            outputs=[context_state, context_md, meter_html, cloud_status_md],
        )
        delete_cloud_btn.click(
            on_delete_cloud_file,
            inputs=[cloud_files_dd, context_state, model_dd, effort_radio, system_tb, turns_state],
            outputs=[cloud_files_dd, context_state, context_md, meter_html, cloud_status_md],
        )

        send_ev = send_btn.click(
            on_send,
            inputs=[prompt_tb, turns_state, context_state, model_dd, effort_radio, max_tokens_num, system_tb],
            outputs=[prompt_tb, turns_state, chatbot, meter_html, last_payload_state, curl_code, json_code],
        )
        submit_ev = prompt_tb.submit(
            on_send,
            inputs=[prompt_tb, turns_state, context_state, model_dd, effort_radio, max_tokens_num, system_tb],
            outputs=[prompt_tb, turns_state, chatbot, meter_html, last_payload_state, curl_code, json_code],
        )
        hello_ev = quick_hello_btn.click(
            on_quick_hello,
            inputs=[turns_state, context_state, model_dd, effort_radio, max_tokens_num, system_tb],
            outputs=[prompt_tb, turns_state, chatbot, meter_html, last_payload_state, curl_code, json_code],
        )
        regen_ev = regen_btn.click(
            on_regen,
            inputs=[turns_state, context_state, model_dd, effort_radio, max_tokens_num, system_tb],
            outputs=[turns_state, chatbot, meter_html, last_payload_state, curl_code, json_code],
        )

        stop_btn.click(fn=None, cancels=[send_ev, submit_ev, hello_ev, regen_ev])

        reset_chat_btn.click(
            on_reset_chat,
            inputs=[context_state, model_dd, effort_radio, system_tb],
            outputs=[turns_state, chatbot, meter_html, last_payload_state, curl_code, json_code],
            cancels=[send_ev, submit_ev, hello_ev, regen_ev],
        )
        reset_all_btn.click(
            on_reset_all,
            inputs=[model_dd, effort_radio, system_tb],
            outputs=[
                turns_state,
                context_state,
                chatbot,
                context_md,
                meter_html,
                last_payload_state,
                curl_code,
                json_code,
            ],
            cancels=[send_ev, submit_ev, hello_ev, regen_ev],
        )
        undo_btn.click(
            on_undo,
            inputs=[turns_state, context_state, model_dd, effort_radio, system_tb],
            outputs=[prompt_tb, turns_state, chatbot, meter_html],
            cancels=[send_ev, submit_ev, hello_ev, regen_ev],
        )
        export_btn.click(on_export_markdown, inputs=[turns_state], outputs=[export_btn])

    return demo


def main() -> None:
    host = os.getenv("HOST", "127.0.0.1")
    port = int(os.getenv("PORT", "7860"))
    demo = create_demo()
    demo.launch(
        server_name=host,
        server_port=port,
        theme=gr.themes.Soft(primary_hue="blue", secondary_hue="teal"),
        css=CUSTOM_CSS,
    )


if __name__ == "__main__":
    main()
