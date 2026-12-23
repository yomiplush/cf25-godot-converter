/**
 * Runtime validation of an IR document before any conversion happens.
 *
 * The IR arrives as JSON from a file or from a future reader, so it is treated
 * exactly like untrusted input: unknown fields are ignored, every number is
 * checked for finiteness and range, and every reference must resolve. Nothing is
 * repaired silently.
 */

import { issue, type Issue } from '../core/diagnostics.ts';
import { limitValue } from '../core/limits.ts';
import {
  IR_SCHEMA_VERSION,
  type ActiveAnimationDirectionIR,
  type ActiveAnimationIR,
  type BehaviourIR,
  type EventCreateIR,
  type EventExpressionIR,
  type EventIR,
  type EventItemIR,
  type EventParameterIR,
  type EventPositionIR,
  type EventQualifierIR,
  type GlobalEventQualifierIR,
  type GlobalEventObjectIR,
  type GlobalEventsIR,
  type MenuAcceleratorIR,
  type MenuBarIR,
  type MenuItemIR,
  type PlayerControlIR,
  type ProjectIR,
  type TextAnswerIR,
  type TransitionIR,
  type Vec2,
} from './types.ts';

export interface IrValidation {
  readonly ok: boolean;
  readonly ir: ProjectIR | null;
  readonly issues: readonly Issue[];
}

class Collector {
  readonly issues: Issue[] = [];

  fail(code: Parameters<typeof issue>[0], params?: Record<string, string | number>, sourceId?: string): void {
    const entry = issue(code, params, sourceId === undefined ? undefined : { sourceId });
    this.issues.push(entry);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readInt(value: unknown, collector: Collector, path: string, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    collector.fail('E_IR_INVALID', { path, expected: `integer ${min}..${max}` }, `ir:${path}`);
    return null;
  }
  return value;
}

function readNumber(value: unknown, collector: Collector, path: string): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    collector.fail('E_IR_INVALID', { path, expected: 'finite number' }, `ir:${path}`);
    return null;
  }
  return value;
}

function readString(
  value: unknown,
  collector: Collector,
  path: string,
  maxBytes: number,
): string | null {
  if (typeof value !== 'string' || value.length === 0) {
    collector.fail('E_IR_INVALID', { path, expected: 'non-empty string' }, `ir:${path}`);
    return null;
  }
  if (new TextEncoder().encode(value).length > maxBytes) {
    collector.fail('E_LIMIT_EXCEEDED', { path, limit: 'maxPathBytes' }, `ir:${path}`);
    return null;
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    collector.fail('E_IR_INVALID', { path, expected: 'no control characters' }, `ir:${path}`);
    return null;
  }
  return value;
}

/**
 * Animation and behavior names are user-controlled strings that may be empty
 * or duplicated (Fusion allows both), so they use a relaxed version of
 * readString.
 */
function readRelaxedName(
  value: unknown,
  collector: Collector,
  path: string,
): string | null {
  if (typeof value !== 'string') {
    collector.fail('E_IR_INVALID', { path, expected: 'string' }, `ir:${path}`);
    return null;
  }
  if (new TextEncoder().encode(value).length > limitValue('maxPathBytes')) {
    collector.fail('E_LIMIT_EXCEEDED', { path, limit: 'maxPathBytes' }, `ir:${path}`);
    return null;
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    collector.fail('E_IR_INVALID', { path, expected: 'no control characters' }, `ir:${path}`);
    return null;
  }
  return value;
}

function readVec2(value: unknown, collector: Collector, path: string): Vec2 | null {
  if (!Array.isArray(value) || value.length !== 2) {
    collector.fail('E_IR_INVALID', { path, expected: '[x, y]' }, `ir:${path}`);
    return null;
  }
  const x = readNumber(value[0], collector, `${path}[0]`);
  const y = readNumber(value[1], collector, `${path}[1]`);
  if (x === null || y === null) return null;
  if (Math.abs(x) > 100000 || Math.abs(y) > 100000) {
    collector.fail('E_IR_INVALID', { path, expected: 'coordinate within +-100000' }, `ir:${path}`);
    return null;
  }
  return [x, y];
}

function readRgb(value: unknown, collector: Collector, path: string): [number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 3) {
    collector.fail('E_IR_INVALID', { path, expected: '[r, g, b]' }, `ir:${path}`);
    return null;
  }
  const channels: number[] = [];
  for (let index = 0; index < 3; index += 1) {
    const channel = readInt(value[index], collector, `${path}[${index}]`, 0, 255);
    if (channel === null) return null;
    channels.push(channel);
  }
  return [channels[0] ?? 0, channels[1] ?? 0, channels[2] ?? 0];
}

function readTransitionIR(
  value: unknown,
  collector: Collector,
  path: string,
): TransitionIR | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    collector.fail('E_IR_INVALID', { path, expected: 'object' }, `ir:${path}`);
    return undefined;
  }
  const readOptionalText = (field: string, maxBytes: number): string | undefined => {
    const raw = value[field];
    if (raw === undefined) return undefined;
    if (typeof raw !== 'string') {
      collector.fail('E_IR_INVALID', { path: `${path}.${field}`, expected: 'string' }, `ir:${path}`);
      return undefined;
    }
    if (new TextEncoder().encode(raw).length > maxBytes) {
      collector.fail('E_LIMIT_EXCEEDED', { path: `${path}.${field}`, limit: 'maxPathBytes' }, `ir:${path}`);
      return undefined;
    }
    return raw;
  };
  const dllName = readOptionalText('dllName', 1024);
  const moduleName = readOptionalText('moduleName', 1024);
  const moduleId = readOptionalText('moduleId', 8);
  const durationMs = readInt(value['durationMs'], collector, `${path}.durationMs`, 0, 7_200_000);
  const flags = readInt(value['flags'], collector, `${path}.flags`, 0, 0xffff_ffff);
  const dataSize = readInt(value['dataSize'] ?? 0, collector, `${path}.dataSize`, 0, 0x7fff_ffff);
  const rawColor = value['color'];
  let color: readonly [number, number, number, number] | undefined;
  if (!Array.isArray(rawColor) || rawColor.length !== 4) {
    collector.fail('E_IR_INVALID', { path: `${path}.color`, expected: '[r, g, b, a]' }, `ir:${path}`);
  } else {
    const channels: number[] = [];
    for (let index = 0; index < 4; index += 1) {
      const channel = readInt(rawColor[index], collector, `${path}.color[${index}]`, 0, 255);
      if (channel === null) break;
      channels.push(channel);
    }
    if (channels.length === 4) color = [channels[0]!, channels[1]!, channels[2]!, channels[3]!];
  }
  if (
    dllName === undefined ||
    moduleName === undefined ||
    moduleId === undefined ||
    durationMs === null ||
    flags === null ||
    dataSize === null ||
    color === undefined
  ) {
    return undefined;
  }
  return { dllName, moduleName, moduleId, durationMs, flags, color, dataSize };
}

function readArray(value: unknown, collector: Collector, path: string): unknown[] | null {
  if (!Array.isArray(value)) {
    collector.fail('E_IR_INVALID', { path, expected: 'array' }, `ir:${path}`);
    return null;
  }
  if (value.length > limitValue('maxCollectionCount')) {
    collector.fail('E_LIMIT_EXCEEDED', { path, limit: 'maxCollectionCount', value: value.length }, `ir:${path}`);
    return null;
  }
  return value;
}

function checkUnique(ids: readonly string[], collector: Collector, path: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      collector.fail('E_DUPLICATE_ID', { id }, `ir:${path}`);
    }
    seen.add(id);
  }
}

function readOptionalInt(
  value: unknown,
  collector: Collector,
  path: string,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined) return undefined;
  const result = readInt(value, collector, path, min, max);
  return result === null ? undefined : result;
}

function readOptionalStringArray(
  value: unknown,
  collector: Collector,
  path: string,
): string[] | undefined {
  if (value === undefined) return undefined;
  const raw = readArray(value, collector, path);
  if (raw === null) return undefined;
  const result: string[] = [];
  for (const [index, item] of raw.entries()) {
    const parsed = readString(item, collector, `${path}[${index}]`, 128);
    if (parsed === null) return undefined;
    result.push(parsed);
  }
  return result;
}

function readDefinitionExtras(
  entry: Record<string, unknown>,
  collector: Collector,
  path: string,
): {
  obstacle?: 'solid' | 'platform';
  collision?: 'box' | 'fine';
  extensionName?: string;
  extensionFile?: string;
} {
  const extras: {
    obstacle?: 'solid' | 'platform';
    collision?: 'box' | 'fine';
    extensionName?: string;
    extensionFile?: string;
  } = {};
  if (entry['obstacle'] !== undefined) {
    if (entry['obstacle'] !== 'solid' && entry['obstacle'] !== 'platform') {
      collector.fail('E_IR_INVALID', { path: `${path}.obstacle`, expected: 'solid or platform' }, `ir:${path}`);
    } else {
      extras.obstacle = entry['obstacle'];
    }
  }
  if (entry['collision'] !== undefined) {
    if (entry['collision'] !== 'box' && entry['collision'] !== 'fine') {
      collector.fail('E_IR_INVALID', { path: `${path}.collision`, expected: 'box or fine' }, `ir:${path}`);
    } else {
      extras.collision = entry['collision'];
    }
  }
  if (entry['extensionName'] !== undefined) {
    const value = readString(entry['extensionName'], collector, `${path}.extensionName`, 256);
    if (value !== null) extras.extensionName = value;
  }
  if (entry['extensionFile'] !== undefined) {
    const value = readString(entry['extensionFile'], collector, `${path}.extensionFile`, 256);
    if (value !== null) extras.extensionFile = value;
  }
  return extras;
}

function readEventString(
  value: unknown,
  collector: Collector,
  path: string,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    collector.fail('E_IR_INVALID', { path, expected: 'string' }, `ir:${path}`);
    return undefined;
  }
  if (new TextEncoder().encode(value).length > limitValue('maxStringBytes')) {
    collector.fail('E_LIMIT_EXCEEDED', { path, limit: 'maxStringBytes' }, `ir:${path}`);
    return undefined;
  }
  return value;
}

function readEventPosition(
  value: unknown,
  collector: Collector,
  path: string,
): EventPositionIR | null {
  if (!isRecord(value)) {
    collector.fail('E_IR_INVALID', { path, expected: 'object' }, `ir:${path}`);
    return null;
  }
  const objectInfoParent = readInt(value['objectInfoParent'], collector, `${path}.objectInfoParent`, 0, 65535);
  const flags = readInt(value['flags'], collector, `${path}.flags`, -32768, 32767);
  const x = readInt(value['x'], collector, `${path}.x`, -32768, 32767);
  const y = readInt(value['y'], collector, `${path}.y`, -32768, 32767);
  const slope = readInt(value['slope'], collector, `${path}.slope`, -32768, 32767);
  const angle = readInt(value['angle'], collector, `${path}.angle`, -32768, 32767);
  const direction = readInt(value['direction'], collector, `${path}.direction`, -2147483648, 2147483647);
  const typeParent = readInt(value['typeParent'], collector, `${path}.typeParent`, -32768, 32767);
  const objectInfoList = readInt(value['objectInfoList'], collector, `${path}.objectInfoList`, -32768, 32767);
  const layer = readInt(value['layer'], collector, `${path}.layer`, -32768, 32767);
  const parentDefinitionId =
    value['parentDefinitionId'] === undefined
      ? undefined
      : readString(value['parentDefinitionId'], collector, `${path}.parentDefinitionId`, 128) ?? undefined;
  const parentDefinitionIds = readOptionalStringArray(
    value['parentDefinitionIds'],
    collector,
    `${path}.parentDefinitionIds`,
  );
  const parentQualifierId = readOptionalInt(
    value['parentQualifierId'],
    collector,
    `${path}.parentQualifierId`,
    0,
    65535,
  );
  if (
    objectInfoParent === null ||
    flags === null ||
    x === null ||
    y === null ||
    slope === null ||
    angle === null ||
    direction === null ||
    typeParent === null ||
    objectInfoList === null ||
    layer === null
  ) {
    return null;
  }
  return {
    objectInfoParent,
    flags,
    x,
    y,
    slope,
    angle,
    direction,
    typeParent,
    objectInfoList,
    layer,
    ...(parentDefinitionId === undefined ? {} : { parentDefinitionId }),
    ...(parentDefinitionIds === undefined ? {} : { parentDefinitionIds }),
    ...(parentQualifierId === undefined ? {} : { parentQualifierId }),
  };
}

function readEventExpression(
  value: unknown,
  collector: Collector,
  path: string,
): EventExpressionIR | null {
  if (!isRecord(value)) {
    collector.fail('E_IR_INVALID', { path, expected: 'object' }, `ir:${path}`);
    return null;
  }
  const objectType = readInt(value['objectType'], collector, `${path}.objectType`, -32768, 32767);
  const id = readInt(value['id'], collector, `${path}.id`, -32768, 32767);
  if (objectType === null || id === null) return null;
  const dataSize = readOptionalInt(value['dataSize'], collector, `${path}.dataSize`, 0, 65535);
  const objectInfo = readOptionalInt(value['objectInfo'], collector, `${path}.objectInfo`, 0, 65535);
  const objectInfoList = readOptionalInt(value['objectInfoList'], collector, `${path}.objectInfoList`, -32768, 32767);
  const index = readOptionalInt(value['index'], collector, `${path}.index`, 0, 65535);
  const targetDefinitionId =
    value['targetDefinitionId'] === undefined
      ? undefined
      : readString(value['targetDefinitionId'], collector, `${path}.targetDefinitionId`, 128) ?? undefined;
  const targetDefinitionIds = readOptionalStringArray(
    value['targetDefinitionIds'],
    collector,
    `${path}.targetDefinitionIds`,
  );
  const targetQualifierId = readOptionalInt(
    value['targetQualifierId'],
    collector,
    `${path}.targetQualifierId`,
    0,
    65535,
  );
  let literal: number | string | undefined;
  const rawValue = value['value'];
  if (rawValue !== undefined) {
    if (typeof rawValue === 'string') {
      literal = readEventString(rawValue, collector, `${path}.value`);
    } else {
      const parsed = readNumber(rawValue, collector, `${path}.value`);
      literal = parsed === null ? undefined : parsed;
    }
  }
  return {
    objectType,
    id,
    ...(dataSize === undefined ? {} : { dataSize }),
    ...(objectInfo === undefined ? {} : { objectInfo }),
    ...(objectInfoList === undefined ? {} : { objectInfoList }),
    ...(index === undefined ? {} : { index }),
    ...(targetDefinitionId === undefined ? {} : { targetDefinitionId }),
    ...(targetDefinitionIds === undefined ? {} : { targetDefinitionIds }),
    ...(targetQualifierId === undefined ? {} : { targetQualifierId }),
    ...(literal === undefined ? {} : { value: literal }),
  };
}

function readEventParameter(
  value: unknown,
  collector: Collector,
  path: string,
): EventParameterIR | null {
  if (!isRecord(value)) {
    collector.fail('E_IR_INVALID', { path, expected: 'object' }, `ir:${path}`);
    return null;
  }
  const code = readInt(value['code'], collector, `${path}.code`, 0, 65535);
  const comparison = readOptionalInt(value['comparison'], collector, `${path}.comparison`, -32768, 32767);
  if (code === null) return null;
  let expressions: EventExpressionIR[] | undefined;
  if (value['expressions'] !== undefined) {
    const raw = readArray(value['expressions'], collector, `${path}.expressions`);
    if (raw !== null) {
      expressions = [];
      for (const [index, token] of raw.entries()) {
        const parsed = readEventExpression(token, collector, `${path}.expressions[${index}]`);
        if (parsed !== null) expressions.push(parsed);
      }
    }
  }
  const short = readOptionalInt(value['short'], collector, `${path}.short`, -32768, 32767);
  const int = readOptionalInt(value['int'], collector, `${path}.int`, -2147483648, 2147483647);
  const key = readOptionalInt(value['key'], collector, `${path}.key`, 0, 65535);
  const groupPointer = readOptionalInt(value['groupPointer'], collector, `${path}.groupPointer`, 0, 65535);
  let object: EventParameterIR['object'];
  if (value['object'] !== undefined) {
    const raw = value['object'];
    if (!isRecord(raw)) {
      collector.fail('E_IR_INVALID', { path: `${path}.object`, expected: 'object' }, `ir:${path}`);
    } else {
      const objectInfo = readInt(raw['objectInfo'], collector, `${path}.object.objectInfo`, 0, 65535);
      const objectInfoList = readInt(raw['objectInfoList'], collector, `${path}.object.objectInfoList`, -32768, 32767);
      const objectType = readInt(raw['objectType'], collector, `${path}.object.objectType`, -32768, 32767);
      const targetDefinitionId =
        raw['targetDefinitionId'] === undefined
          ? undefined
          : readString(raw['targetDefinitionId'], collector, `${path}.object.targetDefinitionId`, 128) ?? undefined;
      const targetDefinitionIds = readOptionalStringArray(
        raw['targetDefinitionIds'],
        collector,
        `${path}.object.targetDefinitionIds`,
      );
      const targetQualifierId = readOptionalInt(
        raw['targetQualifierId'],
        collector,
        `${path}.object.targetQualifierId`,
        0,
        65535,
      );
      if (objectInfo !== null && objectInfoList !== null && objectType !== null) {
        object = {
          objectInfo,
          objectInfoList,
          objectType,
          ...(targetDefinitionId === undefined ? {} : { targetDefinitionId }),
          ...(targetDefinitionIds === undefined ? {} : { targetDefinitionIds }),
          ...(targetQualifierId === undefined ? {} : { targetQualifierId }),
        };
      }
    }
  }
  let group: EventParameterIR['group'];
  if (value['group'] !== undefined) {
    const raw = value['group'];
    if (!isRecord(raw)) {
      collector.fail('E_IR_INVALID', { path: `${path}.group`, expected: 'object' }, `ir:${path}`);
    } else {
      const flags = readInt(raw['flags'], collector, `${path}.group.flags`, 0, 65535);
      const id = readInt(raw['id'], collector, `${path}.group.id`, 0, 65535);
      if (flags !== null && id !== null) group = { flags, id };
    }
  }
  let time: EventParameterIR['time'];
  if (value['time'] !== undefined) {
    const raw = value['time'];
    if (!isRecord(raw)) {
      collector.fail('E_IR_INVALID', { path: `${path}.time`, expected: 'object' }, `ir:${path}`);
    } else {
      const delay = readInt(raw['delay'], collector, `${path}.time.delay`, -2147483648, 2147483647);
      const loops = readInt(raw['loops'], collector, `${path}.time.loops`, -2147483648, 2147483647);
      const timeComparison = readOptionalInt(raw['comparison'], collector, `${path}.time.comparison`, -32768, 32767);
      if (delay !== null && loops !== null) {
        time = { delay, loops, ...(timeComparison === undefined ? {} : { comparison: timeComparison }) };
      }
    }
  }
  let every: EventParameterIR['every'];
  if (value['every'] !== undefined) {
    const raw = value['every'];
    if (!isRecord(raw)) {
      collector.fail('E_IR_INVALID', { path: `${path}.every`, expected: 'object' }, `ir:${path}`);
    } else {
      const delay = readInt(raw['delay'], collector, `${path}.every.delay`, -2147483648, 2147483647);
      const counter = readInt(raw['counter'], collector, `${path}.every.counter`, -2147483648, 2147483647);
      if (delay !== null && counter !== null) every = { delay, counter };
    }
  }
  let position: EventPositionIR | undefined;
  if (value['position'] !== undefined) {
    const parsed = readEventPosition(value['position'], collector, `${path}.position`);
    if (parsed !== null) position = parsed;
  }
  let create: EventCreateIR | undefined;
  if (value['create'] !== undefined) {
    const raw = value['create'];
    if (!isRecord(raw)) {
      collector.fail('E_IR_INVALID', { path: `${path}.create`, expected: 'object' }, `ir:${path}`);
    } else {
      const createPosition = readEventPosition(raw['position'], collector, `${path}.create.position`);
      const objectInstances = readInt(raw['objectInstances'], collector, `${path}.create.objectInstances`, 0, 65535);
      const objectInfo = readInt(raw['objectInfo'], collector, `${path}.create.objectInfo`, 0, 65535);
      const targetDefinitionId =
        raw['targetDefinitionId'] === undefined
          ? undefined
          : readString(raw['targetDefinitionId'], collector, `${path}.create.targetDefinitionId`, 128) ?? undefined;
      const targetDefinitionIds = readOptionalStringArray(
        raw['targetDefinitionIds'],
        collector,
        `${path}.create.targetDefinitionIds`,
      );
      const targetQualifierId = readOptionalInt(
        raw['targetQualifierId'],
        collector,
        `${path}.create.targetQualifierId`,
        0,
        65535,
      );
      const targetObjectType = readOptionalInt(raw['targetObjectType'], collector, `${path}.create.targetObjectType`, -32768, 32767);
      if (createPosition !== null && objectInstances !== null && objectInfo !== null) {
        create = {
          position: createPosition,
          objectInstances,
          objectInfo,
          ...(targetDefinitionId === undefined ? {} : { targetDefinitionId }),
          ...(targetDefinitionIds === undefined ? {} : { targetDefinitionIds }),
          ...(targetQualifierId === undefined ? {} : { targetQualifierId }),
          ...(targetObjectType === undefined ? {} : { targetObjectType }),
        };
      }
    }
  }
  const string = readEventString(value['string'], collector, `${path}.string`);
  let sample: EventParameterIR['sample'];
  if (value['sample'] !== undefined) {
    const raw = value['sample'];
    if (!isRecord(raw)) {
      collector.fail('E_IR_INVALID', { path: `${path}.sample`, expected: 'object' }, `ir:${path}`);
    } else {
      const handle = readInt(raw['handle'], collector, `${path}.sample.handle`, -32768, 32767);
      const flags = readInt(raw['flags'], collector, `${path}.sample.flags`, 0, 65535);
      const name = readEventString(raw['name'], collector, `${path}.sample.name`);
      if (handle !== null && flags !== null) {
        sample = {
          handle,
          flags,
          ...(name === undefined || name.length === 0 ? {} : { name }),
        };
      }
    }
  }
  return {
    code,
    ...(comparison === undefined ? {} : { comparison }),
    ...(expressions === undefined ? {} : { expressions }),
    ...(short === undefined ? {} : { short }),
    ...(int === undefined ? {} : { int }),
    ...(key === undefined ? {} : { key }),
    ...(object === undefined ? {} : { object }),
    ...(group === undefined ? {} : { group }),
    ...(groupPointer === undefined ? {} : { groupPointer }),
    ...(time === undefined ? {} : { time }),
    ...(every === undefined ? {} : { every }),
    ...(position === undefined ? {} : { position }),
    ...(create === undefined ? {} : { create }),
    ...(string === undefined ? {} : { string }),
    ...(sample === undefined ? {} : { sample }),
  };
}

function readEventItem(
  value: unknown,
  collector: Collector,
  path: string,
  definitionIds: readonly string[],
): EventItemIR | null {
  if (!isRecord(value)) {
    collector.fail('E_IR_INVALID', { path, expected: 'object' }, `ir:${path}`);
    return null;
  }
  const objectType = readInt(value['objectType'], collector, `${path}.objectType`, -32768, 32767);
  const id = readInt(value['id'], collector, `${path}.id`, -32768, 32767);
  const flags = readInt(value['flags'], collector, `${path}.flags`, 0, 65535);
  const parameterCount = readInt(value['parameterCount'], collector, `${path}.parameterCount`, 0, 255);
  if (objectType === null || id === null || flags === null || parameterCount === null) return null;
  const rawParameters = readArray(value['parameters'], collector, `${path}.parameters`) ?? [];
  const parameters: EventParameterIR[] = [];
  for (const [index, raw] of rawParameters.entries()) {
    const parsed = readEventParameter(raw, collector, `${path}.parameters[${index}]`);
    if (parsed !== null) parameters.push(parsed);
  }
  const objectInfo = readOptionalInt(value['objectInfo'], collector, `${path}.objectInfo`, 0, 65535);
  const objectInfoList = readOptionalInt(value['objectInfoList'], collector, `${path}.objectInfoList`, -32768, 32767);
  const definitionType = readOptionalInt(value['definitionType'], collector, `${path}.definitionType`, 0, 255);
  const identifier = readOptionalInt(value['identifier'], collector, `${path}.identifier`, 0, 65535);
  let targetDefinitionId: string | undefined;
  if (value['targetDefinitionId'] !== undefined) {
    targetDefinitionId = readString(value['targetDefinitionId'], collector, `${path}.targetDefinitionId`, 128) ?? undefined;
    if (targetDefinitionId !== undefined && !definitionIds.includes(targetDefinitionId)) {
      collector.fail(
        'E_UNRESOLVED_REFERENCE',
        { path: `${path}.targetDefinitionId`, target: targetDefinitionId },
        `ir:${path}`,
      );
    }
  }
  const targetDefinitionIds = readOptionalStringArray(
    value['targetDefinitionIds'],
    collector,
    `${path}.targetDefinitionIds`,
  );
  if (targetDefinitionIds !== undefined) {
    for (const [targetIndex, targetId] of targetDefinitionIds.entries()) {
      if (!definitionIds.includes(targetId)) {
        collector.fail(
          'E_UNRESOLVED_REFERENCE',
          { path: `${path}.targetDefinitionIds[${targetIndex}]`, target: targetId },
          `ir:${path}`,
        );
      }
    }
  }
  const targetQualifierId = readOptionalInt(
    value['targetQualifierId'],
    collector,
    `${path}.targetQualifierId`,
    0,
    65535,
  );
  if (value['parametersTruncated'] !== undefined && typeof value['parametersTruncated'] !== 'boolean') {
    collector.fail('E_IR_INVALID', { path: `${path}.parametersTruncated`, expected: 'boolean' }, `ir:${path}`);
  }
  return {
    objectType,
    id,
    flags,
    parameterCount,
    parameters,
    ...(objectInfo === undefined ? {} : { objectInfo }),
    ...(objectInfoList === undefined ? {} : { objectInfoList }),
    ...(definitionType === undefined ? {} : { definitionType }),
    ...(identifier === undefined ? {} : { identifier }),
    ...(targetDefinitionId === undefined ? {} : { targetDefinitionId }),
    ...(targetDefinitionIds === undefined ? {} : { targetDefinitionIds }),
    ...(targetQualifierId === undefined ? {} : { targetQualifierId }),
    ...(value['parametersTruncated'] === true ? { parametersTruncated: true } : {}),
  };
}

function readEvents(
  value: unknown,
  collector: Collector,
  path: string,
  definitionIds: readonly string[],
): EventIR[] | null {
  const raw = readArray(value, collector, path);
  if (raw === null) return null;
  const events: EventIR[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(entry)) {
      collector.fail('E_IR_INVALID', { path: itemPath, expected: 'object' }, `ir:${itemPath}`);
      continue;
    }
    const eventId = readString(entry['id'], collector, `${itemPath}.id`, 128);
    const eventIndex = readInt(entry['index'], collector, `${itemPath}.index`, 1, 65535);
    const flags = readInt(entry['flags'], collector, `${itemPath}.flags`, 0, 65535);
    const level = readOptionalInt(entry['level'], collector, `${itemPath}.level`, 0, 65535);
    const rawConditions = readArray(entry['conditions'], collector, `${itemPath}.conditions`) ?? [];
    const rawActions = readArray(entry['actions'], collector, `${itemPath}.actions`) ?? [];
    if (eventId === null || eventIndex === null || flags === null) continue;
    if (seen.has(eventId)) collector.fail('E_DUPLICATE_ID', { id: eventId }, `ir:${itemPath}`);
    seen.add(eventId);
    const conditions: EventItemIR[] = [];
    const actions: EventItemIR[] = [];
    for (const [conditionIndex, condition] of rawConditions.entries()) {
      const parsed = readEventItem(condition, collector, `${itemPath}.conditions[${conditionIndex}]`, definitionIds);
      if (parsed !== null) conditions.push(parsed);
    }
    for (const [actionIndex, action] of rawActions.entries()) {
      const parsed = readEventItem(action, collector, `${itemPath}.actions[${actionIndex}]`, definitionIds);
      if (parsed !== null) actions.push(parsed);
    }
    events.push({
      id: eventId,
      index: eventIndex,
      flags,
      ...(level === undefined ? {} : { level }),
      conditions,
      actions,
    });
  }
  return events;
}

function readEventObjectListIR(
  value: unknown,
  collector: Collector,
  path: string,
): GlobalEventObjectIR[] {
  if (value === undefined) return [];
  const rawObjects = readArray(value, collector, path) ?? [];
  const eventObjects: GlobalEventObjectIR[] = [];
  for (const [objectIndex, rawObject] of rawObjects.entries()) {
    const objectPath = `${path}[${objectIndex}]`;
    if (!isRecord(rawObject)) {
      collector.fail('E_IR_INVALID', { path: objectPath, expected: 'object' }, `ir:${objectPath}`);
      continue;
    }
    const handle = readInt(rawObject['handle'], collector, `${objectPath}.handle`, 0, 4294967295);
    const objectType = readInt(rawObject['objectType'], collector, `${objectPath}.objectType`, 0, 65535);
    const itemType = readInt(rawObject['itemType'], collector, `${objectPath}.itemType`, 0, 65535);
    const name = readString(rawObject['name'], collector, `${objectPath}.name`, limitValue('maxPathBytes'));
    const typeName = readString(rawObject['typeName'], collector, `${objectPath}.typeName`, limitValue('maxPathBytes'));
    const flags = readOptionalInt(rawObject['flags'], collector, `${objectPath}.flags`, 0, 65535);
    const frameHandle = readOptionalInt(rawObject['frameHandle'], collector, `${objectPath}.frameHandle`, 0, 4294967295);
    const instanceHandle = readOptionalInt(rawObject['instanceHandle'], collector, `${objectPath}.instanceHandle`, 0, 4294967295);
    const systemQualifier = readOptionalInt(rawObject['systemQualifier'], collector, `${objectPath}.systemQualifier`, 0, 65535);
    if (handle === null || objectType === null || itemType === null || name === null || typeName === null) continue;
    eventObjects.push({
      handle,
      objectType,
      itemType,
      name,
      typeName,
      ...(flags === undefined ? {} : { flags }),
      ...(frameHandle === undefined ? {} : { frameHandle }),
      ...(instanceHandle === undefined ? {} : { instanceHandle }),
      ...(systemQualifier === undefined ? {} : { systemQualifier }),
    });
  }
  return eventObjects;
}

function readEventQualifierListIR(
  value: unknown,
  collector: Collector,
  path: string,
  definitionIds: readonly string[],
): GlobalEventQualifierIR[] {
  if (value === undefined) return [];
  const rawQualifiers = readArray(value, collector, path) ?? [];
  const qualifiers: GlobalEventQualifierIR[] = [];
  for (const [qualifierIndex, rawQualifier] of rawQualifiers.entries()) {
    const qualifierPath = `${path}[${qualifierIndex}]`;
    if (!isRecord(rawQualifier)) {
      collector.fail('E_IR_INVALID', { path: qualifierPath, expected: 'object' }, `ir:${qualifierPath}`);
      continue;
    }
    const id = readInt(rawQualifier['id'], collector, `${qualifierPath}.id`, 0, 65535);
    const qualifier = readInt(rawQualifier['qualifier'], collector, `${qualifierPath}.qualifier`, 0, 65535);
    const itemType = readInt(rawQualifier['itemType'], collector, `${qualifierPath}.itemType`, -32768, 32767);
    const name = readString(rawQualifier['name'], collector, `${qualifierPath}.name`, 256);
    const members = readOptionalStringArray(rawQualifier['definitionIds'], collector, `${qualifierPath}.definitionIds`);
    const handle = readOptionalInt(rawQualifier['handle'], collector, `${qualifierPath}.handle`, 0, 4294967295);
    if (id === null || qualifier === null || itemType === null || name === null || members === undefined) continue;
    for (const [memberIndex, member] of members.entries()) {
      if (!definitionIds.includes(member)) {
        collector.fail(
          'E_UNRESOLVED_REFERENCE',
          { path: `${qualifierPath}.definitionIds[${memberIndex}]`, target: member },
          `ir:${qualifierPath}`,
        );
      }
    }
    qualifiers.push({
      id,
      qualifier,
      name,
      itemType,
      definitionIds: members,
      ...(handle === undefined ? {} : { handle }),
    });
  }
  return qualifiers;
}

function readActiveAnimations(
  value: unknown,
  collector: Collector,
  path: string,
  assetIds: ReadonlySet<string>,
): ActiveAnimationIR[] | null {
  const raw = readArray(value, collector, path);
  if (raw === null) return null;
  const animations: ActiveAnimationIR[] = [];
  for (const [animationIndex, entry] of raw.entries()) {
    const animationPath = `${path}[${animationIndex}]`;
    if (!isRecord(entry)) {
      collector.fail('E_IR_INVALID', { path: animationPath, expected: 'object' }, `ir:${animationPath}`);
      continue;
    }
    const name = readRelaxedName(entry['name'], collector, `${animationPath}.name`);
    const rawDirections = readArray(entry['directions'], collector, `${animationPath}.directions`) ?? [];
    const directions: ActiveAnimationDirectionIR[] = [];
    for (const [directionIndex, directionEntry] of rawDirections.entries()) {
      const directionPath = `${animationPath}.directions[${directionIndex}]`;
      if (!isRecord(directionEntry)) {
        collector.fail('E_IR_INVALID', { path: directionPath, expected: 'object' }, `ir:${directionPath}`);
        continue;
      }
      const direction = readInt(
        directionEntry['direction'],
        collector,
        `${directionPath}.direction`,
        0,
        31,
      );
      const minSpeed = readInt(
        directionEntry['minSpeed'],
        collector,
        `${directionPath}.minSpeed`,
        0,
        100,
      );
      const maxSpeed = readInt(
        directionEntry['maxSpeed'],
        collector,
        `${directionPath}.maxSpeed`,
        0,
        100,
      );
      const repeat = readInt(
        directionEntry['repeat'],
        collector,
        `${directionPath}.repeat`,
        0,
        65535,
      );
      const repeatFrom = readInt(
        directionEntry['repeatFrom'],
        collector,
        `${directionPath}.repeatFrom`,
        0,
        4095,
      );
      const rawFrames = readArray(directionEntry['frames'], collector, `${directionPath}.frames`) ?? [];
      const frames: string[] = [];
      for (const [frameIndex, frameEntry] of rawFrames.entries()) {
        const framePath = `${directionPath}.frames[${frameIndex}]`;
        const frameId = readString(frameEntry, collector, framePath, 128);
        if (frameId === null) continue;
        if (!assetIds.has(frameId)) {
          collector.fail(
            'E_UNRESOLVED_REFERENCE',
            { path: framePath, target: frameId },
            `ir:${framePath}`,
          );
          continue;
        }
        frames.push(frameId);
      }
      if (
        direction === null ||
        minSpeed === null ||
        maxSpeed === null ||
        repeat === null ||
        repeatFrom === null
      ) {
        continue;
      }
      directions.push({ direction, frames, minSpeed, maxSpeed, repeat, repeatFrom });
    }
    if (name !== null) animations.push({ name, directions });
  }
  return animations;
}

export function parseIrDocument(text: string): IrValidation {
  let document: unknown;
  try {
    document = JSON.parse(text) as unknown;
  } catch {
    return {
      ok: false,
      ir: null,
      issues: [issue('E_IR_INVALID', { path: 'document', expected: 'valid JSON' }, { sourceId: 'ir:document' })],
    };
  }
  return validateIr(document);
}

function readProjectGlobals(
  value: unknown,
  collector: Collector,
): ProjectIR['globals'] | undefined {
  if (!isRecord(value)) {
    collector.fail('E_IR_INVALID', { path: 'globals', expected: 'object' }, 'ir:globals');
    return undefined;
  }
  const readList = (
    raw: unknown,
    path: string,
  ): { name: string; kind: 'int' | 'float' | 'string'; value: number | string }[] | undefined => {
    if (raw === undefined) return [];
    const entries = readArray(raw, collector, path);
    if (entries === null) return undefined;
    const result: { name: string; kind: 'int' | 'float' | 'string'; value: number | string }[] = [];
    for (const [index, entry] of entries.entries()) {
      const entryPath = `${path}[${index}]`;
      if (!isRecord(entry)) {
        collector.fail('E_IR_INVALID', { path: entryPath, expected: 'object' }, `ir:${entryPath}`);
        continue;
      }
      const name = readString(entry['name'], collector, `${entryPath}.name`, limitValue('maxStringBytes'));
      const kind = entry['kind'];
      if (kind !== 'int' && kind !== 'float' && kind !== 'string') {
        collector.fail('E_IR_INVALID', { path: `${entryPath}.kind`, expected: 'int, float or string' }, `ir:${entryPath}`);
        continue;
      }
      let initial: number | string | undefined;
      if (kind === 'string') {
        initial = readEventString(entry['value'], collector, `${entryPath}.value`);
        if (initial === undefined) {
          collector.fail('E_IR_INVALID', { path: `${entryPath}.value`, expected: 'string' }, `ir:${entryPath}`);
        }
      } else {
        const parsed = readNumber(entry['value'], collector, `${entryPath}.value`);
        initial = parsed === null ? undefined : parsed;
      }
      if (name === null || initial === undefined) continue;
      result.push({ name, kind, value: initial });
    }
    return result;
  };
  const values = readList(value['values'], 'globals.values');
  const strings = readList(value['strings'], 'globals.strings');
  if (values === undefined || strings === undefined) return undefined;
  return { values, strings };
}

function readMenuItemIR(
  value: unknown,
  collector: Collector,
  path: string,
  depth: number,
): MenuItemIR | undefined {
  if (depth > 32) {
    collector.fail('E_LIMIT_EXCEEDED', { path, limit: 'menu depth' }, `ir:${path}`);
    return undefined;
  }
  if (!isRecord(value)) {
    collector.fail('E_IR_INVALID', { path, expected: 'object' }, `ir:${path}`);
    return undefined;
  }
  const flags = readInt(value['flags'], collector, `${path}.flags`, 0, 65535);
  const id = readOptionalInt(value['id'], collector, `${path}.id`, 0, 65535);
  if (typeof value['name'] !== 'string') {
    collector.fail('E_IR_INVALID', { path: `${path}.name`, expected: 'string' }, `ir:${path}`);
    return undefined;
  }
  const name = value['name'];
  if (name.length > limitValue('maxPathBytes')) {
    collector.fail('E_LIMIT_EXCEEDED', { path: `${path}.name`, limit: 'maxStringBytes' }, `ir:${path}`);
    return undefined;
  }
  let children: MenuItemIR[] | undefined;
  if (value['children'] !== undefined) {
    const rawChildren = readArray(value['children'], collector, `${path}.children`);
    if (rawChildren !== null) {
      children = [];
      for (const [childIndex, rawChild] of rawChildren.entries()) {
        const child = readMenuItemIR(rawChild, collector, `${path}.children[${childIndex}]`, depth + 1);
        if (child !== undefined) children.push(child);
      }
    }
  }
  if (flags === null) return undefined;
  return {
    flags,
    ...(id === undefined ? {} : { id }),
    name,
    ...(children === undefined ? {} : { children }),
  };
}

function readMenuIR(value: unknown, collector: Collector, path: string): MenuBarIR | undefined {
  if (!isRecord(value)) {
    collector.fail('E_IR_INVALID', { path, expected: 'object' }, `ir:${path}`);
    return undefined;
  }
  const rawItems = readArray(value['items'], collector, `${path}.items`);
  if (rawItems === null) return undefined;
  const items: MenuItemIR[] = [];
  for (const [itemIndex, rawItem] of rawItems.entries()) {
    const item = readMenuItemIR(rawItem, collector, `${path}.items[${itemIndex}]`, 0);
    if (item !== undefined) items.push(item);
  }
  const rawAccelerators = readArray(value['accelerators'], collector, `${path}.accelerators`);
  if (rawAccelerators === null) return undefined;
  const accelerators: MenuAcceleratorIR[] = [];
  for (const [acceleratorIndex, rawAccelerator] of rawAccelerators.entries()) {
    const acceleratorPath = `${path}.accelerators[${acceleratorIndex}]`;
    if (!isRecord(rawAccelerator)) {
      collector.fail('E_IR_INVALID', { path: acceleratorPath, expected: 'object' }, `ir:${acceleratorPath}`);
      continue;
    }
    const shift = readInt(rawAccelerator['shift'], collector, `${acceleratorPath}.shift`, 0, 255);
    const key = readInt(rawAccelerator['key'], collector, `${acceleratorPath}.key`, 0, 65535);
    const command = readInt(rawAccelerator['command'], collector, `${acceleratorPath}.command`, 0, 65535);
    if (shift === null || key === null || command === null) continue;
    accelerators.push({ shift, key, command });
  }
  const windowMenuIndex = readOptionalInt(value['windowMenuIndex'], collector, `${path}.windowMenuIndex`, 0, 65535);
  let images: { readonly id: number; readonly handle: number }[] | undefined;
  if (value['images'] !== undefined) {
    const rawImages = readArray(value['images'], collector, `${path}.images`);
    if (rawImages !== null) {
      images = [];
      for (const [imageIndex, rawImage] of rawImages.entries()) {
        const imagePath = `${path}.images[${imageIndex}]`;
        if (!isRecord(rawImage)) {
          collector.fail('E_IR_INVALID', { path: imagePath, expected: 'object' }, `ir:${imagePath}`);
          continue;
        }
        const id = readInt(rawImage['id'], collector, `${imagePath}.id`, 0, 4294967295);
        const handle = readInt(rawImage['handle'], collector, `${imagePath}.handle`, 0, 4294967295);
        if (id === null || handle === null) continue;
        images.push({ id, handle });
      }
    }
  }
  return {
    items,
    accelerators,
    ...(windowMenuIndex === undefined ? {} : { windowMenuIndex }),
    ...(images === undefined ? {} : { images }),
  };
}

export function validateIr(document: unknown): IrValidation {
  const collector = new Collector();
  if (!isRecord(document)) {
    return {
      ok: false,
      ir: null,
      issues: [issue('E_IR_INVALID', { path: '', expected: 'object' }, { sourceId: 'ir:' })],
    };
  }

  const schemaVersion = document['schemaVersion'];
  if (schemaVersion !== IR_SCHEMA_VERSION) {
    return {
      ok: false,
      ir: null,
      issues: [
        issue(
          'E_IR_VERSION_UNSUPPORTED',
          { found: typeof schemaVersion === 'number' ? schemaVersion : 'none', expected: IR_SCHEMA_VERSION },
          { sourceId: 'ir:schemaVersion' },
        ),
      ],
    };
  }

  const id = readString(document['id'], collector, 'id', limitValue('maxPathBytes'));
  const title = readString(document['title'], collector, 'title', limitValue('maxPathBytes'));
  const rawFrameSize = document['frameSize'];
  let frameSize: { width: number; height: number } | null = null;
  if (isRecord(rawFrameSize)) {
    const width = readInt(
      rawFrameSize['width'],
      collector,
      'frameSize.width',
      1,
      limitValue('maxFrameDimension'),
    );
    const height = readInt(
      rawFrameSize['height'],
      collector,
      'frameSize.height',
      1,
      limitValue('maxFrameDimension'),
    );
    if (width !== null && height !== null) {
      if (width * height > limitValue('maxFramePixels')) {
        collector.fail('E_LIMIT_EXCEEDED', { path: 'frameSize', limit: 'maxFramePixels' }, 'ir:frameSize');
      } else {
        frameSize = { width, height };
      }
    }
  } else {
    collector.fail('E_IR_INVALID', { path: 'frameSize', expected: 'object' }, 'ir:frameSize');
  }
  const frameRate = readInt(document['frameRate'], collector, 'frameRate', 1, 240);
  const startFrame = readString(document['startFrame'], collector, 'startFrame', limitValue('maxPathBytes'));
  const globals =
    document['globals'] === undefined
      ? undefined
      : readProjectGlobals(document['globals'], collector);

  const assets = readArray(document['assets'], collector, 'assets') ?? [];
  const definitions = readArray(document['definitions'], collector, 'definitions') ?? [];
  const frames = readArray(document['frames'], collector, 'frames') ?? [];
  const instances = readArray(document['instances'], collector, 'instances') ?? [];

  const assetIds: string[] = [];
  const imageAssetIds: string[] = [];
  for (const [index, entry] of assets.entries()) {
    const path = `assets[${index}]`;
    if (!isRecord(entry)) {
      collector.fail('E_IR_INVALID', { path, expected: 'object' }, `ir:${path}`);
      continue;
    }
    const assetId = readString(entry['id'], collector, `${path}.id`, 128);
    const kind = entry['kind'];
    if (kind === 'audio') {
      const audioKind = entry['audioKind'];
      if (audioKind !== 'sound' && audioKind !== 'music') {
        collector.fail('E_IR_INVALID', { path: `${path}.audioKind`, expected: 'sound or music' }, `ir:${path}`);
      }
      readString(entry['name'], collector, `${path}.name`, limitValue('maxPathBytes'));
      readInt(entry['handle'], collector, `${path}.handle`, 0, 4294967295);
      const format = entry['format'];
      if (format !== 'wav' && format !== 'ogg' && format !== 'raw') {
        collector.fail('E_IR_INVALID', { path: `${path}.format`, expected: 'wav, ogg or raw' }, `ir:${path}`);
      }
      readString(entry['sourceFormat'], collector, `${path}.sourceFormat`, limitValue('maxPathBytes'));
      readString(entry['mediaType'], collector, `${path}.mediaType`, 128);
      readString(entry['fileName'], collector, `${path}.fileName`, 256);
      readString(entry['assetPath'], collector, `${path}.assetPath`, limitValue('maxPathBytes'));
      if (typeof entry['decodable'] !== 'boolean') {
        collector.fail('E_IR_INVALID', { path: `${path}.decodable`, expected: 'boolean' }, `ir:${path}`);
      }
      readInt(entry['byteLength'], collector, `${path}.byteLength`, 0, 4294967295);
      if (assetId !== null) assetIds.push(assetId);
      continue;
    }
    if (kind !== 'image') {
      collector.fail('E_IR_INVALID', { path: `${path}.kind`, expected: 'image or audio' }, `ir:${path}`);
      continue;
    }
    const width = readInt(entry['width'], collector, `${path}.width`, 1, 4096);
    const height = readInt(entry['height'], collector, `${path}.height`, 1, 4096);
    if (width !== null && height !== null) {
      if (width * height > limitValue('maxImagePixels')) {
        collector.fail('E_LIMIT_EXCEEDED', { path: `${path}`, limit: 'maxImagePixels' }, `ir:${path}`);
      }
    }
    const source = entry['source'];
    if (!isRecord(source) || source['kind'] !== 'generated') {
      collector.fail('E_ASSET_UNSUPPORTED', { path: `${path}.source` }, `ir:${path}`);
      continue;
    }
    const generator = source['generator'];
    if (generator !== 'checker') {
      collector.fail('E_ASSET_UNSUPPORTED', { path: `${path}.source.generator` }, `ir:${path}`);
      continue;
    }
    readInt(source['cell'], collector, `${path}.source.cell`, 1, 4096);
    const colors = source['colors'];
    if (!Array.isArray(colors) || colors.length !== 2) {
      collector.fail('E_IR_INVALID', { path: `${path}.source.colors`, expected: '[color, color]' }, `ir:${path}`);
      continue;
    }
    for (const [colorIndex, color] of colors.entries()) {
      if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) {
        collector.fail(
          'E_IR_INVALID',
          { path: `${path}.source.colors[${colorIndex}]`, expected: '#rrggbb' },
          `ir:${path}`,
        );
      }
    }
    const transparentColor = entry['transparentColor'];
    if (transparentColor !== undefined) readRgb(transparentColor, collector, `${path}.transparentColor`);
    if (assetId !== null) {
      assetIds.push(assetId);
      imageAssetIds.push(assetId);
    }
  }

  const definitionIds: string[] = [];
  const animationsByDefinition = new Map<number, ActiveAnimationIR[]>();
  const answersByDefinition = new Map<number, readonly TextAnswerIR[]>();
  const definitionExtras = new Map<
    number,
    {
      obstacle?: 'solid' | 'platform';
      collision?: 'box' | 'fine';
      extensionName?: string;
      extensionFile?: string;
    }
  >();
  const assetIdSet = new Set(imageAssetIds);
  for (const [index, entry] of definitions.entries()) {
    const path = `definitions[${index}]`;
    if (!isRecord(entry)) {
      collector.fail('E_IR_INVALID', { path, expected: 'object' }, `ir:${path}`);
      continue;
    }
    const definitionId = readString(entry['id'], collector, `${path}.id`, 128);
    if (entry['kind'] === 'active' || entry['kind'] === 'empty') {
      definitionExtras.set(index, readDefinitionExtras(entry, collector, path));
    }
    if (entry['kind'] === 'text') {
      readString(entry['name'], collector, `${path}.name`, limitValue('maxPathBytes'));
      readString(entry['text'], collector, `${path}.text`, limitValue('maxStringBytes'));
      readInt(entry['fontSize'], collector, `${path}.fontSize`, 1, 512);
      if (entry['sourceType'] !== undefined) {
        readString(entry['sourceType'], collector, `${path}.sourceType`, 128);
      }
      if (entry['initialValue'] !== undefined) {
        readNumber(entry['initialValue'], collector, `${path}.initialValue`);
      }
      if (entry['counterMinimum'] !== undefined) {
        readNumber(entry['counterMinimum'], collector, `${path}.counterMinimum`);
      }
      if (entry['counterMaximum'] !== undefined) {
        readNumber(entry['counterMaximum'], collector, `${path}.counterMaximum`);
      }
      if (entry['font'] !== undefined) {
        const font = entry['font'];
        if (!isRecord(font)) {
          collector.fail('E_IR_INVALID', { path: `${path}.font`, expected: 'object' }, `ir:${path}`);
        } else {
          readString(font['face'], collector, `${path}.font.face`, 256);
          readInt(font['size'], collector, `${path}.font.size`, 1, 512);
          readInt(font['weight'], collector, `${path}.font.weight`, 0, 1000);
          if (typeof font['italic'] !== 'boolean') {
            collector.fail('E_IR_INVALID', { path: `${path}.font.italic`, expected: 'boolean' }, `ir:${path}`);
          }
          if (font['underline'] !== undefined && typeof font['underline'] !== 'boolean') {
            collector.fail('E_IR_INVALID', { path: `${path}.font.underline`, expected: 'boolean' }, `ir:${path}`);
          }
          if (font['strikeout'] !== undefined && typeof font['strikeout'] !== 'boolean') {
            collector.fail('E_IR_INVALID', { path: `${path}.font.strikeout`, expected: 'boolean' }, `ir:${path}`);
          }
          if (font['charset'] !== undefined) {
            readInt(font['charset'], collector, `${path}.font.charset`, 0, 255);
          }
        }
      }
      if (
        entry['alignment'] !== undefined &&
        entry['alignment'] !== 'left' &&
        entry['alignment'] !== 'center' &&
        entry['alignment'] !== 'right'
      ) {
        collector.fail('E_IR_INVALID', { path: `${path}.alignment`, expected: 'left, center or right' }, `ir:${path}`);
      }
      if (
        entry['verticalAlignment'] !== undefined &&
        entry['verticalAlignment'] !== 'top' &&
        entry['verticalAlignment'] !== 'center' &&
        entry['verticalAlignment'] !== 'bottom'
      ) {
        collector.fail(
          'E_IR_INVALID',
          { path: `${path}.verticalAlignment`, expected: 'top, center or bottom' },
          `ir:${path}`,
        );
      }
      let answers: TextAnswerIR[] | undefined;
      if (entry['answers'] !== undefined) {
        const rawAnswers = readArray(entry['answers'], collector, `${path}.answers`);
        if (rawAnswers !== null) {
          answers = [];
          for (const [answerIndex, rawAnswer] of rawAnswers.entries()) {
            const answerPath = `${path}.answers[${answerIndex}]`;
            if (!isRecord(rawAnswer)) {
              collector.fail('E_IR_INVALID', { path: answerPath, expected: 'object' }, `ir:${answerPath}`);
              continue;
            }
            const answerText = readString(rawAnswer['text'], collector, `${answerPath}.text`, limitValue('maxStringBytes'));
            const answerColor = readRgb(rawAnswer['color'], collector, `${answerPath}.color`);
            if (answerText === null || answerColor === null) continue;
            const flags =
              rawAnswer['flags'] === undefined
                ? undefined
                : readInt(rawAnswer['flags'], collector, `${answerPath}.flags`, 0, 0xffff);
            const fontSize =
              rawAnswer['fontSize'] === undefined
                ? undefined
                : readInt(rawAnswer['fontSize'], collector, `${answerPath}.fontSize`, 1, 512);
            answers.push({
              text: answerText,
              color: answerColor,
              ...(fontSize === null || fontSize === undefined ? {} : { fontSize }),
              ...(flags === null || flags === undefined ? {} : { flags }),
              ...(typeof rawAnswer['correct'] === 'boolean' ? { correct: rawAnswer['correct'] } : {}),
            });
          }
          if (definitionId !== null && answers.length > 0) {
            answersByDefinition.set(index, answers);
          }
        }
      }
      if (definitionId !== null) definitionIds.push(definitionId);
      continue;
    }
    if (entry['kind'] === 'empty') {
      readString(entry['name'], collector, `${path}.name`, limitValue('maxPathBytes'));
      readString(entry['sourceType'], collector, `${path}.sourceType`, limitValue('maxPathBytes'));
      if (definitionId !== null) definitionIds.push(definitionId);
      continue;
    }
    if (entry['kind'] !== 'active') {
      collector.fail('E_IR_INVALID', { path: `${path}.kind`, expected: 'active, text or empty' }, `ir:${path}`);
      continue;
    }
    readString(entry['name'], collector, `${path}.name`, limitValue('maxPathBytes'));
    const assetId = readString(entry['assetId'], collector, `${path}.assetId`, 128);
    if (assetId !== null && !imageAssetIds.includes(assetId)) {
      collector.fail('E_UNRESOLVED_REFERENCE', { path: `${path}.assetId`, target: assetId }, `ir:${path}`);
    }
    readVec2(entry['origin'], collector, `${path}.origin`);
    readVec2(entry['actionPoint'], collector, `${path}.actionPoint`);
    readInt(entry['frameIndex'], collector, `${path}.frameIndex`, 0, 1023);
    if (entry['alterableValues'] !== undefined) {
      const values = readArray(entry['alterableValues'], collector, `${path}.alterableValues`) ?? [];
      for (const [valueIndex, value] of values.entries()) {
        readNumber(value, collector, `${path}.alterableValues[${valueIndex}]`);
      }
    }
    if (entry['animations'] !== undefined) {
      const animations = readActiveAnimations(
        entry['animations'],
        collector,
        `${path}.animations`,
        assetIdSet,
      );
      if (animations !== null) animationsByDefinition.set(index, animations);
    }
    if (definitionId !== null) definitionIds.push(definitionId);
  }

  const frameIds: string[] = [];
  const frameIndexes = new Set<number>();
  const frameSizes = new Map<number, { width: number; height: number }>();
  const layerIdsByFrame = new Map<string, Set<string>>();
  const eventsByFrame = new Map<string, EventIR[]>();
  const qualifiersByFrame = new Map<string, EventQualifierIR[]>();
  const collisionMasksIncompleteByFrame = new Map<string, boolean>();
  const fadeInByFrame = new Map<string, TransitionIR>();
  const fadeOutByFrame = new Map<string, TransitionIR>();
  const titleInWindowByFrame = new Map<string, boolean>();
  const excludesGlobalEventsByFrame = new Map<string, boolean>();
  for (const [index, entry] of frames.entries()) {
    const path = `frames[${index}]`;
    if (!isRecord(entry)) {
      collector.fail('E_IR_INVALID', { path, expected: 'object' }, `ir:${path}`);
      continue;
    }
    const frameId = readString(entry['id'], collector, `${path}.id`, 128);
    const frameIndex = readInt(entry['index'], collector, `${path}.index`, 1, 65535);
    if (frameIndex !== null) {
      // File names come from the index, so a duplicate would overwrite a scene.
      if (frameIndexes.has(frameIndex)) {
        collector.fail('E_DUPLICATE_ID', { id: `frame index ${frameIndex}` }, `ir:${path}.index`);
      }
      frameIndexes.add(frameIndex);
    }
    readString(entry['name'], collector, `${path}.name`, limitValue('maxPathBytes'));
    if (entry['size'] !== undefined) {
      if (!isRecord(entry['size'])) {
        collector.fail('E_IR_INVALID', { path: `${path}.size`, expected: 'object' }, `ir:${path}.size`);
      } else {
        const width = readInt(
          entry['size']['width'],
          collector,
          `${path}.size.width`,
          1,
          limitValue('maxFrameDimension'),
        );
        const height = readInt(
          entry['size']['height'],
          collector,
          `${path}.size.height`,
          1,
          limitValue('maxFrameDimension'),
        );
        if (width !== null && height !== null) {
          if (width * height > limitValue('maxFramePixels')) {
            collector.fail(
              'E_LIMIT_EXCEEDED',
              { path: `${path}.size`, limit: 'maxFramePixels' },
              `ir:${path}.size`,
            );
          } else {
            frameSizes.set(index, { width, height });
          }
        }
      }
    }
    readRgb(entry['background'], collector, `${path}.background`);
    const layers = readArray(entry['layers'], collector, `${path}.layers`) ?? [];
    const layerIds = new Set<string>();
    for (const [layerIndex, layer] of layers.entries()) {
      const layerPath = `${path}.layers[${layerIndex}]`;
      if (!isRecord(layer)) {
        collector.fail('E_IR_INVALID', { path: layerPath, expected: 'object' }, `ir:${layerPath}`);
        continue;
      }
      const layerId = readString(layer['id'], collector, `${layerPath}.id`, 128);
      readInt(layer['index'], collector, `${layerPath}.index`, 0, 1023);
      readString(layer['name'], collector, `${layerPath}.name`, limitValue('maxPathBytes'));
      if (typeof layer['visible'] !== 'boolean') {
        collector.fail('E_IR_INVALID', { path: `${layerPath}.visible`, expected: 'boolean' }, `ir:${layerPath}`);
      }
      readVec2(layer['scroll'], collector, `${layerPath}.scroll`);
      if (layerId !== null) {
        if (layerIds.has(layerId)) collector.fail('E_DUPLICATE_ID', { id: layerId }, `ir:${path}`);
        layerIds.add(layerId);
      }
    }
    if (entry['events'] !== undefined) {
      const parsedEvents = readEvents(entry['events'], collector, `${path}.events`, definitionIds);
      if (parsedEvents !== null) {
        if (frameId !== null) eventsByFrame.set(frameId, parsedEvents);
      }
    }
    if (entry['collisionMasksIncomplete'] !== undefined) {
      if (typeof entry['collisionMasksIncomplete'] !== 'boolean') {
        collector.fail(
          'E_IR_INVALID',
          { path: `${path}.collisionMasksIncomplete`, expected: 'boolean' },
          `ir:${path}`,
        );
      } else if (frameId !== null && entry['collisionMasksIncomplete']) {
        collisionMasksIncompleteByFrame.set(frameId, true);
      }
    }
    if (entry['fadeIn'] !== undefined) {
      const transition = readTransitionIR(entry['fadeIn'], collector, `${path}.fadeIn`);
      if (transition !== undefined && frameId !== null) fadeInByFrame.set(frameId, transition);
    }
    if (entry['fadeOut'] !== undefined) {
      const transition = readTransitionIR(entry['fadeOut'], collector, `${path}.fadeOut`);
      if (transition !== undefined && frameId !== null) fadeOutByFrame.set(frameId, transition);
    }
    if (entry['showTitleInWindow'] !== undefined) {
      if (typeof entry['showTitleInWindow'] !== 'boolean') {
        collector.fail(
          'E_IR_INVALID',
          { path: `${path}.showTitleInWindow`, expected: 'boolean' },
          `ir:${path}`,
        );
      } else if (frameId !== null && entry['showTitleInWindow']) {
        titleInWindowByFrame.set(frameId, true);
      }
    }
    if (entry['excludesGlobalEvents'] !== undefined) {
      if (typeof entry['excludesGlobalEvents'] !== 'boolean') {
        collector.fail(
          'E_IR_INVALID',
          { path: `${path}.excludesGlobalEvents`, expected: 'boolean' },
          `ir:${path}`,
        );
      } else if (frameId !== null && entry['excludesGlobalEvents']) {
        excludesGlobalEventsByFrame.set(frameId, true);
      }
    }
    if (entry['eventQualifiers'] !== undefined) {
      const rawQualifiers = readArray(entry['eventQualifiers'], collector, `${path}.eventQualifiers`);
      if (rawQualifiers !== null) {
        const qualifiers: EventQualifierIR[] = [];
        for (const [qualifierIndex, rawQualifier] of rawQualifiers.entries()) {
          const qualifierPath = `${path}.eventQualifiers[${qualifierIndex}]`;
          if (!isRecord(rawQualifier)) {
            collector.fail('E_IR_INVALID', { path: qualifierPath, expected: 'object' }, `ir:${qualifierPath}`);
            continue;
          }
          const qualifier = readInt(rawQualifier['qualifier'], collector, `${qualifierPath}.qualifier`, 0, 65535);
          const handle = readInt(rawQualifier['id'], collector, `${qualifierPath}.id`, 0, 65535);
          const itemType = readInt(rawQualifier['itemType'], collector, `${qualifierPath}.itemType`, -32768, 32767);
          const name = readString(rawQualifier['name'], collector, `${qualifierPath}.name`, 256);
          const members = readOptionalStringArray(rawQualifier['definitionIds'], collector, `${qualifierPath}.definitionIds`);
          if (qualifier === null || handle === null || itemType === null || name === null || members === undefined) {
            continue;
          }
          for (const [memberIndex, member] of members.entries()) {
            if (!definitionIds.includes(member)) {
              collector.fail(
                'E_UNRESOLVED_REFERENCE',
                { path: `${qualifierPath}.definitionIds[${memberIndex}]`, target: member },
                `ir:${qualifierPath}`,
              );
            }
          }
          qualifiers.push({
            id: handle,
            qualifier,
            name,
            itemType,
            definitionIds: members,
          });
        }
        if (frameId !== null && qualifiers.length > 0) qualifiersByFrame.set(frameId, qualifiers);
      }
    }
    if (frameId !== null) {
      frameIds.push(frameId);
      layerIdsByFrame.set(frameId, layerIds);
    }
  }

  const drawOrdersByFrame = new Map<string, Set<number>>();
  const instanceIds: string[] = [];
  for (const [index, entry] of instances.entries()) {
    const path = `instances[${index}]`;
    if (!isRecord(entry)) {
      collector.fail('E_IR_INVALID', { path, expected: 'object' }, `ir:${path}`);
      continue;
    }
    const instanceId = readString(entry['id'], collector, `${path}.id`, 128);
    if (instanceId !== null) instanceIds.push(instanceId);
    const definitionId = readString(entry['definitionId'], collector, `${path}.definitionId`, 128);
    if (definitionId !== null && !definitionIds.includes(definitionId)) {
      collector.fail('E_UNRESOLVED_REFERENCE', { path: `${path}.definitionId`, target: definitionId }, `ir:${path}`);
    }
    const frameId = readString(entry['frameId'], collector, `${path}.frameId`, 128);
    if (frameId !== null && !frameIds.includes(frameId)) {
      collector.fail('E_UNRESOLVED_REFERENCE', { path: `${path}.frameId`, target: frameId }, `ir:${path}`);
    }
    const layerId = readString(entry['layerId'], collector, `${path}.layerId`, 128);
    if (frameId !== null && layerId !== null) {
      const layers = layerIdsByFrame.get(frameId);
      if (layers !== undefined && !layers.has(layerId)) {
        collector.fail('E_UNRESOLVED_REFERENCE', { path: `${path}.layerId`, target: layerId }, `ir:${path}`);
      }
    }
    readVec2(entry['position'], collector, `${path}.position`);
    const drawOrder = readInt(entry['drawOrder'], collector, `${path}.drawOrder`, 0, 1_000_000);
    if (frameId !== null && drawOrder !== null) {
      const orders = drawOrdersByFrame.get(frameId) ?? new Set<number>();
      if (orders.has(drawOrder)) {
        collector.fail('E_IR_INVALID', { path: `${path}.drawOrder`, expected: 'unique in frame' }, `ir:${path}`);
      }
      orders.add(drawOrder);
      drawOrdersByFrame.set(frameId, orders);
    }
    if (entry['originOverride'] !== undefined) {
      readVec2(entry['originOverride'], collector, `${path}.originOverride`);
    }
    if (entry['visible'] !== undefined && typeof entry['visible'] !== 'boolean') {
      collector.fail('E_IR_INVALID', { path: `${path}.visible`, expected: 'boolean' }, `ir:${path}`);
    }
  }

  let playerControls: PlayerControlIR[] | undefined;
  if (document['playerControls'] !== undefined) {
    const rawControls = readArray(document['playerControls'], collector, 'playerControls');
    if (rawControls !== null) {
      playerControls = [];
      for (const [controlIndex, rawControl] of rawControls.entries()) {
        const controlPath = `playerControls[${controlIndex}]`;
        if (!isRecord(rawControl)) {
          collector.fail('E_IR_INVALID', { path: controlPath, expected: 'object' }, `ir:${controlPath}`);
          continue;
        }
        const controlType = readInt(rawControl['controlType'], collector, `${controlPath}.controlType`, 0, 5);
        const rawKeys = readArray(rawControl['keys'], collector, `${controlPath}.keys`);
        if (controlType === null || rawKeys === null) continue;
        const keys: number[] = [];
        for (const [keyIndex, rawKey] of rawKeys.entries()) {
          const key = readInt(rawKey, collector, `${controlPath}.keys[${keyIndex}]`, 0, 255);
          if (key === null) continue;
          keys.push(key);
        }
        playerControls.push({ controlType, keys });
      }
    }
  }

  let globalEvents: GlobalEventsIR | undefined;
  if (document['globalEvents'] !== undefined) {
    const path = 'globalEvents';
    const raw = document['globalEvents'];
    if (!isRecord(raw)) {
      collector.fail('E_IR_INVALID', { path, expected: 'object' }, `ir:${path}`);
    } else {
      const parsedEvents = readEvents(raw['events'], collector, `${path}.events`, definitionIds);
      const rawObjects =
        raw['eventObjects'] === undefined
          ? []
          : readArray(raw['eventObjects'], collector, `${path}.eventObjects`) ?? [];
      const eventObjects: GlobalEventObjectIR[] = [];
      for (const [objectIndex, rawObject] of rawObjects.entries()) {
        const objectPath = `${path}.eventObjects[${objectIndex}]`;
        if (!isRecord(rawObject)) {
          collector.fail('E_IR_INVALID', { path: objectPath, expected: 'object' }, `ir:${objectPath}`);
          continue;
        }
        const handle = readInt(rawObject['handle'], collector, `${objectPath}.handle`, 0, 4294967295);
        const objectType = readInt(rawObject['objectType'], collector, `${objectPath}.objectType`, 0, 65535);
        const itemType = readInt(rawObject['itemType'], collector, `${objectPath}.itemType`, 0, 65535);
        const name = readString(rawObject['name'], collector, `${objectPath}.name`, limitValue('maxPathBytes'));
        const typeName = readString(rawObject['typeName'], collector, `${objectPath}.typeName`, limitValue('maxPathBytes'));
        const flags = readOptionalInt(rawObject['flags'], collector, `${objectPath}.flags`, 0, 65535);
        const frameHandle = readOptionalInt(rawObject['frameHandle'], collector, `${objectPath}.frameHandle`, 0, 4294967295);
        const instanceHandle = readOptionalInt(rawObject['instanceHandle'], collector, `${objectPath}.instanceHandle`, 0, 4294967295);
        const systemQualifier = readOptionalInt(rawObject['systemQualifier'], collector, `${objectPath}.systemQualifier`, 0, 65535);
        if (handle === null || objectType === null || itemType === null || name === null || typeName === null) continue;
        eventObjects.push({
          handle,
          objectType,
          itemType,
          name,
          typeName,
          ...(flags === undefined ? {} : { flags }),
          ...(frameHandle === undefined ? {} : { frameHandle }),
          ...(instanceHandle === undefined ? {} : { instanceHandle }),
          ...(systemQualifier === undefined ? {} : { systemQualifier }),
        });
      }
      const qualifiers: GlobalEventQualifierIR[] = [];
      if (raw['eventQualifiers'] !== undefined) {
        const rawQualifiers = readArray(raw['eventQualifiers'], collector, `${path}.eventQualifiers`) ?? [];
        for (const [qualifierIndex, rawQualifier] of rawQualifiers.entries()) {
          const qualifierPath = `${path}.eventQualifiers[${qualifierIndex}]`;
          if (!isRecord(rawQualifier)) {
            collector.fail('E_IR_INVALID', { path: qualifierPath, expected: 'object' }, `ir:${qualifierPath}`);
            continue;
          }
          const id = readInt(rawQualifier['id'], collector, `${qualifierPath}.id`, 0, 65535);
          const qualifier = readInt(rawQualifier['qualifier'], collector, `${qualifierPath}.qualifier`, 0, 65535);
          const itemType = readInt(rawQualifier['itemType'], collector, `${qualifierPath}.itemType`, -32768, 32767);
          const name = readString(rawQualifier['name'], collector, `${qualifierPath}.name`, 256);
          const members = readOptionalStringArray(rawQualifier['definitionIds'], collector, `${qualifierPath}.definitionIds`);
          const handle = readOptionalInt(rawQualifier['handle'], collector, `${qualifierPath}.handle`, 0, 4294967295);
          if (id === null || qualifier === null || itemType === null || name === null || members === undefined) continue;
          for (const [memberIndex, member] of members.entries()) {
            if (!definitionIds.includes(member)) {
              collector.fail(
                'E_UNRESOLVED_REFERENCE',
                { path: `${qualifierPath}.definitionIds[${memberIndex}]`, target: member },
                `ir:${qualifierPath}`,
              );
            }
          }
          qualifiers.push({
            id,
            qualifier,
            name,
            itemType,
            definitionIds: members,
            ...(handle === undefined ? {} : { handle }),
          });
        }
      }
      const tags =
        raw['tags'] === undefined
          ? undefined
          : readOptionalStringArray(raw['tags'], collector, `${path}.tags`);
      let header: GlobalEventsIR['header'];
      if (raw['header'] !== undefined) {
        if (!isRecord(raw['header'])) {
          collector.fail('E_IR_INVALID', { path: `${path}.header`, expected: 'object' }, `ir:${path}.header`);
        } else {
          const version = readInt(raw['header']['version'], collector, `${path}.header.version`, 0, 65535);
          const frameType = readInt(raw['header']['frameType'], collector, `${path}.header.frameType`, 0, 65535);
          const flags = readInt(raw['header']['flags'], collector, `${path}.header.flags`, 0, 4294967295);
          if (version !== null && frameType !== null && flags !== null) {
            header = { version, frameType, flags };
          }
        }
      }
      if (raw['truncated'] !== undefined && typeof raw['truncated'] !== 'boolean') {
        collector.fail('E_IR_INVALID', { path: `${path}.truncated`, expected: 'boolean' }, `ir:${path}.truncated`);
      }
      if (parsedEvents !== null) {
        globalEvents = {
          events: parsedEvents,
          eventObjects,
          ...(qualifiers.length === 0 ? {} : { eventQualifiers: qualifiers }),
          ...(tags === undefined ? {} : { tags }),
          ...(header === undefined ? {} : { header }),
          ...(raw['truncated'] === true ? { truncated: true } : {}),
        };
      }
    }
  }

  let menu: MenuBarIR | undefined;
  if (document['menu'] !== undefined) {
    menu = readMenuIR(document['menu'], collector, 'menu');
  }

  let behaviours: BehaviourIR[] | undefined;
  if (document['behaviours'] !== undefined) {
    const rawBehaviours = readArray(document['behaviours'], collector, 'behaviours');
    if (rawBehaviours !== null) {
      behaviours = [];
      for (const [behaviourIndex, rawBehaviour] of rawBehaviours.entries()) {
        const path = `behaviours[${behaviourIndex}]`;
        if (!isRecord(rawBehaviour)) {
          collector.fail('E_IR_INVALID', { path, expected: 'object' }, `ir:${path}`);
          continue;
        }
        const id = readString(rawBehaviour['id'], collector, `${path}.id`, 256);
        const ownerDefinitionId = readString(
          rawBehaviour['ownerDefinitionId'],
          collector,
          `${path}.ownerDefinitionId`,
          128,
        );
        const name = readRelaxedName(rawBehaviour['name'], collector, `${path}.name`);
        const dataSize = readInt(rawBehaviour['dataSize'], collector, `${path}.dataSize`, 0, 4294967295);
        const eventCount = readInt(rawBehaviour['eventCount'], collector, `${path}.eventCount`, 0, 4294967295);
        const conditionCount = readInt(rawBehaviour['conditionCount'], collector, `${path}.conditionCount`, 0, 4294967295);
        const actionCount = readInt(rawBehaviour['actionCount'], collector, `${path}.actionCount`, 0, 4294967295);
        const eventObjectCount = readInt(rawBehaviour['eventObjectCount'], collector, `${path}.eventObjectCount`, 0, 4294967295);
        const tags =
          rawBehaviour['tags'] === undefined
            ? []
            : readOptionalStringArray(rawBehaviour['tags'], collector, `${path}.tags`) ?? [];
        const frameId =
          rawBehaviour['frameId'] === undefined
            ? undefined
            : readString(rawBehaviour['frameId'], collector, `${path}.frameId`, 128) ?? undefined;
        const behaviourEvents =
          rawBehaviour['events'] === undefined
            ? undefined
            : readEvents(rawBehaviour['events'], collector, `${path}.events`, definitionIds) ?? undefined;
        const eventObjects = readEventObjectListIR(
          rawBehaviour['eventObjects'],
          collector,
          `${path}.eventObjects`,
        );
        const eventQualifiers = readEventQualifierListIR(
          rawBehaviour['eventQualifiers'],
          collector,
          `${path}.eventQualifiers`,
          definitionIds,
        );
        if (rawBehaviour['hasEventBlock'] !== undefined && typeof rawBehaviour['hasEventBlock'] !== 'boolean') {
          collector.fail('E_IR_INVALID', { path: `${path}.hasEventBlock`, expected: 'boolean' }, `ir:${path}`);
        }
        if (rawBehaviour['eventsRead'] !== undefined && typeof rawBehaviour['eventsRead'] !== 'boolean') {
          collector.fail('E_IR_INVALID', { path: `${path}.eventsRead`, expected: 'boolean' }, `ir:${path}`);
        }
        if (rawBehaviour['truncated'] !== undefined && typeof rawBehaviour['truncated'] !== 'boolean') {
          collector.fail('E_IR_INVALID', { path: `${path}.truncated`, expected: 'boolean' }, `ir:${path}`);
        }
        if (
          id === null ||
          ownerDefinitionId === null ||
          name === null ||
          dataSize === null ||
          eventCount === null ||
          conditionCount === null ||
          actionCount === null ||
          eventObjectCount === null
        ) {
          continue;
        }
        if (!definitionIds.includes(ownerDefinitionId)) {
          collector.fail(
            'E_UNRESOLVED_REFERENCE',
            { path: `${path}.ownerDefinitionId`, target: ownerDefinitionId },
            `ir:${path}`,
          );
        }
        if (frameId !== undefined && !frameIds.includes(frameId)) {
          collector.fail(
            'E_UNRESOLVED_REFERENCE',
            { path: `${path}.frameId`, target: frameId },
            `ir:${path}`,
          );
        }
        behaviours.push({
          id,
          ownerDefinitionId,
          ...(frameId === undefined ? {} : { frameId }),
          name,
          dataSize,
          hasEventBlock: rawBehaviour['hasEventBlock'] === true,
          eventCount,
          conditionCount,
          actionCount,
          eventObjectCount,
          eventsRead: rawBehaviour['eventsRead'] === true,
          truncated: rawBehaviour['truncated'] === true,
          tags,
          ...(behaviourEvents === undefined ? {} : { events: behaviourEvents }),
          ...(eventObjects.length === 0 ? {} : { eventObjects }),
          ...(eventQualifiers.length === 0 ? {} : { eventQualifiers }),
        });
      }
    }
  }

  checkUnique(assetIds, collector, 'assets');
  checkUnique(definitionIds, collector, 'definitions');
  checkUnique(frameIds, collector, 'frames');
  checkUnique(instanceIds, collector, 'instances');
  if (behaviours !== undefined) {
    checkUnique(behaviours.map((behaviour) => behaviour.id), collector, 'behaviours');
  }

  if (startFrame !== null && !frameIds.includes(startFrame)) {
    collector.fail('E_UNRESOLVED_REFERENCE', { path: 'startFrame', target: startFrame }, 'ir:startFrame');
  }
  if (frames.length === 0) {
    collector.fail('E_IR_INVALID', { path: 'frames', expected: 'at least one frame' }, 'ir:frames');
  }
  if (collector.issues.length > 0) return { ok: false, ir: null, issues: collector.issues };

  const ir: ProjectIR = {
    schemaVersion: IR_SCHEMA_VERSION,
    id: id ?? 'project',
    title: title ?? 'project',
    frameSize: { width: frameSize?.width ?? 1, height: frameSize?.height ?? 1 },
    frameRate: frameRate ?? 60,
    startFrame: startFrame ?? '',
    ...(globals === undefined ? {} : { globals }),
    ...(menu === undefined ? {} : { menu }),
    ...(behaviours === undefined ? {} : { behaviours }),
    ...(playerControls === undefined ? {} : { playerControls }),
    ...(globalEvents === undefined ? {} : { globalEvents }),
    assets: assets.map((entry) => {
      const record = entry as Record<string, unknown>;
      if (record['kind'] === 'audio') {
        return {
          id: String(record['id']),
          kind: 'audio' as const,
          audioKind: record['audioKind'] === 'music' ? ('music' as const) : ('sound' as const),
          name: String(record['name']),
          handle: Number(record['handle']),
          format:
            record['format'] === 'wav' || record['format'] === 'ogg'
              ? (record['format'] as 'wav' | 'ogg')
              : ('raw' as const),
          sourceFormat: String(record['sourceFormat']),
          mediaType: String(record['mediaType']),
          fileName: String(record['fileName']),
          assetPath: String(record['assetPath']),
          decodable: Boolean(record['decodable']),
          byteLength: Number(record['byteLength']),
        };
      }
      const source = record['source'] as Record<string, unknown>;
      const colors = source['colors'] as readonly string[];
      return {
        id: String(record['id']),
        kind: 'image' as const,
        width: Number(record['width']),
        height: Number(record['height']),
        source: {
          kind: 'generated' as const,
          generator: 'checker' as const,
          cell: Number(source['cell']),
          colors: [colors[0] ?? '#000000', colors[1] ?? '#ffffff'] as const,
        },
        ...(record['transparentColor'] === undefined
          ? {}
          : { transparentColor: record['transparentColor'] as readonly [number, number, number] }),
      };
    }),
    definitions: definitions.map((entry, definitionIndex) => {
      const record = entry as Record<string, unknown>;
      if (record['kind'] === 'text') {
        const box = record['boxSize'] as Record<string, unknown> | undefined;
        const color = record['color'] as readonly [number, number, number] | undefined;
        return {
          id: String(record['id']),
          kind: 'text' as const,
          name: String(record['name']),
          text: String(record['text']),
          color: color ?? [255, 255, 255],
          boxSize: {
            width: Number(box?.['width'] ?? 100),
            height: Number(box?.['height'] ?? 24),
          },
          fontSize: Number(record['fontSize']),
          ...(isRecord(record['font'])
            ? {
                font: {
                  face: String(record['font']['face']),
                  size: Number(record['font']['size']),
                  weight: Number(record['font']['weight']),
                  italic: Boolean(record['font']['italic']),
                  ...(record['font']['underline'] === true ? { underline: true } : {}),
                  ...(record['font']['strikeout'] === true ? { strikeout: true } : {}),
                  ...(typeof record['font']['charset'] === 'number'
                    ? { charset: record['font']['charset'] }
                    : {}),
                },
              }
            : {}),
          ...(record['alignment'] === 'left' ||
          record['alignment'] === 'center' ||
          record['alignment'] === 'right'
            ? { alignment: record['alignment'] }
            : {}),
          ...(record['verticalAlignment'] === 'top' ||
          record['verticalAlignment'] === 'center' ||
          record['verticalAlignment'] === 'bottom'
            ? { verticalAlignment: record['verticalAlignment'] }
            : {}),
          ...(typeof record['sourceType'] === 'string'
            ? { sourceType: record['sourceType'] }
            : {}),
          ...(typeof record['initialValue'] === 'number'
            ? { initialValue: record['initialValue'] }
            : {}),
          ...(typeof record['counterMinimum'] === 'number'
            ? { counterMinimum: record['counterMinimum'] }
            : {}),
          ...(typeof record['counterMaximum'] === 'number'
            ? { counterMaximum: record['counterMaximum'] }
            : {}),
          ...(answersByDefinition.has(definitionIndex)
            ? { answers: answersByDefinition.get(definitionIndex)! }
            : {}),
        };
      }
      const extras = definitionExtras.get(definitionIndex) ?? {};
      if (record['kind'] === 'empty') {
        return {
          id: String(record['id']),
          kind: 'empty' as const,
          name: String(record['name']),
          sourceType: String(record['sourceType']),
          ...(Array.isArray(record['alterableValues'])
            ? { alterableValues: record['alterableValues'] as readonly number[] }
            : {}),
          ...extras,
        };
      }
      return {
        id: String(record['id']),
        kind: 'active' as const,
        name: String(record['name']),
        assetId: String(record['assetId']),
        origin: record['origin'] as Vec2,
        actionPoint: record['actionPoint'] as Vec2,
        frameIndex: Number(record['frameIndex']),
        ...(Array.isArray(record['alterableValues'])
          ? { alterableValues: record['alterableValues'] as readonly number[] }
          : {}),
        ...(animationsByDefinition.has(definitionIndex)
          ? { animations: animationsByDefinition.get(definitionIndex) ?? [] }
          : {}),
        ...extras,
      };
    }),
    frames: frames.map((entry, framePosition) => {
      const record = entry as Record<string, unknown>;
      const layers = (record['layers'] as readonly Record<string, unknown>[]).map((layer) => ({
        id: String(layer['id']),
        index: Number(layer['index']),
        name: String(layer['name']),
        visible: Boolean(layer['visible']),
        scroll: layer['scroll'] as Vec2,
      }));
      const size = frameSizes.get(framePosition);
      return {
        id: String(record['id']),
        index: Number(record['index']),
        name: String(record['name']),
        ...(size === undefined ? {} : { size }),
        background: record['background'] as readonly [number, number, number],
        layers,
        ...(eventsByFrame.has(String(record['id']))
          ? { events: eventsByFrame.get(String(record['id'])) }
          : {}),
        ...(qualifiersByFrame.has(String(record['id']))
          ? { eventQualifiers: qualifiersByFrame.get(String(record['id'])) }
          : {}),
        ...(collisionMasksIncompleteByFrame.get(String(record['id'])) === true
          ? { collisionMasksIncomplete: true }
          : {}),
        ...(fadeInByFrame.has(String(record['id']))
          ? { fadeIn: fadeInByFrame.get(String(record['id']))! }
          : {}),
        ...(fadeOutByFrame.has(String(record['id']))
          ? { fadeOut: fadeOutByFrame.get(String(record['id']))! }
          : {}),
        ...(titleInWindowByFrame.get(String(record['id'])) === true
          ? { showTitleInWindow: true }
          : {}),
        ...(excludesGlobalEventsByFrame.get(String(record['id'])) === true
          ? { excludesGlobalEvents: true }
          : {}),
      };
    }),
    instances: instances.map((entry) => {
      const record = entry as Record<string, unknown>;
      return {
        id: String(record['id']),
        definitionId: String(record['definitionId']),
        frameId: String(record['frameId']),
        layerId: String(record['layerId']),
        position: record['position'] as Vec2,
        drawOrder: Number(record['drawOrder']),
        ...(record['originOverride'] === undefined
          ? {}
          : { originOverride: record['originOverride'] as Vec2 }),
        ...(record['visible'] === undefined ? {} : { visible: Boolean(record['visible']) }),
      };
    }),
  };

  return { ok: true, ir, issues: [] };
}
