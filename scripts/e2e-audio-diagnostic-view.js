const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app } = require("electron");

app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "neo-audio-view-")));
(async () => {
  await app.whenReady();
  const { NativeCoreClient, setActiveNativeCore } = require("../dist/main/native-core");
  const { SettingsStore } = require("../dist/main/settings");
  const { AudioCapture } = require("../dist/main/audio");
  const native = new NativeCoreClient(path.resolve("native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe"));
  try {
    await native.start(); setActiveNativeCore(native);
    const audio = new AudioCapture(new SettingsStore());
    const devices = await audio.listDiagnosticDevices();
    assert.ok(devices.devices.length > 0);
    await audio.startDiagnosticMicTest(devices.defaultCommunicationsId || undefined);
    await new Promise(resolve => setTimeout(resolve, 3500));
    const result = await audio.stopDiagnosticMicTest();
    assert.equal(result.outputSampleRate, 16000); assert.ok(result.durationMs > 2500); assert.equal(typeof result.vad.available, "boolean");
    assert.equal((await audio.playDiagnosticMicTest("raw")).started, true);
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal((await audio.playDiagnosticMicTest("processed")).started, true);
    await audio.stopDiagnosticPlayback();
    fs.writeFileSync(path.resolve("artifacts/audio-diagnostic-view.json"), JSON.stringify({ deviceCount: devices.devices.length, nativeSampleRate: result.nativeSampleRate, nativeChannelCount: result.nativeChannelCount, outputSampleRate: result.outputSampleRate, durationMs: result.durationMs, peak: result.peak, rms: result.rms, clippedPercent: result.clippedPercent, vad: result.vad, transcriptLength: result.transcript.length, sttLatencyMs: result.sttLatencyMs, model: result.model, rawPlayback: true, processedPlayback: true }, null, 2));
    console.log(`PASS audio diagnostic view backend: devices=${devices.devices.length} ${result.nativeSampleRate}Hz/${result.nativeChannelCount}ch -> 16000Hz mono; raw+processed playback`);
  } finally { setActiveNativeCore(null); await native.stop(); app.quit(); }
})().catch(error => { console.error(error); app.exit(1); });
