/** Signing in: the browser shows Google's page, and the answer comes straight back to this program. */

import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { type Account, type Accounts, requestToken, UserError } from "./accounts.js";
import { scopesFor, type Service } from "./services.js";

/** Google always allows these two. They tell with which address the user signed in. */
const WHO = ["openid", "https://www.googleapis.com/auth/userinfo.email"];

/** The token comes straight from Google, so its signature needs no check. */
function addressIn(idToken = ""): string | undefined {
  try {
    return (JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString()) as { email?: string }).email;
  } catch {
    return undefined;
  }
}

export interface LoginOptions {
  account: string;
  client: Account["client"];
  read: Service[];
  write: Service[];
  accounts: Accounts;
  /** Returns false if this machine has no browser. */
  openBrowser(address: string): Promise<boolean>;
  ask(question: string): Promise<string>;
  http?: typeof fetch;
  waitMs?: number;
}

export async function login(options: LoginOptions): Promise<Account> {
  const { account: name, client, read, write, accounts, http = fetch, waitMs = 5 * 60_000 } = options;
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const scopes = scopesFor(read, write);
  const another = (await accounts.list()).some((one) => one.name !== name);

  const finish = async (answer: URLSearchParams, redirect: string): Promise<Account> => {
    const refusal = answer.get("error");
    if (refusal === "access_denied") throw new UserError("You cancelled the sign-in. Nothing was saved.");
    const tokens = refusal
      ? { error: refusal }
      : await requestToken(http, {
          client_id: client.id,
          client_secret: client.secret,
          code: answer.get("code") ?? "",
          code_verifier: verifier,
          grant_type: "authorization_code",
          redirect_uri: redirect,
        });
    if (!tokens.access_token || !tokens.refresh_token) {
      const reason = tokens.error_description ?? tokens.error ?? "no renewal key";
      throw new UserError(`Google did not finish the sign-in: ${reason}. Nothing was saved.`);
    }

    // Google's page has a box for each permission, and the user can leave some unticked.
    const allowed = tokens.scope?.split(" ") ?? scopes;
    const missing = scopes.filter((scope) => !allowed.includes(scope));
    const refused = [...new Set([...read, ...write])].filter((service) =>
      scopesFor([service], [service]).some((scope) => missing.includes(scope)),
    );
    if (refused.length > 0) {
      throw new UserError(
        `Google did not allow: ${refused.join(", ")}. Nothing was saved. ` +
          "Sign in again and tick every box, or leave services out with --services.",
      );
    }

    const address = addressIn(tokens.id_token);
    const account: Account = {
      name,
      ...(address && { address }),
      client,
      read,
      write,
      tokens: {
        access: tokens.access_token,
        refresh: tokens.refresh_token,
        expiresAt: Date.now() + (tokens.expires_in ?? 0) * 1000,
      },
    };
    await accounts.save(account);
    return account;
  };

  const server = createServer();
  let timer: NodeJS.Timeout | undefined;
  try {
    const redirect = await listen(server, client.redirect);
    const page = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    page.search = new URLSearchParams({
      client_id: client.id,
      redirect_uri: redirect,
      response_type: "code",
      scope: [...WHO, ...scopes].join(" "),
      access_type: "offline",
      prompt: another ? "select_account consent" : "consent",
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    }).toString();

    const fromBrowser = new Promise<Account>((resolve, reject) => {
      server.on("request", (request, response) => {
        const reply = (status: number, text: string, done?: () => void) =>
          response.writeHead(status, { "content-type": "text/plain; charset=utf-8", connection: "close" }).end(text, done);
        const answer = new URL(request.url ?? "/", redirect).searchParams;
        // Any web page can call this address. Only Google's answer knows the state.
        if (answer.get("state") !== state) return void reply(400, "This page does not belong to the sign-in.");
        finish(answer, redirect).then(
          (account) => reply(200, "You are signed in. You can close this tab.", () => resolve(account)),
          (error: Error) => reply(400, error.message, () => reject(error)),
        );
      });
    });
    fromBrowser.catch(() => {}); // Handled below, or not needed when the address is pasted.

    if (await options.openBrowser(page.href)) {
      const tooLate = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new UserError("No answer from the browser. Nothing was saved.")), waitMs);
      });
      return await Promise.race([fromBrowser, tooLate]);
    }

    const pasted = await options.ask(
      `Open this link in a browser and allow the access:\n\n${page.href}\n\n` +
        `The browser then tries to open an address that starts with ${redirect}. It is fine if that page does not load.\n` +
        "Paste the whole address here: ",
    );
    const address = URL.parse(pasted.trim());
    if (address?.searchParams.get("state") !== state) {
      throw new UserError("This address does not belong to this sign-in. Nothing was saved.");
    }
    return await finish(address.searchParams, redirect);
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}

/** Waits for the browser on this machine only. Returns the address that Google sends it to. */
async function listen(server: Server, fixed: string | undefined): Promise<string> {
  const target = fixed ? new URL(fixed) : undefined;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(target ? Number(target.port || 80) : 0, target?.hostname ?? "127.0.0.1", resolve);
  });
  return fixed ?? `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

interface KeyFile {
  type?: string;
  installed?: { client_id?: string; client_secret?: string };
  web?: { client_id?: string; client_secret?: string; redirect_uris?: string[] };
}

/** Reads the key that the user downloaded from the Google Cloud console. */
export async function readKey(file: string): Promise<Account["client"]> {
  const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    throw error.code === "ENOENT" ? new UserError(`There is no file ${file}.`) : error;
  });
  let key: KeyFile = {};
  try {
    key = JSON.parse(text) as KeyFile;
  } catch {
    // Falls through to the message below.
  }
  if (key.type === "service_account") {
    throw new UserError('This is a service account key. Create a "Desktop app" key instead.');
  }
  const { client_id: id, client_secret: secret } = key.installed ?? key.web ?? {};
  if (!id || !secret) throw new UserError("This is not a key file from the Google Cloud console.");
  if (key.installed) return { id, secret };

  const redirect = key.web?.redirect_uris?.find((address) => {
    const url = URL.parse(address);
    return url?.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  });
  if (!redirect) {
    throw new UserError('This web key has no http://localhost address. Create a "Desktop app" key instead.');
  }
  return { id, secret, redirect };
}
