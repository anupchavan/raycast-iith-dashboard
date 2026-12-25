import { Action, ActionPanel, Icon, Toast, open, showInFinder, showToast } from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import { mkdirSync, writeFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { academicCalendar } from "../lib/academic-calendar";
import { plural } from "../lib/format";
import { buildIcs } from "../lib/ics";
import { periodTitle } from "../lib/periods";
import { ClassMeeting } from "../lib/timetable";

/** Writes the semester to ~/Downloads as an .ics file, with no save dialog. */
async function exportIcs(period: string, meetings: ClassMeeting[], academicDates: boolean) {
  const calendar = academicCalendar(period);
  if (!calendar) {
    await showToast({
      style: Toast.Style.Failure,
      title: "No Academic Calendar Yet",
      message: `Disha doesn't have the segment dates and holidays for ${periodTitle(period)}, so it can't export it correctly.`,
    });
    return;
  }
  try {
    const { text, classCount, dateCount } = buildIcs(calendar, meetings, { academicDates });
    const folder = join(homedir(), "Downloads");
    mkdirSync(folder, { recursive: true });
    const name = `IITH ${periodTitle(period)}${academicDates ? "" : " Classes"}`.replace(/[^\w –-]+/g, "").trim();
    const file = join(folder, `${name}.ics`);
    writeFileSync(file, text, "utf8");
    const isMac = process.platform === "darwin";
    await showToast({
      style: Toast.Style.Success,
      title: "Saved Calendar to Downloads",
      message: [plural(classCount, "weekly class"), dateCount ? plural(dateCount, "date") : ""]
        .filter(Boolean)
        .join(", "),
      primaryAction: {
        title: "Open in Calendar",
        onAction: () => (isMac ? open(file, "com.apple.iCal") : open(file)),
      },
      secondaryAction: {
        title: isMac ? "Show in Finder" : "Show in File Explorer",
        onAction: () => showInFinder(file),
      },
    });
  } catch (error) {
    await showFailureToast(error, { title: "Unable to save calendar" });
  }
}

export function ExportIcsMenu(props: { period: string; meetings: ClassMeeting[] }) {
  const { period, meetings } = props;
  return (
    <ActionPanel.Submenu
      title="Export Calendar as ICS…"
      icon={Icon.Download}
      shortcut={{
        macOS: { modifiers: ["cmd", "shift"], key: "e" },
        Windows: { modifiers: ["ctrl", "shift"], key: "e" },
      }}
    >
      <Action
        title="Classes and Academic Dates"
        icon={Icon.Calendar}
        onAction={() => exportIcs(period, meetings, true)}
      />
      <Action title="Classes Only" icon={Icon.Clock} onAction={() => exportIcs(period, meetings, false)} />
    </ActionPanel.Submenu>
  );
}
