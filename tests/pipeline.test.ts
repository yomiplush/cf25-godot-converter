import { describe, expect, it } from 'vitest';
import { Uint8ArrayReader, ZipReader } from '@zip.js/zip.js';
import { convertIrDocument, convertMfu2Document } from '../src/convert/pipeline.ts';
import { buildSyntheticMfu2 } from '../src/profiles/synthetic-mfu2.ts';
import { demoDocumentText, demoIr, mfu2EventAreaSetVar, mfu2EventAreaUnsupported } from './helpers.ts';

async function convert(text = demoDocumentText()) {
  const outcome = await convertIrDocument(text, { demo: true });
  if (!outcome.ok) throw new Error(`conversion failed: ${JSON.stringify(outcome.issues)}`);
  return outcome;
}

describe('convertIrDocument', () => {
  it('runs the whole chain and reports what is not verified', async () => {
    const result = await convert();
    expect(result.counts).toEqual({
      frames: 1,
      definitions: 1,
      instances: 2,
      assets: 1,
      transparentPixels: 0,
    });
    expect(result.verification.godot).toBe('not-run');
    expect(result.issues.map((entry) => entry.code)).not.toContain('I_UNCHECKED_IN_GODOT');
    expect(result.files.some((file) => file.path === 'report/summary.md')).toBe(true);
    expect(result.files.some((file) => file.path === 'README-ja.md')).toBe(true);
  });

  it('produces a ZIP containing the game, the report and the readme', async () => {
    const result = await convert();
    const reader = new ZipReader(new Uint8ArrayReader(result.zip));
    const names = (await reader.getEntries()).map((entry) => entry.filename).sort();
    await reader.close();
    expect(names).toEqual([
      'README-ja.md',
      'game/assets/images/a_0001.png',
      'game/frames/f_0002.tscn',
      'game/main.tscn',
      'game/objects/o_0001.tscn',
      'game/project.godot',
      'report/issues.json',
      'report/items.json',
      'report/source-map.json',
      'report/summary.md',
    ]);
  });

  it('is reproducible: same input, same ZIP bytes', async () => {
    const first = await convert();
    const second = await convert();
    expect([...first.zip]).toEqual([...second.zip]);
  });

  it('writes no absolute paths or timestamps into the report', async () => {
    const result = await convert();
    const summary = new TextDecoder().decode(
      result.files.find((file) => file.path === 'report/items.json')!.bytes,
    );
    expect(summary).not.toMatch(/\/home\//);
    expect(summary).not.toMatch(/20\d\d-\d\d-\d\dT/);
  });

  it('returns issues instead of throwing for an invalid document', async () => {
    const outcome = await convertIrDocument('{"schemaVersion": 99}', { demo: true });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.issues.map((entry) => entry.code)).toEqual(['E_IR_VERSION_UNSUPPORTED']);
  });

  it('stops when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const outcome = await convertIrDocument(demoDocumentText(), { demo: true, signal: controller.signal });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.issues.map((entry) => entry.code)).toEqual(['E_CANCELED']);
  });

  it('reports progress stages in order', async () => {
    const stages: string[] = [];
    const outcome = await convertIrDocument(demoDocumentText(), {
      demo: true,
      onProgress: (event) => {
        if (stages.at(-1) !== event.stage) stages.push(event.stage);
      },
    });
    expect(outcome.ok).toBe(true);
    expect(stages).toEqual(['validate', 'assets', 'scenes', 'report', 'zip']);
  });

  it('records the demo marker', async () => {
    const result = await convert();
    expect(result.demo).toBe(true);
    const items = JSON.parse(
      new TextDecoder().decode(result.files.find((file) => file.path === 'report/items.json')!.bytes),
    ) as { source: { kind: string } };
    expect(items.source.kind).toBe('demo');
  });

  it('keeps the IR count in the report consistent with the fixture', () => {
    const ir = demoIr();
    expect(ir.frames).toHaveLength(1);
  });
});

describe('convertMfu2Document', () => {
  it('converts the documented part of an MFU2 file and says it is partial', async () => {
    const outcome = await convertMfu2Document(
      buildSyntheticMfu2({
        frames: [
          {
            name: 'イベント付き',
            width: 320,
            height: 240,
            background: [24, 28, 36, 255] as const,
            layers: [
              { name: '背景と個体', flags: 0x01, scroll: [1, 1] as const },
              { name: 'UI', flags: 0x01, scroll: [0, 0] as const },
            ],
            eventsBytes: new Uint8Array([0, 0, 0, 0]),
          },
        ],
      }),
      { demo: false },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.partial).toBe(true);
    expect(outcome.counts.frames).toBe(1);
    expect(outcome.issues.map((entry) => entry.code)).toContain('W_EVENTS_NOT_EXECUTED');
    expect(outcome.issues.map((entry) => entry.code)).not.toContain('W_UNSUPPORTED_ELEMENT');
    const frame = outcome.files.find((file) => file.path === 'game/frames/f_0001.tscn');
    expect(frame).toBeDefined();
    const text = new TextDecoder().decode(frame?.bytes ?? new Uint8Array());
    expect(text).toContain('Layer_0001');
    expect(text).toContain('Layer_0002');
  });

  it('executes a supported event line instead of warning that every event is dead', async () => {
    const outcome = await convertMfu2Document(
      buildSyntheticMfu2({
        frames: [
          {
            name: 'events',
            width: 320,
            height: 240,
            background: [0, 0, 0, 255] as const,
            layers: [],
            objects: [{ kind: 'active' as const, handle: 1, name: 'Logic' }],
            instances: [{ objectHandle: 1, x: 4, y: 8 }],
            eventsBytes: mfu2EventAreaSetVar(),
          },
        ],
      }),
      { demo: false },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.issues.map((entry) => entry.code)).not.toContain('W_EVENTS_NOT_EXECUTED');
    expect(outcome.issues.map((entry) => entry.code)).not.toContain('W_EVENT_ACTION_UNSUPPORTED');
    expect(outcome.files.some((file) => file.path === 'game/runtime/event_runtime.gd')).toBe(true);
    const data = JSON.parse(
      new TextDecoder().decode(
        outcome.files.find((file) => file.path === 'game/custom/events/events.json')?.bytes ??
          new Uint8Array(),
      ),
    ) as {
      frames: {
        program: {
          actions: { kind: string; value: number }[];
        }[];
      }[];
    };
    expect(data.frames).toHaveLength(1);
    expect(data.frames[0]?.program[0]?.actions[0]).toMatchObject({ kind: 'setVar', value: 1 });
  });

  it('reports unsupported conditions and actions per frame and says when nothing runs', async () => {
    const outcome = await convertMfu2Document(
      buildSyntheticMfu2({
        frames: [
          {
            name: 'unsupported',
            width: 320,
            height: 240,
            background: [0, 0, 0, 255] as const,
            layers: [],
            objects: [{ kind: 'active' as const, handle: 1, name: 'Logic' }],
            instances: [{ objectHandle: 1, x: 4, y: 8 }],
            eventsBytes: mfu2EventAreaUnsupported(),
          },
        ],
      }),
      { demo: false },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const conditionIssue = outcome.issues.find(
      (entry) => entry.code === 'W_EVENT_CONDITION_UNSUPPORTED',
    );
    const actionIssue = outcome.issues.find((entry) => entry.code === 'W_EVENT_ACTION_UNSUPPORTED');
    expect(conditionIssue?.params).toMatchObject({
      objectType: 2,
      id: -12,
      count: 1,
      reason: 'not-implemented',
    });
    expect(actionIssue?.params).toMatchObject({
      objectType: -2,
      id: 0,
      count: 1,
      reason: 'parameters',
    });
    expect(outcome.issues.find((entry) => entry.code === 'W_EVENTS_NOT_EXECUTED')?.params).toEqual({
      count: 1,
    });
    expect(outcome.files.some((file) => file.path === 'game/custom/events/events.json')).toBe(false);
  });

  it('writes event execution statistics into report/events.json', async () => {
    const outcome = await convertMfu2Document(
      buildSyntheticMfu2({
        frames: [
          {
            name: 'events',
            width: 320,
            height: 240,
            background: [0, 0, 0, 255] as const,
            layers: [],
            objects: [{ kind: 'active' as const, handle: 1, name: 'Logic' }],
            instances: [{ objectHandle: 1, x: 4, y: 8 }],
            eventsBytes: mfu2EventAreaSetVar(),
          },
        ],
      }),
      { demo: false },
    );
    if (!outcome.ok) throw new Error('conversion failed');
    const report = JSON.parse(
      new TextDecoder().decode(
        outcome.files.find((file) => file.path === 'report/events.json')?.bytes ?? new Uint8Array(),
      ),
    ) as {
      totals: { eventLines: number; executableLines: number; supportedConditionOccurrences: number };
      frames: {
        eventsRead: boolean;
        events: { actions: { supported: boolean }[] }[];
      }[];
    };
    expect(report.totals).toMatchObject({
      eventLines: 1,
      executableLines: 1,
      supportedConditionOccurrences: 1,
    });
    expect(report.frames[0]?.eventsRead).toBe(true);
    expect(report.frames[0]?.events[0]?.actions[0]?.supported).toBe(true);
  });

  it('writes the MFU2 frames and layers into the report', async () => {
    const outcome = await convertMfu2Document(buildSyntheticMfu2(), { demo: false });
    if (!outcome.ok) throw new Error('conversion failed');
    const summary = new TextDecoder().decode(
      outcome.files.find((file) => file.path === 'report/summary.md')?.bytes ?? new Uint8Array(),
    );
    expect(summary).toContain('ステージ 1');
    expect(summary).toContain('部分');
  });

  it('converts a huge frame without allocating a preview bitmap', async () => {
    const outcome = await convertMfu2Document(
      buildSyntheticMfu2({
        frames: [
          {
            handle: 1,
            name: 'huge',
            width: 9000,
            height: 29728,
            background: [0, 0, 0, 255] as const,
            layers: [],
          },
        ],
      }),
      { demo: false },
    );
    if (!outcome.ok) throw new Error('conversion failed');
    expect(outcome.preview).toBeNull();
    const notice = outcome.issues.find((entry) => entry.code === 'I_PREVIEW_SKIPPED');
    expect(notice?.params).toMatchObject({
      width: 9000,
      height: 29728,
      pixels: 9000 * 29728,
    });
    const scene = new TextDecoder().decode(
      outcome.files.find((file) => file.path === 'game/frames/f_0001.tscn')?.bytes ?? new Uint8Array(),
    );
    expect(scene).toContain('9000');
    expect(scene).toContain('29728');
    expect(outcome.counts.frames).toBe(1);
  });

  it('refuses bytes that are not an MFU2 container', async () => {
    const outcome = await convertMfu2Document(new TextEncoder().encode('not a project'), { demo: false });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.issues.map((entry) => entry.code)).toContain('E_PROFILE_UNKNOWN');
  });
});
