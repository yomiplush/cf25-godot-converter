import { describe, expect, it } from 'vitest';
import { convertMfu2Document } from '../src/convert/pipeline.ts';
import { analyzeProjectEvents } from '../src/events/semantics.ts';
import { mfu2ToConversion } from '../src/profiles/mfu2-ir.ts';
import { readMfu2 } from '../src/profiles/mfu2.ts';
import {
  buildSyntheticAudioEventArea,
  buildSyntheticMfu2,
  syntheticTestWav,
} from '../src/profiles/synthetic-mfu2.ts';

const MIDI_HEADER = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 1, 0xe0]);

function syntheticAudioBytes(options: {
  readonly soundHandle?: number;
  readonly soundName?: string;
  readonly musicData?: Uint8Array;
  readonly events?: Uint8Array;
} = {}): Uint8Array {
  return buildSyntheticMfu2({
    fonts: [{ handle: 1, faceName: 'Free Pixel', height: -27, weight: 400 }],
    sounds: [
      {
        handle: options.soundHandle ?? 0,
        name: options.soundName ?? 'Blip',
        data: syntheticTestWav(),
      },
    ],
    music: [
      {
        handle: 0,
        name: 'Theme',
        data: options.musicData ?? syntheticTestWav(),
      },
    ],
    frames: [
      {
        name: 'Audio stage',
        width: 320,
        height: 240,
        background: [0, 0, 0, 255],
        layers: [],
        objects: [
          {
            kind: 'string',
            handle: 20,
            name: 'Label',
            text: 'Hello Fusion',
            width: 150,
            height: 30,
            fontHandle: 1,
            color: [255, 200, 0],
            flags: 0x0001 | 0x0004,
          },
        ],
        instances: [{ objectHandle: 20, x: 10, y: 20 }],
        ...(options.events === undefined ? {} : { eventsBytes: options.events }),
      },
    ],
  });
}

describe('MFA audio and font banks', () => {
  it('reads font records, sound payloads and music payloads', () => {
    const bytes = syntheticAudioBytes({ musicData: MIDI_HEADER });
    const project = readMfu2(bytes).project;
    expect(project?.stage).toBe('complete');
    expect(project?.banks.fonts).toMatchObject([
      { handle: 1, faceName: 'Free Pixel', height: -27, weight: 400, italic: false },
    ]);
    expect(project?.banks.sounds).toHaveLength(1);
    expect(project?.banks.sounds[0]).toMatchObject({ handle: 0, name: 'Blip', compressedRecord: false });
    expect([...(project?.banks.sounds[0]?.data.subarray(0, 4) ?? [])]).toEqual([
      0x52, 0x49, 0x46, 0x46,
    ]);
    expect(project?.banks.music[0]).toMatchObject({ handle: 0, name: 'Theme' });
    expect([...(project?.banks.music[0]?.data ?? [])]).toEqual([...MIDI_HEADER]);
  });

  it('puts converted audio and unresolved formats into the IR with honest paths', () => {
    const bytes = syntheticAudioBytes({ musicData: MIDI_HEADER });
    const project = readMfu2(bytes).project;
    if (project === null) throw new Error('project missing');
    const conversion = mfu2ToConversion(bytes, project);
    if (conversion === null) throw new Error('conversion missing');
    const audio = conversion.ir.assets.filter((asset) => asset.kind === 'audio');
    expect(audio).toMatchObject([
      {
        id: 'audio:sound:0',
        audioKind: 'sound',
        format: 'wav',
        sourceFormat: 'RIFF/WAVE PCM 8-bit mono 22050 Hz',
        assetPath: 'res://assets/audio/a_0001.wav',
        decodable: true,
      },
      {
        id: 'audio:music:0',
        audioKind: 'music',
        format: 'raw',
        sourceFormat: 'MIDI',
        assetPath: 'res://custom/audio/raw_0002.bin',
        decodable: false,
      },
    ]);
    expect(conversion.issues).toContainEqual(
      expect.objectContaining({
        code: 'W_AUDIO_FORMAT_UNSUPPORTED',
        params: { format: 'MIDI', count: 1 },
      }),
    );
    expect(
      new TextDecoder().decode(conversion.audio.get('audio:sound:0')?.subarray(0, 4)),
    ).toBe('RIFF');
  });

  it('maps a string object to the LOGFONTW reference and string alignment flags', () => {
    const bytes = syntheticAudioBytes();
    const project = readMfu2(bytes).project;
    if (project === null) throw new Error('project missing');
    const conversion = mfu2ToConversion(bytes, project);
    if (conversion === null) throw new Error('conversion missing');
    const label = conversion.ir.definitions.find((definition) => definition.kind === 'text');
    expect(label).toMatchObject({
      kind: 'text',
      name: 'Label',
      text: 'Hello Fusion',
      color: [255, 200, 0],
      fontSize: 27,
      sourceType: 'string',
      alignment: 'center',
      verticalAlignment: 'center',
      font: { face: 'Free Pixel', size: 27, weight: 400, italic: false },
    });
    expect(conversion.issues).toContainEqual(
      expect.objectContaining({
        code: 'W_FONT_APPROXIMATE',
        params: { font: 'Free Pixel', count: 1 },
      }),
    );
  });
});

describe('PLAYSAMPLE / PLAYMUSIC support', () => {
  it('resolves a sample handle to a converted audio asset', () => {
    const bytes = syntheticAudioBytes({
      events: buildSyntheticAudioEventArea([
        { objectType: -2, id: 0, sampleHandle: 0, sampleName: 'Blip' },
      ]),
    });
    const project = readMfu2(bytes).project;
    if (project === null) throw new Error('project missing');
    const conversion = mfu2ToConversion(bytes, project);
    if (conversion === null) throw new Error('conversion missing');
    const analysis = analyzeProjectEvents(conversion.ir);
    expect(analysis.totals.executableLines).toBe(1);
    const action = analysis.frames[0]?.lines[0]?.actions[0];
    expect(action).toMatchObject({
      supported: true,
      compiled: {
        kind: 'playSample',
        audioPath: 'res://assets/audio/a_0001.wav',
        audioId: 'audio:sound:0',
        loop: false,
      },
    });
  });

  it('does not call a sample playable when its handle does not resolve', () => {
    const bytes = syntheticAudioBytes({
      events: buildSyntheticAudioEventArea([
        { objectType: -2, id: 0, sampleHandle: 99, sampleName: 'Missing' },
      ]),
    });
    const project = readMfu2(bytes).project;
    if (project === null) throw new Error('project missing');
    const conversion = mfu2ToConversion(bytes, project);
    if (conversion === null) throw new Error('conversion missing');
    const analysis = analyzeProjectEvents(conversion.ir);
    expect(analysis.totals.executableLines).toBe(0);
    expect(analysis.frames[0]?.lines[0]?.actions[0]).toMatchObject({
      supported: false,
      reason: 'target',
    });
    expect(conversion.issues).toContainEqual(
      expect.objectContaining({
        code: 'W_EVENT_ACTION_UNSUPPORTED',
        params: expect.objectContaining({ objectType: -2, id: 0, reason: 'target' }),
      }),
    );
  });

  it('resolves PLAYMUSIC only when the music bank entry is decodable', () => {
    const events = buildSyntheticAudioEventArea([
      { objectType: -2, id: 2, sampleHandle: 0, sampleName: 'Theme' },
    ]);
    const playableBytes = syntheticAudioBytes({ events });
    const playableProject = readMfu2(playableBytes).project;
    if (playableProject === null) throw new Error('project missing');
    const playable = mfu2ToConversion(playableBytes, playableProject);
    if (playable === null) throw new Error('conversion missing');
    expect(analyzeProjectEvents(playable.ir).frames[0]?.lines[0]?.actions[0]).toMatchObject({
      supported: true,
      compiled: { kind: 'playMusic', audioPath: 'res://assets/audio/a_0002.wav', loop: false },
    });

    const rawBytes = syntheticAudioBytes({ events, musicData: MIDI_HEADER });
    const rawProject = readMfu2(rawBytes).project;
    if (rawProject === null) throw new Error('project missing');
    const raw = mfu2ToConversion(rawBytes, rawProject);
    if (raw === null) throw new Error('conversion missing');
    expect(analyzeProjectEvents(raw.ir).frames[0]?.lines[0]?.actions[0]).toMatchObject({
      supported: false,
      reason: 'target',
    });
  });
});

describe('Godot audio and font output', () => {
  it('writes real audio bytes and a SystemFont-backed Label scene', async () => {
    const outcome = await convertMfu2Document(
      syntheticAudioBytes({ musicData: MIDI_HEADER }),
      { demo: false },
    );
    if (!outcome.ok) throw new Error(JSON.stringify(outcome.issues));
    const wav = outcome.files.find((file) => file.path === 'game/assets/audio/a_0001.wav');
    expect(new TextDecoder().decode(wav?.bytes.subarray(0, 4))).toBe('RIFF');
    expect(wav?.state).toBe('native');
    const raw = outcome.files.find((file) => file.path === 'game/custom/audio/raw_0002.bin');
    expect([...(raw?.bytes ?? [])]).toEqual([...MIDI_HEADER]);
    expect(raw?.state).toBe('preserved');
    const objectScene = new TextDecoder().decode(
      outcome.files.find((file) => file.path === 'game/objects/o_0001.tscn')?.bytes,
    );
    expect(objectScene).toContain('[sub_resource type="SystemFont"');
    expect(objectScene).toContain('font_names = PackedStringArray("Free Pixel")');
    expect(objectScene).toContain('theme_override_fonts/font = SubResource(');
    expect(objectScene).toContain('theme_override_font_sizes/font_size = 27');
    expect(objectScene).toContain('horizontal_alignment = 1');
    expect(objectScene).toContain('vertical_alignment = 1');
    expect(objectScene).toContain('text = "Hello Fusion"');
    const expectation = outcome.expectations.find((entry) =>
      entry.nodes.some((node) => node.label !== undefined),
    );
    expect(expectation?.nodes.find((node) => node.label !== undefined)?.label).toMatchObject({
      text: 'Hello Fusion',
      fontSize: 27,
      horizontalAlignment: 1,
      verticalAlignment: 1,
      color: [255, 200, 0],
      fontFace: 'Free Pixel',
      fontWeight: 400,
      fontItalic: false,
    });
  });
});
