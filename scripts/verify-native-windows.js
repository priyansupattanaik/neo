const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { NativeCoreClient } = require('../dist/main/native-core');

(async () => {
  const client = new NativeCoreClient(path.resolve('native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe'));
  client.on('error', error => console.error('[native-test]', error.message));
  await client.start();
  const windows = await client.request('list_windows', {});
  assert.equal(windows.success, true); assert.ok(Array.isArray(windows.result.windows)); assert.ok(windows.result.count <= 256);
  const foreground = await client.request('get_foreground_window', {});
  assert.equal(foreground.success, true);
  assert.equal(typeof foreground.result.hwnd, 'string');
  if (foreground.result.processName && foreground.result.title) {
    const focused = await client.request('focus_window', { processName: foreground.result.processName, titleHints: [foreground.result.title], timeoutMs: 0 });
    assert.equal(focused.success, true); assert.equal(focused.result.focused, true); assert.equal(focused.result.observedHwnd, foreground.result.hwnd);
  }
  const scan = await client.request('scan_uia', { maxElements: 40 });
  assert.equal(scan.success, true); assert.ok(scan.result.count >= 1); assert.ok(scan.result.count <= 40);
  const candidate = scan.result.elements.find(element => element.automationId || element.name);
  if (candidate) {
    const target = { automationId: candidate.automationId || undefined, name: candidate.name || undefined, controlType: candidate.controlType || undefined };
    const found = await client.request('find_uia', { target });
    assert.equal(found.success, true); assert.equal(found.result.found, true); assert.ok(found.result.score > 0);
    if (candidate.patterns.includes('Invoke')) {
      const invoke = await client.request('invoke_uia', { target, dryRun: true }); assert.equal(invoke.success, true); assert.equal(invoke.result.invoked, false);
    } else if (candidate.patterns.includes('Value')) {
      const value = await client.request('set_uia_value', { target, value: 'dry-run', dryRun: true }); assert.equal(value.success, true); assert.equal(value.result.set, false);
    } else if (candidate.patterns.includes('Toggle')) {
      const toggle = await client.request('toggle_uia', { target, dryRun: true }); assert.equal(toggle.success, true); assert.equal(toggle.result.toggled, false);
    }
  }  const invalidFocus = await client.request('focus_window', { processName: '', titleHints: [], timeoutMs: 0 });
  assert.equal(invalidFocus.success, false); assert.equal(invalidFocus.structuredError.code, 'invalid_payload');

  const audio = await client.request('list_audio_devices', {});
  assert.equal(audio.success, true); assert.ok(audio.result.count >= 1);
  assert.ok(audio.result.devices.some(device => device.isDefaultConsole || device.isDefaultCommunications));
  assert.ok(audio.result.devices.every(device => typeof device.id === 'string' && typeof device.name === 'string'));
  const captureStart = await client.request('start_audio_capture', { maxDurationMs: 2000 });
  assert.equal(captureStart.success, true); assert.equal(captureStart.result.active, true);
  await new Promise(resolve => setTimeout(resolve, 600));
  const captureState = await client.request('get_audio_state', {});
  assert.equal(captureState.success, true); assert.equal(captureState.result.active, true);
  const captureStop = await client.request('stop_audio_capture', {}, 7000);
  assert.equal(captureStop.success, true); assert.ok(captureStop.result.frames > 0); assert.ok(captureStop.result.byteLength > 0);
  const wavPath = path.resolve(captureStop.result.path);
  assert.equal(path.dirname(wavPath), path.resolve(os.tmpdir())); assert.match(path.basename(wavPath), /^neo-raw-[a-f0-9]+\.wav$/);
  const wav = fs.readFileSync(wavPath); assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF'); assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE');
  fs.unlinkSync(wavPath);
  const cancelStart = await client.request('start_audio_capture', { maxDurationMs: 1000 }); assert.equal(cancelStart.success, true);
  await new Promise(resolve => setTimeout(resolve, 100));
  const cancelled = await client.request('cancel_audio_capture', {}, 7000); assert.equal(cancelled.success, true); assert.equal(cancelled.result.cancelled, true); assert.equal('path' in cancelled.result, false);  const registered = await client.request('register_hotkeys', { hotkeys: [
    { id: 'push_to_talk', keys: [17, 16, 32] },
    { id: 'dictation', keys: [17, 18, 68] },
  ] });
  assert.equal(registered.success, true); assert.equal(registered.result.registered, 2);
  const hotkeyState = await client.request('get_hotkey_state', {});
  assert.equal(hotkeyState.success, true); assert.ok(Array.isArray(hotkeyState.result.events));
  const unregistered = await client.request('unregister_hotkeys', {});
  assert.equal(unregistered.success, true); assert.equal(unregistered.result.unregistered, 2);
  const invalidRegistration = await client.request('register_hotkeys', { hotkeys: [{ id: 'bad', keys: [0] }] });
  assert.equal(invalidRegistration.success, false); assert.equal(invalidRegistration.structuredError.code, 'invalid_payload');  const keyState = await client.request('get_key_state', { keys: [18, 17, 16, 91] });
  assert.equal(keyState.success, true); assert.equal(keyState.result.states.length, 4);
  const invalidKeyState = await client.request('get_key_state', { keys: [0] });
  assert.equal(invalidKeyState.success, false); assert.equal(invalidKeyState.structuredError.code, 'invalid_payload');
  const original = await client.request('get_cursor_position', {});
  assert.equal(original.success, true);
  const x = original.result.x;
  const y = original.result.y;
  const targetX = x < 32000 ? x + 1 : x - 1;
  try {
    const moved = await client.request('move_pointer', { points: [{ x: targetX, y }], sleepMs: 0 });
    assert.equal(moved.success, true);
    assert.equal(moved.result.x, targetX);
    const dryClick = await client.request('click_pointer', { dryRun: true });
    assert.equal(dryClick.success, true);
    assert.equal(dryClick.result.clicked, false);
    const text = await client.request('send_text', { text: 'Neo', dryRun: true });
    assert.equal(text.success, true); assert.equal(text.result.sent, false); assert.equal(text.result.utf16Length, 3);
    const hotkey = await client.request('send_hotkey', { keys: [17, 86], dryRun: true });
    assert.equal(hotkey.success, true); assert.equal(hotkey.result.sent, false); assert.equal(hotkey.result.keyCount, 2);
    const invalidKey = await client.request('send_hotkey', { keys: [0], dryRun: true });
    assert.equal(invalidKey.success, false); assert.equal(invalidKey.structuredError.code, 'invalid_payload');
    const invalid = await client.request('move_pointer', { points: [{ x: 'bad', y }] });
    assert.equal(invalid.success, false);
    assert.equal(invalid.structuredError.code, 'invalid_payload');
  } finally {
    await client.request('move_pointer', { points: [{ x, y }], sleepMs: 0 });
    await client.stop();
  }
  console.log('PASS  native foreground, cursor move/restore, dry click, and payload rejection');
})().catch(error => { console.error(error); process.exitCode = 1; });
