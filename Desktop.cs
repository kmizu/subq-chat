using System.Drawing;
using System.Windows.Forms;
using Microsoft.AspNetCore.Components.WebView.WindowsForms;

namespace SubQChat;

internal static class Desktop
{
    const string Title = "SubQ Chat";

    [STAThread]
    static void Main()
    {
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.ThreadException += (_, e) => ShowError(e.Exception);
        try
        {
            Directory.SetCurrentDirectory(Path.GetDirectoryName(Environment.ProcessPath!)!);
            var data = Path.GetFullPath(Environment.GetEnvironmentVariable("SUBQ_CHAT_DATA") ?? Environment.GetEnvironmentVariable("PLAYGROUND_DATA") ?? ".data");
            string instance = @"Local\SubQ-" + Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
                System.Text.Encoding.UTF8.GetBytes(data.ToUpperInvariant())));
            using var activate = new EventWaitHandle(false, EventResetMode.AutoReset, instance, out bool first);
            if (!first)
            {
                activate.Set();
                return;
            }

            var settings = new AppSettings();
            using var http = settings.Client();
            var services = new ServiceCollection();
            services.AddWindowsFormsBlazorWebView();
            services.AddSingleton(new Library(data));
            services.AddSingleton(new SubQ(http));
            // This desktop entry point owns the only service provider.
#pragma warning disable ASP0000
            using var provider = services.BuildServiceProvider();
#pragma warning restore ASP0000
            using var window = new Form
            {
                Text = Title,
                Icon = Icon.ExtractAssociatedIcon(Environment.ProcessPath!),
                StartPosition = FormStartPosition.CenterScreen,
                AutoScaleMode = AutoScaleMode.Dpi,
                MinimumSize = new Size(480, 480),
                Size = new Size(Math.Min(Screen.PrimaryScreen!.WorkingArea.Width, 1220),
                    Math.Min(Screen.PrimaryScreen.WorkingArea.Height, 850)),
                BackColor = Color.FromArgb(253, 252, 251)
            };
            var view = new BlazorWebView { Dock = DockStyle.Fill };
            view.BlazorWebViewInitializing += (_, e) =>
                e.UserDataFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "SubQ Chat", "WebView2");
            view.BlazorWebViewInitialized += (_, e) =>
            {
                var core = e.WebView.CoreWebView2;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsSwipeNavigationEnabled = false;
                core.NewWindowRequested += (_, request) => request.Handled = true;
            };
            view.RootComponents.Add<Workbench>("#app");
            view.HostPage = Path.Combine(AppContext.BaseDirectory, "wwwroot", "index.html");
            view.Services = provider;
            window.Controls.Add(view);

            using var timer = new System.Windows.Forms.Timer { Interval = 300 };
            timer.Tick += (_, _) =>
            {
                if (!activate.WaitOne(0)) return;
                if (window.WindowState == FormWindowState.Minimized) window.WindowState = FormWindowState.Normal;
                window.Activate();
            };
            timer.Start();
            Application.Run(window);
        }
        catch (Exception ex) { ShowError(ex); }
    }

    static void ShowError(Exception ex) => MessageBox.Show(ex.GetBaseException().Message,
        Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
}
