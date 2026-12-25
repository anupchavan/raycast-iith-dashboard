import { Action, ActionPanel, Icon, List } from "@raycast/api";
import { useEffect, useState } from "react";
import { web } from "../lib/api";
import { courseType } from "../lib/course-type";
import { errorMessage } from "../lib/errors";
import { cleanInstructorName, courseName, dateAccessory, formatShortDate, plural, toDate } from "../lib/format";
import { useDisha } from "../lib/hooks";
import { currentOrLast, periodTitle, sortPeriods } from "../lib/periods";
import { api, getProfile } from "../lib/session";
import { saveFeedbackDeadlines } from "../lib/deadlines-cache";
import { FeedbackItem } from "../lib/types";
import { icons } from "../lib/icons";
import { useProfile } from "./Authenticated";
import { CommonActions, CopyCourseActions, CopyCourseCodeAction } from "./common";
import { CourseDetailScreen } from "./CourseDetail";
import { FeedbackFormView } from "./FeedbackForm";

const opensLater = (i: FeedbackItem) => (toDate(i.feedback_opens_at)?.getTime() ?? 0) > Date.now();
const unrated = (i: FeedbackItem) => i.unrated_instructor_emp_ids?.length ?? 0;
/** Open, and either nothing submitted yet or some instructors still unrated. */
const canFill = (i: FeedbackItem) => i.feedback_open && (!i.submitted || unrated(i) > 0);
/** Completely submitted: submitted and zero unrated instructors left. */
const isFullySubmitted = (i: FeedbackItem) => i.submitted && unrated(i) === 0;

const timeOf = (iso: string | null | undefined) => toDate(iso)?.getTime() ?? Number.MAX_SAFE_INTEGER;
const by = (key: (i: FeedbackItem) => number) => (a: FeedbackItem, b: FeedbackItem) =>
  key(a) - key(b) || a.course_code.localeCompare(b.course_code);
const closesAt = (i: FeedbackItem) => timeOf(i.feedback_closes_at);
const opensAt = (i: FeedbackItem) => timeOf(i.feedback_opens_at);

function groupFeedback(items: FeedbackItem[]): { title: string; items: FeedbackItem[] }[] {
  const open = items.filter(canFill).sort(by(closesAt));
  const upcoming = items.filter((i) => !i.submitted && !i.feedback_open && opensLater(i)).sort(by(opensAt));
  // Anything submitted counts as submitted once the window is gone, even with an instructor unrated.
  const submitted = items.filter((i) => i.submitted && !canFill(i)).sort(by(() => 0));
  // Disha only knows about forms filled through Disha, so a closed unsubmitted form is "no record", not "missed".
  const noRecord = items
    .filter((i) => !i.submitted && !i.feedback_open && !opensLater(i))
    .sort(by((i) => -(toDate(i.feedback_closes_at)?.getTime() ?? 0)));
  return [
    { title: "Open", items: open },
    { title: "Upcoming", items: upcoming },
    { title: "Submitted", items: submitted },
    { title: "No Submission on Record", items: noRecord },
  ];
}

/** Instructor names for a row accessory, cut with an ellipsis when they would crowd the title. */
/** The first instructor in full and a count for the rest, so no name is cut mid-way. */
function shortNames(names: string[]): string {
  return names.length > 1 ? `${names[0]} +${names.length - 1}` : names[0];
}

/** A date that says what it is: "Closes Dec 20", "Opens Dec 28". */
function labelledDate(iso: string | null | undefined, verb: string): List.Item.Accessory | undefined {
  const d = toDate(iso);
  const acc = dateAccessory(iso, verb);
  return d && acc ? { text: `${verb} ${formatShortDate(d, new Date())}`, tooltip: acc.tooltip } : undefined;
}

function itemAccessories(i: FeedbackItem): List.Item.Accessory[] {
  // Two fixed columns: instructors still to rate, then the date that matters.
  const left = i.submitted && unrated(i) > 0 ? unrated(i) : 0;
  const progress: List.Item.Accessory = left
    ? { text: canFill(i) ? `${left} to rate` : `${left} unrated`, tooltip: `Instructors still to rate: ${left}` }
    : { text: "" };
  const when = canFill(i)
    ? labelledDate(i.feedback_closes_at, "Closes")
    : i.submitted
      ? undefined
      : opensLater(i)
        ? labelledDate(i.feedback_opens_at, "Opens")
        : labelledDate(i.feedback_closes_at, "Closed");
  return [progress, when ?? { text: "–", tooltip: "No date" }];
}

/** One line for the course screen: where this form stands and who is still unrated. */
function feedbackNote(i: FeedbackItem, names: string[]): string {
  const state = canFill(i)
    ? i.submitted
      ? `Open, ${plural(unrated(i), "instructor")} still to rate.`
      : "Open for feedback."
    : isFullySubmitted(i)
      ? "Feedback submitted."
      : opensLater(i)
        ? "Not open yet."
        : i.submitted
          ? "Submitted. The window has closed."
          : "Closed. Disha has no submission on record.";
  const mandatory = i.mandatory ? "Grades for this semester depend on it." : "Optional: grades do not depend on it.";
  const who = names.length ? `\n\n**${names.length > 1 ? "Instructors" : "Instructor"}:** ${names.join(", ")}` : "";
  return `*${state} ${mandatory}*${who}`;
}

export function CourseFeedbackView(props: { initialPeriod?: string; navigationTitle?: string }) {
  const { initialPeriod, navigationTitle } = props;
  const { roll } = useProfile();
  const [picked, setPicked] = useState<string | undefined>(initialPeriod);

  const periodsQuery = useDisha((r: string) => api(r).feedbackPeriods(), [roll], {
    failureTitle: "Unable to load course feedback",
  });
  const periods = sortPeriods((periodsQuery.data ?? []).map((p) => p.period_name));
  const defaultPeriod = currentOrLast(periods) ?? "";
  const period = picked && (periods.length === 0 || periods.includes(picked)) ? picked : defaultPeriod;

  const pending = useDisha((r: string, p: string) => api(r).feedbackPending(p), [roll, period], {
    execute: !!period,
    failureTitle: "Unable to load course feedback",
  });
  useEffect(() => {
    if (pending.data && defaultPeriod && pending.data.period_name === defaultPeriod && getProfile()?.roll === roll) {
      saveFeedbackDeadlines(pending.data.period_name, pending.data.items);
    }
  }, [pending.data, defaultPeriod, roll]);
  const items = pending.data?.period_name === period ? pending.data.items : [];
  const hasLoadedPeriod = (period === "" && periodsQuery.data !== undefined) || pending.data?.period_name === period;

  // keepPreviousData leaves the last semester's data in place, so judge failure by the period asked for.
  const loadFailed =
    (periodsQuery.error && !periodsQuery.data) || (!!pending.error && pending.data?.period_name !== period);
  const refreshAll = () => {
    periodsQuery.revalidate();
    pending.revalidate();
  };

  const fillAction = (i: FeedbackItem) => (
    <Action.Push
      title="Fill Feedback"
      icon={Icon.Pencil}
      target={<FeedbackFormView roll={roll} offeringId={i.offering_id} onSubmitted={pending.revalidate} />}
    />
  );

  return (
    <List
      isLoading={periodsQuery.isLoading || pending.isLoading}
      navigationTitle={navigationTitle}
      searchBarPlaceholder="Search courses or instructors"
      filtering={{ keepSectionOrder: true }}
      searchBarAccessory={
        periods.length > 1 ? (
          <List.Dropdown tooltip="Select Semester" value={period} onChange={(v) => v && setPicked(v)}>
            {periods.map((p) => (
              <List.Dropdown.Item key={p} title={periodTitle(p)} value={p} />
            ))}
          </List.Dropdown>
        ) : undefined
      }
    >
      {loadFailed && (
        <List.EmptyView
          icon={Icon.ExclamationMark}
          title="Unable to Load Course Feedback"
          description={errorMessage(periodsQuery.error ?? pending.error)}
          actions={
            <ActionPanel>
              <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={refreshAll} />
              <CommonActions url={web.feedback} />
            </ActionPanel>
          }
        />
      )}

      {!loadFailed && hasLoadedPeriod && items.length === 0 && (
        <List.EmptyView
          icon={Icon.SpeechBubble}
          title="No Feedback Forms"
          description={
            period ? `Disha has no feedback forms for ${periodTitle(period)}.` : "Disha has no feedback forms yet."
          }
          actions={
            <ActionPanel>
              <Action.OpenInBrowser url={web.feedback} />
              <CommonActions onRefresh={refreshAll} />
            </ActionPanel>
          }
        />
      )}

      {groupFeedback(items).map((g) =>
        g.items.length ? (
          <List.Section key={g.title} title={g.title} subtitle={String(g.items.length)}>
            {g.items.map((i) => {
              const names = i.faculty.map((f) => cleanInstructorName(f.name)).filter((n): n is string => !!n);
              return (
                <List.Item
                  key={i.offering_id}
                  title={courseName(i.course_name)}
                  subtitle={i.course_code}
                  keywords={[i.course_code, ...names.flatMap((n) => n.split(/\s+/))]}
                  accessories={[
                    i.mandatory ? { text: "" } : { text: "Optional", tooltip: "Grades do not depend on this form" },
                    names.length
                      ? {
                          icon: names.length > 1 ? icons.instructors : icons.instructor,
                          text: shortNames(names),
                          tooltip: names.join(", "),
                        }
                      : { icon: icons.instructor, text: "–", tooltip: "No instructor listed" },
                    ...itemAccessories(i),
                  ]}
                  actions={
                    <ActionPanel title={i.course_code}>
                      {canFill(i) && fillAction(i)}
                      <Action.Push
                        title="Show Course Details"
                        icon={Icon.Sidebar}
                        target={
                          <CourseDetailScreen
                            fallbackCode={i.course_code}
                            fallbackName={courseName(i.course_name)}
                            fallbackType={courseType(i.course_type).label}
                            fallbackInstructors={names}
                            note={feedbackNote(i, names)}
                            portalUrl={web.feedback}
                            actions={canFill(i) ? fillAction(i) : undefined}
                          />
                        }
                      />
                      <CopyCourseCodeAction code={i.course_code} />
                      <CopyCourseActions
                        name={courseName(i.course_name)}
                        instructor={names.join(", ") || undefined}
                        omitCode
                      />
                      <CommonActions url={web.feedback} onRefresh={refreshAll} />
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
