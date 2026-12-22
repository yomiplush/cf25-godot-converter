import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateIr } from '../src/ir/validate.ts';
import type { ProjectIR } from '../src/ir/types.ts';

const DEMO_URL = new URL('../fixtures/demo-project.json', import.meta.url);
const EVENT_URL = new URL('../fixtures/event-project.json', import.meta.url);
const EVENT_FEATURES_URL = new URL('../fixtures/event-features.json', import.meta.url);

export function demoDocumentText(): string {
  return readFileSync(fileURLToPath(DEMO_URL), 'utf8');
}

export function demoDocument(): Record<string, unknown> {
  return JSON.parse(demoDocumentText()) as Record<string, unknown>;
}

/** The demo IR after validation; fails loudly so a broken fixture is obvious. */
export function demoIr(): ProjectIR {
  const result = validateIr(demoDocument());
  if (!result.ok || result.ir === null) {
    throw new Error(`fixture is invalid: ${JSON.stringify(result.issues)}`);
  }
  return result.ir;
}

export function eventDocumentText(): string {
  return readFileSync(fileURLToPath(EVENT_URL), 'utf8');
}

export function eventDocument(): Record<string, unknown> {
  return JSON.parse(eventDocumentText()) as Record<string, unknown>;
}

export function eventIr(): ProjectIR {
  const result = validateIr(eventDocument());
  if (!result.ok || result.ir === null) {
    throw new Error(`event fixture is invalid: ${JSON.stringify(result.issues)}`);
  }
  return result.ir;
}

/** The extended event fixture: score/lives, cursor, Q&A and a fade. */
export function eventFeaturesIr(): ProjectIR {
  const result = validateIr(JSON.parse(readFileSync(fileURLToPath(EVENT_FEATURES_URL), 'utf8')) as unknown);
  if (!result.ok || result.ir === null) {
    throw new Error(`event feature fixture is invalid: ${JSON.stringify(result.issues)}`);
  }
  return result.ir;
}

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function u8(value: number): Uint8Array {
  return Uint8Array.of(value);
}

function u16(value: number): Uint8Array {
  const bytes = new Uint8Array(2);
  new DataView(bytes.buffer).setUint16(0, value, true);
  return bytes;
}

function i16(value: number): Uint8Array {
  const bytes = new Uint8Array(2);
  new DataView(bytes.buffer).setInt16(0, value, true);
  return bytes;
}

function u32(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return bytes;
}

function i32(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, value, true);
  return bytes;
}

function ascii(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function unicodeString(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length * 2);
  const view = new DataView(bytes.buffer);
  for (const [index, character] of [...value].entries()) {
    view.setUint16(index * 2, character.charCodeAt(0), true);
  }
  return concat(u32(0x80000000 | value.length), bytes);
}

/**
 * Minimal MFU2 event area: one `ALWAYS -> set alterable value 0 of Logic to 1`
 * line plus the `EvOb` table that maps event handle 0 to frame object 1.
 */
export function mfu2EventAreaSetVar(): Uint8Array {
  const condition = concat(
    u16(16),
    i16(-1), // system
    i16(-1), // ALWAYS
    u16(0),
    i16(0),
    u8(0),
    u8(0),
    u8(0),
    u8(0),
    u16(0),
  );
  const indexParameter = concat(u16(10), u16(50), u16(0), u32(0));
  const valueParameter = concat(
    u16(20),
    u16(22),
    i16(0), // comparison
    i16(-1),
    i16(0),
    u16(10),
    i32(1),
    u32(0), // terminator
  );
  const action = concat(
    u16(14 + indexParameter.length + valueParameter.length),
    i16(2), // Active
    i16(31), // SETVAR
    u16(0), // object info: event handle 0
    i16(0),
    u8(0),
    u8(0),
    u8(2),
    u8(0),
    indexParameter,
    valueParameter,
  );
  const eventBody = concat(condition, action);
  const event = eventHeader(1, 1, eventBody);
  const evts = concat(ascii('Evts'), u32(event.length), event);
  const evob = concat(ascii('EvOb'), u32(1), logicEventObject());
  return concat(u32(0x00000406), evts, evob);
}

function eventHeader(conditionCount: number, actionCount: number, body: Uint8Array): Uint8Array {
  return concat(
    i16(-(14 + body.length)),
    u8(conditionCount),
    u8(actionCount),
    u16(0),
    u16(0),
    i16(0),
    u16(1),
    u16(0),
    body,
  );
}

function logicEventObject(): Uint8Array {
  return concat(
    u32(0),
    u16(1),
    u16(2),
    unicodeString('Logic'),
    unicodeString('sprite'),
    u16(0),
    u32(1),
    u32(0),
  );
}

function systemCondition(id: number, parameters: Uint8Array = new Uint8Array(), parameterCount = 0): Uint8Array {
  return concat(
    u16(16 + parameters.length),
    i16(-1),
    i16(id),
    u16(0),
    i16(0),
    u8(0),
    u8(0),
    u8(parameterCount),
    u8(0),
    u16(0),
    parameters,
  );
}

function stringValueExpression(text: string): Uint8Array {
  const bytes = new Uint8Array((text.length + 1) * 2);
  const view = new DataView(bytes.buffer);
  for (const [index, character] of [...text].entries()) {
    view.setUint16(index * 2, character.charCodeAt(0), true);
  }
  return concat(i16(-1), i16(3), u16(6 + bytes.length), bytes);
}

function expressionParameterRecord(code: number, ...expressions: readonly Uint8Array[]): Uint8Array {
  const payloadLength = 2 + expressions.reduce((sum, expression) => sum + expression.length, 0) + 4;
  const payload = new Uint8Array(payloadLength);
  const view = new DataView(payload.buffer);
  view.setInt16(0, 0, true);
  let cursor = 2;
  for (const expression of expressions) {
    payload.set(expression, cursor);
    cursor += expression.length;
  }
  return concat(u16(4 + payload.length), u16(code), payload);
}

function eventHeaderWithLevel(
  conditionCount: number,
  actionCount: number,
  body: Uint8Array,
  level: number,
  identifier: number,
): Uint8Array {
  return concat(
    i16(-(14 + body.length)),
    u8(conditionCount),
    u8(actionCount),
    u16(0),
    u16(0),
    u16(level),
    u16(identifier),
    u16(0),
    body,
  );
}

/**
 * Synthetic Evts area with a parent/child/sibling tree and an ORLOGICAL plus
 * ONLOOP condition. It exercises the editor level field and parameter decoding
 * without needing a real project.
 */
export function mfu2EventAreaTree(): Uint8Array {
  const always = systemCondition(-1);
  const orLogical = systemCondition(-25);
  const onLoop = systemCondition(-16, expressionParameterRecord(45, stringValueExpression('TEST')), 1);
  const events = [
    eventHeaderWithLevel(1, 0, always, 0, 1),
    eventHeaderWithLevel(3, 0, concat(always, orLogical, onLoop), 1, 2),
    eventHeaderWithLevel(1, 0, always, 0, 3),
  ];
  const payload = concat(...events);
  return concat(u32(0x00000406), ascii('Evts'), u32(payload.length), payload);
}

/**
 * Event area with one line that uses an implemented Action on an object that
 * is not selected by any implemented condition, and an unsupported action.
 * Used to check per-frame unsupported reporting.
 */
export function mfu2EventAreaUnsupported(): Uint8Array {
  const condition = concat(
    u16(16),
    i16(2), // Active
    i16(-12), // OUTPLAYFIELD (not implemented)
    u16(0), // event handle 0
    i16(0),
    u8(0),
    u8(0),
    u8(0),
    u8(0),
    u16(0),
  );
  const action = concat(
    u16(14),
    i16(-2), // sound
    i16(0), // PLAYSAMPLE (not implemented)
    u16(0),
    i16(0),
    u8(0),
    u8(0),
    u8(0),
    u8(0),
  );
  const event = eventHeader(1, 1, concat(condition, action));
  const evts = concat(ascii('Evts'), u32(event.length), event);
  const evob = concat(ascii('EvOb'), u32(1), logicEventObject());
  return concat(u32(0x00000406), evts, evob);
}
