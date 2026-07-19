const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { NativeCoreClient } = require("../dist/main/native-core");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const requestOk = async (client, command, payload = {}, timeout = 5000) => {
  const response = await client.request(command, payload, timeout);
  assert.equal(response.success, true, `${command}: ${response.structuredError?.message || "failed"}`);
  return response.result;
};

(async () => {
  const client = new NativeCoreClient(path.resolve("native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe"));
  await client.start();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "neo-e2e-"));
  const noteName = `neo-owned-${process.pid}.txt`;
  const notePath = path.join(root, noteName);
  const expected = `Neo disposable Notepad verification ${process.pid}`;
  fs.writeFileSync(notePath, "fixture", "utf8");
  const ownedPids = new Set();

  try {
    const initial = await requestOk(client, "list_windows");
    const priorNotepad = new Set(initial.windows.filter(window => /notepad/i.test(window.processName)).map(window => window.processId));
    spawn("notepad.exe", [notePath], { detached: true, windowsHide: false, stdio: "ignore" }).unref();
    await sleep(1200);
    const focusedNote = await requestOk(client, "focus_window", { processName: "notepad", titleHints: [noteName], timeoutMs: 5000 });
    assert.equal(focusedNote.focused, true);
    assert.equal(priorNotepad.has(focusedNote.processId), false, "focused Notepad PID existed before the test");
    ownedPids.add(focusedNote.processId);
    const noteForeground = await requestOk(client, "get_foreground_window");
    assert.equal(noteForeground.processId, focusedNote.processId);
    const noteScan = await requestOk(client, "scan_uia", { maxElements: 180 });
    const editor = noteScan.elements.find(element => Array.isArray(element.patterns) && element.patterns.includes("Value") && /document|edit/i.test(element.controlType));
    assert.ok(editor, "Notepad exposed no foreground ValuePattern editor");
    const setValue = await requestOk(client, "set_uia_value", { target: { runtimeId: editor.runtimeId, automationId: editor.automationId || undefined, name: editor.name || undefined, controlType: editor.controlType }, value: expected });
    assert.equal(setValue.set, true);
    await requestOk(client, "send_hotkey", { keys: [17, 83] });
    await sleep(800);
    assert.equal(fs.readFileSync(notePath, "utf8").replace(/^\uFEFF/, ""), expected);
    await requestOk(client, "send_hotkey", { keys: [18, 115] });
    await sleep(500);
    const afterNote = await requestOk(client, "list_windows");
    if (!afterNote.windows.some(window => window.processId === focusedNote.processId)) ownedPids.delete(focusedNote.processId);

    const beforeCalc = await requestOk(client, "list_windows");
    const priorCalc = new Set(beforeCalc.windows.filter(window => /calculator/i.test(window.processName) || /calculator/i.test(window.title)).map(window => window.processId));
    assert.equal(priorCalc.size, 0, "Calculator already open; refusing to reuse a user window");
    spawn("calc.exe", [], { detached: true, windowsHide: false, stdio: "ignore" }).unref();
    await sleep(1300);
    const focusedCalc = await requestOk(client, "focus_window", { processName: "calculatorapp", titleHints: ["calculator"], timeoutMs: 5000 });
    assert.equal(focusedCalc.focused, true);
    assert.equal(priorCalc.has(focusedCalc.processId), false);
    ownedPids.add(focusedCalc.processId);
    await requestOk(client, "send_text", { text: "2+3=" });
    await sleep(500);
    const calcScan = await requestOk(client, "scan_uia", { maxElements: 180 });
    const calcNames = calcScan.elements.map(element => element.name).filter(Boolean).join(" | ");
    assert.match(calcNames, /display is 5|\b5\b/i);
    await requestOk(client, "send_hotkey", { keys: [18, 115] });
    await sleep(400);
    const afterCalc = await requestOk(client, "list_windows");
    if (!afterCalc.windows.some(window => window.processId === focusedCalc.processId)) ownedPids.delete(focusedCalc.processId);

    const folderName = `NeoExplorer-${process.pid}`;
    const folder = path.join(root, folderName);
    fs.mkdirSync(folder);
    const beforeExplorer = await requestOk(client, "list_windows");
    const priorExplorerHwnds = new Set(beforeExplorer.windows.filter(window => /explorer/i.test(window.processName)).map(window => window.hwnd));
    spawn("explorer.exe", [folder], { detached: true, windowsHide: false, stdio: "ignore" }).unref();
    await sleep(1200);
    const focusedExplorer = await requestOk(client, "focus_window", { processName: "explorer", titleHints: [folderName], timeoutMs: 5000 });
    assert.equal(focusedExplorer.focused, true);
    assert.equal(priorExplorerHwnds.has(focusedExplorer.hwnd), false, "Explorer reused a pre-existing user window");
    const explorerForeground = await requestOk(client, "get_foreground_window");
    assert.equal(explorerForeground.hwnd, focusedExplorer.hwnd);
    assert.match(explorerForeground.title, new RegExp(folderName, "i"));
    await requestOk(client, "send_hotkey", { keys: [18, 115] });

    console.log("PASS disposable Windows E2E: Notepad save verified by file, Calculator result verified by UIA, Explorer unique HWND verified");
  } finally {
    for (const pid of ownedPids) { try { process.kill(pid); } catch {} }
    await client.stop().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });