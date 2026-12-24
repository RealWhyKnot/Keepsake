using System.Runtime.InteropServices;
using Windows.ApplicationModel.DataTransfer;
using Clipboard = Windows.ApplicationModel.DataTransfer.Clipboard;
using Timer = System.Windows.Forms.Timer;

namespace Keepsake;

internal sealed class SecretClipboard : IDisposable
{
    private readonly Timer _timer = new() { Interval = 30_000 };
    private string? _marker;

    internal SecretClipboard()
    {
        _timer.Tick += OnTick;
    }

    internal void Copy(string text)
    {
        var data = new DataPackage();
        string marker = Guid.NewGuid().ToString("N");
        data.Properties.Title = marker;
        data.SetText(text);
        var options = new ClipboardContentOptions
        {
            IsAllowedInHistory = false,
            IsRoamable = false,
        };
        if (!Clipboard.SetContentWithOptions(data, options))
        {
            throw new InvalidOperationException("Clipboard busy.");
        }

        _marker = marker;
        _timer.Stop();
        _timer.Start();
    }

    private void OnTick(object? sender, EventArgs eventArgs) => Clear();

    internal void Clear()
    {
        if (_marker == null)
        {
            return;
        }

        try
        {
            if (string.Equals(Clipboard.GetContent().Properties.Title, _marker, StringComparison.Ordinal))
            {
                Clipboard.Clear();
            }

            _marker = null;
            _timer.Stop();
        }
        catch (COMException error)
        {
            AppLog.Write(error.GetType());
        }
    }

    public void Dispose()
    {
        Clear();
        _timer.Dispose();
    }
}
