const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
app.commandLine.appendSwitch("force-renderer-accessibility");

const now = () => performance.now();
const stats = values => ({ median: [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)], worst: Math.max(...values), samples: values.length });

(async () => {
  await app.whenReady();
  const { NativeCoreClient, setActiveNativeCore } = require("../dist/main/native-core");
  const { scanUiAutomation, matchUiaElement } = require("../dist/main/uia");
  const native = new NativeCoreClient(path.resolve("native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe"));
  await native.start();
  setActiveNativeCore(native);
  const win = new BrowserWindow({ width: 720, height: 520, show: false, alwaysOnTop: true });
  const buttons = Array.from({ length: 10 }, (_, index) => `<button style="margin:8px;width:190px;height:54px" onclick="document.title='NEO_BENCH_'+((Number(document.title.split('_').pop())||0)+1)">Benchmark Target ${["Zero","One","Two","Three","Four","Five","Six","Seven","Eight","Nine"][index]}</button>`).join("");
  await win.loadURL("data:text/html," + encodeURIComponent(`<!doctype html><title>NEO_BENCH_0</title>${buttons}`));
  win.show(); win.focus();
  await new Promise(resolve => setTimeout(resolve, 700));
  const fixtureFocus = await native.request("focus_window", { processName: "electron", titleHints: ["NEO_BENCH_0"], timeoutMs: 5000 });
  assert.equal(fixtureFocus.success, true); assert.equal(fixtureFocus.result.focused, true);

  const scanMs = [], matchMs = [], invokeMs = [], verifyMs = [], totalMs = [];
  let wrongTargets = 0, falseSuccesses = 0;
  for (let sample = 0; sample < 15; sample++) {
    const totalStart = now();
    const scanStart = now();
    const scan = await scanUiAutomation({ maxElements: 300 });
    scanMs.push(now() - scanStart);
    const matchStart = now();
    const match = matchUiaElement("Benchmark Target Seven", scan.elements);
    matchMs.push(now() - matchStart);
    assert.ok(match);
    if (match.element.name !== "Benchmark Target Seven") wrongTargets += 1;
    const beforeTitle = win.webContents.getTitle();
    const invokeStart = now();
    const invoked = await native.request("invoke_uia", { target: { name: match.element.name, controlType: match.element.type }, dryRun: false }, 5000);
    invokeMs.push(now() - invokeStart);
    assert.equal(invoked.success, true);
    const verifyStart = now();
    const deadline = Date.now() + 1500;
    while (win.webContents.getTitle() === beforeTitle && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    const changed = win.webContents.getTitle() !== beforeTitle;
    verifyMs.push(now() - verifyStart);
    if (invoked.result?.invoked && !changed) falseSuccesses += 1;
    assert.equal(changed, true);
    totalMs.push(now() - totalStart);
  }
  const report = {
    generatedAt: new Date().toISOString(), fixture: "owned Electron accessibility window", samples: 15,
    uiAutomation: { scanMs: stats(scanMs), matchMs: stats(matchMs), invokeMs: stats(invokeMs), verificationMs: stats(verifyMs), totalSimpleActionMs: stats(totalMs), wrongTargetRate: wrongTargets / 15, falseSuccessRate: falseSuccesses / 15 },
  };
  fs.mkdirSync(path.resolve("artifacts"), { recursive: true });
  fs.writeFileSync(path.resolve("artifacts/automation-benchmark.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
  win.destroy(); setActiveNativeCore(null); await native.stop(); app.exit(0);
})().catch(error => { console.error(error); app.exit(1); });
