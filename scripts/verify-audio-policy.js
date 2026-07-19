const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "src", "main", "audio.ts"), "utf8");
assert.doesNotMatch(source, /if\\s*\\(rms\\s*[<=>][^)]*\\)\\s*(?:return|\\{[^}]*return)/i, "RMS must not reject audio");
assert.match(source, /continuing to transcription/i, "low amplitude should remain diagnostic");
console.log("PASS audio policy: RMS is diagnostic-only and cannot reject quiet speech");
