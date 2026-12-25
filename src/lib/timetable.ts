import { Cache } from "@raycast/api";
import { academicCalendar } from "./academic-calendar";
import { courseCategory, courseName, fromIst, inSegment, istParts, roomName, segmentsOverlap } from "./format";
import { hasStarted, periodRange } from "./periods";
import { MyCourse, Offering, TimetableItem } from "./types";

export { clock } from "./format";

export const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const SHORT_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export type ParsedMeeting = {
  /** Monday = 0 .. Sunday = 6 */
  day: number;
  /** 24-hour "HH:MM", India time. */
  start: string;
  end: string;
};

export type ClassMeeting = ParsedMeeting & {
  code: string;
  name: string;
  room?: string;
  type?: string | null;
  /** Which of the six segments the course runs in, as Disha writes it: "16", "34". */
  segments?: string | null;
  offeringId?: string;
};

export type ScheduleConflict = {
  withCode: string;
  withOfferingId?: string;
  pendingDropId?: string;
  withName: string;
  day: number;
  start: string;
  end: string;
  segments?: string | null;
};

/** Parses Disha's "Mon 09:00-09:55; Wed 11:00-11:55" into structured meeting slots. */
export function parseMeetings(timeRange: string | null | undefined): ParsedMeeting[] {
  const out: ParsedMeeting[] = [];
  for (const m of (timeRange ?? "").matchAll(
    /(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\w*\s+(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/gi,
  )) {
    const short = m[1][0].toUpperCase() + m[1].slice(1, 3).toLowerCase();
    const day = SHORT_DAYS.indexOf(short);
    if (day < 0) continue;
    out.push({
      day,
      start: m[2].padStart(5, "0"),
      end: m[3].padStart(5, "0"),
    });
  }
  return out;
}

/**
 * Splits timetable items into sorted class meetings. Course metadata fallback is strictly scoped
 * to `period` (when provided) so historical retakes never attach the wrong course type.
 */
export function classes(items: TimetableItem[], courses: MyCourse[] = [], period?: string): ClassMeeting[] {
  const scoped = period ? courses.filter((c) => c.period_name === period) : courses;
  const out: ClassMeeting[] = [];
  for (const it of items) {
    const course =
      (it.offering_id ? courses.find((c) => c.offering_id && c.offering_id === it.offering_id) : undefined) ??
      scoped.find((c) => c.course_code === it.course_code);
    for (const m of parseMeetings(it.time_range)) {
      out.push({
        ...m,
        code: it.course_code,
        name: courseName(it.course_name),
        room: roomName(it.venue ?? it.location),
        type: courseCategory(course),
        segments: it.segment_code,
        offeringId: it.offering_id,
      });
    }
  }
  return out.sort((a, b) => a.day - b.day || a.start.localeCompare(b.start) || a.code.localeCompare(b.code));
}

/** Build meetings from registered `MyCourse.slot_blocks` (fallback when timetable hasn't loaded). */
export function meetingsFromCourses(courses: MyCourse[]): ClassMeeting[] {
  const out: ClassMeeting[] = [];
  for (const c of courses) {
    for (const b of c.slot_blocks ?? []) {
      for (const m of parseMeetings(b.time_range)) {
        out.push({
          ...m,
          code: c.course_code,
          name: courseName(c.course_name),
          room: roomName(b.location),
          type: c.elective_type,
          segments: c.segment_code,
          offeringId: c.offering_id,
        });
      }
    }
  }
  return out.sort((a, b) => a.day - b.day || a.start.localeCompare(b.start) || a.code.localeCompare(b.code));
}

/** Detect exact day + time + segment overlaps between a candidate offering and the student's timetable. */
export function findConflicts(offering: Offering, myMeetings: ClassMeeting[]): ScheduleConflict[] {
  const candidate = parseMeetings(offering.slot_time_range);
  if (!candidate.length || !myMeetings.length) return [];
  const conflicts: ScheduleConflict[] = [];
  const seen = new Set<string>();
  for (const slot of candidate) {
    for (const mine of myMeetings) {
      if (mine.day !== slot.day) continue;
      if (mine.code === offering.course_code) continue;
      if (!segmentsOverlap(offering.segment_code, mine.segments)) continue;
      if (slot.start < mine.end && mine.start < slot.end) {
        const key = `${mine.offeringId ?? mine.code}-${slot.day}-${slot.start}`;
        if (seen.has(key)) continue;
        seen.add(key);
        conflicts.push({
          withCode: mine.code,
          withOfferingId: mine.offeringId,
          withName: mine.name,
          day: slot.day,
          start: mine.start,
          end: mine.end,
          segments: mine.segments,
        });
      }
    }
  }
  return conflicts;
}

/**
 * A semester teaches in three segment pairs, which IITH names 1–2, 3–4 and 5–6. Courses run for a
 * span of them ("16" is the whole semester, "14" the first two pairs), so filtering is by pair.
 */
export const SEGMENT_PAIRS = [
  { value: "12", title: "Segments 1–2", from: 1, to: 2 },
  { value: "34", title: "Segments 3–4", from: 3, to: 4 },
  { value: "56", title: "Segments 5–6", from: 5, to: 6 },
] as const;

export type SegmentPair = (typeof SEGMENT_PAIRS)[number];

export function segmentPair(value: string | null | undefined): SegmentPair | undefined {
  return SEGMENT_PAIRS.find((p) => p.value === value);
}

/** True when a course's span runs in any segment of the pair (unknown spans run everywhere). */
export function inPair(code: string | null | undefined, pair: SegmentPair): boolean {
  return segmentsOverlap(code, `${pair.from}${pair.to}`);
}

/** Whether the pair filter changes anything: some course does not run for the whole semester. */
export function hasPartialSpans(items: { segment_code?: string | null; segments?: string | null }[]): boolean {
  return items.some((it) => SEGMENT_PAIRS.some((p) => !inPair(it.segment_code ?? it.segments, p)));
}

/**
 * The segment pair teaching on `now`, from the academic calendar. Before the first class it is
 * 1–2; in a break it is the pair that teaches next. Undefined once teaching is over, or when the
 * calendar for that semester is not known yet and the semester has started.
 */
export function currentPair(period: string, now = nowInIndia()): SegmentPair | undefined {
  const today = `${now.year}-${String(now.month).padStart(2, "0")}-${String(now.dayOfMonth).padStart(2, "0")}`;
  const calendar = academicCalendar(period);
  if (!calendar) return hasStarted(period, now.instant.getTime()) ? undefined : SEGMENT_PAIRS[0];
  const index = calendar.segments.findIndex((s) => today <= s.end);
  return index < 0 ? undefined : SEGMENT_PAIRS[Math.floor(index / 2)];
}

export type IndiaClock = {
  /** Monday = 0 .. Sunday = 6 */
  day: number;
  /** "HH:MM" 24h in IST */
  time: string;
  /** Minutes since IST midnight */
  minutes: number;
  year: number;
  month: number;
  dayOfMonth: number;
  /** The underlying real UTC instant */
  instant: Date;
};

/** Pure IST wall clock, independent of the Mac's configured timezone. */
export function nowInIndia(now = new Date()): IndiaClock {
  const p = istParts(now);
  const time = `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
  return {
    day: p.weekday,
    time,
    minutes: p.hour * 60 + p.minute,
    year: p.year,
    month: p.month,
    dayOfMonth: p.day,
    instant: now,
  };
}

/** Real UTC Date for an IST calendar day offset by `daysAhead` from `now`. */
export function istDayOffset(now: IndiaClock, daysAhead: number): Date {
  return fromIst(now.year, now.month, now.dayOfMonth + daysAhead, 12, 0, 0);
}

export function isRunning(period: string, now = Date.now()): boolean {
  const r = periodRange(period);
  return !!r && r.start.getTime() <= now && now <= r.end.getTime();
}

/** First and last teaching instants of a period (from the academic calendar when known, else periodRange). */
export function teachingRange(period: string): { start: Date; end: Date } | undefined {
  const calendar = academicCalendar(period);
  if (calendar && calendar.segments.length > 0) {
    const first = calendar.segments[0].start.split("-").map(Number);
    const last = calendar.segments[calendar.segments.length - 1].end.split("-").map(Number);
    if (first.length === 3 && last.length === 3) {
      return {
        start: fromIst(first[0], first[1], first[2], 0, 0, 0),
        end: fromIst(last[0], last[1], last[2], 23, 59, 59),
      };
    }
  }
  return periodRange(period);
}

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

// ---------- Cached timetable week shared with Next Class (Menu Bar) ----------
// My Timetable writes the full week into Cache; Next Class reads ONLY this local copy
// with zero network requests and zero authentication work.

/** `semester` is the student's semester number for `period`, when it can be told (see semesterNumber). */
export type Week = { period: string; meetings: ClassMeeting[]; semester?: number };

const cache = new Cache();
const WEEK_KEY = "week";

export function saveWeek(week: Week) {
  const next = JSON.stringify(week);
  if (cache.get(WEEK_KEY) !== next) cache.set(WEEK_KEY, next);
}

export function readWeek(): Week | undefined {
  try {
    const parsed = JSON.parse(cache.get(WEEK_KEY) ?? "null") as Week | null;
    return parsed && typeof parsed.period === "string" && Array.isArray(parsed.meetings) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function filterMeetingsBySegment(meetings: ClassMeeting[], segment: string): ClassMeeting[] {
  const pair = segmentPair(segment);
  return pair ? meetings.filter((m) => inPair(m.segments, pair)) : meetings;
}

export type UpNext = {
  meeting: ClassMeeting;
  live: boolean;
  today: boolean;
  /** Minutes until class starts (0 when live). */
  startsInMinutes: number;
  /** Minutes remaining until class ends (meaningful when live). */
  endsInMinutes: number;
};

/** Use each occurrence's teaching date, even if the week crosses a segment boundary. */
export function meetingsOnDay(week: Week, now: IndiaClock, dayOffset: number, segment = "all"): ClassMeeting[] {
  const date = istDayOffset(now, dayOffset);
  if (!isRunning(week.period, date.getTime())) return [];
  const calendar = academicCalendar(week.period);
  const day = (now.day + dayOffset) % 7;
  const list = filterMeetingsBySegment(week.meetings, segment).filter((c) => c.day === day);
  if (!calendar) return list;
  // Noon IST is on the same calendar date in UTC.
  const iso = date.toISOString().slice(0, 10);
  const covers = ({ start, end }: { start: string; end: string }) => start <= iso && iso <= end;
  const index = calendar.segments.findIndex(covers);
  if (index < 0 || calendar.noClasses.some(covers)) return [];
  return list.filter((c) => inSegment(c.segments, index + 1));
}

/** Keep the first menu-bar class in sync with the widget. */
export function upNext(week: Week, now = nowInIndia(), segment = "all"): UpNext | undefined {
  return upcomingClasses(week, now, segment, 1)[0];
}

export type UpcomingClass = {
  /** Stable unique ID within a weekly schedule, suitable for Widget.List.Item. */
  id: string;
  meeting: ClassMeeting;
  dayOffset: number;
  live: boolean;
  today: boolean;
  startsInMinutes: number;
  endsInMinutes: number;
};

/**
 * Current and upcoming classes across the next seven days in chronological order, stopping at the
 * semester end date. Used by the Next Class widget (cache-only).
 */
export function upcomingClasses(week: Week, now = nowInIndia(), segment = "all", limit = 9): UpcomingClass[] {
  if (!isRunning(week.period, now.instant.getTime())) return [];
  const out: UpcomingClass[] = [];

  for (let dayOffset = 0; dayOffset <= 7 && out.length < limit; dayOffset++) {
    const dayMeetings = meetingsOnDay(week, now, dayOffset, segment);
    for (const meeting of dayMeetings) {
      if (out.length >= limit) break;
      // Include next week's occurrence only if it falls within the next seven days.
      if (dayOffset === 7 && meeting.start > now.time) continue;
      const isToday = dayOffset === 0;
      const live = isToday && meeting.start <= now.time && now.time < meeting.end;
      if (isToday && !live && meeting.start <= now.time) continue;

      const startsInMinutes = live ? 0 : Math.max(1, dayOffset * 1440 + toMinutes(meeting.start) - now.minutes);
      const endsInMinutes = Math.max(1, dayOffset * 1440 + toMinutes(meeting.end) - now.minutes);
      out.push({
        id: `${dayOffset}-${meeting.day}-${meeting.start}-${meeting.code}`,
        meeting,
        dayOffset,
        live,
        today: isToday,
        startsInMinutes,
        endsInMinutes,
      });
    }
  }
  return out;
}

const MAX_BOUNDARY_MS = 6 * 60 * 60_000;

/** Milliseconds until the next class start, class end, or IST midnight (capped at 6 hours). */
export function msUntilNextBoundary(week: Week | undefined, now = nowInIndia(), segment = "all"): number {
  if (!week) return 60 * 60_000;
  const nowMs = now.instant.getTime();
  const range = periodRange(week.period);
  if (range && nowMs < range.start.getTime()) {
    return Math.min(MAX_BOUNDARY_MS, Math.max(1_000, range.start.getTime() - nowMs + 1_000));
  }
  if (!isRunning(week.period, nowMs)) return MAX_BOUNDARY_MS;

  const todayMeetings = meetingsOnDay(week, now, 0, segment);
  const candidates: number[] = [fromIst(now.year, now.month, now.dayOfMonth + 1, 0, 0, 0).getTime()];

  for (const m of todayMeetings) {
    const [sh, sm] = m.start.split(":").map(Number);
    const [eh, em] = m.end.split(":").map(Number);
    const startMs = fromIst(now.year, now.month, now.dayOfMonth, sh, sm, 0).getTime();
    const endMs = fromIst(now.year, now.month, now.dayOfMonth, eh, em, 0).getTime();
    if (startMs > nowMs) candidates.push(startMs);
    if (endMs > nowMs) candidates.push(endMs);
  }

  const nextMs = Math.min(...candidates);
  return Math.min(MAX_BOUNDARY_MS, Math.max(1_000, nextMs - nowMs + 1_000));
}
