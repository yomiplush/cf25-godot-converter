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

export interface SyntheticFrame {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly background: readonly [number, number, number, number];
  readonly layers: readonly { readonly name: string; readonly flags: number; readonly scroll: readonly [number, number] }[];
}

export interface SyntheticOptions {
  readonly name?: string;
  readonly unicodeStrings?: boolean;
  readonly editorVersion?: number;
  readonly editorBuild?: number;
  readonly appWidth?: number;
  readonly appHeight?: number;
  readonly frameRate?: number;
  readonly frames?: readonly SyntheticFrame[];
  readonly imageWidth?: number;
  readonly imageHeight?: number;
  readonly globalValues?: readonly { readonly name: string; readonly type: 0 | 1 | 2; readonly value: number | string }[];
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
function writeFramePalette(writer: Writer): void {
  writer.u32(0);
}

function writePalette(writer: Writer): void {
  writer.u16(0x0300); // LOGPALETTE.palVersion
  writer.u16(0); // no entries
}

function writeImageBank(writer: Writer, options: { width: number; height: number }): void {
  writer.ascii('AGMI');
  writer.i32(0);
  writePalette(writer);

  if (options.width <= 0 || options.height <= 0) {
    writer.u32(0);
    return;
  }

  writer.u32(1);
  const dataSize = options.width * options.height * 4;
  writer.u32(1); // handle
  writer.u32(0); // checksum
  writer.u32(1); // references
  writer.u32(dataSize);
  writer.i16(options.width);
  writer.i16(options.height);
  writer.u8(8); // RGBA8888
  writer.u8(0); // flags
  writer.u16(0); // padding
  writer.i16(4); // hotspot x
  writer.i16(6); // hotspot y
  writer.i16(10); // action point x
  writer.i16(2); // action point y
  writer.u8(0).u8(0).u8(0).u8(0); // transparent colour

  const pixels = new Uint8Array(dataSize);
  for (let y = 0; y < options.height; y += 1) {
    for (let x = 0; x < options.width; x += 1) {
      const offset = (y * options.width + x) * 4;
      const checker = (Math.floor(x / 4) + Math.floor(y / 4)) % 2 === 0;
      pixels[offset] = checker ? 0x2f : 0x8f;
      pixels[offset + 1] = checker ? 0x6f : 0xd6;
      pixels[offset + 2] = checker ? 0x4f : 0xa8;
      pixels[offset + 3] = 255;
    }
  }
  writer.push(pixels);
}

function writeFrame(writer: Writer, frame: SyntheticFrame): void {
  writer.u32(1); // handle
  writer.cstring(frame.name, true);
  writer.i32(frame.width);
  writer.i32(frame.height);
  writer.u8(frame.background[0]).u8(frame.background[1]).u8(frame.background[2]).u8(frame.background[3]);
  writer.u32(0); // flags
  writer.u32(1000); // maximum object count
  writer.cstring('', false); // password
  writer.u32(0); // unknown size-prefixed blob
  writer.i32(0).i32(0); // editor position
  writeFramePalette(writer);
  writer.i32(0); // icon handle
  writer.i32(0); // editor layer
  writer.u32(frame.layers.length);
  for (const layer of frame.layers) {
    writer.cstring(layer.name, true);
    writer.u32(layer.flags);
    writer.f32(layer.scroll[0]);
    writer.f32(layer.scroll[1]);
  }
  writer.u8(0); // has fade in
  writer.u8(0); // has fade out
  writer.u32(0); // object infos
  writer.u32(0); // object folders
  writer.u32(0); // instances
  // Events and frame chunks are not written; the offset table marks the end.
}

export function buildSyntheticMfu2(options: SyntheticOptions = {}): Uint8Array {
  const unicode = options.unicodeStrings ?? true;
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
  writer.ascii('MFU2');
  writer.u16(0x0300);
  writer.u16(0x0003);
  writer.u32(options.editorVersion ?? 0x0120); // 288
  writer.u32(options.editorBuild ?? 296);
  writer.u32(1041); // LCID: Japanese
  writer.cstring(name, unicode);
  writer.cstring('合成テスト用の説明', unicode);
  writer.cstring('C:\\projects\\demo.mfa', unicode);

  // CPreviewImage: 40 byte header + no pixels.
  writer.u32(40);
  writer.i32(40); // biSize
  writer.i32(64).i32(48); // width, height
  writer.u16(1).u16(32).u32(0); // planes, bit count, compression
  writer.u32(0).i32(0).i32(0).u32(0).i32(0); // remaining BITMAPINFOHEADER fields

  writer.ascii('ATNF').u32(0); // fonts
  writer.ascii('APMS').u32(0); // sounds
  writer.ascii('ASUM').u32(0); // music
  writer.ascii('AGMI').i32(0); // icons
  writePalette(writer);
  writer.u32(0);
  writeImageBank(writer, { width: options.imageWidth ?? 16, height: options.imageHeight ?? 16 });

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
  writer.i32(0); // initial score
  writer.i32(3); // initial lives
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
  writer.u32(0); // menu bar size
  writer.u32(0); // MDI window menu
  writer.u32(0); // menu images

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
  writer.u32(0); // global strings list (count only)

  writer.u32(0); // global events size
  writer.u32(4); // graphic mode: 16 million colours
  writer.u32(0); // icon handles
  writer.u32(1); // qualifiers
  writer.cstring('敵', unicode);
  writer.u32(1);
  writer.u32(0); // extensions

  // Frames: offsets are relative to the start of the CFrames section.
  const framesSectionStart = writer.length;
  const offsets: number[] = [];
  const frameBodies: Uint8Array[] = [];
  let cursor = 4 + 4 * frames.length + 4; // count + offsets + end offset
  for (const frame of frames) {
    offsets.push(cursor);
    const bodyWriter = new Writer();
    writeFrame(bodyWriter, frame);
    const body = bodyWriter.toBytes();
    frameBodies.push(body);
    cursor += body.length;
  }
  writer.u32(frames.length);
  for (const offset of offsets) writer.u32(offset);
  writer.u32(cursor);
  for (const body of frameBodies) writer.push(body);

  void framesSectionStart;
  return writer.toBytes();
}