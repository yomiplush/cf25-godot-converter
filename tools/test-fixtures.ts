/**
 * P1 acceptance test: synthetic IR -> ZIP -> unpack -> Godot -> compare.
 *
 * Steps:
 *  1. run the same pipeline the browser worker runs;
 *  2. unpack the produced ZIP with a real ZIP reader into build/fixture;
 *  3. let Godot import the project and instantiate every scene;
 *  4. compare positions, origins, draw order, texture mapping and pixel samples
 *     against the expectations derived from the IR.
 *
 * Godot is a development/CI dependency only; the converter never calls it.
 *
 * Usage: node tools/test-fixtures.ts [--keep]
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js';
import { convertIrDocument } from '../src/convert/pipeline.ts';
import { generateImage } from '../src/convert/png.ts';
import type { SceneExpectation } from '../src/godot/build.ts';
import { validateIr } from '../src/ir/validate.ts';
import type { ProjectIR } from '../src/ir/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const UNPACK_DIR = join(ROOT, 'build', 'fixture');
/** The ZIP root holds game/, report/ and README-ja.md; the Godot project is game/. */
const PROJECT_DIR = join(UNPACK_DIR, 'game');
const FIXTURE_JSON = join(ROOT, 'fixtures', 'demo-project.json');
const VERIFY_SCRIPT_SOURCE = join(ROOT, 'tools', 'godot', 'verify_scene.gd');
const SAMPLE_POINTS: readonly (readonly [number, number])[] = [
  [0, 0],
  [8, 0],
  [0, 8],
  [8, 8],
  [31, 31],
];

interface GodotNode {
  readonly path: string;
  readonly class: string;
  readonly sibling: number;
  readonly visible: boolean;
  readonly position?: readonly [number, number];
  readonly offset?: readonly [number, number];
  readonly markerPosition?: readonly [number, number];
  readonly centered?: boolean;
  readonly texture?: string;
  readonly offsetRight?: number;
  readonly offsetBottom?: number;
  readonly color?: readonly [number, number, number, number];
}

interface GodotDump {
  readonly scenes: Record<string, GodotNode[]>;
  readonly textures: Record<string, { width: number; height: number; samples: number[][] }>;
  readonly errors: string[];
}

function fail(message: string): never {
  console.error(`FAIL ${message}`);
  process.exit(1);
}

function godotBinary(): string {
  const fromEnv = process.env['GODOT'];
  if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv;
  const local = join(process.env['HOME'] ?? '', '.local', 'godot', 'Godot_v4.5.2-stable_linux.x86_64');
  if (existsSync(local)) return local;
  return 'godot';
}

async function unpackZip(zip: Uint8Array, target: string): Promise<string[]> {
  const reader = new ZipReader(new Uint8ArrayReader(zip));
  try {
    const entries = await reader.getEntries();
    const written: string[] = [];
    for (const entry of entries) {
      if (entry.directory === true) continue;
      const bytes = await entry.getData(new Uint8ArrayWriter());
      const destination = join(target, entry.filename);
      mkdirSync(join(destination, '..'), { recursive: true });
      writeFileSync(destination, bytes);
      written.push(entry.filename);
    }
    return written.sort();
  } finally {
    await reader.close();
  }
}

function runGodot(args: string[], label: string): { stdout: string; stderr: string } {
  const binary = godotBinary();
  const result = spawnSync(binary, args, { encoding: 'utf8', timeout: 180000 });
  if (result.error !== undefined) {
    fail(`${label}: could not run Godot (${result.error.message}). Set GODOT to the binary path.`);
  }
  if (result.status !== 0) {
    fail(`${label}: Godot exited with ${String(result.status)}\n${result.stdout}\n${result.stderr}`);
  }
  return { stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function compareVector(
  problems: string[],
  label: string,
  expected: readonly [number, number] | undefined,
  actual: readonly [number, number] | undefined,
): void {
  if (expected === undefined) return;
  if (actual === undefined) {
    problems.push(`${label}: expected position ${expected.join(',')} but the node has none`);
    return;
  }
  if (Math.abs(actual[0] - expected[0]) > 0.001 || Math.abs(actual[1] - expected[1]) > 0.001) {
    problems.push(`${label}: expected (${expected.join(', ')}) but Godot reports (${actual.join(', ')})`);
  }
}

function compareScene(
  problems: string[],
  expectation: SceneExpectation,
  nodes: readonly GodotNode[],
  prefix = '',
): void {
  const byPath = new Map(nodes.map((node) => [node.path, node]));
  for (const expected of expectation.nodes) {
    const path = prefix === '' ? expected.path : `${prefix}/${expected.path}`;
    const actual = byPath.get(path);
    if (actual === undefined) {
      problems.push(`${expectation.scenePath}: missing node ${path}`);
      continue;
    }
    if (actual.class !== expected.type) {
      problems.push(`${path}: expected class ${expected.type} but Godot reports ${actual.class}`);
    }
    // A scene root's index depends on where it was added, so it is not compared.
    if (path.includes('/') && actual.sibling !== expected.siblingIndex) {
      problems.push(`${path}: expected sibling index ${expected.siblingIndex} but Godot has ${actual.sibling}`);
    }
    compareVector(problems, `${path} position`, expected.position, actual.position);
    compareVector(problems, `${path} offset`, expected.offset, actual.offset);
    if (expected.texturePath !== undefined && actual.texture !== expected.texturePath) {
      problems.push(`${path}: expected texture ${expected.texturePath} but Godot loaded ${actual.texture ?? 'none'}`);
    }
  }
}

async function main(): Promise<void> {
  const keep = process.argv.includes('--keep');
  const sourceText = readFileSync(FIXTURE_JSON, 'utf8');
  const validation = validateIr(JSON.parse(sourceText) as unknown);
  if (!validation.ok || validation.ir === null) {
    fail(`fixture is not valid IR: ${JSON.stringify(validation.issues)}`);
  }
  const ir: ProjectIR = validation.ir;

  const conversion = await convertIrDocument(sourceText, { demo: true });
  if (!conversion.ok) fail(`pipeline failed: ${JSON.stringify(conversion.issues)}`);

  rmSync(UNPACK_DIR, { recursive: true, force: true });
  mkdirSync(UNPACK_DIR, { recursive: true });
  const names = await unpackZip(conversion.zip, UNPACK_DIR);
  console.log(`unpacked ${names.length} entries into build/fixture`);

  writeFileSync(join(PROJECT_DIR, 'verify.gd'), readFileSync(VERIFY_SCRIPT_SOURCE, 'utf8'));

  const scenes = [
    'res://main.tscn',
    ...conversion.files
      .filter((file) => file.path.endsWith('.tscn') && file.path !== 'game/main.tscn')
      .map((file) => `res://${file.path.replace(/^game\//, '')}`),
  ];
  const textures = conversion.files
    .filter((file) => file.path.endsWith('.png'))
    .map((file) => `res://${file.path.replace(/^game\//, '')}`);

  writeFileSync(
    join(PROJECT_DIR, 'verify-manifest.json'),
    `${JSON.stringify({ scenes, textures, samplePoints: SAMPLE_POINTS }, null, 2)}\n`,
  );

  console.log('godot --import');
  const imported = runGodot(['--headless', '--path', PROJECT_DIR, '--import'], 'godot import');
  const importProblems = `${imported.stdout}${imported.stderr}`
    .split('\n')
    .filter((line) => /ERROR|SCRIPT ERROR|Cannot open|Failed/.test(line));
  if (importProblems.length > 0) {
    fail(`godot --import reported problems:\n${importProblems.slice(0, 10).join('\n')}`);
  }

  console.log('godot --script res://verify.gd');
  const verified = runGodot(
    ['--headless', '--path', PROJECT_DIR, '--script', 'res://verify.gd'],
    'godot verify',
  );
  const marker = verified.stdout.split('\n').find((line) => line.startsWith('VERIFY_JSON:'));
  if (marker === undefined) {
    fail(`verify script printed no result\n${verified.stdout}\n${verified.stderr}`);
  }
  const dump = JSON.parse(marker.slice('VERIFY_JSON:'.length)) as GodotDump;
  if (dump.errors.length > 0) fail(`Godot reported: ${dump.errors.join('; ')}`);

  const problems: string[] = [];
  for (const expectation of conversion.expectations) {
    const nodes = dump.scenes[expectation.scenePath];
    if (nodes === undefined) {
      problems.push(`${expectation.scenePath}: scene was not loaded`);
      continue;
    }
    compareScene(problems, expectation, nodes);
  }

  // main.tscn must instantiate the start frame with the full hierarchy.
  const startFrame = ir.frames.find((frame) => frame.id === ir.startFrame);
  const startFrameNumber = String(startFrame?.index ?? 0).padStart(4, '0');
  const startExpectation = conversion.expectations.find(
    (expectation) => expectation.scenePath === `res://frames/f_${startFrameNumber}.tscn`,
  );
  const mainNodes = dump.scenes['res://main.tscn'];
  if (mainNodes === undefined) {
    problems.push('res://main.tscn: scene was not loaded');
  } else if (startExpectation !== undefined) {
    compareScene(problems, startExpectation, mainNodes, 'Main');
  }

  // Pixel check through Godot's own importer, not through our decoder.
  const firstAsset = ir.assets[0];
  if (firstAsset === undefined) fail('fixture has no asset');
  const image = generateImage(firstAsset);
  for (const texturePath of textures) {
    const texture = dump.textures[texturePath];
    if (texture === undefined) {
      problems.push(`${texturePath}: texture was not sampled`);
      continue;
    }
    if (texture.width !== image.width || texture.height !== image.height) {
      problems.push(`${texturePath}: expected ${image.width}x${image.height}, got ${texture.width}x${texture.height}`);
    }
    for (const sample of texture.samples) {
      const [x = 0, y = 0, r = 0, g = 0, b = 0, a = 0] = sample;
      const index = (y * image.width + x) * 4;
      const expected = [image.data[index], image.data[index + 1], image.data[index + 2], image.data[index + 3]];
      const actual = [r, g, b, a];
      if (expected.join(',') !== actual.join(',')) {
        problems.push(`${texturePath} pixel (${x},${y}): expected ${expected.join(',')} got ${actual.join(',')}`);
      }
    }
  }

  // A short run proves the main scene starts without script or resource errors.
  console.log('godot --quit-after 5');
  const started = runGodot(['--headless', '--path', PROJECT_DIR, '--quit-after', '5'], 'godot run');
  const runtimeProblems = `${started.stdout}${started.stderr}`
    .split('\n')
    .filter((line) => /ERROR|SCRIPT ERROR|Failed to load/.test(line));
  if (runtimeProblems.length > 0) {
    fail(`starting the project reported problems:\n${runtimeProblems.slice(0, 10).join('\n')}`);
  }

  if (problems.length > 0) {
    console.error(`\n${problems.length} mismatch(es):`);
    for (const problem of problems) console.error(` - ${problem}`);
    process.exit(1);
  }

  console.log(
    `PASS scenes=${conversion.expectations.length + 1} textures=${textures.length} nodes=${Object.values(dump.scenes).reduce((sum, nodes) => sum + nodes.length, 0)} zipBytes=${conversion.zip.length}`,
  );
  if (!keep) rmSync(join(PROJECT_DIR, 'verify.gd'), { force: true });
}

await main();