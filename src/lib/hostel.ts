import { AuthError, DishaError, readResponse } from "./api";
import { IST, istParts, toDate } from "./format";
import { getSession, onSessionCleared } from "./session";

// Mess registration runs on the hostel portal, a second host. It has no login of its own for
// students: it exchanges the Disha access token once for a short-lived session cookie.
const ORIGIN = "https://hostel.disha.iith.ac.in";
const TIMEOUT_MS = 20_000;

/** Lives only in memory for the current command run; cleared immediately on logout. */
let cookie: string | undefined;
let cookieRoll: string | undefined;
let generation = 0;
let signingIn: Promise<void> | undefined;
onSessionCleared(() => {
  generation++;
  cookie = undefined;
  cookieRoll = undefined;
  signingIn = undefined;
});

// A pending exchange or retry must never carry over to the next account.
function assertSession(current: number): void {
  if (current !== generation) throw new DishaError("The hostel session changed. Refresh and try again.");
}

async function send(method: "GET" | "POST", path: string, body?: unknown, withCookie = true): Promise<Response> {
  const url = new URL(`/api${path}`, ORIGIN);
  if (url.origin !== ORIGIN) throw new DishaError("Refusing to call a host other than hostel.disha.iith.ac.in.");
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (withCookie && cookie) headers["Cookie"] = cookie;
  try {
    return await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    const timedOut = e instanceof Error && e.name === "TimeoutError";
    throw new DishaError(
      timedOut
        ? "The hostel portal took too long to respond."
        : "Couldn't reach the hostel portal. Check your internet.",
    );
  }
}

// Parallel requests share one auth exchange instead of racing four exchanges.
function signIn(current: number, roll?: string): Promise<void> {
  signingIn ??= exchange(current, roll).finally(() => {
    if (generation === current) signingIn = undefined;
  });
  return signingIn;
}

async function exchange(current: number, roll?: string): Promise<void> {
  let session = await getSession();
  if (!session) throw new AuthError();
  assertSession(current);
  if (roll && session.roll !== roll) throw new DishaError("Your account changed. Reopen this command.");
  let res = await send("POST", "/auth/student-portal/exchange", { access_token: session.accessToken }, false);
  if (res.status === 401) {
    await res.body?.cancel();
    assertSession(current);
    // The Disha token may have expired between checks: renew once and retry the exchange.
    session = await getSession(session.accessToken);
    if (!session) throw new AuthError();
    assertSession(current);
    if (roll && session.roll !== roll) throw new DishaError("Your account changed. Reopen this command.");
    res = await send("POST", "/auth/student-portal/exchange", { access_token: session.accessToken }, false);
  }
  await read(res);
  assertSession(current);
  cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  if (!cookie) throw new DishaError("The hostel portal didn't start a session.");
  cookieRoll = session.roll;
}

/** A 401 from the hostel portal must not wipe the user's working Disha session. */
async function read<T>(res: Response): Promise<T> {
  if (res.status === 401) {
    await res.body?.cancel();
    throw new DishaError("The hostel portal didn't accept your Disha login.", 401);
  }
  return readResponse<T>(res, "The hostel portal");
}

async function hostel<T>(method: "GET" | "POST", path: string, body?: unknown, roll?: string): Promise<T> {
  const current = generation;
  if (roll) {
    const active = await getSession();
    if (!active) throw new AuthError();
    if (active.roll !== roll) {
      cookie = undefined;
      cookieRoll = undefined;
      throw new DishaError("Your account changed. Reopen this command.");
    }
    if (cookieRoll && cookieRoll !== roll) {
      cookie = undefined;
      cookieRoll = undefined;
    }
  }
  if (!cookie) await signIn(current, roll);
  assertSession(current);
  const sentCookie = cookie;
  let res = await send(method, path, body);
  if (res.status === 401) {
    await res.body?.cancel();
    assertSession(current);
    // A concurrent request may already have replaced the expired cookie.
    if (cookie === sentCookie) {
      cookie = undefined;
      cookieRoll = undefined;
    }
    if (!cookie) await signIn(current, roll);
    assertSession(current);
    res = await send(method, path, body);
  }
  const result = await read<T>(res);
  assertSession(current);
  return result;
}

export type MessSession = {
  id: string;
  session_name: string;
  start_date: string;
  end_date: string;
  applies_to: string[];
  can_register: boolean;
  registration_open: boolean;
  eligible_degrees?: string[] | null;
  /** Set when your degree isn't part of this session. */
  degree_block_reason?: string | null;
};

export type Sessions = {
  active_session?: MessSession | null;
  default_session_id?: string | null;
  open_sessions: MessSession[];
};

export type HallCapacity = {
  total: number;
  registered: number;
  available: number;
  available_veg?: number;
  available_non_veg?: number;
};

export type Capacity = {
  session_id: string;
  session_name: string;
  messes: Record<string, Record<string, HallCapacity>>;
};

/** Optional fields mirror the hostel portal's own code because this test account had no active registration. */
export type MyMess = {
  mess?: string;
  current_mess?: string;
  dining_type?: string;
  category?: string;
  status?: string;
  created_at?: string;
};

export type MessChoice = { mess: string; dining_type: string; category: string; session_id?: string };

/** One rebate request, as the hostel portal's own Rebate page lists it. */
export type Rebate = {
  id?: string;
  start_date: string;
  end_date: string;
  days?: number;
  reason?: string;
  status?: string;
  created_at?: string;
};

/** GET /rebate/my. Field names come from the portal's Rebate page; every one is optional so a missing one never breaks the view. */
export type RebateSummary = {
  remaining_days?: number;
  used_days?: number;
  rebate_max_days?: number;
  rebate_min_days?: number;
  rebates?: Rebate[];
};

/** The body the portal's Rebate form sends: dates as yyyy-MM-dd. */
export type RebateRequest = { start_date: string; end_date: string; reason: string };

export function messFor(roll?: string) {
  return {
    sessions: () => hostel<Sessions>("GET", "/registration/sessions-for-register", undefined, roll),
    capacity: () => hostel<Capacity>("GET", "/registration/capacity", undefined, roll),
    mine: () => hostel<MyMess | null>("GET", "/registration/my", undefined, roll),
    rebates: () => hostel<RebateSummary>("GET", "/rebate/my", undefined, roll),
    /** Sends a rebate request for the dates given. */
    requestRebate: (body: RebateRequest) => hostel<unknown>("POST", "/rebate/request", body, roll),
    /** Registers you for a mess for the session. */
    register: (choice: MessChoice) => hostel<unknown>("POST", "/registration/register", choice, roll),
  };
}

export const mess = messFor();

export const MEALS = [
  { value: "Veg", title: "Vegetarian" },
  { value: "Non-Veg", title: "Non-Vegetarian" },
];
export const mealsTitle = (category: string) => MEALS.find((m) => m.value === category)?.title ?? category;

/** Clear explanation whenever a student cannot register for a mess session. */
export function blockReasonOf(session: MessSession | undefined): string | undefined {
  if (!session) return undefined;
  const raw = session.degree_block_reason?.trim();
  if (raw) return raw;
  if (session.registration_open && !session.can_register) {
    if (session.eligible_degrees?.length) {
      return `Open to ${session.eligible_degrees.join(", ")} students only`;
    }
    return "Your degree isn't eligible for this session";
  }
  return undefined;
}

/** "Dec 1 – Dec 31, 2026" (US English, IST) instead of raw admin session names. */
export function sessionTitle(s: { start_date: string; end_date: string }): string {
  const start = toDate(s.start_date);
  const end = toDate(s.end_date);
  if (!start || !end) return `${s.start_date} – ${s.end_date}`;
  const sameYear = istParts(start).year === istParts(end).year;
  const fmt = (d: Date, year: boolean) =>
    d.toLocaleDateString("en-US", {
      timeZone: IST,
      month: "short",
      day: "numeric",
      year: year ? "numeric" : undefined,
    });
  return `${fmt(start, !sameYear)} – ${fmt(end, true)}`;
}

/** "MessA" -> "Mess A"; "UDH" -> "Upper Dining Hall". */
export const messTitle = (m: string) => m.replace(/^Mess(?=[A-Z])/, "Mess ");
export const hallTitle = (h: string) => (h === "UDH" ? "Upper Dining Hall" : h === "LDH" ? "Lower Dining Hall" : h);

const HALL_ORDER: Record<string, number> = { UDH: 0, LDH: 1 };

/** Deterministic alphabetical mess and dining hall ordering (Mess A before Mess B, UDH before LDH). */
export function sortedCapacityRows(capacity: Capacity): { mess: string; hall: string; stats: HallCapacity }[] {
  const rows: { mess: string; hall: string; stats: HallCapacity }[] = [];
  for (const m of Object.keys(capacity.messes ?? {}).sort((a, b) => a.localeCompare(b))) {
    const halls = capacity.messes[m] ?? {};
    for (const h of Object.keys(halls).sort(
      (a, b) => (HALL_ORDER[a] ?? 99) - (HALL_ORDER[b] ?? 99) || a.localeCompare(b),
    )) {
      rows.push({ mess: m, hall: h, stats: halls[h] });
    }
  }
  return rows;
}
