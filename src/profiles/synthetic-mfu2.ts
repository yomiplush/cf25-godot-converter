/**
 * Builds a synthetic MFU2 container from the structures documented at
 * <https://mfa.ilikefemboys.com/>.
 *
 * This exists so the reader, the pipeline and the Godot harness can be tested
 * without a real Fusion file. It is **not** evidence that the reader matches a
 * real project: a file built from our own interpretation of the document can
 * only prove self-consistency. Treat any pass as "the implementation agrees with
 * the document as we read it", never as "real MFAs convert".
 */

export interface SyntheticTransition {
  readonly dllName?: string;
  readonly moduleName?: string;
  readonly dllHandle?: number;
  readonly moduleId?: string;
  readonly duration?: number;
  readonly flags?: number;
  readonly color?: readonly [number, number, number, number];
  readonly data?: Uint8Array;
}

export interface SyntheticMenuItem {
  readonly flags: number;
  readonly id?: number;
  readonly name: string;
  readonly children?: readonly SyntheticMenuItem[];
}

export interface SyntheticMenu {
  readonly items: readonly SyntheticMenuItem[];
  readonly accelerators?: readonly {
    readonly shift: number;
    readonly key: number;
    readonly command: number;
  }[];
  readonly windowMenuIndex?: number;
  readonly images?: readonly { readonly id: number; readonly handle: number }[];
}

export interface SyntheticFrame {
  /** Frame handle; defaults to 1 for compatibility with one-frame fixtures. */
  readonly handle?: number;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly background: readonly [number, number, number, number];
  /** Frame palette, used by indexed (format 3) images. */
  readonly palette?: readonly (readonly [number, number, number])[];
  readonly layers: readonly { readonly name: string; readonly flags: number; readonly scroll: readonly [number, number] }[];
  readonly objects?: readonly SyntheticObject[];
  readonly instances?: readonly SyntheticInstance[];
  readonly flags?: number;
  readonly fadeIn?: SyntheticTransition;
  readonly fadeOut?: SyntheticTransition;
  /** Raw bytes of the frame's event area (version word plus tagged blocks). */
  readonly eventsBytes?: Uint8Array;
}

export interface SyntheticAnimation {
  readonly name: string;
  readonly directions: readonly SyntheticAnimationDirection[];
}

export interface SyntheticAnimationDirection {
  readonly images: readonly number[];
  /** Direction slot recorded in the file; defaults to the array position. */
  readonly direction?: number;
  readonly minSpeed?: number;
  readonly maxSpeed?: number;
  readonly repeat?: number;
  readonly repeatFrom?: number;
}

export interface SyntheticBehaviour {
  readonly name: string;
  /** Raw behavior payload, e.g. a KLBE/DAEH/STVE event block. */
  readonly data: Uint8Array;
}

export interface SyntheticImage {
  readonly handle?: number;
  readonly width?: number;
  readonly height?: number;
  /** EImageFormat; defaults to 8 (RGBA8888). */
  readonly format?: number;
  /** CImage flags; defaults to 0. */
  readonly flags?: number;
  /** Raw pixel payload. Defaults to the generated RGBA checker (format 8). */
  readonly data?: Uint8Array;
  readonly transparentColor?: readonly [number, number, number, number];
}

export interface SyntheticFont {
  readonly handle?: number;
  readonly faceName: string;
  /** LOGFONT.lfHeight; defaults to -27. */
  readonly height?: number;
  readonly width?: number;
  readonly weight?: number;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly strikeOut?: boolean;
  readonly charset?: number;
}

export interface SyntheticAudio {
  readonly handle?: number;
  readonly name: string;
  /** File bytes; defaults to a short generated mono WAV. */
  readonly data?: Uint8Array;
  readonly flags?: number;
}

export interface SyntheticInstance {
  readonly handle?: number;
  readonly objectHandle: number;
  readonly x: number;
  readonly y: number;
  readonly layer?: number;
  readonly flags?: number;
}

export type SyntheticObject =
  | {
      readonly kind: 'active';
      readonly handle?: number;
      readonly name?: string;
      readonly animations?: readonly SyntheticAnimation[];
      readonly qualifiers?: readonly number[];
      readonly behaviours?: readonly SyntheticBehaviour[];
      readonly alterableValues?: readonly number[];
      readonly alterableStrings?: readonly string[];
    }
  | {
      readonly kind: 'extension';
      readonly handle?: number;
      /** Object type written to the frame (32 + extension handle). Defaults to 32. */
      readonly objectType?: number;
      readonly name?: string;
      readonly animations?: readonly SyntheticAnimation[];
      readonly extensionName?: string;
      readonly fileName?: string;
      readonly qualifiers?: readonly number[];
      readonly behaviours?: readonly SyntheticBehaviour[];
      readonly alterableValues?: readonly number[];
      readonly alterableStrings?: readonly string[];
    }
  | {
      readonly kind: 'backdrop';
      readonly handle?: number;
      readonly name?: string;
      readonly obstacleType?: number;
      readonly collisionType?: number;
      readonly imageHandle?: number;
    }
  | {
      readonly kind: 'quick-backdrop';
      readonly handle?: number;
      readonly name?: string;
      readonly obstacleType?: number;
      readonly collisionType?: number;
      readonly width?: number;
      readonly height?: number;
      readonly shape?: number;
      readonly borderSize?: number;
      readonly borderColor?: number;
      readonly fillType?: number;
      readonly color1?: number;
      readonly color2?: number;
      readonly flags?: number;
      readonly imageHandle?: number;
    }
  | {
      readonly kind: 'score';
      readonly handle?: number;
      readonly name?: string;
      readonly fontHandle?: number;
      readonly color?: readonly [number, number, number];
      readonly width?: number;
      readonly height?: number;
      readonly player?: number;
    }
  | {
      readonly kind: 'formatted-text';
      readonly handle?: number;
      readonly name?: string;
      readonly text?: string;
      readonly width?: number;
      readonly height?: number;
      readonly color?: readonly [number, number, number];
      readonly flags?: number;
    }
  | {
      readonly kind: 'question-answer';
      readonly handle?: number;
      readonly name?: string;
      readonly question?: string;
      readonly answers?: readonly string[];
      /** Per-answer CParagraph flags (0x0100 = correct answer). */
      readonly answerFlags?: readonly number[];
      readonly width?: number;
      readonly height?: number;
      readonly fontHandle?: number;
      readonly answerFontHandle?: number;
      readonly color?: readonly [number, number, number];
      readonly answerColor?: readonly [number, number, number];
      readonly flags?: number;
    }
  | {
      readonly kind: 'sub-application';
      readonly handle?: number;
      readonly name?: string;
      readonly path?: string;
      readonly width?: number;
      readonly height?: number;
      readonly flags?: number;
      readonly frameHandle?: number;
    }
  | {
      readonly kind: 'string';
      readonly handle?: number;
      readonly name?: string;
      readonly text?: string;
      readonly width?: number;
      readonly height?: number;
      readonly fontHandle?: number;
      readonly color?: readonly [number, number, number];
      /** COIString flags: 0x001 center, 0x002 right, 0x004 vcenter, 0x008 bottom. */
      readonly flags?: number;
    }
  | {
      /** An object type the public reference does not define (for error tests). */
      readonly kind: 'unknown';
      readonly type: number;
      readonly handle?: number;
      readonly name?: string;
    };

export interface SyntheticExtension {
  readonly handle?: number;
  readonly fileName: string;
  readonly name: string;
  readonly subType?: string;
  readonly magic?: number;
  /** Value of the project's 4-byte Unicode flag. */
  readonly unicode?: boolean;
}

export interface SyntheticOptions {
  readonly name?: string;
  readonly unicodeStrings?: boolean;
  /** Container family. `MMF2` is the legacy Multimedia Fusion 2 header. */
  readonly format?: 'MFU2' | 'MMF2';
  /** Legacy header format build (`mfaBuild`); it gates the LCID field. */
  readonly mfaBuild?: number;
  readonly editorVersion?: number;
  readonly editorBuild?: number;
  readonly appWidth?: number;
  readonly appHeight?: number;
  readonly frameRate?: number;
  readonly initialScore?: number;
  readonly initialLives?: number;
  readonly frames?: readonly SyntheticFrame[];
  readonly imageWidth?: number;
  readonly imageHeight?: number;
  /** Image bank contents. Use handles that the animations reference. */
  readonly images?: readonly SyntheticImage[];
  /** LOGPALETTE entries for the image bank. */
  readonly imageBankPalette?: readonly (readonly [number, number, number])[];
  /** Font bank contents (`ATNF`). */
  readonly fonts?: readonly SyntheticFont[];
  /** Sound bank contents (`APMS`). */
  readonly sounds?: readonly SyntheticAudio[];
  /** Music bank contents (`ASUM`). */
  readonly music?: readonly SyntheticAudio[];
  readonly globalValues?: readonly { readonly name: string; readonly type: 0 | 1 | 2; readonly value: number | string }[];
  /** Global string list (`CListVariables`); each entry is written as type 2. */
  readonly globalStrings?: readonly { readonly name: string; readonly value: string }[];
  /** Project menu bar. When absent the menu bar section is empty. */
  readonly menu?: SyntheticMenu;
  /** Project-level global event block (KLBE/DAEH/STVE/SJBO...), from buildSyntheticGlobalEventArea. */
  readonly globalEvents?: Uint8Array;
  readonly extensions?: readonly SyntheticExtension[];
  /**
   * Real files use absolute frame offsets. Relative offsets are kept as an
   * explicit compatibility mode because the reader accepts both.
   */
  readonly frameOffsets?: 'absolute' | 'relative';
}

class Writer {
  #parts: Uint8Array[] = [];
  #length = 0;

  get length(): number {
    return this.#length;
  }

  push(bytes: Uint8Array): this {
    this.#parts.push(bytes);
    this.#length += bytes.length;
    return this;
  }

  ascii(text: string): this {
    const bytes = new Uint8Array(text.length);
    for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index) & 0x7f;
    return this.push(bytes);
  }

  u8(value: number): this {
    return this.push(new Uint8Array([value & 0xff]));
  }

  u16(value: number): this {
    const bytes = new Uint8Array(2);
    new DataView(bytes.buffer).setUint16(0, value, true);
    return this.push(bytes);
  }

  u32(value: number): this {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
    return this.push(bytes);
  }

  i32(value: number): this {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setInt32(0, value, true);
    return this.push(bytes);
  }

  i16(value: number): this {
    const bytes = new Uint8Array(2);
    new DataView(bytes.buffer).setInt16(0, value, true);
    return this.push(bytes);
  }

  f32(value: number): this {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setFloat32(0, value, true);
    return this.push(bytes);
  }

  f64(value: number): this {
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setFloat64(0, value, true);
    return this.push(bytes);
  }

  /** Clickteam CString: high bit flags UTF-16LE, low 31 bits are the length. */
  cstring(text: string, unicode: boolean): this {
    if (unicode) {
      const characters = text.length;
      const bytes = new Uint8Array(characters * 2);
      const view = new DataView(bytes.buffer);
      for (let index = 0; index < characters; index += 1) {
        view.setUint16(index * 2, text.charCodeAt(index), true);
      }
      return this.u32(0x80000000 | characters).push(bytes);
    }
    const bytes = new Uint8Array(text.length);
    for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index) & 0x7f;
    return this.u32(text.length).push(bytes);
  }

  toBytes(): Uint8Array {
    const out = new Uint8Array(this.#length);
    let offset = 0;
    for (const part of this.#parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }
}

/** Frame palettes have no version word: a UInt32 count then the entries. */
function writeFramePalette(
  writer: Writer,
  palette: readonly (readonly [number, number, number])[],
): void {
  writer.u32(palette.length);
  for (const [red, green, blue] of palette) writer.u8(red).u8(green).u8(blue).u8(0);
}

function writePalette(
  writer: Writer,
  palette: readonly (readonly [number, number, number])[],
): void {
  writer.u16(0x0300); // LOGPALETTE.palVersion
  writer.u16(palette.length);
  for (const [red, green, blue] of palette) writer.u8(red).u8(green).u8(blue).u8(0);
}

function writeImage(
  writer: Writer,
  image: SyntheticImage,
  handle: number,
  width: number,
  height: number,
): void {
  const format = image.format ?? 8;
  const imageFlags = image.flags ?? 0;
  let data = image.data;
  if (data === undefined) {
    if (format !== 8) {
      throw new Error(`synthetic image ${String(handle)} needs data for format ${String(format)}`);
    }
    data = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4;
        const checker = (Math.floor(x / 4) + Math.floor(y / 4)) % 2 === 0;
        data[offset] = checker ? 0x2f : 0x8f;
        data[offset + 1] = checker ? 0x6f : 0xd6;
        data[offset + 2] = checker ? 0x4f : 0xa8;
        data[offset + 3] = 255;
      }
    }
  }
  const transparent = image.transparentColor ?? [0, 0, 0, 0];
  writer.u32(handle);
  writer.u32(0); // checksum
  writer.u32(1); // references
  writer.u32(data.length);
  writer.i16(width);
  writer.i16(height);
  writer.u8(format);
  writer.u8(imageFlags);
  writer.u16(0); // padding
  writer.i16(4); // hotspot x
  writer.i16(6); // hotspot y
  writer.i16(10); // action point x
  writer.i16(2); // action point y
  writer
    .u8(transparent[0] ?? 0)
    .u8(transparent[1] ?? 0)
    .u8(transparent[2] ?? 0)
    .u8(transparent[3] ?? 0);
  writer.push(data);
}

function writeImageBank(
  writer: Writer,
  images: readonly SyntheticImage[],
  defaultWidth: number,
  defaultHeight: number,
  palette: readonly (readonly [number, number, number])[],
): void {
  writer.ascii('AGMI');
  writer.i32(0);
  writePalette(writer, palette);
  writer.u32(images.length);
  for (const [index, image] of images.entries()) {
    writeImage(
      writer,
      image,
      image.handle ?? index + 1,
      image.width ?? defaultWidth,
      image.height ?? defaultHeight,
    );
  }
}

/** A small valid PCM WAV so Godot's importer has a real AudioStream to load. */
export function syntheticTestWav(options: { readonly sampleRate?: number; readonly samples?: number } = {}): Uint8Array {
  const sampleRate = options.sampleRate ?? 22050;
  const samples = options.samples ?? 1102;
  const data = new Uint8Array(samples);
  for (let index = 0; index < samples; index += 1) {
    data[index] = 128 + Math.round(Math.sin((index / 16) * Math.PI * 2) * 40);
  }
  const writer = new Writer();
  writer.ascii('RIFF');
  writer.u32(36 + data.length);
  writer.ascii('WAVE');
  writer.ascii('fmt ');
  writer.u32(16);
  writer.u16(1); // PCM
  writer.u16(1); // mono
  writer.u32(sampleRate);
  writer.u32(sampleRate);
  writer.u16(1);
  writer.u16(8);
  writer.ascii('data');
  writer.u32(data.length);
  writer.push(data);
  return writer.toBytes();
}

const SYNTHETIC_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQAAAAAAAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAEAAQDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAVAQEBAAAAAAAAAAAAAAAAAAAHCP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ADwKLIf/2Q==';

/**
 * A valid 4x4 JPEG (generated for this harness). The converter passes JPEG
 * records through unchanged, so the fixture checks the Godot import and not a
 * pixel-exact decode.
 */
export function syntheticTestJpeg(): Uint8Array {
  const decoded = atob(SYNTHETIC_JPEG_BASE64);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) {
    bytes[index] = decoded.charCodeAt(index);
  }
  return bytes;
}

export interface SyntheticAudioEventAction {
  readonly objectType: number;
  readonly id: number;
  readonly sampleHandle: number;
  readonly sampleName?: string;
  readonly sampleFlags?: number;
  /** Defaults to 7 for PLAYMUSIC/PLAYLOOPMUSIC and 6 otherwise. */
  readonly parameterCode?: number;
}

/**
 * Builds a frame event area with one condition-less event per action. Only
 * PARAM_SAMPLE/PARAM_MUSIC actions are supported: this exists to exercise
 * PLAYSAMPLE/PLAYMUSIC in the synthetic fixture, not as a general event writer.
 */
export function buildSyntheticAudioEventArea(
  actions: readonly SyntheticAudioEventAction[],
  unicode = true,
): Uint8Array {
  const eventsWriter = new Writer();
  for (const action of actions) {
    const name = action.sampleName ?? '';
    const parameterCode =
      action.parameterCode ?? (action.objectType === -2 && (action.id === 2 || action.id === 5) ? 7 : 6);
    const nameLength = name.length;
    const nameBytes = nameLength * (unicode ? 2 : 1);
    const parameterSize = 12 + nameBytes;
    const actionSize = 14 + parameterSize;
    const eventSize = 14 + actionSize;
    eventsWriter.i16(-eventSize);
    eventsWriter.u8(0); // conditions
    eventsWriter.u8(1); // actions
    eventsWriter.u16(0); // flags
    eventsWriter.u32(0).u32(0); // editor-only words
    eventsWriter.u16(actionSize);
    eventsWriter.i16(action.objectType);
    eventsWriter.i16(action.id);
    eventsWriter.u16(0); // object info
    eventsWriter.i16(0); // object info list
    eventsWriter.u16(0); // flags
    eventsWriter.u8(1); // parameter count
    eventsWriter.u8(0); // definition type
    eventsWriter.u16(parameterSize);
    eventsWriter.u16(parameterCode);
    eventsWriter.i16(action.sampleHandle);
    eventsWriter.u16(action.sampleFlags ?? 0);
    eventsWriter.u32(nameLength);
    for (let index = 0; index < nameLength; index += 1) {
      if (unicode) eventsWriter.u16(name.charCodeAt(index));
      else eventsWriter.u8(name.charCodeAt(index) & 0x7f);
    }
  }
  const events = eventsWriter.toBytes();
  const area = new Writer();
  area.u16(1); // event area version
  area.u16(0); // frame type
  area.ascii('Evts');
  area.u32(events.length);
  area.push(events);
  return area.toBytes();
}

export interface SyntheticEventParameterSpec {
  readonly code: number;
  /** Comparison for expression-bearing parameter codes. */
  readonly comparison?: number;
  /** One LONG literal expression token; omit for non-expression parameters. */
  readonly literal?: number;
  /**
   * Full CExpression token stream. Use this when a test needs object
   * expressions, string literals, globals or extension-function arguments.
   */
  readonly expressionTokens?: readonly SyntheticExpressionTokenSpec[];
  readonly short?: number;
  readonly int?: number;
  /** PARAM_COLOUR (code 24). */
  readonly color?: readonly [number, number, number];
  readonly object?: {
    readonly objectInfo: number;
    readonly objectInfoList: number;
    readonly objectType: number;
  };
}

export interface SyntheticExpressionTokenSpec {
  readonly objectType: number;
  readonly id: number;
  /** -1:0 LONG, -1:3 string, -1:23 double, -1:24/50 global index. */
  readonly value?: number | string;
  /** 16-bit extra operand for object/global expressions. */
  readonly index?: number;
  readonly objectInfo?: number;
  readonly objectInfoList?: number;
}

export interface SyntheticEventItemSpec {
  readonly objectType: number;
  readonly id: number;
  readonly flags?: number;
  readonly objectInfo?: number;
  readonly objectInfoList?: number;
  readonly definitionType?: number;
  readonly identifier?: number;
  readonly parameters?: readonly SyntheticEventParameterSpec[];
}

export interface SyntheticEventSpec {
  readonly conditions: readonly SyntheticEventItemSpec[];
  readonly actions: readonly SyntheticEventItemSpec[];
  readonly flags?: number;
  readonly level?: number;
}

export interface SyntheticEventObjectSpec {
  readonly handle: number;
  readonly objectType: number;
  readonly itemType: number;
  readonly name: string;
  readonly typeName: string;
  /** Event-object flags; 0x0001 marks a behavior's owning object. */
  readonly flags?: number;
  readonly frameHandle?: number;
  readonly instanceHandle?: number;
  readonly systemQualifier?: number;
}

const EXPRESSION_PARAMETER_CODES: ReadonlySet<number> = new Set([
  15, 22, 23, 27, 28, 45, 46, 52, 53, 54, 59, 62,
]);

function writeSyntheticExpressionToken(writer: Writer, token: SyntheticExpressionTokenSpec): void {
  if (token.objectType === -1 && token.id === 0) {
    writer.i16(-1).i16(0).u16(10).i32(Number(token.value ?? 0));
    return;
  }
  if (token.objectType === -1 && token.id === 3) {
    const text = String(token.value ?? '');
    writer.i16(-1).i16(3).u16(6 + (text.length + 1) * 2);
    for (let index = 0; index < text.length; index += 1) writer.u16(text.charCodeAt(index));
    writer.u16(0);
    return;
  }
  if (token.objectType === -1 && token.id === 23) {
    writer.i16(-1).i16(23).u16(14).f64(Number(token.value ?? 0));
    return;
  }
  if (token.objectType === -1 && (token.id === 24 || token.id === 50)) {
    writer.i16(-1).i16(token.id).u16(12).u32(0).u16(token.index ?? 0);
    return;
  }
  if (token.objectType > 0 || token.objectType === -7) {
    const hasIndex =
      (token.objectType >= 2 || token.objectType === -7) &&
      (token.id === 13 || token.id === 16 || token.id === 19) &&
      token.index !== undefined;
    writer
      .i16(token.objectType)
      .i16(token.id)
      .u16(hasIndex ? 12 : 10)
      .u16(token.objectInfo ?? 0)
      .u16(token.objectInfoList ?? 0);
    if (hasIndex) writer.u16(token.index ?? 0);
    return;
  }
  writer.i16(token.objectType).i16(token.id).u16(6);
}

function writeSyntheticExpressionParameter(
  writer: Writer,
  parameter: SyntheticEventParameterSpec,
): void {
  const tokens = new Writer();
  for (const token of parameter.expressionTokens ?? []) {
    writeSyntheticExpressionToken(tokens, token);
  }
  tokens.i16(0).i16(0);
  const expressionBytes = tokens.toBytes();
  writer
    .u16(6 + expressionBytes.length)
    .u16(parameter.code)
    .i16(parameter.comparison ?? 0)
    .push(expressionBytes);
}

function writeSyntheticParameter(
  writer: Writer,
  parameter: SyntheticEventParameterSpec,
): void {
  if (EXPRESSION_PARAMETER_CODES.has(parameter.code) && parameter.expressionTokens !== undefined) {
    writeSyntheticExpressionParameter(writer, parameter);
    return;
  }
  if (EXPRESSION_PARAMETER_CODES.has(parameter.code) && parameter.literal !== undefined) {
    const size = 4 + 2 + 10 + 4;
    writer.u16(size).u16(parameter.code);
    writer.i16(parameter.comparison ?? 0);
    writer.i16(-1).i16(0).u16(10).i32(parameter.literal);
    writer.i16(0).i16(0);
    return;
  }
  if (parameter.code === 24 && parameter.color !== undefined) {
    writer.u16(8).u16(parameter.code);
    writer.u8(parameter.color[0]).u8(parameter.color[1]).u8(parameter.color[2]).u8(0);
    return;
  }
  if (parameter.code === 1 && parameter.object !== undefined) {
    writer.u16(10).u16(parameter.code);
    writer.i16(parameter.object.objectInfoList);
    writer.u16(parameter.object.objectInfo);
    writer.i16(parameter.object.objectType);
    return;
  }
  if (parameter.short !== undefined) {
    writer.u16(6).u16(parameter.code).i16(parameter.short);
    return;
  }
  if (parameter.int !== undefined) {
    writer.u16(8).u16(parameter.code).i32(parameter.int);
    return;
  }
  writer.u16(4).u16(parameter.code);
}

function writeSyntheticEventItem(
  writer: Writer,
  item: SyntheticEventItemSpec,
  condition: boolean,
): void {
  const parameters = item.parameters ?? [];
  const header = condition ? 16 : 14;
  const parameterWriter = new Writer();
  for (const parameter of parameters) writeSyntheticParameter(parameterWriter, parameter);
  const parameterBytes = parameterWriter.toBytes();
  writer.u16(header + parameterBytes.length);
  writer.i16(item.objectType);
  writer.i16(item.id);
  writer.u16(item.objectInfo ?? 0);
  writer.i16(item.objectInfoList ?? 0);
  writer.u16(item.flags ?? 0);
  writer.u8(parameters.length);
  writer.u8(item.definitionType ?? 0);
  if (condition) writer.u16(item.identifier ?? 0);
  writer.push(parameterBytes);
}

/**
 * Builds a frame event area with conditions, actions and an EvOb table.
 * Only the parameter encodings used by the tests are emitted; unsupported
 * parameter shapes simply produce an empty parameter record.
 */
export function buildSyntheticEventArea(options: {
  readonly events: readonly SyntheticEventSpec[];
  readonly eventObjects: readonly SyntheticEventObjectSpec[];
  readonly unicode?: boolean;
  /** Internal: emit the global-program tag spelling and header. */
  readonly global?: boolean;
}): Uint8Array {
  const unicode = options.unicode ?? true;
  const global = options.global === true;
  const eventsWriter = new Writer();
  for (const event of options.events) {
    const body = new Writer();
    for (const condition of event.conditions) writeSyntheticEventItem(body, condition, true);
    for (const action of event.actions) writeSyntheticEventItem(body, action, false);
    const bodyBytes = body.toBytes();
    const size = 14 + bodyBytes.length;
    eventsWriter.i16(-size);
    eventsWriter.u8(event.conditions.length);
    eventsWriter.u8(event.actions.length);
    eventsWriter.u16(event.flags ?? 0);
    eventsWriter.u16(0);
    eventsWriter.u16(event.level ?? 0);
    eventsWriter.u32(0);
    eventsWriter.push(bodyBytes);
  }
  const events = eventsWriter.toBytes();
  const area = new Writer();
  if (global) {
    area.ascii('KLBE');
    area.ascii('DAEH');
    area.u16(1); // events header version
    area.u16(0); // events header frame type
    area.u32(0); // events header flags
  } else {
    area.u16(1); // event area version
    area.u16(0); // frame type
  }
  area.ascii(global ? 'STVE' : 'Evts');
  area.u32(events.length);
  area.push(events);
  const objectsWriter = new Writer();
  objectsWriter.u32(options.eventObjects.length);
  for (const object of options.eventObjects) {
    objectsWriter.u32(object.handle);
    objectsWriter.u16(object.objectType);
    objectsWriter.u16(object.itemType);
    objectsWriter.cstring(object.name, unicode);
    objectsWriter.cstring(object.typeName, unicode);
    objectsWriter.u16(object.flags ?? 0);
    if (object.objectType === 1) {
      objectsWriter.u32(object.frameHandle ?? 0);
      objectsWriter.u32(object.instanceHandle ?? 0xffffffff);
    } else if (object.objectType === 2) {
      // Shortcut entries carry an icon code. OIC0 means "no icon buffer"; the
      // reader consumes the code so the synthetic block stays aligned for !DNE.
      objectsWriter.ascii('OIC0');
    } else if (object.objectType === 3) {
      objectsWriter.u16(object.systemQualifier ?? 0);
    }
  }
  area.ascii(global ? 'SJBO' : 'EvOb');
  area.push(objectsWriter.toBytes());
  area.ascii('!DNE');
  return area.toBytes();
}

/** Builds a project-level global event block for the synthetic container. */
export function buildSyntheticGlobalEventArea(options: {
  readonly events: readonly SyntheticEventSpec[];
  readonly eventObjects: readonly SyntheticEventObjectSpec[];
  readonly unicode?: boolean;
}): Uint8Array {
  return buildSyntheticEventArea({ ...options, global: true });
}

function writeUtf16Fixed(writer: Writer, text: string, units: number): void {
  for (let index = 0; index < units; index += 1) {
    writer.u16(index < text.length ? text.charCodeAt(index) : 0);
  }
}

function writeFontBank(writer: Writer, fonts: readonly SyntheticFont[]): void {
  writer.ascii('ATNF');
  writer.u32(fonts.length);
  for (const [index, font] of fonts.entries()) {
    const height = font.height ?? -27;
    writer.u32(font.handle ?? index + 1);
    writer.u32(0); // checksum
    writer.u32(1); // references
    writer.u32(0); // unused size
    writer.i32(height);
    writer.i32(font.width ?? 0);
    writer.i32(0); // escapement
    writer.i32(0); // orientation
    writer.i32(font.weight ?? 400);
    writer.u8(font.italic === true ? 1 : 0);
    writer.u8(font.underline === true ? 1 : 0);
    writer.u8(font.strikeOut === true ? 1 : 0);
    writer.u8(font.charset ?? 0);
    writer.u8(0); // out precision
    writer.u8(0); // clip precision
    writer.u8(0); // quality
    writer.u8(0); // pitch and family
    writeUtf16Fixed(writer, font.faceName, 32);
  }
}

function writeAudioBank(writer: Writer, header: string, records: readonly SyntheticAudio[]): void {
  writer.ascii(header);
  writer.u32(records.length);
  for (const [index, record] of records.entries()) {
    const data = record.data ?? syntheticTestWav();
    const name = record.name;
    const flags = record.flags ?? 0x0001;
    writer.u32(record.handle ?? index);
    writer.u32(0); // checksum
    writer.u32(1); // references
    // With "Play from disk" (0x20) the name sits outside the data-size count.
    writer.u32((flags & 0x20) !== 0 ? data.length : name.length * 2 + data.length);
    writer.u32(flags);
    writer.u32(0); // frequency
    writer.i32(name.length);
    for (let charIndex = 0; charIndex < name.length; charIndex += 1) {
      writer.u16(name.charCodeAt(charIndex));
    }
    writer.push(data);
  }
}

/** COICommon: flags, background, qualifiers, alterable lists, movements/behaviours, fades. */
function writeObjectCommon(
  writer: Writer,
  qualifiers: readonly number[] = [],
  behaviours: readonly SyntheticBehaviour[] = [],
  unicode = true,
  alterableValues: readonly number[] = [],
  alterableStrings: readonly string[] = [],
): void {
  writer.u32(0).u32(0).u32(0); // object flags, new object flags, background colour
  for (let index = 0; index < 8; index += 1) writer.u16(qualifiers[index] ?? 0xffff); // qualifier slots
  writer.u16(0xffff); // ninth slot (always empty)
  writer.u32(alterableValues.length);
  for (const [valueIndex, value] of alterableValues.entries()) {
    writer.cstring(`Value ${valueIndex + 1}`, unicode);
    writer.u32(0); // type 0: int
    writer.i32(value);
  }
  writer.u32(alterableStrings.length);
  for (const [stringIndex, value] of alterableStrings.entries()) {
    writer.cstring(`String ${stringIndex + 1}`, unicode);
    writer.u32(2); // type 2: string
    writer.cstring(value, unicode);
  }
  writer.u32(0); // movements
  writer.u32(behaviours.length);
  for (const behaviour of behaviours) {
    writer.cstring(behaviour.name, unicode);
    writer.u32(behaviour.data.length);
    writer.push(behaviour.data);
  }
  writer.u8(0); // has fade in
  writer.u8(0); // has fade out
}

function writeObjectHeader(writer: Writer, type: number, handle: number, name: string, unicode: boolean): void {
  writer.i32(type);
  writer.u32(handle);
  writer.cstring(name, unicode);
  writer.i32(0); // transparent
  writer.i32(0); // ink effect
  writer.u32(0); // ink effect parameter
  writer.i32(0); // anti-aliasing
  writer.u32(0); // flags
  writer.i32(1); // icon type (must be 1)
  writer.u32(0); // icon handle
  writer.u8(0); // end of object chunks
}

function writeAnimations(writer: Writer, animations: readonly SyntheticAnimation[], unicode: boolean): void {
  writer.u8(animations.length > 0 ? 1 : 0);
  if (animations.length === 0) return;
  writer.u32(animations.length);
  for (const animation of animations) {
    writer.cstring(animation.name, unicode);
    writer.u32(animation.directions.length);
    for (const [directionIndex, direction] of animation.directions.entries()) {
      writer.i32(direction.direction ?? directionIndex);
      writer.i32(direction.minSpeed ?? 0);
      writer.i32(direction.maxSpeed ?? 0);
      writer.i32(direction.repeat ?? 0);
      writer.i32(direction.repeatFrom ?? 0);
      writer.u32(direction.images.length);
      for (const image of direction.images) writer.i32(image);
    }
  }
}

function writeObject(writer: Writer, object: SyntheticObject, handle: number, unicode: boolean): void {
  if (object.kind === 'active') {
    writeObjectHeader(writer, 2, handle, object.name ?? 'Active', unicode);
    writeObjectCommon(
      writer,
      object.qualifiers ?? [],
      object.behaviours ?? [],
      unicode,
      object.alterableValues ?? [],
      object.alterableStrings ?? [],
    );
    writeAnimations(writer, object.animations ?? [], unicode);
  } else if (object.kind === 'extension') {
    writeObjectHeader(writer, object.objectType ?? 32, handle, object.name ?? 'Extension', unicode);
    writeObjectCommon(
      writer,
      object.qualifiers ?? [],
      object.behaviours ?? [],
      unicode,
      object.alterableValues ?? [],
      object.alterableStrings ?? [],
    );
    writeAnimations(writer, object.animations ?? [], unicode);
    writer.i32(-1); // extension type: identity block follows
    writer.cstring(object.extensionName ?? 'Test', unicode);
    writer.cstring(object.fileName ?? 'Test.mfx', unicode);
    writer.u32(0x59082516); // magic number
    writer.cstring('', unicode); // sub-type
    writer.u32(20); // outer extension payload length
    writer.u32(20); // nested size
    writer.u32(0); // maximum size
    writer.u32(0); // version
    writer.u32(0); // id
    writer.u32(0); // private
  } else if (object.kind === 'backdrop') {
    writeObjectHeader(writer, 1, handle, object.name ?? 'Backdrop', unicode);
    writer.u32(object.obstacleType ?? 0);
    writer.u32(object.collisionType ?? 0);
    writer.u32(object.imageHandle ?? 0xffffffff);
  } else if (object.kind === 'quick-backdrop') {
    writeObjectHeader(writer, 0, handle, object.name ?? 'Quick Backdrop', unicode);
    writer.u32(object.obstacleType ?? 0);
    writer.u32(object.collisionType ?? 0);
    writer.i32(object.width ?? 64);
    writer.i32(object.height ?? 64);
    writer.i32(object.shape ?? 0);
    writer.i32(object.borderSize ?? 0);
    writer.u32(object.borderColor ?? 0);
    writer.i32(object.fillType ?? 0);
    writer.u32(object.color1 ?? 0);
    writer.u32(object.color2 ?? 0);
    writer.i32(object.flags ?? 0);
    const image = object.imageHandle ?? -1;
    writer.i32(image);
  } else if (object.kind === 'score') {
    writeObjectHeader(writer, 5, handle, object.name ?? 'Score', unicode);
    writeObjectCommon(writer);
    writer.u32(object.player ?? 0); // player
    writer.u32(0); // image count
    writer.u32(1); // flags ("use text")
    const [r = 255, g = 255, b = 255] = object.color ?? [];
    writer.u32((r & 0xff) | ((g & 0xff) << 8) | ((b & 0xff) << 16) | 0xff000000);
    writer.u32(object.fontHandle ?? 0xffffffff); // font
    writer.i32(object.width ?? 96); // width
    writer.i32(object.height ?? 32); // height
  } else if (object.kind === 'question-answer') {
    writeObjectHeader(writer, 4, handle, object.name ?? 'Question & Answer', unicode);
    writeObjectCommon(writer);
    writer.u32(object.width ?? 200);
    writer.u32(object.height ?? 80);
    writer.u32(object.fontHandle ?? 0xffffffff);
    const [qr = 255, qg = 255, qb = 255] = object.color ?? [];
    writer.u32((qr & 0xff) | ((qg & 0xff) << 8) | ((qb & 0xff) << 16) | 0xff000000);
    writer.u32(object.flags ?? 0);
    writer.u32(0); // question relief
    writer.u32(0); // unknown
    writer.cstring(object.question ?? 'Question', unicode);
    writer.u32(0); // question paragraph flags
    writer.u32(object.answerFontHandle ?? object.fontHandle ?? 0xffffffff);
    const [ar = 255, ag = 255, ab = 255] = object.answerColor ?? [];
    writer.u32((ar & 0xff) | ((ag & 0xff) << 8) | ((ab & 0xff) << 16) | 0xff000000);
    writer.u32(object.flags ?? 0);
    writer.u32(0); // answer relief
    const answers = object.answers ?? ['Yes', 'No'];
    writer.u32(answers.length);
    for (const [answerIndex, answer] of answers.entries()) {
      writer.cstring(answer, unicode);
      writer.u32(object.answerFlags?.[answerIndex] ?? 0); // answer paragraph flags
    }
  } else if (object.kind === 'string') {
    writeObjectHeader(writer, 3, handle, object.name ?? 'String', unicode);
    writeObjectCommon(writer);
    writer.u32(object.width ?? 160);
    writer.u32(object.height ?? 24);
    writer.u32(object.fontHandle ?? 0xffffffff);
    const [r = 255, g = 255, b = 255] = object.color ?? [];
    writer.u32((r & 0xff) | ((g & 0xff) << 8) | ((b & 0xff) << 16) | 0xff000000);
    writer.u32(object.flags ?? 0);
    writer.u32(0); // reserved
    writer.u32(1); // paragraph count
    writer.cstring(object.text ?? '<Text>', unicode);
    writer.u32(0); // paragraph flags
  } else if (object.kind === 'formatted-text') {
    writeObjectHeader(writer, 8, handle, object.name ?? 'Formatted Text', unicode);
    writeObjectCommon(writer);
    writer.i32(object.width ?? 160); // width
    writer.i32(object.height ?? 24); // height
    writer.u32(object.flags ?? 0); // flags
    const [fr = 255, fg = 255, fb = 255] = object.color ?? [];
    writer.u32((fr & 0xff) | ((fg & 0xff) << 8) | ((fb & 0xff) << 16) | 0xff000000);
    writer.cstring(object.text ?? '{\\rtf1}', unicode);
  } else if (object.kind === 'sub-application') {
    writeObjectHeader(writer, 9, handle, object.name ?? 'Sub-Application', unicode);
    writeObjectCommon(writer);
    writer.cstring(object.path ?? '', unicode);
    writer.i32(object.width ?? 320);
    writer.i32(object.height ?? 240);
    const flags = object.flags ?? 0;
    writer.u32(flags);
    if ((flags & 0x4000) !== 0) writer.i32(object.frameHandle ?? 0); // internal frame
    writer.i32(-1); // trailing word
  } else {
    writeObjectHeader(writer, object.type, handle, object.name ?? 'Unknown', unicode);
  }
}

function writeTransition(writer: Writer, transition: SyntheticTransition, unicode: boolean): void {
  writer.cstring(transition.dllName ?? '', unicode);
  writer.cstring(transition.moduleName ?? '', unicode);
  writer.u32(transition.dllHandle ?? 0);
  const moduleId = transition.moduleId ?? '';
  writer.ascii(moduleId.padEnd(4, '\0').slice(0, 4));
  writer.i32(transition.duration ?? 0);
  writer.u32(transition.flags ?? 0);
  const [r = 0, g = 0, b = 0, a = 0] = transition.color ?? [];
  writer.u8(r).u8(g).u8(b).u8(a);
  const data = transition.data ?? new Uint8Array();
  writer.u32(data.length);
  writer.push(data);
}

function writeFrame(writer: Writer, frame: SyntheticFrame, editorBuild: number, unicode: boolean): void {
  writer.u32(frame.handle ?? 1);
  writer.cstring(frame.name, unicode);
  writer.i32(frame.width);
  writer.i32(frame.height);
  writer.u8(frame.background[0]).u8(frame.background[1]).u8(frame.background[2]).u8(frame.background[3]);
  writer.u32(frame.flags ?? 0); // flags
  writer.u32(1000); // maximum object count
  writer.cstring('', unicode); // password
  if (editorBuild < 292) {
    // Before build 292 this field is an empty Unicode CString: 0x80000000.
    writer.u32(0x80000000);
  } else {
    // Build 292 and later store a 12-byte "Ibs\0" payload in a size-prefixed
    // field. The two trailing words are object/event body sizes.
    writer.u32(12);
    writer.ascii('Ibs').u8(0);
    writer.u32(0).u32(0);
  }
  writer.i32(0).i32(0); // editor position
  writeFramePalette(writer, frame.palette ?? []);
  writer.i32(0); // icon handle
  writer.i32(0); // editor layer
  writer.u32(frame.layers.length);
  for (const layer of frame.layers) {
    writer.cstring(layer.name, unicode);
    writer.u32(layer.flags);
    writer.f32(layer.scroll[0]);
    writer.f32(layer.scroll[1]);
  }
  if (frame.fadeIn === undefined) {
    writer.u8(0);
  } else {
    writer.u8(1);
    writeTransition(writer, frame.fadeIn, unicode);
  }
  if (frame.fadeOut === undefined) {
    writer.u8(0);
  } else {
    writer.u8(1);
    writeTransition(writer, frame.fadeOut, unicode);
  }
  const objects = frame.objects ?? [];
  writer.u32(objects.length);
  for (const [index, object] of objects.entries()) {
    writeObject(writer, object, object.handle ?? index + 1, unicode);
  }
  writer.u32(0); // object folders
  const instances = frame.instances ?? [];
  writer.u32(instances.length);
  for (const [index, instance] of instances.entries()) {
    writer.i32(instance.x);
    writer.i32(instance.y);
    writer.u32(instance.layer ?? 0);
    writer.i32(instance.handle ?? index + 1);
    writer.u32(instance.flags ?? 0);
    writer.u32(0); // parent type
    writer.u32(instance.objectHandle);
    writer.u32(0); // parent handle
  }
  if (frame.eventsBytes !== undefined) writer.push(frame.eventsBytes);
}

function writeNullTerminatedUnicode(writer: Writer, text: string): void {
  for (let index = 0; index < text.length; index += 1) writer.u16(text.charCodeAt(index));
  writer.u16(0);
}

function writeNullTerminatedText(writer: Writer, text: string, unicode: boolean): void {
  if (unicode) {
    writeNullTerminatedUnicode(writer, text);
    return;
  }
  for (let index = 0; index < text.length; index += 1) {
    writer.u8(text.charCodeAt(index) & 0xff);
  }
  writer.u8(0);
}

function writeMenuItem(writer: Writer, item: SyntheticMenuItem, unicode: boolean): void {
  writer.u16(item.flags);
  if ((item.flags & 0x0010) === 0) writer.u16(item.id ?? 0);
  writeNullTerminatedText(writer, item.name, unicode);
  if ((item.flags & 0x0010) !== 0) {
    for (const child of item.children ?? []) writeMenuItem(writer, child, unicode);
  }
}

function writeSyntheticMenu(writer: Writer, menu: SyntheticMenu, unicode: boolean): void {
  const itemsWriter = new Writer();
  itemsWriter.u32(0);
  for (const item of menu.items) writeMenuItem(itemsWriter, item, unicode);
  const itemBytes = itemsWriter.toBytes();
  const accelerators = menu.accelerators ?? [];
  const menuSize = itemBytes.length;
  const accelSize = accelerators.length * 8;
  writer.u32(20 + menuSize + accelSize);
  writer.u32(20);
  writer.u32(20);
  writer.u32(menuSize);
  writer.u32(20 + menuSize);
  writer.u32(accelSize);
  writer.push(itemBytes);
  for (const accelerator of accelerators) {
    writer.u8(accelerator.shift).u8(0).u16(accelerator.key).u16(accelerator.command).u16(0);
  }
}

export function buildSyntheticMfu2(options: SyntheticOptions = {}): Uint8Array {
  const unicode = options.unicodeStrings ?? true;
  const editorBuild = options.editorBuild ?? 296;
  const legacy = options.format === 'MMF2';
  const name = options.name ?? '合成プロジェクト';
  const frames: readonly SyntheticFrame[] = options.frames ?? [
    {
      name: 'ステージ 1',
      width: 320,
      height: 240,
      background: [24, 28, 36, 255],
      layers: [
        { name: '背景と個体', flags: 0x01, scroll: [1, 1] },
        { name: 'UI', flags: 0x01, scroll: [0, 0] },
      ],
    },
  ];

  const writer = new Writer();
  if (legacy) {
    const mfaBuild = options.mfaBuild ?? 4;
    writer.ascii('MMF2');
    writer.u32(mfaBuild);
    writer.u32(options.editorVersion ?? 2); // product
    writer.u32(editorBuild);
    if (mfaBuild >= 5) writer.u32(1041); // LCID exists only from mfaBuild 5
  } else {
    writer.ascii('MFU2');
    writer.u16(6); // version 6.0, like the documented examples
    writer.u16(0);
    writer.u32(options.editorVersion ?? 3); // product (the docs call it Editor Version)
    writer.u32(editorBuild);
    writer.u32(1041); // LCID: Japanese
  }
  writer.cstring(name, unicode);
  writer.cstring('合成テスト用の説明', unicode);
  writer.cstring('C:\\projects\\demo.mfa', unicode);

  // CPreviewImage: 40 byte header + no pixels.
  writer.u32(40);
  writer.i32(40); // biSize
  writer.i32(64).i32(48); // width, height
  writer.u16(1).u16(32).u32(0); // planes, bit count, compression
  writer.u32(0).i32(0).i32(0).u32(0).i32(0); // remaining BITMAPINFOHEADER fields

  writeFontBank(writer, options.fonts ?? []);
  writeAudioBank(writer, 'APMS', options.sounds ?? []);
  writeAudioBank(writer, 'ASUM', options.music ?? []);
  writer.ascii('AGMI').i32(0); // icons
  writePalette(writer, []);
  writer.u32(0);
  const defaultWidth = options.imageWidth ?? 16;
  const defaultHeight = options.imageHeight ?? 16;
  const images =
    options.images ??
    (defaultWidth > 0 && defaultHeight > 0
      ? [{ handle: 1, width: defaultWidth, height: defaultHeight }]
      : []);
  writeImageBank(writer, images, defaultWidth, defaultHeight, options.imageBankPalette ?? []);

  // Duplicate name, author, duplicate description, copyright, company, version.
  writer.cstring(name, unicode);
  writer.cstring('Yuniverse', unicode);
  writer.cstring('合成テスト用の説明', unicode);
  writer.cstring('© 2026', unicode);
  writer.cstring('合成', unicode);
  writer.cstring('1.0', unicode);

  writer.i32(options.appWidth ?? 320);
  writer.i32(options.appHeight ?? 240);
  writer.u8(0).u8(0).u8(0).u8(255); // border colour
  writer.u32(0x000010); // display flags
  writer.u32(0x000001); // graphic flags
  writer.cstring('', unicode); // help file
  writer.cstring('', unicode); // vitalize preview
  writer.i32(options.initialScore ?? 0); // initial score
  writer.i32(options.initialLives ?? 3); // initial lives
  writer.i32(options.frameRate ?? 60);
  writer.u32(0); // build type
  writer.cstring('', unicode); // target path
  writer.cstring('', unicode); // effects folder
  writer.cstring('', unicode); // command line
  writer.cstring('', unicode); // about

  writer.u32(0); // installer data size
  writer.u32(0); // binary files
  writer.i32(4); // player count
  for (let player = 0; player < 4; player += 1) {
    writer.u32(0);
    writer.i32(8);
    for (let key = 0; key < 8; key += 1) writer.i32(key);
  }
  if (options.menu === undefined) {
    writer.u32(0); // menu bar size
  } else {
    writeSyntheticMenu(writer, options.menu, unicode);
  }
  writer.u32(options.menu?.windowMenuIndex ?? 0); // MDI window menu
  const menuImages = options.menu?.images ?? [];
  writer.u32(menuImages.length);
  for (const image of menuImages) writer.u32(image.id).u32(image.handle);

  const globalValues = options.globalValues ?? [{ name: 'スコア', type: 0, value: 0 }];
  const valuesWriter = new Writer();
  valuesWriter.u32(globalValues.length);
  for (const value of globalValues) {
    valuesWriter.cstring(value.name, unicode);
    valuesWriter.u32(value.type);
    if (value.type === 0) valuesWriter.i32(Number(value.value));
    else if (value.type === 1) valuesWriter.f32(Number(value.value));
    else valuesWriter.cstring(String(value.value), unicode);
  }
  writer.push(valuesWriter.toBytes());
  const globalStrings = options.globalStrings ?? [];
  writer.u32(globalStrings.length);
  for (const string of globalStrings) {
    writer.cstring(string.name, unicode);
    writer.u32(2);
    writer.cstring(string.value, unicode);
  }

  const globalEvents = options.globalEvents ?? new Uint8Array(0);
  writer.u32(globalEvents.length);
  writer.push(globalEvents);
  writer.u32(4); // graphic mode: 16 million colours
  writer.u32(0); // icon handles
  writer.u32(1); // qualifiers
  writer.cstring('敵', unicode);
  writer.u32(1);
  const extensions = options.extensions ?? [];
  writer.u32(extensions.length);
  for (const [index, extension] of extensions.entries()) {
    writer.u32(extension.handle ?? index);
    writer.cstring(extension.fileName, unicode);
    writer.cstring(extension.name, unicode);
    writer.u32(extension.magic ?? 0x59082516);
    writer.cstring(extension.subType ?? '', unicode);
    // The reference documents a 4-byte Boolean and real MFU2 files store it
    // that way; reading it as one byte used to misalign every later record.
    // Legacy MMF2 extension records have no Unicode flag.
    if (!legacy) writer.u32(extension.unicode === true ? 1 : 0);
  }

  // Real files store absolute frame offsets; relative offsets are kept as an
  // explicit compatibility mode.
  const frameOffsetMode = options.frameOffsets ?? 'absolute';
  const framesSectionStart = writer.length;
  const frameTableSize = 4 + 4 * frames.length + 4;
  const offsets: number[] = [];
  const frameBodies: Uint8Array[] = [];
  let cursor = framesSectionStart + frameTableSize;
  for (const frame of frames) {
    offsets.push(frameOffsetMode === 'absolute' ? cursor : cursor - framesSectionStart);
    const bodyWriter = new Writer();
    writeFrame(bodyWriter, frame, editorBuild, unicode);
    const body = bodyWriter.toBytes();
    frameBodies.push(body);
    cursor += body.length;
  }
  writer.u32(frames.length);
  for (const offset of offsets) writer.u32(offset);
  writer.u32(frameOffsetMode === 'absolute' ? cursor : cursor - framesSectionStart);
  for (const body of frameBodies) writer.push(body);

  return writer.toBytes();
}
