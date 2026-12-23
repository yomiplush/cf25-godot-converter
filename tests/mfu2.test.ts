import { describe, expect, it } from 'vitest';
import { readMfu2 } from '../src/profiles/mfu2.ts';
import { decodeMfaImage } from '../src/profiles/mfu2-images.ts';
import { mfu2ToConversion } from '../src/profiles/mfu2-ir.ts';
import {
  buildSyntheticEventArea,
  buildSyntheticGlobalEventArea,
  buildSyntheticMfu2,
  syntheticTestJpeg,
} from '../src/profiles/synthetic-mfu2.ts';
import { convertMfu2Document } from '../src/convert/pipeline.ts';
import { readEventBlock, readGlobalEventBlock } from '../src/profiles/mfu2-events.ts';
import { actionName, conditionName } from '../src/profiles/mfu2-event-names.ts';
import { inspectPrefix } from '../src/profiles/detect.ts';
import { issueText } from '../src/report/messages.ts';
import { mfu2EventAreaSetVar, mfu2EventAreaTree } from './helpers.ts';

describe('container identification', () => {
  it('recognises the documented MFU2 magic', () => {
    expect(inspectPrefix(buildSyntheticMfu2()).kind).toBe('mfa');
  });

  it('accepts the legacy MMF2 magic as a supported container', () => {
    const info = inspectPrefix(new TextEncoder().encode('MMF2....'));
    expect(info.kind).toBe('mfa');
  });

  it('ignores a JSON document', () => {
    expect(inspectPrefix(new TextEncoder().encode('  {"a":1}')).kind).toBe('demo-json');
  });
});

describe('readMfu2', () => {
  it('reads the documented header and project settings', () => {
    const read = readMfu2(buildSyntheticMfu2({ name: 'デモ計画', editorBuild: 296 }));
    const project = read.project;
    expect(project).not.toBeNull();
    expect(project?.header.name).toBe('デモ計画');
    expect(project?.header.editorBuild).toBe(296);
    expect(project?.header.language).toBe(1041);
    expect(project?.app.frameRate).toBe(60);
    expect(project?.app.initialLives).toBe(3);
    expect(project?.stage).toBe('complete');
  });

  it('reads ASCII strings when the unicode flag is clear', () => {
    const read = readMfu2(buildSyntheticMfu2({ name: 'ascii name', unicodeStrings: false }));
    expect(read.project?.header.name).toBe('ascii name');
  });

  it('reads legacy MMF2 headers without an LCID or extension Unicode flag', () => {
    const read = readMfu2(
      buildSyntheticMfu2({
        format: 'MMF2',
        unicodeStrings: false,
        name: 'legacy',
        editorVersion: 2,
        editorBuild: 257,
        extensions: [{ fileName: 'Legacy.mfx', name: 'Legacy' }],
      }),
    );
    const project = read.project;
    expect(project?.stage).toBe('complete');
    expect(project?.header.version).toBe(4);
    expect(project?.header.subVersion).toBe(0);
    expect(project?.header.editorVersion).toBe(2);
    expect(project?.header.editorBuild).toBe(257);
    expect(project?.header.language).toBe(0);
    expect(project?.extensions).toEqual([{ handle: 0, name: 'Legacy', fileName: 'Legacy.mfx', subType: '' }]);
    expect(project?.frames).toHaveLength(1);
  });

  it('reads the legacy LCID only from mfaBuild 5 onward', () => {
    const four = readMfu2(buildSyntheticMfu2({ format: 'MMF2', mfaBuild: 4, editorBuild: 257 }));
    const five = readMfu2(buildSyntheticMfu2({ format: 'MMF2', mfaBuild: 5, editorBuild: 257 }));
    expect(four.project?.header.language).toBe(0);
    expect(five.project?.header.language).toBe(1041);
    expect(five.project?.stage).toBe('complete');
  });

  it('reads images with their documented geometry', () => {
    const read = readMfu2(buildSyntheticMfu2({ imageWidth: 16, imageHeight: 8 }));
    const image = read.project?.banks.images[0];
    expect(image?.width).toBe(16);
    expect(image?.height).toBe(8);
    expect(image?.format).toBe(8);
    expect(image?.hotspot).toEqual([4, 6]);
    expect(image?.actionPoint).toEqual([10, 2]);
    expect(image?.decodable).toBe(true);
  });

  it('decodes an uncompressed RGBA8888 image', () => {
    const bytes = buildSyntheticMfu2({ imageWidth: 16, imageHeight: 16 });
    const image = readMfu2(bytes).project?.banks.images[0];
    if (image === undefined) throw new Error('image missing');
    const decoded = decodeMfaImage(bytes, image);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.image.data.length).toBe(16 * 16 * 4);
    expect([...decoded.image.data.subarray(0, 4)]).toEqual([0x2f, 0x6f, 0x4f, 255]);
    // The checker cell is 4x4, so the next cell is the lighter colour.
    expect([...decoded.image.data.subarray(16, 20)]).toEqual([0x8f, 0xd6, 0xa8, 255]);
  });

  it('decodes RLE RGB888 streams, including the two-byte row padding', () => {
    const bytes = buildSyntheticMfu2({
      images: [
        {
          handle: 1,
          width: 2,
          height: 1,
          format: 4,
          flags: 0x01,
          data: Uint8Array.from([2, 10, 20, 30, 0]),
        },
        {
          handle: 2,
          width: 1,
          height: 2,
          format: 4,
          flags: 0x02,
          data: Uint8Array.from([2, 1, 2, 3, 2, 4, 5, 6, 0]),
        },
      ],
    });
    const project = readMfu2(bytes).project;
    const first = project?.banks.images[0];
    const second = project?.banks.images[1];
    if (first === undefined || second === undefined) throw new Error('images missing');
    const firstDecoded = decodeMfaImage(bytes, first);
    expect(firstDecoded.ok).toBe(true);
    if (firstDecoded.ok) {
      expect([...firstDecoded.image.data]).toEqual([10, 20, 30, 255, 10, 20, 30, 255]);
    }
    const secondDecoded = decodeMfaImage(bytes, second);
    expect(secondDecoded.ok).toBe(true);
    if (secondDecoded.ok) {
      expect([...secondDecoded.image.data]).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
    }
  });

  it('decodes a 16-bit RLE image', () => {
    const bytes = buildSyntheticMfu2({
      images: [
        {
          handle: 1,
          width: 2,
          height: 1,
          format: 7,
          flags: 0x01,
          data: Uint8Array.from([2, 0x00, 0xf8, 0]),
        },
      ],
    });
    const image = readMfu2(bytes).project?.banks.images[0];
    if (image === undefined) throw new Error('image missing');
    const decoded = decodeMfaImage(bytes, image);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect([...decoded.image.data]).toEqual([255, 0, 0, 255, 255, 0, 0, 255]);
    }
  });

  it('decodes palette images with the frame palette', () => {
    const bytes = buildSyntheticMfu2({
      images: [
        {
          handle: 1,
          width: 2,
          height: 1,
          format: 3,
          data: Uint8Array.from([0, 1]),
        },
      ],
      frames: [
        {
          name: 'Palette',
          width: 8,
          height: 8,
          background: [0, 0, 0, 255],
          palette: [
            [255, 0, 0],
            [0, 255, 0],
          ],
          layers: [],
        },
      ],
    });
    const project = readMfu2(bytes).project;
    const image = project?.banks.images[0];
    const palette = project?.frames[0]?.palette ?? [];
    if (image === undefined) throw new Error('image missing');
    expect(palette).toEqual([
      [255, 0, 0],
      [0, 255, 0],
    ]);
    const decoded = decodeMfaImage(bytes, image, { palette });
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect([...decoded.image.data]).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);
    }
    expect(decodeMfaImage(bytes, image)).toEqual({ ok: false, reason: 'palette' });
  });

  it('handles 32-bit alpha, separate alpha planes and the tight-pixel/padded-alpha layout', () => {
    const bytes = buildSyntheticMfu2({
      images: [
        {
          handle: 1,
          width: 3,
          height: 1,
          format: 4,
          flags: 0x10,
          data: Uint8Array.from([10, 20, 30, 40, 50, 60, 70, 80, 90, 128, 200, 50, 0]),
        },
        { handle: 2, width: 1, height: 1, format: 8, flags: 0x80, data: Uint8Array.from([1, 2, 3, 4]) },
        { handle: 3, width: 1, height: 1, format: 8, flags: 0x10, data: Uint8Array.from([1, 2, 3, 0, 128]) },
        { handle: 4, width: 1, height: 1, format: 8, flags: 0, data: Uint8Array.from([1, 2, 3, 77]) },
        {
          handle: 5,
          width: 2,
          height: 1,
          format: 4,
          flags: 0x11,
          data: Uint8Array.from([2, 5, 6, 7, 0, 200, 100, 0, 0]),
        },
        {
          handle: 6,
          width: 1,
          height: 1,
          format: 4,
          flags: 0,
          transparentColor: [5, 6, 7, 0],
          data: Uint8Array.from([5, 6, 7]),
        },
      ],
    });
    const project = readMfu2(bytes).project;
    const decode = (index: number): Uint8Array => {
      const image = project?.banks.images[index];
      if (image === undefined) throw new Error(`image ${index} missing`);
      const decoded = decodeMfaImage(bytes, image);
      if (!decoded.ok) throw new Error(decoded.reason);
      return decoded.image.data;
    };
    expect([...decode(0)]).toEqual([
      10, 20, 30, 128,
      40, 50, 60, 200,
      70, 80, 90, 50,
    ]);
    expect([...decode(1)]).toEqual([1, 2, 3, 4]);
    expect([...decode(2)]).toEqual([1, 2, 3, 128]);
    expect([...decode(3)]).toEqual([1, 2, 3, 255]);
    expect([...decode(4)]).toEqual([5, 6, 7, 200, 5, 6, 7, 100]);
    expect([...decode(5)]).toEqual([5, 6, 7, 0]);
  });

  it('reads frames, sizes, backgrounds and layers', () => {
    const read = readMfu2(buildSyntheticMfu2());
    const frame = read.project?.frames[0];
    expect(frame?.name).toBe('ステージ 1');
    expect(frame?.width).toBe(320);
    expect(frame?.height).toBe(240);
    expect(frame?.background).toEqual([24, 28, 36, 255]);
    expect(frame?.layers.map((layer) => layer.name)).toEqual(['背景と個体', 'UI']);
    expect(frame?.layers[1]?.scroll).toEqual([0, 0]);
  });

  it('reads extension records with the 4-byte Unicode flag (build 284 layout)', () => {
    const read = readMfu2(
      buildSyntheticMfu2({
        editorBuild: 284,
        extensions: [
          { fileName: 'kcini.mfx', name: 'Ini', unicode: true },
          { fileName: 'bigbox.mfx', name: 'The Big Box', unicode: false },
        ],
      }),
    );
    expect(read.project?.stage).toBe('complete');
    expect(read.project?.extensions).toEqual([
      { handle: 0, name: 'Ini', fileName: 'kcini.mfx', subType: '' },
      { handle: 1, name: 'The Big Box', fileName: 'bigbox.mfx', subType: '' },
    ]);
    expect(read.project?.frames).toHaveLength(1);
  });

  it('reads the pre-292 empty Unicode field and the 292 Ibs payload', () => {
    for (const editorBuild of [284, 291, 292, 296]) {
      const read = readMfu2(buildSyntheticMfu2({ editorBuild }));
      expect(read.project?.stage).toBe('complete');
      expect(read.project?.frames[0]?.width).toBe(320);
    }
  });

  it('reads frame dimensions above 16,384 instead of rejecting them', () => {
    const read = readMfu2(
      buildSyntheticMfu2({
        frames: [
          {
            name: 'large',
            width: 62400,
            height: 3700,
            background: [0, 0, 0, 255],
            layers: [],
          },
        ],
      }),
    );
    expect(read.project?.stage).toBe('complete');
    expect(read.project?.frames[0]?.width).toBe(62400);
    expect(read.project?.frames[0]?.height).toBe(3700);
  });

  it('reads extension animations before the extension identity and the score, RTF and sub-app loaders', () => {
    const frames = [
      {
        name: 'objects',
        width: 320,
        height: 240,
        background: [0, 0, 0, 255] as const,
        layers: [],
        objects: [
          {
            kind: 'extension' as const,
            handle: 10,
            name: 'Ext',
            animations: [{ name: 'walk', directions: [{ images: [1] }] }],
            extensionName: 'Test',
            fileName: 'Test.mfx',
          },
          { kind: 'score' as const, handle: 11, name: 'Score' },
          { kind: 'formatted-text' as const, handle: 12, name: 'RTF', text: '{\\rtf1 hello}' },
          {
            kind: 'sub-application' as const,
            handle: 13,
            name: 'Sub',
            flags: 0x4000,
            frameHandle: 2,
          },
        ],
      },
    ];
    const read = readMfu2(buildSyntheticMfu2({ frames }));
    const objects = read.project?.frames[0]?.objects;
    expect(objects?.map((object) => object.type)).toEqual([32, 5, 8, 9]);
    expect(objects?.[0]?.imageHandles).toEqual([1]);
    expect(objects?.[0]?.animationNames).toEqual(['walk']);
    expect(objects?.[0]?.directionCount).toBe(1);
  });

  it('finds artwork in later animations when animation 0 has no frames', () => {
    const frames = [
      {
        name: 'objects',
        width: 320,
        height: 240,
        background: [0, 0, 0, 255] as const,
        layers: [],
        objects: [
          {
            kind: 'active' as const,
            handle: 10,
            name: 'Muzzle',
            animations: [
              { name: '', directions: [{ images: [] }] },
              { name: 'shoot', directions: [{ images: [1] }] },
            ],
          },
        ],
      },
    ];
    const bytes = buildSyntheticMfu2({ frames });
    const read = readMfu2(bytes);
    const object = read.project?.frames[0]?.objects[0];
    expect(object?.imageHandles).toEqual([1]);
    expect(object?.animationNames).toEqual(['', 'shoot']);
    expect(object?.directionCount).toBe(2);
    const project = read.project;
    if (project === null) throw new Error('project missing');
    expect(mfu2ToConversion(bytes, project)?.ir.definitions[0]).toMatchObject({
      kind: 'active',
      assetId: 'image:1',
    });
  });

  it('reads every animation and direction, keeps empty ones and deduplicates frame assets', () => {
    const frames = [
      {
        name: 'animated',
        width: 320,
        height: 240,
        background: [0, 0, 0, 255] as const,
        layers: [],
        objects: [
          {
            kind: 'active' as const,
            handle: 10,
            name: 'Hero',
            animations: [
              {
                name: 'idle',
                directions: [
                  {
                    direction: 0,
                    images: [1, 2, 1],
                    minSpeed: 50,
                    maxSpeed: 50,
                    repeat: 0,
                    repeatFrom: 1,
                  },
                  {
                    direction: 3,
                    images: [3],
                    minSpeed: 10,
                    maxSpeed: 20,
                    repeat: 2,
                    repeatFrom: 0,
                  },
                  { direction: 7, images: [], minSpeed: 0, maxSpeed: 0, repeat: 1 },
                ],
              },
              {
                name: 'shoot',
                directions: [
                  { direction: 16, images: [4, 2], minSpeed: 0, maxSpeed: 100, repeat: 1 },
                ],
              },
            ],
          },
        ],
      },
    ];
    const bytes = buildSyntheticMfu2({
      images: [
        { handle: 1, width: 16, height: 16 },
        { handle: 2, width: 8, height: 8 },
        { handle: 3, width: 12, height: 10 },
        { handle: 4, width: 6, height: 6 },
        { handle: 5, width: 32, height: 32 }, // not referenced by any frame
      ],
      frames,
    });
    const read = readMfu2(bytes);
    const object = read.project?.frames[0]?.objects[0];
    expect(object?.animations).toEqual([
      {
        name: 'idle',
        directions: [
          { direction: 0, minSpeed: 50, maxSpeed: 50, repeat: 0, repeatFrom: 1, frames: [1, 2, 1] },
          { direction: 3, minSpeed: 10, maxSpeed: 20, repeat: 2, repeatFrom: 0, frames: [3] },
          { direction: 7, minSpeed: 0, maxSpeed: 0, repeat: 1, repeatFrom: 0, frames: [] },
        ],
      },
      {
        name: 'shoot',
        directions: [
          { direction: 16, minSpeed: 0, maxSpeed: 100, repeat: 1, repeatFrom: 0, frames: [4, 2] },
        ],
      },
    ]);
    expect(object?.imageHandles).toEqual([1, 2, 1]);
    const project = read.project;
    if (project === null) throw new Error('project missing');
    const conversion = mfu2ToConversion(bytes, project);
    expect(conversion).not.toBeNull();
    if (conversion === null) return;
    // Four handles are used (2 appears in two directions); handle 5 is unused.
    expect(conversion.ir.assets.map((asset) => asset.id)).toEqual([
      'image:1',
      'image:2',
      'image:3',
      'image:4',
    ]);
    expect(conversion.images.size).toBe(4);
    const definition = conversion.ir.definitions[0];
    expect(definition?.kind).toBe('active');
    if (definition?.kind !== 'active') return;
    expect(definition.assetId).toBe('image:1');
    expect(definition.animations).toEqual([
      {
        name: 'idle',
        directions: [
          {
            direction: 0,
            frames: ['image:1', 'image:2', 'image:1'],
            minSpeed: 50,
            maxSpeed: 50,
            repeat: 0,
            repeatFrom: 1,
          },
          {
            direction: 3,
            frames: ['image:3'],
            minSpeed: 10,
            maxSpeed: 20,
            repeat: 2,
            repeatFrom: 0,
          },
          { direction: 7, frames: [], minSpeed: 0, maxSpeed: 0, repeat: 1, repeatFrom: 0 },
        ],
      },
      {
        name: 'shoot',
        directions: [
          {
            direction: 16,
            frames: ['image:4', 'image:2'],
            minSpeed: 0,
            maxSpeed: 100,
            repeat: 1,
            repeatFrom: 0,
          },
        ],
      },
    ]);
  });

  it('clamps invalid animation values and skips directions outside 0..31 with warnings', () => {
    const frames = [
      {
        name: 'edge',
        width: 320,
        height: 240,
        background: [0, 0, 0, 255] as const,
        layers: [],
        objects: [
          {
            kind: 'active' as const,
            handle: 10,
            name: 'Odd',
            animations: [
              {
                name: 'speed',
                directions: [
                  {
                    direction: 0,
                    images: [1, 99, 1],
                    minSpeed: 250,
                    maxSpeed: -5,
                    repeat: -2,
                    repeatFrom: 20,
                  },
                  { direction: 40, images: [1] },
                ],
              },
            ],
          },
        ],
      },
    ];
    const bytes = buildSyntheticMfu2({
      images: [{ handle: 1, width: 16, height: 16 }],
      frames,
    });
    const read = readMfu2(bytes);
    const project = read.project;
    if (project === null) throw new Error('project missing');
    const conversion = mfu2ToConversion(bytes, project);
    if (conversion === null) throw new Error('conversion missing');
    const definition = conversion.ir.definitions[0];
    if (definition?.kind !== 'active') throw new Error('active definition missing');
    // Speed 250/-5 clamps to 100/0, repeat -2 becomes "loop forever",
    // repeatFrom 20 clamps to the last surviving frame, and direction 40 is
    // dropped. Handle 99 is unresolved and skipped, but the valid frames stay.
    expect(definition.animations?.[0]?.directions).toEqual([
      {
        direction: 0,
        frames: ['image:1', 'image:1'],
        minSpeed: 100,
        maxSpeed: 0,
        repeat: 0,
        repeatFrom: 1,
      },
    ]);
    const codes = conversion.issues.map((entry) => entry.code);
    expect(codes).toContain('W_APPROXIMATE');
    expect(codes).toContain('W_UNSUPPORTED_ELEMENT');
    expect(codes).toContain('E_UNRESOLVED_REFERENCE');
    expect(conversion.ir.assets.map((asset) => asset.id)).toEqual(['image:1']);
  });

  it('converts a build-284 project with extension records', async () => {
    const outcome = await convertMfu2Document(
      buildSyntheticMfu2({
        editorBuild: 284,
        extensions: [
          { fileName: 'kcini.mfx', name: 'Ini', unicode: true },
          { fileName: 'bigbox.mfx', name: 'The Big Box', unicode: false },
        ],
      }),
      { demo: false },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.counts.frames).toBe(1);
    expect(outcome.issues.some((entry) => entry.code === 'E_LIMIT_EXCEEDED')).toBe(false);
  });

  it('reads global values', () => {
    const read = readMfu2(
      buildSyntheticMfu2({
        globalValues: [
          { name: 'スコア', type: 0, value: 42 },
          { name: '名前', type: 2, value: 'ゆに' },
        ],
      }),
    );
    expect(read.project?.globals.values).toEqual([
      { name: 'スコア', kind: 'int', value: 42 },
      { name: '名前', kind: 'string', value: 'ゆに' },
    ]);
  });

  it('walks the event blocks through EvOb and reads the object table', () => {
    const bytes = buildSyntheticMfu2({
      frames: [
        {
          name: 'events',
          width: 320,
          height: 240,
          background: [0, 0, 0, 255] as const,
          layers: [],
          eventsBytes: mfu2EventAreaSetVar(),
        },
      ],
    });
    const project = readMfu2(bytes).project;
    const frame = project?.frames[0];
    expect(frame?.eventsRead).toBe(true);
    expect(frame?.events).toHaveLength(1);
    expect(frame?.eventObjects).toEqual([
      {
        handle: 0,
        objectType: 1,
        itemType: 2,
        name: 'Logic',
        typeName: 'sprite',
        frameHandle: 1,
        instanceHandle: 0,
      },
    ]);
  });

  it('reports events with a dedicated warning only when a frame has event data', () => {
    const empty = readMfu2(buildSyntheticMfu2());
    expect(empty.issues.map((entry) => entry.code)).not.toContain('W_EVENTS_NOT_EXECUTED');
    expect(empty.issues.map((entry) => entry.code)).not.toContain('W_UNSUPPORTED_ELEMENT');
    // This synthetic file ends exactly where the documented frame prefix ends,
    // so there is nothing left over to report.
    expect(empty.project?.unparsed).toBeNull();

    const bytes = buildSyntheticMfu2({
      frames: [
        {
          name: 'events',
          width: 320,
          height: 240,
          background: [0, 0, 0, 255] as const,
          layers: [],
          eventsBytes: new Uint8Array([0, 0, 0, 0]),
        },
      ],
    });
    const project = readMfu2(bytes).project;
    const warning = project?.issues.find((entry) => entry.code === 'W_EVENTS_NOT_EXECUTED');
    expect(warning?.params?.['count']).toBe(1);
    expect(project?.issues.map((entry) => entry.code)).toEqual(['W_EVENTS_NOT_EXECUTED']);
    expect(issueText(warning!, 'en')).toContain('game/custom/events/');
    expect(issueText(warning!, 'en')).toContain('not executed');
  });

  it('reports leftover bytes when the file continues past the documented part', () => {
    const base = buildSyntheticMfu2();
    const bytes = new Uint8Array(base.length + 32);
    bytes.set(base);
    const project = readMfu2(bytes).project;
    expect(project?.unparsed).toEqual({
      offset: base.length,
      length: 32,
      reason: 'events and frame chunks (not parsed)',
    });
  });

  it('handles several frames', () => {
    const frames = [
      { name: 'A', width: 320, height: 240, background: [0, 0, 0, 255] as const, layers: [] },
      {
        name: 'B',
        width: 640,
        height: 480,
        background: [10, 20, 30, 255] as const,
        layers: [{ name: 'L', flags: 0x08, scroll: [1, 1] as const }],
      },
    ];
    const read = readMfu2(buildSyntheticMfu2({ frames }));
    expect(read.project?.frames.map((frame) => frame.name)).toEqual(['A', 'B']);
    expect(read.project?.frames[1]?.width).toBe(640);
    expect(read.project?.frames[1]?.layers[0]?.hiddenAtStart).toBe(true);
  });

  it('never throws on truncated input, and says where it stopped', () => {
    const bytes = buildSyntheticMfu2();
    for (const length of [0, 1, 3, 4, 8, 24, 100, 400, 1200, bytes.length - 1]) {
      const read = readMfu2(bytes.subarray(0, length));
      if (length < 4) {
        expect(read.project).toBeNull();
      } else if (read.project !== null) {
        expect(['header', 'preview', 'banks', 'project', 'installer', 'globals', 'extensions', 'qualifiers', 'frames']).toContain(
          read.project.stage,
        );
      }
    }
  });

  it('rejects a corrupted bank header instead of resynchronising', () => {
    const bytes = buildSyntheticMfu2();
    const text = new TextEncoder().encode('APMS');
    const index = findBytes(bytes, text);
    expect(index).toBeGreaterThan(0);
    bytes[index] = 0x58;
    const read = readMfu2(bytes);
    expect(read.issues.map((entry) => entry.code)).toContain('E_PROFILE_UNKNOWN');
  });
});

describe('mfu2ToConversion', () => {
  it('keeps frames, per-frame sizes, backgrounds and layers', () => {
    const bytes = buildSyntheticMfu2();
    const project = readMfu2(bytes).project;
    if (project === null) throw new Error('project missing');
    const ir = mfu2ToConversion(bytes, project)?.ir;
    expect(ir?.frames).toHaveLength(1);
    expect(ir?.frames[0]?.size).toEqual({ width: 320, height: 240 });
    expect(ir?.frames[0]?.background).toEqual([24, 28, 36]);
    expect(ir?.frames[0]?.layers[0]?.visible).toBe(true);
    // Objects are not reachable yet, and the IR says so by being empty.
    expect(ir?.definitions).toEqual([]);
    expect(ir?.instances).toEqual([]);
  });

  it('turns an active with no animation frames into a placeholder and keeps its placement', () => {
    const bytes = buildSyntheticMfu2({
      frames: [
        {
          name: 'A',
          width: 320,
          height: 240,
          background: [0, 0, 0, 255] as const,
          layers: [{ name: 'L', flags: 0x01, scroll: [1, 1] as const }],
          objects: [{ kind: 'active' as const, handle: 1, name: 'LogicActive' }],
          instances: [{ objectHandle: 1, x: 12, y: 34 }],
        },
      ],
    });
    const project = readMfu2(bytes).project;
    if (project === null) throw new Error('project missing');
    const conversion = mfu2ToConversion(bytes, project);
    expect(conversion?.ir.definitions).toEqual([
      {
        id: 'frame:1/object:1',
        kind: 'empty',
        name: 'LogicActive',
        sourceType: 'active',
        collision: 'fine',
      },
    ]);
    expect(conversion?.ir.instances).toHaveLength(1);
    expect(conversion?.ir.instances[0]?.position).toEqual([12, 34]);
    const warning = conversion?.issues.find((entry) => entry.code === 'I_PLACEHOLDER_OBJECTS');
    expect(warning?.params).toEqual({ count: 1, instances: 1 });
    expect(conversion?.issues.map((entry) => entry.code)).not.toContain('W_UNSUPPORTED_ELEMENT');
  });

  it('turns an extension without images into a placeholder', () => {
    const bytes = buildSyntheticMfu2({
      frames: [
        {
          name: 'A',
          width: 320,
          height: 240,
          background: [0, 0, 0, 255] as const,
          layers: [{ name: 'L', flags: 0x01, scroll: [1, 1] as const }],
          objects: [{ kind: 'extension' as const, handle: 1, name: 'Ini' }],
          instances: [{ objectHandle: 1, x: 5, y: 6 }],
        },
      ],
    });
    const project = readMfu2(bytes).project;
    if (project === null) throw new Error('project missing');
    const conversion = mfu2ToConversion(bytes, project);
    expect(conversion?.ir.definitions[0]).toMatchObject({
      id: 'frame:1/object:1',
      kind: 'empty',
      name: 'Ini',
      sourceType: 'type-32',
    });
    expect(conversion?.ir.instances).toHaveLength(1);
    const warning = conversion?.issues.find((entry) => entry.code === 'I_PLACEHOLDER_OBJECTS');
    expect(warning?.params).toEqual({ count: 1, instances: 1 });
  });

  it('turns a Score object into a Label with the project initial score', () => {
    const bytes = buildSyntheticMfu2({
      initialScore: 42,
      frames: [
        {
          name: 'A',
          width: 320,
          height: 240,
          background: [0, 0, 0, 255] as const,
          layers: [],
          objects: [{ kind: 'score' as const, handle: 1, name: 'Score', player: 2 }],
        },
      ],
    });
    const project = readMfu2(bytes).project;
    if (project === null) throw new Error('project missing');
    expect(project.frames[0]?.objects[0]?.player).toBe(2);
    const conversion = mfu2ToConversion(bytes, project);
    expect(conversion?.ir.definitions[0]).toMatchObject({
      kind: 'text',
      text: '42',
      sourceType: 'score',
      initialValue: 42,
      player: 2,
    });
    expect(conversion?.issues.some((entry) => entry.code === 'W_UNSUPPORTED_ELEMENT')).toBe(false);
    expect(conversion?.issues.map((entry) => entry.code)).not.toContain('I_PLACEHOLDER_OBJECTS');
  });

  it('reads and emits Q&A, formatted text, sub-applications and quick-backdrop fills', () => {
    const rtf =
      '{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0\\fnil Arial;}}\\fs24 Hello \\b bold\\b0  world}';
    const bytes = buildSyntheticMfu2({
      fonts: [{ handle: 1, faceName: 'QuestionFace', height: -22, weight: 400 }],
      frames: [
        {
          name: 'A',
          width: 320,
          height: 240,
          background: [0, 0, 0, 255] as const,
          layers: [],
          objects: [
            {
              kind: 'question-answer' as const,
              handle: 4,
              name: 'Quiz',
              question: 'Pick one',
              answers: ['Left', 'Right'],
              width: 200,
              height: 100,
              fontHandle: 1,
              answerFontHandle: 1,
              color: [255, 255, 0] as const,
              answerColor: [0, 255, 255] as const,
              flags: 0x001,
            },
            {
              kind: 'formatted-text' as const,
              handle: 8,
              name: 'RTF',
              text: rtf,
              width: 140,
              height: 40,
              color: [255, 255, 255] as const,
            },
            {
              kind: 'sub-application' as const,
              handle: 9,
              name: 'Sub',
              path: 'child.mfa',
              width: 120,
              height: 60,
            },
            {
              kind: 'quick-backdrop' as const,
              handle: 0,
              name: 'Solid',
              width: 32,
              height: 16,
              shape: 2,
              fillType: 1,
              color1: 0xff0000ff,
            },
            {
              kind: 'quick-backdrop' as const,
              handle: 1,
              name: 'Gradient',
              width: 20,
              height: 10,
              shape: 2,
              fillType: 2,
              color1: 0xff0000ff,
              color2: 0x0000ff00,
            },
          ],
        },
      ],
    });
    const project = readMfu2(bytes).project;
    if (project === null) throw new Error('project missing');
    const objects = project.frames[0]?.objects ?? [];
    expect(objects[0]).toMatchObject({
      type: 4,
      text: 'Pick one',
      textColor: [255, 255, 0],
      fontHandle: 1,
      textFlags: 0x001,
    });
    expect(objects[0]?.answers).toHaveLength(2);
    expect(objects[0]?.answers?.[0]).toMatchObject({
      text: 'Left',
      color: [0, 255, 255],
      fontHandle: 1,
    });
    expect(objects[1]).toMatchObject({
      type: 8,
      rtf,
      textColor: [255, 255, 255],
      textSize: [140, 40],
    });
    expect(objects[2]?.subApplication).toMatchObject({ width: 120, height: 60 });
    expect(objects[3]?.quickBackdrop).toMatchObject({
      width: 32,
      height: 16,
      shape: 2,
      fillType: 1,
      color1: 0xff0000ff,
    });

    const conversion = mfu2ToConversion(bytes, project);
    const definitions = conversion?.ir.definitions ?? [];
    const qna = definitions.find((definition) => definition.name === 'Quiz');
    expect(qna).toMatchObject({
      kind: 'text',
      text: 'Pick one',
      alignment: 'center',
      verticalAlignment: 'top',
      sourceType: 'question-answer',
    });
    if (qna?.kind === 'text') {
      expect(qna.font).toMatchObject({ face: 'QuestionFace', size: 22, weight: 400 });
      expect(qna.answers).toHaveLength(2);
      expect(qna.answers?.[0]).toMatchObject({
        text: 'Left',
        color: [0, 255, 255],
        fontSize: 22,
      });
    }
    const formatted = definitions.find((definition) => definition.name === 'RTF');
    expect(formatted).toMatchObject({
      kind: 'text',
      text: 'Hello bold world',
      font: { face: 'Arial', size: 12, weight: 400 },
      sourceType: 'formatted-text',
    });
    const sub = definitions.find((definition) => definition.name === 'Sub');
    expect(sub).toMatchObject({
      kind: 'text',
      text: '[Sub-Application]',
      sourceType: 'sub-application',
    });
    const solid = definitions.find((definition) => definition.name === 'Solid');
    expect(solid).toMatchObject({
      kind: 'empty',
      rectangle: { width: 32, height: 16, color: [255, 0, 0], gradient: false },
    });
    const gradient = definitions.find((definition) => definition.name === 'Gradient');
    expect(gradient).toMatchObject({
      kind: 'empty',
      rectangle: {
        width: 20,
        height: 10,
        color: [255, 0, 0],
        color2: [0, 255, 0],
        gradient: true,
      },
    });
    const effects = (conversion?.issues ?? [])
      .filter((entry) => entry.code === 'W_APPROXIMATE')
      .map((entry) => entry.params?.['effect']);
    expect(effects).toEqual(
      expect.arrayContaining([
        'rtf-formatting',
        'sub-application-placeholder',
        'quick-backdrop-gradient',
      ]),
    );
    expect(conversion?.issues.map((entry) => entry.code)).not.toContain('W_UNSUPPORTED_ELEMENT');
    expect(conversion?.issues.map((entry) => entry.code)).not.toContain('I_PLACEHOLDER_OBJECTS');
  });

  it('reads frame transitions, title flags, player controls and Q&A answer flags', () => {
    const bytes = buildSyntheticMfu2({
      frames: [
        {
          name: 'Fade',
          width: 320,
          height: 240,
          background: [0, 0, 0, 255],
          layers: [{ name: 'L', flags: 0x01, scroll: [1, 1] }],
          flags: 0x0008,
          fadeIn: {
            dllName: 'cctrans.dll',
            moduleName: 'Fade',
            moduleId: 'FADE',
            duration: 500,
            flags: 1,
            color: [10, 20, 30, 0],
          },
          fadeOut: { duration: 250, flags: 1, color: [1, 2, 3, 255] },
          objects: [
            {
              kind: 'question-answer',
              handle: 1,
              name: 'Quiz',
              question: 'Pick one',
              answers: ['Right', 'Wrong'],
              answerFlags: [0x0100, 0],
            },
          ],
          instances: [{ objectHandle: 1, x: 10, y: 10 }],
        },
      ],
    });
    const read = readMfu2(bytes);
    const project = read.project;
    expect(project).not.toBeNull();
    const frame = project?.frames[0];
    expect(frame?.fadeIn).toMatchObject({
      dllName: 'cctrans.dll',
      moduleName: 'Fade',
      moduleId: 'FADE',
      duration: 500,
      flags: 1,
      color: [10, 20, 30, 0],
    });
    expect(frame?.fadeOut).toMatchObject({ duration: 250, color: [1, 2, 3, 255] });
    expect(frame?.flags).toBe(0x0008);
    expect(project?.playerControls).toHaveLength(4);
    expect(project?.playerControls[0]?.keys).toHaveLength(8);
    const qna = frame?.objects.find((object) => object.type === 4);
    expect(qna?.answers?.map((answer) => answer.flags)).toEqual([0x0100, 0]);

    const conversion = project === null || project === undefined ? null : mfu2ToConversion(bytes, project);
    const irFrame = conversion?.ir.frames[0];
    expect(irFrame?.fadeIn).toEqual({
      dllName: 'cctrans.dll',
      moduleName: 'Fade',
      moduleId: 'FADE',
      durationMs: 500,
      flags: 1,
      color: [10, 20, 30, 0],
      dataSize: 0,
    });
    expect(irFrame?.showTitleInWindow).toBe(true);
    const qnaDefinition = conversion?.ir.definitions.find((definition) => definition.name === 'Quiz');
    expect(qnaDefinition).toMatchObject({ kind: 'text', sourceType: 'question-answer' });
    if (qnaDefinition?.kind === 'text') {
      expect(qnaDefinition.answers?.map((answer) => answer.correct)).toEqual([true, false]);
    }
    expect(conversion?.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'W_APPROXIMATE',
          params: expect.objectContaining({ effect: 'frame-transition-color-fade' }),
        }),
      ]),
    );
  });

  it('passes JPEG image records through for Godot to import', () => {
    const jpeg = syntheticTestJpeg();
    const bytes = buildSyntheticMfu2({
      images: [{ handle: 1, width: 4, height: 4, format: 5, data: jpeg }],
      frames: [
        {
          name: 'J',
          width: 8,
          height: 8,
          background: [0, 0, 0, 255] as const,
          layers: [{ name: 'L', flags: 0x01, scroll: [1, 1] }],
          objects: [
            {
              kind: 'active' as const,
              handle: 1,
              name: 'Photo',
              animations: [{ name: 'a', directions: [{ images: [1] }] }],
            },
          ],
        },
      ],
    });
    const project = readMfu2(bytes).project;
    if (project === null) throw new Error('project missing');
    expect(project.banks.images[0]?.decodable).toBe(true);
    const conversion = mfu2ToConversion(bytes, project);
    const asset = conversion?.ir.assets.find((entry) => entry.id === 'image:1');
    expect(asset).toMatchObject({
      kind: 'image',
      width: 4,
      height: 4,
      source: { kind: 'encoded', format: 'jpeg', extension: 'jpg', mediaType: 'image/jpeg' },
    });
    expect(conversion?.images.has('image:1')).toBe(false);
    const encoded = conversion?.encodedImages.get('image:1');
    expect(encoded?.extension).toBe('jpg');
    expect(encoded?.data.length).toBe(jpeg.length);
    expect(encoded?.data[0]).toBe(0xff);
    expect(encoded?.data[1]).toBe(0xd8);
  });

  it('resolves palette images through the frame palette and reports RLEW as approximate', () => {
    const bytes = buildSyntheticMfu2({
      images: [
        { handle: 1, width: 2, height: 1, format: 3, data: Uint8Array.from([0, 1]) },
        {
          handle: 2,
          width: 2,
          height: 1,
          format: 4,
          flags: 0x02,
          data: Uint8Array.from([2, 10, 20, 30, 0]),
        },
      ],
      frames: [
        {
          name: 'P',
          width: 8,
          height: 8,
          background: [0, 0, 0, 255] as const,
          palette: [
            [255, 0, 0],
            [0, 255, 0],
          ],
          layers: [{ name: 'L', flags: 0x01, scroll: [1, 1] }],
          objects: [
            {
              kind: 'active' as const,
              handle: 1,
              name: 'Pal',
              animations: [{ name: 'a', directions: [{ images: [1] }] }],
            },
            {
              kind: 'active' as const,
              handle: 2,
              name: 'Rle',
              animations: [{ name: 'a', directions: [{ images: [2] }] }],
            },
          ],
        },
      ],
    });
    const project = readMfu2(bytes).project;
    if (project === null) throw new Error('project missing');
    const conversion = mfu2ToConversion(bytes, project);
    const paletteImage = conversion?.images.get('image:1');
    expect(paletteImage).toBeDefined();
    expect([...(paletteImage?.data ?? [])]).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);
    const warning = conversion?.issues.find(
      (entry) => entry.code === 'W_APPROXIMATE' && entry.params?.['effect'] === 'rle-variant-0x2',
    );
    expect(warning).toBeDefined();
  });

  it('reports undocumented object type ids instead of guessing', () => {
    for (const type of [10, 11, 31]) {
      const bytes = buildSyntheticMfu2({
        frames: [
          {
            name: 'U',
            width: 8,
            height: 8,
            background: [0, 0, 0, 255] as const,
            layers: [],
            objects: [{ kind: 'unknown' as const, type, handle: 1, name: 'Future' }],
          },
        ],
      });
      const read = readMfu2(bytes);
      const issue = read.issues.find((entry) => entry.code === 'E_PROFILE_UNKNOWN');
      expect(issue?.params?.['reason']).toContain('undocumented object type');
      expect(read.project?.stage).not.toBe('complete');
    }
  });
});

function findBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let index = 0; index + needle.length <= haystack.length; index += 1) {
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[index + offset] !== needle[offset]) continue outer;
    }
    return index;
  }
  return -1;
}

describe('readEventBlock', () => {
  function eventBlock(): Uint8Array {
    const condition = 16;
    const action = 14;
    const eventSize = 14 + condition + action;
    const buffer = new Uint8Array(4 + 8 + eventSize);
    const view = new DataView(buffer.buffer);
    buffer.set([0x06, 0x04, 0x00, 0x00], 0);
    buffer.set([0x45, 0x76, 0x74, 0x73], 4); // Evts
    view.setUint32(8, eventSize, true);
    const start = 12;
    view.setInt16(start, -eventSize, true);
    buffer[start + 2] = 1; // conditions
    buffer[start + 3] = 1; // actions
    view.setUint16(start + 4, 0, true);
    const condStart = start + 14;
    view.setUint16(condStart, condition, true);
    view.setInt16(condStart + 2, -1, true);
    view.setInt16(condStart + 4, -11, true); // ENDGROUP
    buffer[condStart + 12] = 1; // parameter count
    const actionStart = condStart + condition;
    view.setUint16(actionStart, action, true);
    view.setInt16(actionStart + 2, -1, true);
    view.setInt16(actionStart + 4, 3, true);
    buffer[actionStart + 12] = 2;
    return buffer;
  }

  function parameterRecord(code: number, payload: Uint8Array): Uint8Array {
    const record = new Uint8Array(4 + payload.length);
    const view = new DataView(record.buffer);
    view.setUint16(0, record.length, true);
    view.setUint16(2, code, true);
    record.set(payload, 4);
    return record;
  }

  function longExpression(value: number): Uint8Array {
    const expression = new Uint8Array(10);
    const view = new DataView(expression.buffer);
    view.setInt16(0, -1, true);
    view.setInt16(2, 0, true);
    view.setUint16(4, 10, true);
    view.setInt32(6, value, true);
    return expression;
  }

  function expressionParameter(
    code: number,
    comparison: number,
    ...expressions: readonly Uint8Array[]
  ): Uint8Array {
    const length = 2 + expressions.reduce((sum, expression) => sum + expression.length, 0) + 4;
    const payload = new Uint8Array(length);
    const view = new DataView(payload.buffer);
    view.setInt16(0, comparison, true);
    let cursor = 2;
    for (const expression of expressions) {
      payload.set(expression, cursor);
      cursor += expression.length;
    }
    return parameterRecord(code, payload); // trailing 4 bytes are the (0, 0) terminator
  }

  function eventBlockWithTails(conditionTail: Uint8Array, actionTail: Uint8Array): Uint8Array {
    const condition = 16 + conditionTail.length;
    const action = 14 + actionTail.length;
    const eventSize = 14 + condition + action;
    const buffer = new Uint8Array(4 + 8 + eventSize);
    const view = new DataView(buffer.buffer);
    buffer.set([0x06, 0x04, 0x00, 0x00], 0);
    buffer.set([0x45, 0x76, 0x74, 0x73], 4); // Evts
    view.setUint32(8, eventSize, true);
    const start = 12;
    view.setInt16(start, -eventSize, true);
    buffer[start + 2] = 1; // conditions
    buffer[start + 3] = 1; // actions
    view.setUint16(start + 4, 0, true);
    const condStart = start + 14;
    view.setUint16(condStart, condition, true);
    view.setInt16(condStart + 2, -1, true);
    view.setInt16(condStart + 4, -11, true); // ENDGROUP
    buffer[condStart + 12] = 1; // parameter count
    buffer.set(conditionTail, condStart + 16);
    const actionStart = condStart + condition;
    view.setUint16(actionStart, action, true);
    view.setInt16(actionStart + 2, -1, true);
    view.setInt16(actionStart + 4, 3, true);
    buffer[actionStart + 12] = 1;
    buffer.set(actionTail, actionStart + 14);
    return buffer;
  }

  it('reads event nesting levels and OR/ONLOOP conditions from the Evts stream', () => {
    const buffer = mfu2EventAreaTree();
    const result = readEventBlock(buffer, 0, buffer.length);
    expect(result.truncated).toBe(false);
    expect(result.events.map((event) => event.level)).toEqual([0, 1, 0]);
    expect(result.events.map((event) => event.conditions.map((condition) => condition.id))).toEqual([
      [-1],
      [-1, -25, -16],
      [-1],
    ]);
    expect(result.events[1]?.conditions[2]?.parameters).toEqual([
      {
        code: 45,
        comparison: 0,
        expressions: [{ objectType: -1, id: 3, dataSize: 16, value: 'TEST' }],
      },
    ]);
  });

  it('reads tags and event identifiers without decoding parameters', () => {
    const buffer = eventBlock();
    const result = readEventBlock(buffer, 0, buffer.length);
    expect(result.tags).toEqual(['Evts']);
    expect(result.truncated).toBe(false);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]?.conditions[0]).toEqual({
      objectType: -1,
      id: -11,
      flags: 0,
      parameterCount: 1,
    });
    expect(result.events[0]?.actions[0]).toMatchObject({ objectType: -1, id: 3, parameterCount: 2 });
  });

  it('decodes CExpression identifiers and integer literals', () => {
    const activeExpression = new Uint8Array(10);
    const activeView = new DataView(activeExpression.buffer);
    activeView.setInt16(0, 2, true);
    activeView.setInt16(2, 11, true);
    activeView.setUint16(4, 10, true);
    activeView.setUint16(6, 5, true); // objectInfo
    activeView.setUint16(8, 6, true); // objectInfoList

    const buffer = eventBlockWithTails(
      expressionParameter(23, 3, longExpression(42)),
      expressionParameter(22, 0, longExpression(7), activeExpression),
    );
    const result = readEventBlock(buffer, 0, buffer.length);
    expect(result.events[0]?.conditions[0]?.parameters).toEqual([
      {
        code: 23,
        comparison: 3,
        expressions: [{ objectType: -1, id: 0, dataSize: 10, value: 42 }],
      },
    ]);
    expect(result.events[0]?.conditions[0]?.parametersTruncated).toBe(false);
    expect(result.events[0]?.actions[0]?.parameters).toEqual([
      {
        code: 22,
        comparison: 0,
        expressions: [
          { objectType: -1, id: 0, dataSize: 10, value: 7 },
          { objectType: 2, id: 11, dataSize: 10, objectInfo: 5, objectInfoList: 6 },
        ],
      },
    ]);
    expect(result.events[0]?.actions[0]?.parametersTruncated).toBe(false);
  });

  it('stops cleanly when an expression runs past its parameter', () => {
    const broken = longExpression(1);
    new DataView(broken.buffer).setUint16(4, 100, true); // dataSize past the parameter
    const buffer = eventBlockWithTails(
      expressionParameter(23, 0, broken),
      expressionParameter(22, 0, longExpression(7)),
    );
    const result = readEventBlock(buffer, 0, buffer.length);
    expect(result.events[0]?.conditions[0]).toMatchObject({
      objectType: -1,
      id: -11,
      parametersTruncated: true,
      parameters: [{ code: 23, comparison: 0, expressions: [] }],
    });
  });

  it('stops instead of guessing when a record runs past the block', () => {
    const buffer = eventBlock();
    const view = new DataView(buffer.buffer);
    view.setUint32(8, 4, true); // claim four bytes, not enough for one event
    const result = readEventBlock(buffer, 0, buffer.length);
    expect(result.events).toHaveLength(0);
    expect(result.truncated).toBe(true);
  });

  it('reads the EvOb table that maps event handles to frame objects', () => {
    const buffer = mfu2EventAreaSetVar();
    const result = readEventBlock(buffer, 0, buffer.length);
    expect(result.truncated).toBe(false);
    expect(result.tags).toEqual(['Evts', 'EvOb']);
    expect(result.eventObjects).toEqual([
      {
        handle: 0,
        objectType: 1,
        itemType: 2,
        name: 'Logic',
        typeName: 'sprite',
        frameHandle: 1,
        instanceHandle: 0,
      },
    ]);
  });

  it('decodes group, position and create parameter payloads', () => {
    const groupPayload = new Uint8Array(4);
    const groupView = new DataView(groupPayload.buffer);
    groupView.setUint16(0, 1, true);
    groupView.setUint16(2, 7, true);
    const createPayload = new Uint8Array(26);
    const createView = new DataView(createPayload.buffer);
    createView.setUint16(0, 5, true); // parent
    createView.setInt16(4, 10, true); // x
    createView.setInt16(6, 20, true); // y
    createView.setUint16(22, 7, true); // object instances
    createView.setUint16(24, 9, true); // object info
    const buffer = eventBlockWithTails(
      parameterRecord(38, groupPayload),
      parameterRecord(9, createPayload),
    );
    const result = readEventBlock(buffer, 0, buffer.length);
    expect(result.events[0]?.conditions[0]?.parameters).toEqual([
      { code: 38, group: { flags: 1, id: 7 } },
    ]);
    const parameter = result.events[0]?.actions[0]?.parameters?.[0];
    expect(parameter?.create).toMatchObject({ objectInstances: 7, objectInfo: 9 });
    expect(parameter?.position).toMatchObject({ objectInfoParent: 5, x: 10, y: 20 });
  });

  it('decodes double and string expression literals', () => {
    function doubleExpression(value: number): Uint8Array {
      const expression = new Uint8Array(14);
      const view = new DataView(expression.buffer);
      view.setInt16(0, -1, true);
      view.setInt16(2, 23, true);
      view.setUint16(4, 14, true);
      view.setFloat64(6, value, true);
      return expression;
    }
    function stringExpression(text: string): Uint8Array {
      const expression = new Uint8Array(6 + (text.length + 1) * 2);
      const view = new DataView(expression.buffer);
      view.setInt16(0, -1, true);
      view.setInt16(2, 3, true);
      view.setUint16(4, expression.length, true);
      for (const [index, character] of [...text].entries()) {
        view.setUint16(6 + index * 2, character.charCodeAt(0), true);
      }
      return expression;
    }
    const buffer = eventBlockWithTails(
      parameterRecord(38, new Uint8Array(4)),
      expressionParameter(22, 0, doubleExpression(0.25), stringExpression('hi')),
    );
    const result = readEventBlock(buffer, 0, buffer.length);
    expect(result.events[0]?.actions[0]?.parameters).toEqual([
      {
        code: 22,
        comparison: 0,
        expressions: [
          { objectType: -1, id: 23, dataSize: 14, value: 0.25 },
          { objectType: -1, id: 3, dataSize: 12, value: 'hi' },
        ],
      },
    ]);
  });
});

describe('event name table', () => {
  it('names the documented built-in conditions and actions', () => {
    expect(conditionName(-1, -1)).toBe('ALWAYS');
    expect(conditionName(-1, -3)).toBe('COMPARE');
    expect(actionName(-1, 0)).toBe('SKIP');
    expect(actionName(-3, 7)).toBe('CDISPLAY');
  });

  it('names documented Active actions and leaves unknown object-specific ids numeric', () => {
    expect(actionName(2, 2)).toBe('EXTSETX');
    expect(actionName(2, 17)).toBe('EXTFORCEANIM');
    expect(actionName(2, 40)).toBe('EXTFORCEFRAME');
    expect(conditionName(2, -17)).toBeNull();
    expect(conditionName(-1, -9999)).toBeNull();
    expect(actionName(999, 999)).toBeNull();
  });
});

describe('event qualifiers and backdrop obstacle metadata', () => {
  function qualifierProject(): Uint8Array {
    return buildSyntheticMfu2({
      images: [{ handle: 1, width: 16, height: 16 }],
      frames: [
        {
          name: 'Q',
          width: 64,
          height: 64,
          background: [0, 0, 0, 255] as const,
          layers: [{ name: 'L', flags: 0x01, scroll: [1, 1] as const }],
          objects: [
            {
              kind: 'active',
              handle: 1,
              name: 'A',
              qualifiers: [7],
              animations: [{ name: 'a', directions: [{ images: [1] }] }],
            },
            {
              kind: 'active',
              handle: 2,
              name: 'B',
              qualifiers: [7],
              animations: [{ name: 'a', directions: [{ images: [1] }] }],
            },
            {
              kind: 'backdrop',
              handle: 3,
              name: 'Ground',
              obstacleType: 1,
              collisionType: 1,
              imageHandle: 1,
            },
          ],
          instances: [
            { objectHandle: 1, x: 0, y: 0, layer: 0 },
            { objectHandle: 2, x: 20, y: 0, layer: 0 },
            { objectHandle: 3, x: 0, y: 0, layer: 0 },
          ],
          eventsBytes: buildSyntheticEventArea({
            events: [
              {
                conditions: [{ objectType: -1, id: -1 }],
                actions: [
                  {
                    objectType: 2,
                    id: 31,
                    objectInfo: 10,
                    parameters: [{ code: 50, short: 0 }, { code: 22, literal: 5, comparison: 0 }],
                  },
                ],
              },
            ],
            eventObjects: [
              {
                handle: 10,
                objectType: 3,
                itemType: 2,
                name: 'Group.Enemies',
                typeName: 'Sprite',
                systemQualifier: 7,
              },
            ],
          }),
        },
      ],
    });
  }

  it('reads qualifier slots, project qualifier handles and EvOb group records', () => {
    const read = readMfu2(qualifierProject());
    const project = read.project;
    if (project === null) throw new Error('project missing');
    expect(project.qualifiers).toEqual(['敵']);
    expect(project.qualifierHandles).toEqual([1]);
    const frame = project.frames[0];
    expect(frame?.objects.find((object) => object.name === 'A')?.qualifiers.filter((id) => id >= 0)).toEqual([7]);
    expect(frame?.objects.find((object) => object.name === 'B')?.qualifiers.filter((id) => id >= 0)).toEqual([7]);
    expect(frame?.eventObjects).toEqual([
      {
        handle: 10,
        objectType: 3,
        itemType: 2,
        name: 'Group.Enemies',
        typeName: 'Sprite',
        systemQualifier: 7,
      },
    ]);
    expect(frame?.events).toHaveLength(1);
  });

  it('reads backdrop obstacle and collision types with their picture handle', () => {
    const read = readMfu2(qualifierProject());
    const ground = read.project?.frames[0]?.objects.find((object) => object.name === 'Ground');
    expect(ground).toMatchObject({
      type: 1,
      obstacleType: 1,
      collisionType: 1,
      imageHandles: [1],
    });
  });

  it('resolves qualifier targets to member definitions and keeps collision metadata', () => {
    const bytes = qualifierProject();
    const read = readMfu2(bytes);
    if (read.project === null) throw new Error('project missing');
    const conversion = mfu2ToConversion(bytes, read.project);
    expect(conversion?.ir.frames[0]?.eventQualifiers).toEqual([
      {
        id: 10,
        qualifier: 7,
        name: 'Group.Enemies',
        itemType: 2,
        definitionIds: ['frame:1/object:1', 'frame:1/object:2'],
      },
    ]);
    expect(conversion?.ir.frames[0]?.events?.[0]?.actions[0]).toMatchObject({
      targetDefinitionIds: ['frame:1/object:1', 'frame:1/object:2'],
      targetQualifierId: 10,
    });
    const ground = conversion?.ir.definitions.find((definition) => definition.name === 'Ground');
    expect(ground).toMatchObject({
      kind: 'active',
      obstacle: 'solid',
      collision: 'box',
    });
  });
});

describe('background collision mask completeness', () => {
  it('flags a quick-backdrop obstacle that has no runtime collision shape', () => {
    const bytes = buildSyntheticMfu2({
      images: [{ handle: 1, width: 16, height: 16 }],
      frames: [
        {
          name: 'Q',
          width: 64,
          height: 64,
          background: [0, 0, 0, 255] as const,
          layers: [{ name: 'L', flags: 0x01, scroll: [1, 1] as const }],
          objects: [
            {
              kind: 'active',
              handle: 1,
              name: 'Logic',
              animations: [{ name: 'a', directions: [{ images: [1] }] }],
            },
            { kind: 'quick-backdrop', handle: 2, name: 'Quick', obstacleType: 1, collisionType: 1 },
          ],
          instances: [
            { objectHandle: 1, x: 0, y: 0, layer: 0 },
            { objectHandle: 2, x: 0, y: 0, layer: 0 },
          ],
        },
      ],
    });
    const project = readMfu2(bytes).project;
    if (project === null) throw new Error('project missing');
    const conversion = mfu2ToConversion(bytes, project);
    expect(conversion?.ir.frames[0]?.collisionMasksIncomplete).toBe(true);
  });
});


describe('new object and parameter fields', () => {
  it('reads alterable strings and keeps them on the active and empty definitions', () => {
    const bytes = buildSyntheticMfu2({
      extensions: [{ handle: 0, fileName: 'kcini.mfx', name: 'Ini' }],
      frames: [
        {
          name: 'A',
          width: 320,
          height: 240,
          background: [0, 0, 0, 255],
          layers: [],
          objects: [
            {
              kind: 'active',
              handle: 1,
              name: 'Logic',
              alterableValues: [5],
              alterableStrings: ['hello', 'world'],
            },
            {
              kind: 'extension',
              handle: 2,
              name: 'Ini',
              objectType: 32,
              fileName: 'kcini.mfx',
              extensionName: 'Ini',
              alterableStrings: ['42'],
            },
          ],
        },
      ],
    });
    const project = readMfu2(bytes).project;
    const objects = project?.frames[0]?.objects;
    expect(objects?.[0]?.alterableValues).toEqual([5]);
    expect(objects?.[0]?.alterableStrings).toEqual(['hello', 'world']);
    expect(objects?.[1]?.alterableStrings).toEqual(['42']);
    const conversion = mfu2ToConversion(bytes, project!);
    expect(conversion?.ir.definitions[0]).toMatchObject({
      kind: 'empty',
      alterableValues: [5],
      alterableStrings: ['hello', 'world'],
    });
    expect(conversion?.ir.definitions[1]).toMatchObject({
      kind: 'empty',
      extensionFile: 'kcini.mfx',
      alterableStrings: ['42'],
    });
  });

  it('decodes PARAM_COLOUR (code 24) into an RGB triple', () => {
    const eventsBytes = buildSyntheticEventArea({
      events: [
        {
          conditions: [{ objectType: -1, id: -1 }],
          actions: [
            {
              objectType: 3,
              id: 56,
              objectInfo: 0,
              parameters: [{ code: 24, color: [1, 2, 3] }],
            },
          ],
        },
      ],
      eventObjects: [
        {
          handle: 0,
          objectType: 1,
          itemType: 3,
          name: 'Message',
          typeName: 'string',
          frameHandle: 1,
        },
      ],
    });
    const bytes = buildSyntheticMfu2({
      frames: [
        {
          name: 'A',
          width: 320,
          height: 240,
          background: [0, 0, 0, 255],
          layers: [],
          objects: [{ kind: 'string', handle: 1, name: 'Message', text: 'Hi' }],
          eventsBytes,
        },
      ],
    });
    const project = readMfu2(bytes).project;
    const action = project?.frames[0]?.events?.[0]?.actions[0];
    expect(action?.objectType).toBe(3);
    expect(action?.id).toBe(56);
    expect(action?.parameters?.[0]).toMatchObject({ code: 24, color: [1, 2, 3] });
  });

  it('skips SPRG/NJBO/TYAL editor chunks only when the !DNE terminator is present', () => {
    const base = buildSyntheticGlobalEventArea({ events: [], eventObjects: [] });
    const withoutEnd = base.subarray(0, base.length - 4);
    const withChunk = new Uint8Array(withoutEnd.length + 4 + 8 + 4);
    withChunk.set(withoutEnd);
    withChunk.set([0x53, 0x50, 0x52, 0x47], withoutEnd.length);
    withChunk.set(
      [0x02, 0, 0, 0, 0, 0, 0, 0],
      withoutEnd.length + 4,
    );
    withChunk.set([0x21, 0x44, 0x4e, 0x45], withChunk.length - 4);
    const parsed = readGlobalEventBlock(withChunk, 0, withChunk.length);
    expect(parsed.tags).toContain('SPRG');
    expect(parsed.truncated).toBe(false);

    const unterminated = withChunk.subarray(0, withChunk.length - 4);
    const stopped = readGlobalEventBlock(unterminated, 0, unterminated.length);
    expect(stopped.tags).toContain('SPRG');
    expect(stopped.truncated).toBe(true);
  });
});
