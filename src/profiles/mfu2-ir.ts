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

import { DiagnosticError, issue, type Issue } from '../core/diagnostics.ts';
import { limitValue } from '../core/limits.ts';
import type { RgbaImage } from '../convert/png.ts';
import type {
  ActiveAnimationDirectionIR,
  ActiveAnimationIR,
  ActiveDefinitionIR,
  AudioAssetIR,
  AssetIR,
  BehaviourIR,
  DefinitionIR,
  EmptyDefinitionIR,
  EventExpressionIR,
  EventIR,
  EventItemIR,
  EventObjectReferenceIR,
  EventQualifierIR,
  EventParameterIR,
  EventPositionIR,
  FrameIR,
  GlobalEventObjectIR,
  GlobalEventQualifierIR,
  GlobalEventsIR,
  ImageAssetIR,
  InstanceIR,
  LabelFontIR,
  LayerIR,
  PlayerControlIR,
  ProjectIR,
  TextDefinitionIR,
  TransitionIR,
} from '../ir/types.ts';
import {
  analyzeProjectEvents,
  SUPPORTED_ACTION_KEYS,
  SUPPORTED_CONDITION_KEYS,
  type EventLineAnalysis,
} from '../events/semantics.ts';
import {
  decodeMfaImage,
  decodeMfaJpeg,
  type EncodedMfaImage,
} from './mfu2-images.ts';
import { actionName, conditionName } from './mfu2-event-names.ts';
import { parseRtf } from './rtf.ts';
import type {
  EventActionRecord,
  EventConditionRecord,
  EventExpressionRecord,
  EventObjectRecord,
  EventParameterRecord,
  EventPositionRecord,
  EventRecord,
} from './mfu2-events.ts';
import type {
  AudioRecord,
  BehaviourRecord,
  FontRecord,
  FrameRecord,
  ImageRecord,
  Mfu2Project,
  ObjectRecord,
  TransitionRecord,
} from './mfu2.ts';

export interface PreservedBlock {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly sourceId: string;
}

/** A behavior blob collected while frames are converted, before target resolution. */
interface PendingBehaviourProgram {
  readonly id: string;
  readonly ownerDefinitionId: string;
  readonly ownerObject: ObjectRecord;
  readonly frameId: string;
  readonly frame: FrameRecord;
  readonly record: BehaviourRecord;
  readonly name: string;
  readonly dataSize: number;
}

export interface Mfu2Conversion {
  readonly ir: ProjectIR;
  readonly images: Map<string, RgbaImage>;
  /** Source image files (JPEG pass-through) keyed by ImageAssetIR.id. */
  readonly encodedImages: Map<string, EncodedMfaImage>;
  /** Sound/music file bytes keyed by AudioAssetIR.id. */
  readonly audio: Map<string, Uint8Array>;
  readonly issues: readonly Issue[];
  /** Data that is kept verbatim because it cannot be converted yet. */
  readonly preserved: readonly PreservedBlock[];
  /** Structured summaries added to the report (not part of the Godot project). */
  readonly reports: readonly { readonly path: string; readonly bytes: Uint8Array }[];
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

interface AudioClassification {
  readonly format: 'wav' | 'ogg' | 'raw';
  readonly sourceFormat: string;
  readonly mediaType: string;
  readonly extension: string;
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let text = '';
  for (let index = 0; index < length; index += 1) {
    const byte = bytes[offset + index];
    if (byte === undefined) return '';
    text += String.fromCharCode(byte);
  }
  return text;
}

function findAscii(bytes: Uint8Array, needle: string, end: number): boolean {
  const encoded = needle.split('').map((character) => character.charCodeAt(0));
  const limit = Math.min(bytes.length, end) - encoded.length;
  for (let offset = 0; offset <= limit; offset += 1) {
    let match = true;
    for (let index = 0; index < encoded.length; index += 1) {
      if (bytes[offset + index] !== encoded[index]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

function describeWav(data: Uint8Array): AudioClassification | undefined {
  if (data.length < 12) return undefined;
  if (asciiAt(data, 0, 4) !== 'RIFF' || asciiAt(data, 8, 4) !== 'WAVE') return undefined;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let cursor = 12;
  let formatTag: number | undefined;
  let channels = 0;
  let sampleRate = 0;
  let bits = 0;
  let dataAvailable = false;
  while (cursor + 8 <= data.length) {
    const id = asciiAt(data, cursor, 4);
    const size = view.getUint32(cursor + 4, true);
    const body = cursor + 8;
    if (id === 'fmt ' && body + 16 <= data.length) {
      formatTag = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
      // WAVE_FORMAT_EXTENSIBLE stores the real codec in the first two bytes
      // of the SubFormat GUID.
      if (formatTag === 0xfffe && body + 26 <= data.length) {
        formatTag = view.getUint16(body + 24, true);
      }
    }
    if (id === 'data') {
      dataAvailable = size <= data.length - body;
      break;
    }
    if (size > data.length - body) break;
    cursor = body + size + (size % 2);
  }
  const layout =
    channels === 1 ? 'mono' : channels === 2 ? 'stereo' : `${channels} channels`;
  if (formatTag === undefined) {
    return { format: 'raw', sourceFormat: 'RIFF/WAVE (no fmt chunk)', mediaType: 'application/octet-stream', extension: 'bin' };
  }
  const codec =
    formatTag === 1 ? 'PCM' : formatTag === 3 ? 'IEEE float' : `codec ${formatTag}`;
  const description = `RIFF/WAVE ${codec} ${bits}-bit ${layout} ${sampleRate} Hz`;
  const validBits =
    (formatTag === 1 && [8, 16, 24, 32].includes(bits)) ||
    (formatTag === 3 && [32, 64].includes(bits));
  const validLayout =
    channels >= 1 &&
    channels <= 8 &&
    sampleRate > 0 &&
    sampleRate <= 192000 &&
    dataAvailable;
  if ((formatTag === 1 || formatTag === 3) && validBits && validLayout) {
    return { format: 'wav', sourceFormat: description, mediaType: 'audio/wav', extension: 'wav' };
  }
  return { format: 'raw', sourceFormat: description, mediaType: 'application/octet-stream', extension: 'bin' };
}

/** Classifies a sound/music payload by its bytes, never by the bank flags. */
function classifyAudio(data: Uint8Array): AudioClassification {
  const wav = describeWav(data);
  if (wav !== undefined) return wav;
  if (data.length >= 4 && asciiAt(data, 0, 4) === 'OggS') {
    if (findAscii(data, 'vorbis', 256)) {
      return { format: 'ogg', sourceFormat: 'Ogg Vorbis', mediaType: 'audio/ogg', extension: 'ogg' };
    }
    if (findAscii(data, 'OpusHead', 256)) {
      return { format: 'raw', sourceFormat: 'Ogg Opus', mediaType: 'application/octet-stream', extension: 'bin' };
    }
    return { format: 'raw', sourceFormat: 'Ogg (unknown codec)', mediaType: 'application/octet-stream', extension: 'bin' };
  }
  if (data.length >= 4 && asciiAt(data, 0, 4) === 'MThd') {
    return { format: 'raw', sourceFormat: 'MIDI', mediaType: 'application/octet-stream', extension: 'bin' };
  }
  if (data.length >= 16 && asciiAt(data, 0, 4) === 'fLaC') {
    return { format: 'raw', sourceFormat: 'FLAC', mediaType: 'application/octet-stream', extension: 'bin' };
  }
  if (data.length >= 3 && asciiAt(data, 0, 3) === 'ID3') {
    return { format: 'raw', sourceFormat: 'MP3', mediaType: 'application/octet-stream', extension: 'bin' };
  }
  if (data.length >= 4 && asciiAt(data, 0, 4) === 'IMPM') {
    return { format: 'raw', sourceFormat: 'Impulse Tracker (IT)', mediaType: 'application/octet-stream', extension: 'bin' };
  }
  if (data.length >= 17 && asciiAt(data, 0, 17) === 'Extended Module: ') {
    return { format: 'raw', sourceFormat: 'FastTracker II (XM)', mediaType: 'application/octet-stream', extension: 'bin' };
  }
  if (data.length >= 48 && asciiAt(data, 44, 4) === 'SCRM') {
    return { format: 'raw', sourceFormat: 'Scream Tracker 3 (S3M)', mediaType: 'application/octet-stream', extension: 'bin' };
  }
  if (data.length >= 1084) {
    const tracker = asciiAt(data, 1080, 4);
    if (['M.K.', 'M!K!', 'FLT4', 'FLT8', '4CHN', '6CHN', '8CHN', 'CD81', 'OKTA', '16CN', '32CN'].includes(tracker)) {
      return { format: 'raw', sourceFormat: 'Tracker module (MOD)', mediaType: 'application/octet-stream', extension: 'bin' };
    }
  }
  if (data.length >= 4 && asciiAt(data, 0, 4) === 'FORM' && findAscii(data, 'ILBM', 16)) {
    return { format: 'raw', sourceFormat: 'Amiga IFF sample', mediaType: 'application/octet-stream', extension: 'bin' };
  }
  return { format: 'raw', sourceFormat: 'unrecognized', mediaType: 'application/octet-stream', extension: 'bin' };
}

function resolveLabelFont(
  handle: number | undefined,
  fonts: ReadonlyMap<number, FontRecord>,
): LabelFontIR | undefined {
  if (handle === undefined || handle === 0xffffffff) return undefined;
  const font = fonts.get(handle);
  if (font === undefined) return undefined;
  const size = Math.abs(font.height);
  if (font.faceName.length === 0 || size <= 0 || size > 512) return undefined;
  return {
    face: font.faceName,
    size,
    weight: font.weight,
    italic: font.italic,
    ...(font.underline ? { underline: true } : {}),
    ...(font.strikeOut ? { strikeout: true } : {}),
    ...(font.charset === 0 ? {} : { charset: font.charset }),
  };
}

function textAlignment(flags: number | undefined): {
  alignment?: 'left' | 'center' | 'right';
  verticalAlignment?: 'top' | 'center' | 'bottom';
} {
  if (flags === undefined) return {};
  const bits = flags & 0x000f;
  return {
    alignment: (bits & 0x0002) !== 0 ? 'right' : (bits & 0x0001) !== 0 ? 'center' : 'left',
    verticalAlignment:
      (bits & 0x0008) !== 0 ? 'bottom' : (bits & 0x0004) !== 0 ? 'center' : 'top',
  };
}

function createAudioAssets(
  sounds: readonly AudioRecord[],
  music: readonly AudioRecord[],
  audio: Map<string, Uint8Array>,
  issues: Issue[],
): AudioAssetIR[] {
  const assets: AudioAssetIR[] = [];
  const rawByFormat = new Map<string, number>();
  const ids = new Set<string>();
  let order = 0;
  const add = (record: AudioRecord, audioKind: 'sound' | 'music'): void => {
    order += 1;
    const classification = classifyAudio(record.data);
    const decodable = classification.format !== 'raw';
    const suffix = String(order).padStart(4, '0');
    const fileName = decodable
      ? `assets/audio/a_${suffix}.${classification.extension}`
      : `custom/audio/raw_${suffix}.bin`;
    let id = `audio:${audioKind}:${record.handle}`;
    if (ids.has(id)) id = `${id}:${order}`;
    ids.add(id);
    const asset: AudioAssetIR = {
      id,
      kind: 'audio',
      audioKind,
      name: record.name.length > 0 ? record.name : `${audioKind} ${record.handle}`,
      handle: record.handle,
      format: classification.format,
      sourceFormat: classification.sourceFormat,
      mediaType: classification.mediaType,
      fileName,
      assetPath: `res://${fileName}`,
      decodable,
      byteLength: record.data.length,
      sourceRange: record.sourceRange,
    };
    assets.push(asset);
    audio.set(id, record.data);
    if (!decodable) {
      rawByFormat.set(classification.sourceFormat, (rawByFormat.get(classification.sourceFormat) ?? 0) + 1);
    }
  };
  for (const record of sounds) add(record, 'sound');
  for (const record of music) add(record, 'music');
  for (const [format, count] of rawByFormat) {
    issues.push(
      issue(
        'W_AUDIO_FORMAT_UNSUPPORTED',
        { format, count },
        { sourceId: 'mfa:audio' },
      ),
    );
  }
  return assets;
}

/**
 * One event line as written to report/events.json: the IR line, plus the
 * human-readable condition/action names and whether the runtime executes it.
 */
function renderEventEntries(
  events: readonly EventIR[],
  lines: readonly EventLineAnalysis[],
): unknown[] {
  const lineByEvent = new Map(lines.map((line) => [line.event.id, line]));
  return events.map((event) => {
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
  });
}

export function mfu2ToConversion(bytes: Uint8Array, project: Mfu2Project): Mfu2Conversion | null {
  const first = project.frames[0];
  if (first === undefined) return null;
  const maxFrameDimension = limitValue('maxFrameDimension');
  const maxFramePixels = limitValue('maxFramePixels');
  for (const frame of project.frames) {
    if (frame.width > maxFrameDimension || frame.height > maxFrameDimension) {
      throw new DiagnosticError('E_LIMIT_EXCEEDED', {
        limit: 'maxFrameDimension',
        value: Math.max(frame.width, frame.height),
      });
    }
    if (frame.width * frame.height > maxFramePixels) {
      throw new DiagnosticError('E_LIMIT_EXCEEDED', {
        limit: 'maxFramePixels',
        value: frame.width * frame.height,
      });
    }
  }

  const issues: Issue[] = [];
  const images = new Map<string, RgbaImage>();
  const encodedImages = new Map<string, EncodedMfaImage>();
  const audio = new Map<string, Uint8Array>();
  const imageById = new Map(project.banks.images.map((image) => [image.handle, image]));
  const fontsById = new Map(project.banks.fonts.map((font) => [font.handle, font]));
  const assets: AssetIR[] = [];
  const assetByImage = new Map<number, AssetIR | null>();
  const paletteByImage = new Map<number, { signature: string; warned: boolean }>();
  const decodedImageCache: DecodedImageCache = new Map();
  const definitions: DefinitionIR[] = [];
  const pendingBehaviours: PendingBehaviourProgram[] = [];
  const behaviourRawPaths = new Map<string, string>();
  let behaviourFileIndex = 0;
  const instances: InstanceIR[] = [];
  const frames: FrameIR[] = [];
  /** Frame-scoped definition id for each frame object handle. */
  const definitionIdsByFrame = new Map<string, ReadonlyMap<number, string>>();
  let maxFrameQualifierId = 0;
  let skippedInstances = 0;
  let skippedObjects = 0;
  let placeholderObjects = 0;
  let placeholderInstances = 0;
  const preserved: PreservedBlock[] = [];
  const audioAssets = createAudioAssets(project.banks.sounds, project.banks.music, audio, issues);
  const missingFontHandles = new Set<number>();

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
      const definition = buildDefinition(
        object,
        frameId,
        frame.palette,
        project.banks.palette,
        project.app.initialScore,
        project.app.initialLives,
        imageById,
        fontsById,
        bytes,
        images,
        encodedImages,
        assetByImage,
        paletteByImage,
        decodedImageCache,
        assets,
        missingFontHandles,
        issues,
        project.extensions,
      );
      if (definition === null) {
        skippedObjects += 1;
        continue;
      }
      definitions.push(definition);
      if (definition.kind === 'empty' && definition.rectangle === undefined) placeholderObjects += 1;
      definitionByObjectHandle.set(object.handle, definition);
    }
    for (const object of frame.objects) {
      if (object.behaviours === undefined) continue;
      const definition = definitionByObjectHandle.get(object.handle);
      if (definition === undefined) continue;
      for (const [behaviourIndex, behaviour] of object.behaviours.entries()) {
        const behaviourId = `${definition.id}/behaviour:${behaviourIndex + 1}`;
        behaviourFileIndex += 1;
        const rawPath = `game/custom/events/behaviours/${String(behaviourFileIndex).padStart(4, '0')}.bin`;
        behaviourRawPaths.set(behaviourId, rawPath);
        preserved.push({
          path: rawPath,
          bytes: bytes.subarray(behaviour.offset, behaviour.offset + behaviour.dataSize),
          sourceId: behaviourId,
        });
        pendingBehaviours.push({
          id: behaviourId,
          ownerDefinitionId: definition.id,
          ownerObject: object,
          frameId,
          frame,
          record: behaviour,
          name: behaviour.name,
          dataSize: behaviour.dataSize,
        });
      }
    }
    let collisionMasksIncomplete = false;
    for (const object of frame.objects) {
      if (obstacleRoleForObject(object) === undefined) continue;
      const definition = definitionByObjectHandle.get(object.handle);
      if (
        object.type === 0 ||
        definition === undefined ||
        definition.kind !== 'active' ||
        definition.obstacle === undefined
      ) {
        // Quick backdrops, image-less obstacles and obstacle-capable text
        // objects are not represented as runtime collision shapes.
        collisionMasksIncomplete = true;
        break;
      }
    }
    // Events use the event-editor handle table (`EvOb`), which is not the
    // frame object handle. Resolve through that table before looking up the
    // definition. ObjectType 3 entries are qualifier/group references: their
    // SystemQualifier id is the value stored in each member object's qualifier
    // slots and ItemType is the object type family the qualifier applies to.
    const eventObjectByHandle = new Map<number, (typeof frame.eventObjects)[number]>();
    for (const eventObject of frame.eventObjects) {
      eventObjectByHandle.set(eventObject.handle, eventObject);
    }
    const eventQualifiers: EventQualifierIR[] = [];
    const qualifierByHandle = new Map<number, EventQualifierIR>();
    for (const eventObject of frame.eventObjects) {
      if (eventObject.objectType !== 3 || eventObject.systemQualifier === undefined) continue;
      const qualifierId = eventObject.systemQualifier;
      const definitionIds: string[] = [];
      for (const object of frame.objects) {
        if (object.type !== eventObject.itemType) continue;
        if (!object.qualifiers.includes(qualifierId)) continue;
        const member = definitionByObjectHandle.get(object.handle);
        if (member !== undefined) definitionIds.push(member.id);
      }
      const projectIndex = project.qualifierHandles.indexOf(qualifierId);
      const fallbackName = projectIndex >= 0 ? project.qualifiers[projectIndex] ?? '' : '';
      const qualifier: EventQualifierIR = {
        id: eventObject.handle,
        qualifier: qualifierId,
        name: eventObject.name.length > 0 ? eventObject.name : fallbackName,
        itemType: eventObject.itemType,
        definitionIds,
      };
      qualifierByHandle.set(eventObject.handle, qualifier);
      eventQualifiers.push(qualifier);
    }

    for (const qualifier of eventQualifiers) {
      if (qualifier.id > maxFrameQualifierId) maxFrameQualifierId = qualifier.id;
    }
    const definitionIdByObjectHandle = new Map<number, string>();
    for (const [handle, definition] of definitionByObjectHandle) {
      definitionIdByObjectHandle.set(handle, definition.id);
    }
    definitionIdsByFrame.set(frameId, definitionIdByObjectHandle);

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
      if (definition.kind === 'empty' && definition.rectangle === undefined) placeholderInstances += 1;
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

    const resolveEventTarget: EventTargetResolver = (handle) => {
      if (handle === undefined) return undefined;
      const eventObject = eventObjectByHandle.get(handle);
      if (eventObject === undefined) return undefined;
      if (eventObject.objectType === 3) {
        const qualifier = qualifierByHandle.get(handle);
        if (qualifier === undefined) return undefined;
        return {
          definitionIds: qualifier.definitionIds,
          qualifierId: qualifier.id,
        };
      }
      if (eventObject.objectType !== 1 || eventObject.frameHandle === undefined) return undefined;
      const definition = definitionByObjectHandle.get(eventObject.frameHandle);
      return definition === undefined ? undefined : { definitionId: definition.id };
    };
    const events = frame.events.map((event, eventIndex) =>
      convertEvent(event, eventIndex, frameId, resolveEventTarget),
    );

    const fadeIn = frame.fadeIn === undefined ? undefined : transitionIR(frame.fadeIn);
    const fadeOut = frame.fadeOut === undefined ? undefined : transitionIR(frame.fadeOut);
    if (fadeIn !== undefined || fadeOut !== undefined) {
      // Fusion's transition modules draw arbitrary shapes (dissolve, box,
      // ...). The generated project uses a full-screen colour overlay tween
      // for every transition, so say so instead of pretending it is exact.
      issues.push(
        issue(
          'W_APPROXIMATE',
          { effect: 'frame-transition-color-fade' },
          { sourceId: frameId },
        ),
      );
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
      ...(events.length === 0 ? {} : { events }),
      ...(eventQualifiers.length === 0 ? {} : { eventQualifiers }),
      ...(collisionMasksIncomplete ? { collisionMasksIncomplete: true } : {}),
      ...(fadeIn === undefined ? {} : { fadeIn }),
      ...(fadeOut === undefined ? {} : { fadeOut }),
      ...((frame.flags & 0x0008) === 0 ? {} : { showTitleInWindow: true }),
      ...((frame.flags & 0x0400) === 0 ? {} : { excludesGlobalEvents: true }),
    });
  }

  // CMenuImage's two fields are undocumented. The samples use an id of 0xFFFE
  // (which matches no menu command) and a valid image-bank handle. Decode the
  // handle so the icon is not lost, but do not invent an item association.
  if (project.menu !== null) {
    for (const menuImage of project.menu.images) {
      if (assetByImage.has(menuImage.handle)) continue;
      resolveImageAsset(
        menuImage.handle,
        'mfa:menu',
        `menu image ${menuImage.id}`,
        project.banks.palette,
        project.banks.palette,
        imageById,
        bytes,
        images,
        encodedImages,
        assetByImage,
        paletteByImage,
        decodedImageCache,
        assets,
        issues,
      );
    }
  }

  // Behavior programs are object-scoped: resolve their shortcuts inside the
  // frame that owns the behavior. Their qualifier groups take ids after the
  // frame event handles; the global program is converted afterwards so its
  // synthetic groups cannot collide.
  const behaviourResult = convertBehaviourPrograms(
    pendingBehaviours,
    definitionIdsByFrame,
    maxFrameQualifierId + 1,
  );
  const behaviours = behaviourResult.behaviours;
  if (behaviourResult.nextQualifierId - 1 > maxFrameQualifierId) {
    maxFrameQualifierId = behaviourResult.nextQualifierId - 1;
  }

  // Global events are shared by every frame. Their shortcut table is resolved
  // against all frames: a global object exists in each frame under the same
  // name and type, so all matching frame-scoped definitions go into one target
  // group. Only the copies present in the running frame have instances.
  const globalEvents = convertGlobalEvents(
    project,
    definitionIdsByFrame,
    maxFrameQualifierId + 1,
  );
  if (project.globalEvents.range.length > 0) {
    preserved.push({
      path: 'game/custom/events/global.bin',
      bytes: bytes.subarray(
        project.globalEvents.range.offset,
        project.globalEvents.range.offset + project.globalEvents.range.length,
      ),
      sourceId: 'global',
    });
  }
  if (project.globalEvents.truncated) {
    issues.push(
      issue(
        'W_UNSUPPORTED_ELEMENT',
        {
          count: 1,
          element: `global-event-editor-chunks(${project.globalEvents.tags.slice(-1)[0] ?? '?'})`,
        },
        { sourceId: 'mfa:global-events' },
      ),
    );
  }
  // Menus are emitted as Godot MenuBar nodes and their MENU* event conditions
  // and actions are executed; no wholesale menu warning remains. Menu images
  // (CMenuImage) are an undocumented structure and are still not emitted.
  if (project.menu !== null && project.menu.images.length > 0) {
    issues.push(
      issue(
        'W_UNSUPPORTED_ELEMENT',
        { count: project.menu.images.length, element: 'menu-images' },
        { sourceId: 'mfa:menu' },
      ),
    );
  }
  const unreadBehaviourPrograms = behaviours.filter(
    (behaviour) => behaviour.hasEventBlock && !behaviour.eventsRead,
  ).length;
  if (unreadBehaviourPrograms > 0) {
    issues.push(
      issue(
        'W_UNSUPPORTED_ELEMENT',
        { count: unreadBehaviourPrograms, element: 'behaviour-events-not-read' },
        { sourceId: 'mfa:behaviours' },
      ),
    );
  }

  // Audio assets are appended after image assets so existing image indices and
  // generated file names stay unchanged for projects that add sounds.
  assets.push(...audioAssets);

  if (missingFontHandles.size > 0) {
    issues.push(
      issue(
        'W_FONT_UNRESOLVED',
        {
          count: missingFontHandles.size,
          handles: [...missingFontHandles].sort((left, right) => left - right).join(', '),
        },
        { sourceId: 'mfa:fonts' },
      ),
    );
  }
  const labelFontUsage = new Map<string, number>();
  for (const definition of definitions) {
    if (definition.kind !== 'text' || definition.font === undefined) continue;
    const face = definition.font.face;
    labelFontUsage.set(face, (labelFontUsage.get(face) ?? 0) + 1);
  }
  for (const [font, count] of labelFontUsage) {
    issues.push(issue('W_FONT_APPROXIMATE', { font, count }, { sourceId: 'mfa:fonts' }));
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
    globals: {
      values: project.globals.values.map((value) => ({
        name: value.name,
        kind: value.kind,
        value: value.value,
      })),
      strings: project.globals.strings.map((value) => ({
        name: value.name,
        kind: value.kind,
        value: value.value,
      })),
    },
    ...(project.menu === null
      ? {}
      : {
          menu: {
            items: project.menu.items,
            accelerators: project.menu.accelerators,
            windowMenuIndex: project.menu.windowMenuIndex,
            images: project.menu.images,
          },
        }),
    ...(project.playerControls.length === 0
      ? {}
      : {
          playerControls: project.playerControls.map(
            (control): PlayerControlIR => ({
              controlType: control.controlType,
              keys: control.keys,
            }),
          ),
        }),
    ...(globalEvents === undefined ? {} : { globalEvents }),
    ...(behaviours.length === 0 ? {} : { behaviours }),
  };
  const analysis = analyzeProjectEvents(ir);
  const approximateActionCount = (lines: readonly EventLineAnalysis[]): number => {
    let count = 0;
    for (const line of lines) {
      for (const action of line.actions) {
        if (action.compiled?.kind === 'executeProgram' || action.compiled?.kind === 'killProcess') {
          count += 1;
        }
      }
    }
    return count;
  };
  const analysisByFrame = new Map(analysis.frames.map((frame) => [frame.frameId, frame]));
  const analysisByBehaviour = new Map(
    (analysis.behaviours ?? []).map((behaviour) => [behaviour.behaviourId, behaviour]),
  );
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
    const frameApproximate = approximateActionCount(frameAnalysis.lines);
    if (frameApproximate > 0) {
      issues.push(
        issue(
          'W_EVENT_ACTION_APPROXIMATE',
          { count: frameApproximate },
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
  if (analysis.global !== undefined) {
    const globalApproximate = approximateActionCount(analysis.global.lines);
    if (globalApproximate > 0) {
      issues.push(
        issue(
          'W_EVENT_ACTION_APPROXIMATE',
          { count: globalApproximate },
          { sourceId: 'global' },
        ),
      );
    }
    for (const summary of analysis.global.unsupported) {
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
          { sourceId: 'global' },
        ),
      );
    }
  }
  for (const behaviour of analysis.behaviours ?? []) {
    const behaviourApproximate = approximateActionCount(behaviour.lines);
    if (behaviourApproximate > 0) {
      issues.push(
        issue(
          'W_EVENT_ACTION_APPROXIMATE',
          { count: behaviourApproximate },
          { sourceId: behaviour.behaviourId },
        ),
      );
    }
    for (const summary of behaviour.unsupported) {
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
          { sourceId: behaviour.behaviourId },
        ),
      );
    }
  }
  const globalReport = {
    eventsRead: project.globalEvents.eventsRead,
    truncated: project.globalEvents.truncated,
    tags: project.globalEvents.tags,
    header: project.globalEvents.header,
    eventObjects: project.globalEvents.eventObjects.map((object) => ({
      handle: object.handle,
      objectType: object.objectType,
      itemType: object.itemType,
      name: object.name,
      typeName: object.typeName,
      ...(object.flags === undefined || object.flags === 0 ? {} : { flags: object.flags }),
      ...(object.frameHandle === undefined ? {} : { frameHandle: object.frameHandle }),
      ...(object.instanceHandle === undefined ? {} : { instanceHandle: object.instanceHandle }),
      ...(object.systemQualifier === undefined ? {} : { systemQualifier: object.systemQualifier }),
    })),
    eventCount: project.globalEvents.events.length,
    conditionCount: project.globalEvents.events.reduce(
      (sum, event) => sum + event.conditions.length,
      0,
    ),
    actionCount: project.globalEvents.events.reduce((sum, event) => sum + event.actions.length, 0),
    stats: analysis.global?.stats,
    unsupported: analysis.global?.unsupported ?? [],
    events: renderEventEntries(ir.globalEvents?.events ?? [], analysis.global?.lines ?? []),
  };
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
      return {
        frame: frame.name,
        index: frame.index,
        frameId: frame.id,
        eventsRead: parsedFrame?.eventsRead ?? false,
        excludesGlobalEvents: frame.excludesGlobalEvents === true,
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
        events: renderEventEntries(frame.events ?? [], frameAnalysis?.lines ?? []),
      };
    }),
    global: globalReport,
    behaviours: (ir.behaviours ?? []).map((behaviour) => {
      const rawPath = behaviourRawPaths.get(behaviour.id);
      const behaviourAnalysis = analysisByBehaviour.get(behaviour.id);
      return {
        ...behaviour,
        ...(rawPath === undefined ? {} : { rawPath }),
        ...(behaviourAnalysis === undefined
          ? {}
          : {
              stats: behaviourAnalysis.stats,
              unsupported: behaviourAnalysis.unsupported,
              events: renderEventEntries(behaviour.events ?? [], behaviourAnalysis.lines),
            }),
      };
    }),
  };
  const reports = [
    {
      path: 'report/events.json',
      bytes: new TextEncoder().encode(`${JSON.stringify(eventsJson, null, 2)}\n`),
    },
    {
      path: 'report/audio.json',
      bytes: new TextEncoder().encode(
        `${JSON.stringify(
          {
            schemaVersion: 1,
            note: 'Sound (APMS) and music (ASUM) bank contents. "format" is what the bytes actually are; "decodable" is false when the bytes are preserved under game/custom/audio/ instead of being converted.',
            sounds: project.banks.sounds.map((record) => ({
              handle: record.handle,
              name: record.name,
              flags: record.flags,
              compressedRecord: record.compressedRecord,
              byteLength: record.data.length,
            })),
            music: project.banks.music.map((record) => ({
              handle: record.handle,
              name: record.name,
              flags: record.flags,
              compressedRecord: record.compressedRecord,
              byteLength: record.data.length,
            })),
            assets: audioAssets.map((asset) => ({
              id: asset.id,
              audioKind: asset.audioKind,
              name: asset.name,
              handle: asset.handle,
              format: asset.format,
              sourceFormat: asset.sourceFormat,
              fileName: asset.fileName,
              assetPath: asset.assetPath,
              decodable: asset.decodable,
              byteLength: asset.byteLength,
            })),
          },
          null,
          2,
        )}\n`,
      ),
    },
    {
      path: 'report/fonts.json',
      bytes: new TextEncoder().encode(
        `${JSON.stringify(
          {
            schemaVersion: 1,
            note: 'The MFA font bank stores WinAPI LOGFONTW references, not font files. Godot uses SystemFont(font_names=[face]) as an approximation.',
            fonts: project.banks.fonts.map((font) => ({
              handle: font.handle,
              face: font.faceName,
              height: font.height,
              weight: font.weight,
              italic: font.italic,
              underline: font.underline,
              strikeOut: font.strikeOut,
              charset: font.charset,
            })),
            labels: definitions
              .filter((definition) => definition.kind === 'text')
              .map((definition) => ({
                id: definition.id,
                name: definition.name,
                sourceType: definition.sourceType,
                fontSize: definition.fontSize,
                ...(definition.font === undefined ? { font: null } : { font: definition.font }),
                ...(definition.alignment === undefined ? {} : { alignment: definition.alignment }),
                ...(definition.verticalAlignment === undefined
                  ? {}
                  : { verticalAlignment: definition.verticalAlignment }),
              })),
          },
          null,
          2,
        )}\n`,
      ),
    },
    ...(project.menu === null
      ? []
      : [
          {
            path: 'report/menu.json',
            bytes: new TextEncoder().encode(
              `${JSON.stringify(
                {
                  schemaVersion: 1,
                  note: 'The CMenuBar / CMenuItem / CAccel structure is decoded and listed here. Every frame scene emits a Godot MenuBar built from this tree (runtime/menu_runtime.gd + custom/ui/menu.json). MENUSELECTED, MENUCHECKED, MENUENABLED, MENUVISIBLE and the MENU* actions address these menu ids. CMenuImage image handles are decoded as assets below, but the samples use id 0xFFFE, which matches no menu command; item icons are therefore not attached.',
                  counts: {
                    topLevelItems: project.menu.items.length,
                    items: countMenuItems(project.menu.items),
                    accelerators: project.menu.accelerators.length,
                  },
                  windowMenuIndex: project.menu.windowMenuIndex,
                  images: project.menu.images.map((image) => ({
                    ...image,
                    assetId: assetByImage.get(image.handle)?.id ?? null,
                  })),
                  emitted: {
                    nodes: 'MenuLayer/MenuBar in every frame scene',
                    runtimeScript: 'res://runtime/menu_runtime.gd',
                    data: 'res://custom/ui/menu.json',
                  },
                  items: project.menu.items,
                  accelerators: project.menu.accelerators,
                },
                null,
                2,
              )}\n`,
            ),
          },
        ]),
  ];
  return { ir, images, encodedImages, audio, issues, preserved, reports };
}

function clampAnimationSpeed(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.trunc(value)));
}

function countMenuItems(items: readonly { readonly children?: readonly unknown[] }[]): number {
  let count = 0;
  for (const item of items) {
    count += 1;
    if (item.children !== undefined) {
      count += countMenuItems(item.children as readonly { readonly children?: readonly unknown[] }[]);
    }
  }
  return count;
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

interface DecodedImageCacheEntry {
  readonly record: ImageRecord;
  readonly image: RgbaImage;
}

/**
 * Decoded images keyed by everything that determines the pixel result. The
 * full source payload is compared before an entry is reused, so this only
 * deduplicates images whose stored bytes are exactly equal; it never guesses
 * from dimensions or a checksum. Fusion projects often contain several image
 * handles with the same bytes.
 */
type DecodedImageCache = Map<string, DecodedImageCacheEntry[]>;

function payloadSlice(bytes: Uint8Array, record: ImageRecord): Uint8Array {
  return bytes.subarray(record.dataOffset, record.dataOffset + record.dataLength);
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function imageDecodeKey(
  bytes: Uint8Array,
  record: ImageRecord,
  palette: readonly (readonly [number, number, number])[],
): string {
  const payload = payloadSlice(bytes, record);
  const head = [...payload.subarray(0, Math.min(16, payload.length))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  const tail = [...payload.subarray(Math.max(0, payload.length - 16))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  const palettePart = record.format === 3 ? `:${paletteSignature(palette)}` : '';
  return [
    record.format,
    record.width,
    record.height,
    record.flags,
    record.dataLength,
    record.transparentColor.join(','),
    head,
    tail,
  ].join(':') + palettePart;
}

function resolveImageAsset(
  handle: number,
  sourceId: string,
  pathName: string,
  framePalette: readonly (readonly [number, number, number])[],
  imageBankPalette: readonly (readonly [number, number, number])[],
  imageById: ReadonlyMap<number, ImageRecord>,
  bytes: Uint8Array,
  images: Map<string, RgbaImage>,
  encodedImages: Map<string, EncodedMfaImage>,
  assetByImage: Map<number, AssetIR | null>,
  paletteByImage: Map<number, { signature: string; warned: boolean }>,
  decodedImageCache: DecodedImageCache,
  assets: AssetIR[],
  issues: Issue[],
): AssetIR | null {
  const record = imageById.get(handle);
  if (record === undefined) {
    issues.push(
      issue(
        'E_UNRESOLVED_REFERENCE',
        { path: pathName, target: `image:${handle}` },
        { sourceId },
      ),
    );
    assetByImage.set(handle, null);
    return null;
  }
  const palette = framePalette.length > 0 ? framePalette : imageBankPalette;
  if (assetByImage.has(handle)) {
    const cached = assetByImage.get(handle) ?? null;
    if (cached !== null && record.format === 3) {
      const signature = paletteSignature(palette);
      const previous = paletteByImage.get(handle);
      if (previous !== undefined && previous.signature !== signature && !previous.warned) {
        issues.push(
          issue(
            'W_APPROXIMATE',
            { effect: 'palette-image-shared-across-palettes' },
            { sourceId: `image:${handle}` },
          ),
        );
        previous.warned = true;
      }
    }
    return cached;
  }
  if (record.format === 5) {
    const decoded = decodeMfaJpeg(bytes, record);
    if (!decoded.ok) {
      issues.push(
        issue(
          'E_ASSET_UNSUPPORTED',
          { path: `${pathName} (${decoded.reason})` },
          { sourceId: `image:${handle}` },
        ),
      );
      assetByImage.set(handle, null);
      return null;
    }
    if (
      (record.flags & 0x10) !== 0 ||
      record.transparentColor[0] !== 0 ||
      record.transparentColor[1] !== 0 ||
      record.transparentColor[2] !== 0
    ) {
      issues.push(
        issue(
          'W_APPROXIMATE',
          { effect: 'jpeg-transparency' },
          { sourceId: `image:${handle}` },
        ),
      );
    }
    const asset: ImageAssetIR = {
      id: `image:${handle}`,
      kind: 'image',
      width: record.width,
      height: record.height,
      source: {
        kind: 'encoded',
        format: 'jpeg',
        ref: `mfa:${handle}`,
        extension: decoded.image.extension,
        mediaType: decoded.image.mediaType,
      },
    };
    encodedImages.set(asset.id, decoded.image);
    issues.push(
      issue(
        'W_APPROXIMATE',
        { effect: 'jpeg-preview-omitted' },
        { sourceId: `image:${handle}` },
      ),
    );
    assets.push(asset);
    assetByImage.set(handle, asset);
    return asset;
  }
  const decodeKey = imageDecodeKey(bytes, record, palette);
  const payload = payloadSlice(bytes, record);
  let decodedImage: RgbaImage | undefined;
  for (const entry of decodedImageCache.get(decodeKey) ?? []) {
    if (equalBytes(payload, payloadSlice(bytes, entry.record))) {
      decodedImage = entry.image;
      break;
    }
  }
  if (decodedImage === undefined) {
    const decoded = decodeMfaImage(bytes, record, { palette });
    if (!decoded.ok) {
      issues.push(
        issue(
          'E_ASSET_UNSUPPORTED',
          { path: `${pathName} (${decoded.reason})` },
          { sourceId: `image:${handle}` },
        ),
      );
      assetByImage.set(handle, null);
      return null;
    }
    decodedImage = decoded.image;
    const entries = decodedImageCache.get(decodeKey) ?? [];
    entries.push({ record, image: decodedImage });
    decodedImageCache.set(decodeKey, entries);
  }
  if (record.format === 3) {
    paletteByImage.set(handle, { signature: paletteSignature(palette), warned: false });
  }
  if ((record.flags & 0x06) !== 0) {
    issues.push(
      issue(
        'W_APPROXIMATE',
        { effect: `rle-variant-0x${(record.flags & 0x06).toString(16)}` },
        { sourceId: `image:${handle}` },
      ),
    );
  }
  const asset: AssetIR = {
    id: `image:${handle}`,
    kind: 'image',
    width: decodedImage.width,
    height: decodedImage.height,
    source: { kind: 'decoded', ref: `mfa:${handle}` },
  };
  images.set(asset.id, decodedImage);
  assets.push(asset);
  assetByImage.set(handle, asset);
  return asset;
}

function paletteSignature(palette: readonly (readonly [number, number, number])[]): string {
  return palette.map(([red, green, blue]) => `${red},${green},${blue}`).join(';');
}

function transitionIR(record: TransitionRecord): TransitionIR {
  return {
    dllName: record.dllName,
    moduleName: record.moduleName,
    moduleId: record.moduleId,
    durationMs: Math.max(0, Math.trunc(record.duration)),
    flags: record.flags,
    color: [
      Math.min(255, Math.max(0, record.color[0])),
      Math.min(255, Math.max(0, record.color[1])),
      Math.min(255, Math.max(0, record.color[2])),
      Math.min(255, Math.max(0, record.color[3])),
    ],
    dataSize: record.dataSize,
  };
}

function obstacleRoleForObject(object: ObjectRecord): 'solid' | 'platform' | undefined {
  if (object.type === 0 || object.type === 1) {
    if (object.obstacleType === 1) return 'solid';
    if (object.obstacleType === 2) return 'platform';
    return undefined;
  }
  if ((object.objectFlags & 0x0002) === 0) return undefined;
  if ((object.newObjectFlags & 0x0010) !== 0) return 'solid';
  if ((object.newObjectFlags & 0x0020) !== 0) return 'platform';
  return undefined;
}

function buildDefinition(
  object: ObjectRecord,
  frameId: string,
  framePalette: readonly (readonly [number, number, number])[],
  imageBankPalette: readonly (readonly [number, number, number])[],
  initialScore: number,
  initialLives: number,
  imageById: ReadonlyMap<number, ImageRecord>,
  fontsById: ReadonlyMap<number, FontRecord>,
  bytes: Uint8Array,
  images: Map<string, RgbaImage>,
  encodedImages: Map<string, EncodedMfaImage>,
  assetByImage: Map<number, AssetIR | null>,
  paletteByImage: Map<number, { signature: string; warned: boolean }>,
  decodedImageCache: DecodedImageCache,
  assets: AssetIR[],
  missingFontHandles: Set<number>,
  issues: Issue[],
  extensions: readonly {
    readonly handle: number;
    readonly name: string;
    readonly fileName: string;
    readonly subType: string;
  }[],
): DefinitionIR | null {
  let animations: ActiveAnimationIR[] | undefined;
  let initialAsset: AssetIR | undefined;
  let initialRecord: ImageRecord | undefined;
  const definitionId = `${frameId}/object:${object.handle}`;
  const extension =
    object.type >= 32
      ? extensions.find((entry) => entry.handle === object.type - 32)
      : undefined;
  const extensionFields =
    extension === undefined
      ? {}
      : { extensionName: extension.name, extensionFile: extension.fileName };
  let obstacle = obstacleRoleForObject(object);
  let collision: 'box' | 'fine' | undefined;
  if (object.type === 0 || object.type === 1) {
    collision = object.collisionType === 1 ? 'box' : 'fine';
  } else if (object.type === 2 || object.type >= 32) {
    collision = (object.newObjectFlags & 0x0004) !== 0 ? 'box' : 'fine';
  }
  const collisionFields = {
    ...(obstacle === undefined ? {} : { obstacle }),
    ...(collision === undefined ? {} : { collision }),
  };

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
            `object:${object.handle}`,
            object.name,
            framePalette,
            imageBankPalette,
            imageById,
            bytes,
            images,
            encodedImages,
            assetByImage,
            paletteByImage,
            decodedImageCache,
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
        `object:${object.handle}`,
        object.name,
        framePalette,
        imageBankPalette,
        imageById,
        bytes,
        images,
        encodedImages,
        assetByImage,
        paletteByImage,
        decodedImageCache,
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
    const emptyBase: EmptyDefinitionIR = {
      id: definitionId,
      kind: 'empty',
      name: object.name,
      sourceType: object.typeName,
      ...(object.alterableValues === undefined
        ? {}
        : { alterableValues: object.alterableValues }),
      ...(object.alterableStrings === undefined
        ? {}
        : { alterableStrings: object.alterableStrings }),
      ...collisionFields,
    };
    if (object.type === 0) {
      const quick = object.quickBackdrop;
      if (quick === undefined) return emptyBase;
      if (quick.fillType === 1 || quick.fillType === 2) {
        if (quick.fillType === 2) {
          issues.push(
            issue(
              'W_APPROXIMATE',
              { effect: 'quick-backdrop-gradient' },
              { sourceId: definitionId },
            ),
          );
        }
        if (quick.shape !== 2) {
          issues.push(
            issue(
              'W_APPROXIMATE',
              { effect: 'quick-backdrop-shape' },
              { sourceId: definitionId },
            ),
          );
        }
        if (quick.borderSize > 0) {
          issues.push(
            issue(
              'W_APPROXIMATE',
              { effect: 'quick-backdrop-border' },
              { sourceId: definitionId },
            ),
          );
        }
        if (quick.width > 0 && quick.height > 0) {
          return {
            ...emptyBase,
            rectangle: {
              width: quick.width,
              height: quick.height,
              color: [quick.color1 & 0xff, (quick.color1 >> 8) & 0xff, (quick.color1 >> 16) & 0xff],
              ...(quick.fillType === 2
                ? {
                    color2: [
                      quick.color2 & 0xff,
                      (quick.color2 >> 8) & 0xff,
                      (quick.color2 >> 16) & 0xff,
                    ] as const,
                  }
                : {}),
              gradient: quick.fillType === 2,
            },
          };
        }
      } else if (quick.fillType === 3) {
        issues.push(
          issue(
            'W_APPROXIMATE',
            { effect: 'quick-backdrop-motif-missing' },
            { sourceId: definitionId },
          ),
        );
      }
      return emptyBase;
    }

    // Objects without artwork still have a place in the scene when they draw
    // text; Fusion's renderer is replaced by a Label (an approximation).
    const parsedRtf = object.type === 8 ? parseRtf(object.rtf ?? '') : undefined;
    let labelText: string | undefined;
    if (object.type === 4) labelText = object.text ?? '';
    else if (object.type === 5) labelText = String(initialScore);
    else if (object.type === 6) labelText = String(initialLives);
    else if (object.type === 8) labelText = parsedRtf?.text ?? '';
    else if (object.type === 9) labelText = '[Sub-Application]';
    else {
      labelText =
        object.text ?? (object.initialValue !== undefined ? String(object.initialValue) : undefined);
    }
    if (labelText === undefined) {
      // Actives with no animation frame, backdrops without a picture and
      // extensions without images genuinely draw nothing. Keep their
      // existence so placements and draw order survive, but do not invent
      // artwork.
      if (object.type === 1 || object.type === 2 || object.type >= 32) {
        return { ...emptyBase, ...extensionFields };
      }
      return null;
    }
    const box: readonly [number, number] =
      object.textSize ??
      (object.subApplication !== undefined
        ? [object.subApplication.width, object.subApplication.height]
        : [160, 24]);
    let font: LabelFontIR | undefined;
    if (object.type === 8) {
      if (parsedRtf?.fontFace !== undefined) {
        font = {
          face: parsedRtf.fontFace,
          size: parsedRtf.fontSize ?? 16,
          weight: parsedRtf.bold ? 700 : 400,
          italic: parsedRtf.italic,
          ...(parsedRtf.underline ? { underline: true } : {}),
          ...(parsedRtf.strikeout ? { strikeout: true } : {}),
        };
      }
    } else if (object.type !== 9) {
      font = resolveLabelFont(object.fontHandle, fontsById);
      if (
        font === undefined &&
        object.fontHandle !== undefined &&
        object.fontHandle !== 0xffffffff
      ) {
        missingFontHandles.add(object.fontHandle);
      }
    }
    const answers = object.answers?.map((answer) => {
      const answerFont = resolveLabelFont(answer.fontHandle, fontsById);
      if (
        answerFont === undefined &&
        answer.fontHandle !== undefined &&
        answer.fontHandle !== 0xffffffff
      ) {
        missingFontHandles.add(answer.fontHandle);
      }
      const color: readonly [number, number, number] =
        answer.color ?? object.textColor ?? [255, 255, 255];
      return {
        text: answer.text,
        color,
        ...(answerFont === undefined ? {} : { font: answerFont, fontSize: answerFont.size }),
        ...(answer.flags === undefined ? {} : { flags: answer.flags }),
        ...(answer.flags === undefined ? {} : { correct: (answer.flags & 0x0100) !== 0 }),
      };
    });
    const stringAlignment =
      object.type === 3 || object.type === 4
        ? textAlignment(object.textFlags)
        : object.type === 7 || object.type === 5 || object.type === 6
          ? ({ alignment: 'right', verticalAlignment: 'center' } as const)
          : {};
    if (object.type === 8) {
      issues.push(
        issue('W_APPROXIMATE', { effect: 'rtf-formatting' }, { sourceId: definitionId }),
      );
    }
    if (object.type === 9) {
      issues.push(
        issue(
          'W_APPROXIMATE',
          { effect: 'sub-application-placeholder' },
          { sourceId: definitionId },
        ),
      );
    }
    const textColor: readonly [number, number, number] =
      object.textColor ?? (object.type === 9 ? [200, 200, 200] : [255, 255, 255]);
    const initialValue =
      object.type === 5 ? initialScore : object.type === 6 ? initialLives : object.initialValue;
    const definition: TextDefinitionIR = {
      id: definitionId,
      kind: 'text',
      name: object.name,
      text: labelText,
      color: textColor,
      boxSize: { width: box[0] > 0 ? box[0] : 160, height: box[1] > 0 ? box[1] : 24 },
      fontSize:
        font?.size ??
        (object.type === 8 ? parsedRtf?.fontSize : undefined) ??
        (object.type === 3 ? 14 : 16),
      ...(font === undefined ? {} : { font }),
      ...stringAlignment,
      sourceType: object.typeName,
      ...(object.player === undefined ? {} : { player: object.player }),
      ...(object.alterableValues === undefined
        ? {}
        : { alterableValues: object.alterableValues }),
      ...(object.alterableStrings === undefined
        ? {}
        : { alterableStrings: object.alterableStrings }),
      ...(initialValue === undefined ? {} : { initialValue }),
      ...(object.counterMinimum === undefined ? {} : { counterMinimum: object.counterMinimum }),
      ...(object.counterMaximum === undefined ? {} : { counterMaximum: object.counterMaximum }),
      ...(answers === undefined ? {} : { answers }),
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
    ...(object.alterableStrings === undefined
      ? {}
      : { alterableStrings: object.alterableStrings }),
    ...(animations === undefined ? {} : { animations }),
    ...collisionFields,
    ...extensionFields,
  };
  return definition;
}

interface EventTargetResolution {
  readonly definitionId?: string;
  readonly definitionIds?: readonly string[];
  readonly qualifierId?: number;
}

type EventTargetResolver = (handle: number | undefined) => EventTargetResolution | undefined;

function eventTargetFields(target: EventTargetResolution | undefined): {
  targetDefinitionId?: string;
  targetDefinitionIds?: readonly string[];
  targetQualifierId?: number;
} {
  if (target === undefined) return {};
  return {
    ...(target.definitionId === undefined ? {} : { targetDefinitionId: target.definitionId }),
    ...(target.definitionIds === undefined ? {} : { targetDefinitionIds: target.definitionIds }),
    ...(target.qualifierId === undefined ? {} : { targetQualifierId: target.qualifierId }),
  };
}

function eventParentFields(target: EventTargetResolution | undefined): {
  parentDefinitionId?: string;
  parentDefinitionIds?: readonly string[];
  parentQualifierId?: number;
} {
  if (target === undefined) return {};
  return {
    ...(target.definitionId === undefined ? {} : { parentDefinitionId: target.definitionId }),
    ...(target.definitionIds === undefined ? {} : { parentDefinitionIds: target.definitionIds }),
    ...(target.qualifierId === undefined ? {} : { parentQualifierId: target.qualifierId }),
  };
}

function convertEventPosition(
  position: EventPositionRecord,
  resolve: EventTargetResolver,
): EventPositionIR {
  const parent = resolve(position.objectInfoParent);
  return {
    ...position,
    ...eventParentFields(parent),
  };
}

function convertEventObjectReference(
  reference: { readonly objectInfo: number; readonly objectInfoList: number; readonly objectType: number },
  resolve: EventTargetResolver,
): EventObjectReferenceIR {
  const target = reference.objectType >= 2 ? resolve(reference.objectInfo) : undefined;
  return { ...reference, ...eventTargetFields(target) };
}

function convertEventExpression(
  expression: EventExpressionRecord,
  resolve: EventTargetResolver,
): EventExpressionIR {
  const target =
    expression.objectType >= 2 && expression.objectInfo !== undefined
      ? resolve(expression.objectInfo)
      : undefined;
  return {
    objectType: expression.objectType,
    id: expression.id,
    ...(expression.dataSize === undefined ? {} : { dataSize: expression.dataSize }),
    ...(expression.objectInfo === undefined ? {} : { objectInfo: expression.objectInfo }),
    ...(expression.objectInfoList === undefined
      ? {}
      : { objectInfoList: expression.objectInfoList }),
    ...(expression.value === undefined ? {} : { value: expression.value }),
    ...(expression.index === undefined ? {} : { index: expression.index }),
    ...eventTargetFields(target),
  };
}

function convertParameter(
  parameter: EventParameterRecord,
  resolve: EventTargetResolver,
): EventParameterIR {
  const position =
    parameter.position === undefined
      ? undefined
      : convertEventPosition(parameter.position, resolve);
  return {
    code: parameter.code,
    ...(parameter.comparison === undefined ? {} : { comparison: parameter.comparison }),
    ...(parameter.expressions === undefined
      ? {}
      : {
          expressions: parameter.expressions.map((expression) =>
            convertEventExpression(expression, resolve),
          ),
        }),
    ...(parameter.short === undefined ? {} : { short: parameter.short }),
    ...(parameter.int === undefined ? {} : { int: parameter.int }),
    ...(parameter.key === undefined ? {} : { key: parameter.key }),
    ...(parameter.object === undefined
      ? {}
      : { object: convertEventObjectReference(parameter.object, resolve) }),
    ...(parameter.group === undefined ? {} : { group: parameter.group }),
    ...(parameter.groupPointer === undefined
      ? {}
      : { groupPointer: parameter.groupPointer }),
    ...(parameter.time === undefined ? {} : { time: parameter.time }),
    ...(parameter.every === undefined ? {} : { every: parameter.every }),
    ...(position === undefined ? {} : { position }),
    ...(parameter.create === undefined
      ? {}
      : {
          create: {
            ...parameter.create,
            position: convertEventPosition(parameter.create.position, resolve),
            ...eventTargetFields(resolve(parameter.create.objectInfo)),
          },
        }),
    ...(parameter.string === undefined ? {} : { string: parameter.string }),
    ...(parameter.color === undefined ? {} : { color: parameter.color }),
    ...(parameter.sample === undefined ? {} : { sample: parameter.sample }),
  };
}

function convertEventItem(
  item: EventConditionRecord | EventActionRecord,
  resolve: EventTargetResolver,
): EventItemIR {
  const target =
    item.objectType >= 2 &&
    item.objectInfo !== undefined &&
    (item.objectInfoList ?? 0) === 0
      ? resolve(item.objectInfo)
      : undefined;
  return {
    objectType: item.objectType,
    id: item.id,
    flags: item.flags,
    parameterCount: item.parameterCount,
    parameters: (item.parameters ?? []).map((parameter) => convertParameter(parameter, resolve)),
    ...(item.objectInfo === undefined ? {} : { objectInfo: item.objectInfo }),
    ...(item.objectInfoList === undefined ? {} : { objectInfoList: item.objectInfoList }),
    ...(item.definitionType === undefined ? {} : { definitionType: item.definitionType }),
    ...(item.identifier === undefined ? {} : { identifier: item.identifier }),
    ...eventTargetFields(target),
    ...(item.parametersTruncated === true ? { parametersTruncated: true } : {}),
  };
}

/**
 * Converts the project-level global event program. Its conditions and actions
 * use the `SJBO` shortcut table: handle 0 is not the frame's event-object
 * handle, it is the handle of a project-wide shortcut (an object name/type).
 * The same global object is serialized once per frame with a different frame
 * handle, so a shortcut resolves to every matching definition in the project
 * and is emitted as a target group. The runtime only finds instances in the
 * current frame.
 */
/**
 * Converts behavior-embedded event programs. The event program belongs to the
 * object definition that stored it; its shortcut table is resolved inside the
 * owner's frame. The shortcut whose flags bit 0 is set is "this object" (the
 * owner) even when its stored name is stale, which happens when Fusion copies
 * a behavior between objects. Qualifier groups, and shortcuts that match
 * several objects, become synthetic target groups.
 */
function convertBehaviourPrograms(
  pending: readonly PendingBehaviourProgram[],
  definitionIdsByFrame: ReadonlyMap<string, ReadonlyMap<number, string>>,
  firstQualifierId: number,
): { behaviours: BehaviourIR[]; nextQualifierId: number } {
  let nextQualifierId = firstQualifierId;
  const behaviours: BehaviourIR[] = [];
  for (const entry of pending) {
    const block = entry.record.eventBlock;
    const objectIdByHandle = definitionIdsByFrame.get(entry.frameId);
    const eventQualifiers: GlobalEventQualifierIR[] = [];
    const targets = new Map<number, EventTargetResolution>();
    const allocateQualifier = (
      name: string,
      itemType: number,
      qualifier: number,
      definitionIds: readonly string[],
    ): number | undefined => {
      if (nextQualifierId > 0xffff) return undefined;
      const id = nextQualifierId;
      nextQualifierId += 1;
      eventQualifiers.push({ id, qualifier, name, itemType, definitionIds });
      return id;
    };
    const objectsFor = (predicate: (object: ObjectRecord) => boolean): string[] => {
      const result: string[] = [];
      for (const object of entry.frame.objects) {
        if (!predicate(object)) continue;
        const id = objectIdByHandle?.get(object.handle);
        if (id === undefined || result.includes(id)) continue;
        result.push(id);
      }
      return result;
    };
    for (const record of block?.eventObjects ?? []) {
      let target: EventTargetResolution | undefined;
      if (((record.flags ?? 0) & 0x0001) !== 0) {
        target = { definitionId: entry.ownerDefinitionId };
      } else if (record.objectType === 3) {
        const definitions = objectsFor(
          (object) =>
            object.type === record.itemType &&
            record.systemQualifier !== undefined &&
            object.qualifiers.includes(record.systemQualifier),
        );
        const qualifierId = allocateQualifier(
          record.name,
          record.itemType,
          record.systemQualifier ?? 0,
          definitions,
        );
        target =
          qualifierId === undefined ? undefined : { definitionIds: definitions, qualifierId };
      } else if (record.objectType === 1) {
        if (record.frameHandle !== undefined) {
          const id = objectIdByHandle?.get(record.frameHandle);
          if (id !== undefined) target = { definitionId: id };
        }
      } else {
        let definitions = objectsFor(
          (object) => object.type === record.itemType && object.name === record.name,
        );
        if (
          definitions.length === 0 &&
          record.name === entry.ownerObject.name &&
          record.itemType === entry.ownerObject.type
        ) {
          definitions = [entry.ownerDefinitionId];
        }
        if (definitions.length === 1 && definitions[0] !== undefined) {
          target = { definitionId: definitions[0] };
        } else if (definitions.length > 1) {
          const qualifierId = allocateQualifier(
            record.name,
            record.itemType,
            record.systemQualifier ?? record.handle % 65536,
            definitions,
          );
          target =
            qualifierId === undefined ? undefined : { definitionIds: definitions, qualifierId };
        }
      }
      if (target !== undefined) targets.set(record.handle, target);
    }
    const resolve: EventTargetResolver = (handle) =>
      handle === undefined ? undefined : targets.get(handle);
    const events =
      block !== undefined && block.eventsRead
        ? block.events.map((event, eventIndex) =>
            convertEvent(event, eventIndex, entry.id, resolve),
          )
        : undefined;
    const eventObjects: GlobalEventObjectIR[] = (block?.eventObjects ?? []).map((record) => ({
      handle: record.handle,
      objectType: record.objectType,
      itemType: record.itemType,
      name: record.name,
      typeName: record.typeName,
      ...(record.flags === undefined || record.flags === 0 ? {} : { flags: record.flags }),
      ...(record.frameHandle === undefined ? {} : { frameHandle: record.frameHandle }),
      ...(record.instanceHandle === undefined ? {} : { instanceHandle: record.instanceHandle }),
      ...(record.systemQualifier === undefined ? {} : { systemQualifier: record.systemQualifier }),
    }));
    behaviours.push({
      id: entry.id,
      ownerDefinitionId: entry.ownerDefinitionId,
      frameId: entry.frameId,
      name: entry.name,
      dataSize: entry.dataSize,
      hasEventBlock: block !== undefined,
      eventCount: block?.events.length ?? 0,
      conditionCount:
        block?.events.reduce((sum, event) => sum + event.conditions.length, 0) ?? 0,
      actionCount:
        block?.events.reduce((sum, event) => sum + event.actions.length, 0) ?? 0,
      eventObjectCount: block?.eventObjects.length ?? 0,
      eventsRead: block?.eventsRead === true,
      truncated: block?.truncated === true,
      tags: block?.tags ?? [],
      ...(events === undefined || events.length === 0 ? {} : { events }),
      ...(eventObjects.length === 0 ? {} : { eventObjects }),
      ...(eventQualifiers.length === 0 ? {} : { eventQualifiers }),
    });
  }
  return { behaviours, nextQualifierId };
}

function convertGlobalEvents(
  project: Mfu2Project,
  definitionIdsByFrame: ReadonlyMap<string, ReadonlyMap<number, string>>,
  firstQualifierId: number,
): GlobalEventsIR | undefined {
  const block = project.globalEvents;
  if (block.events.length === 0 && block.eventObjects.length === 0 && block.tags.length === 0) {
    return undefined;
  }
  const qualifiers: GlobalEventQualifierIR[] = [];
  const qualifierByHandle = new Map<number, GlobalEventQualifierIR>();
  const matchingDefinitions = (record: EventObjectRecord): string[] => {
    const matches = new Set<string>();
    for (const frame of project.frames) {
      const ids = definitionIdsByFrame.get(`frame:${frame.handle}`);
      if (ids === undefined) continue;
      for (const object of frame.objects) {
        let matchesObject = false;
        if (record.objectType === 3) {
          matchesObject =
            record.systemQualifier !== undefined &&
            object.type === record.itemType &&
            object.qualifiers.includes(record.systemQualifier);
        } else {
          // Shortcut entries (objectType 2), and the rare frame-item entries
          // in a global program, name a global object by type and name. The
          // object exists in every frame where the global format allows it.
          matchesObject = object.type === record.itemType && object.name === record.name;
        }
        if (!matchesObject) continue;
        const id = ids.get(object.handle);
        if (id !== undefined) matches.add(id);
      }
    }
    return [...matches];
  };
  let nextQualifierId = firstQualifierId;
  for (const record of block.eventObjects) {
    if (nextQualifierId > 0xffff) break;
    const qualifier: GlobalEventQualifierIR = {
      id: nextQualifierId,
      qualifier:
        record.objectType === 3 ? record.systemQualifier ?? 0 : record.handle,
      name: record.name,
      itemType: record.itemType,
      definitionIds: matchingDefinitions(record),
      handle: record.handle,
    };
    nextQualifierId += 1;
    qualifiers.push(qualifier);
    qualifierByHandle.set(record.handle, qualifier);
  }
  const resolveGlobalTarget: EventTargetResolver = (handle) => {
    if (handle === undefined) return undefined;
    const qualifier = qualifierByHandle.get(handle);
    if (qualifier === undefined) return undefined;
    return { definitionIds: qualifier.definitionIds, qualifierId: qualifier.id };
  };
  const events = block.events.map((event, index) =>
    convertEvent(event, index, 'global', resolveGlobalTarget),
  );
  return {
    events,
    eventObjects: block.eventObjects.map((record) => ({
      handle: record.handle,
      objectType: record.objectType,
      itemType: record.itemType,
      name: record.name,
      typeName: record.typeName,
      ...(record.flags === undefined || record.flags === 0 ? {} : { flags: record.flags }),
      ...(record.frameHandle === undefined ? {} : { frameHandle: record.frameHandle }),
      ...(record.instanceHandle === undefined ? {} : { instanceHandle: record.instanceHandle }),
      ...(record.systemQualifier === undefined ? {} : { systemQualifier: record.systemQualifier }),
    })),
    ...(qualifiers.length === 0 ? {} : { eventQualifiers: qualifiers }),
    ...(block.tags.length === 0 ? {} : { tags: block.tags }),
    ...(block.header === null ? {} : { header: block.header }),
    ...(block.truncated ? { truncated: true } : {}),
  };
}

function convertEvent(
  event: EventRecord,
  index: number,
  frameId: string,
  resolve: EventTargetResolver,
): EventIR {
  return {
    id: `${frameId}/event:${index + 1}`,
    index: index + 1,
    flags: event.flags,
    level: event.level,
    conditions: event.conditions.map((condition) => convertEventItem(condition, resolve)),
    actions: event.actions.map((action) => convertEventItem(action, resolve)),
  };
}
