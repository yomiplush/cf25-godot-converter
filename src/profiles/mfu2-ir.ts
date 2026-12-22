/**
 * Turns a parsed MFU2 project into the intermediate representation.
 *
 * Frames, layers, objects and instances are read from the file; artwork is
 * decoded from the image bank and handed to the pipeline out of band, so the IR
 * still carries no pixel data.
 *
 * Objects without images become text labels (strings, counters, lives) or
 * empty Node2D placeholders (Actives whose animations contain no frames,
 * extensions without images, backdrops without a picture). Anything whose
 * visual is still unknown stays unsupported and is reported; placeholders are
 * reported once as a single summary issue.
 */

import { issue, type Issue } from '../core/diagnostics.ts';
import type { RgbaImage } from '../convert/png.ts';
import type {
  ActiveAnimationDirectionIR,
  ActiveAnimationIR,
  ActiveDefinitionIR,
  AssetIR,
  DefinitionIR,
  EventIR,
  EventItemIR,
  EventParameterIR,
  FrameIR,
  InstanceIR,
  LayerIR,
  ProjectIR,
  TextDefinitionIR,
} from '../ir/types.ts';
import {
  analyzeProjectEvents,
  SUPPORTED_ACTION_KEYS,
  SUPPORTED_CONDITION_KEYS,
} from '../events/semantics.ts';
import { decodeMfaImage } from './mfu2-images.ts';
import { actionName, conditionName } from './mfu2-event-names.ts';
import type {
  EventActionRecord,
  EventConditionRecord,
  EventParameterRecord,
  EventRecord,
} from './mfu2-events.ts';
import type { ImageRecord, Mfu2Project, ObjectRecord } from './mfu2.ts';

export interface PreservedBlock {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly sourceId: string;
}

export interface Mfu2Conversion {
  readonly ir: ProjectIR;
  readonly images: Map<string, RgbaImage>;
  readonly issues: readonly Issue[];
  /** Data that is kept verbatim because it cannot be converted yet. */
  readonly preserved: readonly PreservedBlock[];
  /** Structured summaries added to the report (not part of the Godot project). */
  readonly reports: readonly { readonly path: string; readonly bytes: Uint8Array }[];
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function mfu2ToConversion(bytes: Uint8Array, project: Mfu2Project): Mfu2Conversion | null {
  const first = project.frames[0];
  if (first === undefined) return null;

  const issues: Issue[] = [];
  const images = new Map<string, RgbaImage>();
  const imageById = new Map(project.banks.images.map((image) => [image.handle, image]));
  const assets: AssetIR[] = [];
  const assetByImage = new Map<number, AssetIR | null>();
  const definitions: DefinitionIR[] = [];
  const instances: InstanceIR[] = [];
  const frames: FrameIR[] = [];
  let skippedInstances = 0;
  let skippedObjects = 0;
  let placeholderObjects = 0;
  let placeholderInstances = 0;
  const preserved: PreservedBlock[] = [];

  for (const [frameIndex, frame] of project.frames.entries()) {
    const frameId = `frame:${frame.handle}`;
    const layers: LayerIR[] = frame.layers.map((layer, layerIndex) => ({
      id: `${frameId}/layer:${layerIndex}`,
      index: layerIndex,
      name: layer.name,
      visible: !layer.hiddenAtStart,
      scroll: [layer.scroll[0], layer.scroll[1]],
    }));
    if (layers.length === 0) {
      layers.push({ id: `${frameId}/layer:0`, index: 0, name: 'Layer 1', visible: true, scroll: [1, 1] });
    }

    // Event conditions/actions address objects by their OI index in the
    // frame's object list, not by the object's file handle. The two happen to
    // coincide in some frames, which makes testing with one sample misleading.
    const definitionByObjectHandle = new Map<number, DefinitionIR>();
    for (const object of frame.objects) {
      const definition = buildDefinition(object, frameId, imageById, bytes, images, assetByImage, assets, issues);
      if (definition === null) {
        skippedObjects += 1;
        continue;
      }
      definitions.push(definition);
      if (definition.kind === 'empty') placeholderObjects += 1;
      definitionByObjectHandle.set(object.handle, definition);
    }
    // Events use the event-editor handle table (`EvOb`), which is not the
    // frame object handle. Resolve through that table before looking up the
    // definition.
    const eventHandleToFrameHandle = new Map<number, number>();
    for (const eventObject of frame.eventObjects) {
      if (eventObject.objectType === 1 && eventObject.frameHandle !== undefined) {
        eventHandleToFrameHandle.set(eventObject.handle, eventObject.frameHandle);
      }
    }

    let drawOrder = 0;
    for (const instance of frame.instances) {
      const definition = definitionByObjectHandle.get(instance.objectHandle);
      if (definition === undefined) {
        skippedInstances += 1;
        continue;
      }
      const layerIndex =
        instance.layer >= 0 && instance.layer < layers.length ? instance.layer : 0;
      instances.push({
        id: `${frameId}/instance:${instance.handle}`,
        definitionId: definition.id,
        frameId,
        layerId: `${frameId}/layer:${layerIndex}`,
        position: [instance.x, instance.y],
        drawOrder,
      });
      if (definition.kind === 'empty') placeholderInstances += 1;
      drawOrder += 1;
    }

    if (frame.eventsRange.length > 0) {
      preserved.push({
        path: `game/custom/events/f_${String(frameIndex + 1).padStart(4, '0')}.bin`,
        bytes: bytes.subarray(
          frame.eventsRange.offset,
          frame.eventsRange.offset + frame.eventsRange.length,
        ),
        sourceId: frameId,
      });
    }

    const events = frame.events.map((event, eventIndex) =>
      convertEvent(event, eventIndex, frameId, eventHandleToFrameHandle, definitionByObjectHandle),
    );

    frames.push({
      id: frameId,
      index: frameIndex + 1,
      name: frame.name,
      size: { width: frame.width, height: frame.height },
      background: [
        clampByte(frame.background[0]),
        clampByte(frame.background[1]),
        clampByte(frame.background[2]),
      ],
      layers,
      ...(events.length === 0 ? {} : { events }),
    });
  }

  if (skippedObjects > 0) {
    issues.push(
      issue(
        'W_UNSUPPORTED_ELEMENT',
        { count: skippedObjects, element: 'objects-with-unsupported-visual' },
        { sourceId: 'mfa:objects' },
      ),
    );
  }
  if (skippedInstances > 0) {
    issues.push(
      issue(
        'W_UNSUPPORTED_ELEMENT',
        { count: skippedInstances, element: 'instances-of-unsupported-objects' },
        { sourceId: 'mfa:instances' },
      ),
    );
  }
  if (placeholderObjects > 0) {
    issues.push(
      issue(
        'I_PLACEHOLDER_OBJECTS',
        { count: placeholderObjects, instances: placeholderInstances },
        { sourceId: 'mfa:objects' },
      ),
    );
  }
  const ir: ProjectIR = {
    schemaVersion: 1,
    id: `project:${project.header.editorBuild}:${project.header.name}`,
    title: project.header.name.length > 0 ? project.header.name : 'Fusion project',
    frameSize: { width: first.width, height: first.height },
    frameRate: project.app.frameRate > 0 ? project.app.frameRate : 60,
    startFrame: frames[0]?.id ?? '',
    assets,
    definitions,
    frames,
    instances,
  };
  const analysis = analyzeProjectEvents(ir);
  const analysisByFrame = new Map(analysis.frames.map((frame) => [frame.frameId, frame]));
  let framesWithoutExecutableEvents = 0;
  for (const [frameIndex, frame] of project.frames.entries()) {
    const frameAnalysis = analysisByFrame.get(frames[frameIndex]?.id ?? '');
    if (frameAnalysis === undefined) continue;
    for (const summary of frameAnalysis.unsupported) {
      issues.push(
        issue(
          summary.kind === 'condition'
            ? 'W_EVENT_CONDITION_UNSUPPORTED'
            : 'W_EVENT_ACTION_UNSUPPORTED',
          {
            objectType: summary.objectType,
            id: summary.id,
            count: summary.count,
            reason: summary.reason,
          },
          { sourceId: frameAnalysis.frameId },
        ),
      );
    }
    if (frame.eventsRange.length > 0 && frameAnalysis.stats.executableLines === 0) {
      framesWithoutExecutableEvents += 1;
    }
  }
  if (framesWithoutExecutableEvents > 0) {
    issues.push(
      issue(
        'W_EVENTS_NOT_EXECUTED',
        { count: framesWithoutExecutableEvents },
        { sourceId: 'mfa:events' },
      ),
    );
  }
  const eventsJson = {
    schemaVersion: 1,
    note: 'Decoded event programs. "executable" lines are the ones emitted to game/custom/events/events.json and run by the bundled GDScript runtime; every unsupported condition, action or parameter is listed here and in report/issues.json.',
    supported: {
      conditions: SUPPORTED_CONDITION_KEYS.map((key) => {
        const [objectType = 0, id = 0] = key.split(':').map(Number);
        return { objectType, id, name: conditionName(objectType, id) };
      }),
      actions: SUPPORTED_ACTION_KEYS.map((key) => {
        const [objectType = 0, id = 0] = key.split(':').map(Number);
        return { objectType, id, name: actionName(objectType, id) };
      }),
    },
    totals: analysis.totals,
    frames: ir.frames.map((frame) => {
      const parsedFrame = project.frames[frame.index - 1];
      const frameAnalysis = analysisByFrame.get(frame.id);
      const lineByEvent = new Map(
        (frameAnalysis?.lines ?? []).map((line) => [line.event.id, line]),
      );
      return {
        frame: frame.name,
        index: frame.index,
        frameId: frame.id,
        eventsRead: parsedFrame?.eventsRead ?? false,
        eventCount: frame.events?.length ?? 0,
        conditionCount: (frame.events ?? []).reduce(
          (sum, event) => sum + event.conditions.length,
          0,
        ),
        actionCount: (frame.events ?? []).reduce(
          (sum, event) => sum + event.actions.length,
          0,
        ),
        stats: frameAnalysis?.stats,
        unsupported: frameAnalysis?.unsupported ?? [],
        events: (frame.events ?? []).map((event) => {
          const line = lineByEvent.get(event.id);
          return {
            ...event,
            kind: line?.kind,
            conditions: event.conditions.map((condition, conditionIndex) => {
              const analysisEntry = line?.conditions[conditionIndex];
              return {
                ...condition,
                name: conditionName(condition.objectType, condition.id),
                supported: analysisEntry?.supported ?? false,
                ...(analysisEntry?.reason === undefined ? {} : { reason: analysisEntry.reason }),
              };
            }),
            actions: event.actions.map((action, actionIndex) => {
              const analysisEntry = line?.actions[actionIndex];
              return {
                ...action,
                name: actionName(action.objectType, action.id),
                supported: analysisEntry?.supported ?? false,
                ...(analysisEntry?.reason === undefined ? {} : { reason: analysisEntry.reason }),
              };
            }),
          };
        }),
      };
    }),
  };
  const reports = [
    {
      path: 'report/events.json',
      bytes: new TextEncoder().encode(`${JSON.stringify(eventsJson, null, 2)}\n`),
    },
  ];
  return { ir, images, issues, preserved, reports };
}

function clampAnimationSpeed(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.trunc(value)));
}

function sanitizeAnimationDirection(value: number): number | undefined {
  if (!Number.isInteger(value) || value < 0 || value > 31) return undefined;
  return value;
}

function sanitizeAnimationRepeat(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(Math.trunc(value), 65535);
}

function sanitizeAnimationRepeatFrom(value: number, frameCount: number): number {
  if (!Number.isFinite(value) || value < 0 || frameCount <= 0) return 0;
  return Math.min(Math.trunc(value), frameCount - 1);
}

function resolveImageAsset(
  handle: number,
  object: ObjectRecord,
  imageById: ReadonlyMap<number, ImageRecord>,
  bytes: Uint8Array,
  images: Map<string, RgbaImage>,
  assetByImage: Map<number, AssetIR | null>,
  assets: AssetIR[],
  issues: Issue[],
): AssetIR | null {
  if (assetByImage.has(handle)) return assetByImage.get(handle) ?? null;
  const record = imageById.get(handle);
  if (record === undefined) {
    issues.push(
      issue(
        'E_UNRESOLVED_REFERENCE',
        { path: object.name, target: `image:${handle}` },
        { sourceId: `object:${object.handle}` },
      ),
    );
    assetByImage.set(handle, null);
    return null;
  }
  const decoded = decodeMfaImage(bytes, record);
  if (!decoded.ok) {
    issues.push(
      issue(
        'E_ASSET_UNSUPPORTED',
        { path: `${object.name} (${decoded.reason})` },
        { sourceId: `image:${handle}` },
      ),
    );
    assetByImage.set(handle, null);
    return null;
  }
  const asset: AssetIR = {
    id: `image:${handle}`,
    kind: 'image',
    width: decoded.image.width,
    height: decoded.image.height,
    source: { kind: 'decoded', ref: `mfa:${handle}` },
  };
  images.set(asset.id, decoded.image);
  assets.push(asset);
  assetByImage.set(handle, asset);
  return asset;
}

function buildDefinition(
  object: ObjectRecord,
  frameId: string,
  imageById: ReadonlyMap<number, ImageRecord>,
  bytes: Uint8Array,
  images: Map<string, RgbaImage>,
  assetByImage: Map<number, AssetIR | null>,
  assets: AssetIR[],
  issues: Issue[],
): DefinitionIR | null {
  let animations: ActiveAnimationIR[] | undefined;
  let initialAsset: AssetIR | undefined;
  let initialRecord: ImageRecord | undefined;
  const definitionId = `${frameId}/object:${object.handle}`;

  if (object.animations.length > 0) {
    const convertedAnimations: ActiveAnimationIR[] = [];
    let skippedDirections = 0;
    for (const animation of object.animations) {
      const directions: ActiveAnimationDirectionIR[] = [];
      for (const direction of animation.directions) {
        const sanitizedDirection = sanitizeAnimationDirection(direction.direction);
        if (sanitizedDirection === undefined) {
          skippedDirections += 1;
          continue;
        }
        const frames: string[] = [];
        for (const handle of direction.frames) {
          const asset = resolveImageAsset(
            handle,
            object,
            imageById,
            bytes,
            images,
            assetByImage,
            assets,
            issues,
          );
          if (asset === null) continue;
          frames.push(asset.id);
          if (initialAsset === undefined) {
            initialAsset = asset;
            initialRecord = imageById.get(handle);
          }
        }
        const minSpeed = clampAnimationSpeed(direction.minSpeed);
        const maxSpeed = clampAnimationSpeed(direction.maxSpeed);
        const repeat = sanitizeAnimationRepeat(direction.repeat);
        const repeatFrom = sanitizeAnimationRepeatFrom(direction.repeatFrom, frames.length);
        if (minSpeed !== direction.minSpeed || maxSpeed !== direction.maxSpeed) {
          issues.push(
            issue(
              'W_APPROXIMATE',
              { effect: 'animation-speed-clamped' },
              { sourceId: definitionId },
            ),
          );
        }
        if (repeat !== direction.repeat) {
          issues.push(
            issue(
              'W_APPROXIMATE',
              { effect: 'animation-repeat-clamped' },
              { sourceId: definitionId },
            ),
          );
        }
        if (repeatFrom !== direction.repeatFrom) {
          issues.push(
            issue(
              'W_APPROXIMATE',
              { effect: 'animation-repeat-from-clamped' },
              { sourceId: definitionId },
            ),
          );
        }
        directions.push({
          direction: sanitizedDirection,
          frames,
          minSpeed,
          maxSpeed,
          repeat,
          repeatFrom,
        });
      }
      convertedAnimations.push({ name: animation.name, directions });
    }
    if (skippedDirections > 0) {
      issues.push(
        issue(
          'W_UNSUPPORTED_ELEMENT',
          { count: skippedDirections, element: 'animation-directions-outside-0-31' },
          { sourceId: definitionId },
        ),
      );
    }
    animations = convertedAnimations;
  } else {
    const imageHandle = object.imageHandles[0];
    if (imageHandle !== undefined) {
      const asset = resolveImageAsset(
        imageHandle,
        object,
        imageById,
        bytes,
        images,
        assetByImage,
        assets,
        issues,
      );
      if (asset !== null) {
        initialAsset = asset;
        initialRecord = imageById.get(imageHandle);
      }
    }
  }

  if (initialAsset === undefined || initialRecord === undefined) {
    // Objects without artwork still have a place in the scene when they draw
    // text; Fusion's renderer is replaced by a Label (an approximation).
    const labelText =
      object.text ?? (object.initialValue !== undefined ? String(object.initialValue) : undefined);
    if (labelText === undefined) {
      // Actives with no animation frame, backdrops without a picture and
      // extensions without images genuinely draw nothing. Keep their
      // existence so placements and draw order survive, but do not invent
      // artwork. Types whose visual we merely cannot convert yet (score,
      // formatted text, sub-application, quick backdrop) still return null and
      // keep the unsupported warning.
      if (object.type === 1 || object.type === 2 || object.type >= 32) {
        return {
          id: definitionId,
          kind: 'empty',
          name: object.name,
          sourceType: object.typeName,
        };
      }
      return null;
    }
    const box = object.textSize ?? [160, 24];
    const definition: TextDefinitionIR = {
      id: definitionId,
      kind: 'text',
      name: object.name,
      text: labelText,
      color: object.textColor ?? [255, 255, 255],
      boxSize: { width: box[0] > 0 ? box[0] : 160, height: box[1] > 0 ? box[1] : 24 },
      fontSize: object.type === 3 ? 14 : 16,
      sourceType: object.typeName,
      ...(object.initialValue === undefined ? {} : { initialValue: object.initialValue }),
    };
    return definition;
  }

  const definition: ActiveDefinitionIR = {
    id: definitionId,
    kind: 'active',
    name: object.name,
    assetId: initialAsset.id,
    origin: [initialRecord.hotspot[0], initialRecord.hotspot[1]],
    actionPoint: [initialRecord.actionPoint[0], initialRecord.actionPoint[1]],
    frameIndex: 0,
    ...(object.alterableValues === undefined
      ? {}
      : { alterableValues: object.alterableValues }),
    ...(animations === undefined ? {} : { animations }),
  };
  return definition;
}

function convertParameter(parameter: EventParameterRecord): EventParameterIR {
  return {
    code: parameter.code,
    ...(parameter.comparison === undefined ? {} : { comparison: parameter.comparison }),
    ...(parameter.expressions === undefined
      ? {}
      : {
          expressions: parameter.expressions.map((expression) => ({
            objectType: expression.objectType,
            id: expression.id,
            ...(expression.dataSize === undefined ? {} : { dataSize: expression.dataSize }),
            ...(expression.objectInfo === undefined
              ? {}
              : { objectInfo: expression.objectInfo }),
            ...(expression.objectInfoList === undefined
              ? {}
              : { objectInfoList: expression.objectInfoList }),
            ...(expression.value === undefined ? {} : { value: expression.value }),
            ...(expression.index === undefined ? {} : { index: expression.index }),
          })),
        }),
    ...(parameter.short === undefined ? {} : { short: parameter.short }),
    ...(parameter.int === undefined ? {} : { int: parameter.int }),
    ...(parameter.key === undefined ? {} : { key: parameter.key }),
    ...(parameter.object === undefined ? {} : { object: parameter.object }),
    ...(parameter.group === undefined ? {} : { group: parameter.group }),
    ...(parameter.groupPointer === undefined
      ? {}
      : { groupPointer: parameter.groupPointer }),
    ...(parameter.time === undefined ? {} : { time: parameter.time }),
    ...(parameter.every === undefined ? {} : { every: parameter.every }),
    ...(parameter.position === undefined ? {} : { position: parameter.position }),
    ...(parameter.create === undefined ? {} : { create: parameter.create }),
    ...(parameter.string === undefined ? {} : { string: parameter.string }),
  };
}

function convertEventItem(
  item: EventConditionRecord | EventActionRecord,
  eventHandleToFrameHandle: ReadonlyMap<number, number>,
  definitionByObjectHandle: ReadonlyMap<number, DefinitionIR>,
): EventItemIR {
  const frameHandle =
    item.objectType >= 2 &&
    item.objectInfo !== undefined &&
    (item.objectInfoList ?? 0) === 0
      ? eventHandleToFrameHandle.get(item.objectInfo)
      : undefined;
  const targetDefinitionId =
    frameHandle === undefined ? undefined : definitionByObjectHandle.get(frameHandle)?.id;
  return {
    objectType: item.objectType,
    id: item.id,
    flags: item.flags,
    parameterCount: item.parameterCount,
    parameters: (item.parameters ?? []).map(convertParameter),
    ...(item.objectInfo === undefined ? {} : { objectInfo: item.objectInfo }),
    ...(item.objectInfoList === undefined ? {} : { objectInfoList: item.objectInfoList }),
    ...(item.definitionType === undefined ? {} : { definitionType: item.definitionType }),
    ...(item.identifier === undefined ? {} : { identifier: item.identifier }),
    ...(targetDefinitionId === undefined ? {} : { targetDefinitionId }),
    ...(item.parametersTruncated === true ? { parametersTruncated: true } : {}),
  };
}

function convertEvent(
  event: EventRecord,
  index: number,
  frameId: string,
  eventHandleToFrameHandle: ReadonlyMap<number, number>,
  definitionByObjectHandle: ReadonlyMap<number, DefinitionIR>,
): EventIR {
  return {
    id: `${frameId}/event:${index + 1}`,
    index: index + 1,
    flags: event.flags,
    conditions: event.conditions.map((condition) =>
      convertEventItem(condition, eventHandleToFrameHandle, definitionByObjectHandle),
    ),
    actions: event.actions.map((action) =>
      convertEventItem(action, eventHandleToFrameHandle, definitionByObjectHandle),
    ),
  };
}
