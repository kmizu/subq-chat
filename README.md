# SubQ Playground

SubQ Savant を使える日本語の Windows チャットアプリです。会話を検索したり、メモリや添付資料を使って質問したりできます。回答は生成中から表示され、途中で停止できます。

## はじめ方

1. [GitHub Releases](https://github.com/kmizu/subq-playground/releases/latest) から `SubQ-Playground.exe` をダウンロードし、書き込み可能なフォルダに置きます。
2. 同じフォルダに `.env` を作り、次のように自分の SubQ API キーを設定します。
3. EXE をダブルクリックすると専用ウィンドウが開きます。

```dotenv
SUBQ_API_KEY=your_subq_api_key_here
```

Windows x64 と Microsoft Edge WebView2 Runtime が必要です。.NET は EXE に同梱されています。SubQ API の利用には料金がかかります。

## 使い方

- **メモリ** はこの会話だけで使うか、全会話で共有するかを選べます。
- **添付** はテキスト、コード、画像、PDF、Word に対応します。ファイルのドロップやフォルダ選択もできます。
- **送信** は Enter、改行は Shift+Enter です。送信時に会話履歴と有効なメモリ・添付が SubQ に渡ります。

会話、メモリ、添付は EXE と同じ場所の `.data` に暗号化せず保存されます。`.env` と `.data` は共有しないでください。更新時はアプリを閉じて EXE だけを差し替えます。

## 開発

.NET 10 SDK を使います。以下のコマンドでテストと Windows 版のビルドができます。

```powershell
dotnet run --project tests
dotnet publish Playground.csproj -c Release -p:Standalone=true -o bin/desktop
Copy-Item bin/desktop/Playground.exe ./SubQ-Playground.exe
```

開発用 Web 版は `dotnet run` で起動し、[http://127.0.0.1:7860](http://127.0.0.1:7860) を開きます。同じ保存先を使うデスクトップ版との同時起動は避けてください。
