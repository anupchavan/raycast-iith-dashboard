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
const { replaceCourse, sameItems, registrationConflicts, slotRefusal, isSlotOnly, isSlotClash } = loadHelper();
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
  return { target, run, api, registered, confirmed, pending, unrelated, queued, writes };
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

function pendingDrop(mixed = false) {
  const f = fixture();
  if (!mixed) {
    f.pending.shift();
    f.confirmed.pop();
  }
  Object.assign(f.target, {
    eligible: false,
    ineligibility_code: "SLOT_CONFLICT",
    windows: { registration_open: true, add_open: false },
  });
  const drop = { id: "existing", action: "drop", offering_id: "R" };
  f.pending.push(drop);
  const meeting = { day: 0, start: "08:00", end: "09:25", code: "R", name: "Algorithms", offeringId: "R" };
  const preview = (target) => registrationConflicts(target, [meeting], [drop]);
  assert.deepEqual(preview(course("T")), []);
  const conflicts = preview(f.target);
  assert.equal(conflicts[0].withName, "Algorithms");
  assert.equal(conflicts[0].pendingDropId, drop.id);
  f.confirmed.splice(0, 1, ...conflicts);
  return f;
}

test("a portal slot conflict names the pending drop and queues only the replacement", async () => {
  const f = pendingDrop();
  const original = structuredClone(f.pending);
  await f.run();
  assert.deepEqual(f.writes, ["add T"]);
  assert.deepEqual(f.pending.slice(0, 2), original);
});

test("also remove a conflicting addition without repeating an existing drop", async () => {
  const f = pendingDrop(true);
  await f.run();
  assert.deepEqual(f.writes, ["remove q", "add T"]);
  assert.deepEqual(
    f.pending.map((x) => x.id),
    ["old", "existing", "new"],
  );
});

test("stop if the confirmed drop was discarded or replaced", async () => {
  for (const discarded of [true, false]) {
    const f = pendingDrop();
    if (discarded) f.pending.pop();
    else f.pending.at(-1).id = "changed";
    await assert.rejects(f.run, /Registration has changed/);
    assert.deepEqual(f.writes, []);
  }
});

test("a persistent portal refusal preserves the existing drop", async () => {
  const f = pendingDrop();
  const original = structuredClone(f.pending);
  f.api.validate = () => ({ eligible: false, code: "SLOT_CONFLICT", message: "Slot still occupied" });
  await assert.rejects(f.run, /Slot still occupied/);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.pending, original);
});

test("recognize the short timetable refusal without hiding a second restriction", () => {
  const target = { ...course("CS5760"), eligible: false, ineligibility_message: "Timetable slot conflict" };
  assert.equal(isSlotOnly(target), true);
  assert.equal(
    isSlotOnly({
      ...target,
      ineligibility_code: 105,
      ineligibility_message: "Timetable slot conflict. Missing prerequisite.",
    }),
    false,
  );
  assert.equal(slotRefusal(new Error("Timetable slot conflict")), true);
  assert.equal(slotRefusal({ eligible: false, code: 105 }), true);
  assert.equal(
    slotRefusal({
      eligible: false,
      checks: [
        { name: "slot_conflict", passed: false },
        { name: "basket", passed: false },
      ],
    }),
    false,
  );
  assert.equal(
    slotRefusal(new Error("Review Pending Changes before submitting. Disha could not confirm the original draft.")),
    false,
  );
});

for (const stage of ["validation", "queue", "http"]) {
  test("surface a slot conflict at " + stage + " without losing an existing drop", async () => {
    const f = pendingDrop();
    const before = structuredClone(f.pending);
    const validation = {
      eligible: false,
      checks: [{ name: "slot_conflict", passed: false, message: "Timetable slot conflict" }],
    };
    if (stage === "validation") f.api.validate = () => validation;
    if (stage === "queue") f.api.queueAdd = () => ({ ok: false, validation });
    if (stage === "http")
      f.api.validate = () => {
        throw new Error("Timetable slot conflict");
      };
    await assert.rejects(f.run, slotRefusal);
    assert.deepEqual(f.pending, before);
    assert.deepEqual(f.writes, []);
  });
}

test("preserve a combined slot and prerequisite refusal before editing the draft", async () => {
  const f = fixture();
  f.api.validate = () => ({ eligible: false, code: "105", message: "Timetable slot conflict. Missing prerequisite." });
  await assert.rejects(f.run, (err) => !slotRefusal(err) && /Missing prerequisite/.test(err.message));
  assert.deepEqual(f.writes, []);
});

test("a message-only slot conflict permits a confirmed swap after revalidation", async () => {
  const f = fixture();
  f.api.validate = () =>
    f.pending.includes(f.queued) ? { eligible: false, message: "Timetable slot conflict" } : { eligible: true };
  await f.run();
  assert.deepEqual(f.writes, ["drop R", "remove q", "add T"]);
});
test("a combined catalog restriction shows the overlap but offers no swap", () => {
  const o = { ...course("T"), ineligibility_message: "Timetable slot conflict. Missing prerequisite." };
  assert.ok(isSlotClash(o));
  assert.ok(!isSlotOnly(o));
});

test("replaceCourse falls back to course slot_blocks when /timetable fails and sameItems is symmetric", async () => {
  const f = fixture();
  f.api.timetable = () => Promise.reject(new Error("Timetable service unavailable"));
  f.registered[0].slot_blocks = [{ time_range: "Mon 09:00-10:00" }];
  await f.run();
  assert.deepEqual(f.writes, ["drop R", "remove q", "add T"]);
  const x = { id: "1", offering_id: "a", action: "add" };
  const y = { id: "2", offering_id: "b", action: "add" };
  assert.equal(sameItems([x, x], [x, y]), false);
});
