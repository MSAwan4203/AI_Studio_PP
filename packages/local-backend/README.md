# AI Studio++ Local Backend

Self-hosted local Node.js companion server for the **AI Studio++** browser extension (`aistudio.google.com`).

## What It Runs Locally

- **Gemini Interactions API (`@google/genai`)** using `GEMINI_API_KEY` from your local `.env` (never exposed to the browser)
- **Confined Workspace & Shell Tools** (`local_workspace_list`, `local_workspace_read`, `local_workspace_write`, `local_shell_exec`) strictly scoped to `AISTUDIO_SHELL_ROOT` with explicit approval for write/exec calls
- **Local MCP Host Manager** supporting both local `stdio` MCP servers and remote/local `http` MCP servers with fail-closed **Strict Read-Only Mode**
- **Workspace Console (`preview-server.ts`)** providing a local web dashboard for inspecting tools, managing MCP servers, syncing non-secret MCP definitions to Google Drive, and testing Gemini chat streaming

## Server Modes & Quick Start

1. Copy `.env.example` to `.env` in the repository root and configure any optional values:

   ```bash
   cp .env.example .env
   ```

2. Start either server entrypoint:

   | Command | Entrypoint | Default Address | Includes |
   | --- | --- | --- | --- |
   | `npm run backend` | `packages/local-backend/src/server.ts` | `http://127.0.0.1:3456` | 13 core HTTP & SSE API routes |
   | `npm run dev` (or `npm start`) | `packages/local-backend/src/preview-server.ts` | `http://127.0.0.1:3000` | All 13 core API routes + 4 Workspace Console routes (`GET /`, `GET /health`, `GET /api/manifest`, `GET /api/gdrive/config`) |

3. Copy the printed **Pairing token** (or configure a fixed `AISTUDIO_BACKEND_TOKEN` in `.env`) and paste it into **AI Studio++ Sidepanel -> Settings -> Local Backend**, matching the active Backend URL (`http://127.0.0.1:3456` for `npm run backend` or `http://127.0.0.1:3000` for `npm run dev`).

---

## Environment Variables

Loaded from `.env` and `.env.local` (existing process environment variables take precedence):

| Variable | Default | Used By | Description |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | *(unset)* | Both | Server-side Gemini API key for `POST /api/chat/stream`. Never logged or returned in API responses or dashboard HTML. |
| `AISTUDIO_BACKEND_PORT` | `3456` | `server.ts` (`npm run backend`) | Loopback port for the headless backend (valid integer `1024`–`65535`). `server.ts` always binds to `127.0.0.1`. |
| `AISTUDIO_BACKEND_TOKEN` | *(random 48-char hex)* | Both | Optional fixed Bearer pairing token. If unset, a fresh 24-byte random hex token is generated per session and printed on startup. |
| `AISTUDIO_SHELL_ROOT` | `process.cwd()` | Both | Confined workspace root directory for local file and shell tools. Path traversal outside this root is blocked. |
| `AISTUDIO_MCP_SERVERS_FILE` | `.aistudio-mcp-servers.json` | Both | Path to JSON file used to load and persist registered MCP server definitions. |
| `AISTUDIO_ALLOWED_EXTENSION_IDS` | *(allow any extension ID)* | Both | Optional comma-separated list of browser extension IDs permitted for `chrome-extension://` and `moz-extension://` CORS origins. |
| `HOST` | `127.0.0.1` | `preview-server.ts` (`npm run dev` / `npm start`) | Bind host for the Workspace Console. Setting a non-loopback host (e.g. `0.0.0.0`) logs a warning, disables embedded `PREVIEW_TOKEN` injection, and requires `Authorization: Bearer` for all protected routes. |
| `PORT` | `3000` | `preview-server.ts` (`npm run dev` / `npm start`) | Bind port for the Workspace Console (valid integer `1`–`65535`). |

---

## Authentication & Security

- **Bearer Pairing Token (`Authorization: Bearer <token>`)**:
  - Required on all authenticated routes in both `server.ts` and `preview-server.ts`, verified using constant-time comparison (`crypto.timingSafeEqual`).
  - Missing or invalid credentials return `401 Unauthorized` with `{ "ok": false, "error": "..." }`.
- **Loopback Same-Origin Preview Token (`X-Preview-Token`)** *(preview server only)*:
  - When `preview-server.ts` is bound to a loopback address (`127.0.0.1`, `localhost`, or `::1`), it generates a per-session `previewSessionToken`, embeds it as `PREVIEW_TOKEN` in `GET /` HTML, and accepts `X-Preview-Token` **only** on same-origin requests (`Origin` absent or `new URL(Origin).host === req.headers.host`).
  - When bound to any non-loopback `HOST` (such as `0.0.0.0`), `PREVIEW_TOKEN` is **omitted** (`null`) from `GET /` HTML and `X-Preview-Token` is rejected; callers must authenticate with `Authorization: Bearer <token>`.
- **Unauthenticated Routes**:
  - `GET /api/health` (both servers) and `GET /health` (`preview-server.ts`) return `200 OK` without credentials with `authorized: false` and omit `geminiApiKeyConfigured` until a valid token is supplied.
  - `GET /` and `GET /index.html` (`preview-server.ts`) serve the Workspace Console HTML (without `PREVIEW_TOKEN` on non-loopback bindings).
- **No-Cache Headers (`preview-server.ts`)**:
  - All JSON and HTML responses from `preview-server.ts` include `Cache-Control: no-store`.

---

## CORS Rules

Defined in `packages/local-backend/src/security.ts` and `packages/local-backend/src/preview-server.ts`:

- **Requests without an `Origin` header** (e.g. `curl`, local scripts, same-origin navigations) are allowed.
- **Allowed cross-origin `Origin` values (`server.ts` and `preview-server.ts`)**:
  - `https://aistudio.google.com`
  - `http://127.0.0.1` and `http://localhost` (any port)
  - `chrome-extension://<id>` and `moz-extension://<id>` (restricted to IDs in `AISTUDIO_ALLOWED_EXTENSION_IDS` when configured)
- **Additional `preview-server.ts` allowance**:
  - Same-origin requests where `new URL(Origin).host === req.headers.host`.
- **Disallowed `Origin` headers** are rejected immediately with `403 Forbidden`:
  - `server.ts`: `{ "ok": false, "error": "Origin is not permitted to access the local backend." }`
  - `preview-server.ts`: `{ "ok": false, "error": "Origin is not permitted." }`
- **Preflight (`OPTIONS`)**: Returns `204 No Content` with:
  - `Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS`
  - `Access-Control-Allow-Headers: Authorization, Content-Type` (`server.ts`) or `Authorization, Content-Type, X-Preview-Token` (`preview-server.ts`)
  - `Vary: Origin`

---

## Request Limits & Common Status Codes

- **Maximum JSON Body Size (`MAX_BODY_BYTES`)**: `2 MB` (`2 * 1024 * 1024` bytes) enforced on all JSON `POST` routes via `readJsonBody`. Exceeding the limit rejects the request with `500` (`"Request payload exceeds maximum allowed size (2MB)."`).
- **JSON Object Requirement**: Non-empty request bodies must parse to a JSON object (arrays and primitives are rejected with `"Request body must be a JSON object."`). Empty bodies default to `{}`.
- **Common HTTP Status Codes**:
  - `200 OK` — Successful read, execution, stream, or update
  - `201 Created` — Successful `POST /api/mcp/servers` registration
  - `204 No Content` — CORS `OPTIONS` preflight
  - `400 Bad Request` — Missing or invalid required parameters
  - `401 Unauthorized` — Missing or invalid Bearer / preview token
  - `403 Forbidden` — Disallowed `Origin` header
  - `404 Not Found` — Unknown route or missing MCP server ID on `DELETE`
  - `500 Internal Server Error` — Unhandled runtime error, malformed JSON, or payload exceeding `MAX_BODY_BYTES`

---

## Complete Route Reference (17 Routes)

### Summary Table

| # | Method & Path | Servers | Auth | Status Codes | Purpose |
| --- | --- | --- | --- | --- | --- |
| 1 | `GET /api/health` | `server.ts`, `preview-server.ts` | Optional | `200`, `403` | Liveness & auth verification check |
| 2 | `GET /health` | `preview-server.ts` | Optional | `200`, `403` | Alias of `GET /api/health` |
| 3 | `GET /api/status` | `server.ts`, `preview-server.ts` | Required | `200`, `401`, `403` | Server host/port, workspace root, models, MCP servers, tool count |
| 4 | `GET /api/tools` | `server.ts`, `preview-server.ts` | Required | `200`, `401`, `403` | List all local workspace, shell, and MCP tool definitions |
| 5 | `POST /api/tools/execute` | `server.ts`, `preview-server.ts` | Required | `200`, `400`, `401`, `403`, `500` | Execute a local workspace, shell, or MCP tool |
| 6 | `GET /api/mcp/presets` | `server.ts`, `preview-server.ts` | Required | `200`, `401`, `403` | List built-in Strict Read-Only MCP presets |
| 7 | `GET /api/mcp/servers` | `server.ts`, `preview-server.ts` | Required | `200`, `401`, `403` | List configured MCP servers (secrets redacted) |
| 8 | `POST /api/mcp/servers` | `server.ts`, `preview-server.ts` | Required | `201`, `401`, `403`, `500` | Register or update an MCP server (`stdio` or `http`) |
| 9 | `POST /api/mcp/servers/:id/refresh` | `server.ts`, `preview-server.ts` | Required | `200`, `401`, `403`, `500` | Reconnect and rediscover tools for an MCP server |
| 10 | `DELETE /api/mcp/servers/:id` | `server.ts`, `preview-server.ts` | Required | `200`, `401`, `403`, `404` | Disconnect and remove an MCP server |
| 11 | `GET /api/sync/workspace-snapshot` | `server.ts`, `preview-server.ts` | Required | `200`, `401`, `403` | Export redacted MCP server definitions for cloud backup |
| 12 | `POST /api/sync/workspace-restore` | `server.ts`, `preview-server.ts` | Required | `200`, `400`, `401`, `403`, `500` | Restore redacted MCP server definitions from snapshot |
| 13 | `POST /api/chat/stream` | `server.ts`, `preview-server.ts` | Required | `200` (SSE), `401`, `403`, `500` | Stream Gemini Interactions API response and local tool loop |
| 14 | `POST /api/chat/abort` | `server.ts`, `preview-server.ts` | Required | `200`, `401`, `403`, `500` | Abort an active `POST /api/chat/stream` request by `requestId` |
| 15 | `GET /` (and `GET /index.html`) | `preview-server.ts` | Unauthenticated | `200`, `403` | Serve the Workspace Console HTML dashboard |
| 16 | `GET /api/manifest` | `preview-server.ts` | Required | `200`, `401`, `403` | Read built `dist/chrome-mv3/manifest.json` metadata |
| 17 | `GET /api/gdrive/config` | `preview-server.ts` | Required | `200`, `401`, `403` | Return Firebase applet config and Drive `appDataFolder` scope |

---

### Health & Status Routes

#### 1. `GET /api/health`
#### 2. `GET /health` *(preview server only)*

Unauthenticated liveness check so clients can distinguish offline vs. unauthorized states.

- **Auth**: Optional (`Authorization: Bearer` or loopback same-origin `X-Preview-Token`).
- **Response (`200 OK`) — unauthenticated**:
  ```json
  {
    "ok": true,
    "service": "aistudio-plus-local-backend",
    "version": "1.0.0",
    "authorized": false
  }
  ```
  (`geminiApiKeyConfigured` is omitted when `authorized` is `false`.)
- **Response (`200 OK`) — authenticated**:
  ```json
  {
    "ok": true,
    "service": "aistudio-plus-local-backend",
    "version": "1.0.0",
    "authorized": true,
    "geminiApiKeyConfigured": true
  }
  ```

#### 3. `GET /api/status`

Returns runtime configuration, supported models, connected MCP server summaries, and total tool count.

- **Auth**: Required.
- **Response (`200 OK`)**:
  ```json
  {
    "ok": true,
    "service": "aistudio-plus-local-backend",
    "version": "1.0.0",
    "host": "127.0.0.1",
    "port": 3456,
    "shellRoot": "/path/to/workspace",
    "geminiApiKeyConfigured": true,
    "defaultModel": "gemini-helium",
    "models": [
      "gemini-helium",
      "gemini-3.5-flash-lite",
      "gemini-4-neon",
      "gemini-4-carbon"
    ],
    "mcpServers": [],
    "toolCount": 4
  }
  ```
  On `preview-server.ts`, `host` and `port` reflect the actual bound `HOST` and `PORT` (for example `"host": "0.0.0.0"` when started with `HOST=0.0.0.0`).

---

### Local Workspace & Tool Execution Routes

#### 4. `GET /api/tools`

Lists all built-in local workspace/shell tools (`local_workspace_list`, `local_workspace_read`, `local_workspace_write`, `local_shell_exec`) plus discovered tools from enabled MCP servers.

- **Auth**: Required.
- **Response (`200 OK`)**:
  ```json
  {
    "ok": true,
    "tools": [
      {
        "name": "local_workspace_list",
        "description": "List files and subdirectories inside the configured local workspace directory.",
        "provider": "local-shell",
        "risk": "read",
        "requiresApproval": false,
        "parameters": {
          "type": "object",
          "properties": {
            "dir": {
              "type": "string",
              "description": "Relative path inside the workspace root (defaults to \".\")."
            }
          }
        }
      }
    ]
  }
  ```
  MCP tools include `"provider": "local-mcp"` and `"serverId": "<id>"`.

#### 5. `POST /api/tools/execute`

Executes a single local workspace, shell, or MCP tool. Write/exec tools and approval-gated MCP tools require `"approved": true`.

- **Auth**: Required.
- **Request Body (`MAX_BODY_BYTES = 2MB`)**:
  ```json
  {
    "name": "local_workspace_read",
    "arguments": { "path": "README.md" },
    "approved": false
  }
  ```
  - `name` (string, required): Tool name from `GET /api/tools`.
  - `arguments` (object, optional): Tool arguments object (defaults to `{}`).
  - `approved` (boolean, optional): Explicit user approval flag (defaults to `false`).
- **Response (`200 OK`)**:
  ```json
  {
    "ok": true,
    "result": {
      "ok": true,
      "name": "local_workspace_read",
      "provider": "local-shell",
      "summary": "Read README.md (12632 bytes)",
      "detail": "...",
      "output": { "path": "README.md", "content": "...", "bytes": 12632, "truncated": false },
      "truncated": false,
      "durationMs": 2
    }
  }
  ```
- **Error Responses**:
  - `400 Bad Request`: `{ "ok": false, "error": "Tool \"name\" is required." }`
  - Tool-level denials (missing approval, path traversal, blocked write MCP tool, unknown tool) return HTTP `200` with `result.ok: false` and explanation in `result.detail`.

---

### MCP Server Management Routes

#### 6. `GET /api/mcp/presets`

Returns built-in Strict Read-Only MCP server presets (`github-readonly`, `sentry-readonly`, `cloudflare-readonly`, `custom-readonly`).

- **Auth**: Required.
- **Response (`200 OK`)**:
  ```json
  {
    "ok": true,
    "presets": [
      {
        "id": "github-readonly",
        "label": "GitHub (Read-Only)",
        "name": "github",
        "transport": "http",
        "readOnly": true,
        "requireApproval": false,
        "url": "https://api.githubcopilot.com/mcp/",
        "headerPlaceholder": "Authorization: Bearer ghp_your_readonly_token",
        "description": "Inspect repos, PRs, issues, code search, and commits. All write/merge/push tools are blocked."
      }
    ]
  }
  ```

#### 7. `GET /api/mcp/servers`

Lists all configured MCP servers with connection state and tool counts. Auth `headers` and `env` secrets are never returned (only boolean `hasHeaders` and `hasEnv` indicators).

- **Auth**: Required.
- **Response (`200 OK`)**:
  ```json
  {
    "ok": true,
    "servers": [
      {
        "id": "srv_123",
        "name": "github",
        "transport": "http",
        "enabled": true,
        "readOnly": true,
        "requireApproval": false,
        "connected": true,
        "toolCount": 12,
        "filteredWriteToolCount": 18,
        "hasHeaders": true,
        "hasEnv": false,
        "lastError": null,
        "url": "https://api.githubcopilot.com/mcp/"
      }
    ]
  }
  ```

#### 8. `POST /api/mcp/servers`

Registers (or updates by `id`) an `http` or `stdio` MCP server, attempts initial discovery when `enabled !== false`, and persists to `AISTUDIO_MCP_SERVERS_FILE`.

- **Auth**: Required.
- **Request Body (`MAX_BODY_BYTES = 2MB`)**:
  - For `http` transport:
    ```json
    {
      "id": "optional-custom-id",
      "name": "github",
      "transport": "http",
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ghp_readonly_token" },
      "enabled": true,
      "readOnly": true,
      "requireApproval": false
    }
    ```
  - For `stdio` transport:
    ```json
    {
      "id": "optional-custom-id",
      "name": "my-mcp",
      "transport": "stdio",
      "command": "npx",
      "args": ["-y", "my-mcp-package"],
      "cwd": ".",
      "env": { "API_TOKEN": "readonly_token" },
      "enabled": true,
      "readOnly": true,
      "requireApproval": false
    }
    ```
  - Link-local cloud metadata URLs (`169.254.169.254`, `metadata.google.internal`) and non-`http:`/`https:` schemes are blocked.
- **Response (`201 Created`)**: `{ "ok": true, "server": <LocalMcpServerStatus> }`
- **Error Responses**: `500` if required fields (`name`, `transport`, and `url` or `command`) are invalid or URL validation fails.

#### 9. `POST /api/mcp/servers/:id/refresh`

Closes any existing session for server `:id`, reconnects, and refreshes discovered tools.

- **Auth**: Required.
- **Response (`200 OK`)**: `{ "ok": true, "server": <LocalMcpServerStatus> }`
- **Error Responses**: `500` if server `:id` is not found.

#### 10. `DELETE /api/mcp/servers/:id`

Disconnects and removes server `:id` and updates `AISTUDIO_MCP_SERVERS_FILE`.

- **Auth**: Required.
- **Response (`200 OK`)**: `{ "ok": true }`
- **Error Responses**: `404 Not Found` with `{ "ok": false, "error": "MCP server not found." }` if `:id` does not exist.

---

### Workspace Sync Routes

#### 11. `GET /api/sync/workspace-snapshot`

Exports a redacted snapshot of configured MCP servers for cloud backup. `headers` and `env` secrets are stripped locally.

- **Auth**: Required.
- **Response (`200 OK`)**:
  ```json
  {
    "ok": true,
    "snapshot": {
      "schemaVersion": 1,
      "updatedAt": "2026-12-28T00:00:00.000Z",
      "mcpServers": [
        {
          "id": "srv_123",
          "name": "github",
          "transport": "http",
          "enabled": true,
          "readOnly": true,
          "url": "https://api.githubcopilot.com/mcp/",
          "requireApproval": false
        }
      ]
    }
  }
  ```

#### 12. `POST /api/sync/workspace-restore`

Restores up to 50 redacted MCP server definitions from a cloud snapshot. Cloud-supplied `headers` and `env` fields are ignored so untrusted secrets are never imported.

- **Auth**: Required.
- **Request Body (`MAX_BODY_BYTES = 2MB`)**:
  ```json
  {
    "mcpServers": [
      {
        "id": "srv_123",
        "name": "github",
        "transport": "http",
        "enabled": true,
        "readOnly": true,
        "url": "https://api.githubcopilot.com/mcp/"
      }
    ]
  }
  ```
- **Response (`200 OK`)**:
  ```json
  {
    "ok": true,
    "restoredCount": 1,
    "servers": [ ... ]
  }
  ```
- **Error Responses**: `400 Bad Request` with `{ "ok": false, "error": "Snapshot must include an \"mcpServers\" array." }` if `mcpServers` is not an array.

---

### Gemini Chat Streaming Routes

#### 13. `POST /api/chat/stream`

Streams responses from the Gemini Interactions API (`@google/genai`) over **Server-Sent Events (`text/event-stream; charset=utf-8`)**, automatically executing read-only local/MCP tools (up to `MAX_TOOL_STEPS = 8` steps) and pausing when a tool requires explicit user approval.

- **Auth**: Required.
- **Supported Models** (`SUPPORTED_GEMINI_MODELS`):
  - `gemini-helium` *(default when `model` is omitted or unrecognized)*
  - `gemini-3.5-flash-lite`
  - `gemini-4-neon`
  - `gemini-4-carbon`
- **Supported Thinking Levels** (`SUPPORTED_THINKING_LEVELS`):
  - `minimal` *(normalized to `low` for models other than `gemini-helium` and `gemini-3.5-flash-lite`)*
  - `low`
  - `medium`
  - `high`
  - `xhigh` *(normalized to `high` for models other than `gemini-4-neon` and `gemini-helium`)*
- **Request Body (`MAX_BODY_BYTES = 2MB`)**:
  ```json
  {
    "requestId": "req_optional_id",
    "messages": [
      { "role": "user", "content": "List the files in this workspace." }
    ],
    "systemInstruction": "Optional system prompt",
    "model": "gemini-helium",
    "thinkingLevel": "medium",
    "enableLocalTools": true,
    "approvedCalls": [
      { "callId": "call_1", "name": "local_workspace_write", "arguments": { "path": "note.txt", "content": "hi" } }
    ],
    "priorToolResults": [
      { "callId": "call_0", "name": "local_workspace_list", "result": "{\"ok\":true}" }
    ]
  }
  ```
  - `requestId` (string, optional): Client tracking ID used with `POST /api/chat/abort` (defaults to `req_<timestamp>`).
  - `messages` (array of `{ role: "user" | "assistant", content: string }`): Conversation turns.
  - `enableLocalTools` (boolean, optional): Defaults to `true`; set to `false` to disable tool declarations.
- **Response (`200 OK`, `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`)**:
  Each SSE frame uses `event: <name>\ndata: <json>\n\n`:

  | Event | Payload Schema | When Emitted |
  | --- | --- | --- |
  | `ready` | `{ "requestId": string }` | Immediately after stream headers are sent |
  | `text` | `{ "text": string }` | Each streamed assistant text delta (and `\n\n` separator between tool steps) |
  | `reasoning` | `{ "text": string }` | Each streamed model thought / thought summary delta |
  | `tool_call` | `{ "callId": string, "name": string, "provider": "local-shell" \| "local-mcp", "arguments": object, "risk": "read" \| "write" \| "exec", "requiresApproval": false, "status": "running" }` | Before executing an approved or auto-run read-only tool |
  | `tool_approval_required` | `{ "callId": string, "name": string, "provider": "local-shell" \| "local-mcp", "arguments": object, "risk": "read" \| "write" \| "exec" }` | When the model invokes a tool that requires explicit user approval |
  | `tool_result` | `{ "callId": string, "ok": boolean, "name": string, "provider": "local-shell" \| "local-mcp", "summary": string, "detail": string, "output"?: unknown, "truncated"?: boolean, "durationMs": number }` | After a local or MCP tool finishes (or if an unknown tool was called) |
  | `done` | `{ "fullText": string, "fullReasoning": string, "model": string, "pendingApprovals": PendingToolApproval[], "maxStepsReached"?: true }` | When the turn completes, pauses for tool approvals, or reaches 8 tool steps |
  | `error` | `{ "error": string }` | If `GEMINI_API_KEY` is missing, input is empty, or an upstream error occurs |

#### 14. `POST /api/chat/abort`

Aborts an in-flight `POST /api/chat/stream` request matching `requestId`.

- **Auth**: Required.
- **Request Body (`MAX_BODY_BYTES = 2MB`)**:
  ```json
  { "requestId": "req_123" }
  ```
- **Response (`200 OK`)**: `{ "ok": true }`

---

### Workspace Console Routes (`preview-server.ts` Only)

#### 15. `GET /` (and `GET /index.html`)

Serves the local Workspace Console single-page HTML dashboard (`Content-Type: text/html; charset=utf-8`, `Cache-Control: no-store`).

- **Auth**: Unauthenticated.
- **Security Note**: Embeds `PREVIEW_TOKEN` in the page script **only** when bound to a loopback host (`127.0.0.1`, `localhost`, or `::1`). On non-loopback `HOST` bindings, `PREVIEW_TOKEN` is `null` and API requests must supply `Authorization: Bearer <token>`.
- **Response (`200 OK`)**: HTML document.

#### 16. `GET /api/manifest`

Reads `dist/chrome-mv3/manifest.json` from the repository root if built.

- **Auth**: Required.
- **Response (`200 OK`)**:
  ```json
  {
    "ok": true,
    "manifest": { "manifest_version": 3, "name": "AI Studio++", "version": "1.14.0" }
  }
  ```
  (`manifest` is `null` when `dist/chrome-mv3/manifest.json` does not exist or cannot be parsed.)

#### 17. `GET /api/gdrive/config`

Reads `firebase-applet-config.json` from the repository root (if present with `apiKey`, `authDomain`, `projectId`, and `appId`) for Google Drive `appDataFolder` sync in the Workspace Console.

- **Auth**: Required.
- **Response (`200 OK`)**:
  ```json
  {
    "ok": true,
    "configured": false,
    "firebaseConfig": null,
    "scope": "https://www.googleapis.com/auth/drive.appdata"
  }
  ```
  When configured, `configured` is `true` and `firebaseConfig` contains `{ apiKey, authDomain, projectId, appId, storageBucket, messagingSenderId }`.
