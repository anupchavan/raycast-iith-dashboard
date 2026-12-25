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
const MONTH_RE = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";

export type PublicCourse = { instructors: string[]; slot?: string };
export type PublicCourses = {
  /** First month and year of the semester the sheets are for, e.g. { month: 6, year: 2026 } for Jul–Nov 2026. */
  semester?: { month: number; year: number };
  courses: Record<string, PublicCourse>;
};
export type SheetRef = { id: string; gid?: string };

/** "Jul 26 – Nov 26 semester" -> { month: 6, year: 2026 }. Avoids misreading day-of-month ("Jan 12 – May 20, 2027"). */
export function parseSemesterLabel(text: string): { month: number; year: number } | undefined {
  const clean = text.replace(/\s+/g, " ").trim();
  // Prefer an explicit 4-digit year anywhere after the starting month (e.g. "Jan 12 – May 20, 2027" or "Jan–Jun 2027").
  const fourDigit = new RegExp(
    `\\b(${MONTH_RE})(?:\\s+\\d{1,2})?(?:\\s*[-–—]\\s*${MONTH_RE}(?:\\s+\\d{1,2})?)?,?\\s*(20\\d{2})\\b`,
    "i",
  ).exec(clean);
  if (fourDigit) {
    return { month: MONTHS.indexOf(fourDigit[1].slice(0, 3).toUpperCase()), year: Number(fourDigit[2]) };
  }
  // Fall back to 2-digit year ("Jul 26 – Nov 26", "Jan ’27 – Jun ’27", "Jul-Nov '26").
  const twoDigit = new RegExp(
    `\\b(${MONTH_RE})\\s*(?:[-–—]\\s*${MONTH_RE}\\s*)?['’]?(\\d{2})(?!\\d|\\s*,\\s*20\\d{2})\\b`,
    "i",
  ).exec(clean);
  if (!twoDigit) return undefined;
  return { month: MONTHS.indexOf(twoDigit[1].slice(0, 3).toUpperCase()), year: Number(`20${twoDigit[2]}`) };
}

/** True when the sheets describe the Disha period "JAN-JUN 2027" (same first month and year). */
export function sheetsMatchPeriod(semester: PublicCourses["semester"], period: string): boolean {
  const m = /^([A-Z]{3})-[A-Z]{3}\s+(\d{4})$/.exec(period.trim().toUpperCase());
  if (!m || !semester) return false;
  return MONTHS.indexOf(m[1]) === semester.month && Number(m[2]) === semester.year;
}

function sameSemester(a: PublicCourses["semester"], b: PublicCourses["semester"]): boolean {
  return !!a && !!b && a.month === b.month && a.year === b.year;
}

function extractSheetRefs(fragment: string): SheetRef[] {
  const refs: SheetRef[] = [];
  const seen = new Set<string>();
  const re = /docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})(?:[^"'\s<>]*?(?:[?&#]gid=(\d+)))?/g;
  for (const m of fragment.matchAll(re)) {
    const id = m[1];
    const gid = m[2];
    const key = `${id}:${gid ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push(gid ? { id, gid } : { id });
  }
  return refs;
}

/** The semester named in the timetable table's header and every matching Google Sheet link (including consolidated callout). */
export function parseTimetablesPage(html: string): {
  semester?: PublicCourses["semester"];
  sheetIds: string[];
  sheets: SheetRef[];
} {
  const tableMatch = /<h2[^>]*>(?:(?!<\/h2>)[\s\S])*?Timetable\s*<\/h2>([\s\S]*?)<\/table>/i.exec(html);
  const table = tableMatch?.[1] ?? html;

  let semester: PublicCourses["semester"];
  for (const m of table.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)) {
    const text = m[1]
      .replace(/<[^>]+>/g, " ")
      .replace(/&(?:ndash|mdash|#8211|#8212);/gi, "–")
      .replace(/&nbsp;/gi, " ");
    semester = parseSemesterLabel(text);
    if (semester) break;
  }

  const sheets = extractSheetRefs(table);
  const seen = new Set(sheets.map((s) => `${s.id}:${s.gid ?? ""}`));

  // Include consolidated/classroom-details callout sheets below the table when their heading matches the table's semester.
  if (tableMatch) {
    const afterTable = html.slice(tableMatch.index + tableMatch[0].length);
    for (const m of afterTable.matchAll(
      /<a\b[^>]*href="([^"]*docs\.google\.com\/spreadsheets\/d\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
    )) {
      const label = m[2].replace(/<[^>]+>/g, " ");
      const calloutSem = parseSemesterLabel(label);
      if (calloutSem && semester && !sameSemester(calloutSem, semester)) continue;
      for (const ref of extractSheetRefs(m[1])) {
        const key = `${ref.id}:${ref.gid ?? ""}`;
        if (!seen.has(key)) {
          seen.add(key);
          sheets.push(ref);
        }
      }
    }
  }

  return {
    semester,
    sheetIds: [...new Set(sheets.map((s) => s.id))],
    sheets,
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
    } else if (ch === '"' && field === "") quoted = true;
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

const CODE_RE = /\b([A-Z]{2,4})\s?(\d{3,5}[A-Z]?)\b/g;
const PLACEHOLDER_INSTRUCTOR =
  /^(?:tba|tbd|n\/a|na|none|unspecified|unknown|guest\s+faculty|visiting\s+faculty|guide\s+based|as\s+per\s+(?:the\s+)?department|dr\.?|prof\.?|professor|mr\.?|mrs\.?|ms\.?|-+)$/i;

function extractCourseCodes(cell: string): string[] {
  const upper = cell.toUpperCase();
  const out: string[] = [];
  let lastPrefix = "";
  for (const part of upper.split(/[/,;\n]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    let found = false;
    for (const m of trimmed.matchAll(CODE_RE)) {
      lastPrefix = m[1];
      out.push(`${m[1]}${m[2]}`);
      found = true;
    }
    // Handle shorthand cross-listing like "BM 1060/5050".
    if (!found && lastPrefix) {
      const bare = /^(\d{3,5}[A-Z]?)\b/.exec(trimmed);
      if (bare) out.push(`${lastPrefix}${bare[1]}`);
    }
  }
  return [...new Set(out)];
}

/** "F223-Rogers Mathew" -> "Rogers Mathew"; "Dr.Rajesh Kedia" -> "Rajesh Kedia". Several names may share a cell. */
function instructorNames(cell: string): string[] {
  return cell
    .split(/[,;/&\n+]|\band\b/i)
    .map((n) =>
      n
        .replace(/^\s*co-?taught\s+by\s+/i, "")
        .replace(/^\s*\((?:vf|af)\)\s*/i, "")
        .replace(/^\s*(?:vf|af)\s+/i, "")
        .replace(/^\s*F\d+\s*[-–]?\s+/i, "")
        .replace(/^\s*F\d+\s*-\s*/i, "")
        .replace(/^\s*(?:dr|prof)(?:\.\s*|\s+)/i, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(
      (n) =>
        n.length > 2 &&
        /[a-z]/i.test(n) &&
        !/\d/.test(n) &&
        !PLACEHOLDER_INSTRUCTOR.test(n) &&
        !/^(?:coordinated\s+by|thesis\s+advisor|faculty\s+advisor)\b/i.test(n),
    );
}

/** Course code -> instructors and slot, from one sheet. Header row is found by its "Course Code" or "Code" column. */
export function parseTimetableSheet(
  rows: string[][],
  semester?: PublicCourses["semester"],
): Record<string, PublicCourse> {
  const out: Record<string, PublicCourse> = {};
  const headerAt = rows.findIndex((r) => r.some((c) => /course\s*code|^code$/i.test(c.trim())));
  if (headerAt < 0) return out;
  const header = rows[headerAt].map((c) => c.trim().toLowerCase());
  const codeCol = header.findIndex((c) => /course\s*code|^code$/.test(c));
  const rawTeacherCols = header
    .map((c, i) => (/instructor|co-?ordinator|faculty|responsibility/.test(c) ? i : -1))
    .filter((i) => i >= 0);
  // If a sheet keeps previous-year columns (e.g. "Jul-Nov '25 Instructors" next to "Jul-Nov '26 Instructors"),
  // skip columns explicitly labeled for a different semester.
  const teacherCols = rawTeacherCols.filter((i) => {
    const colSem = parseSemesterLabel(rows[headerAt][i] ?? "");
    return !colSem || !semester || sameSemester(colSem, semester);
  });
  const slotCol = header.findIndex((c) => /\bslot\b/.test(c) && !/preference/.test(c));
  if (codeCol < 0 || teacherCols.length === 0) return out;

  for (const r of rows.slice(headerAt + 1)) {
    if (r.some((c) => /\bnot\s+offering\b/i.test(c ?? ""))) continue;
    const codes = extractCourseCodes(r[codeCol] ?? "");
    if (!codes.length) continue;
    const names = teacherCols.flatMap((i) => instructorNames(r[i] ?? ""));
    if (names.length === 0) continue;
    const slot = slotCol >= 0 ? (r[slotCol] ?? "").trim() : "";
    for (const code of codes) {
      const entry = (out[code] ??= { instructors: [] });
      for (const n of names) if (!entry.instructors.includes(n)) entry.instructors.push(n);
      if (slot && !entry.slot) entry.slot = slot;
    }
  }
  return out;
}

async function loadSheet(ref: SheetRef, semester?: PublicCourses["semester"]): Promise<Record<string, PublicCourse>> {
  const url = `https://docs.google.com/spreadsheets/d/${ref.id}/export?format=csv${ref.gid ? `&gid=${ref.gid}` : ""}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) return {};
  const type = res.headers.get("content-type") ?? "";
  if (!/csv|text\/plain/i.test(type)) return {};
  return parseTimetableSheet(parseCsv(await res.text()), semester);
}

export async function loadPublicCourses(): Promise<PublicCourses> {
  const res = await fetch(TIMETABLES_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Timetables page returned ${res.status}`);
  const { semester, sheets } = parseTimetablesPage(await res.text());
  const results = await Promise.allSettled(sheets.map((ref) => loadSheet(ref, semester)));
  const courses: Record<string, PublicCourse> = {};
  for (const s of results) {
    if (s.status !== "fulfilled") continue;
    for (const [code, c] of Object.entries(s.value)) {
      const entry = (courses[code] ??= { instructors: [] });
      for (const n of c.instructors) if (!entry.instructors.includes(n)) entry.instructors.push(n);
      entry.slot ??= c.slot;
    }
  }
  return { semester, courses };
}

const NAME_TITLES = new Set(["dr", "prof", "professor", "mr", "mrs", "ms"]);

function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !NAME_TITLES.has(t));
}

/** Drops spellings that are a subset of a fuller one: "Anupam" and "Anupam Sanghi" -> "Anupam Sanghi". */
export function displayInstructors(names: string[]): string[] {
  const sets = names.map((n) => new Set(nameTokens(n)));
  const penalty = (n: string) => (/\d/.test(n) ? 2 : 0) + (/\b(?:dr|prof)\.?\b/i.test(n) ? 1 : 0);
  const penalties = names.map(penalty);
  return names.filter((n, i) => {
    const mine = sets[i];
    if (mine.size === 0) return false;
    return !sets.some(
      (other, j) =>
        j !== i &&
        [...mine].every((t) => other.has(t)) &&
        (other.size > mine.size ||
          (other.size === mine.size && (penalties[j] < penalties[i] || (penalties[j] === penalties[i] && j < i)))),
    );
  });
}

/** Every name token, for search keywords. */
export function instructorKeywords(names: string[]): string[] {
  return [...new Set(names.flatMap(nameTokens))];
}
