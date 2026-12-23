import { Color, Icon } from "@raycast/api";

/**
 * Every icon a row, accessory or metadata label shows, next to what it means. Action icons stay at
 * their actions. Status circles for class times live in status-icon.ts.
 */
export const icons = {
  /** The room a class meets in. */
  room: Icon.Pin,
  /** A grade not declared yet. */
  awaited: Icon.Clock,
  /** The overall CGPA row. */
  cgpa: Icon.BarChart,
  /** A semester whose grades failed to load. */
  loadFailed: Icon.Warning,
  /** Grades held back until feedback is filled. */
  gradesHidden: Icon.EyeDisabled,
  /** A course queued to be added. */
  add: Icon.Plus,
  /** A course queued to be dropped. */
  drop: Icon.Minus,
  /** The course catalog: where courses are added from. */
  catalog: Icon.ArrowRight,
  /** The one instructor of a course. */
  instructor: Icon.Person,
  /** A course with several instructors; the count is beside it. */
  instructors: Icon.TwoPeople,
  /** Seats left in a course. */
  seats: Icon.TwoPeople,
  /** Seat counts that failed to load. */
  seatsFailed: Icon.Warning,
  /** Catalog course that fits your timetable: no clash, can be added. */
  fits: Icon.Checkmark,
  /** Catalog course that overlaps a class you already have. */
  conflict: Icon.Warning,
  /** Catalog course you can't add now: closed, not eligible, or slot taken. */
  unavailable: Icon.Lock,
  /** Catalog course you took in an earlier semester: adding it would repeat it. */
  taken: Icon.Repeat,
  /** A dish under the meal in the Mess Menu widget: a bullet in the meal icon's slot, so the dish starts under the meal name. */
  // guard-allow no-meaningless-glyph: muted bullet before each dish in the Mess Menu widget, so dishes line up under the meal name (Anup, until 2027-03-11)
  // guard-allow no-color: muted bullet before each dish in the Mess Menu widget, so dishes line up under the meal name (Anup, until 2027-03-11)
  dish: { source: Icon.Dot, tintColor: Color.SecondaryText },
};
