export const AI_STUDIO_ORIGIN = 'https://aistudio.google.com';
export const AI_STUDIO_HOME_URL = 'https://aistudio.google.com/prompts/new_chat';
export const AI_STUDIO_TAB_URL_PATTERN = '*://aistudio.google.com/*';

export type AiStudioInputElement = HTMLTextAreaElement | HTMLElement;

export type AiStudioInsertionResult =
  | { ok: true; target: 'system-instructions' | 'prompt'; insertedLength: number }
  | { ok: false; error: 'empty_text' | 'input_not_found' };

const PROMPT_STRUCTURAL_SELECTORS = [
  'ms-prompt-box textarea',
  'ms-prompt-input-wrapper textarea',
  'footer textarea',
  'main ms-autosize-textarea textarea',
] as const;

const SYSTEM_INSTRUCTION_STRUCTURAL_SELECTORS = [
  'ms-system-instructions textarea',
  '[data-test-id*="system-instruction"] textarea',
  '[data-testid*="system-instruction"] textarea',
  '.system-instructions textarea',
] as const;

const SYSTEM_INSTRUCTION_CONTAINER_SELECTOR =
  'ms-system-instructions, [data-test-id*="system-instruction"], [data-testid*="system-instruction"], .system-instructions';

const SYSTEM_INSTRUCTION_LABEL_PATTERN =
  /system\s*instruction|系统指令|系统提示|系統指令|系統提示/i;
const SEARCH_INPUT_LABEL_PATTERN = /\bsearch\b|搜索|搜尋|查找/i;
const PROMPT_INPUT_LABEL_PATTERN =
  /type something|enter a prompt|start typing|ask anything|\bprompt\b|输入提示|请输入|输入内容|键入内容|輸入提示|請輸入/i;

const MODEL_TURN_SELECTORS = [
  'ms-chat-turn[data-turn-role="Model"]',
  '[data-turn-role="Model"]',
  '[data-turn-role="model"]',
  '.chat-turn-container.model',
  'ms-text-chunk',
] as const;

export function isAiStudioUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return new URL(url).hostname === 'aistudio.google.com';
  } catch {
    return false;
  }
}

export function readAiStudioSessionId(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url, AI_STUDIO_ORIGIN);
    if (parsed.hostname !== 'aistudio.google.com') return null;
    const match = parsed.pathname.match(/\/prompts\/([^/?#]+)/);
    if (match?.[1] && match[1] !== 'new_chat') return match[1];
    return null;
  } catch {
    return null;
  }
}

export function findAiStudioPromptInput(root: ParentNode = document): AiStudioInputElement | null {
  for (const selector of PROMPT_STRUCTURAL_SELECTORS) {
    const candidates = Array.from(root.querySelectorAll<HTMLTextAreaElement>(selector));
    for (const candidate of candidates) {
      if (
        isVisibleInput(candidate) &&
        !isSystemInstructionTextarea(candidate) &&
        !isSearchTextarea(candidate)
      ) {
        return candidate;
      }
    }
  }

  const allTextareas = Array.from(root.querySelectorAll<HTMLTextAreaElement>('textarea'));
  for (const textarea of allTextareas) {
    if (
      !isVisibleInput(textarea) ||
      isSystemInstructionTextarea(textarea) ||
      isSearchTextarea(textarea)
    )
      continue;
    if (PROMPT_INPUT_LABEL_PATTERN.test(getInputLabelText(textarea))) {
      return textarea;
    }
  }

  for (const textarea of allTextareas) {
    if (
      !isVisibleInput(textarea) ||
      isSystemInstructionTextarea(textarea) ||
      isSearchTextarea(textarea)
    )
      continue;
    return textarea;
  }

  const editable = root.querySelector<HTMLElement>('[contenteditable="true"][role="textbox"]');
  if (editable && isVisibleInput(editable)) return editable;
  return null;
}

export function findAiStudioSystemInstructionInput(
  root: ParentNode = document,
): HTMLTextAreaElement | null {
  for (const selector of SYSTEM_INSTRUCTION_STRUCTURAL_SELECTORS) {
    const candidate = root.querySelector<HTMLTextAreaElement>(selector);
    if (candidate && isVisibleInput(candidate)) {
      return candidate;
    }
  }

  const allTextareas = Array.from(root.querySelectorAll<HTMLTextAreaElement>('textarea'));
  for (const textarea of allTextareas) {
    if (!isVisibleInput(textarea)) continue;
    if (SYSTEM_INSTRUCTION_LABEL_PATTERN.test(getInputLabelText(textarea))) {
      return textarea;
    }
  }
  return null;
}

export function insertTextIntoAiStudioElement(
  element: AiStudioInputElement,
  text: string,
  mode: 'insert' | 'replace' | 'prepend' = 'insert',
): number {
  if (element instanceof HTMLTextAreaElement) {
    const current = element.value;
    let nextValue: string;
    let nextCaret: number;

    if (mode === 'replace') {
      nextValue = text;
      nextCaret = text.length;
    } else if (mode === 'prepend') {
      nextValue = current.trim().length > 0 ? `${text}\n\n${current}` : text;
      nextCaret = nextValue.length;
    } else {
      const start = element.selectionStart ?? current.length;
      const end = element.selectionEnd ?? start;
      nextValue = `${current.slice(0, start)}${text}${current.slice(end)}`;
      nextCaret = start + text.length;
    }

    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (setter) setter.call(element, nextValue);
    else element.value = nextValue;

    element.selectionStart = element.selectionEnd = nextCaret;
    element.dispatchEvent(createAngularInputEvent(text));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    element.focus();
    return text.length;
  }

  // Fallback for contenteditable textbox
  const existing = element.textContent ?? '';
  const nextText =
    mode === 'replace'
      ? text
      : mode === 'prepend'
        ? existing.trim()
          ? `${text}\n\n${existing}`
          : text
        : `${existing}${text}`;
  element.textContent = nextText;
  element.dispatchEvent(createAngularInputEvent(text));
  element.dispatchEvent(new Event('change', { bubbles: true }));
  element.focus();
  return text.length;
}

export const AI_STUDIO_CONTEXT_MARKER = '<!-- aistudio-pp-context -->';

export function injectSystemContextIntoAiStudio(
  contextText: string,
  root: ParentNode = document,
  options: { systemInstructionsOnly?: boolean; skipIfUserAuthored?: boolean } = {},
): AiStudioInsertionResult {
  const trimmed = contextText.trim();
  if (!trimmed) return { ok: false, error: 'empty_text' };

  const marked = trimmed.startsWith(AI_STUDIO_CONTEXT_MARKER)
    ? trimmed
    : `${AI_STUDIO_CONTEXT_MARKER}\n${trimmed}`;

  const systemInput = findAiStudioSystemInstructionInput(root);
  if (systemInput) {
    const existing = systemInput.value.trim();
    if (
      options.skipIfUserAuthored &&
      existing.length > 0 &&
      !existing.includes(AI_STUDIO_CONTEXT_MARKER)
    ) {
      return { ok: true, target: 'system-instructions', insertedLength: 0 };
    }
    if (existing === marked) {
      return { ok: true, target: 'system-instructions', insertedLength: 0 };
    }
    const insertedLength = insertTextIntoAiStudioElement(systemInput, marked, 'replace');
    return { ok: true, target: 'system-instructions', insertedLength };
  }

  if (options.systemInstructionsOnly) {
    return { ok: false, error: 'input_not_found' };
  }

  const promptInput = findAiStudioPromptInput(root);
  if (promptInput) {
    const wrapped = `[System Context]\n${trimmed}\n[/System Context]`;
    const insertedLength = insertTextIntoAiStudioElement(promptInput, wrapped, 'prepend');
    return { ok: true, target: 'prompt', insertedLength };
  }

  return { ok: false, error: 'input_not_found' };
}

export function extractLatestAiStudioModelResponse(root: ParentNode = document): string {
  for (const selector of MODEL_TURN_SELECTORS) {
    const nodes = Array.from(root.querySelectorAll<HTMLElement>(selector));
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const text = (nodes[i]?.innerText ?? nodes[i]?.textContent ?? '').trim();
      if (text.length > 0) return text;
    }
  }
  return '';
}

const RUN_BUTTON_STRUCTURAL_SELECTORS = [
  'ms-run-button button:not([disabled])',
  'ms-prompt-box button[type="submit"]:not([disabled])',
  'footer button[type="submit"]:not([disabled])',
  'button[type="submit"]:not([disabled])',
] as const;

const STOP_STATE_BUTTON_SELECTORS = [
  'ms-run-button button[data-state="running"]:not([disabled])',
  'ms-run-button button[data-state="generating"]:not([disabled])',
  'ms-run-button button[data-running="true"]:not([disabled])',
  'ms-run-button button[data-generating="true"]:not([disabled])',
  'ms-run-button button[data-stop="true"]:not([disabled])',
  'ms-run-button button[aria-busy="true"]:not([disabled])',
  'button[data-stop="true"]:not([disabled])',
  'button[data-test-id*="stop"]:not([disabled])',
  'button[data-testid*="stop"]:not([disabled])',
] as const;

const STOP_ICON_NAMES = new Set(['stop', 'stop_circle', 'stop_circle_outline']);
const RUN_ICON_NAMES = new Set(['send', 'arrow_upward', 'play_arrow', 'keyboard_return']);
const STOP_LABEL_PATTERN = /\bstop(?:\s+generating)?\b|停止生成|停止响应|停止输出|停止|中止/i;
const RUN_LABEL_PATTERN = /\brun(?:\s+prompt)?\b|\bsend(?:\s+prompt)?\b|运行|发送|提交|執行|傳送/i;
const RUN_TEXT_PATTERN = /^(?:run(?:\s+prompt)?|send(?:\s+prompt)?|运行|发送|提交|執行|傳送)$/i;

export function findAiStudioRunButton(root: ParentNode = document): HTMLButtonElement | null {
  for (const selector of RUN_BUTTON_STRUCTURAL_SELECTORS) {
    const candidates = Array.from(root.querySelectorAll<HTMLButtonElement>(selector));
    for (const candidate of candidates) {
      if (isVisibleInput(candidate) && !candidate.disabled && !isStopButton(candidate)) {
        return candidate;
      }
    }
  }

  const scopedButtons = Array.from(
    root.querySelectorAll<HTMLButtonElement>('ms-prompt-box button, footer button'),
  );
  for (const button of scopedButtons) {
    if (button.disabled || !isVisibleInput(button) || isStopButton(button)) continue;
    if (hasMatchingIcon(button, RUN_ICON_NAMES)) {
      return button;
    }
  }

  for (const button of scopedButtons) {
    if (button.disabled || !isVisibleInput(button) || isStopButton(button)) continue;
    const text = (button.textContent ?? '').trim();
    const label = getButtonLabelText(button);
    if (RUN_TEXT_PATTERN.test(text) || RUN_LABEL_PATTERN.test(label)) {
      return button;
    }
  }

  const allButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
  for (const button of allButtons) {
    if (button.disabled || !isVisibleInput(button) || isStopButton(button)) continue;
    const aria =
      `${button.getAttribute('aria-label') ?? ''} ${button.getAttribute('title') ?? ''}`.trim();
    if (aria && RUN_LABEL_PATTERN.test(aria)) {
      return button;
    }
  }
  return null;
}

export function isAiStudioGenerating(root: ParentNode = document): boolean {
  for (const selector of STOP_STATE_BUTTON_SELECTORS) {
    const stopBtn = root.querySelector<HTMLButtonElement>(selector);
    if (stopBtn && isVisibleInput(stopBtn) && !stopBtn.disabled) {
      return true;
    }
  }

  const buttons = Array.from(
    root.querySelectorAll<HTMLButtonElement>(
      'ms-run-button button, ms-prompt-box button, footer button, button[aria-label], button[title]',
    ),
  );
  for (const button of buttons) {
    if (button.disabled || !isVisibleInput(button)) continue;
    if (isStopButton(button)) {
      return true;
    }
  }
  return false;
}

export function submitAiStudioPrompt(root: ParentNode = document): boolean {
  const runButton = findAiStudioRunButton(root);
  if (runButton) {
    runButton.click();
    return true;
  }

  const promptInput = findAiStudioPromptInput(root);
  if (!promptInput) return false;
  promptInput.focus();
  const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform ?? '');
  promptInput.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      ctrlKey: !isMac,
      metaKey: isMac,
      bubbles: true,
      cancelable: true,
    }),
  );
  return true;
}

export function detectAiStudioTheme(doc: Document = document): 'dark' | 'light' {
  const bodyClasses = doc.body?.className ?? '';
  const htmlClasses = doc.documentElement?.className ?? '';
  if (/\bdark(?:-theme|-mode)?\b/i.test(`${bodyClasses} ${htmlClasses}`)) {
    return 'dark';
  }
  if (/\blight(?:-theme|-mode)?\b/i.test(`${bodyClasses} ${htmlClasses}`)) {
    return 'light';
  }
  const bg = doc.body ? getComputedStyle(doc.body).backgroundColor : '';
  const rgb = bg.match(/\d+/g)?.map(Number);
  if (rgb && rgb.length >= 3) {
    const luminance = (0.299 * rgb[0]! + 0.587 * rgb[1]! + 0.114 * rgb[2]!) / 255;
    return luminance < 0.5 ? 'dark' : 'light';
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function getInputLabelText(el: HTMLTextAreaElement): string {
  return [
    el.getAttribute('aria-label') ?? '',
    el.placeholder ?? '',
    el.getAttribute('name') ?? '',
    el.id ?? '',
  ].join(' ');
}

function isSystemInstructionTextarea(el: HTMLTextAreaElement): boolean {
  if (el.closest(SYSTEM_INSTRUCTION_CONTAINER_SELECTOR)) return true;
  return SYSTEM_INSTRUCTION_LABEL_PATTERN.test(getInputLabelText(el));
}

function isSearchTextarea(el: HTMLTextAreaElement): boolean {
  return SEARCH_INPUT_LABEL_PATTERN.test(getInputLabelText(el));
}

function getButtonLabelText(button: HTMLButtonElement): string {
  return [
    button.getAttribute('aria-label') ?? '',
    button.getAttribute('title') ?? '',
    button.textContent ?? '',
  ].join(' ');
}

function hasMatchingIcon(button: HTMLButtonElement, iconNames: ReadonlySet<string>): boolean {
  const iconNodes = button.querySelectorAll<HTMLElement>(
    'mat-icon, .material-icons, .material-symbols-outlined, .material-symbols-rounded, [data-icon]',
  );
  for (const node of iconNodes) {
    const dataIcon = (node.getAttribute('data-icon') ?? '').trim().toLowerCase();
    if (dataIcon && iconNames.has(dataIcon)) return true;
    const iconText = (node.textContent ?? '').trim().toLowerCase();
    if (iconText && iconNames.has(iconText)) return true;
  }
  return false;
}

function isStopButton(button: HTMLButtonElement): boolean {
  const state = (button.getAttribute('data-state') ?? '').toLowerCase();
  if (
    state === 'running' ||
    state === 'generating' ||
    button.getAttribute('data-running') === 'true' ||
    button.getAttribute('data-generating') === 'true' ||
    button.getAttribute('data-stop') === 'true' ||
    button.getAttribute('aria-busy') === 'true'
  ) {
    return true;
  }
  if (hasMatchingIcon(button, STOP_ICON_NAMES)) {
    return true;
  }
  return STOP_LABEL_PATTERN.test(getButtonLabelText(button));
}

function isVisibleInput(el: HTMLElement): boolean {
  if (el.hidden || el.closest('[hidden]')) return false;
  const style = getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  return el.isConnected;
}

function createAngularInputEvent(text: string): Event {
  if (typeof InputEvent === 'function') {
    return new InputEvent('input', {
      bubbles: true,
      composed: true,
      inputType: 'insertFromPaste',
      data: text,
    });
  }
  return new Event('input', { bubbles: true, composed: true });
}
