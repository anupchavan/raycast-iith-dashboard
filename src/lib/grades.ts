import { Cache } from "@raycast/api";
import { AuthError, DishaError, OffCampusError } from "./api";
import { courseType, shortType } from "./course-type";
import { courseCategory, courseName, creditsText } from "./format";
import { hasEnded, hasStarted, periodTitle, sortPeriods } from "./periods";
import { api, getProfile } from "./session";
import { GradesVisibility, MyCourse } from "./types";

// IIT Hyderabad's 10-point scale. Disha only returns letters, so SGPA and CGPA are calculated here.
// Grades outside this table (S, U, I, Audit) carry no grade points and are excluded from GPA averages.
const POINTS: Record<string, number> = {
  "A+": 10,
  A: 10,
  "A-": 9,
  B: 8,
  "B-": 7,
  C: 6,
  "C-": 5,
  D: 4,
  FR: 0,
  FS: 0,
  F: 0,
};

export function gradePoint(letter?: string | null): number | undefined {
  return POINTS[(letter ?? "").trim().toUpperCase()];
}

export type GradedCourse = {
  code: string;
  name: string;
  letter: string;
  credits?: number;
  points?: number;
  course?: MyCourse;
};

export type Semester = {
  period: string;
  /** False when Disha couldn't be reached for this semester's grades. */
  loaded: boolean;
  /** True when Disha permits viewing grades for this semester. */
  visible: boolean;
  /** True when the semester has started (so grades can exist). */
  started: boolean;
  courses: GradedCourse[];
  /** Courses registered in this semester (for Courses & Grades unified view). */
  registeredCourses: MyCourse[];
  /** Courses whose grade isn't declared yet. */
  awaited: { code: string; name: string }[];
  /** Number of mandatory feedback forms blocking grade visibility. */
  feedbackBlocking: number;
  /** Credits that carry grade points. */
  credits: number;
  /** Total registered credits across all courses in the semester. */
  totalCredits: number;
  sgpa?: number;
};

export type CoursesAndGradesData = {
  courses: MyCourse[];
  semesters: Semester[];
  savedCoursesAt?: number;
};

/** Joins each semester's courses and letter grades and calculates SGPA accurately. */
export function buildSemesters(
  courses: MyCourse[],
  grades: Map<string, GradesVisibility | undefined>,
  now = Date.now(),
): Semester[] {
  const allPeriods = sortPeriods([...courses.map((c) => c.period_name), ...grades.keys()]);
  return allPeriods.map((period) => {
    const started = hasStarted(period, now);
    const g = grades.get(period);
    const inPeriod = courses.filter((c) => c.period_name?.trim() === period);
    const graded: GradedCourse[] = (started && g?.can_view_grades ? (g.grades ?? []) : [])
      .filter((x) => Boolean(x?.letter_grade?.trim()))
      .map((x) => {
        const letter = x.letter_grade.trim();
        const course = inPeriod.find((c) => c.course_code === x.course_code);
        return {
          code: x.course_code,
          name: courseName(x.course_name || course?.course_name) || x.course_code,
          letter,
          credits: course?.credits,
          points: gradePoint(letter),
          course,
        };
      });
    const { credits, gpa } = average(graded);
    const totalCredits = inPeriod.reduce((n, c) => n + (c.credits || 0), 0);
    return {
      period,
      started,
      loaded: !started || !!g,
      visible: started ? (g?.can_view_grades ?? false) : false,
      courses: graded,
      registeredCourses: inPeriod,
      awaited: (g?.undeclared ?? []).map((u) => ({
        code: u.course_code ?? "",
        name: courseName(u.course_name) || u.course_code || "Course",
      })),
      feedbackBlocking: g?.pending?.length ?? 0,
      credits,
      totalCredits,
      sgpa: gpa,
    };
  });
}

// Use the same labels as Course Type. Never infer a programme from the course
// name, department or "Double Degree Core" (a different registration type).
function separateType(c: GradedCourse): string | undefined {
  const label = courseType(courseCategory(c.course)).label;
  if (label && /^double major core$/i.test(label)) return "Double Major Core";
  if (label && /^double major elective$/i.test(label)) return "Double Major Elective";
  return label &&
    /\b(?:minors?|honou?rs?|(?:double|second(?:ary)?)[ -]+major)\b|^additional(?: courses?)?$/i.test(label)
    ? label
    : undefined;
}

// Handbook §§3.5.5 and 4.3.3 distinguish all-course SGPA from degree CGPA.
export function mainDegree(courses: GradedCourse[]) {
  return average(courses.filter((c) => !separateType(c)));
}

export function cgpa(semesters: Semester[]): { credits: number; cgpa?: number } {
  const all = semesters.flatMap((s) => s.courses);
  // When a failed course (F/FR/FS) is cleared in another semester, drop the failed attempt from CGPA.
  const passed = new Set(all.filter((c) => (c.points ?? 0) > 0).map((c) => c.code));
  const effective = all.filter((c) => !(c.points === 0 && passed.has(c.code)));
  const { credits, gpa } = mainDegree(effective);
  return { credits, cgpa: gpa };
}

function average(courses: GradedCourse[]): { credits: number; gpa?: number } {
  let credits = 0;
  let weighted = 0;
  for (const c of courses) {
    if (c.points === undefined || !c.credits) continue;
    credits += c.credits;
    weighted += c.points * c.credits;
  }
  return { credits, gpa: credits ? Math.round((weighted / credits) * 100) / 100 : undefined };
}

// Pulse can omit grades without listing them as undeclared. Only reuse a complete
// past semester, and expire it so later grade corrections still come through.
const cache = new Cache();
const GRADE_TTL = 6 * 60 * 60 * 1000;
type SavedGrades = { savedAt: number; data: GradesVisibility };

function readCachedGrades(key: string): SavedGrades | undefined {
  try {
    const entry = JSON.parse(cache.get(key) ?? "null") as SavedGrades | GradesVisibility | null;
    if (!entry) return undefined;
    // Older versions saved a bare response. Keep it for offline use only.
    return "savedAt" in entry ? entry : { savedAt: 0, data: entry };
  } catch {
    return undefined;
  }
}

async function semesterGrades(
  roll: string,
  period: string,
  courses: MyCourse[],
  force: boolean,
): Promise<GradesVisibility | undefined> {
  const key = `grades:last:${roll}:${period}`;
  const saved = readCachedGrades(key);
  const data = saved?.data;
  const age = Date.now() - (saved?.savedAt ?? 0);
  if (
    !force &&
    age >= 0 &&
    age < GRADE_TTL &&
    hasEnded(period) &&
    data?.can_view_grades &&
    !data.pending?.length &&
    !data.undeclared?.length &&
    courses.every((c) => data.grades?.some((g) => g.course_code === c.course_code && g.letter_grade?.trim()))
  ) {
    return data;
  }

  try {
    const g = await api(roll).grades(period);
    if (getProfile()?.roll === roll) cache.set(key, JSON.stringify({ savedAt: Date.now(), data: g }));
    return g;
  } catch (e) {
    // An expired login must always propagate so the command prompts for OTP.
    if (e instanceof AuthError) throw e;
    // Preserve last known good data if available, otherwise return undefined (rendered as load error, never feedback due).
    return data;
  }
}

// Keep this fallback local to the read-only grade view. Registration needs live courses.
async function gradeRoster(roll: string): Promise<{ courses: MyCourse[]; savedCoursesAt?: number }> {
  const key = `grades:roster:${roll}`;
  let courses: MyCourse[];
  try {
    courses = await api(roll).myCourses();
  } catch (error) {
    if (!(error instanceof DishaError) || error instanceof AuthError || getProfile()?.roll !== roll) throw error;
    if (error.status && error.status < 500 && error.status !== 429 && !(error instanceof OffCampusError)) throw error;
    try {
      const saved = JSON.parse(cache.get(key) ?? "null");
      if (Array.isArray(saved?.courses) && saved.courses.length && Number.isFinite(saved.savedCoursesAt)) {
        return { courses: saved.courses, savedCoursesAt: saved.savedCoursesAt };
      }
    } catch {
      // A damaged cache must not mask the original service error.
    }
    if (/^Academics service unreachable/i.test(error.message)) {
      throw new DishaError("Pulse Academics is unavailable. Try again later.", error.status);
    }
    throw error;
  }
  if (getProfile()?.roll === roll) cache.set(key, JSON.stringify({ courses, savedCoursesAt: Date.now() }));
  return { courses };
}

/** Unified loader for Courses & Grades: fetches courses once, then grades for started semesters. */
export async function loadCoursesAndGrades(roll: string, force = false): Promise<CoursesAndGradesData> {
  const { courses, savedCoursesAt } = await gradeRoster(roll);
  const startedPeriods = sortPeriods(courses.map((c) => c.period_name)).filter((p) => hasStarted(p));
  const results = await Promise.all(
    startedPeriods.map(
      async (p) =>
        [
          p,
          await semesterGrades(
            roll,
            p,
            courses.filter((c) => c.period_name === p),
            force,
          ),
        ] as const,
    ),
  );
  return {
    courses,
    savedCoursesAt,
    semesters: buildSemesters(courses, new Map(results)),
  };
}

export type CreditBreakdown = {
  family: string;
  completedCredits: number;
  inProgressCredits: number;
  courseCount: number;
};

export type AcademicSummary = {
  cgpa?: number;
  separateGpas: { label: string; credits: number; gpa: number }[];
  gradedCredits: number;
  totalCompletedCredits: number;
  inProgressCredits: number;
  excludedSemesters: number;
  semesterRows: {
    period: string;
    title: string;
    sgpa?: number;
    main: ReturnType<typeof mainDegree>;
    gradedCredits: number;
    totalCredits: number;
    courses: number;
  }[];
  gradeCounts: { letter: string; count: number }[];
  creditByFamily: CreditBreakdown[];
};

const GRADE_ORDER = ["A+", "A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D", "F", "FR", "FS", "S", "U", "I"];

/** Builds complete CGPA, SGPA progression, grade distribution, and degree credit breakdown. */
export function buildAcademicSummary(courses: MyCourse[], semesters: Semester[], now = Date.now()): AcademicSummary {
  const visible = semesters.filter((s) => s.started && s.loaded && s.visible);
  const overall = cgpa(visible);
  const excludedSemesters = semesters.filter((s) => s.started && (!s.loaded || !s.visible)).length;
  const separate = new Map<string, GradedCourse[]>();
  const counts = new Map<string, number>();
  for (const semester of visible) {
    for (const course of semester.courses) {
      const label = separateType(course);
      if (label) {
        const group = separate.get(label) ?? [];
        group.push(course);
        separate.set(label, group);
      }
      const letter = course.letter.trim().toUpperCase();
      counts.set(letter, (counts.get(letter) ?? 0) + 1);
    }
  }

  const gradeCounts = [...counts.entries()]
    .sort((a, b) => {
      const ia = GRADE_ORDER.indexOf(a[0]);
      const ib = GRADE_ORDER.indexOf(b[0]);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a[0].localeCompare(b[0]);
    })
    .map(([letter, count]) => ({ letter, count }));

  // Build credit breakdown by course family (Core, Departmental Electives, Free Electives, Liberal Arts, etc.)
  const gradedByKey = new Map<string, GradedCourse>();
  for (const s of visible) {
    for (const gc of s.courses) gradedByKey.set(`${s.period}::${gc.code}`, gc);
  }
  const familyMap = new Map<string, CreditBreakdown>();
  const seenCourse = new Set<string>();
  for (const c of courses) {
    const key = `${c.period_name?.trim() ?? ""}::${c.course_code}`;
    if (seenCourse.has(key)) continue;
    seenCourse.add(key);
    const family = courseType(courseCategory(c)).family;
    const entry = familyMap.get(family) ?? { family, completedCredits: 0, inProgressCredits: 0, courseCount: 0 };
    entry.courseCount += 1;
    const gc = gradedByKey.get(key);
    const isAudit = c.registration_type?.trim().toLowerCase() === "audit";
    // A failed course can affect GPA without earning credit. A missing result is never a pass.
    if (gc && ((gc.points ?? 0) > 0 || gc.letter.trim().toUpperCase() === "S")) {
      entry.completedCredits += c.credits || 0;
    } else if (!gc && !isAudit && hasStarted(c.period_name, now) && !hasEnded(c.period_name, now)) {
      entry.inProgressCredits += c.credits || 0;
    }
    familyMap.set(family, entry);
  }
  const creditByFamily = [...familyMap.values()].sort(
    (a, b) =>
      b.completedCredits + b.inProgressCredits - (a.completedCredits + a.inProgressCredits) ||
      a.family.localeCompare(b.family),
  );

  const semesterRows = semesters
    .filter((s) => s.started && s.visible && s.courses.length > 0)
    .map((s) => ({
      period: s.period,
      title: periodTitle(s.period),
      sgpa: s.sgpa,
      main: mainDegree(s.courses),
      gradedCredits: s.credits,
      totalCredits: s.totalCredits,
      courses: new Set(
        [
          ...s.registeredCourses.map((c) => c.course_code),
          ...s.courses.map((c) => c.code),
          ...s.awaited.map((c) => c.code),
        ].filter(Boolean),
      ).size,
    }));

  return {
    cgpa: overall.cgpa,
    separateGpas: [...separate].flatMap(([label, courses]) => {
      const { credits, gpa } = average(courses);
      return gpa === undefined ? [] : [{ label, credits, gpa }];
    }),
    gradedCredits: overall.credits,
    totalCompletedCredits: creditByFamily.reduce((n, f) => n + f.completedCredits, 0),
    inProgressCredits: creditByFamily.reduce((n, f) => n + f.inProgressCredits, 0),
    excludedSemesters,
    semesterRows,
    gradeCounts,
    creditByFamily,
  };
}

/** Markdown table summary for the Academic Summary detail view. */
export function academicSummaryMarkdown(summary: AcademicSummary, creditTable?: string, compact = false): string {
  const lines: string[] = [];
  if (summary.cgpa !== undefined) {
    lines.push(`# ${summary.separateGpas.length ? "Main Degree CGPA" : "CGPA"} ${summary.cgpa.toFixed(2)}`);
    lines.push("");
    if (summary.excludedSemesters > 0) {
      lines.push(
        `> Excludes ${summary.excludedSemesters} semester${summary.excludedSemesters === 1 ? "" : "s"} whose grades are hidden or could not be loaded.`,
      );
      lines.push("");
    }
  } else {
    lines.push("# Academic Summary");
    lines.push("");
  }

  if (summary.separateGpas.length) {
    lines.push("## Excluded from Main Degree CGPA", "");
    for (const { label, credits, gpa } of summary.separateGpas) {
      lines.push(`- ${label}: GPA ${gpa.toFixed(2)} (${creditsText(credits)})`);
    }
    lines.push("");
  }

  if (compact && summary.semesterRows.length) {
    lines.push(
      "## Semester Progression",
      "",
      ...summary.semesterRows.map(
        (r) =>
          `- ${r.title} · SGPA ${r.sgpa?.toFixed(2) ?? "–"}${r.main.credits < r.gradedCredits ? " · Main " + (r.main.gpa?.toFixed(2) ?? "–") : ""}`,
      ),
      "",
    );
  } else if (summary.semesterRows.length > 0) {
    lines.push("## Semester Progression");
    lines.push("");
    lines.push(
      summary.separateGpas.length
        ? "| Semester | Main SGPA | All Courses | Main Credits |"
        : "| Semester | SGPA | GPA Credits | Courses |",
    );
    lines.push("| --- | ---: | ---: | ---: |");
    for (const r of summary.semesterRows) {
      if (summary.separateGpas.length) {
        lines.push(
          `| ${r.title} | ${r.main.gpa?.toFixed(2) ?? "–"} | ${r.sgpa?.toFixed(2) ?? "–"} | ${r.main.credits} |`,
        );
        continue;
      }
      lines.push(
        `| ${r.title} | ${r.sgpa !== undefined ? r.sgpa.toFixed(2) : "–"} | ${r.gradedCredits} | ${r.courses} |`,
      );
    }
    lines.push("");
  }

  if (creditTable) lines.push(creditTable, "");
  else if (summary.creditByFamily.length > 0) {
    lines.push("## Credits by Category");
    lines.push("");
    lines.push("| Category | Earned | Registered |");
    lines.push("| --- | ---: | ---: |");
    for (const f of summary.creditByFamily) {
      lines.push(`| ${shortType(f.family)} | ${f.completedCredits} | ${f.inProgressCredits} |`);
    }
    lines.push("");
  }

  lines.push("_Calculated from Disha grades on IIT Hyderabad's 10-point scale._");
  return lines.join("\n");
}

/** Clean plain-text academic summary for copying to clipboard. */
export function academicSummaryText(summary: AcademicSummary): string {
  const lines: string[] = [];
  if (summary.cgpa !== undefined) {
    lines.push(
      `${summary.separateGpas.length ? "Main Degree CGPA" : "CGPA"}: ${summary.cgpa.toFixed(2)} (${creditsText(summary.gradedCredits)})`,
    );
  }
  for (const { label, credits, gpa } of summary.separateGpas) {
    lines.push(`${label}: GPA ${gpa.toFixed(2)} (${creditsText(credits)})`);
  }
  if (summary.excludedSemesters) {
    lines.push(`Semesters excluded because grades are unavailable: ${summary.excludedSemesters}`);
  }
  lines.push(
    `Credits completed: ${summary.totalCompletedCredits}`,
    `Credits in progress: ${summary.inProgressCredits}`,
  );
  for (const r of summary.semesterRows) {
    const all = `${r.sgpa?.toFixed(2) ?? "–"} (${creditsText(r.gradedCredits)})`;
    if (r.main.credits < r.gradedCredits) {
      lines.push(
        `${r.title}: Main degree SGPA ${r.main.gpa?.toFixed(2) ?? "–"} (${creditsText(r.main.credits)}) · All courses ${all}`,
      );
    } else {
      lines.push(`${r.title}: SGPA ${all}`);
    }
  }
  return lines.join("\n");
}
