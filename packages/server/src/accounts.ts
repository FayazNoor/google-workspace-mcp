/** The signed-in Google accounts: one file each, readable by the user only. */

import { readFileSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { writePrivate } from "./files.js";
import type { Service } from "./services.js";

export const COMMAND = "npx -y @fayaznoor/google-workspace-mcp";
export const VERSION: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
export const DEFAULT_DIR =
  process.env.GOOGLE_WORKSPACE_MCP_HOME ?? join(homedir(), ".config", "google-workspace-mcp");

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";

/** An error whose message is written for the person who uses the program. */
export class UserError extends Error {}

export interface Account {
  name: string;
  /** The email address. Sign-ins from before version 1.1 do not have it. */
  address?: string;
  /** The user's own key from the Google Cloud console. Only a web key has a fixed address to come back to. */
  client: { id: string; secret: string; redirect?: string };
  /** Services the account may read. */
  read: Service[];
  /** Services the account may change. */
  write: Service[];
  tokens: { access: string; refresh: string; expiresAt: number };
}

/** What a person recognises an account by. */
export const label = ({ name, address }: Pick<Account, "name" | "address">): string => (address ? `${name} (${address})` : name);

/** One line for people and agents. It holds nothing secret. */
export const describeAccount = (account: Account): string =>
  `${label(account)}: reads ${account.read.join(", ")}; changes ${account.write.join(", ") || "nothing"}`;

export interface Accounts {
  /** All accounts whose file can be read. */
  list(): Promise<Account[]>;
  /** One line for each account, also for a damaged one. */
  overview(): Promise<string[]>;
  /** Undefined if there is none with this name, or if its file is damaged. */
  find(name: string): Promise<Account | undefined>;
  /** Picks an account by its name or address. With several accounts, a change needs one of them. */
  choose(wanted: string | undefined, change: boolean): Promise<Account>;
  save(account: Account): Promise<void>;
  /** Deletes the file. Returns false if Google could not be told. */
  remove(name: string): Promise<boolean>;
  /** A valid access token. `force` renews it even if it looks valid. */
  accessToken(name: string, force?: boolean): Promise<string>;
  /** The message for a sign-in that Google no longer accepts. */
  ended(name: string): UserError;
}

/** What Google answers when it hands out or renews a sign-in. */
export interface TokenAnswer {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  id_token?: string;
  error?: string;
  error_description?: string;
}

export async function requestToken(http: typeof fetch, form: Record<string, string>): Promise<TokenAnswer> {
  try {
    const response = await http(TOKEN_URL, {
      method: "POST",
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(20_000),
    });
    return (await response.json()) as TokenAnswer;
  } catch {
    // No connection, or another page answers, such as the login of a hotel network.
    throw new UserError("Google's sign-in service did not answer. Check the internet connection, then try again.");
  }
}

export function openAccounts(dir: string, http: typeof fetch = fetch): Accounts {
  const folder = join(dir, "accounts");
  const renewals = new Map<string, Promise<string>>();

  const fileOf = (name: string): string => {
    if (!/^[\w-]+$/.test(name)) throw new UserError("Use letters, numbers, - and _ for the account name.");
    return join(folder, `${name}.json`);
  };

  const load = async (name: string): Promise<Account> => {
    const file = fileOf(name);
    const text = await readFile(file, "utf8");
    try {
      const account = JSON.parse(text) as Account;
      const complete = account.client.id && account.tokens.refresh && Array.isArray(account.read) && Array.isArray(account.write);
      if (complete) return account;
    } catch {
      // Not JSON, or something is missing in it.
    }
    throw new UserError(`The sign-in file ${file} is damaged. Delete it and sign in again.`);
  };

  const find = async (name: string): Promise<Account | undefined> => {
    fileOf(name);
    return load(name).catch(() => undefined);
  };

  const names = async (): Promise<string[]> => {
    const files = await readdir(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    // Other files can lie here too, such as "default copy.json".
    const found = files.flatMap((file) => file.match(/^([\w-]+)\.json$/)?.[1] ?? []);
    return found.sort((a, b) => Number(b === "default") - Number(a === "default") || a.localeCompare(b));
  };

  const someNames = async (): Promise<string[]> => {
    const all = await names();
    if (all.length === 0) throw new UserError(`Not signed in yet. Run: ${COMMAND} login`);
    return all;
  };

  const save = async (account: Account): Promise<void> => writePrivate(fileOf(account.name), account);

  const ended = (name: string): UserError => {
    const command = name === "default" ? `${COMMAND} login` : `${COMMAND} login --account ${name}`;
    return new UserError(`The sign-in for "${name}" has ended. Run: ${command}`);
  };

  const renew = async (name: string): Promise<string> => {
    const account = await load(name);
    const answer = await requestToken(http, {
      client_id: account.client.id,
      client_secret: account.client.secret,
      grant_type: "refresh_token",
      refresh_token: account.tokens.refresh,
    });
    if (answer.error === "invalid_grant") throw ended(name);
    if (!answer.access_token) {
      throw new UserError(`Google did not renew the sign-in: ${answer.error_description ?? answer.error ?? "no reason given"}`);
    }
    // The user may have signed out or in again in the meantime. That must stay as it is.
    const now = await find(name);
    if (now?.tokens.refresh === account.tokens.refresh) {
      // If it cannot be saved, for example in a read-only container, this call still works and the next one renews again.
      await save({
        ...now,
        tokens: {
          access: answer.access_token,
          refresh: answer.refresh_token ?? account.tokens.refresh,
          expiresAt: Date.now() + (answer.expires_in ?? 0) * 1000,
        },
      }).catch(() => {});
    }
    return answer.access_token;
  };

  return {
    save,
    ended,
    find,
    list: async () => (await Promise.all((await names()).map(find))).filter((account) => account !== undefined),

    async overview() {
      const all = await someNames();
      return Promise.all(all.map((name) => load(name).then(describeAccount, (error: Error) => `${name}: ${error.message}`)));
    },

    async choose(wanted, change) {
      const all = await someNames();
      if (wanted !== undefined && all.includes(wanted)) return load(wanted);
      const known = await Promise.all(all.map(async (name) => (await find(name)) ?? { name, address: undefined }));
      const which = `Which account: ${new Intl.ListFormat("en-GB", { type: "disjunction" }).format(known.map(label))}?`;
      if (wanted !== undefined) {
        const named = known.find(({ address }) => address?.toLowerCase() === wanted.toLowerCase());
        if (!named) throw new UserError(`There is no account "${wanted}". ${which}`);
        return load(named.name);
      }
      if (all.length === 1) return load(all[0]!);
      if (change || !all.includes("default")) throw new UserError(which);
      return load("default");
    },

    async remove(name) {
      const account = await load(name);
      const told = await http(REVOKE_URL, {
        method: "POST",
        body: new URLSearchParams({ token: account.tokens.refresh }),
        signal: AbortSignal.timeout(20_000),
      }).then(
        (response) => response.ok,
        () => false,
      );
      await rm(fileOf(name));
      return told;
    },

    async accessToken(name, force = false) {
      const { tokens } = await load(name);
      if (!force && tokens.expiresAt - Date.now() > 60_000) return tokens.access;
      // Many tools can ask at the same moment. One renewal is enough for all of them.
      const running = renewals.get(name) ?? renew(name).finally(() => renewals.delete(name));
      renewals.set(name, running);
      return running;
    },
  };
}
