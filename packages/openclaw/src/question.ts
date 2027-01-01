/** Shows Google's approval form as a prompt of OpenClaw, and turns the user's decision into the answer for Google. */

import type { Answer, Form } from "@fayaznoor/google-workspace-mcp";

/** An action that waits for the user's yes. */
export interface Question {
  tool: string;
  title: string;
  input: Record<string, unknown>;
  form: Form;
  /** Set if the user has several accounts. */
  account?: string;
  /** Set only when the user has agreed. */
  answer?: Answer;
}

/** OpenClaw cuts the text of a prompt at this length. */
const ROOM = 512;
/** With less of Google's text than this, the user would not know what the action is about. */
const LEAST = 80;

/**
 * The tools whose input names everybody who gets something. These names come first, so the rest may be cut.
 * For every other action the input does not say it all, for example when a draft is sent by its ID.
 * There the user sees all of Google's text, or there is no prompt.
 */
const PEOPLE: Record<string, string[]> = {
  google_gmail_send: ["to", "cc", "bcc"],
  google_calendar_create: ["guests"],
};

/** Google wants plain addresses. Everything else could show the user one person and reach another. */
const ADDRESS = /^[^\s@<>()[\]",:;\\]+@[^\s@<>()[\]",:;\\]+$/;

/** The part of Google's form that matters here: one question with a few choices. */
interface KnownForm {
  message?: string;
  requestedSchema?: { properties?: Record<string, { title?: string; enum?: string[]; enumNames?: string[] }> };
}

const unescape = (markdown: string): string => markdown.replace(/\\(?=[!-/:-@[-`{-~])/g, "");

/**
 * Links that only Google can write here, because it escapes every "]" that comes from a person.
 * A "[" in the middle of a title moves to its start. That is only a matter of looks.
 */
const LINK = /\[((?:\\.|[^[\]\\])*)\]\(https:\/\/(?:calendar\.google\.com\/calendar\/event\?eid=[\w-]+|contacts\.google\.com\/([^\s()]+))\)/g;

/** Google writes Markdown, and addresses that cannot be clicked. A prompt shows plain text, and no address gets lost. */
const plain = (markdown: string): string =>
  unescape(
    markdown
      .replace(/\uff20/g, "@")
      .replace(/\u2060/g, "")
      .replace(LINK, (_, text: string, address?: string) => (address && address !== unescape(text) ? `${text} (${address})` : text))
      .replace(/\*\*/g, ""),
  )
    .trim()
    .replace(/\s*\n\s*/g, " · ")
    .replace(/\s+/g, " ");

const refuse = (blockReason: string) => ({ block: true, blockReason });

/** What the hook returns to OpenClaw: a prompt, or the reason why there is none. `decided` gets the answer, or nothing after a no. */
export function promptFor({ tool, title, input, form, account }: Question, decided: (answer?: Answer) => void) {
  const [[key, request] = [], ...otherRequests] = Object.entries(form.inputRequests);
  const { message = "", requestedSchema } = (request?.params ?? {}) as KnownForm;
  const [[field, choice] = [], ...otherFields] = Object.entries(requestedSchema?.properties ?? {});
  if (!key || !field || !choice?.enum?.includes("ALLOW_ONCE") || otherRequests.length > 0 || otherFields.length > 0) {
    return refuse("Google asks something that OpenClaw cannot show. The user has to do this in Google itself.");
  }

  // Google lists the narrowest permission first, for example "for this recipient" before "for this tool".
  const always = choice.enum.findIndex((value) => value.endsWith("_ALWAYS"));
  const note = always < 0 ? "" : ` "Always" means: ${choice.enumNames?.[always] ?? choice.enum[always]}.`;

  const lists = (PEOPLE[tool] ?? []).map((name) => ({ name, people: (input[name] ?? []) as string[] })).filter(({ people }) => people.length > 0);
  const everybody = lists.flatMap(({ people }) => people);
  if (!everybody.every((one) => ADDRESS.test(one))) return refuse("Use plain email addresses, for example sara@example.com.");
  const list = lists.map(({ name, people }) => `${name[0]!.toUpperCase()}${name.slice(1)}: ${people.join(", ")} · `).join("");

  const text = plain(`${message} ${choice.title ?? ""}`);
  const from = account ? `Account: ${account} · ` : "";
  // Google's own text often begins with the same people. Then they need not stand there twice.
  const start = from + (text.startsWith(list) ? "" : list);
  const room = ROOM - start.length - note.length;
  if (text.length > room && everybody.length === 0) {
    return refuse(
      "Google's question is too long for a prompt, so the user could not check it. For an email, use google_gmail_send. Anything else the user has to do in Google itself.",
    );
  }
  if (text.length > room && ROOM - from.length - list.length - note.length < LEAST) {
    return refuse(`A prompt cannot show all ${everybody.length} people. Try again with fewer at a time.`);
  }

  const answerWith = (value: string): Answer => ({
    inputResponses: { [key]: { action: "accept", content: { [field]: value } } },
    requestState: form.requestState,
  });
  return {
    requireApproval: {
      title: `Google asks: ${title}`,
      description: start + (text.length > room ? `${text.slice(0, room - 1)}…` : text) + note,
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
