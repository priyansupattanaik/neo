const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NativeCoreClient } = require('../dist/main/native-core');

(async () => {
  const client = new NativeCoreClient(path.resolve('native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe'));
  client.on('error', error => console.error('[native-audio]', error.message));
  let wavPath = null;
  try {
    await client.start();
    const devices = await client.request('list_audio_devices', {});
    assert.equal(devices.success, true); assert.ok(devices.result.count >= 1);
    const started = await client.request('start_audio_capture', { maxDurationMs: 300000 }, 7000);
    assert.equal(started.success, true); assert.equal(started.result.maxDurationMs, 300000); assert.equal(started.result.active, true);
    await new Promise(resolve => setTimeout(resolve, 600));
    const stopped = await client.request('stop_audio_capture', {}, 7000);
    assert.equal(stopped.success, true); assert.ok(stopped.result.frames > 0); assert.ok(stopped.result.byteLength > 0);
    wavPath = path.resolve(stopped.result.path);
    assert.equal(path.dirname(wavPath), path.resolve(os.tmpdir())); assert.match(path.basename(wavPath), /^neo-raw-[a-f0-9]+\.wav$/);
    const wav = fs.readFileSync(wavPath); assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF'); assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE');
    fs.unlinkSync(wavPath); wavPath = null;
    const second = await client.request('start_audio_capture', { maxDurationMs: 1000 }, 7000); assert.equal(second.success, true);
    await new Promise(resolve => setTimeout(resolve, 100));
    const cancelled = await client.request('cancel_audio_capture', {}, 7000); assert.equal(cancelled.success, true); assert.equal(cancelled.result.cancelled, true); assert.equal('path' in cancelled.result, false);
    console.log('PASS  native endpoint discovery, real capture/WAV, cleanup, and cancellation');
  } finally {
    if (wavPath && path.dirname(wavPath) === path.resolve(os.tmpdir()) && /^neo-raw-[a-f0-9]+\.wav$/.test(path.basename(wavPath))) fs.rmSync(wavPath, { force: true });
    try { await client.request('cancel_audio_capture', {}, 1000); } catch {}
    await client.stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
