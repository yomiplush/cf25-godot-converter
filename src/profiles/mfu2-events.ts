/**
 * Event block reader for MFU2 frames.
 *
 * The frame's event area (between the placement list and the end of the frame)
 * is a sequence of 4-byte ASCII tags followed by a UInt32 payload size. The
 * `Evts` block holds CEvent records; every record carries a negated Int16 size
 * and explicit condition/action counts, and every condition/action carries its
 * own size, so the structure can be walked without understanding parameters.
 *
 * Layout sources: mfa.ilikefemboys.com (EventPrograms) and CTFAK's Events.cs.
 * The payload still ends up preserved as raw bytes: this reader only extracts
 * the identifiers needed for a summary and for a future execution layer.
 */

import { DiagnosticError } from '../core/diagnostics.ts';
import { limitValue } from '../core/limits.ts';

export interface EventConditionRecord {
  readonly objectType: number;
  readonly id: number;
  readonly flags: number;
  readonly parameterCount: number;
  /** Decoded parameter records; omitted when the record carries no payload. */
  readonly parameters?: readonly EventParameterRecord[];
  /** True when a malformed parameter stopped decoding; nothing past it is guessed. */
  readonly parametersTruncated?: boolean;
}

export interface EventActionRecord {
  readonly objectType: number;
  readonly id: number;
  readonly flags: number;
  readonly parameterCount: number;
  /** Decoded parameter records; omitted when the record carries no payload. */
  readonly parameters?: readonly EventParameterRecord[];
  /** True when a malformed parameter stopped decoding; nothing past it is guessed. */
  readonly parametersTruncated?: boolean;
}

export interface EventExpressionRecord {
  readonly objectType: number;
  readonly id: number;
  /** Record size, including itself and the identifiers. */
  readonly dataSize: number;
  readonly objectInfo?: number;
  readonly objectInfoList?: number;
  /**
   * Literal value for built-in expressions whose payload is unambiguous.
   * Currently only the system LONG expression (objectType -1, id 0).
   */
  readonly value?: number | string;
}

export interface EventParameterRecord {
  /**
   * Parameter type code from the UInt16 that follows the parameter size.
   * The parameter envelope is not itself a CExpression; expression-bearing
   * codes contain a comparison and a list of CExpression tokens.
   */
  readonly code: number;
  /** Comparison operator, present when the code carries an expression list. */
  readonly comparison?: number;
  /** CExpression tokens, in file order, without the terminating (0, 0). */
  readonly expressions?: readonly EventExpressionRecord[];
}

export interface EventRecord {
  readonly size: number;
  readonly flags: number;
  readonly conditions: readonly EventConditionRecord[];
  readonly actions: readonly EventActionRecord[];
}

export interface EventBlockResult {
  readonly events: readonly EventRecord[];
  /** True when a structural problem stopped the walk; nothing is guessed past it. */
  readonly truncated: boolean;
  /** Tag names seen, in order, for diagnostics. */
  readonly tags: readonly string[];
}

function ascii(bytes: Uint8Array, offset: number, length: number): string | null {
  let text = '';
  for (let index = 0; index < length; index += 1) {
    const byte = bytes[offset + index];
    if (byte === undefined || byte < 0x20 || byte > 0x7e) return null;
    text += String.fromCharCode(byte);
  }
  return text;
}

/**
 * Parameter codes whose payload is a comparison followed by CExpression
 * records. The list follows CTFAK's event parameter table. Codes outside it
 * are kept as opaque `{ code }` records and skipped by their declared size.
 */
const EXPRESSION_PARAMETER_CODES: ReadonlySet<number> = new Set([
  15, 22, 23, 27, 28, 45, 46, 52, 53, 54, 59, 62,
]);

interface ParameterWalk {
  readonly parameters: readonly EventParameterRecord[];
  readonly truncated: boolean;
}

/**
 * Walks the parameter area inside one condition/action record. Each parameter
 * starts with a UInt16 size (including itself) and a UInt16 type code.
 * Expression parameters then hold an Int16 comparison and a flat list of
 * CExpression tokens terminated by objectType 0, id 0. Any structural
 * surprise stops the walk instead of extending past the declared sizes.
 */
function readParameters(
  view: DataView,
  start: number,
  end: number,
  count: number,
): ParameterWalk {
  const parameters: EventParameterRecord[] = [];
  let cursor = start;
  let truncated = false;

  for (let index = 0; index < count; index += 1) {
    if (cursor + 4 > end) {
      truncated = true;
      break;
    }
    const size = view.getUint16(cursor, true);
    const code = view.getUint16(cursor + 2, true);
    if (size < 4 || cursor + size > end) {
      truncated = true;
      break;
    }
    const parameterEnd = cursor + size;
    if (!EXPRESSION_PARAMETER_CODES.has(code)) {
      parameters.push({ code });
      cursor = parameterEnd;
      continue;
    }
    if (size < 6) {
      parameters.push({ code });
      truncated = true;
      break;
    }

    const comparison = view.getInt16(cursor + 4, true);
    const expressions: EventExpressionRecord[] = [];
    let expressionCursor = cursor + 6;
    let terminated = false;
    while (expressionCursor + 4 <= parameterEnd) {
      const objectType = view.getInt16(expressionCursor, true);
      const id = view.getInt16(expressionCursor + 2, true);
      if (objectType === 0 && id === 0) {
        expressionCursor += 4;
        terminated = true;
        break;
      }
      if (expressionCursor + 6 > parameterEnd) break;
      const dataSize = view.getUint16(expressionCursor + 4, true);
      if (dataSize < 6 || expressionCursor + dataSize > parameterEnd) break;
      const hasObjectInfo = objectType > 0 || objectType === -7;
      if (hasObjectInfo && dataSize < 10) break;

      let expression: EventExpressionRecord = { objectType, id, dataSize };
      if (hasObjectInfo) {
        expression = {
          ...expression,
          objectInfo: view.getUint16(expressionCursor + 6, true),
          objectInfoList: view.getUint16(expressionCursor + 8, true),
        };
      }
      if (objectType === -1 && id === 0) {
        if (dataSize < 10) break;
        expression = { ...expression, value: view.getInt32(expressionCursor + 6, true) };
      }
      expressions.push(expression);
      expressionCursor += dataSize;
    }
    parameters.push({ code, comparison, expressions });
    if (!terminated || expressionCursor !== parameterEnd) {
      truncated = true;
      break;
    }
    cursor = parameterEnd;
  }

  return { parameters, truncated };
}

/**
 * Condition/action records in existing files sometimes declare parameters but
 * end immediately after the header. Treat that as "no payload" rather than
 * malformed so older samples keep their previous shape.
 */
function parameterFields(
  view: DataView,
  start: number,
  end: number,
  count: number,
): Pick<EventConditionRecord, 'parameters' | 'parametersTruncated'> {
  if (start >= end) return {};
  const walk = readParameters(view, start, end, count);
  return {
    ...(walk.parameters.length > 0 ? { parameters: walk.parameters } : {}),
    parametersTruncated: walk.truncated,
  };
}

export function readEventBlock(bytes: Uint8Array, offset: number, length: number): EventBlockResult {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = offset + length;
  const events: EventRecord[] = [];
  const tags: string[] = [];
  let truncated = false;

  // First four bytes of the event area are a version marker, not a tag.
  let cursor = offset + 4;
  let guard = 0;
  while (cursor + 8 <= end) {
    guard += 1;
    if (guard > 256) {
      truncated = true;
      break;
    }
    const tag = ascii(bytes, cursor, 4);
    if (tag === null) {
      truncated = true;
      break;
    }
    tags.push(tag);
    const size = view.getUint32(cursor + 4, true);
    if (size > end - (cursor + 8)) {
      // Editor-only tags sometimes carry sizes this reader does not understand;
      // that is not a reason to distrust events that were already read.
      break;
    }
    if (tag === 'Evts') {
      const parsed = readEvents(bytes, view, cursor + 8, size);
      events.push(...parsed);
    } else if (tag === '!DNE') {
      break;
    }
    cursor += 8 + size;
  }

  return { events, truncated, tags };
}

function readEvents(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  size: number,
): EventRecord[] {
  const end = start + size;
  const events: EventRecord[] = [];
  let cursor = start;
  let count = 0;

  while (cursor + 4 <= end) {
    count += 1;
    if (count > limitValue('maxCollectionCount')) {
      throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: count });
    }
    const rawSize = view.getInt16(cursor, true);
    const eventSize = Math.abs(rawSize);
    if (eventSize < 8 || cursor + eventSize > end) break;
    const conditionCount = bytes[cursor + 2] ?? 0;
    const actionCount = bytes[cursor + 3] ?? 0;
    const flags = view.getUint16(cursor + 4, true);

    let position = cursor + 14; // 2 size + 1 cond + 1 action + 2 flags + 4 unknown u16
    const conditions: EventConditionRecord[] = [];
    for (let index = 0; index < conditionCount; index += 1) {
      if (position + 16 > cursor + eventSize) break;
      const dataSize = view.getUint16(position, true);
      if (dataSize < 16 || position + dataSize > cursor + eventSize) break;
      conditions.push({
        objectType: view.getInt16(position + 2, true),
        id: view.getInt16(position + 4, true),
        flags: view.getUint16(position + 10, true),
        parameterCount: bytes[position + 12] ?? 0,
        ...parameterFields(
          view,
          position + 16,
          position + dataSize,
          bytes[position + 12] ?? 0,
        ),
      });
      position += dataSize;
    }
    const actions: EventActionRecord[] = [];
    for (let index = 0; index < actionCount; index += 1) {
      if (position + 14 > cursor + eventSize) break;
      const dataSize = view.getUint16(position, true);
      if (dataSize < 14 || position + dataSize > cursor + eventSize) break;
      actions.push({
        objectType: view.getInt16(position + 2, true),
        id: view.getInt16(position + 4, true),
        flags: view.getUint16(position + 10, true),
        parameterCount: bytes[position + 12] ?? 0,
        ...parameterFields(
          view,
          position + 14,
          position + dataSize,
          bytes[position + 12] ?? 0,
        ),
      });
      position += dataSize;
    }

    events.push({ size: eventSize, flags, conditions, actions });
    cursor += eventSize;
  }

  return events;
}
