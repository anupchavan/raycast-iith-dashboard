import { Action, ActionPanel, Icon, Keyboard, LaunchType, Widget, launchCommand } from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import { useEffect, useState } from "react";
import { clock, formatDate } from "../lib/format";
import { periodRange, semesterLabel } from "../lib/periods";
import { statusCircle } from "../lib/status-icon";
import {
  DAYS,
  SHORT_DAYS,
  isRunning,
  msUntilNextBoundary,
  nowInIndia,
  readWeek,
  upcomingClasses,
} from "../lib/timetable";

// Cache-only widget: reads ONLY the timetable cached by My Timetable.
// Zero network requests, zero LocalStorage reads, no background interval.

async function openTimetable(): Promise<void> {
  try {
    await launchCommand({ name: "timetable", type: LaunchType.UserInitiated });
  } catch (error) {
    await showFailureToast(error, { title: "Unable to open My Timetable" });
  }
}

export default function NextClassWidget() {
  const [tick, setTick] = useState(0);
  const week = readWeek();
  const now = nowInIndia();
  const running = week ? isRunning(week.period, now.instant.getTime()) : false;
  const items = week ? upcomingClasses(week, now) : [];
  const lead = items[0];
  const delay = msUntilNextBoundary(week, now);

  useEffect(() => {
    const timer = setTimeout(() => setTick((n) => n + 1), delay);
    return () => clearTimeout(timer);
  }, [tick, delay]);

  const emptyState = (() => {
    if (!week) {
      return {
        title: "No classes loaded",
        subtitle: "Open My Timetable to load them",
      };
    }
    if (!running) {
      const range = periodRange(week.period);
      const ts = now.instant.getTime();
      const subtitle =
        range && ts < range.start.getTime()
          ? `Starts ${formatDate(range.start.toISOString())}`
          : range && ts > range.end.getTime()
            ? `Ended ${formatDate(range.end.toISOString())}`
            : "No classes scheduled.";
      return { title: semesterLabel(week.period, week.semester), subtitle };
    }
    return {
      title: "No upcoming classes",
      subtitle: semesterLabel(week.period, week.semester),
    };
  })();

  return (
    <Widget.List
      layout="rows"
      isLoading={false}
      actions={
        <ActionPanel>
          <Action title="Open My Timetable" icon={Icon.Calendar} onAction={openTimetable} />
          {lead?.meeting.room ? <Action.CopyToClipboard title="Copy Next Room" content={lead.meeting.room} /> : null}
          {lead ? (
            <Action.CopyToClipboard
              title="Copy Next Course Code"
              content={lead.meeting.code}
              shortcut={Keyboard.Shortcut.Common.Copy}
            />
          ) : null}
        </ActionPanel>
      }
    >
      <Widget.EmptyState title={emptyState.title} subtitle={emptyState.subtitle} />
      {items.map((item, idx) => {
        const c = item.meeting;
        const status = item.live ? "now" : idx === 0 ? "next" : "scheduled";
        const statusTooltip = item.live ? "Happening now" : idx === 0 ? "Up next" : item.today ? "Today" : DAYS[c.day];
        const timeText = item.live
          ? `Until ${clock(c.end)}`
          : item.today
            ? clock(c.start)
            : `${SHORT_DAYS[c.day]} ${clock(c.start)}`;
        const fullTooltip = [item.today ? "Today" : DAYS[c.day], `${clock(c.start)} – ${clock(c.end)}`, c.room]
          .filter(Boolean)
          .join(" · ");

        return (
          <Widget.List.Item
            key={item.id}
            id={item.id}
            icon={{ value: statusCircle(status), tooltip: statusTooltip }}
            title={c.name}
            subtitle={c.room ?? c.code}
            accessories={[{ text: timeText, tooltip: fullTooltip }]}
            actions={
              <ActionPanel>
                {c.room ? (
                  <Action.CopyToClipboard title="Copy Room" content={c.room} />
                ) : (
                  <Action.CopyToClipboard title="Copy Course Code" content={c.code} />
                )}
                <Action title="Open My Timetable" icon={Icon.Calendar} onAction={openTimetable} />
                {c.room ? (
                  <Action.CopyToClipboard
                    title="Copy Course Code"
                    content={c.code}
                    shortcut={Keyboard.Shortcut.Common.Copy}
                  />
                ) : null}
              </ActionPanel>
            }
          />
        );
      })}
    </Widget.List>
  );
}
