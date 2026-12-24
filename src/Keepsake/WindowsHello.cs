using System.Security.Cryptography;
using System.Text;
using Windows.Security.Credentials.UI;

namespace Keepsake;

internal sealed class WindowsHello
{
    private static readonly byte[] Entropy = "keepsake/v1/windows-hello"u8.ToArray();
    private readonly string _filePath;

    internal WindowsHello(string folder)
    {
        Directory.CreateDirectory(folder);
        _filePath = Path.Combine(folder, "hello.bin");
    }

    internal bool IsEnabled => File.Exists(_filePath);

    internal async Task<object> StatusAsync(CancellationToken cancellationToken)
    {
        bool isAvailable = await IsAvailableAsync(cancellationToken);
        return new { isAvailable, isEnabled = isAvailable && IsEnabled };
    }

    internal static async Task<bool> IsAvailableAsync(CancellationToken cancellationToken)
    {
        UserConsentVerifierAvailability availability = await UserConsentVerifier.CheckAvailabilityAsync().AsTask(cancellationToken);
        return availability == UserConsentVerifierAvailability.Available;
    }

    internal async Task EnableAsync(string payload, CancellationToken cancellationToken)
    {
        if (!await IsAvailableAsync(cancellationToken))
        {
            throw new InvalidOperationException("Windows Hello isn’t set up on this PC.");
        }

        UserConsentVerificationResult result = await UserConsentVerifier
            .RequestVerificationAsync("Enable Windows Hello for Keepsake")
            .AsTask(cancellationToken);
        if (result != UserConsentVerificationResult.Verified)
        {
            throw new OperationCanceledException("Windows Hello verification was cancelled.", cancellationToken);
        }

        SealToFile(_filePath, payload);
    }

    internal async Task<string> UnlockAsync(CancellationToken cancellationToken)
    {
        if (!IsEnabled)
        {
            throw new InvalidOperationException("Windows Hello unlock isn’t enabled.");
        }

        UserConsentVerificationResult result = await UserConsentVerifier
            .RequestVerificationAsync("Unlock Keepsake")
            .AsTask(cancellationToken);
        return result != UserConsentVerificationResult.Verified
            ? throw new OperationCanceledException("Windows Hello verification was cancelled.", cancellationToken)
            : UnsealFromFile(_filePath);
    }

    internal void Disable() => ClearFile(_filePath);

    internal static void SealToFile(string path, string payload)
    {
        if (string.IsNullOrEmpty(payload) || payload.Length > 64 * 1024)
        {
            throw new InvalidDataException("Invalid Windows Hello key payload.");
        }

        byte[] plain = Encoding.UTF8.GetBytes(payload);
        string? directory = Path.GetDirectoryName(path);
        if (!string.IsNullOrEmpty(directory))
        {
            Directory.CreateDirectory(directory);
        }

        string temporary = Path.Combine(directory ?? AppContext.BaseDirectory, Path.GetRandomFileName());
        bool created = false;
        try
        {
            byte[] sealedBytes = ProtectedData.Protect(plain, Entropy, DataProtectionScope.CurrentUser);
            using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                created = true;
                output.Write(sealedBytes, 0, sealedBytes.Length);
                output.Flush(flushToDisk: true);
            }

            File.Move(temporary, path, overwrite: true);
            created = false;
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plain);
            if (created && File.Exists(temporary))
            {
                File.Delete(temporary);
            }
        }
    }

    internal static string UnsealFromFile(string path)
    {
        if (!File.Exists(path))
        {
            throw new InvalidOperationException("Windows Hello unlock isn’t enabled.");
        }

        byte[] sealedBytes = File.ReadAllBytes(path);
        byte[] plain = ProtectedData.Unprotect(sealedBytes, Entropy, DataProtectionScope.CurrentUser);
        try
        {
            return Encoding.UTF8.GetString(plain);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plain);
        }
    }

    internal static void ClearFile(string path)
    {
        if (File.Exists(path))
        {
            File.Delete(path);
        }
    }
}
