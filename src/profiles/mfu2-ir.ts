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
  ActiveDefinitionIR,
  AssetIR,
  DefinitionIR,
  FrameIR,
  InstanceIR,
  LayerIR,
  ProjectIR,
  TextDefinitionIR,
} from '../ir/types.ts';
import { decodeMfaImage } from './mfu2-images.ts';
import { actionName, conditionName } from './mfu2-event-names.ts';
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
  const assetByImage = new Map<number, AssetIR>();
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

    const definitionByObject = new Map<number, DefinitionIR>();
    for (const object of frame.objects) {
      const definition = buildDefinition(object, frameId, imageById, bytes, images, assetByImage, assets, issues);
      if (definition === null) {
        skippedObjects += 1;
        continue;
      }
      definitions.push(definition);
      if (definition.kind === 'empty') placeholderObjects += 1;
      definitionByObject.set(object.handle, definition);
    }

    let drawOrder = 0;
    for (const instance of frame.instances) {
      const definition = definitionByObject.get(instance.objectHandle);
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
  const eventsJson = {
    schemaVersion: 1,
    note: 'Conditions and actions are identified. Expression parameters are decoded structurally; non-expression parameter payloads stay opaque and nothing is executed yet.',
    frames: project.frames.map((frame, index) => ({
      frame: frame.name,
      index: index + 1,
      eventsRead: frame.eventsRead,
      eventCount: frame.events.length,
      conditionCount: frame.events.reduce((sum, event) => sum + event.conditions.length, 0),
      actionCount: frame.events.reduce((sum, event) => sum + event.actions.length, 0),
      events: frame.events.map((event) => ({
        ...event,
        conditions: event.conditions.map((condition) => ({
          ...condition,
          name: conditionName(condition.objectType, condition.id),
        })),
        actions: event.actions.map((action) => ({
          ...action,
          name: actionName(action.objectType, action.id),
        })),
      })),
    })),
  };
  const reports = [
    {
      path: 'report/events.json',
      bytes: new TextEncoder().encode(`${JSON.stringify(eventsJson, null, 2)}\n`),
    },
  ];
  return { ir, images, issues, preserved, reports };
}

function buildDefinition(
  object: ObjectRecord,
  frameId: string,
  imageById: ReadonlyMap<number, ImageRecord>,
  bytes: Uint8Array,
  images: Map<string, RgbaImage>,
  assetByImage: Map<number, AssetIR>,
  assets: AssetIR[],
  issues: Issue[],
): DefinitionIR | null {
  const imageHandle = object.imageHandles[0];
  if (imageHandle === undefined) {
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
          id: `${frameId}/object:${object.handle}`,
          kind: 'empty',
          name: object.name,
          sourceType: object.typeName,
        };
      }
      return null;
    }
    const box = object.textSize ?? [160, 24];
    const definition: TextDefinitionIR = {
      id: `${frameId}/object:${object.handle}`,
      kind: 'text',
      name: object.name,
      text: labelText,
      color: object.textColor ?? [255, 255, 255],
      boxSize: { width: box[0] > 0 ? box[0] : 160, height: box[1] > 0 ? box[1] : 24 },
      fontSize: object.type === 3 ? 14 : 16,
    };
    return definition;
  }
  const record = imageById.get(imageHandle);
  if (record === undefined) {
    issues.push(
      issue('E_UNRESOLVED_REFERENCE', { path: object.name, target: `image:${imageHandle}` }, { sourceId: `object:${object.handle}` }),
    );
    return null;
  }

  let asset = assetByImage.get(imageHandle);
  if (asset === undefined) {
    const decoded = decodeMfaImage(bytes, record);
    if (!decoded.ok) {
      issues.push(
        issue(
          'E_ASSET_UNSUPPORTED',
          { path: `${object.name} (${decoded.reason})` },
          { sourceId: `image:${imageHandle}` },
        ),
      );
      return null;
    }
    asset = {
      id: `image:${imageHandle}`,
      kind: 'image',
      width: decoded.image.width,
      height: decoded.image.height,
      source: { kind: 'decoded', ref: `mfa:${imageHandle}` },
    };
    images.set(asset.id, decoded.image);
    assets.push(asset);
    assetByImage.set(imageHandle, asset);
  }

  const definition: ActiveDefinitionIR = {
    id: `${frameId}/object:${object.handle}`,
    kind: 'active',
    name: object.name,
    assetId: asset.id,
    origin: [record.hotspot[0], record.hotspot[1]],
    actionPoint: [record.actionPoint[0], record.actionPoint[1]],
    frameIndex: 0,
  };
  return definition;
}
