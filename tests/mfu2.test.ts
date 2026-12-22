import { describe, expect, it } from 'vitest';
import { readMfu2 } from '../src/profiles/mfu2.ts';
import { decodeMfaImage } from '../src/profiles/mfu2-images.ts';
import { mfu2ToConversion } from '../src/profiles/mfu2-ir.ts';
import { buildSyntheticMfu2 } from '../src/profiles/synthetic-mfu2.ts';
import { readEventBlock } from '../src/profiles/mfu2-events.ts';
import { actionName, conditionName } from '../src/profiles/mfu2-event-names.ts';
import { inspectPrefix } from '../src/profiles/detect.ts';

describe('container identification', () => {
  it('recognises the documented MFU2 magic', () => {
    expect(inspectPrefix(buildSyntheticMfu2()).kind).toBe('mfa');
  });

  it('does not accept the old MMF2 magic the reference parser assumed', () => {
    const info = inspectPrefix(new TextEncoder().encode('MMF2....'));
    expect(info.kind).toBe('unknown');
    expect(info.legacyMagic).toBe('MMF2');
  });

  it('ignores a JSON document', () => {
    expect(inspectPrefix(new TextEncoder().encode('  {"a":1}')).kind).toBe('demo-json');
  });
});

describe('readMfu2', () => {
  it('reads the documented header and project settings', () => {
    const read = readMfu2(buildSyntheticMfu2({ name: 'デモ計画', editorBuild: 296 }));
    const project = read.project;
    expect(project).not.toBeNull();
    expect(project?.header.name).toBe('デモ計画');
    expect(project?.header.editorBuild).toBe(296);
    expect(project?.header.language).toBe(1041);
    expect(project?.app.frameRate).toBe(60);
    expect(project?.app.initialLives).toBe(3);
    expect(project?.stage).toBe('complete');
  });

  it('reads ASCII strings when the unicode flag is clear', () => {
    const read = readMfu2(buildSyntheticMfu2({ name: 'ascii name', unicodeStrings: false }));
    expect(read.project?.header.name).toBe('ascii name');
  });

  it('reads images with their documented geometry', () => {
    const read = readMfu2(buildSyntheticMfu2({ imageWidth: 16, imageHeight: 8 }));
    const image = read.project?.banks.images[0];
    expect(image?.width).toBe(16);
    expect(image?.height).toBe(8);
    expect(image?.format).toBe(8);
    expect(image?.hotspot).toEqual([4, 6]);
    expect(image?.actionPoint).toEqual([10, 2]);
    expect(image?.decodable).toBe(true);
  });

  it('decodes an uncompressed RGBA8888 image', () => {
    const bytes = buildSyntheticMfu2({ imageWidth: 16, imageHeight: 16 });
    const image = readMfu2(bytes).project?.banks.images[0];
    if (image === undefined) throw new Error('image missing');
    const decoded = decodeMfaImage(bytes, image);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.image.data.length).toBe(16 * 16 * 4);
    expect([...decoded.image.data.subarray(0, 4)]).toEqual([0x2f, 0x6f, 0x4f, 255]);
    // The checker cell is 4x4, so the next cell is the lighter colour.
    expect([...decoded.image.data.subarray(16, 20)]).toEqual([0x8f, 0xd6, 0xa8, 255]);
  });

  it('reads frames, sizes, backgrounds and layers', () => {
    const read = readMfu2(buildSyntheticMfu2());
    const frame = read.project?.frames[0];
    expect(frame?.name).toBe('ステージ 1');
    expect(frame?.width).toBe(320);
    expect(frame?.height).toBe(240);
    expect(frame?.background).toEqual([24, 28, 36, 255]);
    expect(frame?.layers.map((layer) => layer.name)).toEqual(['背景と個体', 'UI']);
    expect(frame?.layers[1]?.scroll).toEqual([0, 0]);
  });

  it('reads global values', () => {
    const read = readMfu2(
      buildSyntheticMfu2({
        globalValues: [
          { name: 'スコア', type: 0, value: 42 },
          { name: '名前', type: 2, value: 'ゆに' },
        ],
      }),
    );
    expect(read.project?.globals.values).toEqual([
      { name: 'スコア', kind: 'int', value: 42 },
      { name: '名前', kind: 'string', value: 'ゆに' },
    ]);
  });

  it('marks objects as unsupported rather than guessing the chunk layout', () => {
    const bytes = buildSyntheticMfu2();
    const project = readMfu2(bytes).project;
    const warning = project?.issues.find((entry) => entry.code === 'W_UNSUPPORTED_ELEMENT');
    expect(warning?.params?.['element']).toBe('events-preserved-not-executed');
    // This synthetic file ends exactly where the documented frame prefix ends,
    // so there is nothing left over to report.
    expect(project?.unparsed).toBeNull();
  });

  it('reports leftover bytes when the file continues past the documented part', () => {
    const base = buildSyntheticMfu2();
    const bytes = new Uint8Array(base.length + 32);
    bytes.set(base);
    const project = readMfu2(bytes).project;
    expect(project?.unparsed).toEqual({
      offset: base.length,
      length: 32,
      reason: 'events and frame chunks (not parsed)',
    });
  });

  it('handles several frames', () => {
    const frames = [
      { name: 'A', width: 320, height: 240, background: [0, 0, 0, 255] as const, layers: [] },
      {
        name: 'B',
        width: 640,
        height: 480,
        background: [10, 20, 30, 255] as const,
        layers: [{ name: 'L', flags: 0x08, scroll: [1, 1] as const }],
      },
    ];
    const read = readMfu2(buildSyntheticMfu2({ frames }));
    expect(read.project?.frames.map((frame) => frame.name)).toEqual(['A', 'B']);
    expect(read.project?.frames[1]?.width).toBe(640);
    expect(read.project?.frames[1]?.layers[0]?.hiddenAtStart).toBe(true);
  });

  it('never throws on truncated input, and says where it stopped', () => {
    const bytes = buildSyntheticMfu2();
    for (const length of [0, 1, 3, 4, 8, 24, 100, 400, 1200, bytes.length - 1]) {
      const read = readMfu2(bytes.subarray(0, length));
      if (length < 4) {
        expect(read.project).toBeNull();
      } else if (read.project !== null) {
        expect(['header', 'preview', 'banks', 'project', 'installer', 'globals', 'extensions', 'qualifiers', 'frames']).toContain(
          read.project.stage,
        );
      }
    }
  });

  it('rejects a corrupted bank header instead of resynchronising', () => {
    const bytes = buildSyntheticMfu2();
    const text = new TextEncoder().encode('APMS');
    const index = findBytes(bytes, text);
    expect(index).toBeGreaterThan(0);
    bytes[index] = 0x58;
    const read = readMfu2(bytes);
    expect(read.issues.map((entry) => entry.code)).toContain('E_PROFILE_UNKNOWN');
  });
});

describe('mfu2ToConversion', () => {
  it('keeps frames, per-frame sizes, backgrounds and layers', () => {
    const bytes = buildSyntheticMfu2();
    const project = readMfu2(bytes).project;
    if (project === null) throw new Error('project missing');
    const ir = mfu2ToConversion(bytes, project)?.ir;
    expect(ir?.frames).toHaveLength(1);
    expect(ir?.frames[0]?.size).toEqual({ width: 320, height: 240 });
    expect(ir?.frames[0]?.background).toEqual([24, 28, 36]);
    expect(ir?.frames[0]?.layers[0]?.visible).toBe(true);
    // Objects are not reachable yet, and the IR says so by being empty.
    expect(ir?.definitions).toEqual([]);
    expect(ir?.instances).toEqual([]);
  });
});

function findBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let index = 0; index + needle.length <= haystack.length; index += 1) {
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[index + offset] !== needle[offset]) continue outer;
    }
    return index;
  }
  return -1;
}

describe('readEventBlock', () => {
  function eventBlock(): Uint8Array {
    const condition = 16;
    const action = 14;
    const eventSize = 14 + condition + action;
    const buffer = new Uint8Array(4 + 8 + eventSize);
    const view = new DataView(buffer.buffer);
    buffer.set([0x06, 0x04, 0x00, 0x00], 0);
    buffer.set([0x45, 0x76, 0x74, 0x73], 4); // Evts
    view.setUint32(8, eventSize, true);
    const start = 12;
    view.setInt16(start, -eventSize, true);
    buffer[start + 2] = 1; // conditions
    buffer[start + 3] = 1; // actions
    view.setUint16(start + 4, 0, true);
    const condStart = start + 14;
    view.setUint16(condStart, condition, true);
    view.setInt16(condStart + 2, -1, true);
    view.setInt16(condStart + 4, -11, true); // ENDGROUP
    buffer[condStart + 12] = 1; // parameter count
    const actionStart = condStart + condition;
    view.setUint16(actionStart, action, true);
    view.setInt16(actionStart + 2, -1, true);
    view.setInt16(actionStart + 4, 3, true);
    buffer[actionStart + 12] = 2;
    return buffer;
  }

  function parameterRecord(code: number, payload: Uint8Array): Uint8Array {
    const record = new Uint8Array(4 + payload.length);
    const view = new DataView(record.buffer);
    view.setUint16(0, record.length, true);
    view.setUint16(2, code, true);
    record.set(payload, 4);
    return record;
  }

  function longExpression(value: number): Uint8Array {
    const expression = new Uint8Array(10);
    const view = new DataView(expression.buffer);
    view.setInt16(0, -1, true);
    view.setInt16(2, 0, true);
    view.setUint16(4, 10, true);
    view.setInt32(6, value, true);
    return expression;
  }

  function expressionParameter(
    code: number,
    comparison: number,
    ...expressions: readonly Uint8Array[]
  ): Uint8Array {
    const length = 2 + expressions.reduce((sum, expression) => sum + expression.length, 0) + 4;
    const payload = new Uint8Array(length);
    const view = new DataView(payload.buffer);
    view.setInt16(0, comparison, true);
    let cursor = 2;
    for (const expression of expressions) {
      payload.set(expression, cursor);
      cursor += expression.length;
    }
    return parameterRecord(code, payload); // trailing 4 bytes are the (0, 0) terminator
  }

  function eventBlockWithTails(conditionTail: Uint8Array, actionTail: Uint8Array): Uint8Array {
    const condition = 16 + conditionTail.length;
    const action = 14 + actionTail.length;
    const eventSize = 14 + condition + action;
    const buffer = new Uint8Array(4 + 8 + eventSize);
    const view = new DataView(buffer.buffer);
    buffer.set([0x06, 0x04, 0x00, 0x00], 0);
    buffer.set([0x45, 0x76, 0x74, 0x73], 4); // Evts
    view.setUint32(8, eventSize, true);
    const start = 12;
    view.setInt16(start, -eventSize, true);
    buffer[start + 2] = 1; // conditions
    buffer[start + 3] = 1; // actions
    view.setUint16(start + 4, 0, true);
    const condStart = start + 14;
    view.setUint16(condStart, condition, true);
    view.setInt16(condStart + 2, -1, true);
    view.setInt16(condStart + 4, -11, true); // ENDGROUP
    buffer[condStart + 12] = 1; // parameter count
    buffer.set(conditionTail, condStart + 16);
    const actionStart = condStart + condition;
    view.setUint16(actionStart, action, true);
    view.setInt16(actionStart + 2, -1, true);
    view.setInt16(actionStart + 4, 3, true);
    buffer[actionStart + 12] = 1;
    buffer.set(actionTail, actionStart + 14);
    return buffer;
  }

  it('reads tags and event identifiers without decoding parameters', () => {
    const buffer = eventBlock();
    const result = readEventBlock(buffer, 0, buffer.length);
    expect(result.tags).toEqual(['Evts']);
    expect(result.truncated).toBe(false);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]?.conditions[0]).toEqual({
      objectType: -1,
      id: -11,
      flags: 0,
      parameterCount: 1,
    });
    expect(result.events[0]?.actions[0]).toMatchObject({ objectType: -1, id: 3, parameterCount: 2 });
  });

  it('decodes CExpression identifiers and integer literals', () => {
    const activeExpression = new Uint8Array(10);
    const activeView = new DataView(activeExpression.buffer);
    activeView.setInt16(0, 2, true);
    activeView.setInt16(2, 11, true);
    activeView.setUint16(4, 10, true);
    activeView.setUint16(6, 5, true); // objectInfo
    activeView.setUint16(8, 6, true); // objectInfoList

    const buffer = eventBlockWithTails(
      expressionParameter(23, 3, longExpression(42)),
      expressionParameter(22, 0, longExpression(7), activeExpression),
    );
    const result = readEventBlock(buffer, 0, buffer.length);
    expect(result.events[0]?.conditions[0]?.parameters).toEqual([
      {
        code: 23,
        comparison: 3,
        expressions: [{ objectType: -1, id: 0, dataSize: 10, value: 42 }],
      },
    ]);
    expect(result.events[0]?.conditions[0]?.parametersTruncated).toBe(false);
    expect(result.events[0]?.actions[0]?.parameters).toEqual([
      {
        code: 22,
        comparison: 0,
        expressions: [
          { objectType: -1, id: 0, dataSize: 10, value: 7 },
          { objectType: 2, id: 11, dataSize: 10, objectInfo: 5, objectInfoList: 6 },
        ],
      },
    ]);
    expect(result.events[0]?.actions[0]?.parametersTruncated).toBe(false);
  });

  it('stops cleanly when an expression runs past its parameter', () => {
    const broken = longExpression(1);
    new DataView(broken.buffer).setUint16(4, 100, true); // dataSize past the parameter
    const buffer = eventBlockWithTails(
      expressionParameter(23, 0, broken),
      expressionParameter(22, 0, longExpression(7)),
    );
    const result = readEventBlock(buffer, 0, buffer.length);
    expect(result.events[0]?.conditions[0]).toMatchObject({
      objectType: -1,
      id: -11,
      parametersTruncated: true,
      parameters: [{ code: 23, comparison: 0, expressions: [] }],
    });
  });

  it('stops instead of guessing when a record runs past the block', () => {
    const buffer = eventBlock();
    const view = new DataView(buffer.buffer);
    view.setUint32(8, 4, true); // claim four bytes, not enough for one event
    const result = readEventBlock(buffer, 0, buffer.length);
    expect(result.events).toHaveLength(0);
    expect(result.truncated).toBe(true);
  });
});

describe('event name table', () => {
  it('names the documented built-in conditions and actions', () => {
    expect(conditionName(-1, -1)).toBe('ALWAYS');
    expect(conditionName(-1, -3)).toBe('COMPARE');
    expect(actionName(-1, 0)).toBe('SKIP');
    expect(actionName(-3, 7)).toBe('CDISPLAY');
  });

  it('leaves object-specific and unknown ids numeric', () => {
    expect(conditionName(2, -17)).toBeNull();
    expect(actionName(2, 2)).toBeNull();
    expect(conditionName(-1, -9999)).toBeNull();
  });
});
