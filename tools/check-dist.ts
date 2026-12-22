/**
 * Cloudflare Pages refuses to serve any single asset above 25 MiB, so the build
 * fails here instead of failing at deploy time (design section 8).
 *
 * Usage: node tools/check-dist.ts
 */

import { readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const DIST = join(ROOT, 'dist');
const LIMIT = 25 * 1024 * 1024;

function walk(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

let files: string[];
try {
  files = walk(DIST);
} catch {
  console.error('dist/ is missing; run `npm run build` first');
  process.exit(1);
}

const oversized = files
  .map((path) => ({ path: relative(DIST, path), size: statSync(path).size }))
  .filter((entry) => entry.size > LIMIT);

for (const entry of files.map((path) => ({ path: relative(DIST, path), size: statSync(path).size }))) {
  console.log(`${(entry.size / 1024).toFixed(1).padStart(8)} KiB  ${entry.path}`);
}

if (oversized.length > 0) {
  console.error(`\n${oversized.length} file(s) exceed the Pages 25 MiB per-file limit:`);
  for (const entry of oversized) console.error(` - ${entry.path}`);
  process.exit(1);
}

console.log(`\nall ${files.length} files are below the Pages 25 MiB limit`);