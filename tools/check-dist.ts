/**
 * Cloudflare Pages refuses to serve any single asset above 25 MiB, so the build
 * fails here instead of failing at deploy time (design section 8).
 *
 * Usage: node tools/check-dist.ts
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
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

/**
 * Guards the deployment mistake that once shipped the repository root instead of
 * dist/: the served HTML must reference built assets, never the sources.
 */
function checkBuiltArtifact(): string[] {
  const problems: string[] = [];
  const indexPath = join(DIST, 'index.html');
  if (!existsSync(indexPath)) {
    problems.push('dist/index.html is missing');
    return problems;
  }
  const html = readFileSync(indexPath, 'utf8');
  if (/["']\/src\//.test(html)) {
    problems.push('dist/index.html still references /src/ (the build did not run)');
  }
  if (!/["'][^"']*assets\/[^"']+\.js/.test(html)) {
    problems.push('dist/index.html references no built JavaScript asset');
  }
  if (!existsSync(join(DIST, 'boot-guard.js'))) {
    problems.push('dist/boot-guard.js is missing (the boot watchdog would not run)');
  } else if (!/boot-guard\.js/.test(html)) {
    problems.push('dist/index.html does not load the boot watchdog');
  }
  if (!existsSync(join(DIST, '_headers'))) {
    problems.push('dist/_headers is missing (public/ was not copied)');
  } else {
    const headers = readFileSync(join(DIST, '_headers'), 'utf8');
    for (const required of ['Content-Security-Policy', "connect-src 'none'", 'X-Content-Type-Options']) {
      if (!headers.includes(required)) problems.push(`dist/_headers lacks ${required}`);
    }
  }
  return problems;
}

for (const entry of files.map((path) => ({ path: relative(DIST, path), size: statSync(path).size }))) {
  console.log(`${(entry.size / 1024).toFixed(1).padStart(8)} KiB  ${entry.path}`);
}

const artifactProblems = checkBuiltArtifact();
if (artifactProblems.length > 0) {
  console.error('\nthe built artifact is not deployable:');
  for (const problem of artifactProblems) console.error(` - ${problem}`);
  process.exit(1);
}

if (oversized.length > 0) {
  console.error(`\n${oversized.length} file(s) exceed the Pages 25 MiB per-file limit:`);
  for (const entry of oversized) console.error(` - ${entry.path}`);
  process.exit(1);
}

console.log(`\nall ${files.length} files are below the Pages 25 MiB limit`);
console.log('dist/index.html references built assets and dist/_headers carries the CSP');