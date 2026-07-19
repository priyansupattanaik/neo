const assert = require("node:assert/strict");
const { matchUiaElement } = require("../dist/main/uia");
const element = (name, type = "Button", automationId = "") => ({ id: 1, name, type, automationId, className: "", x: 10, y: 10, width: 100, height: 40, cx: 60, cy: 30, physCx: 60, physCy: 30, runtimeId: "1", source: "uia" });

const unrelated = element("API endpoint", "Hyperlink", "endpoint");
assert.equal(matchUiaElement("Neo dry run target", [unrelated]), null, "one accidental token cannot verify a multi-token target");
const exact = element("Neo dry run target");
assert.equal(matchUiaElement("Neo dry run target", [unrelated, exact]).element.name, "Neo dry run target");
assert.equal(matchUiaElement("close", [element("Close")]).element.name, "Close");
assert.equal(matchUiaElement("preferred editor save", [element("Save preferred editor")]).element.name, "Save preferred editor");
console.log("PASS UIA scoring: exact/containment targets pass; weak accidental multi-token match abstains");
