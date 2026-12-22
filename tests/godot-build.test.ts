import { describe, expect, it } from 'vitest';
import { buildGodotProject } from '../src/godot/build.ts';
import { generateImage } from '../src/convert/png.ts';
import { demoIr, eventIr } from './helpers.ts';

function text(files: ReturnType<typeof buildGodotProject>['files'], path: string): string {
  const file = files.find((entry) => entry.path === path);
  if (file === undefined) throw new Error(`missing ${path}`);
  return new TextDecoder().decode(file.bytes);
}

describe('buildGodotProject', () => {
  it('emits the documented project layout', () => {
    const build = buildGodotProject(demoIr());
    expect(build.files.map((file) => file.path).sort()).toEqual([
      'game/assets/images/a_0001.png',
      'game/frames/f_0002.tscn',
      'game/main.tscn',
      'game/objects/o_0001.tscn',
      'game/project.godot',
    ]);
  });

  it('applies the design document example: origin (8,16), position (120,64)', () => {
    const build = buildGodotProject(demoIr());
    const object = text(build.files, 'game/objects/o_0001.tscn');
    expect(object).toContain('centered = false');
    expect(object).toContain('offset = Vector2(-8, -16)');
    // Action point (22,10) minus origin (8,16).
    expect(object).toContain('position = Vector2(14, -6)');

    const instance = build.expectations
      .flatMap((expectation) => expectation.nodes)
      .find((node) => node.path === 'Frame_0002/Layer_0001/Instance_0001');
    expect(instance?.position).toEqual([120, 64]);
  });

  it('keeps the draw order as sibling order', () => {
    const build = buildGodotProject(demoIr());
    const frame = text(build.files, 'game/frames/f_0002.tscn');
    expect(frame.indexOf('Instance_0001')).toBeLessThan(frame.indexOf('Instance_0002'));
    const expected = build.expectations.find((entry) => entry.scenePath.includes('frames'));
    const order = expected?.nodes
      .filter((node) => /\/Instance_\d+$/.test(node.path))
      .map((node) => node.path);
    expect(order).toEqual(['Frame_0002/Layer_0001/Instance_0001', 'Frame_0002/Layer_0001/Instance_0002']);
  });

  it('writes a per-placement origin override instead of duplicating the object', () => {
    const build = buildGodotProject(demoIr());
    const frame = text(build.files, 'game/frames/f_0002.tscn');
    expect(frame).toContain('[node name="Sprite" parent="Layer_0001/Instance_0002" index="0"]');
    expect(frame).toContain('offset = Vector2(-16, -16)');
    expect(frame).toContain('[node name="ActionPoint" parent="Layer_0001/Instance_0002" index="1"]');
    expect(frame).toContain('position = Vector2(6, -6)');
  });

  it('sets the backdrop to the frame size and colour', () => {
    const build = buildGodotProject(demoIr());
    const frame = text(build.files, 'game/frames/f_0002.tscn');
    expect(frame).toContain('offset_right = 320');
    expect(frame).toContain('offset_bottom = 240');
    expect(frame).toContain('color = Color(0.094, 0.11, 0.141, 1)');
  });

  it('starts on the requested frame', () => {
    const build = buildGodotProject(demoIr());
    expect(text(build.files, 'game/project.godot')).toContain('run/main_scene="res://main.tscn"');
    expect(text(build.files, 'game/main.tscn')).toContain('path="res://frames/f_0002.tscn"');
  });

  it('is byte-identical across runs', () => {
    const first = buildGodotProject(demoIr());
    const second = buildGodotProject(demoIr());
    expect(first.files.map((file) => [file.path, file.bytes.length])).toEqual(
      second.files.map((file) => [file.path, file.bytes.length]),
    );
    for (const [index, file] of first.files.entries()) {
      expect([...file.bytes]).toEqual([...second.files[index]!.bytes]);
    }
  });

  it('emits the event runtime, its JSON program and the scene node', () => {
    const build = buildGodotProject(eventIr());
    expect(build.files.some((file) => file.path === 'game/runtime/event_runtime.gd')).toBe(true);
    expect(build.files.some((file) => file.path === 'game/custom/events/events.json')).toBe(true);
    expect(build.files.find((file) => file.path === 'game/frames/f_0002.tscn')?.state).toBe('runtime');

    const frame = text(build.files, 'game/frames/f_0002.tscn');
    expect(frame).toContain('[node name="EventRuntime" type="Node" parent="."]');
    expect(frame).toContain('path="res://runtime/event_runtime.gd"');
    expect(frame).toContain('frame_index = 2');

    const expected = build.expectations
      .flatMap((expectation) => expectation.nodes)
      .find((node) => node.path === 'Frame_0002/EventRuntime');
    expect(expected).toMatchObject({ type: 'Node', siblingIndex: 2 });

    const data = JSON.parse(
      new TextDecoder().decode(
        build.files.find((file) => file.path === 'game/custom/events/events.json')?.bytes ??
          new Uint8Array(),
      ),
    ) as {
      frames: { program: { actions: { kind: string }[] }[] }[];
    };
    expect(data.frames[0]?.program[0]?.actions[0]?.kind).toBe('setVar');
  });

  it('reports a scroll coefficient as an approximation instead of faking it', () => {
    const ir = demoIr();
    const patched = {
      ...ir,
      frames: ir.frames.map((frame) => ({
        ...frame,
        layers: frame.layers.map((layer) => ({ ...layer, scroll: [0.5, 1] as const })),
      })),
    };
    const build = buildGodotProject(patched);
    expect(build.issues.map((entry) => entry.code)).toContain('W_APPROXIMATE');
    expect(build.files.find((file) => file.path === 'game/frames/f_0002.tscn')?.state).toBe('approximate');
  });

  it('emits a Label scene for a text definition', () => {
    const ir = demoIr();
    const patched = {
      ...ir,
      definitions: [
        ...ir.definitions,
        {
          id: 'object:text',
          kind: 'text' as const,
          name: 'Score',
          text: 'SCORE 0',
          color: [255, 255, 255] as const,
          boxSize: { width: 120, height: 20 },
          fontSize: 14,
        },
      ],
      instances: [
        ...ir.instances,
        {
          id: 'frame:2/instance:19',
          definitionId: 'object:text',
          frameId: 'frame:2',
          layerId: 'frame:2/layer:1',
          position: [10, 10] as const,
          drawOrder: 9,
        },
      ],
    };
    const build = buildGodotProject(patched);
    const scene = text(build.files, 'game/objects/o_0002.tscn');
    expect(scene).toContain('type="Label"');
    expect(scene).toContain('text = "SCORE 0"');
    expect(scene).toContain('theme_override_font_sizes/font_size = 14');
    // The Label exists in the object scene and again inside the frame scene.
    const labelScenes = build.expectations
      .filter((entry) => entry.nodes.some((node) => node.type === 'Label'))
      .map((entry) => entry.scenePath)
      .sort();
    expect(labelScenes).toEqual(['res://frames/f_0002.tscn', 'res://objects/o_0002.tscn']);
  });

  it('emits an empty Node2D scene for a non-visual placeholder definition', () => {
    const ir = demoIr();
    const patched = {
      ...ir,
      definitions: [
        ...ir.definitions,
        {
          id: 'object:empty',
          kind: 'empty' as const,
          name: 'Ini',
          sourceType: 'type-32',
        },
      ],
      instances: [
        ...ir.instances,
        {
          id: 'frame:2/instance:20',
          definitionId: 'object:empty',
          frameId: 'frame:2',
          layerId: 'frame:2/layer:1',
          position: [10, 20] as const,
          drawOrder: 10,
        },
      ],
    };
    const build = buildGodotProject(patched);
    const scene = text(build.files, 'game/objects/o_0002.tscn');
    expect(scene).toContain('type="Node2D"');
    expect(scene).not.toContain('Sprite2D');
    expect(scene).not.toContain('Label');
    expect(build.files.find((file) => file.path === 'game/objects/o_0002.tscn')?.state).toBe('approximate');

    const expectedNodes = build.expectations.flatMap((expectation) => expectation.nodes);
    expect(
      expectedNodes.find((node) => node.path === 'Frame_0002/Layer_0001/Instance_0003')?.position,
    ).toEqual([10, 20]);
    expect(
      expectedNodes.some((node) => node.path === 'Frame_0002/Layer_0001/Instance_0003/Sprite'),
    ).toBe(false);
  });

  it('emits a Control with a question Label and answer Buttons for a Q&A definition', () => {
    const ir = demoIr();
    const patched = {
      ...ir,
      definitions: [
        ...ir.definitions,
        {
          id: 'object:qna',
          kind: 'text' as const,
          name: 'Quiz',
          text: 'Pick one',
          color: [255, 255, 255] as const,
          boxSize: { width: 200, height: 100 },
          fontSize: 14,
          sourceType: 'question-answer',
          answers: [
            { text: 'Left', color: [0, 255, 0] as const },
            { text: 'Right', color: [255, 0, 0] as const },
          ],
        },
      ],
      instances: [
        ...ir.instances,
        {
          id: 'frame:2/instance:90',
          definitionId: 'object:qna',
          frameId: 'frame:2',
          layerId: 'frame:2/layer:1',
          position: [10, 10] as const,
          drawOrder: 90,
        },
      ],
    };
    const build = buildGodotProject(patched);
    const scene = text(build.files, 'game/objects/o_0002.tscn');
    expect(scene).toContain('type="VBoxContainer"');
    expect(scene).toContain('type="Button"');
    expect(scene).toContain('text = "Pick one"');
    expect(scene).toContain('text = "Left"');
    expect(scene).toContain('text = "Right"');
    const expectedQuestion = build.expectations
      .flatMap((entry) => entry.nodes)
      .find((node) => node.path.endsWith('/QA/Question'));
    expect(expectedQuestion?.type).toBe('Label');
    const answers = build.expectations
      .flatMap((entry) => entry.nodes)
      .filter((node) => node.type === 'Button');
    expect(answers.map((node) => node.buttonText)).toEqual(
      expect.arrayContaining(['Left', 'Right']),
    );
    expect(build.files.find((file) => file.path === 'game/objects/o_0002.tscn')?.state).toBe(
      'approximate',
    );
  });

  it('emits a ColorRect and checks its colour for a quick-backdrop fill', () => {
    const ir = demoIr();
    const patched = {
      ...ir,
      definitions: [
        ...ir.definitions,
        {
          id: 'object:fill',
          kind: 'empty' as const,
          name: 'Quick Fill',
          sourceType: 'quick-backdrop',
          rectangle: {
            width: 64,
            height: 16,
            color: [255, 0, 0] as const,
            gradient: false,
          },
        },
      ],
      instances: [
        ...ir.instances,
        {
          id: 'frame:2/instance:91',
          definitionId: 'object:fill',
          frameId: 'frame:2',
          layerId: 'frame:2/layer:1',
          position: [20, 30] as const,
          drawOrder: 91,
        },
      ],
    };
    const build = buildGodotProject(patched);
    const scene = text(build.files, 'game/objects/o_0002.tscn');
    expect(scene).toContain('type="ColorRect"');
    expect(scene).toContain('offset_right = 64');
    expect(scene).toContain('offset_bottom = 16');
    expect(scene).toContain('color = Color(1, 0, 0, 1)');
    const expectedFill = build.expectations
      .flatMap((entry) => entry.nodes)
      .find((node) => node.path.endsWith('/Fill'));
    expect(expectedFill).toMatchObject({
      type: 'ColorRect',
      color: [1, 0, 0, 1],
      rectSize: [64, 16],
    });
  });

  it('writes a JPEG asset under its own extension and references it from the sprite', () => {
    const ir = demoIr();
    const asset = ir.assets.find((entry) => entry.kind === 'image');
    if (asset === undefined) throw new Error('image asset missing');
    const patched = {
      ...ir,
      assets: ir.assets.map((entry) =>
        entry.kind === 'image'
          ? {
              ...entry,
              source: {
                kind: 'encoded' as const,
                format: 'jpeg' as const,
                ref: entry.id,
                extension: 'jpg',
                mediaType: 'image/jpeg',
              },
            }
          : entry,
      ),
    };
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
    const build = buildGodotProject(
      patched,
      undefined,
      undefined,
      new Map([[asset.id, { data: jpeg, extension: 'jpg', mediaType: 'image/jpeg' }]]),
    );
    const assetFile = build.files.find((file) => file.path.startsWith('game/assets/images/'));
    expect(assetFile?.path).toBe('game/assets/images/a_0001.jpg');
    expect(assetFile?.mediaType).toBe('image/jpeg');
    expect(assetFile?.state).toBe('preserved');
    expect([...(assetFile?.bytes ?? [])]).toEqual([0xff, 0xd8, 0xff, 0xd9]);
    const objectScene = text(build.files, 'game/objects/o_0001.tscn');
    expect(objectScene).toContain('res://assets/images/a_0001.jpg');
    const sprite = build.expectations
      .find((entry) => entry.scenePath.startsWith('res://objects/'))
      ?.nodes.find((node) => node.type === 'Sprite2D');
    expect(sprite?.texturePath).toBe('res://assets/images/a_0001.jpg');
  });

  it('reuses the supplied image data instead of regenerating it', () => {
    const ir = demoIr();
    const asset = ir.assets[0]!;
    if (asset.kind !== 'image') throw new Error('expected an image asset');
    const tinted = generateImage(asset);
    tinted.data[0] = 0x11;
    const withImages = buildGodotProject(ir, new Map([[asset.id, tinted]]));
    const withoutImages = buildGodotProject(ir);
    const a = withImages.files.find((file) => file.path.endsWith('.png'))!;
    const b = withoutImages.files.find((file) => file.path.endsWith('.png'))!;
    expect([...a.bytes]).not.toEqual([...b.bytes]);
  });

  it('emits AnimatedSprite2D, SpriteFrames and their TSCN expectations for Active animations', () => {
    const build = buildGodotProject(eventIr());
    const scene = text(build.files, 'game/objects/o_0001.tscn');
    expect(scene).toContain('[sub_resource type="SpriteFrames"');
    expect(scene).toContain('type="AnimatedSprite2D"');
    expect(scene).toContain('sprite_frames = SubResource(');
    expect(scene).toContain('animation = &"anim_0_idle_dir_0"');
    expect(scene).toContain('autoplay = &"anim_0_idle_dir_0"');
    expect(scene).toContain('"name": "anim_0_idle_dir_0"');
    expect(scene).toContain('"name": "anim_1_run_dir_5"');
    expect(scene).toContain('"loop": true');
    expect(scene).toContain('"loop": false');
    expect(scene).toContain('"speed": 30');
    expect(scene).toContain('"speed": 60');

    const expectation = build.expectations.find(
      (entry) => entry.scenePath === 'res://objects/o_0001.tscn',
    );
    const sprite = expectation?.nodes.find((node) => node.path === 'O_0001/Sprite');
    expect(sprite).toMatchObject({
      type: 'AnimatedSprite2D',
      offset: [-8, -16],
      centered: false,
    });
    expect(sprite?.spriteFrames?.initialAnimation).toBe('anim_0_idle_dir_0');
    expect(sprite?.spriteFrames?.initialFrame).toBe(0);
    expect(
      sprite?.spriteFrames?.animations.map((animation) => [
        animation.name,
        animation.textures.length,
        animation.fps,
        animation.loop,
      ]),
    ).toEqual([
      ['anim_0_idle_dir_0', 2, 30, true],
      ['anim_0_idle_dir_5', 1, 60, false],
      ['anim_1_run_dir_0', 3, 60, false],
      ['anim_1_run_dir_5', 2, 30, true],
    ]);
    // Frame scenes instance the same AnimatedSprite2D, so their expectations
    // must describe the child as AnimatedSprite2D too.
    const frame = build.expectations.find(
      (entry) => entry.scenePath === 'res://frames/f_0002.tscn',
    );
    expect(
      frame?.nodes.find((node) => node.path === 'Frame_0002/Layer_0001/Instance_0001/Sprite')
        ?.type,
    ).toBe('AnimatedSprite2D');
  });

  it('keeps Sprite2D for an Active without animation data', () => {
    const build = buildGodotProject(demoIr());
    const scene = text(build.files, 'game/objects/o_0001.tscn');
    expect(scene).toContain('type="Sprite2D"');
    expect(scene).not.toContain('AnimatedSprite2D');
    expect(scene).not.toContain('SpriteFrames');
  });

  it('starts on the first direction with frames and skips empty animations', () => {
    const source = demoIr();
    const patched = {
      ...source,
      definitions: source.definitions.map((definition) =>
        definition.kind === 'active'
          ? {
              ...definition,
              animations: [
                {
                  name: 'empty',
                  directions: [
                    {
                      direction: 0,
                      frames: [],
                      minSpeed: 0,
                      maxSpeed: 0,
                      repeat: 1,
                      repeatFrom: 0,
                    },
                  ],
                },
                {
                  name: 'idle',
                  directions: [
                    {
                      direction: 3,
                      frames: ['image:1'],
                      minSpeed: 50,
                      maxSpeed: 50,
                      repeat: 0,
                      repeatFrom: 0,
                    },
                    {
                      direction: 0,
                      frames: ['image:1'],
                      minSpeed: 100,
                      maxSpeed: 100,
                      repeat: 1,
                      repeatFrom: 0,
                    },
                  ],
                },
              ],
            }
          : definition,
      ),
    };
    const build = buildGodotProject(patched);
    const scene = text(build.files, 'game/objects/o_0001.tscn');
    expect(scene).toContain('animation = &"anim_1_idle_dir_3"');
    expect(scene).toContain('autoplay = &"anim_1_idle_dir_3"');
    const expectation = build.expectations.find(
      (entry) => entry.scenePath === 'res://objects/o_0001.tscn',
    );
    const sprite = expectation?.nodes.find((node) => node.path === 'O_0001/Sprite');
    expect(sprite?.spriteFrames?.initialAnimation).toBe('anim_1_idle_dir_3');
    expect(
      sprite?.spriteFrames?.animations.map((animation) => animation.name),
    ).toEqual(['anim_1_idle_dir_3', 'anim_1_idle_dir_0']);
  });
});
