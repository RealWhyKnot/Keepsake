using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Keepsake;

internal static class DeviceData
{
    internal static string Text(this JsonElement input, string name, int limit)
    {
        return input.ValueKind != JsonValueKind.Object || !input.TryGetProperty(name, out JsonElement value) ||
            value.ValueKind != JsonValueKind.String || value.GetString() is not { } text || text.Length > limit
            ? throw new InvalidDataException("Invalid device request.")
            : text;
    }

    private static byte[] FromBase64(string text)
    {
        byte[] bytes = new byte[text.Length / 4 * 3];
        if (!Convert.TryFromBase64String(text, bytes, out int count))
        {
            throw new InvalidDataException("Invalid file data.");
        }

        Array.Resize(ref bytes, count);
        return bytes;
    }

    internal static string Protect(string text)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(text);
        try
        {
            return Convert.ToBase64String(ProtectedData.Protect(bytes, optionalEntropy: null, DataProtectionScope.CurrentUser));
        }
        finally
        {
            CryptographicOperations.ZeroMemory(bytes);
        }
    }

    internal static string Unprotect(string value)
    {
        byte[] bytes = ProtectedData.Unprotect(FromBase64(value), optionalEntropy: null, DataProtectionScope.CurrentUser);
        try
        {
            return Encoding.UTF8.GetString(bytes);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(bytes);
        }
    }

    internal static async Task SaveAsync(IWin32Window owner, JsonElement call, CancellationToken cancellationToken)
    {
        string name = call.Text("name", 64);
        string filter = name switch
        {
            "keepsake.kdbx" => "KeePass database (*.kdbx)|*.kdbx",
            "keepsake-recovery-sheet.txt" => "Recovery sheet (*.txt)|*.txt",
            _ => throw new InvalidDataException("Unknown file type."),
        };
        using var dialog = new SaveFileDialog { FileName = name, Filter = filter, AddExtension = true, RestoreDirectory = true };
        await Task.Yield();
        cancellationToken.ThrowIfCancellationRequested();
        if (dialog.ShowDialog(owner) != DialogResult.OK)
        {
            throw new OperationCanceledException(cancellationToken);
        }

        cancellationToken.ThrowIfCancellationRequested();
        string temporary = Path.Combine(Path.GetDirectoryName(dialog.FileName)!, Path.GetRandomFileName());
        byte[] bytes = FromBase64(call.Text("data", 128 * 1024 * 1024));
        bool created = false;
        try
        {
            await using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 8192, FileOptions.Asynchronous))
            {
                created = true;
                await output.WriteAsync(bytes, cancellationToken);
                await output.FlushAsync(cancellationToken);
            }

            cancellationToken.ThrowIfCancellationRequested();
            File.Move(temporary, dialog.FileName, overwrite: true);
            created = false;
        }
        finally
        {
            CryptographicOperations.ZeroMemory(bytes);
            if (created)
            {
                File.Delete(temporary);
            }
        }
    }
}
