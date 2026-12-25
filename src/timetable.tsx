import { icons } from "./lib/icons";
import { typeCircle, typeTag } from "./lib/status-icon";
import { courseType } from "./lib/course-type";
import { Action, ActionPanel, Icon, LaunchType, List, launchCommand, open } from "@raycast/api";
import { useEffect, useState } from "react";
import { Authenticated, useProfile } from "./components/Authenticated";
import { CalendarForm } from "./components/CalendarForm";
import { canUseCalendar } from "./lib/calendar";
import { ExportIcsMenu } from "./components/ExportIcsMenu";
import { CommonActions, CopyCourseActions, CopyCourseCodeAction } from "./components/common";
import { CourseDetailScreen } from "./components/CourseDetail";
import { web } from "./lib/api";
import { errorMessage } from "./lib/errors";
import {
  IST,
  clock,
  courseCategory,
  courseInstructors,
  courseName,
  fitText,
  formatMinutes,
  plural,
  roomName,
  segmentsText,
  slotName,
} from "./lib/format";
import { useDisha } from "./lib/hooks";
import { periodTitle, semesterNumber, sortPeriods, timetablePeriod } from "./lib/periods";
import { api, getProfile } from "./lib/session";
import {
  ClassMeeting,
  DAYS,
  SEGMENT_PAIRS,
  classes,
  currentPair,
  hasPartialSpans,
  inPair,
  isRunning,
  istDayOffset,
  meetingsOnDay,
  toMinutes,
  nowInIndia,
  saveWeek,
  segmentPair,
} from "./lib/timetable";
import { MyCourse } from "./lib/types";

const ALL = "all";

/** Opens Raycast's built-in My Schedule, which shows exported classes once enabled in Calendar. */
async function openMySchedule() {
  try {
    await launchCommand({
      ownerOrAuthorName: "raycast",
      extensionName: "calendar",
      name: "my-schedule",
      type: LaunchType.UserInitiated,
    });
  } catch {
    await open("raycast://extensions/raycast/calendar/my-schedule");
  }
}

export default function Command() {
  return (
    <Authenticated>
      <Timetable />
    </Authenticated>
  );
}

/** "34" -> "Segments 3–4", "33" -> "Segment 3": the same word the segment filter uses. */
function fullSegments(code: string | null | undefined): string {
  const text = segmentsText(code) ?? "";
  return `${text.includes("–") ? "Segments" : "Segment"} ${text}`;
}

type DaySection = { key: string; title: string; subtitle?: string; isToday: boolean; list: ClassMeeting[] };

/**
 * A running semester starts at Today and walks the next seven days with IST dates, stopping
 * cleanly at the semester end date. Non-running semesters show a Monday–Sunday week with the
 * semester name on the first section header.
 */
function buildSections(
  all: ClassMeeting[],
  running: boolean,
  period: string,
  now: ReturnType<typeof nowInIndia>,
  everything: ClassMeeting[] = all,
): DaySection[] {
  const order = running ? Array.from({ length: 7 }, (_, i) => (now.day + i) % 7) : [0, 1, 2, 3, 4, 5, 6];
  const out = order
    .map((day, i) => {
      const date = istDayOffset(now, i);
      // Use the full segment set on dated days so crossing a segment-pair boundary still shows newly-starting courses.
      const list = running ? meetingsOnDay({ period, meetings: everything }, now, i) : all.filter((c) => c.day === day);
      const dateLabel = date.toLocaleDateString("en-US", { timeZone: IST, month: "short", day: "numeric" });
      return {
        key: DAYS[day],
        title: running && i === 0 ? "Today" : running && i === 1 ? "Tomorrow" : DAYS[day],
        subtitle: running ? `${dateLabel} · ${plural(list.length, "class")}` : undefined,
        isToday: running && i === 0,
        list,
      };
    })
    .filter((s) => s.list.length > 0);

  // A break or a semester with no teaching days left can still be browsed as a weekly preview.
  if (running && !out.length && all.length) return buildSections(all, false, period, now, everything);
  if (!running && out.length > 0 && period) {
    out[0] = { ...out[0], subtitle: periodTitle(period) };
  }
  return out;
}

function Timetable() {
  const { roll } = useProfile();
  const [picked, setPicked] = useState<string>();
  // Each semester opens on the segment pair teaching now; a choice holds only while the command is open.
  const [pickedSegment, setPickedSegment] = useState<Record<string, string>>({});

  const courses = useDisha((r: string) => api(r).myCourses(), [roll], { failureTitle: "Unable to load courses" });
  const periods = sortPeriods((courses.data ?? []).map((c) => c.period_name));
  const usual = timetablePeriod(periods) ?? "";
  const period = picked ?? usual;

  const table = useDisha((r: string, p: string) => api(r).timetable(p), [roll, period], {
    execute: !!period,
    failureTitle: "Unable to load timetable",
  });

  const periodCourses = (courses.data ?? []).filter((c) => c.period_name === period);
  const items = table.data?.period_name === period ? table.data.items : [];
  const partialSpans = hasPartialSpans(items);
  const segments = partialSpans ? [1, 2, 3, 4, 5, 6] : [];
  const segment = pickedSegment[period] ?? (partialSpans ? (currentPair(period)?.value ?? ALL) : ALL);
  const setSegment = (value: string) => setPickedSegment((p) => ({ ...p, [period]: value }));
  const active = partialSpans ? segmentPair(segment) : undefined;
  const shown = active ? items.filter((it) => inPair(it.segment_code, active)) : items;
  const all = classes(shown, courses.data ?? [], period);
  // Keep every segment's classes for Calendar export and the cache-only Next Class menu bar.
  const everything = active ? classes(items, courses.data ?? [], period) : all;
  const unscheduled = shown.filter((it) => !all.some((c) => c.code === it.course_code));

  // Redraw once a minute while open so "Now" and countdowns stay live without any network request.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(timer);
  }, []);

  const now = nowInIndia();
  // Other segment pairs and All Segments are weekly previews, not dated occurrences.
  const current = currentPair(period, now);
  const running = isRunning(period, now.instant.getTime()) && (!partialSpans || segment === (current?.value ?? ALL));

  // Save the full weekly timetable to local Cache so Next Class (menu bar) reads it offline.
  const semester = semesterNumber(roll, periods, period);
  const weekSnapshot = JSON.stringify({ period, meetings: everything, semester });
  useEffect(() => {
    if (table.data?.period_name === usual && period === usual && getProfile()?.roll === roll) {
      saveWeek({ period, meetings: everything, semester });
      // Refresh Next Class menu bar from cache if active; ignore if disabled or never activated.
      void launchCommand({ name: "next-class", type: LaunchType.Background }).catch(() => undefined);
    }
  }, [weekSnapshot, period, usual, table.data?.period_name, roll]);

  const refreshAll = () => {
    courses.revalidate();
    if (period) table.revalidate();
  };

  const findCourse = (code: string, offeringId?: string): MyCourse | undefined =>
    (offeringId ? periodCourses.find((c) => c.offering_id === offeringId) : undefined) ??
    periodCourses.find((c) => c.course_code === code);

  const courseTimes = (code: string): string[] =>
    everything.filter((m) => m.code === code).map((m) => `${DAYS[m.day]} ${clock(m.start)} – ${clock(m.end)}`);

  const semesterMenu =
    periods.length > 1 ? (
      <ActionPanel.Submenu title="Change Semester…" icon={Icon.Switch}>
        {periods.map((p) => (
          <Action
            key={p}
            title={periodTitle(p)}
            icon={p === period ? Icon.Checkmark : Icon.Calendar}
            onAction={() => setPicked(p)}
          />
        ))}
      </ActionPanel.Submenu>
    ) : null;

  const scheduleActions = (
    <ActionPanel.Section title="Schedule">
      {canUseCalendar && everything.length > 0 && (
        <Action.Push
          title="Add Classes to Calendar"
          icon={Icon.Calendar}
          target={<CalendarForm period={period} meetings={everything} segments={segments} />}
        />
      )}
      {everything.length > 0 && <ExportIcsMenu period={period} meetings={everything} />}
      <Action title="Open My Schedule" icon={Icon.Calendar} onAction={openMySchedule} />
      {semesterMenu}
    </ActionPanel.Section>
  );

  const loadError = courses.error ?? table.error;
  const hasLoadedPeriod = (period === "" && courses.data !== undefined) || table.data?.period_name === period;
  const daySections = buildSections(all, running, period, now, everything);
  const next = daySections.find((s) => s.isToday)?.list.find((c) => c.start > now.time);
  const totalRendered = daySections.length + unscheduled.length;
  // Open on the class happening now or the next one, without snapping back once the user navigates.
  const meetingKey = (c: { code: string; day: number | string; start: number | string }) =>
    `${c.code}-${c.day}-${c.start}`;
  const focus = daySections.flatMap((s) => s.list.filter((c) => !s.isToday || c.end > now.time)).at(0);
  const focusKey = focus ? meetingKey(focus) : undefined;
  const [userMoved, setUserMoved] = useState(false);
  useEffect(() => {
    setUserMoved(false);
  }, [period, segment]);

  return (
    <List
      isLoading={courses.isLoading || table.isLoading}
      searchBarPlaceholder="Search classes, codes, rooms, or instructors"
      selectedItemId={!userMoved ? focusKey : undefined}
      onSelectionChange={(id) => {
        if (id && id !== focusKey) setUserMoved(true);
      }}
      filtering={{ keepSectionOrder: true }}
      actions={
        <ActionPanel>
          <Action.OpenInBrowser url={web.timetable} />
          {scheduleActions}
          <CommonActions onRefresh={refreshAll} />
        </ActionPanel>
      }
      searchBarAccessory={
        partialSpans ? (
          <List.Dropdown tooltip="Filter by Segment" value={segment} onChange={setSegment}>
            <List.Dropdown.Section>
              {SEGMENT_PAIRS.map((p) => (
                <List.Dropdown.Item key={p.value} title={p.title} value={p.value} />
              ))}
            </List.Dropdown.Section>
            <List.Dropdown.Section>
              <List.Dropdown.Item title="All Segments" value={ALL} />
            </List.Dropdown.Section>
          </List.Dropdown>
        ) : undefined
      }
    >
      {!courses.isLoading && !table.isLoading && totalRendered === 0 && loadError && !hasLoadedPeriod && (
        <List.EmptyView
          icon={Icon.ExclamationMark}
          title="Unable to Load Timetable"
          description={errorMessage(loadError)}
          actions={
            <ActionPanel>
              <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={refreshAll} />
              <Action.OpenInBrowser url={web.timetable} />
              <CommonActions />
            </ActionPanel>
          }
        />
      )}
      {hasLoadedPeriod && totalRendered === 0 && (
        <List.EmptyView
          icon={Icon.Calendar}
          title="No Classes"
          description={
            active
              ? `No classes run in ${active.title.toLowerCase()} of ${periodTitle(period)}.`
              : period
                ? `Disha has no timetable for ${periodTitle(period)}.`
                : "Disha has no registered courses yet."
          }
          actions={
            <ActionPanel>
              {active && <Action title="Show All Segments" icon={Icon.Tray} onAction={() => setSegment(ALL)} />}
              <Action.OpenInBrowser url={web.timetable} />
              {scheduleActions}
              <CommonActions onRefresh={refreshAll} />
            </ActionPanel>
          }
        />
      )}
      {daySections.map((s) => (
        <List.Section key={s.key} title={s.title} subtitle={s.subtitle}>
          {s.list.map((c) => {
            const live = s.isToday && c.start <= now.time && now.time < c.end;
            const over = s.isToday && c.end <= now.time;
            const isNext = c === next && s.isToday;
            const matched = findCourse(c.code, c.offeringId);
            const instructors = courseInstructors(matched);
            const instructor = instructors.join(", ") || undefined;
            const slot = slotName(matched?.slot);

            const kind = matched ? courseType(courseCategory(matched)) : undefined;
            const family = kind?.family;
            const statusIcon: List.Item.Props["icon"] = {
              value: typeCircle(family, over),
              tooltip: [family, live ? "Happening now" : over ? "Ended" : isNext ? "Up next" : undefined]
                .filter(Boolean)
                .join(" · "),
            };

            return (
              <List.Item
                key={meetingKey(c)}
                id={meetingKey(c)}
                icon={statusIcon}
                title={{ value: fitText(c.name, 30), tooltip: c.name }}
                subtitle={`${clock(c.start)} – ${clock(c.end)}`}
                keywords={[
                  c.code,
                  c.name,
                  ...(c.room ? [c.room] : []),
                  ...instructors,
                  ...(slot ? [slot] : []),
                  s.key,
                  ...(s.title !== s.key ? [s.title] : []),
                ]}
                accessories={[
                  isNext
                    ? {
                        text: `in ${formatMinutes(toMinutes(c.start) - now.minutes)}`,
                        tooltip: `Starts at ${clock(c.start)}`,
                      }
                    : over
                      ? { text: "Ended", tooltip: `Ended at ${clock(c.end)}` }
                      : { text: "" },
                  typeTag(kind?.label),
                  partialSpans ? { text: fullSegments(c.segments) } : { text: "" },
                  { icon: icons.room, text: c.room || "–", tooltip: c.room ? `Room: ${c.room}` : "No Room Listed" },
                ]}
                actions={
                  <ActionPanel title={`${c.code} · ${c.name}`}>
                    <Action.Push
                      title="Show Course Details"
                      icon={Icon.Sidebar}
                      target={
                        <CourseDetailScreen
                          course={matched}
                          fallbackCode={c.code}
                          fallbackName={c.name}
                          fallbackRoom={c.room}
                          fallbackTimes={courseTimes(c.code)}
                          portalUrl={web.timetable}
                        />
                      }
                    />
                    {c.room ? (
                      <Action.CopyToClipboard title="Copy Room" content={c.room} />
                    ) : (
                      <CopyCourseCodeAction code={c.code} />
                    )}
                    <CopyCourseActions
                      code={c.code}
                      name={c.name}
                      room={c.room}
                      instructor={instructor}
                      omitCode={!c.room}
                      omitRoom={!!c.room}
                    />
                    {scheduleActions}
                    <CommonActions url={web.timetable} onRefresh={refreshAll} />
                  </ActionPanel>
                }
              />
            );
          })}
        </List.Section>
      ))}
      {unscheduled.length > 0 && (
        <List.Section
          title="No Fixed Time"
          subtitle={unscheduled.length === 1 ? "1 class" : `${unscheduled.length} classes`}
        >
          {unscheduled.map((it) => {
            const matched = findCourse(it.course_code, it.offering_id);
            const title = courseName(it.course_name);
            const instructors = courseInstructors(matched);
            const instructor = instructors.join(", ") || undefined;
            const room = roomName(it.venue ?? it.location);
            const kind = matched ? courseType(courseCategory(matched)) : undefined;
            return (
              <List.Item
                key={it.offering_id ?? it.course_code}
                icon={
                  kind?.family
                    ? { value: typeCircle(kind.family, false), tooltip: kind.family }
                    : typeCircle(undefined, false)
                }
                title={title}
                subtitle={it.course_code}
                keywords={[it.course_code, ...(room ? [room] : []), ...instructors]}
                accessories={[
                  typeTag(kind?.label),
                  partialSpans ? { text: fullSegments(it.segment_code) } : { text: "" },
                  { icon: icons.room, text: room || "–", tooltip: room ? `Room: ${room}` : "No Room Listed" },
                ]}
                actions={
                  <ActionPanel title={`${it.course_code} · ${title}`}>
                    <Action.Push
                      title="Show Course Details"
                      icon={Icon.Sidebar}
                      target={
                        <CourseDetailScreen
                          course={matched}
                          fallbackCode={it.course_code}
                          fallbackName={title}
                          fallbackRoom={room}
                          portalUrl={web.timetable}
                        />
                      }
                    />
                    <CopyCourseCodeAction code={it.course_code} />
                    <CopyCourseActions
                      code={it.course_code}
                      name={title}
                      room={room}
                      instructor={instructor}
                      omitCode
                    />
                    {scheduleActions}
                    <CommonActions url={web.timetable} onRefresh={refreshAll} />
                  </ActionPanel>
                }
              />
            );
          })}
        </List.Section>
      )}
    </List>
  );
}
