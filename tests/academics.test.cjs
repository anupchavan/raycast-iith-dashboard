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
      ...require("../src/lib/degree.ts"),
      ...require("../src/lib/periods.ts"),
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
  suggestedType,
  degreeCredits,
  outlook,
  progress,
  preview,
  schemeFor,
  bucketOf,
  semesterNumber,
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

test("degree minimum and independent buckets, classification adjustments, drafts and replacements", () => {
  const plan = schemeFor("cs23btech00000@iith.ac.in");
  const period = "JAN-JUN 2027",
    past = "JAN-JUN 2025",
    now = Date.parse("2026-12-20");
  const courses = [
    ["Basic Sciences", 14],
    ["Basic Engineering Skills", 12],
    ["Departmental Core Theory", 44],
    ["Departmental Elective", 24],
    ["Free Elective", 6],
    ["Creative Arts", 14],
    ["Free Elective", 3],
  ].map(([elective_type, credits], i) => ({
    period_name: past,
    course_code: i === 6 ? "EE1202" : "TEST" + i,
    credits,
    elective_type,
  }));
  const semesters = buildSemesters(
    courses,
    new Map([
      [
        past,
        { can_view_grades: true, grades: courses.map((c) => ({ course_code: c.course_code, letter_grade: "A" })) },
      ],
    ]),
    now,
  );
  const source = { courses, semesters, period };
  const base = progress(plan, source, now);
  assert.deepEqual([base.earned, base.needed, base.left], [117, 13, 13]);
  assert.deepEqual(
    base.rows.map((r) => r.left),
    [6, 7, 0, 0, 0, 0],
  );
  assert.deepEqual(
    progress({ ...plan, adjustments: {} }, source, now).rows.map((r) => r.left),
    [6, 4, 0, 3, 0, 0],
  );
  const add = { action: "add", course_code: "TEST8", offering_id: "add", basket_id: "Free Elective", credits: 3 };
  const draft = { ...source, pending: [add] };
  const types = ["Creative Arts", "Departmental Elective", "Free Elective"].map((id) => ({ id, label: id }));
  assert.equal(suggestedType(plan, source, types, []), "Free Elective");
  assert.equal(suggestedType(plan, draft, types, []), "Departmental Elective");
  assert.equal(suggestedType(plan, draft, types, ["add"]), "Free Elective");
  assert.equal(suggestedType(plan, source, types.slice(0, 2), []), "Departmental Elective");
  assert.equal(suggestedType(plan, source, [{ id: "FE", label: "Free Elective" }], []), "FE");
  assert.equal(suggestedType(plan, source, [{ id: "Backlog", label: "Backlog" }], []), undefined);
  assert.equal(suggestedType(plan, source, [], []), undefined);
  assert.equal(
    suggestedType(plan, { ...source, pending: [{ ...add, credits: 1 }] }, types, []),
    "Departmental Elective",
  );
  const change = preview(
    plan,
    draft,
    { ...add, course_code: "TEST9", offering_id: "new", basket_id: "Departmental Elective" },
    ["add"],
  );
  assert.match(change[0].text, /3 cr left/);
  assert.equal(change[1].text, "7 cr in Free Electives");
  assert.equal(draft.pending.length, 1);
  courses.push(
    { course_code: "REG", offering_id: "reg", period_name: period, elective_type: "Free Elective", credits: 8 },
    { course_code: "DE", period_name: period, elective_type: "Departmental Elective", credits: 6 },
  );
  assert.equal(suggestedType(plan, source, types, []), "Free Elective");
  assert.equal(suggestedType(plan, source, types, ["reg"]), "Free Elective");
  const projected = progress(plan, source, now);
  assert.equal(projected.left, 0);
  assert.equal(projected.term, "Jan–Jun 2027");
  const multi = progress(
    plan,
    {
      ...source,
      courses: [...courses, { period_name: "JUL-NOV 2027", course_code: "OTHER", credits: 1, elective_type: "Core" }],
    },
    now,
  );
  assert.equal(multi.term, "Registered");
  const extra = preview({ ...plan, adjustments: {} }, source, { ...add, basket_id: "Liberal Arts Elective" }, []);
  assert.match(extra[0].text, /5 cr above target/);
  assert.deepEqual(extra.at(-1), { title: "Still Needed", text: "3 cr in Basic Engineering" });
  assert.ok(extra.every((r) => !r.text.includes("0 → 0")));

  const partial = preview(
    { ...plan, adjustments: {} },
    source,
    { ...add, basket_id: "Basic Engineering Skills", credits: 2 },
    [],
  );
  assert.match(partial[0].text, /1 cr left/);
  assert.doesNotMatch(partial[0].text, /3 cr each/);
  assert.equal(outlook(projected), "0 cr left after Jan–Jun 2027");
  assert.match(outlook(progress({ ...plan, adjustments: {} }, source, now)), /^3 cr left after Jan–Jun 2027/);
  assert.equal(outlook(base), "13 cr left");
  assert.equal(outlook(multi), "0 cr left with registered courses");
  assert.equal(outlook(progress(plan, draft, now)), "0 cr left with pending changes");
  assert.equal(outlook(progress({ ...plan, total: 140 }, source, now)), "9 cr left after Jan–Jun 2027");
  const table = degreeCredits(projected);
  assert.match(table, /Category [|] Earned [|] Jan–Jun 2027 [|] Target/);
  assert.match(table, /Basic Engineering [|] 15 [|] 0 [|] 15/);
  assert.match(table, /Free Electives [|] 6 [|] 8 [|] 13/);
  assert.match(table, /EE1202/);
  assert.ok(!degreeCredits(projected, true).includes("|"));
  assert.equal(progress(plan, { ...draft, pending: [add, { action: "drop", offering_id: "reg" }] }, now).left, 4);
  assert.equal(progress({ ...plan, total: 140 }, source, now).left, 9);
});
test("unconfirmed, failed, duplicate and outside-degree credits never inflate earned totals", () => {
  const period_name = "JAN-JUN 2024";
  const courses = ["Core", "Core", "Core", "Minor", "Unknown", "Core"].map((elective_type, i) => ({
    elective_type,
    period_name,
    credits: 3,
    course_code: "T" + i,
  }));
  const grades = ["S", "F", "I", "A", "A"].map((letter_grade, i) => ({ course_code: "T" + i, letter_grade }));
  const semesters = buildSemesters(courses, new Map([[period_name, { can_view_grades: true, grades }]]));
  const out = progress(schemeFor("cs23btech00000@iith.ac.in"), { courses: [...courses, courses[0]], semesters });
  assert.equal(out.earned, 3);
  assert.equal(out.planned, 0);
  assert.equal(out.review.length, 3);
});

test("curriculum defaults match the institute email batch only", () => {
  assert.equal(schemeFor("CS23BTECH00000@IITH.AC.IN").total, 128);
  for (const email of [
    "cs24btech00000@iith.ac.in",
    "ee23btech00000@iith.ac.in",
    "cs23btech00000@example.org",
    "cs23@iith.ac.in",
  ])
    assert.equal(schemeFor(email), undefined);
});

test("null/blank grades never crash, cleared backlogs inherit bucket and drop failed CGPA attempt", () => {
  const plan = schemeFor("cs23btech00000@iith.ac.in");
  const courses = [
    { period_name: "JUL-NOV 2024", course_code: "CS1010", elective_type: "Departmental Core", credits: 3 },
    { period_name: "JUL-NOV 2025", course_code: "CS1010", elective_type: "Backlog", credits: 3 },
    { period_name: "JUL-NOV 2025", course_code: "CS2010", elective_type: "Double Degree Core", credits: 3 },
    { period_name: "JUL-NOV 2025", course_code: "MN1010", elective_type: "Minors", credits: 3 },
    {
      period_name: "JAN-JUN 2027",
      course_code: "AU1010",
      elective_type: "Free Elective",
      registration_type: "Audit",
      credits: 3,
    },
  ];
  const grades = new Map([
    ["JUL-NOV 2024", { can_view_grades: true, grades: [{ course_code: "CS1010", letter_grade: "FR" }] }],
    [
      "JUL-NOV 2025",
      {
        can_view_grades: true,
        grades: [
          { course_code: "CS1010", letter_grade: "B" },
          { course_code: "CS2010", letter_grade: "A" },
          { course_code: "MN1010", letter_grade: "A" },
          { course_code: "NULL1", letter_grade: null },
          { course_code: "EMPTY1", letter_grade: "   " },
        ],
      },
    ],
  ]);
  const now = Date.parse("2027-02-10");
  const semesters = buildSemesters(courses, grades, now);
  const summary = buildAcademicSummary(courses, semesters, now);
  // Sem 1 SGPA keeps FR (0.00), while CGPA drops the superseded FR and averages CS1010 (B=8) + CS2010 (A=10) = 9.00.
  assert.equal(semesters.find((s) => s.period === "JUL-NOV 2024").sgpa, 0);
  assert.equal(summary.cgpa, 9);
  assert.equal(summary.inProgressCredits, 0);
  assert.equal(bucketOf("Double Degree Core"), "core");
  assert.equal(bucketOf("Dept. Core"), "core");

  const deg = progress(plan, { courses, semesters }, now);
  assert.equal(deg.earned, 6);
  assert.equal(deg.planned, 0);
  assert.equal(deg.review.length, 0);
  assert.equal(semesterNumber("CS23BTECH11001", ["JUL-NOV 2023"], "JAN-APR 2027"), 8);
  assert.equal(semesterNumber("CS23BTECH11001", ["JUL-NOV 2023"], "JUL-DEC 2026"), 7);
});
