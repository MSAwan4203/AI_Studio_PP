## MCP Live Mock Verification

Date: 2026-05-27

### Commands

```bash
npm run verify:mcp:mock
npm run smoke:mcp
npm run compile
npm run build:all
```

### Result

All commands passed locally.

`npm run verify:mcp:mock` starts a live loopback MCP HTTP server and verifies:

- manual-chat style automatic MCP execution from an XML tool block
- compact `<tool_results>` continuation prompt construction
- Inline MCP continuation loop
- Tool call-history record shape with MCP provider/tool context

### Shell MCP Local Smoke

On 2026-05-28, the Shell Native Messaging MCP host was validated locally with `npm run smoke:shell`. The host exposes `shell_status` and `shell_exec`, and rewrites `PATH` so user OfficeCLI locations such as `~/.local/bin` are searched before project `node_modules/.bin`.

OfficeCLI probe through Shell MCP:

```text
请调用 shell_exec，执行：which -a officecli; officecli --version; officecli --help | sed -n '1,80p'。只总结当前 OfficeCLI 是否支持 view/get/set/batch/validate，不要创建或修改文件。
```

Observed result:

- `shell_exec` returned `~/.local/bin/officecli` before the project `node_modules/.bin/officecli`.
- The selected OfficeCLI reported `1.0.100` and listed command-based operations including `view`, `get`, `set`, `batch`, and `validate`.
- The hosted generation path `new --prompt` is not used by the built-in `/officecli` skill.

`npm run smoke:mcp` verifies:

- JSON-RPC initialize/list/call flow against a mock MCP server
- descriptor rendering into prompt tool schemas
- descriptor-driven XML parsing and filtering
- disabled tool exclusion from rendered prompt tools
- bounded transport timeout error path

### Browser Policy Notes

Full AI Studio++ UI verification requires a user browser profile with:

- the matching unpacked build reloaded in the browser extension manager
- an active authenticated `https://aistudio.google.com/` session
- the local companion backend running (`npm run backend`, default `http://127.0.0.1:3456`) with its pairing token configured in the AI Studio++ sidepanel when validating local-backend MCP tools
- explicit host permission approval for any browser-side MCP server origin from the MCP sidepanel

The CLI verification cannot grant browser extension host permissions or assert the user's Google AI Studio login state. To reproduce manually:

1. Run `node scripts/mcp-live-mock.mjs --serve` and keep the process running.
2. Optionally start the local backend with `npm run backend` and pair it in the AI Studio++ sidepanel (`http://127.0.0.1:3456`).
3. Reload the unpacked extension for the target browser: `dist/chrome-mv3/`, `dist/edge-mv3/`, or `dist/firefox-mv3/manifest.json`.
4. Open `https://aistudio.google.com/` (or refresh the tab) and open the AI Studio++ sidepanel.
5. In the sidepanel MCP tab, add a Streamable HTTP server using the printed loopback URL (or register it via local-backend MCP management), then click `授权`, `测试`, and `刷新工具`.
6. Send a prompt in Google AI Studio or the AI Studio++ sidepanel asking it to call `mcp_mock_echo` with `{"text":"manual"}` and confirm the tool result block appears and continuation is sent.
7. Confirm local-backend MCP tools (when paired) are listed, refreshable, and executable through the sidepanel.
