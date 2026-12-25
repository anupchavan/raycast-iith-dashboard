import { Action, ActionPanel, Alert, Form, Icon, Toast, confirmAlert, showToast, useNavigation } from "@raycast/api";
import { FormValidation, showFailureToast, useCachedPromise, useForm } from "@raycast/utils";
import { useEffect, useRef } from "react";
import { web } from "../lib/api";
import { DEFAULT_CALENDAR, exportClasses, listCalendars } from "../lib/calendar";
import { inSegment, istParts, plural } from "../lib/format";
import { periodRange } from "../lib/periods";
import { ClassMeeting } from "../lib/timetable";

const NEW = "\0new";

type Values = { calendar: string; name: string; segments: string[]; first: Date | null; last: Date | null };

/** Local-midnight Date matching an instant's calendar day in India, so non-IST Macs never shift by ±1 day. */
function localIstDay(d: Date): Date {
  const p = istParts(d);
  return new Date(p.year, p.month - 1, p.day);
}

/** Whole-day comparison independent of time-of-day components on DatePicker values. */
function dayOrder(d: Date): number {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * Exports weekly classes to a macOS Calendar so Raycast's built-in My Schedule, Root Search card,
 * and Menu Bar calendar show them natively. Disha does not publish term start/end dates, so the
 * student enters them here.
 */
export function CalendarForm(props: { period: string; meetings: ClassMeeting[]; segments: number[] }) {
  const { period, meetings, segments } = props;
  const { pop } = useNavigation();
  const busy = useRef(false);
  const range = periodRange(period);
  const today = localIstDay(new Date());
  const rangeStart = range ? localIstDay(range.start) : undefined;
  const rangeEnd = range ? localIstDay(range.end) : null;
  const calendars = useCachedPromise(listCalendars, [], {
    keepPreviousData: true,
    onError: (e) => void showFailureToast(e, { title: "Unable to read calendars" }),
  });

  // Put "IITH Classes" first when it already exists so repeat exports default to it.
  const names = [...(calendars.data ?? [])].sort(
    (a, b) => Number(b === DEFAULT_CALENDAR) - Number(a === DEFAULT_CALENDAR),
  );
  const initialized = useRef(false);

  const { handleSubmit, itemProps, setValue, setValidationError, values } = useForm<Values>({
    initialValues: {
      calendar: names[0] ?? "",
      name: DEFAULT_CALENDAR,
      segments: segments.map(String),
      first: rangeStart && dayOrder(rangeStart) > dayOrder(today) ? rangeStart : today,
      last: rangeEnd,
    },
    validation: {
      calendar: FormValidation.Required,
      name: (value) => {
        if (values.calendar !== NEW) return;
        if (!value?.trim()) return "The item is required";
        if (names.includes(value.trim())) return "A calendar with this name already exists";
      },
      segments: (value) => (segments.length && !value?.length ? "Select at least one segment" : undefined),
      first: FormValidation.Required,
      last: (value) => {
        if (!value) return "The item is required";
        if (values.first && dayOrder(value) < dayOrder(values.first)) return "Must be on or after the first day";
      },
    },
    async onSubmit(v) {
      if (!v.first || !v.last || busy.current) return false;
      const calendar = v.calendar === NEW ? (v.name ?? "").trim() : v.calendar;
      if (!calendar) {
        await showToast({ style: Toast.Style.Failure, title: "Select or enter a calendar name" });
        return false;
      }
      const chosen = meetings.filter(
        (c) => !segments.length || v.segments.some((s) => inSegment(c.segments, Number(s))),
      );
      if (chosen.length === 0) {
        await showToast({ style: Toast.Style.Failure, title: "No classes match the selected segments" });
        return false;
      }
      if (v.calendar !== NEW) {
        const confirmed = await confirmAlert({
          title: "Update Classes in Calendar?",
          message: `Classes previously added to "${calendar}" by this extension will be replaced with ${plural(chosen.length, "weekly class")}. Your other events won't be touched.`,
          icon: Icon.Calendar,
          primaryAction: { title: "Update", style: Alert.ActionStyle.Default },
        });
        if (!confirmed) return false;
      }
      busy.current = true;
      const toast = await showToast({ style: Toast.Style.Animated, title: "Adding Classes to Calendar" });
      try {
        const count = await exportClasses(calendar, chosen, v.first, v.last);
        toast.style = Toast.Style.Success;
        toast.title = "Added Classes to Calendar";
        toast.message = `${plural(count, "weekly event")} in "${calendar}"`;
        pop();
        return true;
      } catch (e) {
        await toast.hide();
        await showFailureToast(e, { title: "Unable to add classes to Calendar" });
        return false;
      } finally {
        busy.current = false;
      }
    },
  });

  // Once the calendar list arrives on a cold cache, default to "IITH Classes" (or first writable calendar, else New).
  useEffect(() => {
    if (initialized.current || calendars.isLoading) return;
    initialized.current = true;
    const target = names[0] ?? NEW;
    if (!values.calendar) {
      setValue("calendar", target);
      setValidationError("calendar", undefined);
    }
  }, [calendars.isLoading, names, values.calendar]);

  return (
    <Form
      isLoading={calendars.isLoading}
      navigationTitle="Add Classes to Calendar"
      searchBarAccessory={<Form.LinkAccessory target={web.timetable} text="Open Timetable" />}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Add to Calendar" icon={Icon.Calendar} onSubmit={handleSubmit} />
        </ActionPanel>
      }
    >
      <Form.Dropdown title="Calendar" {...itemProps.calendar}>
        {calendars.isLoading && !names.length && <Form.Dropdown.Item value="" title="Loading Calendars…" />}
        {names.map((n) => (
          <Form.Dropdown.Item key={n} title={n} value={n} icon={Icon.Calendar} />
        ))}
        <Form.Dropdown.Section>
          <Form.Dropdown.Item title="New Calendar…" value={NEW} icon={Icon.Plus} />
        </Form.Dropdown.Section>
      </Form.Dropdown>
      {values.calendar === NEW && (
        <Form.TextField title="Calendar Name" placeholder={DEFAULT_CALENDAR} {...itemProps.name} />
      )}
      {segments.length > 0 && (
        <Form.TagPicker title="Segments" {...itemProps.segments}>
          {segments.map((s) => (
            <Form.TagPicker.Item key={s} title={`Segment ${s}`} value={String(s)} />
          ))}
        </Form.TagPicker>
      )}
      <Form.Separator />
      <Form.DatePicker title="First Day of Classes" type={Form.DatePicker.Type.Date} {...itemProps.first} />
      <Form.DatePicker title="Last Day of Classes" type={Form.DatePicker.Type.Date} {...itemProps.last} />
    </Form>
  );
}
