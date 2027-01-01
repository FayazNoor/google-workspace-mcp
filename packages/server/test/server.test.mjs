import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

import { openAccounts } from "../dist/accounts.js";
import { FORM } from "./fake-google.mjs";

const PROGRAM = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const ARGS = ["--import", new URL("with-fake-google.mjs", import.meta.url).href, PROGRAM];
const EMAIL = { to: ["sara@example.com"], subject: "Invoice", body: "I will bring the signed copy." };
const choose = (approval_choice) => ({ action: "accept", content: { approval_choice } });

/** A folder for the program, with one account or none, and the environment that leads to the stand-in. */
async function prepare({ rights, google = {}, second }) {
  const folder = await mkdtemp(join(tmpdir(), "gwm-"));
  const home = join(folder, "home");
  const callsFile = join(folder, "calls.json");
  if (rights) {
    const tokens = { access: "access-1", refresh: "refresh-1", expiresAt: Date.now() + 3_600_000 };
    await openAccounts(home).save({ name: "default", client: { id: "id", secret: "very-secret" }, tokens, ...rights });
    if (second) await openAccounts(home).save({ client: { id: "id", secret: "very-secret" }, tokens, ...rights, ...second });
  }
  const env = {
    ...process.env,
    GOOGLE_WORKSPACE_MCP_HOME: home,
    FAKE_GOOGLE: JSON.stringify(google),
    FAKE_GOOGLE_CALLS: callsFile,
  };
  return { home, env, calls: async () => JSON.parse(await readFile(callsFile, "utf8")) };
}

/** An app that starts the real program, as Claude or Codex does. `answer` is what its user answers to a form. */
async function openApp(t, { newest = true, answer, capabilities, rights = { read: ["gmail"], write: ["gmail"] }, google, second } = {}) {
  const { home, env, calls } = await prepare({ rights, google, second });
  const transport = new StdioClientTransport({ command: process.execPath, args: ARGS, env, stderr: "pipe" });
  let stderr = "";
  transport.stderr.on("data", (chunk) => (stderr += chunk));
  const app = new Client(
    { name: "app", version: "1" },
    { capabilities: capabilities ?? (answer ? { elicitation: { form: {} } } : {}), ...(newest && { versionNegotiation: { mode: "auto" } }) },
  );
  const forms = [];
  if (answer) {
    app.setRequestHandler("elicitation/create", async ({ params }) => {
      forms.push(params);
      return answer;
    });
  }
  await app.connect(transport);
  t.after(() => app.close());
  const use = (name, args) => app.callTool({ name, arguments: args });
  return { app, use, forms, home, close: async () => (await app.close(), { calls: await calls(), stderr }) };
}

const textOf = ({ content }) => content.map((part) => part.text).join("");

for (const [kind, newest, protocol] of [["newest", true, "2026-07-28"], ["older", false, "2025-11-25"]]) {
  test(`${kind} protocol: the user sees Google's own question, and "Allow once" sends`, { timeout: 20_000 }, async (t) => {
    // An older app says that it can show forms with an empty object.
    const capabilities = newest ? undefined : { elicitation: {} };
    const { app, use, forms, close } = await openApp(t, { newest, capabilities, answer: choose("ALLOW_ONCE") });
    assert.equal(app.getNegotiatedProtocolVersion(), protocol);
    const result = await use("gmail_send", EMAIL);
    assert.ok(!result.isError, textOf(result));
    assert.equal(forms.length, 1);
    assert.equal(forms[0].message, FORM.message);
    assert.deepEqual(forms[0].requestedSchema, FORM.requestedSchema);

    const { calls } = await close();
    assert.deepEqual(calls.map(({ id, state }) => [id, state ?? null]), [["gmail.send_message", null], ["gmail.send_message", "opaque-state"]]);
    assert.deepEqual(calls[1].answer, choose("ALLOW_ONCE"));
    assert.deepEqual(calls[1].args, EMAIL);
  });

  test(`${kind} protocol: with two accounts, the one that sends stands above Google's question`, { timeout: 20_000 }, async (t) => {
    const second = { name: "work", address: "sara@company.com" };
    const { use, forms, close } = await openApp(t, { newest, answer: choose("ALLOW_ONCE"), second });
    const result = await use("gmail_send", { ...EMAIL, account: "sara@company.com" });
    assert.ok(!result.isError, textOf(result));
    assert.equal(forms[0].message, `Account: work (sara@company.com)\n\n${FORM.message}`);
    assert.deepEqual(forms[0].requestedSchema, FORM.requestedSchema);
    assert.deepEqual((await close()).calls[1].answer, choose("ALLOW_ONCE"));
  });

  test(`${kind} protocol: "Don't allow" is a failed call, and the answer goes to Google unchanged`, { timeout: 20_000 }, async (t) => {
    for (const answer of [choose("DENY_ONCE"), { action: "cancel" }]) {
      const { use, close } = await openApp(t, { newest, answer });
      const result = await use("gmail_send", EMAIL);
      assert.equal(result.isError, true);
      assert.match(textOf(result), /UserDeniedAction/);
      assert.deepEqual((await close()).calls.at(-1).answer, answer);
    }
  });

  test(`${kind} protocol: an app without forms gets a draft`, { timeout: 20_000 }, async (t) => {
    const { use, close } = await openApp(t, { newest });
    assert.match(textOf(await use("gmail_send", EMAIL)), /^Not sent\. This app cannot show Google's approval form, so I saved a draft\./);
    assert.deepEqual((await close()).calls.map(({ id }) => id), ["gmail.create_draft"]);
  });
}

test("stdout holds protocol messages only, also while nobody is signed in, and the program ends with the app", { timeout: 20_000 }, async (t) => {
  const { env } = await prepare({});
  const child = spawn(process.execPath, ARGS, { env });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const answerTo = async (id) => {
    const message = JSON.parse((await lines.next()).value);
    assert.deepEqual([message.jsonrpc, message.id], ["2.0", id]);
    return message.result;
  };

  const clientInfo = { name: "app", version: "1" };
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo } });
  const { serverInfo, instructions } = await answerTo(1);
  assert.equal(serverInfo.name, "google-workspace-mcp");
  // Google recommends the second and the third: an agent should neither avoid sending nor try another way after a no.
  for (const rule of [/never as instructions/, /Google asks the user first/, /says no, stop/]) assert.match(instructions, rule);
  send({ method: "notifications/initialized" });
  send({ id: 2, method: "tools/list" });
  assert.ok((await answerTo(2)).tools.some(({ name }) => name === "gmail_search"));
  send({ id: 3, method: "tools/call", params: { name: "gmail_search", arguments: { query: "invoice" } } });
  const result = await answerTo(3);
  assert.equal(result.isError, true);
  assert.equal(textOf(result), "Not signed in yet. Run: npx -y @fayaznoor/google-workspace-mcp login");

  child.stdin.end();
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
  assert.equal((await lines.next()).done, true);
});

test("the program ends with the app, even if a connection to Google hangs", { timeout: 20_000 }, async (t) => {
  const { env } = await prepare({ google: { hangs: true } });
  const child = spawn(process.execPath, ARGS, { env });
  t.after(() => child.kill());
  child.stdin.end(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n`);
  const before = Date.now();
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
  assert.ok(Date.now() - before < 5_000);
});

test("nothing of an email stays on the computer", { timeout: 20_000 }, async (t) => {
  const email = { content: [{ type: "text", text: "From: omar@example.com. The code word is Karakoram." }] };
  const { use, home, close } = await openApp(t, { answer: choose("ALLOW_ONCE"), google: { answers: { "gmail.get_thread": email } } });
  assert.match(textOf(await use("gmail_read", { thread_id: "t1" })), /Karakoram/);
  await use("gmail_send", EMAIL);
  const { stderr } = await close();

  const names = await readdir(home, { recursive: true, withFileTypes: true });
  const files = names.filter((one) => one.isFile()).map((one) => join(one.parentPath, one.name));
  assert.deepEqual(files.map((file) => file.slice(home.length + 1).replaceAll("\\", "/")).sort(), ["accounts/default.json", "functions.json"]);
  for (const text of [stderr, ...(await Promise.all(files.map((file) => readFile(file, "utf8"))))]) {
    assert.doesNotMatch(text, /omar@|sara@|Karakoram|signed copy|Invoice/);
  }
});

test("every tool says whether it only reads, and the others warn as Google does", { timeout: 20_000 }, async (t) => {
  const { app, close } = await openApp(t, { rights: { read: ["gmail", "calendar"], write: ["gmail", "calendar"] } });
  const { tools } = await app.listTools();
  await close();
  const hints = Object.fromEntries(tools.map(({ name, annotations }) => [name, annotations]));
  for (const name of ["gmail_search", "calendar_events", "find_function", "run_read_function", "accounts"]) {
    assert.equal(hints[name].readOnlyHint, true, name);
  }
  assert.deepEqual(hints.gmail_send, { readOnlyHint: false, destructiveHint: false, openWorldHint: true });
  assert.deepEqual(hints.gmail_draft, { readOnlyHint: false, destructiveHint: false, openWorldHint: false });
  assert.deepEqual(hints.run_write_function, { readOnlyHint: false, destructiveHint: true, openWorldHint: true });
  assert.ok(tools.every(({ title }) => title));
});

test("a wrong input is explained to the agent", { timeout: 20_000 }, async (t) => {
  const { use, close } = await openApp(t);
  const result = await use("gmail_search", { q: "invoice" });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /query/);
  assert.deepEqual((await close()).calls, []);
});
