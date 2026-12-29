/**
 * Provider-agnostic key/value storage used by the sync pipeline.
 *
 * Each remote sync object is addressed by an opaque string key. Every backend
 * maps that key to its own physical location
 * (WebDAV path / Drive appDataFolder file id / OneDrive app-root item) and
 * owns auth concerns. The sync flow only sees get/put/test/ensureStore plus
 * optional conditional metadata operations for optimistic concurrency control.
 */
export interface StorageReadWithMetaResult {
  content: string;
  etag: string | null;
}

export interface StorageConditionalPutOptions {
  /**
   * Expected remote ETag for conditional writes:
   * - `string`: require remote object to match this exact ETag (`If-Match`).
   * - `null`: require remote object to not exist yet (`If-None-Match: *`).
   * - `undefined`: unconditional write.
   */
  expectedEtag?: string | null;
}

export interface StoragePutResult {
  etag: string | null;
}

export class StoragePreconditionFailedError extends Error {
  readonly code = 'storage_precondition_failed' as const;

  constructor(
    readonly key: string,
    readonly expectedEtag: string | null,
    message = `Remote object changed before write could commit: ${key}`,
  ) {
    super(message);
    this.name = 'StoragePreconditionFailedError';
  }
}

export interface StorageBackend {
  /** Verify credentials / connectivity. Throws on auth or network failure. */
  test(): Promise<void>;

  /**
   * Ensure the remote store exists (WebDAV: MKCOL the remote dir;
   * Drive/OneDrive: appDataFolder / app-root are implicit, so no-op).
   */
  ensureStore(): Promise<void>;

  /** Read a key. Returns null when absent (404), never throws on missing. */
  get(key: string): Promise<string | null>;

  /** Write a key, overwriting if present. */
  put(key: string, content: string): Promise<void>;

  /** Read a key together with its remote ETag / version token, or null when absent. */
  getWithMeta?(key: string): Promise<StorageReadWithMetaResult | null>;

  /**
   * Conditionally write a key, enforcing `expectedEtag` where supported.
   * Throws `StoragePreconditionFailedError` when the precondition fails (e.g. HTTP 412).
   */
  putConditional?(
    key: string,
    content: string,
    options?: StorageConditionalPutOptions,
  ): Promise<StoragePutResult>;
}
