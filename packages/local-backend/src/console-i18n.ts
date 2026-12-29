import type { McpReadOnlyPreset } from './mcp-manager';
import type { LocalToolDefinition } from './shell-service';

export type ConsoleLocale = 'en' | 'zh-CN';

export const DEFAULT_CONSOLE_LOCALE: ConsoleLocale = 'en';
export const CONSOLE_LOCALE_STORAGE_KEY = 'aistudio_pp_console_locale';

export const CONSOLE_EN_MESSAGES = {
  // Document & Chrome
  'doc.title': 'AI Studio++ — Local Workspace & Extension Console',
  'sidebar.ariaLabel': 'Workspace navigation',
  'sidebar.nav.overview': 'Overview',
  'sidebar.nav.autoloop': 'Keyless Auto-Loop',
  'sidebar.nav.tools': 'Workspace Tools',
  'sidebar.nav.mcp': 'MCP Servers',
  'sidebar.nav.gdrive': 'Google Drive Sync',
  'sidebar.nav.playground': 'Gemini Playground',
  'sidebar.footer.backendPort': 'Backend Port',
  'sidebar.footer.targetSite': 'Target Site',
  'sidebar.footer.adaptedPrefix': 'Apache-2.0 · Adapted from ',
  'sidebar.footer.adaptedSuffix': '',

  // Topbar
  'topbar.languageAriaLabel': 'Display language',
  'topbar.refreshStatus': 'Refresh Status',

  // View 1: Overview
  'overview.title': 'Local Backend & Extension Workspace',
  'overview.desc':
    'Open Google AI Studio, pick any model, and start chatting. AI Studio++ automatically syncs your memories, skills, and read-only MCPs (GitHub, Sentry, Cloudflare, or custom) without requiring a Gemini API key.',
  'overview.kpi.backendLabel': 'Local Backend',
  'overview.kpi.backendChecking': 'Checking...',
  'overview.kpi.backendWaiting': 'Waiting for health check',
  'overview.kpi.backendOnline': 'Online',
  'overview.kpi.backendOffline': 'Offline',
  'overview.kpi.backendMeta': 'Port {port} · Local Node.js',
  'overview.kpi.backendUnreachable': 'Unable to reach backend',
  'overview.kpi.keylessLabel': 'Zero-Click Auto Mode',
  'overview.kpi.keylessReady': 'Ready',
  'overview.kpi.keylessDefaultMeta': 'Works with any AI Studio model',
  'overview.kpi.keylessWithApiMeta': 'Any AI Studio model + Side Panel API',
  'overview.kpi.keylessNoKeyMeta': 'Any AI Studio model · No API key needed',
  'overview.kpi.toolsLabel': 'Local & MCP Tools',
  'overview.kpi.toolsMeta': '{count} MCP server(s) attached',
  'overview.kpi.bundleLabel': 'Chrome Bundle',
  'overview.kpi.bundleChecking': 'Checking...',
  'overview.kpi.bundleNotBuilt': 'Not built',
  'overview.kpi.bundleNotBuiltMeta': 'Run npm run build:chrome',
  'overview.kpi.bundleBuilt': 'Built',
  'overview.kpi.bundleBuiltMeta': 'MV{manifestVersion} · v{version}',

  'overview.quickstart.title': 'Quick Start Guide',
  'overview.quickstart.copyBtn': 'Copy Commands',
  'overview.quickstart.step1Title': 'Start the local backend on your computer',
  'overview.quickstart.step1Desc':
    'Leave GEMINI_API_KEY blank in .env for 100% keyless mode on aistudio.google.com, or add a key to also enable Side Panel chat.',
  'overview.quickstart.step2Title': 'Load the unpacked extension in Chrome or Edge',
  'overview.quickstart.step2Desc':
    'Open chrome://extensions, enable Developer Mode, click Load unpacked, and select dist/chrome-mv3.',
  'overview.quickstart.step3Title': 'Pair once, then just open AI Studio & chat',
  'overview.quickstart.step3Desc':
    'Paste your terminal pairing token once under Settings → Local Backend. After that, open aistudio.google.com, choose any model, and start chatting — context sync, read-only MCPs, auto-memory, and reusable skills run automatically.',

  'overview.manifest.title': 'Extension Manifest Verification',
  'overview.manifest.loading': 'Loading manifest details...',
  'overview.manifest.workspaceRoot': 'Workspace root',
  'overview.manifest.notFound': 'No compiled manifest found at dist/chrome-mv3/manifest.json yet.',
  'overview.manifest.versionLabel': 'Manifest Version',
  'overview.manifest.versionValue': 'Chrome MV{manifestVersion} (v{version})',
  'overview.manifest.targetSiteLabel': 'Target Site',
  'overview.manifest.localHostsLabel': 'Local Hosts',

  // View 2: Keyless Auto-Loop
  'autoloop.title': 'Zero-Click Auto-Loop, Memories & Skills',
  'autoloop.desc':
    'Automatically active on every Google AI Studio chat for any model you select — zero API key required.',
  'autoloop.auto.title': 'What Happens Automatically',
  'autoloop.auto.step1Title': 'Auto-Synced System Instructions',
  'autoloop.auto.step1Desc':
    'Whenever you open a new chat on aistudio.google.com, AI Studio++ automatically populates System Instructions with your Memories, Active Preset, Skills, and local/MCP tool list (skipping if you typed your own custom instructions).',
  'autoloop.auto.step2Title': 'Hands-Free Read-Only Tools & MCPs',
  'autoloop.auto.step2Desc':
    'Read-only workspace tools and Strict Read-Only MCP servers (GitHub, Sentry, Cloudflare, custom) execute automatically and return results to AI Studio (up to 8 steps). File writes, shell commands, and write-capable MCPs pause for your explicit click on Approve & Send Back.',
  'autoloop.auto.step3Title': 'Auto-Saved Memories & Reusable Skills',
  'autoloop.auto.step3Desc':
    'As you chat, the model saves durable preferences and project facts via memory_save and creates reusable slash-command skills via skill_draft_create whenever you ask or establish a repeatable workflow — saved straight to your Side Panel library.',
  'autoloop.runner.title': 'Test Keyless Tool Runner Live',
  'autoloop.runner.desc':
    'Run a real read-only local workspace tool right now (zero Gemini API key required) and preview the exact XML block returned to Google AI Studio.',
  'autoloop.runner.pathPlaceholder': 'Relative path inside workspace (e.g. . or packages)',
  'autoloop.runner.runBtn': 'Run Workspace List',
  'autoloop.runner.initialOutput':
    'Click "Run Workspace List" to test keyless local tool execution.',
  'autoloop.runner.running': 'Running local_workspace_list...',
  'autoloop.runner.failed': 'Error: {error}',
  'autoloop.runner.defaultError': 'Tool execution failed',

  // View 3: Workspace Tools
  'tools.title': 'Workspace & MCP Tools',
  'tools.desc':
    'All local file, shell, and MCP tools currently exposed to Google AI Studio and the extension side panel.',
  'tools.filterAriaLabel': 'Filter tools by approval policy',
  'tools.filter.all': 'All',
  'tools.filter.readonly': 'Read-Only',
  'tools.filter.approval': 'Approval Required',
  'tools.searchPlaceholder': 'Search tools by name or description...',
  'tools.table.countInitial': '0 tools',
  'tools.table.countFiltered': '{filtered} of {total} tools',
  'tools.table.colName': 'Tool Name',
  'tools.table.colDesc': 'Description',
  'tools.table.colPolicy': 'Policy',
  'tools.table.colAction': 'Action',
  'tools.table.empty': 'No tools match your current filter.',
  'tools.table.policyApproval': 'Approval required',
  'tools.table.policyReadonly': 'Auto read-only',
  'tools.table.runBtn': 'Run',
  'tools.runner.titleDefault': 'Run Tool',
  'tools.runner.titleWithTool': 'Run Tool · {name}',
  'tools.runner.closeBtn': 'Close',
  'tools.runner.argsLabel': 'JSON Arguments',
  'tools.runner.executeBtn': 'Execute Tool',
  'tools.runner.policyApproval':
    'Mutating or shell action — clicking Execute Tool provides explicit approval.',
  'tools.runner.policyReadonly': 'Read-only workspace action confined to the workspace root.',
  'tools.runner.invalidJson': 'Invalid JSON arguments: {error}',
  'tools.runner.executing': 'Executing {name}...',
  'tools.runner.completed': 'Completed',
  'tools.runner.error': 'Error: {error}',
  'tools.runner.defaultError': 'Failed',

  // View 4: MCP Servers
  'mcp.title': 'Read-Only & Custom MCP Servers',
  'mcp.desc':
    'Connect GitHub, Sentry, Cloudflare, or any custom HTTP/stdio MCP server. Strict Read-Only Mode blocks all mutating or destructive tools and lets safe read-only queries run automatically.',
  'mcp.registered.title': 'Registered Servers',
  'mcp.registered.countInitial': '0 servers',
  'mcp.registered.count': '{count} server(s)',
  'mcp.registered.colServer': 'Server',
  'mcp.registered.colMode': 'Mode & Transport',
  'mcp.registered.colStatus': 'Status',
  'mcp.registered.colActions': 'Actions',
  'mcp.registered.empty':
    'No MCP servers registered yet. Pick a Read-Only preset (GitHub, Sentry, Cloudflare) or add a custom MCP server on the right.',
  'mcp.registered.modeReadonly': 'Strict Read-Only',
  'mcp.registered.modeApproval': 'Approval-Gated',
  'mcp.registered.authHeaderHint': ' · auth header',
  'mcp.registered.envVarsHint': ' · env vars',
  'mcp.registered.statusConnected': 'Connected',
  'mcp.registered.statusDisconnected': 'Disconnected',
  'mcp.registered.statusSummary': '{status} · {toolCount} tools',
  'mcp.registered.statusSummaryBlocked': '{status} · {toolCount} tools ({blocked} write blocked)',
  'mcp.registered.refreshBtn': 'Refresh',
  'mcp.registered.removeBtn': 'Remove',

  'mcp.add.title': 'Add MCP Server',
  'mcp.add.presetsLabel': 'Quick Read-Only Presets',
  'mcp.form.nameLabel': 'Server Name',
  'mcp.form.namePlaceholder': 'e.g. github, sentry, cloudflare',
  'mcp.form.transportLabel': 'Transport',
  'mcp.form.transportHttp': 'http (remote or local JSON-RPC endpoint)',
  'mcp.form.transportStdio': 'stdio (local CLI / npx command)',
  'mcp.form.commandLabelHttp': 'HTTP MCP Endpoint URL',
  'mcp.form.commandLabelStdio': 'Local CLI Command',
  'mcp.form.argsLabel': 'Arguments (space-separated, for stdio)',
  'mcp.form.authLabel': 'Authorization Header (optional, kept local)',
  'mcp.form.authPlaceholder': 'Bearer ghp_... (or raw token)',
  'mcp.form.envLabel': 'Environment Variables (optional, one KEY=VALUE per line)',
  'mcp.form.readonlyTitle': 'Strict Read-Only Mode (Recommended)',
  'mcp.form.readonlyDesc':
    'Fail-closed filter blocks write, edit, create, delete, merge, and deploy tools. Allowed read-only tools execute automatically in AI Studio Auto-Loop.',
  'mcp.form.submitBtn': 'Register Server',

  // View 5: Google Drive Sync
  'gdrive.title': 'Google Drive Auto-Sync',
  'gdrive.desc':
    'Automatically back up your AI Studio++ workspace and Read-Only MCP server catalog in a private Google Drive app folder. Secrets and API tokens are stripped locally and never uploaded.',
  'gdrive.signedOut.title': 'Connect Google Drive',
  'gdrive.signedOut.badge': 'Private App Data Folder',
  'gdrive.signedOut.intro':
    'Sign in with Google to enable automatic cloud backup in your private Google Drive app folder. AI Studio++ only accesses its own hidden app data folder and cannot read, modify, or delete any of your personal Google Drive files.',
  'gdrive.signedOut.signInBtn': 'Sign in with Google',
  'gdrive.signedOut.sidepanelNote':
    'For extension Memories, Skills, Presets & Projects auto-sync, you can also enable Auto-Sync in the Chrome Side Panel under Settings → Data.',
  'gdrive.signedIn.title': 'Connected Google Drive Account',
  'gdrive.signedIn.signOutBtn': 'Sign Out',
  'gdrive.signedIn.defaultUser': 'Signed in',
  'gdrive.signedIn.fallbackAccount': 'Google Account',
  'gdrive.signedIn.connectedBadge': 'Google Drive Connected',
  'gdrive.signedIn.autoSyncTitle': 'Auto-Sync on Workspace Changes',
  'gdrive.signedIn.autoSyncDesc':
    'Automatically uploads secret-redacted MCP server configurations to Google Drive whenever you add or remove servers and every 15 minutes while open.',
  'gdrive.signedIn.syncNowBtn': 'Sync Now to Drive',
  'gdrive.signedIn.restoreBtn': 'Restore from Drive',
  'gdrive.signedIn.refreshBtn': 'Refresh',
  'gdrive.signedIn.deleteBtn': 'Delete Backup',
  'gdrive.remote.title': 'Remote Backup Status',
  'gdrive.remote.checking': 'Checking Google Drive app folder...',
  'gdrive.remote.fetching': 'Fetching live Google Drive app folder status...',
  'gdrive.remote.empty':
    'No AI Studio++ backup exists in your Google Drive app folder yet. Click "Sync Now to Drive" to create your first backup.',
  'gdrive.remote.fileLabel': 'Backup File',
  'gdrive.remote.updatedLabel': 'Last Updated',
  'gdrive.remote.sizeLabel': 'Size',
  'gdrive.remote.sizeBytes': '{size} bytes',
  'gdrive.nav.off': 'Off',
  'gdrive.nav.on': 'On',
  'gdrive.nav.auto': 'Auto',
  'gdrive.err.sessionExpired': 'Google Drive session expired. Please sign in again.',
  'gdrive.err.sessionExpiredNotice':
    'Your Google Drive session expired. Sign in with Google again to resume auto-sync.',
  'gdrive.err.sessionExpired401': 'Google Drive session expired (401).',
  'gdrive.err.queryFailed': 'Drive query failed (HTTP {status})',
  'gdrive.err.unableToRead': 'Unable to read Google Drive status: {error}',
  'gdrive.err.captureFailed': 'Could not capture local workspace snapshot.',
  'gdrive.err.uploadFailed': 'Drive upload failed (HTTP {status})',
  'gdrive.err.createFailed': 'Drive create failed (HTTP {status})',
  'gdrive.err.autoSyncFailed': 'Auto-sync failed ({reason}): {error}',
  'gdrive.err.notConfigured': 'Google Drive sign-in is not configured for this workspace yet.',
  'gdrive.err.noAccessToken': 'Could not obtain Google Drive access token.',
  'gdrive.err.signInBlocked':
    'Sign-in was cancelled or blocked. Allow pop-ups and try again. ({error})',
  'gdrive.err.syncFailed': 'Sync failed: {error}',
  'gdrive.err.downloadFailed': 'Download failed (HTTP {status})',
  'gdrive.err.restoreFailed': 'Restore failed: {error}',
  'gdrive.err.restoreDefault': 'Restore failed',
  'gdrive.err.deleteFailed': 'Delete failed: {error}',
  'gdrive.err.deleteHttpFailed': 'Delete failed (HTTP {status})',
  'gdrive.status.autoSynced': 'Auto-synced to Google Drive',
  'gdrive.status.manualSynced': 'Synced backup to Google Drive',
  'gdrive.status.syncedAt': '{label} at {time}',
  'gdrive.status.restoredCount': 'Restored {count} MCP server(s) from Google Drive.',
  'gdrive.status.deleted': 'Deleted backup from Google Drive.',
  'gdrive.confirm.syncTitle': 'Sync to Google Drive',
  'gdrive.confirm.syncOverwrite':
    'Overwrite your existing Google Drive backup "{filename}" with your current local MCP server catalog? (Auth tokens and secrets are stripped locally and never uploaded.)',
  'gdrive.confirm.syncCreate':
    'Create a private Google Drive app-folder backup "{filename}" with your current local MCP server catalog? (Auth tokens and secrets are stripped locally.)',
  'gdrive.confirm.syncBtn': 'Sync Now',
  'gdrive.confirm.restoreTitle': 'Restore from Google Drive',
  'gdrive.confirm.restoreBody':
    'Restore {count} MCP server configuration(s) from "{filename}" into your local backend?',
  'gdrive.confirm.restoreBtn': 'Restore Backup',
  'gdrive.confirm.deleteTitle': 'Delete Google Drive Backup',
  'gdrive.confirm.deleteBody':
    'Permanently delete "{filename}" from your Google Drive app folder? This action cannot be undone.',
  'gdrive.confirm.deleteBtn': 'Delete Backup',

  // View 6: Gemini Playground
  'playground.title': 'Local Gemini Playground',
  'playground.desc':
    'Optional API mode for testing streaming Gemini responses and native function calling through your local backend.',
  'playground.modelAriaLabel': 'Gemini model',
  'playground.thinkingAriaLabel': 'Thinking level',
  'playground.thinking.low': 'Thinking: Low',
  'playground.thinking.medium': 'Thinking: Medium',
  'playground.thinking.high': 'Thinking: High',
  'playground.keyNotice':
    'GEMINI_API_KEY is not set. Keyless Mode on aistudio.google.com still works without a key — add GEMINI_API_KEY to .env only if you want to chat here or in the Side Panel.',
  'playground.promptPlaceholder':
    'Ask Gemini to inspect files in the workspace or answer a question...',
  'playground.toolsToggle': 'Enable local workspace & MCP tools',
  'playground.clearBtn': 'Clear',
  'playground.stopBtn': 'Stop',
  'playground.sendBtn': 'Send Message',
  'playground.empty':
    'No messages yet. Ask Gemini a question or ask it to inspect workspace files.',
  'playground.role.user': 'You',
  'playground.role.assistant': 'Gemini',
  'playground.thinking': 'Thinking...',
  'playground.approvalTitle': 'Approval required before running local tool(s)',
  'playground.approveBtn': 'Approve & Continue',
  'playground.denyBtn': 'Deny',
  'playground.err.requestFailed': 'Request failed: {error}',
  'playground.err.streamPrefix': 'Error: {error}',
  'playground.err.unknown': 'Unknown error',
  'playground.err.streamError': 'Stream error: {error}',

  // Confirmation Modal
  'modal.defaultTitle': 'Confirm Action',
  'modal.cancel': 'Cancel',
  'modal.confirm': 'Confirm',

  // Toasts
  'toast.statusRefreshed': 'Status refreshed',
  'toast.copiedCommands': 'Copied setup commands',
  'toast.presetLoaded': 'Loaded {label} preset (Strict Read-Only)',
  'toast.mcpRefreshed': 'Refreshed MCP server {name}',
  'toast.mcpRemoved': 'Removed MCP server {name}',
  'toast.mcpRegistered': 'Registered MCP server {name}',
  'toast.mcpRegisteredReadonly': 'Registered MCP server {name} (Strict Read-Only)',
  'toast.mcpAddFailed': 'Failed to add MCP server',
  'toast.gdriveConnected': 'Connected to Google Drive',
  'toast.gdriveSignedOut': 'Signed out of Google Drive',
  'toast.gdriveAutoSyncEnabled': 'Google Drive Auto-Sync enabled',
  'toast.gdriveAutoSyncPaused': 'Google Drive Auto-Sync paused',
  'toast.gdriveNoBackup': 'No Google Drive backup found to restore',
  'toast.gdriveRestored': 'Restored from Google Drive',
  'toast.gdriveDeleted': 'Deleted Google Drive backup',

  // MCP Read-Only Presets (packages/local-backend/src/mcp-manager.ts)
  'preset.github-readonly.label': 'GitHub (Read-Only)',
  'preset.github-readonly.description':
    'Inspect repos, PRs, issues, code search, and commits. All write/merge/push tools are blocked.',
  'preset.github-readonly.headerPlaceholder': 'Authorization: Bearer ghp_your_readonly_token',
  'preset.sentry-readonly.label': 'Sentry (Read-Only)',
  'preset.sentry-readonly.description':
    'Query Sentry issues, stack traces, events, and projects. All resolve/mutate tools are blocked.',
  'preset.sentry-readonly.headerPlaceholder': 'Authorization: Bearer sntrys_your_readonly_token',
  'preset.cloudflare-readonly.label': 'Cloudflare (Read-Only)',
  'preset.cloudflare-readonly.description':
    'Search Cloudflare docs or attach Cloudflare Observability / Workers MCP strictly read-only.',
  'preset.cloudflare-readonly.headerPlaceholder':
    'Authorization: Bearer cf_readonly_token (optional for docs)',
  'preset.custom-readonly.label': 'Custom MCP (Read-Only)',
  'preset.custom-readonly.description':
    'Connect any custom HTTP or stdio MCP server with automatic fail-closed read-only filtering.',
  'preset.custom-readonly.headerPlaceholder': 'Authorization: Bearer your_token (optional)',

  // Local Shell Tools (packages/local-backend/src/shell-service.ts)
  'tool.local_workspace_list.description':
    'List files and subdirectories inside the configured local workspace directory.',
  'tool.local_workspace_list.param.dir':
    'Relative path inside the workspace root (defaults to ".").',
  'tool.local_workspace_read.description':
    'Read a UTF-8 text file from inside the configured local workspace directory.',
  'tool.local_workspace_read.param.path': 'Relative file path inside the workspace root.',
  'tool.local_workspace_write.description':
    'Write UTF-8 text content to a file inside the configured local workspace directory (requires approval).',
  'tool.local_workspace_write.param.path': 'Relative file path inside the workspace root.',
  'tool.local_workspace_write.param.content': 'UTF-8 content to write to the file.',
  'tool.local_shell_exec.description':
    'Run a local command without shell interpolation inside the configured workspace directory (requires approval).',
  'tool.local_shell_exec.param.command':
    'Executable name to run (for example: git, node, npm, ls, rg, python3).',
  'tool.local_shell_exec.param.args':
    'Array of command-line arguments passed directly to the executable.',
  'tool.local_shell_exec.param.cwd':
    'Optional relative working directory inside the workspace root.',
  'tool.local_shell_exec.param.timeoutMs':
    'Optional execution timeout in milliseconds (default 30000, max 120000).',
} as const;

export type ConsoleMessageKey = keyof typeof CONSOLE_EN_MESSAGES;

export const CONSOLE_ZH_CN_MESSAGES: Record<ConsoleMessageKey, string> = {
  // Document & Chrome
  'doc.title': 'AI Studio++ — 本地工作区与扩展控制台',
  'sidebar.ariaLabel': '工作区导航',
  'sidebar.nav.overview': '概览',
  'sidebar.nav.autoloop': '无密钥自动循环',
  'sidebar.nav.tools': '工作区工具',
  'sidebar.nav.mcp': 'MCP 服务器',
  'sidebar.nav.gdrive': 'Google Drive 同步',
  'sidebar.nav.playground': 'Gemini 演练场',
  'sidebar.footer.backendPort': '后端端口',
  'sidebar.footer.targetSite': '目标站点',
  'sidebar.footer.adaptedPrefix': 'Apache-2.0 · 基于 ',
  'sidebar.footer.adaptedSuffix': ' 改编',

  // Topbar
  'topbar.languageAriaLabel': '界面语言',
  'topbar.refreshStatus': '刷新状态',

  // View 1: Overview
  'overview.title': '本地后端与扩展工作区',
  'overview.desc':
    '打开 Google AI Studio，选择任意模型即可开始对话。AI Studio++ 会自动同步你的记忆、技能与只读 MCP（GitHub、Sentry、Cloudflare 或自定义服务），无需配置 Gemini API 密钥。',
  'overview.kpi.backendLabel': '本地后端',
  'overview.kpi.backendChecking': '检测中...',
  'overview.kpi.backendWaiting': '等待健康检查',
  'overview.kpi.backendOnline': '在线',
  'overview.kpi.backendOffline': '离线',
  'overview.kpi.backendMeta': '端口 {port} · 本地 Node.js',
  'overview.kpi.backendUnreachable': '无法连接本地后端',
  'overview.kpi.keylessLabel': '零点击自动模式',
  'overview.kpi.keylessReady': '就绪',
  'overview.kpi.keylessDefaultMeta': '支持任意 AI Studio 模型',
  'overview.kpi.keylessWithApiMeta': '支持任意 AI Studio 模型 + 侧边栏 API',
  'overview.kpi.keylessNoKeyMeta': '支持任意 AI Studio 模型 · 无需 API 密钥',
  'overview.kpi.toolsLabel': '本地与 MCP 工具',
  'overview.kpi.toolsMeta': '已挂载 {count} 个 MCP 服务器',
  'overview.kpi.bundleLabel': 'Chrome 扩展包',
  'overview.kpi.bundleChecking': '检测中...',
  'overview.kpi.bundleNotBuilt': '未构建',
  'overview.kpi.bundleNotBuiltMeta': '请运行 npm run build:chrome',
  'overview.kpi.bundleBuilt': '已构建',
  'overview.kpi.bundleBuiltMeta': 'MV{manifestVersion} · v{version}',

  'overview.quickstart.title': '快速上手指南',
  'overview.quickstart.copyBtn': '复制命令',
  'overview.quickstart.step1Title': '在本机启动本地后端',
  'overview.quickstart.step1Desc':
    '在 .env 中将 GEMINI_API_KEY 留空即可在 aistudio.google.com 上使用纯无密钥模式，或填写密钥以同时启用侧边栏对话。',
  'overview.quickstart.step2Title': '在 Chrome 或 Edge 中加载已解压的扩展',
  'overview.quickstart.step2Desc':
    '打开 chrome://extensions，开启开发者模式，点击「加载已解压的扩展程序」，然后选择 dist/chrome-mv3 目录。',
  'overview.quickstart.step3Title': '配对一次，即可直接打开 AI Studio 开始对话',
  'overview.quickstart.step3Desc':
    '在「设置 → 本地后端」中粘贴一次终端输出的配对令牌。之后打开 aistudio.google.com 选择任意模型即可对话——上下文同步、只读 MCP、自动记忆与可复用技能都会自动运行。',

  'overview.manifest.title': '扩展清单校验',
  'overview.manifest.loading': '正在加载清单信息...',
  'overview.manifest.workspaceRoot': '工作区根目录',
  'overview.manifest.notFound': '在 dist/chrome-mv3/manifest.json 中尚未找到已编译的扩展清单。',
  'overview.manifest.versionLabel': '清单版本',
  'overview.manifest.versionValue': 'Chrome MV{manifestVersion} (v{version})',
  'overview.manifest.targetSiteLabel': '目标站点',
  'overview.manifest.localHostsLabel': '本地主机权限',

  // View 2: Keyless Auto-Loop
  'autoloop.title': '零点击自动循环、记忆与技能',
  'autoloop.desc': '在 Google AI Studio 的每次对话中对任意所选模型自动生效——无需配置 API 密钥。',
  'autoloop.auto.title': '自动执行流程',
  'autoloop.auto.step1Title': '自动同步系统指令',
  'autoloop.auto.step1Desc':
    '每当你在 aistudio.google.com 开启新对话时，AI Studio++ 会自动将记忆、当前预设、技能和本地/MCP 工具列表写入系统指令（若你已填写自定义指令则跳过）。',
  'autoloop.auto.step2Title': '免干预只读工具与 MCP',
  'autoloop.auto.step2Desc':
    '只读工作区工具与严格只读 MCP 服务器（GitHub、Sentry、Cloudflare 及自定义服务）会自动执行并将结果返回给 AI Studio（最多 8 步）。文件写入、Shell 命令和具备写权限的 MCP 会暂停等待你点击「批准并回传」。',
  'autoloop.auto.step3Title': '自动保存记忆与可复用技能',
  'autoloop.auto.step3Desc':
    '在对话过程中，模型会通过 memory_save 自动保存长期偏好与项目事实，并在你要求或形成可重复流程时通过 skill_draft_create 创建斜杠命令技能——直接保存到侧边栏资源库。',
  'autoloop.runner.title': '实时测试无密钥工具运行器',
  'autoloop.runner.desc':
    '立即运行真实的只读本地工作区工具（无需 Gemini API 密钥），并预览返回给 Google AI Studio 的精确 XML 块。',
  'autoloop.runner.pathPlaceholder': '工作区内的相对路径（例如 . 或 packages）',
  'autoloop.runner.runBtn': '运行工作区列表',
  'autoloop.runner.initialOutput': '点击「运行工作区列表」以测试无密钥本地工具执行。',
  'autoloop.runner.running': '正在运行 local_workspace_list...',
  'autoloop.runner.failed': '错误：{error}',
  'autoloop.runner.defaultError': '工具执行失败',

  // View 3: Workspace Tools
  'tools.title': '工作区与 MCP 工具',
  'tools.desc': '当前暴露给 Google AI Studio 与扩展侧边栏的所有本地文件、Shell 与 MCP 工具。',
  'tools.filterAriaLabel': '按审批策略筛选工具',
  'tools.filter.all': '全部',
  'tools.filter.readonly': '只读',
  'tools.filter.approval': '需审批',
  'tools.searchPlaceholder': '按工具名称或描述搜索...',
  'tools.table.countInitial': '0 个工具',
  'tools.table.countFiltered': '显示 {filtered} / 共 {total} 个工具',
  'tools.table.colName': '工具名称',
  'tools.table.colDesc': '描述',
  'tools.table.colPolicy': '策略',
  'tools.table.colAction': '操作',
  'tools.table.empty': '没有符合当前筛选条件的工具。',
  'tools.table.policyApproval': '需要审批',
  'tools.table.policyReadonly': '自动只读',
  'tools.table.runBtn': '运行',
  'tools.runner.titleDefault': '运行工具',
  'tools.runner.titleWithTool': '运行工具 · {name}',
  'tools.runner.closeBtn': '关闭',
  'tools.runner.argsLabel': 'JSON 参数',
  'tools.runner.executeBtn': '执行工具',
  'tools.runner.policyApproval': '写入或 Shell 操作——点击「执行工具」即表示明确授权。',
  'tools.runner.policyReadonly': '限定在工作区根目录内的只读工作区操作。',
  'tools.runner.invalidJson': 'JSON 参数无效：{error}',
  'tools.runner.executing': '正在执行 {name}...',
  'tools.runner.completed': '已完成',
  'tools.runner.error': '错误：{error}',
  'tools.runner.defaultError': '执行失败',

  // View 4: MCP Servers
  'mcp.title': '只读与自定义 MCP 服务器',
  'mcp.desc':
    '连接 GitHub、Sentry、Cloudflare 或任意自定义 HTTP/stdio MCP 服务器。严格只读模式会拦截所有修改或破坏性工具，并让安全的只读查询自动运行。',
  'mcp.registered.title': '已注册服务器',
  'mcp.registered.countInitial': '0 个服务器',
  'mcp.registered.count': '{count} 个服务器',
  'mcp.registered.colServer': '服务器',
  'mcp.registered.colMode': '模式与传输',
  'mcp.registered.colStatus': '状态',
  'mcp.registered.colActions': '操作',
  'mcp.registered.empty':
    '尚未注册任何 MCP 服务器。可在右侧选择只读预设（GitHub、Sentry、Cloudflare）或添加自定义 MCP 服务器。',
  'mcp.registered.modeReadonly': '严格只读',
  'mcp.registered.modeApproval': '需审批授权',
  'mcp.registered.authHeaderHint': ' · 认证请求头',
  'mcp.registered.envVarsHint': ' · 环境变量',
  'mcp.registered.statusConnected': '已连接',
  'mcp.registered.statusDisconnected': '未连接',
  'mcp.registered.statusSummary': '{status} · {toolCount} 个工具',
  'mcp.registered.statusSummaryBlocked':
    '{status} · {toolCount} 个工具（已拦截 {blocked} 个写入工具）',
  'mcp.registered.refreshBtn': '刷新',
  'mcp.registered.removeBtn': '移除',

  'mcp.add.title': '添加 MCP 服务器',
  'mcp.add.presetsLabel': '快捷只读预设',
  'mcp.form.nameLabel': '服务器名称',
  'mcp.form.namePlaceholder': '例如 github、sentry、cloudflare',
  'mcp.form.transportLabel': '传输方式',
  'mcp.form.transportHttp': 'http（远程或本地 JSON-RPC 端点）',
  'mcp.form.transportStdio': 'stdio（本地 CLI / npx 命令）',
  'mcp.form.commandLabelHttp': 'HTTP MCP 端点 URL',
  'mcp.form.commandLabelStdio': '本地 CLI 命令',
  'mcp.form.argsLabel': '参数（以空格分隔，仅 stdio 使用）',
  'mcp.form.authLabel': 'Authorization 请求头（可选，仅保存在本地）',
  'mcp.form.authPlaceholder': 'Bearer ghp_...（或原始令牌）',
  'mcp.form.envLabel': '环境变量（可选，每行一个 KEY=VALUE）',
  'mcp.form.readonlyTitle': '严格只读模式（推荐）',
  'mcp.form.readonlyDesc':
    '默认拒绝策略会拦截写入、编辑、创建、删除、合并与部署类工具。允许的只读工具将在 AI Studio 自动循环中自动执行。',
  'mcp.form.submitBtn': '注册服务器',

  // View 5: Google Drive Sync
  'gdrive.title': 'Google Drive 自动同步',
  'gdrive.desc':
    '自动将 AI Studio++ 工作区与只读 MCP 服务器目录备份到私有的 Google Drive 应用文件夹中。密钥与 API 令牌会在本地剥离，绝不会上传。',
  'gdrive.signedOut.title': '连接 Google Drive',
  'gdrive.signedOut.badge': '私有应用数据文件夹',
  'gdrive.signedOut.intro':
    '登录 Google 账号以在私有的 Google Drive 应用文件夹中启用自动云端备份。AI Studio++ 仅访问其专属的隐藏应用数据目录，无法读取、修改或删除你的任何个人 Google Drive 文件。',
  'gdrive.signedOut.signInBtn': '使用 Google 账号登录',
  'gdrive.signedOut.sidepanelNote':
    '如需自动同步扩展的记忆、技能、预设与项目，也可以在 Chrome 侧边栏的「设置 → 数据」中启用自动同步。',
  'gdrive.signedIn.title': '已连接的 Google Drive 账号',
  'gdrive.signedIn.signOutBtn': '退出登录',
  'gdrive.signedIn.defaultUser': '已登录',
  'gdrive.signedIn.fallbackAccount': 'Google 账号',
  'gdrive.signedIn.connectedBadge': 'Google Drive 已连接',
  'gdrive.signedIn.autoSyncTitle': '工作区变更时自动同步',
  'gdrive.signedIn.autoSyncDesc':
    '每当你添加或移除 MCP 服务器时，以及控制台打开期间每隔 15 分钟，自动将已脱敏的 MCP 服务器配置上传至 Google Drive。',
  'gdrive.signedIn.syncNowBtn': '立即同步到 Drive',
  'gdrive.signedIn.restoreBtn': '从 Drive 恢复',
  'gdrive.signedIn.refreshBtn': '刷新',
  'gdrive.signedIn.deleteBtn': '删除备份',
  'gdrive.remote.title': '远端备份状态',
  'gdrive.remote.checking': '正在检查 Google Drive 应用文件夹...',
  'gdrive.remote.fetching': '正在获取 Google Drive 应用文件夹实时状态...',
  'gdrive.remote.empty':
    '你的 Google Drive 应用文件夹中尚未存在 AI Studio++ 备份。点击「立即同步到 Drive」以创建首个备份。',
  'gdrive.remote.fileLabel': '备份文件',
  'gdrive.remote.updatedLabel': '最后更新时间',
  'gdrive.remote.sizeLabel': '文件大小',
  'gdrive.remote.sizeBytes': '{size} 字节',
  'gdrive.nav.off': '关闭',
  'gdrive.nav.on': '开启',
  'gdrive.nav.auto': '自动',
  'gdrive.err.sessionExpired': 'Google Drive 会话已过期，请重新登录。',
  'gdrive.err.sessionExpiredNotice':
    '你的 Google Drive 会话已过期，请重新使用 Google 账号登录以恢复自动同步。',
  'gdrive.err.sessionExpired401': 'Google Drive 会话已过期 (401)。',
  'gdrive.err.queryFailed': 'Drive 查询失败（HTTP {status}）',
  'gdrive.err.unableToRead': '无法读取 Google Drive 状态：{error}',
  'gdrive.err.captureFailed': '无法获取本地工作区快照。',
  'gdrive.err.uploadFailed': 'Drive 上传失败（HTTP {status}）',
  'gdrive.err.createFailed': 'Drive 创建文件失败（HTTP {status}）',
  'gdrive.err.autoSyncFailed': '自动同步失败（{reason}）：{error}',
  'gdrive.err.notConfigured': '当前工作区尚未配置 Google Drive 登录。',
  'gdrive.err.noAccessToken': '无法获取 Google Drive 访问令牌。',
  'gdrive.err.signInBlocked': '登录已取消或被浏览器拦截，请允许弹窗后重试。（{error}）',
  'gdrive.err.syncFailed': '同步失败：{error}',
  'gdrive.err.downloadFailed': '下载失败（HTTP {status}）',
  'gdrive.err.restoreFailed': '恢复失败：{error}',
  'gdrive.err.restoreDefault': '恢复失败',
  'gdrive.err.deleteFailed': '删除失败：{error}',
  'gdrive.err.deleteHttpFailed': '删除失败（HTTP {status}）',
  'gdrive.status.autoSynced': '已自动同步至 Google Drive',
  'gdrive.status.manualSynced': '已同步备份至 Google Drive',
  'gdrive.status.syncedAt': '{label}（{time}）',
  'gdrive.status.restoredCount': '已从 Google Drive 恢复 {count} 个 MCP 服务器配置。',
  'gdrive.status.deleted': '已从 Google Drive 删除备份。',
  'gdrive.confirm.syncTitle': '同步到 Google Drive',
  'gdrive.confirm.syncOverwrite':
    '确定使用当前本地 MCP 服务器目录覆盖现有的 Google Drive 备份“{filename}”吗？（认证令牌与密钥会在本地剥离，绝不会上传。）',
  'gdrive.confirm.syncCreate':
    '确定在私有的 Google Drive 应用文件夹中创建备份“{filename}”以保存当前本地 MCP 服务器目录吗？（认证令牌与密钥会在本地剥离。）',
  'gdrive.confirm.syncBtn': '立即同步',
  'gdrive.confirm.restoreTitle': '从 Google Drive 恢复',
  'gdrive.confirm.restoreBody': '确定从“{filename}”恢复 {count} 个 MCP 服务器配置到本地后端吗？',
  'gdrive.confirm.restoreBtn': '恢复备份',
  'gdrive.confirm.deleteTitle': '删除 Google Drive 备份',
  'gdrive.confirm.deleteBody':
    '确定从 Google Drive 应用文件夹中永久删除“{filename}”吗？此操作无法撤销。',
  'gdrive.confirm.deleteBtn': '删除备份',

  // View 6: Gemini Playground
  'playground.title': '本地 Gemini 演练场',
  'playground.desc': '可选的 API 模式，用于通过本地后端测试 Gemini 流式响应和原生函数调用。',
  'playground.modelAriaLabel': 'Gemini 模型',
  'playground.thinkingAriaLabel': '思考深度',
  'playground.thinking.low': '思考深度：低',
  'playground.thinking.medium': '思考深度：中',
  'playground.thinking.high': '思考深度：高',
  'playground.keyNotice':
    '未设置 GEMINI_API_KEY。aistudio.google.com 上的无密钥模式仍可正常使用——仅当你需要在此处或侧边栏直接对话时，才需在 .env 中添加 GEMINI_API_KEY。',
  'playground.promptPlaceholder': '让 Gemini 检查工作区文件或回答问题...',
  'playground.toolsToggle': '启用本地工作区与 MCP 工具',
  'playground.clearBtn': '清空',
  'playground.stopBtn': '停止',
  'playground.sendBtn': '发送消息',
  'playground.empty': '暂无消息。向 Gemini 提问，或让它检查工作区中的文件。',
  'playground.role.user': '你',
  'playground.role.assistant': 'Gemini',
  'playground.thinking': '思考中...',
  'playground.approvalTitle': '运行以下本地工具前需要你的批准',
  'playground.approveBtn': '批准并继续',
  'playground.denyBtn': '拒绝',
  'playground.err.requestFailed': '请求失败：{error}',
  'playground.err.streamPrefix': '错误：{error}',
  'playground.err.unknown': '未知错误',
  'playground.err.streamError': '流式传输错误：{error}',

  // Confirmation Modal
  'modal.defaultTitle': '确认操作',
  'modal.cancel': '取消',
  'modal.confirm': '确认',

  // Toasts
  'toast.statusRefreshed': '状态已刷新',
  'toast.copiedCommands': '已复制安装命令',
  'toast.presetLoaded': '已载入 {label} 预设（严格只读）',
  'toast.mcpRefreshed': '已刷新 MCP 服务器 {name}',
  'toast.mcpRemoved': '已移除 MCP 服务器 {name}',
  'toast.mcpRegistered': '已注册 MCP 服务器 {name}',
  'toast.mcpRegisteredReadonly': '已注册 MCP 服务器 {name}（严格只读）',
  'toast.mcpAddFailed': '添加 MCP 服务器失败',
  'toast.gdriveConnected': '已连接到 Google Drive',
  'toast.gdriveSignedOut': '已退出 Google Drive 登录',
  'toast.gdriveAutoSyncEnabled': '已启用 Google Drive 自动同步',
  'toast.gdriveAutoSyncPaused': '已暂停 Google Drive 自动同步',
  'toast.gdriveNoBackup': '未找到可恢复的 Google Drive 备份',
  'toast.gdriveRestored': '已从 Google Drive 恢复',
  'toast.gdriveDeleted': '已删除 Google Drive 备份',

  // MCP Read-Only Presets (packages/local-backend/src/mcp-manager.ts)
  'preset.github-readonly.label': 'GitHub（只读）',
  'preset.github-readonly.description':
    '查看仓库、PR、Issue、代码搜索与提交记录。所有写入/合并/推送工具均已拦截。',
  'preset.github-readonly.headerPlaceholder': 'Authorization: Bearer ghp_你的只读令牌',
  'preset.sentry-readonly.label': 'Sentry（只读）',
  'preset.sentry-readonly.description':
    '查询 Sentry 问题、堆栈跟踪、事件与项目。所有解决/修改类工具均已拦截。',
  'preset.sentry-readonly.headerPlaceholder': 'Authorization: Bearer sntrys_你的只读令牌',
  'preset.cloudflare-readonly.label': 'Cloudflare（只读）',
  'preset.cloudflare-readonly.description':
    '搜索 Cloudflare 文档或以严格只读模式连接 Cloudflare Observability / Workers MCP。',
  'preset.cloudflare-readonly.headerPlaceholder':
    'Authorization: Bearer cf_只读令牌（文档查询可选）',
  'preset.custom-readonly.label': '自定义 MCP（只读）',
  'preset.custom-readonly.description':
    '连接任意自定义 HTTP 或 stdio MCP 服务器，并自动启用默认拒绝的只读过滤。',
  'preset.custom-readonly.headerPlaceholder': 'Authorization: Bearer 你的令牌（可选）',

  // Local Shell Tools (packages/local-backend/src/shell-service.ts)
  'tool.local_workspace_list.description': '列出已配置的本地工作区目录中的文件与子目录。',
  'tool.local_workspace_list.param.dir': '工作区根目录内的相对路径（默认为 "."）。',
  'tool.local_workspace_read.description': '读取已配置的本地工作区目录中的 UTF-8 文本文件。',
  'tool.local_workspace_read.param.path': '工作区根目录内的相对文件路径。',
  'tool.local_workspace_write.description':
    '将 UTF-8 文本内容写入已配置的本地工作区目录中的文件（需要审批）。',
  'tool.local_workspace_write.param.path': '工作区根目录内的相对文件路径。',
  'tool.local_workspace_write.param.content': '要写入文件的 UTF-8 文本内容。',
  'tool.local_shell_exec.description':
    '在已配置的工作区目录内以无 Shell 插值方式运行本地命令（需要审批）。',
  'tool.local_shell_exec.param.command':
    '要运行的可执行程序名称（例如：git、node、npm、ls、rg、python3）。',
  'tool.local_shell_exec.param.args': '直接传递给可执行程序的命令行参数数组。',
  'tool.local_shell_exec.param.cwd': '工作区根目录内可选的相对工作目录。',
  'tool.local_shell_exec.param.timeoutMs': '可选的执行超时时间（毫秒，默认 30000，最大 120000）。',
};

export const CONSOLE_MESSAGES: Record<ConsoleLocale, Record<ConsoleMessageKey, string>> = {
  en: CONSOLE_EN_MESSAGES,
  'zh-CN': CONSOLE_ZH_CN_MESSAGES,
};

export function normalizeConsoleLocale(input: string | null | undefined): ConsoleLocale {
  if (typeof input === 'string' && input.trim().toLowerCase().startsWith('zh')) {
    return 'zh-CN';
  }
  return DEFAULT_CONSOLE_LOCALE;
}

export function translateConsole(
  locale: ConsoleLocale,
  key: string,
  params?: Record<string, string | number>,
): string {
  const dict = CONSOLE_MESSAGES[locale] ?? CONSOLE_EN_MESSAGES;
  const fallback = CONSOLE_EN_MESSAGES as Record<string, string>;
  const template = (dict as Record<string, string>)[key] ?? fallback[key] ?? key;
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    if (Object.prototype.hasOwnProperty.call(params, name)) {
      return String(params[name]);
    }
    return match;
  });
}

export function localizeMcpPresets(
  presets: readonly McpReadOnlyPreset[],
  locale: ConsoleLocale,
): McpReadOnlyPreset[] {
  return presets.map((preset) => {
    const labelKey = `preset.${preset.id}.label`;
    const descKey = `preset.${preset.id}.description`;
    const headerKey = `preset.${preset.id}.headerPlaceholder`;
    const dict = CONSOLE_MESSAGES[locale] ?? CONSOLE_EN_MESSAGES;
    const hasLabel = Object.prototype.hasOwnProperty.call(dict, labelKey);
    const hasDesc = Object.prototype.hasOwnProperty.call(dict, descKey);
    const hasHeader = Object.prototype.hasOwnProperty.call(dict, headerKey);

    return {
      ...preset,
      label: hasLabel ? translateConsole(locale, labelKey) : preset.label,
      description: hasDesc ? translateConsole(locale, descKey) : preset.description,
      ...(preset.headerPlaceholder !== undefined
        ? {
            headerPlaceholder: hasHeader
              ? translateConsole(locale, headerKey)
              : preset.headerPlaceholder,
          }
        : {}),
    };
  });
}

export function localizeLocalTools(
  tools: readonly LocalToolDefinition[],
  locale: ConsoleLocale,
): LocalToolDefinition[] {
  const dict = CONSOLE_MESSAGES[locale] ?? CONSOLE_EN_MESSAGES;
  return tools.map((tool) => {
    if (tool.provider !== 'local-shell') {
      return tool;
    }
    const descKey = `tool.${tool.name}.description`;
    const localizedDesc = Object.prototype.hasOwnProperty.call(dict, descKey)
      ? translateConsole(locale, descKey)
      : tool.description;

    const localizedProps: LocalToolDefinition['parameters']['properties'] = {};
    for (const [paramName, paramSpec] of Object.entries(tool.parameters.properties)) {
      const paramKey = `tool.${tool.name}.param.${paramName}`;
      localizedProps[paramName] = {
        ...paramSpec,
        description: Object.prototype.hasOwnProperty.call(dict, paramKey)
          ? translateConsole(locale, paramKey)
          : paramSpec.description,
      };
    }

    return {
      ...tool,
      description: localizedDesc,
      parameters: {
        ...tool.parameters,
        properties: localizedProps,
      },
    };
  });
}

export function serializeConsoleDictionariesForScript(): string {
  return JSON.stringify(CONSOLE_MESSAGES)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}
