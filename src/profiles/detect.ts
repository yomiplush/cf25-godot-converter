import { DiagnosticError, issue, type Issue } from '../core/diagnostics.ts';

/** What the input looks like from its first bytes. */
export type InputKind = 'mfa' | 'demo-json' | 'unknown';

const MFU2 = 'MFU2';
const LEGACY_MMF2 = 'MMF2';

export interface PrefixInfo {
  readonly kind: InputKind;
  /** Present when the file uses the older magic the GPL reference parser assumed. */
  readonly legacyMagic?: string;
}

export function classifyPrefix(prefix: Uint8Array): InputKind {
  const info = inspectPrefix(prefix);
  return info.kind;
}

export function inspectPrefix(prefix: Uint8Array): PrefixInfo {
  if (prefix.length >= 4) {
    const magic = String.fromCharCode(prefix[0] ?? 0, prefix[1] ?? 0, prefix[2] ?? 0, prefix[3] ?? 0);
    if (magic === MFU2) return { kind: 'mfa' };
    if (magic === LEGACY_MMF2) return { kind: 'unknown', legacyMagic: magic };
  }
  const firstNonSpace = findFirstNonWhitespace(prefix);
  if (firstNonSpace >= 0 && prefix[firstNonSpace] === 0x7b /* { */) return { kind: 'demo-json' };
  return { kind: 'unknown' };
}

function findFirstNonWhitespace(bytes: Uint8Array): number {
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index];
    if (byte === undefined) return -1;
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) continue;
    return index;
  }
  return -1;
}

/**
 * Rejects an input before any reader runs. The MFU2 layout itself is handled by
 * `readMfu2`; this only answers "is this the container we know?".
 */
export function assertSupportedContainer(prefix: Uint8Array): void {
  const info = inspectPrefix(prefix);
  if (info.kind === 'mfa') return;
  if (info.legacyMagic === LEGACY_MMF2) {
    throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: 'legacy-mmf2' });
  }
  throw new DiagnosticError('E_PROFILE_UNKNOWN', {
    reason: info.kind === 'demo-json' ? 'json' : 'magic',
  });
}

export function containerIssue(prefix: Uint8Array): Issue | null {
  const info = inspectPrefix(prefix);
  if (info.kind === 'mfa') return null;
  return issue('E_PROFILE_UNKNOWN', {
    reason: info.legacyMagic === LEGACY_MMF2 ? 'legacy-mmf2' : info.kind === 'demo-json' ? 'json' : 'magic',
  });
}