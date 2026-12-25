import { ActionPanel, Detail, List } from "@raycast/api";
import { descriptionMarkdown } from "../lib/descriptions";
import { icons } from "../lib/icons";
import { ReactNode } from "react";
import { web } from "../lib/api";
import { courseType } from "../lib/course-type";
import {
  classTime,
  courseCategory,
  courseInstructors,
  courseName,
  formatDateTime,
  roomName,
  segmentsText,
  slotName,
} from "../lib/format";
import { gradePoint } from "../lib/grades";
import { periodTitle } from "../lib/periods";
import { MyCourse } from "../lib/types";
import { deadlines } from "../lib/windows";
import { CommonActions, CopyCourseActions, CopyCourseCodeAction } from "./common";
import { FacultyActions } from "./FacultyActions";

const { Metadata: ListMetadata } = List.Item.Detail;

function courseFacts(c: MyCourse, showDeadlines: boolean) {
  const type = courseType(courseCategory(c));
  const people = courseInstructors(c);
  const times = [
    ...new Set(
      (c.slot_blocks ?? [])
        .flatMap((b) => (b.time_range ?? "").split(";"))
        .filter((t) => /\d/.test(t))
        .map((t) => classTime(t)),
    ),
  ];
  const rooms = [...new Set((c.slot_blocks ?? []).map((b) => roomName(b.location)).filter(Boolean))] as string[];
  const slot = slotName(c.slot);
  const segments = segmentsText(c.segment_code);
  const dates = showDeadlines ? deadlines(c.windows) : [];

  const status = (c.registration_status ?? "").trim();
  const unusual = [
    ...new Set([
      status && !/^registered$/i.test(status) ? status : undefined,
      c.is_backlog ? "Backlog" : undefined,
      c.registration_type && c.registration_type !== "Regular" ? c.registration_type : undefined,
    ]),
  ].filter(Boolean) as string[];

  return { type, people, times, rooms, slot, segments, dates, unusual };
}

/**
 * Inline split-pane detail for a registered course. Renders the full course name in Markdown so
 * long titles truncated in the narrow left pane remain completely readable.
 */
export function CourseDetail(props: {
  course: MyCourse;
  grade?: string;
  awaited?: boolean;
  showSemester?: boolean;
  showDeadlines?: boolean;
}) {
  const { course: c, grade, awaited, showSemester = true, showDeadlines = false } = props;
  const { type, people, times, rooms, slot, segments, dates, unusual } = courseFacts(c, showDeadlines);
  const pts = grade ? gradePoint(grade) : undefined;
  const title = courseName(c.course_name);

  return (
    <List.Item.Detail
      markdown={[`### ${title}`, descriptionMarkdown(c.course_code)].filter(Boolean).join("\n\n")}
      metadata={
        <ListMetadata>
          <ListMetadata.Label title="Course Code" text={c.course_code} />
          {grade && <ListMetadata.Label title="Grade" text={pts !== undefined ? `${grade} (${pts} pts)` : grade} />}
          {!grade && awaited && <ListMetadata.Label title="Grade" text="Awaited" icon={icons.awaited} />}
          {type.label && <ListMetadata.Label title="Type" text={type.label} />}
          <ListMetadata.Label title="Credits" text={String(c.credits)} />
          {people.length > 0 && (
            <ListMetadata.Label title={people.length > 1 ? "Instructors" : "Instructor"} text={people.join(", ")} />
          )}
          {showSemester && <ListMetadata.Label title="Semester" text={periodTitle(c.period_name)} />}
          {(slot || segments || times.length > 0 || rooms.length > 0) && <ListMetadata.Separator />}
          {slot && <ListMetadata.Label title="Slot" text={slot} />}
          {segments && <ListMetadata.Label title="Segments" text={segments} />}
          {times.map((t) => (
            <ListMetadata.Label key={t} title="Class" text={t} />
          ))}
          {rooms.length > 0 && <ListMetadata.Label title="Room" text={rooms.join(", ")} />}
          {dates.length > 0 && <ListMetadata.Separator />}
          {dates.map((d) => (
            <ListMetadata.Label key={d.title} title={d.title} text={formatDateTime(d.at)} />
          ))}
          {unusual.length > 0 && (
            <>
              <ListMetadata.Separator />
              <ListMetadata.Label title="Registration" text={unusual.join(", ")} />
            </>
          )}
        </ListMetadata>
      }
    />
  );
}

/**
 * Pushed full-screen Detail view for a course, shared by every command. The caller passes the actions
 * that make sense where it was opened (such as Drop Course in Register for Courses) as `actions`
 * (shown first) and `destructiveActions` (shown last, before Log Out).
 */
export function CourseDetailScreen(props: {
  course?: MyCourse;
  actions?: ReactNode;
  destructiveActions?: ReactNode;
  /** A line of Markdown under the title, such as "Queued in your draft, not submitted yet." */
  note?: string;
  fallbackCredits?: number | null;
  fallbackCode?: string;
  fallbackName?: string;
  fallbackRoom?: string;
  fallbackTimes?: string[];
  /** Facts for a course that isn't registered yet, such as a queued add, read from the catalog. */
  fallbackType?: string;
  fallbackSlot?: string;
  fallbackSegments?: string;
  fallbackInstructors?: string[];
  grade?: string;
  awaited?: boolean;
  portalUrl?: string;
}) {
  const { course: c, fallbackCode, fallbackName, fallbackRoom, fallbackTimes, grade, awaited, portalUrl } = props;
  const {
    actions,
    destructiveActions,
    note,
    fallbackCredits,
    fallbackType,
    fallbackSlot,
    fallbackSegments,
    fallbackInstructors,
  } = props;
  const code = c?.course_code ?? fallbackCode ?? "";
  const title = courseName(c?.course_name ?? fallbackName) || code;
  const facts = c ? courseFacts(c, false) : undefined;
  const people = facts?.people.length ? facts.people : (fallbackInstructors ?? []);
  const times = facts?.times.length ? facts.times : (fallbackTimes ?? []);
  const type = facts?.type.label ?? fallbackType;
  const slot = facts?.slot ?? fallbackSlot;
  const segments = facts?.segments ?? fallbackSegments;
  const rooms = facts?.rooms.length ? facts.rooms : fallbackRoom ? [fallbackRoom] : [];
  const pts = grade ? gradePoint(grade) : undefined;
  const url = portalUrl ?? web.courses;

  const mdLines = [`# ${title}`, ""];
  if (note) mdLines.push(note, "");
  // The schedule comes before the description, so a long description can't push it out of view.
  if (times.length > 0) {
    mdLines.push("## Class Schedule", "");
    for (const t of times) mdLines.push(`- ${t}`);
    mdLines.push("");
  }
  const about = descriptionMarkdown(code);
  // Raycast has no muted text, so italics mark the missing description.
  if (about) mdLines.push("## About This Course", "", about, "");
  else if (code) mdLines.push("## About This Course", "", "_No description available._", "");

  return (
    <Detail
      navigationTitle={code || title}
      markdown={mdLines.join("\n")}
      metadata={
        <Detail.Metadata>
          {code && <Detail.Metadata.Label title="Course Code" text={code} />}
          {grade && <Detail.Metadata.Label title="Grade" text={pts !== undefined ? `${grade} (${pts} pts)` : grade} />}
          {!grade && awaited && <Detail.Metadata.Label title="Grade" text="Awaited" icon={icons.awaited} />}
          {type && <Detail.Metadata.Label title="Type" text={type} />}
          {!!people.length && (
            <Detail.Metadata.Label title={people.length > 1 ? "Instructors" : "Instructor"} text={people.join(", ")} />
          )}
          {(c || fallbackCredits != null) && (
            <Detail.Metadata.Label title="Credits" text={String(c ? c.credits : (fallbackCredits ?? 0))} />
          )}
          {c?.period_name && <Detail.Metadata.Label title="Semester" text={periodTitle(c.period_name)} />}
          {(slot || segments || rooms.length > 0) && <Detail.Metadata.Separator />}
          {slot && <Detail.Metadata.Label title="Slot" text={slot} />}
          {segments && <Detail.Metadata.Label title="Segments" text={segments} />}
          {rooms.length > 0 && <Detail.Metadata.Label title="Room" text={rooms.join(", ")} />}
          {facts && facts.unusual.length > 0 && (
            <>
              <Detail.Metadata.Separator />
              <Detail.Metadata.Label title="Registration" text={facts.unusual.join(", ")} />
            </>
          )}
          <Detail.Metadata.Separator />
          <Detail.Metadata.Link title="Portal" target={url} text="Open in Disha" />
        </Detail.Metadata>
      }
      actions={
        <ActionPanel title={code || title}>
          {actions}
          {code && <CopyCourseCodeAction code={code} />}
          <CopyCourseActions
            code={code}
            name={title}
            room={rooms[0]}
            instructor={people.join(", ") || undefined}
            grade={grade}
            omitCode
          />
          <FacultyActions people={people} />
          {destructiveActions && <ActionPanel.Section>{destructiveActions}</ActionPanel.Section>}
          <CommonActions url={url} />
        </ActionPanel>
      }
    />
  );
}
