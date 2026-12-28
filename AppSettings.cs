using System.Net.Http.Headers;

namespace Playground;

public sealed class AppSettings
{
    readonly Dictionary<string, string> env = new();

    public AppSettings()
    {
        if (!File.Exists(".env")) return;
        foreach (var line in File.ReadLines(".env"))
        {
            var pair = line.Trim().Split('=', 2);
            if (pair.Length == 2 && !pair[0].StartsWith('#'))
                env[pair[0].Trim()] = pair[1].Split(" #")[0].Trim().Trim('"', '\'');
        }
    }

    string Setting(string name, string fallback) =>
        Environment.GetEnvironmentVariable(name) ?? env.GetValueOrDefault(name, fallback);

    public int Port => int.Parse(Setting("PORT", "7860"));

    public HttpClient Client()
    {
        var api = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false })
        {
            BaseAddress = new Uri(Setting("SUBQ_BASE_URL", "https://api.subq.ai/v1").TrimEnd('/') + "/"),
            Timeout = TimeSpan.FromMinutes(30)
        };
        var key = Setting("SUBQ_API_KEY", "").Trim();
        if (key.Length > 0 && key != "your_subq_api_key_here")
            api.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", key);
        return api;
    }
}
