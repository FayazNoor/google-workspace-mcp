import assert from "node:assert/strict";
import { test } from "node:test";

import { scopesFor, serviceUrl } from "../dist/services.js";

const scope = (name) => `https://www.googleapis.com/auth/${name}`;

test("a plain sign-in asks for reading only", () => {
  const scopes = scopesFor(["gmail", "calendar", "drive", "docs", "sheets", "slides", "tasks", "people"], []);
  assert.deepEqual(
    scopes,
    [
      "gmail.readonly",
      "calendar.calendarlist.readonly",
      "calendar.events.freebusy",
      "calendar.events.readonly",
      "drive.readonly",
      "tasks.readonly",
      "contacts.readonly",
      "userinfo.profile",
    ].map(scope),
  );
});

test("without Drive, each document service asks for its own reading permission", () => {
  assert.deepEqual(scopesFor(["sheets"], []), [scope("spreadsheets.readonly")]);
});

test("writing is added for one service only", () => {
  const scopes = scopesFor(["gmail", "calendar"], ["gmail"]);
  assert.ok(scopes.includes(scope("gmail.modify")));
  assert.ok(!scopes.includes(scope("calendar.events")));
});

test("apps without forms use the limited address, except for contacts", () => {
  assert.equal(serviceUrl("gmail", true), "https://gmailmcp.googleapis.com/mcp/v1");
  assert.equal(serviceUrl("gmail", false), "https://gmailmcp.googleapis.com/mcp/v1self");
  assert.equal(serviceUrl("people", false), "https://people.googleapis.com/mcp/v1");
});
