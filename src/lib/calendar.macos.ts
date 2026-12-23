import { runAppleScript } from "@raycast/utils";
import { ClassMeeting } from "./timetable";

// macOS only: Calendar is driven through AppleScript. calendar.ts calls in here behind a platform check.

/** Ends the notes of every event written here. A later export deletes only events that carry it. */
const MARK = "Added by the IIT Hyderabad extension";
/** What MARK said before the extension was renamed, so a re-export still replaces those events. */
const OLD_MARK = "Added by the Disha extension";

/** The macOS calendars events can be written to. Asks for Calendar access the first time. */
export async function listCalendars(): Promise<string[]> {
  const out = await runAppleScript(
    [
      'tell application "Calendar" to set names to name of (calendars whose writable is true)',
      "set AppleScript's text item delimiters to linefeed",
      "return names as text",
    ].join("\n"),
    { timeout: 30_000 },
  );
  return [
    ...new Set(
      out
        .split("\n")
        .map((n) => n.trim())
        .filter(Boolean),
    ),
  ];
}

const IST_OFFSET_MINUTES = 330;

/** The instant of a wall-clock time in India. `day` is a date whose UTC fields hold the India date. */
function instant(day: Date, hhmm: string): Date {
  const [h, m] = hhmm.split(":").map(Number);
  return new Date(
    Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h, m) - IST_OFFSET_MINUTES * 60_000,
  );
}

/** A picked date as a plain calendar day, held in UTC fields so arithmetic can't cross midnight. */
function dayOf(d: Date): Date {
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}

/**
 * Every value reaches AppleScript through argv, never through the script text:
 * 1 calendar name, 2 MARK, 3 recurrence rule,
 * then five items per event: summary, notes, location ("" for none), start and end as
 * "year,month,day,secondsSinceMidnight" in the Mac's local time.
 */
const EXPORT_SCRIPT = `on run argv
  set calName to item 1 of argv
  set mark to item 2 of argv
  set recur to item 3 of argv
  set i to 4
  tell application "Calendar"
    if not (exists calendar calName) then make new calendar with properties {name:calName}
    set cal to calendar calName
    try
      delete (every event of cal whose description ends with mark)
    end try
    try
      delete (every event of cal whose description ends with "${OLD_MARK}")
    end try
    repeat while (i + 4) is less than or equal to (count of argv)
      set s to my makeDate(item (i + 3) of argv)
      set e to my makeDate(item (i + 4) of argv)
      set ev to make new event at end of events of cal with properties {summary:(item i of argv), start date:s, end date:e, description:(item (i + 1) of argv), recurrence:recur}
      if (item (i + 2) of argv) is not "" then set location of ev to (item (i + 2) of argv)
      set i to i + 5
    end repeat
  end tell
end run

on makeDate(spec)
  set AppleScript's text item delimiters to ","
  set fields to text items of spec
  set AppleScript's text item delimiters to ""
  set d to current date
  set day of d to 1
  set year of d to (item 1 of fields) as integer
  set month of d to (item 2 of fields) as integer
  set day of d to (item 3 of fields) as integer
  set time of d to (item 4 of fields) as integer
  return d
end makeDate`;

/** Local wall-clock parts of an instant, matching what AppleScript's `current date` works in. */
const dateSpec = (d: Date) =>
  [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours() * 3600 + d.getMinutes() * 60].join(",");

const stamp = (d: Date) =>
  d
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");

/**
 * Writes each class into a macOS calendar as an event that repeats weekly from the first day of
 * classes to the last, after removing the classes an earlier export put there. Events in that
 * calendar that this extension didn't write are left alone. Returns how many events were written.
 */
export async function exportClasses(calendar: string, meetings: ClassMeeting[], first: Date, last: Date) {
  const from = dayOf(first);
  const to = dayOf(last);
  const until = stamp(instant(to, "23:59"));
  const events: string[][] = [];
  for (const c of meetings) {
    // Monday = 0 in a ClassMeeting; getUTCDay has Sunday = 0.
    const ahead = (c.day - ((from.getUTCDay() + 6) % 7) + 7) % 7;
    const on = new Date(from.getTime() + ahead * 86_400_000);
    if (on > to) continue;
    events.push([
      c.name.replace(/[\r\n]+/g, " "),
      `${c.code} · ${MARK}`,
      c.room ?? "",
      dateSpec(instant(on, c.start)),
      dateSpec(instant(on, c.end)),
    ]);
  }
  // A bare course code in the notes cannot establish ownership. Keep unmarked legacy events.
  if (!events.length) throw new Error("No classes meet in the selected date range.");
  await runAppleScript(EXPORT_SCRIPT, [calendar, MARK, `FREQ=WEEKLY;INTERVAL=1;UNTIL=${until}`, ...events.flat()], {
    timeout: 120_000,
  });
  return events.length;
}
