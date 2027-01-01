/** Calls Google's MCP servers. If Google asks for approval, its form is handed on, never answered here. */

import { isDeepStrictEqual } from "node:util";

import { type CallToolResult, Client, type InputRequests, StreamableHTTPClientTransport, type Tool } from "@modelcontextprotocol/client";

import { type Accounts, UserError, VERSION } from "./accounts.js";
import { type Service, SERVICES, serviceUrl } from "./services.js";

/** More than this does not help an agent, and it fills its memory. */
const LONGEST_ANSWER = 80_000;
/** The code for "this needs a form, and the app cannot show forms". */
const FORM_NEEDED = -32021;

/** Google's question to the user, exactly as Google sent it. */
export interface Form {
  inputRequests: InputRequests;
  requestState?: string;
}

/** What the user answered, with Google's own state. */
export interface Answer {
  inputResponses?: Record<string, unknown>;
  requestState?: string;
}

export type Outcome =
  | { kind: "result"; result: CallToolResult }
  /** `account` is there if the user has several. Google's own text does not say which one it is about. */
  | { kind: "form"; form: Form; account?: string };

export interface CallOptions {
  account: string;
  /** Whether the app can show a form to the user. */
  forms: boolean;
  answer?: Answer;
  signal?: AbortSignal;
}

export interface Google {
  call(fn: { service: Service; name: string }, args: Record<string, unknown>, options: CallOptions): Promise<Outcome>;
  /** Google's functions of one service. This needs no sign-in. */
  list(service: Service): Promise<Tool[]>;
  close(): void;
}

export function textResult(text: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text }], ...(isError && { isError }) };
}

/** The library wraps what goes wrong during a request. The message for the user is somewhere inside. */
function messageForUser(error: unknown): UserError | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause) if (cause instanceof UserError) return cause;
  return undefined;
}

/** Google's data comes with line breaks and indents. Without them an agent reads a third less. */
function compact(text: string): string {
  try {
    JSON.parse(text);
    // Only what stands between the strings goes. Writing the parsed data again would change long numbers.
    return text.replace(/("[^"\\]*(?:\\.[^"\\]*)*")|\s+/g, "$1");
  } catch {
    // Not data, or too much of it for this search.
    return text;
  }
}

function holds(text: string, data: unknown): boolean {
  try {
    return isDeepStrictEqual(JSON.parse(text), data);
  } catch {
    return false;
  }
}

/** Google sends the same data as text and as an object. One of them is enough. */
function tidy({ content, structuredContent, isError }: CallToolResult): CallToolResult {
  let room = LONGEST_ANSWER;
  const complete = !structuredContent || content.some((part) => part.type === "text" && holds(part.text, structuredContent));
  const parts = complete ? content : [...content, ...textResult(JSON.stringify(structuredContent)).content];
  const short = parts.flatMap((part): CallToolResult["content"] => {
    if (part.type !== "text") return [part];
    if (room <= 0) return [];
    const whole = compact(part.text);
    const text = whole.slice(0, room);
    room -= whole.length;
    const note = room < 0 ? "\n[Cut after 80,000 characters. Ask for a smaller part.]" : "";
    return [{ type: "text", text: text + note }];
  });
  return { content: short, ...(isError && { isError }) };
}

/** Most services need a second one of their own name. Tasks needs none. */
const SECOND: Partial<Record<Service, string>> = { calendar: "calendar-json", tasks: "tasksmcp" };

/**
 * Google refuses the key itself, and signing in again would not help. Mostly this is a key that somebody made by hand.
 * The usual reasons: https://developers.google.com/workspace/guides/configure-mcp-servers#troubleshooting
 */
async function refusal(service: Service, key: string, response: Response): Promise<UserError> {
  // The ID of a key begins with the number of its project.
  const project = key.split("-")[0];
  const administrator = "If your company gave you the key, its administrator has to do this.";
  if (response.status === 401) {
    return new UserError(
      'Google refuses this key. Usually "Use this client for an AI-powered agent" is not selected for it. ' +
        `Select it here, and sign in again: https://console.cloud.google.com/auth/clients?project=${project} ${administrator}`,
    );
  }
  // For a service that is switched off, Google can send its whole list of functions instead of a reason.
  const { error } = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
  const names = new Set([SERVICES[service].host, `${SECOND[service] ?? service}.googleapis.com`]);
  return new UserError(
    `Google refuses ${service}${error?.message ? ` ("${error.message}")` : ""}. ` +
      `If this happens with everything in ${service}, the service is switched off in the Google project of the key. ` +
      "Switch it on here, and try again a few minutes later: " +
      `https://console.cloud.google.com/flows/enableapi?apiid=${[...names].join(",")}&project=${project} ${administrator}`,
  );
}

export function openGoogle(accounts: Accounts, http: typeof fetch = fetch): Google {
  const clients = new Map<string, Promise<Client>>();

  const connect = (key: string, url: string, forms: boolean, fetcher: typeof fetch): Promise<Client> => {
    const open = async (): Promise<Client> => {
      const client = new Client(
        { name: "google-workspace-mcp", version: VERSION },
        {
          capabilities: forms ? { elicitation: { form: {} } } : {},
          versionNegotiation: { mode: "auto" },
          inputRequired: { autoFulfill: false },
        },
      );
      await client.connect(new StreamableHTTPClientTransport(new URL(url), { fetch: fetcher }));
      return client;
    };
    const known = clients.get(key) ?? open();
    clients.set(key, known);
    // After a failed start, the next call tries again.
    known.catch(() => clients.delete(key));
    return known;
  };

  const signedIn = (account: string, service: Service): typeof fetch => {
    return async (input, init) => {
      const send = async (renew: boolean): Promise<Response> => {
        const headers = new Headers(init?.headers);
        headers.set("authorization", `Bearer ${await accounts.accessToken(account, renew)}`);
        // Google words its question to the user in this language.
        headers.set("accept-language", Intl.DateTimeFormat().resolvedOptions().locale);
        return http(input, { ...init, headers });
      };
      let response = await send(false);
      if (response.status === 401) response = await send(true);
      if (response.status !== 401 && response.status !== 403) return response;
      throw await refusal(service, (await accounts.find(account))?.client.id ?? "", response);
    };
  };

  return {
    async call(fn, args, { account, forms, answer, signal }) {
      try {
        const url = serviceUrl(fn.service, forms);
        const client = await connect(`${account} ${url}`, url, forms, signedIn(account, fn.service));
        const result = await client.callTool(
          { name: fn.name, arguments: args, ...answer },
          { allowInputRequired: true, signal, timeout: 120_000 },
        );
        if ("inputRequests" in result || "requestState" in result) {
          const { inputRequests = {}, requestState } = result as Partial<Form>;
          return { kind: "form", form: { inputRequests, ...(requestState !== undefined && { requestState }) } };
        }
        return { kind: "result", result: tidy(result as CallToolResult) };
      } catch (error) {
        if ((error as { code?: unknown }).code === FORM_NEEDED) {
          const text = "This needs your approval, and this app cannot show Google's approval form.";
          return { kind: "result", result: textResult(text, true) };
        }
        throw messageForUser(error) ?? error;
      }
    },

    async list(service) {
      const url = serviceUrl(service, true);
      const client = await connect(url, url, true, http);
      const tools: Tool[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined);
        tools.push(...page.tools);
        cursor = page.nextCursor;
      } while (cursor);
      return tools;
    },

    close() {
      // It does not wait, because a connection that is still being opened may never come.
      for (const one of clients.values()) void one.then((client) => client.close()).catch(() => {});
      clients.clear();
    },
  };
}
