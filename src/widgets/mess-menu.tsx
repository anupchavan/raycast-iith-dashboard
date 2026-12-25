import {
  Action,
  ActionPanel,
  Icon,
  Keyboard,
  LaunchType,
  Widget,
  getPreferenceValues,
  launchCommand,
} from "@raycast/api";
import { showFailureToast, useCachedPromise } from "@raycast/utils";
import { useEffect, useState } from "react";
import { clock, fitText } from "../lib/format";
import { hallTitle } from "../lib/hostel";
import { icons } from "../lib/icons";
import {
  ParsedDish,
  currentOrNextMeal,
  formatMenuForClipboard,
  istDayKey,
  loadDailyMessMenu,
  mealDishes,
  prominentMealDishes,
  readMessMenuCache,
  resolveDiningHall,
} from "../lib/mess-menu";
import { isCurrentAccountCached } from "../lib/session";
import { nowInIndia } from "../lib/timetable";

// Public mess menu widget: no background interval, renders immediately from Cache, and fetches at
// most once per IST day from api.iith.dev/mess_menu/ (zero portal token usage).

type MessMenuPreferences = Preferences & { diningHall?: string };

// One row for the meal itself, then up to 11 dishes (the list holds 12).
const MAX_DISH_ROWS = 11;

async function openMessMenu(weekday: string, meal: string): Promise<void> {
  try {
    await launchCommand({ name: "daily-mess-menu", type: LaunchType.UserInitiated, context: { weekday, meal } });
  } catch (error) {
    await showFailureToast(error, { title: "Unable to open Mess Menu" });
  }
}

async function openMessRegistration(): Promise<void> {
  try {
    await launchCommand({ name: "mess-registration", type: LaunchType.UserInitiated });
  } catch (error) {
    await showFailureToast(error, { title: "Unable to open Mess Registration" });
  }
}

function extraTooltip(dish: ParsedDish): string {
  const detail = dish.price ? `Paid extra · ${dish.price}` : "Paid extra";
  return dish.fullName !== dish.name ? `${dish.fullName} · ${detail}` : detail;
}

export default function MessMenuWidget() {
  const { diningHall } = getPreferenceValues<MessMenuPreferences>();
  const [tick, setTick] = useState(0);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const now = nowInIndia();
  const todayKey = istDayKey(now);
  const cached = readMessMenuCache();
  const effectivePref =
    diningHall === "UDH" || diningHall === "LDH" ? diningHall : isCurrentAccountCached() ? diningHall : "UDH";
  const hall = resolveDiningHall(effectivePref);
  const active = currentOrNextMeal(now);

  const { data, error, isLoading } = useCachedPromise(loadDailyMessMenu, [todayKey, refreshNonce], {
    initialData: cached?.data,
    keepPreviousData: true,
    onError: () => undefined,
  });

  useEffect(() => {
    const timer = setTimeout(() => setTick((n) => n + 1), active.nextBoundaryMs);
    return () => clearTimeout(timer);
  }, [tick, active.nextBoundaryMs]);

  const allDishes = data ? mealDishes(data, hall, active.weekday, active.meal) : [];
  const visibleDishes = data ? prominentMealDishes(data, hall, active.weekday, active.meal, MAX_DISH_ROWS) : [];
  const copyText = allDishes.length ? formatMenuForClipboard(hall, active, allDishes) : undefined;
  const refresh = () => setRefreshNonce((n) => n + 1);

  const mealLabel = active.isServing ? "Now" : clock(active.start);

  const emptyState =
    error && !data
      ? { title: "Couldn't load the menu", subtitle: "Check your connection and refresh" }
      : { title: "No menu listed", subtitle: `${hallTitle(hall)} · ${active.meal}` };

  const actions =
    error && !data ? (
      <ActionPanel>
        <Action
          title="Refresh"
          icon={Icon.ArrowClockwise}
          shortcut={Keyboard.Shortcut.Common.Refresh}
          onAction={refresh}
        />
        <Action title="Open Mess Registration" icon="icon-mess.png" onAction={openMessRegistration} />
      </ActionPanel>
    ) : (
      <ActionPanel>
        <Action title="Open Mess Menu" icon={Icon.List} onAction={() => openMessMenu(active.weekday, active.meal)} />
        {copyText ? <Action.CopyToClipboard title={`Copy ${active.meal} Menu`} content={copyText} /> : null}
        <Action title="Open Mess Registration" icon="icon-mess.png" onAction={openMessRegistration} />
        <Action
          title="Refresh"
          icon={Icon.ArrowClockwise}
          shortcut={Keyboard.Shortcut.Common.Refresh}
          onAction={refresh}
        />
      </ActionPanel>
    );

  return (
    <Widget.List layout="rows" isLoading={isLoading} actions={actions}>
      <Widget.EmptyState title={emptyState.title} subtitle={emptyState.subtitle} />
      {visibleDishes.length ? (
        <Widget.List.Item
          key="meal"
          icon={`meal-${active.meal.toLowerCase()}.png`}
          title={active.isTomorrow ? `${active.meal} Tomorrow` : active.meal}
          subtitle={mealLabel}
        />
      ) : null}
      {visibleDishes.map((dish) => {
        const compact =
          dish.name
            .replace(/\s*\([^)]*\)/g, " ")
            .replace(/\s+/g, " ")
            .trim() || dish.name;
        return (
          <Widget.List.Item
            key={dish.key}
            // A bullet in the meal icon's slot, so each dish starts under the meal name.
            icon={icons.dish}
            // The card is narrow: drop the bracketed note and cut at a word; Open Mess Menu has the full name.
            title={fitText(compact, 28)}
            accessories={dish.additional ? [{ text: dish.price ?? "Extra", tooltip: extraTooltip(dish) }] : undefined}
          />
        );
      })}
    </Widget.List>
  );
}
