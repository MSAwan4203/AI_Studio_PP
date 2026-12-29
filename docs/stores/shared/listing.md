# AI Studio++ Shared Store Listing Copy

This document is the shared versioned listing copy for Chrome Web Store, Firefox Add-ons (AMO), and Microsoft Edge Add-ons. Channel-specific metadata and asset requirements live under `docs/stores/chrome/`, `docs/stores/firefox-amo/`, and `docs/stores/edge-addons/`.

## Package Metadata

- Current version: `1.14.0`
- Release packages:
  - Chrome Web Store: `dist/aistudio-plus-plus-1.14.0-chrome.zip`
  - Firefox AMO: `dist/aistudio-plus-plus-1.14.0-firefox.zip` + `dist/aistudio-plus-plus-1.14.0-sources.zip`
  - Microsoft Edge Add-ons: `dist/aistudio-plus-plus-1.14.0-edge.zip`
- Category: Productivity
- Default language: English (United States)
- Homepage URL: `<your-github-repo-url>`
- Support URL: `<your-github-repo-url>/issues`
- Privacy policy URL: publish `docs/stores/shared/privacy-policy.md` and use its public URL.

## Store Listing (English)

### Name

AI Studio++

### Short Description

Memory, reusable skills, prompt presets, local workspace tools, and Strict Read-Only MCP integrations for Google AI Studio.

### Detailed Description

AI Studio++ enhances Google AI Studio (`aistudio.google.com`) with persistent memory, reusable Skills, prompt presets, project context, saved snippets, floating chat on regular webpages, built-in web search and page fetch tools, local companion workspace tools, Strict Read-Only MCP server integrations (GitHub, Sentry, Cloudflare, and custom HTTP/stdio servers), optional Browser Control, private Google Drive appData backup sync, and English / Simplified Chinese UI.

Pair the extension once with the local companion backend, then open Google AI Studio, pick any model, and start chatting — your memories, active preset, skills, and connected read-only tools stay automatically synced with zero Gemini API key required.

Key features:

- Zero-click workflow on Google AI Studio with automatic System Instructions sync and Auto-Loop for read-only tools.
- Long-term memory for user preferences, feedback, topic context, and references, saved automatically over time and editable in the Side Panel.
- Reusable Skills with `/` slash-command activation, custom skill creation, and local or GitHub Skill imports.
- Strict Read-Only MCP mode for GitHub, Sentry, Cloudflare, and custom HTTP/stdio MCP servers, blocking write/edit/delete/deploy tools automatically.
- Confined local workspace tools and explicit user approval before file writes, shell execution, or write-capable MCP actions.
- Floating AI Studio++ Chat launcher on regular webpages (toggleable in Appearance settings).
- Project context, saved snippets, bookmarks, and Markdown/JSON export.
- Built-in web search, page fetch, and isolated browser sandbox execution.
- Optional Browser Control for a user-selected tab via text Accessibility Tree snapshots (Chrome and Edge).
- Private Google Drive `appDataFolder` sync (secrets and API tokens stay local and are never uploaded).

AI Studio++ does not operate a hosted backend service. User configuration and extension data stay local in your browser and local companion workspace unless you explicitly enable cloud sync or connect external MCP endpoints.

## zh-CN Localization Draft

### Name

AI Studio++

### Short Description

面向 Google AI Studio 的长期记忆、可复用 Skill、提示词预设、本地工作区工具与只读 MCP 集成扩展。

### Detailed Description

AI Studio++ 为 Google AI Studio（`aistudio.google.com`）提供长期记忆、可复用 Skill、提示词预设、项目上下文、保存片段、普通网页悬浮聊天、内置联网搜索与网页获取、本地工作区伴侣后端、严格只读 MCP 服务集成（GitHub、Sentry、Cloudflare 与自定义 HTTP/stdio）、可选浏览器控制、Google Drive 私有应用目录备份同步以及中英文双语界面。

完成一次本地配对后，直接打开 Google AI Studio 并选择任意模型即可开始对话——无需 Gemini API Key，即可自动同步记忆、预设、技能与只读工具。

AI Studio++ 不运营云端收集服务。除非用户主动启用云同步或连接外部 MCP 服务，否则所有配置与数据均保存在浏览器与本机环境中。

## Shared Visual Assets

- Extension icon (`128x128`): `assets/chrome-web-store-icon-128.png` and `docs/stores/firefox-amo/assets/icon-128.png`
- Small promotional tile (`440x280`): `assets/chrome-web-store-promo-small-440x280.png`, `docs/stores/chrome/assets/small-promo.png`, and `docs/stores/edge-addons/assets/small-promo-440x280.png`
- Top promotional banner (`1400x560`): `assets/chrome-web-store-promo-top-1400x560.png`
- Edge Add-ons store logo (`300x300`): `docs/stores/edge-addons/assets/logo-300x300.png`
- README header banner (`1400x520`): `assets/readme-header.png`
