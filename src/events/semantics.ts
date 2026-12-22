/**
 * Static support analysis for Fusion event programs.
 *
 * The runtime executes a deliberately small subset of Fusion's event
 * language. This module decides, per event line, whether every condition and
 * action in the line has an implemented meaning and whether the parameters
 * needed by that meaning are available. Everything else is reported; nothing
 * is silently dropped from the reports.
 *
 * The same analysis is used to write warnings and to build the JSON the
 * bundled GDScript runtime reads, so "what we report" and "what we execute"
 * cannot drift apart.
 */

import type {
  ActiveDefinitionIR,
  EventExpressionIR,
  EventIR,
  EventItemIR,
  EventParameterIR,
  FrameIR,
  ProjectIR,
} from '../ir/types.ts';

export type SupportReason = 'not-implemented' | 'parameters' | 'target';

export interface RuntimeCondition {
  readonly kind:
    | 'always'
    | 'never'
    | 'start'
    | 'every'
    | 'key'
    | 'joyHeld'
    | 'joyPressed'
    | 'counterCompare'
    | 'varCompare'
    | 'flagSet'
    | 'flagReset'
    | 'facing'
    | 'posCompare';
  readonly negate: boolean;
  readonly target?: string;
  readonly valueIndex?: number;
  readonly flagIndex?: number;
  readonly comparison?: number;
  readonly value?: number;
  readonly delayMs?: number;
  readonly key?: number;
  readonly player?: number;
  readonly mask?: number;
  readonly directionMask?: number;
  readonly axis?: 'x' | 'y';
}

export interface RuntimeAction {
  readonly kind:
    | 'setVar'
    | 'addVar'
    | 'subVar'
    | 'setFlag'
    | 'clrFlag'
    | 'setDirection'
    | 'forceDirection'
    | 'setAnimation'
    | 'setFrame'
    | 'setX'
    | 'setY'
    | 'setPosition'
    | 'show'
    | 'hide'
    | 'destroy'
    | 'moveToBack'
    | 'moveToFront'
    | 'setCounter'
    | 'addCounter'
    | 'subCounter'
    | 'groupActivate'
    | 'groupDeactivate'
    | 'playSample'
    | 'stopSample'
    | 'playMusic'
    | 'stopMusic';
  readonly target?: string;
  readonly valueIndex?: number;
  readonly flagIndex?: number;
  readonly value?: number;
  readonly direction?: number;
  /** Random direction choices from a Fusion direction bit mask. */
  readonly directions?: readonly number[];
  readonly animationIndex?: number;
  readonly frame?: number;
  readonly x?: number;
  readonly y?: number;
  readonly groupId?: number;
  /** res:// path of a converted WAV/Ogg whose AudioStream Godot can load. */
  readonly audioPath?: string;
  readonly audioId?: string;
  /** PLAYLOOPSAMPLE / PLAYLOOPMUSIC. */
  readonly loop?: boolean;
}

export interface OccurrenceAnalysis {
  readonly supported: boolean;
  readonly reason?: SupportReason;
  readonly compiled?: RuntimeCondition | RuntimeAction;
}

export interface EventLineAnalysis {
  readonly event: EventIR;
  readonly kind: 'executable' | 'comment' | 'structural' | 'unsupported';
  readonly conditions: readonly OccurrenceAnalysis[];
  readonly actions: readonly OccurrenceAnalysis[];
  readonly group?: { readonly id: number; readonly flags: number };
  readonly endGroup?: boolean;
}

export interface UnsupportedSummary {
  readonly kind: 'condition' | 'action';
  readonly objectType: number;
  readonly id: number;
  readonly reason: SupportReason;
  readonly count: number;
}

export interface FrameEventAnalysis {
  readonly frameId: string;
  readonly frameIndex: number;
  readonly frameName: string;
  readonly lines: readonly EventLineAnalysis[];
  readonly stats: {
    readonly eventLines: number;
    readonly executableLines: number;
    readonly commentLines: number;
    readonly structuralLines: number;
    readonly unsupportedLines: number;
    readonly conditionOccurrences: number;
    readonly actionOccurrences: number;
    readonly supportedConditionOccurrences: number;
    readonly unsupportedConditionOccurrences: number;
    readonly supportedActionOccurrences: number;
    readonly unsupportedActionOccurrences: number;
    readonly executedConditionOccurrences: number;
    readonly executedActionOccurrences: number;
  };
  readonly unsupported: readonly UnsupportedSummary[];
}

export interface EventAnalysis {
  readonly frames: readonly FrameEventAnalysis[];
  readonly totals: {
    readonly eventLines: number;
    readonly executableLines: number;
    readonly conditionOccurrences: number;
    readonly actionOccurrences: number;
    readonly supportedConditionOccurrences: number;
    readonly supportedActionOccurrences: number;
    readonly executedConditionOccurrences: number;
    readonly executedActionOccurrences: number;
  };
}

const CONDITION_HANDLERS = new Set([
  '-1:-1', // ALWAYS
  '-1:-2', // NEVER
  '-1:-9', // REMARK (comment; never true)
  '-1:-10', // GROUP (structural)
  '-1:-11', // ENDGROUP (structural)
  '-3:-1', // START
  '-4:-8', // EVERY2
  '-6:-1', // KBPRESSKEY
  '-7:-4', // JOYPRESSED (newly pressed bits)
  '-7:-6', // JOYPUSHED (held bits)
  '7:-81', // Counter comparison
  '2:-27', // Compare alterable value
  '2:-25', // Alterable flag is set
  '2:-24', // Alterable flag is reset
  '2:-8', // Facing direction
  '2:-17', // Compare X
  '2:-16', // Compare Y
]);

const ACTION_HANDLERS = new Set([
  '-1:0', // SKIP (no-op)
  '-1:6', // GRPACTIVATE
  '-1:7', // GRPDEACTIVATE
  '-2:0', // PLAY SAMPLE
  '-2:1', // STOP SAMPLE
  '-2:2', // PLAY MUSIC
  '-2:3', // STOP MUSIC
  '-2:4', // PLAY LOOP SAMPLE
  '-2:5', // PLAY LOOP MUSIC
  '7:80', // Set counter
  '7:81', // Add counter
  '7:82', // Subtract counter
  '2:31', // Set alterable value
  '2:32', // Add alterable value
  '2:33', // Subtract alterable value
  '2:35', // Set alterable flag
  '2:36', // Clear alterable flag
  '2:23', // Set direction
  '2:17', // Set animation
  '2:18', // Force direction (display only)
  '2:40', // Set animation frame
  '2:1', // Set position (absolute only)
  '2:2', // Set X
  '2:3', // Set Y
  '2:24', // Destroy
  '2:26', // Hide
  '2:27', // Show
  '2:58', // Send to back
  '2:59', // Bring to front
]);

export const SUPPORTED_CONDITION_KEYS: readonly string[] = [...CONDITION_HANDLERS].sort();
export const SUPPORTED_ACTION_KEYS: readonly string[] = [...ACTION_HANDLERS].sort();

/**
 * Fusion key codes (Win32 virtual-key values) for which the bundled runtime
 * has a Godot key constant. Anything outside this table makes the condition
 * unsupported instead of guessing a key.
 */
export const SUPPORTED_FUSION_KEYS: ReadonlySet<number> = new Set([
  8, 9, 13, 16, 17, 18, 27, 32, 37, 38, 39, 40,
  48, 49, 50, 51, 52, 53, 54, 55, 56, 57,
  65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90,
]);

function keyOf(objectType: number, id: number): string {
  return `${objectType}:${id}`;
}

function occurrenceReason(reason: SupportReason): SupportReason {
  return reason;
}

function findParameter(item: EventItemIR, ...codes: number[]): EventParameterIR | undefined {
  for (const code of codes) {
    const match = item.parameters.find((parameter) => parameter.code === code);
    if (match !== undefined) return match;
  }
  return undefined;
}

const BINARY_OPERATORS = new Map<number, { precedence: number; apply: (a: number, b: number) => number | null }>([
  [2, { precedence: 1, apply: (a, b) => a + b }],
  [4, { precedence: 2, apply: (a, b) => a - b }],
  [6, { precedence: 3, apply: (a, b) => a * b }],
  [8, { precedence: 4, apply: (a, b) => (b === 0 ? null : a / b) }],
  [10, { precedence: 5, apply: (a, b) => (b === 0 ? null : a % b) }],
  [12, { precedence: 6, apply: (a, b) => a ** b }],
  [14, { precedence: 7, apply: (a, b) => Math.trunc(a) & Math.trunc(b) }],
  [16, { precedence: 8, apply: (a, b) => Math.trunc(a) | Math.trunc(b) }],
  [18, { precedence: 9, apply: (a, b) => Math.trunc(a) ^ Math.trunc(b) }],
]);

/**
 * Evaluates Fusion's infix expression tokens when every token is a literal,
 * an arithmetic/bitwise operator, parentheses, or INT/ABS. Object expressions,
 * globals, strings and functions with side effects return undefined.
 */
export function evaluateNumericExpression(
  expressions: readonly EventExpressionIR[] | undefined,
): number | undefined {
  if (expressions === undefined) return undefined;
  const tokens = expressions;
  let cursor = 0;

  function numberLiteral(token: EventExpressionIR): number | undefined {
    if (token.objectType !== -1) return undefined;
    if (token.id === 0 || token.id === 23) {
      return typeof token.value === 'number' && Number.isFinite(token.value) ? token.value : undefined;
    }
    return undefined;
  }

  function parsePrimary(): number | undefined {
    const token = tokens[cursor];
    if (token === undefined) return undefined;
    const literal = numberLiteral(token);
    if (literal !== undefined) {
      cursor += 1;
      return literal;
    }
    if (token.objectType === -1 && token.id === -1) {
      cursor += 1;
      const value = parseBinary(0);
      const close = tokens[cursor];
      if (value === undefined || close === undefined || close.objectType !== -1 || close.id !== -2) {
        return undefined;
      }
      cursor += 1;
      return value;
    }
    return undefined;
  }

  function isUnaryFunction(token: EventExpressionIR): boolean {
    return token.objectType === -1 && (token.id === 28 || token.id === 29);
  }

  function parseUnary(): number | undefined {
    const token = tokens[cursor];
    if (token === undefined) return undefined;
    if (isUnaryFunction(token)) {
      cursor += 1;
      const value = parseUnary();
      if (value === undefined) return undefined;
      return token.id === 28 ? Math.trunc(value) : Math.abs(value);
    }
    return parsePrimary();
  }

  function parseBinary(minPrecedence: number): number | undefined {
    let left = parseUnary();
    if (left === undefined) return undefined;
    for (;;) {
      const token = tokens[cursor];
      if (token === undefined) break;
      if (token.objectType !== 0) break;
      const operator = BINARY_OPERATORS.get(token.id);
      if (operator === undefined || operator.precedence < minPrecedence) break;
      cursor += 1;
      const right = parseBinary(operator.precedence + 1);
      if (right === undefined) return undefined;
      const value = operator.apply(left, right);
      if (value === null || !Number.isFinite(value)) return undefined;
      left = value;
    }
    return left;
  }

  const result = parseBinary(0);
  if (result === undefined || cursor !== tokens.length) return undefined;
  return result;
}

function integerExpression(expressions: readonly EventExpressionIR[] | undefined): number | undefined {
  const value = evaluateNumericExpression(expressions);
  if (value === undefined) return undefined;
  return Math.trunc(value);
}

function comparisonValue(item: EventItemIR): { comparison: number; value: number } | undefined {
  const parameter = findParameter(item, 23);
  if (parameter === undefined || parameter.comparison === undefined) return undefined;
  const value = evaluateNumericExpression(parameter.expressions);
  if (value === undefined) return undefined;
  return { comparison: parameter.comparison, value };
}

function targetActive(item: EventItemIR, ir: ProjectIR): string | undefined {
  if (item.targetDefinitionId === undefined) return undefined;
  const definition = ir.definitions.find((entry) => entry.id === item.targetDefinitionId);
  if (definition === undefined) return undefined;
  if (definition.kind === 'active') return definition.id;
  if (definition.kind === 'empty' && definition.sourceType === 'active') return definition.id;
  return undefined;
}

function hasDrawableAnimation(definition: ActiveDefinitionIR): boolean {
  return (definition.animations ?? []).some((animation) =>
    animation.directions.some((direction) => direction.frames.length > 0),
  );
}

function targetAnimatedActive(item: EventItemIR, ir: ProjectIR): ActiveDefinitionIR | undefined {
  if (item.targetDefinitionId === undefined) return undefined;
  const definition = ir.definitions.find((entry) => entry.id === item.targetDefinitionId);
  if (definition === undefined || definition.kind !== 'active') return undefined;
  return hasDrawableAnimation(definition) ? definition : undefined;
}

function animationIndexParameter(action: EventItemIR): number | undefined {
  const parameter = findParameter(action, 10, 22);
  if (parameter === undefined) return undefined;
  if (parameter.code === 10) return parameter.short;
  return integerExpression(parameter.expressions);
}

function frameNumberParameter(action: EventItemIR): number | undefined {
  const expression = findParameter(action, 22);
  if (expression !== undefined) return integerExpression(expression.expressions);
  return findParameter(action, 26)?.short;
}

function directionParameter(
  action: EventItemIR,
): { readonly direction?: number; readonly directions?: readonly number[] } | undefined {
  const parameter = findParameter(action, 29, 22);
  if (parameter === undefined) return undefined;
  if (parameter.code === 29) {
    const value = parameter.int;
    if (value === undefined) return undefined;
    // PARAM_NEWDIRECTION is a 32-bit mask. 0 and -1 mean "any of the 32";
    // several bits mean "random among the set bits". This is the reference
    // runtime's get_Direction.
    if (value === 0 || value === -1) {
      return { directions: Array.from({ length: 32 }, (_, index) => index) };
    }
    const mask = value >>> 0;
    const bits: number[] = [];
    for (let index = 0; index < 32; index += 1) {
      if ((mask & (1 << index)) !== 0) bits.push(index);
    }
    if (bits.length === 0) {
      return { directions: Array.from({ length: 32 }, (_, index) => index) };
    }
    if (bits.length === 1) return { direction: bits[0] };
    return { directions: bits };
  }
  const direction = integerExpression(parameter.expressions);
  return direction === undefined ? undefined : { direction };
}

function targetCounter(item: EventItemIR, ir: ProjectIR): string | undefined {
  if (item.targetDefinitionId === undefined) return undefined;
  const definition = ir.definitions.find((entry) => entry.id === item.targetDefinitionId);
  if (definition === undefined || definition.kind !== 'text') return undefined;
  return definition.sourceType === 'counter' ? definition.id : undefined;
}

function targetAny(item: EventItemIR, ir: ProjectIR): string | undefined {
  if (item.targetDefinitionId === undefined) return undefined;
  return ir.definitions.some((entry) => entry.id === item.targetDefinitionId)
    ? item.targetDefinitionId
    : undefined;
}

type AudioSupport =
  | { readonly ok: true; readonly assetPath: string; readonly assetId: string; readonly loop: boolean }
  | { readonly ok: false; readonly reason: SupportReason };

/**
 * Resolves PARAM_SAMPLE / PARAM_MUSIC (codes 6, 7, 35, 36) to a converted
 * audio asset. A sample action is executable only when the bank handle exists
 * and the bytes were actually converted to a Godot-playable format.
 */
function resolveAudioAction(
  item: EventItemIR,
  ir: ProjectIR,
  audioKind: 'sound' | 'music',
  loop: boolean,
): AudioSupport {
  const parameter = findParameter(item, 6, 7, 35, 36);
  if (parameter?.sample === undefined) return { ok: false, reason: 'parameters' };
  const handle = parameter.sample.handle;
  const asset = ir.assets.find(
    (candidate) =>
      candidate.kind === 'audio' &&
      candidate.audioKind === audioKind &&
      candidate.handle === handle,
  );
  if (asset === undefined || asset.kind !== 'audio' || !asset.decodable) {
    return { ok: false, reason: 'target' };
  }
  return { ok: true, assetPath: asset.assetPath, assetId: asset.id, loop };
}

function conditionSupport(
  condition: EventItemIR,
  ir: ProjectIR,
  structural: boolean,
): OccurrenceAnalysis {
  const key = keyOf(condition.objectType, condition.id);
  if (!CONDITION_HANDLERS.has(key)) {
    return { supported: false, reason: 'not-implemented' };
  }
  if (condition.parametersTruncated === true) {
    return { supported: false, reason: 'parameters' };
  }
  const negate = (condition.flags & 0x0100) !== 0;
  const unsupported = (reason: SupportReason): OccurrenceAnalysis => ({
    supported: false,
    reason: occurrenceReason(reason),
  });

  switch (key) {
    case '-1:-1':
      return { supported: true, compiled: { kind: 'always', negate } };
    case '-1:-2':
      return { supported: true, compiled: { kind: 'never', negate } };
    case '-1:-9':
      return { supported: true, compiled: { kind: 'never', negate } };
    case '-1:-10':
    case '-1:-11':
      return structural
        ? { supported: true }
        : { supported: false, reason: 'not-implemented' };
    case '-3:-1':
      return { supported: true, compiled: { kind: 'start', negate } };
    case '-4:-8': {
      const time = findParameter(condition, 2);
      const expression = findParameter(condition, 22);
      const delay =
        time?.time !== undefined
          ? time.time.delay
          : integerExpression(expression?.expressions);
      if (delay === undefined || delay < 0) return unsupported('parameters');
      return { supported: true, compiled: { kind: 'every', negate, delayMs: delay } };
    }
    case '-6:-1': {
      const parameter = findParameter(condition, 14);
      if (parameter?.key === undefined || !SUPPORTED_FUSION_KEYS.has(parameter.key)) {
        return unsupported('parameters');
      }
      return { supported: true, compiled: { kind: 'key', negate, key: parameter.key } };
    }
    case '-7:-4':
    case '-7:-6': {
      const parameter = findParameter(condition, 17);
      if (parameter?.short === undefined) return unsupported('parameters');
      const player = condition.objectInfo ?? 0;
      if (player < 0 || player > 3) return unsupported('parameters');
      return {
        supported: true,
        compiled: {
          kind: key === '-7:-4' ? 'joyPressed' : 'joyHeld',
          negate,
          player,
          mask: parameter.short,
        },
      };
    }
    case '7:-81': {
      const target = targetCounter(condition, ir);
      if (target === undefined) return unsupported('target');
      const comparison = comparisonValue(condition);
      if (comparison === undefined) return unsupported('parameters');
      return {
        supported: true,
        compiled: {
          kind: 'counterCompare',
          negate,
          target,
          comparison: comparison.comparison,
          value: comparison.value,
        },
      };
    }
    case '2:-27': {
      const target = targetActive(condition, ir);
      if (target === undefined) return unsupported('target');
      const index = findParameter(condition, 50, 53);
      const valueIndex =
        index?.short !== undefined ? index.short : integerExpression(index?.expressions);
      const comparison = comparisonValue(condition);
      if (valueIndex === undefined || valueIndex < 0 || comparison === undefined) {
        return unsupported('parameters');
      }
      return {
        supported: true,
        compiled: {
          kind: 'varCompare',
          negate,
          target,
          valueIndex,
          comparison: comparison.comparison,
          value: comparison.value,
        },
      };
    }
    case '2:-25':
    case '2:-24': {
      const target = targetActive(condition, ir);
      if (target === undefined) return unsupported('target');
      const parameter = findParameter(condition, 22, 54);
      const flagIndex = integerExpression(parameter?.expressions);
      if (flagIndex === undefined || flagIndex < 0 || flagIndex > 31) return unsupported('parameters');
      return {
        supported: true,
        compiled: {
          kind: key === '2:-25' ? 'flagSet' : 'flagReset',
          negate,
          target,
          flagIndex,
        },
      };
    }
    case '2:-8': {
      const target = targetActive(condition, ir);
      if (target === undefined) return unsupported('target');
      const parameter = findParameter(condition, 29);
      if (parameter?.int === undefined || parameter.int < 0) return unsupported('parameters');
      return {
        supported: true,
        compiled: { kind: 'facing', negate, target, directionMask: parameter.int },
      };
    }
    case '2:-17':
    case '2:-16': {
      const target = targetActive(condition, ir);
      if (target === undefined) return unsupported('target');
      const comparison = comparisonValue(condition);
      if (comparison === undefined) return unsupported('parameters');
      return {
        supported: true,
        compiled: {
          kind: 'posCompare',
          negate,
          target,
          axis: key === '2:-17' ? 'x' : 'y',
          comparison: comparison.comparison,
          value: comparison.value,
        },
      };
    }
    default:
      return { supported: false, reason: 'not-implemented' };
  }
}

function actionSupport(action: EventItemIR, ir: ProjectIR): OccurrenceAnalysis {
  const key = keyOf(action.objectType, action.id);
  if (!ACTION_HANDLERS.has(key)) {
    return { supported: false, reason: 'not-implemented' };
  }
  if (action.parametersTruncated === true) {
    return { supported: false, reason: 'parameters' };
  }
  const unsupported = (reason: SupportReason): OccurrenceAnalysis => ({ supported: false, reason });

  if (key === '-1:0') return { supported: true };

  if (key === '-2:0' || key === '-2:4') {
    const audio = resolveAudioAction(action, ir, 'sound', key === '-2:4');
    if (!audio.ok) return unsupported(audio.reason);
    return {
      supported: true,
      compiled: {
        kind: 'playSample',
        audioPath: audio.assetPath,
        audioId: audio.assetId,
        loop: audio.loop,
      },
    };
  }

  if (key === '-2:1') {
    const audio = resolveAudioAction(action, ir, 'sound', false);
    if (!audio.ok) return unsupported(audio.reason);
    return {
      supported: true,
      compiled: {
        kind: 'stopSample',
        audioPath: audio.assetPath,
        audioId: audio.assetId,
      },
    };
  }

  if (key === '-2:2' || key === '-2:5') {
    const audio = resolveAudioAction(action, ir, 'music', key === '-2:5');
    if (!audio.ok) return unsupported(audio.reason);
    return {
      supported: true,
      compiled: {
        kind: 'playMusic',
        audioPath: audio.assetPath,
        audioId: audio.assetId,
        loop: audio.loop,
      },
    };
  }

  if (key === '-2:3') {
    // Stop Music stops whatever the music channel is playing; it needs no
    // sample/music handle.
    return { supported: true, compiled: { kind: 'stopMusic' } };
  }

  if (key === '-1:6' || key === '-1:7') {
    const parameter = findParameter(action, 39);
    if (parameter?.groupPointer === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: key === '-1:6' ? 'groupActivate' : 'groupDeactivate',
        groupId: parameter.groupPointer,
      },
    };
  }

  if (key === '7:80' || key === '7:81' || key === '7:82') {
    const target = targetCounter(action, ir);
    if (target === undefined) return unsupported('target');
    const value = evaluateNumericExpression(findParameter(action, 22)?.expressions);
    if (value === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: key === '7:80' ? 'setCounter' : key === '7:81' ? 'addCounter' : 'subCounter',
        target,
        value,
      },
    };
  }

  if (key === '2:31' || key === '2:32' || key === '2:33') {
    const target = targetActive(action, ir);
    if (target === undefined) return unsupported('target');
    const index = findParameter(action, 50, 53);
    const valueIndex =
      index?.short !== undefined ? index.short : integerExpression(index?.expressions);
    const value = evaluateNumericExpression(findParameter(action, 22)?.expressions);
    if (valueIndex === undefined || valueIndex < 0 || value === undefined) {
      return unsupported('parameters');
    }
    return {
      supported: true,
      compiled: {
        kind: key === '2:31' ? 'setVar' : key === '2:32' ? 'addVar' : 'subVar',
        target,
        valueIndex,
        value,
      },
    };
  }

  if (key === '2:35' || key === '2:36') {
    const target = targetActive(action, ir);
    if (target === undefined) return unsupported('target');
    const flagIndex = integerExpression(findParameter(action, 22, 54)?.expressions);
    if (flagIndex === undefined || flagIndex < 0) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: key === '2:35' ? 'setFlag' : 'clrFlag',
        target,
        flagIndex,
      },
    };
  }

  if (key === '2:23') {
    const target = targetActive(action, ir);
    if (target === undefined) return unsupported('target');
    const parameter = directionParameter(action);
    if (parameter === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: 'setDirection',
        target,
        ...(parameter.direction === undefined ? {} : { direction: parameter.direction }),
        ...(parameter.directions === undefined ? {} : { directions: parameter.directions }),
      },
    };
  }

  if (key === '2:18') {
    const target = targetAnimatedActive(action, ir);
    if (target === undefined) return unsupported('target');
    const parameter = directionParameter(action);
    if (parameter === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: 'forceDirection',
        target: target.id,
        ...(parameter.direction === undefined ? {} : { direction: parameter.direction }),
        ...(parameter.directions === undefined ? {} : { directions: parameter.directions }),
      },
    };
  }

  if (key === '2:17') {
    const target = targetAnimatedActive(action, ir);
    if (target === undefined) return unsupported('target');
    const animationIndex = animationIndexParameter(action);
    if (animationIndex === undefined) return unsupported('parameters');
    const animation = target.animations?.[animationIndex];
    if (
      animation === undefined ||
      !animation.directions.some((direction) => direction.frames.length > 0)
    ) {
      return unsupported('parameters');
    }
    return {
      supported: true,
      compiled: { kind: 'setAnimation', target: target.id, animationIndex },
    };
  }

  if (key === '2:40') {
    const target = targetAnimatedActive(action, ir);
    if (target === undefined) return unsupported('target');
    const frame = frameNumberParameter(action);
    if (frame === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: { kind: 'setFrame', target: target.id, frame },
    };
  }

  if (key === '2:2' || key === '2:3') {
    const target = targetActive(action, ir);
    if (target === undefined) return unsupported('target');
    const value = evaluateNumericExpression(findParameter(action, 22)?.expressions);
    if (value === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: { kind: key === '2:2' ? 'setX' : 'setY', target, value },
    };
  }

  if (key === '2:1') {
    const target = targetActive(action, ir);
    if (target === undefined) return unsupported('target');
    const parameter = findParameter(action, 16);
    if (parameter?.position === undefined) return unsupported('parameters');
    if (parameter.position.objectInfoParent !== 0xffff) {
      // Parent-relative placement needs the selected parent object and its
      // action point. Do not pretend absolute coordinates match it.
      return unsupported('parameters');
    }
    return {
      supported: true,
      compiled: {
        kind: 'setPosition',
        target,
        x: parameter.position.x,
        y: parameter.position.y,
      },
    };
  }

  if (key === '2:24' || key === '2:26' || key === '2:27' || key === '2:58' || key === '2:59') {
    const target = targetAny(action, ir);
    if (target === undefined) return unsupported('target');
    const kind =
      key === '2:24'
        ? 'destroy'
        : key === '2:26'
          ? 'hide'
          : key === '2:27'
            ? 'show'
            : key === '2:58'
              ? 'moveToBack'
              : 'moveToFront';
    return { supported: true, compiled: { kind, target } };
  }

  return { supported: false, reason: 'not-implemented' };
}

function isSkipAction(action: EventItemIR): boolean {
  return action.objectType === -1 && action.id === 0;
}

function analyzeLine(event: EventIR, ir: ProjectIR): EventLineAnalysis {
  const groupCondition = event.conditions.find(
    (condition) => condition.objectType === -1 && condition.id === -10,
  );
  const endCondition = event.conditions.find(
    (condition) => condition.objectType === -1 && condition.id === -11,
  );
  const onlySkip = event.actions.length === 0 || event.actions.every(isSkipAction);
  const groupParameter = groupCondition?.parameters.find((parameter) => parameter.code === 38)?.group;
  const canonicalGroup =
    groupCondition !== undefined &&
    event.conditions.length === 1 &&
    onlySkip &&
    groupParameter !== undefined;
  const canonicalEnd =
    endCondition !== undefined && event.conditions.length === 1 && onlySkip;

  if (canonicalGroup) {
    return {
      event,
      kind: 'structural',
      conditions: [{ supported: true }],
      actions: event.actions.map(() => ({ supported: true })),
      group: { id: groupParameter.id, flags: groupParameter.flags },
    };
  }
  if (canonicalEnd) {
    return {
      event,
      kind: 'structural',
      conditions: [{ supported: true }],
      actions: event.actions.map(() => ({ supported: true })),
      endGroup: true,
    };
  }

  const structural = false;
  const conditions = event.conditions.map((condition) =>
    conditionSupport(condition, ir, structural),
  );
  const actions = event.actions.map((action) => actionSupport(action, ir));
  const allSupported =
    conditions.every((condition) => condition.supported) &&
    actions.every((action) => action.supported);
  const kind: EventLineAnalysis['kind'] = !allSupported
    ? 'unsupported'
    : onlySkip
      ? 'comment'
      : 'executable';
  return { event, kind, conditions, actions };
}

function summarizeUnsupported(lines: readonly EventLineAnalysis[]): UnsupportedSummary[] {
  const map = new Map<string, UnsupportedSummary>();
  for (const line of lines) {
    for (const [index, condition] of line.conditions.entries()) {
      if (condition.supported) continue;
      const item = line.event.conditions[index];
      if (item === undefined) continue;
      const key = `condition:${item.objectType}:${item.id}:${condition.reason ?? 'not-implemented'}`;
      const existing = map.get(key);
      map.set(key, {
        kind: 'condition',
        objectType: item.objectType,
        id: item.id,
        reason: condition.reason ?? 'not-implemented',
        count: (existing?.count ?? 0) + 1,
      });
    }
    for (const [index, action] of line.actions.entries()) {
      if (action.supported) continue;
      const item = line.event.actions[index];
      if (item === undefined) continue;
      const key = `action:${item.objectType}:${item.id}:${action.reason ?? 'not-implemented'}`;
      const existing = map.get(key);
      map.set(key, {
        kind: 'action',
        objectType: item.objectType,
        id: item.id,
        reason: action.reason ?? 'not-implemented',
        count: (existing?.count ?? 0) + 1,
      });
    }
  }
  return [...map.values()].sort(
    (left, right) =>
      left.kind.localeCompare(right.kind) ||
      left.objectType - right.objectType ||
      left.id - right.id ||
      left.reason.localeCompare(right.reason),
  );
}

function buildFrameAnalysis(
  frame: FrameIR,
  lines: readonly EventLineAnalysis[],
): FrameEventAnalysis {
  let executable = 0;
  let comment = 0;
  let structural = 0;
  let unsupported = 0;
  let conditions = 0;
  let actions = 0;
  let supportedConditions = 0;
  let supportedActions = 0;
  let executedConditions = 0;
  let executedActions = 0;
  for (const line of lines) {
    conditions += line.conditions.length;
    actions += line.actions.length;
    supportedConditions += line.conditions.filter((entry) => entry.supported).length;
    supportedActions += line.actions.filter((entry) => entry.supported).length;
    if (line.kind === 'executable') {
      executable += 1;
      executedConditions += line.conditions.length;
      executedActions += line.actions.length;
    } else if (line.kind === 'comment') comment += 1;
    else if (line.kind === 'structural') structural += 1;
    else unsupported += 1;
  }
  return {
    frameId: frame.id,
    frameIndex: frame.index,
    frameName: frame.name,
    lines,
    stats: {
      eventLines: lines.length,
      executableLines: executable,
      commentLines: comment,
      structuralLines: structural,
      unsupportedLines: unsupported,
      conditionOccurrences: conditions,
      actionOccurrences: actions,
      supportedConditionOccurrences: supportedConditions,
      unsupportedConditionOccurrences: conditions - supportedConditions,
      supportedActionOccurrences: supportedActions,
      unsupportedActionOccurrences: actions - supportedActions,
      executedConditionOccurrences: executedConditions,
      executedActionOccurrences: executedActions,
    },
    unsupported: summarizeUnsupported(lines),
  };
}

export function analyzeProjectEvents(ir: ProjectIR): EventAnalysis {
  const frames = ir.frames.map((frame) => {
    const lines = (frame.events ?? []).map((event) => analyzeLine(event, ir));
    return buildFrameAnalysis(frame, lines);
  });
  const totals = {
    eventLines: 0,
    executableLines: 0,
    conditionOccurrences: 0,
    actionOccurrences: 0,
    supportedConditionOccurrences: 0,
    supportedActionOccurrences: 0,
    executedConditionOccurrences: 0,
    executedActionOccurrences: 0,
  };
  for (const frame of frames) {
    totals.eventLines += frame.stats.eventLines;
    totals.executableLines += frame.stats.executableLines;
    totals.conditionOccurrences += frame.stats.conditionOccurrences;
    totals.actionOccurrences += frame.stats.actionOccurrences;
    totals.supportedConditionOccurrences += frame.stats.supportedConditionOccurrences;
    totals.supportedActionOccurrences += frame.stats.supportedActionOccurrences;
    totals.executedConditionOccurrences += frame.stats.executedConditionOccurrences;
    totals.executedActionOccurrences += frame.stats.executedActionOccurrences;
  }
  return { frames, totals };
}
