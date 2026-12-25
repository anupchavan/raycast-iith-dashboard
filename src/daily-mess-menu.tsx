import {
  Action,
  ActionPanel,
  Icon,
  Keyboard,
  LaunchProps,
  LaunchType,
  List,
  environment,
  getPreferenceValues,
  launchCommand,
} from "@raycast/api";
import { showFailureToast, useCachedPromise } from "@raycast/utils";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { useState } from "react";
import { matchDishImage } from "./lib/dish-images";
import { clock } from "./lib/format";
import { hallTitle } from "./lib/hostel";
import {
  DiningHall,
  MealName,
  MessMenuPayload,
  ParsedDish,
  currentOrNextMeal,
  fullMealDishes,
  istDayKey,
  loadDailyMessMenu,
  mealSchedule,
  readMessMenuCache,
  resolveDiningHall,
} from "./lib/mess-menu";
import { isCurrentAccountCached } from "./lib/session";
import { DAYS, nowInIndia } from "./lib/timetable";

// The full day's menu from the public IITH Dashboard menu (same daily cache as the Mess Menu widget).
// The widget opens this command on the meal it shows by passing { weekday, meal } as launch context.

type LaunchContext = { weekday?: string; meal?: MealName };

function dishMarkdown(dish: ParsedDish): string {
  // Match against dish.name (parenthetical stripped) so "(add-on for biryani)" shows sabzi, not biryani.
  const match = matchDishImage(dish.name);
  if (match) {
    const url = pathToFileURL(join(environment.assetsPath, "dishes", match.file)).href;
    return `## ${dish.fullName}\n\n![${dish.name}](${url}?raycast-height=200)`;
  }
  return `## ${dish.fullName}\n\nNo photo for this dish yet.`;
}

async function openMessRegistration(): Promise<void> {
  try {
    await launchCommand({ name: "mess-registration", type: LaunchType.UserInitiated });
  } catch (error) {
    await showFailureToast(error, { title: "Unable to open Mess Registration" });
  }
}

function mealText(hall: DiningHall, weekday: string, meal: MealName, menu: MessMenuPayload): string {
  const rows = fullMealDishes(menu, hall, weekday, meal).map(({ dish }) =>
    dish.price ? `- ${dish.fullName} (${dish.price})` : `- ${dish.fullName}`,
  );
  return `${meal} · ${weekday} · ${hallTitle(hall)}\n\n${rows.join("\n")}`;
}

export default function Command(props: LaunchProps<{ launchContext?: LaunchContext }>) {
  const { diningHall } = getPreferenceValues<Preferences & { diningHall?: string }>();
  const now = nowInIndia();
  const today = DAYS[now.day];
  const tomorrow = DAYS[(now.day + 1) % 7];
  const active = currentOrNextMeal(now);
  const context = props.launchContext;
  const [initial] = useState(() => ({
    day: context?.weekday && DAYS.includes(context.weekday) ? context.weekday : active.weekday,
    meal: context?.meal ?? active.meal,
  }));

  const [weekday, setWeekday] = useState(initial.day);
  const effectivePref =
    diningHall === "UDH" || diningHall === "LDH" ? diningHall : isCurrentAccountCached() ? diningHall : "UDH";
  const [hall, setHall] = useState<DiningHall>(resolveDiningHall(effectivePref));
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [userMoved, setUserMoved] = useState(false);

  // Today's menu already cached: render it and skip the request, so the list doesn't re-render under
  // the selection the widget asked for. Refresh (or a new day) fetches.
  const [cached] = useState(() => readMessMenuCache());
  const todayKey = istDayKey(now);
  const { data, error, isLoading } = useCachedPromise(loadDailyMessMenu, [todayKey, refreshNonce], {
    initialData: cached?.data,
    keepPreviousData: true,
    execute: refreshNonce > 0 || cached?.fetchedIstDay !== todayKey,
    failureToastOptions: { title: "Unable to load the mess menu" },
  });

  const dayIndex = DAYS.indexOf(weekday);
  const meals = mealSchedule(dayIndex);
  const otherHall: DiningHall = hall === "UDH" ? "LDH" : "UDH";
  const refresh = () => setRefreshNonce((n) => n + 1);
  const [searchText, setSearchText] = useState("");

  const firstKeyOf = (meal: MealName) => (data ? fullMealDishes(data, hall, weekday, meal)[0]?.dish.key : undefined);
  const initialSelected = weekday === initial.day ? firstKeyOf(initial.meal) : undefined;
  const selectedItemId = !userMoved && !searchText.trim() ? initialSelected : undefined;

  const dayDropdown = (
    <List.Dropdown tooltip="Day" value={weekday} onChange={setWeekday}>
      {DAYS.map((day) => (
        <List.Dropdown.Item
          key={day}
          value={day}
          title={day === today ? `Today (${day})` : day === tomorrow ? `Tomorrow (${day})` : day}
        />
      ))}
    </List.Dropdown>
  );

  const commonActions = (
    <>
      <Action
        title={`Show ${hallTitle(otherHall)}`}
        icon={Icon.Switch}
        shortcut={{
          macOS: { modifiers: ["cmd", "shift"], key: "h" },
          Windows: { modifiers: ["ctrl", "shift"], key: "h" },
        }}
        onAction={() => setHall(otherHall)}
      />
      <Action title="Open Mess Registration" icon="icon-mess.png" onAction={openMessRegistration} />
      <Action
        title="Refresh"
        icon={Icon.ArrowClockwise}
        shortcut={Keyboard.Shortcut.Common.Refresh}
        onAction={refresh}
      />
    </>
  );

  return (
    <List
      isLoading={isLoading}
      isShowingDetail
      searchBarPlaceholder={`Search ${hallTitle(hall)} dishes`}
      searchBarAccessory={dayDropdown}
      selectedItemId={selectedItemId}
      onSelectionChange={(id) => {
        if (id && id !== initialSelected) setUserMoved(true);
      }}
      filtering
      onSearchTextChange={setSearchText}
    >
      {error && !data ? (
        <List.EmptyView
          icon={Icon.WifiDisabled}
          title="Unable to Load the Mess Menu"
          description="Check your connection, then refresh."
          actions={<ActionPanel>{commonActions}</ActionPanel>}
        />
      ) : searchText.trim() ? (
        <List.EmptyView
          icon={Icon.MagnifyingGlass}
          title="No Matching Dishes"
          description={`No ${hallTitle(hall)} dish on ${weekday} matches "${searchText.trim()}".`}
          actions={<ActionPanel>{commonActions}</ActionPanel>}
        />
      ) : data ? (
        <List.EmptyView
          icon={Icon.MugSteam}
          title="No Menu Listed"
          description={`${hallTitle(hall)} has no menu for ${weekday}.`}
          actions={<ActionPanel>{commonActions}</ActionPanel>}
        />
      ) : null}
      {data
        ? meals.map(({ meal, start, end }) => {
            const rows = fullMealDishes(data, hall, weekday, meal);
            const isActive = weekday === active.weekday && meal === active.meal;
            const status = isActive ? (active.isServing ? "Serving now" : "Next") : undefined;
            const window = `${clock(start)} – ${clock(end)}`;
            return (
              <List.Section key={meal} title={meal} subtitle={status ? `${window} · ${status}` : window}>
                {rows.map(({ dish }) => (
                  <List.Item
                    key={dish.key}
                    id={dish.key}
                    title={dish.name}
                    keywords={[dish.fullName, meal, ...(dish.additional ? ["extra", "additional"] : [])]}
                    accessories={dish.additional ? [{ text: dish.price ?? "Extra", tooltip: "Paid extra" }] : undefined}
                    detail={<List.Item.Detail markdown={dishMarkdown(dish)} />}
                    actions={
                      <ActionPanel>
                        <Action.CopyToClipboard
                          title={`Copy ${meal} Menu`}
                          content={mealText(hall, weekday, meal, data)}
                        />
                        <Action.CopyToClipboard title="Copy Dish Name" icon={Icon.Text} content={dish.fullName} />
                        {commonActions}
                      </ActionPanel>
                    }
                  />
                ))}
              </List.Section>
            );
          })
        : null}
    </List>
  );
}
