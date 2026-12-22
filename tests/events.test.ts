import { describe, expect, it } from 'vitest';
import type { EventExpressionIR, EventIR, ProjectIR } from '../src/ir/types.ts';
import { analyzeProjectEvents, evaluateNumericExpression } from '../src/events/semantics.ts';
import { buildEventRuntimeData } from '../src/events/runtime-data.ts';
import { eventIr } from './helpers.ts';

function number(value: number): EventExpressionIR {
  return { objectType: -1, id: 0, value };
}

function op(id: number): EventExpressionIR {
  return { objectType: 0, id };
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
      actionOccurrences: 4,
      supportedConditionOccurrences: 1,
      supportedActionOccurrences: 4,
      executedConditionOccurrences: 1,
      executedActionOccurrences: 4,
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
    expect(analysis.totals.executedActionOccurrences).toBe(4);
    const unsupported = analysis.frames[0]?.unsupported ?? [];
    expect(unsupported).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'condition', objectType: 2, id: -3, reason: 'not-implemented', count: 1 }),
        expect.objectContaining({ kind: 'action', objectType: 2, id: 31, reason: 'parameters', count: 1 }),
      ]),
    );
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
      'setCounter',
    ]);
    expect(frame?.instances.map((instance) => instance.node)).toEqual([
      'Layer_0001/Instance_0001',
      'Layer_0001/Instance_0002',
    ]);
    expect(frame?.definitions.map((definition) => definition['id'])).toEqual(['object:8', 'object:9']);
  });
});
