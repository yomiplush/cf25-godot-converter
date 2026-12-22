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
}

export interface EventActionRecord {
  readonly objectType: number;
  readonly id: number;
  readonly flags: number;
  readonly parameterCount: number;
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
      });
      position += dataSize;
    }

    events.push({ size: eventSize, flags, conditions, actions });
    cursor += eventSize;
  }

  return events;
}