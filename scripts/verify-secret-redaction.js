const assert = require("node:assert/strict");
const { redactForLog } = require("../dist/main/logging");

const token = ["gsk", "super", "secret", "token", "123456789"].join("_");
assert.equal(redactForLog(`Authorization: Bearer ${token}`), "Authorization: Bearer [REDACTED]");
assert.equal(redactForLog(`api_key=${token}`), "api_key=[REDACTED]");
assert.equal(redactForLog(`provider rejected ${["nvapi", "abcdefghijklmnop"].join("-")}`), "provider rejected [REDACTED]");
assert.deepEqual(redactForLog({ apiKey: token, nested: { password: token, safe: "model-name" }, list: [`token=${token}`] }), {
  apiKey: "[REDACTED]",
  nested: { password: "[REDACTED]", safe: "model-name" },
  list: ["token=[REDACTED]"],
});
const cyclic = { safe: "value" };
cyclic.self = cyclic;
assert.deepEqual(redactForLog(cyclic), { safe: "value", self: "[Circular]" });
const error = redactForLog(new Error(`Bearer ${token}`));
assert.equal(error.message, "Bearer [REDACTED]");
assert.doesNotMatch(error.stack, new RegExp(token));
assert.equal(redactForLog("ordinary diagnostic text"), "ordinary diagnostic text");
console.log("PASS secret redaction: strings, bearer, prefixes, assignments, objects, arrays, errors and cycles");
