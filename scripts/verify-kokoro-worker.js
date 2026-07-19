const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const path = require("node:path");
const child = spawn("py", ["-3.11", path.join(__dirname, "..", "tts", "kokoro-worker", "neo_kokoro_worker.py")], { stdio: ["pipe", "pipe", "inherit"] });
let data = "";
let done = false;
child.stdin.write(JSON.stringify({ protocolVersion: 1, requestId: "health", command: "health", payload: {} }) + "\n");
child.stdout.on("data", chunk => { if (done) return; data += chunk; if (!data.includes("\n")) return; done = true; const response = JSON.parse(data.trim()); assert.equal(response.success, true); assert.equal(response.result.offlineReady, false); assert.equal(response.result.reason, "model_not_configured"); child.stdin.write(JSON.stringify({ protocolVersion: 1, requestId: "stop", command: "shutdown", payload: {} }) + "\n"); console.log("PASS Kokoro worker: explicit offline unavailable state, no implicit download"); });
setTimeout(() => { if (!done) { child.kill(); process.exitCode = 1; } }, 5000).unref();
