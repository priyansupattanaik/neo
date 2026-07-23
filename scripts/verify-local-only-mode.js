const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app } = require("electron");

process.env.HIPAA_MODE = "true";
process.env.TRANSCRIPTION_PROVIDER = "groq";
process.env.TTS_PROVIDER = "cartesia";
process.env.NVIDIA_NIM_API_KEY = "fixture-cloud-key";
process.env.GROQ_API_KEY = "fixture-groq-key";
process.env.CARTESIA_API_KEY = "fixture-cartesia-key";

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "neo-local-only-"));
  app.setPath("userData", profile);
  await app.whenReady();
  try {
    const { SettingsStore } = require("../dist/main/settings");
    const { createTranscriptionProvider } = require("../dist/services/transcription/interface");
    const { createTTSProvider } = require("../dist/services/tts/interface");
    const { CompanionManager } = require("../dist/main/companion");
    const settings = new SettingsStore();
    assert.equal(settings.isHipaaMode(), true);
    assert.equal(createTranscriptionProvider(settings).constructor.name, "FasterWhisperLocalProvider");
    // TTS is always Cartesia (only provider); HIPAA still blocks cloud vision
    assert.equal(createTTSProvider(settings).constructor.name, "CartesiaTTS");
    assert.equal(CompanionManager.prototype.canUseCloud.call({ settings }), false);
    console.log("PASS local-only privacy mode: cloud vision blocked; TTS remains Cartesia-only");
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
    app.quit();
  }
})().catch(error => { console.error(error); app.exit(1); });
