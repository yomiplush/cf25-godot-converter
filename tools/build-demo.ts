/**
 * Builds the developer demo into build/demo so the output can be inspected
 * without opening the browser.
 *
 * Usage: node tools/build-demo.ts
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { convertIrDocument } from '../src/convert/pipeline.ts';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'build', 'demo');
const FIXTURE = join(ROOT, 'fixtures', 'demo-project.json');

const text = readFileSync(FIXTURE, 'utf8');
const started = performance.now();
const outcome = await convertIrDocument(text, { demo: true });
const elapsed = performance.now() - started;

if (!outcome.ok) {
  console.error('conversion failed:', JSON.stringify(outcome.issues, null, 2));
  process.exit(1);
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
for (const file of outcome.files) {
  const destination = join(OUT, file.path);
  mkdirSync(join(destination, '..'), { recursive: true });
  writeFileSync(destination, file.bytes);
}
writeFileSync(join(ROOT, 'build', 'demo.zip'), outcome.zip);

console.log(`wrote build/demo and build/demo.zip in ${elapsed.toFixed(0)} ms`);
console.log(`entries: ${outcome.files.length}, zip bytes: ${outcome.zip.length}`);
console.log(`issues: ${outcome.issues.map((entry) => entry.code).join(', ')}`);
console.log(`verification: ${outcome.verification.godot}`);
console.log('open build/demo/game/project.godot from Godot to inspect the result');