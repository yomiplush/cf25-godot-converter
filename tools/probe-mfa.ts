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
import { readMfu2 } from '../src/profiles/mfu2.ts';
import { issueText } from '../src/report/messages.ts';

const target = process.argv[2];
if (target === undefined) {
  console.error('usage: node tools/probe-mfa.ts <file.mfa>');
  process.exit(2);
}

const bytes = readFileSync(target);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const read = readMfu2(bytes);
const project = read.project;

console.log(`file:   ${target}`);
console.log(`bytes:  ${bytes.length}`);
console.log(`sha256: ${sha256}`);
console.log(`head:   ${[...bytes.subarray(0, 16)].map((byte) => byte.toString(16).padStart(2, '0')).join(' ')}`);

if (project !== null) {
  console.log('header:');
  console.log(`  name          = ${project.header.name}`);
  console.log(`  version       = ${project.header.version}.${project.header.subVersion}`);
  console.log(`  editor        = ${project.header.editorVersion} build ${project.header.editorBuild}`);
  console.log(`  language      = ${project.header.language}`);
  console.log(`  window        = ${project.app.width}x${project.app.height}`);
  console.log(`  frame rate    = ${project.app.frameRate}`);
  console.log(`  stage reached = ${project.stage}`);
  console.log('content:');
  console.log(`  frames        = ${project.frames.length}`);
  console.log(`  layers        = ${project.frames.reduce((sum, frame) => sum + frame.layers.length, 0)}`);
  console.log(`  images        = ${project.banks.images.length}`);
  console.log(`  sounds/music  = ${project.banks.sounds.length}/${project.banks.music.length}`);
  console.log(`  fonts         = ${project.banks.fonts.length}`);
  for (const font of project.banks.fonts) {
    console.log(`    font ${font.handle}: "${font.faceName}" height ${font.height} weight ${font.weight}`);
  }
  for (const sound of project.banks.sounds) {
    console.log(
      `    sound ${sound.handle}: "${sound.name}" ${sound.data.length} bytes (flags ${sound.flags}${sound.compressedRecord ? ', zlib record' : ''})`,
    );
  }
  for (const music of project.banks.music) {
    console.log(
      `    music ${music.handle}: "${music.name}" ${music.data.length} bytes (flags ${music.flags}${music.compressedRecord ? ', zlib record' : ''})`,
    );
  }
  console.log(`  extensions    = ${project.extensions.length}`);
  console.log(`  globals       = ${project.globals.values.length} values, ${project.globals.strings.length} strings`);
  console.log(
    `  globalEvents  = ${project.globalEvents.events.length} events, ${project.globalEvents.eventObjects.length} shortcuts (${project.globalEvents.tags.join('/') || 'none'})`,
  );
  if (project.unparsed !== null) {
    console.log(`  unparsed      = ${project.unparsed.length} bytes at ${project.unparsed.offset} (${project.unparsed.reason})`);
  }
  for (const frame of project.frames.slice(0, 20)) {
    console.log(`  frame ${frame.handle}: "${frame.name}" ${frame.width}x${frame.height}, ${frame.layers.length} layers`);
  }
} else {
  console.log('not a documented MFU2 container');
}

console.log('issues:');
for (const entry of read.issues) {
  console.log(`  ${entry.code}: ${issueText(entry, 'ja')}`);
}
if (project !== null) {
  console.log('\nnote: event programs are read but not executed; their raw bytes are preserved for game/custom/events/');
}
