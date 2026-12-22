/**
 * Format identification for Clickteam Fusion projects.
 *
 * What is known today comes from reading a third-party reference parser
 * (mmfparser's mfa.py, referenced in docs/formats/mfa-header.md). It is treated
 * as a hypothesis, not a specification: no real MFA has been measured here yet,
 * so no build is on the verified list and every real project stops with
 * E_PROFILE_UNVERIFIED after reporting the header facts it could read.
 *
 * Never loosen this to "accept anything with an MMF2 magic". Add a build only
 * after fixtures/manifest.json records a confirmed pair of samples.
 */

import { Cursor, decodeUtf8 } from '../core/bytes.ts';
import { DiagnosticError, issue, type Issue } from '../core/diagnostics.ts';

export const MFA_MAGIC = 'MMF2';

/** Bank markers, compared both ways because the reference reverses FourCC tags. */
const BANK_MARKERS = ['ATNF', 'FNTA'] as const;

export interface MfaHeaderFacts {
  readonly magic: string;
  readonly mfaBuild: number;
  readonly product: number;
  readonly buildVersion: number;
  readonly languageId: number | null;
  readonly name: string;
  readonly nameHadEncodingErrors: boolean;
  readonly bankMarker: (typeof BANK_MARKERS)[number] | 'none';
  /** Bytes consumed by the fields we could read, for provenance. */
  readonly headerBytes: number;
}

export interface VerifiedProfile {
  readonly id: string;
  /** `mfaBuild` value written by the editor. */
  readonly mfaBuild: number;
  readonly product: number;
  readonly buildVersion: number;
  /** Confirmed sample IDs in fixtures/manifest.json that prove this profile. */
  readonly sampleIds: readonly string[];
  readonly label: string;
}

/**
 * Empty on purpose: P0 has no measured samples. Populate this only with entries
 * whose manifest records hash, editor build and expected counts.
 */
export const VERIFIED_PROFILES: readonly VerifiedProfile[] = [];

export type InputKind = 'mfa' | 'demo-json' | 'unknown';

export function classifyPrefix(prefix: Uint8Array): InputKind {
  if (prefix.length >= 4 && String.fromCharCode(...prefix.subarray(0, 4)) === MFA_MAGIC) return 'mfa';
  const firstNonSpace = findFirstNonWhitespace(prefix);
  if (firstNonSpace >= 0 && prefix[firstNonSpace] === 0x7b /* { */) return 'demo-json';
  return 'unknown';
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

export interface ProfileProbeResult {
  readonly kind: InputKind;
  /** Present only when the `MMF2` magic and the fixed-width fields were readable. */
  readonly facts: MfaHeaderFacts | null;
  readonly issues: readonly Issue[];
}

/**
 * Reads the fixed part of the MFA header. Throws nothing: every failure becomes
 * an issue so the UI can show what the file looked like instead of a stack trace.
 */
export function probeMfaHeader(prefix: Uint8Array): ProfileProbeResult {
  const kind = classifyPrefix(prefix);
  if (kind !== 'mfa') {
    return {
      kind,
      facts: null,
      issues: [issue('E_PROFILE_UNKNOWN', { reason: kind === 'demo-json' ? 'json' : 'magic' })],
    };
  }

  const cursor = new Cursor(prefix, 0, 'mfa-header');
  try {
    cursor.take(4); // MMF2
    const mfaBuild = cursor.u32();
    const product = cursor.u32();
    const buildVersion = cursor.u32();
    const languageId = mfaBuild >= 5 ? cursor.u32() : null;
    const nameBytes = cursor.lengthPrefixedBytes();
    const { text: name, hadErrors } = decodeUtf8(nameBytes);

    // The next fields are three more length-prefixed strings and then a bank tag.
    // Skipping them defensively keeps the probe usable if one length is absurd.
    const bankMarker = findBankMarker(prefix, cursor.position);

    const facts: MfaHeaderFacts = {
      magic: MFA_MAGIC,
      mfaBuild,
      product,
      buildVersion,
      languageId,
      name,
      nameHadEncodingErrors: hadErrors,
      bankMarker,
      headerBytes: cursor.position,
    };

    const verified = VERIFIED_PROFILES.find(
      (profile) =>
        profile.mfaBuild === mfaBuild &&
        profile.product === product &&
        profile.buildVersion === buildVersion,
    );

    if (verified === undefined) {
      return {
        kind,
        facts,
        issues: [
          issue('E_PROFILE_UNVERIFIED', {
            mfaBuild,
            product,
            buildVersion,
            languageId: languageId ?? 0,
            marker: bankMarker,
            headerBytes: facts.headerBytes,
          }),
        ],
      };
    }

    if (bankMarker === 'none') {
      return {
        kind,
        facts,
        issues: [
          issue('E_PROFILE_UNKNOWN', {
            reason: 'bank-marker',
            mfaBuild,
            product,
            buildVersion,
          }),
        ],
      };
    }

    return { kind, facts, issues: [] };
  } catch (error) {
    if (error instanceof DiagnosticError) {
      const truncated = error.code === 'E_RANGE_OUT_OF_BOUNDS';
      return {
        kind,
        facts: null,
        issues: [
          issue(truncated ? 'E_HEADER_TRUNCATED' : error.code, { ...error.params }),
        ],
      };
    }
    throw error;
  }
}

function findBankMarker(bytes: Uint8Array, from: number): (typeof BANK_MARKERS)[number] | 'none' {
  // The tag sits after three more length-prefixed strings; scan a bounded window
  // instead of trusting those lengths, and report only what was actually seen.
  const window = bytes.subarray(from, Math.min(bytes.length, from + 65536));
  for (const marker of BANK_MARKERS) {
    const needle = [marker.charCodeAt(0), marker.charCodeAt(1), marker.charCodeAt(2), marker.charCodeAt(3)];
    for (let index = 0; index + 4 <= window.length; index += 1) {
      if (
        window[index] === needle[0] &&
        window[index + 1] === needle[1] &&
        window[index + 2] === needle[2] &&
        window[index + 3] === needle[3]
      ) {
        return marker;
      }
    }
  }
  return 'none';
}