export const AI_STUDIO_ORIGIN = 'https://aistudio.google.com';
export const AI_STUDIO_HOME_URL = 'https://aistudio.google.com/prompts/new_chat';
export const AI_STUDIO_TAB_URL_PATTERN = '*://aistudio.google.com/*';

export type AiStudioInputElement = HTMLTextAreaElement | HTMLElement;

export type AiStudioInsertionResult =
  | { ok: true; target: 'system-instructions' | 'prompt'; insertedLength: number }
  | { ok: false; error: 'empty_text' | 'input_not_found' };

const PROMPT_TEXTAREA_SELECTORS = [
  'ms-prompt-box textarea',
  'ms-autosize-textarea textarea[aria-label*="Type something" i]',
  'ms-autosize-textarea textarea[aria-label*="prompt" i]',
  'textarea[aria-label*="Type something" i]',
  'textarea[aria-label*="Enter a prompt" i]',
  'textarea[aria-label*="Start typing" i]',
  'footer textarea',
  'main textarea:not([aria-label*="System instructions" i])',
] as const;

const SYSTEM_INSTRUCTION_SELECTORS = [
  'ms-system-instructions textarea',
  'ms-system-instructions-panel textarea',
  'ms-system-instructions-modal textarea',
  'textarea[aria-label*="System instruction" i]',
  'textarea[placeholder*="system instruction" i]',
  '[data-test-id*="system-instruction"] textarea',
] as const;

const SYSTEM_INSTRUCTION_TOGGLE_SELECTORS = [
  'ms-system-instructions button',
  'button[aria-label*="System instruction" i]',
  'button[data-test-id*="system-instruction"]',
  '[data-test-id*="system-instruction"] button',
] as const;

const SYSTEM_INSTRUCTION_MODAL_CLOSER_SELECTORS = [
  'button[aria-label*="Close" i]',
  'button[aria-label*="Done" i]',
  'button[aria-label*="Save" i]',
  'button[data-test-id*="close" i]',
] as const;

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
  for (const selector of PROMPT_TEXTAREA_SELECTORS) {
    const candidate = root.querySelector<HTMLTextAreaElement>(selector);
    if (candidate && isVisibleInput(candidate)) {
      return candidate;
    }
  }

  const allTextareas = Array.from(root.querySelectorAll<HTMLTextAreaElement>('textarea'));
  for (const textarea of allTextareas) {
    const label = (textarea.getAttribute('aria-label') ?? textarea.placeholder ?? '').toLowerCase();
    if (label.includes('system instruction') || label.includes('search')) continue;
    if (isVisibleInput(textarea)) return textarea;
  }

  const editable = root.querySelector<HTMLElement>('[contenteditable="true"][role="textbox"]');
  if (editable && isVisibleInput(editable)) return editable;
  return null;
}

export function findAiStudioSystemInstructionInput(
  root: ParentNode = document,
): HTMLTextAreaElement | null {
  for (const selector of SYSTEM_INSTRUCTION_SELECTORS) {
    const candidate = root.querySelector<HTMLTextAreaElement>(selector);
    if (candidate && isVisibleInput(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function findAiStudioSystemInstructionToggle(
  root: ParentNode = document,
): HTMLButtonElement | null {
  const isCandidateToggle = (button: HTMLButtonElement): boolean => {
    if (button.disabled || !isVisibleInput(button)) return false;
    const label = `${button.getAttribute('aria-label') ?? ''} ${button.textContent ?? ''}`
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    if (!label) return false;
    if (/\b(?:close|dismiss|clear|reset|delete|remove)\b/.test(label)) return false;
    return label.includes('system instruction');
  };

  for (const selector of SYSTEM_INSTRUCTION_TOGGLE_SELECTORS) {
    const candidates = Array.from(root.querySelectorAll<HTMLButtonElement>(selector));
    for (const candidate of candidates) {
      if (isCandidateToggle(candidate)) return candidate;
    }
  }

  const allButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('button'));
  for (const button of allButtons) {
    if (isCandidateToggle(button)) return button;
  }
  return null;
}

export function insertTextIntoAiStudioElement(
  element: AiStudioInputElement,
  text: string,
  mode: 'insert' | 'replace' | 'prepend' = 'insert',
  options: { focus?: boolean } = {},
): number {
  const shouldFocus = options.focus !== false;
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
    if (shouldFocus) element.focus();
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
  if (shouldFocus) element.focus();
  return text.length;
}

export const AI_STUDIO_CONTEXT_MARKER = '<!-- aistudio-pp-context -->';

export function injectSystemContextIntoAiStudio(
  contextText: string,
  root: ParentNode = document,
  options: {
    systemInstructionsOnly?: boolean;
    skipIfUserAuthored?: boolean;
    preserveFocus?: boolean;
  } = {},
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
    const insertedLength = insertTextIntoAiStudioElement(systemInput, marked, 'replace', {
      focus: !options.preserveFocus,
    });
    return { ok: true, target: 'system-instructions', insertedLength };
  }

  if (options.systemInstructionsOnly) {
    return { ok: false, error: 'input_not_found' };
  }

  const promptInput = findAiStudioPromptInput(root);
  if (promptInput) {
    const wrapped = `[System Context]\n${trimmed}\n[/System Context]`;
    const insertedLength = insertTextIntoAiStudioElement(promptInput, wrapped, 'prepend', {
      focus: !options.preserveFocus,
    });
    return { ok: true, target: 'prompt', insertedLength };
  }

  return { ok: false, error: 'input_not_found' };
}

export async function ensureAndInjectSystemContextIntoAiStudio(
  contextText: string,
  root: ParentNode = document,
  options: {
    systemInstructionsOnly?: boolean;
    skipIfUserAuthored?: boolean;
    allowToggleExpand?: boolean;
    preserveFocus?: boolean;
    timeoutMs?: number;
  } = {},
): Promise<AiStudioInsertionResult> {
  const trimmed = contextText.trim();
  if (!trimmed) return { ok: false, error: 'empty_text' };

  if (findAiStudioSystemInstructionInput(root)) {
    return injectSystemContextIntoAiStudio(contextText, root, options);
  }

  if (options.allowToggleExpand !== false) {
    const toggle = findAiStudioSystemInstructionToggle(root);
    if (toggle) {
      const previousFocus =
        options.preserveFocus && typeof document !== 'undefined'
          ? (document.activeElement as HTMLElement | null)
          : null;
      toggle.click();
      const systemInput = await waitForSystemInstructionInput(root, options.timeoutMs ?? 600);
      if (systemInput) {
        const result = injectSystemContextIntoAiStudio(contextText, root, {
          ...options,
          systemInstructionsOnly: true,
        });
        await closeOpenedSystemInstructionModalIfNeeded(systemInput, toggle);
        if (
          previousFocus &&
          previousFocus.isConnected &&
          typeof previousFocus.focus === 'function'
        ) {
          previousFocus.focus();
        }
        return result;
      }
    }
  }

  return injectSystemContextIntoAiStudio(contextText, root, options);
}

async function waitForSystemInstructionInput(
  root: ParentNode,
  timeoutMs: number,
): Promise<HTMLTextAreaElement | null> {
  const immediate = findAiStudioSystemInstructionInput(root);
  if (immediate) return immediate;

  // Give synchronous or microtask-scheduled framework renders a chance first.
  await Promise.resolve();
  const afterMicrotask = findAiStudioSystemInstructionInput(root);
  if (afterMicrotask) return afterMicrotask;

  if (typeof MutationObserver === 'undefined') {
    return null;
  }

  return new Promise<HTMLTextAreaElement | null>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new MutationObserver(() => {
      const found = findAiStudioSystemInstructionInput(root);
      if (found) {
        cleanup(found);
      }
    });

    const cleanup = (result: HTMLTextAreaElement | null) => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      resolve(result);
    };

    const observeTarget = root instanceof Document ? (root.body ?? root.documentElement) : root;
    if (!observeTarget) {
      cleanup(null);
      return;
    }

    observer.observe(observeTarget, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'style', 'class', 'aria-hidden'],
    });
    timer = setTimeout(() => {
      cleanup(findAiStudioSystemInstructionInput(root));
    }, timeoutMs);
  });
}

async function closeOpenedSystemInstructionModalIfNeeded(
  systemInput: HTMLTextAreaElement,
  toggle: HTMLButtonElement,
): Promise<void> {
  const dialog = systemInput.closest<HTMLElement>(
    '[role="dialog"], mat-dialog-container, .cdk-overlay-pane, ms-system-instructions-modal',
  );
  if (!dialog) return;

  // Allow Angular input/change handlers to commit before closing the overlay.
  await Promise.resolve();

  for (const selector of SYSTEM_INSTRUCTION_MODAL_CLOSER_SELECTORS) {
    const closeBtn = dialog.querySelector<HTMLButtonElement>(selector);
    if (closeBtn && !closeBtn.disabled && isVisibleInput(closeBtn)) {
      closeBtn.click();
      return;
    }
  }

  if (
    toggle.isConnected &&
    !dialog.contains(toggle) &&
    toggle.getAttribute('aria-expanded') === 'true'
  ) {
    toggle.click();
    return;
  }

  dialog.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      bubbles: true,
      cancelable: true,
    }),
  );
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

const RUN_BUTTON_SELECTORS = [
  'ms-run-button button:not([disabled])',
  'button[aria-label="Run" i]:not([disabled])',
  'button[aria-label*="Run prompt" i]:not([disabled])',
  'button[aria-label*="Send" i]:not([disabled])',
  'ms-prompt-box button[type="submit"]:not([disabled])',
  'footer button[type="submit"]:not([disabled])',
] as const;

const STOP_BUTTON_SELECTORS = [
  'ms-run-button button[aria-label*="Stop" i]:not([disabled])',
  'button[aria-label*="Stop generating" i]:not([disabled])',
  'button[aria-label="Stop" i]:not([disabled])',
] as const;

export function findAiStudioRunButton(root: ParentNode = document): HTMLButtonElement | null {
  for (const selector of RUN_BUTTON_SELECTORS) {
    const candidate = root.querySelector<HTMLButtonElement>(selector);
    if (candidate && isVisibleInput(candidate) && !candidate.disabled) {
      const label =
        `${candidate.getAttribute('aria-label') ?? ''} ${candidate.textContent ?? ''}`.toLowerCase();
      if (label.includes('stop')) continue;
      return candidate;
    }
  }

  const buttons = Array.from(
    root.querySelectorAll<HTMLButtonElement>('ms-prompt-box button, footer button'),
  );
  for (const button of buttons) {
    if (button.disabled || !isVisibleInput(button)) continue;
    const text = (button.textContent ?? '').trim().toLowerCase();
    if (text === 'run' || text === 'send' || text.startsWith('run ')) {
      return button;
    }
  }
  return null;
}

export function isAiStudioGenerating(root: ParentNode = document): boolean {
  for (const selector of STOP_BUTTON_SELECTORS) {
    const stopBtn = root.querySelector<HTMLButtonElement>(selector);
    if (stopBtn && isVisibleInput(stopBtn) && !stopBtn.disabled) {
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

function isVisibleInput(el: HTMLElement): boolean {
  if (el.hidden || el.closest('[hidden], [aria-hidden="true"]')) return false;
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
