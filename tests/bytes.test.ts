import { describe, expect, it } from 'vitest';
import {
  Cursor,
  Uint8ArraySource,
  assertRange,
  readPrefix,
} from '../src/core/bytes.ts';
import { DiagnosticError } from '../src/core/diagnostics.ts';
import { limitValue } from '../src/core/limits.ts';

describe('assertRange', () => {
  it('accepts a range that ends exactly at the size', () => {
    expect(() => assertRange(6, 4, 10)).not.toThrow();
  });

  it('rejects a range that crosses the end', () => {
    expect(() => assertRange(7, 4, 10)).toThrow(DiagnosticError);
  });

  it('rejects negative and non-integer values instead of wrapping', () => {
    expect(() => assertRange(-1, 1, 10)).toThrow(DiagnosticError);
    expect(() => assertRange(0, 1.5, 10)).toThrow(DiagnosticError);
    expect(() => assertRange(2 ** 53, 1, 10)).toThrow(DiagnosticError);
  });
});

describe('Cursor', () => {
  it('reads little-endian fields and reports absolute positions', () => {
    const bytes = new Uint8Array([0x01, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff]);
    const cursor = new Cursor(bytes, 100);
    expect(cursor.u32()).toBe(1);
    expect(cursor.position).toBe(104);
    expect(cursor.i32()).toBe(-1);
    expect(cursor.position).toBe(108);
    expect(cursor.remaining).toBe(0);
  });

  it('includes the base offset in the error so the file position is known', () => {
    const cursor = new Cursor(new Uint8Array(4), 4096);
    cursor.take(4);
    try {
      cursor.u32();
      expect.unreachable('read past end should throw');
    } catch (error) {
      expect(error).toBeInstanceOf(DiagnosticError);
      expect((error as DiagnosticError).code).toBe('E_RANGE_OUT_OF_BOUNDS');
      expect((error as DiagnosticError).params['offset']).toBe(4100);
    }
  });

  it('refuses a length-prefixed string above the byte budget', () => {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, limitValue('maxStringBytes') + 1, true);
    const cursor = new Cursor(bytes);
    expect(() => cursor.lengthPrefixedBytes()).toThrowError(/E_LIMIT_EXCEEDED/);
  });

  it('decodes a length-prefixed string', () => {
    const payload = new TextEncoder().encode('ステージ');
    const bytes = new Uint8Array(4 + payload.length);
    new DataView(bytes.buffer).setUint32(0, payload.length, true);
    bytes.set(payload, 4);
    const cursor = new Cursor(bytes);
    expect(new TextDecoder().decode(cursor.lengthPrefixedBytes())).toBe('ステージ');
  });
});

describe('readPrefix', () => {
  it('never reads more than the probe budget', async () => {
    const source = new Uint8ArraySource(new Uint8Array(limitValue('maxProbeBytes') + 10));
    const prefix = await readPrefix(source);
    expect(prefix.length).toBe(limitValue('maxProbeBytes'));
  });

  it('returns the whole file when it is smaller than the budget', async () => {
    const source = new Uint8ArraySource(new Uint8Array([1, 2, 3]));
    expect([...(await readPrefix(source))]).toEqual([1, 2, 3]);
  });

  it('rejects a read outside the source', async () => {
    const source = new Uint8ArraySource(new Uint8Array(2));
    await expect(source.read(1, 2)).rejects.toThrow(DiagnosticError);
  });
});