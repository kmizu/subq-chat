using Playground;
using System.Diagnostics;
using System.Text;

static class Live
{
    public static async Task Run(string[] args)
    {
        if (File.Exists("../Playground.csproj")) Directory.SetCurrentDirectory("..");
        using var http = new AppSettings().Client();
        var api = new SubQ(http);
        if (!api.Ready || http.BaseAddress != new Uri("https://api.subq.ai/v1/"))
            throw new Exception("Live tests require SubQ credentials and the standard endpoint.");
        var tmp = Directory.CreateTempSubdirectory();
        try
        {
            var lib = new Library(tmp.FullName);
            var db = lib.Load(out var version);
            var c = db.Chats.Single();
            c.Effort = "low";
            c.Max = 1024;
            string Code() => Guid.NewGuid().ToString("N")[..10];
            var shared = Code(); var local = Code(); var text = Code(); var hidden = Code();
            db.Notes.AddRange([new($"共通ID={shared}", null), new($"専用ID={local}", c.Id), new($"無効ID={hidden}", null) { Enabled = false }]);
            c.Files.Add(lib.Import("資料.txt", Encoding.UTF8.GetBytes($"資料ID={text}")));
            lib.Save(db, ref version);
            db = lib.Load(out version);
            c = db.Chats.Single();
            int failed = 0;
            async Task Ask(string name, Chat chat, string prompt, string[] expected, string[] excluded)
            {
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(90));
                chat.Turns.Add(new("user", prompt));
                var payload = SubQ.Build(chat, db.Instructions(chat), lib);
                string result = "", usage = "";
                long first = -1, last = 0;
                int parts = 0;
                var sw = Stopwatch.StartNew();
                try
                {
                    await foreach (var chunk in api.Stream(payload, timeout.Token))
                    {
                        if (chunk.Text.Length > 0)
                        {
                            if (parts++ == 0) first = sw.ElapsedMilliseconds;
                            last = sw.ElapsedMilliseconds;
                            result += chunk.Text;
                        }
                        if (chunk.Usage != "") usage = chunk.Usage;
                    }
                    Console.WriteLine($"{name}: {parts} deltas {first}..{last}ms, {usage}");
                    if (parts == 0 || (name == "stream" && (parts < 2 || last <= first)) || expected.Any(x => !result.Contains(x, StringComparison.OrdinalIgnoreCase)) ||
                       excluded.Any(x => result.Contains(x, StringComparison.OrdinalIgnoreCase)) || usage == "")
                        throw new Exception("Unexpected content, stream or usage: " + result[..Math.Min(result.Length, 200)]);
                    Console.WriteLine("PASS " + name);
                }
                catch (Exception ex) { Console.WriteLine("FAIL " + name + " " + ex.Message); failed++; }
            }
            if (args.Length == 1 || args.Contains("memory"))
            {
                const string prompt = "共通ID、専用ID、資料ID、無効IDを順に1行ずつ出力してください。ないものは NONE と書き、値を推測しないでください。";
                await Ask("memory+text", c, prompt, [shared, local, text], [hidden]);
                await Ask("other chat", new() { Effort = "low", Max = 1024 }, prompt, [shared, "NONE"], [hidden, local, text]);
                await Ask("off", new() { Effort = "low", Max = 1024, Remember = false }, prompt, ["NONE"], [hidden, local, text, shared]);
            }
            foreach (var type in new[] { "pdf", "docx", "png" })
            {
                if (args.Length > 1 && !args.Contains(type)) continue;
                var id = Code();
                var bytes = type switch
                {
                    "pdf" => Fixtures.Pdf(id),
                    "docx" => Fixtures.Word(id),
                    _ => Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAE6SURBVHhe7cgxAQAADIOw+je9CUACHHmy7S5miLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKICyIuiLgg4oKIyQPPUYdyx1d12AAAAABJRU5ErkJggg==")
                };
                var file = lib.Import($"テスト.{type}", bytes);
                var doc = new Chat { Effort = "low", Max = 1024, Remember = false, Files = [file] };
                if (type == "png") await Ask(type, doc, "What color is the image? Use a short English sentence.", ["blue"], []);
                else await Ask(type, doc, "Please give the exact Document ID found in the attached file. Include the label.", [id], []);
            }
            if (args.Length == 1 || args.Contains("stream"))
                await Ask("stream", new() { Effort = "low", Max = 1024, Remember = false }, "Output 40 lines. Each line should consist of the line number from 1 to 40 followed by exactly the word Rainbow. No extra text.", ["Rainbow", "40"], []);
            if (args.Contains("cloud"))
                foreach (var extension in new[] { "docx", "pdf" })
                {
                    var id = Code();
                    var bytes = extension == "pdf" ? Fixtures.Pdf(id) : Fixtures.Word(id);
                    var file = lib.Import($"subq-smoke-{Guid.NewGuid():N}.{extension}", bytes);
                    using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(90));
                    var cloudId = await api.Upload(file, bytes, timeout.Token);
                    try
                    {
                        var available = await api.List("files");
                        if (!available.Any(f => f?["id"]?.ToString() == cloudId)) throw new Exception("Missing upload");
                        await Ask("cloud " + extension, new() { Effort = "low", Max = 1024, Remember = false, Files = [file with { Kind = "cloud", Id = cloudId }] },
                            "Return the exact Document ID in the attachment with the label.", [id], []);
                    }
                    finally
                    {
                        await api.Delete(cloudId);
                        Console.WriteLine("Deleted synthetic test upload");
                    }
                }
            if (failed > 0) Environment.ExitCode = 1;
        }
        finally { tmp.Delete(true); }
    }
}
