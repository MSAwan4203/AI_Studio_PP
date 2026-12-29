import type { ScenarioConfig } from '../types';
import { decodeScenario } from './codec';
import {
  createCodecPrimitives,
  defaultCodecPrimitiveMessage,
} from '../persistence/codec-primitives';

const {
  plainRecordValue: recordValue,
  nonEmptyString,
} = createCodecPrimitives(undefined, {
  trimReturnValue: true,
  formatMessage: (kind, path, context) => `${defaultCodecPrimitiveMessage(kind, path, context)}.`,
});

export type ScenarioRuntimeRequest =
  | { operation: 'refresh' }
  | { operation: 'get' }
  | { operation: 'save'; scenario: ScenarioConfig }
  | { operation: 'add'; label: string; template: string }
  | { operation: 'delete'; id: string };

export function decodeScenarioRuntimeRequest(value: unknown): ScenarioRuntimeRequest {
  if (value === undefined) return { operation: 'refresh' };
  const payload = recordValue(value, 'SCENARIOS_UPDATED.payload');
  const operation = payload.operation;

  if (operation === 'refresh' || operation === 'get') {
    assertOnlyKeys(payload, ['operation']);
    return { operation };
  }
  if (operation === 'save') {
    assertOnlyKeys(payload, ['operation', 'scenario']);
    recordValue(payload.scenario, 'SCENARIOS_UPDATED.payload.scenario');
    return {
      operation,
      scenario: decodeScenario(payload.scenario, 'SCENARIOS_UPDATED.payload.scenario'),
    };
  }
  if (operation === 'add') {
    assertOnlyKeys(payload, ['operation', 'label', 'template']);
    return {
      operation,
      label: nonEmptyString(payload.label, 'SCENARIOS_UPDATED.payload.label'),
      template: nonEmptyString(payload.template, 'SCENARIOS_UPDATED.payload.template'),
    };
  }
  if (operation === 'delete') {
    assertOnlyKeys(payload, ['operation', 'id']);
    return {
      operation,
      id: nonEmptyString(payload.id, 'SCENARIOS_UPDATED.payload.id'),
    };
  }
  throw new Error('SCENARIOS_UPDATED.payload.operation is not supported.');
}

function assertOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): void {
  const allowed = new Set(keys);
  const unsupported = Object.keys(value).find((key) => !allowed.has(key));
  if (unsupported) {
    throw new Error(`SCENARIOS_UPDATED.payload contains an unsupported field: ${unsupported}`);
  }
}
