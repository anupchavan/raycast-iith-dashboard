import { DegreeAction } from "./components/DegreeProgress";
import {
  Action,
  ActionPanel,
  Alert,
  Color,
  Icon,
  Keyboard,
  List,
  Toast,
  confirmAlert,
  showToast,
  useNavigation,
} from "@raycast/api";
import { ComponentProps, useEffect, useMemo, useRef, useState } from "react";
import { useCachedState } from "@raycast/utils";
import { Authenticated, useProfile } from "./components/Authenticated";
import { AddCourse } from "./components/AddCourse";
import { CommonActions, CopyCourseActions, CopyCourseCodeAction } from "./components/common";
import { CourseDetail, CourseDetailScreen } from "./components/CourseDetail";
import { courseType, shortType } from "./lib/course-type";
import { AuthError, web } from "./lib/api";
import { errorMessage, showError } from "./lib/errors";
import {
  courseCategory,
  courseInstructors,
  courseName,
  creditsShort,
  classTime,
  creditsText,
  dateAccessory,
  formatDateTime,
  plural,
  roomName,
  segmentsText,
  slotName,
} from "./lib/format";
import { useDisha } from "./lib/hooks";
import { periodKey, periodTitle } from "./lib/periods";
import { icons } from "./lib/icons";
import { cachedBaskets, loadOfferings } from "./lib/offerings";
import { sameItems } from "./lib/replace-course";
import { api, getProfile } from "./lib/session";
import { ClassMeeting, classes, meetingsFromCourses } from "./lib/timetable";
import {
  CurrentPeriod,
  DraftItem,
  MyCourse,
  Offering,
  OpenPeriod,
  QueueResult,
  SegmentWindow,
  SubmitResult,
} from "./lib/types";
import { activeWindowSummary, deadlines, groupSegmentWindows } from "./lib/windows";
import { CachedRegistrationPeriod, saveRegistrationDeadlines } from "./lib/deadlines-cache";

const { Metadata } = List.Item.Detail;

export default function Command() {
  return (
    <Authenticated>
      <Registration />
    </Authenticated>
  );
}

const isDrop = (x: DraftItem) => (x.action ?? "add").toLowerCase().includes("drop");

/**
 * Pick the period to register for, the way the Disha website does: the periods open for registration
 * (`/periods`, which includes pre-registration for next semester) come first, the remembered choice if it
 * is still open, else the first one. Only when nothing is open does it fall back to the running semester.
 */
async function load(roll: string, chosen: string) {
  const d = api(roll);
  // Keep each failure: a signed-out error must reach errors.ts so the login screen comes back, and a
  // failed /periods must not silently hide pre-registration behind the running semester.
  let openError: unknown;
  let currentError: unknown;
  const [open, current] = await Promise.all([
    d.openPeriods().catch((e) => {
      if (e instanceof AuthError) throw e;
      openError = e;
      return [] as OpenPeriod[];
    }),
    d.currentPeriod().catch((e) => {
      if (e instanceof AuthError) throw e;
      currentError = e;
      return undefined;
    }),
  ]);
  const openNames = [...new Set(open.map((o) => o.period_name?.trim()).filter((n): n is string => !!n))];
  const currentName = current?.period_name?.trim();
  const name = (openNames.includes(chosen) ? chosen : openNames[0]) ?? currentName;
  if (!name) {
    if (openError) throw openError;
    if (currentError) throw currentError;
    throw new Error("No registration period is open in Disha.");
  }
  const entry = open.find((o) => o.period_name?.trim() === name);
  const windows =
    currentName === name && current?.segment_windows?.length ? current.segment_windows : (entry?.segment_windows ?? []);
  const period: CurrentPeriod = {
    ...(currentName === name ? current : {}),
    period_name: name,
    segment_windows: windows,
  };

  const cachedPeriods: CachedRegistrationPeriod[] = [{ period: name, windows, listedOpen: !!entry }];
  const seenPeriods = new Set([name]);
  for (const o of open) {
    const other = o.period_name?.trim();
    if (other && !seenPeriods.has(other)) {
      seenPeriods.add(other);
      cachedPeriods.push({ period: other, windows: o.segment_windows ?? [], listedOpen: true });
    }
  }
  if (getProfile()?.roll === roll) saveRegistrationDeadlines(cachedPeriods);

  const [courses, draft, tt] = await Promise.all([
    d.myCourses(),
    d.draft(name),
    d.timetable(name).catch(() => undefined),
  ]);
  const registered = courses
    .filter((c) => c.period_name?.trim() === name)
    .sort((a, b) => a.course_code.localeCompare(b.course_code));
  const meetings: ClassMeeting[] = tt?.items?.length
    ? classes(tt.items, courses, name)
    : meetingsFromCourses(registered);
  return {
    period,
    /** Disha lists this period as open even if it sent no per-segment windows. */
    listedOpen: !!entry,
    /** Set when /periods failed and the period shown may not be the one open for registration. */
    openPeriodsError: openError ? errorMessage(openError) : undefined,
    openNames,
    registered,
    pending: draft.pending ?? [],
    meetings,
    /** Course code to name, for every course you have taken or queued, so history can show names. */
    courseNames: Object.fromEntries([
      ...courses.map((c) => [c.course_code, courseName(c.course_name)]),
      ...(draft.pending ?? [])
        .filter((x) => x.course_code && x.course_name)
        .map((x) => [x.course_code, courseName(x.course_name)]),
    ]) as Record<string, string>,
    /** Course code to the semester it was taken in, for every course from an earlier semester. */
    takenBefore: Object.fromEntries(
      courses
        .filter((c) => {
          const p = c.period_name?.trim();
          return p && p !== name && periodKey(p) < periodKey(name);
        })
        .map((c) => [c.course_code, c.period_name.trim()]),
    ) as Record<string, string>,
  };
}

function Registration() {
  const { roll } = useProfile();
  const [chosen, setChosen] = useCachedState("registration-period", "");
  const [searchText, setSearchText] = useState("");
  const { data, error, isLoading, revalidate, mutate } = useDisha(load, [roll, chosen], {
    failureTitle: "Unable to load registration",
  });

  const p = data?.period;
  const period = p?.period_name ?? "";
  const registered = data?.registered ?? [];
  const pending = data?.pending ?? [];
  const submitTitle = pending.length === 1 ? "Submit Pending Change" : `Submit ${pending.length} Pending Changes`;
  // A dropped course is already registered, so its type comes from the course list, as in the Timetable.
  const registeredFor = (x: DraftItem) =>
    registered.find(
      (c) => (x.offering_id && c.offering_id === x.offering_id) || (x.course_code && c.course_code === x.course_code),
    );
  const typeOf = (x: DraftItem) =>
    isDrop(x) ? courseType(courseCategory(registeredFor(x))).label : basketLabel(x.basket_id);
  const basketLabel = (id?: string) => {
    const label = id ? cachedBaskets(roll, period)?.find((b) => b.id === id)?.label : undefined;
    return label && shortType(label);
  };
  const windows = p?.segment_windows ?? [];
  // A queued course's slot and segments come from the catalog, the same facts its course detail shows.
  const { data: offerings } = useDisha(loadOfferings, [roll, period], {
    execute: !!period && pending.length > 0,
    failureTitle: "Unable to load course details",
  });
  const offeringOf = (id?: string) => (id ? offerings?.find((o) => o.offering_id === id) : undefined);

  const credits = registered.reduce((n, c) => n + (c.credits || 0), 0);
  // A period Disha lists as open but without segment windows is treated as open; Disha validates each add anyway.
  const noWindows = windows.length === 0 && !!data?.listedOpen;
  const canChange = noWindows || windows.some((w) => w.registration_open || w.add_open || w.drop_open);
  // Adding needs a registration or add window; a drop-only window isn't enough.
  const canAdd = noWindows || windows.some((w) => w.registration_open || w.add_open);
  const windowSummary = activeWindowSummary(windows);

  const registeredIds = useMemo(
    () => registered.map((c) => c.offering_id).filter((id): id is string => !!id),
    [registered],
  );
  const queuedAddIds = useMemo(
    () =>
      pending
        .filter((x) => !isDrop(x))
        .map((x) => x.offering_id)
        .filter((id): id is string => !!id),
    [pending],
  );
  const pendingDrops = useMemo(() => pending.filter(isDrop), [pending]);

  // Most courses share the semester's default deadlines; show dates in CourseDetail only when they differ.
  const usualDeadlines = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of registered) {
      const k = JSON.stringify(deadlines(c.windows));
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  }, [registered]);

  // Serialize mutations so two rapid presses cannot race.
  const busy = useRef(false);
  async function once(fn: () => Promise<boolean>): Promise<boolean> {
    if (busy.current) return false;
    busy.current = true;
    try {
      return await fn();
    } finally {
      busy.current = false;
    }
  }

  async function queueDrop(c: MyCourse): Promise<boolean> {
    if (!c.offering_id) return false;
    const confirmed = await confirmAlert({
      title: `Drop ${c.course_code}?`,
      message: `${courseName(c.course_name)} stays on your timetable until you submit Pending Changes.`,
      icon: { source: Icon.MinusCircle, tintColor: Color.Red },
      primaryAction: { title: "Queue Drop", style: Alert.ActionStyle.Destructive },
    });
    if (!confirmed) return false;

    const toast = await showToast({ style: Toast.Style.Animated, title: `Queueing Drop of ${c.course_code}` });
    try {
      const res: QueueResult = await mutate(api(roll).queueDrop(c.offering_id));
      if (!res.ok) {
        const failed = res.validation?.checks
          ?.filter((x) => !x.passed)
          .map((x) => x.message)
          .filter(Boolean)
          .join(" ");
        toast.style = Toast.Style.Failure;
        toast.title = `Unable to drop ${c.course_code}`;
        toast.message = failed || res.validation?.message || undefined;
        return false;
      }
      toast.style = Toast.Style.Success;
      toast.title = `Pending drop for ${c.course_code}`;
      toast.message = "Submit Pending Changes to confirm";
      return true;
    } catch (e) {
      await toast.hide();
      await showError(`Unable to drop ${c.course_code}`, e);
      return false;
    }
  }

  async function discard(x: DraftItem): Promise<boolean> {
    if (!x.id) return false;
    const label = x.course_code || courseName(x.course_name) || "this course";
    const confirmed = await confirmAlert({
      title: `Discard Pending ${isDrop(x) ? "Drop" : "Add"}?`,
      message: `Remove ${label} from Pending Changes.`,
      icon: { source: Icon.Trash, tintColor: Color.Red },
      primaryAction: { title: "Discard", style: Alert.ActionStyle.Destructive },
    });
    if (!confirmed) return false;

    const toast = await showToast({ style: Toast.Style.Animated, title: "Discarding Change" });
    try {
      await mutate(api(roll).removeDraftItem(period, x.id), {
        optimisticUpdate: (d) => (d ? { ...d, pending: d.pending.filter((y) => y.id !== x.id) } : d),
      });
      toast.style = Toast.Style.Success;
      toast.title = "Discarded Change";
      toast.message = x.course_code ?? undefined;
      return true;
    } catch (e) {
      await toast.hide();
      await showError("Unable to discard change", e);
      return false;
    }
  }

  async function submit(): Promise<boolean> {
    // Disha applies whatever is queued on its side, so re-read the live draft before confirming.
    let queued: DraftItem[];
    try {
      const live = await api(roll).draft(period);
      if (live.period_name?.trim() !== period) {
        await showToast({
          style: Toast.Style.Failure,
          title: "Registration period changed",
          message: "Refresh and review Pending Changes before submitting.",
        });
        void revalidate();
        return false;
      }
      queued = live.pending ?? [];
    } catch (e) {
      await showError("Unable to check pending changes", e);
      return false;
    }
    if (queued.length === 0) {
      await showToast({ style: Toast.Style.Failure, title: "No pending changes" });
      void revalidate();
      return false;
    }
    const drops = queued.some(isDrop);
    const confirmed = await confirmAlert({
      title: `Submit ${plural(queued.length, "Change")}?`,
      message: queued
        .map((x) => `${isDrop(x) ? "Drop" : "Add"} ${x.course_code ?? ""} ${courseName(x.course_name)}`.trim())
        .join("\n"),
      icon: Icon.Upload,
      primaryAction: {
        title: "Submit",
        style: drops ? Alert.ActionStyle.Destructive : Alert.ActionStyle.Default,
      },
    });
    if (!confirmed) return false;

    const toast = await showToast({ style: Toast.Style.Animated, title: "Submitting Changes" });
    try {
      // The confirmation can stay open while another client edits the same draft.
      const latest = await api(roll).draft(period);
      if (latest.period_name?.trim() !== period || !sameItems(queued, latest.pending ?? [])) {
        toast.style = Toast.Style.Failure;
        toast.title = "Pending changes updated elsewhere";
        toast.message = "Review the updated list before submitting.";
        await revalidate();
        return false;
      }
      const res: SubmitResult = await mutate(api(roll).submitDraft(period));
      if (!res.ok) {
        toast.style = Toast.Style.Failure;
        toast.title = "Unable to submit changes";
        toast.message = res.submission?.summary ?? undefined;
        return false;
      }
      toast.style = Toast.Style.Success;
      toast.title = "Submitted Changes";
      toast.message = res.submission?.summary ?? undefined;
      return true;
    } catch (e) {
      await toast.hide();
      await showError("Unable to submit changes", e);
      return false;
    }
  }

  const [showsDetail, setShowsDetail] = useCachedState("registration-detail", false);

  // If /periods failed, the semester shown may not be the one open for registration: say so once.
  const warned = useRef<string | undefined>(undefined);
  useEffect(() => {
    const msg = data?.openPeriodsError;
    if (!msg || warned.current === msg) return;
    warned.current = msg;
    void showToast({
      style: Toast.Style.Failure,
      title: "Unable to check which semesters are open",
      message: `Showing ${periodTitle(period)}. ${msg}`,
    });
  }, [data?.openPeriodsError, period]);

  const addTarget = (search: string) => (
    <AddCourse
      roll={roll}
      period={period}
      initialSearch={search}
      registeredIds={registeredIds}
      queuedAddIds={queuedAddIds}
      myMeetings={data?.meetings ?? []}
      pendingDrops={pendingDrops}
      takenBefore={data?.takenBefore ?? {}}
      onQueued={() => {
        setSearchText("");
        void revalidate();
      }}
    />
  );

  const browseAction = (shortcut?: Keyboard.Shortcut) =>
    canAdd ? (
      <Action.Push title="Browse Course Catalog" icon={Icon.PlusCircle} shortcut={shortcut} target={addTarget("")} />
    ) : null;

  const makeSubmitAction = (onDone?: () => void) =>
    pending.length ? (
      <Action
        title={submitTitle}
        icon={Icon.Upload}
        shortcut={Keyboard.Shortcut.Common.Save}
        onAction={async () => {
          if (await once(submit)) onDone?.();
        }}
      />
    ) : null;
  const submitAction = makeSubmitAction();

  const deadlinesAction =
    windows.length > 0 ? (
      <Action.Push
        title="View Deadlines"
        icon={Icon.Calendar}
        target={<DeadlinesView period={period} windows={windows} />}
      />
    ) : null;
  const degreeAction = <DegreeAction roll={roll} period={period} />;
  const historyAction = (
    <Action.Push
      title="View Registration History"
      icon={Icon.Clock}
      target={<ActivityView roll={roll} names={data?.courseNames ?? {}} />}
    />
  );

  /** Browse, submit, deadlines and history, for rows whose own item is something else. */
  const registrationSection = (
    <ActionPanel.Section title="Registration">
      {browseAction(Keyboard.Shortcut.Common.New)}
      {submitAction}
      {deadlinesAction}
      {degreeAction}
      {historyAction}
    </ActionPanel.Section>
  );

  const toggleDetailAction = (
    <ActionPanel.Section title="View">
      <Action
        title={showsDetail ? "Hide Inline Details" : "Show Inline Details"}
        icon={Icon.AppWindowSidebarRight}
        shortcut={Keyboard.Shortcut.Common.ToggleQuickLook}
        onAction={() => setShowsDetail(!showsDetail)}
      />
    </ActionPanel.Section>
  );

  const common = <CommonActions url={web.registration} onRefresh={revalidate} />;
  const hasItems = registered.length + pending.length > 0;
  const windowState = windowSummary ?? (canChange ? "Open" : "Closed");
  // The window state shows once: on the catalog row when it is there, else on the Registered header.
  const registeredSubtitle = [
    plural(registered.length, "course"),
    creditsShort(credits),
    ...(canAdd ? [] : [windowState]),
  ].join(" · ");

  const discardAction = (x: DraftItem, onDone?: () => void) =>
    x.id ? (
      <Action
        title={isDrop(x) ? "Discard Pending Drop" : "Discard Pending Add"}
        icon={Icon.Trash}
        style={Action.Style.Destructive}
        shortcut={Keyboard.Shortcut.Common.Remove}
        onAction={async () => {
          if (await once(() => discard(x))) onDone?.();
        }}
      />
    ) : null;

  return (
    <List
      isLoading={isLoading}
      isShowingDetail={showsDetail && hasItems}
      searchBarPlaceholder={
        period ? `Search registered courses in ${periodTitle(period)}` : "Search registered courses"
      }
      filtering={{ keepSectionOrder: true }}
      searchText={searchText}
      onSearchTextChange={setSearchText}
      searchBarAccessory={
        (data?.openNames.length ?? 0) > 1 ? (
          <List.Dropdown tooltip="Semester" value={period} onChange={(v) => v && v !== period && setChosen(v)}>
            {data?.openNames.map((n) => (
              <List.Dropdown.Item key={n} title={periodTitle(n)} value={n} />
            ))}
          </List.Dropdown>
        ) : undefined
      }
    >
      {error && !data && (
        <List.EmptyView
          icon={Icon.ExclamationMark}
          title="Unable to Load Registration"
          description={errorMessage(error)}
          actions={
            <ActionPanel>
              <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={revalidate} />
              <CommonActions url={web.registration} />
            </ActionPanel>
          }
        />
      )}

      {data && !hasItems && !canAdd && (
        <List.EmptyView
          icon={Icon.Book}
          title="No Courses Registered"
          description={
            canChange ? `${periodTitle(period)}: ${windowState}.` : `Registration for ${periodTitle(period)} is closed.`
          }
          actions={
            <ActionPanel>
              {deadlinesAction}
              {degreeAction}
              {historyAction}
              {common}
            </ActionPanel>
          }
        />
      )}

      {data && (hasItems || canAdd) && (
        <List.EmptyView
          icon={Icon.MagnifyingGlass}
          title="No Matching Registered Courses"
          description={
            canAdd
              ? `Search the ${periodTitle(period)} course catalog for "${searchText}".`
              : `Registration for ${periodTitle(period)} is closed.`
          }
          actions={
            <ActionPanel>
              {canAdd && (
                <Action.Push title="Search Course Catalog" icon={Icon.MagnifyingGlass} target={addTarget(searchText)} />
              )}
              {degreeAction}
              {common}
            </ActionPanel>
          }
        />
      )}

      {pending.length > 0 && (
        <List.Section title="Pending Changes" subtitle={plural(pending.length, "change")}>
          {pending.map((x, i) => {
            const title = courseName(x.course_name) || x.course_code || "Course";
            const drop = isDrop(x);
            const offering = offeringOf(x.offering_id);
            const matchedCourse = drop ? registeredFor(x) : undefined;
            const room =
              roomName(x.location ?? offering?.location) ??
              (matchedCourse?.slot_blocks ?? []).map((b) => roomName(b.location)).find(Boolean);
            const slot = slotName(offering?.slot_code ?? matchedCourse?.slot);
            const typeLabel = typeOf(x);
            const instructors = courseInstructors(matchedCourse);
            return (
              <List.Item
                key={x.id ?? i}
                icon={
                  drop
                    ? { value: icons.drop, tooltip: "Pending Drop (Not Submitted)" }
                    : { value: icons.add, tooltip: "Pending Add (Not Submitted)" }
                }
                title={title}
                subtitle={showsDetail ? undefined : (x.course_code ?? undefined)}
                keywords={[
                  x.course_code ?? "",
                  drop ? "drop" : "add",
                  typeLabel ?? "",
                  slot ?? "",
                  room ?? "",
                  ...instructors,
                ].filter(Boolean)}
                accessories={
                  showsDetail
                    ? undefined
                    : [
                        { text: typeLabel ?? "–", tooltip: "Type" },
                        x.credits != null
                          ? { text: creditsShort(x.credits), tooltip: creditsText(x.credits) }
                          : { text: "–", tooltip: "Credits" },
                      ]
                }
                detail={<PendingDetail item={x} basket={typeLabel} offering={offering} />}
                actions={
                  <ActionPanel title={x.course_code ?? title}>
                    {submitAction}
                    <Action.Push
                      title="Show Course Details"
                      icon={Icon.Sidebar}
                      target={
                        <PoppingCourseDetail
                          course={matchedCourse}
                          fallbackCode={x.course_code ?? undefined}
                          fallbackName={title}
                          fallbackRoom={room}
                          fallbackCredits={x.credits}
                          fallbackType={typeLabel}
                          fallbackSlot={slot}
                          fallbackSegments={segmentsText(offering?.segment_code)}
                          fallbackTimes={(offering?.slot_time_range ?? "")
                            .split(";")
                            .filter((t) => /\d/.test(t))
                            .map((t) => classTime(t))}
                          note={`*Pending ${drop ? "drop" : "add"}. Submit Pending Changes to apply.*`}
                          portalUrl={web.registration}
                          renderActions={(pop) => makeSubmitAction(pop)}
                          renderDestructiveActions={(pop) => discardAction(x, pop)}
                        />
                      }
                    />
                    {x.course_code && <CopyCourseCodeAction code={x.course_code} />}
                    <CopyCourseActions
                      name={title}
                      room={room}
                      instructor={instructors.join(", ") || undefined}
                      omitCode
                    />
                    <ActionPanel.Section title="Registration">
                      {browseAction(Keyboard.Shortcut.Common.New)}
                      {deadlinesAction}
                      {degreeAction}
                      {historyAction}
                    </ActionPanel.Section>
                    {toggleDetailAction}
                    {x.id && <ActionPanel.Section>{discardAction(x)}</ActionPanel.Section>}
                    {common}
                  </ActionPanel>
                }
              />
            );
          })}
        </List.Section>
      )}

      {canAdd && (
        <List.Section title="Course Catalog">
          <List.Item
            icon={icons.catalog}
            title="Browse Course Catalog"
            keywords={["add", "register", "catalog", "browse", "new", "elective", "course"]}
            accessories={showsDetail ? undefined : [{ text: windowState }]}
            detail={
              <List.Item.Detail
                markdown={`### Browse Course Catalog\n\nBrowse courses for ${periodTitle(period)} and check for timetable conflicts.`}
              />
            }
            actions={
              <ActionPanel title="Course Catalog">
                {browseAction()}
                {deadlinesAction ?? historyAction}
                {submitAction}
                <ActionPanel.Section title="Registration">
                  {degreeAction}
                  {deadlinesAction && historyAction}
                </ActionPanel.Section>
                {toggleDetailAction}
                {common}
              </ActionPanel>
            }
          />
        </List.Section>
      )}

      {registered.length > 0 && (
        <List.Section title="Registered" subtitle={registeredSubtitle}>
          {registered.map((c) => {
            const dropItem = c.offering_id
              ? pending.find((x) => isDrop(x) && x.offering_id === c.offering_id)
              : undefined;
            const alreadyDropping = !!dropItem;
            // An explicit per-course window wins; otherwise check matching segment window or open period.
            const segWindow = c.segment_code ? windows.find((w) => w.segment_code === c.segment_code) : undefined;
            const effectiveWindow = c.windows ?? segWindow;
            const canDrop =
              !!c.offering_id &&
              !alreadyDropping &&
              (effectiveWindow
                ? Boolean(effectiveWindow.drop_open || effectiveWindow.registration_open)
                : noWindows || windows.some((w) => w.drop_open || w.registration_open));
            const showDeadlines = JSON.stringify(deadlines(c.windows)) !== usualDeadlines;
            const name = courseName(c.course_name);
            const rooms = [
              ...new Set((c.slot_blocks ?? []).map((b) => roomName(b.location)).filter(Boolean)),
            ] as string[];
            const room = rooms[0];
            const instructors = courseInstructors(c);
            const category = courseCategory(c);
            const slot = slotName(c.slot);
            const makeDestructive = (onDone?: () => void) =>
              dropItem ? (
                discardAction(dropItem, onDone)
              ) : canDrop ? (
                <Action
                  title="Drop Course"
                  icon={Icon.MinusCircle}
                  style={Action.Style.Destructive}
                  shortcut={Keyboard.Shortcut.Common.Remove}
                  onAction={async () => {
                    if (await once(() => queueDrop(c))) onDone?.();
                  }}
                />
              ) : null;
            const destructive = makeDestructive();
            return (
              <List.Item
                key={c.id}
                title={name}
                subtitle={showsDetail ? undefined : c.course_code}
                keywords={[
                  c.course_code,
                  category,
                  courseType(category).label ?? "",
                  slot ?? "",
                  ...rooms,
                  ...instructors,
                ].filter(Boolean)}
                accessories={
                  showsDetail
                    ? undefined
                    : [
                        alreadyDropping ? { text: "Pending Drop" } : { text: "" },
                        slot
                          ? { text: `Slot ${slot}`, tooltip: "Timetable Slot" }
                          : { text: "–", tooltip: "No timetable slot" },
                        { text: creditsShort(c.credits), tooltip: creditsText(c.credits) },
                      ]
                }
                detail={<CourseDetail course={c} showSemester={false} showDeadlines={showDeadlines} />}
                actions={
                  <ActionPanel title={c.course_code}>
                    <Action.Push
                      title="Show Course Details"
                      icon={Icon.Sidebar}
                      target={
                        <PoppingCourseDetail
                          course={c}
                          portalUrl={web.registration}
                          note={alreadyDropping ? "*Pending drop, not submitted yet.*" : undefined}
                          renderDestructiveActions={(pop) => makeDestructive(pop)}
                        />
                      }
                    />
                    <CopyCourseCodeAction code={c.course_code} />
                    <CopyCourseActions
                      code={c.course_code}
                      name={name}
                      room={room}
                      instructor={instructors.join(", ") || undefined}
                      omitCode
                    />
                    {registrationSection}
                    {toggleDetailAction}
                    {destructive && <ActionPanel.Section>{destructive}</ActionPanel.Section>}
                    {common}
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

function PoppingCourseDetail({
  renderActions,
  renderDestructiveActions,
  ...props
}: Omit<ComponentProps<typeof CourseDetailScreen>, "actions" | "destructiveActions"> & {
  renderActions?: (pop: () => void) => ComponentProps<typeof CourseDetailScreen>["actions"];
  renderDestructiveActions?: (pop: () => void) => ComponentProps<typeof CourseDetailScreen>["destructiveActions"];
}) {
  const { pop } = useNavigation();
  return (
    <CourseDetailScreen
      {...props}
      actions={renderActions?.(pop)}
      destructiveActions={renderDestructiveActions?.(pop)}
    />
  );
}

function PendingDetail({ item: x, basket, offering }: { item: DraftItem; basket?: string; offering?: Offering }) {
  const title = courseName(x.course_name) || x.course_code || "Pending Change";
  const room = roomName(x.location ?? offering?.location);
  const slot = slotName(offering?.slot_code);
  const segments = segmentsText(offering?.segment_code);
  return (
    <List.Item.Detail
      markdown={`### ${title}\n\n*Saved in Disha. Awaiting submission.*`}
      metadata={
        <Metadata>
          <Metadata.Label title="Change" text={isDrop(x) ? "Drop" : "Add"} />
          {x.course_code && <Metadata.Label title="Course Code" text={x.course_code} />}
          {x.credits != null && <Metadata.Label title="Credits" text={String(x.credits)} />}
          {basket && <Metadata.Label title="Type" text={basket} />}
          {slot && <Metadata.Label title="Slot" text={slot} />}
          {segments && <Metadata.Label title="Segments" text={segments} />}
          {room && <Metadata.Label title="Room" text={room} />}
          {x.queued_at && <Metadata.Label title="Queued" text={formatDateTime(x.queued_at)} />}
        </Metadata>
      }
    />
  );
}

/** Pushed view showing exact segment-by-segment registration, add, and drop deadlines. */
function DeadlinesView({ period, windows }: { period: string; windows: SegmentWindow[] }) {
  const groups = groupSegmentWindows(windows);
  return (
    <List
      navigationTitle={`Deadlines — ${periodTitle(period)}`}
      searchBarPlaceholder="Filter segment deadlines"
      isShowingDetail={groups.length > 0}
    >
      {groups.length === 0 ? (
        <List.EmptyView
          icon={Icon.Calendar}
          title="No Deadlines Listed"
          description={`Disha hasn't published segment deadlines for ${periodTitle(period)}.`}
          actions={
            <ActionPanel>
              <CommonActions url={web.registration} />
            </ActionPanel>
          }
        />
      ) : (
        <List.Section title={periodTitle(period)} subtitle={`${plural(groups.length, "schedule")}`}>
          {groups.map((g) => (
            <List.Item
              key={g.key}
              title={g.segmentsLabel}
              keywords={[g.state.status, g.state.detail ?? ""].filter(Boolean)}
              accessories={[{ text: g.state.status }]}
              detail={
                <List.Item.Detail
                  markdown={`### ${g.segmentsLabel}\n\n${g.state.detail ?? g.state.status}`}
                  metadata={
                    <Metadata>
                      <Metadata.Label title="Status" text={g.state.status} />
                      {g.window.registration_opens_at && (
                        <Metadata.Label
                          title="Registration Opens"
                          text={formatDateTime(g.window.registration_opens_at)}
                        />
                      )}
                      {g.window.registration_closes_at && (
                        <Metadata.Label
                          title="Registration Closes"
                          text={formatDateTime(g.window.registration_closes_at)}
                        />
                      )}
                      {g.window.add_drop_opens_at && (
                        <Metadata.Label title="Add/Drop Opens" text={formatDateTime(g.window.add_drop_opens_at)} />
                      )}
                      {g.window.add_closes_at && (
                        <Metadata.Label title="Add Closes" text={formatDateTime(g.window.add_closes_at)} />
                      )}
                      {g.window.drop_closes_at && (
                        <Metadata.Label title="Drop Closes" text={formatDateTime(g.window.drop_closes_at)} />
                      )}
                    </Metadata>
                  }
                />
              }
              actions={
                <ActionPanel>
                  <CommonActions url={web.registration} />
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      )}
    </List>
  );
}

/** Pushed view showing the student's registration history from Disha's activity log. */
function ActivityView({ roll, names }: { roll: string; names: Record<string, string> }) {
  const { data, error, isLoading, revalidate } = useDisha((r: string) => api(r).activity(50), [roll], {
    failureTitle: "Unable to load registration history",
  });
  // Newest first, whatever order Disha sends them in.
  const items = [...(data?.items ?? [])].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  // A dropped course leaves your course list, so look its name up in that semester's catalog instead.
  const unnamedPeriods = [
    ...new Set(items.filter((x) => !names[x.course_code]).map((x) => x.period_name?.trim() ?? "")),
  ].filter(Boolean);
  const { data: catalogNames } = useDisha(
    async (r: string, periods: string[]) => {
      const lists = await Promise.all(periods.map((p) => loadOfferings(r, p).catch(() => [])));
      return Object.fromEntries(lists.flat().map((o) => [o.course_code, o.course_name])) as Record<string, string>;
    },
    [roll, unnamedPeriods],
    { failureTitle: "Unable to load course names" },
  );

  return (
    <List isLoading={isLoading} navigationTitle="Registration History" searchBarPlaceholder="Search history">
      {error && !data && (
        <List.EmptyView
          icon={Icon.ExclamationMark}
          title="Unable to Load History"
          description={errorMessage(error)}
          actions={
            <ActionPanel>
              <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={revalidate} />
              <CommonActions url={web.registration} />
            </ActionPanel>
          }
        />
      )}
      {data && items.length === 0 && (
        <List.EmptyView
          icon={Icon.Clock}
          title="No Registration History"
          description="No courses added or dropped."
          actions={
            <ActionPanel>
              <CommonActions url={web.registration} onRefresh={revalidate} />
            </ActionPanel>
          }
        />
      )}
      {items.length > 0 && (
        <List.Section title="Recent Activity" subtitle={items.length === 1 ? "1 entry" : `${items.length} entries`}>
          {items.map((item, i) => {
            const acc = dateAccessory(item.at, "Recorded");
            const name = names[item.course_code] || catalogNames?.[item.course_code];
            const action = item.action.charAt(0).toUpperCase() + item.action.slice(1);
            return (
              <List.Item
                key={`${item.at}-${item.course_code}-${i}`}
                title={name || item.course_code}
                subtitle={name ? `${item.course_code} · ${action}` : action}
                keywords={[item.course_code, item.action, periodTitle(item.period_name), ...(name ? [name] : [])]}
                accessories={[{ text: periodTitle(item.period_name) }, acc ?? { text: "–", tooltip: "Recorded" }]}
                actions={
                  <ActionPanel>
                    <CopyCourseCodeAction code={item.course_code} />
                    <CommonActions url={web.registration} onRefresh={revalidate} />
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
