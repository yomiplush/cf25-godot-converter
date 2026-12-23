import { describe, expect, it } from 'vitest';
import type { EventExpressionIR, EventIR, EventItemIR, ProjectIR } from '../src/ir/types.ts';
import { analyzeProjectEvents, evaluateNumericExpression } from '../src/events/semantics.ts';
import { compileNumericExpression, compileStringExpression } from '../src/events/expressions.ts';
import { buildEventRuntimeData } from '../src/events/runtime-data.ts';
import { eventFeaturesIr, eventIr } from './helpers.ts';

function number(value: number): EventExpressionIR {
  return { objectType: -1, id: 0, value };
}

function op(id: number): EventExpressionIR {
  return { objectType: 0, id };
}

function appendActions(actions: readonly EventItemIR[]): ProjectIR {
  const base = eventIr();
  const line: EventIR = {
    id: 'frame:2/event:extra',
    index: 99,
    flags: 0,
    conditions: [
      { objectType: -1, id: -1, flags: 0, parameterCount: 0, parameters: [] },
    ],
    actions: [...actions],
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

function appendAction(action: EventItemIR): ProjectIR {
  return appendActions([action]);
}

function analyzeExtraAction(
  action: EventItemIR,
  ir: ProjectIR = appendAction(action),
) {
  const analysis = analyzeProjectEvents(ir);
  return analysis.frames[0]?.lines.find((line) => line.event.id === 'frame:2/event:extra');
}

function appendCondition(condition: EventItemIR): ProjectIR {
  const base = eventIr();
  const line: EventIR = {
    id: 'frame:2/event:extra',
    index: 99,
    flags: 0,
    conditions: [condition],
    actions: [],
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

function analyzeExtraCondition(
  condition: EventItemIR,
  ir: ProjectIR = appendCondition(condition),
) {
  const analysis = analyzeProjectEvents(ir);
  return analysis.frames[0]?.lines.find((line) => line.event.id === 'frame:2/event:extra');
}

function activeCondition(
  id: number,
  parameters: EventItemIR['parameters'],
  target = 'object:8',
): EventItemIR {
  return {
    objectType: 2,
    id,
    flags: 0,
    parameterCount: parameters.length,
    parameters,
    targetDefinitionId: target,
  };
}

function activeAction(
  id: number,
  parameters: EventItemIR['parameters'],
  target = 'object:8',
): EventItemIR {
  return {
    objectType: 2,
    id,
    flags: 0,
    parameterCount: parameters.length,
    parameters,
    targetDefinitionId: target,
  };
}

function constantExpression(value: number): EventExpressionIR {
  return { objectType: -1, id: 0, dataSize: 10, value };
}

function objectExpression(id: number, target = 'object:8', index?: number): EventExpressionIR {
  return {
    objectType: 2,
    id,
    ...(index === undefined ? {} : { index }),
    targetDefinitionId: target,
  };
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
  it('supports unary minus tokens and the RANDOMRANGE argument encoding', () => {
    expect(evaluateNumericExpression([op(4), number(6)])).toBe(-6);
    expect(
      compileNumericExpression(
        [
          objectExpression(11, 'object:8'),
          op(2),
          { objectType: -1, id: 65 },
          op(4),
          number(6),
          { objectType: -1, id: -3 },
          number(6),
          { objectType: -1, id: -2 },
        ],
        eventIr(),
      ),
    ).toEqual({
      kind: 'expression',
      expression: {
        program: [
          { op: 'object', objectType: 2, id: 11, target: 'object:8' },
          0,
          6,
          { op: 'binary', id: 4 },
          6,
          { op: 'call', id: 65, argc: 2 },
          { op: 'binary', id: 2 },
        ],
      },
    });
  });
});

describe('runtime expression programs', () => {
  it('compiles frame virtual dimensions instead of folding them to zero', () => {
    expect(compileNumericExpression([{ objectType: -3, id: 11 }], eventIr())).toEqual({
      kind: 'expression',
      expression: { program: [{ op: 'system', id: 11 }] },
    });
    expect(compileNumericExpression([{ objectType: -3, id: 12 }], eventIr())).toEqual({
      kind: 'expression',
      expression: { program: [{ op: 'system', id: 12 }] },
    });
  });
});

describe('event support analysis', () => {
  it('counts supported and executable occurrences separately', () => {
    const analysis = analyzeProjectEvents(eventIr());
    expect(analysis.totals).toEqual({
      eventLines: 16,
      executableLines: 15,
      conditionOccurrences: 21,
      actionOccurrences: 26,
      supportedConditionOccurrences: 21,
      supportedActionOccurrences: 26,
      executedConditionOccurrences: 20,
      executedActionOccurrences: 26,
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
          id: -12,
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
    expect(analysis.totals.executableLines).toBe(15);
    expect(analysis.totals.executedConditionOccurrences).toBe(20);
    expect(analysis.totals.executedActionOccurrences).toBe(26);
    const unsupported = analysis.frames[0]?.unsupported ?? [];
    expect(unsupported).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'condition', objectType: 2, id: -12, reason: 'not-implemented', count: 1 }),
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

    // Restore animation (2:20) is implemented as returning to the object's
    // default animation. Shuffle (2:25) still needs frame-order playback that
    // the Godot runtime does not model, so it stays reported.
    const restore = analyzeExtraAction(animationAction(20, []));
    expect(restore?.actions[0]?.compiled).toEqual({
      kind: 'restoreAnimation',
      target: 'object:8',
    });
    const shuffle = analyzeExtraAction(animationAction(25, []));
    expect(shuffle?.actions[0]).toMatchObject({ supported: false, reason: 'not-implemented' });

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

describe('event tree, OR and trigger structure', () => {
  it('keeps parent/child groups, OR branches and ONLOOP triggers in the runtime tree', () => {
    const ir = eventIr();
    const analysis = analyzeProjectEvents(ir);
    const frame = analysis.frames[0];
    const orLine = frame?.lines.find((line) => line.event.index === 2);
    expect(orLine?.conditions.map((condition) => condition.compiled?.kind)).toEqual([
      'never',
      'or',
      'always',
    ]);
    const data = buildEventRuntimeData(ir, analysis, [
      {
        frameId: 'frame:2',
        instanceNodePaths: new Map([
          ['frame:2/instance:17', 'Layer_0001/Instance_0001'],
          ['frame:2/instance:18', 'Layer_0001/Instance_0002'],
        ]),
      },
    ]);
    const program = data.frames[0]?.program ?? [];
    const parent = program.find((node) => node.id === 'frame:2/event:3');
    expect(parent?.children?.map((node) => node.id)).toEqual(['frame:2/event:4']);
    const neverParent = program.find((node) => node.id === 'frame:2/event:5');
    expect(neverParent?.children?.map((node) => node.id)).toEqual(['frame:2/event:6']);
    const loopEvent = program.find((node) => node.id === 'frame:2/event:9');
    expect(loopEvent?.triggers).toEqual(['loop:test']);
    expect(loopEvent?.conditions?.[0]).toMatchObject({ kind: 'onLoop', loopName: 'TEST' });
    expect(data.frameScenes).toEqual([
      { index: 2, path: 'res://frames/f_0002.tscn' },
      { index: 3, path: 'res://frames/f_0003.tscn' },
    ]);
    expect(data.frames[0]?.definitions.map((definition) => definition['id'])).toContain('object:10');
  });
});

describe('new event semantics', () => {
  it('compiles active animation, fixed-value and overlap conditions', () => {
    const playing = analyzeExtraCondition(
      activeCondition(-3, [{ code: 10, short: 0 }]),
    );
    expect(playing?.conditions[0]?.compiled).toEqual({
      kind: 'animPlaying',
      negate: false,
      target: 'object:8',
      animationIndex: 0,
    });
    const ended = analyzeExtraCondition(activeCondition(-2, [{ code: 10, short: 1 }]));
    expect(ended?.conditions[0]?.compiled).toEqual({
      kind: 'animEnded',
      negate: false,
      target: 'object:8',
      animationIndex: 1,
    });
    const frame = analyzeExtraCondition(
      activeCondition(-1, [
        { code: 23, comparison: 3, expressions: [constantExpression(2)] },
      ]),
    );
    expect(frame?.conditions[0]?.compiled).toEqual({
      kind: 'frameCompare',
      negate: false,
      target: 'object:8',
      comparison: 3,
      value: 2,
    });
    const fixed = analyzeExtraCondition(
      activeCondition(-26, [
        { code: 23, comparison: 0, expressions: [objectExpression(12, 'object:10')] },
      ]),
    );
    expect(fixed?.conditions[0]?.compiled).toMatchObject({
      kind: 'fixedCompare',
      negate: false,
      target: 'object:8',
      comparison: 0,
      expression: {
        program: [{ op: 'object', objectType: 2, id: 12, target: 'object:10' }],
      },
    });
    const overlap = analyzeExtraCondition(
      activeCondition(-4, [
        {
          code: 1,
          object: {
            objectInfo: 0,
            objectInfoList: 0,
            objectType: 2,
            targetDefinitionId: 'object:10',
          },
        },
      ]),
    );
    expect(overlap?.conditions[0]?.compiled).toEqual({
      kind: 'overlap',
      negate: false,
      target: 'object:8',
      target2: 'object:10',
    });
    const collision = analyzeExtraCondition(
      activeCondition(-14, [{ code: 1, object: { objectInfo: 0, objectInfoList: 0, objectType: 2, targetDefinitionId: 'object:10' } }]),
    );
    expect(collision?.conditions[0]?.compiled).toMatchObject({ kind: 'overlap', target2: 'object:10' });
    const background = analyzeExtraCondition(activeCondition(-23, []));
    expect(background?.conditions[0]).toMatchObject({
      supported: true,
      compiled: { kind: 'backgroundCollision', target: 'object:8', negate: false },
    });
    const backgroundTrigger = analyzeExtraCondition(activeCondition(-13, []));
    expect(backgroundTrigger?.conditions[0]).toMatchObject({
      supported: true,
      compiled: { kind: 'backgroundCollision', target: 'object:8', negate: false },
    });
  });

  it('compiles dynamic comparisons, loop markers and extension alterable values', () => {
    const dynamicCompare = analyzeExtraCondition(
      activeCondition(-27, [
        { code: 50, short: 0 },
        {
          code: 23,
          comparison: 0,
          expressions: [objectExpression(16, 'object:8', 0)],
        },
      ]),
    );
    expect(dynamicCompare?.conditions[0]?.compiled).toMatchObject({
      kind: 'varCompare',
      target: 'object:8',
      valueIndex: 0,
      comparison: 0,
      expression: {
        program: [{ op: 'object', objectType: 2, id: 16, target: 'object:8', index: 0 }],
      },
    });
    const onLoop = analyzeExtraCondition({
      objectType: -1,
      id: -16,
      flags: 0,
      parameterCount: 1,
      parameters: [
        {
          code: 45,
          comparison: 0,
          expressions: [{ objectType: -1, id: 3, dataSize: 16, value: 'TEST' }],
        },
      ],
    });
    expect(onLoop?.conditions[0]?.compiled).toEqual({
      kind: 'onLoop',
      negate: false,
      loopName: 'TEST',
    });
    const once = analyzeExtraCondition({
      objectType: -1,
      id: -6,
      flags: 0,
      parameterCount: 0,
      parameters: [],
    });
    expect(once?.conditions[0]?.compiled).toEqual({ kind: 'once', negate: false });
    const notAlways = analyzeExtraCondition({
      objectType: -1,
      id: -7,
      flags: 0,
      parameterCount: 0,
      parameters: [],
    });
    expect(notAlways?.conditions[0]?.compiled).toEqual({ kind: 'notAlways', negate: false });
    const extensionCompare = analyzeExtraCondition({
      objectType: 37,
      id: -27,
      flags: 0,
      parameterCount: 2,
      parameters: [
        { code: 50, short: 0 },
        { code: 23, comparison: 0, expressions: [constantExpression(1)] },
      ],
      targetDefinitionId: 'object:10',
    });
    expect(extensionCompare?.conditions[0]?.compiled).toMatchObject({
      kind: 'varCompare',
      target: 'object:10',
      valueIndex: 0,
      value: 1,
    });
  });

  it('compiles the remaining common Active actions and frame transitions', () => {
    const speed = analyzeExtraAction(activeAction(6, [{ code: 15, comparison: 0, expressions: [constantExpression(3)] }]));
    expect(speed?.actions[0]?.compiled).toEqual({ kind: 'setSpeed', target: 'object:8', value: 3 });
    const animationSpeed = analyzeExtraAction(
      activeAction(19, [{ code: 15, comparison: 0, expressions: [constantExpression(200)] }]),
    );
    expect(animationSpeed?.actions[0]?.compiled).toEqual({
      kind: 'setAnimationSpeed',
      target: 'object:8',
      value: 200,
    });
    for (const [id, kind] of [
      [15, 'stopAnimation'],
      [16, 'startAnimation'],
      [20, 'restoreAnimation'],
      [21, 'restoreDirection'],
      [22, 'restoreAnimationSpeed'],
      [41, 'restoreFrame'],
    ] as const) {
      const animation = analyzeExtraAction(activeAction(id, []));
      expect(animation?.actions[0]?.compiled).toEqual({ kind, target: 'object:8' });
    }
    const dispatch = analyzeExtraAction(
      activeAction(34, [
        { code: 50, short: 1 },
        { code: 22, comparison: 0, expressions: [constantExpression(0)] },
        { code: 25, int: 0 },
      ]),
    );
    expect(dispatch?.actions[0]?.compiled).toEqual({
      kind: 'dispatchVar',
      target: 'object:8',
      valueIndex: 1,
      value: 0,
    });
    const deceleration = analyzeExtraAction(
      activeAction(43, [{ code: 15, comparison: 0, expressions: [constantExpression(30)] }]),
    );
    expect(deceleration?.actions[0]?.compiled).toEqual({
      kind: 'setDeceleration',
      target: 'object:8',
      value: 30,
    });
    const moveAfter = analyzeExtraAction(
      activeAction(60, [
        { code: 1, object: { objectInfo: 0, objectInfoList: 0, objectType: 2, targetDefinitionId: 'object:10' } },
      ]),
    );
    expect(moveAfter?.actions[0]?.compiled).toEqual({
      kind: 'moveAfter',
      target: 'object:8',
      target2: 'object:10',
    });
    const moveBefore = analyzeExtraAction(
      activeAction(59, [
        { code: 1, object: { objectInfo: 0, objectInfoList: 0, objectType: 2, targetDefinitionId: 'object:10' } },
      ]),
    );
    expect(moveBefore?.actions[0]?.compiled).toEqual({
      kind: 'moveBefore',
      target: 'object:8',
      target2: 'object:10',
    });
    const lookAt = analyzeExtraAction(
      activeAction(14, [
        {
          code: 16,
          position: {
            objectInfoParent: 65535,
            flags: 0,
            x: 10,
            y: 20,
            slope: 0,
            angle: 0,
            direction: 0,
            typeParent: 0,
            objectInfoList: 0,
            layer: 0,
          },
        },
      ]),
    );
    expect(lookAt?.actions[0]?.compiled).toMatchObject({ kind: 'lookAt', target: 'object:8' });
    const parentPosition = analyzeExtraAction(
      activeAction(1, [
        {
          code: 16,
          position: {
            objectInfoParent: 1,
            parentDefinitionId: 'object:10',
            flags: 8,
            x: 0,
            y: 0,
            slope: 0,
            angle: 0,
            direction: 0,
            typeParent: 0,
            objectInfoList: 0,
            layer: 0,
          },
        },
      ]),
    );
    expect(parentPosition?.actions[0]?.compiled).toMatchObject({
      kind: 'setPosition',
      target: 'object:8',
      position: { parentDefinitionId: 'object:10' },
    });
    const startLoop = analyzeExtraAction({
      objectType: -1,
      id: 14,
      flags: 0,
      parameterCount: 2,
      parameters: [
        {
          code: 45,
          comparison: 0,
          expressions: [{ objectType: -1, id: 3, dataSize: 16, value: 'TEST' }],
        },
        { code: 22, comparison: 0, expressions: [constantExpression(3)] },
      ],
    });
    expect(startLoop?.actions[0]?.compiled).toEqual({
      kind: 'startLoop',
      loopName: 'TEST',
      value: 3,
    });
    const goToFrame = analyzeExtraAction({
      objectType: -3,
      id: 2,
      flags: 0,
      parameterCount: 1,
      parameters: [{ code: 26, short: 2 }],
    });
    expect(goToFrame?.actions[0]?.compiled).toEqual({ kind: 'goToFrame', frameIndex: 3 });
    const restart = analyzeExtraAction({
      objectType: -3,
      id: 6,
      flags: 0,
      parameterCount: 0,
      parameters: [],
    });
    expect(restart?.actions[0]?.compiled).toEqual({ kind: 'restartFrame' });
    const display = analyzeExtraAction({
      objectType: -3,
      id: 7,
      flags: 0,
      parameterCount: 1,
      parameters: [
        {
          code: 16,
          position: {
            objectInfoParent: 65535,
            flags: 0,
            x: 100,
            y: 200,
            slope: 0,
            angle: 0,
            direction: 0,
            typeParent: 0,
            objectInfoList: 0,
            layer: 0,
          },
        },
      ],
    });
    expect(display?.actions[0]?.compiled).toMatchObject({ kind: 'centerDisplay' });
    const create = analyzeExtraAction({
      objectType: -5,
      id: 0,
      flags: 0,
      parameterCount: 1,
      parameters: [
        {
          code: 9,
          position: {
            objectInfoParent: 1,
            parentDefinitionId: 'object:8',
            flags: 8,
            x: 0,
            y: 0,
            slope: 0,
            angle: 0,
            direction: 0,
            typeParent: 0,
            objectInfoList: 0,
            layer: 0,
          },
          create: {
            position: {
              objectInfoParent: 1,
              parentDefinitionId: 'object:8',
              flags: 8,
              x: 0,
              y: 0,
              slope: 0,
              angle: 0,
              direction: 0,
              typeParent: 0,
              objectInfoList: 0,
              layer: 0,
            },
            objectInstances: 0,
            objectInfo: 10,
            targetDefinitionId: 'object:10',
          },
        },
      ],
    });
    expect(create?.actions[0]?.compiled).toMatchObject({
      kind: 'create',
      createTarget: 'object:10',
    });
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
    expect(frame?.program).toHaveLength(14);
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
    expect(frame?.definitions.map((definition) => definition['id'])).toEqual([
      'object:10',
      'object:11',
      'object:12',
      'object:13',
      'object:14',
      'object:8',
      'object:9',
    ]);
    const playerDefinition = frame?.definitions.find((definition) => definition['id'] === 'object:8');
    expect(playerDefinition?.['animations']).toEqual([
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
    expect(playerDefinition?.['initialAnimation']).toBe(0);
    expect(playerDefinition?.['initialDirection']).toBe(0);
  });
});

describe('qualifiers, backdrop collisions and Move Safely 2', () => {
  it('compiles qualifier targets, background tests and Move Safely 2 events', () => {
    const frame = analyzeProjectEvents(eventIr()).frames[0];
    const line = (index: number) => frame?.lines.find((entry) => entry.event.index === index);

    expect(line(13)?.actions[0]?.compiled).toEqual({
      kind: 'setVar',
      target: 'qualifier:5',
      valueIndex: 0,
      value: 9,
    });
    expect(line(14)?.conditions[1]?.compiled).toEqual({
      kind: 'backgroundCollision',
      negate: false,
      target: 'object:8',
    });

    const moveSafely = line(15);
    expect(moveSafely?.actions.map((action) => action.compiled?.kind)).toEqual([
      'msAddObject',
      'msPrepare',
      'setX',
      'msCommence',
    ]);
    expect(moveSafely?.actions[0]?.compiled).toEqual({
      kind: 'msAddObject',
      target: 'object:14',
      target2: 'object:8',
      value: 1,
    });

    expect(line(16)?.conditions[0]?.compiled).toEqual({
      kind: 'onSafety',
      negate: false,
      target: 'object:14',
    });
    expect(line(16)?.conditions[1]?.compiled).toMatchObject({
      kind: 'fixedCompare',
      target: 'object:8',
      comparison: 0,
      expression: {
        program: [{ op: 'object', objectType: 37, id: 82, target: 'object:14' }],
      },
    });
  });

  it('compiles GetFixed only for a Move Safely 2 target', () => {
    expect(
      compileNumericExpression(
        [{ objectType: 37, id: 82, objectInfo: 0, targetDefinitionId: 'object:14' }],
        eventIr(),
      ),
    ).toEqual({
      kind: 'expression',
      expression: { program: [{ op: 'object', objectType: 37, id: 82, target: 'object:14' }] },
    });
    expect(
      compileNumericExpression(
        [{ objectType: 37, id: 82, objectInfo: 0, targetDefinitionId: 'object:8' }],
        eventIr(),
      ),
    ).toBeUndefined();
  });

  it('serializes qualifier target groups and Move Safely 2 actions', () => {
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
    const frame = data.frames[0];
    expect(frame?.targetGroups).toEqual([
      {
        key: 'qualifier:5',
        name: 'Group.Enemies',
        itemType: 2,
        definitions: ['object:12', 'object:13'],
      },
    ]);
    expect(frame?.program.find((node) => node.id === 'frame:2/event:13')?.actions).toEqual([
      { kind: 'setVar', target: 'qualifier:5', valueIndex: 0, value: 9 },
    ]);
    expect(
      frame?.program.find((node) => node.id === 'frame:2/event:15')?.actions?.map((action) => action.kind),
    ).toEqual(['msAddObject', 'msPrepare', 'setX', 'msCommence']);
    expect(
      frame?.program.find((node) => node.id === 'frame:2/event:16')?.conditions?.map((condition) => condition.kind),
    ).toEqual(['onSafety', 'fixedCompare']);
  });

  it('does not accept Move Safely 2 actions on a non-extension target', () => {
    const base = eventIr();
    const line: EventIR = {
      id: 'frame:2/event:extra',
      index: 99,
      flags: 0,
      conditions: [
        { objectType: -1, id: -1, flags: 0, parameterCount: 0, parameters: [] },
      ],
      actions: [
        {
          objectType: 37,
          id: 80,
          flags: 0,
          parameterCount: 0,
          parameters: [],
          targetDefinitionId: 'object:8',
        },
      ],
    };
    const patched: ProjectIR = {
      ...base,
      frames: base.frames.map((frame) =>
        frame.id === 'frame:2'
          ? { ...frame, events: [...(frame.events ?? []), line] }
          : frame,
      ),
    };
    const analysis = analyzeProjectEvents(patched);
    const extra = analysis.frames[0]?.lines.find((entry) => entry.event.index === 99);
    expect(extra?.actions[0]).toMatchObject({ supported: false, reason: 'target' });
  });
});

describe('score, lives, cursor, Q&A and Move Safely Set Distance', () => {
  it('compiles score/lives system actions and cursor toggles', () => {
    const frame = analyzeProjectEvents(eventFeaturesIr()).frames[0];
    const line = frame?.lines.find((entry) => entry.event.index === 17);
    expect(line?.actions.map((action) => action.compiled?.kind)).toEqual([
      'setScore',
      'addScore',
      'subScore',
      'setLives',
      'addLives',
      'subLives',
      'hideCursor',
      'showCursor',
    ]);
    expect(line?.actions[0]?.compiled).toEqual({ kind: 'setScore', player: 0, value: 120 });
    expect(line?.actions[2]?.compiled).toEqual({ kind: 'subScore', player: 0, value: 10 });
    expect(line?.actions[5]?.compiled).toEqual({ kind: 'subLives', player: 0, value: 1 });
    expect(line?.actions[6]?.compiled).toEqual({ kind: 'hideCursor' });
  });

  it('compiles ASK QUESTION (4:80) at a resolved position', () => {
    const base = eventFeaturesIr();
    const line: EventIR = {
      id: 'frame:2/event:extra',
      index: 99,
      flags: 0,
      conditions: [
        { objectType: -1, id: -1, flags: 0, parameterCount: 0, parameters: [] },
      ],
      actions: [
        {
          objectType: 4,
          id: 80,
          flags: 0,
          parameterCount: 1,
          parameters: [
            {
              code: 9,
              create: {
                position: {
                  objectInfoParent: 0xffff,
                  flags: 0,
                  x: 30,
                  y: 40,
                  slope: 0,
                  angle: 0,
                  direction: 0,
                  typeParent: 0,
                  objectInfoList: 0,
                  layer: 0,
                },
                objectInstances: 0,
                objectInfo: 0,
                targetDefinitionId: 'object:15',
              },
            },
          ],
        },
      ],
    };
    const patched = {
      ...base,
      frames: base.frames.map((frame) =>
        frame.id === 'frame:2'
          ? { ...frame, events: [...(frame.events ?? []), line] }
          : frame,
      ),
    };
    const analysis = analyzeProjectEvents(patched);
    const extra = analysis.frames[0]?.lines.find((entry) => entry.event.id === 'frame:2/event:extra');
    expect(extra?.actions[0]?.compiled).toMatchObject({
      kind: 'askQuestion',
      createTarget: 'object:15',
      createPosition: { objectInfoParent: 0xffff, x: 30, y: 40 },
    });
  });

  it('compiles Q&A answer conditions with the question object as target', () => {
    const frame = analyzeProjectEvents(eventFeaturesIr()).frames[0];
    const line = (index: number) => frame?.lines.find((entry) => entry.event.index === index);
    expect(line(18)?.conditions[0]?.compiled).toEqual({
      kind: 'qExact',
      negate: false,
      target: 'object:15',
    });
    expect(line(19)?.conditions[0]?.compiled).toEqual({
      kind: 'qFalse',
      negate: false,
      target: 'object:15',
    });
    expect(line(20)?.conditions[0]?.compiled).toEqual({
      kind: 'qEqual',
      negate: false,
      target: 'object:15',
      value: 1,
    });
    expect(line(18)?.actions[0]?.compiled).toEqual({
      kind: 'setVar',
      target: 'object:8',
      valueIndex: 10,
      value: 321,
    });
  });

  it('serializes Q&A triggers, answer flags and system actions into runtime data', () => {
    const ir = eventFeaturesIr();
    const analysis = analyzeProjectEvents(ir);
    const data = buildEventRuntimeData(ir, analysis, [
      { frameId: 'frame:2', instanceNodePaths: new Map() },
    ]);
    const frame = data.frames[0];
    const question = frame?.definitions.find((definition) => definition['id'] === 'object:15');
    expect(question?.['answers']).toEqual([
      { text: 'Left', flags: 256, correct: true },
      { text: 'Right', flags: 0, correct: false },
    ]);
    expect(
      frame?.program.find((node) => node.id === 'frame:2/event:18')?.triggers,
    ).toEqual(['qexact:object:15']);
    expect(
      frame?.program.find((node) => node.id === 'frame:2/event:19')?.triggers,
    ).toEqual(['qfalse:object:15']);
    expect(
      frame?.program.find((node) => node.id === 'frame:2/event:20')?.triggers,
    ).toEqual(['qequal:object:15']);
    expect(
      frame?.program.find((node) => node.id === 'frame:2/event:17')?.actions?.map((action) => action.kind),
    ).toEqual([
      'setScore',
      'addScore',
      'subScore',
      'setLives',
      'addLives',
      'subLives',
      'hideCursor',
      'showCursor',
    ]);
  });

  it('compiles Move Safely 2 Set Distance action 37:85', () => {
    const line = analyzeExtraAction({
      objectType: 37,
      id: 85,
      flags: 0,
      parameterCount: 1,
      parameters: [{ code: 22, comparison: 0, expressions: [constantExpression(4)] }],
      targetDefinitionId: 'object:14',
    });
    expect(line?.actions[0]?.compiled).toEqual({
      kind: 'msSetDistance',
      target: 'object:14',
      value: 4,
    });
    const wrongTarget = analyzeExtraAction({
      objectType: 37,
      id: 85,
      flags: 0,
      parameterCount: 1,
      parameters: [{ code: 22, comparison: 0, expressions: [constantExpression(4)] }],
      targetDefinitionId: 'object:8',
    });
    expect(wrongTarget?.actions[0]).toMatchObject({ supported: false, reason: 'target' });
  });

  it('carries player control bindings into runtime data', () => {
    const base = eventIr();
    const ir: ProjectIR = {
      ...base,
      playerControls: [{ controlType: 5, keys: [38, 40, 37, 39, 32, 17, 16, 13] }],
    };
    const analysis = analyzeProjectEvents(ir);
    const data = buildEventRuntimeData(ir, analysis, [
      { frameId: 'frame:2', instanceNodePaths: new Map() },
    ]);
    expect(data.playerControls).toEqual([
      { controlType: 5, keys: [38, 40, 37, 39, 32, 17, 16, 13] },
    ]);
  });
});

describe('background collision mask completeness', () => {
  it('keeps background conditions unsupported when obstacle masks are incomplete', () => {
    const base = eventIr();
    const patched: ProjectIR = {
      ...base,
      frames: base.frames.map((frame) =>
        frame.id === 'frame:2' ? { ...frame, collisionMasksIncomplete: true } : frame,
      ),
    };
    const analysis = analyzeProjectEvents(patched);
    const background = analysis.frames[0]?.lines.find((line) => line.event.index === 14);
    expect(background?.conditions[1]).toMatchObject({ supported: false, reason: 'mask' });
  });
});

describe('extension object expressions', () => {
  it('compiles Window Control getters and a Clickteam Movement Controller call', () => {
    const base = eventIr();
    const ir: ProjectIR = {
      ...base,
      definitions: [
        ...base.definitions,
        {
          id: 'object:window',
          kind: 'empty',
          name: 'Window',
          sourceType: 'type-34',
          extensionName: 'Window Control',
          extensionFile: 'kcwctrl.mfx',
        },
        {
          id: 'object:cmc',
          kind: 'empty',
          name: 'CMC',
          sourceType: 'type-38',
          extensionName: 'Clickteam Movement Controller',
          extensionFile: 'clickteam-movement-controller.mfx',
        },
      ],
    };
    const windowExpression: EventExpressionIR[] = [
      constantExpression(800),
      op(2),
      { objectType: -1, id: -1 },
      {
        objectType: 34,
        id: 82,
        objectInfo: 0,
        objectInfoList: 0,
        targetDefinitionId: 'object:window',
      },
      op(4),
      {
        objectType: 34,
        id: 87,
        objectInfo: 0,
        objectInfoList: 0,
        targetDefinitionId: 'object:window',
      },
      { objectType: -1, id: -2 },
    ];
    const compiledWindow = compileNumericExpression(windowExpression, ir);
    expect(compiledWindow?.kind).toBe('expression');
    if (compiledWindow?.kind === 'expression') {
      expect(compiledWindow.expression.program.filter((entry) => typeof entry !== 'number' && entry.op === 'window')).toEqual([
        { op: 'window', id: 2 },
        { op: 'window', id: 7 },
      ]);
    }

    const cmcExpression: EventExpressionIR[] = [
      {
        objectType: 38,
        id: 135,
        objectInfo: 0,
        objectInfoList: 0,
        targetDefinitionId: 'object:cmc',
      },
      {
        objectType: 2,
        id: 12,
        objectInfo: 0,
        objectInfoList: 0,
        targetDefinitionId: 'object:8',
      },
      { objectType: -1, id: -3 },
      {
        objectType: 2,
        id: 12,
        objectInfo: 0,
        objectInfoList: 0,
        targetDefinitionId: 'object:10',
      },
      { objectType: -1, id: -2 },
    ];
    const compiledCmc = compileNumericExpression(cmcExpression, ir);
    expect(compiledCmc?.kind).toBe('expression');
    if (compiledCmc?.kind === 'expression') {
      expect(compiledCmc.expression.program).toContainEqual({
        op: 'extensionCall',
        objectType: 38,
        id: 55,
        argc: 2,
      });
    }
  });

  it('still rejects an extension expression on a target that is not that extension', () => {
    const base = eventIr();
    const tokens: EventExpressionIR[] = [
      {
        objectType: 34,
        id: 82,
        objectInfo: 0,
        objectInfoList: 0,
        targetDefinitionId: 'object:8',
      },
    ];
    expect(compileNumericExpression(tokens, base)).toBeUndefined();
  });
});

describe('Ini, The Big Box, text, flag, angle and quit events', () => {
  const iniDefinition = {
    id: 'object:ini',
    kind: 'empty' as const,
    name: 'Ini',
    sourceType: 'type-32',
    extensionName: 'Ini',
    extensionFile: 'kcini.mfx',
  };
  const bigBoxDefinition = {
    id: 'object:bigbox',
    kind: 'empty' as const,
    name: 'The Big Box',
    sourceType: 'type-33',
    extensionName: 'The Big Box',
    extensionFile: 'bigbox.mfx',
  };
  const withExtensions = (ir: ProjectIR): ProjectIR => ({
    ...ir,
    definitions: [...ir.definitions, iniDefinition, bigBoxDefinition],
  });
  const stringToken = (value: string): EventExpressionIR => ({
    objectType: -1,
    id: 3,
    value,
  });
  const literalToken = (value: number): EventExpressionIR => ({
    objectType: -1,
    id: 0,
    value,
  });
  const stringParameter = (value: string): EventItemIR['parameters'][number] => ({
    code: 45,
    comparison: 0,
    expressions: [stringToken(value)],
  });
  const numericParameter = (value: number): EventItemIR['parameters'][number] => ({
    code: 22,
    comparison: 0,
    expressions: [literalToken(value)],
  });

  it('compiles Ini actions, the Ini value expression, Big Box, external programs and text/flag/angle actions', () => {
    const actions: EventItemIR[] = [
      {
        objectType: 32,
        id: 80,
        flags: 0,
        parameterCount: 1,
        parameters: [stringParameter('G')],
        targetDefinitionId: 'object:ini',
      },
      {
        objectType: 32,
        id: 81,
        flags: 0,
        parameterCount: 1,
        parameters: [stringParameter('I')],
        targetDefinitionId: 'object:ini',
      },
      {
        objectType: 32,
        id: 85,
        flags: 0,
        parameterCount: 1,
        parameters: [stringParameter('42')],
        targetDefinitionId: 'object:ini',
      },
      {
        objectType: 32,
        id: 85,
        flags: 0,
        parameterCount: 1,
        parameters: [
          {
            code: 45,
            comparison: 0,
            expressions: [
              {
                objectType: 2,
                id: 19,
                objectInfo: 0,
                objectInfoList: 0,
                index: 0,
                targetDefinitionId: 'object:8',
              },
            ],
          },
        ],
        targetDefinitionId: 'object:ini',
      },
      {
        objectType: 32,
        id: 86,
        flags: 0,
        parameterCount: 1,
        parameters: [stringParameter('foo.ini')],
        targetDefinitionId: 'object:ini',
      },
      {
        objectType: 33,
        id: 101,
        flags: 0,
        parameterCount: 1,
        parameters: [stringParameter('helper.exe')],
        targetDefinitionId: 'object:bigbox',
      },
      {
        objectType: -1,
        id: 22,
        flags: 0,
        parameterCount: 3,
        parameters: [stringParameter('helper.exe'), stringParameter('-x'), { code: 60, short: 0 }],
      },
      {
        objectType: 2,
        id: 37,
        flags: 0,
        parameterCount: 1,
        parameters: [numericParameter(0)],
        targetDefinitionId: 'object:8',
      },
      {
        objectType: 2,
        id: 88,
        flags: 0,
        parameterCount: 2,
        parameters: [numericParameter(90), numericParameter(0)],
        targetDefinitionId: 'object:8',
      },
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
            expressions: [
              {
                objectType: 32,
                id: 80,
                objectInfo: 1,
                objectInfoList: 0,
                targetDefinitionId: 'object:ini',
              },
            ],
          },
        ],
        targetDefinitionId: 'object:8',
      },
      {
        objectType: 3,
        id: 88,
        flags: 0,
        parameterCount: 1,
        parameters: [stringParameter('Hi')],
        targetDefinitionId: 'object:9',
      },
      {
        objectType: 3,
        id: 2,
        flags: 0,
        parameterCount: 1,
        parameters: [numericParameter(100)],
        targetDefinitionId: 'object:9',
      },
      {
        objectType: 3,
        id: 3,
        flags: 0,
        parameterCount: 1,
        parameters: [numericParameter(50)],
        targetDefinitionId: 'object:9',
      },
      {
        objectType: 3,
        id: 56,
        flags: 0,
        parameterCount: 1,
        parameters: [{ code: 24, color: [1, 2, 3] }],
        targetDefinitionId: 'object:9',
      },
    ];
    const ir = withExtensions(appendActions(actions));
    const line = analyzeProjectEvents(ir).frames[0]?.lines.find(
      (entry) => entry.event.id === 'frame:2/event:extra',
    );
    expect(line?.actions.map((action) => action.compiled)).toEqual([
      { kind: 'iniSetGroup', target: 'object:ini', stringValue: 'G' },
      { kind: 'iniSetItem', target: 'object:ini', stringValue: 'I' },
      { kind: 'iniSetString', target: 'object:ini', stringValue: '42' },
      {
        kind: 'iniSetString',
        target: 'object:ini',
        stringExpression: {
          program: [{ op: 'object', objectType: 2, id: 19, target: 'object:8', index: 0 }],
        },
      },
      { kind: 'iniLoadFile', target: 'object:ini', stringValue: 'foo.ini' },
      { kind: 'killProcess', stringValue: 'helper.exe' },
      {
        kind: 'executeProgram',
        stringValue: 'helper.exe',
        argumentValue: '-x',
        windowMode: 0,
      },
      { kind: 'toggleFlag', target: 'object:8', flagIndex: 0 },
      { kind: 'setAngle', target: 'object:8', value: 90, antialias: false },
      {
        kind: 'setVar',
        target: 'object:8',
        valueIndex: 0,
        expression: {
          program: [{ op: 'object', objectType: 32, id: 80, target: 'object:ini' }],
        },
      },
      { kind: 'setText', target: 'object:9', stringValue: 'Hi' },
      { kind: 'setX', target: 'object:9', value: 100 },
      { kind: 'setY', target: 'object:9', value: 50 },
      { kind: 'setTextColor', target: 'object:9', color: [1, 2, 3] },
    ]);
    expect(line?.kind).toBe('executable');
  });

  it('compiles compare-alterable-string with GetCommandItem and the quit trigger', () => {
    const compare = analyzeExtraCondition(
      {
        objectType: 2,
        id: -36,
        flags: 0,
        parameterCount: 2,
        parameters: [
          { code: 61, short: 0 },
          {
            code: 46,
            comparison: 0,
            expressions: [
              { objectType: -1, id: 39 },
              stringToken('L'),
              { objectType: -1, id: -2 },
            ],
          },
        ],
        targetDefinitionId: 'object:8',
      },
      appendCondition({
        objectType: 2,
        id: -36,
        flags: 0,
        parameterCount: 2,
        parameters: [
          { code: 61, short: 0 },
          {
            code: 46,
            comparison: 0,
            expressions: [
              { objectType: -1, id: 39 },
              stringToken('L'),
              { objectType: -1, id: -2 },
            ],
          },
        ],
        targetDefinitionId: 'object:8',
      }),
    );
    expect(compare?.conditions[0]?.compiled).toEqual({
      kind: 'stringCompare',
      negate: false,
      target: 'object:8',
      stringIndex: 0,
      comparison: 0,
      stringExpression: {
        program: [
          { op: 'string', value: 'L' },
          { op: 'call', id: 39, argc: 1 },
        ],
      },
    });

    const quit = analyzeExtraCondition({
      objectType: -3,
      id: -4,
      flags: 0,
      parameterCount: 0,
      parameters: [],
    });
    expect(quit?.conditions[0]?.compiled).toEqual({ kind: 'quitApplication', negate: false });
  });

  it('keeps player IDs on score/lives actions', () => {
    const line = analyzeExtraAction({
      objectType: -7,
      id: 0,
      flags: 0,
      parameterCount: 1,
      parameters: [numericParameter(100)],
      objectInfo: 1,
    });
    expect(line?.actions[0]?.compiled).toEqual({ kind: 'setScore', player: 1, value: 100 });
  });

  it('evaluates the new string, window, Ini and text expressions', () => {
    const base = eventIr();
    const ir: ProjectIR = {
      ...base,
      definitions: [
        ...base.definitions,
        iniDefinition,
        {
          id: 'object:window',
          kind: 'empty',
          name: 'Window',
          sourceType: 'type-34',
          extensionName: 'Window Control',
          extensionFile: 'kcwctrl.mfx',
        },
      ],
    };
    const windowStringTokens: EventExpressionIR[] = [
      {
        objectType: 34,
        id: 89,
        objectInfo: 0,
        objectInfoList: 0,
        targetDefinitionId: 'object:window',
      },
    ];
    expect(compileStringExpression(windowStringTokens, ir)).toEqual({
      kind: 'expression',
      expression: { program: [{ op: 'window', id: 9 }] },
    });
    const windowNumberTokens: EventExpressionIR[] = [
      {
        objectType: 34,
        id: 86,
        objectInfo: 0,
        objectInfoList: 0,
        targetDefinitionId: 'object:window',
      },
      { objectType: 0, id: 2 },
      {
        objectType: 34,
        id: 90,
        objectInfo: 0,
        objectInfoList: 0,
        targetDefinitionId: 'object:window',
      },
    ];
    expect(compileNumericExpression(windowNumberTokens, ir)).toEqual({
      kind: 'expression',
      expression: {
        program: [
          { op: 'window', id: 6 },
          { op: 'window', id: 10 },
          { op: 'binary', id: 2 },
        ],
      },
    });
    expect(
      compileStringExpression(
        [
          { objectType: -1, id: 39 },
          stringToken('L'),
          { objectType: -1, id: -2 },
        ],
        ir,
      ),
    ).toEqual({
      kind: 'expression',
      expression: {
        program: [
          { op: 'string', value: 'L' },
          { op: 'call', id: 39, argc: 1 },
        ],
      },
    });
    expect(
      compileNumericExpression(
        [
          {
            objectType: 32,
            id: 80,
            objectInfo: 0,
            objectInfoList: 0,
            targetDefinitionId: 'object:ini',
          },
        ],
        ir,
      ),
    ).toEqual({
      kind: 'expression',
      expression: { program: [{ op: 'object', objectType: 32, id: 80, target: 'object:ini' }] },
    });
    expect(
      compileStringExpression(
        [{ objectType: 2, id: 19, objectInfo: 0, index: 1, targetDefinitionId: 'object:8' }],
        ir,
      ),
    ).toEqual({
      kind: 'expression',
      expression: {
        program: [{ op: 'object', objectType: 2, id: 19, target: 'object:8', index: 1 }],
      },
    });
    expect(
      compileNumericExpression(
        [{ objectType: 2, id: 83, objectInfo: 0, targetDefinitionId: 'object:8' }],
        ir,
      ),
    ).toEqual({
      kind: 'expression',
      expression: { program: [{ op: 'object', objectType: 2, id: 83, target: 'object:8' }] },
    });
    expect(
      compileNumericExpression(
        [{ objectType: 3, id: 40, objectInfo: 0, targetDefinitionId: 'object:9' }],
        ir,
      ),
    ).toEqual({
      kind: 'expression',
      expression: { program: [{ op: 'object', objectType: 3, id: 40, target: 'object:9' }] },
    });
  });
});
