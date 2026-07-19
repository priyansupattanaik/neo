const assert = require("node:assert/strict");
const { validateTranscriptResult, repeatedTranscriptPattern } = require("../dist/services/transcription/stt-validation");
const { validateSttWorkerEnvelope } = require("../dist/services/transcription/stt-worker");

assert.deepEqual(validateTranscriptResult({ text: " hello ", segments: [{ start: 0, end: 1.2, text: "hello" }] }), { text: "hello", segments: [{ start: 0, end: 1.2, text: "hello" }] });
for (const invalid of [null, {}, { text: 4 }, { text: "ok", segments: {} }, { text: "ok", segments: [{ start: 2, end: 1, text: "bad" }] }]) {
  assert.throws(() => validateTranscriptResult(invalid), /STT/);
}
assert.equal(repeatedTranscriptPattern("thank you thank you thank you thank you"), "thank you");
assert.equal(repeatedTranscriptPattern("hello hello hello hello"), "hello");
assert.equal(repeatedTranscriptPattern("Open Notepad and type a concise project status update"), null);
assert.equal(repeatedTranscriptPattern("very very useful and very clear"), null);
assert.equal(validateSttWorkerEnvelope({ protocolVersion: 1, requestId: "r1", success: true, result: { text: "ok" }, elapsedMs: 2 }).requestId, "r1");
assert.equal(validateSttWorkerEnvelope({ protocolVersion: 1, requestId: "r2", success: false, structuredError: { code: "bad", message: "failed" }, elapsedMs: 1 }).success, false);
for (const invalid of [{}, { protocolVersion: 2, requestId: "r", success: true, result: {}, elapsedMs: 1 }, { protocolVersion: 1, requestId: "r", success: true, elapsedMs: 1 }, { protocolVersion: 1, requestId: "r", success: false, elapsedMs: 1 }]) assert.throws(() => validateSttWorkerEnvelope(invalid), /STT/);
console.log("PASS STT validation: typed result/segments, bounds, pathological repetition, normal repeated words");
