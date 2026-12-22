/**
 * Measures one real MFA conversion in Node.
 *
 * Usage: node --expose-gc tools/bench-mfa.ts <file.mfa> [--runs=N]
 *
 * The timings follow the browser worker: the container is read once, then the
 * parsed project is converted (the worker avoids reading the same file twice).
 * Disk I/O is outside the timers. `--runs` repeats the work in one process, so
 * the first run is cold and later runs show the steady-state cost.
 */

import { readFileSync } from 'node:fs';
import { readMfu2 } from '../src/profiles/mfu2.ts';
import { convertMfu2Project } from '../src/convert/pipeline.ts';

const target = process.argv[2];
if (target === undefined) {
  console.error('usage: node tools/bench-mfa.ts <file.mfa> [--runs=N]');
  process.exit(2);
}
const runsArg = process.argv.find((argument) => argument.startsWith('--runs='));
const runs = Math.max(1, Number(runsArg?.slice('--runs='.length) ?? 1) || 1);

const bytes = new Uint8Array(readFileSync(target));
const mib = (value: number): string => (value / (1024 * 1024)).toFixed(1);
const samples: { read: number; convert: number; total: number }[] = [];
let last: Awaited<ReturnType<typeof convertMfu2Project>> | null = null;

for (let run = 0; run < runs; run += 1) {
  const started = performance.now();
  const read = readMfu2(bytes);
  const readMs = performance.now() - started;
  if (read.project === null) {
    console.error('not a readable MFU2 project');
    process.exit(1);
  }
  const convertStarted = performance.now();
  const outcome = await convertMfu2Project(bytes, read.project, { demo: false });
  const convertMs = performance.now() - convertStarted;
  last = outcome;
  samples.push({ read: readMs, convert: convertMs, total: readMs + convertMs });
  console.log(
    `run ${run + 1}: read ${readMs.toFixed(1)} ms, convert ${convertMs.toFixed(1)} ms, total ${(readMs + convertMs).toFixed(1)} ms`,
  );
  if (!outcome.ok) {
    console.error('conversion failed:', JSON.stringify(outcome.issues));
    process.exit(1);
  }
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};
const memory = process.memoryUsage();
const outcome = last;
if (outcome === null || !outcome.ok) process.exit(1);
const issues: Record<string, number> = {};
for (const entry of outcome.issues) issues[entry.code] = (issues[entry.code] ?? 0) + 1;

console.log('');
console.log(`file:        ${target} (${bytes.length} bytes)`);
console.log(`runs:        ${runs}`);
console.log(`median:      total ${median(samples.map((sample) => sample.total)).toFixed(1)} ms`);
console.log(`memory:      rss ${mib(memory.rss)} MiB, heap ${mib(memory.heapUsed)} MiB after conversion`);
console.log(`output:      ${outcome.files.length} files, zip ${outcome.zip.length} bytes`);
console.log(`counts:      ${JSON.stringify(outcome.counts)}`);
console.log(`issues:      ${JSON.stringify(issues)}`);
