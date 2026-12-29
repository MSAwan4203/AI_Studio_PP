export const ERASURE_CATEGORIES = [
  'memories',
  'artifacts',
  'tool_history',
  'library',
  'credentials_sync',
  'local_backend',
] as const;

export type ErasureCategory = typeof ERASURE_CATEGORIES[number];

export type LocalErasureMode = 'categories' | 'factory_reset';

export interface LocalErasureRequest {
  mode: LocalErasureMode;
  categories?: ErasureCategory[];
  includeLocalBackend?: boolean;
  confirmed: true;
}

export interface LocalBackendWipeOutcome {
  attempted: boolean;
  status: 'wiped' | 'skipped' | 'not_configured' | 'unreachable' | 'unauthorized' | 'error';
  stoppedServerCount?: number;
  mcpServersFile?: string | null;
  mcpConfigExisted?: boolean;
  mcpConfigDeleted?: boolean;
  error?: string;
}

export interface LocalErasureReport {
  ok: true;
  mode: LocalErasureMode;
  clearedCategories: ErasureCategory[];
  deletedDatabases: string[];
  clearedStorageAreas: ('local' | 'session')[];
  localBackend: LocalBackendWipeOutcome;
  manualCleanupPaths: string[];
  syncPaused: boolean;
  autoSyncAlarmCleared: boolean;
  errors: string[];
  completedAt: number;
}

const VALID_CATEGORIES = new Set<string>(ERASURE_CATEGORIES);

export function decodeLocalErasureRequest(value: unknown): LocalErasureRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('ERASE_ALL_LOCAL_DATA payload must be an object.');
  }
  const obj = value as Record<string, unknown>;
  if (obj.confirmed !== true) {
    throw new Error('ERASE_ALL_LOCAL_DATA requires explicit confirmation (confirmed: true).');
  }
  const mode = obj.mode;
  if (mode !== 'categories' && mode !== 'factory_reset') {
    throw new Error('ERASE_ALL_LOCAL_DATA mode must be "categories" or "factory_reset".');
  }

  const includeLocalBackend = typeof obj.includeLocalBackend === 'boolean'
    ? obj.includeLocalBackend
    : undefined;

  if (mode === 'categories') {
    if (!Array.isArray(obj.categories) || obj.categories.length === 0) {
      throw new Error('ERASE_ALL_LOCAL_DATA in "categories" mode requires at least one category.');
    }
    const deduped: ErasureCategory[] = [];
    const seen = new Set<string>();
    for (const item of obj.categories) {
      if (typeof item !== 'string' || !VALID_CATEGORIES.has(item)) {
        throw new Error(`Unsupported erasure category: ${String(item)}`);
      }
      if (!seen.has(item)) {
        seen.add(item);
        deduped.push(item as ErasureCategory);
      }
    }
    return {
      mode,
      categories: deduped,
      ...(includeLocalBackend !== undefined ? { includeLocalBackend } : {}),
      confirmed: true,
    };
  }

  return {
    mode: 'factory_reset',
    includeLocalBackend: includeLocalBackend ?? false,
    confirmed: true,
  };
}
