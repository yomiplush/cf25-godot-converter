/**
 * Shared naming and timing rules for Active animations.
 *
 * Both the scene writer and the event-runtime JSON use these functions, so an
 * animation selected by an event always resolves to the same SpriteFrames
 * animation the scene actually contains.
 */

import type { ActiveDefinitionIR } from '../ir/types.ts';

export interface PlannedAnimation {
  readonly animationIndex: number;
  readonly direction: number;
  /** Unique SpriteFrames animation name. */
  readonly name: string;
  /** Asset ids in playback order. */
  readonly frames: readonly string[];
  /** SpriteFrames speed, in frames per second. */
  readonly fps: number;
  /** True when the direction loops (repeat == 0). */
  readonly loop: boolean;
  readonly repeat: number;
  readonly repeatFrom: number;
}

function clampSpeed(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.trunc(value)));
}

/**
 * Fusion's animation speed is a percentage of the frame rate. When the
 * low/high movement speeds differ, the reference interpolates from the object's
 * movement speed; the converter does not simulate movement, so the midpoint is
 * the static approximation. With equal speeds this is exact.
 */
export function animationFramesPerSecond(
  frameRate: number,
  minSpeed: number,
  maxSpeed: number,
): number {
  const speed = (clampSpeed(minSpeed) + clampSpeed(maxSpeed)) / 2;
  const fps = (frameRate * speed) / 100;
  return Math.round(fps * 1000) / 1000;
}

function animationBaseName(name: string): string {
  const normalized = name.normalize('NFKC');
  const cleaned = normalized
    .replace(/[^\p{L}\p{N}_]+/gu, '_')
    .replace(/^_+|_+$/g, '');
  const limited = [...cleaned].slice(0, 48).join('');
  return limited.length > 0 ? limited : 'unnamed';
}

/**
 * Godot animation names are ASCII-ish, directed and unique:
 * `anim_<animation index>_<sanitized name>_dir_<direction>`.
 * The index is included because Fusion allows duplicate and empty names.
 */
export function godotAnimationName(
  animationIndex: number,
  animationName: string,
  direction: number,
): string {
  return `anim_${animationIndex}_${animationBaseName(animationName)}_dir_${direction}`;
}

/**
 * Converts every drawable (animation, direction) pair into a SpriteFrames
 * animation. Directions with no frames are preserved in the IR but skipped in
 * Godot, because a zero-frame animation cannot be played reliably.
 */
export function planActiveAnimations(
  definition: ActiveDefinitionIR,
  frameRate: number,
): PlannedAnimation[] {
  const plans: PlannedAnimation[] = [];
  const usedNames = new Set<string>();
  for (const [animationIndex, animation] of (definition.animations ?? []).entries()) {
    for (const direction of animation.directions) {
      if (direction.frames.length === 0) continue;
      const base = godotAnimationName(animationIndex, animation.name, direction.direction);
      let name = base;
      let suffix = 2;
      while (usedNames.has(name)) {
        name = `${base}_${suffix}`;
        suffix += 1;
      }
      usedNames.add(name);
      plans.push({
        animationIndex,
        direction: direction.direction,
        name,
        frames: direction.frames,
        fps: animationFramesPerSecond(frameRate, direction.minSpeed, direction.maxSpeed),
        loop: direction.repeat === 0,
        repeat: direction.repeat,
        repeatFrom: direction.repeatFrom,
      });
    }
  }
  return plans;
}
