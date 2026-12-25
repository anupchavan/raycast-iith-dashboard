import {
  Available,
  CurrentPeriod,
  Draft,
  OpenPeriod,
  FeedbackForm,
  FeedbackPending,
  FeedbackPeriod,
  FeedbackSubmission,
  GradesVisibility,
  Me,
  MyCourse,
  OtpChallenge,
  QueueResult,
  RegistrationActivity,
  SubmitResult,
  Timetable,
  Tokens,
  Validation,
} from "./types";

// Disha's student API. Mess registration lives on a second host; see hostel.ts.
const ORIGIN = "https://pulse.iith.ac.in";
const TENANT = "iith";
const TIMEOUT_MS = 20_000;

export class DishaError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "DishaError";
  }
}

/** The login is missing, expired, or rejected. The command returns to the OTP form. */
export class AuthError extends DishaError {
  constructor(message = "Your Disha session has ended. Log in again.") {
    super(message, 401);
    this.name = "AuthError";
  }
}

/**
 * IITH answers every Disha host with a 403 HTML page when the Mac is off campus without the VPN.
 * The login is still good, so this is never treated as an ended session.
 */
export class OffCampusError extends DishaError {
  constructor() {
    super("Connect to IITH VPN or campus Wi-Fi", 403);
    this.name = "OffCampusError";
  }
}

/** Only IITH's own block page says this; Disha's own 403s are JSON and never match. */
const isOffCampusPage = (status: number, text: string) =>
  status === 403 && /not using IITH VPN or campus network/i.test(text);

export type Method = "GET" | "POST" | "DELETE";
type Options = { body?: unknown; token?: string; timeoutMs?: number };

/** Sends one request strictly to pulse.iith.ac.in and returns the raw response. */
export async function send(method: Method, path: string, opts: Options = {}): Promise<Response> {
  const url = new URL(`/api${path}`, ORIGIN);
  if (url.origin !== ORIGIN) throw new DishaError("Refusing to call a host other than pulse.iith.ac.in.");

  const headers: Record<string, string> = { Accept: "application/json", "X-Tenant-Key": TENANT };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.token) headers["Authorization"] = `Bearer ${opts.token}`;

  try {
    return await fetch(url, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      redirect: "error",
      signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS),
    });
  } catch (e) {
    const timedOut = e instanceof Error && e.name === "TimeoutError";
    throw new DishaError(timedOut ? "Disha took too long to respond." : "Couldn't reach Disha. Check your internet.");
  }
}

export async function request<T>(method: Method, path: string, opts: Options = {}): Promise<T> {
  return readResponse<T>(await send(method, path, opts), "Disha", { sessionAuth: Boolean(opts.token) });
}

export async function readResponse<T>(res: Response, who: string, opts: { sessionAuth?: boolean } = {}): Promise<T> {
  let text: string;
  try {
    text = await res.text();
  } catch (e) {
    const timedOut = e instanceof Error && e.name === "TimeoutError";
    throw new DishaError(timedOut ? `${who} took too long to respond.` : `Couldn't reach ${who}. Check your internet.`);
  }
  if (isOffCampusPage(res.status, text)) throw new OffCampusError();
  let json: unknown;
  let malformed = false;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    malformed = true;
  }
  // A 200 that isn't JSON is an HTML login or error page, not a valid API answer.
  if (res.ok && malformed) throw new DishaError(`${who} returned an unreadable response.`, res.status);
  if (!res.ok) {
    if (res.status === 401 && opts.sessionAuth !== false) throw new AuthError();
    const retry = Number(res.headers.get("Retry-After"));
    const fallback =
      res.status === 401
        ? `${who} rejected the credentials (401).`
        : res.status === 403
          ? `${who} denied the request (403).`
          : res.status >= 500
            ? `${who} is having trouble (${res.status}). Try again in a few minutes.`
            : `${who} returned an error (${res.status}).`;
    throw new DishaError(
      serverMessage(json) ?? fallback,
      res.status,
      Number.isFinite(retry) && retry > 0 ? retry : undefined,
    );
  }
  return json as T;
}

/** Extracts a short, display-safe message from a FastAPI-style error body. */
function serverMessage(json: unknown): string | undefined {
  if (!json || typeof json !== "object") return undefined;
  const o = json as Record<string, unknown>;
  let raw: unknown = o.detail ?? o.message;
  if (Array.isArray(raw)) {
    raw = raw
      .map((d) => (d as { msg?: string })?.msg)
      .filter(Boolean)
      .join(". ");
  }
  return typeof raw === "string" && raw.trim() ? raw.trim().slice(0, 200) : undefined;
}

const seg = encodeURIComponent;

// ---------- Login ----------

export const auth = {
  requestOtp: (identifier: string) => request<OtpChallenge>("POST", "/auth/otp/request", { body: { identifier } }),
  resendOtp: (challengeId: string) =>
    request<OtpChallenge>("POST", "/auth/otp/resend", { body: { challenge_id: challengeId } }),
  verifyOtp: (challengeId: string, otp: string) =>
    request<Tokens>("POST", "/auth/otp/verify", { body: { challenge_id: challengeId, otp } }),
  refresh: (refreshToken: string) =>
    request<Tokens>("POST", "/auth/refresh", { body: { refresh_token: refreshToken } }),
  logout: (refreshToken: string) =>
    request("POST", "/auth/logout", { body: { refresh_token: refreshToken }, timeoutMs: 4_000 }),
  me: (token: string) => request<Me>("GET", "/auth/me", { token }),
};

// ---------- Logged in ----------
// `call` comes from session.ts: it adds a live access token and retries once after a refresh.

export type Call = <T>(method: Method, path: string, body?: unknown, timeoutMs?: number) => Promise<T>;

export type RegisterBody = {
  offering_id: string;
  basket_id: string;
  registration_type: string;
  credits?: number;
  course_name?: string;
};

export function disha(call: Call, roll: string) {
  const r = seg(roll);
  const reg = `/course-registration/${r}`;
  return {
    hostelFeeAccess: () => call<unknown>("GET", "/finance/hostel-payment-demands/access"),
    hostelFees: () => call<unknown>("GET", "/finance/hostel-payment-demands"),
    transactions: () => call<unknown>("GET", "/finance/payments"),
    /** Path of the 21 MB baskets response. Only offerings.ts reads it, as a stream. */
    basketsPath: (period: string) => `${reg}/baskets?period=${seg(period)}`,
    myCourses: () => call<MyCourse[]>("GET", `${reg}/my-courses`),
    timetable: (period: string) => call<Timetable>("GET", `${reg}/timetable?period=${seg(period)}`),
    currentPeriod: () => call<CurrentPeriod>("GET", `${reg}/current-period`),
    /** Periods open for registration, newest first. Pre-registration for next semester appears here, not in current-period. */
    openPeriods: () => call<OpenPeriod[]>("GET", `${reg}/periods`),
    draft: (period: string) => call<Draft>("GET", `${reg}/draft?period=${seg(period)}`),
    activity: (limit = 50) => call<RegistrationActivity>("GET", `${reg}/activity?limit=${limit}`),
    /** Every offering of the period, once (~1 MB). */
    available: (period: string) => call<Available>("GET", `${reg}/available?period=${seg(period)}`),

    // Registration mutations: add and drop only queue into the draft; submit applies the draft.
    validate: (body: RegisterBody & { phase: string }) => call<Validation>("POST", `${reg}/validate`, body),
    queueAdd: (body: RegisterBody) => call<QueueResult>("POST", `${reg}/register`, body),
    queueDrop: (offeringId: string) => call<QueueResult>("POST", `${reg}/drop`, { offering_id: offeringId }),
    removeDraftItem: (period: string, itemId: string) =>
      call<Draft>("DELETE", `${reg}/draft/item?period=${seg(period)}&item_id=${seg(itemId)}`),
    submitDraft: (period: string) => call<SubmitResult>("POST", `${reg}/submit?period=${seg(period)}`),

    feedbackPeriods: () => call<FeedbackPeriod[]>("GET", `/feedback/${r}/periods`),
    feedbackPending: (period: string) =>
      call<FeedbackPending>("GET", `/feedback/${r}/pending?period_name=${seg(period)}`),
    feedbackForm: (offeringId: string) => call<FeedbackForm>("GET", `/feedback/${r}/offerings/${seg(offeringId)}`),
    /** Anonymous and final: Disha does not allow editing feedback after submission. */
    submitFeedback: (offeringId: string, body: FeedbackSubmission) =>
      call<unknown>("POST", `/feedback/${r}/offerings/${seg(offeringId)}`, body),
    grades: (period: string) =>
      call<GradesVisibility>("GET", `/feedback/${r}/grades-visibility?period_name=${seg(period)}`),
  };
}

/** Disha portal URLs for Open in Browser and Form.LinkAccessory. */
export const web = {
  home: `${ORIGIN}/dashboard`,
  grades: `${ORIGIN}/academic-grades`,
  feedback: `${ORIGIN}/academic-feedback`,
  registration: `${ORIGIN}/academic-registration`,
  timetable: `${ORIGIN}/timetable`,
  courses: `${ORIGIN}/course-info`,
  forms: `${ORIGIN}/forms`,
  mess: `${ORIGIN}/forms/mess-registration`,
  rebate: "https://hostel.disha.iith.ac.in/rebate",
};
