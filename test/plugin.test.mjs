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
import { createCalendarClient } from "../dist/src/services/calendar/client.js";
import { nameEvent } from "../dist/src/services/calendar/tools.js";
import { createGmailClient } from "../dist/src/services/gmail/client.js";
import { saveAttachment } from "../dist/src/services/gmail/tools.js";

const readJson = (name) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));

/** Registers the plugin and returns the tools and hooks that OpenClaw would receive. */
function load({ gmail = {}, calendar = {} } = {}) {
  const services = Object.fromEntries(["drive", "contacts", "tasks", "sheets"].map((name) => [name, { enabled: true }]));
  const tools = [];
  const hooks = {};
  plugin.register({
    pluginConfig: {
      services: { ...services, gmail: { enabled: true, ...gmail }, calendar: { enabled: true, ...calendar } },
    },
    registerTool: (tool) => tools.push(tool),
    on: (name, handler) => {
      hooks[name] = handler;
    },
  });
  /** What OpenClaw does with a call: nothing (undefined), ask the user, or block it. */
  const before = async (toolName, params = {}) => hooks.before_tool_call?.({ toolName, params });
  return { tools, before };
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
  const result = await load().before("google_gmail_send", {
    to: "a@example.com, b@example.com",
    cc: "c@example.com",
    bcc: "d@example.com",
    subject: "x".repeat(600),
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
  const result = await load().before("google_gmail_send", { to, bcc: "hidden@example.com", subject: "Hi" });
  assert.equal(result.requireApproval, undefined);
  assert.equal(result.block, true);
  assert.match(result.blockReason, /41 recipients/);
});

test("reading needs no approval", async () => {
  const { before } = load();
  assert.ok(await before("google_gmail_send", { to: "a@example.com" }), "the approval hook is active");
  for (const tool of ["google_gmail_read", "google_calendar_list_events"]) assert.equal(await before(tool), undefined);
});

test("a new event waits for the user's approval and names every guest", async () => {
  const { requireApproval } = await load().before("google_calendar_create_event", {
    summary: "Planning",
    start: "2027-01-04T10:00:00",
    end: "2027-01-04T11:00:00",
    attendees: ["a@example.com", "b@example.com"],
    description: "x".repeat(600),
  });
  assert.equal(requireApproval.title, "Create calendar event");
  assert.deepEqual(requireApproval.allowedDecisions, ["allow-once", "deny"]);
  for (const part of ["Planning", "2027-01-04T10:00:00", "2027-01-04T11:00:00", "2 guests", "a@example.com", "b@example.com"]) {
    assert.ok(requireApproval.description.includes(part), `${part} is missing from the prompt`);
  }
  assert.ok(requireApproval.description.length <= 512);
});

test("an event is blocked when the prompt cannot show every guest", async () => {
  const attendees = Array.from({ length: 40 }, (_, i) => `person${i}@example.com`);
  const result = await load().before("google_calendar_create_event", { summary: "All", start: "2027-01-04", attendees });
  assert.equal(result.block, true);
  assert.match(result.blockReason, /40 guests/);
});

test("changing and deleting an event wait for approval, and say which event", async () => {
  const { before } = load();
  const change = await before("google_calendar_update_event", { eventId: "ev-1", start: "2027-01-05T09:00:00" });
  assert.equal(change.requireApproval.title, "Change calendar event");
  assert.match(change.requireApproval.description, /ev-1.*2027-01-05T09:00:00/);
  const deletion = await before("google_calendar_delete_event", { eventId: "ev-1" });
  assert.equal(deletion.requireApproval.title, "Delete calendar event");
  assert.match(deletion.requireApproval.description, /ev-1/);
});

test("the prompt shows the name and time of an event that Google knows", async () => {
  const google = { request: async () => ({ data: { summary: "Team sync", start: { dateTime: "2027-01-04T10:00:00" } }, headers: {}, status: 200 }) };
  assert.equal(await nameEvent(async () => createCalendarClient(google), "primary", "ev-1"), '"Team sync" (2027-01-04T10:00:00)');
  const offline = async () => { throw new Error("offline"); };
  assert.equal(await nameEvent(offline, "primary", "ev-1"), "the event with the ID ev-1");
});

test("an agent cannot approve a calendar change by itself", async () => {
  const { tools, before } = load();
  const changing = tools.filter((tool) => /calendar_(create|update|delete)/.test(tool.name));
  assert.equal(changing.length, 3);
  for (const tool of changing) assert.equal(tool.parameters.properties.confirmed, undefined);
  const result = await before("google_calendar_delete_event", { eventId: "ev-1", confirmed: true });
  assert.ok(result.requireApproval);
});

test("unattended agents can switch the prompts off, for each service", async () => {
  const event = { eventId: "ev-1" };
  const quietMail = load({ gmail: { confirmSend: false } });
  assert.equal(await quietMail.before("google_gmail_send", { to: "a@example.com" }), undefined);
  assert.ok(await quietMail.before("google_calendar_delete_event", event));
  const quietCalendar = load({ calendar: { confirmWrites: false } });
  assert.equal(await quietCalendar.before("google_calendar_delete_event", event), undefined);
  assert.ok(await quietCalendar.before("google_gmail_send", { to: "a@example.com" }));
  const { gmail, calendar } = readJson("openclaw.plugin.json").configSchema.properties.services.properties;
  assert.deepEqual(gmail.properties.confirmSend, { type: "boolean", default: true });
  assert.deepEqual(calendar.properties.confirmWrites, { type: "boolean", default: true });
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
  assert.deepEqual(load().tools.map((tool) => tool.name).sort(), readJson("openclaw.plugin.json").contracts.tools.sort());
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
