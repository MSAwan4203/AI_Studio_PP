import type { ScenarioConfig } from '../types';
import type { VersionedValueCodec } from '../persistence/versioned-repository';
import {
  assertUniqueIds,
  booleanValue,
  recordValue,
  stringValue,
} from '../persistence/codec-primitives';

export const scenarioCodec: VersionedValueCodec<ScenarioConfig[]> = {
  decode: decodeScenarioState,
  encode(value) {
    return decodeScenarioState(value, 'scenarios');
  },
};

export function decodeScenarioState(value: unknown, path = 'scenarios'): ScenarioConfig[] {
  if (!Array.isArray(value)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && 'schemaVersion' in value) {
      throw new Error(`${path}.schemaVersion is not supported`);
    }
    throw new Error(`${path} must use the released array schema`);
  }

  const scenarios = value.map((item, index) => decodeScenario(item, `${path}[${index}]`));
  assertUniqueIds(
    scenarios.map((scenario) => scenario.id),
    path,
    'scenario',
  );
  return scenarios;
}

export function decodeScenario(value: unknown, path = 'scenario'): ScenarioConfig {
  const object = recordValue(value, path);
  return {
    ...object,
    id: stringValue(object.id, `${path}.id`),
    label: stringValue(object.label, `${path}.label`),
    template: stringValue(object.template, `${path}.template`),
    builtIn: booleanValue(object.builtIn, `${path}.builtIn`),
    enabled: booleanValue(object.enabled, `${path}.enabled`),
  } as ScenarioConfig;
}
