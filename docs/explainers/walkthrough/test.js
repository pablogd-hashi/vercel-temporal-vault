// node test.js : checks the walkthrough against the claims in the design, not against a run.
const assert = require("assert");
const { COLS, SCENARIOS, state } = require("./model.js");
const by = (id) => SCENARIOS.find((s) => s.id === id);
for (const sc of SCENARIOS) {
  for (const s of sc.steps) { assert(COLS.includes(s.f) && COLS.includes(s.t), sc.id + " " + s.label); }
  const end = state(sc, sc.steps.length);
  assert(end.indexes <= 1, sc.id + ": at most one committed mutation per operationId (ADR 0007)");
  for (const h of end.hist) assert(!/password|hvs\.|Bearer|secret/i.test(h), sc.id + ": no credentials in history");
}
assert.strictEqual(state(by("e3"), 99).indexes, 0, "revoked access: no mutation");
assert.strictEqual(by("e3").end, "ACCESS_DENIED");
assert.strictEqual(state(by("e4"), 99).indexes, 0, "injection: no mutation");
assert.strictEqual(state(by("e5"), 99).indexes, 1, "crash after commit: built once");
assert(by("e1").steps.findIndex((s) => s.label === "killed") < by("e1").steps.findIndex((s) => s.label === "approve(grant)"), "approval arrives while the Worker is down");
console.log("ok: " + SCENARIOS.length + " scenarios");
