import assert from "node:assert/strict";
import { chmod, mkdtemp, open, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { openAccounts, UserError } from "../dist/accounts.js";
import { fakeGoogle } from "./fake-google.mjs";

const HOUR = 3_600_000;
const newFolder = () => mkdtemp(join(tmpdir(), "gwm-"));
const account = (name, expiresIn = HOUR) => ({
  name,
  client: { id: "client-id", secret: "client-secret" },
  read: ["gmail"],
  write: [],
  tokens: { access: "saved", refresh: "refresh-0", expiresAt: Date.now() + expiresIn },
});
const says = (message) => (error) =>
  error instanceof UserError && (message instanceof RegExp ? message.test(error.message) : error.message === message);

async function signedIn(...accounts) {
  const dir = await newFolder();
  const google = fakeGoogle();
  const store = openAccounts(dir, google.fetch);
  for (const one of accounts) await store.save(one);
  const read = async (name) => JSON.parse(await readFile(join(dir, "accounts", `${name}.json`), "utf8"));
  return { dir, google, store, read };
}

test("only the user can read the sign-in file", async () => {
  const { dir } = await signedIn(account("work"));
  // Windows has no such rights. There the folder of the user protects the file.
  if (process.platform === "win32") return;
  assert.equal((await stat(join(dir, "accounts", "work.json"))).mode & 0o777, 0o600);
  assert.equal((await stat(join(dir, "accounts"))).mode & 0o777, 0o700);
});

test("an account name cannot lead out of the folder", async () => {
  const { dir, store } = await signedIn();
  for (const name of ["../../x", "a/b", "", "a.b"]) {
    await assert.rejects(store.save(account(name)), says("Use letters, numbers, - and _ for the account name."));
  }
  assert.deepEqual(await readdir(dir), []);
});

test("without any account the message says how to sign in", async () => {
  const { store } = await signedIn();
  await assert.rejects(
    store.choose(undefined, false),
    says("Not signed in yet. Run: npx -y @fayaznoor/google-workspace-mcp login"),
  );
});

test("reading takes the default account, or the only one", async () => {
  const two = await signedIn(account("work"), account("default"));
  assert.equal((await two.store.choose(undefined, false)).name, "default");
  const one = await signedIn(account("work"));
  assert.equal((await one.store.choose(undefined, false)).name, "work");
});

test("a change never guesses the account", async () => {
  const { store } = await signedIn(account("work"), account("default"), account("club"));
  await assert.rejects(store.choose(undefined, true), says("Which account: default, club or work?"));
  assert.equal((await store.choose("work", true)).name, "work");
  await assert.rejects(store.choose("home", true), says('There is no account "home". Which account: default, club or work?'));
});

test("an account is shown with its address, and the address works like its name", async () => {
  const known = (name, address) => ({ ...account(name), address });
  // The sign-in "old" comes from a version that did not keep the address.
  const { store } = await signedIn(known("default", "sara@example.com"), known("work", "sara@company.com"), account("old"));
  const which = "Which account: default (sara@example.com), old or work (sara@company.com)?";
  assert.deepEqual(await store.overview(), [
    "default (sara@example.com): reads gmail; changes nothing",
    "old: reads gmail; changes nothing",
    "work (sara@company.com): reads gmail; changes nothing",
  ]);
  assert.equal((await store.choose("Sara@Company.com", true)).name, "work");
  await assert.rejects(store.choose(undefined, true), says(which));
  await assert.rejects(store.choose("tom@company.com", true), says(`There is no account "tom@company.com". ${which}`));
});

test("a renewal keeps the address", async () => {
  const { store, read } = await signedIn({ ...account("work", 0), address: "sara@company.com" });
  await store.accessToken("work");
  assert.equal((await read("work")).address, "sara@company.com");
});

test("a sign-in that is still valid is used as it is", async () => {
  const { google, store } = await signedIn(account("work"));
  assert.equal(await store.accessToken("work"), "saved");
  assert.equal(google.requests.length, 0);
});

test("a sign-in that is about to end is renewed, and the renewal key is kept", async () => {
  const { google, store, read } = await signedIn(account("work", 30_000));
  assert.equal(await store.accessToken("work"), "access-1");
  assert.deepEqual(google.requests[0].form, {
    client_id: "client-id",
    client_secret: "client-secret",
    grant_type: "refresh_token",
    refresh_token: "refresh-0",
  });
  const { tokens } = await read("work");
  assert.equal(tokens.access, "access-1");
  assert.equal(tokens.refresh, "refresh-0");
  assert.ok(tokens.expiresAt > Date.now() + 0.9 * HOUR);
});

test("a renewal can be forced when Google refused the saved sign-in", async () => {
  const { store } = await signedIn(account("work"));
  assert.equal(await store.accessToken("work", true), "access-1");
});

test("many calls at once renew only once", async () => {
  const { google, store } = await signedIn(account("work", 0));
  const tokens = await Promise.all(Array.from({ length: 8 }, () => store.accessToken("work")));
  assert.deepEqual(new Set(tokens), new Set(["access-1"]));
  assert.equal(google.requests.length, 1);
});

test("two programs that renew at the same time leave a valid file", async () => {
  const { dir, google, store, read } = await signedIn(account("work", 0));
  const other = openAccounts(dir, google.fetch);
  const tokens = await Promise.all([store.accessToken("work"), other.accessToken("work")]);
  assert.deepEqual(tokens.sort(), ["access-1", "access-2"]);
  assert.equal((await read("work")).tokens.refresh, "refresh-0");
  assert.deepEqual(await readdir(join(dir, "accounts")), ["work.json"]);
});

test("a renewed sign-in works even if it cannot be saved", async () => {
  const { dir, store, read } = await signedIn(account("work", 0));
  const folder = join(dir, "accounts");
  // Windows does not replace a file that is open. Elsewhere a folder without the right to write stops it.
  const held = await open(join(folder, "work.json"));
  await chmod(folder, 0o500);
  try {
    assert.equal(await store.accessToken("work"), "access-1");
    assert.equal((await read("work")).tokens.access, "saved");
  } finally {
    await chmod(folder, 0o700);
    await held.close();
  }
  assert.equal(await store.accessToken("work"), "access-2");
  assert.equal((await read("work")).tokens.access, "access-2");
});

test("a sign-in that Google has ended says how to sign in again", async () => {
  const { google, store } = await signedIn(account("work", 0), account("default", 0));
  google.tokenAnswer = { status: 400, body: { error: "invalid_grant" } };
  const command = "npx -y @fayaznoor/google-workspace-mcp login";
  await assert.rejects(store.accessToken("work"), says(`The sign-in for "work" has ended. Run: ${command} --account work`));
  await assert.rejects(store.accessToken("default"), says(`The sign-in for "default" has ended. Run: ${command}`));
});

test("removing an account also cancels it at Google", async () => {
  const { dir, google, store } = await signedIn(account("work"));
  assert.equal(await store.remove("work"), true);
  assert.deepEqual(google.requests, [{ url: "https://oauth2.googleapis.com/revoke", form: { token: "refresh-0" } }]);
  assert.deepEqual(await readdir(join(dir, "accounts")), []);
});

test("an account is removed even when Google cannot be reached", async () => {
  const { dir, google, store } = await signedIn(account("work"));
  google.offline = true;
  assert.equal(await store.remove("work"), false);
  assert.deepEqual(await readdir(join(dir, "accounts")), []);
});

test("a damaged file is named in the message", async () => {
  const { dir, store } = await signedIn(account("work"));
  await writeFile(join(dir, "accounts", "work.json"), "{");
  await assert.rejects(store.choose("work", false), (error) => error instanceof UserError && /work\.json/.test(error.message));
});

test("one damaged file does not stop the other accounts", async () => {
  for (const damage of ["{", "{}", "null", '{"name":"work","read":["gmail"]}']) {
    const { dir, store } = await signedIn(account("default"), account("work"));
    await writeFile(join(dir, "accounts", "work.json"), damage);
    await writeFile(join(dir, "accounts", "default copy.json"), "");
    assert.deepEqual((await store.list()).map(({ name }) => name), ["default"], damage);
    const [first, second] = await store.overview();
    assert.match(first, /^default: reads /);
    assert.match(second, /^work: The sign-in file .*work\.json is damaged\. Delete it and sign in again\.$/, damage);
    assert.equal((await store.choose("default", true)).name, "default");
    await assert.rejects(store.choose("work", false), says(/work\.json is damaged/));
  }
});

test("signing out while the sign-in is renewed does not bring the file back", async () => {
  const { dir, google, store } = await signedIn({ ...account("work"), tokens: { access: "old", refresh: "refresh-0", expiresAt: 0 } });
  const answer = google.fetch;
  const during = openAccounts(dir, async (input, init) => {
    if (String(input).endsWith("/token")) await store.remove("work");
    return answer(input, init);
  });
  assert.match(await during.accessToken("work"), /^access-/);
  assert.deepEqual(await store.list(), []);
});

test("signing in again while the old sign-in is renewed keeps the new one", async () => {
  const { dir, google, store, read } = await signedIn({ ...account("work"), tokens: { access: "old", refresh: "refresh-0", expiresAt: 0 } });
  const fresh = { ...account("work"), write: ["gmail", "calendar"], tokens: { access: "new", refresh: "refresh-9", expiresAt: 5 } };
  const answer = google.fetch;
  const during = openAccounts(dir, async (input, init) => {
    if (String(input).endsWith("/token")) await store.save(fresh);
    return answer(input, init);
  });
  await during.accessToken("work");
  assert.deepEqual(await read("work"), fresh);
});

test("a wrong answer instead of Google's, as in a hotel network, is explained", async () => {
  const { dir } = await signedIn({ ...account("work"), tokens: { access: "old", refresh: "refresh-0", expiresAt: 0 } });
  const page = async () => new Response("<!DOCTYPE html><title>Log in to the WiFi</title>");
  const offline = async () => {
    throw new TypeError("fetch failed");
  };
  for (const http of [page, offline]) {
    await assert.rejects(openAccounts(dir, http).accessToken("work"), says(/^Google's sign-in service did not answer\. Check the internet connection/));
  }
});

test("finding an account checks its name and does not stumble over a damaged file", async () => {
  const { dir, store } = await signedIn(account("work"));
  assert.equal((await store.find("work")).name, "work");
  assert.equal(await store.find("other"), undefined);
  await assert.rejects(store.find("my work"), says(/letters, numbers/));
  await writeFile(join(dir, "accounts", "work.json"), "{");
  assert.equal(await store.find("work"), undefined);
});
