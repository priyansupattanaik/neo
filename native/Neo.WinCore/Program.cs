using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using System.Runtime.Versioning;

using Neo.WinCore;

[assembly: SupportedOSPlatform("windows")]

if (args.Contains("--self-test", StringComparer.OrdinalIgnoreCase))
{
    return RunSelfTest();
}

Console.WriteLine(JsonSerializer.Serialize(new { service = "Neo.WinCore", protocolVersion = Protocol.Version, pipe = Protocol.PipeName, state = "starting" }));
var stopping = false;
while (!stopping)
{
    await using var pipe = new NamedPipeServerStream(
        Protocol.PipeName,
        PipeDirection.InOut,
        1,
        PipeTransmissionMode.Byte,
        PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
    await pipe.WaitForConnectionAsync();
    using var reader = new StreamReader(pipe, Encoding.UTF8, false, 4096, leaveOpen: true);
    await using var writer = new StreamWriter(pipe, new UTF8Encoding(false), 4096, leaveOpen: true) { AutoFlush = true };
    while (pipe.IsConnected && !stopping)
    {
        var line = await reader.ReadLineAsync();
        if (line is null) break;
        var response = Protocol.Process(line, out var shutdown);
        await writer.WriteLineAsync(response);
        stopping = shutdown;
    }
}
NativeWinEvents.Unsubscribe();
NativePlayback.Stop();
NativeSpeech.Shutdown();
return 0;

static int RunSelfTest()
{
    var failures = 0;
    Check("health", "{\"protocolVersion\":1,\"requestId\":\"a\",\"command\":\"health\",\"payload\":{}}", true, null);
    Check("malformed", "{", false, "malformed_json");
    Check("version", "{\"protocolVersion\":2,\"requestId\":\"b\",\"command\":\"health\"}", false, "protocol_mismatch");
    Check("unsupported", "{\"protocolVersion\":1,\"requestId\":\"c\",\"command\":\"run_command\"}", false, "unsupported_command");
    return failures == 0 ? 0 : 1;

    void Check(string name, string request, bool success, string? errorCode)
    {
        var response = Protocol.Process(request, out _);
        using var json = JsonDocument.Parse(response);
        var root = json.RootElement;
        var passed = root.GetProperty("success").GetBoolean() == success &&
            (errorCode is null || root.GetProperty("structuredError").GetProperty("code").GetString() == errorCode);
        Console.WriteLine($"{(passed ? "PASS" : "FAIL")}  {name}");
        if (!passed) failures++;
    }
}
