import type { disha } from "./api";

export const feesPage = "https://pulse.iith.ac.in/finance/hostel-payment-demands";
export const historyPage = "https://pulse.iith.ac.in/finance/transactions";
export type FeeView = "fees" | "history";
type Finance = Pick<ReturnType<typeof disha>, "hostelFeeAccess" | "hostelFees" | "transactions">;
type Row = {
  title: string;
  status: string;
  fields: [string, string][];
  settled?: boolean;
  receipt?: string;
};
export type FeePage = { rows: Row[]; heading: string; notice?: string };

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Pulse record");
  return value as Record<string, unknown>;
}
function items(data: Record<string, unknown>) {
  if (!Array.isArray(data.items)) throw new Error("Missing Pulse records");
  return data.items.map(record);
}
function label(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}
function period(value: unknown) {
  return label(value).replace(/([A-Za-z]{3})-([A-Za-z]{3})\b/g, "$1\u2013$2");
}
const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
function money(value: unknown) {
  const amount = typeof value === "string" && /^-?\d+(\.\d{1,2})?$/.test(value) ? Number(value) : value;
  return typeof amount === "number" && Number.isFinite(amount) ? inr.format(amount) : "Unavailable";
}
function date(value: unknown) {
  const time = Date.parse(label(value));
  return Number.isFinite(time)
    ? new Date(time).toLocaleDateString("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" })
    : "Unavailable";
}
function status(value: unknown) {
  const code = label(value).toUpperCase();
  return code ? code[0] + code.slice(1).toLowerCase().replaceAll("_", " ") : "Unknown";
}
function demand(d: Record<string, unknown>): Row {
  const settled = status(d.status) === "Paid";
  const fields: Row["fields"] = [];
  if (label(d.demand_number)) fields.push(["Demand", label(d.demand_number)]);
  if (label(d.category_label)) fields.push(["Category", label(d.category_label)]);
  for (const [name, amount] of [
    ["Hostel", d.hostel_amount],
    ["Mess", d.mess_amount],
    ["Other", d.other_amount],
    ["Late Fee", d.late_fee_applied],
  ] as const) {
    if (amount != null) fields.push([name, money(amount)]);
  }
  fields.push(["Total Charge", money(d.payable_amount)]);
  if (!settled) fields.push(["Outstanding", money(d.remaining_amount ?? d.payable_amount)]);
  return {
    title: period(d.billing_period) || label(d.category_label) || label(d.demand_number) || "Hostel and Mess",
    status: !settled && Number(d.overdue_days) > 0 ? "Overdue · " + status(d.status) : status(d.status),
    settled,
    fields,
  };
}
const paymentStatuses = new Map([
  ["SUCCESS", "Paid"],
  ["VERIFIED", "Paid"],
  ["SUBMITTED", "Submitted · unpaid"],
  ["CREATING", "Pending"],
  ["CREATED", "Not completed"],
  ["CREATE_FAILED", "Not started"],
]);
function transaction(t: Record<string, unknown>): Row {
  const id = label(t.transaction_id);
  const code = (label(t.declaration_status) || label(t.status)).toUpperCase();
  const when = date(t.paid_at || t.created_at);
  const paymentStatus = paymentStatuses.get(code) ?? status(code);
  const fields: Row["fields"] = [
    ["Amount", money(t.amount)],
    ["Date", when],
  ];
  if (label(t.purpose)) fields.push(["Purpose", label(t.purpose)]);
  if (id) fields.push(["Transaction", id]);
  if (label(t.receipt_no)) fields.push(["Receipt", label(t.receipt_no)]);
  return {
    title: when === "Unavailable" ? label(t.purpose) || "Hostel and Mess" : when,
    status: paymentStatus,
    fields,
    receipt:
      t.paid === true && id && id !== "." && id !== ".." ? historyPage + "/" + encodeURIComponent(id) : undefined,
  };
}

// Never infer a balance from history. Pulse reconciles the two feeds independently.
export async function loadFees(client: Finance, view: FeeView): Promise<FeePage> {
  // Pulse lists historical payments independently of the current hostel billing window.
  if (view === "history") {
    const data = record(await client.transactions());
    const rows = items(data)
      .filter((t) => t.category === "HOSTEL_MESS")
      .map(transaction);
    return {
      rows,
      heading: "Transaction History",
      notice: data.hostel_unavailable ? "Pulse couldn’t load all hostel transactions." : undefined,
    };
  }
  const access = record(await client.hostelFeeAccess());
  if (access.allowed === false)
    return {
      rows: [],
      heading: "Hostel Fees Unavailable",
      notice: "Pulse isn’t showing current charges. You can still check earlier payments.",
    };
  if (access.allowed !== true) throw new Error("Could not confirm access");
  const data = record(await client.hostelFees());
  const rows = items(data)
    .map(demand)
    .sort((a, b) => Number(a.settled) - Number(b.settled));
  const balance = money(record(data.summary ?? {}).pending_amount);
  return { rows, heading: "Outstanding · " + balance };
}
