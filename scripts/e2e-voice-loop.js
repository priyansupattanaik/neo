/** Local-only synthetic voice → STT → reasoning → native TTS loop.
 * PowerShell is used only to create the deterministic SAPI speech fixture;
 * the production Neo runtime uses the bundled native helper.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { waveToPcm16Mono } = require("../dist/services/transcription/wav-processing");
const { FasterWhisperLocalProvider } = require("../dist/services/transcription/faster-whisper-local");
const { localPlanner, stopLocalPlanner } = require("../dist/services/local-planner");
const { stopLocalSttWorker } = require("../dist/services/transcription/stt-worker");
const { NativeCoreClient, setActiveNativeCore } = require("../dist/main/native-core");
const { NativeSapiTTS } = require("../dist/services/tts/native-sapi");

const phrase = "What direction is opposite north";
const wavPath = path.join(os.tmpdir(), `neo-voice-fixture-${process.pid}.wav`);
const psPath = path.join(os.tmpdir(), `neo-voice-fixture-${process.pid}.ps1`);
const escapedPath = wavPath.replaceAll("'", "''");
fs.writeFileSync(psPath, `Add-Type -AssemblyName System.Speech\n$s=New-Object System.Speech.Synthesis.SpeechSynthesizer\n$s.SetOutputToWaveFile('${escapedPath}')\n$s.Speak('${phrase}')\n$s.Dispose()\n`, "utf8");

(async () => {
  const native = new NativeCoreClient(path.resolve("native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe"));
  try {
    execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psPath], { windowsHide: true, stdio: "ignore", timeout: 30_000 });
    const { pcm, metadata } = waveToPcm16Mono(fs.readFileSync(wavPath));
    const stt = new FasterWhisperLocalProvider();
    const sttStarted = performance.now();
    await stt.start(); stt.sendAudio(pcm); const transcript = await stt.stop();
    const sttMs = performance.now() - sttStarted;
    assert.match(transcript, /opposite north/i);
    const reasoningStarted = performance.now();
    const answer = await localPlanner().answerText(transcript);
    const reasoningMs = performance.now() - reasoningStarted;
    assert.match(answer, /south/i);
    await native.start(); setActiveNativeCore(native);
    await new NativeSapiTTS().speak(answer);
    const report = { fixture: "synthetic Windows SAPI", sourceSampleRate: metadata.sampleRate, transcript, answer, sttMs, reasoningMs, nativeTts: true };
    fs.mkdirSync(path.resolve("artifacts"), { recursive: true });
    fs.writeFileSync(path.resolve("artifacts/local-voice-loop.json"), JSON.stringify(report, null, 2));
    console.log(`PASS local voice loop: ${JSON.stringify(transcript)} → ${JSON.stringify(answer)} → native SAPI`);
  } finally {
    setActiveNativeCore(null);
    await native.stop().catch(() => {});
    await stopLocalPlanner().catch(() => {});
    await stopLocalSttWorker().catch(() => {});
    for (const file of [wavPath, psPath]) try { fs.unlinkSync(file); } catch { /* already removed */ }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
