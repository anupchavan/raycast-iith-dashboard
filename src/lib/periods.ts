import { fromIst } from "./format";

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/**
 * "JUL-NOV 2026" -> its first and last instant in India time (Asia/Kolkata).
 * Handles cross-year names like "DEC-APR 2026" cleanly. Undefined if unknown format.
 */
export function periodRange(name: string): { start: Date; end: Date } | undefined {
  const m = /^([A-Z]{3})-([A-Z]{3})\s+(\d{4})$/.exec(name.trim().toUpperCase());
  if (!m) return undefined;
  const from = MONTHS.indexOf(m[1]);
  const to = MONTHS.indexOf(m[2]);
  const year = Number(m[3]);
  if (from < 0 || to < 0) return undefined;
  const endYear = to < from ? year + 1 : year;
  // Last day of `to` month (1-indexed month `to + 1`, day 0 of next month).
  const lastDay = new Date(Date.UTC(endYear, to + 1, 0)).getUTCDate();
  return {
    start: fromIst(year, from + 1, 1, 0, 0, 0),
    end: fromIst(endYear, to + 1, lastDay, 23, 59, 59),
  };
}

/** Sort key: newer periods first. */
export function periodKey(name: string): number {
  return periodRange(name)?.start.getTime() ?? 0;
}

export function sortPeriods(names: Iterable<string>): string[] {
  return [...new Set([...names].map((n) => n.trim()).filter(Boolean))].sort((a, b) => periodKey(b) - periodKey(a));
}

/** The period running today, or else the most recent one that has started. */
export function currentOrLast(names: string[], now = Date.now()): string | undefined {
  const sorted = sortPeriods(names);
  return (
    sorted.find((p) => {
      const r = periodRange(p);
      return r && r.start.getTime() <= now && now <= r.end.getTime();
    }) ??
    sorted.find((p) => (periodRange(p)?.start.getTime() ?? 0) <= now) ??
    sorted[0]
  );
}

/** A regular term as a count of half-years: JAN-JUN/APR Y is 2Y, JUL-NOV/DEC Y is 2Y + 1. Summer and other names: undefined. */
function termIndex(name: string): number | undefined {
  const m = /^(JAN-(?:APR|JUN)|JUL-(?:NOV|DEC))\s+(\d{4})$/.exec(name.trim().toUpperCase());
  return m ? Number(m[2]) * 2 + (m[1].startsWith("JUL") ? 1 : 0) : undefined;
}

/** Normal length in semesters by the program code in an IITH roll number (XX23BTECHXXXXX -> BTECH). */
const NORMAL_LENGTH: Record<string, number> = {
  BTECH: 8,
  BDES: 8,
  MTECH: 4,
  MDES: 4,
  MSC: 4,
  MA: 4,
  MBA: 4,
  RESCH: 10,
  PHD: 10,
};
const RESEARCH = new Set(["RESCH", "PHD"]);

/**
 * The student's semester number for `period`, counting every Jan–Jun and Jul–Nov term since admission,
 * terms with no courses included (exchange, internship, break). Disha sends no number.
 *
 * Admission comes from the roll number (XX23BTECHXXXXX: 2023, B.Tech), whose programs start in Jul–Nov, or
 * from the first term with courses when that is earlier (a January intake). A PhD roll can't tell a Jul–Nov
 * intake from a January one with no first-term courses, so a PhD gets a number only when its first courses
 * are in Jan–Jun of its roll year. Without a roll, the first term with courses is used.
 * Undefined, so the caller shows Disha's name, when admission can't be told or the number is implausible.
 */
export function semesterNumber(
  roll: string | undefined,
  periodsWithCourses: string[],
  period: string,
): number | undefined {
  const target = termIndex(period);
  if (target === undefined) return undefined;
  const firstCourses = periodsWithCourses.map(termIndex).filter((t): t is number => t !== undefined);
  const firstCourse = firstCourses.length ? Math.min(...firstCourses) : undefined;

  const m = /^[A-Z]{2}(\d{2})([A-Z]+?)\d/.exec((roll ?? "").trim().toUpperCase());
  const program = m?.[2];
  let start: number | undefined;
  if (m) {
    const year = 2000 + Number(m[1]);
    const janIntake = firstCourse === year * 2;
    if (program && RESEARCH.has(program) && !janIntake) return undefined;
    start = Math.min(year * 2 + 1, firstCourse ?? Infinity);
  } else {
    start = firstCourse;
  }
  if (start === undefined) return undefined;

  const n = target - start + 1;
  const normal = NORMAL_LENGTH[program ?? ""];
  const cap = normal === undefined || normal === 8 ? 12 : normal + 4;
  return n >= 1 && n <= cap ? n : undefined;
}

/** "Semester 8" when the number is known, else Disha's name ("Jan–Jun 2027"). */
export function semesterLabel(period: string, semester?: number): string {
  return semester ? `Semester ${semester}` : periodTitle(period);
}

/** "JUL-NOV 2026" -> "Jul–Nov 2026". */
export function periodTitle(name: string): string {
  const m = /^([A-Z]{3})-([A-Z]{3})\s+(\d{4})$/.exec(name.trim().toUpperCase());
  if (!m) return name;
  const cap = (s: string) => s[0] + s.slice(1).toLowerCase();
  return `${cap(m[1])}–${cap(m[2])} ${m[3]}`;
}

/** The semester a timetable should open on: the one running, else the next to start, else the last. */
export function timetablePeriod(names: string[], now = Date.now()): string | undefined {
  const sorted = sortPeriods(names);
  const start = (p: string) => periodRange(p)?.start.getTime() ?? 0;
  const end = (p: string) => periodRange(p)?.end.getTime() ?? 0;
  return (
    sorted.find((p) => start(p) <= now && now <= end(p)) ??
    [...sorted].reverse().find((p) => start(p) > now) ??
    sorted[0]
  );
}

export function hasEnded(name: string, now = Date.now()): boolean {
  const r = periodRange(name);
  return !!r && r.end.getTime() < now;
}

export function hasStarted(name: string, now = Date.now()): boolean {
  return (periodRange(name)?.start.getTime() ?? 0) <= now;
}
