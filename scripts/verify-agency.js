/**
 * Agency manager + catalog integrity (no Electron, no network).
 */
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.join(__dirname, "..");
const { getAgencyCatalog, findAgencyAgent, getAgencyManager } = require(
  path.join(root, "dist", "agents", "agency", "index.js")
);

const catalog = getAgencyCatalog();
assert.ok(catalog.length >= 8, "expected runtime + consult agents");
assert.ok(catalog.every((a) => a.id && a.name && a.mode && a.capabilities?.length));
assert.ok(catalog.some((a) => a.mode === "runtime"));
assert.ok(catalog.some((a) => a.mode === "consult" && a.systemPrompt));

// No marketing/sales bloat vendored wholesale
assert.ok(!catalog.some((a) => /tiktok|salesforce|roblox|drupal/i.test(a.id + a.name)));

const mgr = getAgencyManager();
assert.equal(mgr.parseCommand("list agents")?.type, "list");
assert.equal(mgr.parseCommand("activate Reality Checker")?.type, "activate");
assert.equal(mgr.parseCommand("deactivate agent")?.type, "deactivate");
assert.equal(mgr.parseCommand("open notepad"), null);

const act = mgr.activate("voice");
assert.equal(act.ok, true);
assert.equal(mgr.getActive()?.mode, "consult");
assert.ok(findAgencyAgent("orchestrator"));
assert.ok(findAgencyAgent("neo-react"));

mgr.deactivate();
assert.equal(mgr.getActive(), null);

// Runtime focus is allowed but still consult-safe messaging
const rt = mgr.activate("AgencyRuntime");
assert.equal(rt.ok, true);
assert.equal(rt.agent?.mode, "runtime");
assert.ok(findAgencyAgent("neo-react") || findAgencyAgent("AgencyRuntime"));

console.log("PASS agency catalog + manager commands");
