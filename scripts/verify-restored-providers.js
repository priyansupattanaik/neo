const assert = require("node:assert/strict");
const path = require("node:path");
const { app } = require("electron");

(async () => {
  const installedUserData = path.join(process.env.APPDATA, "Neo");
  app.setPath("userData", installedUserData);
  await app.whenReady();
  const { SettingsStore } = require("../dist/main/settings");
  const { localPlanner } = require("../dist/services/local-planner");
  const { localVlm } = require("../dist/services/local-vlm");
  const { createTTSProvider } = require("../dist/services/tts/interface");
  const { createTranscriptionProvider } = require("../dist/services/transcription/interface");
  const settings = new SettingsStore();
  assert.equal(settings.envFilePath(), path.join(installedUserData, ".env"));
  assert.equal(settings.get("ttsProvider"), "cartesia");
  assert.equal(settings.get("transcriptionProvider"), "groq");
  assert.equal(settings.isHipaaMode(), false);
  assert.equal(createTTSProvider(settings).constructor.name, "CartesiaTTS");
  assert.equal(createTranscriptionProvider(settings).constructor.name, "GroqWhisperProvider");
  assert.equal(localPlanner().status().available, false);
  assert.equal(localVlm().status().available, false);
  console.log("PASS restored providers: installed Neo uses Cartesia + Groq; local planner/VLM are unavailable");
  app.quit();
})().catch(error => { console.error(error); app.exit(1); });