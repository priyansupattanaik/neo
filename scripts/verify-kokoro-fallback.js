const assert = require("node:assert/strict");
const path = require("node:path");
const { NativeCoreClient, setActiveNativeCore } = require("../dist/main/native-core");
const { KokoroLocalTTS } = require("../dist/services/tts/kokoro-local");
const { stopKokoroWorker } = require("../dist/services/tts/kokoro-worker");

(async () => {
  delete process.env.NEO_KOKORO_MODEL_DIR;
  const client = new NativeCoreClient(path.resolve("native/Neo.WinCore/bin/Debug/net8.0/Neo.WinCore.exe"));
  client.on("error", error => console.error("[kokoro-fallback]", error.message));
  try {
    await client.start();
    setActiveNativeCore(client);
    const tts = new KokoroLocalTTS();
    const speaking = tts.speak("Neo local fallback test.");
    await new Promise(resolve => setTimeout(resolve, 100));
    tts.stop();
    await speaking;
    const state = await client.request("get_tts_state", {});
    assert.equal(state.success, true);
    assert.equal(state.result.speaking, false);
    console.log("PASS Kokoro local provider: unavailable model falls back to cancellable native SAPI");
  } finally {
    setActiveNativeCore(null);
    await stopKokoroWorker();
    await client.stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
