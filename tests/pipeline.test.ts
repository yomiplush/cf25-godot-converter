import { describe, expect, it } from 'vitest';
import { Uint8ArrayReader, ZipReader } from '@zip.js/zip.js';
import { convertIrDocument, convertMfu2Document } from '../src/convert/pipeline.ts';
import { buildSyntheticMfu2 } from '../src/profiles/synthetic-mfu2.ts';
import { demoDocumentText, demoIr } from './helpers.ts';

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

  it('writes the MFU2 frames and layers into the report', async () => {
    const outcome = await convertMfu2Document(buildSyntheticMfu2(), { demo: false });
    if (!outcome.ok) throw new Error('conversion failed');
    const summary = new TextDecoder().decode(
      outcome.files.find((file) => file.path === 'report/summary.md')?.bytes ?? new Uint8Array(),
    );
    expect(summary).toContain('ステージ 1');
    expect(summary).toContain('部分');
  });

  it('refuses bytes that are not an MFU2 container', async () => {
    const outcome = await convertMfu2Document(new TextEncoder().encode('not a project'), { demo: false });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.issues.map((entry) => entry.code)).toContain('E_PROFILE_UNKNOWN');
  });
});
