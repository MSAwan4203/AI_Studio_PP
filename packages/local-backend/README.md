# AI Studio++ Local Backend

Self-hosted local Node.js server for the **AI Studio++** browser extension (`aistudio.google.com`).

## What It Runs Locally

- **Gemini Interactions API (`@google/genai`)** using `GEMINI_API_KEY` from your local `.env` (never exposed to the browser)
- **Confined Workspace & Shell Tools** (`local_workspace_list`, `local_workspace_read`, `local_workspace_write`, `local_shell_exec`) strictly scoped to `AISTUDIO_SHELL_ROOT` with explicit approval for write/exec calls
- **Local MCP Host Manager** supporting both local `stdio` MCP servers and remote/local `http` MCP servers

## Quick Start

1. Copy `.env.example` to `.env` in the repository root and set `GEMINI_API_KEY`:

   ```bash
   cp .env.example .env
   ```

2. Start the local backend:

   ```bash
   npm run backend
   ```

3. Pair the extension in **AI Studio++ Sidepanel -> Settings -> Local Backend**:
   - By default, the startup banner masks the pairing token so terminal output is safe to share.
   - To reveal a session-generated pairing token in your terminal, start the backend with:

     ```bash
     npm run backend -- --print-token
     ```

   - Or write the pairing token to a `0600` local file (or set `AISTUDIO_BACKEND_TOKEN_FILE`):

     ```bash
     npm run backend -- --token-file .aistudio-backend-token
     ```

   - Alternatively, set a fixed `AISTUDIO_BACKEND_TOKEN` in `.env` so you only need to pair once.
