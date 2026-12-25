import { Action, ActionPanel, Icon, LaunchType, Widget, launchCommand } from "@raycast/api";
import { showFailureToast } from "@raycast/utils";
import { useEffect, useState } from "react";
import { countdownShort, msUntilNextDeadlineTick, readDeadlinesCache, upcomingDeadlines } from "../lib/deadlines-cache";
import { formatDateTime } from "../lib/format";
import { isCurrentAccountCached } from "../lib/session";

// Cache-only widget: reads ONLY deadlines cached by Register for Courses and Course Feedback.
// Zero network requests, zero LocalStorage reads, no background interval.

async function openDishaCommand(name: "registration" | "course-feedback", label: string): Promise<void> {
  try {
    await launchCommand({ name, type: LaunchType.UserInitiated });
  } catch (error) {
    await showFailureToast(error, { title: `Unable to open ${label}` });
  }
}

export default function DeadlinesWidget() {
  const [tick, setTick] = useState(0);
  const cached = isCurrentAccountCached() ? readDeadlinesCache() : {};
  const hasReg = cached.registration !== undefined;
  const hasFb = cached.feedback !== undefined;
  const now = Date.now();
  const items = upcomingDeadlines(cached, now, 9);
  const delay = msUntilNextDeadlineTick(items, now);

  useEffect(() => {
    const timer = setTimeout(() => setTick((n) => n + 1), delay);
    return () => clearTimeout(timer);
  }, [tick, delay]);

  const emptyState =
    hasReg && hasFb
      ? {
          title: "No upcoming deadlines",
          subtitle: "Registration and feedback are closed",
        }
      : hasReg
        ? {
            title: "No registration deadlines",
            subtitle: "Open Course Feedback to check feedback",
          }
        : hasFb
          ? {
              title: "No feedback deadlines",
              subtitle: "Open Register for Courses to check registration",
            }
          : {
              title: "No deadlines loaded",
              subtitle: "Open Register for Courses or Course Feedback",
            };

  return (
    <Widget.List
      layout="rows"
      isLoading={false}
      actions={
        <ActionPanel>
          <Action
            title="Register for Courses"
            icon={Icon.PlusCircle}
            onAction={() => openDishaCommand("registration", "Register for Courses")}
          />
          <Action
            title="Open Course Feedback"
            icon={Icon.SpeechBubble}
            onAction={() => openDishaCommand("course-feedback", "Course Feedback")}
          />
        </ActionPanel>
      }
    >
      <Widget.EmptyState title={emptyState.title} subtitle={emptyState.subtitle} />
      {items.map((item) => {
        const text = item.at ? countdownShort(item.at, now) : "Open";
        const when = item.at ? formatDateTime(item.at) : "Open now";
        const tooltip = [item.title, item.detail, when].filter(Boolean).join(" · ");
        const isFeedback = item.source === "feedback";

        return (
          <Widget.List.Item
            key={item.id}
            id={item.id}
            title={item.title}
            subtitle={item.subtitle}
            accessories={[{ text, tooltip }]}
            actions={
              <ActionPanel>
                {isFeedback ? (
                  <Action
                    title="Open Course Feedback"
                    icon={Icon.SpeechBubble}
                    onAction={() => openDishaCommand("course-feedback", "Course Feedback")}
                  />
                ) : (
                  <Action
                    title="Register for Courses"
                    icon={Icon.PlusCircle}
                    onAction={() => openDishaCommand("registration", "Register for Courses")}
                  />
                )}
                {isFeedback ? (
                  <Action
                    title="Register for Courses"
                    icon={Icon.PlusCircle}
                    onAction={() => openDishaCommand("registration", "Register for Courses")}
                  />
                ) : (
                  <Action
                    title="Open Course Feedback"
                    icon={Icon.SpeechBubble}
                    onAction={() => openDishaCommand("course-feedback", "Course Feedback")}
                  />
                )}
              </ActionPanel>
            }
          />
        );
      })}
    </Widget.List>
  );
}
