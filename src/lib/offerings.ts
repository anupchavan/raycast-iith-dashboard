import { Cache } from "@raycast/api";
import { DishaError } from "./api";
import { courseName } from "./format";
import { api, getProfile, stream } from "./session";
import { Offering } from "./types";

/** Every course on offer this semester, trimmed to what the catalog and registration form use. */
export async function loadOfferings(roll: string, period: string): Promise<Offering[]> {
  const res = await api(roll).available(period);
  return (res.items ?? [])
    .filter((o) => o?.offering_id)
    .map((o) => ({
      offering_id: o.offering_id,
      course_code: o.course_code,
      course_name: courseName(o.course_name),
      credits: o.credits,
      department_id: o.department_id,
      slot_code: o.slot_code,
      slot_time_range: o.slot_time_range,
      segment_code: o.segment_code,
      location: o.location,
      registered_count: o.registered_count,
      capacity: o.capacity,
      eligible: o.eligible,
      ineligibility_code: o.ineligibility_code,
      ineligibility_message: o.ineligibility_message,
      requires_backlog: o.requires_backlog,
      credits_variable: o.credits_variable,
      min_credits: o.min_credits,
      max_credits: o.max_credits,
      course_name_variable: o.course_name_variable,
      prerequisite_course_codes: o.prerequisite_course_codes,
      windows: o.windows,
    }))
    .sort((a, b) => a.course_code.localeCompare(b.course_code));
}

// A course is added under a basket (the curriculum requirement it counts toward). Disha only lists
// baskets inside a 21 MB payload repeating every offering once per basket. We scan the stream for
// just the ~19 basket headers without ever buffering or JSON-parsing the full payload, and cache
// them per semester.

export type Basket = { id: string; label: string };

const cache = new Cache();
const key = (roll: string, period: string) => `baskets:${roll}:${period}`;

export function cachedBaskets(roll: string, period: string): Basket[] | undefined {
  try {
    const kept = JSON.parse(cache.get(key(roll, period)) ?? "null") as Basket[] | null;
    return kept?.length ? kept : undefined;
  } catch {
    return undefined;
  }
}

/** Stream-scans UTF-8 chunks of the baskets response to extract basket headers without full JSON parsing. */
export async function parseBasketsStream(chunks: AsyncIterable<Uint8Array>): Promise<Basket[]> {
  const found = { basket_id: [] as string[], label: [] as string[], sort_order: [] as number[] };
  // Wait for a delimiter so a split between the digits of 12 cannot turn it into 1.
  const pattern = /"(basket_id|label)"\s*:\s*"((?:[^"\\]|\\.)*)"|"(sort_order)"\s*:\s*(-?\d+)(?=\s*[,}])/g;
  const decoder = new TextDecoder();
  let tail = "";

  const scan = (piece: string) => {
    const text = tail + piece;
    let last = 0;
    for (const m of text.matchAll(pattern)) {
      if (m[1] === "basket_id" || m[1] === "label") {
        found[m[1]].push(JSON.parse(`"${m[2]}"`) as string);
      } else {
        found.sort_order.push(Number(m[4]));
      }
      last = (m.index ?? 0) + m[0].length;
    }
    // Keep unmatched suffix in case a token straddles two chunk boundaries.
    tail = text.slice(Math.max(last, text.length - 300));
  };

  for await (const chunk of chunks) {
    scan(decoder.decode(chunk, { stream: true }));
  }
  const rem = decoder.decode();
  if (rem) scan(rem);

  const n = found.basket_id.length;
  if (!n || found.label.length !== n) throw new DishaError("Disha's list of baskets couldn't be read.");

  const seen = new Set<string>();
  return found.basket_id
    .map((id, i) => ({ id, label: found.label[i] || id, order: found.sort_order[i] ?? i }))
    .filter((b) => {
      if (b.id === "Backlog Re-registration" || seen.has(b.id)) return false;
      seen.add(b.id);
      return true;
    })
    .sort((a, b) => a.order - b.order)
    .map(({ id, label }) => ({ id, label }));
}

// AddCourse prefetches baskets while AddCourseForm may ask for them at the same moment:
// share one in-flight 21 MB stream per semester instead of downloading it twice.
const inflight = new Map<string, Promise<Basket[]>>();

export function loadBaskets(roll: string, period: string): Promise<Basket[]> {
  const kept = cachedBaskets(roll, period);
  if (kept) return Promise.resolve(kept);
  const k = key(roll, period);
  let pending = inflight.get(k);
  if (!pending) {
    pending = fetchBaskets(roll, period).finally(() => inflight.delete(k));
    inflight.set(k, pending);
  }
  return pending;
}

async function fetchBaskets(roll: string, period: string): Promise<Basket[]> {
  const res = await stream(roll, api(roll).basketsPath(period), 90_000);
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new DishaError(`Disha returned an error (${res.status}).`, res.status);
  }

  let baskets: Basket[];
  try {
    baskets = await parseBasketsStream(res.body);
  } catch (e) {
    await res.body.cancel().catch(() => undefined);
    if (e instanceof DishaError) throw e;
    const timedOut = e instanceof Error && e.name === "TimeoutError";
    throw new DishaError(timedOut ? "Disha took too long to respond." : "Couldn't reach Disha. Check your internet.");
  }
  // The response may finish after logout has cleared the cache.
  if (getProfile()?.roll === roll) cache.set(key(roll, period), JSON.stringify(baskets));
  return baskets;
}

/** Which validation rule set Disha checks an add against, matching the portal's own logic. */
export function phaseOf(o: Offering): "registration" | "add_drop" {
  return o.windows && o.windows.registration_open === false && o.windows.add_open === true
    ? "add_drop"
    : "registration";
}
