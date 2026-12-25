import { DegreeAction, Impact, useRegistrationProgress } from "./DegreeProgress";
import {
  Action,
  ActionPanel,
  Alert,
  Detail,
  Form,
  Icon,
  List,
  Toast,
  confirmAlert,
  showToast,
  useNavigation,
} from "@raycast/api";
import { FormValidation, useCachedPromise, useCachedState, useForm } from "@raycast/utils";
import { useEffect, useMemo, useRef, useState } from "react";
import { bucketOf, suggestedType } from "../lib/degree";
import { shortType } from "../lib/course-type";
import { web } from "../lib/api";
import { errorMessage, showError } from "../lib/errors";
import {
  classTime,
  clock,
  courseName,
  departmentName,
  departmentTitle,
  formatDateTime,
  roomName,
  segmentsText,
  slotName,
} from "../lib/format";
import { descriptionMarkdown } from "../lib/descriptions";
import { useDisha } from "../lib/hooks";
import { icons } from "../lib/icons";
import { cachedBaskets, loadBaskets, loadOfferings, phaseOf } from "../lib/offerings";
import { periodTitle } from "../lib/periods";
import {
  PublicCourse,
  displayInstructors,
  instructorKeywords,
  loadPublicCourses,
  sheetsMatchPeriod,
} from "../lib/public-courses";
import { registrationConflicts, isSlotClash, isSlotOnly, slotRefusal, replaceCourse } from "../lib/replace-course";
import { api } from "../lib/session";
import { ClassMeeting, DAYS, ScheduleConflict, parseMeetings } from "../lib/timetable";
import { DraftItem, Offering, Validation } from "../lib/types";
import { deadlines } from "../lib/windows";
import { CommonActions, CopyCourseActions } from "./common";
import { FacultyActions } from "./FacultyActions";

const ALL = "";
const { Metadata } = List.Item.Detail;

type Props = {
  roll: string;
  period: string;
  /** Offerings already registered in this period. */
  registeredIds: string[];
  /** Offerings already queued to be added in the draft. */
  queuedAddIds: string[];
  pendingDrops: DraftItem[];
  myMeetings: ClassMeeting[];
  /** Course code to the earlier semester the student took it in. */
  takenBefore: Record<string, string>;
  onQueued: () => void;
  /** Text typed in Register for Courses before opening this list. */
  initialSearch?: string;
};

function courseLabel(name: string, code: string) {
  const title = courseName(name);
  return title && title !== code ? `${title} (${code})` : code;
}

function conflictsText(conflicts: ScheduleConflict[], withTimes = true): string {
  const byCourse = new Map<string, { name: string; times: string[] }>();
  for (const c of conflicts) {
    const day = DAYS[c.day]?.slice(0, 3) ?? "";
    const entry = byCourse.get(c.withCode) ?? {
      name: courseLabel(c.withName, c.withCode) + (c.pendingDropId ? " · Drop pending" : ""),
      times: [],
    };
    entry.times.push(`${day}\u00a0${clock(c.start)}\u00a0– ${clock(c.end)}`);
    byCourse.set(c.withCode, entry);
  }
  return [...byCourse.values()]
    .map(({ name, times }) => (withTimes ? `${name} · ${times.join(", ")}` : name))
    .join("; ");
}

/** Disha says adding is shut for this offering's segments, so /validate would only refuse it. */
const isClosed = (o: Offering) => o.windows?.registration_open === false && o.windows?.add_open === false;

/** Every course on offer this semester, with live timetable conflict detection. */
export function AddCourse({
  roll,
  period,
  registeredIds,
  queuedAddIds,
  myMeetings,
  pendingDrops,
  takenBefore,
  onQueued,
  initialSearch,
}: Props) {
  const { pop } = useNavigation();
  const [searchText, setSearchText] = useState(initialSearch ?? "");
  const { data, error, isLoading, revalidate } = useDisha(loadOfferings, [roll, period], {
    failureTitle: "Unable to load courses",
  });
  const [department, setDepartment] = useState(ALL);
  // Courses queued from this screen leave the list at once, before the parent reloads.
  const [addedIds, setAddedIds] = useState<string[]>([]);

  // Prefetch basket names in the background while the student browses so AddCourseForm opens ready.
  useEffect(() => {
    if (!cachedBaskets(roll, period)) loadBaskets(roll, period).catch(() => undefined);
  }, [roll, period]);

  const takenSet = useMemo(
    () => new Set([...registeredIds, ...queuedAddIds, ...addedIds]),
    [registeredIds, queuedAddIds, addedIds],
  );

  // Include meetings from offerings queued for add (and added this session) so back-to-back adds detect clashes too.
  const effectiveMeetings = useMemo(() => {
    const queuedSet = new Set([...queuedAddIds, ...addedIds]);
    if (!queuedSet.size || !data) return myMeetings;
    const extra: ClassMeeting[] = [];
    for (const o of data) {
      if (!queuedSet.has(o.offering_id)) continue;
      for (const m of parseMeetings(o.slot_time_range)) {
        extra.push({
          ...m,
          code: o.course_code,
          name: o.course_name,
          room: roomName(o.location),
          segments: o.segment_code,
          offeringId: o.offering_id,
        });
      }
    }
    return [...myMeetings, ...extra];
  }, [data, myMeetings, queuedAddIds, addedIds]);

  function reviewChanges() {
    onQueued();
    pop();
  }
  const names = useMemo(() => new Map(data?.map((o) => [o.course_code, o.course_name])), [data]);
  const offerings = useMemo(() => (data ?? []).filter((o) => !takenSet.has(o.offering_id)), [data, takenSet]);

  const departments = useMemo(
    () => [...new Set(offerings.map((o) => departmentName(o.department_id)).filter(Boolean))].sort(),
    [offerings],
  );

  const shown = useMemo(
    () => (department === ALL ? offerings : offerings.filter((o) => departmentName(o.department_id) === department)),
    [offerings, department],
  );

  // Most courses share the semester's default add/drop dates; show them only when a course differs.
  const usualDeadlines = useMemo(() => {
    const counts = new Map<string, number>();
    for (const o of offerings) {
      const k = JSON.stringify(deadlines(o.windows));
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  }, [offerings]);

  const [showIneligible, setShowIneligible] = useCachedState("add-course-show-ineligible", false);
  // Disha's catalog has no instructors; the public timetable sheets do, but only use them for the same semester.
  // Instructors are an extra from the institute's public sheets: if that page is down, the catalog still works,
  // so a failure stays quiet instead of raising a toast about a page the student never opened.
  const publicCourses = useCachedPromise(loadPublicCourses, [], { keepPreviousData: true, onError: () => undefined });
  const teachers = sheetsMatchPeriod(publicCourses.data?.semester, period) ? publicCourses.data?.courses : undefined;

  const { fits, conflicting, closed, slotTaken, ineligible, taken, takenAgain } = useMemo(() => {
    type Row = { offering: Offering; conflicts: ScheduleConflict[] };
    const fitsList: Row[] = [];
    const conflictList: Row[] = [];
    const closedList: Row[] = [];
    const slotTakenList: Row[] = [];
    const ineligibleList: Row[] = [];
    const takenList: Row[] = [];
    const takenAgainList: Row[] = [];

    for (const o of shown) {
      const conflicts = registrationConflicts(o, effectiveMeetings, pendingDrops);
      if (o.eligible === false) {
        if (takenBefore[o.course_code] && !o.requires_backlog) takenList.push({ offering: o, conflicts });
        else if (isSlotClash(o)) slotTakenList.push({ offering: o, conflicts });
        else ineligibleList.push({ offering: o, conflicts });
      } else if (isClosed(o)) {
        closedList.push({ offering: o, conflicts });
      } else if (takenBefore[o.course_code] && !o.requires_backlog) {
        // Disha doesn't always refuse a course you've already passed, so the grade history decides.
        // It stays addable, since some courses can be repeated, but never under "Fits Your Timetable".
        takenAgainList.push({ offering: o, conflicts });
      } else if (conflicts.length > 0) {
        conflictList.push({ offering: o, conflicts });
      } else {
        fitsList.push({ offering: o, conflicts });
      }
    }
    return {
      fits: fitsList,
      conflicting: conflictList,
      closed: closedList,
      slotTaken: slotTakenList,
      ineligible: ineligibleList,
      taken: takenList,
      takenAgain: takenAgainList,
    };
  }, [shown, effectiveMeetings, pendingDrops, takenBefore]);
  const hiddenCount = slotTaken.length + ineligible.length + taken.length;

  // Search all offerings regardless of the saved browsing preference.
  const searching = searchText.trim().length > 0;
  const revealHidden = showIneligible || searching;
  const sections = [
    { title: "Fits Your Timetable", items: fits, kind: "fits" as const },
    { title: "Schedule Conflict", items: conflicting, kind: "conflict" as const },
    { title: "Available to Retake", items: takenAgain, kind: "again" as const },
    { title: "Registration Closed", items: closed, kind: "closed" as const },
    { title: "Slot Occupied", items: revealHidden ? slotTaken : [], kind: "ineligible" as const },
    { title: "Not Eligible", items: revealHidden ? ineligible : [], kind: "ineligible" as const },
    { title: "Previously Taken", items: revealHidden ? taken : [], kind: "taken" as const },
  ];
  const toggleIneligibleAction =
    hiddenCount > 0 && !searching ? (
      <Action
        title={showIneligible ? "Hide Ineligible Courses" : `Show Ineligible Courses (${hiddenCount})`}
        icon={showIneligible ? Icon.EyeDisabled : Icon.Eye}
        shortcut={{
          macOS: { modifiers: ["cmd", "shift"], key: "e" },
          Windows: { modifiers: ["ctrl", "shift"], key: "e" },
        }}
        onAction={() => setShowIneligible(!showIneligible)}
      />
    ) : null;
  const visibleCount =
    fits.length + conflicting.length + takenAgain.length + closed.length + (revealHidden ? hiddenCount : 0);

  return (
    <List
      isLoading={isLoading}
      isShowingDetail={visibleCount > 0}
      navigationTitle={`Add Course — ${periodTitle(period)}`}
      searchBarPlaceholder={
        teachers ? "Search courses by name, code, slot, or instructor" : "Search courses by name, code, or slot"
      }
      filtering={{ keepSectionOrder: true }}
      searchText={searchText}
      onSearchTextChange={setSearchText}
      searchBarAccessory={
        <List.Dropdown tooltip="Filter by Department" value={department} onChange={setDepartment}>
          <List.Dropdown.Item title="All Departments" value={ALL} />
          <List.Dropdown.Section title="Department">
            {departments.map((d) => (
              <List.Dropdown.Item key={d} title={d} value={d} />
            ))}
          </List.Dropdown.Section>
        </List.Dropdown>
      }
    >
      {error && !data && (
        <List.EmptyView
          icon={Icon.ExclamationMark}
          title="Unable to Load Courses"
          description={errorMessage(error)}
          actions={
            <ActionPanel>
              <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={revalidate} />
              <CommonActions url={web.registration} />
            </ActionPanel>
          }
        />
      )}

      {data && shown.length > 0 && visibleCount === 0 && (
        <List.EmptyView
          icon={Icon.EyeDisabled}
          title="No Eligible Courses"
          description={`${hiddenCount} ineligible ${hiddenCount === 1 ? "course" : "courses"} hidden.`}
          actions={
            <ActionPanel>
              {toggleIneligibleAction}
              <CommonActions url={web.registration} onRefresh={revalidate} />
            </ActionPanel>
          }
        />
      )}

      {data && shown.length === 0 && (
        <List.EmptyView
          icon={Icon.Book}
          title="No Courses Available"
          description={
            department !== ALL
              ? `No other ${department} courses are available.`
              : "Disha has no other courses on offer for this semester."
          }
          actions={
            <ActionPanel>
              {department !== ALL && (
                <Action title="Show All Departments" icon={Icon.Globe} onAction={() => setDepartment(ALL)} />
              )}
              <CommonActions url={web.registration} onRefresh={revalidate} />
            </ActionPanel>
          }
        />
      )}

      {data && visibleCount > 0 && (
        <List.EmptyView
          icon={Icon.MagnifyingGlass}
          title="No Matching Courses"
          description={
            department !== ALL
              ? `No ${department} courses match "${searchText.trim()}".`
              : `No courses match "${searchText.trim()}".`
          }
          actions={
            <ActionPanel>
              {department !== ALL && (
                <Action title="Show All Departments" icon={Icon.Globe} onAction={() => setDepartment(ALL)} />
              )}
              <CommonActions url={web.registration} onRefresh={revalidate} />
            </ActionPanel>
          }
        />
      )}

      {sections.map((s) =>
        s.items.length ? (
          <List.Section key={s.title} title={s.title} subtitle={searching ? undefined : String(s.items.length)}>
            {s.items.map(({ offering: o, conflicts }) => {
              const addable = s.kind === "fits" || s.kind === "conflict" || s.kind === "again";
              const replace =
                conflicts.length > 0 && !isClosed(o) && (addable || (s.kind === "ineligible" && isSlotOnly(o)));
              const pendingOnly = replace && conflicts.every((c) => c.pendingDropId);
              const count = new Set(conflicts.map((c) => c.withCode)).size;
              const deptCode = departmentName(o.department_id);
              const deptFull = deptCode ? departmentTitle(deptCode) : "";
              const room = roomName(o.location);
              const instructors = displayInstructors(teachers?.[o.course_code]?.instructors ?? []);
              return (
                <List.Item
                  key={o.offering_id}
                  icon={{
                    source:
                      s.kind === "fits"
                        ? icons.fits
                        : replace
                          ? icons.conflict
                          : s.kind === "taken" || s.kind === "again"
                            ? icons.taken
                            : icons.unavailable,
                    tooltip: s.title,
                  }}
                  title={o.course_name}
                  keywords={[
                    o.course_code,
                    deptCode,
                    deptFull !== deptCode ? deptFull : "",
                    slotName(o.slot_code) ?? "",
                    room ?? "",
                    ...instructorKeywords(teachers?.[o.course_code]?.instructors ?? []),
                    replace ? "conflict clash" : "",
                  ].filter(Boolean)}
                  detail={
                    <OfferingDetail
                      names={names}
                      offering={o}
                      teacher={teachers?.[o.course_code]}
                      takenIn={s.kind === "taken" || s.kind === "again" ? takenBefore[o.course_code] : undefined}
                      conflicts={conflicts}
                      showDeadlines={JSON.stringify(deadlines(o.windows)) !== usualDeadlines}
                    />
                  }
                  actions={
                    <ActionPanel title={o.course_code}>
                      {replace && (
                        <Action.Push
                          title={
                            pendingOnly
                              ? "Add Course"
                              : count === 1
                                ? "Replace Conflicting Course"
                                : "Replace Conflicting Courses"
                          }
                          icon={pendingOnly ? Icon.PlusCircle : Icon.Switch}
                          target={
                            <AddCourseForm
                              roll={roll}
                              period={period}
                              offering={o}
                              conflicts={conflicts}
                              replacement={{ queuedIds: [...queuedAddIds, ...addedIds] }}
                              reviewChanges={reviewChanges}
                              onQueued={onQueued}
                            />
                          }
                        />
                      )}
                      {addable && !pendingOnly && (
                        <Action.Push
                          title={
                            replace ? "Add Course Despite Conflict" : s.kind === "again" ? "Add Again" : "Add Course"
                          }
                          icon={replace || s.kind === "again" ? Icon.Warning : Icon.PlusCircle}
                          target={
                            <AddCourseForm
                              roll={roll}
                              period={period}
                              offering={o}
                              conflicts={conflicts}
                              reviewChanges={reviewChanges}
                              onQueued={() => {
                                setAddedIds((ids) => [...ids, o.offering_id]);
                                onQueued();
                              }}
                            />
                          }
                        />
                      )}
                      {!replace && !addable && <Action.OpenInBrowser url={web.registration} />}
                      <CopyCourseActions
                        code={o.course_code}
                        name={o.course_name}
                        room={room}
                        instructor={instructors.join(", ") || undefined}
                      />
                      <FacultyActions people={instructors} />
                      <ActionPanel.Section>{toggleIneligibleAction}</ActionPanel.Section>
                      <CommonActions url={replace || addable ? web.registration : undefined} onRefresh={revalidate} />
                    </ActionPanel>
                  }
                />
              );
            })}
          </List.Section>
        ) : null,
      )}
    </List>
  );
}

function OfferingDetail(props: {
  names: Map<string, string>;
  offering: Offering;
  conflicts: ScheduleConflict[];
  showDeadlines: boolean;
  takenIn?: string;
  teacher?: PublicCourse;
}) {
  const { offering: o, conflicts, showDeadlines, takenIn, teacher } = props;
  const instructors = displayInstructors(teacher?.instructors ?? []);
  const slot = slotName(o.slot_code);
  const segments = segmentsText(o.segment_code);
  const room = roomName(o.location);
  const times = (o.slot_time_range ?? "")
    .split(";")
    .filter((t) => /\d/.test(t))
    .map((t) => classTime(t));
  const remaining = o.capacity == null ? undefined : Math.max(0, o.capacity - (o.registered_count ?? 0));
  const seats = remaining == null ? undefined : remaining === 0 ? "Full" : `${remaining} of ${o.capacity} left`;
  const credits =
    o.credits_variable && o.min_credits != null && o.max_credits != null
      ? `${o.min_credits}–${o.max_credits}`
      : o.credits != null
        ? String(o.credits)
        : undefined;
  const dates = showDeadlines ? deadlines(o.windows) : [];

  const mdParts = [`### ${o.course_name}`];
  if (takenIn) mdParts.push(`> You took this course in ${periodTitle(takenIn)}.`);
  const slotBlocked = o.eligible === false && isSlotClash(o);
  if (o.eligible === false) {
    const reason = o.ineligibility_message?.trim();
    // A slot conflict may accompany another restriction. Keep any additional explanation from Disha.
    const restriction = isSlotOnly(o)
      ? undefined
      : slotBlocked
        ? reason
            ?.replace(/^(?:you already have a course in this timetable slot|timetable slot conflict)\b[.;,\s]*/i, "")
            .trim()
        : reason;
    if (restriction) {
      const detailed = restriction.replace(/\b[A-Z]{2,5}\d{4}[A-Z]?\b/g, (code) => {
        const name = props.names.get(code);
        return name && !restriction.includes(name) ? `${code} · ${name}` : code;
      });
      mdParts.push(`> ${detailed}`);
    } else if (!slotBlocked && !takenIn) {
      mdParts.push("> Disha didn’t specify why you can’t register for this course.");
    }
  }
  if (conflicts.length > 0) {
    mdParts.push(`> **Schedule Conflict:** Overlaps with ${conflictsText(conflicts, false)}`);
  } else if (slotBlocked) {
    mdParts.push(`> **Schedule Conflict:** You already have a course in ${slot ? `slot ${slot}` : "this slot"}.`);
  }
  // Warnings stay right under the title, then the schedule, so a long description can't push it out of view.
  if (times.length > 0) mdParts.push(["**Class Schedule**", "", ...times.map((t) => `- ${t}`)].join("\n"));
  const about = descriptionMarkdown(o.course_code);
  // Raycast has no muted text, so italics mark the missing description.
  mdParts.push(about ? `**About This Course**\n\n${about}` : "_No description available._");

  return (
    <List.Item.Detail
      markdown={mdParts.join("\n\n")}
      metadata={
        <Metadata>
          <Metadata.Label title="Course Code" text={o.course_code} />
          {credits && <Metadata.Label title="Credits" text={credits} />}
          <Metadata.Label
            title="Department"
            text={o.department_id ? departmentTitle(departmentName(o.department_id)) : "–"}
          />
          {instructors.length > 0 && (
            <Metadata.Label
              title={instructors.length > 1 ? "Instructors" : "Instructor"}
              text={instructors.join(", ")}
            />
          )}
          <Metadata.Label title="Slot" text={slot || "–"} />
          <Metadata.Label title="Segments" text={segments || "–"} />
          {room && <Metadata.Label title="Room" text={room} />}
          {seats && <Metadata.Label title="Seats" text={seats} icon={icons.seats} />}
          {!!o.prerequisite_course_codes?.length && (
            <Metadata.Label title="Prerequisites" text={o.prerequisite_course_codes.join(", ")} />
          )}
          {dates.length > 0 && <Metadata.Separator />}
          {dates.map((d) => (
            <Metadata.Label key={d.title} title={d.title} text={formatDateTime(d.at)} />
          ))}
        </Metadata>
      }
    />
  );
}

type Values = { basket: string; credits: string; title: string };

/** Picks the basket the course counts toward, validates with Disha, confirms, and queues the add. */
function AddCourseForm(props: {
  roll: string;
  period: string;
  offering: Offering;
  conflicts: ScheduleConflict[];
  replacement?: { queuedIds: string[] };
  reviewChanges: () => void;
  onQueued: () => void;
}) {
  const { roll, period, offering: o, conflicts, onQueued, replacement } = props;
  const overlaps = [...new Map(conflicts.map((c) => [c.withCode, c])).values()];
  const pending = overlaps.filter((c) => c.pendingDropId).map((c) => c.withCode);
  const pendingOnly = !!replacement && pending.length > 0 && pending.length === overlaps.length;
  const changes = overlaps.map((c) => {
    const label = courseLabel(c.withName, c.withCode);
    if (c.pendingDropId) return pendingOnly ? label : "Pending drop: " + label;
    return (
      (c.withOfferingId && replacement?.queuedIds.includes(c.withOfferingId) ? "Discard pending add: " : "Drop ") +
      label
    );
  });
  const replaceTitle = overlaps.length === 1 ? "Replace Course" : "Replace Courses";
  const [blocked, setBlocked] = useState(false);
  const { pop } = useNavigation();
  const busy = useRef(false);

  const { data, error, isLoading, revalidate } = useCachedPromise(loadBaskets, [roll, period], {
    onError: (e) => showError("Unable to load course types", e),
  });
  // A course retaken as a backlog only goes in Backlog; nothing else can use Backlog.
  const baskets = (data ?? []).filter((b) => (o.requires_backlog ? b.id === "Backlog" : b.id !== "Backlog"));

  const {
    handleSubmit,
    itemProps,
    setValidationError,
    setValue,
    values: selection,
  } = useForm<Values>({
    validation: {
      basket: FormValidation.Required,
      credits: (value) => {
        if (!o.credits_variable) return undefined;
        const n = Number(value);
        if (!value?.trim() || !Number.isFinite(n)) return "Enter a valid number";
        if (o.min_credits != null && n < o.min_credits) return `At least ${o.min_credits}`;
        if (o.max_credits != null && n > o.max_credits) return `At most ${o.max_credits}`;
        return undefined;
      },
      title: o.course_name_variable ? FormValidation.Required : undefined,
    },
    async onSubmit(values) {
      if (busy.current) return false;
      busy.current = true;
      const toast = await showToast({ style: Toast.Style.Animated, title: "Checking with Disha" });
      const refuse = async (v: Validation | null | undefined, activeToast: Toast) => {
        if (slotRefusal(v)) {
          await activeToast.hide();
          setBlocked(true);
          return;
        }
        const failed = (v?.checks ?? []).filter((c) => !c.passed);
        const messages = failed
          .map((c) => c.message)
          .filter(Boolean)
          .join(" ");
        const prereqs = o.prerequisite_course_codes ?? [];
        const missesPrereqs =
          prereqs.length > 0 &&
          (failed.some((c) => /prereq/i.test(`${c.name} ${c.message ?? ""}`)) || failed.length === 0);
        const prereqNote =
          missesPrereqs && !prereqs.every((code) => messages.includes(code))
            ? ` Prerequisites: ${prereqs.join(", ")}.`
            : "";
        const message = (messages || v?.message || "Disha refused this course.") + prereqNote;
        if (failed.some((c) => c.name === "basket")) setValidationError("basket", message);
        activeToast.style = Toast.Style.Failure;
        activeToast.title = `Unable to add ${o.course_code}`;
        activeToast.message = message;
      };
      let activeToast = toast;
      try {
        const body = {
          offering_id: o.offering_id,
          basket_id: values.basket,
          registration_type: o.requires_backlog ? "Backlog" : "Regular",
          ...(o.credits_variable ? { credits: Number(values.credits) } : {}),
          ...(o.course_name_variable ? { course_name: values.title.trim() } : {}),
        };
        // If all drops are already pending, no draft edits are needed to check eligibility.
        if (!replacement || pendingOnly) {
          const check = await api(roll).validate({ ...body, phase: phaseOf(o) });
          if (!check.eligible) {
            await refuse(check, activeToast);
            return false;
          }
        }
        await activeToast.hide();
        if (replacement) {
          const type = shortType(baskets.find((b) => b.id === values.basket)?.label ?? values.basket);
          const confirmed = await confirmAlert({
            title: pendingOnly
              ? `Add ${o.course_code} to Pending Changes?`
              : `Replace ${overlaps.length === 1 ? conflicts[0].withCode : overlaps.length + " courses"} with ${o.course_code}?`,
            message: [
              ...(pendingOnly
                ? [`${pending.length === 1 ? "Pending drop" : "Pending drops"}: ${changes.join(", ")}`]
                : changes),
              `Add ${courseLabel(body.course_name || o.course_name, o.course_code)}`,
              `Type: ${type}${body.credits != null ? ", " + body.credits + " credits" : ""}`,
              "",
              "Submit Pending Changes to register.",
            ].join("\n"),
            icon: pendingOnly ? Icon.PlusCircle : Icon.Warning,
            primaryAction: {
              title: pendingOnly ? "Add Course" : replaceTitle,
              style: pendingOnly ? Alert.ActionStyle.Default : Alert.ActionStyle.Destructive,
            },
            dismissAction: { title: "Cancel" },
          });
          if (!confirmed) return false;
          activeToast = await showToast({ style: Toast.Style.Animated, title: "Updating Pending Changes" });
          await replaceCourse(api(roll), period, o, conflicts, body, replacement.queuedIds);
          activeToast.style = Toast.Style.Success;
          activeToast.title = "Pending Changes Updated";
          activeToast.message = "Review the changes before submitting.";
          pop();
          props.reviewChanges();
          return true;
        }
        const basketLabel = shortType(baskets.find((b) => b.id === values.basket)?.label ?? values.basket);
        const details = [
          body.course_name || o.course_name,
          `Type: ${basketLabel}`,
          ...(o.credits_variable ? [`Credits: ${values.credits}`] : []),
          ...(conflicts.length > 0 ? [`Schedule conflict with ${conflictsText(conflicts)}.`] : []),
          "Submit Pending Changes to register.",
        ];
        const confirmed = await confirmAlert({
          title: `Add ${o.course_code} to Pending Changes?`,
          message: details.join("\n"),
          icon: Icon.PlusCircle,
          primaryAction: { title: "Add Course", style: Alert.ActionStyle.Default },
        });
        if (!confirmed) return false;

        activeToast = await showToast({ style: Toast.Style.Animated, title: `Adding ${o.course_code}` });
        const res = await api(roll).queueAdd(body);
        if (!res.ok) {
          await refuse(res.validation, activeToast);
          return false;
        }
        activeToast.style = Toast.Style.Success;
        activeToast.title = `Added ${o.course_code} to Pending Changes`;
        activeToast.message = "Submit Pending Changes to register";
        onQueued();
        pop();
        return true;
      } catch (e) {
        await activeToast.hide();
        if (e instanceof Error && slotRefusal(e)) setBlocked(true);
        else {
          if (
            replacement &&
            e instanceof Error &&
            (e.message.startsWith("Review Pending Changes") || e.message.startsWith("Registration has changed"))
          ) {
            pop();
            props.reviewChanges();
          }
          await showError(`Unable to add ${o.course_code}`, e);
        }
        return false;
      } finally {
        busy.current = false;
      }
    },
  });

  const progress = useRegistrationProgress(roll, period);
  const remove = replacement ? conflicts.flatMap((c) => (c.withOfferingId ? [c.withOfferingId] : [])) : [];
  const selected = baskets.find((b) => b.id === selection.basket);
  const suggested =
    !o.requires_backlog && progress.plan && progress.data
      ? suggestedType(progress.plan, progress.data, baskets, remove)
      : undefined;
  // Raycast can select the first item when the loading option disappears.
  const preferred = baskets.find((b) => b.id === suggested);
  const ordered = preferred ? [preferred, ...baskets.filter((b) => b !== preferred)] : baskets;
  const waiting = progress.loading && !o.requires_backlog && !selected;
  const basket = selected ?? (waiting ? undefined : ordered[0]);

  // Keep useForm's value and validation state in sync once the recommended/default type resolves.
  useEffect(() => {
    if (waiting || selected || !ordered[0]) return;
    setValue("basket", ordered[0].id);
    setValidationError("basket", undefined);
  }, [waiting, selected, ordered[0]?.id]);

  if (blocked) {
    const slot = slotName(o.slot_code);
    const location = slot ? `slot ${slot}` : "this time slot";
    const occupied = overlaps.map(
      (c) => `**${courseLabel(c.withName, c.withCode)}**${c.pendingDropId ? " · Drop pending" : ""}`,
    );
    const markdown = [
      `## ${courseLabel(o.course_name, o.course_code)} wasn’t added`,
      occupied.length
        ? `Disha still shows ${location} as occupied.`
        : `Disha reports a conflict in ${location}. Review your registration for recent changes.`,
      ...occupied,
      pending.length
        ? `**Submitting now could drop ${pending.join(", ")} without adding ${o.course_code}.**`
        : replacement
          ? "No replacement was submitted."
          : undefined,
    ]
      .filter(Boolean)
      .join("\n\n");
    return (
      <Detail
        navigationTitle="Schedule Conflict"
        markdown={markdown}
        actions={
          <ActionPanel>
            <Action
              title={pending.length ? "Review Pending Changes" : "Review Registration"}
              icon={Icon.List}
              onAction={() => {
                pop();
                props.reviewChanges();
              }}
            />
            <Action.OpenInBrowser url={web.registration} />
          </ActionPanel>
        }
      />
    );
  }

  return (
    <Form
      isLoading={isLoading || waiting}
      navigationTitle={replacement && !pendingOnly ? `Replace with ${o.course_code}` : `Add ${o.course_code}`}
      searchBarAccessory={<Form.LinkAccessory target={web.registration} text="Open in Browser" />}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={replacement && !pendingOnly ? replaceTitle : "Add Course"}
            icon={replacement && !pendingOnly ? Icon.Switch : Icon.PlusCircle}
            onSubmit={handleSubmit}
          />
          <DegreeAction roll={roll} period={period} />
          {error && <Action title="Reload Types" icon={Icon.ArrowClockwise} onAction={revalidate} />}
        </ActionPanel>
      }
    >
      <Form.Description title="Course" text={`${o.course_name} (${o.course_code})`} />
      {replacement ? (
        <Form.Description
          title={pendingOnly ? (pending.length === 1 ? "Pending Drop" : "Pending Drops") : "Changes"}
          text={changes.join("\n")}
        />
      ) : (
        conflicts.length > 0 && (
          <Form.Description title="Schedule Conflict" text={`Overlaps with ${conflictsText(conflicts)}.`} />
        )
      )}
      <Form.Dropdown
        title="Type"
        placeholder={error && !data ? "Types Unavailable" : undefined}
        storeValue={false}
        {...itemProps.basket}
        value={basket?.id ?? ""}
      >
        {waiting && <Form.Dropdown.Item value="" title="Choose Type" />}
        {ordered.map((b) => (
          <Form.Dropdown.Item key={b.id} value={b.id} title={shortType(b.label)} />
        ))}
      </Form.Dropdown>
      {o.credits_variable && (
        <Form.TextField
          title="Credits"
          placeholder={o.min_credits != null && o.max_credits != null ? `${o.min_credits}–${o.max_credits}` : "3"}
          {...itemProps.credits}
        />
      )}
      {isLoading && !basket ? (
        <Form.Description title="Degree Progress" text="Loading course types…" />
      ) : !basket ? (
        progress.plan ? (
          <Form.Description
            title="Degree Progress"
            text={progress.message ?? (error ? "Types unavailable" : "Choose a type")}
          />
        ) : null
      ) : (
        <Impact
          progress={progress}
          candidate={{
            action: "add",
            course_code: o.course_code,
            offering_id: o.offering_id,
            basket_id: bucketOf(basket.id) ? basket.id : basket.label,
            credits: o.credits_variable ? Number(selection.credits) : o.credits,
          }}
          remove={remove}
        />
      )}
      {o.course_name_variable && (
        <Form.TextField title="Title" placeholder="Title of your project or thesis" {...itemProps.title} />
      )}
    </Form>
  );
}
