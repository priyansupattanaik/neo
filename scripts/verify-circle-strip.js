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

const a = stripModelReasoning(raw);
const b = stripPointTags(raw);
assert.ok(!/<think/i.test(a + b), "think tags must be stripped");
assert.ok(!/UI controls list/i.test(a + b), "UIA dump must be stripped");
assert.ok(!/Looking at the crop/i.test(a + b), "meta crop talk must be stripped");
assert.ok(!/\bthe user\b/i.test(a), "must not address them as the user");
assert.match(a, /plant|diagram|I've got/i);

const formalOnly = "The user has circled a section of search results. Looking at the full image...";
assert.equal(stripModelReasoning(formalOnly), "", "pure meta must become empty");
console.log("PASS circle explain output sanitization + Neo persona");
