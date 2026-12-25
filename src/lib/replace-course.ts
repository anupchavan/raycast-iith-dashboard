import { AuthError } from "./api";
import type { disha, RegisterBody } from "./api";
import { phaseOf } from "./offerings";
import {
  ClassMeeting,
  classes,
  findConflicts,
  meetingsFromCourses,
  parseMeetings,
  ScheduleConflict,
} from "./timetable";
import type { Draft, DraftItem, Offering, Validation } from "./types";

type Client = Pick<
  ReturnType<typeof disha>,
  "available" | "draft" | "myCourses" | "timetable" | "validate" | "queueDrop" | "queueAdd" | "removeDraftItem"
>;

const slotMessage = /^(?:you already have a course in this timetable slot|timetable slot conflict)[.!]?$/i;

export function isSlotOnly(o: Offering) {
  const message = o.ineligibility_message?.trim();
  return message ? slotMessage.test(message) : isSlotClash(o);
}

export function slotRefusal(value: Validation | Error | null | undefined) {
  if (!value) return false;
  if (value instanceof Error) return value instanceof SlotRefusal || slotMessage.test(value.message.trim());
  const failed = value.checks?.filter((c) => !c.passed) ?? [];
  if (failed.length)
    return failed.every((c) => (c.message?.trim() ? slotMessage.test(c.message.trim()) : c.name === "slot_conflict"));
  const message = value.message?.trim();
  return message ? slotMessage.test(message) : ["105", "SLOT_CONFLICT"].includes(String(value.code));
}

class SlotRefusal extends Error {}

export function isSlotClash(o: Offering) {
  return (
    ["105", "SLOT_CONFLICT"].includes(String(o.ineligibility_code)) ||
    /already have a course in this timetable slot|timetable slot conflict/i.test(o.ineligibility_message ?? "")
  );
}

// Pulse can still report an occupied slot until a pending drop is submitted.
// Keep that meeting for the replacement preview and verify its draft item before any write.
export function registrationConflicts(
  target: Offering,
  meetings: ClassMeeting[],
  drops: DraftItem[],
): ScheduleConflict[] {
  return findConflicts(target, meetings).flatMap((conflict) => {
    const drop = drops.find((d) =>
      conflict.withOfferingId && d.offering_id
        ? d.offering_id === conflict.withOfferingId
        : d.course_code === conflict.withCode,
    );
    if (!drop) return [conflict];
    if (!isSlotClash(target)) return [];
    return [{ ...conflict, pendingDropId: drop.id }];
  });
}

function changed(): never {
  throw new Error("Registration has changed. Refresh and review the conflicts again.");
}

function checkDraft(draft: Draft, period: string) {
  if (draft.period_name?.trim() !== period || !Array.isArray(draft.pending)) changed();
  const ids = new Set<string>();
  const offerings = new Set<string>();
  for (const x of draft.pending) {
    if (
      !x.id ||
      ids.has(x.id) ||
      !x.offering_id ||
      offerings.has(x.offering_id) ||
      !/^(add|drop)$/i.test(x.action ?? "")
    )
      changed();
    ids.add(x.id);
    offerings.add(x.offering_id);
  }
  return draft.pending;
}

// Restoring a removed addition gives it a new draft item ID.
export function sameItems(a: DraftItem[], b: DraftItem[], compareIds = true) {
  if (a.length !== b.length) return false;
  const used = new Set<number>();
  return a.every((x) => {
    const idx = b.findIndex(
      (y, i) =>
        !used.has(i) &&
        (!compareIds || x.id === y.id) &&
        x.offering_id === y.offering_id &&
        x.action === y.action &&
        x.basket_id === y.basket_id &&
        x.registration_type === y.registration_type &&
        x.credits === y.credits &&
        x.course_name === y.course_name,
    );
    if (idx < 0) return false;
    used.add(idx);
    return true;
  });
}

function reason(validation: Validation | null | undefined, fallback: string) {
  const failed = validation?.checks
    ?.filter((c) => !c.passed)
    .map((c) => c.message)
    .filter(Boolean);
  const message = failed?.join(" ") || validation?.message || fallback;
  return slotRefusal(validation) ? new SlotRefusal(message) : new Error(message);
}

// A queued addition has to be removed by draft item ID, not by dropping a registration.
// Refuse to remove it unless its original registration options are available for recovery.
function restoreBody(item: DraftItem, offering: Offering): RegisterBody {
  if (
    !item.basket_id ||
    !item.registration_type ||
    (offering.credits_variable && item.credits == null) ||
    (offering.course_name_variable && !item.course_name)
  ) {
    throw new Error(`Review ${offering.course_code} in Pending Changes first. Its original options are missing.`);
  }
  return {
    offering_id: offering.offering_id,
    basket_id: item.basket_id,
    registration_type: item.registration_type,
    ...(offering.credits_variable ? { credits: item.credits! } : {}),
    ...(offering.course_name_variable ? { course_name: item.course_name } : {}),
  };
}

/** Called only after destructive confirmation. No submission or whole-draft reset. */
export async function replaceCourse(
  client: Client,
  period: string,
  offering: Offering,
  confirmed: ScheduleConflict[],
  body: RegisterBody,
  queuedIds: string[],
): Promise<void> {
  const [catalog, courses, timetable, draft] = await Promise.all([
    client.available(period),
    client.myCourses(),
    Promise.resolve()
      .then(() => client.timetable(period))
      .catch((e) => {
        if (e instanceof AuthError) throw e;
        return undefined;
      }),
    client.draft(period),
  ]);
  const pending = checkDraft(draft, period);
  const byId = new Map(catalog.items.map((o) => [o.offering_id, o]));
  const target = byId.get(body.offering_id);
  const registered = courses.filter((c) => c.period_name?.trim() === period);
  if (
    !target ||
    target.offering_id !== offering.offering_id ||
    target.course_code !== offering.course_code ||
    (target.windows?.registration_open === false && target.windows.add_open === false) ||
    !confirmed.length ||
    (timetable && timetable.items?.length && timetable.period_name?.trim() !== period) ||
    registered.some((c) => c.offering_id === body.offering_id) ||
    pending.some((x) => x.offering_id === body.offering_id)
  )
    changed();

  const drops = pending.filter((x) => x.action?.toLowerCase() === "drop");
  const meetings = timetable?.items?.length
    ? classes(timetable.items, registered, period)
    : meetingsFromCourses(registered);
  const adds = pending.filter((x) => x.action?.toLowerCase() === "add");
  for (const x of adds) {
    const o = byId.get(x.offering_id!);
    if (!o) changed();
    for (const m of parseMeetings(o.slot_time_range)) {
      meetings.push({
        ...m,
        code: o.course_code,
        name: o.course_name,
        segments: o.segment_code,
        offeringId: o.offering_id,
      });
    }
  }

  const conflicts = registrationConflicts(target, meetings, drops);
  const codes = new Set(confirmed.map((c) => c.withCode));
  if (conflicts.some((c) => !codes.has(c.withCode)) || new Set(conflicts.map((c) => c.withCode)).size !== codes.size)
    changed();

  const plan = [...codes].map((code) => {
    const matches = registered.filter((c) => c.course_code === code);
    const queued = adds.filter((x) => byId.get(x.offering_id!)?.course_code === code);
    const id = matches[0]?.offering_id ?? queued[0]?.offering_id;
    if (
      !id ||
      Boolean(queued.length) !== queuedIds.includes(id) ||
      matches.length + queued.length !== 1 ||
      [...confirmed, ...conflicts].some((c) => c.withCode === code && c.withOfferingId && c.withOfferingId !== id)
    )
      changed();
    const drop = drops.find((x) => x.offering_id === id);
    if ([...confirmed, ...conflicts].some((c) => c.withCode === code && c.pendingDropId !== drop?.id)) changed();
    if (drop) return undefined;
    const windows = matches[0]?.windows;
    if (windows && !windows.drop_open && !windows.registration_open)
      throw new Error(`The drop window for ${code} is closed.`);
    const item = queued[0];
    return { code, id, item, restore: item && restoreBody(item, byId.get(id)!) };
  });

  const validate = () => client.validate({ ...body, phase: phaseOf(target) });
  const preflight = await validate();
  if (!preflight.eligible && !slotRefusal(preflight)) {
    throw reason(preflight, `Disha refused ${target.course_code}.`);
  }

  const read = async () => checkDraft(await client.draft(period), period);
  let expected = pending;
  const undo: { before: DraftItem[]; reverse: () => Promise<void> }[] = [];
  try {
    for (const change of plan) {
      if (!change) continue;
      const { code, id, item, restore } = change;
      if (!sameItems(await read(), expected)) changed();
      const before = expected;
      if (item && restore) {
        const after = checkDraft(await client.removeDraftItem(period, item.id!), period);
        expected = expected.filter((x) => x.id !== item.id);
        if (!sameItems(after, expected)) changed();
        undo.push({
          before,
          reverse: async () => {
            if (!(await client.queueAdd(restore)).ok) changed();
          },
        });
      } else {
        const result = await client.queueDrop(id);
        if (!result.ok) throw reason(result.validation, `Disha refused to drop ${code}.`);
        const after = result.draft ? checkDraft(result.draft, period) : await read();
        const drop = after.find((x) => x.offering_id === id && x.action?.toLowerCase() === "drop");
        if (!drop || !sameItems(after, [...expected, drop])) changed();
        expected = after;
        undo.push({
          before,
          reverse: async () => {
            await client.removeDraftItem(period, drop.id!);
          },
        });
      }
    }
    const check = undo.length ? await validate() : preflight;
    if (!check.eligible) throw reason(check, `Disha refused ${target.course_code}.`);
    if (!sameItems(await read(), expected)) changed();
    const result = await client.queueAdd(body);
    if (!result.ok) throw reason(result.validation, `Disha refused ${target.course_code}.`);
    const final = await read();
    const added = final.find((x) => x.offering_id === body.offering_id && x.action?.toLowerCase() === "add");
    if (!added || !sameItems(final, [...expected, added])) changed();
  } catch (error) {
    // A timeout may mean a write succeeded. Never unwind a possibly completed swap,
    // or touch changes made in another client while this operation was running.
    try {
      if (!sameItems(await read(), expected)) changed();
      for (const { before, reverse } of undo.reverse()) {
        await reverse();
        if (!sameItems(await read(), before, false)) changed();
      }
    } catch {
      throw new Error("Review Pending Changes before submitting. Disha could not confirm the original draft.");
    }
    throw error;
  }
}
