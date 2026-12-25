import { Cache, LocalStorage, environment, getPreferenceValues } from "@raycast/api";
import * as fs from "node:fs";
import * as path from "node:path";
import { AuthError, Call, DishaError, Method, OffCampusError, auth, disha, readResponse, request, send } from "./api";
import { acquireFileLock, releaseFileLock } from "./lock";

// Raycast's LocalStorage is an encrypted database only this extension can read.
// Tokens live there and nowhere else: never in preferences, files, logs, or Cache.

const SESSION_KEY = "session";
const CHALLENGE_KEY = "otpChallenge";
/** Refresh when the 15-minute access token has less than this left. */
const MARGIN_MS = 60_000;
/** Exceeds the 20s refresh HTTP timeout so a slow refresh never loses its lock mid-flight. */
const LOCK_LEASE_MS = 30_000;
const LOCK_WAIT_MS = 25_000;

export type Session = {
  accessToken: string;
  refreshToken: string;
  sessionId?: string;
  roll: string;
  name: string;
  email: string;
  /** Normalized preference email used to authenticate (may be an alias or subdomain). */
  loginEmail?: string;
  loggedInAt: number;
  refreshedAt: number;
};

/** Who is logged in, without the tokens. Kept in Cache so commands render immediately on open. */
export type Profile = Pick<Session, "roll" | "name" | "email" | "loginEmail">;

const cache = new Cache();
const PROFILE_KEY = "profile";

export function getProfile(): Profile | undefined {
  try {
    const p = JSON.parse(cache.get(PROFILE_KEY) ?? "null") as Profile | null;
    return p?.roll ? p : undefined;
  } catch {
    return undefined;
  }
}

export function profileMatchesEmail(profile: Profile | undefined, email: string | undefined): boolean {
  if (!profile || !email) return false;
  const target = email.trim().toLowerCase();
  if (!target) return false;
  return profile.email.toLowerCase() === target || profile.loginEmail?.toLowerCase() === target;
}

/**
 * Synchronous check for cache-only commands and widgets: true when cached account data still
 * belongs to the currently configured institute email (zero network or LocalStorage work).
 */
export function isCurrentAccountCached(): boolean {
  const profile = getProfile();
  if (!profile) return false;
  try {
    const pref = getPreferenceValues<Preferences>().email?.trim().toLowerCase();
    if (!pref) return true;
    return profileMatchesEmail(profile, pref);
  } catch {
    return true;
  }
}

/** Rebuilds the cached profile from the stored login when Raycast has evicted Cache. */
export async function restoreProfile(): Promise<Profile | undefined> {
  try {
    const s = await read();
    if (!s) return undefined;
    const profile: Profile = { roll: s.roll, name: s.name, email: s.email, loginEmail: s.loginEmail };
    cache.set(PROFILE_KEY, JSON.stringify(profile));
    return profile;
  } catch {
    return undefined;
  }
}

async function read(): Promise<Session | undefined> {
  const raw = await LocalStorage.getItem<string>(SESSION_KEY);
  if (!raw) return undefined;
  try {
    const s = JSON.parse(raw) as Session;
    return s.accessToken && s.refreshToken && s.roll ? s : undefined;
  } catch {
    return undefined;
  }
}

async function saveSession(s: Session): Promise<void> {
  const previous = getProfile();
  if (previous?.roll && previous.roll !== s.roll) {
    clearAllCaches();
    for (const fn of cleanups) fn();
  }
  await LocalStorage.setItem(SESSION_KEY, JSON.stringify(s));
  const profile: Profile = { roll: s.roll, name: s.name, email: s.email, loginEmail: s.loginEmail };
  if (
    previous?.roll !== s.roll ||
    previous.email !== s.email ||
    previous.name !== s.name ||
    previous.loginEmail !== s.loginEmail
  ) {
    cache.set(PROFILE_KEY, JSON.stringify(profile));
    notify(profile);
  }
}

/**
 * Clears the root Cache AND all namespaced Cache subdirectories (such as those created by
 * @raycast/utils's `useCachedPromise`) so no private academic data remains on disk after logout.
 */
function clearAllCaches(): void {
  cache.clear();
  try {
    const dir = cache.storageDirectory;
    if (!dir || !fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        new Cache({ namespace: entry.name }).clear();
      } catch {
        // Ignore individual namespace notification failures.
      }
      try {
        fs.rmSync(path.join(dir, entry.name), { recursive: true, force: true });
      } catch {
        // Best-effort cleanup of subdirectory files.
      }
    }
  } catch {
    // Root cache was already cleared above.
  }
}

/** Forgets the login and wipes all cached account data across every namespace. */
export async function clearSession(options: { silent?: boolean } = {}): Promise<void> {
  await LocalStorage.removeItem(SESSION_KEY);
  await LocalStorage.removeItem(CHALLENGE_KEY);
  clearAllCaches();
  for (const fn of cleanups) fn();
  // Silent when the command is about to close anyway: notifying would mount OtpForm and send an OTP.
  if (!options.silent) notify(undefined);
}

/** Lets other modules drop in-memory account state (the hostel cookie) without a circular import. */
const cleanups = new Set<() => void>();
export function onSessionCleared(fn: () => void) {
  cleanups.add(fn);
}

/** Ends the session locally and attempts to revoke the refresh token on Disha. */
export async function logOut(options: { silent?: boolean } = {}): Promise<{ revokedRemotely: boolean }> {
  const s = await read();
  await clearSession(options);
  if (!s) return { revokedRemotely: true };
  try {
    await auth.logout(s.refreshToken);
    return { revokedRemotely: true };
  } catch {
    return { revokedRemotely: false };
  }
}

const listeners = new Set<(p: Profile | undefined) => void>();
export function onProfileChange(fn: (p: Profile | undefined) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function notify(p: Profile | undefined) {
  for (const fn of listeners) fn(p);
}

/** The JWT's exp in ms, read without verifying (only the server verifies). */
function expiresAt(token: string): number {
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as {
      exp?: number;
    };
    return typeof claims.exp === "number" ? claims.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

// ---------- Refresh ----------
// Nothing runs in the background. When a command needs Disha and the 15-minute access token is
// expiring or rejected, one request rotates the single-use refresh token and carries on.
// Concurrent calls within a command share `inflight`; concurrent commands coordinate through a
// POSIX O_CREAT|O_EXCL file lock (`refresh.lock`, containing only a UUID and expiry timestamp).

let inflight: Promise<Session | undefined> | undefined;

function lockFilePath(): string {
  return path.join(environment.supportPath, "refresh.lock");
}

/**
 * Returns a session with a live access token, refreshing it first if needed. `failedToken` forces
 * a refresh when the server rejected a token that still looked unexpired locally.
 * Resolves to undefined when the login has ended and the user must enter an OTP again.
 */
export async function getSession(failedToken?: string): Promise<Session | undefined> {
  const joinedExisting = inflight !== undefined;
  inflight ??= refreshIfNeeded(failedToken).finally(() => (inflight = undefined));
  const s = await inflight;
  // If we joined an in-flight call that didn't know `failedToken` was rejected, run at most ONE
  // follow-up forced refresh (never recurse unboundedly).
  if (joinedExisting && failedToken && s?.accessToken === failedToken) {
    inflight ??= refreshIfNeeded(failedToken).finally(() => (inflight = undefined));
    return await inflight;
  }
  return s;
}

async function refreshIfNeeded(failedToken?: string): Promise<Session | undefined> {
  const stale = (s: Session) => expiresAt(s.accessToken) - Date.now() < MARGIN_MS || s.accessToken === failedToken;

  let s = await read();
  if (!s || !stale(s)) return s;

  const lockPath = lockFilePath();
  const owner = await acquireFileLock(lockPath, { waitMs: LOCK_WAIT_MS, leaseMs: LOCK_LEASE_MS });
  try {
    // Another command may have rotated the token while we waited for the lock.
    s = await read();
    if (!s || !stale(s)) return s;
    // The refresh token is single-use: never spend it without holding exclusive ownership.
    if (!owner) throw new DishaError("Disha is busy refreshing your login. Try again.");

    try {
      const t = await auth.refresh(s.refreshToken);
      // Logged out or rotated while our request was in flight: don't restore a stale session.
      const latest = await read();
      if (latest?.refreshToken !== s.refreshToken) return latest;
      if (
        typeof t?.access_token !== "string" ||
        !t.access_token ||
        typeof t.refresh_token !== "string" ||
        !t.refresh_token
      )
        throw new DishaError("Disha returned an incomplete login. Try again.");
      const next: Session = {
        ...s,
        accessToken: t.access_token,
        refreshToken: t.refresh_token,
        sessionId: t.session_id ?? s.sessionId,
        refreshedAt: Date.now(),
      };
      await saveSession(next);
      return next;
    } catch (e) {
      // Off campus the refresh never reached Disha: keep the login for when the VPN is back.
      if (e instanceof OffCampusError) throw e;
      const status = (e as { status?: number })?.status;
      if (status !== 400 && status !== 401 && status !== 403) throw e;
      // If another command already cleared or rotated the token in the meantime, don't clobber or notify.
      const latest = await read();
      if (!latest || latest.refreshToken !== s.refreshToken) return latest;
      await clearSession();
      return undefined;
    }
  } finally {
    if (owner) await releaseFileLock(lockPath, owner);
  }
}

// ---------- Logged-in requests ----------

// A pushed view can outlive a change of account. Never send its URL or draft
// with another student's login, including on the retry after a 401.
async function sessionFor(roll: string, failedToken?: string) {
  const session = await getSession(failedToken);
  if (!session) throw new AuthError();
  if (session.roll !== roll) throw new DishaError("Your account changed. Reopen this command.");
  return session;
}

export function api(roll: string) {
  const call: Call = async <T>(method: Method, path: string, body?: unknown, timeoutMs?: number): Promise<T> => {
    const session = await sessionFor(roll);
    try {
      return await request<T>(method, path, { token: session.accessToken, body, timeoutMs });
    } catch (e) {
      if (!(e instanceof AuthError)) throw e;
      const next = await sessionFor(roll, session.accessToken);
      return request<T>(method, path, { token: next.accessToken, body, timeoutMs });
    }
  };
  return disha(call, roll);
}

/** A logged-in GET whose body the caller reads as a stream, for the 21 MB baskets response. */
export async function stream(roll: string, pathStr: string, timeoutMs: number): Promise<Response> {
  let s = await sessionFor(roll);
  let res = await send("GET", pathStr, { token: s.accessToken, timeoutMs });
  if (res.status === 401) {
    await res.body?.cancel();
    s = await sessionFor(roll, s.accessToken);
    res = await send("GET", pathStr, { token: s.accessToken, timeoutMs });
  }
  if (res.status === 401) {
    await res.body?.cancel();
    throw new AuthError();
  }
  // A 403 here is either Disha's own refusal or the off-campus page: readResponse tells them apart.
  if (res.status === 403) await readResponse(res, "Disha");
  return res;
}

/** Turns fresh tokens from the OTP form into a stored session. */
export async function startSession(
  tokens: { access_token: string; refresh_token: string; session_id?: string },
  loginEmail?: string,
) {
  if (
    typeof tokens?.access_token !== "string" ||
    !tokens.access_token ||
    typeof tokens?.refresh_token !== "string" ||
    !tokens.refresh_token
  ) {
    throw new DishaError("Disha returned an incomplete login. Try again.");
  }
  const me = await auth.me(tokens.access_token);
  if (typeof me?.id !== "string" || !me.id || typeof me?.email !== "string" || !me.email) {
    throw new DishaError("Disha returned an incomplete profile. Try again.");
  }
  const now = Date.now();
  const s: Session = {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    sessionId: tokens.session_id,
    roll: me.id,
    name: me.name || me.id,
    email: me.email,
    loginEmail: loginEmail?.trim().toLowerCase() || undefined,
    loggedInAt: now,
    refreshedAt: now,
  };
  await saveSession(s);
  return s;
}
