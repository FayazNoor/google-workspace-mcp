/** Asks a person before a change. The agent cannot answer the prompt. */

/** OpenClaw cuts the text of an approval prompt at this length. */
const PROMPT_LENGTH = 512;

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** Everybody in `people` is shown, or the call is blocked. `details` come last and may be cut. */
export function askPerson(prompt: {
  title: string;
  action: string;
  people?: { list: string[]; noun: string };
  details?: string;
}) {
  const { list = [], noun = "" } = prompt.people ?? {};
  const count = `${list.length} ${noun}${list.length === 1 ? "" : "s"}`;
  const shown = oneLine(`${prompt.action}${list.length > 0 ? ` ${count}: ${list.join(", ")}.` : ""}`);
  if (shown.length > PROMPT_LENGTH) {
    return {
      block: true,
      blockReason: `An approval prompt cannot show all ${count}. Try again with fewer people at a time.`,
    };
  }
  return {
    requireApproval: {
      title: prompt.title,
      description: oneLine(`${shown} ${prompt.details ?? ""}`).slice(0, PROMPT_LENGTH),
      allowedDecisions: ["allow-once" as const, "deny" as const],
    },
  };
}

/** For text that the agent chose and that must not push the rest out of the prompt. */
export function shorten(text: unknown): string {
  const line = oneLine(String(text ?? ""));
  return line.length > 100 ? `${line.slice(0, 99)}…` : line;
}
