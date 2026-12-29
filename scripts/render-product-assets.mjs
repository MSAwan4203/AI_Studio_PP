#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');
const tempDir = path.join(root, '.tmp-product-assets');
const packageJson = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
const version = packageJson.version;

await fs.rm(tempDir, { recursive: true, force: true });
await fs.mkdir(tempDir, { recursive: true });

const renderer = await detectRenderer();
console.log(`Using PNG renderer: ${renderer.kind} (${renderer.bin})`);

// README header is curated from the original logo artwork; do not regenerate it
// from synthetic UI panels when refreshing product screenshots.
const outputs = [
  ['docs/chrome-web-store/assets/small-promo.png', 440, 280, promoSvg()],
  [
    'docs/chrome-web-store/assets/screenshot-inline-tools-1280x800.png',
    1280,
    800,
    storeScreenshotEnSvg(),
  ],
  [
    'docs/chrome-web-store/assets/screenshot-inline-tools-zh-cn-1280x800.png',
    1280,
    800,
    storeScreenshotZhSvg(),
  ],
  [
    'assets/screenshot-sidepanel-memory.png',
    760,
    1600,
    sidepanelSvg({
      activeTab: '资料',
      activeSubTab: '记忆',
      title: '记忆',
      meta: '共 4 条记忆',
      description: '长期影响 AI Studio++ 回复的用户偏好、反馈、话题背景和参考资料。',
      filters: ['全部', '用户', '反馈', '话题', '参考'],
      cards: [
        [
          '用户',
          '文档风格偏好',
          '公开 README 与商店文案保持中英文一致，清晰说明用户可感知的功能价值。',
          ['README', '双语'],
          true,
        ],
        [
          '反馈',
          '修复严重问题时少问多做',
          '当问题被定性为严重阻塞项时，先沿根因完整追踪、修复、验证，再汇报结果。',
          ['协作', '质量'],
          true,
        ],
        [
          '话题',
          'AI Studio++ 产品主线',
          '运行在 Google AI Studio 侧边栏与本地伴侣后端的工作台，统一管理记忆、Skill 与只读 MCP。',
          ['产品', '发布'],
          false,
        ],
        [
          '参考',
          'Chrome Web Store 发布检查',
          '商店截图、权限说明、隐私政策、zip 资产和双语文案必须同步验证。',
          ['store', 'release'],
          false,
        ],
      ],
    }),
  ],
  [
    'assets/screenshot-sidepanel-saved.png',
    760,
    1600,
    sidepanelSvg({
      activeTab: '资料',
      activeSubTab: '保存',
      title: '保存',
      meta: '共 3 条保存项',
      description: '收藏常用提示词、参考链接和对话片段，下一次在 Google AI Studio 聊天可直接插入。',
      filters: ['片段', '书签', 'Markdown', 'JSON'],
      cards: [
        [
          '片段',
          '发布说明骨架',
          '这次版本的主线是：把 Google AI Studio 扩展成带长期记忆、Skill 与只读 MCP 的工作台。',
          ['release', 'README'],
          false,
        ],
        [
          '书签',
          'Chrome Web Store 提交流程',
          'docs/chrome-web-store/submission.md',
          ['store', 'checklist'],
          false,
        ],
        [
          '片段',
          'PR 安全评审提示词',
          '先核对权限变更与数据边界，再检查只读约束与测试覆盖，最后输出改进建议。',
          ['prompt', 'review'],
          false,
        ],
      ],
    }),
  ],
  [
    'assets/screenshot-sidepanel-projects.png',
    760,
    1600,
    sidepanelSvg({
      activeTab: '项目',
      title: '项目',
      meta: '2 个项目 · 2 个会话',
      description:
        '把会话、项目指令和项目内记忆绑定在一起，让 AI Studio++ 在同一任务线上持续理解上下文。',
      filters: ['后端重构', 'AI Studio++ 发布'],
      cards: [
        [
          '项目',
          '后端重构',
          '长期跟踪本地伴侣后端架构、MCP 只读策略与测试覆盖，持续复用项目指令。',
          ['1 个会话', '1 条项目记忆'],
          true,
        ],
        [
          '会话',
          '只读 MCP 策略核对',
          '已绑定到「后端重构」，下一次新对话可自动带入上下文与项目约束。',
          ['2 小时前'],
          false,
        ],
        [
          '项目',
          'AI Studio++ 发布',
          '双语 README、Chrome Web Store 商店文案、截图与发布校验清单。',
          ['release', 'docs'],
          false,
        ],
      ],
    }),
  ],
  [
    'assets/screenshot-sidepanel-skill.png',
    760,
    1600,
    sidepanelSvg({
      activeTab: '能力',
      activeSubTab: '技能',
      title: '技能',
      meta: '16 个 Skill · 15 个启用',
      description:
        '为固定工作流保存可复用的指令模板，输入 / 即可唤起，也支持从本地或 GitHub 导入。',
      filters: ['内置', '官方', '自定义', 'GitHub'],
      cards: [
        [
          '内置',
          'memory-manager',
          '提炼稳定偏好、项目背景和长期参考资料，自动写入记忆库。',
          ['启用', '内置'],
          true,
        ],
        [
          '官方',
          'officecli',
          '创建、分析和修改 Office 文档，适合报告、表格和演示材料。',
          ['文档', '工具'],
          false,
        ],
        [
          '自定义',
          'sentry-triage',
          '结合 GitHub 上下文排查 Sentry 报错，生成根因与修复计划。',
          ['Sentry', 'GitHub'],
          false,
        ],
        [
          'GitHub',
          'store-listing',
          '核对商店截图、短描述、权限说明、隐私政策与双语发布材料。',
          ['Chrome Web Store'],
          false,
        ],
      ],
    }),
  ],
  [
    'assets/screenshot-sidepanel-mcp.png',
    760,
    1600,
    sidepanelSvg({
      activeTab: '能力',
      activeSubTab: 'MCP',
      title: 'MCP',
      meta: '3 个只读服务 · 12 个工具',
      description:
        '通过本地伴侣后端连接 GitHub、Sentry、Cloudflare 或自定义 HTTP/stdio MCP 服务，默认开启严格只读模式。',
      filters: ['全部', '只读', 'HTTP', 'Local'],
      cards: [
        [
          'HTTP',
          'GitHub (Read-Only)',
          'ready · 6 个只读工具 · 已拦截 14 个写操作。支持代码搜索、PR 与 Issue 查询。',
          ['read-only', 'auto'],
          true,
        ],
        [
          'HTTP',
          'Sentry (Read-Only)',
          'ready · 4 个只读工具 · 已拦截 5 个写操作。查询报错堆栈与项目事件。',
          ['read-only', 'auto'],
          false,
        ],
        [
          'Native',
          'Local Companion Backend',
          'ready · 127.0.0.1:3456 · 工作区文件读取免打扰，写入与 Shell 需确认。',
          ['paired', 'local'],
          false,
        ],
      ],
    }),
  ],
  [
    'assets/screenshot-sidepanel-tools.png',
    760,
    1600,
    sidepanelSvg({
      activeTab: '能力',
      activeSubTab: '工具',
      title: '工具',
      meta: 'Web + Sandbox + 工作区历史',
      description: '管理内置联网搜索、网页抓取、隔离浏览器沙箱与本地伴侣工具调用记录。',
      filters: ['Web Search', 'Web Fetch', 'Sandbox', '诊断'],
      cards: [
        ['内置', 'web_search', '在聊天中搜索网页并返回可引用标题、链接与摘要。', ['已启用'], true],
        ['内置', 'web_fetch', '读取指定网页正文，补充事实源与文档上下文。', ['已启用'], false],
        [
          'MCP',
          'workspace_read',
          '在 AISTUDIO_SHELL_ROOT 隔离目录内安全读取本地项目文件。',
          ['ready', 'local'],
          false,
        ],
        [
          '历史',
          'web_search',
          '搜索完成 · 已把 5 条结果整理为 Google AI Studio 对话摘要。',
          ['12 分钟前'],
          false,
        ],
      ],
    }),
  ],
  [
    'assets/screenshot-sidepanel-browser.png',
    760,
    1600,
    sidepanelSvg({
      activeTab: '能力',
      activeSubTab: '浏览器',
      title: '浏览器控制',
      meta: '已启用 · 目标标签 12',
      description:
        '把用户选定的单个标签页以 Accessibility Tree 快照暴露给模型，随时可停用或断开附着。',
      filters: ['目标', '快照', '动作', '安全'],
      cards: [
        [
          '状态',
          '控制已启用',
          '目标标签：Google AI Studio Docs。每次动作后返回结构化文本快照。',
          ['enabled', 'tab 12'],
          true,
        ],
        [
          '快照',
          '节点与文本预算',
          '最多 400 个节点，文本上限 24,000 bytes，保持对话上下文清晰可控。',
          ['snapshot'],
          false,
        ],
        [
          '动作',
          '可用浏览器工具',
          'navigate、click、fill、key、wait_for、snapshot 等动作按需暴露。',
          ['browser tools'],
          false,
        ],
      ],
    }),
  ],
  [
    'assets/screenshot-sidepanel-automation.png',
    760,
    1600,
    sidepanelSvg({
      activeTab: '能力',
      activeSubTab: '自动化',
      title: '自动化',
      meta: '2 个任务 · 1 个启用',
      description:
        '把固定提示词安排为手动或定时任务，自动在 Google AI Studio 中运行并保留历史记录。',
      filters: ['全部', '启用', '暂停', '定时'],
      cards: [
        [
          '定时',
          '每日 Sentry 异常巡检',
          '工作日 09:00 运行。结合只读 Sentry 与 GitHub MCP 汇总新增异常与根因线索。',
          ['active', 'Asia/Shanghai'],
          true,
        ],
        [
          '运行',
          '最近一次运行成功',
          '已汇总 3 条高优先级事件并保存运行记录。',
          ['2 小时前'],
          false,
        ],
        ['手动', '每周项目复盘', '总结本周项目上下文、关键结论与下周跟进项。', ['paused'], false],
      ],
    }),
  ],
  [
    'assets/screenshot-sidepanel-settings.png',
    760,
    1600,
    sidepanelSvg({
      activeTab: '设置',
      title: '设置',
      meta: `v${version}`,
      description:
        '配置本地伴侣后端配对、Google Drive 私有同步、中英文语言、外观与提示词注入策略。',
      filters: ['本地后端', '同步', '语言', '外观'],
      cards: [
        [
          '状态',
          '本地伴侣后端',
          '已配对 http://127.0.0.1:3456 · 严格只读 MCP 与受限工作区工具就绪。',
          ['paired', 'local'],
          true,
        ],
        [
          '同步',
          'Google Drive 私有同步',
          '自动备份记忆、Skill、预设与项目到私有 appDataFolder，密钥仅留本地。',
          ['appDataFolder'],
          false,
        ],
        [
          '语言',
          'English / 简体中文',
          '一键切换扩展界面与内置工具引导语言，同时保留用户自定义内容。',
          ['bilingual', 'i18n'],
          false,
        ],
      ],
    }),
  ],
  ['assets/screenshot-skill-popup.png', 1440, 900, skillPopupSvg()],
];

for (const [relativePath, width, height, svgMarkup] of outputs) {
  await renderPng(relativePath, width, height, svgMarkup);
}

await fs.copyFile(
  path.join(root, 'docs/chrome-web-store/assets/screenshot-inline-tools-1280x800.png'),
  path.join(root, 'assets/screenshot-inline-tools.png'),
);

await fs.rm(tempDir, { recursive: true, force: true });
console.log(`Rendered ${outputs.length} product assets (v${version}).`);

async function detectRenderer() {
  const chromeCandidates = [
    process.env.CHROME_PATH,
    'google-chrome',
    'google-chrome-stable',
    'chromium',
    'chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);

  for (const candidate of chromeCandidates) {
    if (await isExecutable(candidate, ['--version'])) {
      return { kind: 'chrome', bin: candidate };
    }
  }
  if (await isExecutable('rsvg-convert', ['--version'])) {
    return { kind: 'rsvg-convert', bin: 'rsvg-convert' };
  }
  if (process.platform === 'darwin' && (await isExecutable('sips', ['--help']))) {
    return { kind: 'sips', bin: 'sips' };
  }
  if (await isExecutable('magick', ['-version'])) {
    return { kind: 'magick', bin: 'magick' };
  }
  if (await isExecutable('inkscape', ['--version'])) {
    return { kind: 'inkscape', bin: 'inkscape' };
  }
  throw new Error(
    'No supported SVG-to-PNG renderer found. Install Google Chrome / Chromium, rsvg-convert (librsvg), ImageMagick (magick), Inkscape, or run on macOS with sips.',
  );
}

async function isExecutable(bin, args) {
  if (bin.includes(path.sep) && !existsSync(bin)) return false;
  try {
    await execFileAsync(bin, args, { timeout: 10000 });
    return true;
  } catch {
    return false;
  }
}

async function renderPng(relativePath, width, height, svgMarkup) {
  const stem = relativePath.replace(/[\\/]/g, '__').replace(/\.png$/, '');
  const svgPath = path.join(tempDir, `${stem}.svg`);
  const outPath = path.join(root, relativePath);
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(svgPath, svgMarkup, 'utf8');

  if (renderer.kind === 'chrome') {
    const htmlPath = path.join(tempDir, `${stem}.html`);
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;width:${width}px;height:${height}px;overflow:hidden;background:#ffffff;}svg{display:block;width:${width}px;height:${height}px;}</style></head><body>${svgMarkup}</body></html>`;
    await fs.writeFile(htmlPath, html, 'utf8');
    await execFileAsync(
      renderer.bin,
      [
        '--headless',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--hide-scrollbars',
        '--force-device-scale-factor=1',
        `--window-size=${width},${height}`,
        `--screenshot=${outPath}`,
        pathToFileURL(htmlPath).href,
      ],
      { timeout: 30000 },
    );
    return;
  }

  if (renderer.kind === 'rsvg-convert') {
    await execFileAsync(renderer.bin, [
      '-w',
      String(width),
      '-h',
      String(height),
      '-o',
      outPath,
      svgPath,
    ]);
    return;
  }

  if (renderer.kind === 'sips') {
    await execFileAsync(renderer.bin, ['-s', 'format', 'png', svgPath, '--out', outPath]);
    return;
  }

  if (renderer.kind === 'magick') {
    await execFileAsync(renderer.bin, [svgPath, '-resize', `${width}x${height}!`, outPath]);
    return;
  }

  if (renderer.kind === 'inkscape') {
    await execFileAsync(renderer.bin, [
      svgPath,
      '--export-type=png',
      `--export-filename=${outPath}`,
      `--export-width=${width}`,
      `--export-height=${height}`,
    ]);
  }
}

function promoSvg() {
  return svg(
    440,
    280,
    `
    ${defs()}
    <rect width="440" height="280" fill="url(#bgPromo)"/>
    <circle cx="388" cy="44" r="76" fill="#dce9ff" opacity="0.65"/>
    <circle cx="52" cy="248" r="56" fill="#e0e7ff" opacity="0.55"/>
    <g transform="translate(34 42)">
      ${brandMark(0, 0, 52)}
      <text x="68" y="37" class="brandPromo">AI Studio++</text>
      <text x="0" y="98" class="promoTitle">Memory, Skills &amp;</text>
      <text x="0" y="138" class="promoTitle">Read-Only MCP</text>
      <text x="0" y="172" class="promoSubtitle">Zero-click workflow for Google AI Studio</text>
      <text x="0" y="206" class="bodyStrong">Memory · Skills · Local Tools · MCP</text>
    </g>
  `,
  );
}

function storeScreenshotEnSvg() {
  return svg(
    1280,
    800,
    `
    ${defs()}
    <rect width="1280" height="800" fill="url(#bgStore)"/>
    <circle cx="1160" cy="90" r="190" fill="#dbeafe" opacity="0.45"/>
    <g transform="translate(68 68)">
      ${brandMark(0, 0, 50)}
      <text x="66" y="36" class="brandLarge">AI Studio++</text>
      <rect x="272" y="10" width="84" height="30" rx="15" fill="#e0e7ff"/>
      <text x="290" y="30" class="versionBadge">v${esc(version)}</text>
      <text x="0" y="126" class="storeTitle">Turn Google AI Studio</text>
      <text x="0" y="182" class="storeTitle">into an Agentic</text>
      <text x="0" y="238" class="storeTitle">Local Workspace</text>
      <text x="0" y="296" class="storeBody">Auto-sync memories, reusable Skills, prompt presets, and</text>
      <text x="0" y="330" class="storeBody">Strict Read-Only MCP servers with zero Gemini API key.</text>
      ${chipRow(0, 382, ['Long-Term Memory', 'Reusable Skills', 'Read-Only MCP'], 14)}
      ${chipRow(0, 434, ['Local Workspace', 'Google Drive Sync', 'EN / 简体中文'], 14)}
      <rect x="0" y="514" width="510" height="146" rx="20" fill="#ffffff" stroke="#dbe5f8" filter="url(#softShadow)"/>
      <text x="24" y="550" class="miniTitle">Zero-Click Workflow on aistudio.google.com</text>
      <text x="24" y="582" class="body">1. Pair once with local backend (127.0.0.1:3456)</text>
      <text x="24" y="608" class="body">2. Pick any model — memories &amp; Skills sync automatically</text>
      <text x="24" y="634" class="body">3. Read-only tools auto-run; writes always ask approval</text>
    </g>
    <g transform="translate(632 42)">
      ${miniSidepanel(0, 0, 'Memories', ['Bilingual EN / zh-CN docs', 'Strict Read-Only MCP', 'Google Drive appData', 'Confined local workspace'], '#2563eb', 420, 712)}
      ${miniSidepanel(294, 54, 'Read-Only MCP', ['GitHub (Read-Only)', 'Sentry (Read-Only)', 'Cloudflare Docs MCP'], '#16a34a', 316, 410)}
      ${miniSidepanel(252, 438, 'Reusable Skills', ['/sentry-triage', '/pr-security-review', '/release-checklist'], '#4f46e5', 358, 316)}
    </g>
  `,
  );
}

function storeScreenshotZhSvg() {
  return svg(
    1280,
    800,
    `
    ${defs()}
    <rect width="1280" height="800" fill="url(#bgStore)"/>
    <circle cx="1160" cy="90" r="190" fill="#dbeafe" opacity="0.45"/>
    <g transform="translate(68 68)">
      ${brandMark(0, 0, 50)}
      <text x="66" y="36" class="brandLarge">AI Studio++</text>
      <rect x="272" y="10" width="84" height="30" rx="15" fill="#e0e7ff"/>
      <text x="290" y="30" class="versionBadge">v${esc(version)}</text>
      <text x="0" y="126" class="storeTitle">把 Google AI Studio</text>
      <text x="0" y="184" class="storeTitle">变成会记忆、连工具</text>
      <text x="0" y="242" class="storeTitle">的本地工作台</text>
      <text x="0" y="302" class="storeBody">免 Gemini API Key，自动同步长期记忆、可复用 Skill 与预设。</text>
      <text x="0" y="338" class="storeBody">严格只读 MCP，安全连接 GitHub、Sentry 与 Cloudflare。</text>
      ${chipRow(0, 388, ['长期记忆', '可复用 Skill', '严格只读 MCP'], 15)}
      ${chipRow(0, 440, ['受限本地工作区', 'Google Drive 同步', '中英双语'], 15)}
      <rect x="0" y="514" width="510" height="146" rx="20" fill="#ffffff" stroke="#dbe5f8" filter="url(#softShadow)"/>
      <text x="24" y="550" class="miniTitle">aistudio.google.com 零点击工作流</text>
      <text x="24" y="582" class="body">1. 完成一次本地伴侣后端配对（127.0.0.1:3456）</text>
      <text x="24" y="608" class="body">2. 打开任意模型，自动注入记忆、预设与只读工具</text>
      <text x="24" y="634" class="body">3. 只读查询免打扰运行，文件写入与 Shell 需明确确认</text>
    </g>
    <g transform="translate(632 42)">
      ${miniSidepanel(0, 0, '长期记忆', ['文档与商店中英双语一致', '默认开启严格只读 MCP', 'Google Drive 私有备份', '本地目录隔离与审批'], '#2563eb', 420, 712)}
      ${miniSidepanel(294, 54, '只读 MCP', ['GitHub (Read-Only)', 'Sentry (Read-Only)', 'Cloudflare Docs MCP'], '#16a34a', 316, 410)}
      ${miniSidepanel(252, 438, '可复用技能', ['/sentry-triage', '/pr-security-review', '/release-checklist'], '#4f46e5', 358, 316)}
    </g>
  `,
  );
}

function skillPopupSvg() {
  return svg(
    1440,
    900,
    `
    ${defs()}
    <rect width="1440" height="900" fill="#f7f9ff"/>
    <g transform="translate(76 72)">
      <text x="0" y="0" class="pageKicker">Google AI Studio 对话输入框</text>
      <rect x="0" y="36" width="980" height="178" rx="24" fill="#ffffff" stroke="#dce4f5"/>
      <text x="34" y="96" class="inputGhost">/sentry</text>
      <rect x="34" y="132" width="140" height="36" rx="18" fill="#edf4ff" stroke="#bfd2ff"/>
      <text x="58" y="156" class="blueSmall">Auto Sync</text>
      <rect x="190" y="132" width="152" height="36" rx="18" fill="#edf4ff" stroke="#bfd2ff"/>
      <text x="216" y="156" class="blueSmall">Auto-Loop</text>
      <circle cx="922" cy="148" r="28" fill="#2563eb"/>
      <text x="913" y="158" class="sendIcon">↑</text>
    </g>
    <g transform="translate(156 286)">
      <rect width="880" height="468" rx="24" fill="#ffffff" stroke="#dce4f5" filter="url(#shadow)"/>
      <text x="30" y="52" class="popupTitle">Skill 自动补全</text>
      <text x="30" y="84" class="popupHint">输入 / 后选择常用工作流，AI Studio++ 会把模板和上下文注入当前对话。</text>
      ${popupRow(30, 122, 'sentry-triage', '结合只读 Sentry 与 GitHub MCP 排查线上报错并输出根因', ['Sentry', 'GitHub'], true)}
      ${popupRow(30, 218, 'store-listing', '检查 Chrome Web Store 上架材料、权限与双语文案是否一致', ['Store', 'i18n'], false)}
      ${popupRow(30, 314, 'memory-manager', '提炼稳定偏好、项目背景和长期参考资料并自动保存', ['内置', '记忆'], false)}
    </g>
    <g transform="translate(1110 106)">
      ${miniSidepanel(0, 0, '技能', ['memory-manager', 'officecli', 'sentry-triage', 'store-listing'], '#2563eb', 280, 640)}
    </g>
  `,
  );
}

function sidepanelSvg({ activeTab, activeSubTab, title, meta, description, filters, cards }) {
  const subTabs =
    activeTab === '资料'
      ? ['记忆', '保存']
      : activeTab === '能力'
        ? ['技能', 'MCP', '工具', '浏览器', '预设', '自动化']
        : [];
  return svg(
    760,
    1600,
    `
    ${defs()}
    <rect width="760" height="1600" fill="#f7f9ff"/>
    <rect width="760" height="92" fill="#ffffff"/>
    ${brandMark(32, 23, 44)}
    <text x="92" y="58" class="sideBrand">AI Studio++</text>
    <line x1="0" y1="92" x2="760" y2="92" stroke="#e3e8f3"/>
    ${topNav(activeTab)}
    ${subTabs.length ? subNav(subTabs, activeSubTab ?? subTabs[0]) : ''}
    <g transform="translate(40 ${subTabs.length ? 262 : 220})">
      <text x="0" y="0" class="pageTitle">${esc(title)}</text>
      <text x="0" y="38" class="pageMeta">${esc(meta)}</text>
      ${wrapText(description, 0, 82, 34, 28, 'pageDesc')}
      ${filterRow(0, 152, filters)}
      ${cards.map((card, index) => cardSvg(0, 216 + index * 220, ...card)).join('')}
    </g>
  `,
  );
}

function topNav(active) {
  const tabs = ['资料', '项目', '能力', '设置'];
  return `<g transform="translate(0 92)">
    <rect width="760" height="78" fill="#ffffff"/>
    ${tabs
      .map((tab, index) => {
        const x = 72 + index * 166;
        const isActive = tab === active;
        return `
        <text x="${x}" y="49" class="${isActive ? 'navActive' : 'nav'}">${tab}</text>
        ${isActive ? `<rect x="${x - 18}" y="70" width="76" height="4" rx="2" fill="#2563eb"/>` : ''}
      `;
      })
      .join('')}
    <line x1="0" y1="78" x2="760" y2="78" stroke="#e3e8f3"/>
  </g>`;
}

function subNav(tabs, active) {
  return `<g transform="translate(0 170)">
    <rect width="760" height="50" fill="#f1f5ff"/>
    ${tabs
      .map((tab, index) => {
        const x = 40 + index * (tabs.length > 3 ? 104 : 130);
        const isActive = tab === active;
        return `
        <text x="${x}" y="32" class="${isActive ? 'subActive' : 'sub'}">${tab}</text>
        ${isActive ? `<rect x="${x - 6}" y="46" width="${Math.max(42, tab.length * 24)}" height="4" rx="2" fill="#2563eb"/>` : ''}
      `;
      })
      .join('')}
  </g>`;
}

function filterRow(x, y, labels) {
  let cursor = x;
  return `<g transform="translate(${x} ${y})">
    ${labels
      .map((label, index) => {
        const width = Math.max(76, visualWidth(label) * 16 + 34);
        const markup = `<rect x="${cursor}" y="0" width="${width}" height="46" rx="23" fill="${index === 0 ? '#edf4ff' : '#ffffff'}" stroke="${index === 0 ? '#bfd2ff' : '#dce4f5'}"/>
        <text x="${cursor + 18}" y="31" class="${index === 0 ? 'filterActive' : 'filter'}">${esc(label)}</text>`;
        cursor += width + 12;
        return markup;
      })
      .join('')}
  </g>`;
}

function cardSvg(x, y, type, title, body, tags, pinned = false) {
  const colors = typeColors(type);
  const badgeWidth = Math.max(68, visualWidth(type) * 14 + 30);
  const titleX = 28 + badgeWidth + 20;
  let tagCursor = 28;
  const renderedTags = tags
    .map((tag) => {
      const width = Math.max(68, visualWidth(tag) * 11 + 30);
      const markup = tagPill(tagCursor, 150, tag, width);
      tagCursor += width + 12;
      return markup;
    })
    .join('');
  return `<g transform="translate(${x} ${y})">
    <rect width="680" height="190" rx="22" fill="#ffffff" stroke="#dce4f5" filter="url(#softShadow)"/>
    <rect x="28" y="28" width="${badgeWidth}" height="38" rx="10" fill="${colors.bg}" stroke="${colors.border}"/>
    <text x="43" y="54" class="badge" fill="${colors.text}">${esc(type)}</text>
    <text x="${titleX}" y="55" class="cardTitle">${esc(title)}</text>
    ${pinned ? '<text x="616" y="55" class="star">★</text>' : ''}
    ${wrapText(body, 28, 96, 30, 29, 'cardBody')}
    ${renderedTags}
  </g>`;
}

function tagPill(x, y, tag, width = Math.max(68, visualWidth(tag) * 11 + 30)) {
  return `<rect x="${x}" y="${y}" width="${width}" height="30" rx="8" fill="#f3f6fb"/>
    <text x="${x + 15}" y="${y + 21}" class="tag">${esc(tag)}</text>`;
}

function miniSidepanel(x, y, title, items, color, width = 310, height = 300) {
  const itemY = 96;
  return `<g transform="translate(${x} ${y})">
    <rect width="${width}" height="${height}" rx="22" fill="#ffffff" stroke="#dce4f5" filter="url(#shadow)"/>
    <rect width="${width}" height="64" rx="22" fill="#ffffff"/>
    <text x="24" y="42" class="miniTitle">${esc(title)}</text>
    <rect x="24" y="72" width="${width - 48}" height="3" rx="1.5" fill="${color}"/>
    ${items
      .map(
        (item, index) => `
      <rect x="24" y="${itemY + index * 72}" width="${width - 48}" height="52" rx="14" fill="${index === 0 ? '#edf4ff' : '#f7f9ff'}" stroke="${index === 0 ? '#bfd2ff' : '#e3e8f3'}"/>
      <circle cx="48" cy="${itemY + 26 + index * 72}" r="8" fill="${color}"/>
      <text x="66" y="${itemY + 34 + index * 72}" class="miniItem">${esc(item)}</text>
    `,
      )
      .join('')}
  </g>`;
}

function popupRow(x, y, title, body, tags, active) {
  let tagCursor = 580;
  const renderedTags = tags
    .map((tag) => {
      const width = Math.max(68, visualWidth(tag) * 11 + 30);
      const markup = tagPill(tagCursor, 22, tag, width);
      tagCursor += width + 10;
      return markup;
    })
    .join('');
  return `<g transform="translate(${x} ${y})">
    <rect width="820" height="76" rx="16" fill="${active ? '#edf4ff' : '#f8fafc'}" stroke="${active ? '#bfd2ff' : '#e3e8f3'}"/>
    <text x="24" y="31" class="popupRowTitle">/${esc(title)}</text>
    <text x="24" y="58" class="popupRowBody">${esc(body)}</text>
    ${renderedTags}
  </g>`;
}

function brandMark(x, y, size) {
  const radius = Math.round(size * 0.26);
  const scale = size / 64;
  return `<g transform="translate(${x} ${y})">
    <rect width="${size}" height="${size}" rx="${radius}" fill="url(#brandGrad)"/>
    <g transform="scale(${scale})">
      <path d="M29 12 C30.5 23 33 25.5 44 27 C33 28.5 30.5 31 29 42 C27.5 31 25 28.5 14 27 C25 25.5 27.5 23 29 12 Z" fill="#ffffff"/>
      <path d="M47 13 C47.7 17.5 48.8 18.6 53 19.3 C48.8 20 47.7 21.1 47 25.6 C46.3 21.1 45.2 20 41 19.3 C45.2 18.6 46.3 17.5 47 13 Z" fill="#ffffff" opacity="0.95"/>
      <path d="M47 36 V50 M40 43 H54" stroke="#c7d2fe" stroke-width="3.6" stroke-linecap="round"/>
    </g>
  </g>`;
}

function chipRow(x, y, labels, fontSize = 15) {
  let cursor = x;
  return labels
    .map((text) => {
      const width = Math.max(92, Math.round(visualWidth(text) * (fontSize * 0.62) + 34));
      const markup = `<rect x="${cursor}" y="${y}" width="${width}" height="38" rx="19" fill="#ffffff" stroke="#bfd2ff"/>
      <text x="${cursor + 17}" y="${y + 25}" class="chip">${esc(text)}</text>`;
      cursor += width + 12;
      return markup;
    })
    .join('');
}

function visualWidth(text) {
  let units = 0;
  for (const ch of String(text)) {
    units += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 1.85 : 1;
  }
  return units;
}

function wrapText(text, x, y, maxUnits, lineHeight, className) {
  const lines = [];
  let current = '';
  let currentUnits = 0;
  for (const char of text) {
    const w = /[\u3000-\u9fff\uff00-\uffef]/.test(char) ? 1.65 : 1;
    if (currentUnits + w > maxUnits) {
      lines.push(current);
      current = char;
      currentUnits = w;
    } else {
      current += char;
      currentUnits += w;
    }
  }
  if (current) lines.push(current);
  return lines
    .slice(0, 2)
    .map(
      (line, index) =>
        `<text x="${x}" y="${y + index * lineHeight}" class="${className}">${esc(line)}</text>`,
    )
    .join('');
}

function typeColors(type) {
  if (['反馈', 'HTTP', '官方', '运行'].includes(type))
    return { bg: '#fff7ed', border: '#fed7aa', text: '#ea580c' };
  if (['话题', '项目', 'MCP', '定时'].includes(type))
    return { bg: '#f5f3ff', border: '#ddd6fe', text: '#7c3aed' };
  if (['参考', 'Native', '内置', '状态', '语言'].includes(type))
    return { bg: '#ecfdf5', border: '#bbf7d0', text: '#16a34a' };
  return { bg: '#edf4ff', border: '#bfd2ff', text: '#2563eb' };
}

function defs() {
  return `<defs>
    <linearGradient id="brandGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#2563eb"/><stop offset="100%" stop-color="#5b46e8"/>
    </linearGradient>
    <linearGradient id="bgPromo" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#ffffff"/><stop offset="100%" stop-color="#edf5ff"/>
    </linearGradient>
    <linearGradient id="bgStore" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#ffffff"/><stop offset="100%" stop-color="#edf4ff"/>
    </linearGradient>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="18" stdDeviation="20" flood-color="#1f3f82" flood-opacity=".16"/>
    </filter>
    <filter id="softShadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="8" stdDeviation="10" flood-color="#2c4778" flood-opacity=".08"/>
    </filter>
  </defs>`;
}

function svg(width, height, content) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <style>
    text{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Noto Sans CJK SC","Hiragino Sans GB","Microsoft YaHei",Arial,sans-serif;letter-spacing:0}
    .brand{font-size:23px;font-weight:800;fill:#1d4ed8}
    .brandPromo{font-size:30px;font-weight:850;fill:#1342a6}
    .brandLarge{font-size:30px;font-weight:850;fill:#1342a6}
    .versionBadge{font-size:14px;font-weight:700;fill:#3730a3}
    .sideBrand{font-size:27px;font-weight:800;fill:#111827}
    .h1{font-size:34px;font-weight:850;fill:#111827}
    .storeTitle{font-size:44px;font-weight:850;fill:#111827}
    .promoTitle{font-size:28px;font-weight:850;fill:#111827}
    .promoSubtitle{font-size:15px;font-weight:500;fill:#475569}
    .storeBody{font-size:19px;font-weight:450;fill:#475569}
    .body{font-size:15px;font-weight:450;fill:#475569}
    .bodyStrong{font-size:15px;font-weight:700;fill:#1e40af}
    .chip{font-size:15px;font-weight:650;fill:#1d4ed8}
    .nav{font-size:23px;font-weight:650;fill:#6b7280}
    .navActive{font-size:23px;font-weight:760;fill:#2563eb}
    .sub{font-size:20px;font-weight:650;fill:#6b7280}
    .subActive{font-size:20px;font-weight:760;fill:#2563eb}
    .pageTitle{font-size:32px;font-weight:850;fill:#111827}
    .pageMeta{font-size:16px;font-weight:650;fill:#9aa3b2}
    .pageDesc{font-size:18px;font-weight:450;fill:#687386}
    .filter{font-size:18px;font-weight:600;fill:#687386}
    .filterActive{font-size:18px;font-weight:760;fill:#2563eb}
    .badge{font-size:18px;font-weight:760}
    .cardTitle{font-size:24px;font-weight:800;fill:#111827}
    .cardBody{font-size:20px;font-weight:450;fill:#687386}
    .tag{font-size:15px;font-weight:600;fill:#64748b}
    .star{font-size:24px;font-weight:800;fill:#f59e0b}
    .miniTitle{font-size:20px;font-weight:800;fill:#111827}
    .miniItem{font-size:16px;font-weight:650;fill:#334155}
    .pageKicker{font-size:28px;font-weight:850;fill:#111827}
    .inputGhost{font-size:32px;font-weight:650;fill:#2563eb}
    .blueSmall{font-size:16px;font-weight:700;fill:#2563eb}
    .sendIcon{font-size:28px;font-weight:850;fill:#ffffff}
    .popupTitle{font-size:28px;font-weight:850;fill:#111827}
    .popupHint{font-size:18px;font-weight:450;fill:#687386}
    .popupRowTitle{font-size:22px;font-weight:800;fill:#2563eb}
    .popupRowBody{font-size:16px;font-weight:450;fill:#687386}
  </style>
  ${content}
</svg>`;
}

function esc(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
