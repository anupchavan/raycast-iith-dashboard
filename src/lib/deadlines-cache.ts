import { Cache } from "@raycast/api";
import { toDate } from "./format";
import { hasEnded, periodTitle } from "./periods";
import { FeedbackItem, SegmentWindow } from "./types";
import { deadlines, groupSegmentWindows } from "./windows";

// Cache-only deadlines store shared with the Deadlines widget.
// Lives in Raycast's root Cache so session.ts's clearAllCaches() wipes it on logout.

export type CachedRegistrationPeriod = {
  period: string;
  windows: SegmentWindow[];
  listedOpen: boolean;
};

export type CachedFeedbackItem = {
  offeringId: string;
  courseCode: string;
  feedbackOpen: boolean;
  opensAt?: string | null;
  closesAt?: string | null;
  mandatory: boolean;
  canFill: boolean;
  submitted: boolean;
};

export type CachedFeedbackPeriod = {
  period: string;
  items: CachedFeedbackItem[];
};

export type DeadlinesCache = {
  registration?: CachedRegistrationPeriod[];
  feedback?: CachedFeedbackPeriod;
};

export type WidgetDeadline = {
  id: string;
  title: string;
  subtitle: string;
  at?: string;
  /** Who it applies to, when not everyone (e.g. "Segments 1–2"); shown in the tooltip. */
  detail?: string;
  source: "registration" | "feedback";
};

const cache = new Cache();
const REG_KEY = "deadlines-registration";
const FEEDBACK_KEY = "deadlines-feedback";

export function saveRegistrationDeadlines(periods: CachedRegistrationPeriod[]): void {
  const next = JSON.stringify(periods);
  if (cache.get(REG_KEY) !== next) cache.set(REG_KEY, next);
}

export function saveFeedbackDeadlines(period: string, items: FeedbackItem[]): void {
  const compact: CachedFeedbackPeriod = {
    period,
    items: items.map((i) => {
      const unrated = i.unrated_instructor_emp_ids?.length ?? 0;
      return {
        offeringId: i.offering_id,
        courseCode: i.course_code,
        feedbackOpen: Boolean(i.feedback_open),
        opensAt: i.feedback_opens_at,
        closesAt: i.feedback_closes_at,
        mandatory: Boolean(i.mandatory),
        canFill: Boolean(i.feedback_open && (!i.submitted || unrated > 0)),
        submitted: Boolean(i.submitted),
      };
    }),
  };
  const next = JSON.stringify(compact);
  if (cache.get(FEEDBACK_KEY) !== next) cache.set(FEEDBACK_KEY, next);
}

export function readDeadlinesCache(): DeadlinesCache {
  let registration: CachedRegistrationPeriod[] | undefined;
  let feedback: CachedFeedbackPeriod | undefined;
  try {
    const raw = JSON.parse(cache.get(REG_KEY) ?? "null") as CachedRegistrationPeriod[] | null;
    if (Array.isArray(raw)) registration = raw;
  } catch {
    registration = undefined;
  }
  try {
    const raw = JSON.parse(cache.get(FEEDBACK_KEY) ?? "null") as CachedFeedbackPeriod | null;
    if (raw && typeof raw.period === "string" && Array.isArray(raw.items)) feedback = raw;
  } catch {
    feedback = undefined;
  }
  return { registration, feedback };
}

/** Infer whether a cached registration window has opened since it was fetched. */
function effectiveWindow(w: SegmentWindow, now: number): SegmentWindow {
  const regOpens = toDate(w.registration_opens_at)?.getTime();
  const regCloses = toDate(w.registration_closes_at)?.getTime();
  const regActive =
    Boolean(w.registration_open) || (regOpens != null && regOpens <= now && (regCloses == null || regCloses > now));
  const adOpens = toDate(w.add_drop_opens_at)?.getTime();
  const addCloses = toDate(w.add_closes_at)?.getTime();
  const dropCloses = toDate(w.drop_closes_at)?.getTime();
  const addActive = Boolean(w.add_open) || (adOpens != null && adOpens <= now && addCloses != null && addCloses > now);
  const dropActive =
    Boolean(w.drop_open) || (adOpens != null && adOpens <= now && dropCloses != null && dropCloses > now);
  return { ...w, registration_open: regActive, add_open: addActive, drop_open: dropActive };
}

/** Active and upcoming registration, add/drop, and course feedback deadlines, soonest first. */
export function upcomingDeadlines(cached: DeadlinesCache, now = Date.now(), limit = 9): WidgetDeadline[] {
  const out: WidgetDeadline[] = [];
  const seen = new Set<string>();

  for (const reg of cached.registration ?? []) {
    const label = periodTitle(reg.period);
    const groups = groupSegmentWindows(
      reg.windows.map((w) => effectiveWindow(w, now)),
      now,
    );
    if (groups.length === 0 && reg.listedOpen && !hasEnded(reg.period, now)) {
      const key = `reg-open:${reg.period}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({
          id: key,
          title: "Registration Open",
          subtitle: label,
          source: "registration",
        });
      }
      continue;
    }

    // Segment groups differ only in later dates, so one deadline (registration closing, say) repeats in every
    // group, and add/drop dates differ by segment. Show each kind of deadline once, at its soonest date; the
    // next date of that kind shows once this one passes. Segments go in the tooltip, not the row.
    const soonest = new Map<string, { title: string; at: string; segments: string[] }>();
    for (const group of groups) {
      for (const d of deadlines(group.window, now)) {
        const cur = soonest.get(d.title);
        const segments = group.segmentsLabel.replace(/^Segments? /, "");
        if (!cur || Date.parse(d.at) < Date.parse(cur.at))
          soonest.set(d.title, { title: d.title, at: d.at, segments: [segments] });
        else if (Date.parse(d.at) === Date.parse(cur.at)) cur.segments.push(segments);
      }
    }
    for (const d of soonest.values()) {
      const id = `reg:${reg.period}:${d.title}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const all = d.segments.length === groups.length;
      out.push({
        id,
        title: d.title,
        subtitle: label,
        at: d.at,
        detail: all
          ? undefined
          : `${d.segments.length === 1 && !d.segments[0].includes("–") ? "Segment" : "Segments"} ${d.segments.join(", ")}`,
        source: "registration",
      });
    }
  }

  const fb = cached.feedback;
  if (fb) {
    const label = periodTitle(fb.period);
    const openByClose = new Map<string, { mandatory: number; total: number; at?: string }>();
    const upcomingByOpen = new Map<string, { total: number; at: string }>();

    for (const item of fb.items) {
      const openDate = toDate(item.opensAt);
      const closeDate = toDate(item.closesAt);
      const inferredOpen =
        !item.submitted &&
        openDate != null &&
        openDate.getTime() <= now &&
        closeDate != null &&
        closeDate.getTime() > now;
      if (item.canFill || inferredOpen) {
        if (closeDate && closeDate.getTime() <= now) continue;
        if (!closeDate && hasEnded(fb.period, now)) continue;
        const at = closeDate && item.closesAt ? item.closesAt : undefined;
        const key = closeDate ? String(closeDate.getTime()) : "open";
        const cur = openByClose.get(key) ?? { mandatory: 0, total: 0, at };
        cur.total += 1;
        if (item.mandatory) cur.mandatory += 1;
        openByClose.set(key, cur);
      } else if (!item.submitted && !item.feedbackOpen) {
        if (!item.opensAt || !openDate || openDate.getTime() <= now) continue;
        const key = String(openDate.getTime());
        const cur = upcomingByOpen.get(key) ?? { total: 0, at: item.opensAt };
        cur.total += 1;
        upcomingByOpen.set(key, cur);
      }
    }

    for (const [key, g] of openByClose) {
      const countText = g.mandatory > 0 ? `${g.mandatory} mandatory` : `${g.total} open`;
      out.push({
        id: `fb-close:${fb.period}:${key}`,
        title: g.at ? "Course Feedback Closes" : "Course Feedback Open",
        subtitle: `${countText} · ${label}`,
        at: g.at,
        source: "feedback",
      });
    }

    for (const [key, g] of upcomingByOpen) {
      const countText = g.total === 1 ? "1 form" : `${g.total} forms`;
      out.push({
        id: `fb-open:${fb.period}:${key}`,
        title: "Course Feedback Opens",
        subtitle: `${countText} · ${label}`,
        at: g.at,
        source: "feedback",
      });
    }
  }

  out.sort((a, b) => {
    const ta = a.at ? (toDate(a.at)?.getTime() ?? Number.MAX_SAFE_INTEGER) : 0;
    const tb = b.at ? (toDate(b.at)?.getTime() ?? Number.MAX_SAFE_INTEGER) : 0;
    return ta - tb || a.title.localeCompare(b.title);
  });

  return out.slice(0, limit);
}

/** Fixed-width short countdown with no singular/plural switching ("<1m", "45m", "1h", "5d", "3w"). */
export function countdownShort(iso: string, now = Date.now()): string {
  const target = toDate(iso)?.getTime();
  if (!target) return "Open";
  const diffMs = Math.max(0, target - now);
  if (diffMs < 60_000) return "<1m";
  const mins = Math.ceil(diffMs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.ceil(diffMs / 3_600_000);
  if (hours < 24) return `${hours}h`;
  const days = Math.ceil(diffMs / 86_400_000);
  if (days < 14) return `${days}d`;
  return `${Math.round(diffMs / (7 * 86_400_000))}w`;
}

const MAX_TICK_MS = 6 * 60 * 60_000;

/** Milliseconds until the next visible countdown update or deadline expiry. */
export function msUntilNextDeadlineTick(items: WidgetDeadline[], now = Date.now()): number {
  const diffs = items
    .map((i) => (i.at ? toDate(i.at)?.getTime() : undefined))
    .filter((t): t is number => typeof t === "number" && t > now)
    .map((t) => t - now);
  if (!diffs.length) return MAX_TICK_MS;
  const soonest = Math.min(...diffs);
  if (soonest <= 60_000) return Math.max(1_000, soonest + 1_000);
  if (soonest <= 3_600_000) return Math.min(60_000, soonest + 1_000);
  if (soonest <= 86_400_000) return Math.min(15 * 60_000, soonest + 1_000);
  return Math.min(60 * 60_000, soonest + 1_000);
}
