using System.Text.Json;
using System.Security.Cryptography;
using System.Text;

namespace Playground;

public class Workspace
{
    public List<Chat> Chats { get; set; } = [new()];
    public List<Note> Notes { get; set; } = [];
    public string? Selected { get; set; }
    public IEnumerable<Note> Visible(Chat c) => Notes.Where(n => n.Scope == null || n.Scope == c.Id)
        .OrderByDescending(n => n.Pinned);
    public string Instructions(Chat c) => string.Join("\n", new[] { c.System.Trim() }
        .Concat(Visible(c).Where(n => c.Remember && n.Enabled).Select(n => "記憶: " + n.Text))).Trim();
    public void Delete(Chat c)
    {
        Chats.Remove(c);
        Notes.RemoveAll(n => n.Scope == c.Id);
        if (Chats.Count == 0) Chats.Add(new());
        Selected = Chats[0].Id;
    }
}
public class Chat
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public string Title { get; set; } = "新しいチャット";
    public string Model { get; set; } = "subq-savant-latest";
    public string Effort { get; set; } = "high";
    public int Max { get; set; }
    public string System { get; set; } = "";
    public bool Remember { get; set; } = true;
    public List<Turn> Turns { get; set; } = [];
    public List<Attachment> Files { get; set; } = [];
    public int Estimate(string instructions, string draft) => Tokens(instructions) + Tokens(draft)
        + Turns.Sum(t => Tokens(t.Content)) + Files.Where(f => f.Enabled).Sum(f => f.Tokens);
    public static int Tokens(string s)
    {
        int step = Math.Max(1, s.Length / 20000), wide = 0;
        for (int i = 0; i < s.Length; i += step) if (s[i] > 127) wide++;
        int count = Math.Min(s.Length, wide * step);
        return (int)Math.Ceiling((s.Length - count) / 4d + count / 1.35);
    }
}
public record Turn(string Role, string Content, string Metrics = "", string Trace = "");
public record Note(string Text, string? Scope)
{
    public bool Enabled { get; set; } = true;
    public bool Pinned { get; set; }
}
public record Attachment(string Name, string Kind, long Size, int Tokens, string Id)
{
    public bool Enabled { get; set; } = true;
}
public class Library(string root)
{
    readonly object gate = new();
    long revision;
    string Index => Path.Combine(root, "workspace.json");

    public Workspace Load(out long version)
    {
        lock (gate)
        {
            Directory.CreateDirectory(root);
            version = revision;
            return File.Exists(Index) ? JsonSerializer.Deserialize<Workspace>(File.ReadAllBytes(Index))! : new();
        }
    }

    public void Save(Workspace state, ref long version)
    {
        lock (gate)
        {
            if (version != revision) throw new InvalidOperationException("別タブで変更されました。再読み込みしてください。");
            var obsolete = File.Exists(Index)
                ? JsonSerializer.Deserialize<Workspace>(File.ReadAllBytes(Index))!.Chats
                    .SelectMany(c => c.Files).Where(f => f.Kind != "cloud").Select(f => f.Id).ToHashSet()
                : new HashSet<string>();
            File.WriteAllBytes(Index + ".tmp", JsonSerializer.SerializeToUtf8Bytes(state));
            File.Move(Index + ".tmp", Index, true);
            version = ++revision;
            var used = state.Chats.SelectMany(c => c.Files).Select(f => f.Id).ToHashSet();
            foreach (var id in obsolete.Except(used)) File.Delete(PathFor(id));
        }
    }

    string PathFor(string id) => Path.Combine(root, Convert.ToHexString(Convert.FromHexString(id)) + ".blob");
    public byte[] Read(Attachment f) => File.ReadAllBytes(PathFor(f.Id));

    public static bool Allowed(string path) => !path.Replace('\\', '/').Split('/').Any(s =>
        s.StartsWith('.') || s.ToLowerInvariant() is "node_modules" or "bin" or "obj" or "venv" or "build"
        or "dist" or "out" or "target" or "__pycache__" or "coverage" or "id_rsa" or "id_ed25519"
        or "credentials" or "secrets.json" || Path.GetExtension(s).ToLowerInvariant() is ".pem" or ".key" or ".pfx" or ".p12");

    public Attachment Import(string name, byte[] bytes)
    {
        if (!Allowed(name) || bytes.Length is 0 or > 52428800) throw new InvalidDataException();
        var kind = Path.GetExtension(name).ToLowerInvariant() switch
        {
            ".png" => "image/png",
            ".jpeg" or ".jpg" => "image/jpeg",
            ".webp" => "image/webp",
            ".pdf" => "application/pdf",
            ".doc" => "application/msword",
            ".docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            _ => "text"
        };
        int tokens = bytes.Length / 4 + 1;
        if (kind == "text")
        {
            if (bytes.Contains((byte)0)) throw new InvalidDataException();
            tokens = Chat.Tokens(new UTF8Encoding(false, true).GetString(bytes));
        }
        if (kind.StartsWith("image"))
        {
            if (bytes.Length > 10485760) throw new InvalidDataException();
            tokens = 1200;
        }
        var id = Convert.ToHexString(SHA256.HashData(bytes));
        lock (gate)
        {
            if (!File.Exists(PathFor(id)))
            {
                var path = PathFor(id);
                File.WriteAllBytes(path + ".tmp", bytes);
                File.Move(path + ".tmp", path, true);
            }
        }
        return new(name, kind, bytes.Length, tokens, id);
    }
}
