/**
 * Instructors per course, from the department timetable sheets linked on the
 * institute's public "Academic Calendars & TimeTables" page. Disha's course
 * catalog has no instructor field, so this is the only source for courses you
 * are not registered in. Only Google Sheets links are read; departments that
 * publish a Doc or a PDF are skipped.
 */

export const TIMETABLES_URL = "https://iith.ac.in/academics/calendars-timetables/";

const TIMEOUT_MS = 15_000;
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

export type PublicCourse = { instructors: string[]; slot?: string };
export type PublicCourses = {
  /** First month and year of the semester the sheets are for, e.g. { month: 6, year: 2026 } for Jul–Nov 2026. */
  semester?: { month: number; year: number };
  courses: Record<string, PublicCourse>;
};

/** "Jul 26 – Nov 26 semester" -> { month: 6, year: 2026 }. */
export function parseSemesterLabel(text: string): { month: number; year: number } | undefined {
  // A shared year ("Jan–Jun 2027") applies to the first month, not the last.
  const m =
    /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(?:[-–—]\s*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*)?['’]?(\d{2}|\d{4})\b/i.exec(
      text,
    );
  if (!m) return undefined;
  const year = Number(m[2].length === 2 ? `20${m[2]}` : m[2]);
  return { month: MONTHS.indexOf(m[1].slice(0, 3).toUpperCase()), year };
}

/** True when the sheets describe the Disha period "JAN-JUN 2027" (same first month and year). */
export function sheetsMatchPeriod(semester: PublicCourses["semester"], period: string): boolean {
  const m = /^([A-Z]{3})-[A-Z]{3}\s+(\d{4})$/.exec(period.trim().toUpperCase());
  if (!m || !semester) return false;
  return MONTHS.indexOf(m[1]) === semester.month && Number(m[2]) === semester.year;
}

/** The semester named in the timetable table's header and every Google Sheets id in it. */
export function parseTimetablesPage(html: string): { semester?: PublicCourses["semester"]; sheetIds: string[] } {
  const table = /<h2[^>]*>\s*Timetable\s*<\/h2>([\s\S]*?)<\/table>/i.exec(html)?.[1] ?? html;
  const header = /<th[^>]*>([\s\S]*?)<\/th>\s*<\/tr>/i.exec(table)?.[1]?.replace(/<[^>]+>/g, " ") ?? "";
  const ids = [...table.matchAll(/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/g)].map((m) => m[1]);
  return {
    semester: parseSemesterLabel(header.replace(/&(?:ndash|mdash|#8211|#8212);/gi, "–").replace(/&nbsp;/gi, " ")),
    sheetIds: [...new Set(ids)],
  };
}

/** Minimal RFC 4180 CSV reader (quoted fields, doubled quotes, newlines inside quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const CODE = /\b([A-Z]{2,4}\s?\d{4})\b/;

/** "F223-Rogers Mathew" -> "Rogers Mathew"; "Dr Rajesh Kedia" -> "Rajesh Kedia". Several names may share a cell. */
function instructorNames(cell: string): string[] {
  return cell
    .split(/[,;/&\n]|\band\b/i)
    .map((n) =>
      n
        .replace(/^\s*F\d+\s*-\s*/i, "")
        .replace(/^\s*(dr|prof)\.?\s+/i, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((n) => n.length > 2 && /[a-z]/i.test(n) && !/^(tba|tbd|n\/a|na|none|-+)$/i.test(n) && !/^F\d+$/i.test(n));
}

/** Course code -> instructors and slot, from one sheet. Header row is found by its "Course Code" column. */
export function parseTimetableSheet(rows: string[][]): Record<string, PublicCourse> {
  const out: Record<string, PublicCourse> = {};
  const headerAt = rows.findIndex((r) => r.some((c) => /course\s*code/i.test(c)));
  if (headerAt < 0) return out;
  const header = rows[headerAt].map((c) => c.trim().toLowerCase());
  const codeCol = header.findIndex((c) => /course\s*code/.test(c));
  const teacherCols = header.map((c, i) => (/instructor|co-?ordinator|faculty/.test(c) ? i : -1)).filter((i) => i >= 0);
  const slotCol = header.findIndex((c) => /^slot/.test(c));
  if (codeCol < 0 || teacherCols.length === 0) return out;

  for (const r of rows.slice(headerAt + 1)) {
    const code = CODE.exec((r[codeCol] ?? "").toUpperCase())?.[1]?.replace(/\s/g, "");
    if (!code) continue;
    const names = teacherCols.flatMap((i) => instructorNames(r[i] ?? ""));
    if (names.length === 0) continue;
    const entry = (out[code] ??= { instructors: [] });
    for (const n of names) if (!entry.instructors.includes(n)) entry.instructors.push(n);
    const slot = slotCol >= 0 ? (r[slotCol] ?? "").trim() : "";
    if (slot && !entry.slot) entry.slot = slot;
  }
  return out;
}

async function loadSheet(id: string): Promise<Record<string, PublicCourse>> {
  const res = await fetch(`https://docs.google.com/spreadsheets/d/${id}/export?format=csv`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) return {};
  const type = res.headers.get("content-type") ?? "";
  if (!/csv|text\/plain/i.test(type)) return {};
  return parseTimetableSheet(parseCsv(await res.text()));
}

export async function loadPublicCourses(): Promise<PublicCourses> {
  const res = await fetch(TIMETABLES_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Timetables page returned ${res.status}`);
  const { semester, sheetIds } = parseTimetablesPage(await res.text());
  const sheets = await Promise.allSettled(sheetIds.map(loadSheet));
  const courses: Record<string, PublicCourse> = {};
  for (const s of sheets) {
    if (s.status !== "fulfilled") continue;
    for (const [code, c] of Object.entries(s.value)) {
      const entry = (courses[code] ??= { instructors: [] });
      for (const n of c.instructors) if (!entry.instructors.includes(n)) entry.instructors.push(n);
      entry.slot ??= c.slot;
    }
  }
  return { semester, courses };
}

function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1);
}

/** Drops spellings that are a subset of a fuller one: "Anupam" and "Anupam Sanghi" -> "Anupam Sanghi". */
export function displayInstructors(names: string[]): string[] {
  const sets = names.map((n) => new Set(nameTokens(n)));
  return names.filter((n, i) => {
    const mine = sets[i];
    if (mine.size === 0) return false;
    return !sets.some(
      (other, j) =>
        j !== i &&
        [...mine].every((t) => other.has(t)) &&
        (other.size > mine.size || (other.size === mine.size && j < i)),
    );
  });
}

/** Every name token, for search keywords. */
export function instructorKeywords(names: string[]): string[] {
  return [...new Set(names.flatMap(nameTokens))];
}
