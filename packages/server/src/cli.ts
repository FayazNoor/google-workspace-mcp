#!/usr/bin/env node
/** Serves the tools to the app that starts this program. With a command, it manages the accounts. */

import { spawn } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import { serveStdio } from "@modelcontextprotocol/server/stdio";

import { type Account, COMMAND, DEFAULT_DIR, describeAccount, openAccounts, UserError } from "./accounts.js";
import { keyPage, rightsFor } from "./cli-options.js";
import { login, readKey } from "./login.js";
import { createServer } from "./server.js";
import { openWorkspace } from "./workspace.js";

const HELP = `Google Workspace for AI agents

Without a command, it waits for the app that started it, for example after:
  claude mcp add google -- ${COMMAND}

Commands:
  login     Sign in to a Google account
              --account NAME    a name for the account, "default" if left out
              --services a,b    only these services (default: all except chat)
              --write a,b       services the agent may change (default: none)
              --key FILE        the key file from the Google Cloud console
  logout    Cancel the sign-in and delete it
              --account NAME
  accounts  List the accounts and what each may do

Services: gmail, calendar, drive, docs, sheets, slides, chat, tasks, people`;

const accounts = openAccounts(DEFAULT_DIR);

/** Without a terminal nobody could answer, and the program would wait forever. */
function needPerson(): void {
  if (process.stdin.isTTY) return;
  const command = [COMMAND, ...process.argv.slice(2)].join(" ");
  throw new UserError(`Signing in needs a person in a terminal. An agent asks its user to run: ${command}`);
}

async function ask(question: string): Promise<string> {
  needPerson();
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await terminal.question(question);
  } finally {
    terminal.close();
  }
}

/** Returns false if nobody sits in front of this machine. */
async function openBrowser(address: string): Promise<boolean> {
  const noScreen = process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
  if (process.env.SSH_CONNECTION || noScreen) return false;
  const [command, ...before] =
    process.platform === "darwin"
      ? ["open"]
      : process.platform === "win32"
        ? ["rundll32", "url.dll,FileProtocolHandler"]
        : ["xdg-open"];
  const opened = await new Promise<boolean>((resolve) => {
    const child = spawn(command!, [...before, address], { stdio: "ignore", detached: true });
    child.once("error", () => resolve(false));
    child.once("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
  if (opened) console.log(`Google's page opens in your browser. If it does not, open this link:\n${address}\n`);
  return opened;
}

async function newestKeyFile(): Promise<string> {
  const folder = join(homedir(), "Downloads");
  const names = (await readdir(folder).catch(() => [])).filter((name) => /^client_secret.*\.json$/.test(name));
  const files = await Promise.all(
    names.map(async (name) => ({ path: join(folder, name), changed: (await stat(join(folder, name))).mtimeMs })),
  );
  const newest = files.sort((a, b) => b.changed - a.changed)[0];
  if (!newest) throw new UserError(`There is no client_secret file in ${folder}. Run login again with --key FILE.`);
  return newest.path;
}

/** Leads the user to Google's page for a key of their own. */
async function newKey(): Promise<Account["client"]> {
  needPerson();
  const another = (await accounts.list()).length > 0;
  const page = keyPage(another);
  console.log(`First you create a key of your own at Google. You do this once for each Google account.
${another ? "Google asks you for the account first. Choose the one that you want to add.\n" : ""}
  1. Keep "Desktop app" and "Use this client for an AI-powered agent" selected.
  2. Agree to Google's policy and click Continue.
  3. Click "Download JSON".

If Google says that you have reached your limit for projects, pick an existing one under "Select Project".
If your company does not let you create a project, its administrator can make the key:
https://github.com/FayazNoor/google-workspace-mcp#a-key-from-your-company
`);
  if (!(await openBrowser(page))) console.log(`Open this page in a browser:\n${page}\n`);
  const typed = await ask("Press Enter when the file is in your Downloads folder, or type where it is: ");
  const path = typed.trim().replace(/^(['"])(.*)\1$/, "$2").replace(/^~(?=\/)/, homedir()) || (await newestKeyFile());
  const client = await readKey(path);
  console.log(`The key from ${basename(path)} is saved with your sign-in. You can delete this file.\n`);
  return client;
}

/** Stdout belongs to the protocol here, so nothing else may write to it. */
async function serve(): Promise<void> {
  const workspace = await openWorkspace();
  serveStdio(() => createServer(workspace), {
    // The library's own messages can quote an email. Only messages written for the user are shown.
    onerror: (error) => error instanceof UserError && console.error(error.message),
  });
  // The app has gone. A connection to Google that hangs must not keep this program running.
  process.stdin.once("end", () => setTimeout(() => process.exit(), 1_000).unref());
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      account: { type: "string" },
      services: { type: "string" },
      write: { type: "string" },
      key: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, ...rest] = positionals;
  if (values.help || (command === undefined && process.stdin.isTTY)) return console.log(HELP);
  if (command === undefined) return serve();

  switch (rest.length === 0 ? command : positionals.join(" ")) {
    case "login": {
      const name = values.account ?? "default";
      const before = await accounts.find(name);
      const rights = rightsFor(values, before);
      const client = values.key ? await readKey(values.key) : (before?.client ?? (await newKey()));
      const account = await login({ account: name, client, ...rights, accounts, openBrowser, ask });
      console.log(`\nSigned in. ${describeAccount(account)}`);
      return console.log("If your AI app is running, restart it, so that it sees the change.");
    }
    case "logout": {
      const { name } = await accounts.choose(values.account, true);
      const told = await accounts.remove(name);
      console.log(`Signed out of "${name}" and deleted its file.`);
      if (!told) {
        console.log("Google could not be reached. Remove the access yourself: https://myaccount.google.com/connections");
      }
      return;
    }
    case "accounts": {
      return console.log((await accounts.overview()).join("\n"));
    }
    default:
      throw new UserError(`Unknown command: ${positionals.join(" ")}. Run with --help to see the commands.`);
  }
}

main().catch((error: Error & { code?: string }) => {
  // Mistakes by the user get one line. Everything else keeps its stack, so that it can be reported.
  const expected = error instanceof UserError || error.code?.startsWith("ERR_PARSE_ARGS");
  console.error(expected ? error.message : error);
  process.exitCode = 1;
});
