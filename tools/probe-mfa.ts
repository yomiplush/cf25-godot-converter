/**
 * Prints what the format probe can read from an MFA, plus its SHA-256.
 *
 * This is the tool to run when collecting the minimal samples described in
 * docs/fixtures/how-to-make-minimal-mfa.md: the numbers it prints are exactly
 * what fixtures/manifest.json needs.
 *
 * Usage: node tools/probe-mfa.ts <file.mfa>
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { probeMfaHeader } from '../src/profiles/detect.ts';
import { issueText } from '../src/report/messages.ts';

const target = process.argv[2];
if (target === undefined) {
  console.error('usage: node tools/probe-mfa.ts <file.mfa>');
  process.exit(2);
}

const bytes = readFileSync(target);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const probe = probeMfaHeader(bytes.subarray(0, Math.min(bytes.length, 64 * 1024)));

console.log(`file:   ${target}`);
console.log(`bytes:  ${bytes.length}`);
console.log(`sha256: ${sha256}`);
console.log(`kind:   ${probe.kind}`);
console.log(`head:   ${[...bytes.subarray(0, 32)].map((byte) => byte.toString(16).padStart(2, '0')).join(' ')}`);

if (probe.facts !== null) {
  console.log('header fields read:');
  console.log(`  mfaBuild    = ${probe.facts.mfaBuild}`);
  console.log(`  product     = ${probe.facts.product}`);
  console.log(`  buildVersion= ${probe.facts.buildVersion}`);
  console.log(`  languageId  = ${probe.facts.languageId ?? '(not present)'}`);
  console.log(`  name        = ${probe.facts.name}`);
  console.log(`  bankMarker  = ${probe.facts.bankMarker}`);
  console.log(`  headerBytes = ${probe.facts.headerBytes}`);
}

console.log('issues:');
for (const entry of probe.issues) {
  console.log(`  ${entry.code}: ${issueText(entry, 'ja')}`);
}
if (probe.facts !== null) {
  console.log('\nadd these values to fixtures/manifest.json only after a human confirms them in the editor');
}