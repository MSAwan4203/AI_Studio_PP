import type {
  LocalBackendMcpServerStatus,
  LocalBackendStatusResponse,
  LocalBackendToolResultEvent,
} from '../local-backend/client';
import type { LocalBackendClientConfig } from '../local-backend/config';

type Ack = { ok: true };
type DomainFailure = { ok: false; error: string };

export interface LocalBackendExecuteToolPayload {
  name: string;
  arguments: Record<string, unknown>;
  approved?: boolean;
}

export interface ChatApproveToolsPayload {
  approvedCalls: Array<{
    callId: string;
    name: string;
    arguments: Record<string, unknown>;
  }>;
  deniedCallIds?: string[];
}

export interface ComposeAiStudioContextPayload {
  prompt?: string;
}

export interface LocalBackendRuntimeCommandContracts {
  GET_LOCAL_BACKEND_CONFIG: {
    request: { type: 'GET_LOCAL_BACKEND_CONFIG' };
    response: LocalBackendClientConfig;
  };
  SAVE_LOCAL_BACKEND_CONFIG: {
    request: { type: 'SAVE_LOCAL_BACKEND_CONFIG'; payload: Partial<LocalBackendClientConfig> };
    response: LocalBackendClientConfig;
  };
  GET_LOCAL_BACKEND_STATUS: {
    request: { type: 'GET_LOCAL_BACKEND_STATUS' };
    response: LocalBackendStatusResponse;
  };
  LOCAL_BACKEND_EXECUTE_TOOL: {
    request: { type: 'LOCAL_BACKEND_EXECUTE_TOOL'; payload: LocalBackendExecuteToolPayload };
    response: { ok: true; result: LocalBackendToolResultEvent } | DomainFailure;
  };
  LOCAL_BACKEND_MCP_ADD: {
    request: { type: 'LOCAL_BACKEND_MCP_ADD'; payload: Record<string, unknown> };
    response: { ok: true; server: LocalBackendMcpServerStatus } | DomainFailure;
  };
  LOCAL_BACKEND_MCP_REMOVE: {
    request: { type: 'LOCAL_BACKEND_MCP_REMOVE'; payload: { id: string } };
    response: Ack | DomainFailure;
  };
  LOCAL_BACKEND_MCP_REFRESH: {
    request: { type: 'LOCAL_BACKEND_MCP_REFRESH'; payload: { id: string } };
    response: { ok: true; server: LocalBackendMcpServerStatus } | DomainFailure;
  };
  COMPOSE_AISTUDIO_CONTEXT: {
    request: { type: 'COMPOSE_AISTUDIO_CONTEXT'; payload?: ComposeAiStudioContextPayload };
    response: { ok: true; context: string } | DomainFailure;
  };
  CHAT_APPROVE_TOOLS: {
    request: { type: 'CHAT_APPROVE_TOOLS'; payload: ChatApproveToolsPayload };
    response: Ack | DomainFailure;
  };
  CHAT_ABORT_TURN: {
    request: { type: 'CHAT_ABORT_TURN' };
    response: Ack;
  };
}
