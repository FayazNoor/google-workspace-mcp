import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { openAccounts, UserError } from "../dist/accounts.js";
import { login, readKey } from "../dist/login.js";
import { scopesFor } from "../dist/services.js";
import { fakeGoogle } from "./fake-google.mjs";

const says = (message) => (error) => error instanceof UserError && error.message === message;
const noQuestion = () => assert.fail("the program should not ask");

/** Signs in with a stand-in for the user's browser, which gets the address of Google's page. */
async function signIn(browser, options = {}) {
  const google = fakeGoogle();
  const accounts = openAccounts(await mkdtemp(join(tmpdir(), "gwm-")), google.fetch);
  const seen = {};
  const result = login({
    account: "work",
    client: { id: "client-id", secret: "client-secret" },
    read: ["gmail", "calendar"],
    write: ["gmail"],
    accounts,
    http: google.fetch,
    ask: noQuestion,
    openBrowser: async (address) => {
      seen.page = new URL(address);
      seen.query = Object.fromEntries(seen.page.searchParams);
      // The browser comes back while the program is already waiting.
      queueMicrotask(async () => (seen.answer = await browser?.(seen.query)));
      return true;
    },
    ...options,
  });
  return { google, accounts, seen, result };
}
const comeBack = (query, answer) => fetch(`${query.redirect_uri}/?${new URLSearchParams(answer)}`);
const allow = (query) => comeBack(query, { code: "the-code", state: query.state });

test("Google's page gets the permissions, and asks for a lasting sign-in", async () => {
  const { seen, result } = await signIn(allow);
  await result;
  assert.equal(seen.page.origin + seen.page.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  const { state, code_challenge, redirect_uri, ...rest } = seen.query;
  assert.deepEqual(rest, {
    client_id: "client-id",
    response_type: "code",
    scope: ["openid", "https://www.googleapis.com/auth/userinfo.email", ...scopesFor(["gmail", "calendar"], ["gmail"])].join(" "),
    access_type: "offline",
    prompt: "consent",
    code_challenge_method: "S256",
  });
  assert.match(redirect_uri, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(state.length >= 32 && code_challenge.length === 43);
});

test("for a second account Google asks which one, because the browser would take the first", async () => {
  const { accounts, result } = await signIn(allow);
  await result;
  const again = await signIn(allow, { accounts });
  await again.result;
  assert.equal(again.seen.query.prompt, "consent");
  const other = await signIn(allow, { accounts, account: "club" });
  await other.result;
  assert.equal(other.seen.query.prompt, "select_account consent");
});

test("after the user allows it, the account is saved and the browser says so", async () => {
  const { google, accounts, seen, result } = await signIn(allow);
  const account = await result;
  assert.deepEqual(await accounts.list(), [account]);
  assert.deepEqual({ ...account, tokens: { ...account.tokens, expiresAt: 0 } }, {
    name: "work",
    client: { id: "client-id", secret: "client-secret" },
    read: ["gmail", "calendar"],
    write: ["gmail"],
    tokens: { access: "access-1", refresh: "refresh-1", expiresAt: 0 },
  });
  const { code, code_verifier, redirect_uri } = google.requests[0].form;
  assert.deepEqual([code, redirect_uri], ["the-code", seen.query.redirect_uri]);
  assert.equal(createHash("sha256").update(code_verifier).digest("base64url"), seen.query.code_challenge);
  await new Promise((done) => setTimeout(done, 20));
  assert.match(await seen.answer.text(), /You are signed in\. You can close this tab\./);
});

test("the sign-in keeps the address, if Google names it", async () => {
  const tokenWith = (who) => ["header", Buffer.from(JSON.stringify(who)).toString("base64url"), "signature"].join(".");
  for (const [id_token, address] of [[tokenWith({ email: "sara@example.com" }), "sara@example.com"], [tokenWith({}), undefined], ["?", undefined]]) {
    const google = fakeGoogle();
    google.tokenAnswer = { status: 200, body: { access_token: "a", refresh_token: "r", expires_in: 3599, id_token } };
    const { accounts, result } = await signIn(allow, { http: google.fetch });
    assert.equal((await result).address, address);
    assert.equal((await accounts.find("work")).address, address);
  }
});

test("a call with a foreign state is refused, and the sign-in goes on", async () => {
  let foreign;
  const { accounts, result } = await signIn(async (query) => {
    foreign = await comeBack(query, { code: "evil", state: "foreign" });
    assert.deepEqual(await accounts.list(), []);
    return allow(query);
  });
  await result;
  assert.equal(foreign.status, 400);
});

test("cancelling on Google's page saves nothing", async () => {
  const { accounts, result } = await signIn((query) => comeBack(query, { error: "access_denied", state: query.state }));
  await assert.rejects(result, says("You cancelled the sign-in. Nothing was saved."));
  assert.deepEqual(await accounts.list(), []);
});

test("an unticked box on Google's page saves nothing and names the service", async () => {
  const google = fakeGoogle();
  google.tokenAnswer = {
    status: 200,
    body: { access_token: "a", refresh_token: "r", expires_in: 3599, scope: scopesFor(["gmail"], ["gmail"]).join(" ") },
  };
  const { accounts, result } = await signIn(allow, { http: google.fetch });
  await assert.rejects(
    result,
    says("Google did not allow: calendar. Nothing was saved. Sign in again and tick every box, or leave services out with --services."),
  );
  assert.deepEqual(await accounts.list(), []);
});

test("without a browser the user pastes the address into the terminal", async () => {
  let question;
  const { accounts, result } = await signIn(undefined, {
    openBrowser: async () => false,
    ask: async (text) => {
      question = text;
      const query = Object.fromEntries(new URL(text.match(/https:\S+/)[0]).searchParams);
      return ` ${query.redirect_uri}/?state=${query.state}&code=pasted&scope=x \n`;
    },
  });
  await result;
  assert.match(question, /Paste/);
  assert.equal((await accounts.list()).length, 1);
});

test("a pasted address from another sign-in is refused", async () => {
  const { accounts, result } = await signIn(undefined, {
    openBrowser: async () => false,
    ask: async () => "http://127.0.0.1:1/?state=foreign&code=x",
  });
  await assert.rejects(result, says("This address does not belong to this sign-in. Nothing was saved."));
  assert.deepEqual(await accounts.list(), []);
});

test("an answer without a renewal key saves nothing", async () => {
  const google = fakeGoogle();
  google.tokenAnswer = { status: 200, body: { access_token: "a", expires_in: 3599 } };
  const { accounts, result } = await signIn(allow, { http: google.fetch });
  await assert.rejects(result, says("Google did not finish the sign-in: no renewal key. Nothing was saved."));
  assert.deepEqual(await accounts.list(), []);
});

test("nobody answers: the program stops waiting", async () => {
  const { result } = await signIn(undefined, { waitMs: 30 });
  await assert.rejects(result, says("No answer from the browser. Nothing was saved."));
});

async function keyFile(content) {
  const file = join(await mkdtemp(join(tmpdir(), "gwm-")), "key.json");
  await writeFile(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
}

test("a desktop key and a web key are read from Google's file", async () => {
  const key = { client_id: "id", client_secret: "secret" };
  assert.deepEqual(await readKey(await keyFile({ installed: key })), { id: "id", secret: "secret" });
  const web = { ...key, redirect_uris: ["https://example.com/x", "http://localhost:8765/callback"] };
  assert.deepEqual(await readKey(await keyFile({ web })), { id: "id", secret: "secret", redirect: "http://localhost:8765/callback" });
});

test("a wrong key file is explained", async () => {
  const cases = [
    [{ type: "service_account" }, 'This is a service account key. Create a "Desktop app" key instead.'],
    [{ web: { client_id: "id", client_secret: "s", redirect_uris: ["https://example.com"] } }, 'This web key has no http://localhost address. Create a "Desktop app" key instead.'],
    ["not json", "This is not a key file from the Google Cloud console."],
    [{}, "This is not a key file from the Google Cloud console."],
  ];
  for (const [content, message] of cases) await assert.rejects(readKey(await keyFile(content)), says(message));
  await assert.rejects(readKey("/nowhere/key.json"), says("There is no file /nowhere/key.json."));
});
