using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

namespace Keepsake;

internal sealed class VaultWindow : Form
{
    private const int WmActivate = 0x0006;
    private const int WmHotkey = 0x0312;
    private readonly WebView2 _browser = new() { Dock = DockStyle.Fill, AllowExternalDrop = false };
    private readonly string _folder;
    private readonly string _profile;
    private readonly bool _allowLoopback;
    private readonly CancellationTokenSource _closing = new();
    private DesktopBridge? _bridge;
    private bool _hotkeyRegistered;

    internal VaultWindow(string folder, bool allowLoopback = false)
    {
        _folder = folder;
        _profile = Path.Combine(folder, "Profile");
        _allowLoopback = allowLoopback;
        Text = "Keepsake";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        MinimumSize = new Size(400, 410);
        ClientSize = new Size(1180, 760);
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        Controls.Add(_browser);
        Load += OnWindowLoad;
        SystemEvents.SessionSwitch += OnSessionSwitch;
        SystemEvents.PowerModeChanged += OnPowerModeChanged;
    }

    private async void OnWindowLoad(object? sender, EventArgs eventArgs)
    {
        try
        {
            Bounds = OpeningBounds(Size, Screen.FromControl(this).WorkingArea);
            await StartAsync(_closing.Token);
        }
        catch (OperationCanceledException) when (_closing.IsCancellationRequested)
        {
            return;
        }
        catch (Exception error) when (error is WebView2RuntimeNotFoundException or COMException or InvalidOperationException or TimeoutException or IOException or UnauthorizedAccessException)
        {
            AppLog.Write(error.GetType());
            _browser.Hide();
            Controls.Add(new Label
            {
                Dock = DockStyle.Fill,
                TextAlign = ContentAlignment.MiddleCenter,
                Text = "Keepsake couldn’t start. Install Microsoft Edge WebView2 and reopen the app.",
            });
        }
    }

    internal static Rectangle OpeningBounds(Size preferred, Rectangle area)
    {
        int width = Math.Min(preferred.Width, area.Width);
        int height = Math.Min(preferred.Height, area.Height);
        return new Rectangle(area.Left + ((area.Width - width) / 2), area.Top + ((area.Height - height) / 2), width, height);
    }

    internal async Task StartAsync(CancellationToken cancellationToken)
    {
        var timeout = TimeSpan.FromSeconds(30);
        CoreWebView2Environment environment = await CoreWebView2Environment.CreateAsync(userDataFolder: _profile).WaitAsync(timeout, cancellationToken);
        await _browser.EnsureCoreWebView2Async(environment).WaitAsync(timeout, cancellationToken);
        CoreWebView2 view = _browser.CoreWebView2;
        CoreWebView2Settings settings = view.Settings;
        settings.AreDevToolsEnabled = false;
        settings.AreHostObjectsAllowed = false;
        settings.AreBrowserAcceleratorKeysEnabled = false;
        settings.AreDefaultContextMenusEnabled = false;
        settings.AreDefaultScriptDialogsEnabled = false;
        settings.IsGeneralAutofillEnabled = false;
        settings.IsPasswordAutosaveEnabled = false;
        settings.IsStatusBarEnabled = false;
        string host = _allowLoopback ? "localhost" : "keepsake.localhost";
        string page = $"https://{host}/app.html";
        view.SetVirtualHostNameToFolderMapping(host, Path.Combine(AppContext.BaseDirectory, "client"), CoreWebView2HostResourceAccessKind.Deny);
        view.NavigationStarting += (_, args) => args.Cancel = !string.Equals(args.Uri, page, StringComparison.Ordinal);
        view.NavigationCompleted += (_, args) =>
        {
            if (args.IsSuccess && string.Equals(view.Source, page, StringComparison.Ordinal))
            {
                _browser.Visible = true;
            }
        };
        view.FrameNavigationStarting += (_, args) => args.Cancel = true;
        view.NewWindowRequested += (_, args) => args.Handled = true;
        view.DownloadStarting += (_, args) => args.Cancel = true;
        view.PermissionRequested += (_, args) => args.State = CoreWebView2PermissionState.Deny;
        view.ProcessFailed += OnProcessFailed;
        _bridge = new DesktopBridge(this, view, page, _folder, _allowLoopback);
        view.Navigate(page);
    }

    internal nint LastExternalWindow { get; private set; }

    internal void FocusWindow()
    {
        if (WindowState == FormWindowState.Minimized)
        {
            WindowState = FormWindowState.Normal;
        }

        Activate();
    }

    protected override void OnHandleCreated(EventArgs eventArgs)
    {
        base.OnHandleCreated(eventArgs);
        if (!_allowLoopback)
        {
            _hotkeyRegistered = AutoType.RegisterGlobalHotkey(Handle);
        }
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == WmActivate)
        {
            int state = (int)(message.WParam.ToInt64() & 0xFFFF);
            if (state != 0 && message.LParam != 0 && message.LParam != Handle)
            {
                LastExternalWindow = message.LParam;
            }
        }
        else if (message.Msg == WmHotkey && message.WParam == AutoType.HotkeyId)
        {
            nint active = AutoType.CurrentForegroundWindow();
            if (active != 0 && active != Handle)
            {
                LastExternalWindow = active;
                string title = AutoType.ReadWindowTitle(active);
                if (!string.IsNullOrWhiteSpace(title))
                {
                    _bridge?.PostEvent(new { @event = "autoTypeHotkey", windowTitle = title });
                }
            }
        }

        base.WndProc(ref message);
    }

    private void OnProcessFailed(object? sender, CoreWebView2ProcessFailedEventArgs eventArgs)
    {
        if (eventArgs.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited or CoreWebView2ProcessFailedKind.RenderProcessExited)
        {
            _bridge?.Lock();
            Close();
        }
    }

    private void OnSessionSwitch(object sender, SessionSwitchEventArgs eventArgs)
    {
        if (eventArgs.Reason is SessionSwitchReason.SessionLock or SessionSwitchReason.RemoteDisconnect or SessionSwitchReason.ConsoleDisconnect)
        {
            LockVault();
        }
    }

    private void OnPowerModeChanged(object sender, PowerModeChangedEventArgs eventArgs)
    {
        if (eventArgs.Mode == PowerModes.Suspend)
        {
            LockVault();
        }
    }

    internal void LockVault()
    {
        if (!IsHandleCreated || IsDisposed || _bridge == null)
        {
            return;
        }

        if (InvokeRequired)
        {
            BeginInvoke(LockVault);
            return;
        }

        _browser.Visible = false;
        _bridge.Lock();
        _browser.Reload();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !_closing.IsCancellationRequested)
        {
            if (_hotkeyRegistered && IsHandleCreated)
            {
                AutoType.UnregisterGlobalHotkey(Handle);
                _hotkeyRegistered = false;
            }

            SystemEvents.SessionSwitch -= OnSessionSwitch;
            SystemEvents.PowerModeChanged -= OnPowerModeChanged;
            _closing.Cancel();
            _bridge?.Dispose();
            _browser.Dispose();
            _closing.Dispose();
        }

        base.Dispose(disposing);
    }
}
