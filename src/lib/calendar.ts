import { ClassMeeting } from "./timetable";

/** The name offered for a new calendar. */
export const DEFAULT_CALENDAR = "IITH Classes";

/** Adding classes to a calendar drives macOS Calendar, so it exists only on macOS. */
export const canUseCalendar = process.platform === "darwin";

function macos() {
  if (!canUseCalendar) throw new Error("Adding classes to Calendar works on macOS only.");
  return import("./calendar.macos");
}

/** The macOS calendars events can be written to. */
export async function listCalendars(): Promise<string[]> {
  return (await macos()).listCalendars();
}

/** Writes each class into a macOS calendar as a weekly event. Returns how many events were written. */
export async function exportClasses(calendar: string, meetings: ClassMeeting[], first: Date, last: Date) {
  return (await macos()).exportClasses(calendar, meetings, first, last);
}
