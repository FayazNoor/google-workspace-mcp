/** Google Workspace for OpenClaw: the tools of @fayaznoor/google-workspace-mcp, with Google's questions as prompts of OpenClaw. */

import { randomUUID } from "node:crypto";

import { INSTRUCTIONS, listTools, openWorkspace, type Outcome, type ToolSpec, type Workspace } from "@fayaznoor/google-workspace-mcp";
import { type AnyAgentTool, definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

import { promptFor, type Question } from "./question.js";
import { permitsOf, type Settings, unusedSettings } from "./settings.js";

const PREFIX = "google_";
const ASK_USER = `${PREFIX}ask_user`;
const NAMES = [...listTools(() => true, PREFIX).map((tool) => tool.name), ASK_USER];
/** Questions that nobody answers must not pile up. */
const MOST_QUESTIONS = 50;

type Input = Record<string, unknown>;

export default definePluginEntry({
  id: "openclaw-google-workspace",
  name: "Google Workspace",
  description: "Gmail, Calendar, Drive, Docs, Sheets, Slides, Chat, Tasks and Contacts through Google's own MCP servers.",
  register(api) {
    const settings = (api.pluginConfig ?? {}) as Settings;
    const permits = permitsOf(settings);
    let opened: Promise<Workspace> | undefined;
    const workspace = () => (opened ??= openWorkspace({ prefix: PREFIX, permits }));
    const questions = new Map<string, Question>();

    // OpenClaw does not wait for the list. It gets the one from a moment ago, and at the start one that knows no account.
    let tools = listTools(permits, PREFIX);
    const refresh = async (): Promise<void> => {
      try {
        tools = await (await workspace()).tools();
      } catch (error) {
        api.logger.warn(`Google Workspace: ${(error as Error).message}`);
      }
    };

    const finish = (outcome: Outcome, call: Omit<Question, "form" | "answer">) => {
      if (outcome.kind === "form") {
        const id = randomUUID().slice(0, 8);
        questions.set(id, { ...call, form: outcome.form, account: outcome.account });
        if (questions.size > MOST_QUESTIONS) questions.delete(questions.keys().next().value!);
        const text =
          `Not done yet: Google wants the user's approval first. Call ${ASK_USER} with the id "${id}" now, and the user gets the question. ` +
          "If you do not have this tool, tell the user to add it to tools.allow.";
        return { content: [{ type: "text" as const, text }], details: {} };
      }
      const content = outcome.result.content.map((part) =>
        part.type === "text" || part.type === "image" ? part : { type: "text" as const, text: JSON.stringify(part) },
      );
      // OpenClaw marks a call as failed only if it throws.
      if (outcome.result.isError) throw new Error(content.map((part) => (part.type === "text" ? part.text : "")).join("\n"));
      return { content, details: {} };
    };

    const asTool = (
      { name, title, description, inputSchema }: Pick<ToolSpec, "name" | "title" | "description" | "inputSchema">,
      run: (input: Input, signal?: AbortSignal) => ReturnType<AnyAgentTool["execute"]>,
    ): AnyAgentTool => ({
      name,
      label: title,
      description,
      parameters: inputSchema as AnyAgentTool["parameters"],
      resultContentSource: "network",
      execute: (_callId, input, signal) => run(input as Input, signal),
    });

    const askUser = asTool(
      {
        name: ASK_USER,
        title: "Ask the user",
        description: "Show the user Google's question about an action, and do the action if they agree. The id comes from the tool that was called before.",
        inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
      },
      async ({ id }, signal) => {
        const question = questions.get(String(id));
        if (!question?.answer) throw new Error("The user has not agreed to this.");
        questions.delete(String(id));
        const { tool, input, answer } = question;
        return finish(await (await workspace()).call(tool, input, { forms: true, answer, signal }), question);
      },
    );

    api.registerTool(
      () => {
        void refresh();
        const google = tools.map((spec) =>
          asTool(spec, async (input, signal) => {
            const title = spec.name.startsWith(`${PREFIX}run_`) ? String(input.function) : spec.title;
            return finish(await (await workspace()).call(spec.name, input, { forms: true, signal }), { tool: spec.name, title, input });
          }),
        );
        return [...google, askUser];
      },
      { names: NAMES, optional: true, workspaceAccess: false, promptGuidance: INSTRUCTIONS },
    );

    // The action waits until this prompt is answered. All other hooks have already seen it when it was first called,
    // so this prompt goes first.
    api.on(
      "before_tool_call",
      ({ toolName, params }) => {
        if (toolName !== ASK_USER) return;
        const id = String(params.id);
        const question = questions.get(id);
        if (!question) return { block: true, blockReason: "There is no open question with this id. Call the tool for the action again." };
        // An earlier yes counted for an earlier prompt.
        question.answer = undefined;
        return promptFor(question, (answer) => {
          if (answer) question.answer = answer;
          else questions.delete(id);
        });
      },
      { matcher: [ASK_USER], priority: 100 },
    );

    api.on("gateway_start", refresh);

    const unused = unusedSettings(settings);
    if (api.registrationMode === "full" && unused.length > 0) {
      api.logger.warn(`Google Workspace: these settings have no effect since 1.0: ${unused.join(", ")}. See the README.`);
    }
  },
});
