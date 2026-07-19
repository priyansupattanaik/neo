using System.Runtime.InteropServices;

namespace Neo.WinCore;

internal static class NativeSpeech
{
    private static readonly object Gate = new();
    private static object? voice;
    private static string currentText = "";
    private static long startedAt;

    public static object Speak(string text, int rate, int volume)
    {
        text = string.Join(" ", text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        if (text.Length == 0) return new { started = false, speaking = false };
        if (text.Length > 10_000) throw new ArgumentException("text exceeds 10,000 characters");
        lock (Gate)
        {
            dynamic synth = Voice();
            _ = synth.Speak("", 3); // async + purge existing speech
            synth.Rate = Math.Clamp(rate, -10, 10);
            synth.Volume = Math.Clamp(volume, 0, 100);
            currentText = text;
            startedAt = Environment.TickCount64;
            _ = synth.Speak(text, 1); // asynchronous; pipe remains responsive for cancellation
            return new { started = true, speaking = true, textLength = text.Length, rate = (int)synth.Rate, volume = (int)synth.Volume };
        }
    }

    public static object State()
    {
        lock (Gate)
        {
            if (voice is null) return new { speaking = false, elapsedMs = 0L, textLength = 0 };
            dynamic synth = voice;
            var speaking = false;
            try { speaking = (int)synth.Status.RunningState == 2; } catch { }
            if (!speaking) currentText = "";
            return new { speaking, elapsedMs = startedAt == 0 ? 0 : Environment.TickCount64 - startedAt, textLength = currentText.Length };
        }
    }

    public static object Stop()
    {
        lock (Gate)
        {
            if (voice is not null) { dynamic synth = voice; _ = synth.Speak("", 3); }
            var stopped = currentText.Length > 0;
            currentText = "";
            return new { stopped, speaking = false };
        }
    }

    private static object Voice()
    {
        if (voice is not null) return voice;
        var type = Type.GetTypeFromProgID("SAPI.SpVoice") ?? throw new InvalidOperationException("Windows SAPI voice is unavailable");
        voice = Activator.CreateInstance(type) ?? throw new InvalidOperationException("Could not create Windows SAPI voice");
        return voice;
    }

    public static void Shutdown()
    {
        lock (Gate)
        {
            Stop();
            if (voice is not null && Marshal.IsComObject(voice)) Marshal.FinalReleaseComObject(voice);
            voice = null;
        }
    }
}
