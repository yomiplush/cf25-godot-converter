import { describe, expect, it } from 'vitest';
import { parseIrDocument, validateIr } from '../src/ir/validate.ts';
import { analyzeProjectEvents } from '../src/events/semantics.ts';
import { demoDocument, demoDocumentText, demoIr, eventDocument } from './helpers.ts';

function withPatch(mutate: (document: Record<string, unknown>) => void): Record<string, unknown> {
  const document = demoDocument();
  mutate(document);
  return document;
}

function codesOf(document: unknown): string[] {
  return validateIr(document).issues.map((entry) => entry.code);
}

describe('demo fixture', () => {
  it('validates', () => {
    const result = validateIr(demoDocument());
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.ir?.frames).toHaveLength(1);
    expect(result.ir?.instances).toHaveLength(2);
  });

  it('keeps the identifiers from the design document', () => {
    const ir = demoIr();
    expect(ir.instances[0]?.id).toBe('frame:2/instance:17');
    expect(ir.instances[0]?.position).toEqual([120, 64]);
    const definition = ir.definitions[0];
    expect(definition?.kind).toBe('active');
    if (definition?.kind === 'active') {
      expect(definition.origin).toEqual([8, 16]);
      expect(definition.actionPoint).toEqual([22, 10]);
    }
  });

  it('parses from text', () => {
    const result = parseIrDocument(demoDocumentText());
    expect(result.ok).toBe(true);
  });

  it('accepts frame events and their resolved target definitions', () => {
    const result = validateIr(eventDocument());
    expect(result.issues).toEqual([]);
    const frame = result.ir?.frames[0];
    expect(frame?.events).toHaveLength(16);
    expect(frame?.events?.[0]?.actions[0]?.targetDefinitionId).toBe('object:8');
    expect(frame?.events?.[0]?.conditions[0]?.parameters).toEqual([]);
  });

  it('accepts an empty placeholder definition', () => {
    const document = withPatch((entry) => {
      const definitions = entry['definitions'] as Record<string, unknown>[];
      definitions.push({
        id: 'object:empty',
        kind: 'empty',
        name: 'Ini',
        sourceType: 'type-32',
      });
    });
    const result = validateIr(document);
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.ir?.definitions.find((definition) => definition.id === 'object:empty')).toEqual({
      id: 'object:empty',
      kind: 'empty',
      name: 'Ini',
      sourceType: 'type-32',
    });
  });

  it('accepts Active animation data and checks frame asset references', () => {
    const document = eventDocument();
    const definitions = document['definitions'] as Record<string, unknown>[];
    const animations = definitions[0]?.['animations'] as Record<string, unknown>[];
    const directions = animations?.[0]?.['directions'] as Record<string, unknown>[];
    const frames = directions?.[0]?.['frames'] as string[];
    if (frames !== undefined) frames[0] = 'image:99';
    expect(codesOf(document)).toContain('E_UNRESOLVED_REFERENCE');
  });

  it('rejects out-of-range animation speeds and directions while allowing empty names', () => {
    const document = eventDocument();
    const definitions = document['definitions'] as Record<string, unknown>[];
    const animations = definitions[0]?.['animations'] as Record<string, unknown>[];
    const direction = animations?.[0]?.['directions'] as Record<string, unknown>[] | undefined;
    if (direction?.[0] !== undefined) {
      direction[0]['minSpeed'] = 101;
      direction[0]['direction'] = 32;
    }
    const codes = codesOf(document);
    expect(codes.filter((code) => code === 'E_IR_INVALID').length).toBeGreaterThanOrEqual(2);
    // Animation names are allowed to be empty in Fusion; this must stay valid.
    const emptyName = eventDocument();
    const emptyDefinitions = emptyName['definitions'] as Record<string, unknown>[];
    const emptyAnimations = emptyDefinitions[0]?.['animations'] as Record<string, unknown>[];
    if (emptyAnimations?.[0] !== undefined) emptyAnimations[0]['name'] = '';
    expect(codesOf(emptyName)).toEqual([]);
  });
});

describe('validation failures', () => {
  it('refuses malformed JSON with a code, not an exception', () => {
    const result = parseIrDocument('{ not json');
    expect(result.ok).toBe(false);
    expect(result.issues.map((entry) => entry.code)).toEqual(['E_IR_INVALID']);
  });

  it('refuses another schema version', () => {
    const document = withPatch((entry) => {
      entry['schemaVersion'] = 2;
    });
    expect(codesOf(document)).toEqual(['E_IR_VERSION_UNSUPPORTED']);
  });

  it('reports duplicate instance ids', () => {
    const document = withPatch((entry) => {
      const instances = entry['instances'] as Record<string, unknown>[];
      const first = instances[0];
      const second = instances[1];
      if (first !== undefined && second !== undefined) second['id'] = first['id'];
    });
    expect(codesOf(document)).toContain('E_DUPLICATE_ID');
  });

  it('reports an instance pointing at a missing definition', () => {
    const document = withPatch((entry) => {
      const instances = entry['instances'] as Record<string, unknown>[];
      if (instances[0] !== undefined) instances[0]['definitionId'] = 'object:99';
    });
    expect(codesOf(document)).toContain('E_UNRESOLVED_REFERENCE');
  });

  it('reports an event target definition that does not exist', () => {
    const document = eventDocument();
    const frames = document['frames'] as Record<string, unknown>[];
    const events = frames[0]?.['events'] as Record<string, unknown>[] | undefined;
    const actions = events?.[0]?.['actions'] as Record<string, unknown>[] | undefined;
    if (actions?.[0] !== undefined) actions[0]['targetDefinitionId'] = 'object:missing';
    expect(codesOf(document)).toContain('E_UNRESOLVED_REFERENCE');
  });

  it('rejects malformed event expression objects', () => {
    const document = eventDocument();
    const frames = document['frames'] as Record<string, unknown>[];
    const events = frames[0]?.['events'] as Record<string, unknown>[] | undefined;
    const actions = events?.[0]?.['actions'] as Record<string, unknown>[] | undefined;
    const parameters = actions?.[0]?.['parameters'] as Record<string, unknown>[] | undefined;
    const expressionParameter = parameters?.[1];
    const expressions = expressionParameter?.['expressions'] as Record<string, unknown>[] | undefined;
    if (expressions?.[0] !== undefined) expressions[0]['objectType'] = 'system';
    expect(codesOf(document)).toContain('E_IR_INVALID');
  });

  it('reports an instance on a layer of another frame', () => {
    const document = withPatch((entry) => {
      const instances = entry['instances'] as Record<string, unknown>[];
      if (instances[0] !== undefined) instances[0]['layerId'] = 'frame:2/layer:9';
    });
    expect(codesOf(document)).toContain('E_UNRESOLVED_REFERENCE');
  });

  it('rejects a non-numeric coordinate', () => {
    const document = withPatch((entry) => {
      const instances = entry['instances'] as Record<string, unknown>[];
      if (instances[0] !== undefined) instances[0]['position'] = ['120', 64];
    });
    expect(codesOf(document)).toContain('E_IR_INVALID');
  });

  it('rejects two frames with the same index, which would collide on disk', () => {
    const document = withPatch((entry) => {
      const frames = entry['frames'] as Record<string, unknown>[];
      const frame = frames[0];
      if (frame === undefined) return;
      frames.push({ ...frame, id: 'frame:3', index: frame['index'] });
    });
    expect(codesOf(document)).toContain('E_DUPLICATE_ID');
  });

  it('rejects two instances sharing a draw order inside one frame', () => {
    const document = withPatch((entry) => {
      const instances = entry['instances'] as Record<string, unknown>[];
      const first = instances[0];
      const second = instances[1];
      if (first !== undefined && second !== undefined) second['drawOrder'] = first['drawOrder'];
    });
    expect(codesOf(document)).toContain('E_IR_INVALID');
  });

  it('rejects an empty frame list', () => {
    const document = withPatch((entry) => {
      entry['frames'] = [];
    });
    expect(codesOf(document)).toContain('E_IR_INVALID');
  });

  it('rejects control characters smuggled into a name', () => {
    const document = withPatch((entry) => {
      entry['title'] = 'bad\u0000title';
    });
    expect(codesOf(document)).toContain('E_IR_INVALID');
  });

  it('rejects an unsupported asset source instead of pretending', () => {
    const document = withPatch((entry) => {
      const assets = entry['assets'] as Record<string, unknown>[];
      if (assets[0] !== undefined) assets[0]['source'] = { kind: 'rgba8', ref: 'b:1' };
    });
    expect(codesOf(document)).toContain('E_ASSET_UNSUPPORTED');
  });

  it('rejects an unsupported definition kind', () => {
    const document = withPatch((entry) => {
      const definitions = entry['definitions'] as Record<string, unknown>[];
      if (definitions[0] !== undefined) definitions[0]['kind'] = 'text';
    });
    expect(codesOf(document)).toContain('E_IR_INVALID');
  });

  it('requires the original type on an empty placeholder definition', () => {
    const document = withPatch((entry) => {
      const definitions = entry['definitions'] as Record<string, unknown>[];
      definitions.push({ id: 'object:empty', kind: 'empty', name: 'Ini' });
    });
    expect(codesOf(document)).toContain('E_IR_INVALID');
  });
});

describe('project-level global events', () => {
  it('validates and analyzes globalEvents on an IR document', () => {
    const document = withPatch((entry) => {
      entry['globalEvents'] = {
        events: [
          {
            id: 'global/event:1',
            index: 1,
            flags: 0,
            level: 0,
            conditions: [{ objectType: -1, id: -1, flags: 0, parameterCount: 0, parameters: [] }],
            actions: [{ objectType: -6, id: 0, flags: 0, parameterCount: 0, parameters: [] }],
          },
        ],
        eventObjects: [
          {
            handle: 0,
            objectType: 2,
            itemType: 2,
            name: 'Logic',
            typeName: 'sprite',
          },
        ],
        tags: ['KLBE', 'DAEH', 'STVE', 'SJBO', '!DNE'],
      };
    });
    const result = validateIr(document);
    expect(result.ok).toBe(true);
    expect(result.ir?.globalEvents?.events).toHaveLength(1);
    expect(result.ir?.globalEvents?.eventObjects[0]?.name).toBe('Logic');
    const analysis = analyzeProjectEvents(result.ir!);
    expect(analysis.global?.stats).toMatchObject({ eventLines: 1, executableLines: 1 });
  });
});

describe('frame size limits', () => {
  it('accepts the large frame dimensions real projects use', () => {
    const document = withPatch((entry) => {
      entry['frameSize'] = { width: 9000, height: 29728 };
    });
    const result = validateIr(document);
    expect(result.ok).toBe(true);
    expect(result.ir?.frameSize).toEqual({ width: 9000, height: 29728 });
  });

  it('keeps a per-frame size and rejects sizes beyond the limit', () => {
    const document = withPatch((entry) => {
      const frames = entry['frames'] as Record<string, unknown>[];
      frames[0]!['size'] = { width: 62400, height: 3700 };
    });
    const result = validateIr(document);
    expect(result.ok).toBe(true);
    expect(result.ir?.frames[0]?.size).toEqual({ width: 62400, height: 3700 });

    const tooWide = withPatch((entry) => {
      entry['frameSize'] = { width: 2_000_000, height: 1 };
    });
    expect(validateIr(tooWide).issues.map((issue) => issue.code)).toContain('E_IR_INVALID');

    const tooManyPixels = withPatch((entry) => {
      entry['frameSize'] = { width: 1_000_000, height: 1_000_000 };
      const frames = entry['frames'] as Record<string, unknown>[];
      frames[0]!['size'] = { width: 1_000_000, height: 1_000_001 };
    });
    expect(codesOf(tooManyPixels)).toContain('E_IR_INVALID');
  });
});
