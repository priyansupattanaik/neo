/** Local-only synthetic voice → STT → reasoning loop.
 * PowerShell creates a deterministic speech fixture for STT only.
 * Production TTS is Cartesia (not exercised here without a live key).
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
const { createTTSProvider } = require("../dist/services/tts/interface");

const phrase = "What direction is opposite north";
const wavPath = path.join(os.tmpdir(), `neo-voice-fixture-${process.pid}.wav`);
const psPath = path.join(os.tmpdir(), `neo-voice-fixture-${process.pid}.ps1`);
const escapedPath = wavPath.replaceAll("'", "''");
fs.writeFileSync(psPath, `Add-Type -AssemblyName System.Speech\n$s=New-Object System.Speech.Synthesis.SpeechSynthesizer\n$s.SetOutputToWaveFile('${escapedPath}')\n$s.Speak('${phrase}')\n$s.Dispose()\n`, "utf8");

(async () => {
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
    // Factory must be Cartesia-only (no alternate constructor)
    const mockSettings = {
      get(key) {
        if (key === "cartesiaApiKey") return process.env.CARTESIA_API_KEY || "test-key";
        if (key === "cartesiaVoiceId") return process.env.CARTESIA_VOICE_ID || "";
        if (key === "cartesiaModelId") return process.env.CARTESIA_MODEL_ID || "sonic-3.5";
        return undefined;
      },
    };
    assert.equal(createTTSProvider(mockSettings).constructor.name, "CartesiaTTS");
    const report = { fixture: "synthetic speech WAV", sourceSampleRate: metadata.sampleRate, transcript, answer, sttMs, reasoningMs, ttsProvider: "cartesia" };
    fs.mkdirSync(path.resolve("artifacts"), { recursive: true });
    fs.writeFileSync(path.resolve("artifacts/local-voice-loop.json"), JSON.stringify(report, null, 2));
    console.log(`PASS local voice loop: ${JSON.stringify(transcript)} → ${JSON.stringify(answer)} → CartesiaTTS factory`);
  } finally {
    await stopLocalPlanner().catch(() => {});
    await stopLocalSttWorker().catch(() => {});
    for (const file of [wavPath, psPath]) try { fs.unlinkSync(file); } catch { /* already removed */ }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
