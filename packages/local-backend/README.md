# AI Studio++ Local Backend

Self-hosted local Node.js server for the **AI Studio++** browser extension (`aistudio.google.com`).

## What It Runs Locally

- **Optional Gemini Interactions API (`@google/genai`)** using `GEMINI_API_KEY` from your local `.env` / `.env.local` (never exposed to the browser; leave blank for 100% keyless mode on `aistudio.google.com`)
- **Confined Workspace & Shell Tools** (`local_workspace_list`, `local_workspace_read`, `local_workspace_write`, `local_shell_exec`) strictly scoped to `AISTUDIO_SHELL_ROOT` with explicit approval for write/exec calls
- **Local MCP Host Manager** supporting both local `stdio` MCP servers and remote/local `http` MCP servers

## Quick Start

1. Copy `.env.example` to `.env` in the repository root (optionally add machine-specific overrides in `.env.local`, which takes precedence over `.env`, while shell environment variables override both):

   ```bash
   cp .env.example .env
   ```

   Leave `GEMINI_API_KEY=` blank for **100% keyless mode** on `aistudio.google.com`. Set `GEMINI_API_KEY` only if you want to use Side Panel chat or the local Playground.

2. Start the local backend from the repository root:

   ```bash
   npm run backend
   ```

   - **Headless companion backend (`server.ts`, default `127.0.0.1:3456`):** run `npm run backend` from the repository root, or `npm start` inside `packages/local-backend/`.
   - **Visual Workspace Console + backend (`preview-server.ts`, default `http://localhost:3000`):** run `npm start` or `npm run dev` from the repository root.

3. Copy the printed **Pairing Token** (or configure a fixed `AISTUDIO_BACKEND_TOKEN` in `.env` or `.env.local`) and paste it into **AI Studio++ Sidepanel -> Settings -> Local Backend**.
