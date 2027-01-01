/** Puts the parts together. The MCP server and the OpenClaw plugin both build on this. */

import { type Account, COMMAND, DEFAULT_DIR, describeAccount, openAccounts, UserError } from "./accounts.js";
import { type Catalog, type GoogleFunction, loadCatalog } from "./catalog.js";
import { type Answer, openGoogle, type Outcome, textResult } from "./google.js";
import { type Service, SERVICES, USUAL } from "./services.js";
import { EVERYDAY, type Input, inputSchema, type ToolSpec } from "./tools.js";

export type { Answer, Form, Outcome } from "./google.js";
export type { ToolSpec } from "./tools.js";
export { UserError } from "./accounts.js";

export interface CallOptions {
  /** Whether the app can show Google's approval form. */
  forms: boolean;
  /** The user's answer to a form from an earlier call with the same input. */
  answer?: Answer;
  signal?: AbortSignal;
}

export interface Workspace {
  /** The tools for the accounts that are signed in now. */
  tools(): Promise<ToolSpec[]>;
  call(name: string, input: Input, options: CallOptions): Promise<Outcome>;
  close(): Promise<void>;
}

const READS = { readOnlyHint: true };
const NO_FORMS = "This app cannot show Google's approval form";
const result = (text: string, isError = false): Outcome => ({ kind: "result", result: textResult(text, isError) });
const kindOf = (fn: GoogleFunction): string => (fn.writes ? "changes something" : "only reads");

export async function openWorkspace(options: { dir?: string; http?: typeof fetch } = {}): Promise<Workspace> {
  const { dir = DEFAULT_DIR, http = fetch } = options;
  const accounts = openAccounts(dir, http);
  const google = openGoogle(accounts, http);
  const loading = new Map<string, Promise<Catalog>>();

  /** Reads the accounts each time, because the user can sign in while the program runs. */
  const current = async () => {
    const all = await accounts.list();
    const mayRead = new Set<Service>(all.length > 0 ? all.flatMap((account) => account.read) : USUAL);
    const mayChange = new Set<Service>(all.flatMap((account) => account.write));
    const services = (Object.keys(SERVICES) as Service[]).filter((service) => mayRead.has(service));
    const key = services.join();
    const catalog =
      loading.get(key) ?? loadCatalog(dir, services, google.list).finally(() => loading.delete(key));
    loading.set(key, catalog);
    return { all, mayRead, mayChange, catalog: await catalog };
  };

  const check = (account: Account, service: Service, writes: boolean): void => {
    const fix = (flag: string) =>
      `Run: ${COMMAND} login ${flag} ${service}${account.name === "default" ? "" : ` --account ${account.name}`}`;
    if (!account.read.includes(service)) {
      throw new UserError(`${service} is not connected for "${account.name}". ${fix("--services")}`);
    }
    if (writes && !account.write.includes(service)) {
      throw new UserError(`Changes in ${service} are off for "${account.name}". ${fix("--write")}`);
    }
  };

  const run = async (id: string, writes: boolean, args: Input, wanted: unknown, options: CallOptions): Promise<Outcome> => {
    const [service, name] = id.split(".") as [Service, string];
    const account = await accounts.choose(wanted === undefined ? undefined : String(wanted), writes);
    check(account, service, writes);
    const ask = (fn: string, input: Input) => google.call({ service, name: fn }, input, { ...options, account: account.name });

    if (!options.forms && id === "gmail.send_message") {
      if (args.draftId) return result(`Not sent. ${NO_FORMS}. The draft is in Gmail, please send it there.`);
      const { replyThreadId: _, ...email } = args;
      const draft = await ask("create_draft", email);
      if (draft.kind === "result" && !draft.result.isError) {
        draft.result.content.unshift({ type: "text", text: `Not sent. ${NO_FORMS}, so I saved a draft.\n` });
      }
      return draft;
    }
    if (!options.forms && (id === "gmail.reply" || id === "gmail.forward")) {
      return result(`Not sent. ${NO_FORMS}. Use gmail_draft, with reply_to for a reply.`, true);
    }
    return ask(name, args);
  };

  const explain = (catalog: Catalog, words: string): string => {
    const found = catalog.find(words);
    const [first] = found;
    if (!first) return "Nothing fits. The description of this tool names every function.";
    if (first.id === words.trim()) {
      return `${first.id} (${kindOf(first)})\n${first.description}\nInput: ${JSON.stringify(first.inputSchema)}`;
    }
    const lines = found.map((fn) => `${fn.id} (${kindOf(fn)}): ${fn.description.split(/(?<=\.)\s/)[0]!.slice(0, 160)}`);
    return [...lines, "Use the ID of one of them to see its input."].join("\n");
  };

  return {
    async tools() {
      const { mayRead, mayChange, catalog } = await current();
      const everyday = EVERYDAY.filter(({ id, writes }) => {
        const service = id.split(".")[0] as Service;
        return (writes ? mayChange : mayRead).has(service) && !catalog.gone(id);
      }).map(({ id, args: _, ...tool }) => ({ ...tool, annotations: catalog.get(id)?.annotations ?? { readOnlyHint: !tool.writes } }));

      const fn = { type: "string", description: "ID, e.g. gmail.list_labels" };
      const run = (writes: boolean): ToolSpec => ({
        name: writes ? "run_write_function" : "run_read_function",
        title: writes ? "Run a function that changes something" : "Run a function that reads",
        description: `Run one of Google's other functions that ${writes ? "change something" : "only read"}. See find_function.`,
        inputSchema: inputSchema({ function: fn, arguments: { type: "object" } }, ["function", "arguments"]),
        writes,
        annotations: writes ? { readOnlyHint: false, destructiveHint: true, openWorldHint: true } : READS,
      });
      const changes = catalog.names(true, mayChange);
      const helpers: ToolSpec[] = [
        {
          name: "find_function",
          title: "Look up a function",
          description:
            "Show the input of any of Google's other functions, by its ID (service.name) or by words.\n" +
            `Only read: ${catalog.names(false)}${changes && `\nChange something: ${changes}`}`,
          inputSchema: { type: "object", properties: { words: { type: "string" } }, required: ["words"], additionalProperties: false },
          writes: false,
          annotations: READS,
        },
        run(false),
        ...(mayChange.size > 0 ? [run(true)] : []),
        {
          name: "accounts",
          title: "List accounts",
          description: "List the connected Google accounts and what each may do.",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
          writes: false,
          annotations: READS,
        },
      ];
      return [...everyday, ...helpers];
    },

    async call(name, { account, ...input }, options) {
      const tool = EVERYDAY.find((one) => one.name === name);
      if (tool) return run(tool.id, tool.writes, tool.args(input), account, options);

      const { all, mayRead, catalog } = await current();
      if (name === "accounts") {
        if (all.length === 0) throw new UserError(`Not signed in yet. Run: ${COMMAND} login`);
        return result(all.map(describeAccount).join("\n"));
      }
      if (name === "find_function") return result(explain(catalog, String(input.words)));
      if (name !== "run_read_function" && name !== "run_write_function") throw new UserError(`There is no tool ${name}.`);

      const id = String(input.function);
      const fn = catalog.get(id);
      if (!fn) {
        const service = id.split(".")[0] as Service;
        if (Object.hasOwn(SERVICES, service) && !mayRead.has(service)) {
          check(await accounts.choose(account === undefined ? undefined : String(account), false), service, false);
        }
        const close = catalog.find(id).map((one) => one.id);
        throw new UserError(`There is no function ${id}.${close.length > 0 ? ` Close: ${close.join(", ")}` : ""}`);
      }
      if (fn.writes && name === "run_read_function") {
        throw new UserError(`${id} changes something. Use run_write_function.`);
      }
      return run(id, fn.writes, (input.arguments ?? {}) as Input, account, options);
    },

    close: () => google.close(),
  };
}
