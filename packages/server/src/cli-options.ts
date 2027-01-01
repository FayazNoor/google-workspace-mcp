/** What a sign-in asks for, and where the user gets the key for it. */

import { type Account, UserError } from "./accounts.js";
import { type Service, SERVICES, USUAL } from "./services.js";

/** Google's page for a personal key: desktop app, marked for an AI agent. */
const KEY_PAGE =
  "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true";

/** A key belongs to the account it is made in. The browser opens the first account, so for another one Google has to ask. */
export const keyPage = (another: boolean): string =>
  another ? `https://accounts.google.com/AccountChooser?${new URLSearchParams({ continue: KEY_PAGE })}` : KEY_PAGE;

function parse(list: string): Service[] {
  const names = list.split(",").map((name) => name.trim()).filter(Boolean);
  const unknown = names.filter((name) => !Object.hasOwn(SERVICES, name));
  if (unknown.length > 0) {
    throw new UserError(`Unknown service: ${unknown.join(", ")}. Services: ${Object.keys(SERVICES).join(", ")}`);
  }
  return names as Service[];
}

/** Signing in again adds to what the account had, so `--write calendar` does not take away Gmail. */
export function rightsFor(
  options: { services?: string; write?: string },
  before: Account | undefined,
): { read: Service[]; write: Service[] } {
  const write = [...new Set([...(before?.write ?? []), ...parse(options.write ?? "")])];
  const readOnly = write.filter((service) => SERVICES[service].write.length === 0);
  if (readOnly.length > 0) throw new UserError(`${readOnly.join(", ")} can only be read.`);

  const read = [...(before?.read ?? []), ...(options.services === undefined ? (before ? [] : USUAL) : parse(options.services))];
  return { read: [...new Set([...read, ...write])], write };
}
