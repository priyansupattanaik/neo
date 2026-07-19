using System.Runtime.InteropServices;

namespace Neo.WinCore;

internal static class NativeCapture
{
    private static readonly object Gate = new();
    private static CaptureSession? active;

    public static object Start(string? deviceId, int maxDurationMs)
    {
        lock (Gate)
        {
            if (active is not null) throw new InvalidOperationException("Audio capture is already active");
            active = new CaptureSession(deviceId, Math.Clamp(maxDurationMs, 1000, 900_000));
            try { active.Start(); return active.State(); }
            catch { active = null; throw; }
        }
    }

    public static object State() { lock (Gate) return active?.State() ?? new { active = false } as object; }

    public static object Stop(bool cancel)
    {
        CaptureSession session;
        lock (Gate) session = active ?? throw new InvalidOperationException("Audio capture is not active");
        try { return session.Stop(cancel); }
        finally { lock (Gate) active = null; }
    }

    private sealed class CaptureSession
    {
        private readonly string? requestedDeviceId;
        private readonly int maxDurationMs;
        private readonly ManualResetEventSlim ready = new(false);
        private readonly MemoryStream audio = new();
        private Thread? thread;
        private volatile bool stopping;
        private Exception? error;
        private string deviceId = "";
        private WaveFormat format;
        private byte[] formatBytes = Array.Empty<byte>();
        private long startedAt;
        private long frames;
        private long packets;
        private long silentPackets;

        public CaptureSession(string? deviceId, int maxDurationMs) { requestedDeviceId = deviceId; this.maxDurationMs = maxDurationMs; }
        public void Start()
        {
            thread = new Thread(Run) { IsBackground = true, Name = "Neo WASAPI Capture" };
            thread.SetApartmentState(ApartmentState.MTA);
            thread.Start();
            if (!ready.Wait(5000)) throw new TimeoutException("WASAPI capture initialization timed out");
            if (error is not null) throw new InvalidOperationException("WASAPI capture initialization failed", error);
        }

        public object State() => new { active = thread?.IsAlive == true && !stopping && error is null, deviceId, nativeSampleRate = format.SamplesPerSecond, nativeChannelCount = format.Channels, nativeFormatTag = format.FormatTag, nativeBitsPerSample = format.BitsPerSample, blockAlign = format.BlockAlign, elapsedMs = startedAt == 0 ? 0 : Environment.TickCount64 - startedAt, maxDurationMs, frames, packets, silentPackets, error = error?.Message };

        public object Stop(bool cancel)
        {
            stopping = true;
            if (thread is null || !thread.Join(5000)) throw new TimeoutException("WASAPI capture did not stop within 5 seconds");
            if (error is not null) throw new InvalidOperationException("WASAPI capture failed", error);
            if (cancel) return new { cancelled = true, byteLength = audio.Length, frames, packets, silentPackets };
            var path = Path.Combine(Path.GetTempPath(), $"neo-raw-{Guid.NewGuid():N}.wav");
            WriteWave(path);
            return new { cancelled = false, path, byteLength = audio.Length, wavByteLength = new FileInfo(path).Length, deviceId, nativeSampleRate = format.SamplesPerSecond, nativeChannelCount = format.Channels, nativeFormatTag = format.FormatTag, nativeBitsPerSample = format.BitsPerSample, blockAlign = format.BlockAlign, frames, packets, silentPackets, durationMs = format.SamplesPerSecond == 0 ? 0 : frames * 1000.0 / format.SamplesPerSecond };
        }

        private void Run()
        {
            IMMDeviceEnumerator? enumerator = null; IMMDevice? device = null; IAudioClient? client = null; IAudioCaptureClient? capture = null; nint mix = 0;
            try
            {
                enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
                if (string.IsNullOrWhiteSpace(requestedDeviceId)) Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(1, 2, out device));
                else Marshal.ThrowExceptionForHR(enumerator.GetDevice(requestedDeviceId, out device));
                Marshal.ThrowExceptionForHR(device.GetId(out var idPointer));
                try { deviceId = Marshal.PtrToStringUni(idPointer) ?? ""; } finally { Marshal.FreeCoTaskMem(idPointer); }
                var clientId = typeof(IAudioClient).GUID;
                Marshal.ThrowExceptionForHR(device.Activate(ref clientId, 23, 0, out var clientPointer));
                try { client = (IAudioClient)Marshal.GetObjectForIUnknown(clientPointer); } finally { Marshal.Release(clientPointer); }
                Marshal.ThrowExceptionForHR(client.GetMixFormat(out mix));
                format = Marshal.PtrToStructure<WaveFormat>(mix);
                var formatLength = 18 + format.ExtraSize;
                formatBytes = new byte[formatLength]; Marshal.Copy(mix, formatBytes, 0, formatLength);
                Marshal.ThrowExceptionForHR(client.Initialize(0, 0, 10_000_000, 0, mix, 0));
                var captureId = typeof(IAudioCaptureClient).GUID;
                Marshal.ThrowExceptionForHR(client.GetService(ref captureId, out var capturePointer));
                try { capture = (IAudioCaptureClient)Marshal.GetObjectForIUnknown(capturePointer); } finally { Marshal.Release(capturePointer); }
                Marshal.ThrowExceptionForHR(client.Start());
                startedAt = Environment.TickCount64; ready.Set();
                var buffer = Array.Empty<byte>();
                while (!stopping && Environment.TickCount64 - startedAt < maxDurationMs)
                {
                    Marshal.ThrowExceptionForHR(capture.GetNextPacketSize(out var packetFrames));
                    if (packetFrames == 0) { Thread.Sleep(5); continue; }
                    while (packetFrames > 0)
                    {
                        Marshal.ThrowExceptionForHR(capture.GetBuffer(out var data, out var readFrames, out var flags, out _, out _));
                        try
                        {
                            var length = checked((int)(readFrames * format.BlockAlign));
                            if (buffer.Length < length) buffer = new byte[length];
                            if ((flags & 2) != 0) { Array.Clear(buffer, 0, length); silentPackets++; }
                            else Marshal.Copy(data, buffer, 0, length);
                            audio.Write(buffer, 0, length); frames += readFrames; packets++;
                        }
                        finally { Marshal.ThrowExceptionForHR(capture.ReleaseBuffer(readFrames)); }
                        Marshal.ThrowExceptionForHR(capture.GetNextPacketSize(out packetFrames));
                    }
                }
                Marshal.ThrowExceptionForHR(client.Stop());
            }
            catch (Exception exception) { error = exception; ready.Set(); }
            finally
            {
                if (mix != 0) Marshal.FreeCoTaskMem(mix);
                if (capture is not null) Marshal.ReleaseComObject(capture);
                if (client is not null) Marshal.ReleaseComObject(client);
                if (device is not null) Marshal.ReleaseComObject(device);
                if (enumerator is not null) Marshal.ReleaseComObject(enumerator);
            }
        }

        private void WriteWave(string path)
        {
            using var file = File.Create(path); using var writer = new BinaryWriter(file);
            writer.Write("RIFF"u8); writer.Write(4 + 8 + formatBytes.Length + 8 + checked((int)audio.Length)); writer.Write("WAVE"u8);
            writer.Write("fmt "u8); writer.Write(formatBytes.Length); writer.Write(formatBytes);
            writer.Write("data"u8); writer.Write(checked((int)audio.Length)); audio.Position = 0; audio.CopyTo(file);
        }
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] private class MMDeviceEnumerator { }
    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")] private interface IMMDeviceEnumerator { [PreserveSig] int EnumAudioEndpoints(int flow, uint mask, out nint devices); [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice endpoint); [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device); [PreserveSig] int RegisterEndpointNotificationCallback(nint client); [PreserveSig] int UnregisterEndpointNotificationCallback(nint client); }
    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("D666063F-1587-4E43-81F1-B948E807363F")] private interface IMMDevice { [PreserveSig] int Activate(ref Guid id, uint context, nint parameters, out nint instance); [PreserveSig] int OpenPropertyStore(uint access, out nint store); [PreserveSig] int GetId(out nint id); [PreserveSig] int GetState(out uint state); }
    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2")] private interface IAudioClient { [PreserveSig] int Initialize(int mode, uint flags, long duration, long periodicity, nint format, nint session); [PreserveSig] int GetBufferSize(out uint frames); [PreserveSig] int GetStreamLatency(out long latency); [PreserveSig] int GetCurrentPadding(out uint frames); [PreserveSig] int IsFormatSupported(int mode, nint format, out nint closest); [PreserveSig] int GetMixFormat(out nint format); [PreserveSig] int GetDevicePeriod(out long normal, out long minimum); [PreserveSig] int Start(); [PreserveSig] int Stop(); [PreserveSig] int Reset(); [PreserveSig] int SetEventHandle(nint handle); [PreserveSig] int GetService(ref Guid id, out nint service); }
    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317")] private interface IAudioCaptureClient { [PreserveSig] int GetBuffer(out nint data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcPosition); [PreserveSig] int ReleaseBuffer(uint frames); [PreserveSig] int GetNextPacketSize(out uint frames); }
    [StructLayout(LayoutKind.Sequential, Pack = 2)] private struct WaveFormat { public ushort FormatTag; public ushort Channels; public uint SamplesPerSecond; public uint AverageBytesPerSecond; public ushort BlockAlign; public ushort BitsPerSample; public ushort ExtraSize; }
}
