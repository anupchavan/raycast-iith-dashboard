# IIT Hyderabad Dashboard for Raycast

[Changelog](CHANGELOG.md) · [Report a bug](https://github.com/anupchavan/raycast-iith-dashboard/issues)

The source is public. The [Raycast listing](https://www.raycast.com/iith/dashboard) is available to members of the IITH Raycast organization. Pulse requires an institute account.

Use IIT Hyderabad's Disha student portal (`pulse.iith.ac.in`) directly from Raycast — faster than opening the browser, cached locally after your first run, and designed around how students use Disha every day.

## Commands

- **My Timetable**: View your daily and weekly class schedule in India Standard Time (IST) with live "Now" and next-class indicators, segment filters, course details, one-click export to Apple Calendar, and a shortcut to Raycast's My Schedule.
- **Next Class**: Live macOS menu bar item showing your current or upcoming class, countdown, and room, plus Today/Tomorrow dropdowns and a segment switcher. Classes come from your saved timetable. Open the dropdown for campus, EV and city bus departures.
- **Courses & Grades**: Browse all your courses and letter grades across every semester in one place, with SGPA, CGPA, a pushed Academic Summary screen (semester progression, grade distribution, credits by category), course-type and semester filters, and a toggleable inline details pane (`⌘Y`).
- **Register for Courses**: Inspect registered courses and pending draft changes, browse the semester catalog with live timetable conflict detection, check segment-by-segment registration deadlines and activity history, and confirm every add, drop, discard, or submission before it reaches Disha.
- **Course Feedback**: Rate courses and instructors so Disha releases your semester grades.
- **Mess Registration**: Choose your mess, dining hall and meal plan, check seat counts and review rebates.
- **Mess Menu**: Browse meals by dining hall and day. Automatic hall selection uses your saved mess registration.

## Widgets

Open My Timetable to populate Next Class. Register for Courses and Course Feedback supply the Deadlines widget. Mess Menu uses the public dining schedule.

## Registration and calendars

Search by course code to include courses blocked by a timetable clash. Replace Conflicting Course shows each proposed drop or removal before confirmation. Pulse processes draft changes individually. Review Pending Changes before submitting, especially after a connection error. The extension checks the draft again after confirmation.

For segment dates and holiday exclusions, use Export Calendar as ICS. The bundled [spring 2027 calendar](https://iith.ac.in/academics/assets/files/calendars/IITH-Academic-Calendar-Jan-Apr-2027.pdf) covers the Jan–Jun 2027 period in Disha. The separate macOS Calendar action creates weekly events within your chosen range. Unmarked events from older exports may need manual cleanup.

## Setup and Login

1. Enter your IIT Hyderabad email address (for example, `student@iith.ac.in`) in the extension preferences.
2. Open any IIT Hyderabad command. On first run, Disha emails you a 6-digit OTP.
3. Enter the OTP once. The extension stores your rotating single-use refresh token in Raycast's encrypted `LocalStorage` and refreshes the 15-minute access token on demand only when a command needs it — serialized across concurrent commands with an atomic file lock so a single-use refresh token is never burned by a race condition. You will not be prompted for an OTP again until Disha ends the session or you log out.

## Preferences

- **Institute Email** *(extension)*: Your `@iith.ac.in` email address used for Disha login.
- **Time Format** *(extension)*: Display class times and deadlines in 12-hour (`2:30 PM`) or 24-hour (`14:30`) format.
- **Next Class** *(command)*: Customize menu bar text (`Course Code and Time`, `Course Name and Time`, or `Icon Only`), whether to show the room, how far ahead to show the next class, and whether to hide the menu bar icon outside class hours.

## Privacy and Security

- Disha requests go to `pulse.iith.ac.in` and mess registration uses `hostel.disha.iith.ac.in`. Public data comes from IIT Hyderabad’s website, linked Google Sheets and the Lambda IITH Dashboard at `api.iith.dev` (transport and dining).
- Tokens are stored only in Raycast's encrypted `LocalStorage` — never in preferences, cache files, lock files, or logs.
- Logging out revokes the session on Disha and wipes all cached academic data across every cache namespace.
- Next Class reads its local timetable on minute ticks. Opening the menu can refresh bus schedules. Mess Menu can fetch the public menu when its daily cache expires or you refresh it.
- Every write operation (queueing a course add or drop, discarding a draft item, submitting course registration, submitting anonymous course feedback, or registering for a mess) requires an explicit user action followed by a confirmation dialog.

This is an unofficial extension for IIT Hyderabad students and is not affiliated with or endorsed by IIT Hyderabad.

## Development

Run `npm ci`, then `npm test` for the offline tests. Use `npm run dev` to load the extension in Raycast.

Use fictional data in bug reports. Remove student IDs, grades, login codes, tokens and personal details from logs and screenshots.
