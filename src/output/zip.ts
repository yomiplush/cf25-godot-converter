/**
 * Deterministic ZIP creation.
 *
 * Requirements from the design document:
 *  - fixed timestamps and entry order so two runs produce identical bytes;
 *  - no worker process, no CDN fetch, and no platform compression, because the
 *    browser's `CompressionStream` output differs between engines;
 *  - a bounded, in-memory result for P1 (streaming is a later stage).
 *
 * fflate does the deflate in pure JavaScript, which keeps the bytes identical in
 * Node and in every browser. zip.js was the design's first candidate for this
 * layer, but its embedded WebAssembly codec is fetched from a `data:` URL, which
 * the production CSP (`connect-src 'none'`) blocks; the fallback then stores
 * entries uncompressed, so the archive no longer matched what tests produced.
 * zip.js is still used by the tests and tools to *read* the archive.
 */

import { zipSync, type Zippable } from 'fflate';
import { DiagnosticError, issue, type Issue } from '../core/diagnostics.ts';
import { limitValue } from '../core/limits.ts';
import { assertSafeOutputPath, findPathCollisions } from './paths.ts';

/**
 * 1980-01-01T00:00:00 local time, the earliest date the ZIP format expresses.
 * Built from local components on purpose: fflate writes the DOS date fields with
 * local getters, so a UTC instant would land on a different date west of UTC.
 */
export const ZIP_FIXED_DATE = new Date(1980, 0, 1, 0, 0, 0);

export interface ZipEntry {
  readonly path: string;
  readonly bytes: Uint8Array;
  /** PNG and other already-compressed data is stored to avoid pointless work. */
  readonly compress: boolean;
}

function checkEntries(entries: readonly ZipEntry[]): { issues: Issue[]; entries: ZipEntry[] } {
  const issues: Issue[] = [];
  if (entries.length > limitValue('maxOutputEntries')) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxOutputEntries', value: entries.length });
  }
  const byPath = new Map<string, ZipEntry>();
  for (const entry of entries) {
    assertSafeOutputPath(entry.path);
    const existing = byPath.get(entry.path);
    if (existing !== undefined) {
      throw new DiagnosticError('E_IR_INVALID', { path: entry.path, expected: 'unique output path' });
    }
    byPath.set(entry.path, entry);
  }
  const collisions = findPathCollisions([...byPath.keys()]);
  if (collisions.length > 0) {
    issues.push(issue('E_OUTPUT_PATH_UNSAFE', { path: collisions[0] ?? '' }));
  }
  const sorted = [...byPath.values()].sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
  return { issues, entries: sorted };
}

/** Writes the archive into memory. */
export async function createZipBuffer(entries: readonly ZipEntry[]): Promise<{
  bytes: Uint8Array;
  issues: readonly Issue[];
}> {
  const checked = checkEntries(entries);
  if (checked.issues.length > 0) return { bytes: new Uint8Array(0), issues: checked.issues };

  const tree: Zippable = {};
  let uncompressed = 0;
  for (const entry of checked.entries) {
    uncompressed += entry.bytes.length;
    if (uncompressed > limitValue('maxOutputBytes')) {
      throw new DiagnosticError('E_OUTPUT_TOO_LARGE', { budget: limitValue('maxOutputBytes') });
    }
    // fflate keeps string keys in insertion order, so this order is the archive order.
    tree[entry.path] = [entry.bytes, { level: entry.compress ? 6 : 0 }];
  }

  const bytes = zipSync(tree, { mtime: ZIP_FIXED_DATE, level: 6 });
  return { bytes, issues: [] };
}