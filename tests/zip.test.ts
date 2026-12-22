import { describe, expect, it } from 'vitest';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { ZIP_FIXED_DATE, createZipBuffer } from '../src/output/zip.ts';
import type { ZipEntry } from '../src/output/zip.ts';

const encoder = new TextEncoder();

function entry(path: string, content: string, compress = true): ZipEntry {
  return { path, bytes: encoder.encode(content), compress };
}

describe('createZipBuffer', () => {
  it('produces identical bytes for identical entries', async () => {
    const entries = [entry('a.txt', 'hello'), entry('b/c.txt', 'world', false)];
    const first = await createZipBuffer(entries);
    const second = await createZipBuffer([...entries].reverse());
    expect([...first.bytes]).toEqual([...second.bytes]);
  });

  it('writes the fixed 1980 timestamp in local bytes, not the machine time zone', async () => {
    const { bytes } = await createZipBuffer([entry('a.txt', 'hello')]);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // Local file header: time at 10, date at 12.
    expect(view.getUint16(10, true)).toBe(0);
    expect(view.getUint16(12, true)).toBe(0x0021);
  });

  it('keeps the archive readable by a real ZIP reader', async () => {
    const { bytes } = await createZipBuffer([entry('game/a.txt', 'alpha'), entry('report/b.json', '{"a":1}')]);
    const reader = new ZipReader(new Uint8ArrayReader(bytes));
    const entries = await reader.getEntries();
    expect(entries.map((item) => item.filename)).toEqual(['game/a.txt', 'report/b.json']);
    const first = entries[0];
    if (first === undefined || !('getData' in first)) throw new Error('no file entry');
    const content = await first.getData(new Uint8ArrayWriter());
    expect(new TextDecoder().decode(content)).toBe('alpha');
    await reader.close();
  });

  it('orders entries by path regardless of input order', async () => {
    const { bytes } = await createZipBuffer([entry('z.txt', 'z'), entry('a.txt', 'a'), entry('m.txt', 'm')]);
    const reader = new ZipReader(new Uint8ArrayReader(bytes));
    expect((await reader.getEntries()).map((item) => item.filename)).toEqual(['a.txt', 'm.txt', 'z.txt']);
    await reader.close();
  });

  it('refuses an unsafe path', async () => {
    await expect(createZipBuffer([entry('../escape.txt', 'x')])).rejects.toThrowError(/E_OUTPUT_PATH_UNSAFE/);
  });

  it('refuses two paths that differ only by case', async () => {
    const result = await createZipBuffer([entry('Game/A.txt', 'a'), entry('game/a.txt', 'b')]);
    expect(result.issues.map((issue) => issue.code)).toEqual(['E_OUTPUT_PATH_UNSAFE']);
  });

  it('uses a fixed local date so the DOS fields are identical in every time zone', () => {
    expect(ZIP_FIXED_DATE.getFullYear()).toBe(1980);
    expect(ZIP_FIXED_DATE.getMonth()).toBe(0);
    expect(ZIP_FIXED_DATE.getDate()).toBe(1);
    expect(ZIP_FIXED_DATE.getHours()).toBe(0);
  });
});