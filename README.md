# SubQ 4M Playground (Python + Gradio + uv)

SubQ Savant（4,000,000 トークン・コンテキスト推論モデル `subq-savant-latest` / `subq-savant-1.4`）をローカルで気軽に試すための **Python 3.14 + `uv` + Gradio 6** 製 Playground。

## セットアップ & 起動

1. `.env.example` を `.env` にコピーして `SUBQ_API_KEY` を設定する：

```bash
cp .env.example .env
```

2. `uv` でそのまま起動（Python 3.14 と依存パッケージを自動セットアップ）：

```bash
uv run app.py
# または
uv run subq-playground
```

ブラウザで `http://127.0.0.1:7860` を開く（ポート変更は `PORT=8080 uv run app.py`）。

## 主な機能

- **4M コンテキストメーター & リアルタイム概算コスト**: コンテキスト使用率（最大 4,000,000 tokens）と概算・実測コスト（Input `$0.10/1M`、Cached `$0.01/1M`、Output / Reasoning `$0.50/1M`）を常時表示
- **Reasoning Effort 切替 & ストリーミング**: `low` / `high` / `max` 切替、推論経過時間・推論トークン数のリアルタイム表示、途中停止（Stop）
- **会話リセット & やり直し**: 添付コンテキストを保持したままの会話リセット、全リセット、回答の再生成（Regenerate）、直前の発言の巻き戻し編集
- **マルチモーダル & コンテキストバケット（Prompt Caching 最適化）**:
  - テキスト・ソースコード・**画像（PNG / JPEG / WebP）**・PDF / Word のアップロード対応（PDF/Word は SubQ `/v1/files` 自動連携＋base64 フォールバック）
  - **ローカルフォルダ一括読込**: PC 上のリポジトリやドキュメントフォルダを丸ごとスキャンして投入（`.git` / `.venv` / `node_modules` / `.env` / バイナリ自動除外）
  - **SubQ Cloud Files 管理**: `/v1/files` にアップロード済みファイルの一覧・添付・削除
- **4M 長文テスト（Needle in a Haystack）ビルダー**: 50K〜2M トークン規模のダミーログ＋秘密メモをワンクリック生成して長文検索精度を即検証
- **Request Inspector & Export**: 直前のリクエスト JSON / `$SUBQ_API_KEY` マスク済み `curl` の確認、会話の Markdown ダウンロード

## テスト

```bash
uv run pytest -v
```
