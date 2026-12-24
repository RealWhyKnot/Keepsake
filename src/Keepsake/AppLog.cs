using System.Diagnostics;

namespace Keepsake;

internal static class AppLog
{
    internal static string DataFolder { get; } = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Keepsake");

    internal static void Write(Type failure)
    {
        try
        {
            Directory.CreateDirectory(DataFolder);
            var file = new FileInfo(Path.Combine(DataFolder, "errors.log"));
            if (file.Exists && file.Length >= 64 * 1024)
            {
                File.Move(file.FullName, file.FullName + ".previous", overwrite: true);
            }

            File.AppendAllText(file.FullName, FormattableString.Invariant($"{DateTimeOffset.UtcNow:O} error={failure.Name}{Environment.NewLine}"));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Trace.TraceError("Couldn't write the app log.");
        }
    }
}
