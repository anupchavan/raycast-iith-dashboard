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
export function bucketOf(raw = ""): Bucket | undefined {
  const type = raw.trim();
  if (/^(departmental|dept\.?) electives?$/i.test(type)) return "dept";
  if (/^free electives?$/i.test(type)) return "free";
  if (/^basic sciences?$/i.test(type)) return "sciences";
  if (/^basic engineering( skills)?$/i.test(type)) return "engineering";
  if (/^(?:(?:departmental|dept\.?|double degree)\s+)?core( theory| laboratory)?$/i.test(type)) return "core";
  if (/^(creative arts|liberal arts|life skills|soft skills)( elective)?$/i.test(type)) return "arts";
}
const EXCLUDED_TYPE = /\b(?:audit|minors?|honou?rs?|(?:double|second(?:ary)?)[ -]+major)\b|^additional(?: courses?)?$/i;
const isBacklogType = (type: string) => /^backlog\b/i.test(type.trim());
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
  const { courses, semesters, period } = source;
  const pending = source.pending ?? [];
  const drops = pending.filter((x) => x.action?.toLowerCase().includes("drop"));
  const grades = new Map(
    semesters.flatMap((s) =>
      s.visible ? s.courses.map((g) => [s.period + "|" + g.code, g.letter.trim().toUpperCase()] as const) : [],
    ),
  );
  // Capture each course's original curriculum bucket so a Backlog retake inherits it.
  const knownBuckets = new Map<string, Bucket>();
  for (const c of courses) {
    const b = bucketOf(c.elective_type || c.registration_classification || "");
    if (b && c.course_code && !knownBuckets.has(c.course_code)) knownBuckets.set(c.course_code, b);
  }
  const entries = new Map<string, Entry>();
  const priority = { Earned: 4, Registered: 3, Pending: 2, Unconfirmed: 1, Excluded: 0 };
  function add(
    code: string,
    name: string,
    type: string,
    original: number,
    status: Entry["status"],
    term: string,
    registrationType?: string | null,
  ) {
    if (!code) return;
    const trimmedType = type.trim();
    const adj = plan.adjustments[code];
    const bucket =
      adj?.bucket ?? bucketOf(trimmedType) ?? (isBacklogType(trimmedType) ? knownBuckets.get(code) : undefined);
    const credits = adj?.credits ?? original;
    const isAudit = registrationType?.trim().toLowerCase() === "audit";
    if ((EXCLUDED_TYPE.test(trimmedType) || isAudit) && !adj?.bucket) status = "Excluded";
    if (status !== "Excluded" && (!bucket || !(credits > 0))) status = "Unconfirmed";
    const previous = entries.get(code);
    if (previous && priority[previous.status] >= priority[status]) return;
    entries.set(code, { code, name, type: trimmedType, original, bucket, credits, status, adjusted: !!adj, term });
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
      c.registration_type,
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
        x.registration_type,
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
    ...new Set(
      items
        .filter((x) => x.status === "Registered" || x.status === "Pending")
        .map((x) => x.term)
        .filter(Boolean),
    ),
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
function pendingAfterRemoval(source: Source, remove: string[]) {
  const pending = (source.pending ?? []).filter((x) => !remove.includes(x.offering_id ?? ""));
  for (const offering_id of remove) pending.push({ action: "drop", offering_id });
  return pending;
}

// Only compare types offered by Disha. Preserve its order when two categories tie.
export function suggestedType(plan: Plan, source: Source, types: { id: string; label: string }[], remove: string[]) {
  const { rows } = progress(plan, { ...source, pending: pendingAfterRemoval(source, remove) });
  const available = types.map((type) => ({ id: type.id, key: bucketOf(type.id) ?? bucketOf(type.label) }));
  for (const metric of ["left", "needed"] as const) {
    let best = 0;
    let choice: string | undefined;
    for (const type of available) {
      const gap = rows.find((r) => r.key === type.key)?.[metric] ?? 0;
      if (gap > best) {
        best = gap;
        choice = type.id;
      }
    }
    if (choice) return choice;
  }
}

export type ImpactRow = { title: string; text: string };
export function preview(plan: Plan, source: Source, candidate: DraftItem, remove: string[]): ImpactRow[] {
  const code = candidate.course_code ?? "";
  const effectiveCredits = plan.adjustments[code]?.credits ?? candidate.credits;
  if (effectiveCredits == null || !Number.isFinite(effectiveCredits) || effectiveCredits <= 0) {
    return [
      {
        title: "Degree Progress",
        text: effectiveCredits === 0 ? "0 credits — no change to credit totals" : "Enter the course credits",
      },
    ];
  }

  const pending = pendingAfterRemoval(source, remove);
  const beforeAll = progress(plan, source);
  const beforeWithRemovals = progress(plan, { ...source, pending });
  const prior = code ? beforeWithRemovals.items.find((x) => x.code === code) : undefined;
  const backlog = isBacklogType(candidate.basket_id ?? "");
  const key = plan.adjustments[code]?.bucket ?? bucketOf(candidate.basket_id) ?? (backlog ? prior?.bucket : undefined);
  const alreadyCounted = prior && (prior.status === "Earned" || prior.status === "Registered");
  const after = progress(plan, { ...source, pending: [...pending, candidate] });
  const lines: ImpactRow[] = [];
  if (alreadyCounted) {
    lines.push({ title: "This Course", text: `Already ${prior.status.toLowerCase()} in your degree totals` });
  } else if (key) {
    const r = after.rows.find((x) => x.key === key)!;
    const before = beforeAll.rows.find((x) => x.key === key)!;
    const count = r.earned + r.planned;
    const extra = count - r.target;

    const effect = extra > 0 ? extra + " cr above target" : r.left ? r.left + " cr left" : "Target met";
    lines.push({
      title: labels[key],
      text: `${before.earned + before.planned} → ${count} / ${r.target} cr · ${effect}`,
    });
  } else if (backlog) {
    lines.push({ title: "Backlog", text: "Adjust course category in Degree Progress after adding" });
  } else {
    lines.push({ title: "This Course", text: "Excluded from these credit targets" });
  }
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
  const reviewCount = backlog && !key ? beforeWithRemovals.review.length : after.review.length;
  if (reviewCount)
    lines.push({
      title: "Not Counted",
      text: reviewCount + (reviewCount === 1 ? " course needs review" : " courses need review"),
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
    .map(
      (e) =>
        `- _${(e.name ? e.name + " (" + e.code + ")" : e.code).replace(/_/g, "\\_")} · Local adjustment: ${adjustment(e)}._`,
    );
  return [
    "## Credits by Category",
    "",
    ...(compact ? [] : [`| Category | Earned | ${result.term} | Target |`, "| --- | ---: | ---: | ---: |"]),
    ...rows,
    ...(notes.length ? ["", ...notes] : []),
  ].join("\n");
}
