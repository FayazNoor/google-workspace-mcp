/** Shows Google's approval form as a prompt of OpenClaw, and turns the user's decision into the answer for Google. */

import type { Answer, Form } from "@fayaznoor/google-workspace-mcp";

/** An action that waits for the user's yes. */
export interface Question {
  tool: string;
  title: string;
  input: Record<string, unknown>;
  form: Form;
  /** Set only when the user has agreed. */
  answer?: Answer;
}

/** OpenClaw cuts the text of a prompt at this length. */
const ROOM = 512;

/** The part of Google's form that matters here: one question with a few choices. */
interface KnownForm {
  message?: string;
  requestedSchema?: { properties?: Record<string, { title?: string; enum?: string[]; enumNames?: string[] }> };
}

/** Google writes Markdown, and a prompt shows plain text. */
const plain = (markdown: string): string =>
  markdown
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*/g, "")
    .replace(/\\(?=[^\w\s])/g, "")
    .trim()
    .replace(/\s*\n\s*/g, " · ")
    .replace(/\s+/g, " ");

/** Every value in the input that is an email address. */
function addressesIn(value: unknown): string[] {
  if (typeof value === "string") {
    const parts = value.split(/[,;]/).map((part) => part.trim().match(/^(?:[^<>]*<)?([^\s@<>]+@[^\s@<>]+)>?$/)?.[1]);
    return parts.filter((part) => part !== undefined);
  }
  return value !== null && typeof value === "object" ? [...new Set(Object.values(value).flatMap(addressesIn))] : [];
}

/** Whether somebody who reads this text sees all these addresses in full. */
function shows(text: string, people: string[]): boolean {
  const words = new Set(text.toLowerCase().split(/[\s,;<>()"']+/).map((word) => word.replace(/[.:]+$/, "")));
  return people.every((one) => words.has(one.toLowerCase()));
}

/** What the hook returns to OpenClaw: a prompt, or the reason why there is none. `decided` gets the answer, or nothing after a no. */
export function promptFor({ title, input, form }: Question, decided: (answer?: Answer) => void) {
  const [[key, request] = [], ...otherRequests] = Object.entries(form.inputRequests);
  const { message = "", requestedSchema } = (request?.params ?? {}) as KnownForm;
  const [[field, choice] = [], ...otherFields] = Object.entries(requestedSchema?.properties ?? {});
  if (!key || !field || !choice?.enum?.includes("ALLOW_ONCE") || otherRequests.length > 0 || otherFields.length > 0) {
    return { block: true, blockReason: "Google asks something that OpenClaw cannot show. The user has to do this in Google itself." };
  }

  // Google lists the narrowest permission first, for example "for this recipient" before "for this tool".
  const always = choice.enum.findIndex((value) => value.endsWith("_ALWAYS"));
  const note = always < 0 ? "" : ` "Always" means: ${choice.enumNames?.[always] ?? choice.enum[always]}.`;
  const room = ROOM - note.length;
  const cut = (text: string): string => (text.length > room ? `${text.slice(0, room - 1)}…` : text);

  const people = addressesIn(input);
  let text = cut(plain(`${message} ${choice.title ?? ""}`));
  if (!shows(text, people)) {
    text = cut(`${people.length} ${people.length === 1 ? "person" : "people"}: ${people.join(", ")}. ${text}`);
  }
  if (!shows(text, people)) {
    return { block: true, blockReason: `A prompt cannot show all ${people.length} people. Try again with fewer at a time.` };
  }

  const answerWith = (value: string): Answer => ({
    inputResponses: { [key]: { action: "accept", content: { [field]: value } } },
    requestState: form.requestState,
  });
  return {
    requireApproval: {
      title: `Google asks: ${title}`,
      description: text + note,
      allowedDecisions: ["allow-once" as const, ...(always < 0 ? [] : ["allow-always" as const]), "deny" as const],
      timeoutReason: "The user has not answered yet. The question stays open: ask again with the same id when they are back.",
      onResolution: (decision: string) => {
        if (decision === "allow-once") decided(answerWith("ALLOW_ONCE"));
        if (decision === "allow-always" && always >= 0) decided(answerWith(choice.enum![always]!));
        if (decision === "deny") decided();
      },
    },
  };
}
