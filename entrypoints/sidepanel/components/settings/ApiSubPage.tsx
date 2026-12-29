import { useCallback, useEffect, useState } from 'react';
import { Plus, RefreshCw, Server, Trash2 } from 'lucide-react';
import {
  DEFAULT_LOCAL_BACKEND_CONFIG,
  GEMINI_BACKEND_MODELS,
  GEMINI_THINKING_LEVELS,
  normalizeLocalBackendConfig,
  type GeminiBackendModel,
  type GeminiThinkingLevel,
  type LocalBackendClientConfig,
} from '../../../../core/local-backend/config';
import type { LocalBackendStatusResponse } from '../../../../core/local-backend/client';
import { SettingsSection, StatusBadge, StatusMessage, TextField, ToggleRow } from './primitives';
import type { SettingsState } from '../../controllers/useSettingsController';
import { sidepanelRuntimeClient } from '../../runtime-client';
import { getRuntimeErrorMessage } from '../../runtime-response';

const MODEL_LABELS: Record<GeminiBackendModel, string> = {
  'gemini-helium': 'Gemini Helium (Default)',
  'gemini-3.5-flash-lite': 'Gemini 3.5 Flash Lite',
  'gemini-4-neon': 'Gemini 4 Neon',
  'gemini-4-carbon': 'Gemini 4 Carbon',
};

export default function ApiSubPage({ state: _state }: { state: SettingsState }) {
  const [config, setConfig] = useState<LocalBackendClientConfig>(DEFAULT_LOCAL_BACKEND_CONFIG);
  const [status, setStatus] = useState<LocalBackendStatusResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(
    null,
  );

  // Inline local MCP server form state
  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] = useState<'stdio' | 'http'>('http');
  const [mcpCommand, setMcpCommand] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpAuthHeader, setMcpAuthHeader] = useState('');
  const [mcpEnvText, setMcpEnvText] = useState('');
  const [mcpReadOnly, setMcpReadOnly] = useState(true);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpFeedback, setMcpFeedback] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);

  const applyReadOnlyPreset = (preset: 'github' | 'sentry' | 'cloudflare' | 'custom') => {
    setMcpReadOnly(true);
    setMcpTransport('http');
    setMcpAuthHeader('');
    setMcpEnvText('');
    if (preset === 'github') {
      setMcpName('github');
      setMcpUrl('https://api.githubcopilot.com/mcp/');
    } else if (preset === 'sentry') {
      setMcpName('sentry');
      setMcpUrl('https://mcp.sentry.dev/mcp');
    } else if (preset === 'cloudflare') {
      setMcpName('cloudflare');
      setMcpUrl('https://docs.mcp.cloudflare.com/mcp');
    } else {
      setMcpName('custom-mcp');
      setMcpUrl('http://127.0.0.1:8080/mcp');
    }
  };

  const loadAll = useCallback(async () => {
    setTesting(true);
    try {
      const [loadedConfig, loadedStatus] = await Promise.all([
        sidepanelRuntimeClient.request(
          { type: 'GET_LOCAL_BACKEND_CONFIG' },
          { decode: normalizeLocalBackendConfig },
        ),
        sidepanelRuntimeClient.request({ type: 'GET_LOCAL_BACKEND_STATUS' }),
      ]);
      setConfig(loadedConfig);
      setStatus(loadedStatus);
    } catch (err) {
      setFeedback({ tone: 'error', text: getRuntimeErrorMessage(err) });
    } finally {
      setTesting(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveAndTest = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const saved = await sidepanelRuntimeClient.request(
        {
          type: 'SAVE_LOCAL_BACKEND_CONFIG',
          payload: {
            baseUrl: config.baseUrl.trim(),
            pairingToken: config.pairingToken.trim(),
            model: config.model,
            thinkingLevel: config.thinkingLevel,
            enableLocalTools: config.enableLocalTools,
          },
        },
        { decode: normalizeLocalBackendConfig },
      );
      setConfig(saved);
      const nextStatus = await sidepanelRuntimeClient.request({
        type: 'GET_LOCAL_BACKEND_STATUS',
      });
      setStatus(nextStatus);
      if (nextStatus.ok && nextStatus.authorized && nextStatus.geminiApiKeyConfigured) {
        setFeedback({
          tone: 'success',
          text: `Connected to local backend (${nextStatus.toolCount} tools ready).`,
        });
      } else {
        setFeedback({
          tone: 'error',
          text:
            nextStatus.error ||
            (!nextStatus.reachable
              ? 'Local backend is unreachable. Run `npm run backend` in your terminal.'
              : !nextStatus.authorized
                ? 'Pairing token did not match the running local server.'
                : 'Connected, but GEMINI_API_KEY is not configured in the server .env file.'),
        });
      }
    } catch (err) {
      setFeedback({ tone: 'error', text: getRuntimeErrorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  const handleAddLocalMcp = async () => {
    if (!mcpName.trim()) {
      setMcpFeedback({ tone: 'error', text: 'Enter a server name.' });
      return;
    }
    if (mcpTransport === 'stdio' && !mcpCommand.trim()) {
      setMcpFeedback({ tone: 'error', text: 'Enter a command for the stdio MCP server.' });
      return;
    }
    if (mcpTransport === 'http' && !mcpUrl.trim()) {
      setMcpFeedback({ tone: 'error', text: 'Enter an endpoint URL for the HTTP MCP server.' });
      return;
    }

    setMcpBusy(true);
    setMcpFeedback(null);
    try {
      const parsedEnv: Record<string, string> = {};
      if (mcpTransport === 'stdio' && mcpEnvText.trim()) {
        for (const line of mcpEnvText.split(/\r?\n/)) {
          const idx = line.indexOf('=');
          if (idx > 0) {
            const k = line.slice(0, idx).trim();
            const v = line.slice(idx + 1).trim();
            if (k) parsedEnv[k] = v;
          }
        }
      }
      const parsedHeaders: Record<string, string> = {};
      if (mcpTransport === 'http' && mcpAuthHeader.trim()) {
        const raw = mcpAuthHeader.trim();
        const colonIdx = raw.indexOf(':');
        if (colonIdx > 0) {
          parsedHeaders[raw.slice(0, colonIdx).trim()] = raw.slice(colonIdx + 1).trim();
        } else {
          parsedHeaders.Authorization = raw.startsWith('Bearer ') ? raw : `Bearer ${raw}`;
        }
      }
      const payload =
        mcpTransport === 'stdio'
          ? {
              name: mcpName.trim(),
              transport: 'stdio',
              command: mcpCommand.trim(),
              args: mcpArgs.trim() ? mcpArgs.trim().split(/\s+/) : [],
              env: Object.keys(parsedEnv).length > 0 ? parsedEnv : undefined,
              readOnly: mcpReadOnly,
              requireApproval: !mcpReadOnly,
              enabled: true,
            }
          : {
              name: mcpName.trim(),
              transport: 'http',
              url: mcpUrl.trim(),
              headers: Object.keys(parsedHeaders).length > 0 ? parsedHeaders : undefined,
              readOnly: mcpReadOnly,
              requireApproval: !mcpReadOnly,
              enabled: true,
            };
      const response = await sidepanelRuntimeClient.request({
        type: 'LOCAL_BACKEND_MCP_ADD',
        payload,
      });
      if (!response.ok) {
        throw new Error(response.error || 'Failed to add MCP server.');
      }
      setMcpName('');
      setMcpCommand('');
      setMcpArgs('');
      setMcpUrl('');
      setMcpAuthHeader('');
      setMcpEnvText('');
      setMcpFeedback({
        tone: 'success',
        text: mcpReadOnly
          ? 'Read-only MCP server registered (write/mutate tools blocked).'
          : 'Local MCP server registered.',
      });
      await loadAll();
    } catch (err) {
      setMcpFeedback({ tone: 'error', text: getRuntimeErrorMessage(err) });
    } finally {
      setMcpBusy(false);
    }
  };

  const handleRefreshMcp = async (id: string) => {
    setMcpBusy(true);
    setMcpFeedback(null);
    try {
      const response = await sidepanelRuntimeClient.request({
        type: 'LOCAL_BACKEND_MCP_REFRESH',
        payload: { id },
      });
      if (!response.ok) throw new Error(response.error || 'Refresh failed.');
      await loadAll();
    } catch (err) {
      setMcpFeedback({ tone: 'error', text: getRuntimeErrorMessage(err) });
    } finally {
      setMcpBusy(false);
    }
  };

  const handleRemoveMcp = async (id: string) => {
    setMcpBusy(true);
    setMcpFeedback(null);
    try {
      const response = await sidepanelRuntimeClient.request({
        type: 'LOCAL_BACKEND_MCP_REMOVE',
        payload: { id },
      });
      if (!response.ok) throw new Error(response.error || 'Remove failed.');
      await loadAll();
    } catch (err) {
      setMcpFeedback({ tone: 'error', text: getRuntimeErrorMessage(err) });
    } finally {
      setMcpBusy(false);
    }
  };

  const connected = Boolean(status?.reachable && status?.authorized);

  return (
    <div className="space-y-5">
      <SettingsSection
        title="Local Node.js Backend"
        description="Pair the extension with your local AI Studio++ Node server. GEMINI_API_KEY stays strictly in your local .env file and is never stored in Chrome."
      >
        <div className="flex items-start justify-between gap-3">
          <div
            className="text-[11px] font-mono space-y-0.5"
            style={{ color: 'var(--ds-text-tertiary)' }}
          >
            <div>Server: {config.baseUrl}</div>
            {status?.shellRoot && (
              <div className="truncate max-w-[230px]" title={status.shellRoot}>
                Root: {status.shellRoot}
              </div>
            )}
          </div>
          <div className="flex flex-col gap-1 items-end shrink-0">
            <StatusBadge
              configured={connected}
              configuredLabel="Connected"
              notConfiguredLabel={status?.reachable ? 'Token Required' : 'Offline'}
            />
            <StatusBadge
              configured={Boolean(status?.geminiApiKeyConfigured)}
              configuredLabel=".env Key Loaded"
              notConfiguredLabel=".env Key Missing"
            />
          </div>
        </div>

        <div
          className="grid grid-cols-1 gap-2.5 pt-2 border-t"
          style={{ borderColor: 'var(--ds-border)' }}
        >
          <TextField
            label="Backend URL (loopback only)"
            type="url"
            value={config.baseUrl}
            placeholder="http://127.0.0.1:3456"
            onChange={(baseUrl) => setConfig((prev) => ({ ...prev, baseUrl }))}
          />
          <TextField
            label="Local Pairing Token (AISTUDIO_BACKEND_TOKEN)"
            type="password"
            value={config.pairingToken}
            placeholder="Paste token printed by `npm run backend`"
            onChange={(pairingToken) => setConfig((prev) => ({ ...prev, pairingToken }))}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label className="block space-y-1">
            <span className="text-[11px] font-medium" style={{ color: 'var(--ds-text-secondary)' }}>
              Gemini Model
            </span>
            <select
              value={config.model}
              onChange={(e) =>
                setConfig((prev) => ({ ...prev, model: e.target.value as GeminiBackendModel }))
              }
              className="w-full px-2.5 py-2 text-xs rounded-lg border bg-transparent"
              style={{ borderColor: 'var(--ds-border)', color: 'var(--ds-text)' }}
            >
              {GEMINI_BACKEND_MODELS.map((model) => (
                <option key={model} value={model}>
                  {MODEL_LABELS[model]}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium" style={{ color: 'var(--ds-text-secondary)' }}>
              Thinking Level
            </span>
            <select
              value={config.thinkingLevel}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  thinkingLevel: e.target.value as GeminiThinkingLevel,
                }))
              }
              className="w-full px-2.5 py-2 text-xs rounded-lg border bg-transparent"
              style={{ borderColor: 'var(--ds-border)', color: 'var(--ds-text)' }}
            >
              {GEMINI_THINKING_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </select>
          </label>
        </div>

        <ToggleRow
          title="Enable Local Workspace Shell & MCP Tools"
          description="Expose confined workspace file/shell tools and registered local MCP tools to Gemini."
          enabled={config.enableLocalTools}
          onToggle={(enableLocalTools) => setConfig((prev) => ({ ...prev, enableLocalTools }))}
        />

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSaveAndTest()}
            disabled={saving || testing}
            className="ds-btn-primary flex-1 px-3 py-2 text-xs font-medium rounded-lg disabled:opacity-40"
          >
            {saving ? 'Saving…' : 'Save & Test Connection'}
          </button>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={testing}
            className="ds-btn-secondary inline-flex items-center gap-1 px-3 py-2 text-xs font-medium rounded-lg disabled:opacity-40"
            title="Refresh backend status"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
            Check
          </button>
        </div>

        {status && (
          <div
            className="grid grid-cols-3 gap-2 pt-2 border-t text-[11px] font-mono tabular-nums"
            style={{ borderColor: 'var(--ds-border)', color: 'var(--ds-text-secondary)' }}
          >
            <div>
              <div style={{ color: 'var(--ds-text-tertiary)' }}>Tools</div>
              <div className="font-semibold" style={{ color: 'var(--ds-text)' }}>
                {status.toolCount}
              </div>
            </div>
            <div>
              <div style={{ color: 'var(--ds-text-tertiary)' }}>MCP Servers</div>
              <div className="font-semibold" style={{ color: 'var(--ds-text)' }}>
                {status.mcpServers.length}
              </div>
            </div>
            <div>
              <div style={{ color: 'var(--ds-text-tertiary)' }}>Auth</div>
              <div className="font-semibold" style={{ color: 'var(--ds-text)' }}>
                {status.authorized ? 'Paired' : 'Unpaired'}
              </div>
            </div>
          </div>
        )}

        {feedback && <StatusMessage tone={feedback.tone}>{feedback.text}</StatusMessage>}
      </SettingsSection>

      <SettingsSection
        title="Local MCP Host Servers"
        description="Manage stdio child-process and HTTP/SSE MCP servers hosted directly by your local Node backend."
      >
        {status?.mcpServers && status.mcpServers.length > 0 ? (
          <div className="space-y-2">
            {status.mcpServers.map((server) => (
              <div
                key={server.id}
                className="rounded-lg border p-2.5 flex items-start justify-between gap-2"
                style={{ borderColor: 'var(--ds-border)', backgroundColor: 'var(--ds-bg)' }}
              >
                <div className="min-w-0 space-y-0.5">
                  <div
                    className="flex items-center gap-1.5 text-xs font-medium"
                    style={{ color: 'var(--ds-text)' }}
                  >
                    <Server className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{server.name}</span>
                  </div>
                  <div
                    className="text-[11px] font-mono tabular-nums"
                    style={{ color: 'var(--ds-text-tertiary)' }}
                  >
                    {server.transport} · {server.readOnly ? 'read-only · ' : ''}
                    {server.connected ? 'connected' : 'disconnected'} · {server.toolCount} tools
                    {server.readOnly && server.filteredWriteToolCount
                      ? ` (${server.filteredWriteToolCount} write blocked)`
                      : ''}
                  </div>
                  {server.lastError && (
                    <div className="text-[11px] text-red-500 break-words">{server.lastError}</div>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={mcpBusy}
                    onClick={() => void handleRefreshMcp(server.id)}
                    className="ds-btn-secondary p-1.5 rounded-md disabled:opacity-40"
                    title="Refresh tools"
                    aria-label="Refresh tools"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={mcpBusy}
                    onClick={() => void handleRemoveMcp(server.id)}
                    className="ds-btn-secondary p-1.5 rounded-md disabled:opacity-40"
                    title="Remove server"
                    aria-label="Remove server"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-xs" style={{ color: 'var(--ds-text-tertiary)' }}>
            {connected
              ? 'No local MCP servers configured yet. Pick a read-only preset or add a custom MCP below.'
              : 'Connect to the local backend to manage GitHub, Sentry, Cloudflare, and custom MCP servers.'}
          </div>
        )}

        <div className="space-y-2.5 pt-2 border-t" style={{ borderColor: 'var(--ds-border)' }}>
          <div className="space-y-1">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ds-text-secondary)' }}>
              Quick Read-Only Presets
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => applyReadOnlyPreset('github')}
                className="ds-btn-secondary px-2 py-1.5 text-[11px] font-medium rounded-md text-left"
              >
                GitHub (Read-Only)
              </button>
              <button
                type="button"
                onClick={() => applyReadOnlyPreset('sentry')}
                className="ds-btn-secondary px-2 py-1.5 text-[11px] font-medium rounded-md text-left"
              >
                Sentry (Read-Only)
              </button>
              <button
                type="button"
                onClick={() => applyReadOnlyPreset('cloudflare')}
                className="ds-btn-secondary px-2 py-1.5 text-[11px] font-medium rounded-md text-left"
              >
                Cloudflare (Read-Only)
              </button>
              <button
                type="button"
                onClick={() => applyReadOnlyPreset('custom')}
                className="ds-btn-secondary px-2 py-1.5 text-[11px] font-medium rounded-md text-left"
              >
                Custom MCP (Read-Only)
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <TextField
              label="Server Name"
              value={mcpName}
              placeholder="e.g. github, sentry, cloudflare"
              onChange={setMcpName}
            />
            <label className="block space-y-1">
              <span
                className="text-[11px] font-medium"
                style={{ color: 'var(--ds-text-secondary)' }}
              >
                Transport
              </span>
              <select
                value={mcpTransport}
                onChange={(e) => setMcpTransport(e.target.value as 'stdio' | 'http')}
                className="w-full px-2.5 py-2 text-xs rounded-lg border bg-transparent"
                style={{ borderColor: 'var(--ds-border)', color: 'var(--ds-text)' }}
              >
                <option value="http">http (remote/local URL)</option>
                <option value="stdio">stdio (local command)</option>
              </select>
            </label>
          </div>

          {mcpTransport === 'stdio' ? (
            <div className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <TextField
                  label="Command"
                  value={mcpCommand}
                  placeholder="npx"
                  onChange={setMcpCommand}
                />
                <TextField
                  label="Arguments (space-separated)"
                  value={mcpArgs}
                  placeholder="-y @modelcontextprotocol/server-github"
                  onChange={setMcpArgs}
                />
              </div>
              <TextField
                label="Environment Variables (optional, KEY=VALUE per line)"
                value={mcpEnvText}
                placeholder="GITHUB_PERSONAL_ACCESS_TOKEN=ghp_..."
                onChange={setMcpEnvText}
              />
            </div>
          ) : (
            <div className="space-y-2">
              <TextField
                label="MCP HTTP Endpoint URL"
                type="url"
                value={mcpUrl}
                placeholder="https://api.githubcopilot.com/mcp/"
                onChange={setMcpUrl}
              />
              <TextField
                label="Auth Header / Bearer Token (optional, kept on local backend)"
                type="password"
                value={mcpAuthHeader}
                placeholder="Bearer ghp_... or Authorization: Bearer ..."
                onChange={setMcpAuthHeader}
              />
            </div>
          )}

          <ToggleRow
            title="Strict Read-Only Mode"
            description="Block all write/delete/deploy tools and let read-only queries run automatically in AI Studio."
            enabled={mcpReadOnly}
            onToggle={setMcpReadOnly}
          />

          <button
            type="button"
            disabled={mcpBusy || !connected}
            onClick={() => void handleAddLocalMcp()}
            className="ds-btn-secondary w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg disabled:opacity-40"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Local MCP Server
          </button>

          {mcpFeedback && <StatusMessage tone={mcpFeedback.tone}>{mcpFeedback.text}</StatusMessage>}
        </div>
      </SettingsSection>
    </div>
  );
}
