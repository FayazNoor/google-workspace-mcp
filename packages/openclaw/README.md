# Google Workspace for OpenClaw

Gmail, Calendar, Drive, Docs, Sheets, Slides, Chat, Tasks and Contacts for your [OpenClaw](https://openclaw.ai) agent. The plugin uses Google's own MCP servers, as [Google's terms for AI tools](https://workspace.google.com/terms/ai-tools/) require from 1 February 2027. Versions 0.x do not.

You do not use OpenClaw? The same tools work in every app that speaks MCP: [@fayaznoor/google-workspace-mcp](https://www.npmjs.com/package/@fayaznoor/google-workspace-mcp).

## Set up

**1. Install the plugin.**

```bash
openclaw plugins install @fayaznoor/openclaw-google-workspace
```

**2. Sign in to Google.** Do this on the computer where the OpenClaw gateway runs, and as the same user.

```bash
npx -y @fayaznoor/google-workspace-mcp login --write gmail,calendar
```

The command opens Google's page for your own key and then the sign-in. Nothing secret goes through the chat. Without `--write`, the agent can only read. You can allow more services later by running the command again.

**3. Allow the tools.** Add the plugin to `openclaw.json`:

```json
{
  "tools": { "alsoAllow": ["openclaw-google-workspace"] }
}
```

To allow them for one agent only, put this under `agents.entries.<agent>.tools`. If you use `tools.allow`, add the plugin there instead.

Then ask your agent: *"What is in my inbox today?"*

## When the agent wants to send something

Google asks you before an email or an invitation goes to somebody else, before a file is shared, and before something moves to the trash. OpenClaw shows you Google's question in the chat where you gave the order:

> **Google asks: Send an email**
> Invoice · To: sara@example.com · I will bring the signed copy.
> `Allow once` `Always` `Deny`

- For an email or a new event, the prompt first shows everybody who gets it, in full. For everything else it shows all of Google's text. If that does not fit into a prompt, there is none, and nothing happens.
- "Always" means the smallest permission that Google offers, for example for this recipient only. The prompt says which one. It counts for every app that uses this sign-in, and it ends after 90 days. You can [take it back](https://developers.google.com/workspace/guides/mcp-elicitation) at any time.
- Agents that run on a schedule cannot show a prompt. They can read, save drafts, and do what you have allowed with "Always".
- What affects only you happens without a question, for example a private event or an email to yourself.

**This does not stop an agent that may run commands on the gateway's computer without asking you.** If an email tricks such an agent, it could answer Google's question in your place. Give the tools that change something only to agents without `exec`, or let OpenClaw ask you before commands run.

## Settings

Everything is on by default, within the rights of your sign-in. You can turn off a service, or its changes, for OpenClaw:

```json
{
  "plugins": {
    "entries": {
      "openclaw-google-workspace": {
        "enabled": true,
        "config": {
          "services": {
            "drive": { "readOnly": true },
            "contacts": { "enabled": false }
          }
        }
      }
    }
  }
}
```

The services are `gmail`, `calendar`, `drive`, `docs`, `sheets`, `slides`, `chat`, `tasks` and `contacts`. Documents, tables and slides are also files in Drive, so turn off `drive` as well if an agent must not read them. Environment variables win over the file, for example `GOOGLE_WORKSPACE_DRIVE_READ_ONLY=true` or `GOOGLE_WORKSPACE_CONTACTS_ENABLED=false`.

Several Google accounts work side by side: run the `login` command again with `--account work`. A prompt then begins with the account it is about, for example "Account: work (sara@company.com)".

## Coming from version 0.x

1. Stop the gateway, run `openclaw plugins update openclaw-google-workspace`, and start the gateway again.
2. Sign in once with the command above. Google wants a key that is marked for AI agents, so the old one does not work here.
3. If you allowed single tools by name, look at the new names:

| Before | Now |
|---|---|
| `google_gmail_list_unread`, `google_gmail_list_by_label` | `google_gmail_search` with `is:unread` or `label:name` |
| `google_gmail_get_attachment` | not possible with Google's servers |
| `google_calendar_list_events`, `google_calendar_find_next_meeting` | `google_calendar_events` |
| `google_calendar_create_event`, `google_calendar_update_event` | `google_calendar_create`, `google_calendar_update` |
| `google_calendar_delete_event`, `google_tasks_complete` | `google_run_write_function` |
| `google_drive_read_file`, `google_drive_create_file` | `google_drive_read`, `google_drive_create` |
| `google_drive_list_files` | `google_drive_search`, or `google_run_read_function` |
| `google_contacts_get` | `google_contacts_search` |
| `google_tasks_create` | `google_tasks_add` |
| `google_workspace_begin_auth` and the other two | the `login` command |
| | `google_ask_user` is new. Without it, nothing can be approved |

Your old settings stay valid. Only `enabled` and `readOnly` still have an effect, and the log names the others. Contacts, tasks and sheets were off before and are on now. Turn off what your agent should not see, or sign in with `--services gmail,calendar,drive`. When everything works, delete the old files (`credentialsPath` and `tokenPath`) and remove the old access in [your Google account](https://myaccount.google.com/connections).

Your company has Google's [internal-use exception](https://developers.google.com/workspace/guides/quota-usage-tiers)? Then you can stay on version 0.4, which calls Google's APIs directly.

## Limits

- Email attachments are listed by name, but cannot be opened. Google's server does not offer it.
- An answer to an email reaches the other person as a new conversation. Google's server leaves out what would connect it with the first email. You can follow this in [Google's issue tracker](https://issuetracker.google.com/issues/601612932).
- Google Forms, and creating or editing contacts, are not possible.
- Google allows [5,000 requests a day](https://developers.google.com/workspace/guides/quota-usage-tiers) for each service without a billing account. Some functions count more than once.

Questions and problems: [GitHub issues](https://github.com/FayazNoor/google-workspace-mcp/issues). License: MIT.
