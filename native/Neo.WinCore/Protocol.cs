using System.Diagnostics;
using System.Text.Json;
using System.Runtime.Versioning;

namespace Neo.WinCore;

[SupportedOSPlatform("windows")]
internal static class Protocol
{
    public const int Version = 1;
    /** Default when no --pipe arg; Electron passes a PID-scoped name. */
    public const string DefaultPipeName = "neo-wincore-v1";
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public static string Process(string line, out bool shutdown)
    {
        shutdown = false;
        var timer = Stopwatch.StartNew();
        string requestId = "unknown";
        try
        {
            using var document = JsonDocument.Parse(line);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return Error(requestId, "invalid_request", "Request must be a JSON object.", timer);
            if (root.TryGetProperty("requestId", out var id) && id.ValueKind == JsonValueKind.String) requestId = id.GetString() ?? "unknown";
            if (!root.TryGetProperty("protocolVersion", out var version) || version.ValueKind != JsonValueKind.Number || version.GetInt32() != Version)
                return Error(requestId, "protocol_mismatch", $"protocolVersion must equal {Version}.", timer);
            if (!root.TryGetProperty("command", out var commandElement) || commandElement.ValueKind != JsonValueKind.String)
                return Error(requestId, "invalid_request", "command must be a string.", timer);

            var command = commandElement.GetString();
            object result;
            switch (command)
            {
                case "health":
                    result = new { protocolVersion = Version, service = "Neo.WinCore", processId = Environment.ProcessId, runtime = Environment.Version.ToString() };
                    break;
                case "get_foreground_window":
                    result = NativeWindows.ForegroundWindow();
                    break;
                case "list_windows":
                    result = NativeWindows.ListWindows();
                    break;
                case "get_cursor_position":
                    var cursor = NativeWindows.Cursor();
                    result = new { x = cursor.X, y = cursor.Y };
                    break;
                case "get_key_state":
                    result = GetKeyState(root);
                    break;
                case "move_pointer":
                    result = MovePointer(root);
                    break;
                case "click_pointer":
                    result = ClickPointer(root);
                    break;
                case "speak_sapi":
                    result = SpeakSapi(root);
                    break;
                case "get_tts_state":
                    result = NativeSpeech.State();
                    break;
                case "play_wav":
                    result = NativePlayback.PlayWav(RequiredBase64(root, "wavBase64"));
                    break;
                case "play_pcm":
                    result = PlayPcm(root);
                    break;
                case "stop_playback":
                    result = StopPlayback();
                    break;
                case "subscribe_win_events":
                    result = NativeWinEvents.Subscribe();
                    break;
                case "unsubscribe_win_events":
                    result = NativeWinEvents.Unsubscribe();
                    break;                case "memory_init":
                    result = NativeMemory.Initialize();
                    break;
                case "memory_latest_session":
                    result = NativeMemory.LatestSession();
                    break;
                case "memory_list_sessions":
                    result = NativeMemory.ListSessions();
                    break;
                case "memory_rename_session":
                    result = NativeMemory.RenameSession(RequiredString(root, "sessionId"), RequiredString(root, "title"));
                    break;
                case "memory_create_session":
                    result = MemoryCreateSession(root);
                    break;
                case "memory_append_message":
                    result = MemoryAppendMessage(root);
                    break;
                case "memory_get_messages":
                    result = MemoryGetMessages(root);
                    break;
                case "memory_update_summary":
                    result = NativeMemory.UpdateSummary(RequiredString(root, "sessionId"), RequiredString(root, "summary"));
                    break;
                case "memory_upsert_entity":
                    result = NativeMemory.UpsertEntity(RequiredString(root, "sessionId"), RequiredString(root, "normalizedName"), RequiredString(root, "entityType"), RequiredString(root, "value"), RequiredDouble(root, "confidence"));
                    break;
                case "memory_begin_task":
                    result = NativeMemory.BeginTask(RequiredString(root, "sessionId"), RequiredString(root, "originalRequest"));
                    break;
                case "memory_record_task_step":
                    result = NativeMemory.RecordTaskStep(RequiredString(root, "taskId"), RequiredInt(root, "ordinal"), RequiredString(root, "tool"), RequiredString(root, "argumentsJson"), RequiredString(root, "status"), RequiredString(root, "observationJson"), RequiredString(root, "verificationJson"), RequiredString(root, "errorJson"));
                    break;
                case "memory_finish_task":
                    result = NativeMemory.FinishTask(RequiredString(root, "taskId"), RequiredString(root, "status"), RequiredInt(root, "currentStep"));
                    break;
                case "memory_append_action":
                    result = NativeMemory.AppendActionEvent(RequiredString(root, "sessionId"), RequiredString(root, "traceId"), RequiredString(root, "actionType"), RequiredString(root, "targetSignature"), RequiredString(root, "result"));
                    break;
                case "memory_get_context":
                    result = NativeMemory.GetContext(RequiredString(root, "sessionId"), OptionalInt(root, "recentLimit", 24), OptionalInt(root, "tokenBudget", 16000));
                    break;
                case "memory_search":
                    result = NativeMemory.SearchMessages(RequiredString(root, "query"), OptionalInt(root, "limit", 12));
                    break;
                case "memory_delete_session":
                    result = NativeMemory.DeleteSession(RequiredString(root, "sessionId"));
                    break;
                case "memory_clear_all":
                    result = NativeMemory.ClearAll();
                    break;
                case "memory_integrity":
                    result = NativeMemory.Integrity();
                    break;                case "start_audio_capture":
                    result = StartAudioCapture(root);
                    break;
                case "stop_audio_capture":
                    result = NativeCapture.Stop(false);
                    break;
                case "cancel_audio_capture":
                    result = NativeCapture.Stop(true);
                    break;
                case "get_audio_state":
                    result = NativeCapture.State();
                    break;                case "list_audio_devices":
                    result = NativeAudio.ListDevices();
                    break;
                case "register_hotkeys":
                    result = RegisterHotkeys(root);
                    break;
                case "get_hotkey_state":
                    result = NativeHotkeys.Poll();
                    break;
                case "unregister_hotkeys":
                    result = NativeHotkeys.Unregister();
                    break;                case "scan_uia":
                    result = ScanUia(root);
                    break;
                case "find_uia":
                    result = NativeUia.Find(UiaQuery(root));
                    break;
                case "invoke_uia":
                    result = NativeUia.Invoke(UiaQuery(root), DryRun(root));
                    break;
                case "set_uia_value":
                    result = SetUiaValue(root);
                    break;
                case "toggle_uia":
                    result = NativeUia.Toggle(UiaQuery(root), DryRun(root));
                    break;                case "focus_window":
                    result = FocusWindow(root);
                    break;
                case "send_text":
                    result = SendText(root);
                    break;
                case "send_hotkey":
                    result = SendHotkey(root);
                    break;                case "shutdown":
                    shutdown = true;
                    result = new { shuttingDown = true };
                    break;
                default:
                    return Error(requestId, "unsupported_command", $"Unsupported command: {command}", timer);
            }
            return JsonSerializer.Serialize(new { protocolVersion = Version, requestId, success = true, result, elapsedMs = timer.Elapsed.TotalMilliseconds }, JsonOptions);
        }
        catch (JsonException)
        {
            return Error(requestId, "malformed_json", "Request is not valid JSON.", timer);
        }
        catch (ArgumentException error)
        {
            return Error(requestId, "invalid_payload", error.Message, timer);
        }
        catch (Exception error)
        {
            return Error(requestId, "internal_error", error.Message, timer);
        }
    }

    private static object GetKeyState(JsonElement root)
    {
        var payload = RequirePayload(root);
        if (!payload.TryGetProperty("keys", out var keys) || keys.ValueKind != JsonValueKind.Array)
            throw new ArgumentException("payload.keys must be an array");
        var states = new List<object>();
        foreach (var key in keys.EnumerateArray())
        {
            if (key.ValueKind != JsonValueKind.Number || !key.TryGetUInt16(out var value) || value is < 1 or > 255)
                throw new ArgumentException("keys must contain virtual-key integers from 1 to 255");
            states.Add(new { key = value, down = NativeWindows.IsKeyDown(value) });
            if (states.Count > 16) throw new ArgumentException("At most 16 keys are allowed");
        }
        return new { states };
    }
    private static object MovePointer(JsonElement root)
    {
        var payload = RequirePayload(root);
        if (!payload.TryGetProperty("points", out var pointsElement) || pointsElement.ValueKind != JsonValueKind.Array)
            throw new ArgumentException("payload.points must be an array");
        var points = new List<NativeWindows.Point>();
        foreach (var item in pointsElement.EnumerateArray())
        {
            if (!item.TryGetProperty("x", out var x) || !item.TryGetProperty("y", out var y) || x.ValueKind != JsonValueKind.Number || y.ValueKind != JsonValueKind.Number || !x.TryGetInt32(out var px) || !y.TryGetInt32(out var py))
                throw new ArgumentException("Each point requires integer x and y");
            points.Add(new NativeWindows.Point { X = px, Y = py });
            if (points.Count > 1000) throw new ArgumentException("At most 1000 points are allowed");
        }
        var sleepMs = payload.TryGetProperty("sleepMs", out var sleep) && sleep.TryGetInt32(out var parsedSleep) ? Math.Clamp(parsedSleep, 0, 100) : 0;
        var click = payload.TryGetProperty("click", out var clickElement) && clickElement.ValueKind == JsonValueKind.True;
        var doubleClick = payload.TryGetProperty("double", out var doubleElement) && doubleElement.ValueKind == JsonValueKind.True;
        return NativeWindows.Move(points, sleepMs, click, doubleClick);
    }

    private static object ClickPointer(JsonElement root)
    {
        var payload = RequirePayload(root);
        var doubleClick = payload.TryGetProperty("double", out var value) && value.ValueKind == JsonValueKind.True;
        var dryRun = payload.TryGetProperty("dryRun", out var dry) && dry.ValueKind == JsonValueKind.True;
        if (!dryRun) NativeWindows.Click(doubleClick);
        var cursor = NativeWindows.Cursor();
        return new { x = cursor.X, y = cursor.Y, clicked = !dryRun, doubleClicked = !dryRun && doubleClick, dryRun };
    }

    private static object SpeakSapi(JsonElement root)
    {
        var payload = RequirePayload(root);
        var text = RequiredString(root, "text");
        var rate = payload.TryGetProperty("rate", out var rateValue) && rateValue.ValueKind == JsonValueKind.Number && rateValue.TryGetInt32(out var parsedRate) ? parsedRate : 2;
        var volume = payload.TryGetProperty("volume", out var volumeValue) && volumeValue.ValueKind == JsonValueKind.Number && volumeValue.TryGetInt32(out var parsedVolume) ? parsedVolume : 100;
        return NativeSpeech.Speak(text, rate, volume);
    }
    private static byte[] RequiredBase64(JsonElement root, string name)
    {
        var payload = RequirePayload(root);
        if (!payload.TryGetProperty(name, out var value) || value.ValueKind != JsonValueKind.String) throw new ArgumentException($"payload.{name} must be a base64 string");
        try { return Convert.FromBase64String(value.GetString() ?? ""); } catch (FormatException) { throw new ArgumentException($"payload.{name} is invalid base64"); }
    }

    private static object PlayPcm(JsonElement root)
    {
        return NativePlayback.Play(RequiredBase64(root, "pcmBase64"), OptionalInt(root, "sampleRate", 16000), OptionalInt(root, "channels", 1));
    }

    private static object StopPlayback()
    {
        var pcm = NativePlayback.Stop();
        var speech = NativeSpeech.Stop();
        return new { stopped = true, speaking = false, playing = false, pcm, speech };
    }

    private static object MemoryCreateSession(JsonElement root)
    {
        var payload = RequirePayload(root);
        var title = payload.TryGetProperty("title", out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() ?? "New session" : "New session";
        return NativeMemory.CreateSession(title.Length > 200 ? title[..200] : title);
    }

    private static object MemoryAppendMessage(JsonElement root)
    {
        var payload = RequirePayload(root);
        string? Optional(string name) => payload.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
        return NativeMemory.AppendMessage(RequiredString(root, "sessionId"), RequiredString(root, "role"), RequiredString(root, "content"), Optional("traceId"), Optional("provider"), Optional("model"));
    }

    private static object MemoryGetMessages(JsonElement root)
    {
        var payload = RequirePayload(root);
        var limit = payload.TryGetProperty("limit", out var value) && value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var parsed) ? parsed : 24;
        return NativeMemory.GetMessages(RequiredString(root, "sessionId"), limit);
    }

    private static string RequiredString(JsonElement root, string name)
    {
        var payload = RequirePayload(root);
        if (!payload.TryGetProperty(name, out var value) || value.ValueKind != JsonValueKind.String || string.IsNullOrWhiteSpace(value.GetString())) throw new ArgumentException($"payload.{name} must be a non-empty string");
        return value.GetString()!;
    }
    private static int RequiredInt(JsonElement root, string name)
    {
        var payload = RequirePayload(root);
        if (!payload.TryGetProperty(name, out var value) || value.ValueKind != JsonValueKind.Number || !value.TryGetInt32(out var parsed)) throw new ArgumentException($"payload.{name} must be an integer");
        return parsed;
    }
    private static int OptionalInt(JsonElement root, string name, int fallback)
    {
        var payload = RequirePayload(root);
        return payload.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var parsed) ? parsed : fallback;
    }
    private static double RequiredDouble(JsonElement root, string name)
    {
        var payload = RequirePayload(root);
        if (!payload.TryGetProperty(name, out var value) || value.ValueKind != JsonValueKind.Number || !value.TryGetDouble(out var parsed)) throw new ArgumentException($"payload.{name} must be a number");
        return parsed;
    }    private static object StartAudioCapture(JsonElement root)
    {
        var payload = RequirePayload(root);
        var deviceId = payload.TryGetProperty("deviceId", out var device) && device.ValueKind == JsonValueKind.String ? device.GetString() : null;
        var maxDurationMs = payload.TryGetProperty("maxDurationMs", out var duration) && duration.ValueKind == JsonValueKind.Number && duration.TryGetInt32(out var parsed) ? parsed : 300_000;
        return NativeCapture.Start(deviceId, maxDurationMs);
    }
    private static object RegisterHotkeys(JsonElement root)
    {
        var payload = RequirePayload(root);
        if (!payload.TryGetProperty("hotkeys", out var hotkeys) || hotkeys.ValueKind != JsonValueKind.Array) throw new ArgumentException("payload.hotkeys must be an array");
        var registrations = new List<NativeHotkeys.Registration>();
        foreach (var hotkey in hotkeys.EnumerateArray())
        {
            if (!hotkey.TryGetProperty("id", out var id) || id.ValueKind != JsonValueKind.String) throw new ArgumentException("hotkey.id must be a string");
            if (!hotkey.TryGetProperty("keys", out var keys) || keys.ValueKind != JsonValueKind.Array) throw new ArgumentException("hotkey.keys must be an array");
            var parsed = new List<ushort>();
            foreach (var key in keys.EnumerateArray())
            {
                if (key.ValueKind != JsonValueKind.Number || !key.TryGetInt32(out var value) || value is < 1 or > 255) throw new ArgumentException("hotkey keys must be integers from 1 to 255");
                parsed.Add((ushort)value);
            }
            registrations.Add(new NativeHotkeys.Registration(id.GetString() ?? "", parsed.ToArray()));
        }
        return NativeHotkeys.Register(registrations);
    }
    private static object ScanUia(JsonElement root)
    {
        var payload = RequirePayload(root);
        var max = payload.TryGetProperty("maxElements", out var value) && value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var parsed) ? parsed : 160;
        return NativeUia.Scan(Math.Clamp(max, 1, 500));
    }

    private static object SetUiaValue(JsonElement root)
    {
        var payload = RequirePayload(root);
        if (!payload.TryGetProperty("value", out var value) || value.ValueKind != JsonValueKind.String) throw new ArgumentException("payload.value must be a string");
        return NativeUia.SetValue(UiaQuery(root), value.GetString() ?? "", DryRun(root));
    }

    private static NativeUia.Query UiaQuery(JsonElement root)
    {
        var payload = RequirePayload(root);
        if (!payload.TryGetProperty("target", out var target) || target.ValueKind != JsonValueKind.Object) throw new ArgumentException("payload.target must be an object");
        string? Field(string name) => target.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
        return new NativeUia.Query(Field("automationId"), Field("name"), Field("controlType"));
    }

    private static bool DryRun(JsonElement root)
    {
        var payload = RequirePayload(root);
        return payload.TryGetProperty("dryRun", out var dry) && dry.ValueKind == JsonValueKind.True;
    }
    private static object FocusWindow(JsonElement root)
    {
        var payload = RequirePayload(root);
        var processName = payload.TryGetProperty("processName", out var process) && process.ValueKind == JsonValueKind.String ? process.GetString() ?? "" : "";
        var hints = new List<string>();
        if (payload.TryGetProperty("titleHints", out var titleHints))
        {
            if (titleHints.ValueKind != JsonValueKind.Array) throw new ArgumentException("titleHints must be an array");
            foreach (var hint in titleHints.EnumerateArray())
            {
                if (hint.ValueKind != JsonValueKind.String) throw new ArgumentException("titleHints entries must be strings");
                hints.Add(hint.GetString() ?? "");
                if (hints.Count > 16) throw new ArgumentException("At most 16 title hints are allowed");
            }
        }
        var timeoutMs = payload.TryGetProperty("timeoutMs", out var timeout) && timeout.ValueKind == JsonValueKind.Number && timeout.TryGetInt32(out var parsed) ? parsed : 8000;
        var hwnd = payload.TryGetProperty("hwnd", out var handle) && handle.ValueKind == JsonValueKind.String ? handle.GetString() : null;
        return string.IsNullOrWhiteSpace(hwnd) ? NativeWindows.FocusWindow(processName, hints, timeoutMs) : NativeWindows.FocusWindowHandle(hwnd, timeoutMs);
    }
    private static object SendText(JsonElement root)
    {
        var payload = RequirePayload(root);
        if (!payload.TryGetProperty("text", out var textElement) || textElement.ValueKind != JsonValueKind.String)
            throw new ArgumentException("payload.text must be a string");
        var text = textElement.GetString() ?? "";
        var dryRun = payload.TryGetProperty("dryRun", out var dry) && dry.ValueKind == JsonValueKind.True;
        if (!dryRun) NativeWindows.SendText(text);
        return new { sent = !dryRun, dryRun, utf16Length = text.Length };
    }

    private static object SendHotkey(JsonElement root)
    {
        var payload = RequirePayload(root);
        if (!payload.TryGetProperty("keys", out var keysElement) || keysElement.ValueKind != JsonValueKind.Array)
            throw new ArgumentException("payload.keys must be an array");
        var keys = new List<ushort>();
        foreach (var item in keysElement.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Number || !item.TryGetInt32(out var key) || key is < 1 or > 255)
                throw new ArgumentException("keys must be virtual-key integers from 1 to 255");
            keys.Add((ushort)key);
        }
        var dryRun = payload.TryGetProperty("dryRun", out var dry) && dry.ValueKind == JsonValueKind.True;
        if (!dryRun) NativeWindows.SendHotkey(keys);
        return new { sent = !dryRun, dryRun, keyCount = keys.Count };
    }
    private static JsonElement RequirePayload(JsonElement root)
    {
        if (!root.TryGetProperty("payload", out var payload) || payload.ValueKind != JsonValueKind.Object)
            throw new ArgumentException("payload must be an object");
        return payload;
    }
    private static string Error(string requestId, string code, string message, Stopwatch timer) =>
        JsonSerializer.Serialize(new { protocolVersion = Version, requestId, success = false, structuredError = new { code, message }, elapsedMs = timer.Elapsed.TotalMilliseconds }, JsonOptions);
}
