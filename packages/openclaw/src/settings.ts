/** The settings of the plugin. Those of 0.x stay valid, but only `enabled` and `readOnly` still have an effect. */

import type { May } from "@fayaznoor/google-workspace-mcp";

export interface Settings {
  services?: Record<string, Record<string, unknown>>;
  [other: string]: unknown;
}

/** An environment variable wins over the config file, e.g. GOOGLE_WORKSPACE_GMAIL_READ_ONLY=true. */
function fromEnvironment(key: string, setting: string): boolean | undefined {
  const value = process.env[`GOOGLE_WORKSPACE_${key}_${setting}`.toUpperCase()];
  if (value === "true" || value === "1") return true;
  return value === "false" || value === "0" ? false : undefined;
}

export function permitsOf({ services = {} }: Settings): May {
  return (service, writes) => {
    // Google's server for contacts is called "people".
    const key = service === "people" ? "contacts" : service;
    const enabled = fromEnvironment(key, "enabled") ?? services[key]?.enabled ?? true;
    const readOnly = fromEnvironment(key, "read_only") ?? services[key]?.readOnly ?? false;
    return enabled === true && !(writes && readOnly === true);
  };
}

/** What is set, but does nothing any more. */
export function unusedSettings({ services = {}, ...others }: Settings): string[] {
  const ofServices = Object.entries(services).flatMap(([name, own]) =>
    Object.keys(own)
      .filter((setting) => setting !== "enabled" && setting !== "readOnly")
      .map((setting) => `services.${name}.${setting}`),
  );
  return [...Object.keys(others), ...ofServices];
}
