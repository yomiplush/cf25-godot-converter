/**
 * Reader for the documented part of the Clickteam Fusion 2.5 `.mfa` container.
 *
 * Source of truth: <https://mfa.ilikefemboys.com/> (Yunivers, "Clickteam Fusion
 * 2.5 Project File"), downloaded as markdown and summarised in
 * docs/formats/mfu2.md. That document is explicitly unfinished and the author
 * says it covers about 20 % of the format, so this reader follows one rule:
 *
 *   parse only what is documented, verify what was parsed, and stop at the first
 *   structure the document does not describe.
 *
 * The reader covers the header, banks, project settings, globals, global
 * events, extensions, qualifiers, frame tables, frames, object definitions,
 * placements and frame event programs. Event trees are decoded for the
 * converter; execution lives in the generated GDScript, and the raw event
 * bytes are preserved for diagnostics. When a structure cannot be read the
 * reader records the exact offset and remaining byte count instead of guessing.
 */

import { Cursor } from '../core/bytes.ts';
import {
  readEventBlock,
  readGlobalEventBlock,
  type EventObjectRecord,
  type EventRecord,
  type GlobalEventHeader,
  type GlobalEventBlockResult,
} from './mfu2-events.ts';
import { DiagnosticError, issue, type Issue } from '../core/diagnostics.ts';
import { limitValue } from '../core/limits.ts';
import { unzlibSync } from 'fflate';

export const MFU2_MAGIC = 'MFU2';
export const MMF2_MAGIC = 'MMF2';

export type Mfu2Stage =
  | 'header'
  | 'preview'
  | 'banks'
  | 'project'
  | 'installer'
  | 'globals'
  | 'extensions'
  | 'qualifiers'
  | 'frames'
  | 'complete';

export interface Mfu2Header {
  readonly version: number;
  readonly subVersion: number;
  readonly editorVersion: number;
  readonly editorBuild: number;
  readonly language: number;
  readonly name: string;
  readonly description: string;
  readonly savedPath: string;
}

export interface ValueRecord {
  readonly name: string;
  readonly kind: 'int' | 'float' | 'string';
  readonly value: number | string;
}

export interface MenuItemRecord {
  readonly flags: number;
  /** Only present when the Parent flag (0x0010) is clear. */
  readonly id?: number;
  readonly name: string;
  readonly children?: readonly MenuItemRecord[];
}

export interface MenuAcceleratorRecord {
  readonly shift: number;
  readonly key: number;
  readonly command: number;
}

export interface MenuBarRecord {
  readonly items: readonly MenuItemRecord[];
  readonly accelerators: readonly MenuAcceleratorRecord[];
  /** MDI window menu index stored after the menu bar. */
  readonly windowMenuIndex: number;
  /** Menu-image handle table stored after the menu bar. */
  readonly images: readonly { readonly id: number; readonly handle: number }[];
}

export interface BehaviourRecord {
  readonly name: string;
  /** File offset of the raw behavior payload. */
  readonly offset: number;
  readonly dataSize: number;
  /**
   * Present when the behavior blob starts with the event-block tags (KLBE /
   * DAEH / STVE / SJBO). Built-in behaviors can store other formats; those
   * remain raw bytes in the source file and are only counted.
   */
  readonly eventBlock?: GlobalEventBlockResult;
}

export interface ImageRecord {
  readonly handle: number;
  readonly width: number;
  readonly height: number;
  readonly format: number;
  readonly flags: number;
  readonly hotspot: readonly [number, number];
  readonly actionPoint: readonly [number, number];
  readonly transparentColor: readonly [number, number, number, number];
  readonly dataOffset: number;
  readonly dataLength: number;
  readonly decodable: boolean;
  readonly blockedReason?: string;
}

/**
 * A WinAPI LOGFONTW from the font bank (`ATNF`). MFA stores font *references*
 * only: the face name plus attributes, never the font file itself. Godot
 * therefore has to resolve the face from its own font database.
 */
export interface FontRecord {
  readonly handle: number;
  readonly checksum: number;
  readonly references: number;
  /**
   * LOGFONT.lfHeight: negative values mean the requested character height in
   * pixels, positive values are the cell height. The sign is preserved and the
   * converter uses abs(height) as the Label font size.
   */
  readonly height: number;
  readonly width: number;
  readonly weight: number;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly strikeOut: boolean;
  readonly charset: number;
  readonly faceName: string;
  readonly sourceRange: { readonly offset: number; readonly length: number };
}

/**
 * A sound or music bank record (`APMS` / `ASUM`). Both banks use the same
 * CSound/CMusic layout: handle, checksum, references, data size, flags,
 * frequency, name, then the raw file bytes. The bytes are normally a plain
 * WAV/OGG/MIDI file; the converter classifies the format later instead of
 * trusting the bank flags.
 *
 * The MFA music bank has been reported as zlib-compressed in some Fusion
 * builds. `compressedRecord` records whether the two-size zlib prefix seen by
 * those builds was actually present; the reader only takes that path when the
 * decompression succeeds, and otherwise follows the documented plain layout.
 */
export interface AudioRecord {
  readonly handle: number;
  readonly checksum: number;
  readonly references: number;
  readonly flags: number;
  readonly frequency: number;
  readonly name: string;
  /** File bytes after the name (decompressed when `compressedRecord` is set). */
  readonly data: Uint8Array;
  readonly compressedRecord: boolean;
  readonly sourceRange: { readonly offset: number; readonly length: number };
}

export interface LayerRecord {
  readonly name: string;
  readonly flags: number;
  readonly visible: boolean;
  readonly hiddenAtStart: boolean;
  readonly scroll: readonly [number, number];
}

/**
 * One direction of one Active animation, exactly as stored in CAnimations.
 *
 * `direction` is the direction slot (normally 0..31) recorded by Fusion; it is
 * not implied by the array position. `repeat` 0 means "loop forever"; a
 * positive value is the number of passes before playback stops. `repeatFrom`
 * is the frame index playback jumps back to when a pass ends.
 */
export interface AnimationDirectionRecord {
  readonly direction: number;
  readonly minSpeed: number;
  readonly maxSpeed: number;
  readonly repeat: number;
  readonly repeatFrom: number;
  readonly frames: readonly number[];
}

export interface AnimationRecord {
  readonly name: string;
  readonly directions: readonly AnimationDirectionRecord[];
}

export interface ObjectRecord {
  readonly handle: number;
  readonly type: number;
  readonly typeName: string;
  readonly name: string;
  readonly iconHandle: number;
  readonly flags: number;
  readonly objectFlags: number;
  readonly newObjectFlags: number;
  readonly hotspot: readonly [number, number];
  readonly actionPoint: readonly [number, number];
  /**
   * Image handles from the first animation direction that contains a frame.
   * Fusion projects commonly leave animation 0 / direction 0 empty and put
   * the artwork in a later animation (for example a "shoot" animation), so
   * taking only the first direction would drop perfectly visual objects.
   */
  readonly imageHandles: readonly number[];
  readonly animationNames: readonly string[];
  readonly directionCount: number;
  /**
   * Full animation data in file order. Present for Actives (and extensions
   * that carry CAnimations); an Active with no animations has an empty list.
   * Image handles inside `frames` are still handles; IR conversion turns them
   * into asset ids and decodes each distinct handle once.
   */
  readonly animations: readonly AnimationRecord[];
  /** Text objects: the label body and its colour. */
  readonly text?: string;
  readonly textColor?: readonly [number, number, number];
  readonly textSize?: readonly [number, number];
  /** COIString / COICounter / COILives / COIScore font bank handle. */
  readonly fontHandle?: number;
  /** COIString flags: 0x001 center, 0x002 right, 0x004 vcenter, 0x008 bottom. */
  readonly textFlags?: number;
  /** Counter and lives objects: the value the object starts with. */
  readonly initialValue?: number;
  /** Counter objects: the value range read from the object data. */
  readonly counterMinimum?: number;
  readonly counterMaximum?: number;
  /** Initial alterable values (numbers/strings turned into 0). */
  readonly alterableValues?: readonly number[];
  /** Initial alterable strings from COICommon, in file order. */
  readonly alterableStrings?: readonly string[];
  /** Player number stored on Score and Lives objects (0..3). */
  readonly player?: number;
  /** COICommon qualifier slots, in file order (-1 = empty). */
  readonly qualifiers: readonly number[];
  /**
   * COICommon behaviors. Behaviors that embed an event program (Fusion's
   * behavior editor) are parsed; the converter reports them but does not run
   * them yet.
   */
  readonly behaviours?: readonly BehaviourRecord[];
  /** Backdrop / quick backdrop obstacle type (EObstacleType). */
  readonly obstacleType?: number;
  /** Backdrop / quick backdrop collision type (ECollisionType: 0 fine, 1 box). */
  readonly collisionType?: number;
  /** Quick backdrop dimensions in pixels. */
  readonly quickBackdropSize?: readonly [number, number];
  /** COIFormattedText: the stored RTF body. */
  readonly rtf?: string;
  /** COIFormattedText: auto-scrollbar and other UI flags. */
  readonly formattedTextFlags?: number;
  /** COIQnA: answer paragraphs with their own colour, flags and font. */
  readonly answers?: readonly ObjectAnswerRecord[];
  /** COISubApplication: box size and window flags. */
  readonly subApplication?: ObjectSubApplicationRecord;
  /** COIQuickBackdrop: shape, fill and colours. */
  readonly quickBackdrop?: ObjectQuickBackdropRecord;
}

export interface ObjectAnswerRecord {
  readonly text: string;
  readonly color?: readonly [number, number, number];
  readonly flags?: number;
  readonly fontHandle?: number;
}

export interface ObjectSubApplicationRecord {
  readonly width: number;
  readonly height: number;
  readonly flags: number;
  readonly frameHandle?: number;
}

export interface ObjectQuickBackdropRecord {
  readonly width: number;
  readonly height: number;
  readonly shape: number;
  readonly borderSize: number;
  readonly borderColor: number;
  readonly fillType: number;
  readonly color1: number;
  readonly color2: number;
  readonly flags: number;
}

export interface InstanceRecord {
  readonly handle: number;
  readonly objectHandle: number;
  readonly x: number;
  readonly y: number;
  readonly layer: number;
  readonly flags: number;
}

export interface TransitionRecord {
  readonly dllName: string;
  readonly moduleName: string;
  readonly dllHandle: number;
  readonly moduleId: string;
  readonly duration: number;
  readonly flags: number;
  readonly color: readonly [number, number, number, number];
  readonly dataSize: number;
}

export interface PlayerControlRecord {
  readonly controlType: number;
  readonly keys: readonly number[];
}

/**
 * Project-level global event program (`CGlobalEvents`). Global events run in
 * every frame; their EvOb-like `SJBO` table contains shortcut entries that are
 * matched to each frame's objects by type and name.
 */
export interface GlobalEventRecord {
  readonly events: readonly EventRecord[];
  readonly eventObjects: readonly EventObjectRecord[];
  readonly tags: readonly string[];
  readonly header: GlobalEventHeader | null;
  readonly eventsRead: boolean;
  readonly truncated: boolean;
  /** Byte range of the event program (after the section's own size word). */
  readonly range: { readonly offset: number; readonly length: number };
}

export interface FrameRecord {
  readonly handle: number;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly background: readonly [number, number, number, number];
  /** Frame palette used by indexed (format 3) images. */
  readonly palette: readonly (readonly [number, number, number])[];
  readonly flags: number;
  readonly maxObjects: number;
  readonly editorPosition: readonly [number, number];
  readonly iconHandle: number;
  readonly editorLayer: number;
  readonly layers: readonly LayerRecord[];
  readonly hasFadeIn: boolean;
  readonly hasFadeOut: boolean;
  /** Parsed CTransition records for the frame, when the source has them. */
  readonly fadeIn?: TransitionRecord;
  readonly fadeOut?: TransitionRecord;
  readonly objects: readonly ObjectRecord[];
  readonly instances: readonly InstanceRecord[];
  /** Events read from the Evts block. Parameters are not decoded yet. */
  readonly events: readonly EventRecord[];
  /** Offset where the event programs start. */
  eventsOffset: number;
  /** Byte range of the event programs plus frame chunks. */
  eventsRange: { readonly offset: number; readonly length: number };
  readonly eventsRead: boolean;
  /** Event-editor object table (`EvOb`), mapping event handles to frame objects. */
  readonly eventObjects: readonly EventObjectRecord[];
  readonly offset: number;
  /** Bytes consumed by the documented prefix of this frame. */
  readonly parsedBytes: number;
}

export interface Mfu2Project {
  readonly header: Mfu2Header;
  readonly preview: { readonly width: number; readonly height: number } | null;
  readonly banks: {
    readonly fonts: readonly FontRecord[];
    readonly sounds: readonly AudioRecord[];
    readonly music: readonly AudioRecord[];
    readonly icons: number;
    readonly images: readonly ImageRecord[];
    readonly palette: readonly (readonly [number, number, number])[];
  };
  readonly app: {
    readonly width: number;
    readonly height: number;
    readonly borderColor: readonly [number, number, number, number];
    readonly displayFlags: number;
    readonly graphicFlags: number;
    readonly initialScore: number;
    readonly initialLives: number;
    readonly frameRate: number;
    readonly buildType: number;
    readonly targetPath: string;
    readonly author: string;
    readonly copyright: string;
    readonly company: string;
    readonly projectVersion: string;
  };
  readonly globals: { readonly values: readonly ValueRecord[]; readonly strings: readonly ValueRecord[] };
  /** Project menu bar (CMenuBar / CMenuItem / CAccel), when present. */
  readonly menu: MenuBarRecord | null;
  /** Project-level global events, the same CEvent records frames use. */
  readonly globalEvents: GlobalEventRecord;
  readonly extensions: readonly {
    readonly handle: number;
    readonly name: string;
    readonly fileName: string;
    readonly subType: string;
  }[];
  readonly qualifiers: readonly string[];
  /** Handles paired with `qualifiers`, in file order. */
  readonly qualifierHandles: readonly number[];
  /** Application-level player control bindings (keyboard/joystick). */
  readonly playerControls: readonly PlayerControlRecord[];
  readonly frames: readonly FrameRecord[];
  /** Offset of the CFrames section, for diagnostics and continuation. */
  readonly framesSectionOffset: number;
  /** Last stage that finished without a bounds or validation error. */
  readonly stage: Mfu2Stage;
  readonly issues: readonly Issue[];
  /** First byte this reader did not interpret, and why. */
  readonly unparsed: { readonly offset: number; readonly length: number; readonly reason: string } | null;
}

export interface Mfu2ReadResult {
  readonly project: Mfu2Project | null;
  readonly issues: readonly Issue[];
}

/**
 * A WinAPI LOGPALETTE: version word, entry count word, then PALETTEENTRY[].
 * Used by the image banks.
 */
function readPalette(cursor: Cursor): (readonly [number, number, number])[] {
  cursor.u16(); // palVersion
  const entries = cursor.u16();
  if (entries > 4096) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'palette entries', value: entries });
  }
  const palette: (readonly [number, number, number])[] = [];
  for (let index = 0; index < entries; index += 1) {
    const entry = cursor.take(4);
    palette.push([entry[0] ?? 0, entry[1] ?? 0, entry[2] ?? 0]);
  }
  return palette;
}

/**
 * The frame palette is a LOGPALETTE without the version word: a 32-bit count
 * then the entries (the reference calls this out explicitly, and real files
 * confirm it).
 */
function readFramePalette(cursor: Cursor): (readonly [number, number, number])[] {
  const entries = cursor.u32();
  if (entries > 4096) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'palette entries', value: entries });
  }
  const palette: (readonly [number, number, number])[] = [];
  for (let index = 0; index < entries; index += 1) {
    const entry = cursor.take(4);
    palette.push([entry[0] ?? 0, entry[1] ?? 0, entry[2] ?? 0]);
  }
  return palette;
}

function readImage(cursor: Cursor): ImageRecord {
  const handle = cursor.u32();
  cursor.u32(); // allegedly a checksum
  cursor.u32(); // reference count
  const dataSize = cursor.u32();
  const width = cursor.i16();
  const height = cursor.i16();
  const format = cursor.u8();
  const flags = cursor.u8();
  cursor.take(2); // padding
  const hotspot: [number, number] = [cursor.i16(), cursor.i16()];
  const actionPoint: [number, number] = [cursor.i16(), cursor.i16()];
  const transparentColor: [number, number, number, number] = [
    cursor.u8(),
    cursor.u8(),
    cursor.u8(),
    cursor.u8(),
  ];
  if (dataSize > cursor.remaining) {
    throw new DiagnosticError('E_RANGE_OUT_OF_BOUNDS', {
      offset: cursor.position,
      length: dataSize,
      size: cursor.base + cursor.length,
    });
  }
  const dataOffset = cursor.position;
  cursor.skip(dataSize);

  // Formats 0..9 are all handled: palette images use the frame palette, RLE
  // variants are expanded by the decoder, and JPEG records are passed through
  // for Godot to import. Unknown format ids stay blocked instead of guessing.
  const decodable = format >= 0 && format <= 9;
  return {
    handle,
    width,
    height,
    format,
    flags,
    hotspot,
    actionPoint,
    transparentColor,
    dataOffset,
    dataLength: dataSize,
    decodable,
    ...(decodable ? {} : { blockedReason: `format-${format}` }),
  };
}

function readImageBank(cursor: Cursor): {
  readonly images: ImageRecord[];
  readonly palette: readonly (readonly [number, number, number])[];
} {
  const header = cursor.ascii(4);
  if (header !== 'AGMI') {
    throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: `image bank header ${header}` });
  }
  cursor.i32(); // unknown
  const palette = readPalette(cursor);
  const count = cursor.u32();
  if (count > limitValue('maxCollectionCount')) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: count });
  }
  const images: ImageRecord[] = [];
  for (let index = 0; index < count; index += 1) images.push(readImage(cursor));
  return { images, palette };
}

function decodeUtf16Le(bytes: Uint8Array): string {
  let text = '';
  for (let index = 0; index + 1 < bytes.length; index += 2) {
    const unit = (bytes[index] ?? 0) | ((bytes[index + 1] ?? 0) << 8);
    text += String.fromCharCode(unit);
  }
  return text;
}

/**
 * CFont is a fixed 108-byte record: handle, checksum, references, an unused
 * size word, and a 92-byte LOGFONTW (five Int32s, eight bytes, 32 UTF-16
 * code units of face name).
 */
function readFontBank(cursor: Cursor): FontRecord[] {
  const header = cursor.ascii(4);
  if (header !== 'ATNF') {
    throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: `font bank header ${header}` });
  }
  const count = cursor.u32();
  if (count > limitValue('maxCollectionCount')) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: count });
  }
  const fonts: FontRecord[] = [];
  for (let index = 0; index < count; index += 1) {
    const start = cursor.position;
    const handle = cursor.u32();
    const checksum = cursor.u32();
    const references = cursor.u32();
    cursor.u32(); // unused size word
    const height = cursor.i32();
    const width = cursor.i32();
    cursor.i32(); // escapement
    cursor.i32(); // orientation
    const weight = cursor.i32();
    const italic = cursor.u8() !== 0;
    const underline = cursor.u8() !== 0;
    const strikeOut = cursor.u8() !== 0;
    const charset = cursor.u8();
    cursor.u8(); // out precision
    cursor.u8(); // clip precision
    cursor.u8(); // quality
    cursor.u8(); // pitch and family
    const faceName = decodeUtf16Le(cursor.take(64)).replace(/\0+$/u, '');
    fonts.push({
      handle,
      checksum,
      references,
      height,
      width,
      weight,
      italic,
      underline,
      strikeOut,
      charset,
      faceName,
      sourceRange: { offset: start, length: cursor.position - start },
    });
  }
  return fonts;
}

function trimAudioName(name: string): string {
  return name.replace(/\0+$/u, '').replace(/^\0+/u, '');
}

/**
 * Parses one APMS/ASUM record after its handle has been read.
 *
 * The documented MFA layout is plain: checksum, references, data size, flags,
 * frequency, name length, name, data. `dataSize` includes the name unless the
 * "play from disk" flag (0x20) is set, in which case the name sits between the
 * header and the data. Music records in some Fusion builds wrap this body in a
 * decompressed-size/compressed-size/zlib prefix; `allowCompressedRecord` tries
 * that shape only when the bytes really are a zlib stream.
 */
function readAudioRecordBody(
  cursor: Cursor,
  recordStart: number,
  allowCompressedRecord: boolean,
): { record: AudioRecord; consumed: number } {
  if (allowCompressedRecord) {
    const offset = cursor.position - cursor.base;
    const view = new DataView(cursor.bytes.buffer, cursor.bytes.byteOffset, cursor.bytes.byteLength);
    if (offset + 8 <= cursor.bytes.length) {
      const decompressedSize = view.getUint32(offset, true);
      const compressedSize = view.getUint32(offset + 4, true);
      const plausible =
        decompressedSize > 0 &&
        decompressedSize <= limitValue('maxStringBytes') * 16 &&
        compressedSize > 0 &&
        offset + 8 + compressedSize <= cursor.bytes.length;
      if (plausible) {
        const compressed = cursor.bytes.subarray(offset + 8, offset + 8 + compressedSize);
        if (compressed[0] === 0x78) {
          try {
            const inflated = unzlibSync(compressed);
            if (inflated.length >= decompressedSize) {
              const block = new Cursor(
                inflated.subarray(0, decompressedSize),
                cursor.position + 8,
                'audio-block',
              );
              const inner = readAudioRecordBodyPlain(block, recordStart, true);
              const consumed = 8 + compressedSize;
              cursor.skip(consumed);
              return { record: inner, consumed };
            }
          } catch {
            // Not a zlib-wrapped record; fall through to the documented layout.
          }
        }
      }
    }
  }
  return { record: readAudioRecordBodyPlain(cursor, recordStart, false), consumed: 0 };
}

function readAudioRecordBodyPlain(
  cursor: Cursor,
  recordStart: number,
  compressedRecord: boolean,
): AudioRecord {
  const checksum = cursor.u32();
  const references = cursor.u32();
  const dataSize = cursor.u32();
  const flags = cursor.u32();
  const frequency = cursor.u32();
  const nameLength = cursor.i32();
  if (nameLength < 0) {
    throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: 'audio name length' });
  }
  const nameBytes = nameLength * 2;
  if (nameBytes > limitValue('maxStringBytes') * 2) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxStringBytes', value: nameLength });
  }
  let name: string;
  let data: Uint8Array;
  if ((flags & 0x20) !== 0) {
    // "Play from disk": the name is outside the data-size count.
    name = decodeUtf16Le(cursor.take(nameBytes));
    if (dataSize > cursor.remaining) {
      throw new DiagnosticError('E_RANGE_OUT_OF_BOUNDS', {
        offset: cursor.position,
        length: dataSize,
        size: cursor.base + cursor.length,
      });
    }
    data = cursor.take(dataSize);
  } else {
    if (dataSize > cursor.remaining) {
      throw new DiagnosticError('E_RANGE_OUT_OF_BOUNDS', {
        offset: cursor.position,
        length: dataSize,
        size: cursor.base + cursor.length,
      });
    }
    if (nameBytes > dataSize) {
      throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: 'audio name exceeds record' });
    }
    const block = cursor.take(dataSize);
    name = decodeUtf16Le(block.subarray(0, nameBytes));
    data = block.subarray(nameBytes);
  }
  return {
    handle: 0, // filled in by the caller after the record is complete
    checksum,
    references,
    flags,
    frequency,
    name: trimAudioName(name),
    data,
    compressedRecord,
    sourceRange: { offset: recordStart, length: cursor.position - recordStart },
  };
}

function readAudioBank(
  cursor: Cursor,
  expected: string,
  allowCompressedRecord: boolean,
): AudioRecord[] {
  const header = cursor.ascii(4);
  if (header !== expected) {
    throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: `bank header ${header}` });
  }
  const count = cursor.u32();
  if (count > limitValue('maxCollectionCount')) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: count });
  }
  const records: AudioRecord[] = [];
  for (let index = 0; index < count; index += 1) {
    const recordStart = cursor.position;
    const handle = cursor.u32();
    const body = readAudioRecordBody(cursor, recordStart, allowCompressedRecord);
    records.push({
      ...body.record,
      handle,
      sourceRange: { offset: recordStart, length: cursor.position - recordStart },
    });
  }
  return records;
}

function readValue(cursor: Cursor): ValueRecord {
  const name = cursor.cstring().text;
  const type = cursor.u32();
  if (type === 0) return { name, kind: 'int', value: cursor.i32() };
  if (type === 1) return { name, kind: 'float', value: cursor.f32() };
  if (type === 2) return { name, kind: 'string', value: cursor.cstring().text };
  throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: `value type ${type}` });
}

function readValueList(cursor: Cursor): ValueRecord[] {
  const count = cursor.u32();
  if (count > limitValue('maxCollectionCount')) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: count });
  }
  const values: ValueRecord[] = [];
  for (let index = 0; index < count; index += 1) values.push(readValue(cursor));
  return values;
}

function readTransition(cursor: Cursor): TransitionRecord {
  const dllName = cursor.cstring().text;
  const moduleName = cursor.cstring().text;
  const dllHandle = cursor.u32();
  const moduleId = cursor.ascii(4);
  const duration = cursor.i32();
  const flags = cursor.u32();
  const color: [number, number, number, number] = [
    cursor.u8(),
    cursor.u8(),
    cursor.u8(),
    cursor.u8(),
  ];
  const dataSize = cursor.u32();
  if (dataSize > cursor.remaining) {
    throw new DiagnosticError('E_RANGE_OUT_OF_BOUNDS', {
      offset: cursor.position,
      length: dataSize,
      size: cursor.base + cursor.length,
    });
  }
  cursor.skip(dataSize);
  return {
    dllName,
    moduleName,
    dllHandle,
    moduleId,
    duration,
    flags,
    color,
    dataSize,
  };
}

function readLayerList(cursor: Cursor): LayerRecord[] {
  const count = cursor.u32();
  if (count > limitValue('maxCollectionCount')) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: count });
  }
  const layers: LayerRecord[] = [];
  for (let index = 0; index < count; index += 1) {
    const name = cursor.cstring().text;
    const flags = cursor.u32();
    const scrollX = cursor.f32();
    const scrollY = cursor.f32();
    if (!Number.isFinite(scrollX) || !Number.isFinite(scrollY) || Math.abs(scrollX) > 100 || Math.abs(scrollY) > 100) {
      throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: 'layer scroll coefficient' });
    }
    layers.push({
      name,
      flags,
      visible: (flags & 0x01) !== 0,
      hiddenAtStart: (flags & 0x08) !== 0,
      scroll: [scrollX, scrollY],
    });
  }
  return layers;
}

function readChunks(cursor: Cursor): void {
  for (let guard = 0; guard < 256; guard += 1) {
    const id = cursor.u8();
    if (id === 0) return;
    const size = cursor.u32();
    if (size > cursor.remaining) {
      throw new DiagnosticError('E_RANGE_OUT_OF_BOUNDS', {
        offset: cursor.position,
        length: size,
        size: cursor.base + cursor.length,
      });
    }
    cursor.skip(size);
  }
  throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: 'chunk count' });
}

function readValueListBody(cursor: Cursor): string[] {
  const count = cursor.u32();
  if (count > limitValue('maxCollectionCount')) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: count });
  }
  const strings: string[] = [];
  for (let index = 0; index < count; index += 1) {
    cursor.cstring(); // name
    const type = cursor.u32();
    if (type === 0) {
      cursor.i32();
      strings.push('');
    } else if (type === 1) {
      cursor.f32();
      strings.push('');
    } else if (type === 2) {
      strings.push(cursor.cstring().text);
    } else throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: `value type ${type}` });
  }
  return strings;
}

function readMovements(cursor: Cursor): void {
  const count = cursor.u32();
  if (count > limitValue('maxCollectionCount')) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: count });
  }
  for (let index = 0; index < count; index += 1) {
    cursor.cstring(); // name
    cursor.cstring(); // extension
    cursor.u32(); // identifier
    const dataSize = cursor.u32();
    if (dataSize > cursor.remaining) {
      throw new DiagnosticError('E_RANGE_OUT_OF_BOUNDS', {
        offset: cursor.position,
        length: dataSize,
        size: cursor.base + cursor.length,
      });
    }
    cursor.skip(dataSize);
  }
}

function readBehaviours(cursor: Cursor, unicode: boolean): BehaviourRecord[] {
  const count = cursor.u32();
  if (count > limitValue('maxCollectionCount')) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: count });
  }
  const behaviours: BehaviourRecord[] = [];
  for (let index = 0; index < count; index += 1) {
    const name = cursor.cstring().text;
    const dataSize = cursor.u32();
    if (dataSize > cursor.remaining) {
      throw new DiagnosticError('E_RANGE_OUT_OF_BOUNDS', {
        offset: cursor.position,
        length: dataSize,
        size: cursor.base + cursor.length,
      });
    }
    const start = cursor.position;
    const relativeStart = start - cursor.base;
    let eventBlock: GlobalEventBlockResult | undefined;
    if (dataSize >= 4) {
      const bytes = cursor.bytes;
      const magic = String.fromCharCode(
        bytes[relativeStart] ?? 0,
        bytes[relativeStart + 1] ?? 0,
        bytes[relativeStart + 2] ?? 0,
        bytes[relativeStart + 3] ?? 0,
      );
      if (magic === 'KLBE' || magic === 'EBLK') {
        eventBlock = readGlobalEventBlock(bytes, relativeStart, dataSize, { unicode });
      }
    }
    behaviours.push({
      name,
      offset: start,
      dataSize,
      ...(eventBlock === undefined ? {} : { eventBlock }),
    });
    cursor.skip(dataSize);
  }
  return behaviours;
}

function readMenuName(cursor: Cursor, end: number, unicode: boolean): string | null {
  let text = '';
  if (!unicode) {
    // Legacy MMF2 containers store menu strings as NUL-terminated ANSI text,
    // like the rest of their strings. MFU2 stores UTF-16LE; the container flag
    // selects the encoding, with the opposite encoding tried as a fallback by
    // the caller when the menu block does not parse.
    const bytes: number[] = [];
    while (cursor.position < end) {
      const byte = cursor.u8();
      if (byte === 0) return new TextDecoder('windows-1252', { fatal: false }).decode(Uint8Array.from(bytes));
      bytes.push(byte);
      if (bytes.length > limitValue('maxStringBytes')) return null;
    }
    return null;
  }
  let units = 0;
  while (cursor.position + 2 <= end) {
    const unit = cursor.u16();
    if (unit === 0) return text;
    text += String.fromCharCode(unit);
    units += 1;
    if (units > limitValue('maxStringBytes')) return null;
  }
  return null;
}

function readMenuItemArray(
  cursor: Cursor,
  end: number,
  depth: number,
  state: { count: number },
  unicode: boolean,
): MenuItemRecord[] | null {
  if (depth > 32) return null;
  const items: MenuItemRecord[] = [];
  for (;;) {
    state.count += 1;
    if (state.count > limitValue('maxCollectionCount')) return null;
    if (cursor.position + 2 > end) return null;
    const flags = cursor.u16();
    let id: number | undefined;
    if ((flags & 0x0010) === 0) {
      if (cursor.position + 2 > end) return null;
      id = cursor.u16();
    }
    const name = readMenuName(cursor, end, unicode);
    if (name === null) return null;
    let children: MenuItemRecord[] | undefined;
    if ((flags & 0x0010) !== 0) {
      const parsed = readMenuItemArray(cursor, end, depth + 1, state, unicode);
      if (parsed === null) return null;
      children = parsed;
    }
    items.push({
      flags,
      ...(id === undefined ? {} : { id }),
      name,
      ...(children === undefined ? {} : { children }),
    });
    if ((flags & 0x0080) !== 0) return items;
  }
}

/**
 * Reads CMenuBar content (the bytes after its outer size) and leaves the
 * cursor at the end of the menu block. Returns null when the documented
 * layout does not fit; the outer reader then skips the block and reports it.
 */
function readMenuBarContent(
  cursor: Cursor,
  size: number,
  unicode: boolean,
): { items: readonly MenuItemRecord[]; accelerators: readonly MenuAcceleratorRecord[] } | null {
  const start = cursor.position;
  const end = start + size;
  if (size < 20) return null;
  const headerSize = cursor.u32();
  const menuOffset = cursor.u32();
  const menuSize = cursor.u32();
  const accelOffset = cursor.u32();
  const accelSize = cursor.u32();
  if (
    headerSize < 20 ||
    (menuSize > 0 && (menuOffset < headerSize || menuOffset + menuSize > size)) ||
    (accelSize > 0 && (accelOffset < headerSize || accelOffset + accelSize > size))
  ) {
    return null;
  }
  let items: readonly MenuItemRecord[] = [];
  if (menuSize > 0) {
    if (menuSize < 4) return null;
    cursor.seek(start + menuOffset);
    cursor.u32(); // leading word in the menu-items payload
    const parsed = readMenuItemArray(cursor, start + menuOffset + menuSize, 0, { count: 0 }, unicode);
    if (parsed === null) return null;
    items = parsed;
  }
  const accelerators: MenuAcceleratorRecord[] = [];
  if (accelSize > 0) {
    if (accelSize % 8 !== 0) return null;
    cursor.seek(start + accelOffset);
    const count = accelSize / 8;
    for (let index = 0; index < count; index += 1) {
      const shift = cursor.u8();
      cursor.u8(); // padding
      const key = cursor.u16();
      const command = cursor.u16();
      cursor.u16(); // padding
      accelerators.push({ shift, key, command });
    }
  }
  cursor.seek(end);
  return { items, accelerators };
}

/** COICommon, shared by every object loader except backdrops. */
function readNumberValueListBody(cursor: Cursor): number[] {
  const count = cursor.u32();
  if (count > limitValue('maxCollectionCount')) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: count });
  }
  const values: number[] = [];
  for (let index = 0; index < count; index += 1) {
    cursor.cstring(); // name
    const type = cursor.u32();
    if (type === 0) values.push(cursor.i32());
    else if (type === 1) values.push(cursor.f32());
    else if (type === 2) {
      cursor.cstring();
      values.push(0);
    } else throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: `value type ${type}` });
  }
  return values;
}

function readObjectCommon(cursor: Cursor, unicode: boolean): {
  objectFlags: number;
  newObjectFlags: number;
  alterableValues: number[];
  alterableStrings: string[];
  qualifiers: number[];
  behaviours: BehaviourRecord[];
} {
  const objectFlags = cursor.u32();
  const newObjectFlags = cursor.u32();
  cursor.u32(); // background colour
  // COICommon keeps 9 slots, but Fusion only defines 8; the last is padding.
  const qualifiers: number[] = [];
  for (let index = 0; index < 8; index += 1) qualifiers.push(cursor.i16());
  cursor.i16(); // always empty
  const alterableValues = readNumberValueListBody(cursor); // alterable values
  const alterableStrings = readValueListBody(cursor); // alterable strings
  readMovements(cursor);
  const behaviours = readBehaviours(cursor, unicode);
  // Two boolean fade flags; a set flag means a CTransition follows.
  const hasFadeIn = cursor.u8() !== 0;
  if (hasFadeIn) readTransition(cursor);
  const hasFadeOut = cursor.u8() !== 0;
  if (hasFadeOut) readTransition(cursor);
  return { objectFlags, newObjectFlags, alterableValues, alterableStrings, qualifiers, behaviours };
}

interface AnimationsResult {
  readonly imageHandles: readonly number[];
  readonly animationNames: readonly string[];
  readonly directionCount: number;
  readonly animations: readonly AnimationRecord[];
  /** Text objects: the label body and its colour. */
  readonly text?: string;
  readonly textColor?: readonly [number, number, number];
  readonly textSize?: readonly [number, number];
  /** Counter and lives objects: the value the object starts with. */
  readonly initialValue?: number;
  /** Counter objects: the value range read from the object data. */
  readonly counterMinimum?: number;
  readonly counterMaximum?: number;
  /** Initial alterable values (numbers/strings turned into 0). */
  readonly alterableValues?: readonly number[];
}

/** CAnimations for an active object: animations -> directions -> image handles. */
function readAnimations(cursor: Cursor): AnimationsResult {
  const animationCount = cursor.u32();
  if (animationCount > limitValue('maxCollectionCount')) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: animationCount });
  }
  let imageHandles: number[] = [];
  const animationNames: string[] = [];
  const animations: AnimationRecord[] = [];
  let directionCount = 0;
  for (let animationIndex = 0; animationIndex < animationCount; animationIndex += 1) {
    const animationName = cursor.cstring().text;
    animationNames.push(animationName);
    const directions = cursor.u32();
    if (directions > 64) {
      throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: 'animation directions' });
    }
    directionCount += directions;
    const directionRecords: AnimationDirectionRecord[] = [];
    for (let directionIndex = 0; directionIndex < directions; directionIndex += 1) {
      // CTFAK reads these fields as signed Int32. They are normally small and
      // non-negative, but preserving the sign keeps a negative sentinel from
      // becoming a huge positive index.
      const direction = cursor.i32();
      const minSpeed = cursor.i32();
      const maxSpeed = cursor.i32();
      const repeat = cursor.i32();
      const repeatFrom = cursor.i32();
      const frames = cursor.u32();
      if (frames > 4096) {
        throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: 'animation frames' });
      }
      const directionHandles: number[] = [];
      for (let frameIndex = 0; frameIndex < frames; frameIndex += 1) {
        directionHandles.push(cursor.i32());
      }
      directionRecords.push({
        direction,
        minSpeed,
        maxSpeed,
        repeat,
        repeatFrom,
        frames: directionHandles,
      });
      // Keep the first drawable direction as the static preview. An active
      // object whose animation 0 is empty still has artwork in a later
      // animation; that artwork is what Fusion can draw.
      if (imageHandles.length === 0) {
        const drawable = directionHandles.filter((handle) => handle >= 0);
        if (drawable.length > 0) imageHandles = drawable;
      }
    }
    animations.push({ name: animationName, directions: directionRecords });
  }
  return { imageHandles, animationNames, directionCount, animations };
}

const OBJECT_TYPE_NAMES: Record<number, string> = {
  0: 'quick-backdrop',
  1: 'backdrop',
  2: 'active',
  3: 'string',
  4: 'question-answer',
  5: 'score',
  6: 'lives',
  7: 'counter',
  8: 'formatted-text',
  9: 'sub-application',
};

function readObject(cursor: Cursor, unicode: boolean): ObjectRecord {
  const type = cursor.i32();
  const handle = cursor.u32();
  const name = cursor.cstring().text;
  cursor.i32(); // transparent
  cursor.i32(); // ink effect
  cursor.u32(); // ink effect parameter
  cursor.i32(); // anti-aliasing
  const flags = cursor.u32();
  const iconType = cursor.i32();
  if (iconType !== 1) {
    throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: 'object icon type' });
  }
  const iconHandle = cursor.u32();
  readChunks(cursor);

  let objectFlags = 0;
  let newObjectFlags = 0;
  let hotspot: [number, number] = [0, 0];
  let actionPoint: [number, number] = [0, 0];
  let imageHandles: number[] = [];
  let animationNames: string[] = [];
  let directionCount = 0;
  let animations: AnimationRecord[] = [];
  let text: string | undefined;
  let textColor: [number, number, number] | undefined;
  let textSize: [number, number] | undefined;
  let fontHandle: number | undefined;
  let textFlags: number | undefined;
  let initialValue: number | undefined;
  let counterMinimum: number | undefined;
  let counterMaximum: number | undefined;
  let alterableValues: number[] = [];
  let alterableStrings: string[] = [];
  let player: number | undefined;
  let qualifiers: number[] = [];
  let behaviours: BehaviourRecord[] = [];
  let obstacleType: number | undefined;
  let collisionType: number | undefined;
  let quickBackdropSize: [number, number] | undefined;
  let quickBackdrop: ObjectQuickBackdropRecord | undefined;
  let rtf: string | undefined;
  let formattedTextFlags: number | undefined;
  let answers: ObjectAnswerRecord[] | undefined;
  let subApplication: ObjectSubApplicationRecord | undefined;

  if (type === 2) {
    const common = readObjectCommon(cursor, unicode);
    objectFlags = common.objectFlags;
    newObjectFlags = common.newObjectFlags;
    alterableValues = common.alterableValues;
    alterableStrings = common.alterableStrings;
    qualifiers = common.qualifiers;
    behaviours = common.behaviours;
    const hasAnimations = cursor.u8();
    if (hasAnimations !== 0) {
      const result = readAnimations(cursor);
      imageHandles = [...result.imageHandles];
      animationNames = [...result.animationNames];
      directionCount = result.directionCount;
      animations = [...result.animations];
    }
  } else if (type === 1) {
    obstacleType = cursor.u32();
    collisionType = cursor.u32();
    const pictureHandle = cursor.u32();
    if (pictureHandle !== 0xffffffff) imageHandles = [pictureHandle];
  } else if (type === 0) {
    obstacleType = cursor.u32();
    collisionType = cursor.u32();
    const quickWidth = cursor.i32();
    const quickHeight = cursor.i32();
    quickBackdropSize = [quickWidth, quickHeight];
    const shape = cursor.i32();
    const borderSize = cursor.i32();
    const borderColor = cursor.u32();
    const fillType = cursor.i32();
    const color1 = cursor.u32();
    const color2 = cursor.u32();
    const quickFlags = cursor.i32();
    quickBackdrop = {
      width: quickWidth,
      height: quickHeight,
      shape,
      borderSize,
      borderColor,
      fillType,
      color1,
      color2,
      flags: quickFlags,
    };
    const quickImage = cursor.i32();
    if (quickImage >= 0) imageHandles = [quickImage];
  } else if (type === 3) {
    // String object: common, box, font, colour, flags, then paragraphs.
    const common = readObjectCommon(cursor, unicode);
    objectFlags = common.objectFlags;
    newObjectFlags = common.newObjectFlags;
    alterableValues = common.alterableValues;
    alterableStrings = common.alterableStrings;
    qualifiers = common.qualifiers;
    behaviours = common.behaviours;
    const boxWidth = cursor.u32();
    const boxHeight = cursor.u32();
    fontHandle = cursor.u32();
    const textRgba = cursor.u32();
    textFlags = cursor.u32();
    cursor.u32(); // reserved
    const paragraphs = cursor.u32();
    let collected = '';
    if (paragraphs > limitValue('maxCollectionCount')) {
      throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: paragraphs });
    }
    for (let index = 0; index < paragraphs; index += 1) {
      const paragraph = cursor.cstring().text;
      cursor.u32();
      if (collected.length === 0) collected = paragraph;
    }
    text = collected;
    textColor = [textRgba & 0xff, (textRgba >> 8) & 0xff, (textRgba >> 16) & 0xff];
    textSize = [boxWidth, boxHeight];
  } else if (type === 4) {
    // Question & Answer: common, box, question font/colour/flags, two flags
    // words, the question paragraph, then answer font/colour/flags and the
    // CParagraphs list of answers.
    const common = readObjectCommon(cursor, unicode);
    objectFlags = common.objectFlags;
    newObjectFlags = common.newObjectFlags;
    alterableValues = common.alterableValues;
    alterableStrings = common.alterableStrings;
    qualifiers = common.qualifiers;
    behaviours = common.behaviours;
    const boxWidth = cursor.u32();
    const boxHeight = cursor.u32();
    const questionFontHandle = cursor.u32();
    const questionRgba = cursor.u32();
    const questionFlags = cursor.u32();
    cursor.u32(); // question relief flag
    cursor.u32(); // unknown
    const question = cursor.cstring().text;
    cursor.u32(); // question paragraph flags
    const answerFontHandle = cursor.u32();
    const answerRgba = cursor.u32();
    const answerFlags = cursor.u32();
    cursor.u32(); // answer relief flag
    const answerCount = cursor.u32();
    if (answerCount > limitValue('maxCollectionCount')) {
      throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: answerCount });
    }
    const collectedAnswers: ObjectAnswerRecord[] = [];
    for (let index = 0; index < answerCount; index += 1) {
      const answer = cursor.cstring().text;
      const answerParagraphFlags = cursor.u32();
      collectedAnswers.push({
        text: answer,
        color: [answerRgba & 0xff, (answerRgba >> 8) & 0xff, (answerRgba >> 16) & 0xff],
        flags: answerParagraphFlags,
        fontHandle: answerFontHandle,
      });
    }
    void answerFlags; // paragraph defaults: each answer carries its own flags
    text = question;
    textColor = [questionRgba & 0xff, (questionRgba >> 8) & 0xff, (questionRgba >> 16) & 0xff];
    textSize = [boxWidth, boxHeight];
    fontHandle = questionFontHandle;
    textFlags = questionFlags;
    answers = collectedAnswers;
  } else if (type === 7) {
    // Counter: common, value range, display settings, images, font.
    const common = readObjectCommon(cursor, unicode);
    objectFlags = common.objectFlags;
    newObjectFlags = common.newObjectFlags;
    alterableValues = common.alterableValues;
    alterableStrings = common.alterableStrings;
    qualifiers = common.qualifiers;
    behaviours = common.behaviours;
    initialValue = cursor.i32(); // value
    counterMinimum = cursor.i32(); // minimum
    counterMaximum = cursor.i32(); // maximum
    cursor.u32(); // display type
    cursor.u32(); // count flags
    const countColor = cursor.u32(); // colour 1
    cursor.u32(); // colour 2
    cursor.u32(); // vertical gradient
    cursor.i32(); // count type
    const countWidth = cursor.i32();
    const countHeight = cursor.i32();
    const imageCount = cursor.u32();
    if (imageCount > limitValue('maxCollectionCount')) {
      throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: imageCount });
    }
    for (let index = 0; index < imageCount; index += 1) cursor.u32();
    fontHandle = cursor.u32();
    textColor = [countColor & 0xff, (countColor >> 8) & 0xff, (countColor >> 16) & 0xff];
    textSize = [countWidth, countHeight];
  } else if (type === 5 || type === 6) {
    // Score and Lives share one layout: common, player, images, display and
    // box settings. Their initial values live in the application header
    // (initial score / initial lives) and are applied by the IR conversion.
    const common = readObjectCommon(cursor, unicode);
    objectFlags = common.objectFlags;
    newObjectFlags = common.newObjectFlags;
    alterableValues = common.alterableValues;
    alterableStrings = common.alterableStrings;
    qualifiers = common.qualifiers;
    behaviours = common.behaviours;
    player = cursor.u32();
    const imageCount = cursor.u32();
    if (imageCount > limitValue('maxCollectionCount')) {
      throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: imageCount });
    }
    for (let index = 0; index < imageCount; index += 1) cursor.u32();
    cursor.u32(); // flags ("use text" bit)
    const scoreColor = cursor.u32(); // RGBA colour of the score/lives text
    fontHandle = cursor.u32();
    const scoreWidth = cursor.i32();
    const scoreHeight = cursor.i32();
    textSize = [scoreWidth, scoreHeight];
    textColor = [scoreColor & 0xff, (scoreColor >> 8) & 0xff, (scoreColor >> 16) & 0xff];
  } else if (type === 8) {
    // Formatted text: common, box, flags, colour, then the (RTF) body. The
    // body is kept verbatim here and reduced to plain text by the IR builder.
    const common = readObjectCommon(cursor, unicode);
    objectFlags = common.objectFlags;
    newObjectFlags = common.newObjectFlags;
    alterableValues = common.alterableValues;
    alterableStrings = common.alterableStrings;
    qualifiers = common.qualifiers;
    behaviours = common.behaviours;
    const boxWidth = cursor.i32();
    const boxHeight = cursor.i32();
    const textObjectFlags = cursor.u32();
    const textRgba = cursor.u32();
    const body = cursor.cstring().text;
    textSize = [boxWidth, boxHeight];
    formattedTextFlags = textObjectFlags;
    textColor = [textRgba & 0xff, (textRgba >> 8) & 0xff, (textRgba >> 16) & 0xff];
    rtf = body;
  } else if (type === 9) {
    // Sub-application: common, source path, box, flags, an internal frame
    // handle only when the Internal bit is set, then one trailing word.
    const common = readObjectCommon(cursor, unicode);
    objectFlags = common.objectFlags;
    newObjectFlags = common.newObjectFlags;
    alterableValues = common.alterableValues;
    alterableStrings = common.alterableStrings;
    qualifiers = common.qualifiers;
    behaviours = common.behaviours;
    cursor.cstring(); // source application path
    const boxWidth = cursor.i32();
    const boxHeight = cursor.i32();
    const subFlags = cursor.u32();
    const frameHandle = (subFlags & 0x4000) !== 0 ? cursor.i32() : undefined;
    cursor.i32(); // unknown
    subApplication = {
      width: boxWidth,
      height: boxHeight,
      flags: subFlags,
      ...(frameHandle === undefined ? {} : { frameHandle }),
    };
  } else if (type >= 32) {
    // Extension object: common, optional animations, optional identity block,
    // then a size-prefixed blob.
    const common = readObjectCommon(cursor, unicode);
    objectFlags = common.objectFlags;
    newObjectFlags = common.newObjectFlags;
    alterableValues = common.alterableValues;
    alterableStrings = common.alterableStrings;
    qualifiers = common.qualifiers;
    behaviours = common.behaviours;
    const hasAnimations = cursor.u8();
    if (hasAnimations !== 0) {
      const result = readAnimations(cursor);
      imageHandles = [...result.imageHandles];
      animationNames = [...result.animationNames];
      directionCount = result.directionCount;
      animations = [...result.animations];
    }
    const extensionType = cursor.i32();
    if (extensionType === -1) {
      cursor.cstring(); // extension name
      cursor.cstring(); // file name
      cursor.u32(); // magic
      cursor.cstring(); // sub-type
    }
    const dataSize = cursor.u32();
    if (dataSize > cursor.remaining) {
      throw new DiagnosticError('E_RANGE_OUT_OF_BOUNDS', {
        offset: cursor.position,
        length: dataSize,
        size: cursor.base + cursor.length,
      });
    }
    cursor.skip(dataSize);
  } else {
    const typeName = OBJECT_TYPE_NAMES[type] ?? `type-${type}`;
    const hint =
      type >= 10 && type < 32
        ? ' (undocumented object type; the reference lists 0-9 and extensions >=32)'
        : '';
    throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: `object type ${typeName}${hint}` });
  }

  return {
    handle,
    type,
    typeName: OBJECT_TYPE_NAMES[type] ?? `type-${type}`,
    name,
    iconHandle,
    flags,
    objectFlags,
    newObjectFlags,
    hotspot,
    actionPoint,
    imageHandles,
    animationNames,
    directionCount,
    animations,
    ...(text === undefined ? {} : { text }),
    ...(textColor === undefined ? {} : { textColor }),
    ...(textSize === undefined ? {} : { textSize }),
    ...(fontHandle === undefined ? {} : { fontHandle }),
    ...(textFlags === undefined ? {} : { textFlags }),
    ...(initialValue === undefined ? {} : { initialValue }),
    ...(counterMinimum === undefined ? {} : { counterMinimum }),
    ...(counterMaximum === undefined ? {} : { counterMaximum }),
    ...(alterableValues.length === 0 ? {} : { alterableValues }),
    ...(alterableStrings.length === 0 ? {} : { alterableStrings }),
    ...(player === undefined ? {} : { player }),
    qualifiers: [...qualifiers],
    ...(behaviours.length === 0 ? {} : { behaviours }),
    ...(obstacleType === undefined ? {} : { obstacleType }),
    ...(collisionType === undefined ? {} : { collisionType }),
    ...(quickBackdropSize === undefined ? {} : { quickBackdropSize }),
    ...(quickBackdrop === undefined ? {} : { quickBackdrop }),
    ...(rtf === undefined ? {} : { rtf }),
    ...(formattedTextFlags === undefined ? {} : { formattedTextFlags }),
    ...(answers === undefined ? {} : { answers }),
    ...(subApplication === undefined ? {} : { subApplication }),
  };
}

function readFrame(cursor: Cursor, unicode: boolean): Omit<FrameRecord, 'offset' | 'parsedBytes'> {
  const start = cursor.position;
  const handle = cursor.u32();
  const name = cursor.cstring().text;
  const width = cursor.i32();
  const height = cursor.i32();
  // Frame dimensions are Int32 in the format; real projects exceed 16K (for
  // example 62,400x3,700 and 9,000x29,728). Allocation policy belongs to the
  // converter's IR limits, not to the container reader.
  if (width <= 0 || height <= 0) {
    throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: 'frame size' });
  }
  const background: [number, number, number, number] = [cursor.u8(), cursor.u8(), cursor.u8(), cursor.u8()];
  const flags = cursor.u32();
  const maxObjects = cursor.u32();
  cursor.cstring(); // password
  // Builds <= 291 store an empty Unicode CString here (0x80000000); builds
  // >= 292 store a size-prefixed 12-byte "Ibs\0" payload. The word behaves
  // like a CString length: the high bit selects a character count of UTF-16
  // code units. Treating it as an unconditional byte count makes old frames
  // look like 2 GiB blobs.
  const extraWord = cursor.u32();
  if ((extraWord & 0x80000000) !== 0) {
    cursor.skip((extraWord & 0x7fffffff) * 2);
  } else {
    cursor.skip(extraWord);
  }
  const editorX = cursor.i32();
  const editorY = cursor.i32();
  const palette = readFramePalette(cursor);
  const iconHandle = cursor.i32();
  const editorLayer = cursor.i32();
  const layers = readLayerList(cursor);

  const hasFadeIn = cursor.u8() !== 0;
  const fadeIn = hasFadeIn ? readTransition(cursor) : undefined;
  const hasFadeOut = cursor.u8() !== 0;
  const fadeOut = hasFadeOut ? readTransition(cursor) : undefined;

  const objectCount = cursor.u32();
  if (objectCount > limitValue('maxCollectionCount')) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: objectCount });
  }
  const objects: ObjectRecord[] = [];
  for (let index = 0; index < objectCount; index += 1) objects.push(readObject(cursor, unicode));

  const folderCount = cursor.u32();
  if (folderCount > limitValue('maxCollectionCount')) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: folderCount });
  }
  for (let index = 0; index < folderCount; index += 1) {
    const header = cursor.u32();
    if (header === 0x70000004) {
      cursor.cstring();
      const members = cursor.u32();
      if (members > limitValue('maxCollectionCount')) {
        throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: members });
      }
      cursor.skip(members * 4);
    } else {
      cursor.u32();
    }
  }

  const instanceCount = cursor.u32();
  if (instanceCount > limitValue('maxCollectionCount')) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: instanceCount });
  }
  const instances: InstanceRecord[] = [];
  for (let index = 0; index < instanceCount; index += 1) {
    const x = cursor.i32();
    const y = cursor.i32();
    const layer = cursor.u32();
    const instanceHandle = cursor.i32();
    const instanceFlags = cursor.u32();
    cursor.u32(); // parent type
    const objectHandle = cursor.u32();
    cursor.u32(); // parent handle
    instances.push({ handle: instanceHandle, objectHandle, x, y, layer, flags: instanceFlags });
  }

  // Events follow, then the frame chunk list. Event programs are a separate
  // documented-in-progress structure, so the reader stops here and the caller
  // jumps to the next frame using the offset table.
  const eventsOffset = cursor.position;
  void start;
  const eventsRange = { offset: eventsOffset, length: 0 };
  return {
    handle,
    name,
    width,
    height,
    background,
    palette,
    flags,
    maxObjects,
    editorPosition: [editorX, editorY],
    iconHandle,
    editorLayer,
    layers,
    hasFadeIn,
    hasFadeOut,
    ...(fadeIn === undefined ? {} : { fadeIn }),
    ...(fadeOut === undefined ? {} : { fadeOut }),
    objects,
    instances,
    events: [],
    eventsOffset,
    eventsRange,
    eventsRead: false,
    eventObjects: [],
  };
}

/** Locates the frames start using the offset table, and says whether it matched. */
function resolveFrameBase(
  sectionStart: number,
  afterOffsets: number,
  offsets: readonly number[],
): { base: number; verified: boolean } {
  const first = offsets[0] ?? 0;
  const candidates = [sectionStart, afterOffsets, 0];
  for (const base of candidates) {
    if (base + first === afterOffsets) return { base, verified: true };
  }
  return { base: afterOffsets - first, verified: false };
}

export function readMfu2(bytes: Uint8Array): Mfu2ReadResult {
  const cursor = new Cursor(bytes, 0, 'mfu2');
  const issues: Issue[] = [];
  let stage: Mfu2Stage = 'header';
  let unparsed: Mfu2Project['unparsed'] = null;

  const partial: Partial<Mfu2Project> = {};
  let project: Mfu2Project | null = null;
  let legacy = false;

  const fail = (reason: string): void => {
    unparsed = {
      offset: cursor.position,
      length: cursor.base + cursor.length - cursor.position,
      reason,
    };
  };

  try {
    const magic = cursor.ascii(4);
    if (magic !== MFU2_MAGIC && magic !== MMF2_MAGIC) {
      return {
        project: null,
        issues: [issue('E_PROFILE_UNKNOWN', { reason: 'magic' })],
      };
    }
    let version: number;
    let subVersion: number;
    let editorVersion: number;
    let editorBuild: number;
    let language: number;
    if (magic === MMF2_MAGIC) {
      // Legacy Multimedia Fusion 2 header: a 32-bit format build ("mfaBuild"),
      // product and editor build. The LCID exists only from mfaBuild 5 on.
      legacy = true;
      version = cursor.u32();
      subVersion = 0;
      editorVersion = cursor.u32();
      editorBuild = cursor.u32();
      language = version >= 5 ? cursor.u32() : 0;
    } else {
      version = cursor.u16();
      subVersion = cursor.u16();
      editorVersion = cursor.u32();
      editorBuild = cursor.u32();
      language = cursor.u32();
    }
    const name = cursor.cstring().text;
    const description = cursor.cstring().text;
    const savedPath = cursor.cstring().text;
    (partial as { header: Mfu2Header }).header = {
      version,
      subVersion,
      editorVersion,
      editorBuild,
      language,
      name,
      description,
      savedPath,
    };
    stage = 'preview';

    // CPreviewImage: a size-prefixed bitmap; only the dimensions are read.
    const previewSize = cursor.u32();
    if (previewSize > cursor.remaining) {
      throw new DiagnosticError('E_RANGE_OUT_OF_BOUNDS', {
        offset: cursor.position,
        length: previewSize,
        size: cursor.base + cursor.length,
      });
    }
    let preview: Mfu2Project['preview'] = null;
    if (previewSize >= 40) {
      const header = cursor.bytes.subarray(cursor.position - cursor.base, cursor.position - cursor.base + 40);
      const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
      preview = { width: view.getInt32(4, true), height: view.getInt32(8, true) };
    }
    cursor.skip(previewSize);
    (partial as { preview: Mfu2Project['preview'] }).preview = preview;
    stage = 'banks';

    const fonts = readFontBank(cursor);
    const sounds = readAudioBank(cursor, 'APMS', false);
    const music = readAudioBank(cursor, 'ASUM', true);

    const iconsHeader = cursor.ascii(4);
    if (iconsHeader !== 'AGMI') {
      throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: `icon bank header ${iconsHeader}` });
    }
    cursor.i32();
    readPalette(cursor);
    const iconCount = cursor.u32();
    if (iconCount > limitValue('maxCollectionCount')) {
      throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: iconCount });
    }
    for (let index = 0; index < iconCount; index += 1) readImage(cursor);

    const imageBank = readImageBank(cursor);
    (partial as { banks: Mfu2Project['banks'] }).banks = {
      fonts,
      sounds,
      music,
      icons: iconCount,
      images: imageBank.images,
      palette: imageBank.palette,
    };
    stage = 'project';

    cursor.cstring(); // duplicate name
    const author = cursor.cstring().text;
    cursor.cstring(); // duplicate description
    const copyright = cursor.cstring().text;
    const company = cursor.cstring().text;
    const projectVersion = cursor.cstring().text;

    const width = cursor.i32();
    const height = cursor.i32();
    const borderColor: [number, number, number, number] = [cursor.u8(), cursor.u8(), cursor.u8(), cursor.u8()];
    const displayFlags = cursor.u32();
    const graphicFlags = cursor.u32();
    cursor.cstring(); // help file path
    cursor.cstring(); // vitalize preview path
    const initialScore = cursor.i32();
    const initialLives = cursor.i32();
    const frameRate = cursor.i32();
    const buildType = cursor.u32();
    cursor.cstring(); // target file path
    cursor.cstring(); // effects folder
    cursor.cstring(); // command line
    cursor.cstring(); // about
    if (width <= 0 || height <= 0) {
      throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: 'project size' });
    }
    const app = {
      width,
      height,
      borderColor,
      displayFlags,
      graphicFlags,
      initialScore,
      initialLives,
      frameRate,
      buildType,
      targetPath: '',
      author,
      copyright,
      company,
      projectVersion,
    };
    (partial as { app: Mfu2Project['app'] }).app = app;
    stage = 'installer';

    // Installer data is documented only as an opaque size-prefixed block.
    const installerSize = cursor.u32();
    if (installerSize > cursor.remaining) {
      throw new DiagnosticError('E_RANGE_OUT_OF_BOUNDS', {
        offset: cursor.position,
        length: installerSize,
        size: cursor.base + cursor.length,
      });
    }
    cursor.skip(installerSize);

    const binaryCount = cursor.u32();
    if (binaryCount > limitValue('maxCollectionCount')) {
      throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: binaryCount });
    }
    for (let index = 0; index < binaryCount; index += 1) cursor.cstring();

    const playerCount = cursor.i32();
    if (playerCount < 0 || playerCount > 64) {
      throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: 'player count' });
    }
    const playerControls: PlayerControlRecord[] = [];
    for (let index = 0; index < playerCount; index += 1) {
      const controlType = cursor.u32();
      const keyCount = cursor.i32();
      if (keyCount < 0 || keyCount > 256) {
        throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: 'player key count' });
      }
      const keys: number[] = [];
      for (let keyIndex = 0; keyIndex < keyCount; keyIndex += 1) keys.push(cursor.u32());
      playerControls.push({ controlType, keys });
    }
    (partial as { playerControls: readonly PlayerControlRecord[] }).playerControls = playerControls;

    const menuBarSize = cursor.u32();
    if (menuBarSize > cursor.remaining) {
      throw new DiagnosticError('E_RANGE_OUT_OF_BOUNDS', {
        offset: cursor.position,
        length: menuBarSize,
        size: cursor.base + cursor.length,
      });
    }
    const menuBarStart = cursor.position;
    let menuBarContent =
      menuBarSize === 0 ? null : readMenuBarContent(cursor, menuBarSize, !legacy);
    if (menuBarSize > 0 && menuBarContent === null) {
      // The container flag normally selects Unicode vs ANSI. Try the other
      // encoding once before giving up, because menu bars predate the flag in
      // some files and no legacy sample with a menu was available to confirm.
      cursor.seek(menuBarStart);
      menuBarContent = readMenuBarContent(cursor, menuBarSize, legacy);
    }
    if (menuBarSize > 0 && menuBarContent === null) {
      cursor.seek(menuBarStart + menuBarSize);
      issues.push(
        issue('W_UNSUPPORTED_ELEMENT', { count: 1, element: 'menu-bar' }, { sourceId: 'mfa:menu' }),
      );
    }

    const windowMenuIndex = cursor.u32(); // MDI window menu index
    const menuImageCount = cursor.u32();
    if (menuImageCount > limitValue('maxCollectionCount')) {
      throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: menuImageCount });
    }
    const menuImages: { readonly id: number; readonly handle: number }[] = [];
    for (let index = 0; index < menuImageCount; index += 1) {
      menuImages.push({ id: cursor.u32(), handle: cursor.u32() });
    }
    if (menuBarContent !== null) {
      (partial as { menu: MenuBarRecord }).menu = {
        ...menuBarContent,
        windowMenuIndex,
        images: menuImages,
      };
    }
    stage = 'globals';

    // Both lists are plain CListVariables: a count, then that many CValues.
    const values = readValueList(cursor);
    const strings = readValueList(cursor);
    (partial as { globals: Mfu2Project['globals'] }).globals = { values, strings };

    const globalEventsSize = cursor.u32();
    if (globalEventsSize > cursor.remaining) {
      throw new DiagnosticError('E_RANGE_OUT_OF_BOUNDS', {
        offset: cursor.position,
        length: globalEventsSize,
        size: cursor.base + cursor.length,
      });
    }
    const globalEventsStart = cursor.position;
    // The section is size-prefixed and self-describing. An empty program has a
    // zero size and no tags at all.
    const globalEventBlock =
      globalEventsSize === 0
        ? { events: [], eventObjects: [], tags: [], header: null, eventsRead: true, truncated: false }
        : readGlobalEventBlock(
            bytes,
            globalEventsStart - cursor.base,
            globalEventsSize,
            { unicode: !legacy },
          );
    (partial as { globalEvents: GlobalEventRecord }).globalEvents = {
      ...globalEventBlock,
      range: { offset: globalEventsStart, length: globalEventsSize },
    };
    cursor.skip(globalEventsSize);

    cursor.u32(); // graphic mode
    const iconHandleCount = cursor.u32();
    if (iconHandleCount > limitValue('maxCollectionCount')) {
      throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: iconHandleCount });
    }
    cursor.skip(iconHandleCount * 4);
    stage = 'qualifiers';

    const qualifierCount = cursor.u32();
    if (qualifierCount > limitValue('maxCollectionCount')) {
      throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: qualifierCount });
    }
    const qualifiers: string[] = [];
    const qualifierHandles: number[] = [];
    for (let index = 0; index < qualifierCount; index += 1) {
      qualifiers.push(cursor.cstring().text);
      qualifierHandles.push(cursor.u32());
    }
    (partial as { qualifiers: readonly string[] }).qualifiers = qualifiers;
    (partial as { qualifierHandles: readonly number[] }).qualifierHandles = qualifierHandles;
    stage = 'extensions';

    const extensionCount = cursor.u32();
    if (extensionCount > limitValue('maxCollectionCount')) {
      throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: extensionCount });
    }
    const extensions: { handle: number; name: string; fileName: string; subType: string }[] = [];
    for (let index = 0; index < extensionCount; index += 1) {
      const extensionHandle = cursor.u32();
      const fileName = cursor.cstring().text;
      const extensionName = cursor.cstring().text;
      cursor.u32(); // magic number
      const subType = cursor.cstring().text;
      // The reference documents this as a 4-byte Boolean, and every MFU2
      // sample examined so far (builds 281, 283, 284, 288, 293, 294) stores it
      // as a UInt32. Reading one byte misaligns every following record. Legacy
      // MMF2 files have no such field.
      if (!legacy) cursor.u32(); // unicode flag
      extensions.push({ handle: extensionHandle, name: extensionName, fileName, subType });
    }
    (partial as { extensions: Mfu2Project['extensions'] }).extensions = extensions;
    stage = 'frames';

    const framesSectionStart = cursor.position;
    (partial as { framesSectionOffset: number }).framesSectionOffset = framesSectionStart;
    const frameCount = cursor.u32();
    if (frameCount > limitValue('maxCollectionCount')) {
      throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxCollectionCount', value: frameCount });
    }
    const offsets: number[] = [];
    for (let index = 0; index < frameCount; index += 1) offsets.push(cursor.u32());
    const endOfFramesOffset = cursor.u32();
    const afterOffsets = cursor.position;
    const { base, verified } = resolveFrameBase(framesSectionStart, afterOffsets, offsets);
    if (!verified) {
      issues.push(
        issue('W_APPROXIMATE', { effect: 'frame-offset-table' }, { sourceId: 'mfa:frames' }),
      );
    }

    const frames: FrameRecord[] = [];
    for (let index = 0; index < frameCount; index += 1) {
      const offset = base + (offsets[index] ?? 0);
      const nextOffset = index + 1 < frameCount ? base + (offsets[index + 1] ?? 0) : null;
      if (offset < afterOffsets || offset > cursor.base + cursor.length) {
        throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: 'frame offset' });
      }
      const start = offset;
      cursor.seek(offset);
      const parsedFrame = readFrame(cursor, !legacy);
      const frameEnd = nextOffset ?? Math.min(cursor.base + cursor.length, base + endOfFramesOffset);
      const block = readEventBlock(
        bytes,
        parsedFrame.eventsOffset - cursor.base,
        Math.max(0, frameEnd - parsedFrame.eventsOffset),
        { unicode: !legacy },
      );
      const frame = {
        ...parsedFrame,
        events: block.events,
        eventsRead: !block.truncated,
        eventObjects: block.eventObjects,
      };
      cursor.seek(frame.eventsOffset);
      // Offsets are absolute in some builds and section-relative in others; the
      // file length is the only unambiguous end.
      const sectionEnd = Math.min(cursor.base + cursor.length, base + endOfFramesOffset);
      const limit = nextOffset ?? sectionEnd;
      if (cursor.position > limit) {
        throw new DiagnosticError('E_PROFILE_UNKNOWN', { reason: 'frame overlap' });
      }
      // The offset table says where the frame ends, including its event area.
      cursor.seek(limit);
      frames.push({
        ...frame,
        offset: start,
        parsedBytes: cursor.position - start,
        eventsRange: { offset: frame.eventsOffset, length: Math.max(0, limit - frame.eventsOffset) },
      });
    }
    (partial as { frames: readonly FrameRecord[] }).frames = frames;
    stage = 'complete';

    const eventsOffset = frames[0]?.eventsOffset ?? cursor.position;
    const eventFrameCount = frames.filter((frame) => frame.eventsRange.length > 0).length;
    if (eventFrameCount > 0) {
      issues.push(issue('W_EVENTS_NOT_EXECUTED', { count: eventFrameCount }, { sourceId: 'mfa:events' }));
    }

    project = {
      header: partial.header as Mfu2Header,
      preview: partial.preview ?? null,
      banks: partial.banks as Mfu2Project['banks'],
      app: partial.app as Mfu2Project['app'],
      globals: partial.globals as Mfu2Project['globals'],
      menu: partial.menu ?? null,
      globalEvents: partial.globalEvents as Mfu2Project['globalEvents'],
      extensions: partial.extensions ?? [],
      qualifiers: partial.qualifiers ?? [],
      qualifierHandles: partial.qualifierHandles ?? [],
      playerControls: partial.playerControls ?? [],
      frames,
      stage,
      framesSectionOffset: partial.framesSectionOffset ?? 0,
      issues,
      unparsed:
        eventsOffset < bytes.length
          ? { offset: eventsOffset, length: bytes.length - eventsOffset, reason: 'events and frame chunks (not parsed)' }
          : null,
    };
    return { project, issues };
  } catch (error) {
    if (!(error instanceof DiagnosticError)) throw error;
    fail(error.code);
    issues.push(issue(error.code, { ...error.params }));
    if (partial.header === undefined) return { project: null, issues };

    // Return what was verified so far; the caller decides what can be done with it.
    project = {
      header: partial.header,
      preview: partial.preview ?? null,
      banks: partial.banks ?? {
        fonts: [],
        sounds: [],
        music: [],
        icons: 0,
        images: [],
        palette: [],
      },
      app: partial.app ?? {
        width: 0,
        height: 0,
        borderColor: [0, 0, 0, 255],
        displayFlags: 0,
        graphicFlags: 0,
        initialScore: 0,
        initialLives: 0,
        frameRate: 0,
        buildType: 0,
        targetPath: '',
        author: '',
        copyright: '',
        company: '',
        projectVersion: '',
      },
      globals: partial.globals ?? { values: [], strings: [] },
      menu: partial.menu ?? null,
      globalEvents:
        partial.globalEvents ?? {
          events: [],
          eventObjects: [],
          tags: [],
          header: null,
          eventsRead: true,
          truncated: false,
          range: { offset: 0, length: 0 },
        },
      extensions: partial.extensions ?? [],
      qualifiers: partial.qualifiers ?? [],
      qualifierHandles: partial.qualifierHandles ?? [],
      playerControls: partial.playerControls ?? [],
      frames: partial.frames ?? [],
      stage,
      framesSectionOffset: partial.framesSectionOffset ?? 0,
      issues,
      unparsed,
    };
    return { project, issues };
  }
}
