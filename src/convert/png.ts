/**
 * Deterministic RGBA8 -> PNG encoding.
 *
 * The encoder is written here instead of pulled from a dependency because the
 * output has to be byte-stable across runs (design section 5: fixed output for
 * fixed input) and because the pipeline must control the filter strategy: every
 * row uses filter 0, so individual pixels are compared without reconstruction
 * ambiguity.
 */

import { zlibSync } from 'fflate';
import { DiagnosticError } from '../core/diagnostics.ts';
import { limitValue } from '../core/limits.ts';
import type { ImageAssetIR } from '../ir/types.ts';

export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  /** Row-major RGBA, `width * height * 4` bytes. */
  readonly data: Uint8Array;
}

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    const index = (crc ^ byte) & 0xff;
    crc = ((crc >>> 8) ^ (CRC_TABLE[index] ?? 0)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let index = 0; index < 4; index += 1) {
    out[4 + index] = type.charCodeAt(index);
  }
  out.set(data, 8);
  const crcInput = out.subarray(4, 8 + data.length);
  view.setUint32(8 + data.length, crc32(crcInput), false);
  return out;
}

export function encodePng(
  image: RgbaImage,
  options: { readonly maxPixels?: number; readonly level?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 } = {},
): Uint8Array {
  const { width, height, data } = image;
  if (width <= 0 || height <= 0) {
    throw new DiagnosticError('E_IR_INVALID', { path: 'image', expected: 'positive size' });
  }
  const maxPixels = options.maxPixels ?? limitValue('maxImagePixels');
  if (width * height > maxPixels) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxImagePixels', value: width * height });
  }
  const expected = width * height * 4;
  if (data.length !== expected) {
    throw new DiagnosticError('E_IR_INVALID', { path: 'image.data', expected: expected, found: data.length });
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  const stride = width * 4;
  const filtered = new Uint8Array((stride + 1) * height);
  for (let row = 0; row < height; row += 1) {
    filtered[row * (stride + 1)] = 0;
    filtered.set(data.subarray(row * stride, row * stride + stride), row * (stride + 1) + 1);
  }

  // Level 6 is the measured sweet spot for the many small images an MFA bank
  // contains: on veterok's 564 images (301k pixels) level 9 took ~270 ms and
  // produced 153.5 kB of IDAT; level 6 took ~130 ms and 154.9 kB. The filter
  // strategy stays fixed so the bytes are deterministic for a pinned fflate.
  const compressed = zlibSync(filtered, { level: options.level ?? 6 });
  const chunks = [
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', compressed),
    chunk('IEND', new Uint8Array(0)),
  ];
  return concat(chunks);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function parseHexColor(hex: string): readonly [number, number, number] {
  const value = hex.replace('#', '');
  return [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16),
  ];
}

/**
 * Builds the RGBA image for a generated asset. The checker pattern makes wrong
 * orientation, row order and colour-key handling visible at a glance instead of
 * looking like a plausible gradient.
 */
export function generateImage(asset: ImageAssetIR): RgbaImage {
  if (asset.source.kind !== 'generated' || asset.source.generator !== 'checker') {
    throw new DiagnosticError('E_ASSET_UNSUPPORTED', { assetId: asset.id });
  }
  const { cell, colors } = asset.source;
  const first = parseHexColor(colors[0]);
  const second = parseHexColor(colors[1]);
  const data = new Uint8Array(asset.width * asset.height * 4);
  for (let y = 0; y < asset.height; y += 1) {
    for (let x = 0; x < asset.width; x += 1) {
      const odd = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 1;
      const color = odd ? second : first;
      const index = (y * asset.width + x) * 4;
      data[index] = color[0];
      data[index + 1] = color[1];
      data[index + 2] = color[2];
      data[index + 3] = 255;
    }
  }
  return { width: asset.width, height: asset.height, data };
}

/**
 * Applies Fusion colour-key transparency. Returns the count so the report can
 * say how many pixels changed instead of claiming a lossless pass.
 */
export function applyColorKey(image: RgbaImage, key: readonly [number, number, number]): {
  image: RgbaImage;
  transparentPixels: number;
} {
  const data = new Uint8Array(image.data);
  let transparentPixels = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (data[index] === key[0] && data[index + 1] === key[1] && data[index + 2] === key[2]) {
      data[index + 3] = 0;
      transparentPixels += 1;
    }
  }
  return { image: { width: image.width, height: image.height, data }, transparentPixels };
}