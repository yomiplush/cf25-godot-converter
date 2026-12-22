import { describe, expect, it } from 'vitest';
import { readMfu2 } from '../src/profiles/mfu2.ts';
import { mfu2ToConversion } from '../src/profiles/mfu2-ir.ts';
import { analyzeProjectEvents } from '../src/events/semantics.ts';
import { convertMfu2Document } from '../src/convert/pipeline.ts';
import {
  buildSyntheticGlobalEventArea,
  buildSyntheticMfu2,
  type SyntheticFrame,
  type SyntheticObject,
} from '../src/profiles/synthetic-mfu2.ts';

function activeLogic(handle = 1, name = 'Logic', qualifiers: readonly number[] = []): SyntheticObject {
  return { kind: 'active', handle, name, qualifiers };
}

function frame(handle: number, name: string, objects: readonly SyntheticObject[]): SyntheticFrame {
  return {
    handle,
    name,
    width: 320,
    height: 240,
    background: [0, 0, 0, 255] as const,
    layers: [],
    objects,
    instances: objects.map((object, index) => ({
      handle: index + 1,
      objectHandle: object.handle ?? 1,
      x: 4 + index * 16,
      y: 8,
    })),
  };
}

function setVarGlobal(objectInfo = 0) {
  return buildSyntheticGlobalEventArea({
    events: [
      {
        conditions: [{ objectType: -1, id: -1 }],
        actions: [
          {
            objectType: 2,
            id: 31,
            objectInfo,
            parameters: [
              { code: 50, short: 0 },
              { code: 22, comparison: 0, literal: 1 },
            ],
          },
        ],
      },
    ],
    eventObjects: [
      { handle: 0, objectType: 2, itemType: 2, name: 'Logic', typeName: 'sprite' },
    ],
  });
}

describe('project-level global events', () => {
  it('reads the global event program and its shortcut table', () => {
    const bytes = buildSyntheticMfu2({
      globalEvents: setVarGlobal(),
      frames: [frame(1, 'one', [activeLogic()])],
    });
    const project = readMfu2(bytes).project;
    expect(project?.globalEvents.tags).toEqual(['KLBE', 'DAEH', 'STVE', 'SJBO', '!DNE']);
    expect(project?.globalEvents.header).toEqual({ version: 1, frameType: 0, flags: 0 });
    expect(project?.globalEvents.eventsRead).toBe(true);
    expect(project?.globalEvents.truncated).toBe(false);
    expect(project?.globalEvents.events).toHaveLength(1);
    expect(project?.globalEvents.events[0]?.conditions[0]).toMatchObject({ objectType: -1, id: -1 });
    expect(project?.globalEvents.events[0]?.actions[0]).toMatchObject({ objectType: 2, id: 31 });
    expect(project?.globalEvents.eventObjects).toEqual([
      {
        handle: 0,
        objectType: 2,
        itemType: 2,
        name: 'Logic',
        typeName: 'sprite',
      },
    ]);
  });

  it('reads an empty global program as an empty block', () => {
    const project = readMfu2(buildSyntheticMfu2()).project;
    expect(project?.globalEvents.events).toEqual([]);
    expect(project?.globalEvents.eventObjects).toEqual([]);
    expect(project?.globalEvents.eventsRead).toBe(true);
    expect(project?.globalEvents.range.length).toBe(0);
  });

  it('resolves shortcut targets to object definitions in every frame', () => {
    const bytes = buildSyntheticMfu2({
      globalEvents: setVarGlobal(),
      frames: [
        frame(1, 'one', [activeLogic()]),
        frame(2, 'two', [activeLogic()]),
      ],
    });
    const project = readMfu2(bytes).project!;
    const conversion = mfu2ToConversion(bytes, project);
    if (conversion === null) throw new Error('conversion failed');
    const action = conversion.ir.globalEvents?.events[0]?.actions[0];
    expect(action?.targetDefinitionIds).toEqual([
      'frame:1/object:1',
      'frame:2/object:1',
    ]);
    expect(conversion.ir.globalEvents?.eventQualifiers?.[0]).toMatchObject({
      qualifier: 0,
      name: 'Logic',
      itemType: 2,
      definitionIds: ['frame:1/object:1', 'frame:2/object:1'],
    });
    const analysis = analyzeProjectEvents(conversion.ir);
    expect(analysis.global?.stats).toMatchObject({
      eventLines: 1,
      executableLines: 1,
      conditionOccurrences: 1,
      actionOccurrences: 1,
      supportedActionOccurrences: 1,
    });
    expect(analysis.global?.unsupported).toEqual([]);
  });

  it('resolves qualifier targets against all objects carrying the qualifier id', () => {
    const bytes = buildSyntheticMfu2({
      globalEvents: buildSyntheticGlobalEventArea({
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
                  { code: 22, comparison: 0, literal: 1 },
                ],
              },
            ],
          },
        ],
        eventObjects: [
          {
            handle: 0,
            objectType: 3,
            itemType: 2,
            name: 'Enemies',
            typeName: 'qualifier',
            systemQualifier: 5,
          },
        ],
      }),
      frames: [
        frame(1, 'one', [
          activeLogic(1, 'Enemy A', [5]),
          activeLogic(2, 'Enemy B', [5]),
          activeLogic(3, 'Not an enemy'),
        ]),
      ],
    });
    const project = readMfu2(bytes).project!;
    const conversion = mfu2ToConversion(bytes, project);
    if (conversion === null) throw new Error('conversion failed');
    expect(conversion.ir.globalEvents?.eventQualifiers?.[0]).toMatchObject({
      qualifier: 5,
      name: 'Enemies',
      itemType: 2,
      definitionIds: ['frame:1/object:1', 'frame:1/object:2'],
    });
    const analysis = analyzeProjectEvents(conversion.ir);
    expect(analysis.global?.stats.executableLines).toBe(1);
  });

  it('executes global events in every frame, after the frame events', async () => {
    const outcome = await convertMfu2Document(
      buildSyntheticMfu2({
        globalEvents: setVarGlobal(),
        frames: [
          {
            ...frame(1, 'one', [activeLogic()]),
            eventsBytes: (await import('./helpers.ts')).mfu2EventAreaSetVar(),
          },
          frame(2, 'two', [activeLogic()]),
        ],
      }),
      { demo: false },
    );
    if (!outcome.ok) throw new Error('conversion failed');
    const data = JSON.parse(
      new TextDecoder().decode(
        outcome.files.find((file) => file.path === 'game/custom/events/events.json')?.bytes,
      ),
    ) as {
      frames: {
        frameId: string;
        program: { id?: string; actions: { target?: string }[] }[];
        targetGroups?: { key: string; definitions: string[] }[];
      }[];
    };
    expect(data.frames).toHaveLength(2);
    for (const entry of data.frames) {
      expect(entry.program.at(-1)?.id).toBe('global/event:1');
      expect(entry.program.at(-1)?.actions[0]?.target).toMatch(/^qualifier:/u);
      expect(entry.targetGroups?.some((group) => group.definitions.length === 2)).toBe(true);
    }
    // Frame one has its own event first, then the global program appended.
    expect(data.frames[0]?.program).toHaveLength(2);
    expect(data.frames[1]?.program).toHaveLength(1);
    // Every frame gets the event runtime even without frame events.
    expect(outcome.files.some((file) => file.path === 'game/runtime/event_runtime.gd')).toBe(true);
    expect(outcome.issues.some((entry) => entry.code === 'W_EVENT_ACTION_UNSUPPORTED')).toBe(false);
  });

  it('reports global events and preserves their raw bytes', async () => {
    const outcome = await convertMfu2Document(
      buildSyntheticMfu2({
        globalEvents: setVarGlobal(),
        frames: [frame(1, 'one', [activeLogic()])],
      }),
      { demo: false },
    );
    if (!outcome.ok) throw new Error('conversion failed');
    const report = JSON.parse(
      new TextDecoder().decode(
        outcome.files.find((file) => file.path === 'report/events.json')?.bytes ?? new Uint8Array(),
      ),
    ) as {
      global: {
        eventsRead: boolean;
        eventCount: number;
        stats: { eventLines: number; executableLines: number };
        events: { actions: { supported: boolean }[] }[];
      };
    };
    expect(report.global.eventsRead).toBe(true);
    expect(report.global.eventCount).toBe(1);
    expect(report.global.stats).toMatchObject({ eventLines: 1, executableLines: 1 });
    expect(report.global.events[0]?.actions[0]?.supported).toBe(true);
    expect(outcome.files.some((file) => file.path === 'game/custom/events/global.bin')).toBe(true);
    const summary = new TextDecoder().decode(
      outcome.files.find((file) => file.path === 'report/summary.md')?.bytes ?? new Uint8Array(),
    );
    expect(summary).toContain('グローバルイベント');
  });

  it('reports unsupported global actions with the global source id', async () => {
    const outcome = await convertMfu2Document(
      buildSyntheticMfu2({
        globalEvents: buildSyntheticGlobalEventArea({
          events: [
            {
              conditions: [{ objectType: -1, id: -1 }],
              actions: [{ objectType: 34, id: 83, objectInfo: 0 }],
            },
          ],
          eventObjects: [
            { handle: 0, objectType: 2, itemType: 34, name: 'Window', typeName: 'LTCW' },
          ],
        }),
        frames: [
          {
            ...frame(1, 'one', [
              { kind: 'extension', handle: 1, name: 'Window', extensionName: 'Window Control' },
            ]),
          },
        ],
      }),
      { demo: false },
    );
    if (!outcome.ok) throw new Error('conversion failed');
    const issueReport = outcome.issues.find(
      (entry) => entry.code === 'W_EVENT_ACTION_UNSUPPORTED' && entry.sourceId === 'global',
    );
    expect(issueReport?.params).toMatchObject({ objectType: 34, id: 83, count: 1 });
    expect(outcome.files.some((file) => file.path === 'game/custom/events/events.json')).toBe(false);
  });
});
