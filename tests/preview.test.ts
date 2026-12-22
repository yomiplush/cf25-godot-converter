import { describe, expect, it } from 'vitest';
import { composeFrame } from '../src/convert/preview.ts';
import { generateImage } from '../src/convert/png.ts';
import { demoIr } from './helpers.ts';

function imageMap(ir: ReturnType<typeof demoIr>): Map<string, ReturnType<typeof generateImage>> {
  return new Map(
    ir.assets
      .filter((asset) => asset.kind === 'image')
      .map((asset) => [asset.id, generateImage(asset)]),
  );
}

function pixel(image: { width: number; data: Uint8Array }, x: number, y: number): number[] {
  const index = (y * image.width + x) * 4;
  return [...image.data.subarray(index, index + 4)];
}

describe('composeFrame', () => {
  it('places the sprite so that position minus origin is its top-left', () => {
    const ir = demoIr();
    const preview = composeFrame(ir, ir.startFrame, imageMap(ir));
    // Instance 1: position (120,64), origin (8,16) -> top-left (112,48).
    expect(pixel(preview.image, 112, 48)).toEqual([0x2f, 0x6f, 0x4f, 255]);
    expect(pixel(preview.image, 111, 48)).toEqual([24, 28, 36, 255]);
    expect(pixel(preview.image, 112, 47)).toEqual([24, 28, 36, 255]);
  });

  it('draws the later instance on top of the earlier one', () => {
    const ir = demoIr();
    const preview = composeFrame(ir, ir.startFrame, imageMap(ir));
    // Instance 2: position (200,100), override origin (16,16) -> top-left (184,84).
    expect(pixel(preview.image, 184, 84)).toEqual([0x2f, 0x6f, 0x4f, 255]);
    expect(preview.drawnInstances).toBe(2);
    expect(preview.clippedInstances).toBe(0);
  });

  it('counts a sprite that runs past the frame edge', () => {
    const ir = demoIr();
    const shifted = {
      ...ir,
      instances: ir.instances.map((instance, index) =>
        index === 0 ? { ...instance, position: [310, 230] as const } : instance,
      ),
    };
    const preview = composeFrame(shifted, shifted.startFrame, imageMap(ir));
    expect(preview.clippedInstances).toBe(1);
  });

  it('fills the frame with the background colour', () => {
    const ir = demoIr();
    const preview = composeFrame(ir, ir.startFrame, imageMap(ir));
    expect(pixel(preview.image, 0, 0)).toEqual([24, 28, 36, 255]);
    expect(preview.image.width).toBe(320);
    expect(preview.image.height).toBe(240);
  });

  it('returns an empty image for an unknown frame instead of throwing', () => {
    const ir = demoIr();
    const preview = composeFrame(ir, 'frame:999', imageMap(ir));
    expect(preview.image.data.length).toBe(0);
    expect(preview.drawnInstances).toBe(0);
  });
});
