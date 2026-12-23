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

  it('decodes and compiles global value and string actions', async () => {
    const outcome = await convertMfu2Document(
      buildSyntheticMfu2({
        globalEvents: buildSyntheticGlobalEventArea({
          events: [
            {
              conditions: [{ objectType: -1, id: -1 }],
              actions: [
                {
                  objectType: -1,
                  id: 3,
                  // Expression form: the runtime subtracts one from the result.
                  parameters: [
                    { code: 52, comparison: 0, literal: 1 },
                    { code: 22, comparison: 0, literal: 100 },
                  ],
                },
                {
                  objectType: -1,
                  id: 5,
                  parameters: [
                    { code: 49, short: 0 },
                    { code: 22, comparison: 0, literal: 8 },
                  ],
                },
                {
                  objectType: -1,
                  id: 4,
                  parameters: [
                    { code: 49, short: 0 },
                    { code: 22, comparison: 0, literal: 4 },
                  ],
                },
                {
                  objectType: -1,
                  id: 31,
                  parameters: [
                    { code: 49, short: 0 },
                    { code: 22, comparison: 0, literal: 1 },
                  ],
                },
                {
                  objectType: -1,
                  id: 19,
                  parameters: [
                    { code: 49, short: 0 },
                    {
                      code: 45,
                      comparison: 0,
                      expressionTokens: [{ objectType: -1, id: 3, value: 'HELLO' }],
                    },
                  ],
                },
                {
                  objectType: -1,
                  id: 27,
                  parameters: [
                    { code: 34, int: 1 },
                    { code: 22, comparison: 0, literal: 7 },
                  ],
                },
              ],
            },
          ],
          eventObjects: [],
        }),
        globalValues: [
          { name: 'Counter', type: 0, value: 10 },
          { name: 'Other', type: 0, value: 0 },
        ],
        globalStrings: [{ name: 'Message', value: 'old' }],
        frames: [frame(1, 'one', [activeLogic()])],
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
        program: {
          actions: {
            kind: string;
            globalIndex?: number;
            value?: number;
            stringValue?: string;
          }[];
        }[];
      }[];
    };
    expect(data.frames).toHaveLength(1);
    expect(data.frames[0]?.program[0]?.actions).toMatchObject([
      { kind: 'setGlobal', globalIndex: 0, value: 100 },
      { kind: 'addGlobal', globalIndex: 0, value: 8 },
      { kind: 'subGlobal', globalIndex: 0, value: 4 },
      { kind: 'addGlobal', globalIndex: 0, value: 1 },
      { kind: 'setGlobalString', globalIndex: 0, stringValue: 'HELLO' },
      { kind: 'setGlobal', globalIndex: 1, value: 7 },
    ]);
    const report = JSON.parse(
      new TextDecoder().decode(
        outcome.files.find((file) => file.path === 'report/events.json')?.bytes ?? new Uint8Array(),
      ),
    ) as { global: { stats: { executableLines: number; supportedActionOccurrences: number } } };
    expect(report.global.stats).toMatchObject({
      executableLines: 1,
      supportedActionOccurrences: 6,
    });
    expect(outcome.issues.some((entry) => entry.code === 'W_EVENT_ACTION_UNSUPPORTED')).toBe(false);
  });

  it('compiles Window Control and player-input system actions', async () => {
    const windowExpression = (constant: number, first: number, second: number) => [
      { objectType: -1, id: 0, value: constant },
      { objectType: 0, id: 2 },
      { objectType: -1, id: -1 },
      { objectType: 34, id: first, objectInfo: 0, objectInfoList: 0 },
      { objectType: 0, id: 4 },
      { objectType: 34, id: second, objectInfo: 0, objectInfoList: 0 },
      { objectType: -1, id: -2 },
    ];
    const outcome = await convertMfu2Document(
      buildSyntheticMfu2({
        globalEvents: buildSyntheticGlobalEventArea({
          events: [
            {
              conditions: [{ objectType: -1, id: -1 }],
              actions: [
                {
                  objectType: 34,
                  id: 83,
                  objectInfo: 0,
                  parameters: [
                    { code: 22, comparison: 0, expressionTokens: windowExpression(800, 82, 87) },
                  ],
                },
                {
                  objectType: 34,
                  id: 84,
                  objectInfo: 0,
                  parameters: [
                    { code: 22, comparison: 0, expressionTokens: windowExpression(640, 83, 88) },
                  ],
                },
                { objectType: -7, id: 2, objectInfo: 0 },
                { objectType: -7, id: 3, objectInfo: 0 },
                {
                  objectType: -7,
                  id: 8,
                  objectInfo: 0,
                  parameters: [{ code: 22, comparison: 0, literal: 5 }],
                },
                {
                  objectType: -7,
                  id: 9,
                  objectInfo: 0,
                  parameters: [
                    { code: 22, comparison: 0, literal: 0 },
                    { code: 14, short: 65 },
                  ],
                },
                {
                  objectType: -7,
                  id: 10,
                  objectInfo: 0,
                  parameters: [
                    {
                      code: 45,
                      comparison: 0,
                      expressionTokens: [{ objectType: -1, id: 3, value: 'Ada' }],
                    },
                  ],
                },
              ],
            },
          ],
          eventObjects: [
            { handle: 0, objectType: 2, itemType: 34, name: 'Window', typeName: 'LTCW' },
          ],
        }),
        extensions: [{ handle: 2, fileName: 'kcwctrl.mfx', name: 'Window Control' }],
        frames: [
          {
            ...frame(1, 'one', [
              {
                kind: 'extension',
                handle: 1,
                objectType: 34,
                name: 'Window',
                fileName: 'kcwctrl.mfx',
                extensionName: 'Window Control',
              },
            ]),
          },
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
        program: {
          actions: {
            kind: string;
            player?: number;
            value?: number;
            key?: number;
            stringValue?: string;
            expression?: { program: { op?: string; id?: number }[] };
          }[];
        }[];
      }[];
    };
    const actions = data.frames[0]?.program[0]?.actions ?? [];
    expect(actions).toMatchObject([
      { kind: 'setWindowWidth' },
      { kind: 'setWindowHeight' },
      { kind: 'noInput', player: 0 },
      { kind: 'restInput', player: 0 },
      { kind: 'setInput', player: 0, value: 5 },
      { kind: 'setInputKey', player: 0, value: 0, key: 65 },
      { kind: 'setPlayerName', player: 0, stringValue: 'Ada' },
    ]);
    // The two getters remain in the compiled program; the constants and
    // operators around them are what make the window size self-adjusting.
    expect(actions[0]?.expression?.program.filter((instruction) => instruction.op === 'window')).toMatchObject([
      { op: 'window', id: 2 },
      { op: 'window', id: 7 },
    ]);
    expect(outcome.issues.some((entry) => entry.code === 'W_EVENT_ACTION_UNSUPPORTED')).toBe(false);
  });

  it('respects the frame flag that excludes global events', async () => {
    const { mfu2EventAreaSetVar } = await import('./helpers.ts');
    const outcome = await convertMfu2Document(
      buildSyntheticMfu2({
        globalEvents: setVarGlobal(),
        frames: [
          {
            ...frame(1, 'excluded', [activeLogic()]),
            flags: 0x0400,
            eventsBytes: mfu2EventAreaSetVar(),
          },
          frame(2, 'included', [activeLogic()]),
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
      frames: { frameId: string; program: { id?: string }[] }[];
    };
    expect(data.frames).toHaveLength(2);
    const excluded = data.frames.find((entry) => entry.frameId === 'frame:1');
    const included = data.frames.find((entry) => entry.frameId === 'frame:2');
    expect(excluded?.program.some((node) => node.id?.startsWith('global/'))).toBe(false);
    expect(included?.program.at(-1)?.id).toBe('global/event:1');
    const report = JSON.parse(
      new TextDecoder().decode(
        outcome.files.find((file) => file.path === 'report/events.json')?.bytes ?? new Uint8Array(),
      ),
    ) as { frames: { frameId: string; excludesGlobalEvents: boolean }[] };
    expect(report.frames.find((entry) => entry.frameId === 'frame:1')?.excludesGlobalEvents).toBe(
      true,
    );
    expect(report.frames.find((entry) => entry.frameId === 'frame:2')?.excludesGlobalEvents).toBe(
      false,
    );
  });

  it('reports unsupported global actions with the global source id', async () => {
    const outcome = await convertMfu2Document(
      buildSyntheticMfu2({
        globalEvents: buildSyntheticGlobalEventArea({
          events: [
            {
              conditions: [{ objectType: -1, id: -1 }],
              actions: [{ objectType: 34, id: 85, objectInfo: 0 }],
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
    expect(issueReport?.params).toMatchObject({ objectType: 34, id: 85, count: 1 });
    expect(outcome.files.some((file) => file.path === 'game/custom/events/events.json')).toBe(false);
  });
});
