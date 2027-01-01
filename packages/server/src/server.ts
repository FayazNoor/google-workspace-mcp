/** Offers the tools to an app that speaks MCP. */

import { CLIENT_CAPABILITIES_META_KEY, type ClientCapabilities, fromJsonSchema, inputRequired, type JsonSchemaType, McpServer } from "@modelcontextprotocol/server";

import { VERSION } from "./accounts.js";
import type { Form } from "./google.js";
import type { Input } from "./tools.js";
import { INSTRUCTIONS, type Workspace } from "./workspace.js";

/** Older apps declare an empty object, and mean forms. */
const showsForms = ({ elicitation }: ClientCapabilities = {}): boolean =>
  elicitation !== undefined && (elicitation.form !== undefined || elicitation.url === undefined);

/** Puts the account above Google's question. */
function named(form: Form, account: string): Form {
  const inputRequests = Object.entries(form.inputRequests).map(([key, request]) =>
    request.method === "elicitation/create"
      ? [key, { ...request, params: { ...request.params, message: `Account: ${account}\n\n${request.params.message}` } }]
      : [key, request],
  );
  return { ...form, inputRequests: Object.fromEntries(inputRequests) };
}

export async function createServer(workspace: Workspace): Promise<McpServer> {
  const server = new McpServer(
    { name: "google-workspace-mcp", title: "Google Workspace", version: VERSION },
    { instructions: INSTRUCTIONS },
  );
  for (const { name, title, description, inputSchema, annotations } of await workspace.tools()) {
    const definition = { title, description, inputSchema: fromJsonSchema<Input>(inputSchema as JsonSchemaType), annotations };
    server.registerTool(name, definition, async (input, { mcpReq }) => {
      // Newer apps say with every request what they can show, older ones once at the start.
      const envelope: Record<string, ClientCapabilities> = mcpReq.envelope ?? {};
      const app = envelope[CLIENT_CAPABILITIES_META_KEY] ?? server.server.getClientCapabilities();
      const outcome = await workspace.call(name, input, {
        forms: showsForms(app),
        answer: { inputResponses: mcpReq.inputResponses, requestState: mcpReq.requestState() },
        signal: mcpReq.signal,
      });
      if (outcome.kind === "result") return outcome.result;
      return inputRequired(outcome.account ? named(outcome.form, outcome.account) : outcome.form);
    });
  }
  return server;
}
