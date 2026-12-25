import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

type LockPayload = { owner: string; until: number };

export type FileLockOptions = {
  /** Maximum time to wait for the lock before giving up (ms). */
  waitMs?: number;
  /** Lease duration held by the winner (ms). Must exceed the guarded operation's timeout. */
  leaseMs?: number;
  /** Delay between contention retries (ms). */
  pollMs?: number;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function parsePayload(raw: string): LockPayload | undefined {
  try {
    const parsed = JSON.parse(raw) as Partial<LockPayload>;
    if (typeof parsed.owner === "string" && typeof parsed.until === "number") {
      return { owner: parsed.owner, until: parsed.until };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function inspectStale(lockPath: string, leaseMs: number): Promise<{ stale: boolean; owner?: string }> {
  const [raw, stat] = await Promise.all([fs.readFile(lockPath, "utf8"), fs.stat(lockPath)]);
  const payload = parsePayload(raw);
  if (payload) {
    return { stale: payload.until < Date.now(), owner: payload.owner };
  }
  // Never race with a freshly-created lock whose holder is mid-writeFile.
  return { stale: Date.now() - stat.mtimeMs > leaseMs };
}

/**
 * Safely removes a stale lock using an atomic `.reap` guard so two contenders can never
 * remove a fresh lock that a faster process just acquired after the stale one was cleared.
 */
async function tryReapStaleLock(lockPath: string, leaseMs: number): Promise<boolean> {
  const reapPath = `${lockPath}.reap`;
  let reapHandle: fs.FileHandle | undefined;
  try {
    reapHandle = await fs.open(reapPath, "wx", 0o600);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EEXIST") {
      // Clean up a stuck reaper file only if its process crashed long ago.
      try {
        const stat = await fs.stat(reapPath);
        if (Date.now() - stat.mtimeMs > leaseMs) {
          await fs.unlink(reapPath).catch(() => undefined);
        }
      } catch {
        // Already removed.
      }
    }
    return false;
  }

  try {
    await reapHandle.close();
    reapHandle = undefined;
    const check = await inspectStale(lockPath, leaseMs).catch(() => ({ stale: false }));
    if (check.stale) {
      await fs.unlink(lockPath).catch(() => undefined);
      return true;
    }
    return false;
  } finally {
    if (reapHandle) await reapHandle.close().catch(() => undefined);
    await fs.unlink(reapPath).catch(() => undefined);
  }
}

const RETRYABLE_OPEN_CODES = new Set(["EEXIST", "EPERM", "EACCES", "EBUSY"]);

/**
 * Kernel-atomic cross-process mutex built on POSIX O_CREAT|O_EXCL (`open("wx")`).
 * Contains only an ephemeral UUID and expiry timestamp — never credentials or user data.
 * Never fails open: returns `undefined` if exclusivity cannot be obtained within `waitMs`.
 */
export async function acquireFileLock(lockPath: string, opts: FileLockOptions = {}): Promise<string | undefined> {
  const waitMs = opts.waitMs ?? 25_000;
  const leaseMs = opts.leaseMs ?? 30_000;
  const pollMs = opts.pollMs ?? 80;
  const me = randomUUID();
  const deadline = Date.now() + waitMs;

  await fs.mkdir(path.dirname(lockPath), { recursive: true });

  while (Date.now() < deadline) {
    try {
      const fh = await fs.open(lockPath, "wx", 0o600);
      try {
        await fh.writeFile(JSON.stringify({ owner: me, until: Date.now() + leaseMs }), "utf8");
      } catch (writeErr) {
        await fh.close().catch(() => undefined);
        await fs.unlink(lockPath).catch(() => undefined);
        throw writeErr;
      }
      await fh.close();
      return me;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (!code || !RETRYABLE_OPEN_CODES.has(code)) throw err;

      if (code === "EEXIST") {
        let stale = false;
        let disappeared = false;
        try {
          stale = (await inspectStale(lockPath, leaseMs)).stale;
        } catch (inspectErr) {
          const inspectCode = (inspectErr as NodeJS.ErrnoException)?.code;
          if (inspectCode === "ENOENT") disappeared = true;
        }
        if (disappeared) continue;

        if (stale) {
          const reaped = await tryReapStaleLock(lockPath, leaseMs);
          if (reaped) continue;
        }
      }

      const jitter = Math.floor(Math.random() * 25);
      await sleep(Math.min(pollMs + jitter, Math.max(10, deadline - Date.now())));
    }
  }

  return undefined;
}

/** Releases the file lock only if it is still owned by `owner` and its lease has not expired. */
export async function releaseFileLock(lockPath: string, owner: string): Promise<void> {
  const reapPath = `${lockPath}.reap`;
  let guardHandle: fs.FileHandle | undefined;
  try {
    // Coordinate with tryReapStaleLock so a slow release cannot unlink a successor's fresh lock.
    guardHandle = await fs.open(reapPath, "wx", 0o600).catch(() => undefined);
    const raw = await fs.readFile(lockPath, "utf8");
    const payload = parsePayload(raw);
    if (payload?.owner === owner && payload.until > Date.now()) {
      await fs.unlink(lockPath);
    }
  } catch {
    // Already released or removed.
  } finally {
    if (guardHandle) {
      await guardHandle.close().catch(() => undefined);
      await fs.unlink(reapPath).catch(() => undefined);
    }
  }
}
