import type { Skill, SystemPromptPreset, ToolCall, ToolDescriptor, ToolResult } from '../types';
import type { LocalBackendStatusResponse } from '../local-backend/client';
import type { AutoLoopState } from './page-auto-loop';

export interface AiStudioBarState {
  theme: 'dark' | 'light';
  memoryCount: number;
  skills: Skill[];
  activePreset: SystemPromptPreset | null;
  toolDescriptors: ToolDescriptor[];
  backendStatus: LocalBackendStatusResponse | null;
  autoLoop: AutoLoopState;
  autoInjectEnabled: boolean;
  contextSynced: boolean;
}

export interface AiStudioBarCallbacks {
  onInjectSystemContext(): Promise<{ ok: boolean; message: string }>;
  onInsertSkill(skill: Skill): Promise<{ ok: boolean; message: string }>;
  onSaveQuickMemory(content: string, category: string): Promise<{ ok: boolean; message: string }>;
  onScanLatestToolCalls(): ToolCall[];
  onExecuteToolCall(call: ToolCall): Promise<ToolResult>;
  onInsertToolResult(call: ToolCall, result: ToolResult): { ok: boolean; message: string };
  onApproveAndContinueAutoLoop(call: ToolCall, result: ToolResult): Promise<boolean>;
  onDismissToolCall(call: ToolCall): Promise<boolean>;
  onToggleAutoLoop(enabled: boolean): void;
  onToggleAutoInject(enabled: boolean): void;
  onResetAutoLoopSteps(): void;
  onRefreshBackend(): Promise<void>;
}

interface PendingToolCard {
  id: string;
  call: ToolCall;
  status: 'pending' | 'running' | 'done' | 'error';
  result?: ToolResult;
}

const HOST_ID = 'aistudio-pp-context-bar-host';

export class AiStudioContextBar {
  private host: HTMLElement | null = null;
  private shadow: ShadowRoot | null = null;
  private rootEl: HTMLElement | null = null;
  private toastContainer: HTMLElement | null = null;
  private drawerContainer: HTMLElement | null = null;
  private barContainer: HTMLElement | null = null;
  private mountedDrawer: 'none' | 'skills' | 'memory' | 'tools' = 'none';
  private skillsListEl: HTMLElement | null = null;
  private state: AiStudioBarState;
  private readonly callbacks: AiStudioBarCallbacks;
  private collapsed = false;
  private activeDrawer: 'none' | 'skills' | 'memory' | 'tools' = 'none';
  private skillFilter = '';
  private toastMessage: { text: string; tone: 'info' | 'success' | 'error' } | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private toolCards: PendingToolCard[] = [];
  private busyAction = false;

  constructor(initialState: AiStudioBarState, callbacks: AiStudioBarCallbacks) {
    this.state = initialState;
    this.callbacks = callbacks;
  }

  mount(): void {
    if (this.host && document.contains(this.host)) return;
    document.getElementById(HOST_ID)?.remove();

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.position = 'fixed';
    host.style.right = '20px';
    host.style.bottom = '18px';
    host.style.zIndex = '2147483640';
    host.style.fontFamily =
      "'Plus Jakarta Sans', 'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = BAR_STYLES;

    const root = document.createElement('div');
    const toastContainer = document.createElement('div');
    const drawerContainer = document.createElement('div');
    const barContainer = document.createElement('div');
    root.append(toastContainer, drawerContainer, barContainer);
    shadow.append(style, root);

    this.host = host;
    this.shadow = shadow;
    this.rootEl = root;
    this.toastContainer = toastContainer;
    this.drawerContainer = drawerContainer;
    this.barContainer = barContainer;
    this.mountedDrawer = 'none';
    this.skillsListEl = null;

    document.body.appendChild(host);
    this.renderTheme();
    this.renderToastRegion();
    this.renderDrawerRegion(true);
    this.renderBarRegion();
  }

  update(patch: Partial<AiStudioBarState>): void {
    this.state = { ...this.state, ...patch };
    if (!this.shadow) return;

    if ('theme' in patch) {
      this.renderTheme();
    }

    const barChanged =
      'memoryCount' in patch ||
      'skills' in patch ||
      'toolDescriptors' in patch ||
      'backendStatus' in patch ||
      'autoLoop' in patch ||
      'autoInjectEnabled' in patch ||
      'contextSynced' in patch;

    if (barChanged) {
      this.renderBarRegion();
    }

    if (!this.collapsed) {
      if (this.activeDrawer === 'skills' && 'skills' in patch) {
        this.renderSkillsList();
      } else if (this.activeDrawer === 'tools' && 'autoLoop' in patch) {
        this.renderDrawerRegion(true);
      }
    }
  }

  queuePendingToolCalls(calls: ToolCall[], openDrawer = true): void {
    const existingKeys = new Set(
      this.toolCards.map((item) => `${item.call.name}:${JSON.stringify(item.call.payload ?? {})}`),
    );
    for (const call of calls) {
      const key = `${call.name}:${JSON.stringify(call.payload ?? {})}`;
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      this.toolCards.push({
        id: call.id || `tc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        call,
        status: 'pending',
      });
    }
    if (openDrawer && calls.length > 0) {
      this.collapsed = false;
      this.activeDrawer = 'tools';
      this.renderDrawerRegion(true);
    } else if (!this.collapsed && this.activeDrawer === 'tools') {
      this.renderDrawerRegion(true);
    }
    this.renderBarRegion();
  }

  recordCompletedToolCall(call: ToolCall, result: ToolResult): void {
    const key = `${call.name}:${JSON.stringify(call.payload ?? {})}`;
    const existing = this.toolCards.find(
      (item) => `${item.call.name}:${JSON.stringify(item.call.payload ?? {})}` === key,
    );
    if (existing) {
      existing.status = result.ok ? 'done' : 'error';
      existing.result = result;
    } else {
      this.toolCards.unshift({
        id: call.id || `tc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        call,
        status: result.ok ? 'done' : 'error',
        result,
      });
    }
    if (!this.collapsed && this.activeDrawer === 'tools') {
      this.renderDrawerRegion(true);
    }
    this.renderBarRegion();
  }

  clearPendingToolCards(): void {
    const hadPending = this.toolCards.some((card) => card.status === 'pending');
    if (!hadPending) return;
    this.toolCards = this.toolCards.filter((card) => card.status !== 'pending');
    if (!this.collapsed && this.activeDrawer === 'tools') {
      this.renderDrawerRegion(true);
    }
    this.renderBarRegion();
  }

  showToast(text: string, tone: 'info' | 'success' | 'error' = 'info'): void {
    this.toastMessage = { text, tone };
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastMessage = null;
      this.toastTimer = null;
      this.renderToastRegion();
    }, 3800);
    this.renderToastRegion();
  }

  destroy(): void {
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.host?.remove();
    this.host = null;
    this.shadow = null;
    this.rootEl = null;
    this.toastContainer = null;
    this.drawerContainer = null;
    this.barContainer = null;
    this.mountedDrawer = 'none';
    this.skillsListEl = null;
  }

  private renderTheme(): void {
    if (!this.rootEl) return;
    const isDark = this.state.theme === 'dark';
    this.rootEl.className = `ais-shell ${isDark ? 'ais-dark' : 'ais-light'}`;
  }

  private renderToastRegion(): void {
    if (!this.toastContainer) return;
    if (!this.toastMessage) {
      this.toastContainer.style.display = 'none';
      this.toastContainer.replaceChildren();
      return;
    }
    const toast = document.createElement('div');
    toast.className = `ais-toast ais-toast-${this.toastMessage.tone}`;
    toast.textContent = this.toastMessage.text;
    this.toastContainer.style.display = '';
    this.toastContainer.replaceChildren(toast);
  }

  private renderDrawerRegion(forceRebuild = false): void {
    if (!this.drawerContainer) return;
    const targetDrawer = this.collapsed ? 'none' : this.activeDrawer;
    if (targetDrawer === 'none') {
      this.drawerContainer.style.display = 'none';
      this.drawerContainer.replaceChildren();
      this.mountedDrawer = 'none';
      this.skillsListEl = null;
      return;
    }

    if (
      !forceRebuild &&
      this.mountedDrawer === targetDrawer &&
      this.drawerContainer.childElementCount > 0
    ) {
      this.drawerContainer.style.display = '';
      return;
    }

    this.mountedDrawer = targetDrawer;
    this.skillsListEl = null;
    this.drawerContainer.style.display = '';
    this.drawerContainer.replaceChildren(this.renderDrawer());
  }

  private renderBarRegion(): void {
    if (!this.barContainer) return;
    this.barContainer.replaceChildren(this.renderBar());
  }

  private renderBar(): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'ais-bar';

    const left = document.createElement('div');
    left.className = 'ais-meta';

    const brand = document.createElement('span');
    brand.className = 'ais-brand';
    brand.textContent = 'AI Studio++';
    left.appendChild(brand);

    if (!this.collapsed) {
      const enabledSkillCount = this.state.skills.filter((item) => item.enabled !== false).length;
      const backend = this.state.backendStatus;
      const backendLabel =
        backend?.ok && backend.authorized
          ? backend.geminiApiKeyConfigured
            ? 'Backend Ready'
            : 'Keyless Ready'
          : backend?.reachable
            ? 'Unpaired'
            : 'Backend Offline';
      const backendTone =
        backend?.ok && backend.authorized
          ? 'ais-status-ok'
          : backend?.reachable
            ? 'ais-status-warn'
            : 'ais-status-muted';

      const sep1 = createSep();
      const counts = document.createElement('span');
      counts.className = 'ais-counts';
      counts.textContent = `${this.state.memoryCount} Mem · ${enabledSkillCount} Skills · ${this.state.toolDescriptors.length} Tools`;

      const sep2 = createSep();
      const statusBtn = document.createElement('button');
      statusBtn.type = 'button';
      statusBtn.className = `ais-status-link ${backendTone}`;
      statusBtn.textContent = backendLabel;
      statusBtn.title = 'Check local backend connection';
      statusBtn.addEventListener('click', () => {
        void this.callbacks.onRefreshBackend().then(() => {
          this.showToast('Checked local backend status', 'info');
        });
      });

      left.append(sep1, counts, sep2, statusBtn);

      if (this.state.autoLoop.enabled) {
        const sep3 = createSep();
        const loopText = document.createElement('span');
        loopText.className =
          this.state.autoLoop.status === 'awaiting-approval'
            ? 'ais-loop-status ais-status-warn'
            : this.state.autoLoop.status === 'error'
              ? 'ais-loop-status ais-status-err'
              : 'ais-loop-status ais-status-ok';
        loopText.textContent =
          this.state.autoLoop.status === 'awaiting-approval'
            ? 'Approval needed'
            : this.state.autoLoop.status === 'paused-limit'
              ? `Paused (${this.state.autoLoop.stepsUsed}/${this.state.autoLoop.maxSteps})`
              : `Loop ${this.state.autoLoop.stepsUsed}/${this.state.autoLoop.maxSteps}`;
        left.append(sep3, loopText);
      }
    }

    const actions = document.createElement('div');
    actions.className = 'ais-actions';

    if (!this.collapsed) {
      const injectBtn = createButton(
        this.state.contextSynced ? 'Context Synced' : 'Inject Context',
        `ais-btn ${this.state.contextSynced ? 'ais-btn-secondary' : 'ais-btn-primary'}`,
        async () => {
          if (this.busyAction) return;
          this.busyAction = true;
          this.renderBarRegion();
          try {
            const result = await this.callbacks.onInjectSystemContext();
            this.showToast(result.message, result.ok ? 'success' : 'error');
          } finally {
            this.busyAction = false;
            this.renderBarRegion();
          }
        },
      );
      injectBtn.disabled = this.busyAction;
      injectBtn.title = this.state.autoInjectEnabled
        ? 'Auto-Inject is ON (syncs System Instructions automatically). Click to force-inject now.'
        : 'Inject your Memories, Preset, Skills, and Tools into AI Studio.';

      const autoLoopBtn = createButton(
        this.state.autoLoop.enabled ? 'Auto: On' : 'Auto: Off',
        `ais-btn ${this.state.autoLoop.enabled ? 'ais-btn-active' : 'ais-btn-secondary'}`,
        () => {
          const next = !this.state.autoLoop.enabled;
          this.callbacks.onToggleAutoLoop(next);
          this.callbacks.onToggleAutoInject(next);
          this.showToast(
            next
              ? 'Zero-Click Auto Mode ON — context sync, read-only MCP tools, auto-memory & skills active'
              : 'Auto Mode paused',
            'info',
          );
        },
      );
      autoLoopBtn.title =
        'Automatically sync context and run read-only local/MCP tools, auto-memory, and skill creation for any model in AI Studio';

      const skillsBtn = createButton(
        'Skills',
        `ais-btn ${this.activeDrawer === 'skills' ? 'ais-btn-active' : 'ais-btn-secondary'}`,
        () => {
          this.activeDrawer = this.activeDrawer === 'skills' ? 'none' : 'skills';
          this.renderDrawerRegion();
          this.renderBarRegion();
        },
      );

      const pendingCount = this.toolCards.filter((c) => c.status === 'pending').length;
      const toolsBtn = createButton(
        pendingCount > 0 ? `Tools (${pendingCount})` : 'Tools',
        `ais-btn ${this.activeDrawer === 'tools' || pendingCount > 0 ? 'ais-btn-active' : 'ais-btn-secondary'}`,
        () => {
          if (this.activeDrawer === 'tools') {
            this.activeDrawer = 'none';
            this.renderDrawerRegion();
          } else {
            this.scanToolsFromPage();
            this.activeDrawer = 'tools';
            this.renderDrawerRegion(true);
          }
          this.renderBarRegion();
        },
      );

      const memoryBtn = createButton(
        '+ Memory',
        `ais-btn ${this.activeDrawer === 'memory' ? 'ais-btn-active' : 'ais-btn-secondary'}`,
        () => {
          this.activeDrawer = this.activeDrawer === 'memory' ? 'none' : 'memory';
          this.renderDrawerRegion();
          this.renderBarRegion();
        },
      );

      actions.append(injectBtn, autoLoopBtn, skillsBtn, toolsBtn, memoryBtn);

      if (this.state.autoLoop.status === 'paused-limit') {
        actions.appendChild(
          createButton('Reset Loop', 'ais-btn ais-btn-secondary', () => {
            this.callbacks.onResetAutoLoopSteps();
            this.showToast('Auto-Loop step counter reset', 'info');
          }),
        );
      }
    }

    const toggleBtn = createButton(
      this.collapsed ? 'Expand' : 'Hide',
      'ais-btn ais-btn-ghost',
      () => {
        this.collapsed = !this.collapsed;
        if (this.collapsed) this.activeDrawer = 'none';
        this.renderDrawerRegion();
        this.renderBarRegion();
      },
    );
    actions.appendChild(toggleBtn);

    bar.append(left, actions);
    return bar;
  }

  private renderDrawer(): HTMLElement {
    const drawer = document.createElement('div');
    drawer.className = 'ais-drawer';

    if (this.activeDrawer === 'skills') {
      drawer.appendChild(this.renderSkillsDrawer());
    } else if (this.activeDrawer === 'memory') {
      drawer.appendChild(this.renderMemoryDrawer());
    } else if (this.activeDrawer === 'tools') {
      drawer.appendChild(this.renderToolsDrawer());
    }

    return drawer;
  }

  private renderSkillsDrawer(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'ais-drawer-inner';

    const header = document.createElement('div');
    header.className = 'ais-drawer-header';
    const title = document.createElement('span');
    title.className = 'ais-drawer-title';
    title.textContent = 'Insert Skill into AI Studio';
    const close = createButton('Close', 'ais-btn ais-btn-ghost', () => {
      this.activeDrawer = 'none';
      this.renderDrawerRegion();
      this.renderBarRegion();
    });
    header.append(title, close);
    wrap.appendChild(header);

    const search = document.createElement('input');
    search.type = 'text';
    search.className = 'ais-input';
    search.placeholder = 'Filter skills by name or description...';
    search.value = this.skillFilter;
    search.addEventListener('input', () => {
      this.skillFilter = search.value;
      this.renderSkillsList();
    });
    wrap.appendChild(search);

    const list = document.createElement('div');
    list.className = 'ais-list';
    this.skillsListEl = list;
    this.renderSkillsList();

    wrap.appendChild(list);
    return wrap;
  }

  private renderSkillsList(): void {
    const list = this.skillsListEl;
    if (!list) return;

    const query = this.skillFilter.trim().toLowerCase();
    const enabledSkills = this.state.skills.filter((item) => item.enabled !== false);
    const matching = query
      ? enabledSkills.filter(
          (item) =>
            item.name.toLowerCase().includes(query) ||
            (item.description ?? '').toLowerCase().includes(query),
        )
      : enabledSkills;

    const rows: HTMLElement[] = [];
    if (matching.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ais-empty';
      empty.textContent =
        enabledSkills.length === 0
          ? 'No enabled skills yet. Add or import Skills in the AI Studio++ sidepanel.'
          : 'No skills match your filter.';
      rows.push(empty);
    } else {
      for (const skill of matching.slice(0, 20)) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'ais-list-item';

        const nameEl = document.createElement('div');
        nameEl.className = 'ais-item-title';
        nameEl.textContent = `/${skill.name}`;

        const descEl = document.createElement('div');
        descEl.className = 'ais-item-sub';
        descEl.textContent = skill.description || 'Reusable skill instruction';

        row.append(nameEl, descEl);
        row.addEventListener('click', () => {
          void this.callbacks.onInsertSkill(skill).then((res) => {
            this.showToast(res.message, res.ok ? 'success' : 'error');
            if (res.ok) {
              this.activeDrawer = 'none';
              this.renderDrawerRegion();
              this.renderBarRegion();
            }
          });
        });
        rows.push(row);
      }
    }

    list.replaceChildren(...rows);
  }

  private renderMemoryDrawer(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'ais-drawer-inner';

    const header = document.createElement('div');
    header.className = 'ais-drawer-header';
    const title = document.createElement('span');
    title.className = 'ais-drawer-title';
    title.textContent = 'Save Long-Term Memory';
    const close = createButton('Close', 'ais-btn ais-btn-ghost', () => {
      this.activeDrawer = 'none';
      this.renderDrawerRegion();
      this.renderBarRegion();
    });
    header.append(title, close);
    wrap.appendChild(header);

    const textarea = document.createElement('textarea');
    textarea.className = 'ais-textarea';
    textarea.rows = 3;
    textarea.placeholder = 'Remember a project fact, preference, or constraint...';

    const row = document.createElement('div');
    row.className = 'ais-form-row';

    const select = document.createElement('select');
    select.className = 'ais-select';
    for (const [value, label] of [
      ['user', 'User Preference'],
      ['topic', 'Project / Topic'],
      ['feedback', 'Feedback / Rule'],
      ['reference', 'Reference'],
    ]) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      select.appendChild(opt);
    }

    const saveBtn = createButton('Save Memory', 'ais-btn ais-btn-primary', async () => {
      const content = textarea.value.trim();
      if (!content) {
        this.showToast('Enter memory text first', 'error');
        return;
      }
      const res = await this.callbacks.onSaveQuickMemory(content, select.value);
      this.showToast(res.message, res.ok ? 'success' : 'error');
      if (res.ok) {
        this.activeDrawer = 'none';
        this.renderDrawerRegion();
        this.renderBarRegion();
      }
    });

    row.append(select, saveBtn);
    wrap.append(textarea, row);
    return wrap;
  }

  private renderToolsDrawer(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'ais-drawer-inner';

    const header = document.createElement('div');
    header.className = 'ais-drawer-header';
    const title = document.createElement('span');
    title.className = 'ais-drawer-title';
    title.textContent = 'Local Tool Runner & Keyless Auto-Loop';

    const rightBtns = document.createElement('div');
    rightBtns.className = 'ais-actions';
    const rescanBtn = createButton('Scan Page', 'ais-btn ais-btn-secondary', () => {
      const found = this.scanToolsFromPage();
      this.showToast(
        found > 0
          ? `Detected ${found} tool call(s) in latest AI Studio turn`
          : 'No tool calls detected in latest turn',
        'info',
      );
      this.renderDrawerRegion(true);
      this.renderBarRegion();
    });
    const close = createButton('Close', 'ais-btn ais-btn-ghost', () => {
      this.activeDrawer = 'none';
      this.renderDrawerRegion();
      this.renderBarRegion();
    });
    rightBtns.append(rescanBtn, close);
    header.append(title, rightBtns);
    wrap.appendChild(header);

    const loopNote = document.createElement('div');
    loopNote.className = 'ais-note';
    loopNote.textContent = this.state.autoLoop.enabled
      ? `Auto-Loop is active (${this.state.autoLoop.stepsUsed}/${this.state.autoLoop.maxSteps} steps). Read-only tools run and reply automatically; file writes and shell commands pause here for approval.`
      : 'Click Inject Context first so AI Studio knows your tools, then turn on Auto-Loop to run tools locally with zero Gemini API key.';
    wrap.appendChild(loopNote);

    const list = document.createElement('div');
    list.className = 'ais-list';

    if (this.toolCards.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ais-empty';
      empty.textContent =
        'No tool calls detected yet. When AI Studio emits a tool call, it appears here for execution or approval.';
      list.appendChild(empty);
    } else {
      for (const card of this.toolCards) {
        const cardEl = document.createElement('div');
        cardEl.className = 'ais-tool-card';

        const top = document.createElement('div');
        top.className = 'ais-tool-top';
        const nameEl = document.createElement('span');
        nameEl.className = 'ais-tool-name';
        nameEl.textContent = card.call.name;
        const statusEl = document.createElement('span');
        statusEl.className = `ais-tool-status ais-tool-status-${card.status}`;
        statusEl.textContent =
          card.status === 'pending'
            ? 'Awaiting approval'
            : card.status === 'running'
              ? 'Running...'
              : card.status === 'done'
                ? 'Completed'
                : 'Failed';
        top.append(nameEl, statusEl);
        cardEl.appendChild(top);

        const argsPre = document.createElement('pre');
        argsPre.className = 'ais-code-block';
        argsPre.textContent = JSON.stringify(card.call.payload ?? {}, null, 2);
        cardEl.appendChild(argsPre);

        if (card.result) {
          const outputPre = document.createElement('pre');
          outputPre.className = 'ais-code-block ais-output-block';
          outputPre.textContent = (card.result.detail || card.result.summary || '').slice(0, 1800);
          cardEl.appendChild(outputPre);
        }

        const btnRow = document.createElement('div');
        btnRow.className = 'ais-actions';

        if (card.status === 'pending') {
          const runLabel = this.state.autoLoop.enabled ? 'Approve & Send Back' : 'Approve & Run';
          btnRow.appendChild(
            createButton(runLabel, 'ais-btn ais-btn-primary', async () => {
              card.status = 'running';
              if (!this.collapsed && this.activeDrawer === 'tools') {
                this.renderDrawerRegion(true);
              }
              this.renderBarRegion();
              try {
                const result = await this.callbacks.onExecuteToolCall(card.call);
                card.result = result;
                card.status = result.ok ? 'done' : 'error';
                if (this.state.autoLoop.enabled) {
                  await this.callbacks.onApproveAndContinueAutoLoop(card.call, result);
                }
              } catch (error) {
                const failedResult: ToolResult = {
                  ok: false,
                  name: card.call.name,
                  summary: 'Tool execution failed',
                  detail: error instanceof Error ? error.message : String(error),
                };
                card.result = failedResult;
                card.status = 'error';
                if (this.state.autoLoop.enabled) {
                  await this.callbacks.onApproveAndContinueAutoLoop(card.call, failedResult);
                }
              }
              if (!this.collapsed && this.activeDrawer === 'tools') {
                this.renderDrawerRegion(true);
              }
              this.renderBarRegion();
            }),
          );
          btnRow.appendChild(
            createButton('Dismiss', 'ais-btn ais-btn-ghost', async () => {
              this.toolCards = this.toolCards.filter((item) => item.id !== card.id);
              if (!this.collapsed && this.activeDrawer === 'tools') {
                this.renderDrawerRegion(true);
              }
              this.renderBarRegion();
              await this.callbacks.onDismissToolCall(card.call);
            }),
          );
        } else if (card.result) {
          btnRow.appendChild(
            createButton('Insert into AI Studio', 'ais-btn ais-btn-primary', () => {
              const res = this.callbacks.onInsertToolResult(card.call, card.result!);
              this.showToast(res.message, res.ok ? 'success' : 'error');
            }),
          );
          btnRow.appendChild(
            createButton('Copy Output', 'ais-btn ais-btn-secondary', () => {
              const text = card.result?.detail || card.result?.summary || '';
              void navigator.clipboard.writeText(text).then(() => {
                this.showToast('Copied tool output', 'success');
              });
            }),
          );
        }

        cardEl.appendChild(btnRow);
        list.appendChild(cardEl);
      }
    }

    wrap.appendChild(list);
    return wrap;
  }

  private scanToolsFromPage(): number {
    const calls = this.callbacks.onScanLatestToolCalls();
    if (calls.length === 0) return 0;
    const existingKeys = new Set(
      this.toolCards.map((item) => `${item.call.name}:${JSON.stringify(item.call.payload ?? {})}`),
    );
    let added = 0;
    for (const call of calls) {
      const key = `${call.name}:${JSON.stringify(call.payload ?? {})}`;
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      this.toolCards.push({
        id: call.id || `tc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        call,
        status: 'pending',
      });
      added += 1;
    }
    return calls.length || added;
  }
}

function createSep(): HTMLElement {
  const sep = document.createElement('span');
  sep.className = 'ais-sep';
  sep.setAttribute('aria-hidden', 'true');
  sep.textContent = '·';
  return sep;
}

function createButton(
  label: string,
  className: string,
  onClick: () => void | Promise<void>,
): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = label;
  btn.addEventListener('click', () => {
    void onClick();
  });
  return btn;
}

const BAR_STYLES = `
:host {
  all: initial;
  font-family: 'Plus Jakarta Sans', 'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
}
.ais-shell {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  font-variant-numeric: tabular-nums;
}
.ais-light {
  --ais-bg: #ffffff;
  --ais-surface: #f8fafc;
  --ais-surface-hover: #f1f5f9;
  --ais-border: #e2e8f0;
  --ais-border-hover: #cbd5e1;
  --ais-text: #0f172a;
  --ais-muted: #64748b;
  --ais-primary: #2563eb;
  --ais-primary-hover: #1d4ed8;
  --ais-primary-soft: #eff6ff;
  --ais-primary-text: #ffffff;
  --ais-ok: #16a34a;
  --ais-warn: #d97706;
  --ais-err: #dc2626;
  --ais-code-bg: #f8fafc;
  --ais-shadow: 0 10px 28px -6px rgba(15, 23, 42, 0.12), 0 2px 6px -1px rgba(15, 23, 42, 0.05);
}
.ais-dark {
  --ais-bg: #111622;
  --ais-surface: #182032;
  --ais-surface-hover: #1f2940;
  --ais-border: #27324a;
  --ais-border-hover: #3b4a69;
  --ais-text: #f1f5f9;
  --ais-muted: #94a3b8;
  --ais-primary: #3b82f6;
  --ais-primary-hover: #2563eb;
  --ais-primary-soft: rgba(59, 130, 246, 0.14);
  --ais-primary-text: #ffffff;
  --ais-ok: #22c55e;
  --ais-warn: #f59e0b;
  --ais-err: #f87171;
  --ais-code-bg: #0c1018;
  --ais-shadow: 0 12px 30px rgba(0, 0, 0, 0.34);
}
.ais-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  background: var(--ais-bg);
  color: var(--ais-text);
  border: 1px solid var(--ais-border);
  border-radius: 10px;
  box-shadow: var(--ais-shadow);
}
.ais-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  white-space: nowrap;
}
.ais-brand {
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--ais-text);
}
.ais-sep {
  color: var(--ais-muted);
  opacity: 0.55;
}
.ais-counts {
  color: var(--ais-muted);
  font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
  font-size: 11px;
}
.ais-status-link {
  border: 0;
  background: transparent;
  padding: 0;
  cursor: pointer;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
}
.ais-status-link:hover {
  text-decoration: underline;
}
.ais-loop-status {
  font-size: 11px;
  font-weight: 600;
}
.ais-status-ok { color: var(--ais-ok); }
.ais-status-warn { color: var(--ais-warn); }
.ais-status-err { color: var(--ais-err); }
.ais-status-muted { color: var(--ais-muted); }
.ais-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ais-btn {
  border: 1px solid var(--ais-border);
  border-radius: 7px;
  padding: 6px 11px;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 150ms cubic-bezier(0.16, 1, 0.3, 1), border-color 150ms ease, color 150ms ease, opacity 150ms ease;
}
.ais-btn:disabled {
  opacity: 0.55;
  cursor: default;
}
.ais-btn-primary {
  background: var(--ais-primary);
  border-color: var(--ais-primary);
  color: var(--ais-primary-text);
}
.ais-btn-primary:hover:not(:disabled) {
  background: var(--ais-primary-hover);
  border-color: var(--ais-primary-hover);
}
.ais-btn-secondary {
  background: var(--ais-surface);
  color: var(--ais-text);
}
.ais-btn-secondary:hover:not(:disabled) {
  background: var(--ais-surface-hover);
  border-color: var(--ais-border-hover);
}
.ais-btn-active {
  background: var(--ais-primary-soft);
  border-color: var(--ais-primary);
  color: var(--ais-primary);
  font-weight: 600;
}
.ais-btn-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--ais-muted);
}
.ais-btn-ghost:hover {
  color: var(--ais-text);
}
.ais-drawer {
  width: 440px;
  max-width: calc(100vw - 36px);
  max-height: 460px;
  background: var(--ais-bg);
  color: var(--ais-text);
  border: 1px solid var(--ais-border);
  border-radius: 12px;
  box-shadow: var(--ais-shadow);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.ais-drawer-inner {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  max-height: 460px;
}
.ais-drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ais-drawer-title {
  font-size: 13px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--ais-text);
}
.ais-note {
  font-size: 12px;
  line-height: 1.5;
  color: var(--ais-muted);
  padding: 8px 10px;
  border-radius: 7px;
  background: var(--ais-surface);
  border: 1px solid var(--ais-border);
}
.ais-input, .ais-textarea, .ais-select {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--ais-border);
  border-radius: 7px;
  background: var(--ais-bg);
  color: var(--ais-text);
  font: inherit;
  font-size: 12px;
  padding: 8px 10px;
  outline: none;
}
.ais-input:focus, .ais-textarea:focus, .ais-select:focus {
  border-color: var(--ais-primary);
}
.ais-form-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.ais-select {
  flex: 1;
}
.ais-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
  max-height: 300px;
}
.ais-list-item {
  width: 100%;
  text-align: left;
  border: 1px solid var(--ais-border);
  border-radius: 8px;
  background: var(--ais-surface);
  padding: 9px 11px;
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease;
}
.ais-list-item:hover {
  border-color: var(--ais-primary);
  background: var(--ais-bg);
}
.ais-item-title {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 12px;
  font-weight: 600;
  color: var(--ais-text);
}
.ais-item-sub {
  margin-top: 3px;
  font-size: 11px;
  color: var(--ais-muted);
  line-height: 1.45;
}
.ais-empty {
  font-size: 12px;
  color: var(--ais-muted);
  line-height: 1.55;
  padding: 10px 2px;
}
.ais-tool-card {
  border: 1px solid var(--ais-border);
  border-radius: 8px;
  background: var(--ais-surface);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ais-tool-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ais-tool-name {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 12px;
  font-weight: 600;
}
.ais-tool-status {
  font-size: 11px;
  font-weight: 600;
}
.ais-tool-status-pending { color: var(--ais-warn); }
.ais-tool-status-running { color: var(--ais-primary); }
.ais-tool-status-done { color: var(--ais-ok); }
.ais-tool-status-error { color: var(--ais-err); }
.ais-code-block {
  margin: 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--ais-code-bg);
  border: 1px solid var(--ais-border);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: 11px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 120px;
  overflow-y: auto;
}
.ais-output-block {
  max-height: 150px;
}
.ais-toast {
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--ais-border);
  background: var(--ais-bg);
  font-size: 12px;
  font-weight: 500;
  color: var(--ais-text);
  box-shadow: var(--ais-shadow);
}
.ais-toast-success { border-color: var(--ais-ok); color: var(--ais-ok); }
.ais-toast-error { border-color: var(--ais-err); color: var(--ais-err); }
@media (prefers-reduced-motion: reduce) {
  .ais-btn, .ais-list-item { transition: none; }
}
`;
