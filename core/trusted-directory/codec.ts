import {
  TRUSTED_DIRECTORY_SCHEMA_VERSION,
  type TrustedDirectoryMeta,
} from './types';
import type { VersionedValueCodec } from '../persistence/versioned-repository';
import {
  booleanValue,
  createCodecPrimitives,
  finiteNumber,
  recordValue,
} from '../persistence/codec-primitives';

const { requiredString } = createCodecPrimitives(undefined, { trimCheck: false });

/**
 * Strict, deterministic codec for the persisted trusted-directory summary.
 * Unknown future versions and corrupt values fail closed (never overwrite).
 */
export const trustedDirectoryCodec: VersionedValueCodec<TrustedDirectoryMeta | null> = {
  decode(value) {
    return value === null ? null : decodeTrustedDirectoryMeta(value);
  },
  encode(value) {
    return value === null ? null : decodeTrustedDirectoryMeta(value, 'trustedDirectory');
  },
};

export function decodeTrustedDirectoryMeta(
  value: unknown,
  path = 'trustedDirectory',
): TrustedDirectoryMeta {
  const object = recordValue(value, path);
  if (object.schemaVersion !== TRUSTED_DIRECTORY_SCHEMA_VERSION) {
    throw new Error(`${path}.schemaVersion is not supported`);
  }
  return {
    schemaVersion: TRUSTED_DIRECTORY_SCHEMA_VERSION,
    rootName: requiredString(object.rootName, `${path}.rootName`),
    pickedAt: finiteNumber(object.pickedAt, `${path}.pickedAt`),
    fileCount: finiteNumber(object.fileCount, `${path}.fileCount`),
    totalBytes: finiteNumber(object.totalBytes, `${path}.totalBytes`),
    skippedCount: finiteNumber(object.skippedCount, `${path}.skippedCount`),
    truncated: booleanValue(object.truncated, `${path}.truncated`),
  };
}
