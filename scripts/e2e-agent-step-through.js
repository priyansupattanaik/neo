const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const path = require("node:path");
app.commandLine.appendSwitch("force-renderer-accessibility");

process.env.NEO_AGENT_DRY_RUN = "false";
process.env.NEO_AGENT_STEP_THROUGH = "true";

(async () => {
  await app.whenReady();
  const { NativeCoreClient, setActiveNativeCore } = require("../dist/main/native-core");
  const { verificationSnapshot } = require("../dist/main/verification-state");
  const { continueStep } = require("../dist/main/step-gate");
  const { createAgentContext, executeTool } = require("../dist/agents/tools");
  const native = new NativeCoreClient(path.resolve("native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe"));
  await native.start();
  setActiveNativeCore(native);

  const win = new BrowserWindow({ width: 440, height: 260, show: false, alwaysOnTop: true });
  await win.loadURL("data:text/html," + encodeURIComponent("<!doctype html><title>NEO_STEP_READY</title><button style='width:240px;height:80px' onclick=\"document.title='NEO_STEP_CLICKED'\">Neo step target</button>"));
  win.show();
  win.focus();
  await new Promise(resolve => setTimeout(resolve, 500));
  const fixtureFocus = await native.request("focus_window", { processName: "electron", titleHints: ["NEO_STEP_READY"], timeoutMs: 5000 });
  assert.equal(fixtureFocus.success, true); assert.equal(fixtureFocus.result.focused, true);

  const action = executeTool({ tool: "click_uia", label: "Click owned fixture", args: { query: "Neo step target", click: true, timeoutMs: 4000 } }, createAgentContext(true));
  const deadline = Date.now() + 5000;
  while (!verificationSnapshot().stepThroughWaiting && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(verificationSnapshot().stepThroughWaiting, true);
  assert.match(verificationSnapshot().activeTool, /uia:.*Neo step target.*Button/i);
  assert.equal(win.webContents.getTitle(), "NEO_STEP_READY");
  assert.equal(continueStep(), true);
  const result = await action;
  assert.equal(result.ok, true);
  const clickDeadline = Date.now() + 3000;
  while (win.webContents.getTitle() !== "NEO_STEP_CLICKED" && Date.now() < clickDeadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(win.webContents.getTitle(), "NEO_STEP_CLICKED");

  win.destroy();
  setActiveNativeCore(null);
  await native.stop();
  console.log("PASS step-through E2E: resolved target, paused without input, continued explicitly, then activated owned UI");
  app.exit(0);
})().catch(error => { console.error(error); app.exit(1); });
