import type { Memory, MemoryType, NewMemory } from '../types';
import {
  booleanValue,
  createCodecPrimitives,
  finiteNumber,
  nonEmptyString,
  recordValue as objectValue,
  stringValue,
} from '../persistence/codec-primitives';

const { stringArray } = createCodecPrimitives(undefined, { wholeStringArrayError: true });

const MEMORY_TYPES: readonly MemoryType[] = ['user', 'feedback', 'topic', 'reference'];

export function decodePersistedMemoryRecord(
  value: unknown,
  path = 'memory',
): Memory {
  const object = objectValue(value, path);
  const id = positiveSafeInteger(object.id, `${path}.id`);
  return {
    ...decodeStoredMemory(object, path),
    id,
  };
}

export function decodeStoredMemory(
  value: unknown,
  path = 'memory',
): Omit<Memory, 'id'> {
  const object = objectValue(value, path);
  const scope = memoryScope(object.scope, `${path}.scope`);
  const { id: _id, projectId: _projectId, archivedAt: _archivedAt, ...additiveFields } = object;
  return {
    ...additiveFields,
    syncId: nonEmptyString(object.syncId, `${path}.syncId`),
    scope,
    ...(scope === 'project'
      ? { projectId: nonEmptyString(object.projectId, `${path}.projectId`) }
      : {}),
    type: enumValue(object.type, MEMORY_TYPES, `${path}.type`),
    name: nonEmptyString(object.name, `${path}.name`),
    content: nonEmptyString(object.content, `${path}.content`),
    description: stringValue(object.description, `${path}.description`),
    tags: stringArray(object.tags, `${path}.tags`),
    pinned: booleanValue(object.pinned, `${path}.pinned`),
    createdAt: finiteNumber(object.createdAt, `${path}.createdAt`),
    updatedAt: finiteNumber(object.updatedAt, `${path}.updatedAt`),
    accessCount: finiteNumber(object.accessCount, `${path}.accessCount`),
    lastAccessedAt: finiteNumber(object.lastAccessedAt, `${path}.lastAccessedAt`),
    ...(object.archivedAt !== undefined
      ? { archivedAt: finiteNumber(object.archivedAt, `${path}.archivedAt`) }
      : {}),
  } as Omit<Memory, 'id'>;
}

export function decodeSyncMemory(
  value: unknown,
  path = 'memory',
): Omit<Memory, 'id'> {
  const object = objectValue(value, path);
  const { id: _id, ...memory } = object;
  return decodeStoredMemory({
    ...memory,
    scope: memory.scope ?? 'global',
  }, path);
}

export function decodeImportedMemory(
  value: unknown,
  path = 'memory',
): NewMemory {
  const object = objectValue(value, path);
  const scope = object.scope === undefined
    ? 'global'
    : memoryScope(object.scope, `${path}.scope`);
  return {
    syncId: object.syncId === undefined
      ? undefined
      : nonEmptyString(object.syncId, `${path}.syncId`),
    scope,
    projectId: scope === 'project'
      ? nonEmptyString(object.projectId, `${path}.projectId`)
      : undefined,
    type: enumValue(object.type, MEMORY_TYPES, `${path}.type`),
    name: nonEmptyString(object.name, `${path}.name`),
    content: nonEmptyString(object.content, `${path}.content`),
    description: stringValue(object.description, `${path}.description`),
    tags: stringArray(object.tags, `${path}.tags`),
    pinned: booleanValue(object.pinned, `${path}.pinned`),
  };
}

function memoryScope(value: unknown, path: string): Memory['scope'] {
  if (value === 'global' || value === 'project') return value;
  throw new Error(`${path} must be global or project`);
}

function positiveSafeInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    throw new Error(`${path} must be a positive safe integer`);
  }
  return value as number;
}

function enumValue<T extends string>(value: unknown, allowed: readonly T[], path: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new Error(`${path} must be one of: ${allowed.join(', ')}`);
  }
  return value as T;
}
