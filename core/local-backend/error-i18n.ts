import type { LocaleMessageKey, MessageParams } from '../i18n/background';
import {
  LocalBackendClientError,
  type LocalBackendClientErrorCode,
  type LocalBackendHealthResponse,
  type LocalBackendStatusResponse,
} from './client';

export type BackgroundTranslator = (key: LocaleMessageKey, params?: MessageParams) => string;

export function translateLocalBackendErrorCode(
  code: LocalBackendClientErrorCode,
  translate: BackgroundTranslator,
  status?: number,
): string {
  switch (code) {
    case 'http_error':
      return translate('background.localBackend.httpError', { status: status ?? 0 });
    case 'unreachable':
      return translate('background.localBackend.unreachable');
    case 'pairing_token_mismatch':
      return translate('background.localBackend.pairingTokenMismatch');
    case 'offline':
      return translate('background.localBackend.offline');
    case 'tool_request_failed':
      return translate('background.localBackend.toolRequestFailed', { status: status ?? 0 });
    case 'mcp_add_failed':
      return translate('background.localBackend.mcpAddFailed', { status: status ?? 0 });
    case 'mcp_remove_failed':
      return translate('background.localBackend.mcpRemoveFailed', { status: status ?? 0 });
    case 'mcp_refresh_failed':
      return translate('background.localBackend.mcpRefreshFailed', { status: status ?? 0 });
    case 'chat_failed':
      return translate('background.localBackend.chatFailed', { status: status ?? 0 });
    case 'stream_failed':
      return translate('background.localBackend.streamFailed');
  }
}

export function localizeLocalBackendError(
  error: unknown,
  translate: BackgroundTranslator,
): string {
  if (error instanceof LocalBackendClientError) {
    if (error.fromServer) return error.message;
    return translateLocalBackendErrorCode(error.code, translate, error.status);
  }
  return error instanceof Error ? error.message : String(error);
}

export function localizeLocalBackendHealth(
  health: LocalBackendHealthResponse,
  translate: BackgroundTranslator,
): LocalBackendHealthResponse {
  if (!health.errorCode) return health;
  return {
    ...health,
    error: translateLocalBackendErrorCode(health.errorCode, translate, health.errorStatus),
  };
}

export function localizeLocalBackendStatus(
  status: LocalBackendStatusResponse,
  translate: BackgroundTranslator,
): LocalBackendStatusResponse {
  if (!status.errorCode) return status;
  return {
    ...status,
    error: translateLocalBackendErrorCode(status.errorCode, translate, status.errorStatus),
  };
}
