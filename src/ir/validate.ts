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
import { IR_SCHEMA_VERSION, type ProjectIR, type Vec2 } from './types.ts';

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
  const frameSize = isRecord(rawFrameSize)
    ? {
        width: readInt(rawFrameSize['width'], collector, 'frameSize.width', 1, 8192),
        height: readInt(rawFrameSize['height'], collector, 'frameSize.height', 1, 8192),
      }
    : (collector.fail('E_IR_INVALID', { path: 'frameSize', expected: 'object' }, 'ir:frameSize'), null);
  const frameRate = readInt(document['frameRate'], collector, 'frameRate', 1, 240);
  const startFrame = readString(document['startFrame'], collector, 'startFrame', limitValue('maxPathBytes'));

  const assets = readArray(document['assets'], collector, 'assets') ?? [];
  const definitions = readArray(document['definitions'], collector, 'definitions') ?? [];
  const frames = readArray(document['frames'], collector, 'frames') ?? [];
  const instances = readArray(document['instances'], collector, 'instances') ?? [];

  const assetIds: string[] = [];
  for (const [index, entry] of assets.entries()) {
    const path = `assets[${index}]`;
    if (!isRecord(entry)) {
      collector.fail('E_IR_INVALID', { path, expected: 'object' }, `ir:${path}`);
      continue;
    }
    const assetId = readString(entry['id'], collector, `${path}.id`, 128);
    const kind = entry['kind'];
    if (kind !== 'image') {
      collector.fail('E_IR_INVALID', { path: `${path}.kind`, expected: 'image' }, `ir:${path}`);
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
    if (assetId !== null) assetIds.push(assetId);
  }

  const definitionIds: string[] = [];
  for (const [index, entry] of definitions.entries()) {
    const path = `definitions[${index}]`;
    if (!isRecord(entry)) {
      collector.fail('E_IR_INVALID', { path, expected: 'object' }, `ir:${path}`);
      continue;
    }
    const definitionId = readString(entry['id'], collector, `${path}.id`, 128);
    if (entry['kind'] === 'text') {
      readString(entry['name'], collector, `${path}.name`, limitValue('maxPathBytes'));
      readString(entry['text'], collector, `${path}.text`, limitValue('maxStringBytes'));
      readInt(entry['fontSize'], collector, `${path}.fontSize`, 1, 512);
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
    if (assetId !== null && !assetIds.includes(assetId)) {
      collector.fail('E_UNRESOLVED_REFERENCE', { path: `${path}.assetId`, target: assetId }, `ir:${path}`);
    }
    readVec2(entry['origin'], collector, `${path}.origin`);
    readVec2(entry['actionPoint'], collector, `${path}.actionPoint`);
    readInt(entry['frameIndex'], collector, `${path}.frameIndex`, 0, 1023);
    if (definitionId !== null) definitionIds.push(definitionId);
  }

  const frameIds: string[] = [];
  const frameIndexes = new Set<number>();
  const layerIdsByFrame = new Map<string, Set<string>>();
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

  checkUnique(assetIds, collector, 'assets');
  checkUnique(definitionIds, collector, 'definitions');
  checkUnique(frameIds, collector, 'frames');
  checkUnique(instanceIds, collector, 'instances');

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
    assets: assets.map((entry) => {
      const record = entry as Record<string, unknown>;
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
    definitions: definitions.map((entry) => {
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
        };
      }
      if (record['kind'] === 'empty') {
        return {
          id: String(record['id']),
          kind: 'empty' as const,
          name: String(record['name']),
          sourceType: String(record['sourceType']),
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
      };
    }),
    frames: frames.map((entry) => {
      const record = entry as Record<string, unknown>;
      const layers = (record['layers'] as readonly Record<string, unknown>[]).map((layer) => ({
        id: String(layer['id']),
        index: Number(layer['index']),
        name: String(layer['name']),
        visible: Boolean(layer['visible']),
        scroll: layer['scroll'] as Vec2,
      }));
      const size = record['size'];
      return {
        id: String(record['id']),
        index: Number(record['index']),
        name: String(record['name']),
        ...(size === undefined
          ? {}
          : { size: size as { width: number; height: number } }),
        background: record['background'] as readonly [number, number, number],
        layers,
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
