import { describe, expect, it } from 'vitest';
import type { EventExpressionIR, EventIR, EventItemIR, ProjectIR } from '../src/ir/types.ts';
import { analyzeProjectEvents, evaluateNumericExpression } from '../src/events/semantics.ts';
import { buildEventRuntimeData } from '../src/events/runtime-data.ts';
import { eventIr } from './helpers.ts';

function number(value: number): EventExpressionIR {
  return { objectType: -1, id: 0, value };
}

function op(id: number): EventExpressionIR {
  return { objectType: 0, id };
}

function appendAction(action: EventItemIR): ProjectIR {
  const base = eventIr();
  const line: EventIR = {
    id: 'frame:2/event:extra',
    index: 99,
    flags: 0,
    conditions: [
      { objectType: -1, id: -1, flags: 0, parameterCount: 0, parameters: [] },
    ],
    actions: [action],
  };
  return {
    ...base,
    frames: base.frames.map((frame) =>
      frame.id === 'frame:2'
        ? { ...frame, events: [...(frame.events ?? []), line] }
        : frame,
    ),
  };
}

function analyzeExtraAction(
  action: EventItemIR,
  ir: ProjectIR = appendAction(action),
) {
  const analysis = analyzeProjectEvents(ir);
  return analysis.frames[0]?.lines.find((line) => line.event.id === 'frame:2/event:extra');
}

describe('Fusion expression evaluation', () => {
  it('evaluates constant arithmetic with Fusion precedence', () => {
    const tokens: EventExpressionIR[] = [
      { objectType: -1, id: -1 },
      number(2),
      op(2),
      number(3),
      op(6),
      number(4),
      { objectType: -1, id: -2 },
    ];
    expect(evaluateNumericExpression(tokens)).toBe(14);
  });

  it('uses the Fusion precedence where higher token codes bind tighter', () => {
    // 2 + 3 * 4 uses MULT (6) over PLUS (2), but 2 + 3 XOR 1 must bind XOR
    // (18) before PLUS as well.
    expect(
      evaluateNumericExpression([number(2), op(2), number(3), op(6), number(4)]),
    ).toBe(14);
    expect(
      evaluateNumericExpression([number(2), op(2), number(3), op(18), number(4)]),
    ).toBe(9);
  });

  it('supports INT and ABS function tokens', () => {
    expect(
      evaluateNumericExpression([
        { objectType: -1, id: 28 },
        number(2.75),
      ]),
    ).toBe(2);
    expect(
      evaluateNumericExpression([
        { objectType: -1, id: 29 },
        number(-4),
      ]),
    ).toBe(4);
  });

  it('refuses object expressions, division by zero and unknown calls', () => {
    expect(evaluateNumericExpression([{ objectType: 2, id: 16, objectInfo: 1 }])).toBeUndefined();
    expect(evaluateNumericExpression([number(1), op(8), number(0)])).toBeUndefined();
    expect(evaluateNumericExpression([{ objectType: -1, id: 46 }])).toBeUndefined();
  });
});

describe('event support analysis', () => {
  it('counts supported and executable occurrences separately', () => {
    const analysis = analyzeProjectEvents(eventIr());
    expect(analysis.totals).toEqual({
      eventLines: 1,
      executableLines: 1,
      conditionOccurrences: 1,
      actionOccurrences: 7,
      supportedConditionOccurrences: 1,
      supportedActionOccurrences: 7,
      executedConditionOccurrences: 1,
      executedActionOccurrences: 7,
    });
    expect(analysis.frames[0]?.unsupported).toEqual([]);
  });

  it('marks unsupported ids and non-constant expressions without executing them', () => {
    const base = eventIr();
    const unsupportedLine: EventIR = {
      id: 'frame:2/event:2',
      index: 2,
      flags: 0,
      conditions: [
        {
          objectType: 2,
          id: -3,
          flags: 0,
          parameterCount: 0,
          parameters: [],
          targetDefinitionId: 'object:8',
        },
      ],
      actions: [
        {
          objectType: 2,
          id: 31,
          flags: 0,
          parameterCount: 2,
          parameters: [
            { code: 50, short: 0 },
            {
              code: 22,
              comparison: 0,
              expressions: [{ objectType: 2, id: 16, objectInfo: 1 }],
            },
          ],
          targetDefinitionId: 'object:8',
        },
      ],
    };
    const patched: ProjectIR = {
      ...base,
      frames: base.frames.map((frame) =>
        frame.id === 'frame:2' ? { ...frame, events: [...(frame.events ?? []), unsupportedLine] } : frame,
      ),
    };
    const analysis = analyzeProjectEvents(patched);
    expect(analysis.totals.executableLines).toBe(1);
    expect(analysis.totals.executedConditionOccurrences).toBe(1);
    expect(analysis.totals.executedActionOccurrences).toBe(7);
    const unsupported = analysis.frames[0]?.unsupported ?? [];
    expect(unsupported).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'condition', objectType: 2, id: -3, reason: 'not-implemented', count: 1 }),
        expect.objectContaining({ kind: 'action', objectType: 2, id: 31, reason: 'parameters', count: 1 }),
      ]),
    );
  });

  it('decodes Fusion direction masks and rejects non-constant directions', () => {
    const directionAction = (parameters: EventItemIR['parameters']): EventItemIR => ({
      objectType: 2,
      id: 23,
      flags: 0,
      parameterCount: parameters.length,
      parameters,
      targetDefinitionId: 'object:8',
    });
    const single = analyzeExtraAction(directionAction([{ code: 29, int: 32 }]));
    expect(single?.actions[0]?.compiled).toEqual({
      kind: 'setDirection',
      target: 'object:8',
      direction: 5,
    });
    const anyDirection = analyzeExtraAction(directionAction([{ code: 29, int: 0 }]));
    const anyCompiled = anyDirection?.actions[0]?.compiled as { directions?: number[] } | undefined;
    expect(anyCompiled?.directions).toHaveLength(32);
    expect(anyCompiled?.directions?.[0]).toBe(0);
    expect(anyCompiled?.directions?.[31]).toBe(31);
    const twoBits = analyzeExtraAction(directionAction([{ code: 29, int: 5 }]));
    expect(twoBits?.actions[0]?.compiled).toEqual({
      kind: 'setDirection',
      target: 'object:8',
      directions: [0, 2],
    });
    const expression = analyzeExtraAction(
      directionAction([
        {
          code: 22,
          comparison: 0,
          expressions: [{ objectType: -1, id: 0, dataSize: 10, value: 7 }],
        },
      ]),
    );
    expect(expression?.actions[0]?.compiled).toEqual({
      kind: 'setDirection',
      target: 'object:8',
      direction: 7,
    });
    const nonConstant = analyzeExtraAction(
      directionAction([
        {
          code: 22,
          comparison: 0,
          expressions: [{ objectType: 2, id: 16, objectInfo: 1 }],
        },
      ]),
    );
    expect(nonConstant?.actions[0]).toMatchObject({ supported: false, reason: 'parameters' });
  });

  it('validates animation action targets and constant parameters without marking other ids supported', () => {
    const animationAction = (id: number, actionParameters: EventItemIR['parameters']): EventItemIR => ({
      objectType: 2,
      id,
      flags: 0,
      parameterCount: actionParameters.length,
      parameters: actionParameters,
      targetDefinitionId: 'object:8',
    });
    const valid = analyzeExtraAction(animationAction(17, [{ code: 10, short: 1 }]));
    expect(valid?.actions[0]?.compiled).toEqual({
      kind: 'setAnimation',
      target: 'object:8',
      animationIndex: 1,
    });
    const fromExpression = analyzeExtraAction(
      animationAction(17, [
        {
          code: 22,
          comparison: 0,
          expressions: [{ objectType: -1, id: 0, dataSize: 10, value: 0 }],
        },
      ]),
    );
    expect(fromExpression?.actions[0]?.compiled).toMatchObject({
      kind: 'setAnimation',
      animationIndex: 0,
    });
    const outOfRange = analyzeExtraAction(animationAction(17, [{ code: 10, short: 9 }]));
    expect(outOfRange?.actions[0]).toMatchObject({ supported: false, reason: 'parameters' });
    const nonConstant = analyzeExtraAction(
      animationAction(17, [
        {
          code: 22,
          comparison: 0,
          expressions: [{ objectType: 2, id: 16, objectInfo: 1 }],
        },
      ]),
    );
    expect(nonConstant?.actions[0]).toMatchObject({ supported: false, reason: 'parameters' });

    const frameAction = (parameters: EventItemIR['parameters']): EventItemIR =>
      animationAction(40, parameters);
    const frame = analyzeExtraAction(
      frameAction([
        {
          code: 22,
          comparison: 0,
          expressions: [{ objectType: -1, id: 0, dataSize: 10, value: 2 }],
        },
      ]),
    );
    expect(frame?.actions[0]?.compiled).toEqual({
      kind: 'setFrame',
      target: 'object:8',
      frame: 2,
    });
    const nonConstantFrame = analyzeExtraAction(
      frameAction([
        {
          code: 22,
          comparison: 0,
          expressions: [{ objectType: 2, id: 16, objectInfo: 1 }],
        },
      ]),
    );
    expect(nonConstantFrame?.actions[0]).toMatchObject({
      supported: false,
      reason: 'parameters',
    });

    // Restore animation is a real Action id (2:20 in the reference), but its
    // semantics need movement state we do not model yet. It must stay reported
    // instead of being marked supported.
    const restore = analyzeExtraAction(animationAction(20, []));
    expect(restore?.actions[0]).toMatchObject({ supported: false, reason: 'not-implemented' });

    // Without animation data the target is an Active with a plain Sprite2D,
    // so the animation selection actions cannot be executed.
    const withoutAnimations = appendAction(animationAction(17, [{ code: 10, short: 0 }]));
    const stripped: ProjectIR = {
      ...withoutAnimations,
      definitions: withoutAnimations.definitions.map((definition) => {
        if (definition.id === 'object:8' && definition.kind === 'active') {
          const { animations: _animations, ...rest } = definition;
          return rest;
        }
        return definition;
      }),
    };
    const lostTarget = analyzeExtraAction(
      animationAction(17, [{ code: 10, short: 0 }]),
      stripped,
    );
    expect(lostTarget?.actions[0]).toMatchObject({ supported: false, reason: 'target' });
  });
});

describe('runtime event data', () => {
  it('compiles executable lines into the JSON program', () => {
    const ir = eventIr();
    const analysis = analyzeProjectEvents(ir);
    const data = buildEventRuntimeData(ir, analysis, [
      {
        frameId: 'frame:2',
        instanceNodePaths: new Map([
          ['frame:2/instance:17', 'Layer_0001/Instance_0001'],
          ['frame:2/instance:18', 'Layer_0001/Instance_0002'],
        ]),
      },
    ]);
    expect(data.frames).toHaveLength(1);
    const frame = data.frames[0];
    expect(frame?.program).toHaveLength(1);
    expect(frame?.program[0]).toMatchObject({
      kind: 'event',
      id: 'frame:2/event:1',
      conditions: [{ kind: 'always', negate: false }],
    });
    expect(frame?.program[0]?.actions?.map((action) => action.kind)).toEqual([
      'setVar',
      'setFlag',
      'setDirection',
      'setAnimation',
      'setFrame',
      'forceDirection',
      'setCounter',
    ]);
    expect(frame?.program[0]?.actions?.[2]).toMatchObject({ direction: 5 });
    expect(frame?.program[0]?.actions?.[3]).toMatchObject({
      kind: 'setAnimation',
      animationIndex: 1,
    });
    expect(frame?.program[0]?.actions?.[4]).toMatchObject({ kind: 'setFrame', frame: 1 });
    expect(frame?.program[0]?.actions?.[5]).toMatchObject({
      kind: 'forceDirection',
      direction: 0,
    });
    expect(frame?.instances.map((instance) => instance.node)).toEqual([
      'Layer_0001/Instance_0001',
      'Layer_0001/Instance_0002',
    ]);
    expect(frame?.definitions.map((definition) => definition['id'])).toEqual(['object:8', 'object:9']);
    expect(frame?.definitions[0]?.['animations']).toEqual([
      {
        name: 'idle',
        directions: [
          { direction: 0, animation: 'anim_0_idle_dir_0' },
          { direction: 5, animation: 'anim_0_idle_dir_5' },
        ],
      },
      {
        name: 'run',
        directions: [
          { direction: 0, animation: 'anim_1_run_dir_0' },
          { direction: 5, animation: 'anim_1_run_dir_5' },
        ],
      },
    ]);
    expect(frame?.definitions[0]?.['initialAnimation']).toBe(0);
    expect(frame?.definitions[0]?.['initialDirection']).toBe(0);
  });
});
