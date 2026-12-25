# Dashboard Changelog

## [1.3.0 — Hostel & Mess Fees and reliability fixes] - 2026-12-25

### Hostel & Mess Fees

- Added **Hostel & Mess Fees** to check semester fee breakdowns, outstanding balances, and hostel/mess transaction history, with quick links to open Pulse payment and receipt pages in your browser.
- Past receipts remain available even when current billing is closed.

### Course registration and Degree Progress

- **Add Course** now preselects the eligible course type where you have the most remaining credits left (falling back to the largest gap in earned credits).
- Search registered courses in **Register for Courses** by instructor, slot, room, or course type.
- Fixed a stuck validation error and false credit preview on the **Add Course** form while course types load, popped course details after dropping/discarding/submitting, and made conflict replacement fall back when `/timetable` is unavailable.
- Fixed **Degree Progress** handling for cleared backlog retakes, Double Degree Core, Audit courses, opaque draft basket IDs, and **Courses & Grades** shortcuts (`⌘Y`, `⌘R`, `⌘O`) on the Degree Progress row.

### Timetable, dining, widgets and sign-in

- **My Timetable** now searches full (untruncated) course names, all instructors, and slots, keeps newly-starting courses visible across segment-pair boundaries, and stops snapping selection back on minute ticks.
- **Mess Menu** fixes Sunday Dinner ordering (`Chicken/Paneer Dum Biryani` over `Mirch Ka Salan`), filters Saturday placeholder rows (`Item 1`/`Item 2`), fixes dish capitalization and photos (including `Fried Idli`, `Masala Tea`, `Moong Dal Halwa`, `Raita`, `Fish Gravy`), shows full parenthetical dish descriptions, and moves the hall-switch shortcut from `⌘H` to `⌘⇧H`.
- **Deadlines** widget now transitions automatically to closing timers when cached upcoming windows open, and **Next Class** handles breaks and empty bus responses cleanly.
- Fixed sign-in and session bugs: expired sessions return to the inline OTP form without closing the command to Root Search, invalid OTP 401s show Disha's message, subdomain emails no longer loop on login, expired OTP resends recover automatically, and account switches isolate cached widgets, menu bar, and hostel sessions.
- Improved Windows compatibility for ICS calendar export and cross-process token-refresh file locks, plus fixed macOS Calendar export cold-load defaults and same-day ranges.

## [1.2.1 — Registration conflicts] - 2026-12-25

- If Disha rejects a course because of a timetable conflict, Dashboard shows the occupied slot and any overlapping courses it can identify.
- If a drop is pending, Dashboard warns you when submitting could drop the original course without adding its replacement. **Review Pending Changes** clears the search so you can see the full list.
- Fixed a bug that could stop a replacement when Disha returned a slot conflict without an error code.

## [1.2.0 — Degree Progress] - 2026-12-25

- Open **Courses & Grades → Degree Progress** to see earned credits, registered credits and what remains in each category.
- Preview how a course or a replacement changes your remaining credits before you submit registration.
- CS23 BTech targets load automatically. Other batches can enter their own targets and [propose shared requirements](https://github.com/anupchavan/raycast-iith-dashboard/issues/new?template=degree-requirements.yml).

The CS23 preset counts EE1202 as Basic Engineering pending departmental confirmation. Choose **Use Disha Values** to undo that adjustment. Degree Progress checks credit targets only.

## [1.1.5 — Main degree GPA] - 2026-12-25

- Courses & Grades now shows your main degree SGPA first and the average across all courses alongside it for mixed semesters.
- Academic Summary separates double major, minor, honors and additional course grades from your main degree CGPA. You can see the GPA and credits for each excluded course type in the summary and its copied text.

## [1.1.4 — Course replacement] - 2026-12-25

- Add Course now names the conflicting course even when its drop is already pending and Pulse still marks the slot as occupied.
- Replace Conflicting Course keeps the pending drop and asks for confirmation before queuing the new course. If the drop changes during review, Dashboard stops and asks you to refresh.

## [1.1.3 — Public source and release notes] - 2026-12-23

- Browse the [source code](https://github.com/anupchavan/raycast-iith-dashboard) and [release notes](https://github.com/anupchavan/raycast-iith-dashboard/blob/main/CHANGELOG.md) without signing in.
- Removed two unrelated catalog entries and omitted unverified document links from the bundled course descriptions.

## [1.1.2 — Courses during Pulse outages] - 2026-12-23

- After a successful course sync, Courses & Grades saves your course list. If Pulse cannot refresh it, Dashboard shows when the list was saved and still checks for new grades.
- If there is no saved list yet, Dashboard explains when Pulse Academics is unavailable. Registration continues to require live course data.

## [1.1.1 — Missing grades and faster refreshes] - 2026-12-23

- Fixed an issue where grades released after a semester ended could stay blank and leave credits out of SGPA and CGPA.
- Courses & Grades checks incomplete semesters each time you open it. Complete past semesters reuse saved grades for up to six hours to reduce requests to Pulse.
- Use **Refresh** to check every semester immediately, including recently corrected grades. Saved grades remain available if a grade request fails.

## [1.1.0 — Spring timetable and course registration] - 2026-12-23

### Course registration

- Search by course code or title to find courses even when they clash with your timetable. See which classes overlap and why a course may be unavailable.
- Choose **Replace Conflicting Course** to review the courses that would be removed. Confirm to update your draft, then use **Submit Pending Changes** to send it to Pulse. Unrelated changes stay in your draft.
- If your draft changes while you’re confirming it, Dashboard stops so you can review the latest changes before submitting.

### Timetable and widgets

- My Timetable, Next Class and calendar exports now follow the spring 2027 teaching segments, holidays and breaks.
- Apple Calendar exports preserve events you added yourself. The Deadlines widget shows the earliest deadlines first.

### Grades, dining and sign-in

- Academic Summary now distinguishes earned credits from credits used for GPA and counts completed courses in partially graded semesters.
- Mess Menu keeps the last saved menu if a refresh returns unreadable data. Mess Registration ignores seat counts from a different session.
- A delayed sign-in response can no longer replace a newer session.

## [Initial Version]

- **My Timetable**: daily and weekly classes in India Standard Time with live Now and Up Next indicators, segment filters, course details, and export to Apple Calendar or an .ics file
- **Next Class**: menu bar item with your current or next class and room, read only from the timetable cached by My Timetable
- **Courses & Grades**: courses and letter grades for every semester with SGPA, CGPA, and an Academic Summary
- **Register for Courses**: add and drop courses with timetable conflict checks, deadlines, history, and a confirmation before every change
- **Course Feedback**: rate courses and instructors so Disha releases your grades
- **Mess Registration**: choose your mess, dining hall and meal plan, and check seat counts
- Log in with a one-time password sent to your institute email, and choose 12-hour or 24-hour times
