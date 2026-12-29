export type CodecPrimitiveErrorHandler = (path: string, message: string) => never;

export type CodecPrimitiveKind =
  | 'object'
  | 'plainObject'
  | 'array'
  | 'nonEmptyString'
  | 'string'
  | 'boolean'
  | 'finiteNumber'
  | 'stringArray'
  | 'duplicateId';

export interface CodecPrimitiveMessageContext {
  id?: string;
  label?: string;
}

export type CodecPrimitiveMessageFormatter = (
  kind: CodecPrimitiveKind,
  path: string,
  context?: CodecPrimitiveMessageContext,
) => string;

export interface CreateCodecPrimitivesOptions {
  /**
   * Custom message formatter. Defaults to standard `${path} must be ...` wording.
   */
  formatMessage?: CodecPrimitiveMessageFormatter;
  /**
   * When true, `plainRecordValue` reports `'object'` for non-objects/null/arrays
   * and `'plainObject'` only for non-plain object prototypes. Defaults to false.
   */
  separateNonObjectError?: boolean;
  /**
   * When true, `nonEmptyString` and `requiredString` return `value.trim()`.
   * Defaults to false.
   */
  trimReturnValue?: boolean;
  /**
   * When false, `nonEmptyString` and `requiredString` check `value.length === 0`
   * without trimming. Defaults to true.
   */
  trimCheck?: boolean;
  /**
   * When true, `nonEmptyString` and `requiredString` validate `stringValue` first
   * (reporting `'string'` for non-strings) before checking emptiness.
   * Defaults to false.
   */
  checkStringBeforeNonEmpty?: boolean;
  /**
   * When true, `stringArray` validates the entire array and reports `'stringArray'`
   * at `path` instead of per-element `'string'` at `${path}[${index}]`.
   * Defaults to false.
   */
  wholeStringArrayError?: boolean;
  /**
   * When true, `stringRecord` uses `plainRecordValue` instead of `recordValue`.
   * Defaults to false.
   */
  plainStringRecord?: boolean;
  /**
   * When true, `stringRecord` validates both keys (`${path} key`) and values
   * (`${path}.${key}`) as non-empty strings. Defaults to false.
   */
  nonEmptyStringRecord?: boolean;
}

export interface CodecPrimitives {
  recordValue: (value: unknown, path: string) => Record<string, unknown>;
  plainRecordValue: (value: unknown, path: string) => Record<string, unknown>;
  arrayValue: (value: unknown, path: string) => unknown[];
  requiredString: (value: unknown, path: string) => string;
  nonEmptyString: (value: unknown, path: string) => string;
  stringValue: (value: unknown, path: string) => string;
  optionalString: (value: unknown, path: string) => string;
  booleanValue: (value: unknown, path: string) => boolean;
  finiteNumber: (value: unknown, path: string) => number;
  stringArray: (value: unknown, path: string) => string[];
  stringRecord: (value: unknown, path: string) => Record<string, string>;
  assertUniqueIds: (ids: readonly string[], path: string, label?: string) => void;
}

const defaultOnError: CodecPrimitiveErrorHandler = (_path, message) => {
  throw new Error(message);
};

export function defaultCodecPrimitiveMessage(
  kind: CodecPrimitiveKind,
  path: string,
  context?: CodecPrimitiveMessageContext,
): string {
  switch (kind) {
    case 'object':
      return `${path} must be an object`;
    case 'plainObject':
      return `${path} must be a plain object`;
    case 'array':
      return `${path} must be an array`;
    case 'nonEmptyString':
      return `${path} must be a non-empty string`;
    case 'string':
      return `${path} must be a string`;
    case 'boolean':
      return `${path} must be a boolean`;
    case 'finiteNumber':
      return `${path} must be a finite number`;
    case 'stringArray':
      return `${path} must be a string array`;
    case 'duplicateId':
      return `${path} contains duplicate ${context?.label ?? 'id'}: ${context?.id ?? ''}`;
  }
}

function isPlainObjectPrototype(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function createCodecPrimitives(
  onError: CodecPrimitiveErrorHandler = defaultOnError,
  options: CreateCodecPrimitivesOptions = {},
): CodecPrimitives {
  const formatMessage = options.formatMessage ?? defaultCodecPrimitiveMessage;
  const separateNonObjectError = options.separateNonObjectError ?? false;
  const trimReturnValue = options.trimReturnValue ?? false;
  const trimCheck = options.trimCheck ?? true;
  const checkStringBeforeNonEmpty = options.checkStringBeforeNonEmpty ?? false;
  const wholeStringArrayError = options.wholeStringArrayError ?? false;
  const plainStringRecord = options.plainStringRecord ?? false;
  const nonEmptyStringRecord = options.nonEmptyStringRecord ?? false;

  const fail = (
    kind: CodecPrimitiveKind,
    path: string,
    context?: CodecPrimitiveMessageContext,
  ): never => onError(path, formatMessage(kind, path, context));

  const recordValue = (value: unknown, path: string): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return fail('object', path);
    }
    return value as Record<string, unknown>;
  };

  const plainRecordValue = (value: unknown, path: string): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return fail(separateNonObjectError ? 'object' : 'plainObject', path);
    }
    if (!isPlainObjectPrototype(value)) {
      return fail('plainObject', path);
    }
    return value as Record<string, unknown>;
  };

  const arrayValue = (value: unknown, path: string): unknown[] => {
    if (!Array.isArray(value)) return fail('array', path);
    return value;
  };

  const stringValue = (value: unknown, path: string): string => {
    if (typeof value !== 'string') return fail('string', path);
    return value;
  };

  const nonEmptyString = (value: unknown, path: string): string => {
    if (checkStringBeforeNonEmpty) {
      const str = stringValue(value, path);
      const isEmpty = trimCheck ? str.trim().length === 0 : str.length === 0;
      if (isEmpty) return fail('nonEmptyString', path);
      return trimReturnValue ? str.trim() : str;
    }
    if (typeof value !== 'string') return fail('nonEmptyString', path);
    const isEmpty = trimCheck ? value.trim().length === 0 : value.length === 0;
    if (isEmpty) return fail('nonEmptyString', path);
    return trimReturnValue ? value.trim() : value;
  };

  const requiredString = nonEmptyString;

  const optionalString = (value: unknown, path: string): string => {
    if (value === undefined) return '';
    return stringValue(value, path);
  };

  const booleanValue = (value: unknown, path: string): boolean => {
    if (typeof value !== 'boolean') return fail('boolean', path);
    return value;
  };

  const finiteNumber = (value: unknown, path: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return fail('finiteNumber', path);
    }
    return value;
  };

  const stringArray = (value: unknown, path: string): string[] => {
    if (wholeStringArrayError) {
      if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
        return fail('stringArray', path);
      }
      return [...value];
    }
    return arrayValue(value, path).map((item, index) => stringValue(item, `${path}[${index}]`));
  };

  const stringRecord = (value: unknown, path: string): Record<string, string> => {
    const object = plainStringRecord ? plainRecordValue(value, path) : recordValue(value, path);
    if (nonEmptyStringRecord) {
      for (const [key, item] of Object.entries(object)) {
        nonEmptyString(key, `${path} key`);
        nonEmptyString(item, `${path}.${key}`);
      }
    } else {
      for (const [key, item] of Object.entries(object)) {
        stringValue(item, `${path}.${key}`);
      }
    }
    return { ...object } as Record<string, string>;
  };

  const assertUniqueIds = (ids: readonly string[], path: string, label = 'id'): void => {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) fail('duplicateId', path, { id, label });
      seen.add(id);
    }
  };

  return {
    recordValue,
    plainRecordValue,
    arrayValue,
    requiredString,
    nonEmptyString,
    stringValue,
    optionalString,
    booleanValue,
    finiteNumber,
    stringArray,
    stringRecord,
    assertUniqueIds,
  };
}

const defaultPrimitives = createCodecPrimitives();

export const {
  recordValue,
  plainRecordValue,
  arrayValue,
  requiredString,
  nonEmptyString,
  stringValue,
  optionalString,
  booleanValue,
  finiteNumber,
  stringArray,
  stringRecord,
  assertUniqueIds,
} = defaultPrimitives;
