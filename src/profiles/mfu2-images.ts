/**
 * Image decoding for MFU2 image records.
 *
 * The reference documents the pixel formats but not the compression; CTFAK
 * (`CTFAK/MMFParser/EXE/Loaders/Banks/ImageBank.cs`) shows that the "LZX" flag
 * means a UInt32 decompressed size followed by a zlib stream, and that the alpha
 * channel is a separate byte plane appended to the pixel data. Both are
 * implemented here from that layout, not by copying code.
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

const FLAG_RLE = 0x01;
const FLAG_RLEW = 0x02;
const FLAG_RLET = 0x04;
const FLAG_LZX = 0x08;
const FLAG_ALPHA = 0x10;
const FLAG_RGBA = 0x80;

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

export function decodeMfaImage(bytes: Uint8Array, record: ImageRecord): ImageDecodeResult {
  const width = record.width;
  const height = record.height;
  if (width <= 0 || height <= 0) return { ok: false, reason: 'empty-image' };
  const flags = record.flags;
  if ((flags & (FLAG_RLE | FLAG_RLEW | FLAG_RLET)) !== 0) {
    return { ok: false, reason: 'rle' };
  }
  if (record.format === 3) return { ok: false, reason: 'palette' };
  if (record.format === 5) return { ok: false, reason: 'jpeg' };

  const payload = bytes.subarray(record.dataOffset, record.dataOffset + record.dataLength);
  let raw: Uint8Array;
  if ((flags & FLAG_LZX) !== 0) {
    if (payload.length < 4) return { ok: false, reason: 'truncated' };
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    const decompressedSize = view.getUint32(0, true);
    try {
      raw = unzlibSync(payload.subarray(4));
    } catch {
      return { ok: false, reason: 'zlib' };
    }
    if (raw.length < decompressedSize) return { ok: false, reason: 'short-decompress' };
    raw = raw.subarray(0, decompressedSize);
  } else {
    raw = payload;
  }

  const out = new Uint8Array(width * height * 4);
  let pixelBytes: number;

  switch (record.format) {
    case 4: {
      // MFA stores pixels tightly packed; compiled CCN builds pad rows to four
      // bytes. Accept either, preferring the layout the data length proves.
      const paddedStride = width * 3 + rowPadding(width, 3);
      const tightStride = width * 3;
      const stride = raw.length >= paddedStride * height ? paddedStride : tightStride;
      pixelBytes = stride * height;
      if (raw.length < pixelBytes) return { ok: false, reason: 'short-rgb' };
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const source = y * stride + x * 3;
          const target = (y * width + x) * 4;
          out[target] = raw[source] ?? 0;
          out[target + 1] = raw[source + 1] ?? 0;
          out[target + 2] = raw[source + 2] ?? 0;
          out[target + 3] = 255;
        }
      }
      break;
    }
    case 8: {
      pixelBytes = width * height * 4;
      if (raw.length < pixelBytes) return { ok: false, reason: 'short-rgba' };
      out.set(raw.subarray(0, pixelBytes));
      break;
    }
    case 9: {
      pixelBytes = width * height * 4;
      if (raw.length < pixelBytes) return { ok: false, reason: 'short-argb' };
      for (let index = 0; index < width * height; index += 1) {
        const source = index * 4;
        out[source] = raw[source + 1] ?? 0;
        out[source + 1] = raw[source + 2] ?? 0;
        out[source + 2] = raw[source + 3] ?? 0;
        out[source + 3] = raw[source] ?? 0;
      }
      break;
    }
    case 0: {
      // Documented as "R8 B8 G8 A8".
      pixelBytes = width * height * 4;
      if (raw.length < pixelBytes) return { ok: false, reason: 'short-rgba' };
      for (let index = 0; index < width * height; index += 1) {
        const source = index * 4;
        out[source] = raw[source] ?? 0;
        out[source + 1] = raw[source + 2] ?? 0;
        out[source + 2] = raw[source + 1] ?? 0;
        out[source + 3] = raw[source + 3] ?? 0;
      }
      break;
    }
    case 1: {
      pixelBytes = width * height * 2;
      if (raw.length < pixelBytes) return { ok: false, reason: 'short-rgba4444' };
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      for (let index = 0; index < width * height; index += 1) {
        const value = view.getUint16(index * 2, true);
        out[index * 4] = expand4((value >> 12) & 0x0f);
        out[index * 4 + 1] = expand4((value >> 8) & 0x0f);
        out[index * 4 + 2] = expand4((value >> 4) & 0x0f);
        out[index * 4 + 3] = expand4(value & 0x0f);
      }
      break;
    }
    case 2: {
      pixelBytes = width * height * 2;
      if (raw.length < pixelBytes) return { ok: false, reason: 'short-rgba5551' };
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      for (let index = 0; index < width * height; index += 1) {
        const value = view.getUint16(index * 2, true);
        out[index * 4] = expand5((value >> 11) & 0x1f);
        out[index * 4 + 1] = expand5((value >> 6) & 0x1f);
        out[index * 4 + 2] = expand5((value >> 1) & 0x1f);
        out[index * 4 + 3] = (value & 0x01) !== 0 ? 255 : 0;
      }
      break;
    }
    case 6: {
      const paddedStride = width * 2 + rowPadding(width, 2);
      const stride = raw.length >= paddedStride * height ? paddedStride : width * 2;
      pixelBytes = stride * height;
      if (raw.length < pixelBytes) return { ok: false, reason: 'short-rgb555' };
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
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
      const paddedStride = width * 2 + rowPadding(width, 2);
      const stride = raw.length >= paddedStride * height ? paddedStride : width * 2;
      pixelBytes = stride * height;
      if (raw.length < pixelBytes) return { ok: false, reason: 'short-rgb565' };
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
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
    default:
      return { ok: false, reason: `format-${record.format}` };
  }

  // Separate alpha plane, one byte per pixel, rows padded to four bytes.
  if ((flags & FLAG_ALPHA) !== 0 && (record.format === 4 || record.format === 6 || record.format === 7)) {
    const paddedAlphaStride = width + rowPadding(width, 1);
    const alphaStride =
      raw.length >= pixelBytes + paddedAlphaStride * height ? paddedAlphaStride : width;
    const alphaBytes = alphaStride * height;
    if (raw.length >= pixelBytes + alphaBytes) {
      const alphaOffset = pixelBytes;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          out[(y * width + x) * 4 + 3] = raw[alphaOffset + y * alphaStride + x] ?? 255;
        }
      }
    }
  }

  // Colour-key transparency when the image has neither alpha nor RGBA storage.
  if ((flags & FLAG_ALPHA) === 0 && (flags & FLAG_RGBA) === 0 && (record.format === 4 || record.format === 6 || record.format === 7)) {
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