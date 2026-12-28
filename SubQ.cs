using System.Net.Http.Headers;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Playground;

public record Chunk(string Text = "", string Trace = "", string Usage = "", bool Thinking = false);

public class SubQ(HttpClient http)
{
    public bool Ready => http.DefaultRequestHeaders.Authorization != null;
    public string Endpoint => http.BaseAddress + "chat/completions";
    public async Task<JsonArray> List(string path) =>
        (await http.GetFromJsonAsync<JsonObject>(path))?["data"]?.AsArray() ?? [];

    static string FilePath(string id) => "files/" + Uri.EscapeDataString(id);
    public async Task Delete(string id)
    {
        using var response = await http.DeleteAsync(FilePath(id));
        response.EnsureSuccessStatusCode();
    }

    public async Task<string> Upload(Attachment file, byte[] bytes, CancellationToken ct)
    {
        using var form = new MultipartFormDataContent();
        var body = new ByteArrayContent(bytes);
        body.Headers.ContentType = new MediaTypeHeaderValue(file.Kind);
        form.Add(body, "file", Path.GetFileName(file.Name));
        form.Add(new StringContent("assistants"), "purpose");
        using var response = await http.PostAsync("files", form, ct);
        response.EnsureSuccessStatusCode();
        var info = await response.Content.ReadFromJsonAsync<JsonObject>(ct);
        var id = info?["id"]?.ToString() ?? throw new InvalidDataException();
        for (int i = 0; i < 20 && info?["status"]?.ToString() is not (null or "processed" or "error"); i++)
        {
            await Task.Delay(500, ct);
            info = await http.GetFromJsonAsync<JsonObject>(FilePath(id), ct);
        }
        if (info?["status"]?.ToString() is not (null or "processed")) throw new InvalidDataException("クラウド処理未完了。一覧を確認してください。");
        return id;
    }

    public static JsonObject Build(Chat chat, string system, Library library)
    {
        JsonArray messages = [];
        if (system.Length > 0) messages.Add(new JsonObject { ["role"] = "system", ["content"] = system });
        var files = chat.Files.Where(f => f.Enabled).ToList();
        foreach (var t in chat.Turns)
        {
            if (t.Role != "user" || files.Count == 0)
            {
                messages.Add(new JsonObject { ["role"] = t.Role, ["content"] = t.Content });
                continue;
            }
            JsonArray parts = [];
            var texts = files.Where(f => f.Kind == "text").Select(f =>
                $"===== FILE: {f.Name} =====\n{Encoding.UTF8.GetString(library.Read(f))}\n===== END FILE: {f.Name} =====");
            if (files.Any(f => f.Kind == "text"))
                parts.Add(new JsonObject { ["type"] = "text", ["text"] = "<attached_context>\n" + string.Join("\n\n", texts) + "\n</attached_context>" });
            foreach (var f in files.Where(f => f.Kind != "text"))
            {
                // Nested file parts on SubQ are PDF-only. Word requires raw Base64.
                if (f.Kind == "cloud")
                    parts.Add(new JsonObject { ["type"] = "file", ["file_id"] = f.Id });
                else if (f.Kind.StartsWith("image"))
                    parts.Add(new JsonObject { ["type"] = "image_url", ["image_url"] = new JsonObject { ["url"] = DataUrl(library, f) } });
                else if (f.Kind == "application/pdf")
                    parts.Add(new JsonObject
                    {
                        ["type"] = "file",
                        ["file"] = new JsonObject { ["filename"] = f.Name, ["file_data"] = DataUrl(library, f) }
                    });
                else
                    parts.Add(new JsonObject
                    {
                        ["type"] = "file", ["filename"] = f.Name,
                        ["file_data"] = Convert.ToBase64String(library.Read(f))
                    });
            }
            parts.Add(new JsonObject { ["type"] = "text", ["text"] = t.Content });
            messages.Add(new JsonObject { ["role"] = "user", ["content"] = parts });
            files.Clear();
        }
        JsonObject payload = new()
        {
            ["model"] = chat.Model,
            ["messages"] = messages,
            ["reasoning_effort"] = chat.Effort,
            ["stream"] = true,
            ["stream_options"] = new JsonObject { ["include_usage"] = true }
        };
        if (chat.Max > 0) payload["max_tokens"] = chat.Max;
        return payload;
    }
    public static string DataUrl(Library lib, Attachment f) =>
        $"data:{f.Kind};base64,{Convert.ToBase64String(lib.Read(f))}";

    public static string Inspect(JsonNode payload)
    {
        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream, new()
        {
            Indented = true,
            Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping
        }))
            WritePreview(writer, payload);
        return Encoding.UTF8.GetString(stream.ToArray());
    }

    // Trim before serialization to avoid a second copy of large attachments.
    static void WritePreview(Utf8JsonWriter writer, JsonNode? value)
    {
        switch (value)
        {
            case JsonObject obj:
                writer.WriteStartObject();
                foreach (var (name, child) in obj)
                {
                    writer.WritePropertyName(name);
                    if (name == "file_data") writer.WriteStringValue("[base64 omitted]");
                    else WritePreview(writer, child);
                }
                writer.WriteEndObject();
                break;
            case JsonArray array:
                writer.WriteStartArray();
                foreach (var item in array) WritePreview(writer, item);
                writer.WriteEndArray();
                break;
            case JsonValue v when v.TryGetValue<string>(out var s):
                writer.WriteStringValue(s.StartsWith("data:") ? "[base64 omitted]" : s.Length > 2000 ? s[..1200] + "…" : s);
                break;
            case null: writer.WriteNullValue(); break;
            default: value.WriteTo(writer); break;
        }
    }
    public static double Cost(int input, int cached, int output) =>
        (Math.Max(0, input - cached) * 0.1 + cached * 0.01 + output * 0.5) / 1e6;

    public async IAsyncEnumerable<Chunk> Stream(JsonObject payload, [EnumeratorCancellation] CancellationToken ct)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "chat/completions") { Content = JsonContent.Create(payload) };
        using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
        response.EnsureSuccessStatusCode();
        using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(ct));
        bool finished = false;
        while (await reader.ReadLineAsync(ct) is { } line)
        {
            if (!line.StartsWith("data:")) continue;
            var data = line[5..].Trim();
            if (data == "[DONE]") yield break;
            if (data.Length == 0) continue;
            var node = JsonNode.Parse(data)!;
            if (node["error"] != null) throw new InvalidDataException("SubQ がストリームエラーを返しました。");
            if (node["usage"] is { } u)
            {
                int input = (int?)u["prompt_tokens"] ?? 0, cached = (int?)u["prompt_tokens_details"]?["cached_tokens"] ?? 0;
                int output = (int?)u["completion_tokens"] ?? 0, reason = (int?)u["completion_tokens_details"]?["reasoning_tokens"] ?? 0;
                yield return new(Usage: $"入力 {input:N0} (cache {cached:N0}) · 出力 {output:N0} (推論 {reason:N0}) · ${Cost(input, cached, output):F6}");
            }
            if (node["choices"] is not JsonArray { Count: > 0 } choices) continue;
            finished |= choices[0]?["finish_reason"] != null;
            if (choices[0]?["delta"] is not JsonObject d) continue;
            var trace = (d["reasoning_content"] ?? d["reasoning"])?.ToString() ?? "";
            yield return new(d["content"]?.ToString() ?? "", trace.StartsWith("rt1.0.") ? "" : trace,
                Thinking: d.ContainsKey("reasoning") || trace.Length > 0);
        }
        if (!finished) throw new IOException("応答が途中で切断されました。");
    }
}
