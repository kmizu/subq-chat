using System.Diagnostics;
using System.Text;
using Markdig;
using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.Forms;
using Microsoft.JSInterop;

namespace Playground;

public partial class Workbench : IDisposable
{
    [Inject] Library Lib { get; set; } = default!;
    [Inject] SubQ Api { get; set; } = default!;
    [Inject] IJSRuntime JS { get; set; } = default!;
    Workspace db = default!;
    Chat chat = default!;
    long revision;
    string draft = "", panel = "", query = "", error = "", phase = "", preview = "", image = "", inspector = "";
    string answer = "", trace = "", usage = "", memo = "", secret = $"Project Aurora の解除コードは ORBIT-{Random.Shared.Next(100000, 1000000)}";
    string[] models = ["subq-savant-latest", "subq-savant-1.4"];
    List<Attachment> cloud = [];
    Note? editing;
    string scope = "local";
    bool sidebar, scroll, conflict;
    int target = 200000, depth = 50;
    CancellationTokenSource? cancel;
    readonly Stopwatch timer = new();
    bool Busy => cancel != null;
    int Count => chat.Estimate(db.Instructions(chat), draft);
    protected override void OnInitialized()
    {
        db = Lib.Load(out revision);
        chat = db.Chats.FirstOrDefault(c => c.Id == db.Selected) ?? db.Chats[0];
        scroll = true;
    }
    protected override async Task OnAfterRenderAsync(bool first)
    {
        if (scroll)
        {
            scroll = false;
            await JS.InvokeVoidAsync("bottom");
        }
    }
    void Save()
    {
        try { Lib.Save(db, ref revision); }
        catch (Exception ex) { conflict = true; error = "保存できません。" + ex.Message; }
    }
    void Open(string name)
    {
        panel = name;
        sidebar = false;
        query = preview = image = "";
        EditNote(null);
    }
    void Select(Chat c)
    {
        chat = c;
        db.Selected = c.Id;
        draft = answer = trace = inspector = error = "";
        scroll = true;
        Open("");
        Save();
    }
    void NewChat()
    {
        db.Chats.Insert(0, new());
        Select(db.Chats[0]);
    }
    void EditNote(Note? n, string text = "")
    {
        editing = n;
        memo = n?.Text ?? text;
        scope = n is { Scope: null } ? "all" : "local";
    }
    void StoreNote()
    {
        if (string.IsNullOrWhiteSpace(memo)) return;
        var n = new Note(memo.Trim(), scope == "all" ? null : chat.Id);
        if (editing != null) db.Notes[db.Notes.IndexOf(editing)] = editing with { Text = n.Text, Scope = n.Scope };
        else db.Notes.Insert(0, n);
        EditNote(null);
        query = "";
        Save();
    }
    async Task Reset(int mode)
    {
        if (!await JS.InvokeAsync<bool>("confirm", mode switch
        {
            0 => "添付とメモリを残して会話を消去しますか？",
            1 => "この会話と専用メモリ・添付を削除しますか？",
            _ => "すべての会話・添付・メモリをローカルから削除しますか？"
        })) return;
        if (mode == 0) chat.Turns.Clear();
        if (mode == 1) db.Delete(chat);
        if (mode == 2) db = new();
        Select(mode == 0 ? chat : db.Chats[0]);
    }
    async Task Run(string status, Func<CancellationToken, Task> action)
    {
        if (Busy || conflict) return;
        error = "";
        phase = status;
        using var source = new CancellationTokenSource(TimeSpan.FromMinutes(30));
        cancel = source;
        timer.Restart();
        var clock = Tick(source.Token);
        try { await action(source.Token); }
        catch (OperationCanceledException) { error = "処理を停止しました。"; }
        catch (Exception ex)
        {
            error = ex is HttpRequestException h && h.StatusCode != null ?
            $"SubQ HTTP {(int)h.StatusCode} · API キー、モデル、添付形式、利用上限をご確認ください。" : ex.Message;
        }
        finally
        {
            source.Cancel();
            await clock;
            cancel = null;
            timer.Stop();
        }
    }
    async Task Tick(CancellationToken ct)
    {
        using var pulse = new PeriodicTimer(TimeSpan.FromMilliseconds(160));
        while (!ct.IsCancellationRequested && await pulse.WaitForNextTickAsync() && !ct.IsCancellationRequested) StateHasChanged();
    }
    public void Dispose() => cancel?.Cancel();

    Task Send(bool retry = false)
    {
        if (Busy || conflict) return Task.CompletedTask;
        if (!Api.Ready) { error = ".env の SUBQ_API_KEY を設定して再起動してください。"; return Task.CompletedTask; }
        if (!retry && string.IsNullOrWhiteSpace(draft)) return Task.CompletedTask;
        if (Count + chat.Max > 4000000) { error = "4M を超えています。添付または出力上限を減らしてください。"; return Task.CompletedTask; }
        return Run("送信準備中", async ct =>
        {
            var old = chat.Turns.ToList();
            var original = draft;
            if (retry) chat.Turns.RemoveAt(chat.Turns.Count - 1);
            else
            {
                chat.Turns.Add(new("user", draft.Trim()));
                draft = "";
            }
            answer = trace = usage = "";
            scroll = true;
            Open("");
            var content = new StringBuilder();
            var reasoning = new StringBuilder();
            try
            {
                var instructions = db.Instructions(chat);
                var payload = await Task.Run(() => SubQ.Build(chat, instructions, Lib), ct);
                inspector = await Task.Run(() => SubQ.Inspect(payload), ct);
                phase = "応答待ち";
                double? first = null;
                long last = 0;
                await foreach (var chunk in Api.Stream(payload, ct))
                {
                    if (chunk.Thinking && first == null) phase = "推論中";
                    reasoning.Append(chunk.Trace);
                    if (chunk.Usage.Length > 0) usage = chunk.Usage;
                    if (chunk.Text.Length > 0)
                    {
                        first ??= timer.Elapsed.TotalSeconds;
                        phase = "回答中";
                        content.Append(chunk.Text);
                    }
                    if ((answer.Length == 0 && content.Length > 0) || timer.ElapsedMilliseconds - last >= 70)
                    {
                        answer = content.ToString();
                        trace = reasoning.ToString();
                        scroll = true;
                        last = timer.ElapsedMilliseconds;
                        StateHasChanged();
                        await Task.Yield();
                    }
                }
                ct.ThrowIfCancellationRequested();
                if (content.Length == 0) throw new InvalidDataException("回答が空です。出力上限を確認してください。");
                chat.Turns.Add(new("assistant", content.ToString(),
                    $"{chat.Model} · TTFT {first:F2}s · 計 {timer.Elapsed.TotalSeconds:F2}s  {usage}", reasoning.ToString()));
                if (chat.Title == "新しいチャット") chat.Title = string.Concat(chat.Turns[0].Content.EnumerateRunes().Take(28));
                db.Chats.Remove(chat);
                db.Chats.Insert(0, chat);
                db.Selected = chat.Id;
                Save();
            }
            catch
            {
                chat.Turns = old;
                draft = original;

                throw;
            }
            finally { answer = trace = ""; scroll = true; }
        });
    }
    void Undo()
    {
        draft = chat.Turns[^2].Content;
        chat.Turns.RemoveRange(chat.Turns.Count - 2, 2);
        Save();
    }
    static readonly MarkdownPipeline MarkdownOptions = Pipeline();
    static MarkdownPipeline Pipeline()
    {
        var builder = new MarkdownPipelineBuilder().DisableHtml().UsePipeTables().UseSoftlineBreakAsHardlineBreak();
        builder.InlineParsers.RemoveAll(p => p is Markdig.Parsers.Inlines.LinkInlineParser or Markdig.Parsers.Inlines.AutolinkInlineParser);
        return builder.Build();
    }
    static MarkupString Render(string text) => new(Markdown.ToHtml(text, MarkdownOptions));
    Task Export() => JS.InvokeVoidAsync("download", string.Join("\n---\n", chat.Turns.Select(t => $"## {t.Role}\n\n{t.Content}\n"))).AsTask();

    bool Add(Attachment f)
    {
        if (chat.Files.Count >= 300) { error = "添付は300件までです。"; return false; }
        if (chat.Files.Any(a => a.Id == f.Id && (a.Name == f.Name || a.Kind == "cloud"))) return false;
        if (f.Kind != "cloud" && chat.Files.Where(x => x.Kind != "cloud").Sum(x => x.Size) + f.Size > 60 * 1024 * 1024) { error = "合計60 MB までです。"; return false; }
        chat.Files.Add(f);
        return true;
    }
    Task Import(InputFileChangeEventArgs args, string input) => Run("読み込み中", async ct =>
    {
        var paths = await JS.InvokeAsync<string[]>("paths", input);
        int accepted = 0, index = 0;
        long total = chat.Files.Where(f => f.Kind != "cloud").Sum(f => f.Size);
        try
        {
            foreach (var f in args.GetMultipleFiles(args.FileCount).Take(2000))
            {
                ct.ThrowIfCancellationRequested();
                var path = paths[index++];
                phase = $"読み込み中 {index}/{args.FileCount}";
                if (chat.Files.Count >= 300 || !Library.Allowed(path) || f.Size <= 0 || total + f.Size > 60 * 1024 * 1024 || f.Size > 50 * 1024 * 1024) continue;
                try
                {
                    using var bytes = new MemoryStream();
                    await using var stream = f.OpenReadStream(50 * 1024 * 1024, ct);
                    await stream.CopyToAsync(bytes, ct);
                    if (Add(Lib.Import(path, bytes.ToArray()))) { total += f.Size; accepted++; }
                }
                catch (Exception e) when (e is InvalidDataException or DecoderFallbackException or IOException) { }
            }
            if (accepted < args.FileCount) error = $"{accepted} 件追加、{args.FileCount - accepted} 件除外（重複・機密名・形式・上限など）";
        }
        finally { Save(); await JS.InvokeVoidAsync("clearInput", input); }
    });
    void Preview(Attachment f)
    {
        image = preview = "";
        try
        {
            if (f.Kind == "text")
            {
                var bytes = Lib.Read(f);
                preview = Encoding.UTF8.GetString(bytes, 0, Math.Min(10000, bytes.Length)) + (bytes.Length > 10000 ? "\n…" : "");
            }
            else if (f.Kind.StartsWith("image")) image = SubQ.DataUrl(Lib, f);
            else preview = f.Name + " · " + f.Kind;
        }
        catch (IOException) { error = "ファイルを読み込めません。"; }
    }
    Task Needle() => Run("テスト生成中", async ct =>
    {
        if (chat.Files.Count >= 300 || chat.Files.Where(f => f.Kind != "cloud").Sum(f => f.Size) + target * 4L + Encoding.UTF8.GetByteCount(secret) + 512 > 60 * 1024 * 1024) throw new InvalidDataException("添付の上限です。");
        var note = secret;
        var size = target;
        var position = depth;
        var data = await Task.Run(() =>
        {
            StringBuilder log = new();
            bool inserted = false;
            for (int i = 1; log.Length < size * 4; i++)
            {
                ct.ThrowIfCancellationRequested();
                if (!inserted && log.Length >= size * 4 * position / 100)
                {
                    log.AppendLine($"[ENTRY #{i}] {note}");
                    inserted = true;
                }
                else log.AppendLine($"[ENTRY #{i}] Cluster {i % 97} completed routine checkpoint verification with balanced shard utilization and stable memory bandwidth.");
            }
            return Encoding.UTF8.GetBytes(log.ToString());
        }, ct);
        Add(Lib.Import($"Needle-{size / 1000}K-{position}%.txt", data));
        draft = "ログの中から特別なメモを探し、内容と ENTRY 番号を答えてください。";
        Save();
        Open("");
    });
    Task RefreshModels() => Run("モデル取得中", async ct =>
    {
        models = (await Api.List("models").WaitAsync(ct)).Select(n => n!["id"]!.ToString()).Prepend(chat.Model).Distinct().ToArray();
    });
    Task RefreshCloud() => Run("一覧取得中", async ct =>
    {
        cloud = (await Api.List("files").WaitAsync(ct)).Select(n =>
        {
            long size = (long?)n!["bytes"] ?? 0;
            return new Attachment(n["filename"]?.ToString() ?? "file", "cloud", size, (int)(size / 4), n["id"]!.ToString());
        }).ToList();
    });
    async Task Upload(Attachment f)
    {
        if (await JS.InvokeAsync<bool>("confirm", "SubQ Cloud に保存しますか？ ローカルの添付はそのまま残ります。"))
            await Run("アップロード中", async ct =>
            {
                var id = await Api.Upload(f, Lib.Read(f), ct);
                cloud.Insert(0, f with { Kind = "cloud", Id = id });
                Open("クラウド");
            });
    }
    async Task RemoveCloud(Attachment f)
    {
        if (await JS.InvokeAsync<bool>("confirm", f.Name + " を SubQ Cloud から完全に削除しますか？"))
            await Run("削除中", async ct =>
            {
                await Api.Delete(f.Id);
                cloud.Remove(f);
                foreach (var c in db.Chats) c.Files.RemoveAll(a => a.Kind == "cloud" && a.Id == f.Id);
                Save();
            });
    }
}
