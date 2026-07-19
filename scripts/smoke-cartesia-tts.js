/**
 * Smoke-test Cartesia TTS (Katie female). Does not print API key.
 * node scripts/smoke-cartesia-tts.js
 */
const fs = require("fs");
const path = require("path");

function loadEnv() {
  const p = path.join(__dirname, "..", ".env");
  const out = {};
  if (!fs.existsSync(p)) return out;
  for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    ) {
      v = v.slice(1, -1);
    }
    out[m[1]] = v;
  }
  return out;
}

async function main() {
  const env = loadEnv();
  const key = env.CARTESIA_API_KEY || "";
  const voice =
    env.CARTESIA_VOICE_ID || "f786b574-daa5-4673-aa0c-cbe3e8534c02";
  const model = env.CARTESIA_MODEL_ID || "sonic-3.5";
  if (!key) {
    console.error("FAIL: CARTESIA_API_KEY missing in .env");
    process.exit(1);
  }

  const res = await fetch("https://api.cartesia.ai/tts/bytes", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      "Cartesia-Version": "2026-03-01",
    },
    body: JSON.stringify({
      model_id: model,
      transcript: "Hi, I am Neo, your screen companion.",
      voice: { mode: "id", id: voice },
      language: "en",
      generation_config: { volume: 1, speed: 0.95, emotion: "calm" },
      output_format: {
        container: "wav",
        encoding: "pcm_s16le",
        sample_rate: 44100,
      },
    }),
  });

  const buf = Buffer.from(await res.arrayBuffer());
  console.log(
    "status=",
    res.status,
    "bytes=",
    buf.length,
    "model=",
    model,
    "voice=",
    voice.slice(0, 8) + "… (Katie female)"
  );
  if (!res.ok) {
    console.error("body=", buf.toString("utf8").slice(0, 400));
    process.exit(1);
  }
  if (buf.length < 1000) {
    console.error("FAIL: audio too small");
    process.exit(1);
  }
  console.log("PASS: Cartesia returned natural WAV audio");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
