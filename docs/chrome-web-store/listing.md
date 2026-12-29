# Chrome Web Store Listing Draft

## Package

- Current version: `1.14.0`
- Upload package: `dist/aistudio-plus-plus-1.14.0-chrome.zip`
- Category: Productivity
- Default language: English (United States)
- Homepage URL: `https://github.com/MSAwan4203/AI_Studio_PP`
- Support URL: `https://github.com/MSAwan4203/AI_Studio_PP/issues`
- Privacy policy URL: `https://github.com/MSAwan4203/AI_Studio_PP/blob/main/docs/chrome-web-store/privacy-policy.md`

## Store Listing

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
- Optional Browser Control for a user-selected tab via text Accessibility Tree snapshots.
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

核心功能：

- Google AI Studio 零点击工作流，自动同步 System Instructions 并为只读工具启用 Auto-Loop。
- 长期记忆库，随对话自动保存用户偏好、反馈、话题上下文和参考资料，并支持在侧边栏随时编辑。
- 可复用技能（Skills），支持 `/` 斜杠命令唤起、自定义技能创建以及本地或 GitHub 技能导入。
- 严格只读 MCP 模式，支持 GitHub、Sentry、Cloudflare 及自定义 HTTP/stdio MCP 服务，自动拦截写入、编辑、删除与部署类工具。
- 受限本地工作区工具，并在执行文件写入、Shell 命令或可写 MCP 操作前要求用户明确审批。
- 普通网页悬浮 AI Studio++ Chat 快捷入口（可在外观设置中随时开关）。
- 项目上下文、保存片段、书签管理以及 Markdown/JSON 本地导出。
- 内置联网搜索、网页正文获取与隔离的浏览器沙箱执行环境。
- 可选浏览器控制，通过文本化的 Accessibility Tree 快照操作用户选定的单个标签页。
- Google Drive 私有应用目录（`appDataFolder`）同步（密钥与 API Token 始终保留在本地，绝不上传）。

AI Studio++ 不运营云端收集服务。除非用户主动启用云同步或连接外部 MCP 服务，否则所有配置与数据均保存在浏览器与本机环境中。

## Assets

Prepared store assets in this repository:

- Extension icon: `assets/chrome-web-store-icon-128.png` (`128x128`)
- Small promotional image: `assets/chrome-web-store-promo-small-440x280.png` (`440x280`) and `docs/chrome-web-store/assets/small-promo.png`
- Top promotional image: `assets/chrome-web-store-promo-top-1400x560.png` (`1400x560`)
- Store screenshots: `docs/chrome-web-store/assets/screenshot-inline-tools-1280x800.png` (`1280x800`, English) and `docs/chrome-web-store/assets/screenshot-inline-tools-zh-cn-1280x800.png` (`1280x800`, zh-CN)
- README header banner: `assets/readme-header.png` (`1400x520`)
