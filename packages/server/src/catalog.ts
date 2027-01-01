/** Google's list of functions. It changes now and then, so it is asked for once a day. */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { Tool, ToolAnnotations } from "@modelcontextprotocol/client";

import { writePrivate } from "./files.js";
import type { Service } from "./services.js";

const DAY = 86_400_000;
/** Google's terms allow to keep technical information for this long. */
const KEEP = 30 * DAY;
/** An app waits for this list when it starts the program, and some give up after ten seconds. */
const PATIENCE = 5_000;
/** A server that does not answer in time is left alone for this long, also by the next start of the program. */
const PAUSE = 10 * 60_000;
const NO_ANSWER = new Error("No answer");

export interface GoogleFunction {
  /** Service and function, for example `gmail.send_message`. */
  id: string;
  service: Service;
  name: string;
  description: string;
  inputSchema: Tool["inputSchema"];
  writes: boolean;
  /** Google's hints for apps, for example whether the function deletes something. */
  annotations?: ToolAnnotations;
}

export interface Catalog {
  get(id: string): GoogleFunction | undefined;
  /** The one function that is named here, or the five that fit the words best. */
  find(words: string): GoogleFunction[];
  /** True if Google answered for this service, but without this function. */
  gone(id: string): boolean;
  /** All names in one line, either of those that change something or of those that only read. */
  names(writes: boolean, among?: Set<Service>): string;
}

/** `at` is the time of the last answer, or 0. `late` is the last time that the server did not answer. */
type Saved = Partial<Record<Service, { at: number; tools: Omit<GoogleFunction, "id" | "service">[]; late?: number }>>;

/** Everything that is not such a list counts as nothing. */
async function readSaved(file: string): Promise<Saved> {
  try {
    const found = Object.entries(JSON.parse(await readFile(file, "utf8")) as Saved);
    return Object.fromEntries(found.filter(([, one]) => Array.isArray(one.tools) && typeof one.at === "number"));
  } catch {
    return {};
  }
}

export async function loadCatalog(
  dir: string,
  services: Service[],
  list: (service: Service) => Promise<Tool[]>,
  now: () => number = Date.now,
): Promise<Catalog> {
  const file = join(dir, "functions.json");
  const saved = await readSaved(file);
  const due = services.filter((service) => {
    const { at = 0, late = 0 } = saved[service] ?? {};
    return now() - at >= DAY && now() - late >= PAUSE;
  });

  await Promise.all(
    due.map(async (service) => {
      try {
        const late = new Promise<never>((_, reject) => void setTimeout(reject, PATIENCE, NO_ANSWER).unref());
        const answer = await Promise.race([list(service), late]);
        const tools = answer.map(({ name, description = "", inputSchema, annotations: { title: _, ...hints } = {} }) => {
          return { name, description, inputSchema, writes: hints.readOnlyHint !== true, annotations: hints };
        });
        saved[service] = { at: now(), tools };
      } catch (error) {
        // One server is down. Its older list still helps, unless it is too old to be kept.
        if (now() - (saved[service]?.at ?? 0) >= KEEP) delete saved[service];
        if (error === NO_ANSWER) saved[service] = { ...(saved[service] ?? { at: 0, tools: [] }), late: now() };
      }
    }),
  );
  // If this fails, the next start asks Google again. That is no reason to stop.
  if (due.length > 0) await writePrivate(file, saved).catch(() => {});

  const functions = services.flatMap((service) =>
    (saved[service]?.tools ?? []).map((tool): GoogleFunction => ({ ...tool, service, id: `${service}.${tool.name}` })),
  );
  const byId = new Map(functions.map((one) => [one.id, one]));

  return {
    get: (id) => byId.get(id),
    gone: (id) => !byId.has(id) && (saved[id.split(".")[0] as Service]?.at ?? 0) > 0,

    find(words) {
      const exact = byId.get(words.trim());
      if (exact) return [exact];
      const given = new Set(words.split(/[\s,.]+/));
      const named = functions.filter(({ name }) => given.has(name));
      if (named.length === 1) return named;
      const wanted = words.toLowerCase().match(/[a-z0-9]+/g) ?? [];
      const score = ({ id, description }: GoogleFunction): number => {
        const parts = id.split(/[._]/);
        const text = description.toLowerCase();
        return wanted.reduce((sum, word) => sum + (parts.includes(word) ? 10 : id.includes(word) ? 5 : text.includes(word) ? 1 : 0), 0);
      };
      return functions
        .map((one) => ({ one, score: score(one) }))
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5)
        .map(({ one }) => one);
    },

    names: (writes, among = new Set(services)) =>
      services
        .filter((service) => among.has(service))
        .map((service) => {
          const own = functions.filter((one) => one.service === service && one.writes === writes);
          return own.length > 0 ? `${service}: ${own.map((one) => one.name).join(", ")}` : "";
        })
        .filter(Boolean)
        .join("; "),
  };
}
