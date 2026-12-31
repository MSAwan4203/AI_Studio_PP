import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface LocalBackendConfig {
  host: '127.0.0.1';
  port: number;
  authToken: string;
  authTokenGenerated: boolean;
  shellRoot: string;
  geminiApiKeyConfigured: boolean;
  mcpServersFile: string | null;
  allowedExtensionIds: ReadonlySet<string>;
}

export const DEFAULT_LOCAL_BACKEND_PORT = 3456;

export function loadDotEnvFile(envFilePath: string): void {
  if (!fs.existsSync(envFilePath)) return;
  const raw = fs.readFileSync(envFilePath, 'utf8');
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (process.env[key] !== undefined && process.env[key] !== '') continue;
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

export function loadLocalBackendConfig(cwd: string = process.cwd()): LocalBackendConfig {
  loadDotEnvFile(path.resolve(cwd, '.env'));
  loadDotEnvFile(path.resolve(cwd, '.env.local'));

  const rawPort = Number.parseInt(process.env.AISTUDIO_BACKEND_PORT ?? '', 10);
  const port =
    Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535
      ? rawPort
      : DEFAULT_LOCAL_BACKEND_PORT;

  const configuredToken = (process.env.AISTUDIO_BACKEND_TOKEN ?? '').trim();
  const authTokenGenerated = configuredToken.length === 0;
  const authToken = authTokenGenerated ? crypto.randomBytes(24).toString('hex') : configuredToken;

  const shellRoot = path.resolve((process.env.AISTUDIO_SHELL_ROOT ?? '').trim() || cwd);

  const rawMcpFile = (process.env.AISTUDIO_MCP_SERVERS_FILE ?? '').trim();
  const defaultMcpDir = path.join(os.homedir(), '.aistudio-pp');
  const mcpServersFile = rawMcpFile
    ? path.resolve(cwd, rawMcpFile)
    : path.join(defaultMcpDir, '.aistudio-mcp-servers.json');

  const allowedExtensionIds = new Set(
    (process.env.AISTUDIO_ALLOWED_EXTENSION_IDS ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  );

  return {
    host: '127.0.0.1',
    port,
    authToken,
    authTokenGenerated,
    shellRoot,
    geminiApiKeyConfigured: Boolean((process.env.GEMINI_API_KEY ?? '').trim()),
    mcpServersFile,
    allowedExtensionIds,
  };
}
