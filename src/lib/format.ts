import { List, getPreferenceValues } from "@raycast/api";

export const IST = "Asia/Kolkata";
export const IST_OFFSET_MS = 330 * 60_000;

export type TimeFormat = "12h" | "24h";

/** User's time format preference, safely defaulting to 12-hour if read outside a command. */
export function getTimeFormat(): TimeFormat {
  try {
    const { timeFormat } = getPreferenceValues<Preferences>();
    return timeFormat === "24h" ? "24h" : "12h";
  } catch {
    return "12h";
  }
}

export function toDate(iso: string | null | undefined): Date | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** Parts of an instant in India Standard Time (Asia/Kolkata), independent of the Mac's timezone. */
export function istParts(d: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
} {
  // IST has no DST (+05:30 fixed), so shifting by +330 min and reading UTC fields is exact and fast.
  const shifted = new Date(d.getTime() + IST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    /** Monday = 0 .. Sunday = 6 */
    weekday: (shifted.getUTCDay() + 6) % 7,
  };
}

/** Build a real UTC instant from an IST calendar date and HH:MM wall-clock time. */
export function fromIst(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): Date {
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second) - IST_OFFSET_MS);
}

/** "14:30" -> "2:30 PM" (12h, no-break space so the time never wraps) or "14:30" (24h). */
export function clock(hhmm: string, format: TimeFormat = getTimeFormat()): string {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(hhmm.trim());
  if (!match) return hhmm;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 24 || m < 0 || m > 59 || (h === 24 && m > 0)) return hhmm;
  const mm = String(m).padStart(2, "0");
  if (format === "24h") return `${String(h).padStart(2, "0")}:${mm}`;
  const h24 = h % 24;
  return `${h24 % 12 || 12}:${mm}\u00a0${h24 < 12 ? "AM" : "PM"}`;
}

/** "Dec 6, 2026 at 11:59 PM" (12h) or "Dec 6, 2026 at 23:59" (24h) in India time. */
export function formatDateTime(iso: string | null | undefined, format: TimeFormat = getTimeFormat()): string {
  const d = toDate(iso);
  if (!d) return "";
  const date = formatDate(iso);
  const p = istParts(d);
  const hhmm = `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
  return `${date} at ${clock(hhmm, format)}`;
}

/** "Dec 6, 2026" in India time (US English). */
export function formatDate(iso: string | null | undefined): string {
  const d = toDate(iso);
  return d ? d.toLocaleDateString("en-US", { timeZone: IST, month: "short", day: "numeric", year: "numeric" }) : "";
}

/**
 * Compact date for list rows: "Jan 22" when within ~11 months of now, else "Jan 22, 2028".
 * Avoids Raycast's native `{ date }` accessory collapsing distant dates to a bare year like "2027".
 */
export function formatShortDate(d: Date, now = new Date()): string {
  const diffDays = Math.abs(d.getTime() - now.getTime()) / 86_400_000;
  const includeYear = diffDays > 330;
  return d.toLocaleDateString("en-US", {
    timeZone: IST,
    month: "short",
    day: "numeric",
    year: includeYear ? "numeric" : undefined,
  });
}

/**
 * Date accessory for deadlines and schedules: uses Raycast's live relative `{ date }` within ±7 days,
 * and explicit "Jan 22" text further out so distant dates never collapse into bare "2027".
 */
export function dateAccessory(
  iso: string | null | undefined,
  verb: string,
  now = new Date(),
  format: TimeFormat = getTimeFormat(),
): List.Item.Accessory | undefined {
  const d = toDate(iso);
  if (!d) return undefined;
  const tooltip = `${verb} ${formatDateTime(iso, format)} IST`;
  const diffDays = Math.abs(d.getTime() - now.getTime()) / 86_400_000;
  if (diffDays <= 7) return { date: d, tooltip };
  return { text: formatShortDate(d, now), tooltip };
}

/** Disha's "Tue 16:00-17:25" -> "Tue 4:00 PM – 5:25 PM" (or 24h), consistent across all screens. */
export function classTime(range: string, format: TimeFormat = getTimeFormat()): string {
  return range
    .trim()
    .replace(/(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/g, (_, a, b) => `${clock(a, format)}\u00a0– ${clock(b, format)}`);
}

export function plural(n: number, word: string): string {
  if (n === 1) return `${n} ${word}`;
  return `${n} ${word}${/(s|x|ch|sh)$/.test(word) ? "es" : "s"}`;
}

export function creditsText(n: number): string {
  return plural(n, "credit");
}

/** "3 cr" for list accessories: the same width for 1 and 3, where "1 credit" / "3 credits" jitter. */
export function creditsShort(n: number): string {
  return `${n} cr`;
}

/** Disha stores some course names with a stray trailing period: "Natural Language Processing." */
export function courseName(name: string | null | undefined): string {
  return (name ?? "").trim().replace(/\.$/, "");
}

/** Strip placeholder faculty labels Disha returns when no instructor is recorded. */
export function cleanInstructorName(name: string | null | undefined): string | undefined {
  const s = (name ?? "").trim();
  if (!s || /^(unspecified|unknown|none|n\/a|tba|tbd|-+)$/i.test(s)) return undefined;
  return s;
}

/** Deduplicated cleaned instructor names across Disha's three instructor fields. */
export function courseInstructors(
  c:
    | { instructor_name?: string | null; coordinator_name?: string | null; faculty_name?: string | null }
    | null
    | undefined,
): string[] {
  if (!c) return [];
  return [
    ...new Set([c.instructor_name, c.coordinator_name, c.faculty_name].map(cleanInstructorName).filter(Boolean)),
  ] as string[];
}

/** Course category label across Disha's elective_type and registration_classification fields. */
export function courseCategory(
  c: { elective_type?: string | null; registration_classification?: string | null } | null | undefined,
): string {
  return c?.elective_type?.trim() || c?.registration_classification?.trim() || "";
}

/** "CSE-LH-01 (Capacity - 70)" -> "CSE-LH-01". */
export function roomName(location: string | null | undefined): string | undefined {
  const room = (location ?? "").replace(/\s*\(Capacity[^)]*\)/i, "").trim();
  return room && !/^(tba|tbd|n\/a|none|unspecified)$/i.test(room) ? room : undefined;
}

/** "DEP-MAE" -> "MAE". */
export function departmentName(id: string | null | undefined): string {
  return (id ?? "").trim().replace(/^DEP-/i, "");
}

const DEPARTMENTS: Record<string, string> = {
  AE: "Mechanical and Aerospace Engineering",
  AI: "Artificial Intelligence",
  BM: "Biomedical Engineering",
  BO: "Biotechnology",
  CE: "Civil Engineering",
  CH: "Chemical Engineering",
  CS: "Computer Science and Engineering",
  CY: "Chemistry",
  DS: "Design",
  EE: "Electrical Engineering",
  EP: "Physics",
  LA: "Liberal Arts",
  MA: "Mathematics",
  MAE: "Mechanical and Aerospace Engineering",
  ME: "Mechanical and Aerospace Engineering",
  ID: "Interdisciplinary",
  MS: "Materials Science and Metallurgical Engineering",
};

/** "AE" -> "Mechanical and Aerospace Engineering"; codes we don't know stay as they are. */
export function departmentTitle(code: string): string {
  const key = code.toUpperCase();
  return Object.hasOwn(DEPARTMENTS, key) ? DEPARTMENTS[key] : code;
}

/**
 * "S (16)" -> "S": the parenthetical repeats the segments, which have their own row.
 * "FREE" is Disha's label for an unslotted course, so omit it.
 */
export function slotName(slot: string | null | undefined): string | undefined {
  const s = (slot ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .trim();
  return s && !/^(free|none|n\/a|tba|tbd|-+)$/i.test(s) ? s : undefined;
}

// A semester has six segments. Disha writes a course's span as two digits: "16" is segments 1 to 6.

export function segmentSpan(code: string | null | undefined): { from: number; to: number } | undefined {
  const m = /^([1-6])([1-6])$/.exec((code ?? "").trim());
  if (!m) return undefined;
  const from = Number(m[1]);
  const to = Number(m[2]);
  return from <= to ? { from, to } : undefined;
}

/** "16" -> "1–6", "33" -> "3". */
export function segmentsText(code: string | null | undefined): string | undefined {
  const s = segmentSpan(code);
  if (!s) return code?.trim() || undefined;
  return s.from === s.to ? String(s.from) : `${s.from}–${s.to}`;
}

export function inSegment(code: string | null | undefined, segment: number): boolean {
  const s = segmentSpan(code);
  return !s || (s.from <= segment && segment <= s.to);
}

/** True when two segment spans share at least one segment (unknown spans conservatively overlap). */
export function segmentsOverlap(a: string | null | undefined, b: string | null | undefined): boolean {
  const sa = segmentSpan(a);
  const sb = segmentSpan(b);
  if (!sa || !sb) return true;
  return sa.from <= sb.to && sb.from <= sa.to;
}

/** Format minutes as compact human duration ("15m", "1h 20m", "2h"). */
export function formatMinutes(totalMinutes: number): string {
  if (!Number.isFinite(totalMinutes)) return "0m";
  const m = Math.max(0, Math.round(totalMinutes));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem === 0 ? `${h}h` : `${h}h ${rem}m`;
}

/**
 * Cuts text to at most `max` characters at a word boundary with "…", so a long title leaves room
 * for the columns after it instead of Raycast clipping them. Show the full text in a tooltip.
 */
export function fitText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,/·–-]+$/, "")}…`;
}
