using System.Globalization;
using System.Runtime.InteropServices;

namespace Keepsake;

internal static partial class AutoType
{
    internal const string DefaultSequence = "{USERNAME}{TAB}{PASSWORD}{ENTER}";
    internal const int HotkeyId = 0x4B53;
    private const uint ModAlt = 0x0001;
    private const uint ModControl = 0x0002;
    private const uint ModNoRepeat = 0x4000;
    private const uint VkA = 0x41;
    private const ushort VkBack = 0x08;
    private const ushort VkTab = 0x09;
    private const ushort VkReturn = 0x0D;
    private const ushort VkShift = 0x10;
    private const ushort VkControl = 0x11;
    private const ushort VkMenu = 0x12;
    private const ushort VkEscape = 0x1B;
    private const ushort VkSpace = 0x20;
    private const uint InputKeyboard = 1;
    private const uint KeyEventKeyUp = 0x0002;
    private const uint KeyEventUnicode = 0x0004;
    private const int MaxSequenceLength = 256;
    private const int MaxTotalCharacters = 4096;
    private const int MaxDelayMs = 5000;

    internal enum StepKind
    {
        Text,
        VirtualKey,
        Delay,
    }

    internal readonly record struct Step(StepKind Kind, string Text, ushort VirtualKey, int DelayMs);

    internal static List<Step> ParseSequence(string? rawSequence, string username, string password, string code)
    {
        string sequence = string.IsNullOrWhiteSpace(rawSequence) ? DefaultSequence : rawSequence;
        if (sequence.Length > MaxSequenceLength)
        {
            throw new InvalidDataException("Auto-type sequence is too long.");
        }

        var steps = new List<Step>();
        int charBudget = 0;
        int index = 0;
        while (index < sequence.Length)
        {
            if (sequence[index] == '{')
            {
                if (index + 1 < sequence.Length && sequence[index + 1] == '{')
                {
                    AddTextStep(steps, "{", ref charBudget);
                    index += 2;
                    continue;
                }

                int end = sequence.IndexOf('}', index + 1);
                if (end < 0)
                {
                    throw new InvalidDataException("Unclosed auto-type token.");
                }

                string token = sequence.Substring(index + 1, end - index - 1).Trim();
                AddTokenStep(steps, token, username, password, code, ref charBudget);
                index = end + 1;
                continue;
            }

            if (sequence[index] == '}' && index + 1 < sequence.Length && sequence[index + 1] == '}')
            {
                AddTextStep(steps, "}", ref charBudget);
                index += 2;
                continue;
            }

            int nextSpecial = sequence.IndexOfAny(['{', '}'], index);
            int length = nextSpecial < 0 ? sequence.Length - index : nextSpecial - index;
            if (length == 0)
            {
                throw new InvalidDataException("Unexpected closing brace in auto-type sequence.");
            }

            AddTextStep(steps, sequence.Substring(index, length), ref charBudget);
            index += length;
        }

        return steps;
    }

    private static void AddTextStep(List<Step> steps, string text, ref int charBudget)
    {
        if (text.Length == 0)
        {
            return;
        }

        charBudget += text.Length;
        if (charBudget > MaxTotalCharacters)
        {
            throw new InvalidDataException("Auto-type payload is too long.");
        }

        steps.Add(new Step(StepKind.Text, text, 0, 0));
    }

    private static void AddTokenStep(List<Step> steps, string token, string username, string password, string code, ref int charBudget)
    {
        string upper = token.ToUpperInvariant();
        if (upper.StartsWith("DELAY ", StringComparison.Ordinal))
        {
            string number = upper[6..].Trim();
            if (!int.TryParse(number, NumberStyles.None, CultureInfo.InvariantCulture, out int delayMs) || delayMs > MaxDelayMs)
            {
                throw new InvalidDataException("Invalid auto-type delay.");
            }

            steps.Add(new Step(StepKind.Delay, string.Empty, 0, delayMs));
            return;
        }

        switch (upper)
        {
            case "USERNAME":
                AddTextStep(steps, username, ref charBudget);
                break;
            case "PASSWORD":
                AddTextStep(steps, password, ref charBudget);
                break;
            case "TOTP":
                AddTextStep(steps, code, ref charBudget);
                break;
            case "TAB":
                steps.Add(new Step(StepKind.VirtualKey, string.Empty, VkTab, 0));
                break;
            case "ENTER":
                steps.Add(new Step(StepKind.VirtualKey, string.Empty, VkReturn, 0));
                break;
            case "SPACE":
                steps.Add(new Step(StepKind.VirtualKey, string.Empty, VkSpace, 0));
                break;
            case "BACKSPACE":
            case "BS":
                steps.Add(new Step(StepKind.VirtualKey, string.Empty, VkBack, 0));
                break;
            default:
                throw new InvalidDataException("Unknown auto-type token.");
        }
    }

    internal static nint CurrentForegroundWindow() => GetForegroundWindow();

    internal static bool RegisterGlobalHotkey(nint handle) =>
        RegisterHotKey(handle, HotkeyId, ModControl | ModAlt | ModNoRepeat, VkA);

    internal static void UnregisterGlobalHotkey(nint handle) => _ = UnregisterHotKey(handle, HotkeyId);

    internal static string ReadWindowTitle(nint handle)
    {
        if (handle == 0 || !IsWindow(handle))
        {
            return string.Empty;
        }

        int length = GetWindowTextLengthW(handle);
        if (length <= 0)
        {
            return string.Empty;
        }

        int capacity = Math.Min(length + 1, 512);
        char[] buffer = new char[capacity];
        int copied = GetWindowTextW(handle, buffer, capacity);
        return copied > 0 ? new string(buffer, 0, copied) : string.Empty;
    }

    internal static async Task TypeAsync(nint selfWindow, nint targetWindow, IReadOnlyList<Step> steps, CancellationToken cancellationToken)
    {
        if (targetWindow == 0 || targetWindow == selfWindow || !IsWindow(targetWindow) || !IsWindowVisible(targetWindow))
        {
            throw new InvalidOperationException("Switch to the target app before using auto-type.");
        }

        await FocusTargetAsync(targetWindow, cancellationToken);
        await WaitForModifiersReleasedAsync(targetWindow, cancellationToken);
        foreach (Step step in steps)
        {
            EnsureCanContinue(targetWindow, cancellationToken);
            if (step.Kind == StepKind.Delay)
            {
                await DelaySafelyAsync(targetWindow, step.DelayMs, cancellationToken);
            }
            else if (step.Kind == StepKind.VirtualKey)
            {
                SendVirtualKey(step.VirtualKey);
            }
            else
            {
                await SendUnicodeTextAsync(targetWindow, step.Text, cancellationToken);
            }
        }
    }

    private static async Task FocusTargetAsync(nint targetWindow, CancellationToken cancellationToken)
    {
        if (GetForegroundWindow() != targetWindow)
        {
            _ = SetForegroundWindow(targetWindow);
            for (int attempt = 0; attempt < 20; attempt++)
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (GetForegroundWindow() == targetWindow)
                {
                    break;
                }

                await Task.Delay(25, cancellationToken);
            }
        }

        if (GetForegroundWindow() != targetWindow)
        {
            throw new InvalidOperationException("Couldn’t focus the target window for auto-type.");
        }
    }

    private static async Task WaitForModifiersReleasedAsync(nint targetWindow, CancellationToken cancellationToken)
    {
        for (int attempt = 0; attempt < 60; attempt++)
        {
            EnsureCanContinue(targetWindow, cancellationToken);
            if (!IsKeyDown(VkControl) && !IsKeyDown(VkMenu) && !IsKeyDown(VkShift))
            {
                return;
            }

            await Task.Delay(25, cancellationToken);
        }
    }

    private static async Task DelaySafelyAsync(nint targetWindow, int delayMs, CancellationToken cancellationToken)
    {
        int remaining = delayMs;
        while (remaining > 0)
        {
            EnsureCanContinue(targetWindow, cancellationToken);
            int slice = Math.Min(remaining, 50);
            await Task.Delay(slice, cancellationToken);
            remaining -= slice;
        }
    }

    private static async Task SendUnicodeTextAsync(nint targetWindow, string text, CancellationToken cancellationToken)
    {
        foreach (char unit in text)
        {
            EnsureCanContinue(targetWindow, cancellationToken);
            SendUnicodeUnit(unit);
            await Task.Delay(5, cancellationToken);
        }
    }

    private static void EnsureCanContinue(nint targetWindow, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (IsKeyDown(VkEscape))
        {
            throw new OperationCanceledException("Auto-type cancelled.", cancellationToken);
        }

        if (GetForegroundWindow() != targetWindow)
        {
            throw new InvalidOperationException("Auto-type stopped because the active window changed.");
        }
    }

    private static bool IsKeyDown(ushort virtualKey) => (GetAsyncKeyState(virtualKey) & 0x8000) != 0;

    private static void SendVirtualKey(ushort virtualKey)
    {
        Input[] batch =
        [
            new Input { Type = InputKeyboard, Data = new InputUnion { Keyboard = new KeyboardInput { Vk = virtualKey } } },
            new Input { Type = InputKeyboard, Data = new InputUnion { Keyboard = new KeyboardInput { Vk = virtualKey, Flags = KeyEventKeyUp } } },
        ];
        uint sent = SendInput((uint)batch.Length, batch, Marshal.SizeOf<Input>());
        if (sent != batch.Length)
        {
            throw new InvalidOperationException("Windows blocked keystroke injection into this window.");
        }
    }

    private static void SendUnicodeUnit(char unit)
    {
        Input[] batch =
        [
            new Input { Type = InputKeyboard, Data = new InputUnion { Keyboard = new KeyboardInput { Scan = unit, Flags = KeyEventUnicode } } },
            new Input { Type = InputKeyboard, Data = new InputUnion { Keyboard = new KeyboardInput { Scan = unit, Flags = KeyEventUnicode | KeyEventKeyUp } } },
        ];
        uint sent = SendInput((uint)batch.Length, batch, Marshal.SizeOf<Input>());
        if (sent != batch.Length)
        {
            throw new InvalidOperationException("Windows blocked keystroke injection into this window.");
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Input
    {
        public uint Type;
        public InputUnion Data;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion
    {
        [FieldOffset(0)]
        public MouseInput Mouse;

        [FieldOffset(0)]
        public KeyboardInput Keyboard;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MouseInput
    {
        public int Dx;
        public int Dy;
        public uint MouseData;
        public uint Flags;
        public uint Time;
        public nint ExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KeyboardInput
    {
        public ushort Vk;
        public ushort Scan;
        public uint Flags;
        public uint Time;
        public nint ExtraInfo;
    }

    [LibraryImport("user32.dll")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static partial nint GetForegroundWindow();

    [LibraryImport("user32.dll")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool SetForegroundWindow(nint hWnd);

    [LibraryImport("user32.dll")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool IsWindow(nint hWnd);

    [LibraryImport("user32.dll")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool IsWindowVisible(nint hWnd);

    [LibraryImport("user32.dll")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static partial short GetAsyncKeyState(int vKey);

    [LibraryImport("user32.dll")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static partial int GetWindowTextLengthW(nint hWnd);

    [LibraryImport("user32.dll", StringMarshalling = StringMarshalling.Utf16)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static partial int GetWindowTextW(nint hWnd, [Out] char[] lpString, int nMaxCount);

    [LibraryImport("user32.dll")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    private static partial uint SendInput(uint nInputs, [In] Input[] pInputs, int cbSize);

    [LibraryImport("user32.dll")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool RegisterHotKey(nint hWnd, int id, uint fsModifiers, uint vk);

    [LibraryImport("user32.dll")]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool UnregisterHotKey(nint hWnd, int id);
}
