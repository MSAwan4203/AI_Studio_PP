import {
  DEFAULT_OFFICIAL_API_CHAT_CONFIG,
  normalizeOfficialApiChatConfig,
  type OfficialApiChatConfig,
} from '../../../core/chat/official-api-config';
import type { DeepSeekUploadedFile } from '../../../core/deepseek/contracts';
import {
  DEFAULT_LOCAL_BACKEND_CONFIG,
  normalizeLocalBackendConfig,
  type LocalBackendClientConfig,
} from '../../../core/local-backend/config';
import type { ChatApproveToolsPayload } from '../../../core/messaging/local-backend-runtime-contracts';
import type { ModelType } from '../../../core/types';
import {
  DEFAULT_VOICE_SETTINGS,
  normalizeVoiceSettings,
  type VoiceSettings,
} from '../../../core/voice/settings';
import { sidepanelRuntimeClient, type SidepanelRuntimeClient } from '../runtime-client';

export type ChatProvider = 'local-backend' | 'official-api' | 'deepseek-web' | null;

export interface ChatAuthStatus {
  available: boolean;
  provider: ChatProvider;
  hasApiKey: boolean;
  hasToken: boolean;
  backendReachable?: boolean;
  error?: string;
}

export interface ChatRuntimeSnapshot {
  authStatus: ChatAuthStatus;
  localBackendConfig: LocalBackendClientConfig;
  chatConfig: OfficialApiChatConfig;
  webModelType: ModelType;
  voiceSettings: VoiceSettings;
  loadErrors: readonly unknown[];
}

export interface ChatProviderCapabilities {
  localBackendEnabled: boolean;
  apiControlsEnabled: boolean;
  webControlsEnabled: boolean;
  visionAttachmentsEnabled: boolean;
}

export interface ChatController {
  load(): Promise<ChatRuntimeSnapshot>;
  saveLocalBackendConfig(
    patch: Partial<LocalBackendClientConfig>,
  ): Promise<LocalBackendClientConfig>;
  saveConfig(config: OfficialApiChatConfig): Promise<OfficialApiChatConfig>;
  submitPrompt(options: {
    text: string;
    authStatus: ChatAuthStatus | null;
    config: OfficialApiChatConfig;
    refFileIds: string[];
  }): Promise<void>;
  approveTools(payload: ChatApproveToolsPayload): Promise<void>;
  abortTurn(): Promise<void>;
  insertIntoAiStudio(text: string): Promise<void>;
  newSession(): Promise<void>;
  setWebModelType(modelType: ModelType): Promise<void>;
  uploadImage(payload: {
    dataUrl: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
  }): Promise<DeepSeekUploadedFile>;
}

export function createChatController(
  runtimeClient: SidepanelRuntimeClient = sidepanelRuntimeClient,
): ChatController {
  const controller: ChatController = {
    async load() {
      const loadErrors: unknown[] = [];
      const [authStatus, localBackendConfig, chatConfig, webModelType, voiceSettings] =
        await Promise.all([
          loadOrReport(
            runtimeClient.request({ type: 'GET_AUTH_STATUS' }, { decode: normalizeChatAuthStatus }),
            {
              available: false,
              provider: 'local-backend' as const,
              hasApiKey: false,
              hasToken: false,
              backendReachable: false,
            },
            loadErrors,
          ),
          loadOrReport(
            runtimeClient.request(
              { type: 'GET_LOCAL_BACKEND_CONFIG' },
              { decode: normalizeLocalBackendConfig },
            ),
            DEFAULT_LOCAL_BACKEND_CONFIG,
            loadErrors,
          ),
          loadOrReport(
            runtimeClient.request(
              { type: 'GET_OFFICIAL_API_CHAT_CONFIG' },
              { decode: normalizeOfficialApiChatConfig },
            ),
            DEFAULT_OFFICIAL_API_CHAT_CONFIG,
            loadErrors,
          ),
          loadOrReport(
            runtimeClient.request(
              { type: 'GET_MODEL_TYPE' },
              { decode: normalizeChatWebModelType },
            ),
            null,
            loadErrors,
          ),
          loadOrReport(
            runtimeClient.request(
              { type: 'GET_VOICE_SETTINGS' },
              { decode: normalizeVoiceSettings },
            ),
            DEFAULT_VOICE_SETTINGS,
            loadErrors,
          ),
        ]);
      return {
        authStatus,
        localBackendConfig,
        chatConfig,
        webModelType,
        voiceSettings,
        loadErrors,
      };
    },
    saveLocalBackendConfig: (patch) =>
      runtimeClient.request(
        { type: 'SAVE_LOCAL_BACKEND_CONFIG', payload: patch },
        { decode: normalizeLocalBackendConfig },
      ),
    saveConfig: (config) =>
      runtimeClient.request(
        { type: 'SAVE_OFFICIAL_API_CHAT_CONFIG', payload: config },
        { decode: normalizeOfficialApiChatConfig },
      ),
    async submitPrompt({ text, authStatus, config, refFileIds }) {
      const capabilities = getChatProviderCapabilities(authStatus, null);
      await runtimeClient.request(
        {
          type: 'CHAT_SUBMIT_PROMPT',
          payload: {
            text,
            ...(capabilities.apiControlsEnabled ? { config } : {}),
            ...(capabilities.webControlsEnabled && refFileIds.length > 0 ? { refFileIds } : {}),
          },
        },
        { decode: decodeAck },
      );
    },
    async approveTools(payload) {
      await runtimeClient.request({ type: 'CHAT_APPROVE_TOOLS', payload }, { decode: decodeAck });
    },
    async abortTurn() {
      await runtimeClient.request({ type: 'CHAT_ABORT_TURN' }, { decode: decodeAck });
    },
    async insertIntoAiStudio(text) {
      await runtimeClient.request(
        { type: 'INSERT_SAVED_PROMPT_INTO_CHAT', payload: { text } },
        { decode: decodeAck },
      );
    },
    async newSession() {
      await runtimeClient.request({ type: 'CHAT_NEW_SESSION' }, { decode: decodeAck });
    },
    async setWebModelType(modelType) {
      await runtimeClient.request(
        { type: 'SET_MODEL_TYPE', payload: modelType },
        { decode: decodeAck },
      );
    },
    uploadImage: (payload) =>
      runtimeClient.request(
        { type: 'UPLOAD_DEEPSEEK_IMAGE', payload },
        { decode: decodeImageUploadResponse },
      ),
  };
  return Object.freeze(controller);
}

export const chatController = createChatController();

async function loadOrReport<T>(operation: Promise<T>, fallback: T, errors: unknown[]): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    errors.push(error);
    return fallback;
  }
}

export function normalizeChatAuthStatus(value: unknown): ChatAuthStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid GET_AUTH_STATUS response.');
  }
  const response = value as Record<string, unknown>;
  const provider = response.provider;
  if (
    provider !== undefined &&
    provider !== null &&
    provider !== 'local-backend' &&
    provider !== 'official-api' &&
    provider !== 'deepseek-web'
  ) {
    throw new Error('GET_AUTH_STATUS response.provider is invalid.');
  }
  const hasToken = response.hasToken === true;
  const resolvedProvider: ChatProvider =
    provider === 'local-backend' || provider === 'official-api' || provider === 'deepseek-web'
      ? provider
      : hasToken
        ? 'deepseek-web'
        : null;
  return {
    available: typeof response.available === 'boolean' ? response.available : hasToken,
    provider: resolvedProvider,
    hasApiKey: response.hasApiKey === true,
    hasToken,
    backendReachable:
      typeof response.backendReachable === 'boolean' ? response.backendReachable : undefined,
    error: typeof response.error === 'string' ? response.error : undefined,
  };
}

export function normalizeChatWebModelType(value: unknown): ModelType {
  return value === 'expert' || value === 'vision' ? value : null;
}

export function getChatProviderCapabilities(
  authStatus: ChatAuthStatus | null,
  modelType: ModelType,
): ChatProviderCapabilities {
  const localBackendEnabled = authStatus?.provider === 'local-backend';
  const apiControlsEnabled = authStatus?.provider === 'official-api';
  const webControlsEnabled = authStatus?.provider === 'deepseek-web';
  return {
    localBackendEnabled,
    apiControlsEnabled,
    webControlsEnabled,
    visionAttachmentsEnabled: webControlsEnabled && modelType === 'vision',
  };
}

function decodeAck(value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid chat runtime acknowledgement.');
  }
  const record = value as { ok?: unknown; error?: unknown };
  if (record.ok !== true) {
    throw new Error(
      typeof record.error === 'string' && record.error ? record.error : 'Request failed.',
    );
  }
}

function decodeImageUploadResponse(value: unknown): DeepSeekUploadedFile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid UPLOAD_DEEPSEEK_IMAGE response.');
  }
  const response = value as Record<string, unknown>;
  if (response.ok !== true || !response.file || typeof response.file !== 'object') {
    throw new Error('Invalid UPLOAD_DEEPSEEK_IMAGE response.');
  }
  const file = response.file as Record<string, unknown>;
  if (typeof file.id !== 'string' || file.id.length === 0) {
    throw new Error('UPLOAD_DEEPSEEK_IMAGE response.file.id is missing.');
  }
  return response.file as DeepSeekUploadedFile;
}
