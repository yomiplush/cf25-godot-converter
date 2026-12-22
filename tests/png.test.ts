import { describe, expect, it } from 'vitest';
import { decode } from 'fast-png';
import { applyColorKey, encodePng, generateImage } from '../src/convert/png.ts';
import { demoIr } from './helpers.ts';

const asset = demoIr().assets[0];

if (asset === undefined) throw new Error('demo fixture has no asset');
if (asset.kind !== 'image') throw new Error('demo fixture asset is not an image');

describe('encodePng', () => {
  it('writes a PNG that decodes back to the same RGBA pixels', () => {
    const image = generateImage(asset);
    const decoded = decode(encodePng(image));
    expect(decoded.width).toBe(32);
    expect(decoded.height).toBe(32);
    expect(decoded.channels).toBe(4);
    expect([...new Uint8Array(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength)]).toEqual([
      ...image.data,
    ]);
  });

  it('is byte-identical across runs', () => {
    const image = generateImage(asset);
    expect([...encodePng(image)]).toEqual([...encodePng(image)]);
  });

  it('rejects a buffer whose length does not match the dimensions', () => {
    expect(() =>
      encodePng({ width: 4, height: 4, data: new Uint8Array(4 * 4 * 4 - 4) }),
    ).toThrowError(/E_IR_INVALID/);
  });

  it('rejects a zero-sized image before writing a chunk', () => {
    expect(() => encodePng({ width: 0, height: 4, data: new Uint8Array(0) })).toThrowError(/E_IR_INVALID/);
  });
});

describe('generateImage', () => {
  it('produces a checker pattern with the requested cell size', () => {
    const image = generateImage(asset);
    const pixel = (x: number, y: number): number[] => [
      ...image.data.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4),
    ];
    expect(pixel(0, 0)).toEqual([0x2f, 0x6f, 0x4f, 255]);
    expect(pixel(8, 0)).toEqual([0x8f, 0xd6, 0xa8, 255]);
    expect(pixel(0, 8)).toEqual([0x8f, 0xd6, 0xa8, 255]);
    expect(pixel(8, 8)).toEqual([0x2f, 0x6f, 0x4f, 255]);
  });
});

describe('applyColorKey', () => {
  it('clears alpha only for the keyed colour and counts the pixels', () => {
    const image = generateImage(asset);
    const keyed = applyColorKey(image, [0x2f, 0x6f, 0x4f]);
    expect(keyed.transparentPixels).toBe(8 * 8 * 8);
    const firstPixel = [...keyed.image.data.subarray(0, 4)];
    expect(firstPixel).toEqual([0x2f, 0x6f, 0x4f, 0]);
    // The second colour is untouched, so a wrong key would be caught here.
    const otherPixel = [...keyed.image.data.subarray(8 * 4, 8 * 4 + 4)];
    expect(otherPixel).toEqual([0x8f, 0xd6, 0xa8, 255]);
    // The source image is not mutated.
    expect([...image.data.subarray(0, 4)]).toEqual([0x2f, 0x6f, 0x4f, 255]);
  });
});
