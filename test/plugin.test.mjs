// Runs the compiled plugin against stand-ins for OpenClaw and Google. Nothing leaves this machine.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { getRequiredScopes } from "../dist/src/auth/google-auth.js";
import { resolvePluginConfig } from "../dist/src/config/schema.js";
import plugin from "../dist/src/index.js";
import { createGmailClient } from "../dist/src/services/gmail/client.js";
import { saveAttachment } from "../dist/src/services/gmail/tools.js";

const readJson = (name) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));

/** Registers the plugin and returns the tools and hooks that OpenClaw would receive. */
function load(gmail = {}) {
  const services = Object.fromEntries(
    ["calendar", "drive", "contacts", "tasks", "sheets"].map((name) => [name, { enabled: true }]),
  );
  const tools = [];
  const hooks = {};
  plugin.register({
    pluginConfig: { services: { ...services, gmail: { enabled: true, ...gmail } } },
    registerTool: (tool) => tools.push(tool.name),
    on: (name, handler) => {
      hooks[name] = handler;
    },
  });
  return { tools, hooks };
}

/** Sends an email and returns the header block that Google would receive. */
async function sentHeaders(email) {
  let message;
  const google = {
    request: async ({ data }) => {
      message = Buffer.from((typeof data === "string" ? JSON.parse(data) : data).raw, "base64url").toString("utf8");
      return { data: { id: "m1", threadId: "t1" }, headers: {}, status: 200 };
    },
  };
  await createGmailClient(google).sendEmail({ to: "a@example.com", subject: "Hi", body: "Hi", ...email });
  return message.split("\r\n\r\n")[0];
}

for (const field of ["to", "cc", "bcc", "subject"]) {
  test(`a line break in "${field}" cannot add a header`, async () => {
    const headers = await sentHeaders({ [field]: "b@example.com\r\nX-Injected: yes" });
    assert.doesNotMatch(headers, /^X-Injected:/m);
  });
}

test("a long non-English subject arrives unchanged", async () => {
  const subject = "Grüße aus Peshawar, آج کی میٹنگ کا خلاصہ اور اگلے ہفتے کا منصوبہ 📅";
  const headers = await sentHeaders({ subject });
  const words = [...headers.matchAll(/=\?UTF-8\?B\?([^?]*)\?=/g)];
  assert.equal(words.map((word) => Buffer.from(word[1], "base64").toString("utf8")).join(""), subject);
  assert.ok(words.every((word) => word[0].length <= 75), "RFC 2047 allows 75 characters for each encoded word");
});

test("Drive with writing on can still read existing files", () => {
  const config = resolvePluginConfig({
    pluginConfig: { services: { drive: { enabled: true, readOnly: false } } },
  });
  const drive = getRequiredScopes(config).filter((scope) => scope.includes("/drive"));
  assert.deepEqual(drive, [
    "https://www.googleapis.com/auth/drive.readonly",
    "https://www.googleapis.com/auth/drive.file",
  ]);
});

test("sending an email waits for the user's approval and names every recipient", async () => {
  const { hooks } = load();
  const result = await hooks.before_tool_call?.({
    toolName: "google_gmail_send",
    params: { to: "a@example.com, b@example.com", cc: "c@example.com", bcc: "d@example.com", subject: "x".repeat(600) },
  });
  const approval = result?.requireApproval;
  assert.deepEqual(approval?.allowedDecisions, ["allow-once", "deny"]);
  // OpenClaw cuts the description at 512 characters, so a long subject must not push a recipient out of sight.
  const shown = approval.description.slice(0, 512);
  for (const address of ["a@example.com", "b@example.com", "c@example.com", "d@example.com", "4 recipients"]) {
    assert.ok(shown.includes(address), `${address} is missing from the prompt`);
  }
});

test("an email is blocked when the prompt cannot show every recipient", async () => {
  const to = Array.from({ length: 40 }, (_, i) => `person${i}@example.com`).join(", ");
  const params = { to, bcc: "hidden@example.com", subject: "Hi" };
  const result = await load().hooks.before_tool_call({ toolName: "google_gmail_send", params });
  assert.equal(result.requireApproval, undefined);
  assert.equal(result.block, true);
  assert.match(result.blockReason, /41 recipients/);
});

test("reading email needs no approval", async () => {
  const { hooks } = load();
  assert.ok(hooks.before_tool_call, "the approval hook is registered");
  assert.equal(await hooks.before_tool_call({ toolName: "google_gmail_read", params: {} }), undefined);
});

test("confirmSend: false sends without a prompt, for agents that run unattended", () => {
  assert.equal(load({ confirmSend: false }).hooks.before_tool_call, undefined);
  const { gmail } = readJson("openclaw.plugin.json").configSchema.properties.services.properties;
  assert.deepEqual(gmail.properties.confirmSend, { type: "boolean", default: true });
});

test("an attachment never replaces an existing file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "attachments-"));
  writeFileSync(join(dir, "invoice.pdf"), "mine");
  const saved = await saveAttachment(dir, "invoice.pdf", Buffer.from("from the email"));
  assert.equal(readFileSync(join(dir, "invoice.pdf"), "utf8"), "mine");
  assert.equal(saved, join(dir, "invoice (1).pdf"));
  assert.equal(readFileSync(saved, "utf8"), "from the email");
});

test("the name of an attachment cannot lead out of the downloads folder", async () => {
  const dir = mkdtempSync(join(tmpdir(), "attachments-"));
  for (const name of ["../../evil.sh", "..\\..\\evil.sh", "/etc/evil.sh"]) await saveAttachment(dir, name, Buffer.from("x"));
  assert.deepEqual(readdirSync(dir).sort(), ["evil (1).sh", "evil (2).sh", "evil.sh"]);
});

test("reading an email lists its attachments with their IDs", async () => {
  const part = { filename: "invoice.pdf", mimeType: "application/pdf", body: { attachmentId: "att-1", size: 42 } };
  const google = {
    request: async () => ({
      data: { id: "m1", payload: { headers: [], parts: [{ mimeType: "text/plain", body: {} }, { parts: [part] }] } },
      headers: {},
      status: 200,
    }),
  };
  const { attachments } = await createGmailClient(google).getMessage("m1");
  assert.deepEqual(attachments, [
    { attachmentId: "att-1", filename: "invoice.pdf", mimeType: "application/pdf", sizeBytes: 42 },
  ]);
});

test("the manifest declares exactly the tools the plugin registers", () => {
  // OpenClaw rejects tools that the manifest does not declare (#4).
  assert.deepEqual(load().tools.sort(), readJson("openclaw.plugin.json").contracts.tools.sort());
});

test("the manifest and the package have the same version", () => {
  assert.equal(readJson("openclaw.plugin.json").version, readJson("package.json").version);
});

test("the published package contains the compiled entry", () => {
  // OpenClaw does not run TypeScript from an installed package (#9).
  // The shape of this listing depends on the npm version, so only look for the path.
  const listing = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { encoding: "utf8" });
  assert.match(listing, /"dist\/src\/index\.js"/);
});
