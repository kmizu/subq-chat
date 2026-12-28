using SubQChat;

var builder = WebApplication.CreateBuilder(args);
builder.WebHost.UseStaticWebAssets();

var settings = new AppSettings();
var host = $"http://127.0.0.1:{settings.Port}";
var api = settings.Client();
builder.Services.AddSingleton(new SubQ(api));
builder.Services.AddSingleton(new Library(Environment.GetEnvironmentVariable("SUBQ_CHAT_DATA") ?? Environment.GetEnvironmentVariable("PLAYGROUND_DATA") ?? ".data"));
builder.Services.AddRazorComponents().AddInteractiveServerComponents()
    .AddHubOptions(o => o.MaximumReceiveMessageSize = 2 * 1024 * 1024);
var app = builder.Build();
app.Use(async (ctx, next) =>
{
    var request = ctx.Request;
    if ("http://" + request.Host != host || (request.Headers.Origin.Count > 0 && request.Headers.Origin != host)
        || request.Headers["Sec-Fetch-Site"] == "cross-site")
    {
        ctx.Response.StatusCode = 403;
        return;
    }
    ctx.Response.Headers.ContentSecurityPolicy = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'";
    await next();
});
app.MapStaticAssets();

app.UseAntiforgery();
app.MapRazorComponents<App>().AddInteractiveServerRenderMode();
app.Run(host);
