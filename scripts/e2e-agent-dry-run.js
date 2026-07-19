const assert = require("node:assert/strict");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");
app.commandLine.appendSwitch("force-renderer-accessibility");

process.env.NEO_AGENT_DRY_RUN = "true";

(async () => {
  await app.whenReady();
  const { NativeCoreClient, setActiveNativeCore } = require("../dist/main/native-core");
  const native = new NativeCoreClient(path.resolve("native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe"));
  await native.start();
  setActiveNativeCore(native);

  const forbidden = name => () => { throw new Error(`dry-run called forbidden boundary: ${name}`); };
  require("node:child_process").spawn = forbidden("spawn");
  const pointer = require("../dist/main/pointer");
  pointer.clickAt = forbidden("clickAt");
  pointer.flyPointerTo = forbidden("flyPointerTo");
  pointer.pointAt = forbidden("pointAt");
  require("../dist/main/window-focus").focusWindow = forbidden("focusWindow");
  const keyboard = require("../dist/main/keyboard");
  for (const name of ["focusAddressBar", "pressEnter", "replaceFieldText", "typeChar", "typeText"]) keyboard[name] = forbidden(name);
  require("../dist/main/uia").invokeUiaElement = forbidden("invokeUiaElement");
  require("electron").shell.openExternal = forbidden("openExternal");
  const { createAgentContext, executeTool } = require("../dist/agents/tools");

  const win = new BrowserWindow({ width: 440, height: 260, show: false, alwaysOnTop: true });
  await win.loadURL("data:text/html," + encodeURIComponent("<!doctype html><title>NEO_DRY_RUN_READY</title><button style='width:240px;height:80px' onclick=\"document.title='NEO_DRY_RUN_CLICKED'\">Neo dry run target</button>"));
  win.show();
  win.focus();
  await new Promise(resolve => setTimeout(resolve, 600));
  const fixtureFocus = await native.request("focus_window", { processName: "electron", titleHints: ["NEO_DRY_RUN_READY"], timeoutMs: 5000 });
  assert.equal(fixtureFocus.success, true); assert.equal(fixtureFocus.result.focused, true);

  const context = createAgentContext(true);
  for (const call of [
    { tool: "open_app", label: "Open Notepad", args: { app: "notepad" } },
    { tool: "open_path", label: "Open C", args: { path: "C:\\" } },
    { tool: "open_url", label: "Open URL", args: { url: "https://example.invalid" } },
    { tool: "focus_window", label: "Focus", args: { process: "notepad" } },
    { tool: "type_text", label: "Type", args: { text: "must not appear" } },
    { tool: "hotkey", label: "Enter", args: { key: "enter" } },
  ]) {
    const result = await executeTool(call, context);
    assert.equal(result.ok, true);
    assert.equal(result.data.dryRun, true);
  }

  const click = await executeTool({ tool: "click_uia", label: "Resolve target", args: { query: "Neo dry run target", click: true, timeoutMs: 4000 } }, context);
  assert.equal(click.ok, true);
  assert.equal(click.data.dryRun, true);
  assert.equal(typeof click.data.targetSignature, "string");
  assert.match(click.data.targetSignature, /uia:.*Neo dry run target.*Button/i);
  assert.equal(win.webContents.getTitle(), "NEO_DRY_RUN_READY");

  win.destroy();
  setActiveNativeCore(null);
  await native.stop();
  console.log("PASS agent dry-run resolved UIA target without app launch, cursor movement, typing, hotkey, URL, focus, or click");
  app.exit(0);
})().catch(error => {
  console.error(error);
  app.exit(1);
});
