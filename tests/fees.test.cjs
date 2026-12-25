const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildSync } = require("esbuild");
const lib = { exports: {} };
new Function(
  "module",
  buildSync({
    stdin: {
      contents: 'export {disha} from "./src/lib/api";export * from "./src/lib/fees"',
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: "node",
    write: false,
  }).outputFiles[0].text,
)(lib);
const { loadFees, disha, historyPage } = lib.exports;
function client(data, allowed = true) {
  const calls = [];
  const api = disha(async (method, path) => {
    assert.equal(method, "GET");
    calls.push(path);
    return path.endsWith("/access") ? { allowed } : data;
  }, "fictional");
  return { calls, api };
}
test("access denial and invalid responses never request current charges", async () => {
  const { api, calls } = client({}, false);
  assert.match((await loadFees(api, "fees")).notice, /current charges/);
  assert.deepEqual(calls, ["/finance/hostel-payment-demands/access"]);
  await assert.rejects(loadFees(client({}, null).api, "fees"));
  await assert.rejects(loadFees(client({}).api, "fees"));
});
test("uses Pulse balance and components independently, preserving zero and partial balances", async () => {
  const { api, calls } = client({
    summary: { pending_amount: "123456.75" },
    items: [
      { status: "PAID", payable_amount: 120 },
      {
        status: "PARTIALLY_SETTLED",
        billing_period: "Jan-Jun 2027",
        hostel_amount: 100,
        mess_amount: 20,
        other_amount: 0,
        late_fee_applied: 1,
        payable_amount: 121,
        remaining_amount: 0,
      },
    ],
  });
  const { heading, rows } = await loadFees(api, "fees");
  assert.deepEqual(calls, ["/finance/hostel-payment-demands/access", "/finance/hostel-payment-demands"]);
  assert.equal(heading, "Outstanding · ₹1,23,456.75");
  assert.equal(rows[0].title, "Jan–Jun 2027");
  assert.equal(rows[0].status, "Partially settled");
  assert.deepEqual(Object.fromEntries(rows[0].fields), {
    Hostel: "₹100.00",
    Mess: "₹20.00",
    Other: "₹0.00",
    "Late Fee": "₹1.00",
    "Total Charge": "₹121.00",
    Outstanding: "₹0.00",
  });
  assert.equal(rows[1].settled, true);
});
test("missing values never become paid or zero", async () => {
  const page = await loadFees(client({ items: [{ payable_amount: "" }] }).api, "fees");
  assert.match(page.heading, /Unavailable/);
  assert.equal(page.rows[0].status, "Unknown");
  assert.equal(page.rows[0].fields.at(-1)[1], "Unavailable");
});
test("history is hostel only, warns about partial data and links only paid receipts", async () => {
  const tx = { category: "HOSTEL_MESS", created_at: "2027-01-01T20:00:00Z", amount: 20 };
  const { api, calls } = client({
    hostel_unavailable: true,
    items: [
      { category: "SEMESTER_FEE" },
      { ...tx, transaction_id: "a/b?", paid: true, status: "SUCCESS" },
      { ...tx, paid: false, declaration_status: "SUBMITTED" },
      { ...tx, paid: true, transaction_id: ".." },
    ],
  });
  const { rows, notice } = await loadFees(api, "history");
  assert.deepEqual(calls, ["/finance/payments"]);
  assert.ok(notice);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].status, "Paid");
  assert.equal(rows[0].receipt, historyPage + "/a%2Fb%3F");
  assert.match(rows[0].fields[1][1], /2 Jan 2027/);
  assert.equal(rows[1].status, "Submitted · unpaid");
  assert.ok(!rows[1].receipt && !rows[2].receipt);
});
test("a failed refresh can be retried and a reconciled charge replaces the pending status", async () => {
  let attempt = 0;
  const api = {
    hostelFeeAccess: async () => ({ allowed: true }),
    hostelFees: async () => {
      attempt++;
      if (attempt === 2) throw new Error("Offline");
      return {
        items: [{ status: attempt === 1 ? "PENDING" : "PAID", overdue_days: 1, payable_amount: 200 }],
        summary: { pending_amount: attempt === 1 ? 200 : 0 },
      };
    },
  };
  assert.match((await loadFees(api, "fees")).rows[0].status, /Overdue/);
  await assert.rejects(loadFees(api, "fees"), /Offline/);
  const page = await loadFees(api, "fees");
  assert.equal(page.rows[0].status, "Paid");
  assert.match(page.heading, /₹0.00/);
});
test("past receipts remain available when current hostel billing is closed", async () => {
  const { api, calls } = client(
    {
      items: ["2025", "2026"].map((year) => ({
        paid: true,
        status: "SUCCESS",
        category: "HOSTEL_MESS",
        created_at: year + "-01-10",
        transaction_id: "example-" + year,
      })),
    },
    false,
  );
  assert.ok((await loadFees(api, "fees")).notice);
  const history = await loadFees(api, "history");
  assert.deepEqual(
    history.rows.map((row) => row.receipt),
    [historyPage + "/example-2025", historyPage + "/example-2026"],
  );
  assert.deepEqual(calls, ["/finance/hostel-payment-demands/access", "/finance/payments"]);
});
test("empty history is distinct from a portal outage or malformed list", async () => {
  const page = await loadFees(client({ items: [] }).api, "history");
  assert.equal(page.rows.length, 0);
  assert.equal(page.notice, undefined);
  assert.ok((await loadFees(client({ items: [], hostel_unavailable: true }).api, "history")).notice);
  await assert.rejects(loadFees(client({}).api, "history"));
});
