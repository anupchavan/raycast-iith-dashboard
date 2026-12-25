const { test } = require("node:test");
const assert = require("node:assert/strict");
const registry = require("../src/degree-requirements.json");
const buckets = ["arts", "core", "dept", "engineering", "free", "sciences"];
function validate({ schemes }) {
  assert.ok(Array.isArray(schemes) && schemes.length);
  const prefixes = [];
  for (const s of schemes) {
    assert.deepEqual(Object.keys(s).sort(), ["adjustments", "prefix", "targets", "total"]);
    assert.match(s.prefix, /^[A-Z]{2,6}\d{2}[A-Z]{2,10}$/);
    assert.ok(
      !prefixes.some((p) => p.startsWith(s.prefix) || s.prefix.startsWith(p)),
      "Duplicate or overlapping batch prefix",
    );
    prefixes.push(s.prefix);
    assert.ok(Number.isFinite(s.total) && s.total > 0);
    assert.deepEqual(Object.keys(s.targets).sort(), buckets);
    for (const n of Object.values(s.targets)) assert.ok(Number.isFinite(n) && n >= 0 && n <= s.total);
    assert.equal(Object.getPrototypeOf(s.adjustments), Object.prototype);
    for (const [code, change] of Object.entries(s.adjustments)) {
      assert.match(code, /^[A-Z]{2,6}\d{3,5}[A-Z]?$/);
      assert.ok(Object.keys(change).length && Object.keys(change).every((k) => ["credits", "bucket"].includes(k)));
      if ("bucket" in change) assert.ok(buckets.includes(change.bucket));
      if ("credits" in change) assert.ok(Number.isFinite(change.credits) && change.credits > 0);
    }
  }
}
test("batch schemes have distinct prefixes, credit targets and valid adjustments", () => validate(registry));
test("reject invalid batch submissions", () => {
  const s = registry.schemes[0];
  for (const delta of [
    { prefix: s.prefix + "001" },
    { prefix: s.prefix },
    { total: -1, prefix: "XY25BTECH" },
    { prefix: "XY25BTECH", targets: {} },
    { prefix: "XY25BTECH", adjustments: { XY1000: { bucket: "typo" } } },
  ])
    assert.throws(() => validate({ schemes: [s, { ...s, ...delta }] }));
});
