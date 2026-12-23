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
  DefinitionIR,
  EventExpressionIR,
  EventIR,
  EventItemIR,
  EventParameterIR,
  EventPositionIR,
  FrameIR,
  ProjectIR,
} from '../ir/types.ts';
import {
  compileNumericExpression,
  compileStringExpression,
  evaluateNumericExpressionTokens,
  type RuntimeExpression,
} from './expressions.ts';
import { qualifierTargetKey } from './targets.ts';

export type SupportReason =
  | 'not-implemented'
  | 'parameters'
  | 'target'
  | 'mask'
  | 'extension-expression';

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
    | 'posCompare'
    | 'animPlaying'
    | 'animEnded'
    | 'frameCompare'
    | 'fixedCompare'
    | 'overlap'
    | 'backgroundCollision'
    | 'or'
    | 'orLogical'
    | 'once'
    | 'notAlways'
    | 'repeat'
    | 'noMore'
    | 'onLoop'
    | 'onSafety'
    | 'qExact'
    | 'qFalse'
    | 'qEqual'
    | 'menuSelected'
    | 'menuChecked'
    | 'menuEnabled'
    | 'menuVisible'
    | 'quitApplication'
    | 'stringCompare';
  readonly negate: boolean;
  readonly target?: string;
  readonly target2?: string;
  readonly valueIndex?: number;
  readonly indexExpression?: RuntimeExpression;
  readonly flagIndex?: number;
  readonly comparison?: number;
  readonly value?: number;
  /** Runtime numeric expression for the comparison/value when not constant. */
  readonly expression?: RuntimeExpression;
  readonly delayMs?: number;
  readonly delayExpression?: RuntimeExpression;
  readonly key?: number;
  readonly player?: number;
  readonly mask?: number;
  readonly directionMask?: number;
  readonly axis?: 'x' | 'y';
  readonly animationIndex?: number;
  readonly animationExpression?: RuntimeExpression;
  readonly loopName?: string;
  /** Menu command id for MENUSELECTED / MENUCHECKED / MENUENABLED. */
  readonly menuId?: number;
  /** Compare-alterable-string index and expected string. */
  readonly stringIndex?: number;
  readonly stringExpression?: RuntimeExpression;
  readonly stringValue?: string;
}

export interface RuntimeAction {
  readonly kind:
    | 'setVar'
    | 'addVar'
    | 'subVar'
    | 'dispatchVar'
    | 'setFlag'
    | 'clrFlag'
    | 'setDirection'
    | 'forceDirection'
    | 'setAnimation'
    | 'forceAnimation'
    | 'restoreAnimation'
    | 'stopAnimation'
    | 'startAnimation'
    | 'setAnimationSpeed'
    | 'restoreAnimationSpeed'
    | 'restoreDirection'
    | 'shuffle'
    | 'setAnimationFrame'
    | 'restoreFrame'
    | 'setFrame'
    | 'setX'
    | 'setY'
    | 'setPosition'
    | 'lookAt'
    | 'show'
    | 'hide'
    | 'destroy'
    | 'moveToBack'
    | 'moveToFront'
    | 'moveBefore'
    | 'moveAfter'
    | 'setCounter'
    | 'addCounter'
    | 'subCounter'
    | 'setSpeed'
    | 'setAcceleration'
    | 'setDeceleration'
    | 'forceSpeed'
    | 'create'
    | 'startLoop'
    | 'stopLoop'
    | 'goToFrame'
    | 'restartFrame'
    | 'centerDisplay'
    | 'setScore'
    | 'addScore'
    | 'subScore'
    | 'setLives'
    | 'addLives'
    | 'subLives'
    | 'hideCursor'
    | 'showCursor'
    | 'askQuestion'
    | 'msSetDistance'
    | 'msPrepare'
    | 'msCommence'
    | 'msPushOut'
    | 'msAddObject'
    | 'msKeepIn'
    | 'msRelease'
    | 'groupActivate'
    | 'groupDeactivate'
    | 'playSample'
    | 'stopSample'
    | 'playMusic'
    | 'stopMusic'
    | 'setGlobal'
    | 'addGlobal'
    | 'subGlobal'
    | 'setGlobalString'
    | 'setWindowWidth'
    | 'setWindowHeight'
    | 'noInput'
    | 'restInput'
    | 'setInput'
    | 'setInputKey'
    | 'setPlayerName'
    | 'forEachObject'
    | 'menuEnable'
    | 'menuDisable'
    | 'menuCheck'
    | 'menuUncheck'
    | 'menuShow'
    | 'menuHide'
    | 'menuCommand'
    | 'toggleFlag'
    | 'setAngle'
    | 'setText'
    | 'setTextColor'
    | 'iniLoadFile'
    | 'iniSetGroup'
    | 'iniSetItem'
    | 'iniSetString'
    | 'executeProgram'
    | 'killProcess';
  readonly target?: string;
  readonly target2?: string;
  readonly valueIndex?: number;
  readonly indexExpression?: RuntimeExpression;
  readonly flagIndex?: number;
  readonly value?: number;
  /** Runtime numeric expression for the primary value when not constant. */
  readonly expression?: RuntimeExpression;
  /** Project global value/string index (0-based) for global actions. */
  readonly globalIndex?: number;
  /** Runtime global-index expression; Fusion's expression form is 1-based. */
  readonly globalIndexExpression?: RuntimeExpression;
  /** Constant/string-expression value for SETGLOBALSTRING and SETPLAYERNAME. */
  readonly stringValue?: string;
  readonly stringExpression?: RuntimeExpression;
  /** Player index (0..3) for score/lives/input system actions. */
  readonly player?: number;
  /** Fusion virtual-key code for SETINPUTKEY. */
  readonly key?: number;
  readonly direction?: number;
  readonly directionExpression?: RuntimeExpression;
  /** Random direction choices from a Fusion direction bit mask. */
  readonly directions?: readonly number[];
  readonly animationIndex?: number;
  readonly animationExpression?: RuntimeExpression;
  readonly frame?: number;
  readonly frameExpression?: RuntimeExpression;
  readonly x?: number;
  readonly y?: number;
  readonly groupId?: number;
  readonly audioPath?: string;
  readonly audioId?: string;
  /** PLAYLOOPSAMPLE / PLAYLOOPMUSIC. */
  readonly loop?: boolean;
  /** STARTLOOP name (constant, or a global string expression). */
  readonly loopName?: string;
  readonly loopNameExpression?: RuntimeExpression;
  readonly countExpression?: RuntimeExpression;
  readonly frameIndex?: number;
  readonly position?: EventPositionIR;
  readonly createTarget?: string;
  readonly createPosition?: EventPositionIR;
  readonly objectInstances?: number;
  /** Menu command id for MENU* actions. */
  readonly menuId?: number;
  /** Constant RGB for TEXT SET COLOR (parameter code 24). */
  readonly color?: readonly [number, number, number];
  /** EXECPROG2 argument string and window mode. */
  readonly argumentValue?: string;
  readonly argumentExpression?: RuntimeExpression;
  readonly windowMode?: number;
  /** SET ANGLE's second parameter (anti-aliasing flag). */
  readonly antialias?: boolean;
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

export interface EventLineStats {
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
}

export interface FrameEventAnalysis {
  readonly frameId: string;
  readonly frameIndex: number;
  readonly frameName: string;
  readonly lines: readonly EventLineAnalysis[];
  readonly stats: EventLineStats;
  readonly unsupported: readonly UnsupportedSummary[];
}

/**
 * Project-level global events. They are one program executed in every frame,
 * so they have no frame id; target membership is described by the project's
 * global target groups.
 */
export interface GlobalEventAnalysis {
  readonly lines: readonly EventLineAnalysis[];
  readonly stats: EventLineStats;
  readonly unsupported: readonly UnsupportedSummary[];
}

/**
 * Object-scoped behavior event programs. The runtime runs each program once
 * per alive instance of `ownerDefinitionId`, so the same line can execute for
 * every instance while its target keys stay frame-scoped definition ids.
 */
export interface BehaviourEventAnalysis {
  readonly behaviourId: string;
  readonly ownerDefinitionId: string;
  readonly frameId?: string;
  readonly lines: readonly EventLineAnalysis[];
  readonly stats: EventLineStats;
  readonly unsupported: readonly UnsupportedSummary[];
}

export interface EventAnalysis {
  readonly frames: readonly FrameEventAnalysis[];
  readonly behaviours?: readonly BehaviourEventAnalysis[];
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
  /** Present when the project has a global event program. */
  readonly global?: GlobalEventAnalysis;
}

const CONDITION_HANDLERS = new Set([
  '-1:-1', // ALWAYS
  '-1:-2', // NEVER
  '-1:-4', // NOMORE
  '-1:-5', // REPEAT
  '-1:-6', // ONCE
  '-1:-7', // NOTALWAYS
  '-1:-9', // REMARK (comment; never true)
  '-1:-10', // GROUP (structural)
  '-1:-11', // ENDGROUP (structural)
  '-1:-16', // ONLOOP
  '-1:-24', // OR
  '-1:-25', // OR LOGICAL
  '-1:-14', // MENUSELECTED
  '-1:-17', // MENUCHECKED
  '-1:-18', // MENUENABLED
  '-1:-19', // MENUVISIBLE
  '-1:-42', // STARTCHILDEVENT (behavior editor marker)
  '-3:-1', // START
  '-3:-4', // QUITAPPLICATION
  '-4:-8', // EVERY2
  '-6:-1', // KBPRESSKEY
  '-7:-4', // JOYPRESSED (newly pressed bits)
  '-7:-6', // JOYPUSHED (held bits)
  '7:-81', // Counter comparison
  '2:-27', // Compare alterable value
  '2:-36', // Compare alterable string
  '2:-26', // Compare fixed value
  '2:-41', // On loop (object-scoped; started by For Each)
  '2:-25', // Alterable flag is set
  '2:-24', // Alterable flag is reset
  '2:-23', // Is overlapping a background/obstacle
  '2:-14', // Collision with another object
  '2:-13', // Collision with the background (trigger variant)
  '2:-8', // Facing direction
  '2:-4', // Is overlapping another object
  '2:-3', // Animation is playing
  '2:-2', // Animation ended
  '2:-1', // Current animation frame comparison
  '2:-17', // Compare X
  '2:-16', // Compare Y
  '4:-81', // Q&A: correct answer (QEXACT)
  '4:-82', // Q&A: wrong answer (QFALSE)
  '4:-83', // Q&A: answer number (QEQUAL)
  '37:-27', // Extension: compare alterable value
  '37:-25', // Extension: alterable flag is set
  '37:-24', // Extension: alterable flag is reset
  '37:-81', // Move Safely 2: On Safety trigger
]);

const ACTION_HANDLERS = new Set([
  '-1:0', // SKIP (no-op)
  '-1:3', // SETVARG (global value)
  '-1:4', // SUBVARG
  '-1:5', // ADDVARG
  '-1:6', // GRPACTIVATE
  '-1:7', // GRPDEACTIVATE
  '-1:8', // MENUACTIVATE
  '-1:9', // MENUDEACTIVATE
  '-1:10', // MENUCHECK
  '-1:11', // MENUNCHECK
  '-1:12', // MENUSHOW
  '-1:13', // MENUHIDE
  '-1:14', // STARTLOOP
  '-1:18', // SENDMENUCMD
  '-1:15', // STOPLOOP
  '-1:19', // SETGLOBALSTRING
  '-1:22', // EXECPROG2 (recorded; the exported game cannot launch programs)
  '-1:27', // SETVARGINT
  '-1:28', // SETVARG
  '-1:29', // SETVARGDBL
  '-1:30', // SETVARG
  '-1:31', // ADDVARGINT
  '-1:32', // ADDVARG
  '-1:33', // ADDVARGDBL
  '-1:34', // ADDVARG
  '-1:35', // SUBVARGINT
  '-1:36', // SUBVARG
  '-1:37', // SUBVARGDBL
  '-1:38', // SUBVARG
  '-2:0', // PLAY SAMPLE
  '-2:1', // STOP SAMPLE
  '-2:2', // PLAY MUSIC
  '-2:3', // STOP MUSIC
  '-2:4', // PLAY LOOP SAMPLE
  '-2:5', // PLAY LOOP MUSIC
  '-3:2', // GOLEVEL
  '-3:6', // RESTARTLEVEL
  '-3:7', // CENTER DISPLAY
  '-5:0', // CREATE
  '-6:0', // HIDE CURSOR
  '-6:1', // SHOW CURSOR
  '-7:0', // SET SCORE
  '-7:1', // SET LIVES
  '-7:2', // NO INPUT
  '-7:3', // RESTORE INPUT
  '-7:4', // ADD TO SCORE
  '-7:5', // ADD TO LIVES
  '-7:6', // SUBTRACT FROM SCORE
  '-7:7', // SUBTRACT FROM LIVES
  '-7:8', // SET INPUT
  '-7:9', // SET INPUT KEY
  '-7:10', // SET PLAYER NAME
  '4:80', // Q&A: ASK QUESTION
  '7:80', // Set counter
  '7:81', // Add counter
  '7:82', // Subtract counter
  '2:1', // Set position
  '2:2', // Set X
  '2:3', // Set Y
  '2:6', // Set movement speed
  '2:14', // Look at a position
  '2:15', // Stop animation
  '2:16', // Start animation
  '2:17', // Set animation
  '2:18', // Force direction (display only)
  '2:19', // Force animation speed
  '2:20', // Restore animation
  '2:21', // Restore direction
  '2:22', // Restore animation speed
  '2:23', // Set direction
  '2:24', // Destroy
  '2:25', // Shuffle animation
  '2:26', // Hide
  '2:27', // Show
  '2:31', // Set alterable value
  '2:32', // Add alterable value
  '2:33', // Subtract alterable value
  '2:34', // Set alterable value (dispatch)
  '2:35', // Set alterable flag
  '2:36', // Clear alterable flag
  '2:37', // Toggle alterable flag
  '2:88', // Set angle
  '2:40', // Set animation frame
  '2:41', // Restore animation frame
  '2:43', // Set deceleration
  '2:57', // Bring to front
  '2:58', // Send to back
  '2:76', // For each object (scoped loop)
  '2:59', // Move before another object
  '2:60', // Move after another object
  '3:2', // String object: set X
  '3:3', // String object: set Y
  '3:56', // Extension: set text colour
  '3:88', // String object: set text
  '32:24', // Extension: destroy
  '32:80', // Ini: set current group
  '32:81', // Ini: set current item
  '32:85', // Ini: set current string
  '32:86', // Ini: load file
  '33:101', // The Big Box: kill process (recorded; not launched)
  '37:31', // Extension: set alterable value
  '37:32', // Extension: add alterable value
  '37:33', // Extension: subtract alterable value
  '37:35', // Extension: set alterable flag
  '37:36', // Extension: clear alterable flag
  '37:80', // Move Safely 2: Prepare Safety
  '37:81', // Move Safely 2: Commence Safety Procedure
  '37:82', // Move Safely 2: Stop Safety Procedure and push out
  '37:83', // Move Safely 2: Add object to protection
  '37:84', // Move Safely 2: Stop and keep in obstacle
  '37:85', // Move Safely 2: Set Distance
  '37:86', // Move Safely 2: Release protected objects
  '34:83', // Window Control: extension action 3 (set window width)
  '34:84', // Window Control: extension action 4 (set window height)
]);

/** Global-value action ids and their operation; strings are separate (-1:19). */
const GLOBAL_VALUE_ACTIONS: Readonly<Record<string, 'setGlobal' | 'addGlobal' | 'subGlobal'>> = {
  '-1:3': 'setGlobal',
  '-1:4': 'subGlobal',
  '-1:5': 'addGlobal',
  '-1:27': 'setGlobal',
  '-1:28': 'setGlobal',
  '-1:29': 'setGlobal',
  '-1:30': 'setGlobal',
  '-1:31': 'addGlobal',
  '-1:32': 'addGlobal',
  '-1:33': 'addGlobal',
  '-1:34': 'addGlobal',
  '-1:35': 'subGlobal',
  '-1:36': 'subGlobal',
  '-1:37': 'subGlobal',
  '-1:38': 'subGlobal',
};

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

function menuHasCommand(ir: ProjectIR, id: number): boolean {
  if (ir.menu === undefined || id <= 0) return false;
  const visit = (items: NonNullable<ProjectIR['menu']>['items']): boolean => {
    for (const item of items) {
      if (item.id === id) return true;
      if (item.children !== undefined && visit(item.children)) return true;
    }
    return false;
  };
  return visit(ir.menu.items);
}

function menuCommandId(item: EventItemIR): number | undefined {
  const parameter = findParameter(item, 48);
  return parameter?.int;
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

/**
 * Evaluates Fusion's infix expression tokens when every token is a literal,
 * an arithmetic/bitwise operator, parentheses, or a pure function. Object
 * expressions, globals, strings and functions with side effects return
 * undefined. Runtime programs for non-constant expressions are built with
 * compileNumericExpression in expressions.ts.
 */
export function evaluateNumericExpression(
  expressions: readonly EventExpressionIR[] | undefined,
): number | undefined {
  return evaluateNumericExpressionTokens(expressions);
}

/**
 * Distinguishes an unknown extension-object expression from a malformed or
 * unavailable parameter. The converter reports the former with its own reason
 * so the unsupported row is not mistaken for a parameter-decoding failure.
 */
function expressionFailureReason(
  expressions: readonly EventExpressionIR[] | undefined,
): SupportReason {
  if (expressions === undefined) return 'parameters';
  for (const expression of expressions) {
    if (expression.objectType < 32) continue;
    // Move Safely 2 expressions 37:80..37:85 are understood; Window Control
    // expressions 34:80..34:94 (numeric getters and composition) are
    // understood; Clickteam Movement Controller 38:135 is the documented
    // "distance between two objects" expression. Any other extension-object
    // expression has no implemented meaning.
    if (
      expression.objectType === 37 &&
      expression.id >= 80 &&
      expression.id <= 85
    ) {
      continue;
    }
    if (
      expression.objectType === 34 &&
      expression.id >= 80 &&
      expression.id <= 94
    ) {
      continue;
    }
    if (expression.objectType === 38 && expression.id === 135) continue;
    if (expression.objectType === 32 && expression.id === 80) continue;
    return 'extension-expression';
  }
  return 'parameters';
}

type NumericValue = { readonly value?: number; readonly expression?: RuntimeExpression };

function compileValue(
  parameter: EventParameterIR | undefined,
  ir: ProjectIR,
): NumericValue | undefined {
  if (parameter === undefined) return undefined;
  const compiled = compileNumericExpression(parameter.expressions, ir);
  if (compiled === undefined) return undefined;
  return compiled.kind === 'constant'
    ? { value: compiled.value }
    : { expression: compiled.expression };
}

function comparisonSupport(
  item: EventItemIR,
  ir: ProjectIR,
): ({ readonly comparison: number } & NumericValue) | undefined {
  const parameter = findParameter(item, 23);
  if (parameter === undefined || parameter.comparison === undefined) return undefined;
  const value = compileValue(parameter, ir);
  if (value === undefined) return undefined;
  return { comparison: parameter.comparison, ...value };
}

function alterableIndexSupport(
  item: EventItemIR,
  ir: ProjectIR,
): ({ readonly valueIndex?: number; readonly indexExpression?: RuntimeExpression }) | undefined {
  const parameter = findParameter(item, 50, 53);
  if (parameter === undefined) return undefined;
  if (parameter.code === 50) {
    return parameter.short === undefined ? undefined : { valueIndex: parameter.short };
  }
  const compiled = compileNumericExpression(parameter.expressions, ir);
  if (compiled === undefined) return undefined;
  return compiled.kind === 'constant'
    ? { valueIndex: Math.trunc(compiled.value) }
    : { indexExpression: compiled.expression };
}

function alterableStringIndexSupport(
  item: EventItemIR,
  ir: ProjectIR,
): ({ readonly stringIndex?: number; readonly indexExpression?: RuntimeExpression }) | undefined {
  const parameter = findParameter(item, 61, 62);
  if (parameter === undefined) return undefined;
  if (parameter.code === 61) {
    return parameter.short === undefined ? undefined : { stringIndex: parameter.short };
  }
  const compiled = compileNumericExpression(parameter.expressions, ir);
  if (compiled === undefined) return undefined;
  return compiled.kind === 'constant'
    ? { stringIndex: Math.trunc(compiled.value) }
    : { indexExpression: compiled.expression };
}

function stringComparisonSupport(
  item: EventItemIR,
  ir: ProjectIR,
): ({ readonly comparison: number } & { readonly value?: string; readonly expression?: RuntimeExpression }) | undefined {
  const parameter = findParameter(item, 46);
  if (parameter === undefined || parameter.comparison === undefined) return undefined;
  const compiled = compileStringExpression(parameter.expressions, ir);
  if (compiled === undefined) return undefined;
  return { comparison: parameter.comparison, ...compiled };
}

function animationSupport(
  item: EventItemIR,
  ir: ProjectIR,
): ({ readonly animationIndex?: number } & NumericValue) | undefined {
  const parameter = findParameter(item, 10, 22);
  if (parameter === undefined) return undefined;
  if (parameter.code === 10) {
    return parameter.short === undefined ? undefined : { animationIndex: parameter.short };
  }
  const value = compileValue(parameter, ir);
  if (value === undefined) return undefined;
  if (value.value === undefined) return { expression: value.expression };
  return { animationIndex: Math.trunc(value.value) };
}

function frameSupport(
  item: EventItemIR,
  ir: ProjectIR,
): ({ readonly frame?: number } & NumericValue) | undefined {
  const expression = findParameter(item, 22);
  if (expression !== undefined) {
    const value = compileValue(expression, ir);
    if (value === undefined) return undefined;
    if (value.value === undefined) return { expression: value.expression };
    return { frame: Math.trunc(value.value) };
  }
  const short = findParameter(item, 26)?.short;
  return short === undefined ? undefined : { frame: short };
}

function stringSupport(
  item: EventItemIR,
  ir: ProjectIR,
  code: number,
): ({ readonly value?: string; readonly expression?: RuntimeExpression }) | undefined {
  const parameter = findParameter(item, code);
  if (parameter === undefined) return undefined;
  const compiled = compileStringExpression(parameter.expressions, ir);
  if (compiled === undefined) return undefined;
  return compiled.kind === 'constant'
    ? { value: compiled.value }
    : { expression: compiled.expression };
}

interface ResolvedTarget {
  /** Target key used in the runtime JSON (definition id or qualifier:<id>). */
  readonly key: string;
  readonly definitionIds: readonly string[];
  readonly qualifier: boolean;
}

interface TargetFields {
  readonly targetDefinitionId?: string;
  readonly targetDefinitionIds?: readonly string[];
  readonly targetQualifierId?: number;
}

function resolveTargetFields(
  fields: TargetFields,
  ir: ProjectIR,
): ResolvedTarget | undefined {
  if (fields.targetDefinitionId !== undefined) {
    const exists = ir.definitions.some((entry) => entry.id === fields.targetDefinitionId);
    return exists
      ? {
          key: fields.targetDefinitionId,
          definitionIds: [fields.targetDefinitionId],
          qualifier: false,
        }
      : undefined;
  }
  if (
    fields.targetDefinitionIds === undefined ||
    fields.targetQualifierId === undefined ||
    fields.targetDefinitionIds.length === 0
  ) {
    return undefined;
  }
  const known = new Set(ir.definitions.map((entry) => entry.id));
  if (!fields.targetDefinitionIds.every((id) => known.has(id))) return undefined;
  return {
    key: qualifierTargetKey(fields.targetQualifierId),
    definitionIds: fields.targetDefinitionIds,
    qualifier: true,
  };
}

function itemTarget(item: EventItemIR, ir: ProjectIR): ResolvedTarget | undefined {
  return resolveTargetFields(item, ir);
}

function definitionsOf(target: ResolvedTarget, ir: ProjectIR): DefinitionIR[] | undefined {
  const definitions: DefinitionIR[] = [];
  for (const id of target.definitionIds) {
    const definition = ir.definitions.find((entry) => entry.id === id);
    if (definition === undefined) return undefined;
    definitions.push(definition);
  }
  return definitions;
}

function isActiveLike(definition: DefinitionIR): boolean {
  return (
    definition.kind === 'active' ||
    (definition.kind === 'empty' && definition.sourceType === 'active')
  );
}

function targetActive(item: EventItemIR, ir: ProjectIR): ResolvedTarget | undefined {
  const target = itemTarget(item, ir);
  if (target === undefined) return undefined;
  const definitions = definitionsOf(target, ir);
  if (definitions === undefined || !definitions.every(isActiveLike)) return undefined;
  return target;
}

function hasDrawableAnimation(definition: ActiveDefinitionIR): boolean {
  return (definition.animations ?? []).some((animation) =>
    animation.directions.some((direction) => direction.frames.length > 0),
  );
}

function targetAnimatedActive(item: EventItemIR, ir: ProjectIR): ResolvedTarget | undefined {
  const target = itemTarget(item, ir);
  if (target === undefined) return undefined;
  const definitions = definitionsOf(target, ir);
  if (definitions === undefined) return undefined;
  if (target.qualifier) {
    return definitions.every(isActiveLike) ? target : undefined;
  }
  const definition = definitions[0];
  if (definition === undefined || definition.kind !== 'active') return undefined;
  return hasDrawableAnimation(definition) ? target : undefined;
}

function directionParameter(
  action: EventItemIR,
  ir: ProjectIR,
): {
  readonly direction?: number;
  readonly directionExpression?: RuntimeExpression;
  readonly directions?: readonly number[];
} | undefined {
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
  const compiled = compileNumericExpression(parameter.expressions, ir);
  if (compiled === undefined) return undefined;
  return compiled.kind === 'constant'
    ? { direction: Math.trunc(compiled.value) }
    : { directionExpression: compiled.expression };
}

function targetCounter(item: EventItemIR, ir: ProjectIR): ResolvedTarget | undefined {
  const target = itemTarget(item, ir);
  if (target === undefined) return undefined;
  const definitions = definitionsOf(target, ir);
  if (definitions === undefined) return undefined;
  const allCounters = definitions.every(
    (definition) => definition.kind === 'text' && definition.sourceType === 'counter',
  );
  return allCounters ? target : undefined;
}

function targetAny(item: EventItemIR, ir: ProjectIR): ResolvedTarget | undefined {
  return itemTarget(item, ir);
}

function isMoveSafely2(definition: DefinitionIR): boolean {
  if (definition.kind === 'text') return false;
  const file = definition.extensionFile?.toLowerCase() ?? '';
  const name = definition.extensionName?.toLowerCase() ?? '';
  return file === 'movesafely2.mfx' || name.includes('move safely 2');
}

function targetMoveSafely2(item: EventItemIR, ir: ProjectIR): ResolvedTarget | undefined {
  const target = itemTarget(item, ir);
  if (target === undefined) return undefined;
  const definitions = definitionsOf(target, ir);
  if (definitions === undefined || !definitions.every(isMoveSafely2)) return undefined;
  return target;
}

function isWindowControl(definition: DefinitionIR): boolean {
  if (definition.kind === 'text') return false;
  const file = definition.extensionFile?.toLowerCase() ?? '';
  return file === 'kcwctrl.mfx' || file === 'kcwctrl';
}

function targetWindowControl(item: EventItemIR, ir: ProjectIR): ResolvedTarget | undefined {
  const target = itemTarget(item, ir);
  if (target === undefined) return undefined;
  const definitions = definitionsOf(target, ir);
  if (definitions === undefined || !definitions.every(isWindowControl)) return undefined;
  return target;
}

function isIni(definition: DefinitionIR): boolean {
  if (definition.kind === 'text') return false;
  const file = definition.extensionFile?.toLowerCase() ?? '';
  const name = definition.extensionName?.toLowerCase() ?? '';
  return file === 'kcini.mfx' || file === 'kcini' || name === 'ini';
}

function targetIni(item: EventItemIR, ir: ProjectIR): ResolvedTarget | undefined {
  const target = itemTarget(item, ir);
  if (target === undefined) return undefined;
  const definitions = definitionsOf(target, ir);
  if (definitions === undefined || !definitions.every(isIni)) return undefined;
  return target;
}

function isBigBox(definition: DefinitionIR): boolean {
  if (definition.kind === 'text') return false;
  const file = definition.extensionFile?.toLowerCase() ?? '';
  const name = definition.extensionName?.toLowerCase() ?? '';
  return file === 'bigbox.mfx' || file === 'bigbox' || name === 'the big box';
}

function targetBigBox(item: EventItemIR, ir: ProjectIR): ResolvedTarget | undefined {
  const target = itemTarget(item, ir);
  if (target === undefined) return undefined;
  const definitions = definitionsOf(target, ir);
  if (definitions === undefined || !definitions.every(isBigBox)) return undefined;
  return target;
}

function targetText(item: EventItemIR, ir: ProjectIR): ResolvedTarget | undefined {
  const target = itemTarget(item, ir);
  if (target === undefined) return undefined;
  const definitions = definitionsOf(target, ir);
  if (definitions === undefined || definitions.length === 0) return undefined;
  return definitions.every((definition) => definition.kind === 'text') ? target : undefined;
}

/**
 * The first parameter of the global-value actions is either a 16/32-bit
 * index (PARAM_VARGLOBAL / OLDPARAM_VARGLO, 0-based) or a numeric expression
 * whose result is the 1-based global number (PARAM_VARGLOBAL_EXP). The
 * reference runtime subtracts one only in the expression form.
 */
function globalIndexSupport(
  item: EventItemIR,
  ir: ProjectIR,
): ({ readonly globalIndex?: number } & { readonly globalIndexExpression?: RuntimeExpression }) | undefined {
  const parameter = findParameter(item, 49, 34, 52, 59);
  if (parameter === undefined) return undefined;
  if (parameter.code === 49) {
    return parameter.short === undefined ? undefined : { globalIndex: parameter.short };
  }
  if (parameter.code === 34) {
    return parameter.int === undefined ? undefined : { globalIndex: parameter.int };
  }
  const compiled = compileNumericExpression(parameter.expressions, ir);
  if (compiled === undefined) return undefined;
  if (compiled.kind === 'constant') {
    return { globalIndex: Math.trunc(compiled.value) - 1 };
  }
  return { globalIndexExpression: compiled.expression };
}

interface PositionTarget {
  readonly supported: boolean;
  readonly target?: ResolvedTarget;
}

function positionParentTarget(position: EventPositionIR, ir: ProjectIR): PositionTarget {
  if (position.objectInfoParent === 0xffff) return { supported: true };
  if (position.parentDefinitionId !== undefined) {
    const target = resolveTargetFields(
      { targetDefinitionId: position.parentDefinitionId },
      ir,
    );
    return target === undefined ? { supported: false } : { supported: true, target };
  }
  if (
    position.parentDefinitionIds !== undefined &&
    position.parentQualifierId !== undefined
  ) {
    const target = resolveTargetFields(
      {
        targetDefinitionIds: position.parentDefinitionIds,
        targetQualifierId: position.parentQualifierId,
      },
      ir,
    );
    return target === undefined ? { supported: false } : { supported: true, target };
  }
  return { supported: false };
}

function runtimePosition(
  position: EventPositionIR,
  parent: ResolvedTarget | undefined,
): EventPositionIR {
  return parent === undefined ? position : { ...position, parentDefinitionId: parent.key };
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
  frame: FrameIR | undefined,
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
    case '-1:-9':
      return { supported: true, compiled: { kind: 'never', negate } };
    case '-1:-10':
    case '-1:-11':
      return structural
        ? { supported: true }
        : { supported: false, reason: 'not-implemented' };
    case '-1:-24':
      return { supported: true, compiled: { kind: 'or', negate: false } };
    case '-1:-25':
      return { supported: true, compiled: { kind: 'orLogical', negate: false } };
    case '-1:-6':
      return { supported: true, compiled: { kind: 'once', negate: false } };
    case '-1:-7':
      return { supported: true, compiled: { kind: 'notAlways', negate: false } };
    case '-1:-5': {
      const count = compileValue(findParameter(condition, 22), ir);
      if (count === undefined) return unsupported('parameters');
      return {
        supported: true,
        compiled: {
          kind: 'repeat',
          negate: false,
          ...(count.value === undefined ? {} : { value: Math.trunc(count.value) }),
          ...(count.expression === undefined ? {} : { expression: count.expression }),
        },
      };
    }
    case '-1:-4': {
      const time = findParameter(condition, 2);
      const expression = findParameter(condition, 22);
      const delay =
        time?.time !== undefined
          ? time.time.delay
          : compileValue(expression, ir);
      if (delay === undefined) return unsupported('parameters');
      if (typeof delay === 'number') {
        return { supported: true, compiled: { kind: 'noMore', negate: false, delayMs: delay } };
      }
      return {
        supported: true,
        compiled: { kind: 'noMore', negate: false, delayExpression: delay.expression },
      };
    }
    case '-1:-16': {
      const name = stringSupport(condition, ir, 45);
      if (name === undefined || name.value === undefined) return unsupported('parameters');
      return {
        supported: true,
        compiled: { kind: 'onLoop', negate: false, loopName: name.value },
      };
    }
    case '-1:-42':
      // Fusion's behavior editor inserts this marker before nested behavior
      // programs. It is not a run-time condition; the line is a comment
      // when its only action is SKIP.
      return { supported: true, compiled: { kind: 'never', negate } };
    case '-1:-14': {
      const id = menuCommandId(condition);
      if (id === undefined) return unsupported('parameters');
      if (!menuHasCommand(ir, id)) return unsupported('target');
      return { supported: true, compiled: { kind: 'menuSelected', negate, menuId: id } };
    }
    case '-1:-17':
    case '-1:-18': {
      const id = menuCommandId(condition);
      if (id === undefined) return unsupported('parameters');
      if (!menuHasCommand(ir, id)) return unsupported('target');
      return {
        supported: true,
        compiled: {
          kind: key === '-1:-17' ? 'menuChecked' : 'menuEnabled',
          negate,
          menuId: id,
        },
      };
    }
    case '-1:-19':
      if (ir.menu === undefined) return unsupported('target');
      return { supported: true, compiled: { kind: 'menuVisible', negate } };
    case '2:-41': {
      const name = stringSupport(condition, ir, 45);
      const target = targetActive(condition, ir);
      if (target === undefined) return unsupported('target');
      if (name === undefined || name.value === undefined) return unsupported('parameters');
      return {
        supported: true,
        compiled: {
          kind: 'onLoop',
          negate: false,
          loopName: name.value,
          target: target.key,
        },
      };
    }
    case '-3:-1':
      return { supported: true, compiled: { kind: 'start', negate } };
    case '-4:-8': {
      const time = findParameter(condition, 2);
      const expression = findParameter(condition, 22);
      if (time?.time !== undefined) {
        return {
          supported: true,
          compiled: { kind: 'every', negate, delayMs: time.time.delay },
        };
      }
      const delay = compileValue(expression, ir);
      if (delay === undefined) return unsupported('parameters');
      if (delay.value === undefined) {
        return { supported: true, compiled: { kind: 'every', negate, expression: delay.expression } };
      }
      return { supported: true, compiled: { kind: 'every', negate, delayMs: delay.value } };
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
      const comparison = comparisonSupport(condition, ir);
      if (comparison === undefined) return unsupported('parameters');
      return {
        supported: true,
        compiled: {
          kind: 'counterCompare',
          negate,
          target: target.key,
          comparison: comparison.comparison,
          ...(comparison.value === undefined ? {} : { value: comparison.value }),
          ...(comparison.expression === undefined ? {} : { expression: comparison.expression }),
        },
      };
    }
    case '2:-27':
    case '37:-27': {
      const target = key === '2:-27' ? targetActive(condition, ir) : targetAny(condition, ir);
      if (target === undefined) return unsupported('target');
      const index = alterableIndexSupport(condition, ir);
      const comparison = comparisonSupport(condition, ir);
      if (index === undefined || comparison === undefined) return unsupported('parameters');
      if (index.valueIndex !== undefined && index.valueIndex < 0) return unsupported('parameters');
      return {
        supported: true,
        compiled: {
          kind: 'varCompare',
          negate,
          target: target.key,
          ...(index.valueIndex === undefined ? {} : { valueIndex: index.valueIndex }),
          ...(index.indexExpression === undefined ? {} : { indexExpression: index.indexExpression }),
          comparison: comparison.comparison,
          ...(comparison.value === undefined ? {} : { value: comparison.value }),
          ...(comparison.expression === undefined ? {} : { expression: comparison.expression }),
        },
      };
    }
    case '2:-25':
    case '2:-24':
    case '37:-25':
    case '37:-24': {
      const target = key.startsWith('2:') ? targetActive(condition, ir) : targetAny(condition, ir);
      if (target === undefined) return unsupported('target');
      const flagValue = compileValue(findParameter(condition, 22, 54), ir);
      if (flagValue === undefined) return unsupported('parameters');
      if (flagValue.value !== undefined && (flagValue.value < 0 || flagValue.value > 31)) {
        return unsupported('parameters');
      }
      const set = key.endsWith(':-25');
      return {
        supported: true,
        compiled: {
          kind: set ? 'flagSet' : 'flagReset',
          negate,
          target: target.key,
          ...(flagValue.value === undefined ? {} : { flagIndex: Math.trunc(flagValue.value) }),
          ...(flagValue.expression === undefined ? {} : { indexExpression: flagValue.expression }),
        },
      };
    }
    case '2:-26': {
      const target = targetAny(condition, ir);
      if (target === undefined) return unsupported('target');
      const comparison = comparisonSupport(condition, ir);
      if (comparison === undefined) return unsupported('parameters');
      return {
        supported: true,
        compiled: {
          kind: 'fixedCompare',
          negate,
          target: target.key,
          comparison: comparison.comparison,
          ...(comparison.value === undefined ? {} : { value: comparison.value }),
          ...(comparison.expression === undefined ? {} : { expression: comparison.expression }),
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
        compiled: { kind: 'facing', negate, target: target.key, directionMask: parameter.int },
      };
    }
    case '2:-17':
    case '2:-16': {
      const target = targetActive(condition, ir);
      if (target === undefined) return unsupported('target');
      const comparison = comparisonSupport(condition, ir);
      if (comparison === undefined) return unsupported('parameters');
      return {
        supported: true,
        compiled: {
          kind: 'posCompare',
          negate,
          target: target.key,
          axis: key === '2:-17' ? 'x' : 'y',
          comparison: comparison.comparison,
          ...(comparison.value === undefined ? {} : { value: comparison.value }),
          ...(comparison.expression === undefined ? {} : { expression: comparison.expression }),
        },
      };
    }
    case '2:-3': {
      const target = targetAnimatedActive(condition, ir);
      if (target === undefined) return unsupported('target');
      const animation = animationSupport(condition, ir);
      if (animation === undefined) return unsupported('parameters');
      return {
        supported: true,
        compiled: {
          kind: 'animPlaying',
          negate,
          target: target.key,
          ...(animation.animationIndex === undefined ? {} : { animationIndex: animation.animationIndex }),
          ...(animation.expression === undefined ? {} : { animationExpression: animation.expression }),
        },
      };
    }
    case '2:-2': {
      const target = targetAnimatedActive(condition, ir);
      if (target === undefined) return unsupported('target');
      const animation = animationSupport(condition, ir);
      if (animation === undefined) return unsupported('parameters');
      return {
        supported: true,
        compiled: {
          kind: 'animEnded',
          negate,
          target: target.key,
          ...(animation.animationIndex === undefined ? {} : { animationIndex: animation.animationIndex }),
          ...(animation.expression === undefined ? {} : { animationExpression: animation.expression }),
        },
      };
    }
    case '2:-1': {
      const target = targetAnimatedActive(condition, ir);
      if (target === undefined) return unsupported('target');
      const comparison = comparisonSupport(condition, ir);
      if (comparison === undefined) return unsupported('parameters');
      return {
        supported: true,
        compiled: {
          kind: 'frameCompare',
          negate,
          target: target.key,
          comparison: comparison.comparison,
          ...(comparison.value === undefined ? {} : { value: comparison.value }),
          ...(comparison.expression === undefined ? {} : { expression: comparison.expression }),
        },
      };
    }
    case '2:-4':
    case '2:-14': {
      const target = targetActive(condition, ir);
      const reference = findParameter(condition, 1)?.object;
      const other = reference === undefined ? undefined : resolveTargetFields(reference, ir);
      if (target === undefined) return unsupported('target');
      if (other === undefined) return unsupported('target');
      return {
        supported: true,
        compiled: { kind: 'overlap', negate, target: target.key, target2: other.key },
      };
    }
    case '2:-23':
    case '2:-13': {
      if (frame?.collisionMasksIncomplete === true) return unsupported('mask');
      const target = targetActive(condition, ir);
      if (target === undefined) return unsupported('target');
      return {
        supported: true,
        compiled: { kind: 'backgroundCollision', negate, target: target.key },
      };
    }
    case '37:-81': {
      const target = targetMoveSafely2(condition, ir);
      if (target === undefined) return unsupported('target');
      return { supported: true, compiled: { kind: 'onSafety', negate, target: target.key } };
    }
    case '4:-81':
    case '4:-82': {
      const target = targetQuestionAndAnswer(condition, ir);
      if (target === undefined) return unsupported('target');
      return {
        supported: true,
        compiled: {
          kind: key === '4:-81' ? 'qExact' : 'qFalse',
          negate,
          target: target.key,
        },
      };
    }
    case '4:-83': {
      const target = targetQuestionAndAnswer(condition, ir);
      if (target === undefined) return unsupported('target');
      const value = compileValue(findParameter(condition, 22), ir);
      if (value === undefined) return unsupported('parameters');
      return {
        supported: true,
        compiled: {
          kind: 'qEqual',
          negate,
          target: target.key,
          ...(value.value === undefined ? {} : { value: Math.trunc(value.value) }),
          ...(value.expression === undefined ? {} : { expression: value.expression }),
        },
      };
    }
    case '2:-36': {
      const target = targetAny(condition, ir);
      if (target === undefined) return unsupported('target');
      const index = alterableStringIndexSupport(condition, ir);
      const comparison = stringComparisonSupport(condition, ir);
      if (index === undefined || comparison === undefined) return unsupported('parameters');
      if (index.stringIndex !== undefined && index.stringIndex < 0) return unsupported('parameters');
      return {
        supported: true,
        compiled: {
          kind: 'stringCompare',
          negate,
          target: target.key,
          ...(index.stringIndex === undefined ? {} : { stringIndex: index.stringIndex }),
          ...(index.indexExpression === undefined ? {} : { indexExpression: index.indexExpression }),
          comparison: comparison.comparison,
          ...(comparison.value === undefined ? {} : { stringValue: comparison.value }),
          ...(comparison.expression === undefined ? {} : { stringExpression: comparison.expression }),
        },
      };
    }
    case '-3:-4':
      // Fusion's "quit application" condition is a trigger delivered when the
      // application is closing. The runtime runs the line on WM_CLOSE.
      return { supported: true, compiled: { kind: 'quitApplication', negate } };
    default:
      return { supported: false, reason: 'not-implemented' };
  }
}

function targetQuestionAndAnswer(
  item: EventItemIR,
  ir: ProjectIR,
): ResolvedTarget | undefined {
  const target = itemTarget(item, ir);
  if (target === undefined) return undefined;
  const definitions = definitionsOf(target, ir);
  if (definitions === undefined || definitions.length === 0) return undefined;
  return definitions.every(
    (definition) =>
      definition.kind === 'text' &&
      definition.answers !== undefined &&
      definition.answers.length > 0,
  )
    ? target
    : undefined;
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

  const globalKind = GLOBAL_VALUE_ACTIONS[key];
  if (globalKind !== undefined) {
    const index = globalIndexSupport(action, ir);
    if (index === undefined) return unsupported('parameters');
    const values = ir.globals?.values;
    if (
      index.globalIndex !== undefined &&
      (index.globalIndex < 0 || values === undefined || index.globalIndex >= values.length)
    ) {
      return unsupported('parameters');
    }
    const value = compileValue(findParameter(action, 22, 15, 23, 27, 28), ir);
    if (value === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: { kind: globalKind, ...index, ...value },
    };
  }

  if (key === '-1:19') {
    const index = globalIndexSupport(action, ir);
    if (index === undefined) return unsupported('parameters');
    const strings = ir.globals?.strings;
    if (
      index.globalIndex !== undefined &&
      (index.globalIndex < 0 || strings === undefined || index.globalIndex >= strings.length)
    ) {
      return unsupported('parameters');
    }
    const text = stringSupport(action, ir, 45);
    if (text === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: 'setGlobalString',
        ...index,
        ...(text.value === undefined ? {} : { stringValue: text.value }),
        ...(text.expression === undefined ? {} : { stringExpression: text.expression }),
      },
    };
  }

  if (key === '-7:2' || key === '-7:3') {
    const player = action.objectInfo ?? 0;
    if (player < 0 || player > 3) return unsupported('parameters');
    return {
      supported: true,
      compiled: { kind: key === '-7:2' ? 'noInput' : 'restInput', player },
    };
  }

  if (key === '-7:8') {
    const player = action.objectInfo ?? 0;
    if (player < 0 || player > 3) return unsupported('parameters');
    const value = compileValue(findParameter(action, 22), ir);
    if (value === undefined) return unsupported('parameters');
    if (value.value !== undefined && (value.value < 0 || value.value > 5)) {
      return unsupported('parameters');
    }
    return {
      supported: true,
      compiled: { kind: 'setInput', player, ...value },
    };
  }

  if (key === '-7:9') {
    const player = action.objectInfo ?? 0;
    if (player < 0 || player > 3) return unsupported('parameters');
    const value = compileValue(findParameter(action, 22), ir);
    if (value === undefined) return unsupported('parameters');
    if (value.value !== undefined && (value.value < 0 || value.value > 7)) {
      return unsupported('parameters');
    }
    const keyParameter = findParameter(action, 14, 44);
    if (keyParameter?.key === undefined) return unsupported('parameters');
    if (!SUPPORTED_FUSION_KEYS.has(keyParameter.key)) return unsupported('parameters');
    return {
      supported: true,
      compiled: { kind: 'setInputKey', player, key: keyParameter.key, ...value },
    };
  }

  if (key === '-7:10') {
    const player = action.objectInfo ?? 0;
    if (player < 0 || player > 3) return unsupported('parameters');
    const text = stringSupport(action, ir, 45);
    if (text === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: 'setPlayerName',
        player,
        ...(text.value === undefined ? {} : { stringValue: text.value }),
        ...(text.expression === undefined ? {} : { stringExpression: text.expression }),
      },
    };
  }

  if (key === '34:83' || key === '34:84') {
    const target = targetWindowControl(action, ir);
    if (target === undefined) return unsupported('target');
    const valueParameter = findParameter(action, 22);
    const value = compileValue(valueParameter, ir);
    if (value === undefined) {
      return unsupported(expressionFailureReason(valueParameter?.expressions));
    }
    return {
      supported: true,
      compiled: {
        kind: key === '34:83' ? 'setWindowWidth' : 'setWindowHeight',
        ...value,
      },
    };
  }

  if (key === '-6:0' || key === '-6:1') {
    return {
      supported: true,
      compiled: { kind: key === '-6:0' ? 'hideCursor' : 'showCursor' },
    };
  }

  if (
    key === '-7:0' ||
    key === '-7:1' ||
    key === '-7:4' ||
    key === '-7:5' ||
    key === '-7:6' ||
    key === '-7:7'
  ) {
    const value = compileValue(findParameter(action, 22), ir);
    if (value === undefined) return unsupported('parameters');
    const player = action.objectInfo ?? 0;
    if (player < 0 || player > 3) return unsupported('parameters');
    const kind =
      key === '-7:0'
        ? 'setScore'
        : key === '-7:1'
          ? 'setLives'
          : key === '-7:4'
            ? 'addScore'
            : key === '-7:5'
              ? 'addLives'
              : key === '-7:6'
                ? 'subScore'
                : 'subLives';
    return {
      supported: true,
      compiled: {
        kind,
        player,
        ...(value.value === undefined ? {} : { value: value.value }),
        ...(value.expression === undefined ? {} : { expression: value.expression }),
      },
    };
  }

  if (key === '4:80') {
    const create = findParameter(action, 9)?.create;
    if (create?.targetDefinitionId === undefined) {
      return unsupported(create === undefined ? 'parameters' : 'target');
    }
    const definition = ir.definitions.find(
      (entry) => entry.id === create.targetDefinitionId,
    );
    if (
      definition === undefined ||
      definition.kind !== 'text' ||
      definition.answers === undefined ||
      definition.answers.length === 0
    ) {
      return unsupported('target');
    }
    const parent = positionParentTarget(create.position, ir);
    if (!parent.supported) return unsupported('target');
    return {
      supported: true,
      compiled: {
        kind: 'askQuestion',
        createTarget: definition.id,
        createPosition: runtimePosition(create.position, parent.target),
        objectInstances: create.objectInstances,
      },
    };
  }

  if (key === '37:85') {
    const target = targetMoveSafely2(action, ir);
    if (target === undefined) return unsupported('target');
    const value = compileValue(findParameter(action, 22), ir);
    if (value === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: 'msSetDistance',
        target: target.key,
        ...(value.value === undefined ? {} : { value: value.value }),
        ...(value.expression === undefined ? {} : { expression: value.expression }),
      },
    };
  }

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

  if (key === '-2:3') return { supported: true, compiled: { kind: 'stopMusic' } };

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

  if (key === '-1:14') {
    const name = stringSupport(action, ir, 45);
    const count = compileValue(findParameter(action, 22), ir);
    if (name === undefined || count === undefined) return unsupported('parameters');
    if (count.value !== undefined && count.value < 0) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: 'startLoop',
        ...(name.value === undefined ? {} : { loopName: name.value }),
        ...(name.expression === undefined ? {} : { loopNameExpression: name.expression }),
        ...(count.value === undefined ? {} : { value: Math.trunc(count.value) }),
        ...(count.expression === undefined ? {} : { countExpression: count.expression }),
      },
    };
  }

  if (key === '-1:15') {
    const name = stringSupport(action, ir, 45);
    if (name === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: 'stopLoop',
        ...(name.value === undefined ? {} : { loopName: name.value }),
        ...(name.expression === undefined ? {} : { loopNameExpression: name.expression }),
      },
    };
  }

  if (key === '2:76') {
    const target = targetActive(action, ir);
    if (target === undefined) return unsupported('target');
    const name = stringSupport(action, ir, 45);
    if (name === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: 'forEachObject',
        target: target.key,
        ...(name.value === undefined ? {} : { loopName: name.value }),
        ...(name.expression === undefined ? {} : { loopNameExpression: name.expression }),
      },
    };
  }

  if (
    key === '-1:8' ||
    key === '-1:9' ||
    key === '-1:10' ||
    key === '-1:11' ||
    key === '-1:18'
  ) {
    const id = menuCommandId(action);
    if (id === undefined) return unsupported('parameters');
    if (!menuHasCommand(ir, id)) return unsupported('target');
    const kind =
      key === '-1:8'
        ? 'menuEnable'
        : key === '-1:9'
          ? 'menuDisable'
          : key === '-1:10'
            ? 'menuCheck'
            : key === '-1:11'
              ? 'menuUncheck'
              : 'menuCommand';
    return { supported: true, compiled: { kind, menuId: id } };
  }

  if (key === '-1:12' || key === '-1:13') {
    if (ir.menu === undefined) return unsupported('target');
    return { supported: true, compiled: { kind: key === '-1:12' ? 'menuShow' : 'menuHide' } };
  }

  if (key === '-3:2') {
    const frameParameter = findParameter(action, 26);
    const expression = findParameter(action, 22);
    if (frameParameter?.short !== undefined) {
      const targetIndex = frameParameter.short + 1;
      if (!ir.frames.some((frame) => frame.index === targetIndex)) {
        return unsupported('parameters');
      }
      return { supported: true, compiled: { kind: 'goToFrame', frameIndex: targetIndex } };
    }
    const value = compileValue(expression, ir);
    if (value === undefined) return unsupported('parameters');
    if (value.value !== undefined) {
      const targetIndex = Math.trunc(value.value);
      if (!ir.frames.some((frame) => frame.index === targetIndex)) return unsupported('parameters');
      return { supported: true, compiled: { kind: 'goToFrame', frameIndex: targetIndex } };
    }
    return { supported: true, compiled: { kind: 'goToFrame', frameExpression: value.expression } };
  }

  if (key === '-3:6') return { supported: true, compiled: { kind: 'restartFrame' } };

  if (key === '-3:7') {
    const position = findParameter(action, 16)?.position;
    if (position === undefined) return unsupported('parameters');
    if (position.objectInfoParent !== 0xffff && position.parentDefinitionId === undefined) {
      return unsupported('target');
    }
    return { supported: true, compiled: { kind: 'centerDisplay', position } };
  }

  if (key === '-5:0') {
    const create = findParameter(action, 9)?.create;
    if (create?.targetDefinitionId === undefined) return unsupported(create === undefined ? 'parameters' : 'target');
    const parent = positionParentTarget(create.position, ir);
    if (!parent.supported) return unsupported('target');
    if (!ir.definitions.some((definition) => definition.id === create.targetDefinitionId)) {
      return unsupported('target');
    }
    return {
      supported: true,
      compiled: {
        kind: 'create',
        createTarget: create.targetDefinitionId,
        createPosition: runtimePosition(create.position, parent.target),
        objectInstances: create.objectInstances,
      },
    };
  }

  if (key === '7:80' || key === '7:81' || key === '7:82') {
    const target = targetCounter(action, ir);
    if (target === undefined) return unsupported('target');
    const value = compileValue(findParameter(action, 22), ir);
    if (value === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: key === '7:80' ? 'setCounter' : key === '7:81' ? 'addCounter' : 'subCounter',
        target: target.key,
        ...(value.value === undefined ? {} : { value: value.value }),
        ...(value.expression === undefined ? {} : { expression: value.expression }),
      },
    };
  }

  if (
    key === '2:31' ||
    key === '2:32' ||
    key === '2:33' ||
    key === '2:34' ||
    key === '37:31' ||
    key === '37:32' ||
    key === '37:33'
  ) {
    const target = key.startsWith('2:') ? targetActive(action, ir) : targetAny(action, ir);
    if (target === undefined) return unsupported('target');
    const index = alterableIndexSupport(action, ir);
    const valueParameter = findParameter(action, 22);
    const value = compileValue(valueParameter, ir);
    if (index === undefined) return unsupported('parameters');
    if (value === undefined) {
      return unsupported(expressionFailureReason(valueParameter?.expressions));
    }
    if (index.valueIndex !== undefined && index.valueIndex < 0) return unsupported('parameters');
    const kind =
      key === '2:34'
        ? 'dispatchVar'
        : key.endsWith(':31')
          ? 'setVar'
          : key.endsWith(':32')
            ? 'addVar'
            : 'subVar';
    return {
      supported: true,
      compiled: {
        kind,
        target: target.key,
        ...(index.valueIndex === undefined ? {} : { valueIndex: index.valueIndex }),
        ...(index.indexExpression === undefined ? {} : { indexExpression: index.indexExpression }),
        ...(value.value === undefined ? {} : { value: value.value }),
        ...(value.expression === undefined ? {} : { expression: value.expression }),
      },
    };
  }

  if (
    key === '2:35' ||
    key === '2:36' ||
    key === '37:35' ||
    key === '37:36'
  ) {
    const target = key.startsWith('2:') ? targetActive(action, ir) : targetAny(action, ir);
    if (target === undefined) return unsupported('target');
    const flag = compileValue(findParameter(action, 22, 54), ir);
    if (flag === undefined) return unsupported('parameters');
    if (flag.value !== undefined && (flag.value < 0 || flag.value > 31)) {
      return unsupported('parameters');
    }
    return {
      supported: true,
      compiled: {
        kind: key.endsWith(':35') ? 'setFlag' : 'clrFlag',
        target: target.key,
        ...(flag.value === undefined ? {} : { flagIndex: Math.trunc(flag.value) }),
        ...(flag.expression === undefined ? {} : { indexExpression: flag.expression }),
      },
    };
  }

  if (key === '2:23' || key === '2:18') {
    const target =
      key === '2:18' ? targetAnimatedActive(action, ir) : targetActive(action, ir);
    if (target === undefined) return unsupported('target');
    const parameter = directionParameter(action, ir);
    if (parameter === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: key === '2:23' ? 'setDirection' : 'forceDirection',
        target: target.key,
        ...(parameter.direction === undefined ? {} : { direction: parameter.direction }),
        ...(parameter.directionExpression === undefined
          ? {}
          : { directionExpression: parameter.directionExpression }),
        ...(parameter.directions === undefined ? {} : { directions: parameter.directions }),
      },
    };
  }

  if (key === '2:17') {
    const target = targetAnimatedActive(action, ir);
    if (target === undefined) return unsupported('target');
    const animation = animationSupport(action, ir);
    if (animation === undefined) return unsupported('parameters');
    if (animation.animationIndex !== undefined) {
      const definitions = definitionsOf(target, ir);
      if (definitions === undefined) return unsupported('target');
      for (const definition of definitions) {
        if (definition.kind !== 'active') continue;
        const entry = definition.animations?.[animation.animationIndex];
        if (
          entry === undefined ||
          !entry.directions.some((direction) => direction.frames.length > 0)
        ) {
          return unsupported('parameters');
        }
      }
    }
    return {
      supported: true,
      compiled: {
        kind: 'setAnimation',
        target: target.key,
        ...(animation.animationIndex === undefined
          ? {}
          : { animationIndex: animation.animationIndex }),
        ...(animation.expression === undefined
          ? {}
          : { animationExpression: animation.expression }),
      },
    };
  }

  if (key === '2:40') {
    const target = targetAnimatedActive(action, ir);
    if (target === undefined) return unsupported('target');
    const frame = frameSupport(action, ir);
    if (frame === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: 'setFrame',
        target: target.key,
        ...(frame.frame === undefined ? {} : { frame: frame.frame }),
        ...(frame.expression === undefined ? {} : { frameExpression: frame.expression }),
      },
    };
  }

  if (key === '2:15' || key === '2:16' || key === '2:20' || key === '2:21' || key === '2:22' || key === '2:41') {
    const target = targetAnimatedActive(action, ir);
    if (target === undefined) return unsupported('target');
    const kind =
      key === '2:15'
        ? 'stopAnimation'
        : key === '2:16'
          ? 'startAnimation'
          : key === '2:20'
            ? 'restoreAnimation'
            : key === '2:21'
              ? 'restoreDirection'
              : key === '2:22'
                ? 'restoreAnimationSpeed'
                : 'restoreFrame';
    return { supported: true, compiled: { kind, target: target.key } };
  }

  if (key === '2:19') {
    const target = targetAnimatedActive(action, ir);
    if (target === undefined) return unsupported('target');
    const value = compileValue(findParameter(action, 15, 22), ir);
    if (value === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: 'setAnimationSpeed',
        target: target.key,
        ...(value.value === undefined ? {} : { value: value.value }),
        ...(value.expression === undefined ? {} : { expression: value.expression }),
      },
    };
  }

  if (
    key === '37:80' ||
    key === '37:81' ||
    key === '37:82' ||
    key === '37:84' ||
    key === '37:86'
  ) {
    const target = targetMoveSafely2(action, ir);
    if (target === undefined) return unsupported('target');
    const kind =
      key === '37:80'
        ? 'msPrepare'
        : key === '37:81'
          ? 'msCommence'
          : key === '37:82'
            ? 'msPushOut'
            : key === '37:84'
              ? 'msKeepIn'
              : 'msRelease';
    return { supported: true, compiled: { kind, target: target.key } };
  }

  if (key === '37:83') {
    const target = targetMoveSafely2(action, ir);
    if (target === undefined) return unsupported('target');
    const reference = findParameter(action, 1)?.object;
    const other = reference === undefined ? undefined : resolveTargetFields(reference, ir);
    if (other === undefined) return unsupported('target');
    const step = compileValue(findParameter(action, 22), ir);
    if (step === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: 'msAddObject',
        target: target.key,
        target2: other.key,
        ...(step.value === undefined ? {} : { value: step.value }),
        ...(step.expression === undefined ? {} : { expression: step.expression }),
      },
    };
  }

  if (key === '2:25') {
    return unsupported('not-implemented');
  }

  if (key === '2:6') {
    const target = targetActive(action, ir);
    if (target === undefined) return unsupported('target');
    const value = compileValue(findParameter(action, 15, 22), ir);
    if (value === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: 'setSpeed',
        target: target.key,
        ...(value.value === undefined ? {} : { value: value.value }),
        ...(value.expression === undefined ? {} : { expression: value.expression }),
      },
    };
  }

  if (key === '2:43') {
    const target = targetActive(action, ir);
    if (target === undefined) return unsupported('target');
    const value = compileValue(findParameter(action, 15, 22), ir);
    if (value === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: 'setDeceleration',
        target: target.key,
        ...(value.value === undefined ? {} : { value: value.value }),
        ...(value.expression === undefined ? {} : { expression: value.expression }),
      },
    };
  }

  if (key === '3:2' || key === '3:3') {
    const target = targetText(action, ir);
    if (target === undefined) return unsupported('target');
    const value = compileValue(findParameter(action, 22), ir);
    if (value === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: key === '3:2' ? 'setX' : 'setY',
        target: target.key,
        ...(value.value === undefined ? {} : { value: value.value }),
        ...(value.expression === undefined ? {} : { expression: value.expression }),
      },
    };
  }

  if (key === '3:88') {
    const target = targetText(action, ir);
    if (target === undefined) return unsupported('target');
    const text = stringSupport(action, ir, 45);
    if (text === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: 'setText',
        target: target.key,
        ...(text.value === undefined ? {} : { stringValue: text.value }),
        ...(text.expression === undefined ? {} : { stringExpression: text.expression }),
      },
    };
  }

  if (key === '3:56') {
    const target = targetText(action, ir);
    if (target === undefined) return unsupported('target');
    const colour = findParameter(action, 24);
    if (colour?.color !== undefined) {
      return {
        supported: true,
        compiled: { kind: 'setTextColor', target: target.key, color: colour.color },
      };
    }
    const value = compileValue(findParameter(action, 22), ir);
    if (value === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: 'setTextColor',
        target: target.key,
        ...(value.value === undefined ? {} : { value: value.value }),
        ...(value.expression === undefined ? {} : { expression: value.expression }),
      },
    };
  }

  if (key === '2:88') {
    const target = targetActive(action, ir);
    if (target === undefined) return unsupported('target');
    const angleParameters = action.parameters.filter((parameter) => parameter.code === 22);
    const angle = compileValue(angleParameters[0], ir);
    if (angle === undefined) return unsupported('parameters');
    const antiAlias = compileValue(angleParameters[1], ir);
    return {
      supported: true,
      compiled: {
        kind: 'setAngle',
        target: target.key,
        ...(angle.value === undefined ? {} : { value: angle.value }),
        ...(angle.expression === undefined ? {} : { expression: angle.expression }),
        ...(antiAlias?.value === undefined ? {} : { antialias: antiAlias.value !== 0 }),
      },
    };
  }

  if (key === '2:37') {
    const target = targetActive(action, ir);
    if (target === undefined) return unsupported('target');
    const flag = compileValue(findParameter(action, 22, 54), ir);
    if (flag === undefined) return unsupported('parameters');
    if (flag.value !== undefined && (flag.value < 0 || flag.value > 31)) {
      return unsupported('parameters');
    }
    return {
      supported: true,
      compiled: {
        kind: 'toggleFlag',
        target: target.key,
        ...(flag.value === undefined ? {} : { flagIndex: Math.trunc(flag.value) }),
        ...(flag.expression === undefined ? {} : { indexExpression: flag.expression }),
      },
    };
  }

  if (key === '-1:22') {
    const strings = action.parameters.filter((parameter) => parameter.code === 45);
    if (strings.length < 2) return unsupported('parameters');
    const program = compileStringExpression(strings[0]?.expressions, ir);
    const args = compileStringExpression(strings[1]?.expressions, ir);
    if (program === undefined || args === undefined) return unsupported('parameters');
    const mode = findParameter(action, 60);
    return {
      supported: true,
      compiled: {
        kind: 'executeProgram',
        ...(program.kind === 'constant'
          ? { stringValue: program.value }
          : { stringExpression: program.expression }),
        ...(args.kind === 'constant'
          ? { argumentValue: args.value }
          : { argumentExpression: args.expression }),
        ...(mode?.short === undefined ? {} : { windowMode: mode.short }),
      },
    };
  }

  if (key === '33:101') {
    const target = targetBigBox(action, ir);
    if (target === undefined) return unsupported('target');
    const process = stringSupport(action, ir, 45);
    if (process === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: 'killProcess',
        ...(process.value === undefined ? {} : { stringValue: process.value }),
        ...(process.expression === undefined ? {} : { stringExpression: process.expression }),
      },
    };
  }

  if (key === '32:80' || key === '32:81' || key === '32:85' || key === '32:86') {
    const target = targetIni(action, ir);
    if (target === undefined) return unsupported('target');
    const text = stringSupport(action, ir, 45);
    if (text === undefined) return unsupported('parameters');
    const kind =
      key === '32:80'
        ? 'iniSetGroup'
        : key === '32:81'
          ? 'iniSetItem'
          : key === '32:85'
            ? 'iniSetString'
            : 'iniLoadFile';
    return {
      supported: true,
      compiled: {
        kind,
        target: target.key,
        ...(text.value === undefined ? {} : { stringValue: text.value }),
        ...(text.expression === undefined ? {} : { stringExpression: text.expression }),
      },
    };
  }

  if (key === '32:24') {
    const target = targetAny(action, ir);
    if (target === undefined) return unsupported('target');
    return { supported: true, compiled: { kind: 'destroy', target: target.key } };
  }

  if (key === '2:2' || key === '2:3') {
    const target = targetActive(action, ir);
    if (target === undefined) return unsupported('target');
    const value = compileValue(findParameter(action, 22), ir);
    if (value === undefined) return unsupported('parameters');
    return {
      supported: true,
      compiled: {
        kind: key === '2:2' ? 'setX' : 'setY',
        target: target.key,
        ...(value.value === undefined ? {} : { value: value.value }),
        ...(value.expression === undefined ? {} : { expression: value.expression }),
      },
    };
  }

  if (key === '2:1') {
    const target = targetActive(action, ir);
    if (target === undefined) return unsupported('target');
    const parameter = findParameter(action, 16);
    if (parameter?.position === undefined) return unsupported('parameters');
    const parent = positionParentTarget(parameter.position, ir);
    if (!parent.supported) return unsupported('target');
    if (parameter.position.objectInfoParent === 0xffff) {
      return {
        supported: true,
        compiled: {
          kind: 'setPosition',
          target: target.key,
          x: parameter.position.x,
          y: parameter.position.y,
        },
      };
    }
    return {
      supported: true,
      compiled: { kind: 'setPosition', target: target.key, position: runtimePosition(parameter.position, parent.target) },
    };
  }

  if (key === '2:14') {
    const target = targetActive(action, ir);
    if (target === undefined) return unsupported('target');
    const position = findParameter(action, 16)?.position;
    if (position === undefined) return unsupported('parameters');
    const parent = positionParentTarget(position, ir);
    if (!parent.supported) return unsupported('target');
    return { supported: true, compiled: { kind: 'lookAt', target: target.key, position: runtimePosition(position, parent.target) } };
  }

  if (key === '2:59' || key === '2:60') {
    const target = targetAny(action, ir);
    const reference = findParameter(action, 1)?.object;
    const other = reference === undefined ? undefined : resolveTargetFields(reference, ir);
    if (target === undefined) return unsupported('target');
    if (other === undefined) return unsupported('target');
    return {
      supported: true,
      compiled: {
        kind: key === '2:59' ? 'moveBefore' : 'moveAfter',
        target: target.key,
        target2: other.key,
      },
    };
  }

  if (
    key === '2:24' ||
    key === '2:26' ||
    key === '2:27' ||
    key === '2:57' ||
    key === '2:58'
  ) {
    const target = targetAny(action, ir);
    if (target === undefined) return unsupported('target');
    const kind =
      key === '2:24'
        ? 'destroy'
        : key === '2:26'
          ? 'hide'
          : key === '2:27'
            ? 'show'
            : key === '2:57'
              ? 'moveToFront'
              : 'moveToBack';
    return { supported: true, compiled: { kind, target: target.key } };
  }

  return { supported: false, reason: 'not-implemented' };
}

function isSkipAction(action: EventItemIR): boolean {
  return action.objectType === -1 && action.id === 0;
}

export function analyzeLine(event: EventIR, ir: ProjectIR, frame?: FrameIR): EventLineAnalysis {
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
    conditionSupport(condition, ir, structural, frame),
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

function buildLineStats(lines: readonly EventLineAnalysis[]): EventLineStats {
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
  };
}

function buildFrameAnalysis(
  frame: FrameIR,
  lines: readonly EventLineAnalysis[],
): FrameEventAnalysis {
  return {
    frameId: frame.id,
    frameIndex: frame.index,
    frameName: frame.name,
    lines,
    stats: buildLineStats(lines),
    unsupported: summarizeUnsupported(lines),
  };
}

/**
 * The registry builds one IR and hands the same immutable object to the
 * converter, the scene builder and the report writer. Their repeated
 * `analyzeProjectEvents(ir)` calls are the same computation; keep it per
 * object, not per call. Callers that make a modified IR create a new object.
 */
const EVENT_ANALYSIS_CACHE = new WeakMap<ProjectIR, EventAnalysis>();

export function analyzeProjectEvents(ir: ProjectIR): EventAnalysis {
  const cached = EVENT_ANALYSIS_CACHE.get(ir);
  if (cached !== undefined) return cached;
  const frames = ir.frames.map((frame) => {
    const lines = (frame.events ?? []).map((event) => analyzeLine(event, ir, frame));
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
  const globalEventAnalysis =
    ir.globalEvents === undefined
      ? undefined
      : (() => {
          // Global events use object/qualifier target groups, not one frame's
          // event-object handles. Background-collision masks can differ by
          // frame, so treat them as incomplete when any frame is incomplete.
          const anyIncompleteMask = ir.frames.some(
            (frame) => frame.collisionMasksIncomplete === true,
          );
          const pseudoFrame: FrameIR | undefined = anyIncompleteMask
            ? {
                id: 'project:global',
                index: 0,
                name: 'Global events',
                background: [0, 0, 0],
                layers: [],
                collisionMasksIncomplete: true,
              }
            : undefined;
          const lines = ir.globalEvents.events.map((event) =>
            analyzeLine(event, ir, pseudoFrame),
          );
          return {
            lines,
            stats: buildLineStats(lines),
            unsupported: summarizeUnsupported(lines),
          };
        })();
  const behaviourAnalysis =
    ir.behaviours === undefined
      ? undefined
      : (() => {
          const frameById = new Map(ir.frames.map((frame) => [frame.id, frame]));
          return ir.behaviours.map((behaviour): BehaviourEventAnalysis => {
            const frame =
              (behaviour.frameId === undefined ? undefined : frameById.get(behaviour.frameId)) ??
              ir.frames.find((candidate) =>
                behaviour.ownerDefinitionId.startsWith(`${candidate.id}/`),
              );
            const lines = (behaviour.events ?? []).map((event) =>
              analyzeLine(event, ir, frame),
            );
            return {
              behaviourId: behaviour.id,
              ownerDefinitionId: behaviour.ownerDefinitionId,
              ...(frame === undefined ? {} : { frameId: frame.id }),
              lines,
              stats: buildLineStats(lines),
              unsupported: summarizeUnsupported(lines),
            };
          });
        })();
  const analysis: EventAnalysis = {
    frames,
    totals,
    ...(globalEventAnalysis === undefined ? {} : { global: globalEventAnalysis }),
    ...(behaviourAnalysis === undefined ? {} : { behaviours: behaviourAnalysis }),
  };
  EVENT_ANALYSIS_CACHE.set(ir, analysis);
  return analysis;
}
