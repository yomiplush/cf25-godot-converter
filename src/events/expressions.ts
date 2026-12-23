/**
 * Compiles Fusion expression token lists into a small stack program.
 *
 * The runtime JSON can carry these programs for expressions that cannot be
 * folded to a constant (object coordinates, alterable values, globals, fast
 * loop indices, ...). A program is a postfix list; numbers and strings are
 * values and objects are small tagged operations. Anything this compiler does
 * not understand returns undefined, which makes the condition or action that
 * owns the expression unsupported rather than silently evaluated as zero.
 */

import type { DefinitionIR, EventExpressionIR, ProjectIR } from '../ir/types.ts';
import { qualifierTargetKey } from './targets.ts';

export type RuntimeExpressionInstruction =
  | number
  | { readonly op: 'string'; readonly value: string }
  | { readonly op: 'binary'; readonly id: number }
  | { readonly op: 'call'; readonly id: number; readonly argc: number }
  | {
      readonly op: 'object';
      readonly objectType: number;
      readonly id: number;
      readonly target: string;
      readonly index?: number;
    }
  | { readonly op: 'global'; readonly index: number }
  | { readonly op: 'globalString'; readonly index: number }
  | { readonly op: 'system'; readonly id: number }
  /** Window Control (extension type 34) numeric expression. */
  | { readonly op: 'window'; readonly id: number }
  /** Clickteam Movement Controller (extension type 38) expression call. */
  | { readonly op: 'extensionCall'; readonly objectType: number; readonly id: number; readonly argc: number };

export interface RuntimeExpression {
  readonly program: readonly RuntimeExpressionInstruction[];
}

export type CompiledExpression =
  | { readonly kind: 'constant'; readonly value: number }
  | { readonly kind: 'expression'; readonly expression: RuntimeExpression };

export type CompiledStringExpression =
  | { readonly kind: 'constant'; readonly value: string }
  | { readonly kind: 'expression'; readonly expression: RuntimeExpression };

type ValueType = 'number' | 'string';

interface FunctionSpec {
  readonly argc: number;
  readonly args: readonly ValueType[];
  readonly result: ValueType;
}

const BINARY_PRECEDENCE: ReadonlyMap<number, number> = new Map([
  [2, 1],
  [4, 2],
  [6, 3],
  [8, 4],
  [10, 5],
  [12, 6],
  [14, 7],
  [16, 8],
  [18, 9],
]);

const FUNCTIONS: ReadonlyMap<number, FunctionSpec> = new Map([
  [1, { argc: 1, args: ['number'], result: 'number' }], // RANDOM
  [2, { argc: 1, args: ['number'], result: 'number' }], // VARGLO(index)
  [4, { argc: 1, args: ['number'], result: 'string' }], // STR$(number)
  [38, { argc: 0, args: [], result: 'string' }], // GETCOMMANDLINE$ (empty in exported runtimes)
  [39, { argc: 1, args: ['string'], result: 'string' }], // GETCOMMANDITEM$(item) (empty)
  [28, { argc: 1, args: ['number'], result: 'number' }], // INT
  [29, { argc: 1, args: ['number'], result: 'number' }], // ABS
  [30, { argc: 1, args: ['number'], result: 'number' }], // CEIL
  [31, { argc: 1, args: ['number'], result: 'number' }], // FLOOR
  [35, { argc: 1, args: ['number'], result: 'number' }], // NOT
  [40, { argc: 2, args: ['number', 'number'], result: 'number' }], // MIN
  [41, { argc: 2, args: ['number', 'number'], result: 'number' }], // MAX
  [46, { argc: 1, args: ['string'], result: 'number' }], // LOOPINDEX(name)
  [48, { argc: 1, args: ['number'], result: 'number' }], // ROUND
  [49, { argc: 1, args: ['number'], result: 'string' }], // STRINGGLO(index)
  [59, { argc: 2, args: ['number', 'number'], result: 'number' }], // ATAN2
  [65, { argc: 2, args: ['number', 'number'], result: 'number' }], // RANDOMRANGE
  [69, { argc: 1, args: ['number'], result: 'number' }], // SIGN
]);

const OBJECT_EXPRESSION_TYPES: ReadonlyMap<string, ValueType> = new Map([
  ['1', 'number'], // Y
  ['2', 'number'], // is sprite
  ['3', 'number'], // speed
  ['4', 'number'], // acceleration
  ['5', 'number'], // deceleration
  ['6', 'number'], // direction
  ['7', 'number'], // X left
  ['8', 'number'], // X right
  ['9', 'number'], // Y top
  ['10', 'number'], // Y bottom
  ['11', 'number'], // X
  ['12', 'number'], // fixed value
  ['13', 'number'], // flag (index)
  ['14', 'number'], // number of animations
  ['15', 'number'], // number of objects
  ['16', 'number'], // alterable value (index)
  ['25', 'number'], // action point X
  ['26', 'number'], // action point Y
  ['40', 'number'], // width
  ['41', 'number'], // height
]);

const COUNTER_EXPRESSIONS = new Set([80, 81, 82]);

/** Move Safely 2 (extension id 37) object expressions with known semantics. */
const MOVE_SAFELY2_EXPRESSIONS: ReadonlyMap<number, ValueType> = new Map([
  [80, 'number'], // GetX
  [81, 'number'], // GetY
  [82, 'number'], // GetFixed
  [83, 'number'], // Numberofobjects
  [84, 'number'], // Getloopindex
  [85, 'number'], // GetDistance
]);

function isMoveSafely2Definition(definition: DefinitionIR): boolean {
  if (definition.kind === 'text') return false;
  const file = definition.extensionFile?.toLowerCase() ?? '';
  const name = definition.extensionName?.toLowerCase() ?? '';
  return file === 'movesafely2.mfx' || name.includes('move safely 2');
}

function isWindowControlDefinition(definition: DefinitionIR): boolean {
  if (definition.kind === 'text') return false;
  const file = definition.extensionFile?.toLowerCase() ?? '';
  return file === 'kcwctrl.mfx' || file === 'kcwctrl';
}

function isActiveLikeDefinition(definition: DefinitionIR): boolean {
  return (
    definition.kind === 'active' ||
    (definition.kind === 'empty' && definition.sourceType === 'active')
  );
}

function isIniDefinition(definition: DefinitionIR): boolean {
  if (definition.kind === 'text') return false;
  const file = definition.extensionFile?.toLowerCase() ?? '';
  const name = definition.extensionName?.toLowerCase() ?? '';
  return file === 'kcini.mfx' || file === 'kcini' || name === 'ini';
}

function isClickteamMovementControllerDefinition(definition: DefinitionIR): boolean {
  if (definition.kind === 'text') return false;
  const file = definition.extensionFile?.toLowerCase() ?? '';
  return file === 'clickteam-movement-controller.mfx' || file === 'clickteam-movement-controller';
}

/**
 * Window Control expression ids (already with the extension's 80 base
 * removed) that return a number. The official HTML5 runtime defines 0..14;
 * 9 (WindowTitle) is a string and is handled separately.
 */
const WINDOW_CONTROL_NUMBER_EXPRESSIONS: ReadonlySet<number> = new Set([
  0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14,
]);

/** True when an expression can carry the final value expected by the caller. */
export function expressionResultType(
  expressions: readonly EventExpressionIR[] | undefined,
  project: ProjectIR | undefined,
): ValueType | undefined {
  if (expressions === undefined) return undefined;
  return compileTokens(expressions, project)?.type;
}

interface CompiledTokens {
  readonly program: RuntimeExpressionInstruction[];
  readonly type: ValueType;
}

function compileTokens(
  tokens: readonly EventExpressionIR[],
  project: ProjectIR | undefined,
): CompiledTokens | undefined {
  let cursor = 0;
  const program: RuntimeExpressionInstruction[] = [];

  const tokenAt = (): EventExpressionIR | undefined => tokens[cursor];

  function literalNumber(token: EventExpressionIR): number | undefined {
    if (token.objectType !== -1) return undefined;
    if (token.id === 0 || token.id === 23) {
      return typeof token.value === 'number' && Number.isFinite(token.value)
        ? token.value
        : undefined;
    }
    if (token.id === 60) return 0;
    return undefined;
  }

  function parsePrimary(): ValueType | undefined {
    const token = tokenAt();
    if (token === undefined) return undefined;
    const literal = literalNumber(token);
    if (literal !== undefined) {
      cursor += 1;
      program.push(literal);
      return 'number';
    }
    if (token.objectType === -1 && token.id === 61) {
      cursor += 1;
      program.push({ op: 'string', value: '' });
      return 'string';
    }
    if (token.objectType === -1 && token.id === 3) {
      if (typeof token.value !== 'string') return undefined;
      cursor += 1;
      program.push({ op: 'string', value: token.value });
      return 'string';
    }
    if (token.objectType === -1 && (token.id === 24 || token.id === 50)) {
      if (token.index === undefined || project?.globals === undefined) return undefined;
      const list = token.id === 24 ? project.globals.values : project.globals.strings;
      const entry = list[token.index];
      if (entry === undefined) return undefined;
      if (token.id === 24) {
        if (entry.kind === 'string') return undefined;
        cursor += 1;
        program.push({ op: 'global', index: token.index });
        return 'number';
      }
      if (entry.kind !== 'string') return undefined;
      cursor += 1;
      program.push({ op: 'globalString', index: token.index });
      return 'string';
    }
    if (token.objectType === -1 && token.id === -1) {
      cursor += 1;
      const inner = parseBinary(0);
      if (inner === undefined) return undefined;
      const close = tokenAt();
      if (close === undefined || close.objectType !== -1 || close.id !== -2) return undefined;
      cursor += 1;
      return inner;
    }
    if (token.objectType === -1 && (token.id === -2 || token.id === -3)) {
      return undefined;
    }
    if (token.objectType === 0) return undefined;

    if (token.objectType === -3 && (token.id === 11 || token.id === 12)) {
      cursor += 1;
      program.push({ op: 'system', id: token.id });
      return 'number';
    }
    if (token.objectType > 0) {
      const targetKey =
        token.targetDefinitionId !== undefined
          ? token.targetDefinitionId
          : token.targetQualifierId !== undefined
            ? qualifierTargetKey(token.targetQualifierId)
            : undefined;
      if (targetKey === undefined) return undefined;
      const targetIds =
        token.targetDefinitionIds ?? (token.targetDefinitionId === undefined ? [] : [token.targetDefinitionId]);
      if (targetIds.length === 0) return undefined;
      const definitions: DefinitionIR[] = [];
      for (const target of targetIds) {
        const definition = project?.definitions.find((entry) => entry.id === target);
        if (project !== undefined && definition === undefined) return undefined;
        if (definition !== undefined) definitions.push(definition);
      }
      if (project !== undefined && definitions.length !== targetIds.length) return undefined;
      if (token.objectType === 34 && token.id >= 80 && token.id <= 94) {
        const extensionExpression = token.id - 80;
        if (!definitions.every(isWindowControlDefinition)) return undefined;
        if (extensionExpression === 9) {
          cursor += 1;
          program.push({ op: 'window', id: 9 });
          return 'string';
        }
        if (!WINDOW_CONTROL_NUMBER_EXPRESSIONS.has(extensionExpression)) return undefined;
        cursor += 1;
        program.push({ op: 'window', id: extensionExpression });
        return 'number';
      }
      if (token.objectType === 32 && token.id === 80) {
        if (!definitions.every(isIniDefinition)) return undefined;
        cursor += 1;
        program.push({
          op: 'object',
          objectType: token.objectType,
          id: token.id,
          target: targetKey,
        });
        return 'number';
      }
      if (token.objectType === 2 && token.id === 19) {
        if (!definitions.every(isActiveLikeDefinition)) return undefined;
        if (token.index === undefined) return undefined;
        cursor += 1;
        program.push({
          op: 'object',
          objectType: token.objectType,
          id: token.id,
          target: targetKey,
          index: token.index,
        });
        return 'string';
      }
      if (token.objectType === 2 && token.id === 83) {
        if (!definitions.every(isActiveLikeDefinition)) return undefined;
        cursor += 1;
        program.push({
          op: 'object',
          objectType: token.objectType,
          id: token.id,
          target: targetKey,
        });
        return 'number';
      }
      if (token.objectType === 3 && (token.id === 40 || token.id === 41)) {
        if (!definitions.every((definition) => definition.kind === 'text')) return undefined;
        cursor += 1;
        program.push({
          op: 'object',
          objectType: token.objectType,
          id: token.id,
          target: targetKey,
        });
        return 'number';
      }
      if (token.objectType === 38 && token.id === 135) {
        if (!definitions.every(isClickteamMovementControllerDefinition)) return undefined;
        cursor += 1;
        for (let argument = 0; argument < 2; argument += 1) {
          if (argument > 0) {
            const separator = tokenAt();
            if (
              separator === undefined ||
              separator.objectType !== -1 ||
              separator.id !== -3
            ) {
              return undefined;
            }
            cursor += 1;
          }
          const type = parseBinary(0);
          if (type !== 'number') return undefined;
        }
        const closing = tokenAt();
        if (closing !== undefined && closing.objectType === -1 && closing.id === -2) {
          cursor += 1;
        }
        // 135 - 80 = 55 is "Distance between two objects" in the extension's
        // expression table. The two arguments are object fixed values.
        program.push({ op: 'extensionCall', objectType: 38, id: 55, argc: 2 });
        return 'number';
      }
      const counter = token.objectType === 7 && COUNTER_EXPRESSIONS.has(token.id);
      if (counter) {
        if (
          !definitions.every(
            (definition) => definition.kind === 'text' && definition.sourceType === 'counter',
          )
        ) {
          return undefined;
        }
      } else if (token.objectType === 37 && MOVE_SAFELY2_EXPRESSIONS.has(token.id)) {
        if (!definitions.every(isMoveSafely2Definition)) return undefined;
      } else {
        // Generic object expressions (coordinates, alterable values, ...)
        // are understood for the object kinds whose runtime data this
        // converter models: Actives, Counters and extension placeholders.
        if (token.objectType !== 2 && token.objectType !== 7 && token.objectType !== 37) {
          return undefined;
        }
        if (!OBJECT_EXPRESSION_TYPES.has(String(token.id))) return undefined;
        if (token.objectType === 37 && token.id > 41) return undefined;
      }
      if ((token.id === 13 || token.id === 16) && token.index === undefined) {
        return undefined;
      }
      cursor += 1;
      program.push({
        op: 'object',
        objectType: token.objectType,
        id: token.id,
        target: targetKey,
        ...(token.index === undefined ? {} : { index: token.index }),
      });
      if (counter) return 'number';
      return (
        MOVE_SAFELY2_EXPRESSIONS.get(token.id) ??
        OBJECT_EXPRESSION_TYPES.get(String(token.id)) ??
        'number'
      );
    }
    return undefined;
  }

  function parseUnary(): ValueType | undefined {
    const token = tokenAt();
    if (token === undefined) return undefined;
    // Fusion encodes unary minus/plus with the same token ids as subtraction
    // and addition. Only at the start of a unary expression are they unambiguous.
    if (token.objectType === 0 && (token.id === 4 || token.id === 2)) {
      const kind = token.id;
      cursor += 1;
      const programStart = program.length;
      const operand = parseUnary();
      if (operand !== 'number') return undefined;
      if (kind === 4) {
        program.splice(programStart, 0, 0);
        program.push({ op: 'binary', id: 4 });
      }
      return 'number';
    }
    if (token.objectType === -1 && FUNCTIONS.has(token.id)) {
      const spec = FUNCTIONS.get(token.id);
      if (spec === undefined) return undefined;
      cursor += 1;
      const argTypes: ValueType[] = [];
      for (let index = 0; index < spec.argc; index += 1) {
        if (index > 0) {
          const separator = tokenAt();
          if (
            separator === undefined ||
            separator.objectType !== -1 ||
            separator.id !== -3
          ) {
            return undefined;
          }
          cursor += 1;
        }
        const argument = parseBinary(0);
        if (argument === undefined) return undefined;
        argTypes.push(argument);
      }
      const closing = tokenAt();
      if (closing !== undefined && closing.objectType === -1 && closing.id === -2) {
        cursor += 1;
      }
      for (const [index, expected] of spec.args.entries()) {
        if (argTypes[index] !== expected) return undefined;
      }
      // VARGLO/STRINGGLO need the project globals list to resolve the index.
      if ((token.id === 2 || token.id === 49) && project?.globals === undefined) return undefined;
      program.push({ op: 'call', id: token.id, argc: spec.argc });
      return spec.result;
    }
    return parsePrimary();
  }

  function parseBinary(minPrecedence: number): ValueType | undefined {
    let left = parseUnary();
    if (left === undefined) return undefined;
    for (;;) {
      const token = tokenAt();
      if (token === undefined) break;
      if (token.objectType !== 0) break;
      const precedence = BINARY_PRECEDENCE.get(token.id);
      if (precedence === undefined || precedence < minPrecedence) break;
      cursor += 1;
      const right = parseBinary(precedence + 1);
      if (right === undefined) return undefined;
      if (left === 'string' || right === 'string') {
        // Fusion uses '+' for string concatenation as well as addition.
        if (token.id !== 2 || left !== 'string' || right !== 'string') return undefined;
        program.push({ op: 'binary', id: token.id });
        left = 'string';
        continue;
      }
      program.push({ op: 'binary', id: token.id });
      left = 'number';
    }
    return left;
  }

  const type = parseBinary(0);
  if (type === undefined || cursor !== tokens.length) return undefined;
  return { program, type };
}

function pureCall(id: number, args: readonly number[]): number | undefined {
  switch (id) {
    case 28:
      return Math.trunc(args[0] ?? 0);
    case 29:
      return Math.abs(args[0] ?? 0);
    case 30:
      return Math.ceil(args[0] ?? 0);
    case 31:
      return Math.floor(args[0] ?? 0);
    case 35: {
      const value = args[0] ?? 0;
      return value === 0 ? 1 : 0;
    }
    case 40:
      return Math.min(args[0] ?? 0, args[1] ?? 0);
    case 41:
      return Math.max(args[0] ?? 0, args[1] ?? 0);
    case 48:
      return Math.round(args[0] ?? 0);
    case 59: {
      const y = args[0] ?? 0;
      const x = args[1] ?? 0;
      const angle = (Math.atan2(y, x) * 180) / Math.PI;
      return angle < 0 ? angle + 360 : angle;
    }
    case 69: {
      const value = args[0] ?? 0;
      return value > 0 ? 1 : value < 0 ? -1 : 0;
    }
    default:
      return undefined;
  }
}

/** Folds a program whose values are all literals. Dynamic operations fail. */
export function evaluateConstantExpression(program: readonly RuntimeExpressionInstruction[]): number | undefined {
  const stack: (number | string)[] = [];
  const pushNumber = (value: number): void => {
    stack.push(value);
  };
  for (const instruction of program) {
    if (typeof instruction === 'number') {
      pushNumber(instruction);
      continue;
    }
    if ('op' in instruction) {
      if (instruction.op === 'string') {
        stack.push(instruction.value);
        continue;
      }
      if (instruction.op === 'binary') {
        const right = stack.pop();
        const left = stack.pop();
        if (typeof left !== 'number' || typeof right !== 'number') return undefined;
        let value: number | null | undefined;
        switch (instruction.id) {
          case 2:
            value = left + right;
            break;
          case 4:
            value = left - right;
            break;
          case 6:
            value = left * right;
            break;
          case 8:
            value = right === 0 ? null : left / right;
            break;
          case 10:
            value = right === 0 ? null : left % right;
            break;
          case 12:
            value = left ** right;
            break;
          case 14:
            value = Math.trunc(left) & Math.trunc(right);
            break;
          case 16:
            value = Math.trunc(left) | Math.trunc(right);
            break;
          case 18:
            value = Math.trunc(left) ^ Math.trunc(right);
            break;
          default:
            value = null;
            break;
        }
        if (value === null || value === undefined || !Number.isFinite(value)) return undefined;
        pushNumber(value);
        continue;
      }
      if (instruction.op === 'call') {
        if (
          instruction.id === 1 ||
          instruction.id === 2 ||
          instruction.id === 46 ||
          instruction.id === 49 ||
          instruction.id === 65
        ) {
          return undefined;
        }
        const args: number[] = [];
        for (let index = 0; index < instruction.argc; index += 1) {
          const arg = stack.pop();
          if (typeof arg !== 'number') return undefined;
          args.unshift(arg);
        }
        const value = pureCall(instruction.id, args);
        if (value === undefined) return undefined;
        pushNumber(value);
        continue;
      }
      return undefined;
    }
  }
  if (stack.length !== 1) return undefined;
  const result = stack[0];
  return typeof result === 'number' && Number.isFinite(result) ? result : undefined;
}

function freezeProgram(program: RuntimeExpressionInstruction[]): RuntimeExpression {
  return { program };
}

/** Compiles a numeric expression, or returns undefined when it is unsupported. */
export function compileNumericExpression(
  expressions: readonly EventExpressionIR[] | undefined,
  project?: ProjectIR,
): CompiledExpression | undefined {
  if (expressions === undefined) return undefined;
  const compiled = compileTokens(expressions, project);
  if (compiled === undefined || compiled.type !== 'number') return undefined;
  const constant = evaluateConstantExpression(compiled.program);
  if (constant !== undefined) return { kind: 'constant', value: constant };
  if (project === undefined) return undefined;
  return { kind: 'expression', expression: freezeProgram(compiled.program) };
}

// String expressions used by action/condition parameters (loop names, etc.).
export function compileStringExpression(
  expressions: readonly EventExpressionIR[] | undefined,
  project?: ProjectIR,
): CompiledStringExpression | undefined {
  if (expressions === undefined) return undefined;
  const compiled = compileTokens(expressions, project);
  if (compiled === undefined || compiled.type !== 'string') return undefined;
  if (compiled.program.length === 1) {
    const instruction = compiled.program[0];
    if (instruction !== undefined && typeof instruction !== 'number' && instruction.op === 'string') {
      return { kind: 'constant', value: instruction.value };
    }
  }
  // Other string programs (global strings, alterable strings, window titles,
  // command-line helpers) are evaluated by the runtime.
  return { kind: 'expression', expression: freezeProgram(compiled.program) };
}

/** Backwards-compatible constant-only evaluator used by tests and reports. */
export function evaluateNumericExpressionTokens(
  expressions: readonly EventExpressionIR[] | undefined,
): number | undefined {
  const compiled = compileNumericExpression(expressions);
  return compiled?.kind === 'constant' ? compiled.value : undefined;
}
