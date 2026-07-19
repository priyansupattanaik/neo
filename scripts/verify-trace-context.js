const assert = require("node:assert/strict");
const { beginTrace, currentTraceId } = require("../dist/main/trace");
const { logCrewAgent } = require("../dist/agents/crew");

(async () => {
  const id = beginTrace("trace-fixture-123");
  assert.equal(id, "trace-fixture-123");
  await Promise.resolve();
  assert.equal(currentTraceId(), "trace-fixture-123");
  let line = "";
  const original = console.log;
  console.log = value => { line = String(value); };
  try { logCrewAgent("Intent", "classified"); } finally { console.log = original; }
  assert.match(line, /Crew\/Intent\/trace=trace-fixture-123/);
  console.log("PASS trace context: ID survives async boundary and prefixes crew stages");
})().catch(error => { console.error(error); process.exitCode = 1; });
