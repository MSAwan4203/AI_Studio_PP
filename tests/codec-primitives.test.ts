import { describe, expect, it } from 'vitest';
import {
  arrayValue,
  assertUniqueIds,
  booleanValue,
  createCodecPrimitives,
  defaultCodecPrimitiveMessage,
  finiteNumber,
  nonEmptyString,
  optionalString,
  plainRecordValue,
  recordValue,
  requiredString,
  stringArray,
  stringRecord,
  stringValue,
} from '../core/persistence/codec-primitives';

class CustomCodecError extends Error {
  constructor(
    readonly path: string,
    readonly detail: string,
  ) {
    super(`${path}: ${detail}`);
    this.name = 'CustomCodecError';
  }
}

describe('core/persistence/codec-primitives', () => {
  describe('default standard validators', () => {
    it('validates objects with recordValue and plainRecordValue', () => {
      const obj = { a: 1 };
      const nullProto = Object.assign(Object.create(null) as Record<string, unknown>, { a: 1 });
      const date = new Date();

      expect(recordValue(obj, 'root')).toBe(obj);
      expect(recordValue(nullProto, 'root')).toBe(nullProto);
      expect(recordValue(date, 'root')).toBe(date);
      expect(() => recordValue(null, 'root')).toThrow('root must be an object');
      expect(() => recordValue([], 'root')).toThrow('root must be an object');
      expect(() => recordValue('str', 'root')).toThrow('root must be an object');

      expect(plainRecordValue(obj, 'payload')).toBe(obj);
      expect(plainRecordValue(nullProto, 'payload')).toBe(nullProto);
      expect(() => plainRecordValue(date, 'payload')).toThrow('payload must be a plain object');
      expect(() => plainRecordValue(null, 'payload')).toThrow('payload must be a plain object');
      expect(() => plainRecordValue([], 'payload')).toThrow('payload must be a plain object');
    });

    it('validates arrays with arrayValue', () => {
      const arr = [1, 2];
      expect(arrayValue(arr, 'items')).toBe(arr);
      expect(() => arrayValue({}, 'items')).toThrow('items must be an array');
      expect(() => arrayValue(null, 'items')).toThrow('items must be an array');
    });

    it('validates strings with requiredString, nonEmptyString, stringValue, and optionalString', () => {
      expect(requiredString(' hello ', 'name')).toBe(' hello ');
      expect(nonEmptyString(' hello ', 'name')).toBe(' hello ');
      expect(() => requiredString('', 'name')).toThrow('name must be a non-empty string');
      expect(() => requiredString('   ', 'name')).toThrow('name must be a non-empty string');
      expect(() => nonEmptyString(42, 'name')).toThrow('name must be a non-empty string');

      expect(stringValue('', 'desc')).toBe('');
      expect(stringValue('ok', 'desc')).toBe('ok');
      expect(() => stringValue(undefined, 'desc')).toThrow('desc must be a string');

      expect(optionalString(undefined, 'note')).toBe('');
      expect(optionalString('text', 'note')).toBe('text');
      expect(() => optionalString(null, 'note')).toThrow('note must be a string');
      expect(() => optionalString(123, 'note')).toThrow('note must be a string');
    });

    it('validates booleans and finite numbers', () => {
      expect(booleanValue(true, 'enabled')).toBe(true);
      expect(booleanValue(false, 'enabled')).toBe(false);
      expect(() => booleanValue(1, 'enabled')).toThrow('enabled must be a boolean');

      expect(finiteNumber(0, 'count')).toBe(0);
      expect(finiteNumber(-3.5, 'count')).toBe(-3.5);
      expect(() => finiteNumber(Number.NaN, 'count')).toThrow('count must be a finite number');
      expect(() => finiteNumber(Number.POSITIVE_INFINITY, 'count')).toThrow(
        'count must be a finite number',
      );
      expect(() => finiteNumber('1', 'count')).toThrow('count must be a finite number');
    });

    it('validates stringArray and stringRecord', () => {
      expect(stringArray(['a', 'b'], 'tags')).toEqual(['a', 'b']);
      expect(() => stringArray('not-array', 'tags')).toThrow('tags must be an array');
      expect(() => stringArray(['a', 2], 'tags')).toThrow('tags[1] must be a string');

      const record = { a: '1', b: '' };
      const validated = stringRecord(record, 'env');
      expect(validated).toEqual({ a: '1', b: '' });
      expect(validated).not.toBe(record);
      expect(() => stringRecord(null, 'env')).toThrow('env must be an object');
      expect(() => stringRecord({ a: 1 }, 'env')).toThrow('env.a must be a string');
    });

    it('validates unique IDs with assertUniqueIds', () => {
      expect(() => assertUniqueIds(['a', 'b', 'c'], 'projects', 'project')).not.toThrow();
      expect(() => assertUniqueIds(['a', 'b', 'a'], 'projects', 'project')).toThrow(
        'projects contains duplicate project: a',
      );
      expect(() => assertUniqueIds(['x', 'x'], 'items')).toThrow('items contains duplicate id: x');
    });
  });

  describe('createCodecPrimitives custom adapters', () => {
    it('routes failures through a custom error class and custom message formatter', () => {
      const fail = (path: string, message: string): never => {
        throw new CustomCodecError(path, message);
      };
      const primitives = createCodecPrimitives(fail, {
        separateNonObjectError: true,
        checkStringBeforeNonEmpty: true,
        formatMessage(kind, _path, context) {
          switch (kind) {
            case 'object':
              return 'Expected an object.';
            case 'plainObject':
              return 'Expected a plain object.';
            case 'array':
              return 'Expected an array.';
            case 'string':
              return 'Expected a string.';
            case 'nonEmptyString':
              return 'Expected a non-empty string.';
            case 'boolean':
              return 'Expected a boolean.';
            case 'finiteNumber':
              return 'Expected a finite number.';
            case 'stringArray':
              return 'Expected a string array.';
            case 'duplicateId':
              return `Duplicate ${context?.label ?? 'id'}: ${context?.id ?? ''}.`;
          }
        },
      });

      expect(() => primitives.plainRecordValue(null, 'store')).toThrow(CustomCodecError);
      expect(() => primitives.plainRecordValue(null, 'store')).toThrow(
        'store: Expected an object.',
      );
      expect(() => primitives.plainRecordValue(new Date(), 'store')).toThrow(
        'store: Expected a plain object.',
      );
      expect(() => primitives.nonEmptyString(123, 'store.id')).toThrow(
        'store.id: Expected a string.',
      );
      expect(() => primitives.nonEmptyString('   ', 'store.id')).toThrow(
        'store.id: Expected a non-empty string.',
      );
      expect(() =>
        primitives.assertUniqueIds(['1', '1'], 'store.items', 'usage record id'),
      ).toThrow('store.items: Duplicate usage record id: 1.');
    });

    it('supports trailing periods and trimmed nonEmptyString returns', () => {
      const primitives = createCodecPrimitives(undefined, {
        trimReturnValue: true,
        formatMessage: (kind, path, context) =>
          `${defaultCodecPrimitiveMessage(kind, path, context)}.`,
      });

      expect(primitives.nonEmptyString('  hello  ', 'payload.label')).toBe('hello');
      expect(() => primitives.nonEmptyString('   ', 'payload.label')).toThrow(
        'payload.label must be a non-empty string.',
      );
      expect(() => primitives.plainRecordValue(new Map(), 'payload')).toThrow(
        'payload must be a plain object.',
      );
    });

    it('supports non-trimming requiredString check (trimCheck: false)', () => {
      const { requiredString: nonTrimmingRequiredString } = createCodecPrimitives(undefined, {
        trimCheck: false,
      });

      expect(nonTrimmingRequiredString('   ', 'trustedDirectory.rootName')).toBe('   ');
      expect(() => nonTrimmingRequiredString('', 'trustedDirectory.rootName')).toThrow(
        'trustedDirectory.rootName must be a non-empty string',
      );
    });

    it('supports wholeStringArrayError and plain/non-empty stringRecord options', () => {
      const { stringArray: wholeStringArray } = createCodecPrimitives(undefined, {
        wholeStringArrayError: true,
      });
      expect(wholeStringArray(['a', 'b'], 'memory.tags')).toEqual(['a', 'b']);
      expect(() => wholeStringArray('nope', 'memory.tags')).toThrow(
        'memory.tags must be a string array',
      );
      expect(() => wholeStringArray(['a', 1], 'memory.tags')).toThrow(
        'memory.tags must be a string array',
      );

      const { stringRecord: strictStringRecord } = createCodecPrimitives(undefined, {
        plainStringRecord: true,
        nonEmptyStringRecord: true,
      });
      expect(strictStringRecord({ key: 'val' }, 'headers')).toEqual({ key: 'val' });
      expect(() => strictStringRecord(new Date(), 'headers')).toThrow(
        'headers must be a plain object',
      );
      expect(() => strictStringRecord({ ' ': 'val' }, 'headers')).toThrow(
        'headers key must be a non-empty string',
      );
      expect(() => strictStringRecord({ key: ' ' }, 'headers')).toThrow(
        'headers.key must be a non-empty string',
      );
    });
  });
});
