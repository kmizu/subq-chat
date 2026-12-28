# SubQ Chat

SubQ Savant を使える日本語の Windows チャットアプリです。会話を検索したり、メモリや添付資料を使って質問したりできます。回答は生成中から表示され、途中で停止できます。

## Windows で使う

**配布版の EXE には .NET が同梱されています。** Windows x64 で利用する場合、.NET 10 SDK、Git、Visual Studio のインストールは不要です。

### 1. WebView2 を準備する

画面の表示に Microsoft Edge WebView2 Runtime を使います。すでに入っていれば次に進んでください。

1. [Microsoft の WebView2 ダウンロードページ](https://developer.microsoft.com/ja-jp/microsoft-edge/webview2/) を開きます。
2. 「Evergreen ブートストラップ」をダウンロードします。
3. ダウンロードした `MicrosoftEdgeWebview2Setup.exe` を実行し、インストールが完了するまで待ちます。

### 2. アプリをダウンロードする

[GitHub Releases](https://github.com/kmizu/subq-chat/releases/latest) の **Assets** から `SubQ-Chat.exe` をダウンロードします。ドキュメント内に `SubQ-Chat` などの書き込み可能なフォルダを作り、EXE を置きます。

### 3. API キーを設定して起動する

1. [SubQ Console](https://console.subq.ai/) にログインし、**API Keys** でキーを作成します。SubQ API の利用には料金がかかります。
2. メモ帳に次の 1 行を入力し、`your_subq_api_key_here` を自分のキーに置き換えます。

   ```dotenv
   SUBQ_API_KEY=your_subq_api_key_here
   ```

3. 「名前を付けて保存」でファイルの種類を「すべてのファイル」にし、EXE と同じフォルダに `.env` という名前で保存します。`.env.txt` にならないようにしてください。
4. `SubQ-Chat.exe` をダブルクリックします。画面に「API 設定済み」と表示されたら、短いメッセージを送って接続を確認できます。

既存の `.env` があればそのまま使えます。キーを変更した後はアプリを再起動してください。

## 使い方

- **メモリ** はこの会話だけで使うか、全会話で共有するかを選べます。
- **添付** はテキスト、コード、画像、PDF、Word に対応します。ファイルのドロップやフォルダ選択もできます。
- **送信** は Enter、改行は Shift+Enter です。送信時に会話履歴と有効なメモリ・添付が SubQ に渡ります。

会話、メモリ、添付は EXE と同じ場所の `.data` に暗号化せず保存されます。`.env` と `.data` は共有しないでください。旧版の SubQ Playground から移行する場合は、旧版を閉じて同じフォルダに `SubQ-Chat.exe` を置けば、会話と設定を引き継げます。

## ソースからビルドする場合

### 1. .NET 10 SDK と Git をインストールする

Windows の PowerShell で次のコマンドを実行します。すでに入っているものは省略できます。

```powershell
winget install --id Microsoft.DotNet.SDK.10 --exact --source winget
winget install --id Git.Git --exact --source winget
```

WinGet が使えない場合は、次の公式インストーラーを使えます。

- [.NET 10 ダウンロード](https://dotnet.microsoft.com/ja-jp/download/dotnet/10.0) の **SDK 10.0.x** から Windows x64 のインストーラーを選び、実行します。Runtime だけではビルドできません。
- [Git for Windows](https://git-scm.com/install/windows) の x64 インストーラーを実行します。

PowerShell を開き直し、次のコマンドで `10.0.xxx` の SDK と Git のバージョンが表示されることを確認します。

```powershell
dotnet --list-sdks
git --version
```

### 2. ソースを取得してテストする

```powershell
git clone https://github.com/kmizu/subq-chat.git
Set-Location subq-chat
dotnet restore
dotnet run --project tests
```

必要なパッケージは NuGet から自動取得されます。通常のテストに API キーは不要です。

### 3. Windows 版をビルドして起動する

同じ PowerShell で実行します。既存の EXE を更新する場合は、先にアプリを閉じてください。

```powershell
dotnet publish SubQChat.csproj -c Release -p:Standalone=true -o bin/desktop
Copy-Item bin/desktop/SubQ-Chat.exe ./SubQ-Chat.exe
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
```

メモ帳で `SUBQ_API_KEY` を設定して保存し、`.\SubQ-Chat.exe` を実行します。起動には上記の WebView2 Runtime が必要です。

開発用 Web 版は `dotnet run` で起動し、[http://127.0.0.1:7860](http://127.0.0.1:7860) を開きます。同じ保存先を使うデスクトップ版との同時起動は避けてください。
