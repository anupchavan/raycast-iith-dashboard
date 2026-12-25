import { statusCircle } from "./lib/status-icon";
import {
  Clipboard,
  Icon,
  LaunchType,
  MenuBarExtra,
  environment,
  getPreferenceValues,
  launchCommand,
  open,
  openCommandPreferences,
  openExtensionPreferences,
  showHUD,
  updateCommandMetadata,
} from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { useEffect, useState } from "react";
import {
  IITH_DASHBOARD_URL,
  RouteSummary,
  cityBusRoutes,
  formatDepartureHint,
  isBusCacheStale,
  readBusSchedule,
  refreshBusSchedule,
  routeMenuTitle,
  visibleCampusRoutes,
} from "./lib/bus";
import { clock, formatDate, formatMinutes } from "./lib/format";
import { semesterLabel } from "./lib/periods";
import { isCurrentAccountCached } from "./lib/session";
import {
  ClassMeeting,
  DAYS,
  currentPair,
  filterMeetingsBySegment,
  isRunning,
  meetingsOnDay,
  nowInIndia,
  readWeek,
  teachingRange,
  upNext,
} from "./lib/timetable";

// Classes stay cache-only (zero Disha network/token work). Bus schedules render from Cache too,
// refreshing from public api.iith.dev only when the user opens the menu bar and the cache is >=24h old.

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;
}

function withinLookAhead(lookAhead: string, live: boolean, today: boolean, startsInMinutes: number): boolean {
  if (live) return true;
  if (lookAhead === "always") return true;
  if (lookAhead === "today") return today;
  const mins = Number(lookAhead);
  return Number.isFinite(mins) && startsInMinutes <= mins;
}

async function copyAndNotify(value: string, label: string) {
  await Clipboard.copy(value);
  await showHUD(`Copied ${label}: ${value}`);
}

async function openTimetable() {
  try {
    await launchCommand({ name: "timetable", type: LaunchType.UserInitiated });
  } catch {
    await showHUD("Unable to open My Timetable");
  }
}

export default function Command() {
  const { displayMode, showRoom, lookAhead, hideWhenIdle } = getPreferenceValues<Preferences.NextClass>();
  const initialBus = readBusSchedule();
  // Background 1m ticks must never hit the network; only refresh stale bus cache on user open.
  const [shouldFetchBus] = useState(
    () => environment.launchType === LaunchType.UserInitiated && isBusCacheStale(initialBus),
  );
  const busQuery = useCachedPromise(refreshBusSchedule, [], {
    execute: shouldFetchBus,
    onError: () => undefined,
  });
  const busSchedule = busQuery.data?.schedule ?? initialBus?.schedule;

  const week = isCurrentAccountCached() ? readWeek() : undefined;
  const now = nowInIndia();
  const campusBuses = busSchedule ? visibleCampusRoutes(busSchedule, now) : [];
  const cityBuses = busSchedule ? cityBusRoutes(busSchedule, now) : [];
  // The menu bar follows the segment pair teaching today, like My Timetable's default.
  const segment = (week && currentPair(week.period, now)?.value) ?? "all";
  const running = week ? isRunning(week.period, now.instant.getTime()) : false;
  const next = week ? upNext(week, now) : undefined;
  const filtered = week ? filterMeetingsBySegment(week.meetings, segment) : [];
  const todayClasses = week && running ? meetingsOnDay(week, now, 0) : [];
  const tomorrowClasses = week && running ? meetingsOnDay(week, now, 1) : [];

  const showInBar = !!next && withinLookAhead(lookAhead ?? "today", next.live, next.today, next.startsInMinutes);

  // Keep the Root Search subtitle updated from local cache too (zero network).
  const rootSubtitle = (() => {
    if (!next) return null;
    const c = next.meeting;
    const where = c.room ? ` · ${c.room}` : "";
    if (next.live) return `${c.name} until ${clock(c.end)}${where}`;
    if (next.today) return `${c.name} at ${clock(c.start)}${where}`;
    return `${c.name} on ${DAYS[c.day]} at ${clock(c.start)}${where}`;
  })();

  useEffect(() => {
    void updateCommandMetadata({ subtitle: rootSubtitle }).catch(() => undefined);
  }, [rootSubtitle]);

  if (hideWhenIdle && !showInBar) return null;

  let barTitle: string | undefined;
  if (showInBar && next && displayMode !== "icon") {
    const c = next.meeting;
    const label = displayMode === "name" ? truncate(c.name, 20) : c.code;
    const timing = next.live
      ? `${formatMinutes(next.endsInMinutes)} left`
      : next.startsInMinutes <= 90
        ? `in ${formatMinutes(next.startsInMinutes)}`
        : next.today
          ? clock(c.start)
          : `${DAYS[c.day].slice(0, 3)} ${clock(c.start)}`;
    const roomPart = showRoom && c.room ? ` · ${c.room}` : "";
    barTitle = `${label} · ${timing}${roomPart}`;
  }

  const tooltip = next
    ? `${next.live ? "Now" : "Next"}: ${next.meeting.name} (${clock(next.meeting.start)} – ${clock(next.meeting.end)})${next.meeting.room ? ` · ${next.meeting.room}` : ""}`
    : week
      ? `IIT Hyderabad · ${semesterLabel(week.period, week.semester)}`
      : "IIT Hyderabad · Next Class";

  const renderClassItem = (c: ClassMeeting, isToday: boolean) => {
    const live = isToday && c.start <= now.time && now.time < c.end;
    const over = isToday && c.end <= now.time;
    const icon = statusCircle(live ? "now" : over ? "ended" : "scheduled");
    const where = c.room ? ` · ${c.room}` : "";
    return (
      <MenuBarExtra.Item
        key={`${c.day}-${c.start}-${c.code}`}
        icon={icon}
        title={`${clock(c.start)}  ${truncate(c.name, 34)}${where}`}
        subtitle={live ? "Now" : undefined}
        onAction={() => (c.room ? copyAndNotify(c.room, "room") : copyAndNotify(c.code, "course code"))}
        alternate={
          c.room ? (
            <MenuBarExtra.Item
              icon={Icon.Clipboard}
              title={`Copy Course Code (${c.code})`}
              onAction={() => copyAndNotify(c.code, "course code")}
            />
          ) : undefined
        }
      />
    );
  };

  const renderBusSubmenu = (summary: RouteSummary) => (
    <MenuBarExtra.Submenu key={summary.route.id} title={routeMenuTitle(summary)}>
      {summary.upcoming.map((dep) => (
        <MenuBarExtra.Item
          key={`${summary.route.id}-${dep.tomorrow ? "t" : "d"}-${dep.time}`}
          title={dep.tomorrow && dep.inMinutes > 180 ? `Tomorrow ${clock(dep.time)}` : clock(dep.time)}
          subtitle={dep.inMinutes === 0 ? "Now" : `in ${formatMinutes(dep.inMinutes)}`}
          onAction={() => copyAndNotify(`${summary.route.name} at ${clock(dep.time)}`, "bus time")}
        />
      ))}
    </MenuBarExtra.Submenu>
  );

  return (
    <MenuBarExtra icon={Icon.Compass} title={barTitle} tooltip={tooltip} isLoading={busQuery.isLoading}>
      {!week ? (
        <MenuBarExtra.Section title="No Cached Timetable">
          <MenuBarExtra.Item title="Open My Timetable once to cache your classes" />
        </MenuBarExtra.Section>
      ) : !running ? (
        <MenuBarExtra.Section title={semesterLabel(week.period, week.semester)}>
          <MenuBarExtra.Item
            title={(() => {
              const range = teachingRange(week.period);
              if (!range) return "No classes scheduled";
              const ts = now.instant.getTime();
              if (ts < range.start.getTime()) return `Starts ${formatDate(range.start.toISOString())}`;
              if (ts > range.end.getTime()) return `Ended ${formatDate(range.end.toISOString())}`;
              return "No classes scheduled";
            })()}
          />
          {filtered.length > 0 && (
            <MenuBarExtra.Submenu title="Preview Weekly Classes" icon={Icon.Calendar}>
              {DAYS.map((dayName, idx) => {
                const dayList = filtered.filter((c) => c.day === idx);
                if (!dayList.length) return null;
                return (
                  <MenuBarExtra.Section key={dayName} title={dayName}>
                    {dayList.map((c) => renderClassItem(c, false))}
                  </MenuBarExtra.Section>
                );
              })}
            </MenuBarExtra.Submenu>
          )}
        </MenuBarExtra.Section>
      ) : (
        <>
          {next && (
            <MenuBarExtra.Section title={next.live ? "Happening Now" : "Up Next"}>
              <MenuBarExtra.Item
                icon={statusCircle(next.live ? "now" : "next")}
                title={`${next.meeting.name} (${next.meeting.code})`}
                subtitle={
                  next.live
                    ? `Until ${clock(next.meeting.end)}`
                    : next.today
                      ? `In ${formatMinutes(next.startsInMinutes)}`
                      : `${DAYS[next.meeting.day]} ${clock(next.meeting.start)}`
                }
                onAction={() =>
                  next.meeting.room
                    ? copyAndNotify(next.meeting.room, "room")
                    : copyAndNotify(next.meeting.code, "course code")
                }
              />
              {next.meeting.room && (
                <MenuBarExtra.Item
                  icon={Icon.Pin}
                  title={`Copy Room (${next.meeting.room})`}
                  onAction={() => copyAndNotify(next.meeting.room!, "room")}
                />
              )}
            </MenuBarExtra.Section>
          )}

          {todayClasses.length > 0 && (
            <MenuBarExtra.Section title={`Today · ${DAYS[now.day]}`}>
              {todayClasses.map((c) => renderClassItem(c, true))}
            </MenuBarExtra.Section>
          )}

          {tomorrowClasses.length > 0 && (
            <MenuBarExtra.Section>
              <MenuBarExtra.Submenu title={`Tomorrow (${tomorrowClasses.length})`} icon={Icon.Calendar}>
                {tomorrowClasses.map((c) => renderClassItem(c, false))}
              </MenuBarExtra.Submenu>
            </MenuBarExtra.Section>
          )}

          {!next && !todayClasses.length && !tomorrowClasses.length && (
            <MenuBarExtra.Section title={semesterLabel(week.period, week.semester)}>
              <MenuBarExtra.Item
                title={(() => {
                  const range = teachingRange(week.period);
                  const ts = now.instant.getTime();
                  if (range && ts < range.start.getTime()) return `Starts ${formatDate(range.start.toISOString())}`;
                  if (range && ts > range.end.getTime()) return `Ended ${formatDate(range.end.toISOString())}`;
                  return "No upcoming classes";
                })()}
              />
              {filtered.length > 0 && (
                <MenuBarExtra.Submenu title="Preview Weekly Classes" icon={Icon.Calendar}>
                  {DAYS.map((dayName, idx) => {
                    const dayList = filtered.filter((c) => c.day === idx);
                    if (!dayList.length) return null;
                    return (
                      <MenuBarExtra.Section key={dayName} title={dayName}>
                        {dayList.map((c) => renderClassItem(c, false))}
                      </MenuBarExtra.Section>
                    );
                  })}
                </MenuBarExtra.Submenu>
              )}
            </MenuBarExtra.Section>
          )}
        </>
      )}

      {(campusBuses.length > 0 || cityBuses.length > 0 || busQuery.isLoading || busQuery.error) && (
        <MenuBarExtra.Section title="Next Bus">
          {!busSchedule && busQuery.isLoading ? <MenuBarExtra.Item title="Loading bus schedule…" /> : null}
          {!busSchedule && !busQuery.isLoading && busQuery.error ? (
            <MenuBarExtra.Item
              title="Unable to Load Bus Schedule"
              subtitle="Retry"
              icon={Icon.ArrowClockwise}
              onAction={busQuery.revalidate}
              alternate={
                <MenuBarExtra.Item
                  title="Open IITH Dashboard"
                  icon={Icon.Globe}
                  onAction={() => open(IITH_DASHBOARD_URL)}
                />
              }
            />
          ) : null}
          {campusBuses.map(renderBusSubmenu)}
          {cityBuses.length > 0 && (
            <MenuBarExtra.Submenu title="City Buses">
              {cityBuses.map((s) =>
                s.upcoming.length === 1 ? (
                  <MenuBarExtra.Item
                    key={s.route.id}
                    title={s.route.name}
                    subtitle={formatDepartureHint(s.next)}
                    onAction={() => copyAndNotify(`${s.route.name} at ${clock(s.next.time)}`, "bus time")}
                  />
                ) : (
                  renderBusSubmenu(s)
                ),
              )}
            </MenuBarExtra.Submenu>
          )}
        </MenuBarExtra.Section>
      )}

      <MenuBarExtra.Section>
        <MenuBarExtra.Item title="Open My Timetable" icon={Icon.Calendar} onAction={openTimetable} />
        <MenuBarExtra.Item
          title="Configure Command"
          icon={Icon.Gear}
          onAction={openCommandPreferences}
          alternate={
            <MenuBarExtra.Item title="Configure Extension" icon={Icon.Gear} onAction={openExtensionPreferences} />
          }
        />
      </MenuBarExtra.Section>
    </MenuBarExtra>
  );
}
