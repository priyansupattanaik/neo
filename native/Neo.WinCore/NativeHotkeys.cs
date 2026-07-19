namespace Neo.WinCore;

internal static class NativeHotkeys
{
    internal sealed record Registration(string Id, ushort[] Keys, bool Down = false);
    private static readonly object Gate = new();
    private static Dictionary<string, Registration> registrations = new(StringComparer.Ordinal);

    public static object Register(IReadOnlyList<Registration> values)
    {
        if (values.Count is < 1 or > 16) throw new ArgumentException("hotkeys must contain 1 to 16 registrations");
        var next = new Dictionary<string, Registration>(StringComparer.Ordinal);
        foreach (var value in values)
        {
            if (string.IsNullOrWhiteSpace(value.Id) || value.Id.Length > 64) throw new ArgumentException("hotkey id must contain 1 to 64 characters");
            if (value.Keys.Length is < 1 or > 8 || value.Keys.Any(key => key is < 1 or > 255)) throw new ArgumentException("hotkey keys must contain 1 to 8 virtual-key values from 1 to 255");
            if (!next.TryAdd(value.Id, value with { Down = IsDown(value.Keys) })) throw new ArgumentException($"duplicate hotkey id: {value.Id}");
        }
        lock (Gate) registrations = next;
        return new { registered = next.Count, ids = next.Keys.ToArray() };
    }

    public static object Poll()
    {
        var events = new List<object>();
        lock (Gate)
        {
            foreach (var pair in registrations.ToArray())
            {
                var down = IsDown(pair.Value.Keys);
                if (down != pair.Value.Down) events.Add(new { id = pair.Key, type = down ? "down" : "up", down, timestampMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() });
                registrations[pair.Key] = pair.Value with { Down = down };
            }
        }
        return new { events };
    }

    public static object Unregister()
    {
        int count;
        lock (Gate) { count = registrations.Count; registrations.Clear(); }
        return new { unregistered = count };
    }

    private static bool IsDown(IEnumerable<ushort> keys) => keys.All(NativeWindows.IsKeyDown);
}
