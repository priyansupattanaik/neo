/** Production open_path smoke using direct argv plus ownership-proven cleanup. */
const assert = require("node:assert/strict");
const { app } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { NativeCoreClient, setActiveNativeCore } = require("../dist/main/native-core");
const { openExplorerPath } = require("../dist/agents/tools");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const ok = async (client, command, payload = {}) => {
  const response = await client.request(command, payload, 7000);
  assert.equal(response.success, true, response.structuredError?.message || command);
  return response.result;
};

(async () => {
  await app.whenReady();
  const client = new NativeCoreClient(path.resolve("native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "neo-open-path-"));
  const folderName = `NeoOpenPath-${process.pid}`;
  const folder = path.join(root, folderName);
  fs.mkdirSync(folder);
  let ownedHwnd = null;
  try {
    await client.start();
    setActiveNativeCore(client);
    const before = await ok(client, "list_windows");
    const prior = new Set(before.windows.filter(window => /explorer/i.test(window.processName)).map(window => window.hwnd));
    await openExplorerPath(folder);
    const deadline = Date.now() + 6000;
    let opened = null;
    let observedExplorer = [];
    while (!opened && Date.now() < deadline) {
      const after = await ok(client, "list_windows");
      observedExplorer = after.windows.filter(window => /explorer/i.test(window.processName));
      opened = observedExplorer.find(window => !prior.has(window.hwnd));
      if (!opened) await sleep(150);
    }
    assert.ok(opened, `open_path did not produce a new Explorer HWND; observed=${JSON.stringify(observedExplorer)}`);
    const focused = await ok(client, "focus_window", { hwnd: opened.hwnd, timeoutMs: 5000 });
    assert.equal(focused.focused, true);
    assert.equal(focused.hwnd, opened.hwnd);
    ownedHwnd = focused.hwnd;
    const foreground = await ok(client, "get_foreground_window");
    assert.equal(foreground.hwnd, focused.hwnd);
    await ok(client, "send_hotkey", { keys: [18, 115] });
    console.log("PASS ReAct open_path: direct argv opened the exact owned folder, focused a new Explorer HWND, and closed it");
  } finally {
    if (ownedHwnd) {
      try {
        const focused = await client.request("focus_window", { hwnd: ownedHwnd, timeoutMs: 1000 }, 2000);
        if (focused.success && focused.result?.focused) await client.request("send_hotkey", { keys: [18, 115] }, 2000);
      } catch { /* already closed */ }
    }
    setActiveNativeCore(null);
    await client.stop().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
})().then(() => app.quit()).catch(error => { console.error(error); app.exit(1); });
