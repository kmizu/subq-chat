using Playground;
using System.Text.Json.Nodes;
using System.Text;

if (args.Contains("--live")) { await Live.Run(args); return; }
if (args.Contains("--mock"))
{
    var app = WebApplication.CreateBuilder(args).Build();
    app.MapPost("/v1/chat/completions", async (HttpContext ctx, JsonObject payload) =>
    {
        ctx.Response.ContentType = "text/event-stream";
        await ctx.Response.WriteAsync("data: {\"choices\":[{\"delta\":{\"reasoning\":null}}]}\n\n");
        await ctx.Response.Body.FlushAsync();
        await Task.Delay(4000, ctx.RequestAborted);
        var msgs = payload["messages"]!.AsArray();
        var answer = "**確認完了** " + (msgs[0]!["role"]!.ToString() == "system" ? "memory" : "none") + (msgs.Last()!["content"] is JsonArray ? " files" : "");
        await ctx.Response.WriteAsync("data: " + System.Text.Json.JsonSerializer.Serialize(new { choices = new[] { new { delta = new { content = answer } } } }) + "\n\ndata: [DONE]\n\n");
    });
    app.Run("http://127.0.0.1:17770");
    return;
}
static void Check(bool ok, string name)
{
    if (!ok) throw new Exception(name);
    Console.WriteLine("PASS " + name);
}
var tmp = Directory.CreateTempSubdirectory();
try
{
    var lib = new Library(tmp.FullName);
    var db = lib.Load(out var v);
    var c = db.Chats.Single();
    db.Notes.AddRange([new("shared", null), new("private", c.Id), new("hidden", null) { Enabled = false }]);
    Check(db.Instructions(c).Contains("private") && !db.Instructions(c).Contains("hidden") && !db.Instructions(new()).Contains("private"), "scope");
    c.Remember = false;
    Check(db.Instructions(c) == "", "memory off");
    c.Remember = true;
    Check(!Library.Allowed(".env.production") && !Library.Allowed("a/.git/refs") && !Library.Allowed("a/secret.pem") && Library.Allowed("sub/a.cs"), "filter");
    var f = lib.Import("a.cs", "content"u8.ToArray());
    c.Files.AddRange([f, lib.Import("demo.jpg", [1, 2, 3]), lib.Import("test.pdf", [4, 5, 6]), new("cloud", "cloud", 50, 10, "file-1"), new("missing", "text", 10, 2, "BADD") { Enabled = false }]);
    c.Turns.AddRange([new("user", "hello"), new("assistant", "ok"), new("user", "again")]);
    var payload = SubQ.Build(c, db.Instructions(c), lib);
    var msgs = payload["messages"]!;
    Check(msgs[1]!["content"]!.AsArray().Count == 5 && msgs[3]!["content"]!.ToString() == "again", "context once");
    Check(!SubQ.Inspect(payload).Contains("base64,") && SubQ.Inspect(payload).Contains("file-1"), "inspector");
    var raw = Convert.ToBase64String("word sample"u8);
    var word = lib.Import("資料.docx", "word sample"u8.ToArray());
    var mixed = SubQ.Build(new Chat { Files = [word, c.Files[3], c.Files[2]], Turns = [new("user", "check")] }, "", lib);
    var parts = mixed["messages"]![0]!["content"]!;
    Check(parts[0]!["file_data"]!.ToString() == raw && parts[0]!["filename"]!.ToString() == word.Name, "Word raw base64");
    Check(parts[1]!["file_id"]!.ToString() == "file-1" && parts[2]!["file"]!["file_data"]!.ToString().StartsWith("data:application/pdf;base64,"), "cloud ID and PDF");
    Check(!SubQ.Inspect(mixed).Contains(raw), "Word inspector redaction");
    c.Files.Add(word);
    lib.Save(db, ref v);
    var loaded = lib.Load(out var ver);
    Check(loaded.Notes.Count == 3 && loaded.Chats[0].Files.Count == 6 && Encoding.UTF8.GetString(lib.Read(f)) == "content", "persist");
    db.Delete(c);
    lib.Save(db, ref v);
    Check(!tmp.EnumerateFiles("*.blob").Any() && db.Notes.Count == 2, "cleanup");
    try { lib.Save(loaded, ref ver); throw new Exception("conflict"); } catch (InvalidOperationException) { Check(true, "stale writer"); }
    Check(Chat.Tokens("abcd") == 1 && Chat.Tokens("日本語") > 1 && Math.Abs(SubQ.Cost(1000000, 500000, 1000000) - .555) < .000001, "estimate");
    var api = new SubQ(new HttpClient(new Fake()) { BaseAddress = new Uri("http://localhost") });
    List<Chunk> chunks = [];
    await foreach (var part in api.Stream(payload, default)) chunks.Add(part);
    Check(chunks[0].Trace == "" && chunks[0].Thinking && chunks[1].Text == "回答" && chunks[2].Usage.Contains("0.500000"), "SSE");
}
finally { tmp.Delete(true); }

class Fake : HttpMessageHandler
{
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct) => Task.FromResult(new HttpResponseMessage()
    {
        Content = new StringContent("""
        data: {"choices":[{"delta":{"reasoning":"rt1.0.test"}}]}
        data: {"choices":[{"delta":{"content":"回答"}}]}
        data: {"usage":{"completion_tokens":1000000}}
        data: [DONE]
        """)
    });
}
