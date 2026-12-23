import { describe, expect, it } from 'vitest';
import { convertMfu2Document, type ConversionOutcome } from '../src/convert/pipeline.ts';
import { analyzeProjectEvents } from '../src/events/semantics.ts';
import { buildRuntimeMenuData } from '../src/godot/menu-data.ts';
import { mfu2ToConversion } from '../src/profiles/mfu2-ir.ts';
import { readMfu2 } from '../src/profiles/mfu2.ts';
import {
  buildSyntheticEventArea,
  buildSyntheticGlobalEventArea,
  buildSyntheticMfu2,
  type SyntheticFrame,
  type SyntheticObject,
} from '../src/profiles/synthetic-mfu2.ts';

type OkOutcome = Extract<ConversionOutcome, { ok: true }>;

function fileBytes(outcome: OkOutcome, path: string): Uint8Array {
  const file = outcome.files.find((entry) => entry.path === path);
  if (file === undefined) throw new Error(`missing generated file ${path}`);
  return file.bytes;
}

function fileText(outcome: OkOutcome, path: string): string {
  return new TextDecoder().decode(fileBytes(outcome, path));
}

function fileJson<T>(outcome: OkOutcome, path: string): T {
  return JSON.parse(fileText(outcome, path)) as T;
}

function stage(objects: readonly SyntheticObject[]): SyntheticFrame {
  return {
    handle: 1,
    name: 'Stage',
    width: 320,
    height: 240,
    background: [0, 0, 0, 255],
    layers: [{ name: 'Objects', flags: 0x01, scroll: [1, 1] }],
    objects,
    instances: objects.map((object, index) => ({
      handle: index + 1,
      objectHandle: object.handle ?? index + 1,
      x: 10,
      y: 20,
    })),
  };
}

const sampleMenu = {
  items: [
    {
      flags: 0x0090,
      name: '&File',
      children: [
        { flags: 0, id: 1010, name: '&New\tF2' },
        { flags: 0, id: 0, name: '' },
        { flags: 0x0008, id: 1011, name: '&Checked' },
        { flags: 0x0001, id: 1012, name: '&Disabled' },
        { flags: 0x0080, id: 1024, name: '&About...\tF1' },
      ],
    },
  ],
  accelerators: [
    { shift: 0x09, key: 80, command: 1010 },
    { shift: 0x01, key: 112, command: 1024 },
  ],
  windowMenuIndex: 3,
  images: [{ id: 1, handle: 1 }],
};

describe('menu bar decoding', () => {
  it('reads nested CMenuItem records, accelerators and menu images', () => {
    const bytes = buildSyntheticMfu2({ menu: sampleMenu, frames: [stage([])] });
    const project = readMfu2(bytes).project;
    expect(project?.menu).toEqual(sampleMenu);
    const conversion = mfu2ToConversion(bytes, project!);
    expect(conversion?.ir.menu).toEqual(sampleMenu);
  });

  it('reads legacy ANSI menu names from MMF2 containers', () => {
    const bytes = buildSyntheticMfu2({
      format: 'MMF2',
      unicodeStrings: false,
      menu: sampleMenu,
      frames: [stage([])],
    });
    const read = readMfu2(bytes);
    expect(read.project?.stage).toBe('complete');
    expect(read.project?.menu?.items).toEqual(sampleMenu.items);
  });

  it('keeps the top-level mnemonic and maps CMenuImage ids to item icons', () => {
    const data = buildRuntimeMenuData(
      sampleMenu,
      new Map([[1010, 'res://assets/images/a_0001.png']]),
    );
    expect(data.items[0]?.label).toBe('File');
    expect(data.items[0]?.mnemonic).toBe('F');
    const firstChild = data.items[0]?.children?.[0];
    expect(firstChild).toMatchObject({
      label: 'New',
      mnemonic: 'N',
      icon: 'res://assets/images/a_0001.png',
    });
  });
});

describe('menu bar emission', () => {
  it('emits a MenuBar per frame and decoded menu data without event code', async () => {
    const bytes = buildSyntheticMfu2({
      menu: { ...sampleMenu, images: [] },
      frames: [stage([])],
    });
    const outcome = await convertMfu2Document(bytes, { demo: false });
    if (!outcome.ok) throw new Error('conversion failed');

    expect(
      outcome.issues.some(
        (entry) =>
          entry.code === 'W_UNSUPPORTED_ELEMENT' && entry.params?.element === 'menu-bar',
      ),
    ).toBe(false);

    expect(outcome.files.some((file) => file.path === 'game/runtime/menu_runtime.gd')).toBe(true);
    expect(outcome.files.some((file) => file.path === 'game/custom/ui/menu.json')).toBe(true);
    expect(outcome.files.some((file) => file.path === 'game/runtime/app_state.gd')).toBe(true);
    // A menu-only project needs no event runtime.
    expect(outcome.files.some((file) => file.path === 'game/runtime/event_runtime.gd')).toBe(false);

    const frameScene = fileText(outcome, 'game/frames/f_0001.tscn');
    expect(frameScene).toContain('[node name="MenuLayer" type="CanvasLayer" parent="."]');
    expect(frameScene).toContain('[node name="MenuBar" type="MenuBar" parent="MenuLayer"]');
    expect(frameScene).toContain('[node name="Menu_0001" type="PopupMenu" parent="MenuLayer/MenuBar"]');
    const menuNodes = outcome.expectations
      .find((expectation) => expectation.scenePath.endsWith('f_0001.tscn'))
      ?.nodes.filter((node) => node.path.includes('/Menu'));
    expect(menuNodes?.map((node) => node.path)).toEqual([
      'Frame_0001/MenuLayer',
      'Frame_0001/MenuLayer/MenuBar',
      'Frame_0001/MenuLayer/MenuBar/Menu_0001',
    ]);

    const data = fileJson<{
      items: {
        label?: string;
        checked?: boolean;
        disabled?: boolean;
        separator?: boolean;
        id?: number;
        children?: unknown[];
        accelerator?: { key: number; ctrl: boolean; alt: boolean; shift: boolean };
      }[];
    }>(outcome, 'game/custom/ui/menu.json');
    expect(data.items).toHaveLength(1);
    expect(data.items[0]?.label).toBe('File');
    expect(data.items[0]?.children).toHaveLength(5);
    const children = data.items[0]?.children as {
      label?: string;
      checked?: boolean;
      disabled?: boolean;
      separator?: boolean;
      id?: number;
      accelerator?: { key: number; ctrl: boolean; alt: boolean; shift: boolean };
    }[];
    expect(children[0]).toMatchObject({
      label: 'New',
      id: 1010,
      accelerator: { key: 80, ctrl: true, alt: false, shift: false },
    });
    expect(children[1]).toEqual({ separator: true });
    expect(children[2]).toMatchObject({ label: 'Checked', id: 1011, checked: true });
    expect(children[3]).toMatchObject({ label: 'Disabled', id: 1012, disabled: true });
    expect(children[4]).toMatchObject({
      label: 'About...',
      id: 1024,
      accelerator: { key: 4194332, ctrl: false, alt: false, shift: false },
    });

    const report = fileJson<{
      note: string;
      counts: { topLevelItems: number; items: number; accelerators: number };
      items: { name: string; children?: unknown[] }[];
      emitted: { runtimeScript: string; data: string };
    }>(outcome, 'report/menu.json');
    expect(report.counts).toEqual({ topLevelItems: 1, items: 6, accelerators: 2 });
    expect(report.items[0]?.name).toBe('&File');
    expect(report.note).toContain('MenuBar');
    expect(report.emitted.runtimeScript).toBe('res://runtime/menu_runtime.gd');
    expect(report.emitted.data).toBe('res://custom/ui/menu.json');
    const summary = fileText(outcome, 'report/summary.md');
    expect(summary).toContain('メニューバー');
    expect(summary).toContain('Godot の MenuBar');
  });

  it('decodes menu images and keeps the unmapped-image warning', async () => {
    const bytes = buildSyntheticMfu2({ menu: sampleMenu, frames: [stage([])] });
    const outcome = await convertMfu2Document(bytes, { demo: false });
    if (!outcome.ok) throw new Error('conversion failed');
    expect(outcome.files.some((file) => file.path === 'game/custom/ui/menu.json')).toBe(true);
    expect(outcome.files.some((file) => file.path === 'game/assets/images/a_0001.png')).toBe(true);
    const report = fileJson<{
      images: { id: number; handle: number; assetId: string | null }[];
    }>(outcome, 'report/menu.json');
    expect(report.images[0]).toMatchObject({ id: 1, handle: 1, assetId: 'image:1' });
    expect(
      outcome.issues.some(
        (entry) =>
          entry.code === 'W_UNSUPPORTED_ELEMENT' && entry.params?.element === 'menu-images',
      ),
    ).toBe(true);
  });
});

describe('menu event semantics', () => {
  it('compiles MENUSELECTED, MENUCHECKED, MENUENABLED, MENUVISIBLE and every menu action', async () => {
    const events = buildSyntheticEventArea({
      events: [
        {
          conditions: [
            { objectType: -1, id: -14, parameters: [{ code: 48, int: 1010 }] },
          ],
          actions: [
            {
              objectType: 2,
              id: 31,
              objectInfo: 0,
              parameters: [
                { code: 50, short: 0 },
                { code: 22, comparison: 0, literal: 42 },
              ],
            },
            { objectType: -1, id: 10, parameters: [{ code: 48, int: 1011 }] },
            { objectType: -1, id: 11, parameters: [{ code: 48, int: 1012 }] },
            { objectType: -1, id: 8, parameters: [{ code: 48, int: 1011 }] },
            { objectType: -1, id: 9, parameters: [{ code: 48, int: 1012 }] },
            { objectType: -1, id: 12 },
            { objectType: -1, id: 13 },
            { objectType: -1, id: 18, parameters: [{ code: 48, int: 1024 }] },
          ],
        },
        {
          conditions: [
            { objectType: -1, id: -17, parameters: [{ code: 48, int: 1011 }] },
            { objectType: -1, id: -18, parameters: [{ code: 48, int: 1012 }] },
            { objectType: -1, id: -19 },
          ],
          actions: [
            {
              objectType: 2,
              id: 31,
              objectInfo: 0,
              parameters: [
                { code: 50, short: 1 },
                { code: 22, comparison: 0, literal: 1 },
              ],
            },
          ],
        },
      ],
      eventObjects: [
        {
          handle: 0,
          objectType: 1,
          itemType: 2,
          name: 'Logic',
          typeName: 'sprite',
          frameHandle: 1,
        },
      ],
    });
    const bytes = buildSyntheticMfu2({
      menu: { ...sampleMenu, images: [] },
      frames: [
        {
          ...stage([{ kind: 'active', handle: 1, name: 'Logic' }]),
          eventsBytes: events,
        },
      ],
    });
    const project = readMfu2(bytes).project!;
    const conversion = mfu2ToConversion(bytes, project)!;
    const analysis = analyzeProjectEvents(conversion.ir);
    const frame = analysis.frames[0]!;
    expect(frame.stats.executableLines).toBe(2);
    expect(frame.stats.unsupportedConditionOccurrences).toBe(0);
    expect(frame.stats.unsupportedActionOccurrences).toBe(0);
    expect(frame.lines.map((line) => line.kind)).toEqual(['executable', 'executable']);

    const outcome = await convertMfu2Document(bytes, { demo: false });
    if (!outcome.ok) throw new Error('conversion failed');
    expect(
      outcome.issues.some(
        (entry) =>
          entry.code === 'W_EVENT_CONDITION_UNSUPPORTED' ||
          entry.code === 'W_EVENT_ACTION_UNSUPPORTED',
      ),
    ).toBe(false);
  });

  it('reports menu ids that are not in the parsed menu', async () => {
    const events = buildSyntheticEventArea({
      events: [
        {
          conditions: [
            { objectType: -1, id: -14, parameters: [{ code: 48, int: 9999 }] },
          ],
          actions: [
            { objectType: -1, id: 10, parameters: [{ code: 48, int: 1010 }] },
          ],
        },
        {
          conditions: [
            { objectType: -1, id: -14, parameters: [{ code: 48, int: 1010 }] },
          ],
          actions: [
            { objectType: -1, id: 11, parameters: [{ code: 48, int: 9999 }] },
          ],
        },
      ],
      eventObjects: [],
    });
    const bytes = buildSyntheticMfu2({
      menu: { ...sampleMenu, images: [] },
      frames: [{ ...stage([]), eventsBytes: events }],
    });
    const project = readMfu2(bytes).project!;
    const conversion = mfu2ToConversion(bytes, project)!;
    const analysis = analyzeProjectEvents(conversion.ir);
    expect(analysis.frames[0]?.lines.map((line) => line.kind)).toEqual([
      'unsupported',
      'unsupported',
    ]);
    expect(analysis.frames[0]?.unsupported).toEqual([
      { kind: 'action', objectType: -1, id: 11, reason: 'target', count: 1 },
      { kind: 'condition', objectType: -1, id: -14, reason: 'target', count: 1 },
    ]);

    const outcome = await convertMfu2Document(bytes, { demo: false });
    if (!outcome.ok) throw new Error('conversion failed');
    expect(
      outcome.issues.some(
        (entry) =>
          entry.code === 'W_EVENT_CONDITION_UNSUPPORTED' &&
          entry.params?.reason === 'target',
      ),
    ).toBe(true);
    expect(
      outcome.issues.some(
        (entry) =>
          entry.code === 'W_EVENT_ACTION_UNSUPPORTED' && entry.params?.reason === 'target',
      ),
    ).toBe(true);
  });
});

describe('behavior-embedded event blocks', () => {
  it('parses a KLBE event program and emits it as an object-scoped program', async () => {
    const behaviourProgram = buildSyntheticGlobalEventArea({
      events: [
        {
          conditions: [{ objectType: -1, id: -1 }],
          actions: [
            {
              objectType: 2,
              id: 31,
              objectInfo: 0,
              parameters: [
                { code: 50, short: 0 },
                { code: 22, comparison: 0, literal: 2 },
              ],
            },
          ],
        },
      ],
      eventObjects: [
        {
          handle: 0,
          objectType: 2,
          itemType: 2,
          name: 'StaleOwnerName',
          typeName: 'sprite',
          flags: 1,
        },
      ],
    });
    const bytes = buildSyntheticMfu2({
      frames: [
        stage([
          {
            kind: 'active',
            handle: 1,
            name: 'Logic',
            behaviours: [
              { name: 'Behavior #1', data: behaviourProgram },
              { name: 'Raw behavior', data: Uint8Array.of(1, 2, 3, 4) },
            ],
          },
        ]),
      ],
    });
    const project = readMfu2(bytes).project;
    const behaviours = project?.frames[0]?.objects[0]?.behaviours;
    expect(behaviours).toHaveLength(2);
    expect(behaviours?.[0]).toMatchObject({
      name: 'Behavior #1',
      eventBlock: {
        eventsRead: true,
        tags: ['KLBE', 'DAEH', 'STVE', 'SJBO', '!DNE'],
      },
    });
    expect(behaviours?.[0]?.eventBlock?.events).toHaveLength(1);
    expect(behaviours?.[0]?.eventBlock?.eventObjects[0]?.flags).toBe(1);
    expect(behaviours?.[1]?.eventBlock).toBeUndefined();

    const conversion = mfu2ToConversion(bytes, project!);
    expect(conversion?.ir.behaviours).toHaveLength(2);
    expect(conversion?.ir.behaviours?.[0]).toMatchObject({
      ownerDefinitionId: 'frame:1/object:1',
      frameId: 'frame:1',
      name: 'Behavior #1',
      hasEventBlock: true,
      eventCount: 1,
      conditionCount: 1,
      actionCount: 1,
      eventObjectCount: 1,
      eventsRead: true,
    });
    expect(conversion?.ir.behaviours?.[0]?.events?.[0]?.actions[0]).toMatchObject({
      objectType: 2,
      id: 31,
      targetDefinitionId: 'frame:1/object:1',
    });
    expect(conversion?.ir.behaviours?.[0]?.eventObjects?.[0]).toMatchObject({
      name: 'StaleOwnerName',
      flags: 1,
    });
    expect(conversion?.ir.behaviours?.[1]?.hasEventBlock).toBe(false);
    expect(conversion?.ir.behaviours?.[1]?.events).toBeUndefined();

    const outcome = await convertMfu2Document(bytes, { demo: false });
    if (!outcome.ok) throw new Error('conversion failed');
    expect(
      outcome.files.find((file) => file.path === 'game/custom/events/behaviours/0001.bin')
        ?.bytes,
    ).toEqual(behaviourProgram);
    expect(
      outcome.files.find((file) => file.path === 'game/custom/events/behaviours/0002.bin')
        ?.bytes,
    ).toEqual(Uint8Array.of(1, 2, 3, 4));
    expect(
      outcome.issues.some(
        (entry) =>
          entry.code === 'W_UNSUPPORTED_ELEMENT' && entry.params?.element === 'behaviour-events',
      ),
    ).toBe(false);
    expect(
      outcome.issues.some(
        (entry) => entry.code === 'W_EVENT_CONDITION_UNSUPPORTED' || entry.code === 'W_EVENT_ACTION_UNSUPPORTED',
      ),
    ).toBe(false);

    const report = fileJson<{
      behaviours: {
        name: string;
        hasEventBlock: boolean;
        rawPath?: string;
        stats?: { executableLines: number };
        unsupported?: unknown[];
        events?: { kind?: string }[];
      }[];
    }>(outcome, 'report/events.json');
    expect(report.behaviours).toHaveLength(2);
    expect(report.behaviours[0]).toMatchObject({
      name: 'Behavior #1',
      hasEventBlock: true,
      rawPath: 'game/custom/events/behaviours/0001.bin',
      stats: { executableLines: 1 },
      unsupported: [],
    });
    expect(report.behaviours[0]?.events?.[0]?.kind).toBe('executable');
    expect(report.behaviours[1]?.rawPath).toBe('game/custom/events/behaviours/0002.bin');

    const runtime = fileJson<{
      frames: {
        frameId: string;
        behaviours?: {
          ownerDefinitionId: string;
          program: { actions?: { target?: string }[] }[];
        }[];
      }[];
    }>(outcome, 'game/custom/events/events.json');
    const runtimeFrame = runtime.frames.find((frame) => frame.frameId === 'frame:1');
    expect(runtimeFrame?.behaviours).toHaveLength(1);
    expect(runtimeFrame?.behaviours?.[0]?.ownerDefinitionId).toBe('frame:1/object:1');
    expect(runtimeFrame?.behaviours?.[0]?.program[0]?.actions?.[0]?.target).toBe(
      'frame:1/object:1',
    );
    const summary = fileText(outcome, 'report/summary.md');
    expect(summary).toContain('振る舞い');
    expect(summary).toContain('所有者インスタンスごとに実行');
  });

  it('keeps event programs whose STVE block was not read as an unsupported element', async () => {
    const behaviourProgram = buildSyntheticGlobalEventArea({
      events: [
        {
          conditions: [{ objectType: -1, id: -1 }],
          actions: [],
        },
      ],
      eventObjects: [],
    });
    // Truncate the STVE payload size so the reader cannot trust the event body.
    const damaged = behaviourProgram.slice();
    const stve = damaged.findIndex((value, index) => value === 0x53 && damaged[index + 1] === 0x54);
    damaged[stve + 4] = 0xff;
    const bytes = buildSyntheticMfu2({
      frames: [
        stage([
          {
            kind: 'active',
            handle: 1,
            name: 'Logic',
            behaviours: [{ name: 'Broken', data: damaged }],
          },
        ]),
      ],
    });
    const outcome = await convertMfu2Document(bytes, { demo: false });
    if (!outcome.ok) throw new Error('conversion failed');
    expect(
      outcome.issues.some(
        (entry) =>
          entry.code === 'W_UNSUPPORTED_ELEMENT' &&
          entry.params?.element === 'behaviour-events-not-read',
      ),
    ).toBe(true);
    expect(outcome.files.some((file) => file.path.endsWith('behaviours/0001.bin'))).toBe(true);
  });
});
