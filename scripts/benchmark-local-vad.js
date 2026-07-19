const fs = require("node:fs");
const path = require("node:path");
const { waveToPcm16Mono } = require("../dist/services/transcription/wav-processing");
const { VadWorker } = require("../dist/services/transcription/vad-worker");

const wav = process.argv[2];
const runs = Number(process.argv[3] || 5);
if (!wav || !fs.existsSync(wav) || !Number.isInteger(runs) || runs < 3) throw new Error("Usage: node scripts/benchmark-local-vad.js <speech.wav> [runs>=3]");

(async () => {
  const { pcm } = waveToPcm16Mono(fs.readFileSync(wav));
  const silence = Buffer.alloc(pcm.length);
  const worker = new VadWorker();
  const samples = [];
  try {
    for (let i = 0; i < runs; i++) {
      for (const [kind, input] of [["speech", pcm], ["silence", silence]]) {
        const before = performance.now();
        const result = await worker.detect(input);
        samples.push({ kind, elapsedMs: performance.now() - before, ...result });
      }
    }
  } finally { await worker.stop(); }
  const times = samples.map(x => x.elapsedMs).sort((a, b) => a - b);
  const report = {
    engine: "silero-onnx", runs,
    medianMs: times[Math.floor(times.length / 2)], worstMs: times.at(-1),
    speechDetectionRate: samples.filter(x => x.kind === "speech" && x.hasSpeech).length / runs,
    silenceFalseActivationRate: samples.filter(x => x.kind === "silence" && x.hasSpeech).length / runs,
    samples,
  };
  fs.mkdirSync(path.resolve("artifacts"), { recursive: true });
  fs.writeFileSync(path.resolve("artifacts/local-vad-benchmark.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
