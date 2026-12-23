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
 * Conditions, actions, parameters and expression tokens are decoded for the
 * semantic analysis and runtime data; the raw block is still preserved by the
 * converter for diagnostics. Project-level global event programs use the same
 * records and tags in the opposite byte order (see readGlobalEventBlock).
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
  /** Object reference for conditions that target a concrete object (handle). */
  readonly objectInfo?: number;
  readonly objectInfoList?: number;
  readonly definitionType?: number;
  readonly identifier?: number;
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
  readonly objectInfo?: number;
  readonly objectInfoList?: number;
  readonly definitionType?: number;
  readonly identifier?: number;
}

export interface EventExpressionRecord {
  readonly objectType: number;
  readonly id: number;
  /** Record size, including itself and the identifiers. */
  readonly dataSize: number;
  readonly objectInfo?: number;
  readonly objectInfoList?: number;
  /** Extra 16-bit operand for object/system expressions that carry one. */
  readonly index?: number;
  /**
   * Literal value for built-in expressions whose payload is unambiguous.
   * Currently only the system LONG expression (objectType -1, id 0).
   */
  readonly value?: number | string;
}

export interface EventPositionRecord {
  readonly objectInfoParent: number;
  readonly flags: number;
  readonly x: number;
  readonly y: number;
  readonly slope: number;
  readonly angle: number;
  readonly direction: number;
  readonly typeParent: number;
  readonly objectInfoList: number;
  readonly layer: number;
}

export interface EventCreateRecord {
  readonly position: EventPositionRecord;
  readonly objectInstances: number;
  readonly objectInfo: number;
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
  /** Decoded scalar payload for parameter codes that carry one. */
  readonly short?: number;
  readonly int?: number;
  readonly key?: number;
  readonly object?: {
    readonly objectInfo: number;
    readonly objectInfoList: number;
    readonly objectType: number;
  };
  readonly group?: { readonly flags: number; readonly id: number };
  readonly groupPointer?: number;
  readonly time?: { readonly delay: number; readonly loops: number; readonly comparison?: number };
  readonly every?: { readonly delay: number; readonly counter: number };
  readonly position?: EventPositionRecord;
  readonly create?: EventCreateRecord;
  readonly string?: string;
  /** PARAM_COLOUR (code 24): the RGB triples stored in the file. */
  readonly color?: readonly [number, number, number];
  /**
   * PARAM_SAMPLE / PARAM_MUSIC (codes 6, 7, 35, 36): the bank handle, the
   * per-parameter flags, and the name stored next to them in MFA files.
   */
  readonly sample?: { readonly handle: number; readonly flags: number; readonly name?: string };
}

export interface EventRecord {
  readonly size: number;
  readonly flags: number;
  /** Editor nesting level; children of an event start at level + 1. */
  readonly level: number;
  readonly conditions: readonly EventConditionRecord[];
  readonly actions: readonly EventActionRecord[];
}

export interface EventBlockResult {
  readonly events: readonly EventRecord[];
  /** True when a structural problem stopped the walk; nothing is guessed past it. */
  readonly truncated: boolean;
  /** Tag names seen, in order, for diagnostics. */
  readonly tags: readonly string[];
  /**
   * Event-editor object table (`EvOb`). Event conditions and actions address
   * objects by the `handle` stored here; `frameHandle` points at the real frame
   * object. The numbering is not the frame's file order or object handle.
   */
  readonly eventObjects: readonly EventObjectRecord[];
}

export interface EventObjectRecord {
  readonly handle: number;
  readonly objectType: number;
  readonly itemType: number;
  readonly name: string;
  readonly typeName: string;
  /**
   * Event-object flags. In behavior-embedded event programs, bit 0 marks the
   * shortcut that stands for the behavior's owning object ("this object"): the
   * stored name can be stale (a copied behavior), so the flag is authoritative.
   * Omitted when zero, which is the common case for frame and global tables.
   */
  readonly flags?: number;
  /** Real frame object handle, for editor entries that describe one. */
  readonly frameHandle?: number;
  readonly instanceHandle?: number;
  /**
   * ObjectType 3 only: the stored qualifier/system identifier. Event-editor
   * object groups use this field as their group id.
   */
  readonly systemQualifier?: number;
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

export interface EventReadOptions {
  /** Event strings in Unicode MFU2 projects are UTF-16LE. Legacy MMF2 uses ANSI. */
  readonly unicode?: boolean;
}

/**
 * Walks the parameter area inside one condition/action record. Each parameter
 * starts with a UInt16 size (including itself) and a UInt16 type code.
 * Expression parameters then hold an Int16 comparison and a flat list of
 * CExpression tokens terminated by objectType 0, id 0. Any structural
 * surprise stops the walk instead of extending past the declared sizes.
 */
function readParameters(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  end: number,
  count: number,
  unicode: boolean,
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
      parameters.push({ code, ...decodePayload(bytes, view, code, cursor + 4, parameterEnd, unicode) });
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
      } else if (objectType === -1 && id === 3) {
        const text = readNullTerminatedString(
          bytes,
          expressionCursor + 6,
          expressionCursor + dataSize,
          unicode,
        );
        if (text !== null) expression = { ...expression, value: text };
      } else if (objectType === -1 && id === 23) {
        if (dataSize < 14) break;
        expression = { ...expression, value: view.getFloat64(expressionCursor + 6, true) };
      } else if (objectType === -1 && (id === 24 || id === 50)) {
        if (dataSize >= 12) {
          expression = { ...expression, index: view.getUint16(expressionCursor + 10, true) };
        }
      } else if (
        (objectType >= 2 || objectType === -7) &&
        (id === 13 || id === 16 || id === 19) &&
        dataSize >= 12
      ) {
        expression = { ...expression, index: view.getUint16(expressionCursor + 10, true) };
      }
      expressions.push(expression);
      expressionCursor += dataSize;
    }
    parameters.push({ code, comparison, expressions });
    if (!terminated || expressionCursor > parameterEnd) {
      truncated = true;
      break;
    }
    if (expressionCursor !== parameterEnd) {
      // Behavior-embedded event programs written by some Fusion builds store
      // zero padding inside an expression parameter after the terminating
      // (0, 0) token (18 bytes in the observed veterok/Platformer blobs).
      // The declared parameter envelope is still consistent, so skip padding
      // only when every remaining byte is zero; nonzero unknown data stays a
      // truncation instead of being guessed.
      let paddingOnly = true;
      for (let index = expressionCursor; index < parameterEnd; index += 1) {
        if ((bytes[index] ?? 0) !== 0) {
          paddingOnly = false;
          break;
        }
      }
      if (!paddingOnly) {
        truncated = true;
        break;
      }
    }
    cursor = parameterEnd;
  }

  return { parameters, truncated };
}

function decodePayload(
  bytes: Uint8Array,
  view: DataView,
  code: number,
  start: number,
  end: number,
  unicode: boolean,
): Partial<EventParameterRecord> {
  const available = end - start;
  const short = (offset: number): number => view.getInt16(start + offset, true);
  const uint16 = (offset: number): number => view.getUint16(start + offset, true);
  const int32 = (offset: number): number => view.getInt32(start + offset, true);
  const position = (): EventPositionRecord | undefined => {
    if (available < 22) return undefined;
    return {
      objectInfoParent: uint16(0),
      flags: short(2),
      x: short(4),
      y: short(6),
      slope: short(8),
      angle: short(10),
      direction: int32(12),
      typeParent: short(16),
      objectInfoList: short(18),
      layer: short(20),
    };
  };

  switch (code) {
    case 1:
      return available >= 6
        ? { object: { objectInfoList: short(0), objectInfo: uint16(2), objectType: short(4) } }
        : {};
    case 2:
      return available >= 8
        ? {
            time: {
              delay: int32(0),
              loops: int32(4),
              ...(available >= 10 ? { comparison: short(8) } : {}),
            },
          }
        : {};
    case 3:
    case 4:
    case 10:
    case 11:
    case 12:
    case 17:
    case 26:
    case 31:
    case 43:
    case 49:
    case 50:
    case 57:
    case 58:
    case 60:
    case 61:
      return available >= 2 ? { short: short(0) } : {};
    case 5:
    case 25:
    case 29:
    case 34:
    case 48:
    case 56:
    case 67:
    case 70:
      return available >= 4 ? { int: int32(0) } : {};
    case 24:
      // PARAM_COLOUR: CFile.readAColor reads three bytes (R, G, B) and
      // discards the fourth. Some builds append zero padding inside the
      // declared parameter size; ignore it.
      return available >= 3
        ? { color: [bytes[start] ?? 0, bytes[start + 1] ?? 0, bytes[start + 2] ?? 0] }
        : {};
    case 9:
    case 21: {
      const decodedPosition = position();
      if (decodedPosition === undefined || available < 26) return {};
      return {
        position: decodedPosition,
        create: {
          position: decodedPosition,
          objectInstances: uint16(22),
          objectInfo: uint16(24),
        },
      };
    }
    case 13:
      return available >= 8 ? { every: { delay: int32(0), counter: int32(4) } } : {};
    case 6:
    case 7:
    case 35:
    case 36: {
      if (available < 4) return {};
      // The MFA sample parameter stores its name with a UInt32 length that
      // lacks the usual Unicode high bit, followed by UTF-16LE code units
      // (legacy MMF2 uses ANSI). The handle and flags are what the runtime
      // needs; the name is kept for reports only.
      const rawLength = view.getUint32(start + 4, true);
      const characters = rawLength & 0x7fffffff;
      const byteLength = characters * (unicode ? 2 : 1);
      let name: string | undefined;
      if (
        characters > 0 &&
        characters <= limitValue('maxStringBytes') &&
        start + 8 + byteLength <= end
      ) {
        if (unicode) {
          let text = '';
          for (let index = 0; index < characters; index += 1) {
            text += String.fromCharCode(view.getUint16(start + 8 + index * 2, true));
          }
          name = text.replace(/\0+$/u, '');
        } else {
          name = new TextDecoder('windows-1252', { fatal: false })
            .decode(bytes.subarray(start + 8, start + 8 + byteLength))
            .replace(/\0+$/u, '');
        }
      }
      return {
        sample: {
          handle: short(0),
          flags: uint16(2),
          ...(name === undefined || name.length === 0 ? {} : { name }),
        },
      };
    }
    case 14:
    case 44:
      return available >= 2 ? { key: uint16(0) } : {};
    case 16: {
      const decodedPosition = position();
      return decodedPosition === undefined ? {} : { position: decodedPosition };
    }
    case 38:
      return available >= 4 ? { group: { flags: uint16(0), id: uint16(2) } } : {};
    case 39:
      return available >= 6 ? { groupPointer: uint16(4) } : {};
    case 40:
    case 41:
    case 63: {
      const text = readNullTerminatedString(bytes, start, end, unicode);
      return text === null ? {} : { string: text };
    }
    default:
      return {};
  }
}

function readNullTerminatedString(
  bytes: Uint8Array,
  start: number,
  end: number,
  unicode: boolean,
): string | null {
  if (unicode) {
    let text = '';
    let cursor = start;
    while (cursor + 1 < end) {
      const unit = (bytes[cursor] ?? 0) | ((bytes[cursor + 1] ?? 0) << 8);
      if (unit === 0) return text;
      text += String.fromCharCode(unit);
      cursor += 2;
    }
    return text.length > 0 ? text : null;
  }
  let text = '';
  for (let cursor = start; cursor < end; cursor += 1) {
    const byte = bytes[cursor] ?? 0;
    if (byte === 0) return text;
    text += String.fromCharCode(byte);
  }
  return text.length > 0 ? text : null;
}

/**
 * Condition/action records in existing files sometimes declare parameters but
 * end immediately after the header. Treat that as "no payload" rather than
 * malformed so older samples keep their previous shape.
 */
function parameterFields(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  end: number,
  count: number,
  unicode: boolean,
): Pick<EventConditionRecord, 'parameters' | 'parametersTruncated'> {
  if (start >= end) return {};
  const walk = readParameters(bytes, view, start, end, count, unicode);
  return {
    ...(walk.parameters.length > 0 ? { parameters: walk.parameters } : {}),
    parametersTruncated: walk.truncated,
  };
}

export function readEventBlock(
  bytes: Uint8Array,
  offset: number,
  length: number,
  options: EventReadOptions = {},
): EventBlockResult {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const unicode = options.unicode ?? true;
  const end = offset + length;
  const events: EventRecord[] = [];
  const eventObjects: EventObjectRecord[] = [];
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
    if (tag === 'Evts') {
      const size = view.getUint32(cursor + 4, true);
      if (size > end - (cursor + 8)) break;
      const parsed = readEvents(bytes, view, cursor + 8, size, unicode);
      events.push(...parsed);
      cursor += 8 + size;
      continue;
    }
    if (tag === 'EvOb') {
      const parsed = readEventObjects(bytes, view, cursor + 4, end);
      if (parsed === null) {
        truncated = true;
        break;
      }
      eventObjects.push(...parsed.objects);
      cursor = parsed.next;
      continue;
    }
    if (tag === 'Rems') {
      const next = skipComments(bytes, view, cursor + 4, end);
      if (next === null) {
        truncated = true;
        break;
      }
      cursor = next;
      continue;
    }
    if (tag === 'EvEd') {
      const next = skipEventObjectList(bytes, view, cursor + 4, end);
      if (next === null) {
        truncated = true;
        break;
      }
      cursor = next;
      continue;
    }
    if (tag === 'EvTs') {
      cursor += 4 + 2 + 20;
      continue;
    }
    if (tag === 'EvLs') {
      cursor += 4 + 2 + 16;
      continue;
    }
    if (tag === 'EvCs') {
      cursor += 4 + 20;
      continue;
    }
    if (tag === 'E2Ts') {
      cursor += 4 + 12;
      continue;
    }
    if (tag === '!DNE') {
      break;
    }
    const size = view.getUint32(cursor + 4, true);
    if (size > end - (cursor + 8)) {
      // Editor-only tags sometimes carry sizes this reader does not understand;
      // that is not a reason to distrust events that were already read.
      break;
    }
    cursor += 8 + size;
  }

  return { events, truncated, tags, eventObjects };
}

function readMfaString(
  bytes: Uint8Array,
  view: DataView,
  position: number,
  end: number,
): { text: string; next: number } | null {
  if (position + 4 > end) return null;
  const raw = view.getUint32(position, true);
  const unicode = (raw & 0x80000000) !== 0;
  const characters = raw & 0x7fffffff;
  if (characters > limitValue('maxStringBytes')) return null;
  const byteLength = characters * (unicode ? 2 : 1);
  if (position + 4 + byteLength > end) return null;
  let text = '';
  if (unicode) {
    for (let index = 0; index < characters; index += 1) {
      text += String.fromCharCode(view.getUint16(position + 4 + index * 2, true));
    }
  } else {
    text = new TextDecoder('windows-1252', { fatal: false }).decode(
      bytes.subarray(position + 4, position + 4 + byteLength),
    );
  }
  return { text, next: position + 4 + byteLength };
}

/** `Rems`: UInt32 comment count, then (UInt32 handle, MFA string) records. */
function skipComments(
  bytes: Uint8Array,
  view: DataView,
  position: number,
  end: number,
): number | null {
  if (position + 4 > end) return null;
  const count = view.getUint32(position, true);
  let cursor = position + 4;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 4 > end) return null;
    const string = readMfaString(bytes, view, cursor + 4, end);
    if (string === null) return null;
    cursor = string.next;
  }
  return cursor;
}

/** `EvOb`: UInt32 count, then EventObject records. */
function readEventObjects(
  bytes: Uint8Array,
  view: DataView,
  position: number,
  end: number,
): { objects: EventObjectRecord[]; next: number } | null {
  if (position + 4 > end) return null;
  const count = view.getUint32(position, true);
  let cursor = position + 4;
  const objects: EventObjectRecord[] = [];
  for (let index = 0; index < count; index += 1) {
    if (cursor + 8 > end) return null;
    const handle = view.getUint32(cursor, true);
    const objectType = view.getUint16(cursor + 4, true);
    const itemType = view.getUint16(cursor + 6, true);
    cursor += 8;
    const name = readMfaString(bytes, view, cursor, end);
    if (name === null) return null;
    cursor = name.next;
    const typeName = readMfaString(bytes, view, cursor, end);
    if (typeName === null) return null;
    cursor = typeName.next;
    if (cursor + 2 > end) return null;
    const flags = view.getUint16(cursor, true);
    cursor += 2;
    let frameHandle: number | undefined;
    let instanceHandle: number | undefined;
    let systemQualifier: number | undefined;
    if (objectType === 1) {
      if (cursor + 8 > end) return null;
      frameHandle = view.getUint32(cursor, true);
      instanceHandle = view.getUint32(cursor + 4, true);
      cursor += 8;
    } else if (objectType === 2) {
      if (cursor + 4 > end) return null;
      const code = ascii(bytes, cursor, 4);
      cursor += 4;
      if (code === 'OIC2') {
        const icon = readMfaString(bytes, view, cursor, end);
        if (icon === null) return null;
        cursor = icon.next;
      }
    } else if (objectType === 3) {
      if (cursor + 2 > end) return null;
      systemQualifier = view.getUint16(cursor, true);
      cursor += 2;
    }
    objects.push({
      handle,
      objectType,
      itemType,
      name: name.text,
      typeName: typeName.text,
      ...(flags === 0 ? {} : { flags }),
      ...(frameHandle === undefined ? {} : { frameHandle }),
      ...(instanceHandle === undefined ? {} : { instanceHandle }),
      ...(systemQualifier === undefined ? {} : { systemQualifier }),
    });
  }
  return { objects, next: cursor };
}

/** `EvEd`: Int16 count (-1 means another UInt16 count follows), three UInt16 arrays, folders. */
function skipEventObjectList(
  bytes: Uint8Array,
  view: DataView,
  position: number,
  end: number,
): number | null {
  if (position + 2 > end) return null;
  const first = view.getInt16(position, true);
  let cursor = position + 2;
  let count = first;
  if (first === -1) {
    if (cursor + 2 > end) return null;
    count = view.getUint16(cursor, true);
    cursor += 2;
  }
  if (count < 0) return null;
  cursor += count * 6;
  if (cursor > end) return null;
  if (first === -1) {
    if (cursor + 2 > end) return null;
    const folders = view.getUint16(cursor, true);
    cursor += 2;
    for (let index = 0; index < folders; index += 1) {
      const folder = readMfaString(bytes, view, cursor, end);
      if (folder === null) return null;
      cursor = folder.next;
    }
  }
  return cursor;
}


export interface GlobalEventHeader {
  readonly version: number;
  readonly frameType: number;
  readonly flags: number;
}

export interface GlobalEventBlockResult {
  /**
   * Event records from the first `STVE` block. Global event programs use the
   * same CEvent records as frames; only the tag spelling and order differ.
   */
  readonly events: readonly EventRecord[];
  /** Event-editor object shortcuts (`SJBO`), addressed by condition/action objectInfo. */
  readonly eventObjects: readonly EventObjectRecord[];
  readonly tags: readonly string[];
  readonly header: GlobalEventHeader | null;
  /** True when every CEvent in the first STVE block was walked. */
  readonly eventsRead: boolean;
  /** True when an unknown or malformed tag stopped the walk; nothing past it is guessed. */
  readonly truncated: boolean;
}

/**
 * Reads the project-level global event program (`CGlobalEvents`).
 *
 * The container differs from a frame event area: there is no four-byte
 * version/frame-type prefix, and the tags are written in the opposite byte
 * order (`KLBE`, `DAEH`, `STVE`, `SJBO`, `SMER`, ...) while the payloads are the
 * same CEvents / CEventObject records the frame reader already walks. The
 * project-global block seen in real files is KLBE, DAEH, STVE, SJBO, !DNE.
 *
 * The tags `SPRG`, `NJBO` and `TYAL` are event-editor metadata whose layout is
 * not documented. They contain no event data the converter uses; after the
 * first one the walk looks for the block's `!DNE` terminator (bounded by the
 * declared block length) and stops there without marking the block truncated.
 * If the terminator is missing, `truncated` stays true and the stop is
 * reported. Only the documented and understood tags are decoded, so a
 * malformed file cannot make the reader allocate or scan past the declared
 * block.
 */
function findAsciiTag(
  bytes: Uint8Array,
  start: number,
  end: number,
  tag: string,
): number | null {
  if (tag.length !== 4) return null;
  const code = (tag.charCodeAt(0) << 24) | (tag.charCodeAt(1) << 16) | (tag.charCodeAt(2) << 8) | tag.charCodeAt(3);
  for (let index = start; index + 4 <= end; index += 1) {
    const value =
      ((bytes[index] ?? 0) << 24) |
      ((bytes[index + 1] ?? 0) << 16) |
      ((bytes[index + 2] ?? 0) << 8) |
      (bytes[index + 3] ?? 0);
    if (value === code) return index;
  }
  return null;
}

export function readGlobalEventBlock(
  bytes: Uint8Array,
  offset: number,
  length: number,
  options: EventReadOptions = {},
): GlobalEventBlockResult {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const unicode = options.unicode ?? true;
  const end = offset + length;
  const events: EventRecord[] = [];
  const eventObjects: EventObjectRecord[] = [];
  const tags: string[] = [];
  let header: GlobalEventHeader | null = null;
  let eventsRead = false;
  let truncated = false;
  let cursor = offset;

  for (let guard = 0; cursor + 4 <= end; guard += 1) {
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
    if (tag === 'KLBE' || tag === 'EBLK') {
      cursor += 4;
      continue;
    }
    if (tag === 'DAEH' || tag === 'HEAD') {
      if (cursor + 12 > end) {
        truncated = true;
        break;
      }
      header = {
        version: view.getUint16(cursor + 4, true),
        frameType: view.getUint16(cursor + 6, true),
        flags: view.getUint32(cursor + 8, true),
      };
      cursor += 12;
      continue;
    }
    if (tag === 'STVE' || tag === 'EVTS' || tag === 'Evts') {
      if (cursor + 8 > end) {
        truncated = true;
        break;
      }
      const size = view.getUint32(cursor + 4, true);
      if (size > end - (cursor + 8)) {
        truncated = true;
        break;
      }
      const parsed = readEvents(bytes, view, cursor + 8, size, unicode);
      events.push(...parsed);
      eventsRead = true;
      cursor += 8 + size;
      continue;
    }
    if (tag === 'SJBO' || tag === 'OBJS') {
      const parsed = readEventObjects(bytes, view, cursor + 4, end);
      if (parsed === null) {
        truncated = true;
        break;
      }
      eventObjects.push(...parsed.objects);
      cursor = parsed.next;
      continue;
    }
    if (tag === 'SMER' || tag === 'REMS' || tag === 'Rems') {
      const next = skipComments(bytes, view, cursor + 4, end);
      if (next === null) {
        truncated = true;
        break;
      }
      cursor = next;
      continue;
    }
    if (tag === '!DNE') {
      break;
    }
    if (tag === 'SPRG' || tag === 'NJBO' || tag === 'TYAL') {
      // These editor chunks have no documented size prefix. They sit after the
      // STVE/SJBO data and end at the block's !DNE terminator. Do not guess a
      // payload length; only accept the block when the terminator is present
      // inside the declared range.
      if (findAsciiTag(bytes, cursor + 4, end, '!DNE') === null) truncated = true;
      break;
    }
    // Any other undocumented editor chunk: stop instead of guessing a payload
    // length.
    truncated = true;
    break;
  }

  return { events, eventObjects, tags, header, eventsRead, truncated };
}

function readEvents(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  size: number,
  unicode: boolean,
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
    const level = view.getUint16(cursor + 8, true);

    let position = cursor + 14; // 2 size + 1 cond + 1 action + 2 flags + 4 unknown u16
    const conditions: EventConditionRecord[] = [];
    for (let index = 0; index < conditionCount; index += 1) {
      if (position + 16 > cursor + eventSize) break;
      const dataSize = view.getUint16(position, true);
      if (dataSize < 16 || position + dataSize > cursor + eventSize) break;
      const objectType = view.getInt16(position + 2, true);
      const objectInfo = view.getUint16(position + 6, true);
      const objectInfoList = view.getInt16(position + 8, true);
      conditions.push({
        objectType,
        id: view.getInt16(position + 4, true),
        flags: view.getUint16(position + 10, true),
        parameterCount: bytes[position + 12] ?? 0,
        ...targetFields(
          objectType,
          objectInfo,
          objectInfoList,
          bytes[position + 13] ?? 0,
          dataSize >= 16 ? view.getUint16(position + 14, true) : 0,
        ),
        ...parameterFields(
          bytes,
          view,
          position + 16,
          position + dataSize,
          bytes[position + 12] ?? 0,
          unicode,
        ),
      });
      position += dataSize;
    }
    const actions: EventActionRecord[] = [];
    for (let index = 0; index < actionCount; index += 1) {
      if (position + 14 > cursor + eventSize) break;
      const dataSize = view.getUint16(position, true);
      if (dataSize < 14 || position + dataSize > cursor + eventSize) break;
      const objectType = view.getInt16(position + 2, true);
      const objectInfo = view.getUint16(position + 6, true);
      const objectInfoList = view.getInt16(position + 8, true);
      actions.push({
        objectType,
        id: view.getInt16(position + 4, true),
        flags: view.getUint16(position + 10, true),
        parameterCount: bytes[position + 12] ?? 0,
        ...targetFields(objectType, objectInfo, objectInfoList, bytes[position + 13] ?? 0, 0),
        ...parameterFields(
          bytes,
          view,
          position + 14,
          position + dataSize,
          bytes[position + 12] ?? 0,
          unicode,
        ),
      });
      position += dataSize;
    }

    events.push({ size: eventSize, flags, level, conditions, actions });
    cursor += eventSize;
  }

  return events;
}

function targetFields(
  objectType: number,
  objectInfo: number,
  objectInfoList: number,
  definitionType: number,
  identifier: number,
): Partial<Pick<EventConditionRecord, 'objectInfo' | 'objectInfoList' | 'definitionType' | 'identifier'>> {
  if (objectType < 2 && objectType !== -7 && objectInfoList === 0) return {};
  return {
    objectInfo,
    objectInfoList,
    ...(definitionType !== 0 ? { definitionType } : {}),
    ...(identifier !== 0 ? { identifier } : {}),
  };
}
