# IIT Hyderabad Dashboard for Raycast

[Changelog](CHANGELOG.md) · [Privacy](PRIVACY.md) · [MIT license](LICENSE) · [Report a bug](https://github.com/anupchavan/raycast-iith-dashboard/issues)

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

## Privacy and security

Dashboard connects directly to institute services. It saves your session in Raycast’s encrypted local storage and keeps a separate cache of information such as grades and timetables. **Log Out** removes the local session, clears cached data on a best-effort basis and asks Pulse to revoke the session.

Read the [privacy notice](PRIVACY.md) for details about sign-in, external services, exports and clearing your data.

## License

The extension code is available under the [MIT License](LICENSE). The [Dashboard icon](assets/ICON-LICENSE.md) and [meal photos](assets/dishes/CREDITS.md) have separate credits and licensing terms. The code license does not grant rights to third-party course material or institute marks.

This is an unofficial extension for IIT Hyderabad students and is not affiliated with or endorsed by IIT Hyderabad.

## Development

Run `npm ci`, then `npm test` for the offline tests. Use `npm run dev` to load the extension in Raycast.

Use fictional data in bug reports. Remove student IDs, grades, login codes, tokens and personal details from logs and screenshots.

## GitHub releases

1. Run `npm version 1.1.4 --no-git-tag-version` with the intended version. Use three numbers without a leading `v`.
2. Update [the changelog](CHANGELOG.md) and write the release body in `.github/release-notes/1.1.4.md`, using the same version. Commit and push these changes.
3. In **Actions → Release Dashboard → Run workflow**, select the branch and enter the version. **Check only** validates the release without creating a tag or draft. Pushing a matching version tag also runs the workflow.
4. Review the draft under **Releases** and publish it. Use only the version number as the title.

The workflow prepares a public GitHub source release. Publishing to the private IITH Raycast Store is a separate step.
