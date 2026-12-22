import { describe, expect, it } from 'vitest';
import { findPathCollisions, assertSafeOutputPath } from '../src/output/paths.ts';

describe('assertSafeOutputPath', () => {
  it('accepts the paths the converter generates', () => {
    for (const path of [
      'game/project.godot',
      'game/frames/f_0002.tscn',
      'report/issues.json',
      'README-ja.md',
    ]) {
      expect(() => assertSafeOutputPath(path)).not.toThrow();
    }
  });

  it('rejects traversal, absolute paths and drive letters', () => {
    for (const path of ['../x.txt', 'game/../../x', '/etc/passwd', 'C:/x', 'game\\x.txt', 'game//x']) {
      expect(() => assertSafeOutputPath(path)).toThrowError(/E_OUTPUT_PATH_UNSAFE/);
    }
  });

  it('rejects control characters and trailing dots', () => {
    expect(() => assertSafeOutputPath('game/a\u0000b.txt')).toThrowError(/E_OUTPUT_PATH_UNSAFE/);
    expect(() => assertSafeOutputPath('game/name.')).toThrowError(/E_OUTPUT_PATH_UNSAFE/);
    expect(() => assertSafeOutputPath('game/name ')).toThrowError(/E_OUTPUT_PATH_UNSAFE/);
  });

  it('rejects Windows device names', () => {
    expect(() => assertSafeOutputPath('game/CON.txt')).toThrowError(/E_OUTPUT_PATH_UNSAFE/);
    expect(() => assertSafeOutputPath('game/lpt1')).toThrowError(/E_OUTPUT_PATH_UNSAFE/);
  });

  it('rejects paths above the length budget', () => {
    expect(() => assertSafeOutputPath(`game/${'a'.repeat(2000)}`)).toThrowError(/E_OUTPUT_PATH_UNSAFE/);
  });
});

describe('findPathCollisions', () => {
  it('detects case-insensitive duplicates', () => {
    expect(findPathCollisions(['game/A.txt', 'game/a.txt'])).toHaveLength(2);
  });

  it('returns nothing for distinct paths', () => {
    expect(findPathCollisions(['game/a.txt', 'game/b.txt'])).toEqual([]);
  });
});