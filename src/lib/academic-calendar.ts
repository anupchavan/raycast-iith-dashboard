/**
 * IIT Hyderabad's academic calendar, one entry per semester, copied from the calendar PDF the
 * institute publishes at https://iith.ac.in/academics/calendars-timetables/. Disha's API has no
 * teaching dates, so this is the only source. A semester missing here is reported as unknown
 * rather than guessed.
 *
 * Dates are India calendar days, "YYYY-MM-DD".
 */

export type DateSpan = { start: string; end: string };

export type AcademicDate = DateSpan & {
  /** Stable within a semester, so a re-imported .ics updates the event instead of duplicating it. */
  key: string;
  title: string;
};

export type AcademicCalendar = {
  period: string;
  source: string;
  /** Teaching days of segments 1 to 6, in order. */
  segments: DateSpan[];
  /** Weekdays inside the segments with no classes: holidays and breaks. */
  noClasses: AcademicDate[];
  /** Dates a student wants in their calendar. Segment starts and holidays are added from the fields above. */
  dates: AcademicDate[];
};

const day = (start: string, end = start): DateSpan => ({ start, end });

const CALENDARS: AcademicCalendar[] = [
  // https://iith.ac.in/academics/assets/files/calendars/IITH-Academic-Calendar-Jan-Apr-2027.pdf
  // Page 2 gives the individual segment boundaries and the entire March break.
  {
    period: "JAN-JUN 2027",
    source: "Academic Calendar 2026-27 (Jan-Apr 2027)",
    segments: [
      day("2027-01-04", "2027-01-20"),
      day("2027-01-21", "2027-02-08"),
      day("2027-02-09", "2027-02-24"),
      day("2027-02-25", "2027-03-15"),
      day("2027-03-16", "2027-04-08"),
      day("2027-04-09", "2027-04-27"),
    ],
    noClasses: [
      { key: "pongal", title: "Pongal (No Classes)", ...day("2027-01-15") },
      { key: "republic-day", title: "Republic Day (No Classes)", ...day("2027-01-26") },
      { key: "id-ul-fitr", title: "Id-ul-Fitr (Subject to Moon Sighting)", ...day("2027-03-10") },
      { key: "march-break", title: "March Break (No Classes)", ...day("2027-03-22", "2027-03-26") },
      { key: "ugadi", title: "Ugadi (No Classes)", ...day("2027-04-07") },
      { key: "mahavir-jayanti", title: "Mahavir Jayanti (No Classes)", ...day("2027-04-19") },
    ],
    dates: [
      { key: "classes-begin", title: "Classes Begin", ...day("2027-01-04") },
      { key: "grades-1-2", title: "Segment 1–2 Grades Declared", ...day("2027-02-16") },
      { key: "grades-3-4", title: "Segment 1–4 and 3–4 Grades Declared", ...day("2027-03-23") },
      { key: "pre-registration", title: "Pre-Registration for Jul–Nov 2027", ...day("2027-03-17", "2027-04-15") },
      { key: "last-class", title: "Last Day of Classes", ...day("2027-04-27") },
      { key: "exams", title: "Exam Slots", ...day("2027-04-28", "2027-04-30") },
      { key: "grades-final", title: "Final Grades Declared", ...day("2027-05-08") },
      { key: "ug-vacation", title: "UG Vacation Begins", ...day("2027-05-09") },
      {
        key: "registration-next",
        title: "Returning Student Registration for Jul–Nov 2027",
        ...day("2027-07-20", "2027-07-22"),
      },
      { key: "next-classes-begin", title: "Jul–Nov 2027 Classes Begin", ...day("2027-07-27") },
    ],
  },
  {
    period: "JUL-NOV 2026",
    source: "Academic Calendar 2026-27 (Jul-Nov 2026)",
    segments: [
      day("2026-07-27", "2026-08-11"),
      day("2026-08-12", "2026-08-28"),
      day("2026-08-31", "2026-09-16"),
      day("2026-09-17", "2026-10-05"),
      day("2026-10-06", "2026-10-28"),
      day("2026-10-29", "2026-11-13"),
    ],
    // Each segment has 12 teaching weekdays once these are left out.
    noClasses: [
      { key: "milad-un-nabi", title: "Milad-un-Nabi (No Classes)", ...day("2026-08-26") },
      { key: "ganesh-chaturthi", title: "Ganesh Chaturthi (No Classes)", ...day("2026-09-14") },
      { key: "gandhi-jayanti", title: "Gandhi Jayanti (No Classes)", ...day("2026-10-02") },
      { key: "dussehra-break", title: "Dussehra Break (No Classes)", ...day("2026-10-19", "2026-10-23") },
    ],
    dates: [
      { key: "classes-begin", title: "Classes Begin", ...day("2026-07-27") },
      { key: "grades-1-2", title: "Segment 1–2 Grades Declared", ...day("2026-09-05") },
      { key: "pre-registration", title: "Pre-Registration for Jan–Apr 2027", ...day("2026-10-01", "2026-10-30") },
      { key: "grades-3-4", title: "Segment 1–4 and 3–4 Grades Declared", ...day("2026-10-13") },
      { key: "last-class", title: "Last Day of Classes", ...day("2026-11-13") },
      { key: "exams", title: "Exam Slots", ...day("2026-11-14", "2026-11-18") },
      { key: "grades-final", title: "Segment 1–6, 3–6 and 5–6 Grades Declared", ...day("2026-11-26") },
      { key: "ug-vacation", title: "UG Vacation", ...day("2026-11-27", "2026-12-20") },
      { key: "registration-next", title: "Registration for Jan–Apr 2027", ...day("2026-12-21", "2026-12-22") },
      { key: "next-classes-begin", title: "Jan–Apr 2027 Classes Begin", ...day("2027-01-04") },
    ],
  },
];

export function academicCalendar(period: string): AcademicCalendar | undefined {
  const name = period.trim().toUpperCase();
  return CALENDARS.find((c) => c.period === (name === "JAN-APR 2027" ? "JAN-JUN 2027" : name));
}
