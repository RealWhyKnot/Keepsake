using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Windows.System;

namespace Keepsake;

internal sealed class DesktopBridge : IDisposable
{
    private readonly VaultWindow _owner;
    private readonly CoreWebView2 _view;
    private readonly string _page;
    private readonly ServerConnection _server;
    private readonly WindowsHello _hello;
    private readonly SecretClipboard _clipboard = new();
    private readonly Dictionary<Guid, CancellationTokenSource> _pending = [];
    private bool _disposed;

    internal DesktopBridge(VaultWindow owner, CoreWebView2 view, string page, string folder, bool allowLoopback)
    {
        _owner = owner;
        _view = view;
        _page = page;
        _server = new ServerConnection(allowLoopback);
        _hello = new WindowsHello(folder);
        _view.WebMessageReceived += OnMessage;
    }

    internal void PostEvent(object message) => Reply(message);

    private async Task<object?> DispatchAsync(string action, JsonElement call, CancellationToken cancellationToken)
    {
        switch (action)
        {
            case "request":
                return await _server.SendAsync(call, cancellationToken);
            case "protect":
                return DeviceData.Protect(call.Text("text", 64 * 1024));
            case "unprotect":
                return DeviceData.Unprotect(call.Text("text", 128 * 1024));
            case "copy":
                _clipboard.Copy(call.Text("text", 1024 * 1024));
                break;
            case "clearClipboard":
                _clipboard.Clear();
                break;
            case "forget":
                _clipboard.Clear();
                _hello.Disable();
                break;
            case "helloStatus":
                return await _hello.StatusAsync(cancellationToken);
            case "enableHello":
                await _hello.EnableAsync(call.Text("payload", 64 * 1024), cancellationToken);
                break;
            case "unlockHello":
                return await _hello.UnlockAsync(cancellationToken);
            case "disableHello":
                _hello.Disable();
                break;
            case "autoType":
                await RunAutoTypeAsync(call, cancellationToken);
                break;
            case "focusWindow":
                _owner.FocusWindow();
                break;
            case "open":
                Uri address = ServerConnection.WebAddress(call.Text("url", 8192));
                if (!await Launcher.LaunchUriAsync(address).AsTask(cancellationToken))
                {
                    throw new InvalidOperationException("Couldn’t open the browser.");
                }

                break;
            case "save":
                await DeviceData.SaveAsync(_owner, call, cancellationToken);
                break;
            default:
                throw new InvalidDataException("Unknown device action.");
        }

        return null;
    }

    private async Task RunAutoTypeAsync(JsonElement call, CancellationToken cancellationToken)
    {
        string username = call.Text("username", 1024);
        string password = call.Text("password", 4096);
        string code = call.Text("code", 64);
        string? sequence = call.TryGetProperty("sequence", out JsonElement seqValue) && seqValue.ValueKind == JsonValueKind.String
            ? seqValue.GetString()
            : null;
        List<AutoType.Step> steps = AutoType.ParseSequence(sequence, username, password, code);
        await AutoType.TypeAsync(_owner.Handle, _owner.LastExternalWindow, steps, cancellationToken);
    }

    private void Reply(object message)
    {
        if (!_disposed && string.Equals(_view.Source, _page, StringComparison.Ordinal))
        {
            _view.PostWebMessageAsJson(JsonSerializer.Serialize(message));
        }
    }

    private static string Problem(Exception error) => error switch
    {
        HttpRequestException => "Can’t reach the server.",
        OperationCanceledException => "Cancelled.",
        CryptographicException => "Windows couldn’t open this account.",
        InvalidOperationException => error.Message,
        _ => "Windows couldn’t finish that request.",
    };

    private async void OnMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs eventArgs)
    {
        if (_disposed || !string.Equals(eventArgs.Source, _page, StringComparison.Ordinal) ||
            !string.Equals(_view.Source, _page, StringComparison.Ordinal))
        {
            return;
        }

        Guid id = Guid.Empty;
        try
        {
            string message = eventArgs.WebMessageAsJson;
            if (message.Length > 129 * 1024 * 1024)
            {
                throw new InvalidDataException("Device request too large.");
            }

            using var document = JsonDocument.Parse(message, new JsonDocumentOptions { MaxDepth = 4 });
            JsonElement call = document.RootElement;
            if (!Guid.TryParseExact(call.Text("id", 36), "D", out id))
            {
                return;
            }

            string action = call.Text("action", 32);
            if (!string.Equals(action, "save", StringComparison.Ordinal) && message.Length > 12 * 1024 * 1024)
            {
                throw new InvalidDataException("Device request too large.");
            }

            if (string.Equals(action, "cancel", StringComparison.Ordinal))
            {
                if (_pending.TryGetValue(id, out CancellationTokenSource? running))
                {
                    await running.CancelAsync();
                }

                return;
            }

            int seconds = action switch
            {
                "save" => 300,
                "enableHello" or "unlockHello" => 60,
                _ => 30,
            };
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(seconds));
            if (_pending.Count >= 32 || !_pending.TryAdd(id, deadline))
            {
                throw new InvalidOperationException("Too many device requests.");
            }

            await RunActionAsync(id, action, call, deadline.Token);
        }
        catch (Exception error) when (error is JsonException or ArgumentException or InvalidDataException or IOException or
            HttpRequestException or OperationCanceledException or UnauthorizedAccessException or COMException or InvalidOperationException or CryptographicException)
        {
            Reply(new { id, problem = Problem(error) });
        }
    }

    private async Task RunActionAsync(Guid id, string action, JsonElement call, CancellationToken cancellationToken)
    {
        try
        {
            object? value = await DispatchAsync(action, call, cancellationToken);
            if (!cancellationToken.IsCancellationRequested)
            {
                Reply(new { id, value });
            }
        }
        finally
        {
            _pending.Remove(id);
        }
    }

    internal void Lock()
    {
        _clipboard.Clear();
        foreach (CancellationTokenSource operation in _pending.Values.ToArray())
        {
            operation.Cancel();
        }
    }

    public void Dispose()
    {
        _disposed = true;
        _view.WebMessageReceived -= OnMessage;
        Lock();
        _server.Dispose();
        _clipboard.Dispose();
    }
}
