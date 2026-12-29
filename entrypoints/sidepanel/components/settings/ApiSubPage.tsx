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
import { useI18n } from '../../i18n';
import { sidepanelRuntimeClient } from '../../runtime-client';
import { getRuntimeErrorMessage } from '../../runtime-response';
import type { LocaleMessageKey } from '../../../../core/i18n';

const MODEL_LABEL_KEYS: Record<GeminiBackendModel, LocaleMessageKey> = {
  'gemini-helium': 'sidepanel.apiPage.models.geminiHeliumDefault',
  'gemini-3.5-flash-lite': 'sidepanel.apiPage.models.geminiFlashLite',
  'gemini-4-neon': 'sidepanel.apiPage.models.gemini4Neon',
  'gemini-4-carbon': 'sidepanel.apiPage.models.gemini4Carbon',
};

const THINKING_LEVEL_KEYS: Record<GeminiThinkingLevel, LocaleMessageKey> = {
  minimal: 'sidepanel.chatPage.thinkingLevels.minimal',
  low: 'sidepanel.chatPage.thinkingLevels.low',
  medium: 'sidepanel.chatPage.thinkingLevels.medium',
  high: 'sidepanel.chatPage.thinkingLevels.high',
  xhigh: 'sidepanel.chatPage.thinkingLevels.xhigh',
};

export default function ApiSubPage({ state: _state }: { state: SettingsState }) {
  const { t } = useI18n();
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
          text: t('sidepanel.apiPage.feedback.connected', { count: nextStatus.toolCount }),
        });
      } else {
        setFeedback({
          tone: 'error',
          text:
            nextStatus.error ||
            (!nextStatus.reachable
              ? t('sidepanel.apiPage.feedback.unreachable')
              : !nextStatus.authorized
                ? t('sidepanel.apiPage.feedback.tokenMismatch')
                : t('sidepanel.apiPage.feedback.missingApiKey')),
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
      setMcpFeedback({ tone: 'error', text: t('sidepanel.apiPage.mcp.validation.nameRequired') });
      return;
    }
    if (mcpTransport === 'stdio' && !mcpCommand.trim()) {
      setMcpFeedback({
        tone: 'error',
        text: t('sidepanel.apiPage.mcp.validation.commandRequired'),
      });
      return;
    }
    if (mcpTransport === 'http' && !mcpUrl.trim()) {
      setMcpFeedback({ tone: 'error', text: t('sidepanel.apiPage.mcp.validation.urlRequired') });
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
        throw new Error(response.error || t('sidepanel.apiPage.mcp.feedback.addFailed'));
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
          ? t('sidepanel.apiPage.mcp.feedback.addedReadOnly')
          : t('sidepanel.apiPage.mcp.feedback.added'),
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
      if (!response.ok)
        throw new Error(response.error || t('sidepanel.apiPage.mcp.feedback.refreshFailed'));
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
      if (!response.ok)
        throw new Error(response.error || t('sidepanel.apiPage.mcp.feedback.removeFailed'));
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
        title={t('sidepanel.apiPage.backendTitle')}
        description={t('sidepanel.apiPage.backendDescription')}
      >
        <div className="flex items-start justify-between gap-3">
          <div
            className="text-[11px] font-mono space-y-0.5"
            style={{ color: 'var(--ds-text-tertiary)' }}
          >
            <div>{t('sidepanel.apiPage.serverUrl', { url: config.baseUrl })}</div>
            {status?.shellRoot && (
              <div className="truncate max-w-[230px]" title={status.shellRoot}>
                {t('sidepanel.apiPage.shellRoot', { path: status.shellRoot })}
              </div>
            )}
          </div>
          <div className="flex flex-col gap-1 items-end shrink-0">
            <StatusBadge
              configured={connected}
              configuredLabel={t('sidepanel.apiPage.status.connected')}
              notConfiguredLabel={
                status?.reachable
                  ? t('sidepanel.apiPage.status.tokenRequired')
                  : t('sidepanel.apiPage.status.offline')
              }
            />
            <StatusBadge
              configured={Boolean(status?.geminiApiKeyConfigured)}
              configuredLabel={t('sidepanel.apiPage.status.envKeyLoaded')}
              notConfiguredLabel={t('sidepanel.apiPage.status.envKeyMissing')}
            />
          </div>
        </div>

        <div
          className="grid grid-cols-1 gap-2.5 pt-2 border-t"
          style={{ borderColor: 'var(--ds-border)' }}
        >
          <TextField
            label={t('sidepanel.apiPage.fields.backendUrl')}
            type="url"
            value={config.baseUrl}
            placeholder="http://127.0.0.1:3456"
            onChange={(baseUrl) => setConfig((prev) => ({ ...prev, baseUrl }))}
          />
          <TextField
            label={t('sidepanel.apiPage.fields.pairingToken')}
            type="password"
            value={config.pairingToken}
            placeholder={t('sidepanel.apiPage.fields.pairingTokenPlaceholder')}
            onChange={(pairingToken) => setConfig((prev) => ({ ...prev, pairingToken }))}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label className="block space-y-1">
            <span className="text-[11px] font-medium" style={{ color: 'var(--ds-text-secondary)' }}>
              {t('sidepanel.apiPage.fields.geminiModel')}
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
                  {t(MODEL_LABEL_KEYS[model])}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium" style={{ color: 'var(--ds-text-secondary)' }}>
              {t('sidepanel.apiPage.fields.thinkingLevel')}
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
                  {t(THINKING_LEVEL_KEYS[level])}
                </option>
              ))}
            </select>
          </label>
        </div>

        <ToggleRow
          title={t('sidepanel.apiPage.fields.enableLocalToolsTitle')}
          description={t('sidepanel.apiPage.fields.enableLocalToolsDescription')}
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
            {saving
              ? t('sidepanel.apiPage.actions.saving')
              : t('sidepanel.apiPage.actions.saveAndTest')}
          </button>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={testing}
            className="ds-btn-secondary inline-flex items-center gap-1 px-3 py-2 text-xs font-medium rounded-lg disabled:opacity-40"
            title={t('sidepanel.apiPage.actions.refreshStatusTitle')}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
            {t('sidepanel.apiPage.actions.check')}
          </button>
        </div>

        {status && (
          <div
            className="grid grid-cols-3 gap-2 pt-2 border-t text-[11px] font-mono tabular-nums"
            style={{ borderColor: 'var(--ds-border)', color: 'var(--ds-text-secondary)' }}
          >
            <div>
              <div style={{ color: 'var(--ds-text-tertiary)' }}>
                {t('sidepanel.apiPage.metrics.tools')}
              </div>
              <div className="font-semibold" style={{ color: 'var(--ds-text)' }}>
                {status.toolCount}
              </div>
            </div>
            <div>
              <div style={{ color: 'var(--ds-text-tertiary)' }}>
                {t('sidepanel.apiPage.metrics.mcpServers')}
              </div>
              <div className="font-semibold" style={{ color: 'var(--ds-text)' }}>
                {status.mcpServers.length}
              </div>
            </div>
            <div>
              <div style={{ color: 'var(--ds-text-tertiary)' }}>
                {t('sidepanel.apiPage.metrics.auth')}
              </div>
              <div className="font-semibold" style={{ color: 'var(--ds-text)' }}>
                {status.authorized
                  ? t('sidepanel.apiPage.metrics.paired')
                  : t('sidepanel.apiPage.metrics.unpaired')}
              </div>
            </div>
          </div>
        )}

        {feedback && <StatusMessage tone={feedback.tone}>{feedback.text}</StatusMessage>}
      </SettingsSection>

      <SettingsSection
        title={t('sidepanel.apiPage.mcp.title')}
        description={t('sidepanel.apiPage.mcp.description')}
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
                    {server.transport} ·{' '}
                    {server.readOnly ? `${t('sidepanel.apiPage.mcp.readOnlyBadge')} · ` : ''}
                    {server.connected
                      ? t('sidepanel.apiPage.mcp.connected')
                      : t('sidepanel.apiPage.mcp.disconnected')}{' '}
                    · {t('sidepanel.apiPage.mcp.toolCount', { count: server.toolCount })}
                    {server.readOnly && server.filteredWriteToolCount
                      ? t('sidepanel.apiPage.mcp.writeBlocked', {
                          count: server.filteredWriteToolCount,
                        })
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
                    title={t('sidepanel.apiPage.mcp.actions.refreshTools')}
                    aria-label={t('sidepanel.apiPage.mcp.actions.refreshTools')}
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={mcpBusy}
                    onClick={() => void handleRemoveMcp(server.id)}
                    className="ds-btn-secondary p-1.5 rounded-md disabled:opacity-40"
                    title={t('sidepanel.apiPage.mcp.actions.removeServer')}
                    aria-label={t('sidepanel.apiPage.mcp.actions.removeServer')}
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
              ? t('sidepanel.apiPage.mcp.emptyConnected')
              : t('sidepanel.apiPage.mcp.emptyDisconnected')}
          </div>
        )}

        <div className="space-y-2.5 pt-2 border-t" style={{ borderColor: 'var(--ds-border)' }}>
          <div className="space-y-1">
            <div className="text-[11px] font-medium" style={{ color: 'var(--ds-text-secondary)' }}>
              {t('sidepanel.apiPage.mcp.presetsTitle')}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => applyReadOnlyPreset('github')}
                className="ds-btn-secondary px-2 py-1.5 text-[11px] font-medium rounded-md text-left"
              >
                {t('sidepanel.apiPage.mcp.presets.github')}
              </button>
              <button
                type="button"
                onClick={() => applyReadOnlyPreset('sentry')}
                className="ds-btn-secondary px-2 py-1.5 text-[11px] font-medium rounded-md text-left"
              >
                {t('sidepanel.apiPage.mcp.presets.sentry')}
              </button>
              <button
                type="button"
                onClick={() => applyReadOnlyPreset('cloudflare')}
                className="ds-btn-secondary px-2 py-1.5 text-[11px] font-medium rounded-md text-left"
              >
                {t('sidepanel.apiPage.mcp.presets.cloudflare')}
              </button>
              <button
                type="button"
                onClick={() => applyReadOnlyPreset('custom')}
                className="ds-btn-secondary px-2 py-1.5 text-[11px] font-medium rounded-md text-left"
              >
                {t('sidepanel.apiPage.mcp.presets.custom')}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <TextField
              label={t('sidepanel.apiPage.mcp.form.serverName')}
              value={mcpName}
              placeholder={t('sidepanel.apiPage.mcp.form.serverNamePlaceholder')}
              onChange={setMcpName}
            />
            <label className="block space-y-1">
              <span
                className="text-[11px] font-medium"
                style={{ color: 'var(--ds-text-secondary)' }}
              >
                {t('sidepanel.apiPage.mcp.form.transport')}
              </span>
              <select
                value={mcpTransport}
                onChange={(e) => setMcpTransport(e.target.value as 'stdio' | 'http')}
                className="w-full px-2.5 py-2 text-xs rounded-lg border bg-transparent"
                style={{ borderColor: 'var(--ds-border)', color: 'var(--ds-text)' }}
              >
                <option value="http">{t('sidepanel.apiPage.mcp.form.transportHttp')}</option>
                <option value="stdio">{t('sidepanel.apiPage.mcp.form.transportStdio')}</option>
              </select>
            </label>
          </div>

          {mcpTransport === 'stdio' ? (
            <div className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <TextField
                  label={t('sidepanel.apiPage.mcp.form.command')}
                  value={mcpCommand}
                  placeholder="npx"
                  onChange={setMcpCommand}
                />
                <TextField
                  label={t('sidepanel.apiPage.mcp.form.args')}
                  value={mcpArgs}
                  placeholder="-y @modelcontextprotocol/server-github"
                  onChange={setMcpArgs}
                />
              </div>
              <TextField
                label={t('sidepanel.apiPage.mcp.form.env')}
                value={mcpEnvText}
                placeholder="GITHUB_PERSONAL_ACCESS_TOKEN=ghp_..."
                onChange={setMcpEnvText}
              />
            </div>
          ) : (
            <div className="space-y-2">
              <TextField
                label={t('sidepanel.apiPage.mcp.form.httpUrl')}
                type="url"
                value={mcpUrl}
                placeholder="https://api.githubcopilot.com/mcp/"
                onChange={setMcpUrl}
              />
              <TextField
                label={t('sidepanel.apiPage.mcp.form.authHeader')}
                type="password"
                value={mcpAuthHeader}
                placeholder={t('sidepanel.apiPage.mcp.form.authHeaderPlaceholder')}
                onChange={setMcpAuthHeader}
              />
            </div>
          )}

          <ToggleRow
            title={t('sidepanel.apiPage.mcp.form.readOnlyTitle')}
            description={t('sidepanel.apiPage.mcp.form.readOnlyDescription')}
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
            {t('sidepanel.apiPage.mcp.actions.addServer')}
          </button>

          {mcpFeedback && <StatusMessage tone={mcpFeedback.tone}>{mcpFeedback.text}</StatusMessage>}
        </div>
      </SettingsSection>
    </div>
  );
}
