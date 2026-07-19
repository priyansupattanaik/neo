using System.Runtime.InteropServices;

namespace Neo.WinCore;

internal static class NativeWinEvents
{
    private const uint EventSystemForeground = 0x0003;
    private const uint WineventOutofcontext = 0x0000;
    private static readonly WinEventDelegate Callback = OnEvent;
    private static IntPtr hook;
    private static long eventCount;
    private static IntPtr lastHwnd;

    public static object Subscribe()
    {
        if (hook == IntPtr.Zero) hook = SetWinEventHook(EventSystemForeground, EventSystemForeground, IntPtr.Zero, Callback, 0, 0, WineventOutofcontext);
        if (hook == IntPtr.Zero) throw new InvalidOperationException("SetWinEventHook failed");
        return new { subscribed = true, eventCount = Interlocked.Read(ref eventCount), lastHwnd = lastHwnd.ToInt64() };
    }

    public static object Unsubscribe()
    {
        var stopped = hook != IntPtr.Zero;
        if (stopped) UnhookWinEvent(hook);
        hook = IntPtr.Zero;
        return new { subscribed = false, stopped, eventCount = Interlocked.Read(ref eventCount) };
    }

    private static void OnEvent(IntPtr _, uint __, IntPtr hwnd, int ___, int ____, uint _____, uint ______)
    {
        lastHwnd = hwnd; Interlocked.Increment(ref eventCount);
    }

    private delegate void WinEventDelegate(IntPtr hook, uint eventType, IntPtr hwnd, int objectId, int childId, uint threadId, uint time);
    [DllImport("user32.dll")] private static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WinEventDelegate callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] private static extern bool UnhookWinEvent(IntPtr hook);
}
