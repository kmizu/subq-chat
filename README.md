# SubQ 4M Playground

SubQ Savant（4,000,000 トークン・コンテキスト推論モデル `subq-savant-latest` / `subq-savant-1.4`）をローカルで気軽に試すためのゼロ依存 Node.js Playground。

## セットアップ & 起動

1. `.env.example` を `.env` にコピーして `SUBQ_API_KEY` を設定する：

```bash
cp .env.example .env
```

2. サーバーを起動する（Node.js 20+、`npm install` 不要）：

```bash
npm start
```

ブラウザで `http://127.0.0.1:3456` を開く（ポート変更は `PORT=8080 npm start`）。

## 主な機能

- **4M コンテキストメーター & リアルタイム概算コスト**: コンテキスト使用率（最大 4,000,000 tokens）と概算・実測コスト（Input `$0.10/1M`、Cached `$0.01/1M`、Output / Reasoning `$0.50/1M`）を常時表示
- **Reasoning Effort 切替 & ストリーミング**: `low` / `high` / `max` 切替、推論経過時間・推論トークン数カウント、途中停止対応
- **会話リセット & やり直し**: 添付コンテキストを保持したままの会話リセット、セッション全消去、回答の再生成（Regenerate）・コピー、任意ターンからの巻き戻し編集
- **コンテキストバケット（Prompt Caching 最適化）**:
  - テキスト・ソースコード・画像・PDF/Word のドラッグ＆ドロップ添付
  - **ローカルフォルダ一括読込**: PC上のリポジトリやドキュメントフォルダを丸ごとスキャンして投入（`.git` / `node_modules` / `.env` / バイナリ自動除外）
  - **SubQ Files API 連携**: PDF/Word を `/v1/files` にアップロードして再利用・削除可能
- **4M 長文テスト（Needle in a Haystack）ビルダー**: 50K〜2M トークン規模のダミーログ＋秘密メモをワンクリック生成して長文検索精度を即検証
- **Request Inspector & Export**: 直前のリクエスト JSON / `$SUBQ_API_KEY` マスク済み `curl` コマンドの確認・コピー、会話の Markdown エクスポート
