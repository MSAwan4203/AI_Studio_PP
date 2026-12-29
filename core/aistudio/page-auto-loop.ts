import type { ToolCall, ToolDescriptor, ToolResult } from '../types';
import { extractToolCalls } from '../interceptor/tool-parser';
import {
  extractLatestAiStudioModelResponse,
  findAiStudioPromptInput,
  insertTextIntoAiStudioElement,
  isAiStudioGenerating,
  submitAiStudioPrompt,
} from './dom-adapter';

export type AutoLoopStatus =
  | 'idle'
  | 'watching'
  | 'running-tool'
  | 'awaiting-approval'
  | 'submitting'
  | 'paused-limit'
  | 'error';

export interface AutoLoopState {
  enabled: boolean;
  status: AutoLoopStatus;
  stepsUsed: number;
  maxSteps: number;
  lastSummary: string;
}

export interface AutoLoopCallbacks {
  getToolDescriptors(): ToolDescriptor[];
  parseToolCalls(text: string): ToolCall[];
  executeToolCall(call: ToolCall, approved: boolean): Promise<ToolResult>;
  onPendingApproval(calls: ToolCall[]): void;
  onToolCompleted(call: ToolCall, result: ToolResult): void;
  onStateChange(state: AutoLoopState): void;
  onNotify(message: string, tone?: 'info' | 'success' | 'error'): void;
}

const READ_ONLY_TOOL_NAMES = new Set([
  'local_workspace_list',
  'local_workspace_read',
  'memory_save',
  'skill_draft_create',
]);

export function parseAiStudioToolCalls(
  text: string,
  descriptors: readonly ToolDescriptor[],
): ToolCall[] {
  const results: ToolCall[] = [];
  const seen = new Set<string>();

  const tagRegex = /<tool_call\s+name="([^"]+)"\s*>([\s\S]*?)<\/tool_call>/gi;
  for (let match = tagRegex.exec(text); match !== null; match = tagRegex.exec(text)) {
    const raw = match[0];
    const name = match[1]?.trim() ?? '';
    const body = match[2]?.trim() ?? '';
    if (!name) continue;
    let payload: Record<string, unknown> = {};
    if (body) {
      try {
        const parsed = JSON.parse(body) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        }
      } catch {
        continue;
      }
    }
    const key = `${name}:${JSON.stringify(payload)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({
      id: `ais_${results.length + 1}_${name}`,
      name,
      invocationName: name,
      payload,
      raw,
    });
  }

  for (const call of extractToolCalls(text, { descriptors: [...descriptors] })) {
    const key = `${call.name}:${JSON.stringify(call.payload ?? {})}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(call);
  }

  return results;
}

export function isToolReadOnlyForAutoLoop(
  call: ToolCall,
  descriptors: readonly ToolDescriptor[],
): boolean {
  if (READ_ONLY_TOOL_NAMES.has(call.name)) return true;
  const descriptor = descriptors.find(
    (item) => item.name === call.name || item.invocationName === call.name,
  );
  if (!descriptor) return false;
  return descriptor.execution?.risk === 'low';
}

export function formatToolResultsForAiStudio(
  entries: ReadonlyArray<{ call: ToolCall; result: ToolResult }>,
): string {
  return (
    entries
      .map(({ call, result }) => {
        const status = result.ok ? 'ok' : 'error';
        const body = (result.detail || result.summary || '').trim();
        return `<tool_result name="${call.name}" status="${status}">\n${body}\n</tool_result>`;
      })
      .join('\n\n') + '\n'
  );
}

function getToolCallKey(call: ToolCall): string {
  return `${call.name}:${JSON.stringify(call.payload ?? {})}`;
}

export class AiStudioPageAutoLoop {
  private enabled = false;
  private status: AutoLoopStatus = 'idle';
  private stepsUsed = 0;
  private readonly maxSteps: number;
  private readonly settleMs: number;
  private lastSummary = '';
  private observer: MutationObserver | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  private readonly processedSignatures = new Set<string>();
  private pendingApprovalCalls: ToolCall[] = [];
  private approvedTurnResults: Array<{ call: ToolCall; result: ToolResult }> = [];
  private readonly root: ParentNode;
  private readonly callbacks: AutoLoopCallbacks;

  constructor(
    callbacks: AutoLoopCallbacks,
    options: { root?: ParentNode; maxSteps?: number; settleMs?: number } = {},
  ) {
    this.callbacks = callbacks;
    this.root = options.root ?? document;
    this.maxSteps = options.maxSteps ?? 8;
    this.settleMs = options.settleMs ?? 1200;
  }

  getState(): AutoLoopState {
    return {
      enabled: this.enabled,
      status: this.status,
      stepsUsed: this.stepsUsed,
      maxSteps: this.maxSteps,
      lastSummary: this.lastSummary,
    };
  }

  setEnabled(nextEnabled: boolean): void {
    if (this.enabled === nextEnabled) return;
    this.enabled = nextEnabled;
    if (nextEnabled) {
      this.stepsUsed = 0;
      this.clearPendingApprovalBatch();
      this.setStatus('watching', 'Watching AI Studio replies for tool calls');
      this.startObserver();
      this.scheduleScan();
    } else {
      this.stopObserver();
      this.clearPendingApprovalBatch();
      this.setStatus('idle', 'Auto-Loop off');
    }
  }

  resetSteps(): void {
    this.stepsUsed = 0;
    this.clearPendingApprovalBatch();
    if (this.enabled) {
      this.setStatus('watching', 'Step counter reset');
      this.scheduleScan();
    } else if (this.status === 'awaiting-approval') {
      this.setStatus('idle', 'Auto-Loop off');
    }
  }

  async recordApprovedToolResult(call: ToolCall, result: ToolResult): Promise<boolean> {
    const idx = this.findPendingCallIndex(call);
    if (idx === -1) {
      if (this.pendingApprovalCalls.length === 0) {
        return this.submitApprovedResults([{ call, result }]);
      }
      this.approvedTurnResults.push({ call, result });
      return false;
    }

    this.pendingApprovalCalls.splice(idx, 1);
    this.approvedTurnResults.push({ call, result });

    if (this.pendingApprovalCalls.length > 0) {
      if (this.enabled) {
        this.setStatus(
          'awaiting-approval',
          `${this.pendingApprovalCalls.length} tool call(s) waiting for approval`,
        );
      }
      return false;
    }

    const batch = this.approvedTurnResults;
    this.approvedTurnResults = [];
    return this.submitApprovedResults(batch);
  }

  async dismissPendingToolCall(call: ToolCall): Promise<boolean> {
    const idx = this.findPendingCallIndex(call);
    if (idx !== -1) {
      this.pendingApprovalCalls.splice(idx, 1);
    }

    if (this.pendingApprovalCalls.length > 0) {
      if (this.enabled) {
        this.setStatus(
          'awaiting-approval',
          `${this.pendingApprovalCalls.length} tool call(s) waiting for approval`,
        );
      }
      return false;
    }

    if (this.approvedTurnResults.length > 0) {
      const batch = this.approvedTurnResults;
      this.approvedTurnResults = [];
      return this.submitApprovedResults(batch);
    }

    if (this.status === 'awaiting-approval') {
      if (this.enabled) {
        this.setStatus(
          this.stepsUsed >= this.maxSteps ? 'paused-limit' : 'watching',
          'Pending tool calls dismissed',
        );
      } else {
        this.setStatus('idle', 'Auto-Loop off');
      }
    }
    return false;
  }

  async submitApprovedResults(
    entries: ReadonlyArray<{ call: ToolCall; result: ToolResult }>,
  ): Promise<boolean> {
    if (entries.length === 0) return false;
    const promptInput = findAiStudioPromptInput(this.root);
    if (!promptInput) {
      this.setStatus('error', 'AI Studio prompt input not found');
      this.callbacks.onNotify(
        'Could not find AI Studio prompt input to send tool results.',
        'error',
      );
      return false;
    }

    const formatted = formatToolResultsForAiStudio(entries);
    insertTextIntoAiStudioElement(promptInput, formatted, 'insert');

    if (!this.enabled) return true;

    this.setStatus('submitting', 'Sending tool result back to AI Studio');
    const submitted = submitAiStudioPrompt(this.root);
    if (submitted) {
      this.stepsUsed += 1;
      this.setStatus(
        this.stepsUsed >= this.maxSteps ? 'paused-limit' : 'watching',
        `Sent tool result (${this.stepsUsed}/${this.maxSteps})`,
      );
      if (this.stepsUsed >= this.maxSteps) {
        this.callbacks.onNotify(
          `Auto-Loop paused after ${this.maxSteps} autonomous steps. Click Reset to continue.`,
          'info',
        );
      }
      return true;
    }

    this.setStatus('watching', 'Inserted tool result — click Run in AI Studio');
    this.callbacks.onNotify(
      'Inserted tool result into AI Studio prompt. Click Run to continue.',
      'info',
    );
    return false;
  }

  async runScanNow(): Promise<void> {
    if (!this.enabled || this.busy) return;
    if (this.stepsUsed >= this.maxSteps) {
      this.setStatus('paused-limit', `Paused at ${this.maxSteps}-step safety cap`);
      return;
    }
    if (isAiStudioGenerating(this.root)) {
      this.scheduleScan();
      return;
    }

    const latest = extractLatestAiStudioModelResponse(this.root);
    if (!latest) return;

    const calls = this.callbacks.parseToolCalls(latest);
    if (calls.length === 0) return;

    const signature = `${latest.slice(-240)}::${calls.map((c) => `${c.name}:${JSON.stringify(c.payload ?? {})}`).join('|')}`;
    if (this.processedSignatures.has(signature)) return;
    this.processedSignatures.add(signature);

    const descriptors = this.callbacks.getToolDescriptors();
    const needsApproval = calls.some((call) => !isToolReadOnlyForAutoLoop(call, descriptors));

    if (needsApproval) {
      this.pendingApprovalCalls = [...calls];
      this.approvedTurnResults = [];
      this.setStatus('awaiting-approval', `${calls.length} tool call(s) waiting for approval`);
      this.callbacks.onPendingApproval(calls);
      this.callbacks.onNotify(`Approval needed for ${calls.map((c) => c.name).join(', ')}`, 'info');
      return;
    }

    this.busy = true;
    this.setStatus('running-tool', `Running ${calls.map((c) => c.name).join(', ')}...`);
    try {
      const completed: Array<{ call: ToolCall; result: ToolResult }> = [];
      for (const call of calls) {
        const result = await this.callbacks.executeToolCall(call, false);
        this.callbacks.onToolCompleted(call, result);
        completed.push({ call, result });
      }
      await this.submitApprovedResults(completed);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.setStatus('error', msg);
      this.callbacks.onNotify(`Auto-Loop tool error: ${msg}`, 'error');
    } finally {
      this.busy = false;
    }
  }

  destroy(): void {
    this.stopObserver();
    this.clearPendingApprovalBatch();
    this.enabled = false;
    this.status = 'idle';
  }

  private findPendingCallIndex(call: ToolCall): number {
    if (call.id) {
      const byId = this.pendingApprovalCalls.findIndex((item) => item.id === call.id);
      if (byId !== -1) return byId;
    }
    const key = getToolCallKey(call);
    return this.pendingApprovalCalls.findIndex((item) => getToolCallKey(item) === key);
  }

  private clearPendingApprovalBatch(): void {
    this.pendingApprovalCalls = [];
    this.approvedTurnResults = [];
  }

  private startObserver(): void {
    this.stopObserver();
    const target = this.root instanceof Document ? this.root.body : this.root;
    if (!target || typeof MutationObserver === 'undefined') return;
    this.observer = new MutationObserver(() => {
      if (this.enabled && !this.busy) {
        this.scheduleScan();
      }
    });
    this.observer.observe(target, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  private stopObserver(): void {
    if (this.settleTimer) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
    this.observer?.disconnect();
    this.observer = null;
  }

  private scheduleScan(): void {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      void this.runScanNow();
    }, this.settleMs);
  }

  private setStatus(status: AutoLoopStatus, lastSummary: string): void {
    this.status = status;
    this.lastSummary = lastSummary;
    this.callbacks.onStateChange(this.getState());
  }
}
