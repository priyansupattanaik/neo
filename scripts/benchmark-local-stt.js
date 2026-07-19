const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const python = process.env.NEO_PYTHON || path.resolve(".venv-local/Scripts/python.exe");
const worker = path.resolve("stt/worker/neo_stt_worker.py");
const wavPath = process.argv[2];
const expected = process.argv[3];
const runs = Number(process.argv[4] || 5);
if (!wavPath || !expected || !fs.existsSync(wavPath) || !Number.isInteger(runs) || runs < 3) {
  throw new Error("Usage: node scripts/benchmark-local-stt.js <wav> <expected text> [runs>=3]");
}

const child = spawn(python, [worker], { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] });
let buffered = "";
const pending = [];
child.stdout.on("data", chunk => {
  buffered += chunk.toString("utf8");
  for (;;) {
    const newline = buffered.indexOf("\n");
    if (newline < 0) break;
    const line = buffered.slice(0, newline); buffered = buffered.slice(newline + 1);
    pending.shift()?.resolve(JSON.parse(line));
  }
});
function request(command, payload = {}, timeoutMs = 300000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${command} timed out`)), timeoutMs);
    pending.push({ resolve: value => { clearTimeout(timer); resolve(value); } });
    child.stdin.write(JSON.stringify({ protocolVersion: 1, requestId: `${command}-${Date.now()}`, command, payload }) + "\n");
  });
}
function words(text) { return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean); }
function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prior = row[0]; row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const old = row[j]; row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prior + (a[i - 1] === b[j - 1] ? 0 : 1)); prior = old;
    }
  }
  return row[b.length];
}
(async () => {
  const started = performance.now();
  const warmup = await request("warmup");
  if (!warmup.success) throw new Error(JSON.stringify(warmup.structuredError));
  const coldLoadMs = performance.now() - started;
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const before = performance.now();
    const response = await request("transcribe", { wavPath, language: "en", beamSize: 5 });
    if (!response.success) throw new Error(JSON.stringify(response.structuredError));
    const text = response.result.text;
    samples.push({ elapsedMs: performance.now() - before, workerElapsedMs: response.elapsedMs, text, wer: distance(words(expected), words(text)) / words(expected).length });
  }
  const sorted = samples.map(x => x.elapsedMs).sort((a, b) => a - b);
  const report = { model: warmup.result.modelPath, coldLoadMs, runs, medianMs: sorted[Math.floor(sorted.length / 2)], worstMs: sorted.at(-1), medianWer: samples.map(x => x.wer).sort((a, b) => a - b)[Math.floor(samples.length / 2)], firstWordPass: samples.every(x => words(x.text)[0] === words(expected)[0]), lastWordPass: samples.every(x => words(x.text).at(-1) === words(expected).at(-1)), samples };
  fs.mkdirSync(path.resolve("artifacts"), { recursive: true });
  fs.writeFileSync(path.resolve("artifacts/local-stt-benchmark.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await request("shutdown", {}, 5000); child.stdin.end();
})().catch(error => { child.kill(); console.error(error); process.exitCode = 1; });
