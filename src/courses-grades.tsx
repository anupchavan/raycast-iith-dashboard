import { DegreeAction, DegreeRow, useCreditTable } from "./components/DegreeProgress";
import {
  Action,
  ActionPanel,
  Color,
  Detail,
  Icon,
  Keyboard,
  LaunchType,
  List,
  launchCommand,
  showToast,
} from "@raycast/api";
import { icons } from "./lib/icons";
import { showFailureToast, useCachedState } from "@raycast/utils";
import { useRef, useState } from "react";
import { Authenticated, useProfile } from "./components/Authenticated";
import { FacultyActions } from "./components/FacultyActions";
import { CommonActions, CopyCourseActions, CopyCourseCodeAction } from "./components/common";
import { CourseDetail, CourseDetailScreen } from "./components/CourseDetail";
import { web } from "./lib/api";
import { courseType } from "./lib/course-type";
import { errorMessage } from "./lib/errors";
import {
  courseCategory,
  courseInstructors,
  courseName,
  creditsShort,
  creditsText,
  formatDateTime,
  plural,
  roomName,
  slotName,
} from "./lib/format";
import {
  AcademicSummary,
  GradedCourse,
  Semester,
  academicSummaryMarkdown,
  academicSummaryText,
  buildAcademicSummary,
  gradePoint,
  loadCoursesAndGrades,
  mainDegree,
} from "./lib/grades";
import { useDisha } from "./lib/hooks";
import { periodTitle } from "./lib/periods";
import { MyCourse } from "./lib/types";

const VIEW_ALL = "view:all";
const VIEW_GRADED = "view:graded";

export default function Command() {
  return (
    <Authenticated>
      <CoursesAndGrades />
    </Authenticated>
  );
}

function semesterSubtitle(s: Semester): string | undefined {
  if (s.started && s.visible && s.sgpa !== undefined) {
    const main = mainDegree(s.courses);
    if (main.credits < s.credits) {
      return `Main degree SGPA ${main.gpa?.toFixed(2) ?? "–"} · All courses ${s.sgpa.toFixed(2)}`;
    }
    // Mid-semester only some credits are graded; say so, or the header disagrees with the rows below.
    const graded =
      s.totalCredits > s.credits ? `${s.credits} of ${s.totalCredits} cr toward GPA` : creditsShort(s.credits);
    return `SGPA ${s.sgpa.toFixed(2)} · ${graded}`;
  }
  const count = s.registeredCourses.length || s.courses.length;
  if (!count) return undefined;
  return `${plural(count, "course")} · ${creditsShort(s.totalCredits)}`;
}

function gradeAccessory(letter: string): List.Item.Accessory {
  const pts = gradePoint(letter);
  const tooltip = pts === undefined ? "Not counted in GPA" : `${pts} grade points`;
  return { text: { value: letter, color: Color.PrimaryText }, tooltip };
}

function openFeedbackFor(period: string) {
  launchCommand({
    name: "course-feedback",
    type: LaunchType.UserInitiated,
    context: { period },
  }).catch((e) => showFailureToast(e, { title: "Unable to open Course Feedback" }));
}

function CoursesAndGrades() {
  const { roll } = useProfile();
  const forceRefresh = useRef(false);
  const {
    data,
    isLoading,
    error,
    revalidate: reload,
  } = useDisha(
    async function loadGradesView(account: string) {
      const force = forceRefresh.current;
      forceRefresh.current = false;
      return loadCoursesAndGrades(account, force);
    },
    [roll],
    {
      failureTitle: "Unable to load courses and grades",
      onData: ({ savedCoursesAt }) => {
        if (savedCoursesAt) {
          void showToast({
            title: "Using Saved Courses",
            message: formatDateTime(new Date(savedCoursesAt).toISOString()),
          });
        }
      },
    },
  );
  function revalidate() {
    forceRefresh.current = true;
    return reload();
  }
  const [filter, setFilter] = useState(VIEW_GRADED);
  const [showsDetail, setShowsDetail] = useCachedState("courses-grades-detail", false);

  const courses = data?.courses ?? [];
  const allSemesters = data?.semesters ?? [];
  const creditTable = useCreditTable(roll, data);
  const summary = buildAcademicSummary(courses, allSemesters);

  const typeNames = [
    ...new Set(courses.map((c) => courseType(courseCategory(c)).label).filter(Boolean)),
  ].sort() as string[];
  const periodList = allSemesters.map((s) => s.period);

  const filterSemester = filter.startsWith("period:") ? filter.slice("period:".length) : undefined;
  const filterType = filter.startsWith("type:") ? filter.slice("type:".length) : undefined;
  const gradedOnly = filter === VIEW_GRADED;

  const visibleSemesters = allSemesters.filter((s) => {
    if (filterSemester && s.period !== filterSemester) return false;
    // A semester counts as graded once any of its courses has a declared grade, even mid-semester.
    if (gradedOnly) return s.started && (!s.loaded || s.courses.length > 0 || !s.visible);
    return true;
  });

  const showOverall = summary.cgpa !== undefined && !filterSemester && !filterType;
  const showOverallSection =
    !!data && !filterSemester && !filterType && courses.length > 0 && (showOverall || visibleSemesters.length > 0);
  const hasAnyItems =
    showOverallSection ||
    visibleSemesters.some(
      (s) => s.registeredCourses.length > 0 || s.courses.length > 0 || (s.started && (!s.loaded || !s.visible)),
    );
  const toggleDetailAction = (
    <Action
      title={showsDetail ? "Hide Inline Details" : "Show Inline Details"}
      icon={Icon.AppWindowSidebarRight}
      shortcut={Keyboard.Shortcut.Common.ToggleQuickLook}
      onAction={() => setShowsDetail(!showsDetail)}
    />
  );

  return (
    <List
      isLoading={isLoading}
      isShowingDetail={showsDetail && hasAnyItems}
      searchBarPlaceholder="Search courses, codes, instructors, or grades"
      filtering={{ keepSectionOrder: true }}
      actions={
        <ActionPanel>
          <Action.OpenInBrowser url={web.grades} />
          <CommonActions onRefresh={revalidate} />
        </ActionPanel>
      }
      searchBarAccessory={
        <List.Dropdown tooltip="Filter Courses & Grades" value={filter} onChange={setFilter}>
          <List.Dropdown.Section title="Views">
            <List.Dropdown.Item title="Graded Semesters" value={VIEW_GRADED} />
            <List.Dropdown.Item title="All Semesters" value={VIEW_ALL} />
          </List.Dropdown.Section>
          {periodList.length > 0 && (
            <List.Dropdown.Section title="Semester">
              {periodList.map((p) => (
                <List.Dropdown.Item key={p} title={periodTitle(p)} value={`period:${p}`} />
              ))}
            </List.Dropdown.Section>
          )}
          {typeNames.length > 0 && (
            <List.Dropdown.Section title="Course Type">
              {typeNames.map((t) => (
                <List.Dropdown.Item key={t} title={t} value={`type:${t}`} />
              ))}
            </List.Dropdown.Section>
          )}
        </List.Dropdown>
      }
    >
      {!isLoading && !data && error && (
        <List.EmptyView
          icon={Icon.ExclamationMark}
          title="Unable to Load Courses & Grades"
          description={errorMessage(error)}
          actions={
            <ActionPanel>
              <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={revalidate} />
              <Action.OpenInBrowser url={web.grades} />
              <CommonActions />
            </ActionPanel>
          }
        />
      )}
      {data && !hasAnyItems && (
        <List.EmptyView
          icon={Icon.Book}
          title="No Courses or Grades"
          description="Disha has no courses or grades matching this filter."
          actions={
            <ActionPanel>
              {filter !== VIEW_ALL && (
                <Action title="Show All Semesters" icon={Icon.Tray} onAction={() => setFilter(VIEW_ALL)} />
              )}
              <Action.OpenInBrowser url={web.grades} />
              <CommonActions onRefresh={revalidate} />
            </ActionPanel>
          }
        />
      )}

      {showOverallSection && (
        <List.Section title="Overall">
          {showOverall && (
            <List.Item
              title={summary.separateGpas.length ? "Main Degree CGPA" : "CGPA"}
              subtitle={showsDetail ? undefined : `${plural(summary.semesterRows.length, "semester")}`}
              keywords={["cgpa", "gpa", "sgpa", "summary", "credits", "overall"]}
              accessories={
                showsDetail
                  ? undefined
                  : [
                      ...(summary.excludedSemesters
                        ? [
                            {
                              icon: Icon.Warning,
                              text: `Excludes ${plural(summary.excludedSemesters, "semester")}`,
                            },
                          ]
                        : []),
                      { text: { value: summary.cgpa!.toFixed(2), color: Color.PrimaryText }, tooltip: "CGPA" },
                      {
                        text: creditsShort(
                          summary.separateGpas.length ? summary.gradedCredits : summary.totalCompletedCredits,
                        ),
                        tooltip: `${creditsText(summary.totalCompletedCredits)} completed · ${creditsText(summary.gradedCredits)} toward CGPA`,
                      },
                    ]
              }
              detail={
                <List.Item.Detail
                  markdown={academicSummaryMarkdown(summary, creditTable?.compact, true)}
                  metadata={<SummaryMetadata summary={summary} variant="list" />}
                />
              }
              actions={
                <ActionPanel title={`CGPA ${summary.cgpa!.toFixed(2)}`}>
                  <Action.Push
                    title="Show Academic Summary"
                    icon={Icon.BarChart}
                    target={<AcademicSummaryScreen summary={summary} creditTable={creditTable?.full} />}
                  />
                  <Action.CopyToClipboard title="Copy CGPA" content={summary.cgpa!.toFixed(2)} />
                  <DegreeAction roll={roll} source={data} />
                  <ActionPanel.Section title="Copy">
                    <Action.CopyToClipboard
                      title="Copy Academic Summary"
                      content={academicSummaryText(summary)}
                      shortcut={Keyboard.Shortcut.Common.Copy}
                    />
                  </ActionPanel.Section>
                  <ActionPanel.Section title="View">{toggleDetailAction}</ActionPanel.Section>
                  <CommonActions url={web.grades} onRefresh={revalidate} />
                </ActionPanel>
              }
            />
          )}
          <DegreeRow
            roll={roll}
            source={data}
            detail={showsDetail}
            actions={
              <>
                <ActionPanel.Section title="View">{toggleDetailAction}</ActionPanel.Section>
                <CommonActions url={web.grades} onRefresh={revalidate} />
              </>
            }
          />
        </List.Section>
      )}

      {visibleSemesters.map((s) => {
        // Combine registered courses with declared/awaited grades so each course appears once cleanly.
        const gradeByCode = new Map<string, GradedCourse>(s.courses.map((g) => [g.code, g]));
        const awaitedCodes = new Set(s.awaited.map((a) => a.code));

        type Row = {
          key: string;
          code: string;
          name: string;
          credits?: number;
          course?: MyCourse;
          grade?: GradedCourse;
          awaited: boolean;
        };

        const rows: Row[] = [];
        const seen = new Set<string>();

        if (s.registeredCourses.length > 0) {
          for (const c of s.registeredCourses) {
            if (filterType && courseType(courseCategory(c)).label !== filterType) continue;
            seen.add(c.course_code);
            rows.push({
              key: c.id,
              code: c.course_code,
              name: courseName(c.course_name),
              credits: c.credits,
              course: c,
              grade: gradeByCode.get(c.course_code),
              awaited: awaitedCodes.has(c.course_code),
            });
          }
        }
        // Include any graded/awaited entry whose code wasn't in my-courses.
        for (const g of s.courses) {
          if (seen.has(g.code)) continue;
          if (filterType && courseType(courseCategory(g.course)).label !== filterType) continue;
          seen.add(g.code);
          rows.push({
            key: `${s.period}-${g.code}`,
            code: g.code,
            name: g.name,
            credits: g.credits,
            course: g.course,
            grade: g,
            awaited: false,
          });
        }
        for (const a of s.awaited) {
          if (!a.code || seen.has(a.code) || filterType) continue;
          seen.add(a.code);
          rows.push({
            key: `${s.period}-awaited-${a.code}`,
            code: a.code,
            name: a.name,
            awaited: true,
          });
        }

        const showStatusBanner = !filterType && s.started && (!s.loaded || !s.visible);
        if (rows.length === 0 && !showStatusBanner) return null;

        return (
          <List.Section
            key={s.period}
            title={periodTitle(s.period)}
            subtitle={filterType ? undefined : semesterSubtitle(s)}
          >
            {!filterType && s.started && !s.loaded && (
              <List.Item
                icon={{
                  value: icons.loadFailed,
                  tooltip: "Grades couldn't be loaded",
                }}
                title="Unable to Load Grades"
                subtitle={showsDetail ? undefined : "Refresh to try again"}
                detail={
                  <List.Item.Detail
                    markdown={`Grades for **${periodTitle(s.period)}** are unavailable. Refresh or open Disha.`}
                  />
                }
                actions={
                  <ActionPanel title={periodTitle(s.period)}>
                    <Action
                      title="Refresh"
                      icon={Icon.ArrowClockwise}
                      shortcut={Keyboard.Shortcut.Common.Refresh}
                      onAction={revalidate}
                    />
                    <Action.OpenInBrowser url={web.grades} />
                    <ActionPanel.Section title="View">{toggleDetailAction}</ActionPanel.Section>
                    <CommonActions />
                  </ActionPanel>
                }
              />
            )}
            {!filterType && s.started && s.loaded && !s.visible && (
              <List.Item
                icon={{
                  value: icons.gradesHidden,
                  tooltip:
                    s.feedbackBlocking > 0
                      ? "Grades hidden until feedback is submitted"
                      : "Grades are currently hidden in Disha",
                }}
                title="Grades Hidden"
                subtitle={
                  showsDetail
                    ? undefined
                    : s.feedbackBlocking > 0
                      ? `${plural(s.feedbackBlocking, "feedback form")} pending`
                      : "Not released in Disha"
                }
                detail={
                  <List.Item.Detail
                    markdown={
                      s.feedbackBlocking > 0
                        ? `Submit ${plural(s.feedbackBlocking, "feedback form")} to view your **${periodTitle(s.period)}** grades.`
                        : `Grades for **${periodTitle(s.period)}** are currently hidden in Disha.`
                    }
                  />
                }
                actions={
                  <ActionPanel title={periodTitle(s.period)}>
                    {s.feedbackBlocking > 0 && (
                      <Action
                        title="Fill Course Feedback"
                        icon={Icon.SpeechBubble}
                        onAction={() => openFeedbackFor(s.period)}
                      />
                    )}
                    <Action.OpenInBrowser url={s.feedbackBlocking > 0 ? web.feedback : web.grades} />
                    <ActionPanel.Section title="View">{toggleDetailAction}</ActionPanel.Section>
                    <CommonActions onRefresh={revalidate} />
                  </ActionPanel>
                }
              />
            )}
            {rows.map((r) => {
              const c = r.course;
              const slot = slotName(c?.slot);
              const people = courseInstructors(c);
              const category = courseCategory(c);
              const typeLabel = courseType(category).label;
              const rooms = c
                ? ([...new Set((c.slot_blocks ?? []).map((b) => roomName(b.location)).filter(Boolean))] as string[])
                : [];
              const letter = r.grade?.letter;
              // Same two columns on every row: grade (or a dash), then credits at the right edge, which is fixed width.
              const accessories: List.Item.Accessory[] | undefined = showsDetail
                ? undefined
                : [
                    letter
                      ? gradeAccessory(letter)
                      : { text: "–", tooltip: r.awaited ? "Grade not declared yet" : "No grade" },
                    {
                      text: r.credits ? creditsShort(r.credits) : "–",
                      tooltip: r.credits ? creditsText(r.credits) : undefined,
                    },
                  ];

              return (
                <List.Item
                  key={r.key}
                  title={r.name}
                  subtitle={showsDetail ? undefined : r.code}
                  keywords={[
                    r.code,
                    periodTitle(s.period),
                    ...(letter ? [letter] : []),
                    ...(category ? [category] : []),
                    ...(typeLabel && typeLabel !== category ? [typeLabel] : []),
                    ...people,
                    ...rooms,
                    ...(slot ? [slot] : []),
                  ]}
                  accessories={accessories}
                  detail={
                    c ? (
                      <CourseDetail course={c} grade={letter} awaited={r.awaited} showSemester={false} />
                    ) : (
                      <List.Item.Detail
                        markdown={`### ${r.name}`}
                        metadata={
                          <List.Item.Detail.Metadata>
                            <List.Item.Detail.Metadata.Label title="Course Code" text={r.code} />
                            {letter && <List.Item.Detail.Metadata.Label title="Grade" text={letter} />}
                            {r.awaited && (
                              <List.Item.Detail.Metadata.Label title="Grade" text="Awaited" icon={icons.awaited} />
                            )}
                          </List.Item.Detail.Metadata>
                        }
                      />
                    )
                  }
                  actions={
                    <ActionPanel title={`${r.code} · ${r.name}`}>
                      <Action.Push
                        title="Show Details"
                        icon={Icon.Sidebar}
                        target={
                          <CourseDetailScreen
                            course={c}
                            fallbackCode={r.code}
                            fallbackName={r.name}
                            grade={letter}
                            awaited={r.awaited}
                            portalUrl={letter ? web.grades : web.courses}
                          />
                        }
                      />
                      <CopyCourseCodeAction code={r.code} />
                      <CopyCourseActions
                        code={r.code}
                        name={r.name}
                        room={rooms[0]}
                        instructor={people.join(", ")}
                        grade={letter}
                        omitCode
                      />
                      <FacultyActions people={people} />
                      <ActionPanel.Section title="View">{toggleDetailAction}</ActionPanel.Section>
                      <DegreeAction roll={roll} source={data} />
                      <CommonActions url={letter ? web.grades : web.courses} onRefresh={revalidate} />
                    </ActionPanel>
                  }
                />
              );
            })}
          </List.Section>
        );
      })}
    </List>
  );
}

function SummaryMetadata({ summary, variant }: { summary: AcademicSummary; variant: "list" | "detail" }) {
  const Meta = variant === "list" ? List.Item.Detail.Metadata : Detail.Metadata;
  return (
    <Meta>
      <Meta.Label title="Credits Completed" text={String(summary.totalCompletedCredits)} />
      {summary.totalCompletedCredits !== summary.gradedCredits && (
        <Meta.Label title="Graded Credits (CGPA)" text={String(summary.gradedCredits)} />
      )}
      {summary.inProgressCredits > 0 && (
        <Meta.Label title="Credits in Progress" text={String(summary.inProgressCredits)} />
      )}
      {summary.gradeCounts.length > 0 && (
        <>
          <Meta.Separator />
          <Meta.TagList title="Grade Distribution">
            {summary.gradeCounts.map((g) => (
              <Meta.TagList.Item key={g.letter} text={`${g.letter} ${g.count}`} />
            ))}
          </Meta.TagList>
        </>
      )}
      <Meta.Separator />
      <Meta.Link title="Portal" target={web.grades} text="Open Grades in Disha" />
    </Meta>
  );
}

function AcademicSummaryScreen({ summary, creditTable }: { summary: AcademicSummary; creditTable?: string }) {
  return (
    <Detail
      navigationTitle="Academic Summary"
      markdown={academicSummaryMarkdown(summary, creditTable)}
      metadata={<SummaryMetadata summary={summary} variant="detail" />}
      actions={
        <ActionPanel title="Academic Summary">
          {summary.cgpa !== undefined && <Action.CopyToClipboard title="Copy CGPA" content={summary.cgpa.toFixed(2)} />}
          <Action.CopyToClipboard title="Copy Academic Summary" content={academicSummaryText(summary)} />
          <CommonActions url={web.grades} />
        </ActionPanel>
      }
    />
  );
}
