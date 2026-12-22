import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateIr } from '../src/ir/validate.ts';
import type { ProjectIR } from '../src/ir/types.ts';

const DEMO_URL = new URL('../fixtures/demo-project.json', import.meta.url);

export function demoDocumentText(): string {
  return readFileSync(fileURLToPath(DEMO_URL), 'utf8');
}

export function demoDocument(): Record<string, unknown> {
  return JSON.parse(demoDocumentText()) as Record<string, unknown>;
}

/** The demo IR after validation; fails loudly so a broken fixture is obvious. */
export function demoIr(): ProjectIR {
  const result = validateIr(demoDocument());
  if (!result.ok || result.ir === null) {
    throw new Error(`fixture is invalid: ${JSON.stringify(result.issues)}`);
  }
  return result.ir;
}