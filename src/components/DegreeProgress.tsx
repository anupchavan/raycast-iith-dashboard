import {
  Action,
  ActionPanel,
  Alert,
  Cache,
  Color,
  Detail,
  Form,
  Icon,
  List,
  Toast,
  confirmAlert,
  showToast,
  useNavigation,
} from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { ReactNode, useSyncExternalStore } from "react";
import { AuthError } from "../lib/api";
import {
  Bucket,
  Entry,
  Plan,
  Source,
  buckets,
  bucketOf,
  schemeFor,
  blankPlan,
  adjustment,
  labels,
  preview,
  progress,
  degreeCredits,
  outlook,
} from "../lib/degree";
import { showError } from "../lib/errors";
import { loadCoursesAndGrades } from "../lib/grades";
import { cachedBaskets } from "../lib/offerings";
import { api, getProfile } from "../lib/session";
import { DraftItem } from "../lib/types";

const cache = new Cache();
const subscribe = cache.subscribe.bind(cache);
function usePlan(roll: string): Plan | undefined {
  const saved = useSyncExternalStore(subscribe, () => cache.get("degree:" + roll));
  if (saved) {
    try {
      const parsed = JSON.parse(saved) as Plan;
      if (parsed && typeof parsed.total === "number" && parsed.targets && parsed.adjustments) return parsed;
    } catch {
      // Ignore corrupt local plan and fall back to batch default.
    }
  }
  const profile = getProfile();
  if (profile?.roll === roll) return schemeFor(profile.email);
}
const refreshMessage = "Refresh your registration to see current credits.";
async function registrationSource(roll: string, period: string): Promise<Source> {
  const [data, draft] = await Promise.all([loadCoursesAndGrades(roll), api(roll).draft(period)]);
  if (data.savedCoursesAt || draft.period_name?.trim() !== period) throw new Error(refreshMessage);
  const baskets = cachedBaskets(roll, period);
  const pending = (draft.pending ?? []).map((x) => {
    if (!x.basket_id || bucketOf(x.basket_id)) return x;
    const label = baskets?.find((b) => b.id === x.basket_id)?.label;
    return label ? { ...x, basket_id: label } : x;
  });
  return { ...data, period, pending };
}
export function DegreeAction({ roll, source, period }: { roll: string; source?: Source; period?: string }) {
  return (
    <Action.Push
      title="Show Degree Progress"
      icon={Icon.BarChart}
      target={source ? <Planner roll={roll} source={source} /> : <RegistrationPlan roll={roll} period={period ?? ""} />}
    />
  );
}
export function useCreditTable(roll: string, source?: Source) {
  const plan = usePlan(roll);
  if (!plan || !source) return;
  const result = progress(plan, source);
  return { full: degreeCredits(result), compact: degreeCredits(result, true) };
}
export function DegreeRow({
  roll,
  source,
  detail,
  actions,
}: {
  roll: string;
  source: Source;
  detail: boolean;
  actions?: ReactNode;
}) {
  const plan = usePlan(roll);
  const result = plan && progress(plan, source);
  const summary = result && plan ? `${result.earned} of ${plan.total} cr earned` : "Requirements not set";
  const remaining = result ? outlook(result) : "";
  return (
    <List.Item
      title="Degree Progress"
      keywords={["credits", "buckets", "remaining", "requirements"]}
      subtitle={detail ? undefined : summary}
      accessories={detail || !result ? undefined : [{ text: remaining }]}
      detail={
        <List.Item.Detail
          markdown={["## Degree Progress", summary, remaining, result && degreeCredits(result, true)]
            .filter(Boolean)
            .join("\n\n")}
        />
      }
      actions={
        <ActionPanel>
          <DegreeAction roll={roll} source={source} />
          {actions}
        </ActionPanel>
      }
    />
  );
}
function RegistrationPlan({ roll, period }: { roll: string; period: string }) {
  const { data, error, isLoading, revalidate } = useCachedPromise(registrationSource, [roll, period], {
    keepPreviousData: true,
    onError: (e) => {
      if (e instanceof AuthError) void showError("Session expired", e);
    },
  });
  if (!data || error)
    return (
      <Detail
        navigationTitle="Degree Progress"
        isLoading={!error && isLoading}
        markdown={
          error?.message === refreshMessage
            ? refreshMessage
            : error
              ? "Unable to load registration and grades. Refresh to try again."
              : ""
        }
        actions={
          <ActionPanel>
            <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={revalidate} />
          </ActionPanel>
        }
      />
    );
  return <Planner roll={roll} source={data} isLoading={isLoading} />;
}
export function useRegistrationProgress(roll: string, period: string) {
  const plan = usePlan(roll);
  const { data, error, isLoading } = useCachedPromise(registrationSource, [roll, period], {
    execute: !!plan,
    onError: (e) => {
      if (e instanceof AuthError) void showError("Session expired", e);
    },
  });
  const message = !plan
    ? "Open Degree Progress to set credit targets"
    : error
      ? error.message === refreshMessage
        ? refreshMessage
        : "Preview unavailable"
      : !data || isLoading
        ? "Calculating credits…"
        : undefined;
  return { plan, data: message ? undefined : data, message, loading: !!plan && !error && (isLoading || !data) };
}
export function Impact({
  progress: { plan, data, message },
  candidate,
  remove,
}: {
  progress: ReturnType<typeof useRegistrationProgress>;
  candidate: DraftItem;
  remove: string[];
}) {
  if (message || !data || !plan) return <Form.Description title="Degree Progress" text={message ?? "Unavailable"} />;
  return (
    <>
      {preview(plan, data, candidate, remove).map((row, i) => (
        <Form.Description key={i} title={row.title} text={row.text} />
      ))}
    </>
  );
}
type Settings = { plan: Plan; save: (p: Plan) => void };
function Targets({ plan, save, initial }: Settings & { initial?: boolean }) {
  const { pop } = useNavigation();
  return (
    <Form
      navigationTitle="Degree Requirements"
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Save Requirements"
            onSubmit={(v: Record<string, string>) => {
              const targets = { ...plan.targets };
              for (const k of buckets) targets[k] = Number(v[k]);
              const total = Number(v.total);
              if (
                !(total > 0) ||
                [...buckets, "total"].some((k) => !v[k]?.trim() || !Number.isFinite(Number(v[k])) || Number(v[k]) < 0)
              ) {
                void showToast({
                  style: Toast.Style.Failure,
                  title: "Enter a total above 0 and category targets of 0 or more",
                });
                return;
              }
              const sum = Object.values(targets).reduce((a, b) => a + b, 0);
              if (total < sum) {
                void showToast({
                  style: Toast.Style.Failure,
                  title: `Degree total must be at least ${sum} credits`,
                });
                return;
              }
              save({ ...plan, total, targets });
              if (!initial) pop();
            }}
          />
        </ActionPanel>
      }
    >
      <Form.TextField
        placeholder="Credits"
        id="total"
        title="Degree Credits"
        defaultValue={initial ? "" : String(plan.total)}
      />
      {buckets.map((k) => (
        <Form.TextField
          placeholder="Credits"
          key={k}
          id={k}
          title={labels[k]}
          defaultValue={initial ? "0" : String(plan.targets[k])}
        />
      ))}
    </Form>
  );
}
function Adjust({ entry, plan, save }: Settings & { entry: Entry }) {
  const { pop } = useNavigation();
  return (
    <Form
      navigationTitle={entry.code}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Save Adjustment"
            onSubmit={(v: { bucket: string; credits: string }) => {
              const n = Number(v.credits);
              if (!v.credits.trim() || !Number.isFinite(n) || n <= 0) {
                void showToast({ style: Toast.Style.Failure, title: "Enter more than 0 credits" });
                return;
              }
              const adjustments = { ...plan.adjustments };
              if (!v.bucket && n === entry.original) delete adjustments[entry.code];
              else
                adjustments[entry.code] = {
                  bucket: (v.bucket as Bucket) || undefined,
                  credits: n === entry.original ? undefined : n,
                };
              save({ ...plan, adjustments });
              pop();
            }}
          />
        </ActionPanel>
      }
    >
      <Form.Description
        title={entry.code}
        text={
          entry.name +
          "\nDisha · " +
          (entry.type || "Unclassified") +
          " · " +
          entry.original +
          " cr\nChanges apply only to your local credit totals."
        }
      />
      <Form.Dropdown id="bucket" title="Count Toward" defaultValue={plan.adjustments[entry.code]?.bucket ?? ""}>
        <Form.Dropdown.Item value="" title="Use Disha Classification" />
        {buckets.map((k) => (
          <Form.Dropdown.Item key={k} value={k} title={labels[k]} />
        ))}
      </Form.Dropdown>
      <Form.TextField placeholder="Credits" id="credits" title="Credits" defaultValue={String(entry.credits)} />
    </Form>
  );
}
function Courses({
  plan: initialPlan,
  roll,
  source,
  save,
  filter,
  title,
}: Settings & { roll: string; source: Source; filter?: Bucket | "review"; title: string }) {
  const plan = usePlan(roll) ?? initialPlan;
  const result = progress(plan, source);
  const entries =
    filter === "review"
      ? result.review
      : filter
        ? result.items.filter((e) => e.bucket === filter && e.status !== "Excluded")
        : result.items;
  return (
    <List navigationTitle={title} searchBarPlaceholder="Search course names or codes">
      <List.EmptyView
        title={
          entries.length > 0
            ? "No Matching Courses"
            : filter === "review"
              ? "No Courses to Review"
              : filter
                ? "No Courses in This Category"
                : "No Courses"
        }
      />
      {entries.map((e) => (
        <List.Item
          key={e.code}
          title={e.name || e.code}
          subtitle={e.name ? e.code : undefined}
          keywords={[e.code, e.status, e.type, ...(e.adjusted ? ["adjusted"] : [])].filter(Boolean)}
          accessories={[{ text: e.adjusted ? e.status + " · Adjusted" : e.status }, { text: e.credits + " cr" }]}
          actions={
            <ActionPanel>
              <Action.Push
                title="Adjust Course"
                icon={Icon.Pencil}
                target={<Adjust plan={plan} save={save} entry={e} />}
              />
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
function Planner({ roll, source, isLoading }: { roll: string; source: Source; isLoading?: boolean }) {
  const current = usePlan(roll);
  const save = (p: Plan) => {
    cache.set("degree:" + roll, JSON.stringify(p));
  };
  if (!current) return <Targets initial plan={blankPlan} save={save} />;
  const plan = current;
  const result = progress(plan, source);
  const settings = { plan, save, roll, source };
  const sharedTargets = JSON.stringify({ total: plan.total, targets: plan.targets }, null, 2);
  const proposal = new URL("https://github.com/anupchavan/raycast-iith-dashboard/issues/new");
  proposal.searchParams.set("title", "[Curriculum] ");
  proposal.searchParams.set(
    "body",
    [
      "Batch prefix (e.g. CS23BTECH, without your roll number): ",
      "Department, program and admission year: ",
      "Curriculum reference and section: ",
      "",
      "Credit requirements",
      sharedTargets,
      "",
      "Course exceptions and sources: ",
    ].join("\n"),
  );
  const profile = getProfile();
  const canRestore = profile?.roll === roll && !!schemeFor(profile.email) && !!cache.get("degree:" + roll);
  const restoreAction = canRestore ? (
    <ActionPanel.Section>
      <Action
        title="Restore Batch Defaults"
        icon={Icon.Undo}
        style={Action.Style.Destructive}
        onAction={async () => {
          const ok = await confirmAlert({
            title: "Restore Batch Defaults?",
            message: "Your custom credit targets and local course adjustments will be cleared.",
            icon: { source: Icon.Undo, tintColor: Color.Red },
            primaryAction: { title: "Restore Defaults", style: Alert.ActionStyle.Destructive },
          });
          if (ok) cache.remove("degree:" + roll);
        }}
      />
    </ActionPanel.Section>
  ) : null;
  const edit = (
    <>
      <Action.Push title="Edit Requirements" icon={Icon.Pencil} target={<Targets {...settings} />} />
      <Action.CopyToClipboard title="Copy Requirements as JSON" content={sharedTargets} />
      <Action.OpenInBrowser title="Propose Batch Requirements on GitHub" url={proposal.toString()} />
    </>
  );
  const all = (
    <Action.Push title="Review All Courses" icon={Icon.List} target={<Courses {...settings} title="All Courses" />} />
  );
  const row = (k: Bucket) => result.rows.find((r) => r.key === k)!;
  const countLabel = result.hasChanges ? "Registered + Pending" : result.term;
  const changes = result.items.filter((e) => e.adjusted);
  return (
    <List
      isLoading={isLoading}
      navigationTitle="Degree Progress"
      searchBarPlaceholder="Search requirements or adjustments"
    >
      <List.Item
        title={outlook(result)}
        subtitle={
          result.earned +
          " cr earned" +
          (result.planned ? " + " + result.planned + (result.hasChanges ? " cr with changes" : " cr registered") : "")
        }
        accessories={[{ text: result.earned + result.planned + " / " + plan.total + " cr" }]}
        actions={
          <ActionPanel>
            {all}
            {edit}
            {restoreAction}
          </ActionPanel>
        }
      />
      {result.review.length > 0 && (
        <List.Section title="Needs Review">
          <List.Item
            title="Unconfirmed Courses"
            subtitle="Missing grade, category, or credits"
            accessories={[{ text: String(result.review.length) }]}
            actions={
              <ActionPanel>
                <Action.Push
                  title="Review Courses"
                  icon={Icon.List}
                  target={<Courses {...settings} filter="review" title="Unconfirmed Courses" />}
                />
                {edit}
                {restoreAction}
              </ActionPanel>
            }
          />
        </List.Section>
      )}
      <List.Section
        title="Requirements"
        subtitle={result.planned ? `Earned + ${countLabel} / Target` : "Earned / Target"}
      >
        {[...buckets]
          .sort((a, b) => row(b).left - row(a).left || row(b).needed - row(a).needed)
          .map((k) => {
            const r = row(k);
            return (
              <List.Item
                key={k}
                title={labels[k]}
                subtitle={
                  r.left
                    ? r.left + " cr left"
                    : !r.needed
                      ? "Target met"
                      : result.hasChanges
                        ? "Covered with changes"
                        : result.term === "Registered"
                          ? "Covered by registration"
                          : "Covered in " + result.term
                }
                accessories={[
                  {
                    text: result.planned
                      ? `${r.earned} + ${r.planned} / ${r.target} cr`
                      : `${r.earned} / ${r.target} cr`,
                  },
                ]}
                actions={
                  <ActionPanel>
                    <Action.Push
                      title="Show Courses"
                      icon={Icon.List}
                      target={<Courses {...settings} title={labels[k]} filter={k} />}
                    />
                    {edit}
                    {all}
                    {restoreAction}
                  </ActionPanel>
                }
              />
            );
          })}
      </List.Section>
      <List.Section title="Local Adjustments" subtitle="Disha → Your plan">
        {changes.map((e) => (
          <List.Item
            key={e.code}
            title={e.name ? `${e.name} (${e.code})` : e.code}
            subtitle={adjustment(e)}
            keywords={[e.code, e.name, e.type].filter(Boolean)}
            actions={
              <ActionPanel>
                <Action.Push title="Edit Adjustment" icon={Icon.Pencil} target={<Adjust {...settings} entry={e} />} />
                <Action
                  title="Use Disha Values"
                  icon={Icon.Undo}
                  onAction={() => {
                    const adjustments = { ...plan.adjustments };
                    delete adjustments[e.code];
                    save({ ...plan, adjustments });
                  }}
                />
                {edit}
                {restoreAction}
              </ActionPanel>
            }
          />
        ))}
      </List.Section>
    </List>
  );
}
