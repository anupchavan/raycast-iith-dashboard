import { gradePoint, Semester } from "./grades";
import { schemes } from "../degree-requirements.json";
import { hasEnded, periodTitle } from "./periods";
import type { DraftItem, MyCourse } from "./types";

export const labels = {
  dept: "Dept. Electives",
  free: "Free Electives",
  sciences: "Basic Sciences",
  engineering: "Basic Engineering",
  core: "Dept. Core",
  arts: "LA, CA & Life Skills",
};
export type Bucket = keyof typeof labels;
export const buckets = Object.keys(labels) as Bucket[];
export type Plan = {
  total: number;
  targets: Record<Bucket, number>;
  adjustments: Record<string, { bucket?: Bucket; credits?: number }>;
};
export function schemeFor(email: string): Plan | undefined {
  const match = /^([a-z0-9]+)@(?:[a-z0-9-]+\.)*iith\.ac\.in$/i.exec(email.trim());
  if (!match) return;
  const scheme = schemes.find((s) => match[1].toUpperCase().startsWith(s.prefix));
  if (!scheme) return;
  return {
    total: scheme.total,
    targets: { ...scheme.targets },
    adjustments: { ...scheme.adjustments } as Plan["adjustments"],
  };
}
export const blankPlan: Plan = {
  total: 0,
  targets: { dept: 0, free: 0, sciences: 0, engineering: 0, core: 0, arts: 0 },
  adjustments: {},
};
export function bucketOf(type = ""): Bucket | undefined {
  if (/^(departmental|dept\.?) electives?$/i.test(type)) return "dept";
  if (/^free electives?$/i.test(type)) return "free";
  if (/^basic sciences?$/i.test(type)) return "sciences";
  if (/^basic engineering( skills)?$/i.test(type)) return "engineering";
  if (/^(departmental )?core( theory| laboratory)?$/i.test(type)) return "core";
  if (/^(creative arts|liberal arts|life skills|soft skills)( elective)?$/i.test(type)) return "arts";
}
export type Source = { courses: MyCourse[]; semesters: Semester[]; period?: string; pending?: DraftItem[] };
export type Entry = {
  code: string;
  name: string;
  type: string;
  credits: number;
  original: number;
  bucket?: Bucket;
  status: "Earned" | "Registered" | "Pending" | "Unconfirmed" | "Excluded";
  adjusted: boolean;
  term: string;
};
export function progress(plan: Plan, source: Source, now = Date.now()) {
  const { courses, semesters, period, pending = [] } = source;
  const drops = pending.filter((x) => x.action?.toLowerCase().includes("drop"));
  const grades = new Map(
    semesters.flatMap((s) =>
      s.visible ? s.courses.map((g) => [s.period + "|" + g.code, g.letter.trim().toUpperCase()] as const) : [],
    ),
  );
  const entries = new Map<string, Entry>();
  const priority = { Earned: 4, Registered: 3, Pending: 2, Unconfirmed: 1, Excluded: 0 };
  function add(code: string, name: string, type: string, original: number, status: Entry["status"], term: string) {
    if (!code) return;
    const adj = plan.adjustments[code];
    const bucket = adj?.bucket ?? bucketOf(type.trim());
    const credits = adj?.credits ?? original;
    if (/^(audit|additional|double major|minor|honou?rs?)\b/i.test(type) && !adj?.bucket) status = "Excluded";
    if (status !== "Excluded" && (!bucket || !(credits > 0))) status = "Unconfirmed";
    const previous = entries.get(code);
    if (previous && priority[previous.status] >= priority[status]) return;
    entries.set(code, { code, name, type, original, bucket, credits, status, adjusted: !!adj, term });
  }
  for (const c of courses) {
    if (
      c.period_name === period &&
      drops.some((x) =>
        x.offering_id && c.offering_id ? x.offering_id === c.offering_id : x.course_code === c.course_code,
      )
    )
      continue;
    const letter = grades.get(c.period_name + "|" + c.course_code);
    const status =
      letter === "S" || (letter && (gradePoint(letter) ?? 0) > 0)
        ? "Earned"
        : letter && ["F", "FR", "FS", "U", "AU", "AUDIT", "W"].includes(letter)
          ? "Excluded"
          : letter || hasEnded(c.period_name, now)
            ? "Unconfirmed"
            : "Registered";
    add(
      c.course_code,
      c.course_name,
      c.elective_type || c.registration_classification || "",
      c.credits,
      status,
      c.period_name,
    );
  }
  for (const x of pending)
    if (!drops.includes(x))
      add(
        x.course_code || x.offering_id || "Unknown",
        x.course_name ?? "",
        x.basket_id ?? "",
        x.credits ?? 0,
        "Pending",
        period ?? "",
      );
  const items = [...entries.values()];
  const rows = buckets.map((key) => {
    const selected = items.filter((x) => x.bucket === key);
    const sum = (statuses: Entry["status"][]) =>
      selected.reduce((n, x) => n + (statuses.includes(x.status) ? x.credits : 0), 0);
    const earned = sum(["Earned"]),
      planned = sum(["Registered", "Pending"]);
    const target = plan.targets[key],
      needed = Math.max(0, target - earned);
    return { key, target, earned, planned, needed, left: Math.max(0, needed - planned) };
  });
  const earned = rows.reduce((n, r) => n + r.earned, 0),
    planned = rows.reduce((n, r) => n + r.planned, 0);
  const needed = Math.max(
    plan.total - earned,
    rows.reduce((n, r) => n + r.needed, 0),
  );
  const left = Math.max(
    plan.total - earned - planned,
    rows.reduce((n, r) => n + r.left, 0),
  );
  const terms = [
    ...new Set(items.filter((x) => x.status === "Registered" || x.status === "Pending").map((x) => x.term)),
  ];
  const term = terms.length === 1 ? periodTitle(terms[0]) : "Registered";
  return {
    term,
    hasChanges: pending.length > 0,
    items,
    rows,
    earned,
    planned,
    needed,
    left,
    review: items.filter((x) => x.status === "Unconfirmed"),
  };
}
export type ImpactRow = { title: string; text: string };
export function preview(plan: Plan, source: Source, candidate: DraftItem, remove: string[]): ImpactRow[] {
  const key = plan.adjustments[candidate.course_code ?? ""]?.bucket ?? bucketOf(candidate.basket_id);
  if (!candidate.credits || candidate.credits <= 0 || !Number.isFinite(candidate.credits))
    return [{ title: "Degree Progress", text: "Enter the course credits" }];

  const pending = (source.pending ?? []).filter((x) => !remove.includes(x.offering_id ?? ""));
  for (const offering_id of remove) pending.push({ action: "drop", offering_id });
  const after = progress(plan, { ...source, pending: [...pending, candidate] });
  const lines: ImpactRow[] = [];
  if (key) {
    const r = after.rows.find((x) => x.key === key)!;

    const before = progress(plan, source).rows.find((x) => x.key === key)!;
    const count = r.earned + r.planned;
    const extra = count - r.target;

    const effect = extra > 0 ? extra + " cr above target" : r.left ? r.left + " cr left" : "Target met";
    lines.push({
      title: labels[key],
      text: `${before.earned + before.planned} → ${count} / ${r.target} cr · ${effect}`,
    });
  } else lines.push({ title: "This Course", text: "Excluded from these credit targets" });
  const gaps = after.rows.filter((r) => r.left);
  for (const r of gaps) {
    if (r.key === key) continue;
    lines.push({
      title: lines.some((l) => l.title === "Still Needed") ? "" : "Still Needed",
      text: `${r.left} cr in ${labels[r.key]}`,
    });
  }
  const other = after.left - gaps.reduce((n, r) => n + r.left, 0);
  if (other > 0) lines.push({ title: "Total Credits", text: other + " more cr in any degree category" });
  if (!after.left) lines.push({ title: "Remaining", text: "0 cr with these changes" });
  if (after.review.length)
    lines.push({
      title: "Not Counted",
      text: after.review.length + (after.review.length === 1 ? " course needs review" : " courses need review"),
    });
  return lines;
}

export function outlook(result: ReturnType<typeof progress>) {
  const left = result.left + " cr left";
  if (result.hasChanges) return left + " with pending changes";
  if (!result.needed) return "All credit targets met";
  if (!result.planned) return left;
  return left + (result.term === "Registered" ? " with registered courses" : " after " + result.term);
}

export function adjustment(e: Entry) {
  const original = e.credits === e.original ? "" : " (" + e.original + " cr)";
  return (
    (e.type || "Unclassified") +
    original +
    " → " +
    (e.bucket ? labels[e.bucket] : e.type || "Unclassified") +
    " (" +
    e.credits +
    " cr)"
  );
}

export function degreeCredits(result: ReturnType<typeof progress>, compact = false) {
  const rows = result.rows.map((r) =>
    compact
      ? `- **${labels[r.key]}** · ${r.earned} earned${r.planned ? ", " + r.planned + " " + (result.term === "Registered" ? "registered" : "in " + result.term) : ""} / ${r.target} cr`
      : `| ${labels[r.key]} | ${r.earned} | ${r.planned} | ${r.target} |`,
  );
  const notes = result.items
    .filter((e) => e.adjusted && e.bucket && e.status !== "Excluded" && e.status !== "Unconfirmed")
    .map((e) => `_${e.name ? e.name + " (" + e.code + ")" : e.code} · Local adjustment: ${adjustment(e)}._`);
  return [
    "## Credits by Category",
    "",
    ...(compact ? [] : [`| Category | Earned | ${result.term} | Target |`, "| --- | ---: | ---: | ---: |"]),
    ...rows,
    "",
    ...notes,
  ].join("\n");
}
