import { Cache } from "@raycast/api";
import { clock, formatMinutes } from "./format";
import { IndiaClock, nowInIndia, toMinutes } from "./timetable";

// Public campus, EV, and city bus schedules from the IITH Dashboard (Lambda IITH, MIT).
// Trailing slash on /transport/ is required; without it the server returns 401.
const ORIGIN = "https://api.iith.dev";
const TRANSPORT_URL = `${ORIGIN}/transport/`;
const CITY_BUS_URL = `${ORIGIN}/transport/cityBus`;
export const IITH_DASHBOARD_URL = "https://iith.dev";

const TIMEOUT_MS = 10_000;
export const BUS_CACHE_TTL_MS = 24 * 60 * 60_000;

export type RouteKind = "campus" | "ev" | "city";

export type BusRoute = {
  id: string;
  rawName: string;
  name: string;
  kind: RouteKind;
  /** Deduplicated, sorted 24-hour "HH:MM" departures in IST. */
  times: string[];
};

export type BusSchedule = {
  campus: BusRoute[];
  ev: BusRoute[];
  city: BusRoute[];
};

export type CachedBusSchedule = {
  schedule: BusSchedule;
  fetchedAt: number;
};

export type NextDeparture = {
  /** 24-hour "HH:MM" in IST. */
  time: string;
  /** Minutes since IST midnight. */
  minutes: number;
  /** Minutes from now (0 when departing this minute). */
  inMinutes: number;
  tomorrow: boolean;
};

export type RouteSummary = {
  route: BusRoute;
  next: NextDeparture;
  upcoming: NextDeparture[];
};

const busCache = new Cache({ namespace: "bus" });
const SCHEDULE_KEY = "schedule";

const CITY_TOKENS: Record<string, string> = {
  iith: "IITH",
  ptc: "Patancheru",
  miya: "Miyapur",
};

/** Parses "HH:MM" or "HH:MM:SS" into normalized 24-hour "HH:MM", rejecting invalid values. */
export function parseBusTime(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw.trim());
  if (!match) return undefined;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = match[3] ? Number(match[3]) : 0;
  if (h < 0 || h > 23 || m < 0 || m > 59 || s < 0 || s > 59) return undefined;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Turns raw API route keys into readable names without hard-coding which routes exist. */
export function formatRouteName(raw: string, kind: RouteKind): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return "Route";
  if (kind === "city") {
    return cleaned
      .split(/\s*-\s*/)
      .filter(Boolean)
      .map((part) => {
        const mapped = CITY_TOKENS[part.toLowerCase()];
        return mapped ?? part[0].toUpperCase() + part.slice(1);
      })
      .join(" → ");
  }
  return cleaned.replace(/\s+to\s+/gi, " → ").replace(/\s*-\s*/g, " → ");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function parseRouteMap(raw: unknown, kind: RouteKind): BusRoute[] {
  if (!isRecord(raw)) return [];
  const routes: BusRoute[] = [];
  for (const [rawName, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue;
    const unique = new Set<string>();
    for (const entry of list) {
      const parsed = parseBusTime(entry);
      if (parsed) unique.add(parsed);
    }
    const times = [...unique].sort((a, b) => toMinutes(a) - toMinutes(b));
    if (!times.length) continue;
    routes.push({
      id: `${kind}:${rawName.trim().toLowerCase()}`,
      rawName,
      name: formatRouteName(rawName, kind),
      kind,
      times,
    });
  }
  return routes;
}

export function parseTransportResponse(raw: unknown): { campus: BusRoute[]; ev: BusRoute[] } {
  if (!isRecord(raw)) return { campus: [], ev: [] };
  return {
    campus: parseRouteMap(raw.bus, "campus"),
    ev: parseRouteMap(raw.EV, "ev"),
  };
}

export function parseCityBusResponse(raw: unknown): BusRoute[] {
  if (!isRecord(raw)) return [];
  return parseRouteMap(raw.bus, "city");
}

function isValidSchedule(s: unknown): s is BusSchedule {
  if (!isRecord(s)) return false;
  return Array.isArray(s.campus) && Array.isArray(s.ev) && Array.isArray(s.city);
}

export function readBusSchedule(): CachedBusSchedule | undefined {
  try {
    const parsed = JSON.parse(busCache.get(SCHEDULE_KEY) ?? "null") as CachedBusSchedule | null;
    if (parsed && typeof parsed.fetchedAt === "number" && isValidSchedule(parsed.schedule)) {
      return parsed;
    }
  } catch {
    // Ignore corrupt cache entries and refetch on next user open.
  }
  return undefined;
}

export function saveBusSchedule(entry: CachedBusSchedule): void {
  busCache.set(SCHEDULE_KEY, JSON.stringify(entry));
}

export function isBusCacheStale(cached: CachedBusSchedule | undefined, now = Date.now()): boolean {
  return !cached || now - cached.fetchedAt >= BUS_CACHE_TTL_MS;
}

async function fetchJson(endpoint: string): Promise<unknown> {
  const url = new URL(endpoint);
  if (url.origin !== ORIGIN) throw new Error("Refusing to call a host other than api.iith.dev.");
  const res = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Bus schedule request failed (${res.status}).`);
  return res.json();
}

/**
 * Fetches campus/EV and city bus schedules in parallel and updates the dedicated "bus" cache.
 * Preserves previously cached data for either half on partial failure.
 */
export async function refreshBusSchedule(): Promise<CachedBusSchedule> {
  const prev = readBusSchedule()?.schedule;
  const [transportRes, cityRes] = await Promise.allSettled([fetchJson(TRANSPORT_URL), fetchJson(CITY_BUS_URL)]);

  if (transportRes.status === "rejected" && cityRes.status === "rejected") {
    throw transportRes.reason instanceof Error ? transportRes.reason : new Error("Unable to load bus schedule.");
  }

  const transport =
    transportRes.status === "fulfilled"
      ? parseTransportResponse(transportRes.value)
      : { campus: prev?.campus ?? [], ev: prev?.ev ?? [] };
  const city = cityRes.status === "fulfilled" ? parseCityBusResponse(cityRes.value) : (prev?.city ?? []);

  const schedule: BusSchedule = { campus: transport.campus, ev: transport.ev, city };
  const entry: CachedBusSchedule = { schedule, fetchedAt: Date.now() };
  saveBusSchedule(entry);
  return entry;
}

/** Remaining departures today (up to `limit`), or tomorrow's first departures once today's service ends. */
export function nextDepartures(route: BusRoute, now = nowInIndia(), limit = 12): NextDeparture[] {
  const today = route.times
    .map((time) => ({ time, minutes: toMinutes(time) }))
    .filter((d) => d.minutes >= now.minutes)
    .slice(0, limit)
    .map((d) => ({ ...d, inMinutes: d.minutes - now.minutes, tomorrow: false }));
  if (today.length) return today;

  return route.times.slice(0, Math.min(limit, 6)).map((time) => {
    const minutes = toMinutes(time);
    return { time, minutes, inMinutes: 1440 - now.minutes + minutes, tomorrow: true };
  });
}

function summarize(route: BusRoute, now: IndiaClock, limit = 12): RouteSummary | undefined {
  const upcoming = nextDepartures(route, now, limit);
  return upcoming.length ? { route, next: upcoming[0], upcoming } : undefined;
}

/**
 * Campus bus routes (always included) plus EV routes departing within `evHorizonMinutes` (default 3 h),
 * sorted soonest departure first.
 */
export function visibleCampusRoutes(schedule: BusSchedule, now = nowInIndia(), evHorizonMinutes = 180): RouteSummary[] {
  const campus = schedule.campus.map((r) => summarize(r, now)).filter((s): s is RouteSummary => !!s);
  const ev = schedule.ev
    .map((r) => summarize(r, now))
    .filter((s): s is RouteSummary => !!s && s.next.inMinutes <= evHorizonMinutes);

  return [...campus, ...ev].sort(
    (a, b) =>
      a.next.inMinutes - b.next.inMinutes ||
      (a.route.kind === b.route.kind ? a.route.name.localeCompare(b.route.name) : a.route.kind === "campus" ? -1 : 1),
  );
}

/** City bus routes (Patancheru, Miyapur, etc.), sorted soonest departure first. */
export function cityBusRoutes(schedule: BusSchedule, now = nowInIndia()): RouteSummary[] {
  return schedule.city
    .map((r) => summarize(r, now))
    .filter((s): s is RouteSummary => !!s)
    .sort((a, b) => a.next.inMinutes - b.next.inMinutes || a.route.name.localeCompare(b.route.name));
}

export function formatDepartureHint(dep: NextDeparture): string {
  // Just after midnight reads better as "in 15m" than "Tomorrow"; "Tomorrow" only for far-off departures.
  if (dep.tomorrow && dep.inMinutes > 180) return `Tomorrow ${clock(dep.time)}`;
  if (dep.inMinutes === 0) return `${clock(dep.time)} (Now)`;
  return `${clock(dep.time)} (in ${formatMinutes(dep.inMinutes)})`;
}

export function routeMenuTitle(summary: RouteSummary): string {
  const prefix = summary.route.kind === "ev" ? "EV · " : "";
  return `${prefix}${summary.route.name} · ${formatDepartureHint(summary.next)}`;
}
