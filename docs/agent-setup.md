# Set up Google Workspace for an AI agent

This page is for you, the AI agent. Your user wants to use Gmail, Calendar, Drive and more through you. You do the setup. Your user does two things: they decide what you may change, and they sign in at Google.

## 1. Ask what you may change

Ask your user: "Should I only read, or also change things? I could write emails (gmail) and events (calendar), for example."

Without a clear answer, take reading only. More can be allowed later.

## 2. Check Node.js

`node --version` must show v22 or newer. If not, ask your user to install it from https://nodejs.org.

## 3. Add the program to your app

Pick the line for the app that you run in:

- **Claude Code:** `claude mcp add --scope user google -- npx -y @fayaznoor/google-workspace-mcp`
- **OpenClaw:** do not use this page. Follow https://github.com/FayazNoor/google-workspace-mcp/tree/main/packages/openclaw
- **Any other app:** add an MCP server that runs as a local command (stdio). Name it `google`, with the command `npx` and the arguments `-y` and `@fayaznoor/google-workspace-mcp`. Look up in the documentation of your app where this belongs, and keep the other servers in the file as they are.

## 4. Let your user sign in

Give your user this command, with the services from step 1, and ask them to run it in their own terminal. Leave out `--write` and the services if you may only read.

```
npx -y @fayaznoor/google-workspace-mcp login --write gmail,calendar
```

Do not run it yourself. Do not ask for the key file, a code, an address from the browser or a password, because all of that would stay in your chat history.

Tell your user what to expect:

1. A page of Google opens. They keep "Desktop app" and "Use this client for an AI-powered agent" selected, agree to the policy, click Continue and download the JSON file.
2. They press Enter in the terminal. The program finds the file in the Downloads folder.
3. They sign in and allow all services that Google lists.

If Google says that the limit for projects is reached, they pick an existing project under "Select Project".

If their company does not let them create a project, its administrator can make the key: https://github.com/FayazNoor/google-workspace-mcp#a-key-from-your-company

For another account, add `--account work` to the command, with any name. Google then asks which account it is, and the key has to be made in that account too.

## 5. Test it

Your app sees the new tools after a restart. Ask your user to restart it, then:

1. Call `accounts`. It shows the account and what it may do.
2. Call `gmail_search` with `{"query": "newer_than:7d", "limit": 1}`.

If a result comes back, the setup is done. Tell your user in two sentences what you can do now, and that Google will ask them before something goes to other people.

## If something goes wrong

| What you see | What to do |
|---|---|
| `Not signed in yet.` | Step 4 is missing, or it ran as another user of the computer |
| `The sign-in for "..." has ended.` | Give your user the command from the message |
| `Changes in ... are off` or `... is not connected` | Ask your user if they want to allow it, and give them the command from the message |
| `Which account: ...?` | Ask your user, and put the name or the address into `account` |
| `Google refuses ...` | Give your user the link from the message. If the key came from their company, its administrator needs it |
| The tools do not appear | Restart the app. Then run `npx -y @fayaznoor/google-workspace-mcp accounts` to see if the program starts |

Anything else: https://github.com/FayazNoor/google-workspace-mcp/issues
