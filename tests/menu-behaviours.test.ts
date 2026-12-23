import { describe, expect, it } from 'vitest';
import { convertMfu2Document } from '../src/convert/pipeline.ts';
import { mfu2ToConversion } from '../src/profiles/mfu2-ir.ts';
import { readMfu2 } from '../src/profiles/mfu2.ts';
import {
  buildSyntheticGlobalEventArea,
  buildSyntheticMfu2,
  type SyntheticFrame,
  type SyntheticObject,
} from '../src/profiles/synthetic-mfu2.ts';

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

describe('menu bar decoding', () => {
  it('reads nested CMenuItem records, accelerators and menu images', () => {
    const menu = {
      items: [
        {
          flags: 0x0010,
          name: '&File',
          children: [
            { flags: 0, id: 1010, name: '&New\tF2' },
            { flags: 0x0080, id: 1009, name: '&Quit\tAlt+F4' },
          ],
        },
        {
          flags: 0x0090,
          name: '&Help',
          children: [{ flags: 0x0080, id: 1024, name: '&About...' }],
        },
      ],
      accelerators: [{ shift: 0x08, key: 0x50, command: 1012 }],
      windowMenuIndex: 3,
      images: [{ id: 1, handle: 7 }],
    };
    const bytes = buildSyntheticMfu2({ menu, frames: [stage([])] });
    const project = readMfu2(bytes).project;
    expect(project?.menu).toEqual(menu);
    const conversion = mfu2ToConversion(bytes, project!);
    expect(conversion?.ir.menu).toEqual(menu);
  });

  it('reports menu data and says that the menu is not emitted', async () => {
    const bytes = buildSyntheticMfu2({
      menu: {
        items: [
          {
            flags: 0x0090,
            name: '&Help',
            children: [{ flags: 0x0080, id: 1024, name: '&About...' }],
          },
        ],
        accelerators: [],
      },
      frames: [stage([])],
    });
    const outcome = await convertMfu2Document(bytes, { demo: false });
    if (!outcome.ok) throw new Error('conversion failed');
    const report = JSON.parse(
      new TextDecoder().decode(
        outcome.files.find((file) => file.path === 'report/menu.json')?.bytes ?? new Uint8Array(),
      ),
    ) as {
      counts: { topLevelItems: number; items: number; accelerators: number };
      items: { name: string; children?: unknown[] }[];
    };
    expect(report.counts).toEqual({ topLevelItems: 1, items: 2, accelerators: 0 });
    expect(report.items[0]?.name).toBe('&Help');
    expect(
      outcome.issues.some(
        (entry) =>
          entry.code === 'W_UNSUPPORTED_ELEMENT' && entry.params?.element === 'menu-bar',
      ),
    ).toBe(true);
    const summary = new TextDecoder().decode(
      outcome.files.find((file) => file.path === 'report/summary.md')?.bytes ?? new Uint8Array(),
    );
    expect(summary).toContain('メニューバー');
  });
});

describe('behavior-embedded event blocks', () => {
  it('parses a KLBE event program inside an object behavior', async () => {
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
        { handle: 0, objectType: 2, itemType: 2, name: 'Logic', typeName: 'sprite' },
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
    expect(behaviours?.[1]?.eventBlock).toBeUndefined();

    const conversion = mfu2ToConversion(bytes, project!);
    expect(conversion?.ir.behaviours).toHaveLength(2);
    expect(conversion?.ir.behaviours?.[0]).toMatchObject({
      ownerDefinitionId: 'frame:1/object:1',
      name: 'Behavior #1',
      hasEventBlock: true,
      eventCount: 1,
      conditionCount: 1,
      actionCount: 1,
      eventObjectCount: 1,
      eventsRead: true,
    });
    expect(conversion?.ir.behaviours?.[1]?.hasEventBlock).toBe(false);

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
    const report = JSON.parse(
      new TextDecoder().decode(
        outcome.files.find((file) => file.path === 'report/events.json')?.bytes ?? new Uint8Array(),
      ),
    ) as { behaviours: { name: string; hasEventBlock: boolean; rawPath?: string }[] };
    expect(report.behaviours).toHaveLength(2);
    expect(report.behaviours[0]).toMatchObject({ name: 'Behavior #1', hasEventBlock: true });
    expect(report.behaviours[0]?.rawPath).toBe('game/custom/events/behaviours/0001.bin');
    expect(report.behaviours[1]?.rawPath).toBe('game/custom/events/behaviours/0002.bin');
    expect(
      outcome.issues.some(
        (entry) =>
          entry.code === 'W_UNSUPPORTED_ELEMENT' && entry.params?.element === 'behaviour-events',
      ),
    ).toBe(true);
    const summary = new TextDecoder().decode(
      outcome.files.find((file) => file.path === 'report/summary.md')?.bytes ?? new Uint8Array(),
    );
    expect(summary).toContain('振る舞い');
  });
});
