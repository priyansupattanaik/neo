const assert = require("node:assert/strict");
const path = require("node:path");
const { NativeCoreClient, setActiveNativeCore } = require("../dist/main/native-core");
const { ConversationMemory } = require("../dist/main/conversation-memory");

(async () => {
  const client = new NativeCoreClient(path.resolve("native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe"));
  client.on("error", error => console.error("[conversation-lifecycle]", error.message));
  const ids = [];
  try {
    await client.start();
    setActiveNativeCore(client);
    const memory = new ConversationMemory(true, false);
    await memory.createSession("Lifecycle one"); ids.push(memory.getSessionId());
    await memory.record("first user", "first assistant");
    await memory.createSession("Lifecycle two"); ids.push(memory.getSessionId());
    await memory.record("second user", "second assistant");
    let sessions = await memory.listSessions();
    assert.ok(ids.every(id => sessions.some(session => session.id === id)));
    await memory.renameSession(ids[0], "Renamed lifecycle");
    sessions = await memory.listSessions();
    assert.equal(sessions.find(session => session.id === ids[0]).title, "Renamed lifecycle");
    const resumed = await memory.resumeSession(ids[0]);
    assert.deepStrictEqual(resumed.map(message => message.content), ["first user", "first assistant"]);
    const exported = await memory.exportSession(ids[0]);
    assert.equal(exported.session.title, "Renamed lifecycle");
    assert.equal(exported.messages.length, 2);
    const afterDelete = await memory.deleteSession(ids[0]);
    assert.ok(afterDelete.every(message => message.content !== "first user"));
    ids.shift();
    console.log("PASS conversation lifecycle: new/list/rename/resume/export/delete and active-session recovery");
  } finally {
    for (const id of ids.filter(Boolean)) await client.request("memory_delete_session", { sessionId: id }).catch(() => undefined);
    setActiveNativeCore(null);
    await client.stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
