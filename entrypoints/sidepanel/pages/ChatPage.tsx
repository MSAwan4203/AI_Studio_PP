import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import {
  ArrowUp,
  Check,
  CornerDownRight,
  Mic,
  Plus,
  RefreshCw,
  ShieldAlert,
  Square,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import {
  DEFAULT_LOCAL_BACKEND_CONFIG,
  GEMINI_BACKEND_MODELS,
  GEMINI_THINKING_LEVELS,
  type GeminiBackendModel,
  type GeminiThinkingLevel,
  type LocalBackendClientConfig,
} from '../../../core/local-backend/config';
import type { LocalBackendPendingApproval } from '../../../core/local-backend/client';
import {
  DEFAULT_VOICE_SETTINGS,
  detectVoiceCapabilities,
  normalizeVoiceSettings,
  type VoiceSettings,
} from '../../../core/voice/settings';
import type { ChatToolStreamEvent } from '../../background/chat-runtime-service';
import type { ChatMessage as ChatMessageType } from '../../../core/types';
import ChatMessage from '../components/ChatMessage';
import { StatusMessage, useConfirm } from '../components/settings/feedback-primitives';
import { createRequestGenerationFence } from '../async-state';
import { shouldSubmitChatComposer } from '../chat-composer';
import {
  chatController,
  normalizeChatAuthStatus,
  type ChatAuthStatus,
} from '../controllers/chat-controller';
import { consumePendingText, onPendingText } from '../pending-text';
import { useI18n } from '../i18n';
import { getRuntimeErrorMessage } from '../runtime-response';
import type { LocaleMessageKey } from '../../../core/i18n';

interface ChatStreamMessage extends Partial<ChatAuthStatus> {
  type: string;
  text?: string;
  reasoningText?: string;
  voiceSettings?: VoiceSettings;
  phase?: 'reasoning' | 'answer';
  done?: boolean;
  error?: string;
  toolEvent?: ChatToolStreamEvent;
}

interface ToolActivityItem {
  callId: string;
  name: string;
  provider: string;
  risk: string;
  arguments: Record<string, unknown>;
  status: 'running' | 'approval_required' | 'completed' | 'error';
  summary?: string;
  detail?: string;
  durationMs?: number;
}

const MODEL_LABEL_KEYS: Record<GeminiBackendModel, LocaleMessageKey> = {
  'gemini-helium': 'sidepanel.chatPage.models.geminiHelium',
  'gemini-3.5-flash-lite': 'sidepanel.chatPage.models.geminiFlashLite',
  'gemini-4-neon': 'sidepanel.chatPage.models.gemini4Neon',
  'gemini-4-carbon': 'sidepanel.chatPage.models.gemini4Carbon',
};

const THINKING_LABEL_KEYS: Record<GeminiThinkingLevel, LocaleMessageKey> = {
  minimal: 'sidepanel.chatPage.thinkingLevels.minimal',
  low: 'sidepanel.chatPage.thinkingLevels.low',
  medium: 'sidepanel.chatPage.thinkingLevels.medium',
  high: 'sidepanel.chatPage.thinkingLevels.high',
  xhigh: 'sidepanel.chatPage.thinkingLevels.xhigh',
};

const TOOL_STATUS_KEYS: Record<ToolActivityItem['status'], LocaleMessageKey> = {
  running: 'sidepanel.chatPage.toolStatus.running',
  approval_required: 'sidepanel.chatPage.toolStatus.approval_required',
  completed: 'sidepanel.chatPage.toolStatus.completed',
  error: 'sidepanel.chatPage.toolStatus.error',
};

export default function ChatPage() {
  const { t } = useI18n();
  const [messages, setMessages] = useState<ChatMessageType[]>([]);
  const [inputText, setInputText] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [authStatus, setAuthStatus] = useState<ChatAuthStatus | null>(null);
  const [backendConfig, setBackendConfig] = useState<LocalBackendClientConfig>(
    DEFAULT_LOCAL_BACKEND_CONFIG,
  );
  const [toolActivities, setToolActivities] = useState<ToolActivityItem[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<LocalBackendPendingApproval[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [checkingConnection, setCheckingConnection] = useState(false);
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>(DEFAULT_VOICE_SETTINGS);
  const [isListening, setIsListening] = useState(false);
  const [msgSeq, setMsgSeq] = useState(0);
  const { confirm, node: confirmNode } = useConfirm();

  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const messagesRef = useRef<ChatMessageType[]>([]);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const voiceSettingsRef = useRef<VoiceSettings>(DEFAULT_VOICE_SETTINGS);
  const requestFence = useRef(createRequestGenerationFence());
  const voiceCapabilities = detectVoiceCapabilities(window);

  const canSendMessage = !isStreaming && pendingApprovals.length === 0 && !!inputText.trim();

  const scrollMessagesToBottom = useCallback(() => {
    const messageList = listRef.current;
    if (messageList) messageList.scrollTop = messageList.scrollHeight;
  }, []);

  const loadSnapshot = useCallback(async () => {
    const generation = requestFence.current.begin();
    setCheckingConnection(true);
    try {
      const snapshot = await chatController.load();
      if (!requestFence.current.isCurrent(generation)) return;
      setAuthStatus(snapshot.authStatus);
      setBackendConfig(snapshot.localBackendConfig);
      setVoiceSettings(snapshot.voiceSettings);
      if (snapshot.loadErrors.length > 0) {
        setError(snapshot.loadErrors.map(getRuntimeErrorMessage).join('; '));
      } else {
        setError(null);
      }
    } catch (loadError) {
      if (requestFence.current.isCurrent(generation)) {
        setError(getRuntimeErrorMessage(loadError));
      }
    } finally {
      if (requestFence.current.isCurrent(generation)) {
        setCheckingConnection(false);
      }
    }
  }, []);

  const updateLastAssistant = useCallback(
    (update: (message: ChatMessageType) => ChatMessageType) => {
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === 'assistant') {
          const next = [...prev.slice(0, -1), update(last)];
          messagesRef.current = next;
          return next;
        }
        const next = [...prev, update({ role: 'assistant', text: '' })];
        messagesRef.current = next;
        return next;
      });
    },
    [],
  );

  const appendAssistantText = useCallback(
    (text: string) => {
      updateLastAssistant((message) => ({
        ...message,
        text: message.text + text,
      }));
    },
    [updateLastAssistant],
  );

  const appendAssistantReasoning = useCallback(
    (reasoningText: string) => {
      updateLastAssistant((message) => ({
        ...message,
        reasoningText: `${message.reasoningText ?? ''}${reasoningText}`,
      }));
    },
    [updateLastAssistant],
  );

  useEffect(() => {
    const text = consumePendingText();
    if (text) {
      setInputText(text);
      inputRef.current?.focus();
    }
    return onPendingText((pendingText) => {
      setInputText(pendingText);
      inputRef.current?.focus();
    });
  }, []);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    voiceSettingsRef.current = voiceSettings;
  }, [voiceSettings]);

  useEffect(() => {
    void loadSnapshot();
    return () => requestFence.current.invalidate();
  }, [loadSnapshot]);

  useEffect(() => {
    const handler = (msg: ChatStreamMessage) => {
      if (msg.type === 'CHAT_SET_INPUT_TEXT' && typeof msg.text === 'string') {
        setInputText(msg.text);
        inputRef.current?.focus();
        return;
      }

      if (msg.type === 'AUTH_STATUS_CHANGED') {
        setAuthStatus(normalizeChatAuthStatus(msg));
        return;
      }

      if (msg.type === 'VOICE_SETTINGS_UPDATED') {
        setVoiceSettings(normalizeVoiceSettings(msg.voiceSettings));
        return;
      }

      if (msg.type !== 'CHAT_STREAM_CHUNK') return;

      if (msg.error) {
        setError(msg.error);
        setIsStreaming(false);
        return;
      }

      if (msg.toolEvent) {
        const ev = msg.toolEvent;
        if (ev.kind === 'tool_call') {
          setToolActivities((prev) => [
            ...prev.filter((item) => item.callId !== ev.callId),
            {
              callId: ev.callId,
              name: ev.name,
              provider: ev.provider,
              risk: ev.risk,
              arguments: ev.arguments,
              status: 'running',
            },
          ]);
        } else if (ev.kind === 'tool_approval_required') {
          setPendingApprovals((prev) => [
            ...prev.filter((item) => item.callId !== ev.callId),
            {
              callId: ev.callId,
              name: ev.name,
              provider: ev.provider,
              arguments: ev.arguments,
              risk: ev.risk,
            },
          ]);
          setToolActivities((prev) => [
            ...prev.filter((item) => item.callId !== ev.callId),
            {
              callId: ev.callId,
              name: ev.name,
              provider: ev.provider,
              risk: ev.risk,
              arguments: ev.arguments,
              status: 'approval_required',
            },
          ]);
        } else if (ev.kind === 'tool_result') {
          setToolActivities((prev) => {
            const exists = prev.some((item) => item.callId === ev.callId);
            if (!exists) {
              return [
                ...prev,
                {
                  callId: ev.callId,
                  name: ev.name,
                  provider: ev.provider,
                  risk: 'read',
                  arguments: {},
                  status: ev.ok ? 'completed' : 'error',
                  summary: ev.summary,
                  detail: ev.detail,
                  durationMs: ev.durationMs,
                },
              ];
            }
            return prev.map((item) =>
              item.callId === ev.callId
                ? {
                    ...item,
                    status: ev.ok ? 'completed' : 'error',
                    summary: ev.summary,
                    detail: ev.detail,
                    durationMs: ev.durationMs,
                  }
                : item,
            );
          });
        }
      }

      if (msg.done) {
        setIsStreaming(false);
        const currentVoiceSettings = voiceSettingsRef.current;
        if (currentVoiceSettings.readAloudEnabled && voiceCapabilities.speechSynthesis) {
          setTimeout(() => speakLatestAssistant(messagesRef.current, currentVoiceSettings), 0);
        }
        return;
      }

      if (msg.reasoningText) {
        appendAssistantReasoning(msg.reasoningText);
      }

      if (msg.text) {
        appendAssistantText(msg.text);
      }
    };

    chrome.runtime.onMessage.addListener(handler);
    return () => chrome.runtime.onMessage.removeListener(handler);
  }, [appendAssistantReasoning, appendAssistantText, voiceCapabilities.speechSynthesis]);

  useEffect(() => {
    void messages;
    void toolActivities;
    void pendingApprovals;
    scrollMessagesToBottom();
  }, [messages, toolActivities, pendingApprovals, scrollMessagesToBottom]);

  const updateBackendConfig = async (patch: Partial<LocalBackendClientConfig>) => {
    const previous = backendConfig;
    const optimistic = { ...backendConfig, ...patch };
    setBackendConfig(optimistic);
    try {
      const saved = await chatController.saveLocalBackendConfig(patch);
      setBackendConfig(saved);
    } catch (err) {
      setBackendConfig(previous);
      setError(getRuntimeErrorMessage(err));
    }
  };

  const sendMessage = () => {
    const text = inputText.trim();
    if (!text || !canSendMessage) return;

    setMessages((prev) => {
      const next = [...prev, { role: 'user' as const, text }];
      messagesRef.current = next;
      return next;
    });
    setMsgSeq((n) => n + 1);
    setInputText('');
    setIsStreaming(true);
    setError(null);
    setStatusNotice(null);

    void chatController
      .submitPrompt({
        text,
        authStatus,
        config: { model: 'deepseek-v4-flash', thinking: 'disabled', reasoningEffort: 'high' },
        refFileIds: [],
      })
      .catch((submitError) => {
        setError(getRuntimeErrorMessage(submitError) || t('sidepanel.chatPage.sendFailed'));
        setIsStreaming(false);
      });
  };

  const handleApproveAll = async () => {
    if (pendingApprovals.length === 0 || isStreaming) return;
    const toApprove = pendingApprovals.map((item) => ({
      callId: item.callId,
      name: item.name,
      arguments: item.arguments,
    }));
    setPendingApprovals([]);
    setIsStreaming(true);
    setError(null);
    try {
      await chatController.approveTools({ approvedCalls: toApprove });
    } catch (err) {
      setError(getRuntimeErrorMessage(err));
      setIsStreaming(false);
    }
  };

  const handleDenyAll = async () => {
    if (pendingApprovals.length === 0 || isStreaming) return;
    const deniedCallIds = pendingApprovals.map((item) => item.callId);
    setPendingApprovals([]);
    setToolActivities((prev) =>
      prev.map((item) =>
        deniedCallIds.includes(item.callId)
          ? { ...item, status: 'error', summary: t('sidepanel.chatPage.toolDeniedByUser') }
          : item,
      ),
    );
    try {
      await chatController.approveTools({ approvedCalls: [], deniedCallIds });
    } catch (err) {
      setError(getRuntimeErrorMessage(err));
    }
  };

  const handleAbort = async () => {
    if (!isStreaming) return;
    try {
      await chatController.abortTurn();
    } catch (err) {
      setError(getRuntimeErrorMessage(err));
    } finally {
      setIsStreaming(false);
    }
  };

  const handleInsertIntoAiStudio = async (text: string) => {
    if (!text.trim()) return;
    try {
      await chatController.insertIntoAiStudio(text);
      setStatusNotice(t('sidepanel.chatPage.insertedIntoAiStudio'));
      setTimeout(() => setStatusNotice(null), 2600);
    } catch (err) {
      setError(getRuntimeErrorMessage(err));
    }
  };

  const newSession = async () => {
    if (messages.length > 0) {
      const ok = await confirm({
        title: t('sidepanel.chatPage.newSessionTitle'),
        message: t('sidepanel.chatPage.newSessionConfirm'),
        confirmLabel: t('sidepanel.chatPage.newSession'),
        cancelLabel: t('common.cancel'),
      });
      if (!ok) return;
    }
    try {
      await chatController.newSession();
    } catch (err) {
      setError(getRuntimeErrorMessage(err));
      return;
    }
    messagesRef.current = [];
    setMessages([]);
    setToolActivities([]);
    setPendingApprovals([]);
    setError(null);
    setStatusNotice(null);
    setIsStreaming(false);
    setInputText('');
    stopVoiceInput();
    inputRef.current?.focus();
  };

  const retryLast = () => {
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    if (!lastUser) return;
    setInputText(lastUser.text);
    inputRef.current?.focus();
  };

  const startVoiceInput = () => {
    const Recognition = getSpeechRecognitionConstructor();
    if (!Recognition || isListening) return;

    const recognition = new Recognition();
    recognition.lang = navigator.language || 'en-US';
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.onresult = (event) => {
      const transcript = Array.from(event.results as ArrayLike<SpeechRecognitionResultLike>)
        .map((result) => result[0]?.transcript ?? '')
        .join('')
        .trim();
      if (transcript) setInputText(transcript);
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      setIsListening(false);
    };
    recognition.onerror = () => {
      recognitionRef.current = null;
      setIsListening(false);
    };
    recognitionRef.current = recognition;
    setIsListening(true);
    recognition.start();
  };

  const stopVoiceInput = () => {
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    setIsListening(false);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      shouldSubmitChatComposer({
        key: e.key,
        shiftKey: e.shiftKey,
        isComposing: e.nativeEvent.isComposing,
        keyCode: e.keyCode,
      })
    ) {
      e.preventDefault();
      sendMessage();
    }
  };

  const handleInputChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    setInputText(e.target.value);
  };

  if (authStatus?.available === false) {
    const issueTitle = !authStatus.backendReachable
      ? t('sidepanel.chatPage.backendOfflineTitle')
      : !authStatus.hasToken
        ? t('sidepanel.chatPage.pairingRequiredTitle')
        : t('sidepanel.chatPage.apiKeyMissingTitle');

    return (
      <div className="p-4 flex flex-col justify-center min-h-full">
        <div
          className="rounded-lg border p-4 space-y-3"
          style={{
            borderColor: 'var(--ds-border)',
            backgroundColor: 'var(--ds-surface)',
          }}
        >
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 shrink-0" style={{ color: 'var(--ds-accent)' }} />
            <h2 className="text-sm font-semibold" style={{ color: 'var(--ds-text)' }}>
              {issueTitle}
            </h2>
          </div>

          <p className="text-xs leading-relaxed" style={{ color: 'var(--ds-text-secondary)' }}>
            {authStatus.error || t('sidepanel.chatPage.backendStartHint')}
          </p>

          <pre
            className="text-[11px] font-mono rounded-md p-2.5 overflow-x-auto border"
            style={{
              borderColor: 'var(--ds-border)',
              backgroundColor: 'var(--ds-bg)',
              color: 'var(--ds-text)',
            }}
          >
            {`cp .env.example .env\n# Set GEMINI_API_KEY in .env\nnpm run backend`}
          </pre>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => void loadSnapshot()}
              disabled={checkingConnection}
              className="ds-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingConnection ? 'animate-spin' : ''}`} />
              {checkingConnection
                ? t('sidepanel.chatPage.checkingConnection')
                : t('sidepanel.chatPage.retryConnection')}
            </button>
            <span className="text-[11px] font-mono" style={{ color: 'var(--ds-text-tertiary)' }}>
              {backendConfig.baseUrl}
            </span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="ds-chat-page">
      <header className="ds-chat-header">
        <div className="ds-chat-header-top">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold" style={{ color: 'var(--ds-text)' }}>
                {t('sidepanel.chatPage.localChatTitle')}
              </span>
            </div>
            <p className="ds-chat-subtitle font-mono">
              {t(MODEL_LABEL_KEYS[backendConfig.model])} ·{' '}
              {t(THINKING_LABEL_KEYS[backendConfig.thinkingLevel])} ·{' '}
              {backendConfig.enableLocalTools
                ? t('sidepanel.chatPage.toolsOn')
                : t('sidepanel.chatPage.toolsOff')}
            </p>
          </div>

          <div className="ds-chat-header-actions">
            {voiceSettings.readAloudEnabled && voiceCapabilities.speechSynthesis && (
              <button
                type="button"
                onClick={() => speakLatestAssistant(messagesRef.current, voiceSettings)}
                className="ds-chat-text-button"
                title={t('sidepanel.chatPage.readLatest')}
              >
                {t('sidepanel.chatPage.read')}
              </button>
            )}
            <button
              type="button"
              onClick={newSession}
              className="ds-chat-icon-button"
              title={t('sidepanel.chatPage.newSessionTitle')}
              aria-label={t('sidepanel.chatPage.newSessionTitle')}
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="ds-chat-config-panel">
          <div className="ds-chat-control-row">
            <select
              value={backendConfig.model}
              disabled={isStreaming}
              onChange={(e) =>
                void updateBackendConfig({ model: e.target.value as GeminiBackendModel })
              }
              className="ds-chat-effort-select flex-1"
              aria-label={t('sidepanel.chatPage.geminiModelAriaLabel')}
            >
              {GEMINI_BACKEND_MODELS.map((model) => (
                <option key={model} value={model}>
                  {t(MODEL_LABEL_KEYS[model])}
                </option>
              ))}
            </select>

            <select
              value={backendConfig.thinkingLevel}
              disabled={isStreaming}
              onChange={(e) =>
                void updateBackendConfig({ thinkingLevel: e.target.value as GeminiThinkingLevel })
              }
              className="ds-chat-effort-select"
              aria-label={t('sidepanel.chatPage.thinkingLevelAriaLabel')}
            >
              {GEMINI_THINKING_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {t('sidepanel.chatPage.thinkOption', { level: t(THINKING_LABEL_KEYS[level]) })}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={isStreaming}
              onClick={() =>
                void updateBackendConfig({ enableLocalTools: !backendConfig.enableLocalTools })
              }
              className={`ds-chat-segment inline-flex items-center gap-1${backendConfig.enableLocalTools ? ' ds-chat-segment-active' : ''}`}
              title={t('sidepanel.chatPage.toggleToolsTitle')}
            >
              <Wrench className="w-3 h-3" />
              {t('sidepanel.chatPage.toolsButton')}
            </button>
          </div>
        </div>
      </header>

      <div ref={listRef} className="ds-chat-messages">
        {confirmNode}

        {messages.length === 0 && !isStreaming && (
          <div className="ds-chat-empty">
            <div className="ds-empty-state-icon">
              <Terminal className="w-5 h-5" />
            </div>
            <div className="ds-empty-state-title">{t('sidepanel.chatPage.localEmptyTitle')}</div>
            <div className="ds-empty-state-description">
              {t('sidepanel.chatPage.localEmptyDescription')}
            </div>
          </div>
        )}

        {messages
          .map((msg, position) => ({ msg, position, key: `${msg.role}-${position}-${msgSeq}` }))
          .map(({ msg, position, key }) => (
            <div key={key} className="space-y-1">
              <ChatMessage
                message={msg}
                isStreaming={
                  isStreaming && position === messages.length - 1 && msg.role === 'assistant'
                }
                onRichContentRendered={scrollMessagesToBottom}
              />
              {msg.role === 'assistant' &&
                msg.text.trim() &&
                !(isStreaming && position === messages.length - 1) && (
                  <div className="flex justify-start pl-1">
                    <button
                      type="button"
                      onClick={() => void handleInsertIntoAiStudio(msg.text)}
                      className="inline-flex items-center gap-1 text-[11px] opacity-70 hover:opacity-100 transition-opacity"
                      style={{ color: 'var(--ds-text-secondary)' }}
                      title={t('sidepanel.chatPage.insertToAiStudioTitle')}
                    >
                      <CornerDownRight className="w-3 h-3" />
                      {t('sidepanel.chatPage.insertToAiStudio')}
                    </button>
                  </div>
                )}
            </div>
          ))}

        {toolActivities.length > 0 && (
          <div className="space-y-1.5 pt-1">
            {toolActivities.map((item) => (
              <div
                key={item.callId}
                className="rounded-md border p-2.5 text-xs space-y-1"
                style={{
                  borderColor: 'var(--ds-border)',
                  backgroundColor: 'var(--ds-surface)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-medium" style={{ color: 'var(--ds-text)' }}>
                    {item.name}
                  </span>
                  <span
                    className="font-mono text-[10px] tabular-nums"
                    style={{ color: 'var(--ds-text-tertiary)' }}
                  >
                    {item.provider} · {t(TOOL_STATUS_KEYS[item.status])}
                    {typeof item.durationMs === 'number' ? ` · ${item.durationMs}ms` : ''}
                  </span>
                </div>
                {item.summary && (
                  <div className="text-[11px]" style={{ color: 'var(--ds-text-secondary)' }}>
                    {item.summary}
                  </div>
                )}
                {item.detail && (
                  <details className="text-[11px]">
                    <summary
                      className="cursor-pointer select-none"
                      style={{ color: 'var(--ds-text-tertiary)' }}
                    >
                      {t('sidepanel.chatPage.toolOutput')}
                    </summary>
                    <pre
                      className="mt-1 p-2 rounded border font-mono text-[10px] overflow-x-auto max-h-40 whitespace-pre-wrap"
                      style={{
                        borderColor: 'var(--ds-border)',
                        backgroundColor: 'var(--ds-bg)',
                        color: 'var(--ds-text)',
                      }}
                    >
                      {item.detail}
                    </pre>
                  </details>
                )}
              </div>
            ))}
          </div>
        )}

        {pendingApprovals.length > 0 && (
          <div
            className="rounded-md border p-3 space-y-2.5"
            style={{
              borderColor: 'var(--ds-accent)',
              backgroundColor: 'var(--ds-surface)',
            }}
          >
            <div
              className="flex items-center gap-1.5 text-xs font-semibold"
              style={{ color: 'var(--ds-text)' }}
            >
              <ShieldAlert className="w-4 h-4 shrink-0" style={{ color: 'var(--ds-accent)' }} />
              {t('sidepanel.chatPage.toolApprovalTitle', { count: pendingApprovals.length })}
            </div>
            <div className="space-y-1.5">
              {pendingApprovals.map((item) => (
                <div
                  key={item.callId}
                  className="rounded border p-2 text-[11px] font-mono space-y-1"
                  style={{
                    borderColor: 'var(--ds-border)',
                    backgroundColor: 'var(--ds-bg)',
                  }}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold" style={{ color: 'var(--ds-text)' }}>
                      {item.name}
                    </span>
                    <span style={{ color: 'var(--ds-text-tertiary)' }}>{item.risk}</span>
                  </div>
                  <pre
                    className="text-[10px] overflow-x-auto whitespace-pre-wrap"
                    style={{ color: 'var(--ds-text-secondary)' }}
                  >
                    {JSON.stringify(item.arguments, null, 2)}
                  </pre>
                </div>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleApproveAll()}
                className="ds-btn-primary inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md"
              >
                <Check className="w-3.5 h-3.5" />
                {t('sidepanel.chatPage.approveAndRun')}
              </button>
              <button
                type="button"
                onClick={() => void handleDenyAll()}
                className="ds-btn-secondary inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-md"
              >
                <X className="w-3.5 h-3.5" />
                {t('sidepanel.chatPage.deny')}
              </button>
            </div>
          </div>
        )}

        {statusNotice && (
          <div className="ds-chat-error-wrap">
            <StatusMessage tone="success">{statusNotice}</StatusMessage>
          </div>
        )}

        {error && (
          <div className="ds-chat-error-wrap">
            <StatusMessage tone="error">
              {error}
              <button
                type="button"
                onClick={retryLast}
                className="ml-2 underline opacity-80 hover:opacity-100"
              >
                {t('common.retry')}
              </button>
            </StatusMessage>
          </div>
        )}
      </div>

      <footer className="ds-chat-composer-wrap">
        <div className="ds-chat-composer">
          <textarea
            ref={inputRef}
            value={inputText}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            placeholder={t('sidepanel.chatPage.localInputPlaceholder')}
            rows={1}
            className="ds-chat-input"
          />
          <div className="ds-chat-composer-actions">
            <span className="ds-chat-current-config font-mono">{backendConfig.baseUrl}</span>
            <div className="ds-chat-composer-buttons">
              {voiceSettings.inputEnabled && voiceCapabilities.speechRecognition && (
                <button
                  type="button"
                  onClick={isListening ? stopVoiceInput : startVoiceInput}
                  className={`ds-chat-mic-button${isListening ? ' ds-chat-mic-button-active' : ''}`}
                  title={
                    isListening
                      ? t('sidepanel.chatPage.stopListening')
                      : t('sidepanel.chatPage.voiceInput')
                  }
                  aria-label={
                    isListening
                      ? t('sidepanel.chatPage.stopListening')
                      : t('sidepanel.chatPage.voiceInput')
                  }
                >
                  <Mic className="w-4 h-4" />
                </button>
              )}
              {isStreaming ? (
                <button
                  type="button"
                  onClick={() => void handleAbort()}
                  className="ds-chat-send-button"
                  title={t('sidepanel.chatPage.stopGeneration')}
                  aria-label={t('sidepanel.chatPage.stopGeneration')}
                >
                  <Square className="w-3.5 h-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={sendMessage}
                  disabled={!canSendMessage}
                  className="ds-chat-send-button"
                  title={t('sidepanel.chatPage.send')}
                  aria-label={t('sidepanel.chatPage.send')}
                >
                  <ArrowUp className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}

type SpeechRecognitionResultLike = {
  readonly 0: { transcript?: string };
};

type SpeechRecognitionEventLike = {
  results: Iterable<SpeechRecognitionResultLike> | ArrayLike<SpeechRecognitionResultLike>;
};

type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start(): void;
  stop(): void;
};

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  const value = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return value.SpeechRecognition ?? value.webkitSpeechRecognition ?? null;
}

function speakLatestAssistant(messages: ChatMessageType[], settings: VoiceSettings) {
  if (!('speechSynthesis' in window)) return;
  const text = [...messages]
    .reverse()
    .find((message) => message.role === 'assistant')
    ?.text.trim();
  if (!text) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = settings.rate;
  utterance.pitch = settings.pitch;
  window.speechSynthesis.speak(utterance);
}
