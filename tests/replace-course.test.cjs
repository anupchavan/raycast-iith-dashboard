// Run from this checkout with node --test tests/replace-course.test.cjs.
// Exercise the real timetable parser and draft helper without Raycast or a Pulse session.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const ts = require("typescript");
const fs = require("node:fs");
const Module = require("node:module");

function loadHelper() {
  const load = Module._load;
  const original = require.extensions[".ts"];
  try {
    Module._load = function (name, ...args) {
      if (name === "@raycast/api") return { Cache: class {} };
      if (name === "./session") return {};
      return load.call(this, name, ...args);
    };
    require.extensions[".ts"] = function (module, filename) {
      const result = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 },
      });
      module._compile(result.outputText, filename);
    };
    return require("../src/lib/replace-course.ts");
  } finally {
    Module._load = load;
    if (original) require.extensions[".ts"] = original;
    else delete require.extensions[".ts"];
  }
}
const { replaceCourse, sameItems } = loadHelper();
const period = "mock semester";
const times = "Mon 08:00-09:25; Thu 13:00-14:25";
function course(id) {
  return {
    course_code: id,
    offering_id: id,
    course_name: id,
    slot_time_range: times,
    period_name: period,
    time_range: times,
  };
}

// R is registered, Q is a pending addition, T would replace both.
function fixture() {
  const target = course("T");
  const registered = [course("R")];
  const confirmed = ["R", "Q"].map((id) => ({ withCode: id, withOfferingId: id }));
  const unrelated = { id: "old", action: "drop", offering_id: "D" };
  const queued = { id: "q", action: "add", offering_id: "Q", basket_id: "custom", registration_type: "Regular" };
  const pending = [queued, unrelated];
  const writes = [];
  const draft = () => structuredClone({ pending, period_name: period });
  const api = {
    available: () => ({ items: [target, course("Q")] }),
    draft,
    myCourses: () => registered,
    timetable: () => ({ items: registered, period_name: period }),
    validate: () =>
      pending.includes(queued)
        ? { eligible: false, checks: [{ name: "slot_conflict", passed: false }] }
        : { eligible: true },
    queueDrop(id) {
      writes.push("drop " + id);
      pending.push({ id: "d", action: "drop", offering_id: id });
      return { ok: true, draft: draft() };
    },
    queueAdd(body) {
      writes.push("add " + body.offering_id);
      pending.push({ id: "new", action: "add", ...body });
      return { ok: true, draft: draft() };
    },
    removeDraftItem(p, id) {
      assert.equal(p, period);
      writes.push("remove " + id);
      const index = pending.findIndex((x) => x.id === id);
      assert.notEqual(index, -1);
      pending.splice(index, 1);
      return draft();
    },
  };
  const run = () =>
    replaceCourse(api, period, target, confirmed, { offering_id: "T", registration_type: "Regular", basket_id: "b" }, [
      "Q",
    ]);
  return { run, api, registered, confirmed, pending, unrelated, queued, writes };
}

test("replace every conflict once and preserve unrelated pending changes", async () => {
  const f = fixture();
  f.confirmed.push({ ...f.confirmed[0] });
  await f.run();
  assert.deepEqual(f.writes, ["drop R", "remove q", "add T"]);
  assert.deepEqual(
    f.pending.map((x) => x.offering_id),
    ["D", "R", "T"],
  );
  assert.equal(f.pending[0], f.unrelated);
});

for (const [name, change, reason] of [
  ["new conflict", (f) => f.registered.push(course("other")), /Registration has changed/],
  [
    "ambiguous offering",
    (f) => f.registered.push({ ...course("R"), offering_id: "other" }),
    /Registration has changed/,
  ],
  ["different offering with same code", (f) => (f.registered[0].offering_id = "new"), /Registration has changed/],
  [
    "pending addition became registered",
    (f) => {
      f.pending.shift();
      f.registered.push(course("Q"));
    },
    /Registration has changed/,
  ],
  ["missing original basket", (f) => delete f.queued.basket_id, /original options/],
  [
    "closed drop window",
    (f) => (f.registered[0].windows = { registration_open: false, drop_open: false }),
    /drop window/,
  ],
  [
    "other eligibility issue alongside slot conflict",
    (f) =>
      (f.api.validate = () => ({
        eligible: false,
        checks: [
          { name: "slot_conflict", passed: false },
          { name: "prerequisites", passed: false, message: "Missing prerequisite" },
        ],
      })),
    /Missing prerequisite/,
  ],
]) {
  test("no writes for " + name, async () => {
    const f = fixture();
    change(f);
    await assert.rejects(f.run(), reason);
    assert.deepEqual(f.writes, []);
  });
}

for (const stage of ["validation", "addition"]) {
  test("restore the original draft after failed " + stage, async () => {
    const f = fixture();
    if (stage === "validation") f.api.validate = () => ({ eligible: false, code: "105" });
    else {
      const add = f.api.queueAdd;
      f.api.queueAdd = (body) => (body.offering_id === "T" ? { ok: false } : add(body));
    }
    await assert.rejects(f.run(), /Disha refused T/);
    assert.deepEqual(f.writes, ["drop R", "remove q", "add Q", "remove d"]);
    assert.deepEqual(f.pending, [f.unrelated, { ...f.queued, id: "new" }]);
  });
}

test("never undo a potentially successful replacement on timeout", async () => {
  const f = fixture();
  const add = f.api.queueAdd;
  f.api.queueAdd = (body) => {
    add(body);
    throw Error("timed out");
  };
  await assert.rejects(f.run(), /Review Pending Changes/);
  assert.deepEqual(f.writes, ["drop R", "remove q", "add T"]);
  assert.equal(f.pending[0], f.unrelated);
});

test("leave concurrent edits untouched and warn if recovery is unsafe", async () => {
  const f = fixture();
  f.api.queueAdd = () => {
    f.pending.push({ id: "concurrent", offering_id: "other", action: "drop" });
    return { ok: false };
  };
  await assert.rejects(f.run(), /Review Pending Changes/);
  assert.deepEqual(f.writes, ["drop R", "remove q"]);
  assert.equal(f.pending.at(-1).id, "concurrent");
});

test("submit accepts reorder but rejects edited options or swapped offerings", () => {
  const { pending } = fixture();
  assert.equal(sameItems(pending, [...pending].reverse()), true);
  for (const key of ["action", "credits", "offering_id", "basket_id", "course_name", "registration_type", "id"]) {
    const changed = structuredClone(pending);
    changed[0][key] = "other";
    assert.equal(sameItems(pending, changed), false, key);
  }
});
