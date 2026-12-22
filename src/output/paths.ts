/**
 * Output path safety (design section 8).
 *
 * Names are generated from internal ids, never from the source file's name, but
 * the rules stay enforced here because later stages will pass through folder
 * names taken from the project.
 */

import { DiagnosticError } from '../core/diagnostics.ts';
import { limitValue } from '../core/limits.ts';

const RESERVED_BASENAMES = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9',
]);

const ALLOWED_PATH = /^[\x21-\x7e]+$/;

export function assertSafeOutputPath(path: string): void {
  const reject = (): never => {
    throw new DiagnosticError('E_OUTPUT_PATH_UNSAFE', { path });
  };

  if (path.length === 0 || path.length > limitValue('maxPathBytes')) reject();
  if (!ALLOWED_PATH.test(path)) reject();
  if (path.startsWith('/') || path.includes('\\') || path.includes(':')) reject();
  if (path.endsWith('/')) reject();

  for (const segment of path.split('/')) {
    if (segment.length === 0 || segment === '.' || segment === '..') reject();
    if (segment.endsWith('.') || segment.endsWith(' ')) reject();
    const dot = segment.indexOf('.');
    const stem = (dot === -1 ? segment : segment.slice(0, dot)).toLowerCase();
    if (RESERVED_BASENAMES.has(stem)) reject();
  }
}

/**
 * Case-insensitive collision check. Two names that differ only by case cannot be
 * extracted on Windows and macOS, so they are a hard error, not a warning.
 */
export function findPathCollisions(paths: readonly string[]): readonly string[] {
  const seen = new Map<string, string>();
  const collisions: string[] = [];
  for (const path of paths) {
    const key = path.toLowerCase();
    const existing = seen.get(key);
    if (existing !== undefined) {
      collisions.push(path, existing);
      continue;
    }
    seen.set(key, path);
  }
  return collisions;
}