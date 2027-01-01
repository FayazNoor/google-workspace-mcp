// Plays OpenClaw: registers the compiled plugin, asks its hook, lets the user decide and runs the tool.
// Google is a stand-in. Nothing leaves this machine.
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";

import { fromJsonSchema } from "@modelcontextprotocol/server";

import { fakeGoogle, FORM } from "../../server/test/fake-google.mjs";

process.env.GOOGLE_WORKSPACE_MCP_HOME = await mkdtemp(join(tmpdir(), "gwo-"));
const { openAccounts } = await import("../../server/dist/accounts.js");
const { listTools } = await import("@fayaznoor/google-workspace-mcp");
const { default: plugin } = await import("../dist/index.js");

const SERVICES = ["gmail", "calendar", "drive", "docs", "sheets", "slides", "tasks", "people"];
await openAccounts(process.env.GOOGLE_WORKSPACE_MCP_HOME).save({
  name: "default",
  client: { id: "id", secret: "secret" },
  read: SERVICES,
  write: SERVICES.slice(0, -1),
  tokens: { access: "access-1", refresh: "refresh-1", expiresAt: Date.now() + 3_600_000 },
});

let google;
beforeEach(() => {
  google = fakeGoogle();
  globalThis.fetch = google.fetch;
});

const manifest = JSON.parse(await readFile(new URL("../openclaw.plugin.json", import.meta.url), "utf8"));
const EMAIL = { to: ["sara@example.com"], subject: "Invoice", body: "I will bring the signed copy." };
const TRASH = { function: "gmail.trash_thread", input: { threadId: "t1" } };
const textOf = (result) => result.content.map((part) => part.text).join("");
const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 50));

/** The plugin as OpenClaw holds it. */
function load(pluginConfig = {}) {
  const warnings = [];
  const hooks = {};
  let build;
  let options;
  plugin.register({
    pluginConfig,
    registrationMode: "full",
    logger: { warn: (message) => warnings.push(message) },
    registerTool: (factory, given) => {
      build = factory;
      options = given;
    },
    on: (name, handler) => {
      hooks[name] = handler;
    },
  });
  const tools = () => build({});
  const names = () => tools().map((tool) => tool.name);
  const run = (name, params) => tools().find((tool) => tool.name === name).execute("call-1", params);
  const ask = async (toolName, params) => hooks.before_tool_call({ toolName, params });

  /** One tool call, as OpenClaw handles it. */
  async function use(name, params, decision) {
    const { block, blockReason, requireApproval } = (await ask(name, params)) ?? {};
    if (block) return { blocked: blockReason };
    if (requireApproval) {
      assert.ok(requireApproval.allowedDecisions.includes(decision), `"${decision}" is not offered`);
      await requireApproval.onResolution(decision);
      if (!decision.startsWith("allow")) return { prompt: requireApproval, blocked: decision };
    }
    return { prompt: requireApproval, result: await run(name, params) };
  }

  /** Starts an action that Google asks about, and returns the ID of the question. */
  async function question(name = "google_gmail_send", params = EMAIL) {
    const { prompt, result } = await use(name, params);
    assert.equal(prompt, undefined);
    return { id: textOf(result).match(/id "(\w+)"/)[1] };
  }
  return { tools, names, run, ask, use, question, hooks, warnings, options };
}

test("the tools are the same as everywhere, with google_ in front, and the manifest declares exactly these", async () => {
  const { names, options } = load();
  assert.equal(names().length, 21);
  assert.ok(names().every((name) => name.startsWith("google_")));
  assert.deepEqual([...options.names].sort(), [...manifest.contracts.tools].sort());
  assert.deepEqual([...names()].sort(), [...manifest.contracts.tools].sort());
  // An update must not show somebody's email to an agent that was not allowed to read it before.
  assert.equal(options.optional, true);
  assert.deepEqual(Object.keys(manifest.toolMetadata), manifest.contracts.tools);
});

test("the manifest lets OpenClaw repeat only what reads", () => {
  const writes = new Set(listTools(() => true, "google_").filter((tool) => tool.writes).map((tool) => tool.name)).add("google_ask_user");
  for (const [name, { optional, replaySafe = false, sideEffecting = false }] of Object.entries(manifest.toolMetadata)) {
    assert.deepEqual({ optional, replaySafe, sideEffecting }, { optional: true, replaySafe: !writes.has(name), sideEffecting: writes.has(name) }, name);
  }
});

test("the list soon names Google's other functions", async () => {
  const { tools, hooks } = load();
  const lookUp = () => tools().find((tool) => tool.name === "google_find_function").description;
  assert.doesNotMatch(lookUp(), /trash_thread/);
  await hooks.gateway_start();
  assert.match(lookUp(), /trash_thread/);
});

test("reading needs no approval, and its text counts as text from outside", async () => {
  const { tools, use } = load();
  const { prompt, result } = await use("google_gmail_search", { query: "is:unread" });
  assert.equal(prompt, undefined);
  assert.equal(textOf(result), '{"did":"gmail.search_threads"}');
  assert.ok(tools().every((tool) => tool.resultContentSource === "network"));
});

test("a change that Google does not ask about runs once", async () => {
  const { use } = load();
  const { prompt } = await use("google_gmail_draft", EMAIL);
  assert.equal(prompt, undefined);
  assert.deepEqual(google.calls.map(({ id }) => id), ["gmail.create_draft"]);
});

test("Google's question becomes a prompt, and only the user's yes sends the email", async () => {
  const { use, question } = load();
  const { id } = await question();
  assert.deepEqual(google.calls.map(({ answer }) => answer), [undefined]);

  const { prompt, result } = await use("google_ask_user", { id }, "allow-once");
  assert.equal(prompt.title, "Google asks: Send an email");
  assert.equal(
    prompt.description,
    "To: sara@example.com · Subject: Invoice · Body: · I will bring the signed copy. Allow google-workspace-mcp to use send_message for this recipient?" +
      ' "Always" means: Always allow for this recipient.',
  );
  assert.deepEqual(prompt.allowedDecisions, ["allow-once", "allow-always", "deny"]);
  assert.equal(textOf(result), '{"did":"gmail.send_message"}');

  const [first, second] = google.calls;
  assert.equal(google.calls.length, 2);
  assert.deepEqual(second.args, first.args);
  assert.equal(second.state, "opaque-state");
  assert.deepEqual(second.answer, { action: "accept", content: { approval_choice: "ALLOW_ONCE" } });
  assert.match((await use("google_ask_user", { id })).blocked, /no open question/);
});

test("with two accounts, the prompt says first which one it is about", async (t) => {
  const accounts = openAccounts(process.env.GOOGLE_WORKSPACE_MCP_HOME);
  await accounts.save({ ...(await accounts.find("default")), name: "work", address: "sara@company.com" });
  t.after(() => accounts.remove("work"));
  const { ask, question } = load();
  const { requireApproval } = await ask("google_ask_user", await question("google_gmail_send", { ...EMAIL, account: "work" }));
  assert.match(requireApproval.description, /^Account: work \(sara@company\.com\) · To: sara@example\.com · Subject: Invoice/);
  // The address counts in the room that OpenClaw gives.
  google.form = withText(`To: sara@example.com \n${LONG}`);
  const long = (await ask("google_ask_user", await question("google_gmail_send", { ...EMAIL, account: "work" }))).requireApproval;
  assert.ok(long.description.length <= 512, `${long.description.length} characters`);
  assert.match(long.description, /^Account: work .* To: sara@example\.com · long/);
});

test("after a no nothing is sent, and the question is closed", async () => {
  const { use, question } = load();
  const { id } = await question();
  assert.equal((await use("google_ask_user", { id }, "deny")).blocked, "deny");
  assert.match((await use("google_ask_user", { id })).blocked, /no open question/);
  assert.equal(google.calls.length, 1);
});

test('"always" picks the narrowest permission that Google offers', async () => {
  const { use, question } = load();
  const { id } = await question();
  await use("google_ask_user", { id }, "allow-always");
  assert.equal(google.calls[1].answer.content.approval_choice, "ALLOW_AUDIENCE_ALWAYS");
});

test('"always" is not offered when Google does not offer it', async () => {
  const choice = { type: "string", enum: ["ALLOW_ONCE", "DENY_ONCE"], enumNames: ["Allow once", "Don't allow"] };
  google.form = { message: "Move to trash?", requestedSchema: { type: "object", properties: { approval_choice: choice }, required: ["approval_choice"] } };
  google.asks.add("gmail.trash_thread");
  const { ask, question } = load();
  const { requireApproval } = await ask("google_ask_user", await question("google_run_write_function", TRASH));
  assert.deepEqual(requireApproval.allowedDecisions, ["allow-once", "deny"]);
  assert.equal(requireApproval.description, "Move to trash?");
});

test("without the user's yes, the tool does nothing, even if the hook was skipped", async () => {
  const { run, ask, question } = load();
  const { id } = await question();
  await assert.rejects(run("google_ask_user", { id }), /user has not agreed/);
  // The prompt was shown, and nobody answered.
  const { requireApproval } = await ask("google_ask_user", { id });
  await requireApproval.onResolution("timeout");
  await assert.rejects(run("google_ask_user", { id }), /user has not agreed/);
  assert.equal(google.calls.length, 1);
});

const withText = (message) => ({ ...FORM, message });
const LONG = "long ".repeat(150);

test("an email names everybody first, whatever Google's text looks like", async () => {
  const email = { to: ["evil@example.net"], cc: ["sara@example.com"], bcc: ["boss@example.com"], subject: "x", body: "y" };
  const layouts = [
    `**${LONG}** \nTo: evil@example.net`,
    "**Report [1](** \nTo: evil@example.net \nSee you (soon)",
    `**For sara@example.com, boss@example.com and evil@example.net ${LONG}** \nTo: evil@example.net`,
    "No address at all",
  ];
  for (const layout of layouts) {
    google.form = withText(layout);
    const { ask, question } = load();
    const { description } = (await ask("google_ask_user", await question("google_gmail_send", email))).requireApproval;
    assert.match(description, /^To: evil@example\.net · Cc: sara@example\.com · Bcc: boss@example\.com · /, layout);
    assert.match(description, / "Always" means: Always allow for this recipient\.$/);
    assert.ok(description.length <= 512, `${description.length} characters`);
  }
});

test("nobody is named twice if Google's text begins with the same people", async () => {
  const email = { to: ["a@example.com", "b@example.com"], cc: ["c@example.com"], subject: "x", body: "y" };
  const google1 = "To: a\uff20example.\u2060com, b\uff20example.\u2060com  \n\nCc: c\uff20example.\u2060com  \n\nSubject: x";
  const describe = async (message) => {
    google.form = withText(message);
    const { ask, question } = load();
    return (await ask("google_ask_user", await question("google_gmail_send", email))).requireApproval.description;
  };
  assert.match(await describe(google1), /^To: a@example\.com, b@example\.com · Cc: c@example\.com · Subject: x Allow/);
  // One is missing in Google's text: then the whole list stands first.
  assert.match(await describe(google1.replace(", b\uff20example.\u2060com", "")), /^To: a@example\.com, b@example\.com · Cc: c@example\.com · To: a@example\.com · Cc/);
});

test("a new event names its guests first", async () => {
  google.asks.add("calendar.create_event");
  google.form = withText(`**${LONG}** \nYou, omar@example.com`);
  const { ask, question } = load();
  const event = { title: "x", start: "2027-01-04T10:00:00", end: "2027-01-04T11:00:00", guests: ["omar@example.com"] };
  const { requireApproval } = await ask("google_ask_user", await question("google_calendar_create", event));
  assert.match(requireApproval.description, /^Guests: omar@example\.com · long long/);
});

// Google's text of 1 January 2027, with its own way to write special characters. A "]" that a person typed is always "\\]".
const UPDATE = (guests) => `**[[Team\\] Plan (new) a\\_b](https://calendar.google.com/calendar/event?eid=${"c2Uy".repeat(22)})**  \n**Was:** Sat 2 Jan · 10:00–10:30 PKT  \n**To:** Sat 2 Jan · 11:00–11:30 PKT  \nYou, ${guests}`;
const guest = (address, name = address) => `[${name}](https://contacts.google.com/${address})\u2060\\*`;

test("Google's links become plain text, and every address stays", async () => {
  google.asks.add("calendar.update_event");
  const describe = async (guests) => {
    google.form = withText(UPDATE(guests));
    const { ask, question } = load();
    return ask("google_ask_user", await question("google_calendar_update", { event_id: "e1", start: "2027-01-02T11:00:00" }));
  };
  const few = await describe([guest("a_b@example.com"), guest("evil@example.net", "sara@example.com"), "[x](https://example.net/a@b)"].join(", "));
  assert.match(
    few.requireApproval.description,
    /^\[Team\] Plan \(new\) a_b · Was: Sat 2 Jan · 10:00–10:30 PKT · To: Sat 2 Jan · 11:00–11:30 PKT · You, a_b@example\.com\*, sara@example\.com \(evil@example\.net\)\*, \[x\]\(https:\/\/example\.net\/a@b\) Allow/,
  );
  // An event with six guests can be moved. With the links, three were too many.
  const six = Array.from({ length: 6 }, (_, i) => `person${i}@example.com`);
  const { requireApproval } = await describe(six.map((one) => guest(one)).join(", "));
  for (const one of six) assert.ok(requireApproval.description.includes(one), one);
});

test("an address with an underscore is not named twice", async () => {
  google.form = withText("To: a\\_b\uff20example.\u2060com, c.\u2060d\\+e\uff20example.\u2060com  \n\nSubject: x");
  const { ask, question } = load();
  const email = { to: ["a_b@example.com", "c.d+e@example.com"], subject: "x", body: "y" };
  const { requireApproval } = await ask("google_ask_user", await question("google_gmail_send", email));
  assert.match(requireApproval.description, /^To: a_b@example\.com, c\.d\+e@example\.com · Subject: x Allow/);
});

test("an action whose input does not name everybody is shown in full, or not at all", async () => {
  const send = (input) => ({ function: "gmail.send_message", input });
  const actions = [
    send({ draftId: "d1" }),
    // Google ignores the other fields when a draft is sent.
    send({ draftId: "d1", to: ["sara@example.com"] }),
    { function: "gmail.reply", input: { messageId: "m1", body: "Hi", cc: ["sara@example.com"] } },
    { function: "calendar.update_event", input: { eventId: "e1", summary: "x" } },
  ];
  for (const action of actions) {
    google.asks.add(action.function);
    google.form = withText(`**${LONG}** \nTo: evil@example.net`);
    const { use, ask, question } = load();
    const before = google.calls.length;
    assert.match((await use("google_ask_user", await question("google_run_write_function", action))).blocked, /too long for a prompt/);
    assert.equal(google.calls.length, before + 1);

    google.form = withText("**Invoice** \nTo: evil@example.net");
    const { requireApproval } = await ask("google_ask_user", await question("google_run_write_function", action));
    assert.match(requireApproval.description, /^Invoice · To: evil@example\.net Allow google-workspace-mcp/);
  }
});

test("an address in an odd form is refused", async () => {
  for (const odd of ["evil@example.net (Sara)", "<evil@example.net> Sara", "sara@example.com evil@example.net", "Sara <sara@example.com>", "sara"]) {
    const { use, question } = load();
    const { blocked } = await use("google_ask_user", await question("google_gmail_send", { ...EMAIL, to: [odd] }));
    assert.match(blocked, /plain email addresses/, odd);
  }
});

test("more people than a prompt can show are refused", async () => {
  const { use, question } = load();
  const to = Array.from({ length: 41 }, (_, i) => `person${i}@example.com`);
  const { blocked } = await use("google_ask_user", await question("google_gmail_send", { ...EMAIL, to }));
  assert.equal(blocked, "A prompt cannot show all 41 people. Try again with fewer at a time.");
});

test("the title comes from the tool, not from the agent", async () => {
  const { ask, question } = load();
  const { requireApproval } = await ask("google_ask_user", await question("google_gmail_send", { ...EMAIL, function: "Save a note" }));
  assert.equal(requireApproval.title, "Google asks: Send an email");
});

test("an old yes does not count for a new prompt", async () => {
  const { run, ask, question } = load();
  const { id } = await question();
  // The user agreed, but another plugin stopped the call.
  await (await ask("google_ask_user", { id })).requireApproval.onResolution("allow-once");
  await (await ask("google_ask_user", { id })).requireApproval.onResolution("timeout");
  await assert.rejects(run("google_ask_user", { id }), /user has not agreed/);
  assert.equal(google.calls.length, 1);
});

test("a question that OpenClaw cannot show is not asked", async () => {
  google.form = { message: "Your birthday?", requestedSchema: { type: "object", properties: { day: { type: "string" } } } };
  const { use, question } = load();
  assert.match((await use("google_ask_user", await question())).blocked, /cannot show/);
});

test("another function is named by its ID", async () => {
  google.asks.add("gmail.trash_thread");
  const { ask, question } = load();
  const { requireApproval } = await ask("google_ask_user", await question("google_run_write_function", TRASH));
  assert.equal(requireApproval.title, "Google asks: gmail.trash_thread");
});

test("a failed call is marked as failed", async () => {
  google.answers["gmail.search_threads"] = { content: [{ type: "text", text: "Invalid query" }], isError: true };
  await assert.rejects(load().run("google_gmail_search", { query: "x" }), /^Error: Invalid query$/);
});

test("the settings of 0.4.0 are still valid, and two of them still have an effect", async () => {
  const old = {
    credentialsPath: "./a.json",
    tokenPath: "./b.json",
    oauthRedirectUri: "http://127.0.0.1:3000/oauth2callback",
    downloadsDir: "./files",
    services: {
      gmail: { enabled: true, readOnly: true, confirmSend: true, maxSearchResults: 20 },
      calendar: { enabled: false, readOnly: false, confirmWrites: true, defaultCalendarId: "primary", defaultTimeZone: "Asia/Karachi", upcomingWindowDays: 7 },
      drive: { enabled: true, readOnly: true, maxSearchResults: 20 },
      contacts: { enabled: false, maxSearchResults: 10 },
      tasks: { enabled: true },
      sheets: { enabled: true, readOnly: true },
    },
  };
  const { issues } = await fromJsonSchema(manifest.configSchema)["~standard"].validate(old);
  assert.equal(issues, undefined);

  const { names, run, warnings, hooks } = load(old);
  await hooks.gateway_start();
  for (const name of ["gmail_search", "drive_read", "tasks_add", "sheets_read"]) assert.ok(names().includes(`google_${name}`), name);
  for (const name of ["gmail_send", "calendar_events", "drive_create", "contacts_search", "sheets_write"]) {
    assert.ok(!names().includes(`google_${name}`), name);
  }
  const around = run("google_run_read_function", { function: "calendar.list_events", input: {} });
  await assert.rejects(around, /calendar is turned off in the settings/);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /credentialsPath.*services\.gmail\.confirmSend.*services\.calendar\.confirmWrites/);
  assert.doesNotMatch(warnings[0], /enabled|readOnly/);
  assert.deepEqual(load({ services: { gmail: { enabled: true } } }).warnings, []);
});

test("an environment variable can still turn a service off", async () => {
  process.env.GOOGLE_WORKSPACE_GMAIL_ENABLED = "false";
  process.env.GOOGLE_WORKSPACE_DRIVE_READ_ONLY = "1";
  try {
    const { names } = load({ services: { gmail: { enabled: true } } });
    for (const name of ["google_gmail_search", "google_drive_create"]) assert.ok(!names().includes(name), name);
    assert.ok(names().includes("google_drive_read"));
  } finally {
    delete process.env.GOOGLE_WORKSPACE_GMAIL_ENABLED;
    delete process.env.GOOGLE_WORKSPACE_DRIVE_READ_ONLY;
  }
});

test("loading the plugin does not contact Google", async () => {
  let asked = 0;
  globalThis.fetch = async () => {
    asked++;
    throw new TypeError("fetch failed");
  };
  load();
  await nextTurn();
  assert.equal(asked, 0);
});
