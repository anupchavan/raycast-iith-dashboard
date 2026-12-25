import { Windows, SegmentWindow } from "./types";
import { formatDateTime, segmentsText } from "./format";

export type DeadlineEntry = { title: string; at: string };

/** The deadlines still ahead for a course or window, in chronological order. */
export function deadlines(w: Windows | undefined, now = Date.now()): DeadlineEntry[] {
  if (!w) return [];
  const rows = [
    { title: "Registration Opens", at: !w.registration_open ? w.registration_opens_at : undefined },
    { title: "Registration Closes", at: w.registration_open ? w.registration_closes_at : undefined },
    { title: "Add/Drop Opens", at: !w.add_open && !w.drop_open ? w.add_drop_opens_at : undefined },
    { title: "Add Closes", at: w.add_closes_at },
    { title: "Drop Closes", at: w.drop_closes_at },
  ];
  return rows
    .filter((r): r is DeadlineEntry => !!r.at && Date.parse(r.at) > now)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export type WindowState =
  | { kind: "registration_open"; closesAt?: string | null }
  | {
      kind: "add_drop_open";
      addOpen: boolean;
      dropOpen: boolean;
      addClosesAt?: string | null;
      dropClosesAt?: string | null;
    }
  | { kind: "upcoming"; opensAt: string; label: string }
  | { kind: "closed" };

/** Classify a single segment window accurately without conflating add-only and drop-only states. */
export function classifyWindow(w: Windows, now = Date.now()): WindowState {
  if (w.registration_open) return { kind: "registration_open", closesAt: w.registration_closes_at };
  if (w.add_open || w.drop_open) {
    return {
      kind: "add_drop_open",
      addOpen: !!w.add_open,
      dropOpen: !!w.drop_open,
      addClosesAt: w.add_closes_at,
      dropClosesAt: w.drop_closes_at,
    };
  }
  const regOpens = w.registration_opens_at ? new Date(w.registration_opens_at).getTime() : 0;
  if (regOpens > now && w.registration_opens_at) {
    return { kind: "upcoming", opensAt: w.registration_opens_at, label: "Registration opens" };
  }
  const adOpens = w.add_drop_opens_at ? new Date(w.add_drop_opens_at).getTime() : 0;
  if (adOpens > now && w.add_drop_opens_at) {
    return { kind: "upcoming", opensAt: w.add_drop_opens_at, label: "Add/drop opens" };
  }
  return { kind: "closed" };
}

/** Human-readable status text for one segment window. */
export function describeWindow(w: Windows, now = Date.now()): { status: string; detail?: string; open: boolean } {
  const s = classifyWindow(w, now);
  switch (s.kind) {
    case "registration_open":
      return {
        status: "Registration Open",
        detail: s.closesAt ? `Closes ${formatDateTime(s.closesAt)}` : undefined,
        open: true,
      };
    case "add_drop_open": {
      if (s.addOpen && s.dropOpen) {
        const parts: string[] = [];
        if (s.addClosesAt) parts.push(`Add closes ${formatDateTime(s.addClosesAt)}`);
        if (s.dropClosesAt && Date.parse(s.dropClosesAt) !== Date.parse(s.addClosesAt ?? ""))
          parts.push(`Drop closes ${formatDateTime(s.dropClosesAt)}`);
        return { status: "Add & Drop Open", detail: parts.join(" · ") || undefined, open: true };
      }
      if (s.addOpen) {
        return {
          status: "Add Open",
          detail: s.addClosesAt ? `Closes ${formatDateTime(s.addClosesAt)}` : undefined,
          open: true,
        };
      }
      return {
        status: "Drop Only",
        detail: s.dropClosesAt ? `Closes ${formatDateTime(s.dropClosesAt)}` : undefined,
        open: true,
      };
    }
    case "upcoming":
      return { status: "Opens Later", detail: `${s.label} ${formatDateTime(s.opensAt)}`, open: false };
    case "closed":
      return { status: "Closed", open: false };
  }
}

export type SegmentDeadlineGroup = {
  key: string;
  segmentsLabel: string;
  window: SegmentWindow;
  state: ReturnType<typeof describeWindow>;
};

/** Group segment windows only when both their open flags AND dates match. */
export function groupSegmentWindows(windows: SegmentWindow[], now = Date.now()): SegmentDeadlineGroup[] {
  const map = new Map<string, { codes: string[]; window: SegmentWindow }>();
  for (const w of windows) {
    const sig = JSON.stringify([
      !!w.registration_open,
      !!w.add_open,
      !!w.drop_open,
      w.registration_opens_at ?? "",
      w.registration_closes_at ?? "",
      w.add_drop_opens_at ?? "",
      w.add_closes_at ?? "",
      w.drop_closes_at ?? "",
    ]);
    const existing = map.get(sig);
    if (existing) existing.codes.push(w.segment_code);
    else map.set(sig, { codes: [w.segment_code], window: w });
  }
  return [...map.entries()].map(([key, { codes, window }]) => {
    const labels = [...new Set(codes.map((c) => segmentsText(c) ?? c))];
    const prefix = labels.length === 1 && !labels[0].includes("–") ? "Segment" : "Segments";
    const segmentsLabel = `${prefix} ${labels.join(", ")}`;
    return { key, segmentsLabel, window, state: describeWindow(window, now) };
  });
}

/** Concise one-phrase summary of the earliest open/upcoming window across all segments. */
export function activeWindowSummary(windows: SegmentWindow[], now = Date.now()): string | undefined {
  if (!windows.length) return undefined;
  const regOpen = windows.filter((w) => w.registration_open);
  if (regOpen.length) {
    const soonest = regOpen
      .map((w) => w.registration_closes_at)
      .filter((x): x is string => !!x && Date.parse(x) > now)
      .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    return soonest ? `Closes ${formatDateTime(soonest)}` : "Registration open";
  }
  const addOpen = windows.some((w) => w.add_open);
  const dropOpen = windows.some((w) => w.drop_open);
  if (addOpen && dropOpen) return "Add & drop open";
  if (addOpen) return "Add open";
  if (dropOpen) return "Drop only";
  const nextOpens = windows
    .flatMap((w) => [w.registration_opens_at, w.add_drop_opens_at])
    .filter((x): x is string => !!x && new Date(x).getTime() > now)
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  if (nextOpens) return `Opens ${formatDateTime(nextOpens)}`;
  return "Registration closed";
}
