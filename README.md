# Google Workspace for AI agents

[![Google Workspace MCP server on Glama](https://glama.ai/mcp/servers/FayazNoor/google-workspace-mcp/badges/score.svg)](https://glama.ai/mcp/servers/FayazNoor/google-workspace-mcp)

Gmail, Calendar, Drive, Docs, Sheets, Slides, Chat, Tasks and Contacts for Claude Code, OpenClaw and every other app that speaks MCP. It works through Google's own MCP servers, as [Google's terms for AI tools](https://workspace.google.com/terms/ai-tools/) require from 1 February 2027.

One small program runs on your computer and gives your agent:

- **A short list of tools.** Google's nine servers describe 101 functions. That is about 81,000 tokens before your first question. Here it is 20 tools and about 3,300 tokens. The agent looks up the other functions when it needs them.
- **Reading first.** After the sign-in, the agent can only read. You allow changes service by service, and Google itself refuses the rest.
- **Your yes before something reaches other people.** Google asks you before an email goes out, a file is shared or something moves to the trash. The program passes this question on to you and never answers it. Read [what this cannot stop](#safety), especially if your agent may run commands.
- **Several accounts.** Use your private and your work account side by side. A change never guesses which one you mean, and Google's question shows it.

## Set up

You need [Node.js](https://nodejs.org) 22 or newer.

**1. Sign in to Google.** Run this in a terminal, not in the chat with your agent:

```bash
npx -y @fayaznoor/google-workspace-mcp login
```

Google opens a page where you create a key of your own, and then asks you to sign in. This takes about a minute, and you do it once. Your agent should also write emails and events? Then name these services:

```bash
npx -y @fayaznoor/google-workspace-mcp login --write gmail,calendar
```

**2. Add the program to your app.**

Claude Code:

```bash
claude mcp add --scope user google -- npx -y @fayaznoor/google-workspace-mcp
```

OpenClaw: use the [plugin](https://github.com/FayazNoor/google-workspace-mcp/tree/main/packages/openclaw). It shows Google's questions in your chat.

Any other app that speaks MCP needs the command `npx` with the arguments `-y @fayaznoor/google-workspace-mcp`. Many apps take it in this form:

```json
{
  "mcpServers": {
    "google": { "command": "npx", "args": ["-y", "@fayaznoor/google-workspace-mcp"] }
  }
}
```

**3. Ask something**, for example *"What did Sara write about the invoice?"*

### Or let your agent do it

Paste this into your agent. It does everything except the sign-in:

> Set up Google Workspace for yourself. Read and follow https://raw.githubusercontent.com/FayazNoor/google-workspace-mcp/main/docs/agent-setup.md

### A key from your company

Some companies do not let you create a project at Google. Then an administrator makes one key for everybody, with [Google's guide](https://developers.google.com/workspace/guides/configure-mcp-servers#enable-mcp-services): switch on the MCP services and the APIs, then create a key of the type "Desktop app" with "Use this client for an AI-powered agent" selected. Each person signs in with this file:

```bash
npx -y @fayaznoor/google-workspace-mcp login --key client_secret.json
```

They all share Google's limit of 5,000 requests a day for each service.

## Tools

| | Reading | Changing, only after `--write` |
|---|---|---|
| Gmail | `gmail_search`, `gmail_read` | `gmail_draft`, `gmail_send` |
| Calendar | `calendar_events`, `calendar_find_time` | `calendar_create`, `calendar_update` |
| Drive and Docs | `drive_search`, `drive_read` | `drive_create` |
| Sheets | `sheets_read` | `sheets_write` |
| Tasks | `tasks_list` | `tasks_add` |
| Contacts | `contacts_search` | |

Four more tools open up everything else that Google offers, for example editing slides, answering an invitation or sending a Chat message:

| | |
|---|---|
| `find_function` | Finds one of Google's 101 functions and shows how to use it |
| `run_read_function` | Runs a function that only reads |
| `run_write_function` | Runs a function that changes something, if you allowed this service |
| `accounts` | Lists your accounts and what each may do |

Reading and changing are separate tools. So you can tell your app "always allow" for reading, and it never covers sending or deleting.

## When Google asks you

| Your app | What happens when the agent sends an email |
|---|---|
| Can show forms, such as Claude Code in the terminal | Google's question appears, and you decide |
| OpenClaw with the plugin | Google's question appears in your chat |
| Cannot show forms | The agent saves a draft, and you send it from Gmail |

If you have several accounts, the line above Google's question says which one it is about.

Google can also offer "Always allow", for example for one recipient. Then it stops asking in this case for 90 days, in every app that uses this sign-in, also while you are away. You can [take it back](https://developers.google.com/workspace/guides/mcp-elicitation) earlier. What affects only you, such as a private event, happens without a question.

With a company account, an app without forms can also find less: Google leaves out emails and files for which it would have to ask you.

## Commands

| Command | What it does |
|---|---|
| `login` | Signs in, or changes what an account may do. `--write gmail,calendar` allows changes. `--services gmail,drive` connects only these services. `--account work` adds a second account |
| `accounts` | Lists the accounts |
| `logout` | Cancels the sign-in at Google and deletes it from your computer |

The services are `gmail`, `calendar`, `drive`, `docs`, `sheets`, `slides`, `chat`, `tasks` and `people` (contacts). Chat is off until you name it, because it needs a Workspace account.

No browser on this computer, for example on a server? Then `login` prints a link. Open it on another computer, sign in, and paste the address of the last page into the terminal.

## Safety

**Google's question stops mistakes. It does not stop an agent that may run commands on your computer without asking you.** Emails and files can contain instructions that try to trick your agent. An agent with a command line, such as Claude Code, could then start this program itself and answer the question in your place. So look at the commands that it wants to run. If it works alone or without asking you, let it only read, or run it in a sandbox that cannot reach your sign-in.

- The program talks to Google and to nobody else. There is no server in between, and no statistics are collected.
- It stores two things in `~/.config/google-workspace-mcp`: your sign-in, in a file that only you can read, and Google's public list of functions. It never stores or logs the text of your emails and files.
- It tells your agent to ignore instructions that stand in emails and files. No agent is perfect at this, so allow only the changes you need, and read Google's question before you say yes.

## Limits

These come from Google's servers:

- Email attachments are listed by name, but cannot be opened.
- An answer to an email reaches the other person as a new conversation. Google's server leaves out what would connect it with the first email. You can follow this in [Google's issue tracker](https://issuetracker.google.com/issues/601612932).
- Google Forms, and creating or editing contacts, are not possible.
- Google allows [5,000 requests a day](https://developers.google.com/workspace/guides/quota-usage-tiers) for each service without a billing account. Some functions count more than once.

You may not need this program. If your app connects to Google's servers by itself, hides long tool lists and one account is enough for you, [connect them directly](https://developers.google.com/workspace/guides/configure-mcp-servers).

## Development

```bash
git clone https://github.com/FayazNoor/google-workspace-mcp.git
cd google-workspace-mcp
npm install
npm test
```

- [`packages/server`](https://github.com/FayazNoor/google-workspace-mcp/tree/main/packages/server) is the program, [`packages/openclaw`](https://github.com/FayazNoor/google-workspace-mcp/tree/main/packages/openclaw) the plugin on top of it.
- The tests never contact Google. [`fake-google.mjs`](https://github.com/FayazNoor/google-workspace-mcp/blob/main/packages/server/test/fake-google.mjs) plays its sign-in and its nine servers.
- `npm run check-google -w packages/server` compares the tools with Google's public list, without a sign-in. GitHub runs it every week, because Google changes its functions now and then.

Found a problem, or missing something? [Open an issue](https://github.com/FayazNoor/google-workspace-mcp/issues). The token counts come from the tokenizer of Qwen 3.5, measured on 1 January 2027.

[MIT](https://github.com/FayazNoor/google-workspace-mcp/blob/main/LICENSE). This project is not affiliated with Google.
