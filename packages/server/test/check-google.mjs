// Compares the everyday tools with Google's public list of functions. It needs the network, but no sign-in.
// Not a part of `npm test`. GitHub runs it every week.
import { fromJsonSchema } from "@modelcontextprotocol/server";

import { openGoogle } from "../dist/google.js";
import { SERVICES } from "../dist/services.js";
import { EVERYDAY, LEFT_OUT } from "../dist/tools.js";
import { TABLE } from "./everyday-calls.mjs";
import { FUNCTIONS } from "./fake-google.mjs";

const google = openGoogle({});
const lists = await Promise.all(Object.keys(SERVICES).map(async (service) => [service, await google.list(service)]));
await google.close();
const now = new Map(lists.flatMap(([service, tools]) => tools.map((tool) => [`${service}.${tool.name}`, tool])));
const kindOf = (tool) => (tool.annotations?.readOnlyHint === true ? "read" : "write");

const problems = [];
const draft = TABLE.find(([name]) => name === "gmail_draft");
for (const [name, , id, args] of [...TABLE, ["gmail_send", null, "gmail.send_message", draft[3]]]) {
  const tool = now.get(id);
  if (!tool) {
    problems.push(`${name}: Google has no function ${id} any more`);
    continue;
  }
  const { properties = {} } = tool.inputSchema;
  for (const key of Object.keys(args)) {
    if (!properties[key]) problems.push(`${name}: ${id} does not know "${key}"`);
    else if (properties[key].deprecated) problems.push(`${name}: "${key}" of ${id} is outdated. ${properties[key].description}`);
  }
  const { issues = [] } = await fromJsonSchema(tool.inputSchema)["~standard"].validate(args);
  problems.push(...issues.map(({ message }) => `${name}: ${message}`));
  if ((kindOf(tool) === "write") !== EVERYDAY.find((one) => one.name === name).writes) problems.push(`${name}: ${id} is now "${kindOf(tool)}"`);
}

for (const [id, input] of Object.entries(LEFT_OUT)) {
  for (const key of Object.keys(input)) if (!now.get(id)?.inputSchema.properties?.[key]) problems.push(`${id} does not know "${key}"`);
}

// Worth knowing, but nothing breaks: find_function always uses the list of the day.
const before = new Map(Object.entries(FUNCTIONS).flatMap(([service, own]) => Object.entries(own).map(([name, kind]) => [`${service}.${name}`, kind])));
for (const [id, tool] of now) if (before.get(id) !== kindOf(tool)) console.log(`${before.has(id) ? "Changed" : "New"}: ${id} (${kindOf(tool)})`);
for (const id of before.keys()) if (!now.has(id)) console.log(`Gone: ${id}`);

console.log(`${now.size} functions at Google, ${problems.length} problems with the everyday tools`);
for (const problem of new Set(problems)) console.error(`- ${problem}`);
process.exitCode = problems.length > 0 ? 1 : 0;
