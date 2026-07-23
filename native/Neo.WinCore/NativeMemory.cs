using System.Runtime.InteropServices;
using System.Text;

namespace Neo.WinCore;

internal static class NativeMemory
{
    private const int Ok = 0;
    private const int Row = 100;
    private const int Done = 101;
    private const int OpenReadWrite = 0x00000002;
    private const int OpenCreate = 0x00000004;
    private static readonly nint Transient = new(-1);
    private static readonly object Gate = new();
    private const int CurrentSchemaVersion = 1;
    private static string DatabasePath
    {
        get
        {
            var configured = Environment.GetEnvironmentVariable("NEO_MEMORY_DB_PATH");
            return string.IsNullOrWhiteSpace(configured)
                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Neo", "neo.db")
                : Path.GetFullPath(configured);
        }
    }

    public static object Initialize()
    {
        lock (Gate)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(DatabasePath)!);
            var existed = File.Exists(DatabasePath);
            try
            {
                using var db = Open();
                var integrity = IntegrityValue(db);
                if (integrity != "ok") throw new InvalidDataException($"SQLite integrity check failed: {integrity}");
                var priorVersion = int.Parse(db.Query("PRAGMA user_version").FirstOrDefault()?[0] ?? "0");
                if (priorVersion > CurrentSchemaVersion) throw new InvalidOperationException($"Database schema {priorVersion} is newer than supported version {CurrentSchemaVersion}");
                string? backupPath = null;
                if (existed && priorVersion < CurrentSchemaVersion)
                {
                    db.Exec("PRAGMA wal_checkpoint(FULL)");
                    backupPath = DatabasePath + $".backup-v{priorVersion}-{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}";
                    File.Copy(DatabasePath, backupPath, false);
                }
                db.Exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;" + Schema);
                EnsureFts(db);
                return new { path = DatabasePath, schemaVersion = CurrentSchemaVersion, integrity = IntegrityValue(db), recovered = false, backupPath };
            }
            catch (Exception error) when (existed && IsCorruption(error))
            {
                var corruptPath = DatabasePath + $".corrupt-{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}";
                MoveDatabaseFiles(corruptPath);
                using var db = Open();
                db.Exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;" + Schema);
                EnsureFts(db);
                return new { path = DatabasePath, schemaVersion = CurrentSchemaVersion, integrity = IntegrityValue(db), recovered = true, backupPath = corruptPath };
            }
        }
    }

    private static bool IsCorruption(Exception error) =>
        error is InvalidDataException ||
        error.Message.Contains("SQLite 11:", StringComparison.Ordinal) ||
        error.Message.Contains("SQLite 26:", StringComparison.Ordinal);

    private static void MoveDatabaseFiles(string corruptPath)
    {
        File.Move(DatabasePath, corruptPath, false);
        if (File.Exists(DatabasePath + "-wal")) File.Move(DatabasePath + "-wal", corruptPath + "-wal", false);
        if (File.Exists(DatabasePath + "-shm")) File.Move(DatabasePath + "-shm", corruptPath + "-shm", false);
    }

    public static object CreateSession(string title)
    {
        Initialize();
        var id = Guid.NewGuid().ToString("N");
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        using var db = Open();
        db.Execute("INSERT INTO sessions(id,created_at,updated_at,title,status,summary,settings_snapshot_version) VALUES(?,?,?,?,?,?,?)", id, now, now, title, "active", "", 1L);
        return new { id, createdAt = now, title, status = "active" };
    }

    public static object LatestSession()
    {
        Initialize();
        using var db = Open();
        var row = db.Query("SELECT id,title,created_at,updated_at,status,summary FROM sessions WHERE status='active' ORDER BY updated_at DESC LIMIT 1").FirstOrDefault();
        return row is null ? new { found = false, session = (object?)null } : new { found = true, session = (object?)new { id = row[0], title = row[1], createdAt = long.Parse(row[2]), updatedAt = long.Parse(row[3]), status = row[4], summary = row[5] } };
    }
    public static object ListSessions()
    {
        Initialize();
        using var db = Open();
        var rows = db.Query("SELECT s.id,s.title,s.created_at,s.updated_at,s.status,s.summary,COUNT(m.id) FROM sessions s LEFT JOIN messages m ON m.session_id=s.id WHERE s.status='active' GROUP BY s.id ORDER BY s.updated_at DESC LIMIT 100");
        return new { count = rows.Count, sessions = rows.Select(row => new { id = row[0], title = row[1], createdAt = long.Parse(row[2]), updatedAt = long.Parse(row[3]), status = row[4], summary = row[5], messageCount = long.Parse(row[6]) }).ToArray() };
    }

    public static object RenameSession(string sessionId, string title)
    {
        title = string.Join(" ", title.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        if (title.Length == 0) throw new ArgumentException("title must not be blank");
        if (title.Length > 200) title = title[..200];
        using var db = Open();
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        db.Execute("UPDATE sessions SET title=?,updated_at=? WHERE id=?", title, now, sessionId);
        return new { renamed = sqlite3_changes(db.Handle) > 0, sessionId, title, updatedAt = now };
    }
    public static object AppendMessage(string sessionId, string role, string content, string? traceId, string? provider, string? model)
    {
        if (role is not ("user" or "assistant" or "system")) throw new ArgumentException("role must be user, assistant, or system");
        if (content.Length > 1_000_000) throw new ArgumentException("message content exceeds 1,000,000 characters");
        var id = Guid.NewGuid().ToString("N");
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        using var db = Open();
        EnsureFts(db);
        db.Execute("INSERT INTO messages(id,session_id,role,content,created_at,token_estimate,trace_id,provider,model) VALUES(?,?,?,?,?,?,?,?,?)", id, sessionId, role, content, now, Math.Max(1, content.Length / 4), traceId ?? "", provider ?? "", model ?? "");
        db.Execute("INSERT INTO messages_fts(message_id,session_id,role,content,created_at) VALUES(?,?,?,?,?)", id, sessionId, role, content, now);
        db.Execute("UPDATE sessions SET updated_at=? WHERE id=?", now, sessionId);
        return new { id, sessionId, role, createdAt = now };
    }

    /// <summary>
    /// Keyword / FTS semantic search across all past messages (all sessions).
    /// Used so the agent can recall facts from prior turns without a frontend history UI.
    /// </summary>
    public static object SearchMessages(string query, int limit)
    {
        Initialize();
        limit = Math.Clamp(limit, 1, 50);
        var match = BuildFtsMatch(query);
        if (match.Length == 0) return new { count = 0, messages = Array.Empty<object>() };
        using var db = Open();
        EnsureFts(db);
        List<string[]> rows;
        try
        {
            rows = db.Query(
                "SELECT f.role, f.content, f.session_id, f.created_at, f.message_id FROM messages_fts f WHERE messages_fts MATCH ? ORDER BY bm25(messages_fts) LIMIT ?",
                match, (long)limit);
        }
        catch
        {
            // Fallback: LIKE scan when FTS MATCH fails on odd tokens
            var like = "%" + query.Trim() + "%";
            if (like.Length < 3) return new { count = 0, messages = Array.Empty<object>() };
            rows = db.Query(
                "SELECT role, content, session_id, created_at, id FROM messages WHERE content LIKE ? ORDER BY created_at DESC LIMIT ?",
                like, (long)limit);
        }
        return new
        {
            count = rows.Count,
            messages = rows.Select(row => new
            {
                role = row[0],
                content = row[1],
                sessionId = row[2],
                createdAt = long.Parse(row[3]),
                id = row[4],
            }).ToArray()
        };
    }

    private static string BuildFtsMatch(string query)
    {
        if (string.IsNullOrWhiteSpace(query)) return "";
        var tokens = query
            .ToLowerInvariant()
            .Split(new[] { ' ', '\t', '\r', '\n', ',', '.', '?', '!', ';', ':', '"', '\'', '(', ')', '[', ']', '{', '}', '/', '\\', '|', '@', '#', '$', '%', '^', '&', '*', '+', '=', '<', '>', '~', '`' }, StringSplitOptions.RemoveEmptyEntries)
            .Where(t => t.Length >= 2 && t.All(ch => char.IsLetterOrDigit(ch) || ch is '-' or '_'))
            .Distinct()
            .Take(12)
            .Select(t => "\"" + t.Replace("\"", "") + "\"")
            .ToArray();
        return tokens.Length == 0 ? "" : string.Join(" OR ", tokens);
    }

    private static void EnsureFts(Database db)
    {
        db.Exec("CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(content, role UNINDEXED, session_id UNINDEXED, message_id UNINDEXED, created_at UNINDEXED, tokenize='porter unicode61');");
        var ftsCount = long.Parse(db.Query("SELECT COUNT(*) FROM messages_fts").FirstOrDefault()?[0] ?? "0");
        var msgCount = long.Parse(db.Query("SELECT COUNT(*) FROM messages").FirstOrDefault()?[0] ?? "0");
        if (msgCount > 0 && ftsCount == 0)
        {
            db.Exec("INSERT INTO messages_fts(message_id,session_id,role,content,created_at) SELECT id,session_id,role,content,created_at FROM messages;");
        }
    }

    public static object GetMessages(string sessionId, int limit)
    {
        using var db = Open();
        var rows = db.Query("SELECT id,role,content,created_at,token_estimate,trace_id,provider,model FROM (SELECT * FROM messages WHERE session_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?) ORDER BY created_at ASC", sessionId, (long)Math.Clamp(limit, 1, 100));
        return new { sessionId, count = rows.Count, messages = rows.Select(row => new { id = row[0], role = row[1], content = row[2], createdAt = long.Parse(row[3]), tokenEstimate = long.Parse(row[4]), traceId = row[5], provider = row[6], model = row[7] }).ToArray() };
    }

    public static object UpdateSummary(string sessionId, string summary)
    {
        if (summary.Length > 20_000) throw new ArgumentException("summary exceeds 20,000 characters");
        using var db = Open(); var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        db.Execute("UPDATE sessions SET summary=?,updated_at=? WHERE id=?", summary, now, sessionId);
        return new { updated = sqlite3_changes(db.Handle) > 0, sessionId, summary };
    }

    public static object UpsertEntity(string sessionId, string normalizedName, string entityType, string value, double confidence)
    {
        normalizedName = normalizedName.Trim().ToLowerInvariant(); entityType = entityType.Trim().ToLowerInvariant(); value = value.Trim();
        if (normalizedName.Length is < 1 or > 200 || entityType.Length is < 1 or > 100 || value.Length is < 1 or > 10_000) throw new ArgumentException("entity fields are invalid");
        if (!double.IsFinite(confidence) || confidence is < 0 or > 1) throw new ArgumentException("confidence must be between 0 and 1");
        using var db = Open(); var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var existing = db.Query("SELECT id,first_seen_at FROM entities WHERE session_id=? AND normalized_name=? AND entity_type=? ORDER BY last_seen_at DESC LIMIT 1", sessionId, normalizedName, entityType).FirstOrDefault();
        string id;
        if (existing is null) { id = Guid.NewGuid().ToString("N"); db.Execute("INSERT INTO entities(id,session_id,normalized_name,entity_type,value,confidence,first_seen_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?)", id, sessionId, normalizedName, entityType, value, confidence, now, now); }
        else { id = existing[0]; db.Execute("UPDATE entities SET value=?,confidence=?,last_seen_at=? WHERE id=?", value, confidence, now, id); }
        db.Execute("DELETE FROM entities WHERE session_id=? AND id NOT IN (SELECT id FROM entities WHERE session_id=? ORDER BY last_seen_at DESC LIMIT 50)", sessionId, sessionId);
        return new { id, sessionId, normalizedName, entityType, value, confidence, corrected = existing is not null };
    }

    public static object BeginTask(string sessionId, string originalRequest)
    {
        if (originalRequest.Length is < 1 or > 100_000) throw new ArgumentException("originalRequest is invalid");
        using var db = Open(); var id = Guid.NewGuid().ToString("N"); var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        db.Execute("INSERT INTO tasks(id,session_id,original_request,status,current_step,created_at,updated_at) VALUES(?,?,?,?,?,?,?)", id, sessionId, originalRequest, "active", 0L, now, now);
        return new { id, sessionId, status = "active", currentStep = 0, createdAt = now };
    }

    public static object RecordTaskStep(string taskId, int ordinal, string tool, string argumentsJson, string status, string observationJson, string verificationJson, string errorJson)
    {
        if (ordinal < 0 || ordinal > 10_000 || tool.Length is < 1 or > 100 || !new[] { "pending", "active", "complete", "failed", "cancelled" }.Contains(status)) throw new ArgumentException("task step fields are invalid");
        if (new[] { argumentsJson, observationJson, verificationJson, errorJson }.Any(value => value.Length > 200_000)) throw new ArgumentException("task step JSON exceeds 200,000 characters");
        using var db = Open(); db.Execute("DELETE FROM task_steps WHERE task_id=? AND ordinal=?", taskId, ordinal);
        var id = Guid.NewGuid().ToString("N");
        db.Execute("INSERT INTO task_steps(id,task_id,ordinal,tool,arguments_json,status,observation_json,verification_json,error_json) VALUES(?,?,?,?,?,?,?,?,?)", id, taskId, ordinal, tool, argumentsJson, status, observationJson, verificationJson, errorJson);
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); db.Execute("UPDATE tasks SET current_step=?,updated_at=? WHERE id=?", ordinal, now, taskId);
        return new { id, taskId, ordinal, status };
    }

    public static object FinishTask(string taskId, string status, int currentStep)
    {
        if (status is not ("complete" or "failed" or "cancelled")) throw new ArgumentException("task status is invalid");
        using var db = Open(); var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); db.Execute("UPDATE tasks SET status=?,current_step=?,updated_at=? WHERE id=?", status, currentStep, now, taskId);
        return new { updated = sqlite3_changes(db.Handle) > 0, taskId, status, currentStep, updatedAt = now };
    }

    public static object AppendActionEvent(string sessionId, string traceId, string actionType, string targetSignature, string result)
    {
        if (actionType.Length is < 1 or > 100 || targetSignature.Length > 10_000 || result.Length > 100_000) throw new ArgumentException("action event fields are invalid");
        using var db = Open(); var id = Guid.NewGuid().ToString("N"); var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        db.Execute("INSERT INTO action_events(id,session_id,trace_id,action_type,target_signature,result,created_at) VALUES(?,?,?,?,?,?,?)", id, sessionId, traceId, actionType, targetSignature, result, now);
        return new { id, sessionId, createdAt = now };
    }

    public static object GetContext(string sessionId, int recentLimit, int tokenBudget)
    {
        using var db = Open(); recentLimit = Math.Clamp(recentLimit, 1, 100); tokenBudget = Math.Clamp(tokenBudget, 1000, 100_000);
        var session = db.Query("SELECT summary FROM sessions WHERE id=?", sessionId).FirstOrDefault();
        var entityRows = db.Query("SELECT normalized_name,entity_type,value,confidence,last_seen_at FROM entities WHERE session_id=? ORDER BY last_seen_at DESC LIMIT 50", sessionId);
        var task = db.Query("SELECT id,original_request,status,current_step,created_at,updated_at FROM tasks WHERE session_id=? AND status='active' ORDER BY updated_at DESC LIMIT 1", sessionId).FirstOrDefault();
        var taskRows = db.Query("SELECT id,original_request,status,current_step,created_at,updated_at FROM tasks WHERE session_id=? ORDER BY updated_at DESC LIMIT 10", sessionId);
        var stepRows = task is null ? new List<string[]>() : db.Query("SELECT ordinal,tool,arguments_json,status,observation_json,verification_json,error_json FROM task_steps WHERE task_id=? ORDER BY ordinal", task[0]);
        var actionRows = db.Query("SELECT trace_id,action_type,target_signature,result,created_at FROM action_events WHERE session_id=? ORDER BY created_at DESC LIMIT 20", sessionId);
        var messageRows = db.Query("SELECT id,role,content,created_at,token_estimate,trace_id,provider,model FROM messages WHERE session_id=? ORDER BY created_at DESC,rowid DESC LIMIT 100", sessionId);
        var selected = new List<string[]>(); var tokens = 0;
        foreach (var row in messageRows) { var estimate = int.Parse(row[4]); if (selected.Count >= recentLimit || tokens + estimate > tokenBudget) break; selected.Add(row); tokens += estimate; }
        selected.Reverse();
        return new {
            sessionId, summary = session?[0] ?? "", tokenEstimate = tokens,
            entities = entityRows.Select(row => new { normalizedName = row[0], entityType = row[1], value = row[2], confidence = double.Parse(row[3]), lastSeenAt = long.Parse(row[4]) }).ToArray(),
            activeTask = task is null ? null : new { id = task[0], originalRequest = task[1], status = task[2], currentStep = int.Parse(task[3]), createdAt = long.Parse(task[4]), updatedAt = long.Parse(task[5]), steps = stepRows.Select(row => new { ordinal = int.Parse(row[0]), tool = row[1], argumentsJson = row[2], status = row[3], observationJson = row[4], verificationJson = row[5], errorJson = row[6] }).ToArray() },
            recentTasks = taskRows.Select(row => new { id = row[0], originalRequest = row[1], status = row[2], currentStep = int.Parse(row[3]), createdAt = long.Parse(row[4]), updatedAt = long.Parse(row[5]) }).ToArray(),
            recentActions = actionRows.Select(row => new { traceId = row[0], actionType = row[1], targetSignature = row[2], result = row[3], createdAt = long.Parse(row[4]) }).ToArray(),
            messages = selected.Select(row => new { id = row[0], role = row[1], content = row[2], createdAt = long.Parse(row[3]), tokenEstimate = int.Parse(row[4]), traceId = row[5], provider = row[6], model = row[7] }).ToArray()
        };
    }
    public static object DeleteSession(string sessionId)
    {
        using var db = Open();
        try { db.Execute("DELETE FROM messages_fts WHERE session_id=?", sessionId); } catch { /* fts optional */ }
        db.Execute("DELETE FROM sessions WHERE id=?", sessionId);
        return new { deleted = sqlite3_changes(db.Handle) > 0, sessionId };
    }

    public static object ClearAll()
    {
        using var db = Open();
        db.Exec("DELETE FROM sessions; DELETE FROM entities; DELETE FROM tasks; DELETE FROM action_events; DELETE FROM application_profiles;");
        try { db.Exec("DELETE FROM messages_fts;"); } catch { /* fts may not exist yet */ }
        return new { cleared = true };
    }

    public static object Integrity()
    {
        using var db = Open(); var value = IntegrityValue(db);
        return new { ok = value == "ok", result = value, path = DatabasePath };
    }

    private static string IntegrityValue(Database db) => db.Query("PRAGMA integrity_check").FirstOrDefault()?[0] ?? "no result";

    private static Database Open() => new(DatabasePath);

    private sealed class Database : IDisposable
    {
        public nint Handle { get; private set; }
        public Database(string path)
        {
            var code = sqlite3_open_v2(Utf8(path), out var handle, OpenReadWrite | OpenCreate, null);
            Handle = handle;
            if (code != Ok) throw Error(code);
            try { Exec("PRAGMA foreign_keys=ON"); }
            catch { _ = sqlite3_close_v2(Handle); Handle = 0; throw; }
        }
        public void Exec(string sql)
        {
            var code = sqlite3_exec(Handle, Utf8(sql), 0, 0, out var error);
            if (code == Ok) return;
            var message = error == 0 ? Error(code).Message : Marshal.PtrToStringUTF8(error) ?? "SQLite error";
            if (error != 0) sqlite3_free(error);
            throw new InvalidOperationException(message);
        }
        public void Execute(string sql, params object[] values)
        {
            var statement = Prepare(sql);
            try { Bind(statement, values); var code = sqlite3_step(statement); if (code != Done) throw Error(code); }
            finally { _ = sqlite3_finalize(statement); }
        }
        public List<string[]> Query(string sql, params object[] values)
        {
            var statement = Prepare(sql); var rows = new List<string[]>();
            try
            {
                Bind(statement, values);
                for (;;)
                {
                    var code = sqlite3_step(statement); if (code == Done) break; if (code != Row) throw Error(code);
                    var count = sqlite3_column_count(statement); var row = new string[count];
                    for (var index = 0; index < count; index++) row[index] = Marshal.PtrToStringUTF8(sqlite3_column_text(statement, index)) ?? "";
                    rows.Add(row);
                }
                return rows;
            }
            finally { _ = sqlite3_finalize(statement); }
        }
        private nint Prepare(string sql) { var code = sqlite3_prepare_v2(Handle, Utf8(sql), -1, out var statement, 0); if (code != Ok) throw Error(code); return statement; }
        private void Bind(nint statement, object[] values)
        {
            for (var index = 0; index < values.Length; index++)
            {
                var code = values[index] switch { long number => sqlite3_bind_int64(statement, index + 1, number), int number => sqlite3_bind_int64(statement, index + 1, number), double number => sqlite3_bind_double(statement, index + 1, number), string text => sqlite3_bind_text(statement, index + 1, Utf8(text), -1, Transient), null => sqlite3_bind_null(statement, index + 1), _ => throw new ArgumentException("Unsupported SQLite binding") };
                if (code != Ok) throw Error(code);
            }
        }
        private Exception Error(int code) => new InvalidOperationException($"SQLite {code}: {Marshal.PtrToStringUTF8(sqlite3_errmsg(Handle))}");
        public void Dispose() { if (Handle != 0) { _ = sqlite3_close_v2(Handle); Handle = 0; } }
    }

    private static byte[] Utf8(string value) => Encoding.UTF8.GetBytes(value + "\0");

    private const string Schema = @"
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,title TEXT NOT NULL,status TEXT NOT NULL,summary TEXT NOT NULL,settings_snapshot_version INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,role TEXT NOT NULL,content TEXT NOT NULL,created_at INTEGER NOT NULL,token_estimate INTEGER NOT NULL,trace_id TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_messages_session_time ON messages(session_id,created_at);
CREATE TABLE IF NOT EXISTS entities(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,normalized_name TEXT NOT NULL,entity_type TEXT NOT NULL,value TEXT NOT NULL,confidence REAL NOT NULL,first_seen_at INTEGER NOT NULL,last_seen_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,original_request TEXT NOT NULL,status TEXT NOT NULL,current_step INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS task_steps(id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,ordinal INTEGER NOT NULL,tool TEXT NOT NULL,arguments_json TEXT NOT NULL,status TEXT NOT NULL,observation_json TEXT NOT NULL,verification_json TEXT NOT NULL,error_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS action_events(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,trace_id TEXT NOT NULL,action_type TEXT NOT NULL,target_signature TEXT NOT NULL,result TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS application_profiles(id TEXT PRIMARY KEY,executable TEXT NOT NULL,app_name TEXT NOT NULL,learned_terms_json TEXT NOT NULL,updated_at INTEGER NOT NULL);
PRAGMA user_version=1;";

    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int sqlite3_open_v2(byte[] filename, out nint db, int flags, byte[]? vfs);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int sqlite3_close_v2(nint db);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int sqlite3_exec(nint db, byte[] sql, nint callback, nint argument, out nint error);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)] private static extern void sqlite3_free(nint value);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int sqlite3_prepare_v2(nint db, byte[] sql, int bytes, out nint statement, nint tail);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int sqlite3_step(nint statement);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int sqlite3_finalize(nint statement);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int sqlite3_bind_text(nint statement, int index, byte[] value, int bytes, nint destructor);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int sqlite3_bind_int64(nint statement, int index, long value);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int sqlite3_bind_double(nint statement, int index, double value);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int sqlite3_bind_null(nint statement, int index);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int sqlite3_column_count(nint statement);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)] private static extern nint sqlite3_column_text(nint statement, int column);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)] private static extern nint sqlite3_errmsg(nint db);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.Cdecl)] private static extern int sqlite3_changes(nint db);
}
