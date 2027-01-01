import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { listTools } from "../dist/workspace.js";

// Git on Windows gives the pages other line ends.
const read = async (path) => (await readFile(new URL(path, import.meta.url), "utf8")).replaceAll("\r\n", "\n");
const pkg = JSON.parse(await read("../package.json"));

test("the README names exactly the tools that exist, and sorts them right", async () => {
  const readme = await read("../../../README.md");
  const section = readme.split("\n## Tools\n")[1].split("\n## ")[0];
  const rows = section.split("\n").filter((line) => line.startsWith("| ") && line.includes("`"));
  const named = (text) => [...text.matchAll(/`(\w+)`/g)].map((match) => match[1]);
  const [everyday, helpers] = [rows.filter((row) => row.split("|").length === 5), rows.filter((row) => row.split("|").length === 4)];

  const tools = listTools(() => true);
  const isHelper = ({ name }) => /^(find_function|run_|accounts)/.test(name);
  const names = (wanted) => tools.filter(wanted).map((tool) => tool.name).sort();
  assert.deepEqual(everyday.flatMap((row) => named(row.split("|")[2])).sort(), names((tool) => !isHelper(tool) && !tool.writes));
  assert.deepEqual(everyday.flatMap((row) => named(row.split("|")[3])).sort(), names((tool) => !isHelper(tool) && tool.writes));
  assert.deepEqual(helpers.flatMap((row) => named(row.split("|")[1])).sort(), names(isHelper));
});

test("the entry for the MCP registry fits the package", async () => {
  const entry = JSON.parse(await read("../server.json"));
  assert.equal(entry.name, pkg.mcpName);
  assert.equal(entry.version, pkg.version);
  assert.deepEqual(entry.packages.map(({ identifier, version }) => [identifier, version]), [[pkg.name, pkg.version]]);
  // The registry refuses longer descriptions.
  assert.ok(entry.description.length <= 100, `${entry.description.length} characters`);
});

test("the plugin accepts this version of the program, and its manifest has its own version", async () => {
  const plugin = JSON.parse(await read("../../openclaw/package.json"));
  const manifest = JSON.parse(await read("../../openclaw/openclaw.plugin.json"));
  const [major, ...rest] = pkg.version.split(".").map(Number);
  const [, oldMajor, ...oldest] = plugin.dependencies[pkg.name].match(/^\^(\d+)\.(\d+)\.(\d+)$/).map(Number);
  assert.equal(oldMajor, major);
  assert.ok(oldest[0] < rest[0] || (oldest[0] === rest[0] && oldest[1] <= rest[1]));
  assert.equal(manifest.version, plugin.version);
});

test("every page tells the same command, and no page sends an agent to the secrets", async () => {
  for (const path of ["../../../README.md", "../../../docs/agent-setup.md", "../../openclaw/README.md"]) {
    const page = await read(path);
    assert.ok(page.includes(`npx -y ${pkg.name} login`), path);
    for (const [, command] of page.matchAll(/npx -y (\S+)/g)) assert.ok(command.replace(/["`,\]]+$/, "") === pkg.name, `${path}: ${command}`);
  }
  assert.match(await read("../../../docs/agent-setup.md"), /Do not run it yourself/);
});
