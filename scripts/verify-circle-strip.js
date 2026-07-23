const assert = require("node:assert/strict");
const { stripModelReasoning, stripPointTags } = require("../dist/services/nvidia-nim");

const raw = [
  "<think>",
  "The user has circled a section of a web browser...",
  "Looking at the crop...",
  "UI controls list [85] \"How to Draw\"",
  "</think>",
  "",
  "I've got a plant structure diagram here — apical bud, nodes, leaf and stem cross-sections. Want me to open the full page?",
].join("\n");

const { humanizeCompanionAnswer, formatMemoryContext, NEO_COMPANION_PERSONA } = require("../dist/services/nvidia-nim");

const a = stripModelReasoning(raw);
const b = stripPointTags(raw);
assert.ok(!/<think/i.test(a + b), "think tags must be stripped");
assert.ok(!/UI controls list/i.test(a + b), "UIA dump must be stripped");
assert.ok(!/Looking at the crop/i.test(a + b), "meta crop talk must be stripped");
assert.ok(!/\bthe user\b/i.test(a), "must not address them as the user");
assert.match(a, /plant|diagram|I've got/i);

const formalOnly = "The user has circled a section of search results. Looking at the full image...";
assert.equal(stripModelReasoning(formalOnly), "", "pure meta must become empty");

const human = humanizeCompanionAnswer(
  "As an AI, I will now proceed to describe. The user has circled X. " + a
);
assert.ok(!/\bthe user\b/i.test(human), "humanize must drop the user");
assert.ok(!/As an AI/i.test(human), "humanize must drop AI preamble");
assert.match(NEO_COMPANION_PERSONA, /first person|Neo/i);
assert.match(formatMemoryContext("name: Alex"), /MEMORY/);
assert.equal(formatMemoryContext("  "), "");

// Noise labels (CDN hosts) must never drive circle answers
const { isNoiseRegionLabel, filterRegionLabels } = require("../dist/main/region-explain");
assert.equal(isNoiseRegionLabel("storage.googleapis.com"), true);
assert.equal(isNoiseRegionLabel("https://storage.googleapis.com/foo"), true);
assert.equal(isNoiseRegionLabel("Protein Structure"), false);
assert.deepEqual(
  filterRegionLabels(["storage.googleapis.com", "AMINO ACID", "STRUCTURE"]),
  ["AMINO ACID", "STRUCTURE"]
);

console.log("PASS circle explain output sanitization + Neo persona + humanize");
