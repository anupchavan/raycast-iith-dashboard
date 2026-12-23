import { AcademicCalendar } from "./academic-calendar";
import { segmentSpan } from "./format";
import { ClassMeeting } from "./timetable";

/*
 * An iCalendar (RFC 5545) file of a semester's classes, ported from Fractable's exporter
 * (github.com/anupchavan/fractable). Every class is one weekly event in India time that runs
 * from the first to the last day of its segments and skips holidays.
 */

const DAY_MS = 86_400_000;

/** "2026-07-27" as a UTC-midnight Date, so day arithmetic never crosses a time zone. */
const parse = (iso: string) => new Date(`${iso}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const compact = (isoDay: string) => isoDay.replace(/-/g, "");
/** Monday = 0 .. Sunday = 6, matching ClassMeeting.day. */
const weekday = (d: Date) => (d.getUTCDay() + 6) % 7;
const local = (isoDay: string, hhmm: string) => `${compact(isoDay)}T${hhmm.replace(":", "")}00`;

/** 23:59:59 India time on that day, in UTC, as RRULE UNTIL must be UTC when DTSTART has a TZID. */
const untilUtc = (isoDay: string) => `${compact(isoDay)}T182959Z`;

const escape = (text: string) =>
  text
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n?|\n/g, "\\n");

/** Folds a content line at 75 octets without splitting a UTF-8 character. */
function fold(line: string): string {
  const parts: string[] = [];
  let current = "";
  let size = 0;
  for (const ch of line) {
    const bytes = Buffer.byteLength(ch);
    // Continuation lines start with a space, which counts toward their 75.
    if (size + bytes > (parts.length ? 74 : 75)) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += ch;
    size += bytes;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function stampNow(): string {
  return new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
}

/** Every day from start to end inclusive. */
function days(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = parse(start); d <= parse(end); d = new Date(d.getTime() + DAY_MS)) out.push(iso(d));
  return out;
}

export type IcsOptions = {
  /** Add the academic dates and holidays as all-day events. */
  academicDates: boolean;
};

export function buildIcs(calendar: AcademicCalendar, meetings: ClassMeeting[], options: IcsOptions) {
  const period = slug(calendar.period);
  const dtstamp = stampNow();
  const off = new Set(calendar.noClasses.flatMap((h) => days(h.start, h.end)));
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//IIT Hyderabad//Raycast Extension//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VTIMEZONE",
    "TZID:Asia/Kolkata",
    "BEGIN:STANDARD",
    "DTSTART:19700101T000000",
    "TZOFFSETFROM:+0530",
    "TZOFFSETTO:+0530",
    "TZNAME:IST",
    "END:STANDARD",
    "END:VTIMEZONE",
  ];

  let classCount = 0;
  const seen = new Set<string>();
  for (const c of meetings) {
    const span = segmentSpan(c.segments) ?? { from: 1, to: 6 };
    const first = calendar.segments[span.from - 1];
    const last = calendar.segments[span.to - 1];
    if (!first || !last) continue;

    // Every date this class meets, before skipping holidays.
    const start = parse(first.start);
    const ahead = (c.day - weekday(start) + 7) % 7;
    const dates: string[] = [];
    for (
      let d = new Date(start.getTime() + ahead * DAY_MS);
      d <= parse(last.end);
      d = new Date(d.getTime() + 7 * DAY_MS)
    ) {
      dates.push(iso(d));
    }
    // Start the series on the first day that has a class, so it never begins on an excluded date.
    const firstClass = dates.findIndex((d) => !off.has(d));
    if (firstClass < 0) continue;
    const held = dates.slice(firstClass);
    const skipped = held.filter((d) => off.has(d));

    const uid = `disha-${period}-${slug(c.code)}-${c.day}-${c.start.replace(":", "")}@disha.raycast`;
    if (seen.has(uid)) continue;
    seen.add(uid);

    lines.push(
      "BEGIN:VEVENT",
      `UID:${uid}`,
      `DTSTAMP:${dtstamp}`,
      `SUMMARY:${escape(c.name)}`,
      `DESCRIPTION:${escape(`${c.code}\nExported by the IIT Hyderabad Raycast extension`)}`,
    );
    if (c.room) lines.push(`LOCATION:${escape(c.room)}`);
    lines.push(
      `DTSTART;TZID=Asia/Kolkata:${local(held[0], c.start)}`,
      `DTEND;TZID=Asia/Kolkata:${local(held[0], c.end)}`,
      `RRULE:FREQ=WEEKLY;UNTIL=${untilUtc(last.end)}`,
    );
    // EXDATE must carry the same TZID and time as DTSTART, or calendars ignore it.
    if (skipped.length) lines.push(`EXDATE;TZID=Asia/Kolkata:${skipped.map((d) => local(d, c.start)).join(",")}`);
    lines.push("END:VEVENT");
    classCount++;
  }

  let dateCount = 0;
  if (options.academicDates) {
    const segmentStarts = calendar.segments.slice(1).map((s, i) => ({
      key: `segment-${i + 2}`,
      title: `Segment ${i + 2} Begins`,
      start: s.start,
      end: s.start,
    }));
    for (const d of [...calendar.dates, ...segmentStarts, ...calendar.noClasses]) {
      // All-day events end on the day after, exclusively.
      const end = iso(new Date(parse(d.end).getTime() + DAY_MS));
      lines.push(
        "BEGIN:VEVENT",
        `UID:disha-${period}-academic-${d.key}@disha.raycast`,
        `DTSTAMP:${dtstamp}`,
        `SUMMARY:${escape(d.title)}`,
        `DESCRIPTION:${escape(`${calendar.source}\nExported by the IIT Hyderabad Raycast extension`)}`,
        `DTSTART;VALUE=DATE:${compact(d.start)}`,
        `DTEND;VALUE=DATE:${compact(end)}`,
        "TRANSP:TRANSPARENT",
        "END:VEVENT",
      );
      dateCount++;
    }
  }

  lines.push("END:VCALENDAR");
  return { text: lines.map(fold).join("\r\n") + "\r\n", classCount, dateCount };
}
