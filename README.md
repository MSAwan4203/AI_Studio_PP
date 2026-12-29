<p align="center">
  <img src="assets/readme-header.png" alt="AI Studio++ — Memory, Skills, Local Tools & Read-Only MCP for Google AI Studio" width="760" />
</p>

# AI Studio++

**AI Studio++** is a browser extension and local companion workspace for [Google AI Studio](https://aistudio.google.com). Pair it once, then simply open Google AI Studio, pick **any model**, and start chatting — your memories, reusable skills, local workspace tools, and read-only MCP integrations work automatically without needing a Gemini API key.

---

## What You Can Do

- **Zero-Click Workflow on Google AI Studio (Any Model)** — Once paired, opening `aistudio.google.com` or starting a new chat automatically syncs your memories, active preset, skills, and available tools into System Instructions and enables Auto-Loop. Works with whichever model you select inside AI Studio, with no Gemini API key required.
- **Read-Only MCP Connections (GitHub, Sentry, Cloudflare & Custom)** — Connect hosted or local MCP servers with **Strict Read-Only Mode** enabled by default. All write, edit, create, delete, merge, and deploy actions are automatically blocked, while safe read-only queries run hands-free inside your chat.
- **Auto-Saved Memories Over Time** — As you chat, the model automatically saves durable preferences, tech stack details, and recurring project facts to your local Memory library and brings them into future chats.
- **Custom & Auto-Reusable Skills** — Ask the model to build a custom skill for any workflow (e.g., *"Create a reusable skill for PR security reviews"*), or let it capture repeatable multi-step workflows into reusable skills automatically. Trigger any skill anytime with `/skill-name` or manage them in the Side Panel.
- **Confined Local Workspace & Optional Side Panel Chat** — Let AI inspect files inside a directory you choose, run approved shell commands, or optionally add a `GEMINI_API_KEY` to `.env` to chat directly from the browser Side Panel or the local Workspace Console.

---

## Quick Start (5 Minutes)

### Prerequisites

- **Node.js 20+** and **npm**
- **Google Chrome** or **Microsoft Edge** (desktop)

### 1. Install dependencies & configure environment

```bash
npm install
cp .env.example .env
```

In `.env`:
- Leave `GEMINI_API_KEY=` blank for **100% keyless mode** on `aistudio.google.com`. (Add a Gemini API key only if you also want to use the Side Panel chat or local Playground.)
- Optionally set `AISTUDIO_SHELL_ROOT=/path/to/your/project` to choose which folder local workspace tools can access (defaults to the current directory).
- Optionally set a fixed `AISTUDIO_BACKEND_TOKEN=your-secret-token` so you only have to paste the pairing token once even after restarting your computer.

### 2. Start the local companion backend

Choose one of the two local server modes:

- **Headless backend** (default `http://127.0.0.1:3456`):

  ```bash
  npm run backend
  ```

- **Local Workspace Console + backend** (default `http://127.0.0.1:3000`, with a visual dashboard for managing MCP servers and testing tools):

  ```bash
  npm run dev
  ```

Keep this terminal running in the background. Both commands bind to `127.0.0.1` by default and print your active **URL** and **Pairing token** on startup.

### 3. Build & load the browser extension

In a second terminal:

```bash
npm run build:chrome
```

*(For Microsoft Edge, you can also run `npm run build:edge` and load `dist/edge-mv3`.)*

1. Open `chrome://extensions` in Chrome (or `edge://extensions` in Edge).
2. Turn on **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select the `dist/chrome-mv3` folder inside this repository.
4. Pin **AI Studio++** to your toolbar and click its icon to open the Side Panel.

### 4. Pair once

1. In the AI Studio++ Side Panel, open **Settings → Local Backend**.
2. Set **Backend URL** to match the command you started in Step 2:
   - `http://127.0.0.1:3456` if you ran `npm run backend`
   - `http://127.0.0.1:3000` if you ran `npm run dev`
3. Paste the **Pairing token** printed in your backend terminal.
4. Click **Save & Connect**.

That's it — you don't need to repeat setup for future chats.

---

## Everyday Workflow (Zero-Click)

1. Go to [https://aistudio.google.com](https://aistudio.google.com).
2. Pick **any model** in Google AI Studio's model selector.
3. Start chatting normally.

Behind the scenes, AI Studio++ automatically:
- Keeps **System Instructions** synced with your memories, active preset, skills, and connected read-only tools whenever you open a new chat (and leaves System Instructions untouched if you wrote your own custom instructions).
- Watches for tool calls when a response finishes and runs read-only workspace tools, **Strict Read-Only MCP** queries, memory saves, and skill creation automatically.
- Pauses with a clear **Approve & Send Back** bar if a model ever requests a file write, shell command, or write-capable MCP action.

You can toggle **Auto Sync** or **Auto-Loop** at any time from the compact bar at the bottom of the AI Studio page.

---

## Connecting Read-Only MCP Servers (GitHub, Sentry, Cloudflare & Custom)

AI Studio++ ships with 1-click Read-Only presets in both the **Side Panel** (**Settings → Local Backend → Read-Only MCP Servers**) and the **Local Workspace Console** (**MCP Servers** tab).

### Using the UI Presets (Easiest)

1. Open **Settings → Local Backend** in the Side Panel (or **MCP Servers** in the Workspace Console).
2. Click one of the presets:
   - **GitHub (Read-Only)** — Inspect repositories, PRs, issues, commits, and code search. Paste a **read-only** Personal Access Token (`Authorization: Bearer ghp_...`).
   - **Sentry (Read-Only)** — Query issues, stack traces, events, and projects. Paste a **read-only** Sentry auth token (`Authorization: Bearer sntrys_...`).
   - **Cloudflare (Read-Only)** — Search Cloudflare docs or connect a Cloudflare Observability / Workers MCP URL with a read-only API token.
   - **Custom MCP (Read-Only)** — Connect any custom HTTP MCP endpoint or local `stdio` (`npx` / CLI) MCP server.
3. Keep **Strict Read-Only Mode** checked (on by default) and click **Register Server**.

### How Strict Read-Only Mode Protects You

When **Strict Read-Only Mode** is enabled on an MCP server:
- Every tool advertised by the server is checked against strict read-only rules before it is ever shown to the model.
- Any tool that creates, updates, deletes, merges, pushes, resolves, deploys, or runs arbitrary commands — or has an unrecognized action name — is **filtered out and blocked** both during discovery and at execution time.
- The server status shows how many read-only tools are active and how many write tools were blocked.
- Because only read-only actions remain, the model can query GitHub, Sentry, Cloudflare, and your custom MCPs automatically without interrupting you for every read.
- For defense in depth, **always issue read-only scoped tokens** from GitHub, Sentry, and Cloudflare as well.

### Persisting MCP Servers Locally

Servers you add through the UI are automatically saved to `.aistudio-mcp-servers.json` in your backend directory (or the path set in `AISTUDIO_MCP_SERVERS_FILE`) so they reconnect automatically whenever you restart `npm run backend`.

You can also pre-populate `.aistudio-mcp-servers.json` directly:

```json
[
  {
    "name": "github",
    "transport": "http",
    "url": "https://api.githubcopilot.com/mcp/",
    "headers": {
      "Authorization": "Bearer ghp_your_readonly_token"
    },
    "readOnly": true
  },
  {
    "name": "sentry",
    "transport": "http",
    "url": "https://mcp.sentry.dev/mcp",
    "headers": {
      "Authorization": "Bearer sntrys_your_readonly_token"
    },
    "readOnly": true
  },
  {
    "name": "cloudflare",
    "transport": "http",
    "url": "https://docs.mcp.cloudflare.com/mcp",
    "readOnly": true
  },
  {
    "name": "my-custom-mcp",
    "transport": "stdio",
    "command": "npx",
    "args": ["-y", "my-custom-mcp-package"],
    "env": {
      "MY_API_TOKEN": "readonly_token_here"
    },
    "readOnly": true
  }
]
```

> **Keep credentials private:** Never commit `.env` or `.aistudio-mcp-servers.json` to Git. Access tokens and headers stay on your local machine and are never returned to the browser UI.

---

## Auto-Memory & Custom / Reusable Skills

### Memories That Build Over Time

- **Automatic capture:** Whenever you mention lasting preferences, coding conventions, architecture decisions, or environment details in Google AI Studio, the model can save them automatically to your Memory library. A brief confirmation toast appears on the page whenever a memory is saved.
- **Always editable:** Open the **Memories** tab in the AI Studio++ Side Panel at any time to review, edit, search, pin, or delete saved memories.

### Custom & Auto-Created Reusable Skills

- **Ask for any custom skill:** Simply tell the model in AI Studio:
  - *"Create a reusable skill for triaging Sentry errors with GitHub context."*
  - *"Turn this deployment checklist into a reusable skill."*
- **Automatic reusable skills:** When you and the model establish a repeatable workflow, the model can save it as a reusable skill directly into your Side Panel library.
- **Use skills anywhere:** Type `/` in the Google AI Studio prompt box to autocomplete and insert any saved skill, or browse, edit, toggle, import, and export skills in the **Skills** tab of the Side Panel.

---

## Automatic Sync with Google Drive

AI Studio++ stores backups in a **private Google Drive app data folder** — it cannot see, edit, or delete your personal Drive files.

- **Extension Side Panel (Memories, Skills, Presets, Projects & Saved Items):** Open **Settings → Data**, choose **Google Drive**, authorize your account, and leave **Auto-Sync to Google Drive** enabled. Any time a memory, skill, rule/preset, or project changes, AI Studio++ automatically backs it up in the background (and checks every 15 minutes).
- **Local Workspace Console (Read-Only MCP Server Catalog):** Open the **Google Drive Sync** tab in the console (`http://127.0.0.1:3000`) and click **Sign in with Google**. Your non-secret MCP server definitions auto-sync whenever you add or remove a server, with API tokens and auth headers stripped locally so secrets never leave your machine. Manual overwrites, restores, and backup deletions always ask for explicit confirmation first.

---

## Security & Privacy Defaults

- **Local-only by default:** Both `npm run backend` (`127.0.0.1:3456`) and `npm run dev` (`127.0.0.1:3000`) bind to loopback `127.0.0.1` by default. Every API and tool route requires your Bearer pairing token (or a same-origin loopback session token in the local Workspace Console). Only lightweight liveness checks (`GET /api/health`, plus `GET /health` on `npm run dev`) respond unauthenticated with `authorized: false` and never expose API key status. If you explicitly bind `npm run dev` to a non-loopback `HOST`, embedded dashboard tokens are disabled and Bearer authentication is required.
- **Secrets stay on your machine:** Your Gemini API key, MCP auth headers, and MCP environment variables remain on your local backend and are never exposed in browser extension code or API responses.
- **Workspace confinement:** Local file tools are strictly confined to `AISTUDIO_SHELL_ROOT`; path traversal outside that folder is blocked.
- **Explicit approval for state changes:** File writes, shell commands, and any non-read-only MCP servers always require your explicit click before running.

---

## Useful Commands

| Command | Purpose |
| --- | --- |
| `npm run backend` | Start the headless local companion backend (`http://127.0.0.1:3456`) |
| `npm run dev` | Start the local Workspace Console + backend (`http://127.0.0.1:3000`) |
| `npm run build:chrome` | Build the Chrome MV3 extension (`dist/chrome-mv3`) |
| `npm run build:edge` | Build the Edge MV3 extension (`dist/edge-mv3`) |
| `npm run compile` | Run TypeScript type checks |
| `npm test` | Run automated tests |

---

## Credits & Attribution

**AI Studio++** was adapted and built on top of the open-source **[DeepSeek++](https://github.com/zhu1090093659/deepseek-pp)** browser extension (licensed under **Apache-2.0**).

### How This Project Was Built

- **Upstream Foundation:** Reuses and builds upon DeepSeek++'s WXT + React + TypeScript MV3 extension architecture, including persistent IndexedDB memories, Skills & slash-command workflows, prompt presets, project context, saved snippets, side panel UI, sandbox runner, and browser control capabilities.
- **Rebuilt for Google AI Studio:** Replaced the target platform with a zero-click `aistudio.google.com` page integration, added a local Node.js companion backend (`packages/local-backend`) with a visual Workspace Console, integrated the `@google/genai` SDK, added 1-click **Strict Read-Only MCP** server presets (GitHub, Sentry, Cloudflare, and custom HTTP/stdio servers), added private Google Drive `appDataFolder` sync, and completely rebranded all visuals, icons, locales, and documentation for **AI Studio++**.

See [NOTICE](NOTICE) for full Apache-2.0 attribution details. AI Studio++ is an independent open-source project and is not affiliated with Google or DeepSeek.

---

## License

Apache-2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE).
