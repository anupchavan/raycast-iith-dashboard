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
  let sessionRoll = "A";
  let sessionAlive = true;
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
          getSession: async () => (sessionAlive ? { accessToken: "fake", roll: sessionRoll } : undefined),
          onSessionCleared: (callback) => (logout = callback),
        };
      throw new Error("Unexpected import: " + id);
    },
    fetch,
  );
  return {
    ...module.exports,
    cache,
    logout,
    setSession: (roll, alive = true) => {
      sessionRoll = roll;
      sessionAlive = alive;
    },
  };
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

test("mess menu formatting, placeholder filtering, empty arrays and dish image matching", () => {
  const menu = load("mess-menu");
  const images = load("dish-images");
  assert.equal(menu.dishDisplayCase("100 ml Curd"), "100 ml Curd");
  assert.equal(
    menu.dishDisplayCase("50 gms of boiled chana AND 25 gms of Oats"),
    "50 gms of Boiled Chana and 25 gms of Oats",
  );
  assert.equal(menu.dishDisplayCase("VEG BIRYANI"), "Veg Biryani");
  assert.equal(menu.dishDisplayCase("BBQ Chicken"), "BBQ Chicken");

  const sunday = {
    UDH: {
      Sunday: {
        Dinner: [
          "Mirch ka Salan (add-on for biryani)",
          "Chicken/Paneer Dum Biryani (200gm Chicken / 100gm Paneer)",
        ],
      },
    },
    "UDH Additional": { Sunday: { Dinner: ["Item 1", "Item 2", "Egg Bhurji (Rs. 40)"] } },
  };
  const dishes = menu.prominentMealDishes(sunday, "UDH", "Sunday", "Dinner");
  assert.equal(dishes[0].name, "Chicken/Paneer Dum Biryani");
  assert.ok(dishes.every((d) => !/^Item \d+$/.test(d.name)));
  assert.equal(images.matchDishImage("Masala Tea")?.file, "tea.jpg");
  assert.equal(images.matchDishImage("Masala Tea")?.isDrink, true);
  assert.equal(images.matchDishImage("Moong Dal Halwa")?.file, "sweet.jpg");
  assert.equal(images.matchDishImage("Chana Dal")?.file, "dal.jpg");
  assert.equal(images.matchDishImage("Fish Gravy"), undefined);
  assert.equal(images.matchDishImage("Jeera Mint Raita with Tadka and Masala"), undefined);
  assert.equal(images.matchDishImage("Dal Kachori"), undefined);
  assert.equal(images.matchDishImage("Fried Idli"), undefined);
});

test("public timetables parser handles live heading icons, callouts, gid, hygiene and multi-codes", () => {
  const pc = load("public-courses");
  assert.deepEqual(pc.parseSemesterLabel("Jan 12 – May 20, 2027"), { month: 0, year: 2027 });
  const html = `
    <h2><span class="ic"><i class="fa fa-table"></i></span>Timetable</h2>
    <table><thead><tr><th>Department/Program</th><th>Jul 26 – Nov 26 semester</th></tr></thead>
    <tbody><tr><td>Bio</td><td><a href="https://docs.google.com/spreadsheets/d/aaaaaaaaaaaaaaaaaaaa/edit?gid=1108#gid=1108">Click</a></td></tr></tbody></table>
    <a class="callout" href="https://docs.google.com/spreadsheets/d/bbbbbbbbbbbbbbbbbbbb/edit?gid=999"><h4>Classroom Details for Jul-Nov 2026</h4></a>
    <a class="callout" href="https://docs.google.com/spreadsheets/d/cccccccccccccccccccc/edit"><h4>Classroom Details for Jan-Jun 2025</h4></a>
  `;
  const parsed = pc.parseTimetablesPage(html);
  assert.deepEqual(parsed.semester, { month: 6, year: 2026 });
  assert.deepEqual(parsed.sheets, [
    { id: "aaaaaaaaaaaaaaaaaaaa", gid: "1108" },
    { id: "bbbbbbbbbbbbbbbbbbbb", gid: "999" },
  ]);

  const sheet = pc.parseTimetableSheet(
    [
      ["CODE", "Jul-Nov '26 Instructors", "Jul-Nov '25 Instructors", "Coordinator Name", "Segment"],
      ["EE3900/EE1206", "F386 Dr. Ashish Kulkarni + Dr.Nagarajan", "Old Teacher", "CHE-LH-2", "16"],
      ["BM 1060/5050", "Unspecified, Dr., Guest Faculty", "", "As per the Department", "16"],
      ["MS50753", "Alice Smith", "", "", "16"],
      ["CH6220", "Bob Jones", "", "", "Not offering this semester"],
    ],
    { month: 6, year: 2026 },
  );
  assert.deepEqual(sheet.EE3900.instructors, ["Ashish Kulkarni", "Nagarajan"]);
  assert.deepEqual(sheet.EE1206.instructors, ["Ashish Kulkarni", "Nagarajan"]);
  assert.equal(sheet.BM1060, undefined);
  assert.deepEqual(sheet.MS50753.instructors, ["Alice Smith"]);
  assert.equal(sheet.CH6220, undefined);
  assert.deepEqual(pc.displayInstructors(["F386 Dr. Ashish Kulkarni", "Ashish Kulkarni"]), ["Ashish Kulkarni"]);
});

test("faculty directory preserves homonyms as ambiguous and matches initialed names", () => {
  const f = load("faculty");
  const dir = f.parseFacultyDirectory(`
    <h5><a href="/la/neeraj.kumar/">Neeraj Kumar</a></h5>
    <h5><a href="/math/neeraj/">Neeraj Kumar</a></h5>
    <h5><a href="/ce/maheswaran/">Maheswaran R.</a></h5>
    <h5><a href="/ee/gvv/">G V V Sharma</a></h5>
  `);
  assert.equal(f.findFaculty("Neeraj Kumar", dir), undefined);
  assert.equal(f.findFaculty("Maheswaran Rathinasamy", dir)?.url, "https://iith.ac.in/ce/maheswaran/");
  assert.equal(f.findFaculty("GVV Sharma", dir)?.url, "https://iith.ac.in/ee/gvv/");
});

test("hostel portal throws AuthError on expired session and enforces roll binding", async () => {
  const { messFor, setSession, logout } = load("hostel", async () =>
    Response.json({}, { headers: { "Set-Cookie": "session=1" } }),
  );
  setSession("A", false);
  logout();
  await assert.rejects(messFor("A").mine(), (err) => err.name === "AuthError");
  setSession("B", true);
  await assert.rejects(messFor("A").mine(), /account changed/);
});

test("bus refresh rejects empty 200 payloads, marks partial failures stale and preserves stop hyphens", async () => {
  let transport = { bus: { "Hostel-A to Main Gate": ["09:00"] }, EV: {} };
  let city = { bus: { "iith-ptc": ["10:00"] } };
  const bus = load("bus", async (url) => Response.json(url.pathname.includes("cityBus") ? city : transport));
  const ok = await bus.refreshBusSchedule();
  assert.equal(ok.schedule.campus[0].name, "Hostel-A → Main Gate");
  assert.ok(ok.fetchedAt > 0);
  transport = {};
  city = {};
  await assert.rejects(bus.refreshBusSchedule(), /unreadable/);
  assert.equal(bus.readBusSchedule().schedule.campus.length, 1);
  transport = { bus: { "Hostel-A to Main Gate": ["09:00"] }, EV: {} };
  const partial = await bus.refreshBusSchedule();
  assert.equal(partial.fetchedAt, 0);
  assert.equal(bus.isBusCacheStale(partial), true);
});
