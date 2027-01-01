import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { openAccounts, UserError } from "../dist/accounts.js";
import { openGoogle } from "../dist/google.js";
import { fakeGoogle, FORM, FUNCTIONS } from "./fake-google.mjs";

const SEND = { service: "gmail", name: "send_message" };
const SEARCH = { service: "gmail", name: "search_threads" };
const ALLOW = { inputResponses: { approval_choice: { action: "accept", content: { approval_choice: "ALLOW_ONCE" } } } };
const text = (outcome) => outcome.result.content.map((part) => part.text).join("");

async function setUp(t, names = ["default"]) {
  const google = fakeGoogle();
  const accounts = openAccounts(await mkdtemp(join(tmpdir(), "gwm-")), google.fetch);
  for (const name of names) {
    await accounts.save({
      name,
      client: { id: "id", secret: "secret" },
      read: ["gmail"],
      write: ["gmail"],
      tokens: { access: `saved-${name}`, refresh: "refresh-0", expiresAt: Date.now() + 3_600_000 },
    });
  }
  const connection = openGoogle(accounts, google.fetch);
  t.after(() => connection.close());
  const call = (fn, args = {}, options = {}) => connection.call(fn, args, { account: "default", forms: true, ...options });
  return { google, connection, call };
}

test("a call reaches Google with its arguments, and the answer comes back", async (t) => {
  const { google, call } = await setUp(t);
  assert.equal(text(await call(SEARCH, { query: "from:sara" })), '{"did":"gmail.search_threads"}');
  const [{ id, args, path, token }] = google.calls;
  assert.deepEqual({ id, args, path, token }, {
    id: "gmail.search_threads",
    args: { query: "from:sara" },
    path: "/mcp/v1",
    token: "saved-default",
  });
});

test("Google's form comes back unchanged", async (t) => {
  const { call } = await setUp(t);
  const outcome = await call(SEND, { to: ["sara@example.com"] });
  assert.equal(outcome.kind, "form");
  assert.equal(outcome.form.requestState, "opaque-state");
  assert.deepEqual(Object.keys(outcome.form.inputRequests), ["approval_choice"]);
  const { method, params } = outcome.form.inputRequests.approval_choice;
  assert.equal(method, "elicitation/create");
  assert.equal(params.message, FORM.message);
  assert.deepEqual(params.requestedSchema, FORM.requestedSchema);
});

test("Google's question comes in the user's language", async (t) => {
  const { google, call } = await setUp(t);
  await call({ service: "gmail", name: "send_message" }, {});
  assert.equal(google.calls[0].language, Intl.DateTimeFormat().resolvedOptions().locale);
});

test("the user's answer goes back with Google's own state", async (t) => {
  const { google, call } = await setUp(t);
  const { form } = await call(SEND, { to: ["sara@example.com"] });
  const outcome = await call(SEND, { to: ["sara@example.com"] }, { answer: { ...ALLOW, requestState: form.requestState } });
  assert.equal(text(outcome), '{"did":"gmail.send_message"}');
  assert.equal(google.calls.length, 2);
  assert.equal(google.calls[1].state, "opaque-state");
  assert.equal(google.calls[1].answer.content.approval_choice, "ALLOW_ONCE");
});

test("apps without forms use Google's limited address", async (t) => {
  const { google, call } = await setUp(t);
  await call(SEARCH, {}, { forms: false });
  assert.equal(google.calls[0].path, "/mcp/v1self");
});

test("without forms, something that needs approval is an understandable error", async (t) => {
  const { google, call } = await setUp(t);
  google.asks.add("gmail.search_threads");
  const { result } = await call(SEARCH, {}, { forms: false });
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "This needs your approval, and this app cannot show Google's approval form.");
});

test("a refused sign-in is renewed once and the call repeated", async (t) => {
  const { google, call } = await setUp(t);
  google.refusedTokens.add("saved-default");
  assert.equal(text(await call(SEARCH)), '{"did":"gmail.search_threads"}');
  assert.equal(google.calls[0].token, "access-1");
  assert.equal(google.requests.length, 1);
});

test("a sign-in that has ended says how to sign in again", async (t) => {
  const { google, call } = await setUp(t);
  const message = 'The sign-in for "default" has ended. Run: npx -y @fayaznoor/google-workspace-mcp login';
  const ended = (error) => error instanceof UserError && error.message === message;
  google.refusedTokens.add("saved-default").add("access-1");
  await assert.rejects(call(SEARCH), ended);
  google.tokenAnswer = { status: 400, body: { error: "invalid_grant" } };
  await assert.rejects(call(SEARCH), ended);
});

test("each account uses its own sign-in", async (t) => {
  const { google, call } = await setUp(t, ["default", "work"]);
  await Promise.all([call(SEARCH), call(SEARCH, {}, { account: "work" })]);
  assert.deepEqual(google.calls.map((one) => one.token).sort(), ["saved-default", "saved-work"]);
});

test("a very long answer is cut, and says so", async (t) => {
  const { google, call } = await setUp(t);
  google.answers["gmail.search_threads"] = { content: [{ type: "text", text: "x".repeat(2_000_000) }] };
  const answer = text(await call(SEARCH));
  assert.ok(answer.length < 80_200, `${answer.length} characters`);
  assert.ok(answer.endsWith("x\n[Cut after 80,000 characters. Ask for a smaller part.]"));
});

test("the line breaks and indents of Google's answers are left out, and nothing else changes", async (t) => {
  const { google, call } = await setUp(t);
  const data = { subject: 'Say "hi"  to\n  Sara', size: 1, rows: [["a  b", 2.5, null, true]], path: "C:\\new folder\\" };
  const answerWith = (text) => (google.answers["gmail.search_threads"] = { content: [{ type: "text", text }] });
  answerWith(JSON.stringify(data, null, 2));
  assert.equal(text(await call(SEARCH)), JSON.stringify(data));
  // Long numbers would change if the program read them.
  answerWith('{\n  "id": 12345678901234567890\n}\n');
  assert.equal(text(await call(SEARCH)), '{"id":12345678901234567890}');
  // Too much for the search. Then the answer stays as it is, and is only cut.
  answerWith(JSON.stringify({ body: "\n".repeat(5_000_000) }, null, 2));
  assert.match(text(await call(SEARCH)), /^\{\n  "body": ".*\[Cut after 80,000 characters/s);
  // Text that is not data stays as it is.
  for (const other of ["Two  lines\n  of text", '{ "broken": ', "  12  apples"]) {
    answerWith(other);
    assert.equal(text(await call(SEARCH)), other);
  }
});

test("the same data is not handed on twice", async (t) => {
  const { google, call } = await setUp(t);
  google.answers["gmail.search_threads"] = { content: [{ type: "text", text: '{ "a": 1 }' }], structuredContent: { a: 1 } };
  assert.deepEqual((await call(SEARCH)).result, { content: [{ type: "text", text: '{"a":1}' }] });
  // Not the same: then both count.
  google.answers["gmail.search_threads"] = { content: [{ type: "text", text: "1 email" }], structuredContent: { a: 1 } };
  assert.deepEqual((await call(SEARCH)).result.content.map((part) => part.text), ["1 email", '{"a":1}']);
  google.answers["gmail.search_threads"] = { content: [], structuredContent: { a: 1 } };
  assert.equal(text(await call(SEARCH)), '{"a":1}');
});

test("an error of Google stays an error", async (t) => {
  const { google, call } = await setUp(t);
  google.answers["gmail.search_threads"] = { content: [{ type: "text", text: "Bad query." }], isError: true };
  assert.deepEqual((await call(SEARCH)).result, { content: [{ type: "text", text: "Bad query." }], isError: true });
});

test("the list of functions needs no sign-in", async (t) => {
  const { connection, google } = await setUp(t, []);
  const tools = await connection.list("gmail");
  assert.deepEqual(tools.map((tool) => tool.name), Object.keys(FUNCTIONS.gmail));
  assert.equal(tools.find((tool) => tool.name === "search_threads").annotations.readOnlyHint, true);
  assert.equal(google.requests.length, 0);
});
