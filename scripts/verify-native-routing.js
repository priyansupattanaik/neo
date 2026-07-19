const assert = require('node:assert/strict');
const path = require('node:path');
const childProcess = require('node:child_process');
const { NativeCoreClient, setActiveNativeCore } = require('../dist/main/native-core');

(async () => {
  const client = new NativeCoreClient(path.resolve('native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe'));
  client.on('error', error => console.error('[native-routing]', error.message));
  await client.start();
  const original = await client.request('get_cursor_position', {});
  assert.equal(original.success, true);
  const oldExecFile = childProcess.execFile;
  childProcess.execFile = () => { throw new Error('PowerShell compatibility path was invoked'); };
  setActiveNativeCore(client);
  const { setCursorPosPhysical, movePathPhysical, tapVk, pressChordVks } = require('../dist/main/win32');
  const { focusWindow } = require('../dist/main/window-focus');
  try {
    await setCursorPosPhysical(original.result.x, original.result.y);
    const output = await movePathPhysical([{ x: original.result.x, y: original.result.y }], { sleepMs: 0 });
    assert.equal(output, `${original.result.x},${original.result.y}`);
    const fakeRequests = [];
    setActiveNativeCore({ request: async (command, payload) => { fakeRequests.push({ command, payload }); return command === 'focus_window' ? { success: true, result: { focused: true, processName: 'fixture', title: 'Fixture', hwnd: '0x1', observedHwnd: '0x1' } } : { success: true }; } });
    await tapVk(13);
    await pressChordVks([17, 86]);
    const focus = await focusWindow({ processName: 'fixture', timeoutMs: 0 });
    assert.equal(focus.ok, true);
    assert.deepEqual(fakeRequests, [
      { command: 'send_hotkey', payload: { keys: [13] } },
      { command: 'send_hotkey', payload: { keys: [17, 86] } },
      { command: 'focus_window', payload: { processName: 'fixture', titleHints: [], timeoutMs: 0 } },
    ]);
  } finally {
    setActiveNativeCore(null);
    childProcess.execFile = oldExecFile;
    await client.stop();
  }
  console.log('PASS  shared cursor helper uses native core without PowerShell');
})().catch(error => { console.error(error); process.exitCode = 1; });
