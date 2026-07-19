const assert = require('node:assert/strict');
const path = require('node:path');
const { NativeCoreClient } = require('../dist/main/native-core');

(async () => {
  const client = new NativeCoreClient(path.resolve('native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe'));
  client.on('error', error => console.error('[native-tts]', error.message));
  try {
    await client.start();
    const started = await client.request('speak_sapi', { text: 'Neo local speech test.', rate: 2, volume: 70 });
    assert.equal(started.success, true); assert.equal(started.result.started, true);
    await new Promise(resolve => setTimeout(resolve, 100));
    const state = await client.request('get_tts_state', {}); assert.equal(state.success, true); assert.equal(typeof state.result.speaking, 'boolean');
    const stopped = await client.request('stop_playback', {}); assert.equal(stopped.success, true); assert.equal(stopped.result.speaking, false);
    const final = await client.request('get_tts_state', {}); assert.equal(final.success, true); assert.equal(final.result.speaking, false);
    console.log('PASS  native SAPI start, responsive state, and cancellation');
  } finally { await client.stop(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
