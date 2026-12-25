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
  academicSummaryMarkdown,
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

test("mixed semesters keep all-course SGPA and split out main degree grades without exposing blocked results", () => {
  const now = Date.parse("2026-12-20");
  const fifth = "JUL-NOV 2025",
    sixth = "JAN-JUN 2026",
    seventh = "JUL-NOV 2026";
  const courses = [];
  const grades = new Map();
  function term(period_name, visible, entries) {
    const results = entries.map(([elective_type, credits, letter_grade], i) => {
      const course_code = "TEST" + i;
      courses.push({ period_name, course_code, elective_type, credits, course_name: "Minor Project" });
      return { course_code, letter_grade };
    });
    grades.set(period_name, { can_view_grades: visible, grades: results, pending: visible ? [] : [{}] });
  }
  term(fifth, true, [
    ["Core", 3, "A"],
    ["Free Elective", 3, "B"],
    ["Minor", 3, "C"],
  ]);
  term(sixth, true, [
    ["Double Degree Core", 3, "B"],
    ["Double Major Elective", 2, "A"],
    ["Minor", 1, "F"],
    ["Honours", 1, "S"],
  ]);
  term(seventh, false, [
    ["Core", 3, "F"],
    ["Minor", 3, "A"],
  ]);
  const semesters = buildSemesters(courses, grades, now);
  const summary = buildAcademicSummary(courses, semesters, now);
  const row = (period) => summary.semesterRows.find((r) => r.period === period);
  assert.equal(row(fifth).sgpa, 8);
  assert.equal(row(fifth).main.gpa, 9);
  assert.equal(row(sixth).sgpa, 7.33);
  assert.equal(row(sixth).main.gpa, 8);
  assert.equal(row(seventh), undefined);
  assert.equal(summary.excludedSemesters, 1);
  assert.equal(summary.cgpa, 8.67);
  assert.equal(summary.gradedCredits, 9);
  assert.equal(summary.totalCompletedCredits, 15);
  assert.deepEqual(
    summary.separateGpas.find((g) => g.label === "Minor"),
    { label: "Minor", credits: 4, gpa: 4.5 },
  );
  assert.equal(summary.separateGpas.length, 2);
  for (const output of [academicSummaryMarkdown(summary), academicSummaryText(summary)]) {
    assert.match(output, /Main Degree CGPA:? 8.67/);
    assert.match(output, /Minor: GPA 4.50/);
    assert.match(output, /Double Major Elective: GPA 10.00/);
    assert.match(output, /8[.]00.*7[.]33/);
  }
});

test("both double major labels leave the main SGPA unchanged across different credit loads", () => {
  // Synthetic example: two three-credit courses outside the main degree.
  for (const [coreCount, all, main] of [
    [6, 8.68, 9.05],
    [5, 8.64, 9.06],
  ]) {
    const period = "JAN-JUN 2024";
    const entries = [
      ...Array.from({ length: coreCount }, () => ["Core", 3, "A-"]),
      ["Free Elective", 1, "A"],
      ["Double major Core", 3, "B"],
      ["Double Major elective", 3, "B-"],
    ];
    const courses = entries.map(([elective_type, credits], i) => ({
      period_name: period,
      course_code: "TEST" + i,
      elective_type,
      credits,
    }));
    const grades = courses.map(({ course_code }, i) => ({ course_code, letter_grade: entries[i][2] }));
    const semesters = buildSemesters(courses, new Map([[period, { can_view_grades: true, grades }]]));
    const summary = buildAcademicSummary(courses, semesters);
    const row = summary.semesterRows[0];
    assert.deepEqual(
      summary.separateGpas.map((g) => g.label),
      ["Double Major Core", "Double Major Elective"],
    );
    assert.equal(row.gradedCredits, coreCount * 3 + 7);
    assert.equal(row.sgpa, all);
    assert.equal(row.main.gpa, main);
    assert.equal(summary.cgpa, main);
    assert.equal(summary.gradedCredits, coreCount * 3 + 1);
    for (const render of [academicSummaryMarkdown, academicSummaryText]) {
      const line = render(summary)
        .split("\n")
        .find((line) => line.includes("2024"));
      assert.ok(line.includes(String(main)) && line.indexOf(String(main)) < line.indexOf(String(all)));
    }
  }
});
