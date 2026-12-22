import { describe, expect, it } from 'vitest';
import {
  formatNumber,
  quote,
  resourceId,
  serializeProjectSettings,
  serializeScene,
  vec2,
  num,
  bool,
  raw,
  stringName,
  subResource,
} from '../src/godot/tscn.ts';

describe('quote', () => {
  it('escapes the characters Godot treats specially', () => {
    expect(quote('a"b\\c\nd\te')).toBe('"a\\"b\\\\c\\nd\\te"');
  });

  it('keeps Japanese text as-is', () => {
    expect(quote('ステージ 1')).toBe('"ステージ 1"');
  });
});

describe('formatNumber', () => {
  it('writes integers without a decimal point', () => {
    expect(formatNumber(120)).toBe('120');
    expect(formatNumber(-8)).toBe('-8');
  });

  it('never writes exponent notation', () => {
    expect(formatNumber(0.5)).toBe('0.5');
    expect(formatNumber(1 / 3)).toBe('0.333333');
    expect(formatNumber(1e-7)).toBe('0');
  });

  it('normalises negative zero', () => {
    expect(formatNumber(-0)).toBe('0');
  });

  it('refuses non-finite values instead of writing nan', () => {
    expect(() => formatNumber(Number.POSITIVE_INFINITY)).toThrowError(/E_IR_INVALID/);
  });
});

describe('resourceId', () => {
  it('is stable for the same path', () => {
    expect(resourceId('Texture2D', 'res://a.png', new Set())).toBe(
      resourceId('Texture2D', 'res://a.png', new Set()),
    );
  });

  it('disambiguates different paths that hash alike', () => {
    const used = new Set<string>();
    const first = resourceId('Texture2D', 'res://a.png', used);
    const second = resourceId('Texture2D', 'res://b.png', used);
    expect(first).not.toBe(second);
    expect(used.size).toBe(2);
  });

  it('adds a suffix when a caller reuses the same id', () => {
    const used = new Set<string>();
    const first = resourceId('Texture2D', 'res://a.png', used);
    const forced = resourceId('Texture2D', 'res://a.png', used);
    expect(forced.startsWith(first)).toBe(true);
    expect(forced).not.toBe(first);
  });
});

describe('serializeScene', () => {
  it('writes the header, resources and nodes in order', () => {
    const text = serializeScene({
      extResources: [{ type: 'PackedScene', path: 'res://objects/o_0001.tscn', id: '1_abc' }],
      nodes: [
        { name: 'Frame', type: 'Node2D' },
        {
          name: 'Instance_0001',
          parent: '.',
          instance: '1_abc',
          props: [
            ['position', vec2(120, 64)],
            ['visible', bool(false)],
          ],
        },
      ],
    });
    expect(text).toBe(
      [
        '[gd_scene load_steps=2 format=3]',
        '',
        '[ext_resource type="PackedScene" path="res://objects/o_0001.tscn" id="1_abc"]',
        '',
        '[node name="Frame" type="Node2D"]',
        '',
        '[node name="Instance_0001" parent="." instance=ExtResource("1_abc")]',
        'position = Vector2(120, 64)',
        'visible = false',
        '',
      ].join('\n'),
    );
  });

  it('writes an instanced child override with its index', () => {
    const text = serializeScene({
      extResources: [],
      nodes: [
        { name: 'Frame', type: 'Node2D' },
        { name: 'Instance_0001', parent: '.', props: [['position', num(0)]] },
        { name: 'Sprite', parent: 'Instance_0001', index: 0, props: [['offset', vec2(-8, -16)]] },
      ],
    });
    expect(text).toContain('[node name="Sprite" parent="Instance_0001" index="0"]');
    expect(text).toContain('offset = Vector2(-8, -16)');
  });

  it('writes sub-resources, StringName properties and pre-serialized values', () => {
    const text = serializeScene({
      extResources: [{ type: 'Texture2D', path: 'res://assets/images/a_0001.png', id: '1_a' }],
      subResources: [
        {
          type: 'SpriteFrames',
          id: '1_sf',
          props: [['animations', raw('[{"name": "x"}]')]],
        },
      ],
      nodes: [
        { name: 'Root', type: 'Node2D' },
        {
          name: 'Sprite',
          type: 'AnimatedSprite2D',
          parent: '.',
          props: [
            ['sprite_frames', subResource('1_sf')],
            ['animation', stringName('x')],
            ['autoplay', stringName('x')],
          ],
        },
      ],
    });
    expect(text).toContain('[gd_scene load_steps=3 format=3]');
    expect(text).toContain('[sub_resource type="SpriteFrames" id="1_sf"]');
    expect(text).toContain('animations = [{"name": "x"}]');
    expect(text).toContain('sprite_frames = SubResource("1_sf")');
    expect(text).toContain('animation = &"x"');
    expect(text).toContain('autoplay = &"x"');
  });
});

describe('serializeProjectSettings', () => {
  it('pins the renderer, the viewport and the main scene', () => {
    const text = serializeProjectSettings({
      name: 'demo',
      mainScene: 'res://main.tscn',
      viewportWidth: 320,
      viewportHeight: 240,
      clearColor: [0.094, 0.11, 0.141, 1],
    });
    expect(text).toContain('config_version=5');
    expect(text).toContain('run/main_scene="res://main.tscn"');
    expect(text).toContain('window/size/viewport_width=320');
    expect(text).toContain('renderer/rendering_method="gl_compatibility"');
    expect(text).toContain('environment/defaults/default_clear_color=Color(0.094, 0.11, 0.141, 1)');
  });
});
