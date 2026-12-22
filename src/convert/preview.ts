/**
 * Static frame compositing for the preview.
 *
 * The preview exists to answer "did the geometry land where the editor showed
 * it?" and nothing more: it is not evidence that the event logic matches
 * (design section 2, step 5). Implemented without canvas APIs so the same code
 * runs in the worker, in Node tests and in the browser.
 */

import type { ProjectIR, Vec2 } from '../ir/types.ts';
import type { RgbaImage } from '../convert/png.ts';
import { DiagnosticError } from '../core/diagnostics.ts';
import { limitValue } from '../core/limits.ts';

export interface PreviewResult {
  readonly image: RgbaImage;
  readonly drawnInstances: number;
  readonly clippedInstances: number;
}

export function composeFrame(
  ir: ProjectIR,
  frameId: string,
  images: ReadonlyMap<string, RgbaImage>,
): PreviewResult {
  const frame = ir.frames.find((entry) => entry.id === frameId);
  if (frame === undefined) {
    return {
      image: { width: ir.frameSize.width, height: ir.frameSize.height, data: new Uint8Array(0) },
      drawnInstances: 0,
      clippedInstances: 0,
    };
  }

  const width = ir.frameSize.width;
  const height = ir.frameSize.height;
  if (width * height > limitValue('maxPreviewPixels')) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', {
      limit: 'maxPreviewPixels',
      value: width * height,
    });
  }
  const data = new Uint8Array(width * height * 4);
  for (let index = 0; index < data.length; index += 4) {
    data[index] = frame.background[0];
    data[index + 1] = frame.background[1];
    data[index + 2] = frame.background[2];
    data[index + 3] = 255;
  }

  const definitionById = new Map(ir.definitions.map((definition) => [definition.id, definition]));
  const orderedLayers = [...frame.layers].sort((left, right) => left.index - right.index);
  let drawnInstances = 0;
  let clippedInstances = 0;

  for (const layer of orderedLayers) {
    if (!layer.visible) continue;
    const instances = ir.instances
      .filter((instance) => instance.frameId === frame.id && instance.layerId === layer.id)
      .sort((left, right) => left.drawOrder - right.drawOrder);

    for (const instance of instances) {
      if (instance.visible === false) continue;
      const definition = definitionById.get(instance.definitionId);
      if (definition === undefined || definition.kind !== 'active') continue;
      const image = images.get(definition.assetId);
      if (image === undefined) continue;
      const origin = instance.originOverride ?? definition.origin;
      const clipped = blendSprite(data, width, height, image, instance.position, origin);
      drawnInstances += 1;
      if (clipped) clippedInstances += 1;
    }
  }

  return { image: { width, height, data }, drawnInstances, clippedInstances };
}

/** Returns true when part of the sprite fell outside the frame. */
function blendSprite(
  target: Uint8Array,
  targetWidth: number,
  targetHeight: number,
  sprite: RgbaImage,
  position: Vec2,
  origin: Vec2,
): boolean {
  const left = Math.round(position[0] - origin[0]);
  const top = Math.round(position[1] - origin[1]);
  let clipped = false;

  for (let y = 0; y < sprite.height; y += 1) {
    const targetY = top + y;
    for (let x = 0; x < sprite.width; x += 1) {
      const targetX = left + x;
      if (targetX < 0 || targetY < 0 || targetX >= targetWidth || targetY >= targetHeight) {
        clipped = true;
        continue;
      }
      const sourceIndex = (y * sprite.width + x) * 4;
      const alpha = (sprite.data[sourceIndex + 3] ?? 0) / 255;
      if (alpha === 0) continue;
      const targetIndex = (targetY * targetWidth + targetX) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        const source = sprite.data[sourceIndex + channel] ?? 0;
        const previous = target[targetIndex + channel] ?? 0;
        target[targetIndex + channel] = Math.round(source * alpha + previous * (1 - alpha));
      }
      target[targetIndex + 3] = 255;
    }
  }

  return clipped;
}