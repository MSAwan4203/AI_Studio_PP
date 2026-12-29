<p align="center">
  <img src="assets/readme-header.png" alt="AI Studio++ — 面向 Google AI Studio 的长期记忆、技能、本地工具与只读 MCP" width="760" />
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

# AI Studio++

**AI Studio++** 是面向 [Google AI Studio](https://aistudio.google.com) 的浏览器扩展与本地伴侣工作区。只需完成一次配对，之后直接打开 Google AI Studio、选择**任意模型**即可开始对话——你的长期记忆、可复用技能（Skills）、本地工作区工具与严格只读 MCP 集成会自动生效，无需配置 Gemini API Key。

---

## 核心功能

- **Google AI Studio 零点击工作流（支持任意模型）** — 完成一次配对后，打开 `aistudio.google.com` 或新建对话时，系统会自动将你的记忆、当前预设、技能和可用工具同步到 System Instructions，并开启 Auto-Loop。无需 Gemini API Key，适配你在 AI Studio 内选择的任意模型。
- **只读 MCP 连接（GitHub、Sentry、Cloudflare 及自定义服务）** — 默认开启**严格只读模式（Strict Read-Only Mode）**连接托管或本地 MCP 服务。所有写入、编辑、创建、删除、合并与部署类操作都会被自动拦截，而安全的只读查询可在对话中免打扰自动运行。
- **随对话自动沉淀长期记忆** — 在日常对话中，模型会自动将你的长期偏好、技术栈信息和高频项目事实保存到本地记忆库，并在后续新对话中自动带入上下文。
- **自定义与自动可复用技能（Skills）** — 你可以直接让模型为任意工作流创建自定义技能（例如：*“创建一个用于 PR 安全评审的可复用 Skill”*），或让它自动把可重复的多步骤流程沉淀为技能。随时通过 `/skill-name` 唤起，或在侧边栏统一管理。
- **受限本地工作区与可选侧边栏对话** — 允许 AI 在你指定的目录范围内查看文件、运行经你批准的 Shell 命令；也可以按需在 `.env` 中填入 `GEMINI_API_KEY`，直接在浏览器侧边栏或本地工作区控制台（Workspace Console）中发起对话。

---

## 快速开始（5 分钟）

### 环境要求

- **Node.js 20+** 与 **npm**
- **Google Chrome** 或 **Microsoft Edge**（桌面版）

### 1. 安装依赖并配置环境变量

```bash
npm install
cp .env.example .env
```

在 `.env` 中：
- 保持 `GEMINI_API_KEY=` 留空即可在 `aistudio.google.com` 上使用 **100% 免 Key 模式**。（仅当你需要使用侧边栏对话或本地 Playground 时再填写 Gemini API Key。）
- 可选设置 `AISTUDIO_SHELL_ROOT=/path/to/your/project`，用于限定本地工作区工具可访问的目录（默认为当前目录）。
- 可选设置固定的 `AISTUDIO_BACKEND_TOKEN=your-secret-token`，这样即使重启电脑也不需要再次粘贴配对令牌。

### 2. 启动本地伴侣后端

```bash
npm run backend
```

保持该终端在后台运行。启动后会输出你的 **Local Backend URL**（默认 `http://127.0.0.1:3456`）和 **Pairing Token（配对令牌）**。

> 希望使用可视化面板管理 MCP 服务并测试工具？可以改用 `npm run dev`，在 `http://localhost:3000` 打开本地工作区控制台（Workspace Console）。

### 3. 构建并加载浏览器扩展

在第二个终端中运行：

```bash
npm run build:chrome
```

*（如果使用 Microsoft Edge，也可以运行 `npm run build:edge` 并加载 `dist/edge-mv3`。）*

1. 在 Chrome 中打开 `chrome://extensions`（或在 Edge 中打开 `edge://extensions`）。
2. 打开右上角的 **开发者模式（Developer mode）**。
3. 点击 **加载已解压的扩展程序（Load unpacked）**，选择本仓库内的 `dist/chrome-mv3` 目录。
4. 将 **AI Studio++** 固定到浏览器工具栏，点击图标即可打开侧边栏（Side Panel）。

### 4. 完成一次配对

1. 在 AI Studio++ 侧边栏中打开 **设置（Settings）→ 本地后端（Local Backend）**。
2. 粘贴后端终端输出的 **Pairing Token**（并确认 Backend URL，默认 `http://127.0.0.1:3456`）。
3. 点击 **保存并连接（Save & Connect）**。

完成以上步骤后，后续新对话无需重复配置。

---

## 日常零点击工作流

1. 访问 [https://aistudio.google.com](https://aistudio.google.com)。
2. 在 Google AI Studio 的模型选择器中选择**任意模型**。
3. 像平时一样直接开始对话。

在后台，AI Studio++ 会自动完成以下工作：
- 每次打开新对话时，自动将你的记忆、当前预设、技能和已连接的只读工具同步到 **System Instructions**（如果你填写了自定义的 System Instructions，扩展会保留你的内容不覆盖）。
- 在模型回复完成后自动监听工具调用，免打扰执行只读工作区工具、**严格只读 MCP** 查询、记忆保存和技能创建。
- 当模型请求写入文件、执行 Shell 命令或调用可写 MCP 操作时，页面会暂停并弹出清晰的 **Approve & Send Back** 审批条，由你明确确认后再执行。

你可以随时通过 AI Studio 页面底部的紧凑工具条开关 **Auto Sync** 或 **Auto-Loop**。

---

## 连接只读 MCP 服务（GitHub、Sentry、Cloudflare 与自定义）

AI Studio++ 在**侧边栏**（**Settings → Local Backend → Read-Only MCP Servers**）和**本地工作区控制台**（**MCP Servers** 标签页）中均内置了一键只读预设。

### 使用界面预设（最简单）

1. 打开侧边栏中的 **Settings → Local Backend**（或工作区控制台中的 **MCP Servers**）。
2. 选择一个预设：
   - **GitHub (Read-Only)** — 查看仓库、PR、Issue、提交记录和代码搜索。粘贴**只读权限**的 Personal Access Token（`Authorization: Bearer ghp_...`）。
   - **Sentry (Read-Only)** — 查询 Issue、堆栈跟踪、事件和项目。粘贴**只读权限**的 Sentry Auth Token（`Authorization: Bearer sntrys_...`）。
   - **Cloudflare (Read-Only)** — 搜索 Cloudflare 文档，或使用只读 API Token 连接 Cloudflare Observability / Workers MCP 地址。
   - **Custom MCP (Read-Only)** — 连接任意自定义 HTTP MCP 端点或本地 `stdio`（`npx` / CLI）MCP 服务。
3. 保持勾选 **Strict Read-Only Mode**（默认开启），然后点击 **Register Server**。

### 严格只读模式如何保护你的安全

当 MCP 服务开启 **Strict Read-Only Mode** 时：
- 服务端声明的每一个工具在展示给模型之前，都会经过严格的只读规则校验。
- 任何涉及创建、更新、删除、合并、推送、解决、部署、执行任意命令或名称未在白名单内的工具，都会在发现阶段与执行阶段被**同时过滤并拦截**。
- 服务状态会清晰显示当前生效的只读工具数量以及被拦截的可写工具数量。
- 由于仅保留安全只读操作，模型可以自动查询 GitHub、Sentry、Cloudflare 和你的自定义 MCP，无需每次读取都打断你。
- 作为纵深防御措施，**也请始终在 GitHub、Sentry 和 Cloudflare 侧签发最小权限的只读 Token**。

### 本地持久化 MCP 服务配置

通过界面添加的 MCP 服务会自动保存到后端目录的 `.aistudio-mcp-servers.json`（或环境变量 `AISTUDIO_MCP_SERVERS_FILE` 指定的路径），重启 `npm run backend` 后会自动重新连接。

你也可以直接预先编辑 `.aistudio-mcp-servers.json`：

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

> **保护敏感凭据：** 切勿将 `.env` 或 `.aistudio-mcp-servers.json` 提交到 Git。访问令牌与请求头仅保存在你的本机环境中，永远不会返回给浏览器界面。

---

## 自动记忆与自定义 / 可复用技能

### 随时间积累的长期记忆

- **自动记录：** 当你在 Google AI Studio 中提到长期偏好、编码规范、架构决策或环境信息时，模型可自动将其保存到记忆库，并在页面弹出简短的保存确认提示。
- **随时可编辑：** 随时在 AI Studio++ 侧边栏的 **记忆（Memories）** 标签页中查看、编辑、搜索、置顶或删除已保存的记忆。

### 自定义与自动创建的可复用技能（Skills）

- **直接要求创建自定义技能：** 在 AI Studio 中直接告诉模型，例如：
  - *“创建一个结合 GitHub 上下文排查 Sentry 报错的可复用 Skill。”*
  - *“把这份发布检查清单整理成一个可复用 Skill。”*
- **自动沉淀可复用技能：** 当你和模型形成稳定的多步骤工作流时，模型可直接将其保存为侧边栏技能库中的可复用 Skill。
- **随时随地调用：** 在 Google AI Studio 输入框中输入 `/` 即可自动补全并插入已保存的技能，也可以在侧边栏的 **技能（Skills）** 标签页中浏览、编辑、启用/停用、导入或导出技能。

---

## Google Drive 自动同步

AI Studio++ 将备份保存在 **Google Drive 私有应用数据目录（`appDataFolder`）**中——扩展无法查看、修改或删除你个人云盘中的其他文件。

- **扩展侧边栏（记忆、技能、预设、项目与保存项）：** 打开 **设置（Settings）→ 数据（Data）**，选择 **Google Drive**，授权账号并保持开启 **Auto-Sync to Google Drive**。每当记忆、技能、规则/预设或项目发生变化时，AI Studio++ 都会在后台自动备份（并每 15 分钟检查一次）。
- **本地工作区控制台（只读 MCP 服务目录）：** 打开控制台（`http://localhost:3000`）中的 **Google Drive Sync** 标签页并点击 **Sign in with Google**。添加或移除 MCP 服务时，非敏感的服务定义会自动同步；API Token 与认证请求头会在本地自动剥离，绝不会离开你的设备。手动覆盖、恢复或删除备份前都会要求你明确确认。

---

## 安全与隐私默认策略

- **仅限本机的伴侣后端：** 本地后端仅监听 `127.0.0.1`，且每次请求都必须携带配对令牌。
- **密钥留在本地：** 你的 Gemini API Key、MCP 认证请求头和 MCP 环境变量都仅保留在本地后端，不会暴露到浏览器扩展代码或 API 响应中。
- **工作区目录隔离：** 本地文件工具严格限定在 `AISTUDIO_SHELL_ROOT` 内，自动拦截越权路径访问。
- **状态变更显式审批：** 文件写入、Shell 命令执行以及任何非只读 MCP 操作都必须经你明确点击同意后才会运行。

---

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run backend` | 启动本地伴侣后端（`127.0.0.1:3456`） |
| `npm run dev` | 启动本地工作区控制台 + 伴侣后端（`http://localhost:3000`） |
| `npm run build:chrome` | 构建 Chrome MV3 扩展（`dist/chrome-mv3`） |
| `npm run build:edge` | 构建 Edge MV3 扩展（`dist/edge-mv3`） |
| `npm run compile` | 运行 TypeScript 类型检查 |
| `npm test` | 运行自动化测试 |

---

## 致谢与来源说明

**AI Studio++** 基于开源的 **[DeepSeek++](https://github.com/zhu1090093659/deepseek-pp)** 浏览器扩展（采用 **Apache-2.0** 协议）改造和构建。

### 项目演进说明

- **上游基础架构：** 复用并扩展了 DeepSeek++ 的 WXT + React + TypeScript MV3 扩展架构，包括基于 IndexedDB 的持久化记忆、Skills 与 `/` 斜杠命令工作流、提示词预设、项目上下文、保存片段、侧边栏界面、沙箱执行器与浏览器控制能力。
- **面向 Google AI Studio 重建：** 将目标平台重构为零点击的 `aistudio.google.com` 页面集成，新增本地 Node.js 伴侣后端（`packages/local-backend`）及可视化工作区控制台，集成 `@google/genai` SDK，新增一键 **严格只读 MCP** 预设（GitHub、Sentry、Cloudflare 与自定义 HTTP/stdio 服务）和私有 Google Drive `appDataFolder` 同步，并围绕 **AI Studio++** 全面更新了视觉、图标、多语言文案与文档。

完整的 Apache-2.0 归属声明请参阅 [NOTICE](NOTICE)。AI Studio++ 是独立的开源项目，与 Google 或 DeepSeek 无隶属关系。

---

## 许可证

Apache-2.0 — 详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。
