import { Cache } from "@raycast/api";
import { matchDishImage } from "./dish-images";
import { clock, fromIst } from "./format";
import { hallTitle } from "./hostel";
import { DAYS, IndiaClock, nowInIndia } from "./timetable";

// Public mess menu served by the IITH Dashboard (Lambda IITH, MIT).
// Trailing slash is required; without it the server returns 401.
const MENU_ORIGIN = "https://api.iith.dev";
const MENU_URL = `${MENU_ORIGIN}/mess_menu/`;
const TIMEOUT_MS = 15_000;
const MAX_BOUNDARY_MS = 6 * 60 * 60_000;

export type DiningHall = "UDH" | "LDH";
export type MealName = "Breakfast" | "Lunch" | "Snacks" | "Dinner";
export type MessMenuPayload = Record<string, Record<string, Record<string, string[]>>>;

type CachedMenu = {
  fetchedIstDay: string;
  data: MessMenuPayload;
};

const cache = new Cache();
const MENU_KEY = "mess-menu-daily";
const HALL_KEY = "mess-registered-hall";

function normalizeHall(raw: string | null | undefined): DiningHall | undefined {
  const s = (raw ?? "").trim().toUpperCase();
  if (s === "UDH" || s === "LDH") return s;
  return undefined;
}

/** Caches the student's registered dining hall from Mess Registration (wiped on logout by session.ts). */
export function saveRegisteredHall(raw: string | null | undefined): void {
  const hall = normalizeHall(raw);
  if (!hall) {
    clearRegisteredHall();
    return;
  }
  if (cache.get(HALL_KEY) !== hall) cache.set(HALL_KEY, hall);
}

export function clearRegisteredHall(): void {
  if (cache.has(HALL_KEY)) cache.remove(HALL_KEY);
}

export function readRegisteredHall(): DiningHall | undefined {
  return normalizeHall(cache.get(HALL_KEY));
}

/**
 * Picks which hall's menu to show: an explicit UDH/LDH widget preference wins; otherwise "auto"
 * uses the registered hall cached by Mess Registration, falling back to UDH.
 */
export function resolveDiningHall(preference: string | undefined): DiningHall {
  const explicit = normalizeHall(preference);
  if (explicit) return explicit;
  return readRegisteredHall() ?? "UDH";
}

export function istDayKey(now = nowInIndia()): string {
  return `${now.year}-${String(now.month).padStart(2, "0")}-${String(now.dayOfMonth).padStart(2, "0")}`;
}

// A successful HTTP response can still be an error object. Require at least one
// usable hall/day/meal list before replacing the last working weekly menu.
function isMenu(value: unknown): value is MessMenuPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).some(([hall, days]) => {
    if (!/^(UDH|LDH)( Additional)?$/i.test(hall) || !days || typeof days !== "object") return false;
    return Object.entries(days).some(([day, meals]) => {
      if (!DAYS.some((d) => d.toLowerCase() === day.toLowerCase()) || !meals || typeof meals !== "object") return false;
      return Object.entries(meals).some(
        ([meal, items]) =>
          /^(Breakfast|Lunch|Snacks|Dinner)$/i.test(meal) &&
          Array.isArray(items) &&
          items.length > 0 &&
          items.every((item) => typeof item === "string") &&
          items.some((item) => item.trim().length > 0),
      );
    });
  });
}

export function readMessMenuCache(): CachedMenu | undefined {
  try {
    const parsed = JSON.parse(cache.get(MENU_KEY) ?? "null") as CachedMenu | null;
    if (parsed && typeof parsed.fetchedIstDay === "string" && isMenu(parsed.data)) {
      return parsed;
    }
  } catch {
    // Ignore corrupt cache entries and re-fetch on demand.
  }
  return undefined;
}

function saveMessMenuCache(fetchedIstDay: string, data: MessMenuPayload): void {
  cache.set(MENU_KEY, JSON.stringify({ fetchedIstDay, data }));
}

async function fetchMessMenu(): Promise<MessMenuPayload> {
  const url = new URL(MENU_URL);
  if (url.origin !== MENU_ORIGIN) throw new Error("Refusing to call a host other than api.iith.dev.");
  const res = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Mess menu request failed (${res.status}).`);
  const json: unknown = await res.json();
  if (!isMenu(json)) {
    throw new Error("Mess menu response was unreadable.");
  }
  return json;
}

/**
 * Returns today's cached menu immediately with zero network requests when already fetched on this
 * IST day; otherwise fetches once from api.iith.dev/mess_menu/ and updates the cache.
 */
export async function loadDailyMessMenu(todayIstDay: string, refreshNonce: number): Promise<MessMenuPayload> {
  const cached = readMessMenuCache();
  if (refreshNonce === 0 && cached && cached.fetchedIstDay === todayIstDay) {
    return cached.data;
  }
  try {
    const fresh = await fetchMessMenu();
    saveMessMenuCache(todayIstDay, fresh);
    return fresh;
  } catch (e) {
    if (refreshNonce === 0 && cached) return cached.data;
    throw e;
  }
}

export type ActiveMeal = {
  meal: MealName;
  weekday: string;
  isTomorrow: boolean;
  isServing: boolean;
  start: string;
  end: string;
  nextBoundaryMs: number;
};

type MealSpec = { meal: MealName; start: string; end: string; startMin: number; endMin: number };

function mealsForDay(dayIndex: number): MealSpec[] {
  const weekend = dayIndex === 5 || dayIndex === 6;
  return [
    { meal: "Breakfast", start: "07:30", end: weekend ? "10:30" : "10:00", startMin: 450, endMin: weekend ? 630 : 600 },
    { meal: "Lunch", start: "12:30", end: "14:45", startMin: 750, endMin: 885 },
    { meal: "Snacks", start: "17:00", end: "18:00", startMin: 1020, endMin: 1080 },
    { meal: "Dinner", start: "19:30", end: "21:30", startMin: 1170, endMin: 1290 },
  ];
}

function boundaryDelay(now: IndiaClock, dayOffset: number, hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  const target = fromIst(now.year, now.month, now.dayOfMonth + dayOffset, h, m, 0).getTime();
  return Math.min(MAX_BOUNDARY_MS, Math.max(1_000, target - now.instant.getTime() + 1_000));
}

/** The day's four meals with their serving windows ("HH:MM", IST). Monday = 0 .. Sunday = 6. */
export function mealSchedule(dayIndex: number): { meal: MealName; start: string; end: string }[] {
  return mealsForDay(dayIndex).map(({ meal, start, end }) => ({ meal, start, end }));
}

/** Current meal until its window ends, else the next meal; after dinner, tomorrow's breakfast. */
export function currentOrNextMeal(now = nowInIndia()): ActiveMeal {
  const todayMeals = mealsForDay(now.day);
  for (const spec of todayMeals) {
    if (now.minutes < spec.endMin) {
      const isServing = now.minutes >= spec.startMin;
      return {
        meal: spec.meal,
        weekday: DAYS[now.day],
        isTomorrow: false,
        isServing,
        start: spec.start,
        end: spec.end,
        nextBoundaryMs: boundaryDelay(now, 0, isServing ? spec.end : spec.start),
      };
    }
  }
  const tomorrowDay = (now.day + 1) % 7;
  const tomorrowBreakfast = mealsForDay(tomorrowDay)[0];
  return {
    meal: tomorrowBreakfast.meal,
    weekday: DAYS[tomorrowDay],
    isTomorrow: true,
    isServing: false,
    start: tomorrowBreakfast.start,
    end: tomorrowBreakfast.end,
    nextBoundaryMs: boundaryDelay(now, 1, "00:00"),
  };
}

export type ParsedDish = {
  key: string;
  /** Concise display name with any trailing parenthetical detail removed. */
  name: string;
  /** Full cleaned dish name (keeps trailing parentheticals for tooltips and Copy Menu). */
  fullName: string;
  /** Normalized full name (lowercase, trimmed) used for weekly staple detection. */
  normalized: string;
  price?: string;
  additional: boolean;
};

const PRICE_SUFFIX = /\s*(?:\((?:Rs\.?|₹)\s*(\d+(?:\.\d+)?)\)|[-–]\s*(?:Rs\.?|₹)\s*(\d+(?:\.\d+)?))\s*$/i;
const TRAILING_PAREN = /\s*\([^()]*\)\s*$/;
const STAPLE_DAY_THRESHOLD = 4;

function lookupCaseInsensitive<T>(obj: Record<string, T> | undefined, target: string): T | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  if (target in obj) return obj[target];
  const lower = target.toLowerCase();
  const key = Object.keys(obj).find((k) => k.toLowerCase() === lower);
  return key ? obj[key] : undefined;
}

function stripTrailingParen(text: string): string {
  const stripped = text.replace(TRAILING_PAREN, "").trim();
  return stripped || text;
}

const LOWER_WORDS = new Set(["and", "with", "of", "in", "on", "or", "ml", "g", "gm", "gms", "kg", "pc", "pcs"]);
const ACRONYMS = new Set(["BBQ", "UDH", "LDH", "IITH"]);

/** Title Case for a dish name, keeping units, short joining words and acronyms such as "BBQ" as they are. */
export function dishDisplayCase(text: string): string {
  const hasLower = /[a-z]/.test(text);
  return text.replace(/[A-Za-z][A-Za-z']*/g, (word, offset: number) => {
    const lower = word.toLowerCase();
    const isStart = offset === 0;
    if (!isStart && LOWER_WORDS.has(lower)) return lower;
    if (ACRONYMS.has(word.toUpperCase())) return word.toUpperCase();
    if (hasLower && word.length > 1 && word.length <= 4 && word === word.toUpperCase()) return word;
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  });
}

function parseDishText(
  raw: string,
  additional: boolean,
): { name: string; fullName: string; price?: string } | undefined {
  const cleaned = dishDisplayCase(raw.replace(/\s+/g, " ").trim());
  if (!cleaned || /^(-+|none|n\/a|nil|item\s*\d+)$/i.test(cleaned)) return undefined;

  let fullName = cleaned;
  let price: string | undefined;
  if (additional) {
    const match = PRICE_SUFFIX.exec(cleaned);
    if (match) {
      const amount = match[1] ?? match[2];
      const beforePrice = cleaned.slice(0, match.index).trim();
      if (beforePrice) {
        fullName = beforePrice;
        price = `₹${amount}`;
      }
    }
  }
  return { name: stripTrailingParen(fullName), fullName, price };
}

function readMealStrings(menu: MessMenuPayload, sectionKey: string, weekday: string, meal: MealName): string[] {
  const hallData = lookupCaseInsensitive(menu, sectionKey);
  const dayData = lookupCaseInsensitive(hallData, weekday);
  const list = lookupCaseInsensitive(dayData, meal);
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
}

/** Extracts regular and additional dishes for one hall, weekday, and meal (full list, including staples). */
export function mealDishes(menu: MessMenuPayload, hall: DiningHall, weekday: string, meal: MealName): ParsedDish[] {
  const out: ParsedDish[] = [];
  const counts = new Map<string, number>();

  const pushGroup = (items: string[], additional: boolean) => {
    for (const raw of items) {
      const parsed = parseDishText(raw, additional);
      if (!parsed) continue;
      const normalized = parsed.fullName.toLowerCase();
      const base = `${hall}:${weekday}:${meal}:${additional ? "add" : "reg"}:${normalized}`;
      const seen = (counts.get(base) ?? 0) + 1;
      counts.set(base, seen);
      out.push({
        key: seen === 1 ? base : `${base}:${seen}`,
        name: parsed.name,
        fullName: parsed.fullName,
        normalized,
        price: parsed.price,
        additional,
      });
    }
  };

  pushGroup(readMealStrings(menu, hall, weekday, meal), false);
  pushGroup(readMealStrings(menu, `${hall} Additional`, weekday, meal), true);
  return out;
}

/**
 * Normalized dish names that appear on at least 4 of the 7 days for this hall and meal
 * (data-driven staple detection: rice, plain roti, curd, salad, pickles, etc.).
 */
export function mealStaples(menu: MessMenuPayload, hall: DiningHall, meal: MealName): Set<string> {
  const dayCounts = new Map<string, number>();
  for (const day of DAYS) {
    const seenToday = new Set<string>();
    for (const raw of readMealStrings(menu, hall, day, meal)) {
      const parsed = parseDishText(raw, false);
      if (!parsed) continue;
      const norm = parsed.fullName.toLowerCase();
      if (seenToday.has(norm)) continue;
      seenToday.add(norm);
      dayCounts.set(norm, (dayCounts.get(norm) ?? 0) + 1);
    }
  }
  const staples = new Set<string>();
  for (const [name, count] of dayCounts) {
    if (count >= STAPLE_DAY_THRESHOLD) staples.add(name);
  }
  return staples;
}

function pickMainDish(candidates: ParsedDish[]): ParsedDish | undefined {
  if (!candidates.length) return undefined;
  let best: ParsedDish | undefined;
  let bestRank = Number.MAX_SAFE_INTEGER;
  for (const dish of candidates) {
    // Match against the concise dish name (parenthetical stripped) so "(add-on for biryani)" doesn't beat Biryani.
    const match = matchDishImage(dish.name);
    if (!match || match.isDrink) continue;
    const demote = /\b(boiled|mix\s+dal)\b/i.test(dish.name) ? 100 : 0;
    const rank = match.rank + demote;
    if (rank < bestRank) {
      best = dish;
      bestRank = rank;
    }
  }
  return best ?? candidates[0];
}

/**
 * Prominent dishes for the widget card: main dish first (best non-drink keyword match among regular
 * non-staples), followed by remaining non-staples in menu order, then paid Additional items.
 * Regular staples only appear if a meal has no non-staples (for example Snacks).
 */
export function prominentMealDishes(
  menu: MessMenuPayload,
  hall: DiningHall,
  weekday: string,
  meal: MealName,
  limit = 11,
): ParsedDish[] {
  const all = mealDishes(menu, hall, weekday, meal);
  const regular = all.filter((d) => !d.additional);
  const additional = all.filter((d) => d.additional);
  const staples = mealStaples(menu, hall, meal);
  const nonStaples = regular.filter((d) => !staples.has(d.normalized));
  const pool = nonStaples.length > 0 ? nonStaples : regular;

  if (!pool.length) return additional.slice(0, limit);

  const main = pickMainDish(pool);
  const rest = main ? pool.filter((d) => d !== main) : pool;
  return [...(main ? [main] : []), ...rest, ...additional].slice(0, limit);
}

/**
 * Every dish of one meal for the Mess Menu command: the prominent dishes first (as on the widget),
 * then the everyday staples, each flagged so the view can label them.
 */
export function fullMealDishes(
  menu: MessMenuPayload,
  hall: DiningHall,
  weekday: string,
  meal: MealName,
): { dish: ParsedDish; staple: boolean }[] {
  const all = mealDishes(menu, hall, weekday, meal);
  const prominent = prominentMealDishes(menu, hall, weekday, meal, all.length);
  const shown = new Set(prominent.map((d) => d.key));
  const regularProminent = prominent.filter((d) => !d.additional);
  const extras = prominent.filter((d) => d.additional);
  const staples = all.filter((d) => !shown.has(d.key));
  return [
    ...regularProminent.map((dish) => ({ dish, staple: false })),
    ...staples.map((dish) => ({ dish, staple: true })),
    ...extras.map((dish) => ({ dish, staple: false })),
  ];
}

export function formatMenuForClipboard(hall: DiningHall, active: ActiveMeal, dishes: ParsedDish[]): string {
  const prefix = active.isTomorrow ? `Tomorrow · ${active.meal}` : active.meal;
  const header = `${prefix} · ${hallTitle(hall)} (${clock(active.start)} – ${clock(active.end)})`;
  const regular = dishes.filter((d) => !d.additional).map((d) => `- ${d.fullName}`);
  const additional = dishes
    .filter((d) => d.additional)
    .map((d) => (d.price ? `- ${d.fullName} (${d.price})` : `- ${d.fullName}`));
  const sections = [header, regular.join("\n")];
  if (additional.length) sections.push(`Additional:\n${additional.join("\n")}`);
  return sections.filter(Boolean).join("\n\n");
}
