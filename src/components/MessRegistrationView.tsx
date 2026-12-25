import { icons } from "../lib/icons";
import {
  Action,
  ActionPanel,
  Alert,
  Color,
  Form,
  Icon,
  List,
  Toast,
  confirmAlert,
  showToast,
  useNavigation,
} from "@raycast/api";
import { FormValidation, getProgressIcon, useForm } from "@raycast/utils";
import { useRef } from "react";
import { AuthError, web } from "../lib/api";
import { errorMessage, showError } from "../lib/errors";
import { useDisha } from "../lib/hooks";
import {
  Capacity,
  MEALS,
  MessSession,
  blockReasonOf,
  hallTitle,
  mealsTitle,
  messFor,
  messTitle,
  sessionTitle,
  sortedCapacityRows,
} from "../lib/hostel";
import { clearRegisteredHall, saveRegisteredHall } from "../lib/mess-menu";
import { getProfile } from "../lib/session";
import { useProfile } from "./Authenticated";
import { CommonActions } from "./common";
import { RebatesView, daysLeft } from "./RebatesView";

// Roll number keys the cache so switching accounts never shows another student's mess registration.
async function loadMess(roll: string) {
  const client = messFor(roll);
  const [sessions, mine, capacityResult, rebatesResult] = await Promise.all([
    client.sessions(),
    client.mine(),
    client
      .capacity()
      .then((value) => ({ value, failed: false as const }))
      .catch((e) => {
        if (e instanceof AuthError) throw e;
        return { value: undefined, failed: true as const };
      }),
    client
      .rebates()
      .then((value) => ({ value, failed: false as const }))
      .catch((e) => {
        if (e instanceof AuthError) throw e;
        return { value: undefined, failed: true as const };
      }),
  ]);
  if (getProfile()?.roll === roll) {
    if (mine?.dining_type) saveRegisteredHall(mine.dining_type);
    else clearRegisteredHall();
  }

  const session =
    sessions.open_sessions.find((s) => s.id === sessions.default_session_id) ??
    sessions.open_sessions[0] ??
    sessions.active_session ??
    undefined;
  const mismatched = !!session && !!capacityResult.value && capacityResult.value.session_id !== session.id;
  return {
    roll,
    session,
    mine,
    capacity: mismatched ? undefined : capacityResult.value,
    capacityFailed: mismatched || capacityResult.failed,
    rebates: rebatesResult.value,
  };
}

function vegSplit(c: { available_veg?: number; available_non_veg?: number }): string | undefined {
  if (c.available_veg == null || c.available_non_veg == null) return undefined;
  return `${c.available_veg} vegetarian, ${c.available_non_veg} non-vegetarian`;
}

export function MessRegistrationView(props: { navigationTitle?: string }) {
  const { navigationTitle } = props;
  const { roll } = useProfile();
  const { data, error, isLoading, revalidate } = useDisha(loadMess, [roll], {
    failureTitle: "Unable to load mess registration",
  });

  const session = data?.session;
  const mine = data?.mine;
  const myMess = mine?.mess ?? mine?.current_mess;
  const blocked = blockReasonOf(session);
  const canRegister = !!session && session.registration_open && session.can_register && !mine && !blocked;

  const defaultActions = (
    <ActionPanel>
      {canRegister && session && (
        <Action.Push
          title="Register for Mess"
          icon={Icon.Pencil}
          target={
            <MessRegisterForm roll={roll} session={session} capacity={data?.capacity} onRegistered={revalidate} />
          }
        />
      )}
      <CommonActions url={web.mess} onRefresh={revalidate} />
    </ActionPanel>
  );

  const capacityRows = data?.capacity ? sortedCapacityRows(data.capacity) : [];

  return (
    <List isLoading={isLoading} navigationTitle={navigationTitle} searchBarPlaceholder="Search messes and dining halls">
      {error && !data && (
        <List.EmptyView
          icon={Icon.ExclamationMark}
          title="Unable to Load Mess Registration"
          description={errorMessage(error)}
          actions={
            <ActionPanel>
              <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={revalidate} />
              <CommonActions url={web.mess} />
            </ActionPanel>
          }
        />
      )}

      {data && (
        <List.Section title="Registration" subtitle={session ? sessionTitle(session) : undefined}>
          {mine ? (
            <List.Item
              title={myMess ? messTitle(myMess) : "Registered"}
              subtitle={mine.dining_type ? hallTitle(mine.dining_type) : undefined}
              keywords={[
                myMess ?? "",
                myMess ? messTitle(myMess) : "",
                mine.dining_type ?? "",
                mine.dining_type ? hallTitle(mine.dining_type) : "",
                mine.category ?? "",
                mine.category ? mealsTitle(mine.category) : "",
              ].filter(Boolean)}
              accessories={mine.category ? [{ text: mealsTitle(mine.category) }] : undefined}
              actions={defaultActions}
            />
          ) : (
            <List.Item
              title="Not Registered"
              subtitle={blocked}
              accessories={
                blocked
                  ? [{ text: "Not Eligible", tooltip: blocked }]
                  : canRegister
                    ? [{ text: "Registration open" }]
                    : session && !session.registration_open
                      ? [{ text: "Registration closed" }]
                      : !session
                        ? [{ text: "No active session" }]
                        : undefined
              }
              actions={defaultActions}
            />
          )}

          <List.Item
            title={data.rebates?.remaining_days != null ? "Rebate Days Left" : "Mess Rebates"}
            keywords={["rebate", "rebates", "leave"]}
            accessories={
              data.rebates?.remaining_days != null
                ? [
                    {
                      text: daysLeft(data.rebates),
                      tooltip: data.rebates.used_days ? `${data.rebates.used_days} used this semester` : undefined,
                    },
                  ]
                : undefined
            }
            actions={
              <ActionPanel>
                <Action.Push title="Show Rebates" icon={Icon.Calendar} target={<RebatesView />} onPop={revalidate} />
                <CommonActions url={web.rebate} onRefresh={revalidate} />
              </ActionPanel>
            }
          />
        </List.Section>
      )}

      {data && capacityRows.length > 0 && (
        <List.Section title="Available Seats">
          {capacityRows.map(({ mess: m, hall: h, stats: c }) => {
            const ratio = c.total > 0 ? Math.min(1, c.registered / c.total) : 0;
            const canPickHall = canRegister && !!session && c.available > 0;
            return (
              <List.Item
                key={`${m}-${h}`}
                icon={{
                  // A darker empty track than the default, so a half-empty ring still reads in both themes.
                  value: getProgressIcon(ratio, Color.PrimaryText, { backgroundOpacity: 0.3 }),
                  tooltip: `${c.registered} of ${c.total} seats taken`,
                }}
                title={messTitle(m)}
                subtitle={hallTitle(h)}
                keywords={[m, h, messTitle(m), hallTitle(h)]}
                accessories={[
                  c.available > 0
                    ? { text: `${c.available} of ${c.total} left`, tooltip: vegSplit(c) }
                    : { text: "Full", tooltip: "No seats remaining" },
                ]}
                actions={
                  <ActionPanel title={`${messTitle(m)} — ${hallTitle(h)}`}>
                    {canPickHall && session && (
                      <Action.Push
                        title={`Register for ${messTitle(m)} (${h})`}
                        icon={Icon.Pencil}
                        target={
                          <MessRegisterForm
                            roll={roll}
                            session={session}
                            capacity={data.capacity}
                            initialMess={m}
                            initialHall={h}
                            onRegistered={revalidate}
                          />
                        }
                      />
                    )}
                    {canRegister && session && !canPickHall && (
                      <Action.Push
                        title="Register for Mess"
                        icon={Icon.Pencil}
                        target={
                          <MessRegisterForm
                            roll={roll}
                            session={session}
                            capacity={data.capacity}
                            onRegistered={revalidate}
                          />
                        }
                      />
                    )}
                    <CommonActions url={web.mess} onRefresh={revalidate} />
                  </ActionPanel>
                }
              />
            );
          })}
        </List.Section>
      )}

      {data?.capacityFailed && (
        <List.Section title="Available Seats">
          <List.Item
            icon={icons.seatsFailed}
            title="Unable to Load Seat Counts"
            subtitle="Refresh to try again"
            actions={defaultActions}
          />
        </List.Section>
      )}
    </List>
  );
}

type Values = { mess: string; dining_type: string; category: string };

function MessRegisterForm(props: {
  roll: string;
  session: MessSession;
  capacity?: Capacity;
  initialMess?: string;
  initialHall?: string;
  onRegistered: () => void;
}) {
  const { roll, session, capacity, initialMess, initialHall, onRegistered } = props;
  const { pop } = useNavigation();
  const busy = useRef(false);

  const appliesTo = session.applies_to ?? [];
  const messes = appliesTo.length
    ? [...appliesTo].sort((a, b) => a.localeCompare(b))
    : Object.keys(capacity?.messes ?? {}).sort((a, b) => a.localeCompare(b));

  const { handleSubmit, itemProps, setValidationError, values } = useForm<Values>({
    initialValues: {
      mess: initialMess && messes.includes(initialMess) ? initialMess : (messes[0] ?? ""),
      dining_type: initialHall ?? "UDH",
      category: "Veg",
    },
    validation: {
      mess: FormValidation.Required,
      dining_type: (val) => {
        if (!val) return "Select a dining hall";
        const stats = values.mess ? capacity?.messes?.[values.mess]?.[val] : undefined;
        if (stats && stats.available <= 0) return "This dining hall is full. Choose another.";
        return undefined;
      },
      category: (val) => {
        if (!val) return "Select a meal plan";
        const stats =
          values.mess && values.dining_type ? capacity?.messes?.[values.mess]?.[values.dining_type] : undefined;
        if (stats) {
          if (val === "Veg" && stats.available_veg != null && stats.available_veg <= 0) {
            return "No vegetarian seats left in this hall.";
          }
          if (val === "Non-Veg" && stats.available_non_veg != null && stats.available_non_veg <= 0) {
            return "No non-vegetarian seats left in this hall.";
          }
        }
        return undefined;
      },
    },
    async onSubmit(v) {
      if (busy.current) return false;
      busy.current = true;
      try {
        const confirmed = await confirmAlert({
          title: `Register for ${messTitle(v.mess)}?`,
          message: `${hallTitle(v.dining_type)}, ${mealsTitle(v.category)}\n${sessionTitle(session)}`,
          icon: Icon.MugSteam,
          primaryAction: { title: "Register", style: Alert.ActionStyle.Default },
        });
        if (!confirmed) return false;

        const toast = await showToast({ style: Toast.Style.Animated, title: "Registering for Mess" });
        try {
          await messFor(roll).register({ ...v, session_id: session.id });
          if (getProfile()?.roll === roll) saveRegisteredHall(v.dining_type);
          toast.style = Toast.Style.Success;
          toast.title = `Registered for ${messTitle(v.mess)}`;
          toast.message = `${hallTitle(v.dining_type)} · ${mealsTitle(v.category)}`;
          onRegistered();
          pop();
          return true;
        } catch (e) {
          await toast.hide();
          await showError("Unable to register for mess", e);
          return false;
        }
      } finally {
        busy.current = false;
      }
    },
  });

  const selectedMessHalls = values.mess ? capacity?.messes?.[values.mess] : undefined;
  const selectedHallStats = values.dining_type ? selectedMessHalls?.[values.dining_type] : undefined;
  const split = selectedHallStats ? vegSplit(selectedHallStats) : undefined;

  function hallOptionTitle(code: string): string {
    const base = hallTitle(code);
    const stats = selectedMessHalls?.[code];
    if (!stats) return base;
    return stats.available > 0 ? `${base} (${stats.available} left)` : `${base} (Full)`;
  }

  return (
    <Form
      navigationTitle="Register for Mess"
      searchBarAccessory={<Form.LinkAccessory target={web.mess} text="Open in Disha" />}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Register" icon={Icon.MugSteam} onSubmit={handleSubmit} />
        </ActionPanel>
      }
    >
      <Form.Description title="Session" text={sessionTitle(session)} />
      <Form.Dropdown
        title="Mess"
        {...itemProps.mess}
        onChange={(v) => {
          itemProps.mess.onChange?.(v);
          setValidationError("dining_type", undefined);
          setValidationError("category", undefined);
        }}
      >
        {messes.map((m) => (
          <Form.Dropdown.Item key={m} value={m} title={messTitle(m)} />
        ))}
      </Form.Dropdown>
      <Form.Dropdown
        title="Dining Hall"
        {...itemProps.dining_type}
        onChange={(v) => {
          itemProps.dining_type.onChange?.(v);
          setValidationError("category", undefined);
        }}
      >
        <Form.Dropdown.Item value="UDH" title={hallOptionTitle("UDH")} />
        <Form.Dropdown.Item value="LDH" title={hallOptionTitle("LDH")} />
      </Form.Dropdown>
      <Form.Dropdown title="Meals" {...itemProps.category}>
        {MEALS.map((m) => (
          <Form.Dropdown.Item key={m.value} value={m.value} title={m.title} />
        ))}
      </Form.Dropdown>
      {selectedHallStats && (
        <Form.Description
          title="Seats"
          text={
            selectedHallStats.available > 0
              ? `${selectedHallStats.available} of ${selectedHallStats.total} left${split ? ` (${split})` : ""}`
              : "Full"
          }
        />
      )}
    </Form>
  );
}
