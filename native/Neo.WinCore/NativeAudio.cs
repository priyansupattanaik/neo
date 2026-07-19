using System.Runtime.InteropServices;
using System.Runtime.Versioning;

namespace Neo.WinCore;

[SupportedOSPlatform("windows")]
internal static class NativeAudio
{
    private const int Capture = 1;
    private const uint Active = 1;
    private static readonly PropertyKey FriendlyName = new(new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"), 14);

    public static object ListDevices()
    {
        var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
        IMMDeviceCollection? collection = null;
        IMMDevice? defaultConsole = null;
        IMMDevice? defaultCommunications = null;
        try
        {
            Marshal.ThrowExceptionForHR(enumerator.EnumAudioEndpoints(Capture, Active, out collection));
            _ = enumerator.GetDefaultAudioEndpoint(Capture, 0, out defaultConsole);
            _ = enumerator.GetDefaultAudioEndpoint(Capture, 2, out defaultCommunications);
            var consoleId = defaultConsole is null ? "" : DeviceId(defaultConsole);
            var communicationsId = defaultCommunications is null ? "" : DeviceId(defaultCommunications);
            Marshal.ThrowExceptionForHR(collection.GetCount(out var count));
            var devices = new List<object>();
            for (uint index = 0; index < count; index++)
            {
                Marshal.ThrowExceptionForHR(collection.Item(index, out var device));
                try
                {
                    var id = DeviceId(device);
                    _ = device.GetState(out var state);
                    devices.Add(new { id, name = FriendlyDeviceName(device), state, isDefaultConsole = id == consoleId, isDefaultCommunications = id == communicationsId });
                }
                finally { Marshal.ReleaseComObject(device); }
            }
            return new { count = devices.Count, defaultConsoleId = consoleId, defaultCommunicationsId = communicationsId, devices };
        }
        finally
        {
            if (defaultCommunications is not null) Marshal.ReleaseComObject(defaultCommunications);
            if (defaultConsole is not null) Marshal.ReleaseComObject(defaultConsole);
            if (collection is not null) Marshal.ReleaseComObject(collection);
            Marshal.ReleaseComObject(enumerator);
        }
    }

    private static string DeviceId(IMMDevice device)
    {
        Marshal.ThrowExceptionForHR(device.GetId(out var pointer));
        try { return Marshal.PtrToStringUni(pointer) ?? ""; }
        finally { Marshal.FreeCoTaskMem(pointer); }
    }

    private static string FriendlyDeviceName(IMMDevice device)
    {
        Marshal.ThrowExceptionForHR(device.OpenPropertyStore(0, out var store));
        try
        {
            var key = FriendlyName;
            Marshal.ThrowExceptionForHR(store.GetValue(ref key, out var value));
            try { return value.VariantType == 31 ? Marshal.PtrToStringUni(value.Pointer) ?? "" : ""; }
            finally { _ = PropVariantClear(ref value); }
        }
        finally { Marshal.ReleaseComObject(store); }
    }

    [DllImport("ole32.dll")] private static extern int PropVariantClear(ref PropVariant value);

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] private class MMDeviceEnumerator { }
    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
    private interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int flow, uint stateMask, out IMMDeviceCollection devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice endpoint);
        [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
        [PreserveSig] int RegisterEndpointNotificationCallback(nint client);
        [PreserveSig] int UnregisterEndpointNotificationCallback(nint client);
    }
    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E")]
    private interface IMMDeviceCollection
    {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int Item(uint index, out IMMDevice device);
    }
    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("D666063F-1587-4E43-81F1-B948E807363F")]
    private interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid interfaceId, uint context, nint activationParams, out nint instance);
        [PreserveSig] int OpenPropertyStore(uint access, out IPropertyStore properties);
        [PreserveSig] int GetId(out nint id);
        [PreserveSig] int GetState(out uint state);
    }
    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
    private interface IPropertyStore
    {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int GetAt(uint index, out PropertyKey key);
        [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
        [PreserveSig] int SetValue(ref PropertyKey key, ref PropVariant value);
        [PreserveSig] int Commit();
    }
    [StructLayout(LayoutKind.Sequential)] private struct PropertyKey { public Guid FormatId; public uint PropertyId; public PropertyKey(Guid formatId, uint propertyId) { FormatId = formatId; PropertyId = propertyId; } }
    [StructLayout(LayoutKind.Explicit, Size = 24)] private struct PropVariant { [FieldOffset(0)] public ushort VariantType; [FieldOffset(8)] public nint Pointer; }
}
