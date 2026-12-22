import { describe, expect, it } from 'vitest';
import {
  animationFramesPerSecond,
  godotAnimationName,
  planActiveAnimations,
} from '../src/godot/animations.ts';
import type { ActiveAnimationIR, ActiveDefinitionIR } from '../src/ir/types.ts';

function active(animations: readonly ActiveAnimationIR[]): ActiveDefinitionIR {
  return {
    id: 'object:1',
    kind: 'active',
    name: 'Animated',
    assetId: 'image:1',
    origin: [0, 0],
    actionPoint: [0, 0],
    frameIndex: 0,
    animations,
  };
}

describe('Godot animation planning', () => {
  it('turns Fusion animation speed percentages into SpriteFrames FPS', () => {
    expect(animationFramesPerSecond(60, 50, 50)).toBe(30);
    expect(animationFramesPerSecond(60, 100, 100)).toBe(60);
    expect(animationFramesPerSecond(60, 10, 20)).toBe(9);
    expect(animationFramesPerSecond(60, 1, 1)).toBe(0.6);
    expect(animationFramesPerSecond(60, 0, 0)).toBe(0);
    // Both bounds clamp to Fusion's 0..100 range before averaging.
    expect(animationFramesPerSecond(60, 250, -5)).toBe(30);
  });

  it('builds one unique animation name per drawable (animation, direction)', () => {
    const plans = planActiveAnimations(
      active([
        {
          name: '',
          directions: [
            {
              direction: 0,
              frames: ['image:1', 'image:2'],
              minSpeed: 50,
              maxSpeed: 50,
              repeat: 0,
              repeatFrom: 1,
            },
            // Empty directions stay in the IR but produce no SpriteFrames entry.
            {
              direction: 3,
              frames: [],
              minSpeed: 0,
              maxSpeed: 0,
              repeat: 1,
              repeatFrom: 0,
            },
          ],
        },
        {
          name: 'Walk',
          directions: [
            {
              direction: 0,
              frames: ['image:1'],
              minSpeed: 100,
              maxSpeed: 100,
              repeat: 1,
              repeatFrom: 0,
            },
            // A duplicate direction slot gets a deterministic suffix instead of
            // replacing the first one in SpriteFrames.
            {
              direction: 0,
              frames: ['image:2'],
              minSpeed: 0,
              maxSpeed: 0,
              repeat: 2,
              repeatFrom: 0,
            },
          ],
        },
        {
          name: 'Walk',
          directions: [
            {
              direction: 16,
              frames: ['image:2'],
              minSpeed: 20,
              maxSpeed: 20,
              repeat: 0,
              repeatFrom: 0,
            },
          ],
        },
      ]),
      60,
    );
    expect(
      plans.map((plan) => [
        plan.animationIndex,
        plan.direction,
        plan.name,
        plan.frames.length,
        plan.fps,
        plan.loop,
      ]),
    ).toEqual([
      [0, 0, 'anim_0_unnamed_dir_0', 2, 30, true],
      [1, 0, 'anim_1_Walk_dir_0', 1, 60, false],
      [1, 0, 'anim_1_Walk_dir_0_2', 1, 0, false],
      [2, 16, 'anim_2_Walk_dir_16', 1, 12, true],
    ]);
    expect(plans[0]?.repeat).toBe(0);
    expect(plans[0]?.repeatFrom).toBe(1);
  });

  it('sanitizes names but keeps the animation index and direction visible', () => {
    expect(godotAnimationName(2, '  Run  Fast! ', 4)).toBe('anim_2_Run_Fast_dir_4');
    expect(godotAnimationName(0, '', 0)).toBe('anim_0_unnamed_dir_0');
    expect(godotAnimationName(12, '射撃SG', 28)).toBe('anim_12_射撃SG_dir_28');
    expect(planActiveAnimations(active([]), 60)).toEqual([]);
  });
});
