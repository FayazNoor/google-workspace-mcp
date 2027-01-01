import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { loadCatalog } from "../dist/catalog.js";

const DAY = 86_400_000;
const names = JSON.parse(await readFile(new URL("google-functions.json", import.meta.url), "utf8"));
const ALL = Object.keys(names);

/** Google's real names and hints (31 December 2026), with made-up descriptions. */
const tools = (service) =>
  Object.entries(names[service]).map(([name, kind]) => ({
    name,
    description: name === "get_thread" ? "Returns a thread with every label." : `Does ${name}.`,
    inputSchema: { type: "object", properties: {} },
    annotations: kind === "read" ? { readOnlyHint: true } : {},
  }));

/** Loads the catalog and notes which services were asked. */
async function setUp() {
  const dir = await mkdtemp(join(tmpdir(), "gwm-"));
  const state = { asked: [], down: [], time: 1_000 * DAY };
  const list = async (service) => {
    state.asked.push(service);
    if (state.down.includes(service)) throw new Error("fetch failed");
    return tools(service);
  };
  const load = (services = ALL) => {
    state.asked = [];
    return loadCatalog(dir, services, list, () => state.time);
  };
  return { dir, state, load };
}

test("Google's list is asked for once a day", async () => {
  const { state, load } = await setUp();
  await load();
  assert.deepEqual(state.asked.sort(), [...ALL].sort());
  state.time += DAY - 1;
  assert.ok((await load()).get("gmail.send_message"));
  assert.deepEqual(state.asked, []);
  state.time += 1;
  await load();
  assert.equal(state.asked.length, ALL.length);
});

test("only the services in use are loaded", async () => {
  const { state, load } = await setUp();
  const catalog = await load(["gmail"]);
  assert.deepEqual(state.asked, ["gmail"]);
  assert.equal(catalog.get("calendar.list_events"), undefined);
});

test("one server is down: the others work, and the next start asks it again", async () => {
  const { state, load } = await setUp();
  state.down = ["drive"];
  const catalog = await load();
  assert.ok(catalog.get("gmail.send_message"));
  assert.equal(catalog.get("drive.search_files"), undefined);
  state.down = [];
  assert.ok((await load()).get("drive.search_files"));
  assert.deepEqual(state.asked, ["drive"]);
});

test("without an answer, an older list is used for 30 days at most", async () => {
  const { state, load } = await setUp();
  await load();
  state.down = ALL;
  state.time += 29 * DAY;
  assert.ok((await load()).get("gmail.send_message"));
  state.time += DAY;
  assert.equal((await load()).get("gmail.send_message"), undefined);
});

test("a damaged file is replaced", async () => {
  const { dir, load } = await setUp();
  await writeFile(join(dir, "functions.json"), "{");
  assert.ok((await load()).get("gmail.send_message"));
  assert.ok(JSON.parse(await readFile(join(dir, "functions.json"), "utf8")).gmail);
});

test("a function counts as a change unless Google says that it only reads", async () => {
  const { load } = await setUp();
  const catalog = await load();
  assert.equal(catalog.get("gmail.search_threads").writes, false);
  assert.equal(catalog.get("gmail.trash_thread").writes, true);
});

test("the names of all functions stay short", async () => {
  const { load } = await setUp();
  const catalog = await load();
  const [read, write] = [catalog.names(false), catalog.names(true)];
  assert.ok(read.length + write.length < 2_600, `${read.length + write.length} characters`);
  assert.match(read, /^gmail: .*search_threads/);
  assert.match(write, /\bcalendar: create_event, update_event, delete_event, respond_to_event\b/);
  assert.doesNotMatch(read, /trash_thread/);
});

test("searching ranks names above descriptions", async () => {
  const { load } = await setUp();
  const found = (await load()).find("label an email thread").map((one) => one.id);
  assert.equal(found[0], "gmail.label_thread");
  assert.ok(found.length <= 5);
  const label = (await load()).find("label").map((one) => one.id);
  assert.ok(label.every((id) => id.includes("label")), label.join(", "));
});

test("the exact ID finds only this function, and nonsense finds nothing", async () => {
  const { load } = await setUp();
  const catalog = await load();
  assert.deepEqual(catalog.find("gmail.create_label").map((one) => one.id), ["gmail.create_label"]);
  assert.deepEqual(catalog.find("xyzzy"), []);
});

test("a server of Google that does not answer holds up the start for five seconds at most", { timeout: 5_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { dir } = await setUp();
  const asked = Promise.withResolvers();
  const loading = loadCatalog(dir, ["gmail", "calendar"], async (service) => {
    if (service === "calendar") return tools(service);
    asked.resolve();
    return new Promise(() => {});
  });
  await asked.promise;
  t.mock.timers.tick(5_000);
  const catalog = await loading;
  assert.equal(catalog.get("gmail.search_threads"), undefined);
  assert.ok(catalog.get("calendar.list_events"));
});
