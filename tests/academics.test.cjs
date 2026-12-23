const assert = require("node:assert/strict");
const { test } = require("node:test");
const ts = require("typescript");
const fs = require("node:fs");
const Module = require("node:module");

// In-memory Raycast cache and portal responses. No local profile or network access.
const storage = new Map();
const portal = {};
const load = Module._load;
const original = require.extensions[".ts"];
function academics() {
  try {
    Module._load = function (name, ...args) {
      if (name === "@raycast/api")
        return {
          Cache: class {
            get(k) {
              return storage.get(k);
            }
            set(k, v) {
              storage.set(k, v);
            }
          },
        };
      if (name === "./session") return { api: () => portal, getProfile: () => ({ roll: portal.roll ?? "test" }) };
      return load.call(this, name, ...args);
    };
    require.extensions[".ts"] = (mod, path) =>
      mod._compile(
        ts.transpileModule(fs.readFileSync(path, "utf8"), {
          compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 },
        }).outputText,
        path,
      );
    return {
      ...require("../src/lib/api.ts"),
      ...require("../src/lib/grades.ts"),
      ...require("../src/lib/academic-calendar.ts"),
      ...require("../src/lib/ics.ts"),
    };
  } finally {
    Module._load = load;
    if (original) require.extensions[".ts"] = original;
    else delete require.extensions[".ts"];
  }
}
const {
  AuthError,
  DishaError,
  loadCoursesAndGrades,
  academicCalendar,
  buildIcs,
  buildAcademicSummary,
  buildSemesters,
  academicSummaryText,
} = academics();

test("IITH spring calendar has 12 teaching weekdays per segment and supports both names", () => {
  const cal = academicCalendar("JAN-JUN 2027");
  assert.equal(academicCalendar("Jan-Apr 2027"), cal);
  assert.equal(academicCalendar("JAN-JUN 2028"), undefined);
  assert.deepEqual(
    cal.segments.map(({ start, end }) => {
      let n = 0;
      for (let d = new Date(start); d <= new Date(end); d.setUTCDate(d.getUTCDate() + 1)) {
        const day = d.toISOString().slice(0, 10);
        if (d.getUTCDay() % 6 !== 0 && !cal.noClasses.some((h) => h.start <= day && day <= h.end)) n++;
      }
      return n;
    }),
    [12, 12, 12, 12, 12, 12],
  );
  const { text } = buildIcs(
    cal,
    [{ code: "TEST", name: "Lecture", day: 0, start: "09:00", end: "10:00", segments: "16" }],
    { academicDates: true },
  );
  assert.match(text, /20270322T090000/);
  assert.match(text, /20270419T090000/);
  assert.match(text, /20270427T182959Z/);
});

test("earned credits, weighted credits and partial-semester credits are distinct", () => {
  const period = "JAN-JUN 2027",
    now = Date.parse("2027-02-16");
  const letters = ["A", "S", "F", "I", "U", "Audit", "FR", "FS"];
  const courses = [...letters, "pending"].map((course_code) => ({ course_code, period_name: period, credits: 3 }));
  courses.push(
    { course_code: "old", period_name: "JUL-NOV 2026", credits: 4 },
    { course_code: "future", period_name: "JUL-NOV 2027", credits: 4 },
  );
  const grades = new Map([
    [
      period,
      { can_view_grades: true, grades: letters.map((letter_grade) => ({ course_code: letter_grade, letter_grade })) },
    ],
    ["JUL-NOV 2026", { can_view_grades: false, grades: [{ course_code: "old", letter_grade: "A" }] }],
  ]);
  const semesters = buildSemesters(courses, grades, now);
  assert.deepEqual(semesters.find((s) => s.period === "JUL-NOV 2026").courses, []);
  const summary = buildAcademicSummary(courses, semesters, now);
  assert.equal(summary.semesterRows[0].courses, 9);
  assert.equal(summary.cgpa, 2.5);
  assert.equal(summary.gradedCredits, 12);
  assert.equal(summary.totalCompletedCredits, 6);
  assert.equal(summary.inProgressCredits, 3);
  assert.equal(summary.creditByFamily[0].completedCredits, 6);
  assert.match(academicSummaryText(summary), /Credits completed: 6/);
  assert.equal(summary.excludedSemesters, 1);
});

test("ended semesters refresh missing and amended grades even with a legacy final cache", async () => {
  const period = "JUL-NOV 2026";
  const codes = ["CS3390", "CS3423", "CS5610"];
  portal.myCourses = async () => codes.map((course_code) => ({ course_code, period_name: period, credits: 3 }));
  const response = (letters) => ({
    period_name: period,
    can_view_grades: true,
    pending: [],
    undeclared: [],
    grades: letters.map((letter_grade, i) => ({ course_code: codes[i], letter_grade })),
  });
  storage.set("grades:final:test:" + period, JSON.stringify(response(["B"])));
  const read = async (force = false) => (await loadCoursesAndGrades("test", force)).semesters[0];
  portal.grades = async () => response(["B"]);
  assert.equal((await read()).credits, 3);
  portal.grades = async () => response(["B", "A", "B"]);
  const updated = await read();
  assert.equal(updated.credits, 9);
  assert.equal(updated.sgpa, 8.67);
  let calls = 0;
  portal.grades = async () => {
    calls++;
    return response(["B", "A", "A"]);
  };
  assert.equal((await read()).sgpa, 8.67);
  assert.equal(calls, 0);
  const key = "grades:last:test:" + period;
  const saved = JSON.parse(storage.get(key));
  saved.savedAt -= 6 * 60 * 60 * 1000;
  storage.set(key, JSON.stringify(saved));
  assert.equal((await read()).sgpa, 9.33);
  assert.equal(calls, 1);
  assert.equal((await read(true)).sgpa, 9.33);
  portal.grades = async () => {
    throw new Error("offline");
  };
  assert.equal((await read(true)).sgpa, 9.33);
  portal.grades = async () => ({ ...response([]), can_view_grades: false });
  assert.equal((await read(true)).visible, false);
});

test("a course-list outage still allows missing grades to refresh and preserves saved grades", async () => {
  const period = "JUL-NOV 2026";
  portal.roll = "cached";
  portal.myCourses = async () => [{ course_code: "CS3423", period_name: period, credits: 3 }];
  const empty = { can_view_grades: true, pending: [], undeclared: [], grades: [] };
  portal.grades = async () => empty;
  await loadCoursesAndGrades("cached");
  const outage = new DishaError("Academics service unreachable:", 503);
  portal.myCourses = async () => {
    throw outage;
  };
  portal.grades = async () => ({ ...empty, grades: [{ course_code: "CS3423", letter_grade: "B" }] });
  const refreshed = await loadCoursesAndGrades("cached");
  assert.ok(refreshed.savedCoursesAt);
  assert.equal(refreshed.semesters[0].sgpa, 8);
  portal.grades = async () => {
    throw outage;
  };
  assert.equal((await loadCoursesAndGrades("cached", true)).semesters[0].sgpa, 8);
  portal.roll = "other";
  await assert.rejects(loadCoursesAndGrades("other"), /Pulse Academics is unavailable/);
  await assert.rejects(loadCoursesAndGrades("cached"), /unreachable/);
  portal.roll = "cached";
  for (const error of [new AuthError(), new DishaError("Forbidden", 403)]) {
    portal.myCourses = async () => {
      throw error;
    };
    await assert.rejects(loadCoursesAndGrades("cached"), error);
  }
});
