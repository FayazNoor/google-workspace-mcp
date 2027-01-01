import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { openAccounts } from "../dist/accounts.js";
import { keyPage, rightsFor } from "../dist/cli-options.js";

const PROGRAM = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const newFolder = () => mkdtemp(join(tmpdir(), "gwm-"));

/** Runs the real program in a child process, with its own folder. */
function run(dir, ...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [PROGRAM, ...args], {
    encoding: "utf8",
    // As if over SSH: then the program never opens a browser on the computer that runs the tests.
    env: { ...process.env, GOOGLE_WORKSPACE_MCP_HOME: dir, SSH_CONNECTION: "test" },
  });
  return { status, stdout: stdout.trim(), stderr: stderr.trim() };
}
const saved = (name, read, write) => ({
  name,
  client: { id: "id", secret: "very-secret" },
  read,
  write,
  tokens: { access: "access-secret", refresh: "refresh-secret", expiresAt: 0 },
});

test("--help names every command", async () => {
  const { status, stdout } = run(await newFolder(), "--help");
  assert.equal(status, 0);
  for (const command of ["login", "logout", "accounts"]) assert.match(stdout, new RegExp(`^ *${command} `, "m"));
});

test("accounts lists what each account may do, without any secret", async () => {
  const dir = await newFolder();
  const store = openAccounts(dir);
  await store.save(saved("work", ["gmail"], ["gmail"]));
  await store.save(saved("default", ["gmail", "calendar"], []));
  const { status, stdout } = run(dir, "accounts");
  assert.equal(status, 0);
  assert.deepEqual(stdout.split("\n"), ["default: reads gmail, calendar; changes nothing", "work: reads gmail; changes gmail"]);
  assert.doesNotMatch(stdout, /secret/);
});

test("without an account the commands say how to sign in", async () => {
  const { status, stderr } = run(await newFolder(), "accounts");
  assert.equal(status, 1);
  assert.equal(stderr, "Not signed in yet. Run: npx -y @fayaznoor/google-workspace-mcp login");
});

test("logout with several accounts asks which one", async () => {
  const dir = await newFolder();
  const store = openAccounts(dir);
  for (const name of ["work", "default"]) await store.save(saved(name, ["gmail"], []));
  const { status, stderr } = run(dir, "logout");
  assert.equal(status, 1);
  assert.equal(stderr, "Which account: default or work?");
  assert.equal((await store.list()).length, 2);
});

test("a typing mistake is explained in one line", async () => {
  const dir = await newFolder();
  assert.match(run(dir, "logn").stderr, /^Unknown command: logn\. Run with --help/);
  assert.match(run(dir, "login", "--wirte", "gmail").stderr, /^Unknown option '--wirte'/);
  const wrong = run(dir, "login", "--write", "gmial");
  assert.equal(wrong.status, 1);
  assert.equal(
    wrong.stderr,
    "Unknown service: gmial. Services: gmail, calendar, drive, docs, sheets, slides, chat, tasks, people",
  );
});

const USUAL = ["gmail", "calendar", "drive", "docs", "sheets", "slides", "tasks", "people"];

test("a first sign-in reads everything except Chat and changes nothing", () => {
  assert.deepEqual(rightsFor({}, undefined), { read: USUAL, write: [] });
});

test("a service that may be changed may also be read", () => {
  assert.deepEqual(rightsFor({ services: "gmail", write: "calendar" }, undefined), {
    read: ["gmail", "calendar"],
    write: ["calendar"],
  });
});

test("signing in again keeps the rights and adds the new ones", () => {
  const before = saved("work", ["gmail", "calendar"], ["gmail"]);
  assert.deepEqual(rightsFor({}, before), { read: ["gmail", "calendar"], write: ["gmail"] });
  assert.deepEqual(rightsFor({ write: "calendar" }, before), { read: ["gmail", "calendar"], write: ["gmail", "calendar"] });
  assert.deepEqual(rightsFor({ services: "chat" }, before), { read: ["gmail", "calendar", "chat"], write: ["gmail"] });
});

test("contacts can only be read", () => {
  assert.throws(() => rightsFor({ write: "people" }, undefined), { message: "people can only be read." });
  assert.throws(() => rightsFor({ services: "constructor" }, undefined), /Unknown service: constructor/);
});

test("login needs a person in a terminal, and tells an agent what to do", async () => {
  const { status, stdout, stderr } = run(await newFolder(), "login", "--write", "gmail,calendar");
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.equal(stderr, "Signing in needs a person in a terminal. An agent asks its user to run: npx -y @fayaznoor/google-workspace-mcp login --write gmail,calendar");
});

test("the key for a second account is made in that account, so Google asks for it first", () => {
  const first = new URL(keyPage(false));
  assert.equal(first.origin + first.pathname, "https://console.cloud.google.com/auth/overview/personal");
  const second = new URL(keyPage(true));
  assert.equal(second.origin + second.pathname, "https://accounts.google.com/AccountChooser");
  assert.equal(second.searchParams.get("continue"), first.href);
});

test("login checks the account name before anything else", async () => {
  const { status, stderr } = run(await newFolder(), "login", "--account", "my work");
  assert.equal(status, 1);
  assert.equal(stderr, "Use letters, numbers, - and _ for the account name.");
});

test("accounts names a damaged file and still lists the others", async () => {
  const dir = await newFolder();
  await openAccounts(dir).save(saved("default", ["gmail"], []));
  await writeFile(join(dir, "accounts", "work.json"), "{}");
  const { status, stdout } = run(dir, "accounts");
  assert.equal(status, 0);
  assert.match(stdout, /^default: reads gmail; changes nothing\nwork: The sign-in file .* is damaged/);
});
