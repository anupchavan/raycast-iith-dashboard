// node --test tests/session.test.cjs
// No Raycast, network, keychain, or real account. Keep the actual session and HTTP handling.
const assert = require("node:assert/strict");
const { test, beforeEach } = require("node:test");
const ts = require("typescript");
const fs = require("node:fs");
const Module = require("node:module");
const storage = new Map();
const cache = new Map();
const requests = [];
const responses = [];

function loadModules() {
  const original = Module._load;
  const oldTs = require.extensions[".ts"];
  try {
    Module._load = function (name, ...args) {
      if (name === "@raycast/api")
        return {
          Cache: class {
            constructor() {
              return cache;
            }
          },
          LocalStorage: {
            getItem: (key) => storage.get(key),
            setItem: (key, value) => storage.set(key, value),
            removeItem: (key) => storage.delete(key),
          },
          environment: { supportPath: "mock" },
        };
      if (name === "./lock") return { acquireFileLock: () => "mock", releaseFileLock: () => {} };
      return original.call(this, name, ...args);
    };
    require.extensions[".ts"] = function (module, filename) {
      const result = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 },
      });
      module._compile(result.outputText, filename);
    };
    return {
      ...require("../src/lib/session.ts"),
      ...require("../src/lib/offerings.ts"),
      ...require("../src/lib/api.ts"),
      ...require("../src/lib/format.ts"),
    };
  } finally {
    Module._load = original;
    if (oldTs) require.extensions[".ts"] = oldTs;
    else delete require.extensions[".ts"];
  }
}
const {
  api,
  auth,
  stream,
  AuthError,
  DishaError,
  OffCampusError,
  getSession,
  clearSession,
  startSession,
  profileMatchesEmail,
  onProfileChange,
  parseBasketsStream,
  loadBaskets,
  cachedBaskets,
  clock,
  departmentTitle,
  formatMinutes,
} = loadModules();
const token = (id) =>
  id + "." + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 600 })).toString("base64url") + ".mock";
function login(roll, accessToken = token(roll)) {
  const session = { roll, accessToken, refreshToken: "refresh-" + roll, email: roll + "@example.test", name: roll };
  storage.set("session", JSON.stringify(session));
  cache.set("profile", JSON.stringify({ roll, email: session.email, name: roll }));
}
beforeEach((t) => {
  requests.length = 0;
  responses.length = 0;
  storage.clear();
  cache.clear();
  login("A");
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ path: url.pathname, ...options });
    return responses.shift()();
  });
});

test("a view from the previous account cannot send a draft change or fetch baskets", async () => {
  const client = api("A");
  login("B");
  await assert.rejects(client.queueDrop("course"), /account changed/);
  await assert.rejects(stream("A", client.basketsPath("P"), 1000), /account changed/);
  assert.equal(requests.length, 0);
});

test("a 401 never retries a registration using a different account", async () => {
  responses.push(() => {
    login("B");
    return new Response(null, { status: 401 });
  });
  await assert.rejects(
    api("A").queueDrop("course"),
    (error) => !(error instanceof AuthError) && /account changed/.test(error.message),
  );
  assert.equal(requests.length, 1);
  assert.equal((await getSession()).roll, "B");
});

test("signing in while refresh is in flight preserves the new login", async () => {
  login("A", "expired");
  responses.push(() => {
    login("B");
    return Response.json({ access_token: token("new"), refresh_token: "new" });
  });
  await assert.rejects(api("A").myCourses(), /account changed/);
  assert.equal((await getSession()).roll, "B");
  assert.equal(requests.length, 1);
});

test("same-account 401 retry uses the new token", async () => {
  const nextToken = token("next");
  responses.push(
    () => new Response(null, { status: 401 }),
    () => Response.json({ access_token: nextToken, refresh_token: "new" }),
    () => Response.json([]),
  );
  assert.deepEqual(await api("A").myCourses(), []);
  assert.equal(requests.length, 3);
  assert.equal(requests[1].path, "/api/auth/refresh");
  assert.equal(requests[2].headers.Authorization, "Bearer " + nextToken);
});

test("incomplete refresh response does not overwrite a saved session", async () => {
  login("A", "expired");
  const original = storage.get("session");
  responses.push(() => Response.json({ access_token: "incomplete" }));
  await assert.rejects(getSession(), /incomplete login/);
  assert.equal(storage.get("session"), original);
});

test("off-campus response keeps the login", async () => {
  login("A", "expired");
  const original = storage.get("session");
  responses.push(() => new Response("not using IITH VPN or campus network", { status: 403 }));
  await assert.rejects(getSession(), OffCampusError);
  assert.equal(storage.get("session"), original);
});

const baskets = JSON.stringify([
  { basket_id: "A", label: "A", sort_order: 12 },
  { basket_id: "B", label: "B", sort_order: 3 },
]);
test("basket sort order survives splitting every digit into its own chunk", async () => {
  async function* chunks() {
    for (const byte of Buffer.from(baskets)) yield Uint8Array.of(byte);
  }
  assert.deepEqual(
    (await parseBasketsStream(chunks())).map((b) => b.id),
    ["B", "A"],
  );
});

test("a late basket response cannot recreate the cache after logout", async () => {
  responses.push(async () => {
    await clearSession();
    return new Response(baskets);
  });
  await loadBaskets("A", "P");
  assert.equal(cachedBaskets("A", "P"), undefined);
});

test("unauthenticated OTP 401 preserves Disha message and is not treated as expired session", async () => {
  responses.push(() => Response.json({ detail: "Invalid OTP code" }, { status: 401 }));
  await assert.rejects(
    auth.verifyOtp("chal-1", "000000"),
    (err) => err instanceof DishaError && !(err instanceof AuthError) && err.message === "Invalid OTP code",
  );
});

test("subdomain loginEmail matches profile without logout loop and account switch clears cache", async () => {
  cache.set("stale-key", "secret-A");
  responses.push(() => Response.json({ id: "B", name: "Student B", email: "b@iith.ac.in" }));
  await startSession({ access_token: token("B"), refresh_token: "ref-B" }, "b@cse.iith.ac.in");
  assert.equal(cache.get("stale-key"), undefined);
  const profile = JSON.parse(cache.get("profile"));
  assert.equal(profileMatchesEmail(profile, "b@cse.iith.ac.in"), true);
  assert.equal(profileMatchesEmail(profile, "b@iith.ac.in"), true);
  assert.equal(profileMatchesEmail(profile, "other@iith.ac.in"), false);
});

test("failed refresh after silent logout does not notify listeners or remount OTP form", async () => {
  login("A", "expired");
  let notified = 0;
  const off = onProfileChange(() => notified++);
  try {
    responses.push(async () => {
      await clearSession({ silent: true });
      return new Response(null, { status: 401 });
    });
    assert.equal(await getSession(), undefined);
    assert.equal(notified, 0);
  } finally {
    off();
  }
});

test("clock, departmentTitle and formatMinutes handle boundary and malformed inputs", () => {
  assert.equal(clock("24:00", "12h"), "12:00\u00a0AM");
  assert.equal(clock("00:00", "12h"), "12:00\u00a0AM");
  assert.equal(clock("12:00", "12h"), "12:00\u00a0PM");
  assert.equal(clock(":", "12h"), ":");
  assert.equal(departmentTitle("MAE"), "Mechanical and Aerospace Engineering");
  assert.equal(formatMinutes(NaN), "0m");
});
