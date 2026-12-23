// node --test tests/menu.test.cjs — no portal or Raycast required.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { buildSync } = require("esbuild");
const path = require("node:path");

const bundles = new Map();
function load(name, fetch) {
  if (!bundles.has(name)) {
    const bundle = buildSync({
      entryPoints: [path.join(__dirname, "../src/lib", name + ".ts")],
      platform: "node",
      bundle: true,
      external: ["@raycast/api", "./session"],
      write: false,
    });
    bundles.set(name, new Function("module", "require", "fetch", bundle.outputFiles[0].text));
  }
  const cache = new Map();
  const module = { exports: {} };
  let logout;
  bundles.get(name)(
    module,
    (id) => {
      if (id === "@raycast/api")
        return {
          Cache: class {
            constructor() {
              return cache;
            }
          },
        };
      if (id === "./session")
        return {
          getSession: async () => ({ accessToken: "fake" }),
          onSessionCleared: (callback) => (logout = callback),
        };
      throw new Error("Unexpected import: " + id);
    },
    fetch,
  );
  return { ...module.exports, cache, logout };
}

test("empty or invalid menu responses cannot replace a working week", async () => {
  const valid = { udh: { Monday: { Lunch: ["Rice"] } }, LDH: "bad data" };
  let payload = valid;
  const menu = load("mess-menu", async () => Response.json(payload));
  const data = await menu.loadDailyMessMenu("2027-01-01", 0);
  assert.equal(menu.mealDishes(data, "UDH", "Monday", "Lunch")[0].name, "Rice");
  assert.deepEqual(menu.mealDishes(data, "LDH", "Monday", "Lunch"), []);
  for (payload of [{}, { message: "Unavailable" }, { UDH: { Monday: { Lunch: "Rice" } } }]) {
    assert.deepEqual(await menu.loadDailyMessMenu("2027-01-02", 0), valid);
    await assert.rejects(menu.loadDailyMessMenu("2027-01-02", 1), /unreadable/);
    assert.equal(menu.readMessMenuCache().fetchedIstDay, "2027-01-01");
  }
  menu.cache.set("mess-menu-daily", JSON.stringify({ data: [], fetchedIstDay: "2027-01-02" }));
  assert.equal(menu.readMessMenuCache(), undefined);
});

test("semester uses the first month for shared-year and separately dated ranges", () => {
  const { parseSemesterLabel, sheetsMatchPeriod, parseTimetablesPage } = load("public-courses");
  for (const label of ["January–June 2027", "JAN-JUN 2027", "Jan ’27 – Jun ’27"]) {
    assert.equal(sheetsMatchPeriod(parseSemesterLabel(label), "JAN-JUN 2027"), true);
  }
  assert.equal(sheetsMatchPeriod(parseSemesterLabel("Dec-Apr 2026"), "DEC-APR 2026"), true);
  const html = "<h2>Timetable</h2><table><tr><th>Jan&ndash;Jun&nbsp;2027</th></tr></table>";
  assert.equal(sheetsMatchPeriod(parseTimetablesPage(html).semester, "JAN-JUN 2027"), true);
});

test("public fetches have timeouts and surviving sheets load when one fails", async () => {
  const calls = [];
  const { loadPublicCourses } = load("public-courses", async (url, opts) => {
    calls.push(opts?.signal);
    if (url.includes("iith.ac.in"))
      return new Response(
        "<h2>Timetable</h2><table><tr><th>JAN-JUN 2027</th></tr>docs.google.com/spreadsheets/d/aaaaaaaaaaaaaaaaaaaa docs.google.com/spreadsheets/d/bbbbbbbbbbbbbbbbbbbb</table>",
      );
    if (url.includes("bbbb")) throw new Error("offline");
    return new Response("Course Code,Faculty\nCS1234,Professor Example", { headers: { "Content-Type": "text/csv" } });
  });
  const result = await loadPublicCourses();
  assert.deepEqual(result.courses.CS1234.instructors, ["Professor Example"]);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((signal) => signal instanceof AbortSignal));
});

test("pending hostel login cannot restore a cookie after logout or send an old registration", async () => {
  const started = Promise.withResolvers();
  const old = Promise.withResolvers();
  let exchanges = 0;
  const sent = [];
  const { mess, logout } = load("hostel", async (url, opts) => {
    if (url.pathname.endsWith("/exchange")) {
      if (++exchanges === 1) {
        started.resolve();
        return old.promise;
      }
      return Response.json({}, { headers: { "Set-Cookie": "session=new" } });
    }
    sent.push([opts.method, opts.headers.Cookie]);
    return Response.json({});
  });
  const request = mess.register({ mess: "MessA", dining_type: "UDH", category: "Veg" });
  await started.promise;
  logout();
  await mess.mine();
  old.resolve(Response.json({}, { headers: { "Set-Cookie": "session=old" } }));
  await assert.rejects(request, /session changed/);
  await mess.mine();
  assert.deepEqual(sent, [
    ["GET", "session=new"],
    ["GET", "session=new"],
  ]);
});

test("an expired hostel response cannot retry an old registration on a new account", async () => {
  const started = Promise.withResolvers();
  const old = Promise.withResolvers();
  let exchanges = 0;
  const sent = [];
  const { mess, logout } = load("hostel", async (url, opts) => {
    if (url.pathname.endsWith("/exchange")) {
      return Response.json({}, { headers: { "Set-Cookie": "session=" + ++exchanges } });
    }
    sent.push([opts.method, opts.headers.Cookie]);
    if (sent.length === 1) {
      started.resolve();
      return old.promise;
    }
    return Response.json({});
  });
  const request = mess.register({ mess: "MessA", dining_type: "UDH", category: "Veg" });
  await started.promise;
  logout();
  await mess.mine();
  old.resolve(new Response(null, { status: 401 }));
  await assert.rejects(request, /session changed/);
  assert.deepEqual(sent, [
    ["POST", "session=1"],
    ["GET", "session=2"],
  ]);
});
