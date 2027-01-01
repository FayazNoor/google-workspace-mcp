import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { openAccounts, UserError } from "../dist/accounts.js";
import { openWorkspace } from "../dist/workspace.js";
import { fakeGoogle } from "./fake-google.mjs";

const SERVICES = ["gmail", "calendar", "drive", "docs", "sheets", "slides", "tasks", "people"];
const CHANGES = SERVICES.filter((service) => service !== "people");
const LOGIN = "npx -y @fayaznoor/google-workspace-mcp login";
const text = (outcome) => outcome.result.content.map((part) => part.text).join("");
const says = (message) => (error) => error instanceof UserError && error.message === message;

/** A workspace with these accounts: `{ default: ["gmail"] }` may change Gmail and read everything. */
async function setUp(t, accounts = { default: CHANGES }) {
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
  const workspace = await openWorkspace({ dir, http: google.fetch });
  t.after(() => workspace.close());
  const call = (name, args = {}, options = {}) => workspace.call(name, args, { forms: true, ...options });
  const names = async () => (await workspace.tools()).map((tool) => tool.name);
  return { google, store, workspace, call, names };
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

const TABLE = [
  ["gmail_search", { query: "is:unread" }, "gmail.search_threads", { query: "is:unread", pageSize: 10 }],
  ["gmail_read", { thread_id: "t1" }, "gmail.get_thread", { threadId: "t1", messageFormat: "PLAIN_TEXT" }],
  [
    "gmail_draft",
    { to: ["a@x.com"], subject: "Hi", body: "Text", cc: ["b@x.com"], reply_to: "m1" },
    "gmail.create_draft",
    { to: ["a@x.com"], subject: "Hi", body: "Text", cc: ["b@x.com"], replyToMessageId: "m1" },
  ],
  [
    "calendar_events",
    { from: "2027-01-04T00:00:00", to: "2027-01-05T00:00:00", text: "sync", limit: 5 },
    "calendar.list_events",
    { startTime: "2027-01-04T00:00:00", endTime: "2027-01-05T00:00:00", fullText: "sync", pageSize: 5, orderBy: "startTime" },
  ],
  [
    "calendar_find_time",
    { with: ["a@x.com"], from: "2027-01-04T09:00:00", to: "2027-01-04T17:00:00" },
    "calendar.suggest_time",
    { attendeeEmails: ["a@x.com"], startTime: "2027-01-04T09:00:00", endTime: "2027-01-04T17:00:00", durationMinutes: 30 },
  ],
  [
    "calendar_create",
    { title: "Sync", start: "2027-01-04T10:00:00", end: "2027-01-04T11:00:00", guests: ["a@x.com"], place: "Room 1", notes: "N" },
    "calendar.create_event",
    { summary: "Sync", startTime: "2027-01-04T10:00:00", endTime: "2027-01-04T11:00:00", attendeeEmails: ["a@x.com"], location: "Room 1", description: "N" },
  ],
  [
    "calendar_update",
    { event_id: "e1", title: "New", add_guests: ["a@x.com"], remove_guests: ["b@x.com"] },
    "calendar.update_event",
    { eventId: "e1", summary: "New", addedAttendeeEmails: ["a@x.com"], removedAttendeeEmails: ["b@x.com"] },
  ],
  ["drive_search", { words: "Sara's plan \\ 2027" }, "drive.search_files", { query: "fullText contains 'Sara\\'s plan \\\\ 2027'", pageSize: 10 }],
  ["drive_read", { file_id: "f1" }, "drive.read_file_content", { fileId: "f1" }],
  [
    "drive_create",
    { title: "Notes", text: "Hello", folder_id: "d1" },
    "drive.create_file",
    { title: "Notes", textContent: "Hello", contentMimeType: "text/plain", parentId: "d1" },
  ],
  ["sheets_read", { file_id: "s1", range: "A1:B2" }, "sheets.get_values", { spreadsheetId: "s1", range: "A1:B2" }],
  [
    "sheets_write",
    { file_id: "s1", range: "A1", rows: [["a", 1, true]] },
    "sheets.update_values",
    { spreadsheetId: "s1", range: "A1", values: [["a", 1, true]] },
  ],
  ["tasks_list", {}, "tasks.list_tasks", {}],
  ["tasks_list", { list_id: "l1" }, "tasks.list_tasks", { filter: { taskListId: "l1" } }],
  [
    "tasks_add",
    { title: "Call Sara", notes: "N", date: "2027-01-04", list_id: "l1" },
    "tasks.create_task",
    { title: "Call Sara", description: "N", scheduledDate: "2027-01-04", taskListId: "l1" },
  ],
  ["contacts_search", { query: "Sara", limit: 3 }, "people.search_contacts", { query: "Sara", maxResults: 3 }],
];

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
  const inputResponses = { approval: { action: "accept", content: { approval_choice: "ALLOW_ONCE" } } };
  const sent = await call("gmail_send", email, { answer: { inputResponses, requestState: form.requestState } });
  assert.equal(text(sent), '{"did":"gmail.send_message"}');
  assert.deepEqual(google.calls[1].args, email);
});

test("an app without forms gets a draft instead of a sent email", async (t) => {
  const { google, call } = await setUp(t);
  const email = { to: ["sara@example.com"], subject: "Hi", body: "Text" };
  const answer = text(await call("gmail_send", email, { forms: false }));
  assert.equal(answer, 'Not sent. This app cannot show Google\'s approval form, so I saved a draft.\n{"did":"gmail.create_draft"}');
  assert.deepEqual(google.calls.map((one) => [one.id, one.path]), [["gmail.create_draft", "/mcp/v1self"]]);

  google.calls = [];
  const byId = await call("run_write_function", { function: "gmail.send_message", arguments: email }, { forms: false });
  assert.match(text(byId), /^Not sent\./);
  const existing = await call("run_write_function", { function: "gmail.send_message", arguments: { draftId: "d1" } }, { forms: false });
  assert.equal(text(existing), "Not sent. This app cannot show Google's approval form. The draft is in Gmail, please send it there.");
  const reply = await call("run_write_function", { function: "gmail.reply", arguments: {} }, { forms: false });
  assert.equal(reply.result.isError, true);
  assert.match(text(reply), /gmail_draft/);
  assert.deepEqual(google.calls.map((one) => one.id), ["gmail.create_draft"]);
});

test("find_function names everything, and explains one function by its ID", async (t) => {
  const { workspace, call } = await setUp(t);
  const { description } = (await workspace.tools()).find((tool) => tool.name === "find_function");
  assert.match(description, /gmail: .*search_threads/);
  assert.match(description, /gmail: .*trash_thread/);
  const one = text(await call("find_function", { words: "gmail.trash_thread" }));
  assert.match(one, /^gmail\.trash_thread \(changes something\)\nDoes trash_thread\.\nInput: \{/);
  const several = text(await call("find_function", { words: "label" })).split("\n");
  assert.ok(several.length <= 6 && several.some((line) => line.startsWith("gmail.label_thread (changes something): ")));
  assert.match(text(await call("find_function", { words: "xyzzy" })), /^Nothing fits/);
});

test("any other function can be run by its ID", async (t) => {
  const { google, call } = await setUp(t);
  await call("run_read_function", { function: "gmail.list_labels", arguments: { pageSize: 5 } });
  await call("run_write_function", { function: "gmail.trash_thread", arguments: { threadId: "t1" } });
  assert.deepEqual(google.calls.map((one) => [one.id, one.args]), [
    ["gmail.list_labels", { pageSize: 5 }],
    ["gmail.trash_thread", { threadId: "t1" }],
  ]);
});

test("the tool for reading never changes anything", async (t) => {
  const { google, call } = await setUp(t);
  await assert.rejects(
    call("run_read_function", { function: "gmail.trash_thread", arguments: {} }),
    says("gmail.trash_thread changes something. Use run_write_function."),
  );
  assert.equal(google.calls.length, 0);
});

test("an unknown function gets suggestions", async (t) => {
  const { call } = await setUp(t);
  await assert.rejects(call("run_read_function", { function: "gmail.label", arguments: {} }), (error) => {
    return error instanceof UserError && /^There is no function gmail\.label\. Close: .*gmail\.label_thread/.test(error.message);
  });
});

test("a change that is not allowed never reaches Google and says how to allow it", async (t) => {
  const { google, call } = await setUp(t, { default: [], work: ["calendar"] });
  await assert.rejects(call("gmail_send", { to: ["a@x.com"], account: "default" }), says(`Changes in gmail are off for "default". Run: ${LOGIN} --write gmail`));
  await assert.rejects(
    call("run_write_function", { function: "gmail.trash_thread", arguments: {}, account: "work" }),
    says(`Changes in gmail are off for "work". Run: ${LOGIN} --write gmail --account work`),
  );
  assert.equal(google.calls.length, 0);
});

test("a service that the account does not have says how to add it", async (t) => {
  const { call } = await setUp(t);
  await assert.rejects(
    call("run_read_function", { function: "chat.list_messages", arguments: {} }),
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
