const assert = require("node:assert/strict");
const { waitForStep, continueStep, cancelStep } = require("../dist/main/step-gate");
const { verificationSnapshot } = require("../dist/main/verification-state");

(async () => {
  const allowed = waitForStep("Open disposable fixture");
  assert.equal(verificationSnapshot().stepThroughWaiting, true);
  assert.equal(continueStep(), true);
  assert.equal(await allowed, true);
  assert.equal(verificationSnapshot().stepThroughWaiting, false);

  const cancelled = waitForStep("Click disposable fixture");
  assert.equal(cancelStep(), true);
  assert.equal(await cancelled, false);
  assert.match(verificationSnapshot().verificationResult, /cancelled before Click disposable fixture/);
  assert.equal(cancelStep(), false);
  console.log("PASS step-through gate: wait, continue, cancel, state visibility, no orphaned waiter");
})().catch(error => { console.error(error); process.exitCode = 1; });
