import { readFileSync } from 'node:fs';
import { convertMfu2Document } from './src/convert/pipeline.ts';

const path = process.argv[2] as string;
const bytes = new Uint8Array(readFileSync(path));
const started = performance.now();
const outcome = await convertMfu2Document(bytes, { demo: false });
const elapsed = Math.round(performance.now() - started);
if (!outcome.ok) {
  console.log('FAILED', JSON.stringify(outcome.issues, null, 1));
  process.exit(1);
}
console.log(`ok partial=${outcome.partial} frames=${outcome.counts.frames} defs=${outcome.counts.definitions} inst=${outcome.counts.instances} assets=${outcome.counts.assets} zip=${outcome.zip.length}B in ${elapsed}ms`);
console.log('issues:', outcome.issues.map((i) => `${i.code}${i.params ? ':' + JSON.stringify(i.params) : ''}`).join('\n  '));
