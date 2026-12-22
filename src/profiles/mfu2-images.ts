/**
 * Image decoding for MFU2 image records.
 *
 * The reference documents the pixel formats but not the compression; CTFAK
 * (`CTFAK/MMFParser/EXE/Loaders/Banks/ImageBank.cs`) shows that the "LZX" flag
 * means a UInt32 decompressed size followed by a zlib stream, and that the alpha
 * channel is a separate byte plane appended to the pixel data. The RLE command
 * layout follows CTFAK's `ImageHelper.ReadRLE`: a command byte of 0 ends the
 * stream, a value above 128 introduces that many literal points and a value
 * 1..128 repeats the next point. The `RLEW` and `RLET` flags are documented as
 * "unknown" / "similar to RLE"; this decoder treats them as the same stream and
 * callers report that assumption.
 *
 * Palette images index the frame's palette. JPEG records are not decoded here:
 * `decodeMfaJpeg` validates and returns the original file for Godot to import.
 */

import { unzlibSync } from 'fflate';
import type { ImageRecord } from './mfu2.ts';

export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export type ImageDecodeResult =
  | { readonly ok: true; readonly image: DecodedImage }
  | { readonly ok: false; readonly reason: string };

export type RgbPalette = readonly (readonly [number, number, number])[];

export interface ImageDecodeOptions {
  /** Palette selected by the frame that references the image (indexed formats). */
  readonly palette?: RgbPalette;
}

/** A source image file kept byte-for-byte for Godot to import. */
export interface EncodedMfaImage {
  readonly data: Uint8Array;
  readonly extension: string;
  readonly mediaType: string;
}

export type EncodedImageResult =
  | { readonly ok: true; readonly image: EncodedMfaImage }
  | { readonly ok: false; readonly reason: string };

const FLAG_RLE = 0x01;
const FLAG_RLEW = 0x02;
const FLAG_RLET = 0x04;
const FLAG_LZX = 0x08;
const FLAG_ALPHA = 0x10;
const FLAG_RGBA = 0x80;

const SEPARATE_ALPHA_FORMATS = new Set([3, 4, 6, 7, 8]);
const COLOR_KEY_FORMATS = new Set([3, 4, 6, 7, 8]);

export function imagePointSize(format: number): number | undefined {
  switch (format) {
    case 3:
      return 1;
    case 4:
      return 3;
    case 6:
    case 7:
    case 1:
    case 2:
      return 2;
    case 8:
    case 0:
    case 9:
      return 4;
    default:
      return undefined;
  }
}

function rowPadding(width: number, bytesPerPixel: number): number {
  return (4 - ((width * bytesPerPixel) % 4)) % 4;
}

function expand5(value: number): number {
  return Math.round((value / 31) * 255);
}

function expand6(value: number): number {
  return Math.round((value / 63) * 255);
}

function expand4(value: number): number {
  return Math.round((value / 15) * 255);
}

export type ImagePayloadResult =
  | { readonly ok: true; readonly payload: Uint8Array }
  | { readonly ok: false; readonly reason: string };

/** Returns the decompressed image payload (LZX is a size-prefixed zlib stream). */
export function readMfaImagePayload(bytes: Uint8Array, record: ImageRecord): ImagePayloadResult {
  const payload = bytes.subarray(record.dataOffset, record.dataOffset + record.dataLength);
  if ((record.flags & FLAG_LZX) === 0) return { ok: true, payload };
  if (payload.length < 4) return { ok: false, reason: 'truncated' };
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const decompressedSize = view.getUint32(0, true);
  let raw: Uint8Array;
  try {
    raw = unzlibSync(payload.subarray(4));
  } catch {
    return { ok: false, reason: 'zlib' };
  }
  if (raw.length < decompressedSize) return { ok: false, reason: 'short-decompress' };
  return { ok: true, payload: raw.subarray(0, decompressedSize) };
}

/**
 * Pass-through JPEG. The bytes are still checked for the JPEG SOI marker and
 * for an unsupported RLE combination; no pixels are decoded here.
 */
export function decodeMfaJpeg(bytes: Uint8Array, record: ImageRecord): EncodedImageResult {
  if (record.format !== 5) return { ok: false, reason: 'not-jpeg' };
  if ((record.flags & (FLAG_RLE | FLAG_RLEW | FLAG_RLET)) !== 0) {
    return { ok: false, reason: 'jpeg-rle' };
  }
  const payload = readMfaImagePayload(bytes, record);
  if (!payload.ok) return payload;
  if (payload.payload.length < 4 || payload.payload[0] !== 0xff || payload.payload[1] !== 0xd8) {
    return { ok: false, reason: 'jpeg' };
  }
  return {
    ok: true,
    image: {
      data: payload.payload,
      extension: 'jpg',
      mediaType: 'image/jpeg',
    },
  };
}

interface RleCandidate {
  readonly ok: true;
  readonly pixels: Uint8Array;
  readonly consumed: number;
}

interface RleFailure {
  readonly ok: false;
  readonly reason: string;
}

/** Expands one RLE stream with a fixed amount of per-row padding points. */
function decodeRleCandidate(
  data: Uint8Array,
  width: number,
  height: number,
  pointSize: number,
  padPoints: number,
): RleCandidate | RleFailure {
  const stridePoints = width + padPoints;
  const totalPoints = stridePoints * height;
  const expanded = new Uint8Array(totalPoints * pointSize);
  const tight = new Uint8Array(width * height * pointSize);
  let position = 0;
  let written = 0;
  while (position < data.length) {
    const command = data[position] ?? 0;
    position += 1;
    if (command === 0) break;
    if (command > 128) {
      const count = command - 128;
      const bytes = count * pointSize;
      if (position + bytes > data.length) return { ok: false, reason: 'rle-truncated' };
      if (written + bytes > expanded.length) return { ok: false, reason: 'rle-overflow' };
      expanded.set(data.subarray(position, position + bytes), written);
      position += bytes;
      written += bytes;
    } else {
      if (position + pointSize > data.length) return { ok: false, reason: 'rle-truncated' };
      const point = data.subarray(position, position + pointSize);
      const bytes = command * pointSize;
      if (written + bytes > expanded.length) return { ok: false, reason: 'rle-overflow' };
      for (let index = 0; index < command; index += 1) {
        expanded.set(point, written);
        written += pointSize;
      }
      position += pointSize;
    }
  }
  if (written !== expanded.length) return { ok: false, reason: 'rle-short' };
  if (padPoints !== 0) {
    // RLE rows are aligned to two bytes; the padding points are part of the
    // stream but not part of the picture.
    for (let y = 0; y < height; y += 1) {
      const source = y * stridePoints * pointSize;
      tight.set(expanded.subarray(source, source + width * pointSize), y * width * pointSize);
    }
    return { ok: true, pixels: tight, consumed: position };
  }
  return { ok: true, pixels: expanded, consumed: position };
}

function decodeRle(
  data: Uint8Array,
  width: number,
  height: number,
  pointSize: number,
): RleCandidate | RleFailure {
  // CTFAK computes padding against a two-byte boundary. The public reference
  // does not spell out the padding, so fall back to an unpadded stream when
  // the padded interpretation does not consume the expected number of points.
  const rowBytes = width * pointSize;
  const padBytes = (2 - (rowBytes % 2)) % 2;
  const padPoints = padBytes === 0 ? 0 : Math.ceil(padBytes / pointSize);
  const failures: string[] = [];
  for (const candidate of padPoints === 0 ? [0] : [padPoints, 0]) {
    const result = decodeRleCandidate(data, width, height, pointSize, candidate);
    if (result.ok) return result;
    failures.push(result.reason);
  }
  return { ok: false, reason: failures[0] ?? 'rle' };
}

interface PixelLayout {
  readonly stride: number;
  readonly alphaStride: number;
  readonly alphaAvailable: boolean;
}

interface LayoutCandidate {
  readonly stride: number;
  readonly alphaStride: number;
  readonly alphaAvailable: boolean;
  readonly total: number;
}

function findLayout(
  rawLength: number,
  candidates: readonly LayoutCandidate[],
  preferAlpha: boolean,
): PixelLayout | undefined {
  // An exact length match is the only unambiguous signal. Prefer a candidate
  // with the alpha plane when the record asks for one.
  const ordered = preferAlpha
    ? [...candidates].sort((left, right) => Number(right.alphaAvailable) - Number(left.alphaAvailable))
    : candidates;
  const exact = ordered.find((candidate) => candidate.total === rawLength);
  if (exact !== undefined) {
    return {
      stride: exact.stride,
      alphaStride: exact.alphaStride,
      alphaAvailable: exact.alphaAvailable,
    };
  }
  const fits = ordered
    .filter((candidate) => candidate.total <= rawLength)
    .sort((left, right) => right.total - left.total);
  const chosen = fits[0];
  return chosen === undefined
    ? undefined
    : {
        stride: chosen.stride,
        alphaStride: chosen.alphaStride,
        alphaAvailable: chosen.alphaAvailable,
      };
}

function selectPixelLayout(
  rawLength: number,
  width: number,
  height: number,
  pointSize: number,
  expectsAlpha: boolean,
): PixelLayout | undefined {
  const tightStride = width * pointSize;
  const paddedStride = tightStride + rowPadding(width, pointSize);
  const tightAlphaStride = width;
  const paddedAlphaStride = width + rowPadding(width, 1);
  const alphaCandidates: LayoutCandidate[] = [
    {
      stride: tightStride,
      alphaStride: tightAlphaStride,
      alphaAvailable: true,
      total: tightStride * height + tightAlphaStride * height,
    },
    {
      stride: tightStride,
      alphaStride: paddedAlphaStride,
      alphaAvailable: true,
      total: tightStride * height + paddedAlphaStride * height,
    },
    {
      stride: paddedStride,
      alphaStride: tightAlphaStride,
      alphaAvailable: true,
      total: paddedStride * height + tightAlphaStride * height,
    },
    {
      stride: paddedStride,
      alphaStride: paddedAlphaStride,
      alphaAvailable: true,
      total: paddedStride * height + paddedAlphaStride * height,
    },
  ];
  const pixelCandidates: LayoutCandidate[] = [
    {
      stride: tightStride,
      alphaStride: tightAlphaStride,
      alphaAvailable: false,
      total: tightStride * height,
    },
    {
      stride: paddedStride,
      alphaStride: tightAlphaStride,
      alphaAvailable: false,
      total: paddedStride * height,
    },
  ];
  if (expectsAlpha) {
    const withAlpha = findLayout(rawLength, alphaCandidates, true);
    if (withAlpha !== undefined) return withAlpha;
  }
  return findLayout(rawLength, pixelCandidates, false);
}

function selectAlphaStride(availableLength: number, width: number, height: number): number | undefined {
  const tightStride = width;
  const paddedStride = width + rowPadding(width, 1);
  const tightBytes = tightStride * height;
  const paddedBytes = paddedStride * height;
  if (availableLength < tightBytes) return undefined;
  if (availableLength === tightBytes) return tightStride;
  if (availableLength === paddedBytes) return paddedStride;
  if (availableLength >= paddedBytes) return paddedStride;
  return tightStride;
}

export function decodeMfaImage(
  bytes: Uint8Array,
  record: ImageRecord,
  options: ImageDecodeOptions = {},
): ImageDecodeResult {
  const width = record.width;
  const height = record.height;
  if (width <= 0 || height <= 0) return { ok: false, reason: 'empty-image' };
  if (record.format === 5) return { ok: false, reason: 'jpeg' };
  const pointSize = imagePointSize(record.format);
  if (pointSize === undefined) return { ok: false, reason: `format-${record.format}` };

  const payloadResult = readMfaImagePayload(bytes, record);
  if (!payloadResult.ok) return payloadResult;
  const payload = payloadResult.payload;
  const flags = record.flags;
  const rle = (flags & (FLAG_RLE | FLAG_RLEW | FLAG_RLET)) !== 0;
  const format = record.format;
  const rgba = (flags & FLAG_RGBA) !== 0;
  // Format 8 already stores an interleaved alpha byte; a separate plane is
  // only meaningful when the RGBA flag does not claim that byte as alpha.
  const expectsAlpha =
    (flags & FLAG_ALPHA) !== 0 && SEPARATE_ALPHA_FORMATS.has(format) && !(format === 8 && rgba);

  let pixelBuffer: Uint8Array;
  let stride: number;
  let alphaStart: number;
  let alphaStride: number | undefined;
  if (rle) {
    const decoded = decodeRle(payload, width, height, pointSize);
    if (!decoded.ok) return decoded;
    pixelBuffer = decoded.pixels;
    stride = width * pointSize;
    alphaStart = decoded.consumed;
    if (expectsAlpha) alphaStride = selectAlphaStride(payload.length - alphaStart, width, height);
  } else {
    const layout = selectPixelLayout(payload.length, width, height, pointSize, expectsAlpha);
    if (layout === undefined) return { ok: false, reason: `short-${format}` };
    pixelBuffer = payload;
    stride = layout.stride;
    alphaStart = layout.stride * height;
    alphaStride = layout.alphaAvailable ? layout.alphaStride : undefined;
  }

  const out = new Uint8Array(width * height * 4);
  const alphaInPixels = format === 8 && ((flags & FLAG_ALPHA) !== 0 || rgba);
  const view = new DataView(pixelBuffer.buffer, pixelBuffer.byteOffset, pixelBuffer.byteLength);

  switch (format) {
    case 0: {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const source = y * stride + x * 4;
          const target = (y * width + x) * 4;
          out[target] = pixelBuffer[source] ?? 0;
          out[target + 1] = pixelBuffer[source + 2] ?? 0;
          out[target + 2] = pixelBuffer[source + 1] ?? 0;
          out[target + 3] = pixelBuffer[source + 3] ?? 0;
        }
      }
      break;
    }
    case 1: {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const value = view.getUint16(y * stride + x * 2, true);
          const target = (y * width + x) * 4;
          out[target] = expand4((value >> 12) & 0x0f);
          out[target + 1] = expand4((value >> 8) & 0x0f);
          out[target + 2] = expand4((value >> 4) & 0x0f);
          out[target + 3] = expand4(value & 0x0f);
        }
      }
      break;
    }
    case 2: {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const value = view.getUint16(y * stride + x * 2, true);
          const target = (y * width + x) * 4;
          out[target] = expand5((value >> 11) & 0x1f);
          out[target + 1] = expand5((value >> 6) & 0x1f);
          out[target + 2] = expand5((value >> 1) & 0x1f);
          out[target + 3] = (value & 0x01) !== 0 ? 255 : 0;
        }
      }
      break;
    }
    case 3: {
      const palette = options.palette ?? [];
      if (palette.length === 0) return { ok: false, reason: 'palette' };
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const index = pixelBuffer[y * stride + x] ?? 0;
          const entry = palette[index] ?? [0, 0, 0];
          const target = (y * width + x) * 4;
          out[target] = entry[0];
          out[target + 1] = entry[1];
          out[target + 2] = entry[2];
          out[target + 3] = 255;
        }
      }
      break;
    }
    case 4: {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const source = y * stride + x * 3;
          const target = (y * width + x) * 4;
          out[target] = pixelBuffer[source] ?? 0;
          out[target + 1] = pixelBuffer[source + 1] ?? 0;
          out[target + 2] = pixelBuffer[source + 2] ?? 0;
          out[target + 3] = 255;
        }
      }
      break;
    }
    case 6: {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const value = view.getUint16(y * stride + x * 2, true);
          const target = (y * width + x) * 4;
          out[target] = expand5((value >> 10) & 0x1f);
          out[target + 1] = expand5((value >> 5) & 0x1f);
          out[target + 2] = expand5(value & 0x1f);
          out[target + 3] = 255;
        }
      }
      break;
    }
    case 7: {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const value = view.getUint16(y * stride + x * 2, true);
          const target = (y * width + x) * 4;
          out[target] = expand5((value >> 11) & 0x1f);
          out[target + 1] = expand6((value >> 5) & 0x3f);
          out[target + 2] = expand5(value & 0x1f);
          out[target + 3] = 255;
        }
      }
      break;
    }
    case 8: {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const source = y * stride + x * 4;
          const target = (y * width + x) * 4;
          out[target] = pixelBuffer[source] ?? 0;
          out[target + 1] = pixelBuffer[source + 1] ?? 0;
          out[target + 2] = pixelBuffer[source + 2] ?? 0;
          out[target + 3] = alphaInPixels ? (pixelBuffer[source + 3] ?? 255) : 255;
        }
      }
      break;
    }
    case 9: {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const source = y * stride + x * 4;
          const target = (y * width + x) * 4;
          out[target] = pixelBuffer[source + 1] ?? 0;
          out[target + 1] = pixelBuffer[source + 2] ?? 0;
          out[target + 2] = pixelBuffer[source + 3] ?? 0;
          out[target + 3] = pixelBuffer[source] ?? 0;
        }
      }
      break;
    }
    default:
      return { ok: false, reason: `format-${format}` };
  }

  // Separate alpha plane, one byte per pixel, rows padded to four bytes.
  if (expectsAlpha && alphaStride !== undefined) {
    const alphaBytes = alphaStride * height;
    if (payload.length >= alphaStart + alphaBytes) {
      const alphaOffset = alphaStart;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          out[(y * width + x) * 4 + 3] = payload[alphaOffset + y * alphaStride + x] ?? 255;
        }
      }
    }
  }

  // Colour-key transparency when the image has neither alpha nor RGBA storage.
  if ((flags & FLAG_ALPHA) === 0 && !rgba && COLOR_KEY_FORMATS.has(format)) {
    const key = record.transparentColor;
    if (key[0] !== 0 || key[1] !== 0 || key[2] !== 0) {
      for (let index = 0; index < width * height; index += 1) {
        const offset = index * 4;
        if (out[offset] === key[0] && out[offset + 1] === key[1] && out[offset + 2] === key[2]) {
          out[offset + 3] = 0;
        }
      }
    }
  }

  return { ok: true, image: { width, height, data: out } };
}
