import {
  Action,
  ActionPanel,
  Alert,
  Detail,
  Form,
  Icon,
  Toast,
  confirmAlert,
  showToast,
  useNavigation,
} from "@raycast/api";
import { FormValidation, useForm } from "@raycast/utils";
import { Fragment, useRef } from "react";
import { web } from "../lib/api";
import { errorMessage, showError } from "../lib/errors";
import { cleanInstructorName, courseName } from "../lib/format";
import { useDisha } from "../lib/hooks";
import { api } from "../lib/session";
import { FeedbackSubmission, LikertQuestion } from "../lib/types";
import { CommonActions } from "./common";

type Values = Record<string, string>;

/**
 * Disha's two-part feedback form: ratings and remarks for the course, then the same for each
 * instructor. Disha accepts a submission covering only some instructors; the rest can be rated
 * later while feedback remains open.
 */
export function FeedbackFormView(props: { roll: string; offeringId: string; onSubmitted: () => void }) {
  const { roll, offeringId, onSubmitted } = props;
  const { pop } = useNavigation();
  const busy = useRef(false);

  // Cached so a previously opened form draws immediately; Disha validates window state on submit.
  const {
    data: form,
    error,
    isLoading,
    revalidate,
    mutate,
  } = useDisha((r: string, o: string) => api(r).feedbackForm(o), [roll, offeringId], {
    failureTitle: "Unable to load the feedback form",
  });

  // After a partial submission Disha only wants the remaining unrated instructors.
  const addingInstructors = form?.submitted === true && form.can_rate_more === true;
  const unrated = form?.unrated_instructor_emp_ids;
  const faculty = (form?.faculty ?? []).filter((f) => !addingInstructors || !unrated || unrated.includes(f.emp_id));
  const courseQuestions = addingInstructors ? [] : (form?.template.course.questions ?? []);
  const instructorQuestions = form?.template.instructor.questions ?? [];

  const tooLong = (max?: number) => (value?: string) =>
    max && (value?.length ?? 0) > max ? `At most ${max} characters` : undefined;
  const courseMax = form?.template.course.comments.max_length;
  const instructorMax = form?.template.instructor.comments.max_length;

  const { handleSubmit, itemProps } = useForm<Values>({
    validation: {
      ...Object.fromEntries(courseQuestions.map((q) => [`c.${q.id}`, FormValidation.Required])),
      ...(form && !addingInstructors
        ? { courseRemarks: (v?: string) => (v?.trim() ? tooLong(courseMax)(v) : "The item is required") }
        : {}),
      ...Object.fromEntries(faculty.map((f) => [`r.${f.emp_id}`, tooLong(instructorMax)])),
    },
    async onSubmit(values) {
      if (!form || busy.current) return false;

      // An instructor counts only when every rating and remarks are filled. Untouched ones may be skipped.
      const done: FeedbackSubmission["instructors"] = [];
      const skipped: string[] = [];
      // Report half-filled instructors in a toast instead of locking form fields with sticky errors.
      const unfinished: string[] = [];

      for (const f of faculty) {
        const displayName = cleanInstructorName(f.name) ?? "Instructor";
        const ids = instructorQuestions.map((q) => `i.${f.emp_id}.${q.id}`);
        const remarks = values[`r.${f.emp_id}`]?.trim() ?? "";
        const untouched = ids.every((id) => !values[id]) && !remarks;
        if (untouched && faculty.length > 1) {
          skipped.push(displayName);
          continue;
        }
        if (ids.some((id) => !values[id]) || !remarks) {
          unfinished.push(displayName);
          continue;
        }
        done.push({
          emp_id: f.emp_id,
          answers: Object.fromEntries(instructorQuestions.map((q) => [q.id, Number(values[`i.${f.emp_id}.${q.id}`])])),
          comments: remarks,
        });
      }

      if (unfinished.length) {
        await showToast({
          style: Toast.Style.Failure,
          title: "Ratings or remarks missing",
          message: unfinished.join(", "),
        });
        return false;
      }
      if (faculty.length > 0 && done.length === 0) {
        await showToast({ style: Toast.Style.Failure, title: "Rate at least one instructor" });
        return false;
      }

      const confirmed = await confirmAlert({
        title: `Submit Feedback for ${form.course_code}?`,
        message:
          (skipped.length ? `${skipped.join(", ")} will be left unrated for now.\n\n` : "") +
          "Feedback is anonymous and cannot be edited after you submit.",
        icon: Icon.SpeechBubble,
        primaryAction: { title: "Submit", style: Alert.ActionStyle.Default },
      });
      if (!confirmed) return false;

      busy.current = true;
      const toast = await showToast({ style: Toast.Style.Animated, title: "Submitting Feedback" });
      try {
        // When only rating remaining instructors, the portal resends neutral course values that Disha ignores.
        const body: FeedbackSubmission = addingInstructors
          ? {
              course_answers: Object.fromEntries(form.template.course.questions.map((q) => [q.id, 3])),
              course_comments: "Previously submitted.",
              instructors: done,
            }
          : {
              course_answers: Object.fromEntries(courseQuestions.map((q) => [q.id, Number(values[`c.${q.id}`])])),
              course_comments: values.courseRemarks.trim(),
              instructors: done,
            };
        await mutate(api(roll).submitFeedback(form.offering_id, body), {
          optimisticUpdate: (prev) => {
            if (!prev) return prev;
            const ratedNow = new Set(done.map((d) => d.emp_id));
            const remaining = (prev.unrated_instructor_emp_ids ?? prev.faculty.map((f) => f.emp_id)).filter(
              (id) => !ratedNow.has(id),
            );
            return {
              ...prev,
              submitted: true,
              can_rate_more: remaining.length > 0,
              unrated_instructor_emp_ids: remaining,
            };
          },
        });
        toast.style = Toast.Style.Success;
        toast.title = "Submitted Feedback";
        toast.message = form.course_code;
        onSubmitted();
        pop();
        return true;
      } catch (e) {
        await toast.hide();
        await showError("Unable to submit feedback", e);
        return false;
      } finally {
        busy.current = false;
      }
    },
  });

  if (error && !form) {
    return (
      <Detail
        navigationTitle="Course Feedback"
        markdown={`# Unable to Load Feedback Form\n\n${errorMessage(error)}`}
        actions={
          <ActionPanel>
            <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={revalidate} />
            <CommonActions url={web.feedback} />
          </ActionPanel>
        }
      />
    );
  }

  if (form && form.submitted && !form.can_rate_more) {
    return (
      <Detail
        navigationTitle={form.course_code}
        markdown={`# Feedback Already Submitted\n\nYou have already completed feedback for **${form.course_code} — ${courseName(form.course_name)}**.`}
        actions={
          <ActionPanel>
            <CommonActions url={web.feedback} />
          </ActionPanel>
        }
      />
    );
  }

  if (form && !form.feedback_open) {
    return (
      <Detail
        navigationTitle={form.course_code}
        markdown={`# Feedback Closed\n\nFeedback for **${form.course_code} — ${courseName(form.course_name)}** is not currently open.`}
        actions={
          <ActionPanel>
            <CommonActions url={web.feedback} />
          </ActionPanel>
        }
      />
    );
  }

  return (
    <Form
      isLoading={isLoading}
      navigationTitle={form ? `${form.course_code} Feedback` : "Course Feedback"}
      searchBarAccessory={<Form.LinkAccessory target={web.feedback} text="Open in Disha" />}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Submit Feedback" icon={Icon.SpeechBubble} onSubmit={handleSubmit} />
        </ActionPanel>
      }
    >
      {form && (
        <>
          <Form.Description title={form.course_code} text={courseName(form.course_name)} />
          {!addingInstructors && (
            <>
              {courseQuestions.map((q, idx) => (
                <Rating key={q.id} index={idx + 1} question={q} {...itemProps[`c.${q.id}`]} />
              ))}
              <Form.Separator />
              <Form.TextArea
                title={form.template.course.comments.label || "Course Remarks"}
                placeholder={
                  courseMax ? `Up to ${courseMax} characters` : "What worked well, and what could be improved?"
                }
                {...itemProps.courseRemarks}
              />
            </>
          )}
          {faculty.map((f) => {
            const name = cleanInstructorName(f.name) ?? "Instructor";
            return (
              <Fragment key={f.emp_id}>
                <Form.Separator />
                <Form.Description title={faculty.length > 1 ? "Instructor (Optional)" : "Instructor"} text={name} />
                {instructorQuestions.map((q, idx) => (
                  <Rating key={q.id} index={idx + 1} question={q} {...itemProps[`i.${f.emp_id}.${q.id}`]} />
                ))}
                <Form.Separator />
                <Form.TextArea
                  title={form.template.instructor.comments.label || "Instructor Remarks"}
                  placeholder={instructorMax ? `Up to ${instructorMax} characters` : undefined}
                  {...itemProps[`r.${f.emp_id}`]}
                />
              </Fragment>
            );
          })}
        </>
      )}
    </Form>
  );
}

/**
 * One Likert statement and its options. Raycast dropdowns always show a selection, so an explicit
 * "Select a Rating" empty item prevents accidental default ratings.
 */
function Rating({ index, question, ...item }: { index: number; question: LikertQuestion } & Form.ItemProps<string>) {
  return (
    <>
      {/* A line above each question keeps each statement with its own rating. */}
      <Form.Separator />
      <Form.Description title={`Question ${index}`} text={question.text} />
      <Form.Dropdown title="Your Rating" {...item}>
        <Form.Dropdown.Item value="" title="Select a Rating" />
        {question.options.map((o) => (
          <Form.Dropdown.Item key={o.value} value={String(o.value)} title={o.label} />
        ))}
      </Form.Dropdown>
    </>
  );
}
