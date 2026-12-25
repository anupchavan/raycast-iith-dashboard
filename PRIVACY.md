# Privacy notice for IIT Hyderabad Dashboard

Last updated 23 December 2026 · Version 1.1.3

Dashboard is an unofficial Raycast extension for IIT Hyderabad students. It connects directly to the services listed below. The extension has no developer-operated server, analytics SDK or advertising tracker. Publishing the source on GitHub does not publish your account data.

## What leaves your device

| Service | What Dashboard sends and why |
| --- | --- |
| Pulse (Disha) at `pulse.iith.ac.in` | Your institute email and the one-time code you enter to sign in. Dashboard uses session tokens, your roll number and relevant course or semester identifiers to retrieve academic records. It sends the registration changes and feedback you submit. |
| Hostel portal at `hostel.disha.iith.ac.in` | Dashboard exchanges your Pulse access token for a hostel session cookie to retrieve mess registration information and submit your meal choices. The cookie stays in memory. |
| IIT Hyderabad, Google Sheets and Lambda IITH Dashboard | Dashboard requests public timetables, faculty listings, menus and transport data from `iith.ac.in`, `docs.google.com` and `api.iith.dev`. These requests do not include your Pulse credentials. |

These services can see normal network information such as your IP address. Each service controls its own records and retention. Opening an external link in your browser can also send information to the destination. For example, a Google Scholar search includes the instructor’s name.

**Hostel & Mess Fees** checks access and reads charges from Pulse. Transaction History requests the account’s payment list and displays only hostel and mess entries. The command keeps these records in memory and does not write them to the extension cache. Opening a receipt passes the transaction ID in the Pulse page URL, which may appear in browser history. Payments and document uploads happen on Pulse.

## What stays on your device

- **Preferences** include your institute email, time format and display settings.
- **Sign-in** uses [Raycast’s encrypted LocalStorage](https://developers.raycast.com/api-reference/storage) for session tokens and profile details. Dashboard temporarily saves the email, challenge ID, destination and request time so you can reuse a pending sign-in request for five minutes. It does not save the code you type. It removes the challenge after successful sign-in.
- **Cached data** can include your name, roll number, email, courses, grades, timetable, deadlines, registration details and meal information. The cache is separate from encrypted session storage. Treat it as sensitive. Saved records can remain until refreshed, evicted or cleared. The six-hour refresh interval for complete past semesters is not a deletion deadline.
- **Widgets and the menu bar** can display saved information to anyone looking at your screen. Next Class reads the local timetable. Opening its menu can refresh public bus times, and Mess Menu can refresh its public schedule.

## Logout and deletion

Choose **Log Out** from a Dashboard command’s Actions menu. Dashboard removes the stored session, drops the in-memory hostel cookie and attempts to clear its caches. If Pulse is unreachable, remote revocation can fail even though you are signed out locally. Logging out does not delete your institute records.

Your configured email remains in Raycast preferences. Remove it there if you no longer want it saved. Delete exported calendar files from Downloads and remove events from your calendar separately. Your calendar provider may sync those events to other devices. Copies in clipboard history and backups have their own retention settings.

## Questions and bug reports

For general questions, [open a GitHub issue](https://github.com/anupchavan/raycast-iith-dashboard/issues). Issues are public. Use made-up examples and remove names, roll numbers, grades, login codes, tokens and cookies from screenshots or logs. Contact the institute directly about changes to your student records.
