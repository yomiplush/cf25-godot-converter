/**
 * Acceptance test for generated Godot projects.
 *
 * Cases:
 *  - the developer demo (synthetic IR);
 *  - a synthetic MFU2 container built from the format documentation;
 *  - optionally a real `.mfa` (pass `--real=<path>` or set CF25_REAL_MFA).
 *
 * Each case runs the same pipeline the browser runs, unpacks the produced ZIP
 * with a real ZIP reader, lets Godot import and instantiate every scene, and
 * compares positions, origins, draw order, texture mapping, pixel samples and a
 * short startup run against expectations derived from the IR.
 *
 * Godot is a development/CI dependency only; the converter never calls it.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { convertIrDocument, convertMfu2Document, type ConversionOutcome } from '../src/convert/pipeline.ts';
import { generateImage } from '../src/convert/png.ts';
import type { SceneExpectation } from '../src/godot/build.ts';
import { validateIr } from '../src/ir/validate.ts';
import type { ProjectIR } from '../src/ir/types.ts';
import {
  buildSyntheticAudioEventArea,
  buildSyntheticEventArea,
  buildSyntheticGlobalEventArea,
  buildSyntheticMfu2,
  syntheticTestJpeg,
  syntheticTestWav,
} from '../src/profiles/synthetic-mfu2.ts';
import type { RuntimeMenuItem } from '../src/godot/menu-data.ts';

const ROOT = resolve(import.meta.dirname, '..');
const FIXTURE_JSON = join(ROOT, 'fixtures', 'demo-project.json');
const VERIFY_SCRIPT_SOURCE = join(ROOT, 'tools', 'godot', 'verify_scene.gd');
const VERIFY_EVENTS_SOURCE = join(ROOT, 'tools', 'godot', 'verify_events.gd');
const EVENT_FIXTURE_JSON = join(ROOT, 'fixtures', 'event-project.json');
const EVENT_FEATURES_JSON = join(ROOT, 'fixtures', 'event-features.json');
const SAMPLE_POINTS: readonly (readonly [number, number])[] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [3, 3],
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
  readonly spriteFrames?: {
    readonly animation: string;
    readonly frame: number;
    readonly animations: readonly {
      readonly name: string;
      readonly frameCount: number;
      readonly speed: number;
      readonly loop: boolean;
      readonly textures: readonly string[];
    }[];
  };
  readonly label?: {
    readonly text: string;
    readonly fontSize: number;
    readonly horizontalAlignment: number;
    readonly verticalAlignment: number;
    readonly color: readonly [number, number, number];
    readonly fontClass: string;
    readonly fontNames?: readonly string[];
    readonly fontItalic?: boolean;
    readonly fontWeight?: number;
  };
  readonly buttonText?: string;
  readonly color?: readonly [number, number, number, number];
  readonly offsetRight?: number;
  readonly offsetBottom?: number;
  readonly menuBar?: GodotMenuBar;
}

interface GodotMenuItem {
  readonly text: string;
  readonly id: number;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly separator: boolean;
  readonly accelerator: number;
  readonly icon?: boolean;
  readonly submenu?: string;
  readonly children?: readonly GodotMenuItem[];
}

interface GodotMenuBar {
  readonly menus: readonly {
    readonly title: string;
    readonly disabled: boolean;
    readonly items: readonly GodotMenuItem[];
  }[];
  readonly mnemonics?: readonly string[];
}

interface GodotDump {
  readonly scenes: Record<string, GodotNode[]>;
  readonly textures: Record<string, { width: number; height: number; samples: number[][] }>;
  readonly audio: Record<string, { class: string; length: number }>;
  readonly errors: string[];
}

const MENU_ACCEL_CTRL = 268435456;
const MENU_ACCEL_ALT = 67108864;
const MENU_ACCEL_SHIFT = 33554432;

function expectedMenuAccelerator(item: RuntimeMenuItem): number {
  const accelerator = item.accelerator;
  if (accelerator === undefined) return 0;
  return (
    accelerator.key |
    (accelerator.ctrl ? MENU_ACCEL_CTRL : 0) |
    (accelerator.alt ? MENU_ACCEL_ALT : 0) |
    (accelerator.shift ? MENU_ACCEL_SHIFT : 0)
  );
}

function compareMenuItems(
  problems: string[],
  label: string,
  actual: readonly GodotMenuItem[],
  expected: readonly RuntimeMenuItem[],
): void {
  if (actual.length !== expected.length) {
    problems.push(
      `${label}: expected ${expected.length} menu item(s), Godot has ${actual.length}`,
    );
    return;
  }
  for (const [index, wanted] of expected.entries()) {
    const found = actual[index];
    if (found === undefined) continue;
    const path = `${label}/item${index + 1}`;
    if (wanted.separator === true) {
      if (!found.separator) problems.push(`${path}: expected a separator`);
      continue;
    }
    if (found.separator) {
      problems.push(`${path}: unexpected separator`);
      continue;
    }
    if (found.text !== (wanted.label ?? '')) {
      problems.push(
        `${path}: expected text ${JSON.stringify(wanted.label ?? '')}, got ${JSON.stringify(found.text)}`,
      );
    }
    if ((wanted.disabled === true) !== found.disabled) {
      problems.push(
        `${path}: expected disabled=${String(wanted.disabled === true)} but Godot reports ${String(found.disabled)}`,
      );
    }
    if (wanted.children !== undefined && wanted.children.length > 0) {
      if (found.submenu === undefined) {
        problems.push(`${path}: expected a submenu`);
      } else {
        compareMenuItems(problems, path, found.children ?? [], wanted.children);
      }
      continue;
    }
    if (wanted.id !== undefined && found.id !== wanted.id) {
      problems.push(`${path}: expected id ${wanted.id}, got ${found.id}`);
    }
    if ((wanted.checked === true) !== found.checked) {
      problems.push(
        `${path}: expected checked=${String(wanted.checked === true)} but Godot reports ${String(found.checked)}`,
      );
    }
    const accelerator = expectedMenuAccelerator(wanted);
    if (found.accelerator !== accelerator) {
      problems.push(
        `${path}: expected accelerator ${accelerator}, got ${found.accelerator}`,
      );
    }
    if ((wanted.icon !== undefined) !== (found.icon === true)) {
      problems.push(
        `${path}: expected icon=${String(wanted.icon !== undefined)} but Godot reports ${String(found.icon === true)}`,
      );
    }
  }
}

function compareMenuBar(
  problems: string[],
  label: string,
  actual: GodotMenuBar,
  expected: readonly RuntimeMenuItem[],
): void {
  if (actual.menus.length !== expected.length) {
    problems.push(
      `${label}: expected ${expected.length} top-level menu(s), Godot has ${actual.menus.length}`,
    );
    return;
  }
  for (const [index, wanted] of expected.entries()) {
    const found = actual.menus[index];
    if (found === undefined) continue;
    const path = `${label}/menu${index + 1}`;
    if (found.title !== (wanted.label ?? '')) {
      problems.push(
        `${path}: expected title ${JSON.stringify(wanted.label ?? '')}, got ${JSON.stringify(found.title)}`,
      );
    }
    if ((wanted.disabled === true) !== found.disabled) {
      problems.push(
        `${path}: expected disabled=${String(wanted.disabled === true)} but Godot reports ${String(found.disabled)}`,
      );
    }
    compareMenuItems(problems, path, found.items, wanted.children ?? []);
  }
  const expectedMnemonics = expected
    .filter((item) => item.mnemonic !== undefined && item.disabled !== true)
    .map((item) => item.mnemonic);
  if (JSON.stringify(actual.mnemonics ?? []) !== JSON.stringify(expectedMnemonics)) {
    problems.push(
      `${label}: expected menu mnemonics ${JSON.stringify(expectedMnemonics)}, got ${JSON.stringify(actual.mnemonics ?? [])}`,
    );
  }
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
  const result = spawnSync(godotBinary(), args, { encoding: 'utf8', timeout: 180000 });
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
    if (expected.centered !== undefined && actual.centered !== expected.centered) {
      problems.push(`${path}: expected centered=${String(expected.centered)} but Godot reports ${String(actual.centered)}`);
    }
    if (expected.texturePath !== undefined && actual.texture !== expected.texturePath) {
      problems.push(`${path}: expected texture ${expected.texturePath} but Godot loaded ${actual.texture ?? 'none'}`);
    }
    if (expected.label !== undefined) {
      const label = actual.label;
      if (label === undefined) {
        problems.push(`${path}: expected Label facts but Godot reported none`);
      } else {
        if (label.text !== expected.label.text) {
          problems.push(`${path}: expected Label text ${JSON.stringify(expected.label.text)} but Godot has ${JSON.stringify(label.text)}`);
        }
        if (label.fontSize !== expected.label.fontSize) {
          problems.push(`${path}: expected Label font size ${expected.label.fontSize} but Godot reports ${label.fontSize}`);
        }
        if (label.horizontalAlignment !== expected.label.horizontalAlignment) {
          problems.push(
            `${path}: expected horizontal_alignment ${expected.label.horizontalAlignment} but Godot reports ${label.horizontalAlignment}`,
          );
        }
        if (label.verticalAlignment !== expected.label.verticalAlignment) {
          problems.push(
            `${path}: expected vertical_alignment ${expected.label.verticalAlignment} but Godot reports ${label.verticalAlignment}`,
          );
        }
        for (const [channel, name] of ['r', 'g', 'b'].entries()) {
          if (Math.abs(label.color[channel]! - expected.label.color[channel]!) > 0.01) {
            problems.push(
              `${path}: expected Label colour ${name}=${expected.label.color[channel]} but Godot reports ${label.color[channel]}`,
            );
          }
        }
        if (expected.label.fontFace !== undefined) {
          if (label.fontClass !== 'SystemFont') {
            problems.push(`${path}: expected a SystemFont but Godot loaded ${label.fontClass}`);
          }
          if ((label.fontNames ?? []).join(',') !== expected.label.fontFace) {
            problems.push(
              `${path}: expected font_names=[${expected.label.fontFace}] but Godot reports [${(label.fontNames ?? []).join(', ')}]`,
            );
          }
          if (expected.label.fontWeight !== undefined && label.fontWeight !== expected.label.fontWeight) {
            problems.push(
              `${path}: expected font weight ${expected.label.fontWeight} but Godot reports ${String(label.fontWeight)}`,
            );
          }
          if (expected.label.fontItalic !== undefined && label.fontItalic !== expected.label.fontItalic) {
            problems.push(
              `${path}: expected font italic=${String(expected.label.fontItalic)} but Godot reports ${String(label.fontItalic)}`,
            );
          }
        }
      }
    }
    if (expected.buttonText !== undefined && actual.buttonText !== expected.buttonText) {
      problems.push(
        `${path}: expected Button text ${JSON.stringify(expected.buttonText)} but Godot has ${JSON.stringify(actual.buttonText ?? '')}`,
      );
    }
    if (expected.color !== undefined) {
      const color = actual.color;
      if (color === undefined) {
        problems.push(`${path}: expected ColorRect colour but Godot reported none`);
      } else {
        for (const [channel, name] of ['r', 'g', 'b', 'a'].entries()) {
          if (Math.abs(color[channel]! - expected.color[channel]!) > 0.01) {
            problems.push(
              `${path}: expected ColorRect colour ${name}=${expected.color[channel]} but Godot reports ${color[channel]}`,
            );
          }
        }
      }
    }
    if (expected.rectSize !== undefined) {
      if (
        actual.offsetRight === undefined ||
        actual.offsetBottom === undefined ||
        Math.abs(actual.offsetRight - expected.rectSize[0]) > 0.01 ||
        Math.abs(actual.offsetBottom - expected.rectSize[1]) > 0.01
      ) {
        problems.push(
          `${path}: expected control size ${expected.rectSize.join('x')} but Godot reports ${String(actual.offsetRight)}x${String(actual.offsetBottom)}`,
        );
      }
    }
    if (expected.spriteFrames !== undefined) {
      const frames = actual.spriteFrames;
      if (frames === undefined) {
        problems.push(`${path}: expected AnimatedSprite2D/SpriteFrames data but Godot reported none`);
        continue;
      }
      if (frames.animation !== expected.spriteFrames.initialAnimation) {
        problems.push(
          `${path}: expected initial animation ${expected.spriteFrames.initialAnimation} but Godot reports ${frames.animation}`,
        );
      }
      if (frames.frame !== expected.spriteFrames.initialFrame) {
        problems.push(
          `${path}: expected initial frame ${expected.spriteFrames.initialFrame} but Godot reports ${frames.frame}`,
        );
      }
      // Godot stores SpriteFrames animations in a name-sorted map, so only the
      // set of names is stable; frame order inside each animation is not.
      const expectedNames = expected.spriteFrames.animations
        .map((animation) => animation.name)
        .sort();
      const actualNames = frames.animations.map((animation) => animation.name).sort();
      if (expectedNames.join('\n') !== actualNames.join('\n')) {
        problems.push(
          `${path}: expected SpriteFrames animations [${expectedNames.join(', ')}] but Godot loaded [${actualNames.join(', ')}]`,
        );
      }
      for (const expectedAnimation of expected.spriteFrames.animations) {
        const actualAnimation = frames.animations.find((animation) => animation.name === expectedAnimation.name);
        if (actualAnimation === undefined) continue;
        if (actualAnimation.frameCount !== expectedAnimation.textures.length) {
          problems.push(
            `${path}/${expectedAnimation.name}: expected ${expectedAnimation.textures.length} frame(s) but Godot reports ${actualAnimation.frameCount}`,
          );
        }
        if (Math.abs(actualAnimation.speed - expectedAnimation.fps) > 0.001) {
          problems.push(
            `${path}/${expectedAnimation.name}: expected speed ${expectedAnimation.fps} but Godot reports ${actualAnimation.speed}`,
          );
        }
        if (actualAnimation.loop !== expectedAnimation.loop) {
          problems.push(
            `${path}/${expectedAnimation.name}: expected loop=${String(expectedAnimation.loop)} but Godot reports ${String(actualAnimation.loop)}`,
          );
        }
        if (actualAnimation.textures.join('\n') !== expectedAnimation.textures.join('\n')) {
          problems.push(
            `${path}/${expectedAnimation.name}: textures ${actualAnimation.textures.join(', ')} do not match the IR order`,
          );
        }
      }
    }
  }
}

interface RuntimeStateExpectation {
  readonly instanceId: string;
  readonly alive?: boolean;
  readonly vars?: Readonly<Record<string, number>>;
  readonly flags?: number;
  readonly direction?: number;
  readonly forcedDirection?: number;
  readonly animation?: number;
  readonly animationName?: string;
  readonly frame?: number;
  readonly counter?: number;
  readonly angle?: number;
  readonly position?: readonly [number, number];
  readonly labelText?: string;
  readonly labelColor?: readonly [number, number, number];
}

interface RuntimeInfoExpectation {
  readonly requestedFrame?: number;
  readonly displayCenter?: readonly [number, number];
  readonly globalsValues?: readonly number[];
  readonly globalsStrings?: readonly string[];
  readonly mouseMode?: number;
  readonly questionAnswer?: number;
  readonly playerControls?: readonly { readonly controlType: number; readonly keys: readonly number[] }[];
  readonly inputEnabled?: readonly boolean[];
  readonly playerNames?: readonly string[];
  readonly windowRequests?: readonly { readonly kind: string; readonly value: number }[];
  readonly externalRequests?: readonly {
    readonly kind: string;
    readonly value: string;
    readonly arguments?: string;
    readonly windowMode?: number;
  }[];
  readonly menu?: {
    readonly checked: readonly number[];
    readonly disabled: readonly number[];
    readonly visible: boolean;
  };
}

interface AcceptanceCase {
  readonly label: string;
  readonly outcome: Extract<ConversionOutcome, { ok: true }>;
  readonly pixelReference?: { readonly ir: ProjectIR; readonly assetIndex: number };
  readonly runtimeExpectation?: readonly RuntimeStateExpectation[];
  readonly runtimeInfoExpectation?: RuntimeInfoExpectation;
  /** Let GOLEVEL really switch scenes; the verification reads the target frame. */
  readonly allowSceneSwitch?: boolean;
  /** Select this menu command through the generated PopupMenu signal. */
  readonly menuCommand?: number;
  /** Open a top-level menu through its Alt mnemonic after the run. */
  readonly menuMnemonic?: string;
  readonly audioExpectation?: readonly { readonly kind: string; readonly path: string }[];
  readonly textureExpectations?: readonly {
    readonly texturePath: string;
    readonly width: number;
    readonly height: number;
    readonly pixels?: readonly {
      readonly x: number;
      readonly y: number;
      readonly rgba: readonly [number, number, number, number];
    }[];
  }[];
}

async function accept(testCase: AcceptanceCase): Promise<string> {
  const { label, outcome } = testCase;
  const unpackDir = join(ROOT, 'build', `fixture-${label}`);
  const projectDir = join(unpackDir, 'game');

  rmSync(unpackDir, { recursive: true, force: true });
  mkdirSync(unpackDir, { recursive: true });
  const names = await unpackZip(outcome.zip, unpackDir);
  writeFileSync(join(projectDir, 'verify.gd'), readFileSync(VERIFY_SCRIPT_SOURCE, 'utf8'));

  const scenes = [
    'res://main.tscn',
    ...outcome.files
      .filter((file) => file.path.endsWith('.tscn') && file.path !== 'game/main.tscn')
      .map((file) => `res://${file.path.replace(/^game\//, '')}`),
  ];
  const textures = outcome.files
    .filter((file) => file.path.endsWith('.png') || file.path.endsWith('.jpg'))
    .map((file) => `res://${file.path.replace(/^game\//, '')}`);
  const audio = outcome.files
    .filter((file) => file.path.endsWith('.wav') || file.path.endsWith('.ogg'))
    .map((file) => `res://${file.path.replace(/^game\//, '')}`);

  writeFileSync(
    join(projectDir, 'verify-manifest.json'),
    `${JSON.stringify({ scenes, textures, audio, samplePoints: SAMPLE_POINTS }, null, 2)}\n`,
  );

  const imported = runGodot(['--headless', '--path', projectDir, '--import'], `${label}: godot import`);
  const importProblems = `${imported.stdout}${imported.stderr}`
    .split('\n')
    .filter((line) => /ERROR|SCRIPT ERROR|Cannot open|Failed/.test(line));
  if (importProblems.length > 0) {
    fail(`${label}: godot --import reported problems:\n${importProblems.slice(0, 10).join('\n')}`);
  }

  const verified = runGodot(
    ['--headless', '--path', projectDir, '--script', 'res://verify.gd'],
    `${label}: godot verify`,
  );
  const marker = verified.stdout.split('\n').find((line) => line.startsWith('VERIFY_JSON:'));
  if (marker === undefined) fail(`${label}: verify script printed no result\n${verified.stdout}\n${verified.stderr}`);
  const dump = JSON.parse(marker.slice('VERIFY_JSON:'.length)) as GodotDump;
  if (dump.errors.length > 0) fail(`${label}: Godot reported: ${dump.errors.join('; ')}`);

  const problems: string[] = [];
  for (const expectation of outcome.expectations) {
    const nodes = dump.scenes[expectation.scenePath];
    if (nodes === undefined) {
      problems.push(`${expectation.scenePath}: scene was not loaded`);
      continue;
    }
    compareScene(problems, expectation, nodes);
  }

  const mainNodes = dump.scenes['res://main.tscn'];
  if (mainNodes === undefined) {
    problems.push('res://main.tscn: scene was not loaded');
  }

  const menuFile = outcome.files.find((file) => file.path === 'game/custom/ui/menu.json');
  if (menuFile !== undefined) {
    const menuData = JSON.parse(new TextDecoder().decode(menuFile.bytes)) as {
      readonly items: readonly RuntimeMenuItem[];
    };
    for (const [scenePath, nodes] of Object.entries(dump.scenes)) {
      for (const node of nodes) {
        if (node.menuBar === undefined) continue;
        compareMenuBar(problems, `${scenePath} ${node.path}`, node.menuBar, menuData.items);
      }
    }
  }

  if (testCase.pixelReference !== undefined) {
    const asset = testCase.pixelReference.ir.assets[testCase.pixelReference.assetIndex];
    if (asset !== undefined && asset.kind === 'image') {
      const image = generateImage(asset);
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
          if (expected.join(',') !== [r, g, b, a].join(',')) {
            problems.push(`${texturePath} pixel (${x},${y}): expected ${expected.join(',')} got ${[r, g, b, a].join(',')}`);
          }
        }
      }
    }
  }

  for (const expectation of testCase.textureExpectations ?? []) {
    const texture = dump.textures[expectation.texturePath];
    if (texture === undefined) {
      problems.push(`${expectation.texturePath}: texture was not sampled`);
      continue;
    }
    if (texture.width !== expectation.width || texture.height !== expectation.height) {
      problems.push(
        `${expectation.texturePath}: expected ${expectation.width}x${expectation.height}, got ${texture.width}x${texture.height}`,
      );
    }
    for (const expected of expectation.pixels ?? []) {
      const sample = texture.samples.find(
        (entry) => entry[0] === expected.x && entry[1] === expected.y,
      );
      if (sample === undefined) {
        problems.push(
          `${expectation.texturePath}: sample (${expected.x},${expected.y}) was not collected`,
        );
        continue;
      }
      const actual = sample.slice(2, 6);
      if (actual.join(',') !== expected.rgba.join(',')) {
        problems.push(
          `${expectation.texturePath} pixel (${expected.x},${expected.y}): expected ${expected.rgba.join(',')} got ${actual.join(',')}`,
        );
      }
    }
  }

  const eventData = outcome.files.find((file) => file.path === 'game/custom/events/events.json');
  const runtimeScript = outcome.files.find((file) => file.path === 'game/runtime/event_runtime.gd');
  let runtimeSummary = 'events=0';
  let runtimeChecked = false;
  if (eventData !== undefined) {
    if (runtimeScript === undefined) {
      problems.push('events.json was emitted without runtime/event_runtime.gd');
    }
    const parsedEvents = JSON.parse(new TextDecoder().decode(eventData.bytes)) as {
      frames?: unknown[];
    };
    const frames = Array.isArray(parsedEvents.frames) ? parsedEvents.frames : [];
    if (frames.length === 0) problems.push('events.json contains no runtime frames');
    writeFileSync(join(projectDir, 'verify_events.gd'), readFileSync(VERIFY_EVENTS_SOURCE, 'utf8'));
    const eventArguments: string[] = [];
    if (testCase.allowSceneSwitch === true) eventArguments.push('--allow-scene-switch');
    if (testCase.menuCommand !== undefined) {
      eventArguments.push(`--menu-command=${testCase.menuCommand}`);
    }
    if (testCase.menuMnemonic !== undefined) {
      eventArguments.push(`--menu-mnemonic=${testCase.menuMnemonic}`);
    }
    const eventRun = runGodot(
      [
        '--headless',
        '--path',
        projectDir,
        '--script',
        'res://verify_events.gd',
        ...(eventArguments.length === 0 ? [] : ['--', ...eventArguments]),
      ],
      `${label}: godot event runtime`,
    );
    const runtimeProblems = `${eventRun.stdout}${eventRun.stderr}`
      .split('\n')
      .filter((line) => /ERROR|SCRIPT ERROR|Failed to load|Parse Error/.test(line));
    if (runtimeProblems.length > 0) {
      fail(`${label}: event runtime reported problems:\n${runtimeProblems.slice(0, 10).join('\n')}`);
    }
    const eventMarker = eventRun.stdout.split('\n').find((line) => line.startsWith('EVENT_VERIFY_JSON:'));
    if (eventMarker === undefined) {
      fail(`${label}: event verify script printed no result\n${eventRun.stdout}\n${eventRun.stderr}`);
    }
    const eventDump = JSON.parse(eventMarker.slice('EVENT_VERIFY_JSON:'.length)) as {
      errors: string[];
      runtimes: {
        frame: string;
        state: Record<string, Record<string, unknown>>;
        audio?: {
          plays?: { kind?: string; audioPath?: string; started?: boolean; error?: string }[];
          errors?: string[];
        };
        info?: {
          requestedFrame?: number;
          displayCenter?: unknown;
          globals?: { values?: unknown; strings?: unknown };
          mouseMode?: number;
          playerControls?: unknown;
          inputEnabled?: unknown;
          playerNames?: unknown;
          windowRequests?: unknown;
          externalRequests?: unknown;
          menu?: {
            checked?: unknown;
            disabled?: unknown;
            visible?: unknown;
          };
        };
      }[];
    };
    if (eventDump.errors.length > 0) {
      fail(`${label}: event runtime reported: ${eventDump.errors.join('; ')}`);
    }
    const states = new Map<string, Record<string, unknown>>();
    const runtimeInfos: NonNullable<(typeof eventDump.runtimes)[number]['info']>[] = [];
    const audioPlays: { kind: string; path: string; started: boolean }[] = [];
    for (const runtime of eventDump.runtimes) {
      if (runtime.info !== undefined) runtimeInfos.push(runtime.info);
      for (const [instanceId, state] of Object.entries(runtime.state)) {
        states.set(instanceId, state);
      }
      for (const audioError of runtime.audio?.errors ?? []) {
        problems.push(`runtime audio error: ${audioError}`);
      }
      for (const play of runtime.audio?.plays ?? []) {
        if (play.error !== undefined) {
          problems.push(`runtime audio play failed: ${play.error}`);
          continue;
        }
        audioPlays.push({
          kind: String(play.kind ?? ''),
          path: String(play.audioPath ?? ''),
          started: play.started === true,
        });
      }
    }
    for (const expectedAudio of testCase.audioExpectation ?? []) {
      const match = audioPlays.find(
        (play) => play.kind === expectedAudio.kind && play.path === expectedAudio.path,
      );
      if (match === undefined) {
        problems.push(
          `runtime did not play ${expectedAudio.kind} for ${expectedAudio.path} (observed: ${audioPlays
            .map((play) => `${play.kind}:${play.path}`)
            .join(', ') || 'none'})`,
        );
      } else if (!match.started) {
        problems.push(`runtime ${expectedAudio.kind} for ${expectedAudio.path} did not start`);
      }
    }
    for (const expected of testCase.runtimeExpectation ?? []) {
      const actual = states.get(expected.instanceId);
      if (actual === undefined) {
        problems.push(`runtime state missing instance ${expected.instanceId}`);
        continue;
      }
      for (const [index, value] of Object.entries(expected.vars ?? {})) {
        const actualVars = actual['vars'] as Record<string, unknown> | undefined;
        if (Number(actualVars?.[index]) !== value) {
          problems.push(`${expected.instanceId} variable ${index}: expected ${value}, got ${String(actualVars?.[index])}`);
        }
      }
      if (expected.flags !== undefined && Number(actual['flags']) !== expected.flags) {
        problems.push(`${expected.instanceId} flags: expected ${expected.flags}, got ${String(actual['flags'])}`);
      }
      if (expected.direction !== undefined && Number(actual['direction']) !== expected.direction) {
        problems.push(`${expected.instanceId} direction: expected ${expected.direction}, got ${String(actual['direction'])}`);
      }
      if (
        expected.forcedDirection !== undefined &&
        Number(actual['forcedDirection']) !== expected.forcedDirection
      ) {
        problems.push(
          `${expected.instanceId} forcedDirection: expected ${expected.forcedDirection}, got ${String(actual['forcedDirection'])}`,
        );
      }
      if (expected.animation !== undefined && Number(actual['animation']) !== expected.animation) {
        problems.push(
          `${expected.instanceId} animation: expected ${expected.animation}, got ${String(actual['animation'])}`,
        );
      }
      if (
        expected.animationName !== undefined &&
        String(actual['animationName']) !== expected.animationName
      ) {
        problems.push(
          `${expected.instanceId} animationName: expected ${expected.animationName}, got ${String(actual['animationName'])}`,
        );
      }
      if (expected.frame !== undefined && Number(actual['frame']) !== expected.frame) {
        problems.push(`${expected.instanceId} frame: expected ${expected.frame}, got ${String(actual['frame'])}`);
      }
      if (expected.counter !== undefined && Number(actual['counter']) !== expected.counter) {
        problems.push(`${expected.instanceId} counter: expected ${expected.counter}, got ${String(actual['counter'])}`);
      }
      if (expected.alive !== undefined && Boolean(actual['alive']) !== expected.alive) {
        problems.push(
          `${expected.instanceId} alive: expected ${String(expected.alive)}, got ${String(actual['alive'])}`,
        );
      }
      if (expected.angle !== undefined) {
        const actualAngle = Number(actual['angle']);
        if (Math.abs(actualAngle - expected.angle) > 0.001) {
          problems.push(
            `${expected.instanceId} angle: expected ${expected.angle}, got ${String(actual['angle'])}`,
          );
        }
      }
      if (expected.position !== undefined) {
        const position = Array.isArray(actual['position']) ? (actual['position'] as unknown[]) : [];
        if (
          Number(position[0]) !== expected.position[0] ||
          Number(position[1]) !== expected.position[1]
        ) {
          problems.push(
            `${expected.instanceId} position: expected ${expected.position.join(',')}, got ${position.join(',')}`,
          );
        }
      }
      if (expected.labelText !== undefined && String(actual['labelText']) !== expected.labelText) {
        problems.push(
          `${expected.instanceId} labelText: expected ${JSON.stringify(expected.labelText)}, got ${JSON.stringify(actual['labelText'])}`,
        );
      }
      if (expected.labelColor !== undefined) {
        const color = Array.isArray(actual['labelColor']) ? (actual['labelColor'] as unknown[]) : [];
        if (
          Number(color[0]) !== expected.labelColor[0] ||
          Number(color[1]) !== expected.labelColor[1] ||
          Number(color[2]) !== expected.labelColor[2]
        ) {
          problems.push(
            `${expected.instanceId} labelColor: expected ${expected.labelColor.join(',')}, got ${color.join(',')}`,
          );
        }
      }
    }
    const infoExpectation = testCase.runtimeInfoExpectation;
    if (infoExpectation !== undefined) {
      const info = runtimeInfos[0] ?? {};
      if (
        infoExpectation.requestedFrame !== undefined &&
        Number(info.requestedFrame) !== infoExpectation.requestedFrame
      ) {
        problems.push(
          `runtime requested frame: expected ${infoExpectation.requestedFrame}, got ${String(info.requestedFrame)}`,
        );
      }
      if (infoExpectation.displayCenter !== undefined) {
        const center = Array.isArray(info.displayCenter) ? info.displayCenter : [];
        const expectedCenter = infoExpectation.displayCenter;
        if (
          Number(center[0]) !== expectedCenter[0] ||
          Number(center[1]) !== expectedCenter[1]
        ) {
          problems.push(
            `runtime display center: expected ${expectedCenter.join(',')}, got ${center.join(',')}`,
          );
        }
      }
      if (infoExpectation.globalsValues !== undefined) {
        const values = Array.isArray(info.globals?.values) ? info.globals.values : [];
        if (
          values.length !== infoExpectation.globalsValues.length ||
          infoExpectation.globalsValues.some((value, index) => Number(values[index]) !== value)
        ) {
          problems.push(
            `runtime global values: expected ${infoExpectation.globalsValues.join(',')}, got ${values.join(',')}`,
          );
        }
      }
      if (infoExpectation.globalsStrings !== undefined) {
        const strings = Array.isArray(info.globals?.strings) ? info.globals.strings : [];
        if (
          strings.length !== infoExpectation.globalsStrings.length ||
          infoExpectation.globalsStrings.some((value, index) => String(strings[index]) !== value)
        ) {
          problems.push(
            `runtime global strings: expected ${infoExpectation.globalsStrings.join(',')}, got ${strings.join(',')}`,
          );
        }
      }
      if (infoExpectation.mouseMode !== undefined && Number(info.mouseMode) !== infoExpectation.mouseMode) {
        problems.push(
          `runtime mouse mode: expected ${infoExpectation.mouseMode}, got ${String(info.mouseMode)}`,
        );
      }
      if (infoExpectation.playerControls !== undefined) {
        if (JSON.stringify(info.playerControls) !== JSON.stringify(infoExpectation.playerControls)) {
          problems.push(
            `runtime player controls: expected ${JSON.stringify(infoExpectation.playerControls)}, got ${JSON.stringify(info.playerControls)}`,
          );
        }
      }
      if (infoExpectation.inputEnabled !== undefined) {
        if (JSON.stringify(info.inputEnabled) !== JSON.stringify(infoExpectation.inputEnabled)) {
          problems.push(
            `runtime input mask: expected ${JSON.stringify(infoExpectation.inputEnabled)}, got ${JSON.stringify(info.inputEnabled)}`,
          );
        }
      }
      if (infoExpectation.playerNames !== undefined) {
        if (JSON.stringify(info.playerNames) !== JSON.stringify(infoExpectation.playerNames)) {
          problems.push(
            `runtime player names: expected ${JSON.stringify(infoExpectation.playerNames)}, got ${JSON.stringify(info.playerNames)}`,
          );
        }
      }
      if (infoExpectation.windowRequests !== undefined) {
        if (JSON.stringify(info.windowRequests) !== JSON.stringify(infoExpectation.windowRequests)) {
          problems.push(
            `runtime window requests: expected ${JSON.stringify(infoExpectation.windowRequests)}, got ${JSON.stringify(info.windowRequests)}`,
          );
        }
      }
      if (infoExpectation.externalRequests !== undefined) {
        const normalizeRequest = (entry: Record<string, unknown>) => ({
          kind: String(entry['kind'] ?? ''),
          value: String(entry['value'] ?? ''),
          ...(entry['arguments'] === undefined
            ? {}
            : { arguments: String(entry['arguments']) }),
          ...(entry['windowMode'] === undefined
            ? {}
            : { windowMode: Number(entry['windowMode']) }),
        });
        const actualRequests = Array.isArray(info.externalRequests)
          ? info.externalRequests.map((entry) => normalizeRequest(entry as Record<string, unknown>))
          : [];
        if (
          JSON.stringify(actualRequests) !==
          JSON.stringify(infoExpectation.externalRequests.map((entry) => normalizeRequest(entry)))
        ) {
          problems.push(
            `runtime external requests: expected ${JSON.stringify(infoExpectation.externalRequests)}, got ${JSON.stringify(info.externalRequests)}`,
          );
        }
      }
      if (infoExpectation.menu !== undefined) {
        const actualMenu = info.menu ?? {};
        if (JSON.stringify(actualMenu.checked) !== JSON.stringify(infoExpectation.menu.checked)) {
          problems.push(
            `runtime menu checked ids: expected ${JSON.stringify(infoExpectation.menu.checked)}, got ${JSON.stringify(actualMenu.checked)}`,
          );
        }
        if (JSON.stringify(actualMenu.disabled) !== JSON.stringify(infoExpectation.menu.disabled)) {
          problems.push(
            `runtime menu disabled ids: expected ${JSON.stringify(infoExpectation.menu.disabled)}, got ${JSON.stringify(actualMenu.disabled)}`,
          );
        }
        if (Boolean(actualMenu.visible) !== infoExpectation.menu.visible) {
          problems.push(
            `runtime menu visibility: expected ${String(infoExpectation.menu.visible)}, got ${String(actualMenu.visible)}`,
          );
        }
      }
    }
    runtimeSummary = `events=${frames.length} runtimes=${eventDump.runtimes.length}`;
    runtimeChecked = true;
    rmSync(join(projectDir, 'verify_events.gd'), { force: true });
  }

  if (!runtimeChecked) {
    // With an event runtime, verify_events.gd already started main.tscn and
    // stopped the generated audio before quitting. An abrupt `--quit-after`
    // would trip Godot's headless dummy-driver "resources still in use"
    // teardown error whenever a sample was playing.
    const started = runGodot(['--headless', '--path', projectDir, '--quit-after', '5'], `${label}: godot run`);
    const runtimeProblems = `${started.stdout}${started.stderr}`
      .split('\n')
      .filter((line) => /ERROR|SCRIPT ERROR|Failed to load/.test(line));
    if (runtimeProblems.length > 0) {
      fail(`${label}: starting the project reported problems:\n${runtimeProblems.slice(0, 10).join('\n')}`);
    }
  }

  rmSync(join(projectDir, 'verify.gd'), { force: true });
  if (problems.length > 0) {
    console.error(`\n${label}: ${problems.length} mismatch(es):`);
    for (const problem of problems.slice(0, 20)) console.error(` - ${problem}`);
    process.exit(1);
  }

  const nodeCount = Object.values(dump.scenes).reduce((sum, nodes) => sum + nodes.length, 0);
  return `${label}: PASS scenes=${outcome.expectations.length + 1} textures=${textures.length} nodes=${nodeCount} zipBytes=${outcome.zip.length} ${runtimeSummary}`;
}

async function main(): Promise<void> {
  const cases: AcceptanceCase[] = [];

  const demoText = readFileSync(FIXTURE_JSON, 'utf8');
  const validation = validateIr(JSON.parse(demoText) as unknown);
  if (!validation.ok || validation.ir === null) fail(`fixture is not valid IR: ${JSON.stringify(validation.issues)}`);
  const demo = await convertIrDocument(demoText, { demo: true });
  if (!demo.ok) fail(`demo pipeline failed: ${JSON.stringify(demo.issues)}`);
  cases.push({ label: 'demo-ir', outcome: demo, pixelReference: { ir: validation.ir, assetIndex: 0 } });

  const eventText = readFileSync(EVENT_FIXTURE_JSON, 'utf8');
  const eventValidation = validateIr(JSON.parse(eventText) as unknown);
  if (!eventValidation.ok || eventValidation.ir === null) {
    fail(`event fixture is not valid IR: ${JSON.stringify(eventValidation.issues)}`);
  }
  const eventDemo = await convertIrDocument(eventText, { demo: true });
  if (!eventDemo.ok) fail(`event fixture pipeline failed: ${JSON.stringify(eventDemo.issues)}`);
  cases.push({
    label: 'event-ir',
    outcome: eventDemo,
    runtimeExpectation: [
      {
        instanceId: 'frame:2/instance:17',
        vars: {
          '0': 42,
          '1': 5,
          '2': 1,
          '3': 9,
          '4': 3,
          '5': 10,
          '6': 3,
          '7': 0,
          '8': 1,
          '9': 1,
        },
        flags: 2,
        direction: 5,
        forcedDirection: 0,
        animation: 1,
        animationName: 'anim_1_run_dir_0',
        frame: 1,
      },
      { instanceId: 'frame:2/instance:18', counter: 7 },
      { instanceId: 'frame:2/instance:20', vars: { '0': 9 } },
      { instanceId: 'frame:2/instance:21', vars: { '0': 9 } },
      {
        instanceId: 'runtime:created:1',
        vars: { '0': 77 },
      },
    ],
    runtimeInfoExpectation: {
      requestedFrame: 3,
      displayCenter: [100, 200],
      globalsValues: [10],
      globalsStrings: ['TEST'],
    },
  });

  const featureText = readFileSync(EVENT_FEATURES_JSON, 'utf8');
  const featureValidation = validateIr(JSON.parse(featureText) as unknown);
  if (!featureValidation.ok || featureValidation.ir === null) {
    fail(`event feature fixture is not valid IR: ${JSON.stringify(featureValidation.issues)}`);
  }
  const featureDemo = await convertIrDocument(featureText, { demo: true });
  if (!featureDemo.ok) fail(`event feature fixture pipeline failed: ${JSON.stringify(featureDemo.issues)}`);
  cases.push({
    label: 'event-features',
    outcome: featureDemo,
    runtimeExpectation: [
      {
        instanceId: 'frame:2/instance:17',
        vars: {
          '10': 321,
          '11': 111,
          '12': 0,
        },
      },
      { instanceId: 'frame:2/instance:24', counter: 140 },
      { instanceId: 'frame:2/instance:25', counter: 6 },
    ],
    runtimeInfoExpectation: {
      requestedFrame: 3,
      displayCenter: [100, 200],
      globalsValues: [10],
      globalsStrings: ['TEST'],
      mouseMode: 0,
      playerControls: [
        { controlType: 5, keys: [38, 40, 37, 39, 32, 17, 16, 13] },
        { controlType: 5, keys: [38, 40, 37, 39, 16, 17, 32, 13] },
        { controlType: 5, keys: [38, 40, 37, 39, 16, 17, 32, 13] },
        { controlType: 5, keys: [38, 40, 37, 39, 16, 17, 32, 13] },
      ],
    },
  });

  const synthetic = await convertMfu2Document(
    buildSyntheticMfu2({
      images: [
        { handle: 1, width: 16, height: 16 },
        { handle: 2, width: 8, height: 8 },
      ],
      fonts: [{ handle: 1, faceName: 'Free Pixel', height: -27, weight: 400 }],
      sounds: [{ handle: 0, name: 'Blip', data: syntheticTestWav() }],
      music: [
        {
          handle: 0,
          name: 'Theme',
          data: new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 1, 0xe0]),
          flags: 2,
        },
      ],
      frames: [
        {
          name: 'Animated stage',
          width: 320,
          height: 240,
          background: [24, 28, 36, 255],
          layers: [{ name: 'Objects', flags: 0x01, scroll: [1, 1] }],
          objects: [
            {
              kind: 'active',
              handle: 10,
              name: 'Animated',
              animations: [
                {
                  name: 'idle',
                  directions: [
                    {
                      direction: 0,
                      images: [1, 2, 1],
                      minSpeed: 50,
                      maxSpeed: 50,
                      repeat: 0,
                    },
                    {
                      direction: 3,
                      images: [2],
                      minSpeed: 0,
                      maxSpeed: 0,
                      repeat: 1,
                    },
                  ],
                },
                {
                  name: 'shoot',
                  directions: [
                    {
                      direction: 0,
                      images: [2, 1],
                      minSpeed: 100,
                      maxSpeed: 100,
                      repeat: 1,
                    },
                    {
                      direction: 16,
                      images: [1, 1, 2],
                      minSpeed: 20,
                      maxSpeed: 20,
                      repeat: 2,
                    },
                  ],
                },
              ],
            },
            {
              kind: 'string',
              handle: 20,
              name: 'Label',
              text: 'Hello Fusion',
              width: 150,
              height: 30,
              fontHandle: 1,
              color: [255, 200, 0],
              flags: 0x0001 | 0x0004,
            },
          ],
          instances: [
            { objectHandle: 10, x: 100, y: 80 },
            { objectHandle: 20, x: 10, y: 20 },
          ],
          eventsBytes: buildSyntheticAudioEventArea([
            { objectType: -2, id: 0, sampleHandle: 0, sampleName: 'Blip' },
          ]),
        },
      ],
    }),
    { demo: false },
  );
  if (!synthetic.ok) fail(`synthetic MFU2 failed: ${JSON.stringify(synthetic.issues)}`);
  cases.push({
    label: 'synthetic-mfu2',
    outcome: synthetic,
    audioExpectation: [{ kind: 'playSample', path: 'res://assets/audio/a_0001.wav' }],
  });

  // Menu bar + behavior-embedded events: the menu selection comes through the
  // generated PopupMenu signal, changes an alterable value and the menu state.
  // The behavior program runs once per owner instance; its event-object name is
  // stale and only its "this object" flag identifies the owner.
  const menuEventArea = buildSyntheticEventArea({
    events: [
      {
        conditions: [
          { objectType: -1, id: -14, parameters: [{ code: 48, int: 1010 }] },
          { objectType: -1, id: -17, parameters: [{ code: 48, int: 1013 }] },
          { objectType: -1, id: -18, parameters: [{ code: 48, int: 1011 }] },
          { objectType: -1, id: -19 },
        ],
        actions: [
          {
            objectType: 2,
            id: 31,
            objectInfo: 0,
            parameters: [
              { code: 50, short: 0 },
              { code: 22, comparison: 0, literal: 42 },
            ],
          },
          { objectType: -1, id: 10, parameters: [{ code: 48, int: 1011 }] },
          { objectType: -1, id: 9, parameters: [{ code: 48, int: 1012 }] },
          { objectType: -1, id: 12 },
          { objectType: -1, id: 13 },
        ],
      },
    ],
    eventObjects: [
      {
        handle: 0,
        objectType: 1,
        itemType: 2,
        name: 'Logic',
        typeName: 'sprite',
        frameHandle: 1,
      },
    ],
  });
  const menuBehaviourProgram = buildSyntheticGlobalEventArea({
    events: [
      {
        conditions: [{ objectType: -1, id: -1 }],
        actions: [
          {
            objectType: 2,
            id: 31,
            objectInfo: 0,
            parameters: [
              { code: 50, short: 1 },
              { code: 22, comparison: 0, literal: 7 },
            ],
          },
        ],
      },
      {
        conditions: [
          { objectType: -1, id: -14, parameters: [{ code: 48, int: 1010 }] },
        ],
        actions: [
          {
            objectType: 2,
            id: 31,
            objectInfo: 0,
            parameters: [
              { code: 50, short: 2 },
              { code: 22, comparison: 0, literal: 99 },
            ],
          },
        ],
      },
      {
        conditions: [{ objectType: -1, id: -1 }],
        actions: [
          {
            objectType: 2,
            id: 76,
            objectInfo: 0,
            parameters: [
              {
                code: 45,
                comparison: 0,
                expressionTokens: [{ objectType: -1, id: 3, value: 'LoopA' }],
              },
            ],
          },
        ],
      },
      {
        conditions: [
          {
            objectType: 2,
            id: -41,
            objectInfo: 0,
            parameters: [
              {
                code: 45,
                comparison: 0,
                expressionTokens: [{ objectType: -1, id: 3, value: 'LoopA' }],
              },
            ],
          },
        ],
        actions: [
          {
            objectType: 2,
            id: 31,
            objectInfo: 0,
            parameters: [
              { code: 50, short: 3 },
              { code: 22, comparison: 0, literal: 5 },
            ],
          },
        ],
      },
    ],
    eventObjects: [
      {
        handle: 0,
        objectType: 2,
        itemType: 2,
        name: 'StaleOwnerName',
        typeName: 'sprite',
        flags: 1,
      },
    ],
  });
  const menuBehaviour = await convertMfu2Document(
    buildSyntheticMfu2({
      menu: {
        images: [{ id: 1010, handle: 1 }],
        items: [
          {
            flags: 0x0090,
            name: '&File',
            children: [
              { flags: 0, id: 1010, name: '&Open\tCtrl+O' },
              { flags: 0, id: 0, name: '' },
              { flags: 0x0008, id: 1013, name: '&Initially checked' },
              { flags: 0x0001, id: 1014, name: '&Initially disabled' },
              { flags: 0, id: 1012, name: '&Disable me' },
              { flags: 0x0080, id: 1011, name: '&Check me' },
            ],
          },
        ],
        accelerators: [{ shift: 0x09, key: 79, command: 1010 }],
      },
      frames: [
        {
          handle: 1,
          name: 'Menu and behavior',
          width: 320,
          height: 240,
          background: [24, 28, 36, 255],
          layers: [{ name: 'Objects', flags: 0x01, scroll: [1, 1] }],
          objects: [
            {
              kind: 'active',
              handle: 1,
              name: 'Logic',
              behaviours: [{ name: 'Test behavior', data: menuBehaviourProgram }],
            },
          ],
          instances: [
            { objectHandle: 1, x: 10, y: 20 },
            { objectHandle: 1, x: 30, y: 40 },
          ],
          eventsBytes: menuEventArea,
        },
      ],
    }),
    { demo: false },
  );
  if (!menuBehaviour.ok) {
    fail(`synthetic menu/behavior failed: ${JSON.stringify(menuBehaviour.issues)}`);
  }
  cases.push({
    label: 'synthetic-menu-behaviour',
    outcome: menuBehaviour,
    menuCommand: 1010,
    menuMnemonic: 'F',
    runtimeExpectation: [
      { instanceId: 'frame:1/instance:1', vars: { '0': 42, '1': 7, '2': 99, '3': 5 } },
      { instanceId: 'frame:1/instance:2', vars: { '0': 42, '1': 7, '2': 99, '3': 5 } },
    ],
    runtimeInfoExpectation: {
      menu: { checked: [1011, 1013], disabled: [1012, 1014], visible: false },
    },
  });

  // Ini, The Big Box, compare-alterable-string, text actions, flag toggling,
  // angle, per-player score, ExternalProgram/KillProcess requests and the
  // QUITAPPLICATION trigger. The frame event program is deliberately compact
  // but each event targets a different path in the runtime.
  const advancedNumber = (value: number) => ({ code: 22, comparison: 0, literal: value });
  const advancedText = (value: string) => ({
    code: 45,
    comparison: 0,
    expressionTokens: [{ objectType: -1, id: 3, value }],
  });
  const advancedSetVar = (
    index: number,
    value: number,
  ) => ({
    objectType: 2,
    id: 31,
    objectInfo: 0,
    parameters: [{ code: 50, short: index }, advancedNumber(value)],
  });
  const advancedSetVarExpression = (
    index: number,
    expressionTokens: readonly { readonly objectType: number; readonly id: number; readonly objectInfo?: number; readonly objectInfoList?: number; readonly index?: number; readonly value?: number | string }[],
  ) => ({
    objectType: 2,
    id: 31,
    objectInfo: 0,
    parameters: [
      { code: 50, short: index },
      { code: 22, comparison: 0, expressionTokens },
    ],
  });
  const advancedEvents = buildSyntheticEventArea({
    events: [
      {
        conditions: [
          { objectType: -1, id: -1 },
          { objectType: -1, id: -6 },
        ],
        actions: [
          { objectType: 32, id: 80, objectInfo: 3, parameters: [advancedText('G')] },
          { objectType: 32, id: 81, objectInfo: 3, parameters: [advancedText('I')] },
          { objectType: 32, id: 85, objectInfo: 3, parameters: [advancedText('42')] },
          advancedSetVarExpression(0, [
            { objectType: 32, id: 80, objectInfo: 3, objectInfoList: 0 },
          ]),
          {
            objectType: 3,
            id: 88,
            objectInfo: 1,
            parameters: [
              {
                code: 45,
                comparison: 0,
                expressionTokens: [
                  { objectType: 2, id: 19, objectInfo: 0, objectInfoList: 0, index: 0 },
                ],
              },
            ],
          },
          {
            objectType: 3,
            id: 88,
            objectInfo: 2,
            parameters: [
              {
                code: 45,
                comparison: 0,
                expressionTokens: [
                  { objectType: 34, id: 89, objectInfo: 4, objectInfoList: 0 },
                ],
              },
            ],
          },
          { objectType: 3, id: 2, objectInfo: 1, parameters: [advancedNumber(100)] },
          { objectType: 3, id: 3, objectInfo: 1, parameters: [advancedNumber(50)] },
          { objectType: 3, id: 56, objectInfo: 1, parameters: [{ code: 24, color: [1, 2, 3] }] },
          { objectType: 2, id: 37, objectInfo: 0, parameters: [advancedNumber(0)] },
          {
            objectType: 2,
            id: 88,
            objectInfo: 0,
            parameters: [advancedNumber(90), advancedNumber(0)],
          },
          {
            objectType: -1,
            id: 22,
            parameters: [advancedText('helper.exe'), advancedText('-x'), { code: 60, short: 0 }],
          },
          {
            objectType: 33,
            id: 101,
            objectInfo: 5,
            parameters: [advancedText('helper.exe')],
          },
          {
            objectType: -7,
            id: 0,
            objectInfo: 2,
            parameters: [advancedNumber(50)],
          },
          { objectType: 32, id: 24, objectInfo: 3 },
        ],
      },
      {
        conditions: [
          {
            objectType: 2,
            id: -36,
            objectInfo: 0,
            parameters: [
              { code: 61, short: 1 },
              {
                code: 46,
                comparison: 0,
                expressionTokens: [
                  { objectType: -1, id: 39 },
                  { objectType: -1, id: 3, value: 'L' },
                  { objectType: -1, id: -2 },
                ],
              },
            ],
          },
          {
            objectType: 2,
            id: -36,
            objectInfo: 0,
            parameters: [
              { code: 61, short: 0 },
              {
                code: 46,
                comparison: 0,
                expressionTokens: [{ objectType: -1, id: 3, value: 'hello' }],
              },
            ],
          },
        ],
        actions: [advancedSetVar(2, 1)],
      },
      {
        conditions: [{ objectType: -3, id: -4 }],
        actions: [advancedSetVar(3, 77)],
      },
      {
        conditions: [{ objectType: -1, id: -1 }],
        actions: [
          advancedSetVarExpression(4, [
            { objectType: 34, id: 86, objectInfo: 4, objectInfoList: 0 },
          ]),
          advancedSetVarExpression(5, [
            { objectType: 34, id: 90, objectInfo: 4, objectInfoList: 0 },
          ]),
        ],
      },
    ],
    eventObjects: [
      {
        handle: 0,
        objectType: 1,
        itemType: 2,
        name: 'Logic',
        typeName: 'sprite',
        frameHandle: 1,
      },
      {
        handle: 1,
        objectType: 1,
        itemType: 3,
        name: 'Message',
        typeName: 'string',
        frameHandle: 2,
      },
      {
        handle: 2,
        objectType: 1,
        itemType: 3,
        name: 'Title',
        typeName: 'string',
        frameHandle: 3,
      },
      {
        handle: 3,
        objectType: 1,
        itemType: 32,
        name: 'Ini',
        typeName: '0INI',
        frameHandle: 4,
      },
      {
        handle: 4,
        objectType: 1,
        itemType: 34,
        name: 'Window',
        typeName: 'LTCW',
        frameHandle: 5,
      },
      {
        handle: 5,
        objectType: 1,
        itemType: 33,
        name: 'BigBox',
        typeName: 'FETS',
        frameHandle: 6,
      },
    ],
  });
  const advancedEventsProject = await convertMfu2Document(
    buildSyntheticMfu2({
      name: 'Event Title',
      initialScore: 0,
      extensions: [
        { handle: 0, fileName: 'kcini.mfx', name: 'Ini' },
        { handle: 1, fileName: 'bigbox.mfx', name: 'The Big Box' },
        { handle: 2, fileName: 'kcwctrl.mfx', name: 'Window Control' },
      ],
      frames: [
        {
          handle: 1,
          name: 'Advanced events',
          width: 320,
          height: 240,
          background: [24, 28, 36, 255],
          layers: [{ name: 'Objects', flags: 0x01, scroll: [1, 1] }],
          objects: [
            {
              kind: 'active',
              handle: 1,
              name: 'Logic',
              alterableStrings: ['hello', ''],
            },
            {
              kind: 'string',
              handle: 2,
              name: 'Message',
              text: 'Start',
              width: 120,
              height: 24,
            },
            {
              kind: 'string',
              handle: 3,
              name: 'Title',
              text: 'T',
              width: 120,
              height: 24,
            },
            {
              kind: 'extension',
              handle: 4,
              name: 'Ini',
              objectType: 32,
              fileName: 'kcini.mfx',
              extensionName: 'Ini',
            },
            {
              kind: 'extension',
              handle: 5,
              name: 'Window',
              objectType: 34,
              fileName: 'kcwctrl.mfx',
              extensionName: 'Window Control',
            },
            {
              kind: 'extension',
              handle: 6,
              name: 'BigBox',
              objectType: 33,
              fileName: 'bigbox.mfx',
              extensionName: 'The Big Box',
            },
            { kind: 'score', handle: 7, name: 'Score1', player: 1 },
            { kind: 'score', handle: 8, name: 'Score2', player: 2 },
          ],
          instances: [
            { objectHandle: 1, x: 10, y: 20 },
            { objectHandle: 2, x: 30, y: 40 },
            { objectHandle: 3, x: 50, y: 60 },
            { objectHandle: 4, x: 70, y: 80 },
            { objectHandle: 5, x: 90, y: 100 },
            { objectHandle: 6, x: 110, y: 120 },
            { objectHandle: 7, x: 0, y: 0 },
            { objectHandle: 8, x: 0, y: 0 },
          ],
          eventsBytes: advancedEvents,
        },
      ],
    }),
    { demo: false },
  );
  if (!advancedEventsProject.ok) {
    fail(`synthetic extension events failed: ${JSON.stringify(advancedEventsProject.issues)}`);
  }
  cases.push({
    label: 'synthetic-extension-events',
    outcome: advancedEventsProject,
    runtimeExpectation: [
      {
        instanceId: 'frame:1/instance:1',
        vars: { '0': 42, '2': 1, '3': 77, '4': 32, '5': 1580068 },
        flags: 1,
        angle: 90,
      },
      {
        instanceId: 'frame:1/instance:2',
        position: [100, 50],
        labelText: 'hello',
        labelColor: [1, 2, 3],
      },
      { instanceId: 'frame:1/instance:3', labelText: 'Event Title' },
      { instanceId: 'frame:1/instance:4', alive: false },
      { instanceId: 'frame:1/instance:7', counter: 0 },
      { instanceId: 'frame:1/instance:8', counter: 50 },
    ],
    runtimeInfoExpectation: {
      externalRequests: [
        { kind: 'executeProgram', value: 'helper.exe', arguments: '-x', windowMode: 0 },
        { kind: 'killProcess', value: 'helper.exe' },
      ],
    },
  });

  // Project-level global events: one line sets alterable value 0 of the
  // frame's "Logic" object, plus the global value/string actions, the player
  // input actions and the Window Control actions from veterok's global event.
  // The event runtime must append the program, resolve shortcuts and keep the
  // project-wide state in the static store.
  const windowSizeExpression = (constant: number, first: number, second: number) => [
    { objectType: -1, id: 0, value: constant },
    { objectType: 0, id: 2 },
    { objectType: -1, id: -1 },
    { objectType: 34, id: first, objectInfo: 1, objectInfoList: 0 },
    { objectType: 0, id: 4 },
    { objectType: 34, id: second, objectInfo: 1, objectInfoList: 0 },
    { objectType: -1, id: -2 },
  ];
  const cmcEventArea = buildSyntheticEventArea({
    events: [
      {
        conditions: [{ objectType: -1, id: -1 }],
        actions: [
          {
            objectType: 2,
            id: 31,
            objectInfo: 0,
            parameters: [
              { code: 50, short: 1 },
              {
                code: 22,
                comparison: 0,
                expressionTokens: [
                  { objectType: 38, id: 135, objectInfo: 4, objectInfoList: 0 },
                  { objectType: 2, id: 12, objectInfo: 2, objectInfoList: 0 },
                  { objectType: -1, id: -3 },
                  { objectType: 2, id: 12, objectInfo: 3, objectInfoList: 0 },
                  { objectType: -1, id: -2 },
                ],
              },
            ],
          },
        ],
      },
    ],
    eventObjects: [
      { handle: 0, objectType: 1, itemType: 2, name: 'Logic', typeName: 'sprite', frameHandle: 1 },
      { handle: 1, objectType: 1, itemType: 34, name: 'Window', typeName: 'LTCW', frameHandle: 2 },
      { handle: 2, objectType: 1, itemType: 2, name: 'A', typeName: 'sprite', frameHandle: 3 },
      { handle: 3, objectType: 1, itemType: 2, name: 'B', typeName: 'sprite', frameHandle: 4 },
      { handle: 4, objectType: 1, itemType: 38, name: 'CMC', typeName: 'LTCW', frameHandle: 5 },
    ],
  });
  const globalEvents = await convertMfu2Document(
    buildSyntheticMfu2({
      globalEvents: buildSyntheticGlobalEventArea({
        events: [
          {
            conditions: [{ objectType: -1, id: -6 }],
            actions: [
              {
                objectType: 2,
                id: 31,
                objectInfo: 0,
                parameters: [
                  { code: 50, short: 0 },
                  { code: 22, comparison: 0, literal: 1 },
                ],
              },
              {
                objectType: -1,
                id: 3,
                parameters: [
                  { code: 49, short: 0 },
                  { code: 22, comparison: 0, literal: 42 },
                ],
              },
              {
                objectType: -1,
                id: 5,
                parameters: [
                  { code: 49, short: 0 },
                  { code: 22, comparison: 0, literal: 8 },
                ],
              },
              {
                objectType: -1,
                id: 4,
                parameters: [
                  { code: 49, short: 0 },
                  { code: 22, comparison: 0, literal: 4 },
                ],
              },
              {
                objectType: -1,
                id: 31,
                parameters: [
                  { code: 49, short: 0 },
                  { code: 22, comparison: 0, literal: 1 },
                ],
              },
              {
                objectType: -1,
                id: 19,
                parameters: [
                  { code: 49, short: 0 },
                  {
                    code: 45,
                    comparison: 0,
                    expressionTokens: [{ objectType: -1, id: 3, value: 'HELLO' }],
                  },
                ],
              },
              { objectType: -7, id: 2, objectInfo: 1 },
              { objectType: -7, id: 3, objectInfo: 0 },
              {
                objectType: -7,
                id: 8,
                objectInfo: 0,
                parameters: [{ code: 22, comparison: 0, literal: 5 }],
              },
              {
                objectType: -7,
                id: 9,
                objectInfo: 0,
                parameters: [
                  { code: 22, comparison: 0, literal: 0 },
                  { code: 14, short: 65 },
                ],
              },
              {
                objectType: -7,
                id: 10,
                objectInfo: 0,
                parameters: [
                  {
                    code: 45,
                    comparison: 0,
                    expressionTokens: [{ objectType: -1, id: 3, value: 'Ada' }],
                  },
                ],
              },
              {
                objectType: 34,
                id: 83,
                objectInfo: 1,
                parameters: [
                  {
                    code: 22,
                    comparison: 0,
                    expressionTokens: windowSizeExpression(800, 82, 87),
                  },
                ],
              },
              {
                objectType: 34,
                id: 84,
                objectInfo: 1,
                parameters: [
                  {
                    code: 22,
                    comparison: 0,
                    expressionTokens: windowSizeExpression(640, 83, 88),
                  },
                ],
              },
            ],
          },
        ],
        eventObjects: [
          { handle: 0, objectType: 2, itemType: 2, name: 'Logic', typeName: 'sprite' },
          { handle: 1, objectType: 2, itemType: 34, name: 'Window', typeName: 'LTCW' },
        ],
      }),
      globalStrings: [{ name: 'Greeting', value: 'old' }],
      extensions: [
        { handle: 2, fileName: 'kcwctrl.mfx', name: 'Window Control' },
        {
          handle: 6,
          fileName: 'clickteam-movement-controller.mfx',
          name: 'Clickteam Movement Controller',
        },
      ],
      frames: [
        {
          handle: 1,
          name: 'Global stage',
          width: 320,
          height: 240,
          background: [24, 28, 36, 255],
          layers: [{ name: 'Objects', flags: 0x01, scroll: [1, 1] }],
          objects: [
            { kind: 'active', handle: 1, name: 'Logic' },
            {
              kind: 'extension',
              handle: 2,
              objectType: 34,
              name: 'Window',
              fileName: 'kcwctrl.mfx',
              extensionName: 'Window Control',
            },
            { kind: 'active', handle: 3, name: 'A' },
            { kind: 'active', handle: 4, name: 'B' },
            {
              kind: 'extension',
              handle: 5,
              objectType: 38,
              name: 'CMC',
              fileName: 'clickteam-movement-controller.mfx',
              extensionName: 'Clickteam Movement Controller',
            },
          ],
          instances: [
            { objectHandle: 1, x: 10, y: 20 },
            { objectHandle: 3, x: 0, y: 0 },
            { objectHandle: 4, x: 30, y: 40 },
          ],
          eventsBytes: cmcEventArea,
        },
      ],
    }),
    { demo: false },
  );
  if (!globalEvents.ok) fail(`synthetic global events failed: ${JSON.stringify(globalEvents.issues)}`);
  cases.push({
    label: 'synthetic-global-events',
    outcome: globalEvents,
    runtimeExpectation: [{ instanceId: 'frame:1/instance:1', vars: { '0': 1, '1': 50 } }],
    runtimeInfoExpectation: {
      globalsValues: [47],
      globalsStrings: ['HELLO'],
      inputEnabled: [true, false, true, true],
      playerNames: ['Ada', '', '', ''],
      playerControls: [
        { controlType: 5, keys: [65, 1, 2, 3, 4, 5, 6, 7] },
        { controlType: 0, keys: [0, 1, 2, 3, 4, 5, 6, 7] },
        { controlType: 0, keys: [0, 1, 2, 3, 4, 5, 6, 7] },
        { controlType: 0, keys: [0, 1, 2, 3, 4, 5, 6, 7] },
      ],
      windowRequests: [
        { kind: 'setWindowWidth', value: 800 },
        { kind: 'setWindowHeight', value: 640 },
      ],
    },
  });

  // GOLEVEL really switches scenes here. Both frames run the same global
  // ONCE line that adds 5, so the target frame sees 110 only when the global
  // store survives change_scene_to_file (a per-frame store would show 105).
  const persistenceFrameEvents = buildSyntheticEventArea({
    events: [
      {
        conditions: [{ objectType: -1, id: -1 }],
        actions: [{ objectType: -3, id: 2, parameters: [{ code: 26, short: 1 }] }],
      },
    ],
    eventObjects: [
      { handle: 0, objectType: 1, itemType: 2, name: 'Logic', typeName: 'sprite', frameHandle: 1 },
    ],
  });
  const persistence = await convertMfu2Document(
    buildSyntheticMfu2({
      globalEvents: buildSyntheticGlobalEventArea({
        events: [
          {
            conditions: [{ objectType: -1, id: -6 }],
            actions: [
              {
                objectType: -1,
                id: 5,
                parameters: [
                  { code: 49, short: 0 },
                  { code: 22, comparison: 0, literal: 5 },
                ],
              },
            ],
          },
        ],
        eventObjects: [],
      }),
      globalValues: [{ name: 'Total', type: 0, value: 100 }],
      frames: [
        {
          handle: 1,
          name: 'First',
          width: 320,
          height: 240,
          background: [12, 16, 20, 255],
          layers: [{ name: 'Objects', flags: 0x01, scroll: [1, 1] }],
          objects: [{ kind: 'active', handle: 1, name: 'Logic' }],
          instances: [{ objectHandle: 1, x: 10, y: 20 }],
          eventsBytes: persistenceFrameEvents,
        },
        {
          handle: 2,
          name: 'Second',
          width: 320,
          height: 240,
          background: [12, 16, 20, 255],
          layers: [{ name: 'Objects', flags: 0x01, scroll: [1, 1] }],
          objects: [{ kind: 'active', handle: 1, name: 'Logic' }],
          instances: [{ objectHandle: 1, x: 10, y: 20 }],
        },
      ],
    }),
    { demo: false },
  );
  if (!persistence.ok) fail(`global persistence case failed: ${JSON.stringify(persistence.issues)}`);
  cases.push({
    label: 'global-persistence',
    outcome: persistence,
    allowSceneSwitch: true,
    runtimeInfoExpectation: { globalsValues: [110] },
  });

  const objectsImages = await convertMfu2Document(
    buildSyntheticMfu2({
      initialScore: 42,
      fonts: [{ handle: 1, faceName: 'Free Pixel', height: -20, weight: 400 }],
      images: [
        {
          handle: 1,
          width: 4,
          height: 4,
          format: 4,
          flags: 0x01,
          data: Uint8Array.from([16, 0x20, 0x40, 0x60, 0]),
        },
        {
          handle: 2,
          width: 2,
          height: 2,
          format: 3,
          data: Uint8Array.from([0, 1, 0, 1]),
        },
        {
          handle: 3,
          width: 4,
          height: 4,
          format: 5,
          data: syntheticTestJpeg(),
        },
      ],
      frames: [
        {
          name: 'Objects and images',
          width: 320,
          height: 240,
          background: [24, 28, 36, 255],
          palette: [
            [255, 0, 0],
            [0, 255, 0],
          ],
          layers: [{ name: 'Objects', flags: 0x01, scroll: [1, 1] }],
          objects: [
            {
              kind: 'active',
              handle: 10,
              name: 'Rle',
              animations: [{ name: 'a', directions: [{ images: [1] }] }],
            },
            {
              kind: 'active',
              handle: 11,
              name: 'Palette',
              animations: [{ name: 'a', directions: [{ images: [2] }] }],
            },
            {
              kind: 'active',
              handle: 12,
              name: 'Jpeg',
              animations: [{ name: 'a', directions: [{ images: [3] }] }],
            },
            {
              kind: 'quick-backdrop',
              handle: 13,
              name: 'Quick Fill',
              width: 64,
              height: 24,
              shape: 2,
              fillType: 1,
              color1: 0xff0000ff,
            },
            {
              kind: 'score',
              handle: 14,
              name: 'Score',
              width: 96,
              height: 32,
              fontHandle: 1,
              color: [255, 255, 0],
            },
            {
              kind: 'formatted-text',
              handle: 15,
              name: 'RTF',
              text: '{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0\\fnil Arial;}}\\fs24 Hello \\b bold\\b0  world}',
              width: 160,
              height: 32,
              color: [255, 255, 255],
            },
            {
              kind: 'question-answer',
              handle: 16,
              name: 'Quiz',
              question: 'Which door?',
              answers: ['Left', 'Right'],
              width: 200,
              height: 100,
              fontHandle: 1,
              answerFontHandle: 1,
              color: [255, 255, 255],
              answerColor: [0, 255, 255],
              flags: 0x001,
            },
            {
              kind: 'sub-application',
              handle: 17,
              name: 'Sub',
              path: 'child.mfa',
              width: 120,
              height: 60,
            },
          ],
          instances: [
            { objectHandle: 10, x: 20, y: 20 },
            { objectHandle: 11, x: 60, y: 20 },
            { objectHandle: 12, x: 100, y: 20 },
            { objectHandle: 13, x: 20, y: 80 },
            { objectHandle: 14, x: 20, y: 120 },
            { objectHandle: 15, x: 20, y: 150 },
            { objectHandle: 16, x: 220, y: 110 },
            { objectHandle: 17, x: 220, y: 20 },
          ],
        },
      ],
    }),
    { demo: false },
  );
  if (!objectsImages.ok) {
    fail(`synthetic objects/images failed: ${JSON.stringify(objectsImages.issues)}`);
  }
  cases.push({
    label: 'synthetic-objects-images',
    outcome: objectsImages,
    textureExpectations: [
      {
        texturePath: 'res://assets/images/a_0001.png',
        width: 4,
        height: 4,
        pixels: [
          { x: 0, y: 0, rgba: [0x20, 0x40, 0x60, 255] },
          { x: 3, y: 3, rgba: [0x20, 0x40, 0x60, 255] },
        ],
      },
      {
        texturePath: 'res://assets/images/a_0002.png',
        width: 2,
        height: 2,
        pixels: [
          { x: 0, y: 0, rgba: [255, 0, 0, 255] },
          { x: 1, y: 0, rgba: [0, 255, 0, 255] },
          { x: 1, y: 1, rgba: [0, 255, 0, 255] },
        ],
      },
      {
        texturePath: 'res://assets/images/a_0003.jpg',
        width: 4,
        height: 4,
      },
    ],
  });

  const realArg = process.argv.find((argument) => argument.startsWith('--real='));
  const realPath = realArg?.slice('--real='.length) ?? process.env['CF25_REAL_MFA'];
  if (realPath !== undefined && realPath.length > 0) {
    if (!existsSync(realPath)) fail(`real MFA not found: ${realPath}`);
    const real = await convertMfu2Document(new Uint8Array(readFileSync(realPath)), { demo: false });
    if (!real.ok) fail(`real MFA conversion failed: ${JSON.stringify(real.issues)}`);
    cases.push({ label: 'real-mfa', outcome: real });
  } else {
    console.log('skipping the real-MFA case (pass --real=<file.mfa> to enable it)');
  }

  const results: string[] = [];
  for (const testCase of cases) {
    console.log(`\n== ${testCase.label}`);
    results.push(await accept(testCase));
  }
  for (const line of results) console.log(line);
}

await main();
