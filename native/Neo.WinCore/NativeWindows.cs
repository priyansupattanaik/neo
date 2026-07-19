using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;

namespace Neo.WinCore;

internal static class NativeWindows
{
    [StructLayout(LayoutKind.Sequential)] internal struct Point { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)] private struct MouseInput { public int Dx; public int Dy; public uint MouseData; public uint Flags; public uint Time; public nint ExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] private struct KeyboardInput { public ushort Vk; public ushort Scan; public uint Flags; public uint Time; public nint ExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] private struct InputUnion { [FieldOffset(0)] public MouseInput Mouse; [FieldOffset(0)] public KeyboardInput Keyboard; }
    [StructLayout(LayoutKind.Sequential)] private struct Input { public uint Type; public InputUnion Data; }

    [DllImport("user32.dll", SetLastError = true)] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int virtualKey);
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(nint hwnd, StringBuilder text, int count);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint hwnd, out uint processId);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(nint hwnd);
    [DllImport("user32.dll")] private static extern bool IsWindow(nint hwnd);
    private delegate bool EnumWindowsProc(nint hwnd, nint parameter);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, nint parameter);
    [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(nint hwnd);
    [DllImport("user32.dll")] private static extern bool ShowWindow(nint hwnd, int command);
    [DllImport("user32.dll")] private static extern bool IsIconic(nint hwnd);
    [DllImport("user32.dll")] private static extern bool BringWindowToTop(nint hwnd);
    [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint attach, uint attachTo, bool enable);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();

    private const uint InputMouse = 0;
    private const uint InputKeyboard = 1;
    private const uint KeyUp = 0x0002;
    private const uint Unicode = 0x0004;
    private const uint LeftDown = 0x0002;
    private const uint LeftUp = 0x0004;

    internal static bool IsKeyDown(ushort virtualKey) => (GetAsyncKeyState(virtualKey) & 0x8000) != 0;
    internal static nint ForegroundHandle() => GetForegroundWindow();

    public static object ListWindows()
    {
        var windows = new List<object>();
        _ = EnumWindows((hwnd, parameter) =>
        {
            if (!IsWindowVisible(hwnd)) return true;
            var title = new StringBuilder(1024);
            _ = GetWindowText(hwnd, title, title.Capacity);
            if (title.Length == 0) return true;
            _ = GetWindowThreadProcessId(hwnd, out var processId);
            string processName;
            try { processName = Process.GetProcessById((int)processId).ProcessName; } catch { return true; }
            windows.Add(new { hwnd = $"0x{hwnd:X}", processId, processName, title = title.ToString() });
            return windows.Count < 256;
        }, 0);
        return new { windows, count = windows.Count };
    }
    public static object ForegroundWindow()
    {
        var hwnd = GetForegroundWindow();
        if (hwnd == 0) return new { hwnd = "0", processId = 0u, processName = "", title = "", visible = false };
        _ = GetWindowThreadProcessId(hwnd, out var processId);
        var title = new StringBuilder(1024);
        _ = GetWindowText(hwnd, title, title.Capacity);
        string processName;
        try { processName = Process.GetProcessById((int)processId).ProcessName; } catch { processName = ""; }
        return new { hwnd = $"0x{hwnd:X}", processId, processName, title = title.ToString(), visible = IsWindowVisible(hwnd) };
    }

    public static object FocusWindowHandle(string hwndText, int timeoutMs)
    {
        var value = hwndText.Trim();
        if (value.StartsWith("0x", StringComparison.OrdinalIgnoreCase)) value = value[2..];
        if (!long.TryParse(value, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var raw) || raw <= 0)
            throw new ArgumentException("hwnd must be a positive hexadecimal window handle");
        var hwnd = (nint)raw;
        var deadline = Environment.TickCount64 + Math.Clamp(timeoutMs, 0, 10_000);
        do
        {
            if (!IsWindow(hwnd) || !IsWindowVisible(hwnd)) break;
            _ = GetWindowThreadProcessId(hwnd, out var processId);
            var title = new StringBuilder(1024);
            _ = GetWindowText(hwnd, title, title.Capacity);
            string processName;
            try { using var process = Process.GetProcessById((int)processId); processName = process.ProcessName; }
            catch { processName = ""; }
            if (ForceForeground(hwnd))
            {
                var observed = GetForegroundWindow();
                return new { focused = observed == hwnd, hwnd = $"0x{hwnd:X}", observedHwnd = $"0x{observed:X}", processId, processName, title = title.ToString() };
            }
            if (Environment.TickCount64 >= deadline) break;
            Thread.Sleep(100);
        } while (true);
        return new { focused = false, hwnd = $"0x{hwnd:X}", observedHwnd = $"0x{GetForegroundWindow():X}", processId = 0u, processName = "", title = "" };
    }
    public static object FocusWindow(string processName, IReadOnlyList<string> titleHints, int timeoutMs)
    {
        processName = processName.Trim().Replace(".exe", "", StringComparison.OrdinalIgnoreCase);
        var hints = titleHints.Where(hint => !string.IsNullOrWhiteSpace(hint)).Select(hint => hint.Trim()).ToArray();
        if (processName.Length == 0 && hints.Length == 0) throw new ArgumentException("processName or titleHints is required");
        var deadline = Environment.TickCount64 + Math.Clamp(timeoutMs, 0, 10_000);
        do
        {
            var candidate = Process.GetProcesses()
                .Select(process => Candidate(process, processName, hints))
                .Where(value => value is not null)
                .OrderByDescending(value => value!.Value.Score)
                .FirstOrDefault();
            if (candidate is not null && ForceForeground(candidate.Value.Hwnd))
            {
                var observed = GetForegroundWindow();
                return new { focused = observed == candidate.Value.Hwnd, hwnd = $"0x{candidate.Value.Hwnd:X}", observedHwnd = $"0x{observed:X}", processId = candidate.Value.ProcessId, processName = candidate.Value.ProcessName, title = candidate.Value.Title };
            }
            if (Environment.TickCount64 >= deadline) break;
            Thread.Sleep(100);
        } while (true);
        return new { focused = false, hwnd = "0", observedHwnd = $"0x{GetForegroundWindow():X}", processId = 0, processName = "", title = "" };
    }

    private static (nint Hwnd, int ProcessId, string ProcessName, string Title, int Score)? Candidate(Process process, string processName, IReadOnlyList<string> hints)
    {
        try
        {
            var hwnd = process.MainWindowHandle;
            var title = process.MainWindowTitle;
            if (hwnd == 0 || string.IsNullOrWhiteSpace(title)) return null;
            var score = 0;
            if (processName.Length > 0 && process.ProcessName.Equals(processName, StringComparison.OrdinalIgnoreCase)) score += 50;
            else if (processName.Length > 0 && process.ProcessName.Contains(processName, StringComparison.OrdinalIgnoreCase)) score += 20;
            foreach (var hint in hints) if (title.Contains(hint, StringComparison.OrdinalIgnoreCase)) score += 30;
            return score > 0 ? (hwnd, process.Id, process.ProcessName, title, score) : null;
        }
        catch { return null; }
        finally { process.Dispose(); }
    }

    private static bool ForceForeground(nint hwnd)
    {
        if (hwnd == 0) return false;
        if (IsIconic(hwnd)) _ = ShowWindow(hwnd, 9);
        var foreground = GetForegroundWindow();
        var foregroundThread = GetWindowThreadProcessId(foreground, out _);
        var targetThread = GetWindowThreadProcessId(hwnd, out _);
        var currentThread = GetCurrentThreadId();
        try
        {
            if (foregroundThread != 0 && foregroundThread != targetThread)
            {
                _ = AttachThreadInput(currentThread, foregroundThread, true);
                _ = AttachThreadInput(currentThread, targetThread, true);
            }
            _ = BringWindowToTop(hwnd);
            return SetForegroundWindow(hwnd) || GetForegroundWindow() == hwnd;
        }
        finally
        {
            if (foregroundThread != 0 && foregroundThread != targetThread)
            {
                _ = AttachThreadInput(currentThread, targetThread, false);
                _ = AttachThreadInput(currentThread, foregroundThread, false);
            }
        }
    }
    public static Point Cursor()
    {
        if (!GetCursorPos(out var point)) throw new Win32Exception(Marshal.GetLastWin32Error(), "GetCursorPos failed");
        return point;
    }

    public static object Move(IReadOnlyList<Point> points, int sleepMs, bool click, bool doubleClick)
    {
        if (points.Count == 0) throw new ArgumentException("points must not be empty");
        foreach (var point in points)
        {
            if (!SetCursorPos(point.X, point.Y)) throw new Win32Exception(Marshal.GetLastWin32Error(), "SetCursorPos failed");
            if (sleepMs > 0) Thread.Sleep(sleepMs);
        }
        if (click) Click(doubleClick);
        var final = Cursor();
        return new { x = final.X, y = final.Y, clicked = click, doubleClicked = click && doubleClick };
    }

    public static void Click(bool doubleClick)
    {
        SendLeftClick();
        if (doubleClick) { Thread.Sleep(55); SendLeftClick(); }
    }

    public static void SendText(string text)
    {
        if (text.Length > 32_768) throw new ArgumentException("text exceeds 32768 UTF-16 code units");
        var inputs = new List<Input>(text.Length * 2);
        foreach (var character in text)
        {
            inputs.Add(new Input { Type = InputKeyboard, Data = new InputUnion { Keyboard = new KeyboardInput { Scan = character, Flags = Unicode } } });
            inputs.Add(new Input { Type = InputKeyboard, Data = new InputUnion { Keyboard = new KeyboardInput { Scan = character, Flags = Unicode | KeyUp } } });
        }
        Send(inputs);
    }

    public static void SendHotkey(IReadOnlyList<ushort> keys)
    {
        if (keys.Count is < 1 or > 8) throw new ArgumentException("keys must contain 1 to 8 virtual-key codes");
        var inputs = new List<Input>(keys.Count * 2);
        foreach (var key in keys) inputs.Add(new Input { Type = InputKeyboard, Data = new InputUnion { Keyboard = new KeyboardInput { Vk = key } } });
        for (var index = keys.Count - 1; index >= 0; index--) inputs.Add(new Input { Type = InputKeyboard, Data = new InputUnion { Keyboard = new KeyboardInput { Vk = keys[index], Flags = KeyUp } } });
        Send(inputs);
    }

    private static void Send(IReadOnlyCollection<Input> inputs)
    {
        if (inputs.Count == 0) return;
        var array = inputs.ToArray();
        if (SendInput((uint)array.Length, array, Marshal.SizeOf<Input>()) != array.Length)
            throw new Win32Exception(Marshal.GetLastWin32Error(), "SendInput failed");
    }
    private static void SendLeftClick()
    {
        var inputs = new[] {
            new Input { Type = InputMouse, Data = new InputUnion { Mouse = new MouseInput { Flags = LeftDown } } },
            new Input { Type = InputMouse, Data = new InputUnion { Mouse = new MouseInput { Flags = LeftUp } } },
        };
        if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<Input>()) != inputs.Length)
            throw new Win32Exception(Marshal.GetLastWin32Error(), "SendInput failed");
    }
}
