const assert = require('node:assert/strict');
const path = require('node:path');
const { NativeCoreClient } = require('../dist/main/native-core');
const executable = path.resolve('native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe');

async function client() {
  const value = new NativeCoreClient(executable);
  value.on('error', error => console.error('[native-memory]', error.message));
  await value.start(); return value;
}

(async () => {
  let first = await client();
  let sessionId;
  try {
    const initialized = await first.request('memory_init', {});
    assert.equal(initialized.success, true); assert.equal(initialized.result.integrity, 'ok'); assert.equal(initialized.result.schemaVersion, 1);
    const session = await first.request('memory_create_session', { title: 'Neo persistence verification' });
    assert.equal(session.success, true); sessionId = session.result.id;
    const listed = await first.request('memory_list_sessions', {});
    assert.equal(listed.success, true); assert.ok(listed.result.sessions.some(item => item.id === sessionId));
    const renamed = await first.request('memory_rename_session', { sessionId, title: 'Renamed verification session' });
    assert.equal(renamed.success, true); assert.equal(renamed.result.renamed, true);
    const relisted = await first.request('memory_list_sessions', {});
    assert.equal(relisted.result.sessions.find(item => item.id === sessionId).title, 'Renamed verification session');
    for (let index = 0; index < 55; index++) {
      const appended = await first.request('memory_append_message', { sessionId, role: index % 2 ? 'assistant' : 'user', content: `turn-${index}`, traceId: `trace-${index}`, provider: 'fixture', model: 'fixture' });
      assert.equal(appended.success, true);
    }
    const bounded = await first.request('memory_get_messages', { sessionId, limit: 24 });
    assert.equal(bounded.success, true); assert.equal(bounded.result.count, 24); assert.equal(bounded.result.messages[23].content, 'turn-54');
  } finally { await first.stop(); }

  const second = await client();
  try {
    const recovered = await second.request('memory_get_messages', { sessionId, limit: 100 });
    assert.equal(recovered.success, true); assert.equal(recovered.result.count, 55); assert.equal(recovered.result.messages[0].content, 'turn-0');
    const integrity = await second.request('memory_integrity', {}); assert.equal(integrity.success, true); assert.equal(integrity.result.ok, true);
    const deleted = await second.request('memory_delete_session', { sessionId }); assert.equal(deleted.success, true); assert.equal(deleted.result.deleted, true);
    const absent = await second.request('memory_get_messages', { sessionId, limit: 100 }); assert.equal(absent.success, true); assert.equal(absent.result.count, 0);
    console.log('PASS  SQLite session list/rename, 55-turn bound, helper restart recovery, integrity, cascade deletion');
  } finally { await second.stop(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
