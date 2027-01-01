import { readFileSync } from "node:fs";

import { createMcpHandler, inputRequired, McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";

/** The names of Google's functions, and whether they only read. No descriptions: those are Google's own text. */
export const FUNCTIONS = JSON.parse(readFileSync(new URL("google-functions.json", import.meta.url), "utf8"));
const SERVICE_OF = { ...Object.fromEntries(Object.keys(FUNCTIONS).map((name) => [`${name}mcp.googleapis.com`, name])), "people.googleapis.com": "people" };

/** The input of one function. All others take everything. */
const INPUTS = { "gmail.trash_thread": z.object({ threadId: z.string() }) };

/** The form that Google sends before an email goes out, as it was on 1 January 2027. Its addresses cannot be clicked. */
export const FORM = {
  message: "To: sara\uff20example.\u2060com  \n\nSubject: Invoice  \n\nBody:  \nI will bring the signed copy.",
  requestedSchema: {
    type: "object",
    properties: {
      approval_choice: {
        type: "string",
        title: "Allow google-workspace-mcp to use send_message for this recipient?",
        enum: ["ALLOW_ONCE", "ALLOW_AUDIENCE_ALWAYS", "ALLOW_TOOL_ALWAYS", "DENY_ONCE"],
        enumNames: ["Allow once", "Always allow for this recipient", "Always allow this tool", "Don't allow"],
      },
    },
    required: ["approval_choice"],
  },
};

/** A stand-in for Google: the sign-in, and the nine MCP servers with all their functions. */
export function fakeGoogle() {
  let count = 0;
  const google = {
    /** Requests to the sign-in, and calls of functions. */
    requests: [],
    calls: [],
    /** Change these to change how Google behaves. */
    tokenAnswer: undefined,
    offline: false,
    refusedTokens: new Set(),
    /** What comes with the code 403, for example if the service is switched off in the user's project. */
    refusal: undefined,
    asks: new Set(["gmail.send_message"]),
    form: FORM,
    answers: {},
    missing: new Set(),

    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (google.offline) {
        google.requests.push({ url: url.origin + url.pathname });
        throw new TypeError("fetch failed");
      }
      const service = SERVICE_OF[url.hostname];
      if (service) return answerService(service, url.pathname, request);

      const form = Object.fromEntries(new URLSearchParams(await request.text()));
      google.requests.push({ url: url.origin + url.pathname, form });
      if (url.href === "https://oauth2.googleapis.com/revoke") return new Response("{}");
      if (url.href === "https://oauth2.googleapis.com/token") {
        if (google.tokenAnswer) return Response.json(google.tokenAnswer.body, { status: google.tokenAnswer.status });
        const answer = { access_token: `access-${++count}`, expires_in: 3599, token_type: "Bearer" };
        return Response.json(form.grant_type === "authorization_code" ? { ...answer, refresh_token: "refresh-1" } : answer);
      }
      throw new Error(`The program asked an address it should not know: ${url.href}`);
    },
  };

  async function answerService(service, path, request) {
    const token = request.headers.get("authorization")?.replace("Bearer ", "");
    const { method } = await request.clone().json();
    // Like at Google, the list of functions needs no sign-in.
    if (method === "tools/call" && (!token || google.refusedTokens.has(token))) {
      return new Response("Unauthorized", { status: 401, headers: { "www-authenticate": 'Bearer error="invalid_token"' } });
    }
    if (token && google.refusal) return Response.json(google.refusal, { status: 403 });
    const language = request.headers.get("accept-language");
    return createMcpHandler(() => serverFor(service, path, token, language)).fetch(request);
  }

  function serverFor(service, path, token, language) {
    const server = new McpServer({ name: `fake-${service}`, version: "1" });
    for (const [name, kind] of Object.entries(FUNCTIONS[service])) {
      const id = `${service}.${name}`;
      const limited = path.endsWith("/v1self") && ["send_message", "reply", "forward"].includes(name);
      if (google.missing.has(id) || limited) continue;
      const annotations = {
        title: `Google's title for ${name}`,
        readOnlyHint: kind === "read",
        destructiveHint: /trash|delete/.test(name),
        openWorldHint: /send/.test(name),
      };
      server.registerTool(name, { description: `Does ${name}.`, inputSchema: INPUTS[id] ?? z.looseObject({}), annotations }, async (args, ctx) => {
        const answer = ctx.mcpReq.inputResponses?.approval_choice;
        google.calls.push({ id, args, path, token, language, answer, state: ctx.mcpReq.requestState() });
        if (google.asks.has(id)) {
          if (!answer) return inputRequired({ inputRequests: { approval_choice: inputRequired.elicit(google.form) }, requestState: "opaque-state" });
          if (answer.action !== "accept" || answer.content.approval_choice === "DENY_ONCE") {
            return { content: [{ type: "text", text: "UserDeniedAction: the user did not allow this." }], isError: true };
          }
        }
        return google.answers[id] ?? { content: [{ type: "text", text: JSON.stringify({ did: id }) }] };
      });
    }
    return server;
  }

  return google;
}
