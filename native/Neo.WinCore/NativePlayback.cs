using System.Media;

namespace Neo.WinCore;

internal static class NativePlayback
{
    private static readonly object Gate = new();
    private static SoundPlayer? player;
    private static MemoryStream? stream;

    public static object Play(byte[] pcm, int sampleRate, int channels)
    {
        if (pcm.Length == 0 || pcm.Length > 10 * 1024 * 1024 || pcm.Length % (channels * 2) != 0)
            throw new ArgumentException("PCM must be non-empty, aligned PCM16 and at most 10 MiB");
        if (sampleRate is < 8_000 or > 192_000 || channels is < 1 or > 2)
            throw new ArgumentException("sampleRate must be 8000-192000 and channels must be 1 or 2");
        lock (Gate)
        {
            Stop();
            stream = new MemoryStream(44 + pcm.Length);
            using (var writer = new BinaryWriter(stream, System.Text.Encoding.ASCII, leaveOpen: true))
            {
                writer.Write("RIFF"u8.ToArray()); writer.Write(36 + pcm.Length); writer.Write("WAVEfmt "u8.ToArray());
                writer.Write(16); writer.Write((short)1); writer.Write((short)channels); writer.Write(sampleRate);
                writer.Write(sampleRate * channels * 2); writer.Write((short)(channels * 2)); writer.Write((short)16);
                writer.Write("data"u8.ToArray()); writer.Write(pcm.Length); writer.Write(pcm);
            }
            stream.Position = 0;
            player = new SoundPlayer(stream); player.Load(); player.Play();
            return new { started = true, playing = true, pcmBytes = pcm.Length, sampleRate, channels };
        }
    }

    public static object PlayWav(byte[] wav)
    {
        if (wav.Length < 44 || wav.Length > 10 * 1024 * 1024 || !wav.AsSpan(0, 4).SequenceEqual("RIFF"u8) || !wav.AsSpan(8, 4).SequenceEqual("WAVE"u8))
            throw new ArgumentException("WAV must be a valid RIFF/WAVE file of at most 10 MiB");
        lock (Gate)
        {
            Stop(); stream = new MemoryStream(wav, writable: false);
            player = new SoundPlayer(stream); player.Load(); player.Play();
            return new { started = true, playing = true, wavBytes = wav.Length };
        }
    }

    public static object Stop()
    {
        lock (Gate)
        {
            var stopped = player is not null;
            player?.Stop(); player?.Dispose(); stream?.Dispose(); player = null; stream = null;
            return new { stopped, playing = false };
        }
    }
}
