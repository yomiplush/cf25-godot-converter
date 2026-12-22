import { describe, expect, it } from 'vitest';
import { classifyPrefix, probeMfaHeader } from '../src/profiles/detect.ts';

/** Builds the fixed part of an MFA-like header: magic, four ints, one name. */
function buildHeader(options: {
  mfaBuild: number;
  product: number;
  buildVersion: number;
  languageId?: number;
  name?: string;
  bankMarker?: string;
}): Uint8Array {
  const name = new TextEncoder().encode(options.name ?? 'demo');
  const fields: number[] = [];
  const pushU32 = (value: number): void => {
    fields.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
  };
  pushU32(options.mfaBuild);
  pushU32(options.product);
  pushU32(options.buildVersion);
  if (options.mfaBuild >= 5) pushU32(options.languageId ?? 1);
  pushU32(name.length);

  const marker = new TextEncoder().encode(options.bankMarker ?? 'ATNF');
  const out = new Uint8Array(4 + fields.length + name.length + marker.length);
  out.set(new TextEncoder().encode('MMF2'), 0);
  out.set(new Uint8Array(fields), 4);
  out.set(name, 4 + fields.length);
  out.set(marker, 4 + fields.length + name.length);
  return out;
}

describe('classifyPrefix', () => {
  it('recognises the MMF2 magic', () => {
    expect(classifyPrefix(new TextEncoder().encode('MMF2xxxx'))).toBe('mfa');
  });

  it('recognises a demo IR document with leading whitespace', () => {
    expect(classifyPrefix(new TextEncoder().encode('\n  {"schemaVersion": 1}'))).toBe('demo-json');
  });

  it('reports anything else as unknown', () => {
    expect(classifyPrefix(new TextEncoder().encode('PK\u0003\u0004'))).toBe('unknown');
    expect(classifyPrefix(new Uint8Array(0))).toBe('unknown');
  });
});

describe('probeMfaHeader', () => {
  it('reports the header facts and stops because no build is verified yet', () => {
    const header = buildHeader({ mfaBuild: 5, product: 1, buildVersion: 290, name: 'テスト' });
    const probe = probeMfaHeader(header);
    expect(probe.kind).toBe('mfa');
    expect(probe.facts?.mfaBuild).toBe(5);
    expect(probe.facts?.buildVersion).toBe(290);
    expect(probe.facts?.name).toBe('テスト');
    expect(probe.facts?.bankMarker).toBe('ATNF');
    expect(probe.issues.map((entry) => entry.code)).toEqual(['E_PROFILE_UNVERIFIED']);
    expect(probe.issues[0]?.params).toMatchObject({ mfaBuild: 5, product: 1, buildVersion: 290 });
  });

  it('does not read a language id for builds below 5', () => {
    const header = buildHeader({ mfaBuild: 4, product: 1, buildVersion: 284 });
    const probe = probeMfaHeader(header);
    expect(probe.facts?.languageId).toBeNull();
  });

  it('rejects a file that is not MFA at all', () => {
    const probe = probeMfaHeader(new TextEncoder().encode('PK\u0003\u0004 rest'));
    expect(probe.kind).toBe('unknown');
    expect(probe.facts).toBeNull();
    expect(probe.issues.map((entry) => entry.code)).toEqual(['E_PROFILE_UNKNOWN']);
  });

  it('stops on a truncated header instead of guessing', () => {
    const probe = probeMfaHeader(new TextEncoder().encode('MMF2\u0005\u0000\u0000'));
    expect(probe.kind).toBe('mfa');
    expect(probe.facts).toBeNull();
    expect(probe.issues.map((entry) => entry.code)).toEqual(['E_HEADER_TRUNCATED']);
  });

  it('records a missing bank marker without trusting its absence', () => {
    const header = buildHeader({ mfaBuild: 5, product: 1, buildVersion: 290, bankMarker: 'XXXX' });
    const probe = probeMfaHeader(header);
    expect(probe.facts?.bankMarker).toBe('none');
    // Still unverified: the marker is a hint, not a licence to convert.
    expect(probe.issues.map((entry) => entry.code)).toEqual(['E_PROFILE_UNVERIFIED']);
  });
});