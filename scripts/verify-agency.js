/**
 * Slim agency catalog integrity (runtime only — no consult bloat).
 */
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.join(__dirname, "..");
const { getAgencyCatalog, findAgencyAgent, getAgencyManager } = require(
  path.join(root, "dist", "agents", "agency", "index.js")
);

const catalog = getAgencyCatalog();
assert.ok(catalog.length >= 3 && catalog.length <= 8, "tiny runtime catalog only");
assert.ok(catalog.every((a) => a.id && a.name && a.mode === "runtime"));
assert.ok(!catalog.some((a) => a.mode === "consult"), "no consult personas");
assert.ok(!catalog.some((a) => /tiktok|salesforce|roblox|drupal|voice ai integration/i.test(a.id + a.name)));

const mgr = getAgencyManager();
assert.equal(mgr.parseCommand("list agents")?.type, "list");
assert.equal(mgr.parseCommand("open notepad"), null);

assert.ok(findAgencyAgent("orchestrator") || findAgencyAgent("agency-orchestrator"));
assert.ok(findAgencyAgent("neo-act") || findAgencyAgent("Act"));

console.log("PASS agency catalog (runtime-only, stripped)");
