import { describe, expect, it } from 'vitest';
import { sha256Hex, sha256Sync } from '../src/core/hash.ts';

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Vectors from the SHA-256 specification and the usual boundary cases.
const VECTORS: readonly (readonly [string, string])[] = [
  ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  [
    'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  ],
];

describe('sha256Sync', () => {
  it('matches the published vectors', () => {
    for (const [input, expected] of VECTORS) {
      expect(hex(sha256Sync(new TextEncoder().encode(input)))).toBe(expected);
    }
  });

  it('hashes data that crosses a block boundary', () => {
    const bytes = new Uint8Array(1000).fill(0x61);
    expect(hex(sha256Sync(bytes))).toHaveLength(64);
    expect(hex(sha256Sync(bytes))).toBe(hex(sha256Sync(bytes)));
  });

  it('differs when a single byte changes', () => {
    const left = new Uint8Array(64).fill(0);
    const right = new Uint8Array(64).fill(0);
    right[63] = 1;
    expect(hex(sha256Sync(left))).not.toBe(hex(sha256Sync(right)));
  });
});

describe('sha256Hex', () => {
  it('agrees with the pure implementation through WebCrypto', async () => {
    const input = new TextEncoder().encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq');
    expect(await sha256Hex(input)).toBe(hex(sha256Sync(input)));
  });

  it('still works when WebCrypto is unavailable', async () => {
    const original = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });
    try {
      expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(VECTORS[1]?.[1]);
    } finally {
      Object.defineProperty(globalThis, 'crypto', { value: original, configurable: true });
    }
  });
});