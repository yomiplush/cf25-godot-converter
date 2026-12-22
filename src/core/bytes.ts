/**
 * Bounded reading of input bytes.
 *
 * Two layers:
 *  - `ByteSource` is the only way the pipeline touches a file. In the browser it
 *    is backed by `File.slice`, so large MFAs are read in ranges.
 *  - `Cursor` is a bounds-checked view over a range of bytes. Every read checks
 *    length, sign and integer overflow before touching memory, and reports the
 *    absolute file offset on failure (design section 4, step 4).
 */

import { DiagnosticError } from './diagnostics.ts';
import { limitValue } from './limits.ts';

export interface ByteSource {
  /** Display name; never written into the output (design section 8). */
  readonly name: string;
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export class Uint8ArraySource implements ByteSource {
  readonly name: string;
  readonly size: number;
  readonly #bytes: Uint8Array;

  constructor(bytes: Uint8Array, name = 'memory') {
    this.name = name;
    this.#bytes = bytes;
    this.size = bytes.length;
  }

  async read(offset: number, length: number): Promise<Uint8Array> {
    assertRange(offset, length, this.size);
    return this.#bytes.subarray(offset, offset + length);
  }
}

/**
 * Reads up to `budget` bytes from the start of a source. Used for format
 * identification before any expensive work happens.
 */
export async function readPrefix(
  source: ByteSource,
  budget: number = limitValue('maxProbeBytes'),
): Promise<Uint8Array> {
  const length = Math.min(source.size, budget);
  if (length === 0) return new Uint8Array(0);
  return source.read(0, length);
}

export function assertRange(offset: number, length: number, size: number): void {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length)) {
    throw new DiagnosticError('E_RANGE_OUT_OF_BOUNDS', { offset, length, size });
  }
  if (offset < 0 || length < 0 || offset > size || length > size - offset) {
    throw new DiagnosticError('E_RANGE_OUT_OF_BOUNDS', { offset, length, size });
  }
}

export class Cursor {
  readonly #bytes: Uint8Array;
  readonly #base: number;
  readonly #label: string;
  #offset = 0;

  /**
   * @param bytes bytes of one range
   * @param base absolute offset of `bytes[0]` inside the file, used in reports
   */
  constructor(bytes: Uint8Array, base = 0, label = 'buffer') {
    this.#bytes = bytes;
    this.#base = base;
    this.#label = label;
  }

  /** Absolute offset of the next byte to read. */
  get position(): number {
    return this.#base + this.#offset;
  }

  get base(): number {
    return this.#base;
  }

  get length(): number {
    return this.#bytes.length;
  }

  get remaining(): number {
    return this.#bytes.length - this.#offset;
  }

  get bytes(): Uint8Array {
    return this.#bytes;
  }

  seek(position: number): void {
    assertRange(position, 0, this.#bytes.length);
    this.#offset = position;
  }

  skip(count: number): void {
    this.take(count);
  }

  take(count: number): Uint8Array {
    this.#check(count);
    const slice = this.#bytes.subarray(this.#offset, this.#offset + count);
    this.#offset += count;
    return slice;
  }

  ascii(count: number): string {
    const slice = this.take(count);
    let text = '';
    for (const byte of slice) text += byte >= 0x20 && byte < 0x7f ? String.fromCharCode(byte) : '\uFFFD';
    return text;
  }

  u8(): number {
    this.#check(1);
    const value = this.#bytes[this.#offset] ?? 0;
    this.#offset += 1;
    return value;
  }

  i32(): number {
    this.#check(4);
    const value = this.#view().getInt32(this.#offset, true);
    this.#offset += 4;
    return value;
  }

  u32(): number {
    this.#check(4);
    const value = this.#view().getUint32(this.#offset, true);
    this.#offset += 4;
    return value;
  }

  f64(): number {
    this.#check(8);
    const value = this.#view().getFloat64(this.#offset, true);
    this.#offset += 8;
    return value;
  }

  /** Length-prefixed byte string, as stored by MFA for names and paths. */
  lengthPrefixedBytes(): Uint8Array {
    const length = this.u32();
    if (length > limitValue('maxStringBytes')) {
      throw new DiagnosticError('E_LIMIT_EXCEEDED', {
        limit: 'maxStringBytes',
        value: length,
        at: this.position,
      });
    }
    return this.take(length);
  }

  #view(): DataView {
    return new DataView(this.#bytes.buffer, this.#bytes.byteOffset, this.#bytes.byteLength);
  }

  #check(count: number): void {
    if (!Number.isSafeInteger(count) || count < 0 || count > this.remaining) {
      throw new DiagnosticError('E_RANGE_OUT_OF_BOUNDS', {
        offset: this.position,
        length: count,
        size: this.#base + this.#bytes.length,
        buffer: this.#label,
      });
    }
  }
}

/** Decodes UTF-8 without turning every bad byte into a silent substitution. */
export function decodeUtf8(bytes: Uint8Array): { text: string; hadErrors: boolean } {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  return { text, hadErrors: text.includes('\uFFFD') };
}