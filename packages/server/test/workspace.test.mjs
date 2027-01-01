import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { openAccounts, UserError } from "../dist/accounts.js";
import { listTools, openWorkspace } from "../dist/workspace.js";
import { TABLE } from "./everyday-calls.mjs";
import { fakeGoogle } from "./fake-google.mjs";

const SERVICES = ["gmail", "calendar", "drive", "docs", "sheets", "slides", "tasks", "people"];
const CHANGES = SERVICES.filter((service) => service !== "people");
const LOGIN = "npx -y @fayaznoor/google-workspace-mcp login";
const text = (outcome) => outcome.result.content.map((part) => part.text).join("");
const says = (message) => (error) => error instanceof UserError && error.message === message;

/** A workspace with these accounts: `{ default: ["gmail"] }` may change Gmail and read everything. */
async function setUp(t, accounts = { default: CHANGES }, options = {}) {
  const google = fakeGoogle();
  const dir = await mkdtemp(join(tmpdir(), "gwm-"));
  const store = openAccounts(dir, google.fetch);
  for (const [name, write] of Object.entries(accounts)) {
    await store.save({
      name,
      client: { id: "id", secret: "secret" },
      read: SERVICES,
      write,
      tokens: { access: `token-${name}`, refresh: "refresh-0", expiresAt: Date.now() + 3_600_000 },
    });
  }
  const workspace = await openWorkspace({ dir, http: google.fetch, ...options });
  t.after(() => workspace.close());
  const call = (name, args = {}, options = {}) => workspace.call(name, args, { forms: true, ...options });
  const names = async () => (await workspace.tools()).map((tool) => tool.name);
  return { dir, google, store, workspace, call, names };
}

/** As if this computer stood somewhere else. */
function clock(t, zone) {
  const before = process.env.TZ;
  process.env.TZ = zone;
  t.after(() => (before === undefined ? delete process.env.TZ : (process.env.TZ = before)));
}

const READING = ["gmail_search", "gmail_read", "calendar_events", "calendar_find_time", "drive_search", "drive_read", "sheets_read", "tasks_list", "contacts_search"];
const CHANGING = ["gmail_draft", "gmail_send", "calendar_create", "calendar_update", "drive_create", "sheets_write", "tasks_add"];

test("the whole list is short enough for a small model", async (t) => {
  const { workspace } = await setUp(t);
  const tools = await workspace.tools();
  assert.equal(tools.length, 20);
  const size = JSON.stringify(tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))).length;
  assert.ok(size < 15_000, `${size} characters`);
});

test("an account that only reads gets only tools that read", async (t) => {
  const { workspace, names } = await setUp(t, { default: [] });
  assert.deepEqual((await names()).sort(), [...READING, "find_function", "run_read_function", "accounts"].sort());
  assert.ok((await workspace.tools()).every((tool) => !tool.writes));
});

test("tools for changes appear only for the services that may be changed", async (t) => {
  const { names } = await setUp(t, { default: ["gmail"], work: ["tasks"] });
  const listed = (await names()).filter((name) => CHANGING.includes(name));
  assert.deepEqual(listed, ["gmail_draft", "gmail_send", "tasks_add"]);
});

test("before the first sign-in the tools are there and say how to sign in", async (t) => {
  const { names, call } = await setUp(t, {});
  assert.ok((await names()).includes("gmail_search"));
  await assert.rejects(call("gmail_search", { query: "x" }), says(`Not signed in yet. Run: ${LOGIN}`));
});

test("every everyday tool calls the right function with the right arguments", async (t) => {
  const { google, call } = await setUp(t);
  for (const [tool, input, id, args] of TABLE) {
    google.calls = [];
    assert.equal(text(await call(tool, input)), JSON.stringify({ did: id }), tool);
    assert.deepEqual(google.calls.map((one) => ({ id: one.id, args: one.args })), [{ id, args }], tool);
  }
  const covered = new Set(TABLE.map(([tool]) => tool)).add("gmail_send");
  assert.deepEqual([...covered].sort(), [...READING, ...CHANGING].sort());
});

test("gmail_send hands on Google's form, and the answer sends the email", async (t) => {
  const { google, call } = await setUp(t);
  const email = { to: ["sara@example.com"], subject: "Hi", body: "Text" };
  const { kind, form } = await call("gmail_send", email);
  assert.equal(kind, "form");
  const inputResponses = { approval_choice: { action: "accept", content: { approval_choice: "ALLOW_ONCE" } } };
  const sent = await call("gmail_send", email, { answer: { inputResponses, requestState: form.requestState } });
  assert.equal(text(sent), '{"did":"gmail.send_message"}');
  assert.deepEqual(google.calls[1].args, email);
});

test("with several accounts, a question says which one it is about", async (t) => {
  const email = { to: ["sara@example.com"], subject: "Hi", body: "Text" };
  const one = await setUp(t);
  assert.equal((await one.call("gmail_send", email)).account, undefined);

  const { call, store } = await setUp(t, { default: CHANGES, work: CHANGES });
  assert.equal((await call("gmail_send", { ...email, account: "default" })).account, "default");
  await store.save({ ...(await store.find("work")), address: "sara@company.com" });
  assert.equal((await call("gmail_send", { ...email, account: "work" })).account, "work (sara@company.com)");
});

test("an app without forms gets a draft instead of a sent email", async (t) => {
  const { google, call } = await setUp(t);
  const email = { to: ["sara@example.com"], subject: "Hi", body: "Text" };
  const answer = text(await call("gmail_send", email, { forms: false }));
  assert.equal(answer, 'Not sent. This app cannot show Google\'s approval form, so I saved a draft.\n{"did":"gmail.create_draft"}');
  assert.deepEqual(google.calls.map((one) => [one.id, one.path]), [["gmail.create_draft", "/mcp/v1self"]]);

  google.calls = [];
  const byId = await call("run_write_function", { function: "gmail.send_message", input: email }, { forms: false });
  assert.match(text(byId), /^Not sent\./);
  const existing = await call("run_write_function", { function: "gmail.send_message", input: { draftId: "d1" } }, { forms: false });
  assert.equal(text(existing), "Not sent. This app cannot show Google's approval form. The draft is in Gmail, please send it there.");
  const reply = await call("run_write_function", { function: "gmail.reply", input: {} }, { forms: false });
  assert.equal(reply.result.isError, true);
  assert.match(text(reply), /gmail_draft/);
  assert.deepEqual(google.calls.map((one) => one.id), ["gmail.create_draft"]);
});

test("find_function names everything, and explains one function by its ID", async (t) => {
  const { workspace, call } = await setUp(t);
  const { description } = (await workspace.tools()).find((tool) => tool.name === "find_function");
  assert.match(description, /gmail: .*search_threads/);
  assert.match(description, /gmail: .*trash_thread/);
  const one = text(await call("find_function", { query: "gmail.trash_thread" }));
  assert.match(one, /^gmail\.trash_thread \(changes something\)\nDoes trash_thread\.\nInput: \{/);
  const several = text(await call("find_function", { query: "label" })).split("\n");
  assert.ok(several.length <= 6 && several.some((line) => line.startsWith("gmail.label_thread (changes something): ")));
  assert.match(text(await call("find_function", { query: "xyzzy" })), /^Nothing fits/);
});

test("any other function can be run by its ID", async (t) => {
  const { google, call } = await setUp(t);
  await call("run_read_function", { function: "gmail.list_labels", input: { pageSize: 5 } });
  await call("run_write_function", { function: "gmail.trash_thread", input: { threadId: "t1" } });
  assert.deepEqual(google.calls.map((one) => [one.id, one.args]), [
    ["gmail.list_labels", { pageSize: 5 }],
    ["gmail.trash_thread", { threadId: "t1" }],
  ]);
});

test("the tool for reading never changes anything", async (t) => {
  const { google, call } = await setUp(t);
  await assert.rejects(
    call("run_read_function", { function: "gmail.trash_thread", input: {} }),
    says("gmail.trash_thread changes something. Use run_write_function."),
  );
  assert.equal(google.calls.length, 0);
});

test("an unknown function gets suggestions", async (t) => {
  const { call } = await setUp(t);
  await assert.rejects(call("run_read_function", { function: "gmail.label", input: {} }), (error) => {
    return error instanceof UserError && /^There is no function gmail\.label\. Close: .*gmail\.label_thread/.test(error.message);
  });
});

test("a change that is not allowed never reaches Google and says how to allow it", async (t) => {
  const { google, call } = await setUp(t, { default: [], work: ["calendar"] });
  await assert.rejects(call("gmail_send", { to: ["a@x.com"], account: "default" }), says(`Changes in gmail are off for "default". Run: ${LOGIN} --write gmail`));
  await assert.rejects(
    call("run_write_function", { function: "gmail.trash_thread", input: {}, account: "work" }),
    says(`Changes in gmail are off for "work". Run: ${LOGIN} --write gmail --account work`),
  );
  assert.equal(google.calls.length, 0);
});

test("a service that the account does not have says how to add it", async (t) => {
  const { call } = await setUp(t);
  await assert.rejects(
    call("run_read_function", { function: "chat.list_messages", input: {} }),
    says(`chat is not connected for "default". Run: ${LOGIN} --services chat`),
  );
});

test("the account is passed on, and a change never guesses it", async (t) => {
  const { google, call } = await setUp(t, { default: ["tasks"], work: ["tasks"] });
  await call("gmail_search", { query: "x" });
  await call("gmail_search", { query: "x", account: "work" });
  await assert.rejects(call("tasks_add", { title: "x" }), says("Which account: default or work?"));
  await call("tasks_add", { title: "x", account: "work" });
  assert.deepEqual(google.calls.map((one) => one.token), ["token-default", "token-work", "token-work"]);
  assert.ok(google.calls.every((one) => one.args.account === undefined));
});

test("accounts shows names and rights, and nothing secret", async (t) => {
  const { call } = await setUp(t, { default: [], work: ["gmail"] });
  const answer = text(await call("accounts"));
  assert.match(answer, /^default: reads gmail, .*; changes nothing\nwork: reads gmail, .*; changes gmail$/);
  assert.doesNotMatch(answer, /token|secret|refresh/);
});

const MEETING = { title: "x", start: "2027-01-04T10:00:00", end: "2027-01-04T11:00:00" };
const countsIn = (timeZone) => ({ content: [{ type: "text", text: JSON.stringify({ timeZone }) }] });
const zones = (google) => google.calls.map(({ id, args }) => [id.split(".")[1], args.timeZone ?? null]);

test("a calendar that was never opened counts in UTC, so the clock of this computer is used", async (t) => {
  clock(t, "Asia/Karachi");
  const { google, call } = await setUp(t);
  google.answers["calendar.list_events"] = countsIn("UTC");
  await call("calendar_create", MEETING);
  await call("calendar_events");
  await call("calendar_find_time", { with: ["a@x.com"], from: MEETING.start, to: MEETING.end });
  await call("calendar_update", { event_id: "e1", start: MEETING.start });
  // Without a time there is nothing to read in a zone, and the event must not move.
  await call("calendar_update", { event_id: "e1", title: "New" });
  await call("calendar_create", { ...MEETING, time_zone: "Europe/Berlin" });
  assert.deepEqual(zones(google), [
    ["list_events", null], // Asks once in which zone the calendar counts.
    ["create_event", "Asia/Karachi"],
    ["list_events", "Asia/Karachi"],
    ["suggest_time", "Asia/Karachi"],
    ["update_event", "Asia/Karachi"],
    ["update_event", null],
    ["create_event", "Europe/Berlin"],
  ]);
});

test("a calendar with a zone of its own keeps it, because this program can run far away from the user", async (t) => {
  clock(t, "Asia/Karachi");
  const { google, call } = await setUp(t);
  google.answers["calendar.list_events"] = { ...countsIn("UTC"), isError: true };
  await call("calendar_create", MEETING);
  google.answers["calendar.list_events"] = countsIn("Europe/Berlin");
  await call("calendar_create", MEETING);
  await call("calendar_create", MEETING);
  // The first answer was an error, so it asks again. The second one is remembered.
  assert.deepEqual(zones(google), ["list_events", "create_event", "list_events", "create_event", "create_event"].map((name) => [name, null]));
});

test("a computer that counts in UTC itself knows no better", async (t) => {
  clock(t, "UTC");
  const { google, call } = await setUp(t);
  await call("calendar_create", MEETING);
  assert.deepEqual(zones(google), [["create_event", null]]);
});

test("a presentation comes without its layouts, unless the agent asks for them", async (t) => {
  const { google, call } = await setUp(t);
  const show = (input) => call("run_read_function", { function: "slides.read_presentation", input });
  await show({ presentationId: "p1" });
  await show({ presentationId: "p1", fields: "layouts" });
  assert.deepEqual(google.calls.map(({ args }) => args), [
    { presentationId: "p1", fields: "presentationId,title,pageSize,locale,slides" },
    { presentationId: "p1", fields: "layouts" },
  ]);
  const help = text(await call("find_function", { query: "slides.read_presentation" }));
  assert.match(help, /\nUsed if left out: \{"fields":"presentationId,title,pageSize,locale,slides"\}$/);
});

test("a function that Google has removed takes its tool with it", async (t) => {
  const { google, names } = await setUp(t);
  google.missing.add("drive.search_files");
  const listed = await names();
  assert.ok(!listed.includes("drive_search"));
  assert.ok(listed.includes("drive_read"));
});

test("without Google's lists the everyday tools stay", async (t) => {
  const { google, names } = await setUp(t);
  google.offline = true;
  assert.ok((await names()).includes("drive_search"));
});

test("a new sign-in is noticed without a restart", async (t) => {
  const { store, names } = await setUp(t, { default: [] });
  assert.ok(!(await names()).includes("gmail_send"));
  const [account] = await store.list();
  await store.save({ ...account, write: ["gmail"] });
  assert.ok((await names()).includes("gmail_send"));
});

test("a prefix stands before every name, in the list, in calls and in hints", async (t) => {
  const { call, workspace } = await setUp(t, undefined, { prefix: "google_" });
  const tools = await workspace.tools();
  assert.deepEqual(tools.map((tool) => tool.name).slice(0, 2), ["google_gmail_search", "google_gmail_read"]);
  assert.match(tools.find((tool) => tool.name === "google_run_read_function").description, /with google_find_function first\./);
  assert.equal(text(await call("google_gmail_search", { query: "x" })), '{"did":"gmail.search_threads"}');
  const wrong = call("google_run_read_function", { function: "gmail.trash_thread", input: {} });
  await assert.rejects(wrong, says("gmail.trash_thread changes something. Use google_run_write_function."));
});

test("the settings of the app can turn off more than the account does", async (t) => {
  const permits = (service, writes) => service !== "drive" && !(service === "calendar" && writes);
  const { google, names, call } = await setUp(t, undefined, { permits });
  const list = await names();
  for (const name of ["drive_search", "drive_create", "calendar_create"]) assert.ok(!list.includes(name), name);
  for (const name of ["calendar_events", "gmail_send"]) assert.ok(list.includes(name), name);

  await assert.rejects(call("calendar_create", {}), says("Changes in calendar are turned off in the settings of this app."));
  await assert.rejects(call("drive_read", { file_id: "f1" }), says("drive is turned off in the settings of this app."));
  const direct = call("run_write_function", { function: "calendar.delete_event", input: {} });
  await assert.rejects(direct, says("Changes in calendar are turned off in the settings of this app."));
  const hidden = call("run_read_function", { function: "drive.search_files", input: {} });
  await assert.rejects(hidden, says("drive is turned off in the settings of this app."));
  assert.deepEqual(google.calls, []);
});

test("an app can show the tools before anything is loaded", () => {
  const names = (may) => listTools(may, "google_").map((tool) => tool.name);
  assert.equal(names(() => true).length, 20);
  assert.ok(names(() => true).every((name) => name.startsWith("google_")));
  assert.ok(!names((_, writes) => !writes).includes("google_run_write_function"));
});

test("a clear name is explained at once, without a list to choose from", async (t) => {
  const { call } = await setUp(t);
  for (const query of ["complete_task", "tasks complete_task", "tasks.complete_task"]) {
    assert.match(text(await call("find_function", { query })), /^tasks\.complete_task \(changes something\)\n.*\nInput: /, query);
  }
  const both = text(await call("find_function", { query: "read_doc update_doc" }));
  for (const id of ["docs.read_doc", "docs.update_doc"]) assert.ok(both.includes(`${id} (`), id);
  assert.doesNotMatch(both, /\nInput: /);
});

test("wrong names in the input are explained before Google is asked", async (t) => {
  const { google, call } = await setUp(t);
  const trash = (input) => call("run_write_function", { function: "gmail.trash_thread", input });
  await assert.rejects(trash({ thread_id: "t1" }), says("Wrong input for gmail.trash_thread. Unknown: thread_id. Missing: threadId. It takes: threadId."));
  await assert.rejects(trash({}), says("Wrong input for gmail.trash_thread. Missing: threadId. It takes: threadId."));
  assert.deepEqual(google.calls, []);
  assert.equal(text(await trash({ threadId: "t1" })), '{"did":"gmail.trash_thread"}');
});

test("a server of Google that does not answer does not slow down every call", { timeout: 5_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let asked = 0;
  const first = Promise.withResolvers();
  const google = fakeGoogle();
  const http = async (input, init) => {
    if (new URL(input.url ?? input).hostname !== "calendarmcp.googleapis.com") return google.fetch(input, init);
    asked++;
    first.resolve();
    return new Promise(() => {});
  };
  const { workspace, call } = await setUp(t, undefined, { http });
  const listing = workspace.tools();
  await first.promise;
  t.mock.timers.tick(5_000);
  await listing;
  await workspace.tools();
  await call("accounts");
  await call("find_function", { query: "trash" });
  assert.equal(asked, 1);
});

test("one damaged account is named, and the others work", async (t) => {
  const { dir, call, names } = await setUp(t, { default: CHANGES, work: [] });
  await writeFile(join(dir, "accounts", "work.json"), "{");
  assert.ok((await names()).includes("gmail_send"));
  assert.match(text(await call("accounts")), /^default: reads .*\nwork: The sign-in file .* is damaged/);
});
