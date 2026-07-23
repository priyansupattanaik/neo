const assert = require("node:assert/strict");
const { extractUserFact, buildDeterministicSummary, externalConversationHistory } = require("../dist/main/companion");

const { extractUserFacts } = require("../dist/main/companion");
assert.deepEqual(extractUserFact("My preferred editor is Notepad."), { name: "preferred editor", type: "user_fact", value: "Notepad" });
assert.deepEqual(extractUserFact("Actually, my preferred editor is Visual Studio Code!"), { name: "preferred editor", type: "user_fact", value: "Visual Studio Code" });
assert.equal(extractUserFact("my api key is secret-value"), null);
assert.equal(extractUserFact("please open notepad"), null);
assert.deepEqual(extractUserFact("Call me Alex"), { name: "name", type: "user_name", value: "Alex" });
assert.deepEqual(extractUserFact("My name is Priya"), { name: "name", type: "user_name", value: "Priya" });
assert.ok(extractUserFacts("I prefer dark mode").some((f) => f.type === "user_preference"));
const summary = buildDeterministicSummary([
  { role: "user", content: "I prefer UIA actions." },
  { role: "assistant", content: "Understood." },
  { role: "user", content: "Actually, my preferred editor is Visual Studio Code." },
  { role: "user", content: "Tell me a joke." },
]);
assert.match(summary, /prefer UIA actions/);
assert.match(summary, /preferred editor is Visual Studio Code/);
assert.doesNotMatch(summary, /Tell me a joke/);
assert.ok(summary.length <= 8000);
const privateHistory = [{ role: "user", content: "private" }];
assert.deepEqual(externalConversationHistory(privateHistory, false), []);
assert.deepEqual(externalConversationHistory(privateHistory, true), privateHistory);
assert.notEqual(externalConversationHistory(privateHistory, true), privateHistory);
console.log("PASS context construction: deterministic facts/corrections, sensitive-name rejection and bounded important-turn summary");
