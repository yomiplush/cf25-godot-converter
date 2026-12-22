import { describe, expect, it } from 'vitest';
import { classifyPrefix, inspectPrefix } from '../src/profiles/detect.ts';
import { buildSyntheticMfu2 } from '../src/profiles/synthetic-mfu2.ts';

describe('classifyPrefix', () => {
  it('recognises the documented MFU2 container', () => {
    expect(classifyPrefix(buildSyntheticMfu2())).toBe('mfa');
  });

  it('recognises a demo IR document with leading whitespace', () => {
    expect(classifyPrefix(new TextEncoder().encode('\n  {"schemaVersion": 1}'))).toBe('demo-json');
  });

  it('reports anything else as unknown', () => {
    expect(classifyPrefix(new TextEncoder().encode('PK\u0003\u0004'))).toBe('unknown');
    expect(classifyPrefix(new Uint8Array(0))).toBe('unknown');
  });
});

describe('inspectPrefix', () => {
  it('names the legacy MMF2 magic so the message can explain it', () => {
    expect(inspectPrefix(new TextEncoder().encode('MMF2xxxx'))).toEqual({
      kind: 'unknown',
      legacyMagic: 'MMF2',
    });
  });

  it('does not report a magic for arbitrary bytes', () => {
    expect(inspectPrefix(new TextEncoder().encode('nope'))).toEqual({ kind: 'unknown' });
  });
});
