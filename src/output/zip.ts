/**
 * Deterministic ZIP creation.
 *
 * Requirements from the design document:
 *  - fixed timestamps and entry order so two runs produce identical bytes;
 *  - no worker process and no CDN fetch (zip.js is bundled and local);
 *  - output can be a stream, so a large project is not held twice in memory.
 */

import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import { DiagnosticError, issue, type Issue } from '../core/diagnostics.ts';
import { limitValue } from '../core/limits.ts';
import { assertSafeOutputPath, findPathCollisions } from './paths.ts';

/** 1980-01-01T00:00:00Z, the earliest timestamp the ZIP format can express. */
export const ZIP_FIXED_DATE = new Date(Date.UTC(1980, 0, 1, 0, 0, 0));

/**
 * DOS date 1980-01-01, time 00:00:00, as one 32-bit field.
 *
 * The plain `lastModDate` is converted through the machine's local time zone,
 * which would make the archive differ between Tokyo and UTC. This raw value is
 * written verbatim, so the bytes are the same everywhere.
 */
export const ZIP_FIXED_RAW_DATE = 0x0021_0000;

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
  const sorted = [...byPath.values()].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return { issues, entries: sorted };
}

/** Writes the archive into memory. Used by tests and the Blob fallback path. */
export async function createZipBuffer(entries: readonly ZipEntry[]): Promise<{
  bytes: Uint8Array;
  issues: readonly Issue[];
}> {
  const checked = checkEntries(entries);
  if (checked.issues.length > 0) return { bytes: new Uint8Array(0), issues: checked.issues };

  const writer = new ZipWriter(new Uint8ArrayWriter(), {
    lastModDate: ZIP_FIXED_DATE,
    bufferedWrite: true,
    useWebWorkers: false,
    // Platform CompressionStream output is not reproducible across browsers and
    // Node; the embedded implementation is.
    useCompressionStream: false,
    zip64: false,
    extendedTimestamp: false,
  });

  let total = 0;
  for (const entry of checked.entries) {
    total += entry.bytes.length;
    if (total > limitValue('maxOutputBytes')) {
      throw new DiagnosticError('E_OUTPUT_TOO_LARGE', { budget: limitValue('maxOutputBytes') });
    }
    await writer.add(entry.path, new Uint8ArrayReader(entry.bytes), {
      level: entry.compress ? 6 : 0,
      rawLastModDate: ZIP_FIXED_RAW_DATE,
    });
  }

  const bytes = await writer.close();
  return { bytes, issues: [] };
}
