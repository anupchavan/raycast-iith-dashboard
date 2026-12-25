// node --test tests/schedule.test.cjs. No portal, Raycast or Calendar access.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const ts = require("typescript");
const fs = require("node:fs");
const Module = require("node:module");
const calls = [];
function loadSchedule() {
  const load = Module._load;
  const original = require.extensions[".ts"];
  try {
    Module._load = function (name, ...args) {
      if (name === "@raycast/api") return { Cache: class {} };
      if (name === "@raycast/utils") return { runAppleScript: async (...args) => calls.push(args) };
      return load.call(this, name, ...args);
    };
    require.extensions[".ts"] = function (module, filename) {
      const result = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 },
      });
      module._compile(result.outputText, filename);
    };
    return ["timetable", "windows", "deadlines-cache", "calendar.macos", "ics", "academic-calendar"].map((name) =>
      require("../src/lib/" + name + ".ts"),
    );
  } finally {
    Module._load = load;
    if (original) require.extensions[".ts"] = original;
    else delete require.extensions[".ts"];
  }
}
const [schedule, windows, cache, mac, ics, academic] = loadSchedule();
const { nowInIndia, upNext, upcomingClasses, meetingsOnDay } = schedule;
const clock = (date) => nowInIndia(new Date(date + "+05:30"));
const monday = { day: 0, start: "09:00", end: "10:00", segments: "16", name: "Lecture", code: "A" };
const week = { period: "JUL-NOV 2026", meetings: [monday] };

test("holiday, break and post-teaching meetings are never live", () => {
  for (const day of ["2026-09-14", "2026-10-19", "2026-11-16", "2026-07-06"]) {
    const now = clock(day + "T09:30");
    assert.deepEqual(meetingsOnDay(week, now, 0), []);
    assert.equal(upNext(week, now)?.live ?? false, false);
  }
  assert.equal(upNext(week, clock("2026-09-21T09:30")).live, true);
  assert.equal(upNext(week, clock("2026-11-13T11:00")), undefined);
});
test("at a pair boundary use the actual teaching day for each meeting", () => {
  const now = clock("2026-08-28T20:00");
  const next = { ...monday, segments: "34", code: "B" };
  const courses = { ...week, meetings: [{ ...monday, segments: "12" }, next] };
  assert.equal(upNext(courses, now).meeting, next);
  assert.deepEqual(
    upcomingClasses(courses, now).map((c) => c.meeting.code),
    ["B"],
  );
});
test("without calendar dates fall back to the weekly pattern but stop at semester end", () => {
  const courses = { period: "JAN-JUN 2025", meetings: [monday] };
  assert.equal(upNext(courses, clock("2025-06-23T10:00")).dayOffset, 7);
  assert.equal(upNext(courses, clock("2025-06-30T10:00")), undefined);
});
test("deadline order uses instants and merges equivalent timestamps across segments", () => {
  const early = "2026-09-10T09:00:00+05:30";
  const later = "2026-09-10T04:00:00Z";
  const now = Date.parse("2026-09-01T12:00:00Z");
  assert.deepEqual(
    windows.deadlines({ drop_closes_at: early, add_closes_at: later }, now).map((r) => r.at),
    [early, later],
  );
  const items = cache.upcomingDeadlines(
    {
      registration: [
        {
          period: week.period,
          windows: [
            { segment_code: "12", add_closes_at: later },
            { segment_code: "34", add_closes_at: early },
            { segment_code: "56", add_closes_at: "2026-09-10T03:30:00Z" },
          ],
        },
      ],
    },
    now,
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].at, early);
  assert.equal(items[0].detail, "Segments 3–4, 5–6");
});
test("a date range with no matching weekday never invokes Calendar or deletes events", async () => {
  const friday = new Date(2026, 7, 28);
  await assert.rejects(mac.exportClasses("Classes", [monday], friday, friday), /No classes meet/);
  assert.equal(calls.length, 0);
  await mac.exportClasses("Classes", [monday], friday, new Date(2026, 7, 31));
  const [script, argv] = calls[0];
  assert.doesNotMatch(script, /description is oldCode/);
  assert.equal(argv[3], monday.name);
  assert.equal(argv.length, 8);
});
test("ICS escapes even standalone carriage returns and excludes holidays", () => {
  const calendar = academic.academicCalendar(week.period);
  const { text } = ics.buildIcs(calendar, [{ ...monday, name: "One\rTwo" }], { academicDates: false });
  assert.ok(text.includes("SUMMARY:One\\nTwo"));
  assert.ok(text.includes("EXDATE;TZID=Asia/Kolkata:20260914T090000"));
});

// Exercise the section builder in isolation from Raycast launch and component imports.
test("My Timetable uses undated previews on breaks and dates on teaching days", () => {
  const source = fs.readFileSync(require.resolve("../src/timetable.tsx"), "utf8");
  const section = source.slice(source.indexOf("function buildSections("), source.indexOf("function Timetable("));
  const js = ts.transpileModule(section, { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText;
  const build = new Function(
    "DAYS",
    "meetingsOnDay",
    "istDayOffset",
    "IST",
    "plural",
    "periodTitle",
    js + "\nreturn buildSections;",
  )(
    schedule.DAYS,
    meetingsOnDay,
    schedule.istDayOffset,
    "Asia/Kolkata",
    (n) => String(n),
    (name) => name,
  );
  const preview = build(week.meetings, true, week.period, clock("2026-10-19T09:30"));
  assert.equal(preview[0].title, "Monday");
  assert.equal(preview[0].isToday, false);
  assert.equal(preview[0].subtitle, week.period);
  const active = build(week.meetings, true, week.period, clock("2026-10-26T09:30"));
  assert.equal(active[0].title, "Today");
  assert.equal(active[0].isToday, true);
  assert.match(active[0].subtitle, /Oct 26/);
  // Across a segment-pair boundary, passing full `everything` preserves newly-starting segment 3–4 classes.
  const seg12 = { ...monday, segments: "12", code: "OLD" };
  const seg34 = { ...monday, segments: "34", code: "NEW" };
  const boundary = build([seg12], true, week.period, clock("2026-08-28T20:00"), [seg12, seg34]);
  assert.equal(boundary[0].list[0].code, "NEW");
});

test("cached upcoming deadlines activate close timers when open time passes and countdown avoids 60m/24h", () => {
  const opens = "2027-01-10T10:00:00+05:30";
  const closes = "2027-01-12T17:00:00+05:30";
  const afterOpen = Date.parse("2027-01-11T12:00:00+05:30");
  const items = cache.upcomingDeadlines(
    {
      registration: [
        {
          period: "JAN-JUN 2027",
          listedOpen: true,
          windows: [
            {
              segment_code: "16",
              registration_open: false,
              registration_opens_at: opens,
              registration_closes_at: closes,
            },
          ],
        },
        { period: "JUL-NOV 2025", listedOpen: true, windows: [] },
      ],
      feedback: {
        period: "JAN-JUN 2027",
        items: [
          {
            offeringId: "1",
            courseCode: "CS1000",
            feedbackOpen: false,
            opensAt: opens,
            closesAt: closes,
            mandatory: true,
            canFill: false,
            submitted: false,
          },
        ],
      },
    },
    afterOpen,
  );
  assert.deepEqual(
    items.map((i) => i.title),
    ["Course Feedback Closes", "Registration Closes"],
  );
  // countdownShort never emits "60m" or "24h"
  const base = Date.parse("2027-01-10T10:00:00Z");
  assert.equal(cache.countdownShort(new Date(base + 59 * 60_000 + 30_000).toISOString(), base), "1h");
  assert.equal(cache.countdownShort(new Date(base + 23 * 3_600_000 + 30 * 60_000).toISOString(), base), "1d");
  // activeWindowSummary ignores expired registration_closes_at
  assert.equal(
    windows.activeWindowSummary(
      [{ segment_code: "16", registration_open: true, registration_closes_at: "2026-01-01T00:00:00Z" }],
      afterOpen,
    ),
    "Registration open",
  );
  assert.equal(windows.groupSegmentWindows([{ segment_code: "33" }], afterOpen)[0].segmentsLabel, "Segment 3");
});
