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
import { web } from "../lib/api";
import { errorMessage, showError } from "../lib/errors";
import { useDisha } from "../lib/hooks";
import {
  Capacity,
  MEALS,
  MessSession,
  blockReasonOf,
  hallTitle,
  mealsTitle,
  mess,
  messTitle,
  sessionTitle,
  sortedCapacityRows,
} from "../lib/hostel";
import { clearRegisteredHall, saveRegisteredHall } from "../lib/mess-menu";
import { useProfile } from "./Authenticated";
import { CommonActions } from "./common";
import { RebatesView, daysLeft } from "./RebatesView";

// Roll number keys the cache so switching accounts never shows another student's mess registration.
async function loadMess(roll: string) {
  const [sessions, mine, capacityResult, rebatesResult] = await Promise.all([
    mess.sessions(),
    mess.mine(),
    mess
      .capacity()
      .then((value) => ({ value, failed: false as const }))
      .catch(() => ({ value: undefined, failed: true as const })),
    mess
      .rebates()
      .then((value) => ({ value, failed: false as const }))
      .catch(() => ({ value: undefined, failed: true as const })),
  ]);
  if (mine?.dining_type) saveRegisteredHall(mine.dining_type);
  else clearRegisteredHall();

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
          target={<MessRegisterForm session={session} capacity={data?.capacity} onRegistered={revalidate} />}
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

          {data.rebates?.remaining_days != null && (
            <List.Item
              title="Rebate Days Left"
              accessories={[
                {
                  text: daysLeft(data.rebates),
                  tooltip: data.rebates.used_days ? `${data.rebates.used_days} used this semester` : undefined,
                },
              ]}
              actions={
                <ActionPanel>
                  <Action.Push title="Show Rebates" icon={Icon.Calendar} target={<RebatesView />} />
                  <CommonActions url={web.rebate} onRefresh={revalidate} />
                </ActionPanel>
              }
            />
          )}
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
                          <MessRegisterForm session={session} capacity={data.capacity} onRegistered={revalidate} />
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
  session: MessSession;
  capacity?: Capacity;
  initialMess?: string;
  initialHall?: string;
  onRegistered: () => void;
}) {
  const { session, capacity, initialMess, initialHall, onRegistered } = props;
  const { pop } = useNavigation();
  const busy = useRef(false);

  const messes = session.applies_to.length
    ? [...session.applies_to].sort((a, b) => a.localeCompare(b))
    : Object.keys(capacity?.messes ?? {}).sort((a, b) => a.localeCompare(b));

  const { handleSubmit, itemProps, values } = useForm<Values>({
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
      category: FormValidation.Required,
    },
    async onSubmit(v) {
      if (busy.current) return false;
      const confirmed = await confirmAlert({
        title: `Register for ${messTitle(v.mess)}?`,
        message: `${hallTitle(v.dining_type)}, ${mealsTitle(v.category)}\n${sessionTitle(session)}`,
        icon: Icon.MugSteam,
        primaryAction: { title: "Register", style: Alert.ActionStyle.Default },
      });
      if (!confirmed) return false;

      busy.current = true;
      const toast = await showToast({ style: Toast.Style.Animated, title: "Registering for Mess" });
      try {
        await mess.register({ ...v, session_id: session.id });
        saveRegisteredHall(v.dining_type);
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
      {/* Omit storeValue when prefilled from a hall row so Raycast respects the chosen hall. */}
      <Form.Dropdown title="Mess" storeValue={!initialMess} {...itemProps.mess}>
        {messes.map((m) => (
          <Form.Dropdown.Item key={m} value={m} title={messTitle(m)} />
        ))}
      </Form.Dropdown>
      <Form.Dropdown title="Dining Hall" storeValue={!initialHall} {...itemProps.dining_type}>
        <Form.Dropdown.Item value="UDH" title={hallOptionTitle("UDH")} />
        <Form.Dropdown.Item value="LDH" title={hallOptionTitle("LDH")} />
      </Form.Dropdown>
      <Form.Dropdown title="Meals" storeValue {...itemProps.category}>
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
