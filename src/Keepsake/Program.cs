using System.Runtime.InteropServices;
using Microsoft.VisualBasic.ApplicationServices;

[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32 | DllImportSearchPath.AssemblyDirectory)]

namespace Keepsake;

internal sealed class Program : WindowsFormsApplicationBase
{
    private Program()
    {
        IsSingleInstance = true;
        EnableVisualStyles = true;
    }

    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        AppDomain.CurrentDomain.UnhandledException += (_, eventArgs) => AppLog.Write(eventArgs.ExceptionObject.GetType());
        TaskScheduler.UnobservedTaskException += (_, eventArgs) =>
        {
            AppLog.Write(eventArgs.Exception.GetType());
            eventArgs.SetObserved();
        };
        Application.ThreadException += (_, eventArgs) =>
        {
            AppLog.Write(eventArgs.Exception.GetType());
            Application.Exit();
        };
        new Program().Run([]);
    }

    protected override void OnCreateMainForm() => MainForm = new VaultWindow(AppLog.DataFolder);

    protected override void OnStartupNextInstance(StartupNextInstanceEventArgs eventArgs)
    {
        eventArgs.BringToForeground = true;
        base.OnStartupNextInstance(eventArgs);
    }
}
