const { app, BrowserWindow, ipcMain } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

app.commandLine.appendSwitch("disable-gpu");

(async () => {
  await app.whenReady();
  let cancelled = 0;
  let continued = 0;
  const state = {
    traceId: "trace-fixture", dryRun: true, stepThrough: true, stepThroughWaiting: true, selectedMicrophone: "Fixture microphone", waveformLevel: 0.42,
    vadState: "speech", rawDurationMs: 1234, processedDurationMs: 1200, sttModel: "fixture-model",
    transcript: "<img src=x onerror=alert(1)> question 13", sttLatencyMs: 321, intent: "click",
    plan: ["observe: fixture", "click: answer"], activeTool: "Resolve answer", foregroundHwnd: "0x1234",
    targetSignature: "uia:answer:RadioButton", targetScore: 22, vlmUsed: false, coordinateActionAllowed: false,
    plannedPostcondition: "selected state changes", verificationResult: "PASS", loopCount: 1,
    sessionId: "session-fixture", ttsState: "idle", error: null,
  };
  ipcMain.handle("verification:state", () => state);
  ipcMain.handle("verification:continue", () => { continued += 1; return { continued: true }; });
  ipcMain.handle("verification:cancel", () => { cancelled += 1; return { cancelled: true }; });
  ipcMain.handle("diagnostics:status", () => ({ enabled: false, traceCount: 0, retentionDays: 3 }));
  ipcMain.handle("diagnostics:clear", () => ({ removed: 0 }));
  let micStarts = 0; let micStops = 0;
  ipcMain.handle("diagnostics:devices", () => ({ defaultCommunicationsId: "mic-1", devices: [{ id: "mic-1", name: "Fixture microphone", isDefaultCommunications: true }] }));
  ipcMain.handle("diagnostics:micStart", () => { micStarts += 1; return { active: true }; });
  ipcMain.handle("diagnostics:micStop", () => { micStops += 1; return { deviceId: "mic-1", nativeSampleRate: 48000, nativeChannelCount: 2, outputSampleRate: 16000, durationMs: 1200, peak: 0.5, rms: 0.1, clippedPercent: 0, vad: { available: true, hasSpeech: true }, transcript: "fixture transcript", model: "fixture-model", sttLatencyMs: 123 }; });
  ipcMain.handle("diagnostics:play", () => ({ started: true }));
  ipcMain.handle("diagnostics:stopPlayback", () => ({ stopped: true }));
  ipcMain.handle("local:readiness", () => ({}));
  ipcMain.handle("settings:migrationStatus", () => ({ state: "migrated", migratedKeys: ["alwaysOnTop"], cleanupAvailable: true }));
  ipcMain.handle("settings:cleanupLegacy", () => ({ cleaned: false, reason: "cancelled" }));
  ipcMain.handle("settings:getAll", () => ({ nvidiaNimApiKey: "", groqApiKey: "", aiProvider: "auto" }));

  const win = new BrowserWindow({ width: 820, height: 920, show: false, webPreferences: { preload: path.resolve("dist/preload/index.js"), contextIsolation: true, nodeIntegration: false } });
  await win.loadFile(path.resolve("src/renderer/settings/index.html"));
  await new Promise(resolve => setTimeout(resolve, 700));
  const rendered = await win.webContents.executeJavaScript(`(() => ({
    mode: document.getElementById('verification-mode').textContent,
    rows: document.getElementById('verification-fields').children.length,
    text: document.getElementById('verification-fields').textContent,
    images: document.getElementById('verification-fields').querySelectorAll('img').length,
    wave: document.getElementById('verification-wave').style.width,
    radius: getComputedStyle(document.getElementById('verification-card')).borderRadius,
    continueDisabled: document.getElementById('verification-continue').disabled,
    migration: document.getElementById('migration-status').textContent,
    cleanupHidden: document.getElementById('migration-cleanup').hidden,
    micRecord: document.getElementById('diagnostics-record').textContent,
    micDevice: document.getElementById('diagnostics-device').value,
    micSummary: document.getElementById('diagnostics-summary').textContent
  }))()`);
  assert.match(rendered.mode, /DRY-RUN/);
  assert.equal(rendered.rows, 48);
  assert.match(rendered.text, /trace-fixture/);
  assert.match(rendered.text, /<img src=x onerror=alert\(1\)> question 13/);
  assert.equal(rendered.images, 0);
  assert.equal(rendered.wave, "42%");
  assert.notEqual(rendered.radius, "0px");
  assert.equal(rendered.continueDisabled, false);
  assert.match(rendered.migration, /migrated.*alwaysOnTop.*not deleted/i);
  assert.equal(rendered.cleanupHidden, false);
  assert.equal(rendered.micRecord, "Record test");
  assert.equal(rendered.micDevice, "mic-1");
  await win.webContents.executeJavaScript("document.getElementById('diagnostics-record').click()");
  await new Promise(resolve => setTimeout(resolve, 50));
  await win.webContents.executeJavaScript("document.getElementById('diagnostics-record').click()");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(micStarts, 1); assert.equal(micStops, 1);
  const micSummary = await win.webContents.executeJavaScript("document.getElementById('diagnostics-summary').textContent");
  assert.match(micSummary, /48000 Hz/); assert.match(micSummary, /fixture transcript/);
  await win.webContents.executeJavaScript("document.getElementById('verification-continue').click()");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(continued, 1);
  await win.webContents.executeJavaScript("document.getElementById('verification-cancel').click()");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(cancelled, 1);
  const image = await win.capturePage();
  fs.mkdirSync(path.resolve("artifacts"), { recursive: true });
  fs.writeFileSync(path.resolve("artifacts/verification-ui.png"), image.toPNG());
  console.log("PASS verification UI: 24 live fields, microphone record/playback diagnostics, dry-run, safe text, rounded card, cancel IPC, screenshot");
  win.destroy();
  app.quit();
})().catch(error => { console.error(error); app.exit(1); });
