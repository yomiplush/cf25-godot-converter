/**
 * IR -> Godot project files.
 *
 * Every generated scene is described twice: once as TSCN text, and once as a
 * `SceneExpectation` that the Godot verification tool compares against the scene
 * actually loaded by the engine. If the serializer and the expectation disagree,
 * the fixture test fails instead of the mismatch shipping in a ZIP.
 */

import { DiagnosticError, issue, type ConversionState, type Issue } from '../core/diagnostics.ts';
import type { DefinitionIR, FrameIR, LabelFontIR, ProjectIR, Vec2 } from '../ir/types.ts';
import { applyColorKey, encodePng, generateImage, type RgbaImage } from '../convert/png.ts';
import { analyzeProjectEvents } from '../events/semantics.ts';
import { buildEventRuntimeData, type RuntimeLayout } from '../events/runtime-data.ts';
import { planActiveAnimations, type PlannedAnimation } from './animations.ts';
import {
  MENU_DATA_PATH,
  MENU_RUNTIME_GD,
  MENU_RUNTIME_RESOURCE_PATH,
  MENU_RUNTIME_SCRIPT_PATH,
} from './menu-runtime.ts';
import { buildRuntimeMenuData, type RuntimeMenuData } from './menu-data.ts';
import {
  EVENT_DATA_PATH,
  EVENT_RUNTIME_GD,
  EVENT_RUNTIME_RESOURCE_PATH,
  EVENT_RUNTIME_SCRIPT_PATH,
  EVENT_STATE_GD,
  EVENT_STATE_SCRIPT_PATH,
} from './event-runtime.ts';
import {
  FRAME_RUNTIME_GD,
  FRAME_RUNTIME_RESOURCE_PATH,
  FRAME_RUNTIME_SCRIPT_PATH,
} from './frame-runtime.ts';
import {
  bool,
  color,
  str,
  extResource,
  formatNumber,
  num,
  quote,
  raw,
  resourceId,
  serializeProjectSettings,
  serializeScene,
  stringName,
  subResource,
  vec2,
  type ExtResource,
  type PropValue,
  type SceneNode,
} from './tscn.ts';

export interface GeneratedFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly sourceIds: readonly string[];
  readonly state: ConversionState;
}

export interface SceneExpectation {
  readonly scenePath: string;
  readonly nodes: readonly ExpectedNode[];
}

export interface ExpectedNode {
  /** Path from the scene root, e.g. "Layer_0001/Instance_0001". */
  readonly path: string;
  readonly type: string;
  readonly position?: Vec2;
  readonly offset?: Vec2;
  readonly texturePath?: string;
  /** SpriteFrames facts, only set on AnimatedSprite2D nodes. */
  readonly spriteFrames?: ExpectedSpriteFrames;
  /** Sprite2D/AnimatedSprite2D `centered`, when the expectation knows it. */
  readonly centered?: boolean;
  /** Label facts expected from a text definition's generated scene. */
  readonly label?: ExpectedLabel;
  /** Button text, for the answer buttons of a Question & Answer object. */
  readonly buttonText?: string;
  /** ColorRect colour (0..1 per channel), from a quick-backdrop fill. */
  readonly color?: readonly [number, number, number, number];
  /** ColorRect size in pixels. */
  readonly rectSize?: readonly [number, number];
  /** 0-based index among siblings; draw order is tree order. */
  readonly siblingIndex: number;
}

/** A source image file kept byte-for-byte (JPEG pass-through). */
export interface EncodedImageFile {
  readonly data: Uint8Array;
  readonly extension: string;
  readonly mediaType: string;
}

export interface ExpectedLabel {
  readonly text: string;
  readonly fontSize: number;
  readonly color: readonly [number, number, number];
  readonly horizontalAlignment: number;
  readonly verticalAlignment: number;
  readonly fontFace?: string;
  readonly fontWeight?: number;
  readonly fontItalic?: boolean;
}

export interface ExpectedSpriteAnimation {
  readonly name: string;
  readonly textures: readonly string[];
  readonly fps: number;
  readonly loop: boolean;
}

export interface ExpectedSpriteFrames {
  readonly animations: readonly ExpectedSpriteAnimation[];
  readonly initialAnimation: string;
  readonly initialFrame: number;
}

export interface ProjectBuild {
  readonly files: readonly GeneratedFile[];
  readonly issues: readonly Issue[];
  readonly expectations: readonly SceneExpectation[];
  readonly counts: {
    readonly frames: number;
    readonly definitions: number;
    readonly instances: number;
    readonly assets: number;
    readonly transparentPixels: number;
  };
}

const encoder = new TextEncoder();

function encodeText(text: string): Uint8Array {
  return encoder.encode(text);
}

export function frameFileName(frame: FrameIR): string {
  return `f_${String(frame.index).padStart(4, '0')}.tscn`;
}

function definitionFileName(position: number): string {
  return `o_${String(position + 1).padStart(4, '0')}.tscn`;
}

function assetFileName(position: number, extension = 'png'): string {
  return `a_${String(position + 1).padStart(4, '0')}.${extension}`;
}

function layerNodeName(position: number): string {
  return `Layer_${String(position + 1).padStart(4, '0')}`;
}

/** `position` is already 1-based; callers increment the per-frame counter. */
function instanceNodeName(position: number): string {
  return `Instance_${String(position).padStart(4, '0')}`;
}

function definitionNodeName(position: number): string {
  return `O_${String(position + 1).padStart(4, '0')}`;
}

function horizontalAlignmentValue(alignment: 'left' | 'center' | 'right' | undefined): number {
  return alignment === 'center' ? 1 : alignment === 'right' ? 2 : 0;
}

function verticalAlignmentValue(
  alignment: 'top' | 'center' | 'bottom' | undefined,
): number {
  return alignment === 'center' ? 1 : alignment === 'bottom' ? 2 : 0;
}

function toColorChannel(value: number): number {
  return Math.round((value / 255) * 1000) / 1000;
}

function serializeSpriteFrames(
  plans: readonly PlannedAnimation[],
  extIdByAsset: ReadonlyMap<string, string>,
): string {
  const entries = plans.map((plan) => {
    const frames = plan.frames
      .map((assetId) => {
        const extId = extIdByAsset.get(assetId);
        if (extId === undefined) {
          throw new DiagnosticError('E_UNRESOLVED_REFERENCE', { target: assetId });
        }
        return `{"duration": 1.0, "texture": ExtResource(${quote(extId)})}`;
      })
      .join(', ');
    return `{
"frames": [${frames}],
"loop": ${plan.loop ? 'true' : 'false'},
"name": ${quote(plan.name)},
"speed": ${formatNumber(plan.fps)}
}`;
  });
  return `[${entries.join(', ')}]`;
}

function offsetFor(origin: Vec2): Vec2 {
  return [-origin[0], -origin[1]];
}

interface SubResourceSpec {
  readonly type: string;
  readonly id: string;
  readonly props: readonly (readonly [string, PropValue])[];
}

function ensureSystemFont(
  font: LabelFontIR,
  used: Set<string>,
  subResources: SubResourceSpec[],
  cache: Map<string, string>,
): string {
  const key = `${font.face}\u0000${font.weight}\u0000${String(font.italic)}`;
  const existing = cache.get(key);
  if (existing !== undefined) return existing;
  const fontId = resourceId('SystemFont', font.face, used);
  subResources.push({
    type: 'SystemFont',
    id: fontId,
    props: [
      ['font_names', raw(`PackedStringArray(${quote(font.face)})`)],
      ['font_weight', num(font.weight)],
      ['font_italic', bool(font.italic)],
    ],
  });
  cache.set(key, fontId);
  return fontId;
}

export function frameSceneName(frame: FrameIR): string {
  return `Frame_${String(frame.index).padStart(4, '0')}`;
}

export function buildGodotProject(
  ir: ProjectIR,
  images?: ReadonlyMap<string, RgbaImage>,
  audio?: ReadonlyMap<string, Uint8Array>,
  encodedImages?: ReadonlyMap<string, EncodedImageFile>,
): ProjectBuild {
  const issues: Issue[] = [];
  const files: GeneratedFile[] = [];
  const expectations: SceneExpectation[] = [];

  const assetPathById = new Map<string, string>();
  const analysis = analyzeProjectEvents(ir);
  const globalProgramActive = (analysis.global?.stats.executableLines ?? 0) > 0;
  const framesWithProgram = new Set(
    analysis.frames
      .filter((frame) => globalProgramActive || frame.stats.executableLines > 0)
      .map((frame) => frame.frameId),
  );
  for (const behaviour of analysis.behaviours ?? []) {
    if (behaviour.stats.executableLines > 0 && behaviour.frameId !== undefined) {
      framesWithProgram.add(behaviour.frameId);
    }
  }
  const framesWithFx = new Set(
    ir.frames
      .filter(
        (frame) =>
          frame.fadeIn !== undefined ||
          frame.fadeOut !== undefined ||
          frame.showTitleInWindow === true,
      )
      .map((frame) => frame.id),
  );
  const layouts: RuntimeLayout[] = [];
  let transparentPixels = 0;
  // Identical decoded images are shared by the reader (same stored bytes), so
  // the same RGBA object can arrive under several asset ids. Encode it once.
  const pngByImage = new Map<RgbaImage, Uint8Array>();

  for (const [index, asset] of ir.assets.entries()) {
    if (asset.kind !== 'image') continue;
    if (asset.source.kind === 'encoded') {
      const encoded = encodedImages?.get(asset.id);
      if (encoded === undefined) {
        throw new DiagnosticError('E_UNRESOLVED_REFERENCE', { target: asset.id });
      }
      const fileName = assetFileName(index, encoded.extension);
      assetPathById.set(asset.id, `res://assets/images/${fileName}`);
      files.push({
        path: `game/assets/images/${fileName}`,
        bytes: encoded.data,
        mediaType: encoded.mediaType,
        sourceIds: [asset.id],
        state: 'preserved',
      });
      continue;
    }
    let image = images?.get(asset.id) ?? generateImage(asset);
    if (asset.transparentColor !== undefined) {
      const keyed = applyColorKey(image, asset.transparentColor);
      image = keyed.image;
      transparentPixels += keyed.transparentPixels;
    }
    const fileName = assetFileName(index);
    const path = `game/assets/images/${fileName}`;
    assetPathById.set(asset.id, `res://assets/images/${fileName}`);
    let png = asset.transparentColor === undefined ? pngByImage.get(image) : undefined;
    if (png === undefined) {
      png = encodePng(image);
      if (asset.transparentColor === undefined) pngByImage.set(image, png);
    }
    files.push({
      path,
      bytes: png,
      mediaType: 'image/png',
      sourceIds: [asset.id],
      state: 'native',
    });
  }

  for (const asset of ir.assets) {
    if (asset.kind !== 'audio') continue;
    const bytes = audio?.get(asset.id);
    if (bytes === undefined) {
      throw new DiagnosticError('E_UNRESOLVED_REFERENCE', { target: asset.id });
    }
    files.push({
      path: `game/${asset.fileName}`,
      bytes,
      mediaType: asset.mediaType,
      sourceIds: [asset.id],
      state: asset.decodable ? 'native' : 'preserved',
    });
  }

  const menuIcons = new Map<number, string>();
  if (ir.menu !== undefined) {
    for (const image of ir.menu.images ?? []) {
      const path = assetPathById.get(`image:${image.handle}`);
      if (path !== undefined) menuIcons.set(image.id, path);
    }
  }
  const menuData =
    ir.menu === undefined ? undefined : buildRuntimeMenuData(ir.menu, menuIcons);

  const definitionSceneById = new Map<string, string>();
  const definitionById = new Map(ir.definitions.map((definition) => [definition.id, definition]));

  for (const [index, definition] of ir.definitions.entries()) {
    if (definition.kind === 'text') {
      const used = new Set<string>();
      const scenePath = `res://objects/${definitionFileName(index)}`;
      const rootName = definitionNodeName(index);
      definitionSceneById.set(definition.id, scenePath);
      const horizontalAlignment = horizontalAlignmentValue(definition.alignment);
      const verticalAlignment = verticalAlignmentValue(definition.verticalAlignment);
      const subResources: SubResourceSpec[] = [];
      const fontCache = new Map<string, string>();
      const fontProp = (font: LabelFontIR): readonly [string, PropValue] => [
        'theme_override_fonts/font',
        subResource(ensureSystemFont(font, used, subResources, fontCache)),
      ];
      const answers = definition.answers ?? [];
      const addAlignment = (props: (readonly [string, PropValue])[]): void => {
        if (horizontalAlignment !== 0) props.push(['horizontal_alignment', num(horizontalAlignment)]);
        if (verticalAlignment !== 0) props.push(['vertical_alignment', num(verticalAlignment)]);
      };
      if (answers.length > 0) {
        // Question & Answer: a Control container keeps the question Label and
        // one Button per answer. The buttons are not wired to Fusion events.
        const questionProps: (readonly [string, PropValue])[] = [
          ['text', str(definition.text)],
          [
            'theme_override_colors/font_color',
            color(...(definition.color.map((c) => c / 255) as [number, number, number]), 1),
          ],
          ['theme_override_font_sizes/font_size', num(definition.fontSize)],
        ];
        addAlignment(questionProps);
        if (definition.font !== undefined) questionProps.push(fontProp(definition.font));
        const answerNodes: SceneNode[] = answers.map((answer, answerIndex) => {
          const props: (readonly [string, PropValue])[] = [
            ['text', str(answer.text)],
            [
              'theme_override_colors/font_color',
              color(...(answer.color.map((c) => c / 255) as [number, number, number]), 1),
            ],
            [
              'theme_override_font_sizes/font_size',
              num(answer.fontSize ?? answer.font?.size ?? definition.fontSize),
            ],
          ];
          if (answer.font !== undefined) props.push(fontProp(answer.font));
          return {
            name: `Answer${String(answerIndex + 1)}`,
            type: 'Button',
            parent: 'QA',
            props,
          };
        });
        const textScene = serializeScene({
          extResources: [],
          ...(subResources.length === 0 ? {} : { subResources }),
          nodes: [
            { name: rootName, type: 'Node2D' },
            {
              name: 'QA',
              type: 'VBoxContainer',
              parent: '.',
              props: [
                ['offset_left', num(0)],
                ['offset_top', num(0)],
                ['offset_right', num(definition.boxSize.width)],
                ['offset_bottom', num(definition.boxSize.height)],
              ],
            },
            {
              name: 'Question',
              type: 'Label',
              parent: 'QA',
              props: questionProps,
            },
            ...answerNodes,
          ],
        });
        files.push({
          path: `game/objects/${definitionFileName(index)}`,
          bytes: encodeText(textScene),
          mediaType: 'text/plain',
          sourceIds: [definition.id],
          state: 'approximate',
        });
        expectations.push({
          scenePath,
          nodes: [
            { path: rootName, type: 'Node2D', siblingIndex: 0 },
            { path: `${rootName}/QA`, type: 'VBoxContainer', siblingIndex: 0 },
            {
              path: `${rootName}/QA/Question`,
              type: 'Label',
              siblingIndex: 0,
              label: {
                text: definition.text,
                fontSize: definition.fontSize,
                color: definition.color,
                horizontalAlignment,
                verticalAlignment,
                ...(definition.font === undefined
                  ? {}
                  : {
                      fontFace: definition.font.face,
                      fontWeight: definition.font.weight,
                      fontItalic: definition.font.italic,
                    }),
              },
            },
            ...answers.map((answer, answerIndex) => ({
              path: `${rootName}/QA/Answer${String(answerIndex + 1)}`,
              type: 'Button',
              siblingIndex: answerIndex + 1,
              buttonText: answer.text,
            })),
          ],
        });
        continue;
      }
      const labelProps: (readonly [string, PropValue])[] = [
        ['offset_left', num(0)],
        ['offset_top', num(0)],
        ['offset_right', num(definition.boxSize.width)],
        ['offset_bottom', num(definition.boxSize.height)],
        ['text', str(definition.text)],
        [
          'theme_override_colors/font_color',
          color(...(definition.color.map((c) => c / 255) as [number, number, number]), 1),
        ],
        ['theme_override_font_sizes/font_size', num(definition.fontSize)],
      ];
      addAlignment(labelProps);
      if (definition.font !== undefined) labelProps.push(fontProp(definition.font));
      const textScene = serializeScene({
        extResources: [],
        ...(subResources.length === 0 ? {} : { subResources }),
        nodes: [
          { name: rootName, type: 'Node2D' },
          {
            name: 'Label',
            type: 'Label',
            parent: '.',
            props: labelProps,
          },
        ],
      });
      files.push({
        path: `game/objects/${definitionFileName(index)}`,
        bytes: encodeText(textScene),
        mediaType: 'text/plain',
        sourceIds: [definition.id],
        state: 'approximate',
      });
      expectations.push({
        scenePath,
        nodes: [
          { path: rootName, type: 'Node2D', siblingIndex: 0 },
          {
            path: `${rootName}/Label`,
            type: 'Label',
            siblingIndex: 0,
            label: {
              text: definition.text,
              fontSize: definition.fontSize,
              color: definition.color,
              horizontalAlignment,
              verticalAlignment,
              ...(definition.font === undefined
                ? {}
                : {
                    fontFace: definition.font.face,
                    fontWeight: definition.font.weight,
                    fontItalic: definition.font.italic,
                  }),
            },
          },
        ],
      });
      continue;
    }
    if (definition.kind === 'empty') {
      // A non-visual object still owns placements. An empty Node2D keeps the
      // instance at the right position and in the right draw order without
      // inventing a texture or a label.
      const scenePath = `res://objects/${definitionFileName(index)}`;
      const rootName = definitionNodeName(index);
      definitionSceneById.set(definition.id, scenePath);
      const rectangle = definition.rectangle;
      const fillNode: SceneNode | undefined =
        rectangle === undefined
          ? undefined
          : {
              name: 'Fill',
              type: 'ColorRect',
              parent: '.',
              props: [
                ['offset_left', num(0)],
                ['offset_top', num(0)],
                ['offset_right', num(rectangle.width)],
                ['offset_bottom', num(rectangle.height)],
                [
                  'color',
                  color(
                    toColorChannel(rectangle.color[0]),
                    toColorChannel(rectangle.color[1]),
                    toColorChannel(rectangle.color[2]),
                    1,
                  ),
                ],
                ['mouse_filter', num(2)],
              ],
            };
      const emptyScene = serializeScene({
        extResources: [],
        nodes: [{ name: rootName, type: 'Node2D' }, ...(fillNode === undefined ? [] : [fillNode])],
      });
      files.push({
        path: `game/objects/${definitionFileName(index)}`,
        bytes: encodeText(emptyScene),
        mediaType: 'text/plain',
        sourceIds: [definition.id],
        state: 'approximate',
      });
      expectations.push({
        scenePath,
        nodes: [
          { path: rootName, type: 'Node2D', siblingIndex: 0 },
          ...(rectangle === undefined
            ? []
            : [
                {
                  path: `${rootName}/Fill`,
                  type: 'ColorRect',
                  siblingIndex: 0,
                  rectSize: [rectangle.width, rectangle.height] as const,
                  color: [
                    toColorChannel(rectangle.color[0]),
                    toColorChannel(rectangle.color[1]),
                    toColorChannel(rectangle.color[2]),
                    1,
                  ] as const,
                } satisfies ExpectedNode,
              ]),
        ],
      });
      continue;
    }
    const used = new Set<string>();
    const scenePath = `res://objects/${definitionFileName(index)}`;
    definitionSceneById.set(definition.id, scenePath);
    const rootName = definitionNodeName(index);
    const actionPointOffset: Vec2 = [
      definition.actionPoint[0] - definition.origin[0],
      definition.actionPoint[1] - definition.origin[1],
    ];
    const plans = planActiveAnimations(definition, ir.frameRate);
    if (plans.length > 0) {
      const initialPlan = plans[0];
      if (initialPlan === undefined) {
        throw new DiagnosticError('E_UNRESOLVED_REFERENCE', { target: definition.id });
      }
      const extResources: ExtResource[] = [];
      const extIdByAsset = new Map<string, string>();
      for (const plan of plans) {
        for (const assetId of plan.frames) {
          if (extIdByAsset.has(assetId)) continue;
          const path = assetPathById.get(assetId);
          if (path === undefined) {
            throw new DiagnosticError('E_UNRESOLVED_REFERENCE', { target: assetId });
          }
          const id = resourceId('Texture2D', path, used);
          extResources.push({ type: 'Texture2D', path, id });
          extIdByAsset.set(assetId, id);
        }
      }
      const spriteFramesId = resourceId('SpriteFrames', definition.id, used);
      const approximateRepeat = plans.some(
        (plan) => plan.repeat > 1 || plan.repeatFrom > 0,
      );
      if (approximateRepeat) {
        // SpriteFrames has a boolean loop and no repeat count or restart
        // frame. repeat 0 (forever) and repeat 1 (once) are exact; other
        // counts are emitted as one pass and reported here.
        issues.push(
          issue(
            'W_APPROXIMATE',
            { effect: 'animation-repeat-or-repeat-from' },
            { sourceId: definition.id },
          ),
        );
      }
      // Fusion animations start at frame 0. `frameIndex` remains the static
      // fallback for IR documents without animation data.
      const initialFrame = 0;
      const text = serializeScene({
        extResources,
        subResources: [
          {
            type: 'SpriteFrames',
            id: spriteFramesId,
            props: [['animations', raw(serializeSpriteFrames(plans, extIdByAsset))]],
          },
        ],
        nodes: [
          { name: rootName, type: 'Node2D' },
          {
            name: 'Sprite',
            type: 'AnimatedSprite2D',
            parent: '.',
            props: [
              ['sprite_frames', subResource(spriteFramesId)],
              ['animation', stringName(initialPlan.name)],
              ['autoplay', stringName(initialPlan.name)],
              ['frame', num(initialFrame)],
              ['centered', bool(false)],
              ['offset', vec2(...offsetFor(definition.origin))],
            ],
          },
          {
            name: 'ActionPoint',
            type: 'Marker2D',
            parent: '.',
            props: [['position', vec2(...actionPointOffset)]],
          },
        ],
      });
      files.push({
        path: `game/objects/${definitionFileName(index)}`,
        bytes: encodeText(text),
        mediaType: 'text/plain',
        sourceIds: [definition.id],
        state: approximateRepeat ? 'approximate' : 'native',
      });
      expectations.push({
        scenePath,
        nodes: [
          { path: rootName, type: 'Node2D', siblingIndex: 0 },
          {
            path: `${rootName}/Sprite`,
            type: 'AnimatedSprite2D',
            offset: offsetFor(definition.origin),
            centered: false,
            spriteFrames: {
              animations: plans.map((plan) => ({
                name: plan.name,
                textures: plan.frames.map((assetId) => assetPathById.get(assetId) ?? ''),
                fps: plan.fps,
                loop: plan.loop,
              })),
              initialAnimation: initialPlan.name,
              initialFrame,
            },
            siblingIndex: 0,
          },
          {
            path: `${rootName}/ActionPoint`,
            type: 'Marker2D',
            position: actionPointOffset,
            siblingIndex: 1,
          },
        ],
      });
      continue;
    }
    const texturePath = assetPathById.get(definition.assetId);
    if (texturePath === undefined) {
      throw new DiagnosticError('E_UNRESOLVED_REFERENCE', { target: definition.assetId });
    }
    const textureId = resourceId('Texture2D', texturePath, used);

    const text = serializeScene({
      extResources: [{ type: 'Texture2D', path: texturePath, id: textureId }],
      nodes: [
        { name: rootName, type: 'Node2D' },
        {
          name: 'Sprite',
          type: 'Sprite2D',
          parent: '.',
          props: [
            ['texture', extResource(textureId)],
            ['centered', bool(false)],
            ['offset', vec2(...offsetFor(definition.origin))],
          ],
        },
        {
          name: 'ActionPoint',
          type: 'Marker2D',
          parent: '.',
          props: [['position', vec2(...actionPointOffset)]],
        },
      ],
    });

    files.push({
      path: `game/objects/${definitionFileName(index)}`,
      bytes: encodeText(text),
      mediaType: 'text/plain',
      sourceIds: [definition.id],
      state: 'native',
    });

    expectations.push({
      scenePath,
      nodes: [
        { path: rootName, type: 'Node2D', siblingIndex: 0 },
        {
          path: `${rootName}/Sprite`,
          type: 'Sprite2D',
          offset: offsetFor(definition.origin),
          centered: false,
          texturePath,
          siblingIndex: 0,
        },
        {
          path: `${rootName}/ActionPoint`,
          type: 'Marker2D',
          position: actionPointOffset,
          siblingIndex: 1,
        },
      ],
    });
  }

  for (const frame of ir.frames) {
    const built = buildFrameScene(ir, frame, {
      definitionSceneById,
      definitionById,
      assetPathById,
      issues,
      attachRuntime: framesWithProgram.has(frame.id),
      attachFrameFx: framesWithFx.has(frame.id),
      ...(menuData === undefined ? {} : { menu: menuData }),
    });
    layouts.push({ frameId: frame.id, instanceNodePaths: built.instanceNodePaths });
    files.push({
      path: `game/frames/${frameFileName(frame)}`,
      bytes: encodeText(built.text),
      mediaType: 'text/plain',
      sourceIds: [frame.id, ...built.instanceIds],
      state: built.state,
    });
    expectations.push(built.expectation);
  }

  const runtimeData = buildEventRuntimeData(ir, analysis, layouts);
  if (runtimeData.frames.length > 0) {
    files.push({
      path: EVENT_RUNTIME_SCRIPT_PATH,
      bytes: encodeText(EVENT_RUNTIME_GD),
      mediaType: 'text/plain',
      sourceIds: runtimeData.frames.map((frame) => frame.frameId),
      state: 'runtime',
    });
    files.push({
      path: EVENT_DATA_PATH,
      bytes: encodeText(`${JSON.stringify(runtimeData, null, 2)}\n`),
      mediaType: 'application/json',
      sourceIds: runtimeData.frames.map((frame) => frame.frameId),
      state: 'runtime',
    });
  }
  if (runtimeData.frames.length > 0 || menuData !== undefined) {
    files.push({
      path: EVENT_STATE_SCRIPT_PATH,
      bytes: encodeText(EVENT_STATE_GD),
      mediaType: 'text/plain',
      sourceIds:
        runtimeData.frames.length > 0
          ? runtimeData.frames.map((frame) => frame.frameId)
          : [ir.id],
      state: 'runtime',
    });
  }
  if (menuData !== undefined) {
    files.push({
      path: MENU_RUNTIME_SCRIPT_PATH,
      bytes: encodeText(MENU_RUNTIME_GD),
      mediaType: 'text/plain',
      sourceIds: [ir.id],
      state: 'runtime',
    });
    files.push({
      path: MENU_DATA_PATH,
      bytes: encodeText(`${JSON.stringify(menuData, null, 2)}\n`),
      mediaType: 'application/json',
      sourceIds: [ir.id],
      state: 'runtime',
    });
  }

  if (framesWithFx.size > 0) {
    files.push({
      path: FRAME_RUNTIME_SCRIPT_PATH,
      bytes: encodeText(FRAME_RUNTIME_GD),
      mediaType: 'text/plain',
      sourceIds: [...framesWithFx],
      state: 'runtime',
    });
  }

  const startFrame = ir.frames.find((frame) => frame.id === ir.startFrame);
  if (startFrame === undefined) {
    throw new DiagnosticError('E_UNRESOLVED_REFERENCE', { target: ir.startFrame });
  }

  const used = new Set<string>();
  const startPath = `res://frames/${frameFileName(startFrame)}`;
  const mainExt = resourceId('PackedScene', startPath, used);
  const mainScene = serializeScene({
    extResources: [{ type: 'PackedScene', path: startPath, id: mainExt }],
    nodes: [
      { name: 'Main', type: 'Node2D' },
      { name: frameSceneName(startFrame), parent: '.', instance: mainExt },
    ],
  });
  files.push({
    path: 'game/main.tscn',
    bytes: encodeText(mainScene),
    mediaType: 'text/plain',
    sourceIds: [ir.id, startFrame.id],
    state: 'native',
  });

  const clear = startFrame.background;
  files.push({
    path: 'game/project.godot',
    bytes: encodeText(
      serializeProjectSettings({
        name: ir.title,
        mainScene: 'res://main.tscn',
        viewportWidth: ir.frameSize.width,
        viewportHeight: ir.frameSize.height,
        clearColor: [toColorChannel(clear[0]), toColorChannel(clear[1]), toColorChannel(clear[2]), 1],
      }),
    ),
    mediaType: 'text/plain',
    sourceIds: [ir.id],
    state: 'native',
  });

  return {
    files,
    issues,
    expectations,
    counts: {
      frames: ir.frames.length,
      definitions: ir.definitions.length,
      instances: ir.instances.length,
      assets: ir.assets.length,
      transparentPixels,
    },
  };
}

interface FrameBuildContext {
  readonly definitionSceneById: ReadonlyMap<string, string>;
  readonly definitionById: ReadonlyMap<string, DefinitionIR>;
  readonly assetPathById: ReadonlyMap<string, string>;
  readonly issues: Issue[];
  readonly attachRuntime: boolean;
  readonly attachFrameFx: boolean;
  readonly menu?: RuntimeMenuData;
}

function buildFrameScene(
  ir: ProjectIR,
  frame: FrameIR,
  context: FrameBuildContext,
): {
  text: string;
  expectation: SceneExpectation;
  instanceIds: string[];
  instanceNodePaths: Map<string, string>;
  state: ConversionState;
} {
  const used = new Set<string>();
  const extResources: ExtResource[] = [];
  const nodes: SceneNode[] = [];
  const expectedNodes: ExpectedNode[] = [];
  const rootName = frameSceneName(frame);
  const background = frame.background;
  const frameSize = frame.size ?? ir.frameSize;

  nodes.push({ name: rootName, type: 'Node2D' });

  // Backdrop first so every layer draws on top of it.
  nodes.push({
    name: 'Backdrop',
    type: 'ColorRect',
    parent: '.',
    props: [
      ['offset_right', num(frameSize.width)],
      ['offset_bottom', num(frameSize.height)],
      ['color', color(toColorChannel(background[0]), toColorChannel(background[1]), toColorChannel(background[2]), 1)],
      ['mouse_filter', num(2)],
    ],
  });
  expectedNodes.push({ path: `${rootName}/Backdrop`, type: 'ColorRect', siblingIndex: 0 });

  const orderedLayers = [...frame.layers].sort((left, right) => left.index - right.index);
  const instanceIds: string[] = [];
  const instanceNodePaths = new Map<string, string>();
  let frameInstancePosition = 0;
  let layerSibling = 1;
  let state: ConversionState = 'native';

  for (const [layerPosition, layer] of orderedLayers.entries()) {
    const layerName = layerNodeName(layerPosition);
    if (layer.scroll[0] !== 1 || layer.scroll[1] !== 1) {
      context.issues.push(
        issue('W_APPROXIMATE', { layerId: layer.id, effect: 'scroll-coefficient' }, { sourceId: layer.id }),
      );
      state = 'approximate';
    }
    nodes.push({
      name: layerName,
      type: 'Node2D',
      parent: '.',
      props: layer.visible ? [] : [['visible', bool(false)]],
    });
    expectedNodes.push({ path: `${rootName}/${layerName}`, type: 'Node2D', siblingIndex: layerSibling });
    layerSibling += 1;

    const layerInstances = ir.instances
      .filter((instance) => instance.frameId === frame.id && instance.layerId === layer.id)
      .sort((left, right) => left.drawOrder - right.drawOrder);

    let instanceSibling = 0;
    for (const instance of layerInstances) {
      frameInstancePosition += 1;
      const nodeName = instanceNodeName(frameInstancePosition);
      const nodePath = `${layerName}/${nodeName}`;
      const definition = context.definitionById.get(instance.definitionId);
      if (definition === undefined) {
        throw new DiagnosticError('E_UNRESOLVED_REFERENCE', { target: instance.definitionId });
      }
      const scenePath = context.definitionSceneById.get(definition.id);
      if (scenePath === undefined) {
        throw new DiagnosticError('E_UNRESOLVED_REFERENCE', { target: definition.id });
      }
      let extId = extResources.find((resource) => resource.path === scenePath)?.id;
      if (extId === undefined) {
        extId = resourceId('PackedScene', scenePath, used);
        extResources.push({ type: 'PackedScene', path: scenePath, id: extId });
      }

      const props: (readonly [string, PropValue])[] = [['position', vec2(...instance.position)]];
      if (instance.visible === false) props.push(['visible', bool(false)]);
      nodes.push({ name: nodeName, parent: layerName, instance: extId, props });
      instanceIds.push(instance.id);
      instanceNodePaths.set(instance.id, nodePath);

      expectedNodes.push({
        path: `${rootName}/${nodePath}`,
        type: 'Node2D',
        position: instance.position,
        siblingIndex: instanceSibling,
      });
      instanceSibling += 1;

      if (definition.kind === 'text') {
        if (definition.answers !== undefined && definition.answers.length > 0) {
          expectedNodes.push({
            path: `${rootName}/${nodePath}/QA`,
            type: 'VBoxContainer',
            siblingIndex: 0,
          });
          expectedNodes.push({
            path: `${rootName}/${nodePath}/QA/Question`,
            type: 'Label',
            siblingIndex: 0,
          });
          for (const [answerIndex, answer] of definition.answers.entries()) {
            expectedNodes.push({
              path: `${rootName}/${nodePath}/QA/Answer${String(answerIndex + 1)}`,
              type: 'Button',
              siblingIndex: answerIndex + 1,
              buttonText: answer.text,
            });
          }
        } else {
          expectedNodes.push({
            path: `${rootName}/${nodePath}/Label`,
            type: 'Label',
            siblingIndex: 0,
          });
        }
        continue;
      }
      if (definition.kind === 'empty') {
        if (definition.rectangle !== undefined) {
          expectedNodes.push({
            path: `${rootName}/${nodePath}/Fill`,
            type: 'ColorRect',
            siblingIndex: 0,
          });
        }
        continue;
      }

      const origin = instance.originOverride ?? definition.origin;
      if (instance.originOverride !== undefined) {
        // Overriding an instanced child is how Fusion's per-placement origin is
        // preserved without duplicating the object scene.
        nodes.push({
          name: 'Sprite',
          parent: nodePath,
          index: 0,
          props: [['offset', vec2(...offsetFor(origin))]],
        });
        nodes.push({
          name: 'ActionPoint',
          parent: nodePath,
          index: 1,
          props: [
            ['position', vec2(definition.actionPoint[0] - origin[0], definition.actionPoint[1] - origin[1])],
          ],
        });
      }

      const animated =
        definition.kind === 'active' &&
        planActiveAnimations(definition, ir.frameRate).length > 0;
      expectedNodes.push({
        path: `${rootName}/${nodePath}/Sprite`,
        type: animated ? 'AnimatedSprite2D' : 'Sprite2D',
        offset: offsetFor(origin),
        centered: false,
        ...(animated
          ? {}
          : { texturePath: context.assetPathById.get(definition.assetId) ?? '' }),
        siblingIndex: 0,
      });
    }
  }

  if (context.attachFrameFx) {
    const scriptId = resourceId('Script', FRAME_RUNTIME_RESOURCE_PATH, used);
    extResources.push({
      type: 'Script',
      path: FRAME_RUNTIME_RESOURCE_PATH,
      id: scriptId,
    });
    const fadeIn = frame.fadeIn;
    const fadeOut = frame.fadeOut;
    const frameFxProps: (readonly [string, PropValue])[] = [
      ['script', extResource(scriptId)],
    ];
    if (fadeIn !== undefined) {
      frameFxProps.push(['fade_in_duration_ms', num(fadeIn.durationMs)]);
      frameFxProps.push([
        'fade_in_color',
        color(
          toColorChannel(fadeIn.color[0]),
          toColorChannel(fadeIn.color[1]),
          toColorChannel(fadeIn.color[2]),
          1,
        ),
      ]);
    }
    if (fadeOut !== undefined) {
      frameFxProps.push(['fade_out_duration_ms', num(fadeOut.durationMs)]);
      frameFxProps.push([
        'fade_out_color',
        color(
          toColorChannel(fadeOut.color[0]),
          toColorChannel(fadeOut.color[1]),
          toColorChannel(fadeOut.color[2]),
          1,
        ),
      ]);
    }
    frameFxProps.push(['window_title', str(frame.name)]);
    frameFxProps.push(['title_in_window', bool(frame.showTitleInWindow === true)]);
    nodes.push({
      name: 'FrameFx',
      type: 'CanvasLayer',
      parent: '.',
      props: frameFxProps,
    });
    expectedNodes.push({
      path: `${rootName}/FrameFx`,
      type: 'CanvasLayer',
      siblingIndex: layerSibling,
    });
    layerSibling += 1;
    if (state === 'native') state = 'runtime';
  }

  if (context.attachRuntime) {
    const scriptId = resourceId('Script', EVENT_RUNTIME_RESOURCE_PATH, used);
    extResources.push({
      type: 'Script',
      path: EVENT_RUNTIME_RESOURCE_PATH,
      id: scriptId,
    });
    nodes.push({
      name: 'EventRuntime',
      type: 'Node',
      parent: '.',
      props: [
        ['script', extResource(scriptId)],
        ['frame_index', num(frame.index)],
      ],
    });
    expectedNodes.push({
      path: `${rootName}/EventRuntime`,
      type: 'Node',
      siblingIndex: layerSibling,
    });
    layerSibling += 1;
    if (state === 'native') state = 'runtime';
  }

  if (context.menu !== undefined) {
    const scriptId = resourceId('Script', MENU_RUNTIME_RESOURCE_PATH, used);
    extResources.push({
      type: 'Script',
      path: MENU_RUNTIME_RESOURCE_PATH,
      id: scriptId,
    });
    nodes.push({
      name: 'MenuLayer',
      type: 'CanvasLayer',
      parent: '.',
      props: [
        ['script', extResource(scriptId)],
        ['layer', num(60)],
      ],
    });
    expectedNodes.push({
      path: `${rootName}/MenuLayer`,
      type: 'CanvasLayer',
      siblingIndex: layerSibling,
    });
    layerSibling += 1;
    nodes.push({
      name: 'MenuBar',
      type: 'MenuBar',
      parent: 'MenuLayer',
      props: [
        ['offset_left', num(0)],
        ['offset_top', num(0)],
        ['offset_right', num(frameSize.width)],
        ['offset_bottom', num(32)],
      ],
    });
    expectedNodes.push({
      path: `${rootName}/MenuLayer/MenuBar`,
      type: 'MenuBar',
      siblingIndex: 0,
    });
    for (const [menuIndex] of context.menu.items.entries()) {
      const popupName = `Menu_${String(menuIndex + 1).padStart(4, '0')}`;
      nodes.push({
        name: popupName,
        type: 'PopupMenu',
        parent: 'MenuLayer/MenuBar',
      });
      expectedNodes.push({
        path: `${rootName}/MenuLayer/MenuBar/${popupName}`,
        type: 'PopupMenu',
        siblingIndex: menuIndex,
      });
    }
    if (state === 'native') state = 'runtime';
  }

  return {
    text: serializeScene({ extResources, nodes }),
    expectation: { scenePath: `res://frames/${frameFileName(frame)}`, nodes: expectedNodes },
    instanceIds,
    instanceNodePaths,
    state,
  };
}
