import {
  Action,
  ActionPanel,
  Alert,
  Form,
  Icon,
  List,
  Toast,
  confirmAlert,
  showToast,
  useNavigation,
} from "@raycast/api";
import { FormValidation, useForm } from "@raycast/utils";
import { useRef, useState } from "react";
import { web } from "../lib/api";
import { errorMessage, showError } from "../lib/errors";
import { formatDateTime, istParts, plural, toDate } from "../lib/format";
import { useDisha } from "../lib/hooks";
import { Rebate, RebateSummary, messFor, sessionTitle } from "../lib/hostel";
import { useProfile } from "./Authenticated";
import { CommonActions } from "./common";

const DAY_MS = 86_400_000;

/** "9 of 15": the one way rebate days left are written, here and in Mess Registration. */
export const daysLeft = (s: RebateSummary) =>
  s.rebate_max_days ? `${s.remaining_days} of ${s.rebate_max_days}` : String(s.remaining_days);

/** Whole days from start to end, both counted, as the portal counts them (local DatePicker days). */
function daySpan(start: Date, end: Date): number {
  const a = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
  const b = Date.UTC(end.getFullYear(), end.getMonth(), end.getDate());
  return Math.round((b - a) / DAY_MS) + 1;
}

/** Whole days between two IST portal timestamps/dates. */
function rebateDays(r: Rebate): number | undefined {
  if (r.days != null) return r.days;
  const start = toDate(r.start_date);
  const end = toDate(r.end_date);
  if (!start || !end) return undefined;
  const a = istParts(start);
  const b = istParts(end);
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((msB - msA) / DAY_MS) + 1;
}

/** yyyy-MM-dd from the date picked, read in the Mac's own calendar day. */
function isoDay(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const isPending = (r: Rebate) => !r.status || /pending|submitted|review/i.test(r.status);

function statusOf(r: Rebate): string {
  const s = (r.status ?? "").toLowerCase();
  if (/approv|accept/.test(s)) return "Approved";
  if (/reject|declin/.test(s)) return "Rejected";
  if (/cancel|withdraw/.test(s)) return "Canceled";
  return r.status ? r.status.charAt(0).toUpperCase() + r.status.slice(1) : "Pending";
}

async function loadRebates(roll: string): Promise<RebateSummary & { roll: string }> {
  return { roll, ...(await messFor(roll).rebates()) };
}

export function RebatesView() {
  const { roll } = useProfile();
  const [searchText, setSearchText] = useState("");
  const { data, error, isLoading, revalidate } = useDisha(loadRebates, [roll], {
    failureTitle: "Unable to load rebates",
  });

  const rebates = [...(data?.rebates ?? [])].sort((a, b) => b.start_date.localeCompare(a.start_date));
  // Pending requests first, then the rest, newest first; the status column says which is which.
  const requests = [...rebates.filter(isPending), ...rebates.filter((r) => !isPending(r))];
  const left = data?.remaining_days;
  const minDays = data?.rebate_min_days ?? 1;
  const canApply = left == null || left >= minDays;

  const applyAction = data && canApply && (
    <Action.Push
      title="Apply for Rebate"
      icon={Icon.Plus}
      target={<RebateForm roll={roll} summary={data} onApplied={revalidate} />}
    />
  );

  const actions = (
    <ActionPanel>
      {applyAction}
      <CommonActions url={web.rebate} onRefresh={revalidate} />
    </ActionPanel>
  );

  const row = (r: Rebate, i: number) => {
    const status = statusOf(r);
    const days = rebateDays(r);
    return (
      <List.Item
        key={r.id ?? `${r.start_date}-${i}`}
        title={sessionTitle(r)}
        subtitle={r.reason}
        keywords={[r.reason ?? "", status, r.start_date, r.end_date].filter(Boolean)}
        accessories={[
          days != null ? { text: `${days} d`, tooltip: plural(days, "day") } : { text: "–" },
          {
            text: status,
            tooltip: r.created_at ? `Applied ${formatDateTime(r.created_at)}` : undefined,
          },
        ]}
        actions={actions}
      />
    );
  };

  return (
    <List
      isLoading={isLoading}
      navigationTitle="Mess Rebates"
      searchBarPlaceholder="Search rebates"
      searchText={searchText}
      onSearchTextChange={setSearchText}
    >
      {error && !data ? (
        <List.EmptyView
          icon={Icon.ExclamationMark}
          title="Unable to Load Rebates"
          description={errorMessage(error)}
          actions={
            <ActionPanel>
              <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={revalidate} />
              <CommonActions url={web.rebate} />
            </ActionPanel>
          }
        />
      ) : searchText.trim() ? (
        <List.EmptyView
          icon={Icon.MagnifyingGlass}
          title="No Matching Rebates"
          description={`No rebates match "${searchText.trim()}".`}
          actions={actions}
        />
      ) : data ? (
        <List.EmptyView icon={Icon.Calendar} title="No Rebates Yet" actions={actions} />
      ) : null}

      {data && (
        <List.Section title="This Semester">
          {left != null && (
            <List.Item
              title="Rebate Days Left"
              accessories={[
                {
                  text: daysLeft(data),
                  tooltip: data.used_days ? `${data.used_days} used this semester` : undefined,
                },
              ]}
              actions={actions}
            />
          )}
          {canApply && (
            <List.Item
              title="Apply for Rebate"
              subtitle={
                data.rebate_min_days ? `At least ${plural(data.rebate_min_days, "day")} away from campus` : undefined
              }
              actions={actions}
            />
          )}
        </List.Section>
      )}

      {requests.length > 0 && <List.Section title="Requests">{requests.map(row)}</List.Section>}
    </List>
  );
}

type Values = { start: Date | null; end: Date | null; reason: string };

function RebateForm(props: { roll: string; summary: RebateSummary; onApplied: () => void }) {
  const { roll, summary, onApplied } = props;
  const { pop } = useNavigation();
  const busy = useRef(false);
  const min = summary.rebate_min_days;
  const max = Math.min(summary.rebate_max_days ?? Infinity, summary.remaining_days ?? Infinity);

  const { handleSubmit, itemProps, values } = useForm<Values>({
    initialValues: { start: null, end: null, reason: "" },
    validation: {
      start: FormValidation.Required,
      end: (end) => {
        if (!end) return "Pick the last day you'll be away";
        if (!values.start) return undefined;
        const days = daySpan(values.start, end);
        if (days < 1) return "Ends before it starts";
        if (min && days < min) return `At least ${plural(min, "day")}`;
        if (Number.isFinite(max) && days > max) return `At most ${plural(max, "day")}`;
      },
      reason: (v) => (v?.trim() ? undefined : "The item is required"),
    },
    async onSubmit(v) {
      if (!v.start || !v.end || busy.current) return false;
      busy.current = true;
      try {
        const days = daySpan(v.start, v.end);
        const range = sessionTitle({ start_date: isoDay(v.start), end_date: isoDay(v.end) });
        const ok = await confirmAlert({
          title: "Apply for Rebate?",
          message: `${range} (${plural(days, "day")}). The hostel office reviews it.`,
          primaryAction: { title: "Apply", style: Alert.ActionStyle.Default },
        });
        if (!ok) return false;
        const toast = await showToast({ style: Toast.Style.Animated, title: "Applying for rebate…" });
        try {
          await messFor(roll).requestRebate({
            start_date: isoDay(v.start),
            end_date: isoDay(v.end),
            reason: v.reason.trim(),
          });
          toast.style = Toast.Style.Success;
          toast.title = "Rebate requested";
          toast.message = range;
          onApplied();
          pop();
          return true;
        } catch (e) {
          await toast.hide();
          await showError("Couldn't apply for the rebate", e);
          return false;
        }
      } finally {
        busy.current = false;
      }
    },
  });

  const span = values.start && values.end ? daySpan(values.start, values.end) : undefined;
  const days = span != null && span >= 1 ? span : undefined;

  return (
    <Form
      navigationTitle="Apply for Rebate"
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Apply for Rebate" icon={Icon.Check} onSubmit={handleSubmit} />
        </ActionPanel>
      }
    >
      <Form.Description
        title="Rebate Days Left"
        text={summary.remaining_days != null ? daysLeft(summary) : "Unknown"}
      />
      <Form.DatePicker title="First Day Away" type={Form.DatePicker.Type.Date} {...itemProps.start} />
      <Form.DatePicker title="Last Day Away" type={Form.DatePicker.Type.Date} {...itemProps.end} />
      {days != null && <Form.Description title="Total" text={plural(days, "day")} />}
      <Form.Separator />
      <Form.TextArea title="Reason" placeholder="Going home for the winter break" {...itemProps.reason} />
    </Form>
  );
}
