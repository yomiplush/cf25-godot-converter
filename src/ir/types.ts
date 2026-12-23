/**
 * Versioned intermediate representation (IR).
 *
 * Mirrors design section 5: objects are split into definitions (the reusable
 * object) and instances (one placement), identifiers are stable strings derived
 * from the source, and no image data is carried inline. P1 only needs the subset
 * below; later stages add events, animations and audio to the same shape.
 */

export const IR_SCHEMA_VERSION = 1;

export type Vec2 = readonly [number, number];

export interface ByteRange {
  readonly offset: number;
  readonly length: number;
}

export interface ProjectIR {
  readonly schemaVersion: typeof IR_SCHEMA_VERSION;
  readonly id: string;
  readonly title: string;
  readonly frameSize: { readonly width: number; readonly height: number };
  readonly frameRate: number;
  /** Frame id the game starts on. */
  readonly startFrame: string;
  readonly assets: readonly AssetIR[];
  readonly definitions: readonly DefinitionIR[];
  readonly frames: readonly FrameIR[];
  readonly instances: readonly InstanceIR[];
  /** Project-level global values/strings, when the reader decoded them. */
  readonly globals?: ProjectGlobalsIR;
  /** Project menu bar, when the reader decoded one. */
  readonly menu?: MenuBarIR;
  /** Application-level player control bindings, when the reader decoded them. */
  readonly playerControls?: readonly PlayerControlIR[];
  /**
   * Project-level global events. Fusion runs this program in every frame; its
   * conditions and actions address the frame's objects through the shortcut
   * table in `eventObjects` (or qualifiers). The events use the same shape as
   * frame events, including the editor level.
  */
  readonly globalEvents?: GlobalEventsIR;
  /**
   * Event programs embedded in object behaviors. They are parsed and reported
   * but not executed yet.
   */
  readonly behaviours?: readonly BehaviourIR[];
}

export interface BehaviourIR {
  readonly id: string;
  readonly ownerDefinitionId: string;
  /** Frame that owns the owner definition, when known. */
  readonly frameId?: string;
  readonly name: string;
  readonly dataSize: number;
  readonly hasEventBlock: boolean;
  readonly eventCount: number;
  readonly conditionCount: number;
  readonly actionCount: number;
  readonly eventObjectCount: number;
  readonly eventsRead: boolean;
  readonly truncated: boolean;
  readonly tags: readonly string[];
  /**
   * Decoded event lines. Event ids are prefixed with the behavior id so event
   * modifier state (ONCE/NOTALWAYS/REPEAT) cannot collide with frame events.
   */
  readonly events?: readonly EventIR[];
  /**
   * Behavior event shortcuts. Bit 0 of `flags` marks the shortcut that
   * represents the owning object; it does not necessarily carry the owner's
   * name because Fusion copies behavior programs between objects.
   */
  readonly eventObjects?: readonly GlobalEventObjectIR[];
  /** Qualifier/group targets resolved inside the owner's frame. */
  readonly eventQualifiers?: readonly GlobalEventQualifierIR[];
}

/** A `SJBO` entry: an object shortcut or qualifier used by global events. */
export interface GlobalEventObjectIR {
  readonly handle: number;
  /** Event-object kind: 1 frame item, 2 shortcut, 3 qualifier/system item. */
  readonly objectType: number;
  /** Object type of the target (e.g. 2 active, 7 counter, 34 extension). */
  readonly itemType: number;
  readonly name: string;
  readonly typeName: string;
  /**
   * Event-object flags. A behavior program's bit 0 (0x0001) marks the
   * shortcut that means "this object", i.e. the behavior's owner.
   */
  readonly flags?: number;
  readonly frameHandle?: number;
  readonly instanceHandle?: number;
  readonly systemQualifier?: number;
}

/**
 * A resolved global target group. Concrete global objects and qualifiers are
 * both represented as groups because the matching definition exists once per
 * frame: the group lists every matching definition in the project, and only
 * the definitions present in the running frame have instances.
 */
export interface GlobalEventQualifierIR {
  /** Synthetic target-group id; distinct from every frame's qualifier handles. */
  readonly id: number;
  /** Fusion qualifier id (or the shortcut handle for a concrete object). */
  readonly qualifier: number;
  readonly name: string;
  readonly itemType: number;
  readonly definitionIds: readonly string[];
  readonly handle?: number;
}

export interface GlobalEventsIR {
  readonly events: readonly EventIR[];
  /** `SJBO` shortcut table, needed to resolve object references per frame. */
  readonly eventObjects: readonly GlobalEventObjectIR[];
  readonly eventQualifiers?: readonly GlobalEventQualifierIR[];
  readonly tags?: readonly string[];
  readonly header?: { readonly version: number; readonly frameType: number; readonly flags: number };
  /** True when the reader stopped at an undocumented editor chunk. */
  readonly truncated?: boolean;
}

export interface PlayerControlIR {
  /** ECtrlType: 0 mouse, 1-4 joystick 1-4, 5 keyboard. */
  readonly controlType: number;
  /** Virtual-key codes in Fusion's up/down/left/right/button order. */
  readonly keys: readonly number[];
}

export interface ProjectGlobalsIR {
  readonly values: readonly GlobalValueIR[];
  readonly strings: readonly GlobalValueIR[];
}

export interface GlobalValueIR {
  readonly name: string;
  readonly kind: 'int' | 'float' | 'string';
  readonly value: number | string;
}

export interface MenuItemIR {
  readonly flags: number;
  readonly id?: number;
  readonly name: string;
  readonly children?: readonly MenuItemIR[];
}

export interface MenuAcceleratorIR {
  readonly shift: number;
  readonly key: number;
  readonly command: number;
}

export interface MenuBarIR {
  readonly items: readonly MenuItemIR[];
  readonly accelerators: readonly MenuAcceleratorIR[];
  readonly windowMenuIndex?: number;
  readonly images?: readonly { readonly id: number; readonly handle: number }[];
}

export type AssetIR = ImageAssetIR | AudioAssetIR;

export interface ImageAssetIR {
  readonly id: string;
  readonly kind: 'image';
  readonly width: number;
  readonly height: number;
  readonly source: ImageSource;
  /** Fusion colour-key transparency; the exporter applies it before PNG encoding. */
  readonly transparentColor?: readonly [number, number, number];
  readonly sourceRange?: ByteRange;
}

/**
 * Sound (`APMS`) or music (`ASUM`) bank asset. The bytes themselves stay out
 * of the IR, like image pixels: a reader supplies them out of band keyed by
 * this asset's id.
 *
 * `format` is the playable container the converter writes. Formats Godot
 * cannot play are preserved byte-for-byte (`format: 'raw'`) under
 * `game/custom/audio/`, with `assetPath` pointing there and `decodable: false`.
 * Nothing is renamed to a playable extension when the contents are unknown.
 */
export interface AudioAssetIR {
  readonly id: string;
  readonly kind: 'audio';
  readonly audioKind: 'sound' | 'music';
  readonly name: string;
  readonly handle: number;
  readonly format: 'wav' | 'ogg' | 'raw';
  /** Detected source format, e.g. "RIFF/WAVE PCM 8-bit mono 22050 Hz". */
  readonly sourceFormat: string;
  readonly mediaType: string;
  readonly fileName: string;
  readonly assetPath: string;
  readonly decodable: boolean;
  readonly byteLength: number;
  readonly sourceRange?: ByteRange;
}

/**
 * P1 has no asset ingestion yet, so images are produced by a named generator.
 * Real MFA images arrive as `rgba8` byte ranges once the reader lands (P2/P3);
 * that variant is deliberately absent instead of half-implemented.
 */
export type ImageSource = GeneratedCheckerSource | DecodedImageSource | EncodedImageSource;

/**
 * Pixels supplied out of band by a reader (the MFU2 path decodes them from the
 * project). The IR never carries image bytes inline.
 */
export interface DecodedImageSource {
  readonly kind: 'decoded';
  readonly ref: string;
}

/**
 * A source image file that Godot imports directly because decoding it here
 * would lose nothing and gain nothing (JPEG pass-through). The file bytes are
 * supplied out of band, keyed by the asset id, like decoded pixels.
 */
export interface EncodedImageSource {
  readonly kind: 'encoded';
  readonly format: 'jpeg';
  readonly ref: string;
  readonly extension: string;
  readonly mediaType: string;
}

export interface GeneratedCheckerSource {
  readonly kind: 'generated';
  readonly generator: 'checker';
  readonly cell: number;
  readonly colors: readonly [string, string];
}

export type DefinitionIR = ActiveDefinitionIR | TextDefinitionIR | EmptyDefinitionIR;

/**
 * One direction of one Fusion animation, after image handles were resolved to
 * asset ids. Fusion addresses directions as 0..31; records can be sparse and
 * the stored `direction` is authoritative, not the array position.
 */
export interface ActiveAnimationDirectionIR {
  readonly direction: number;
  /** Asset ids in playback order. A direction may legitimately have no frames. */
  readonly frames: readonly string[];
  /** Fusion animation speed percentages (0..100) at the low/high movement speed. */
  readonly minSpeed: number;
  readonly maxSpeed: number;
  /** 0 loops forever; a positive value is the number of passes before stopping. */
  readonly repeat: number;
  /** Frame index playback jumps back to when a pass ends. */
  readonly repeatFrom: number;
}

export interface ActiveAnimationIR {
  /** Fusion animation name; may be empty or duplicated in real projects. */
  readonly name: string;
  /** Directions in file order. Empty directions are preserved. */
  readonly directions: readonly ActiveAnimationDirectionIR[];
}

export interface ActiveDefinitionIR {
  readonly id: string;
  readonly kind: 'active';
  readonly name: string;
  readonly assetId: string;
  /** Fusion object origin in image pixels. Godot gets `centered = false`. */
  readonly origin: Vec2;
  /** Fusion action point in image pixels; emitted as Marker2D. */
  readonly actionPoint: Vec2;
  /**
   * Displayed frame for a static Sprite2D. When `animations` is present the
   * AnimatedSprite2D starts at frame 0 and this field is only a fallback for
   * older IR documents without animation data.
   */
  readonly frameIndex: number;
  /**
   * Full Fusion animation data. Array order is the animation index and
   * directions keep their stored direction slot. Optional so IR documents written before
   * P3 stay valid and so a plain static sprite still has a compact form.
   */
  readonly animations?: readonly ActiveAnimationIR[];
  /**
   * Initial alterable values read from the source object, when the reader
   * could decode them. Event actions and conditions treat missing entries
   * as zero.
   */
  readonly alterableValues?: readonly number[];
  /** Initial alterable strings (COICommon), used by compare/set string events. */
  readonly alterableStrings?: readonly string[];
  readonly sourceRange?: ByteRange;
  /** Obstacle role for collision-with-background tests (backdrop objects). */
  readonly obstacle?: 'solid' | 'platform';
  /** Collision shape Fusion uses for this object (fine = alpha mask). */
  readonly collision?: 'box' | 'fine';
  /** Extension identity, when the object was read from an extension type. */
  readonly extensionName?: string;
  readonly extensionFile?: string;
}

/**
 * A text-bearing object (string, counter, lives). Fusion draws these with its
 * own renderer, so Godot gets a Label with an approximation of the box.
 */
export interface TextDefinitionIR {
  readonly id: string;
  readonly kind: 'text';
  readonly name: string;
  readonly text: string;
  readonly color: readonly [number, number, number];
  readonly boxSize: { readonly width: number; readonly height: number };
  readonly fontSize: number;
  /**
   * Fusion font taken from the MFA font bank. MFA stores a Windows LOGFONTW
   * reference, not a font file, so Godot approximates it with a SystemFont.
   * Absent when the font bank has no record for the object's handle.
   */
  readonly font?: LabelFontIR;
  readonly alignment?: 'left' | 'center' | 'right';
  readonly verticalAlignment?: 'top' | 'center' | 'bottom';
  /** Original object type name ("counter", "score", "lives", "string"). */
  readonly sourceType?: string;
  /** Fusion player number (0..3) for Score and Lives objects. */
  readonly player?: number;
  /** Initial alterable values/strings from COICommon. */
  readonly alterableValues?: readonly number[];
  readonly alterableStrings?: readonly string[];
  /** Counter/lives start value when the reader decoded one. */
  readonly initialValue?: number;
  /** Counter objects: the minimum and maximum read from the object data. */
  readonly counterMinimum?: number;
  readonly counterMaximum?: number;
  /**
   * Question & Answer objects: the answer buttons. The question itself is the
   * Label text above. A click runs the QEXACT / QFALSE / QEQUAL events for
   * this definition.
   */
  readonly answers?: readonly TextAnswerIR[];
}

export interface TextAnswerIR {
  readonly text: string;
  readonly color: readonly [number, number, number];
  readonly fontSize?: number;
  readonly font?: LabelFontIR;
  /** COIQnA paragraph flags. 0x0100 marks the correct answer. */
  readonly flags?: number;
  /** True for the answer Fusion treats as correct (flags & 0x0100). */
  readonly correct?: boolean;
}

export interface LabelFontIR {
  readonly face: string;
  readonly size: number;
  readonly weight: number;
  readonly italic: boolean;
  readonly underline?: boolean;
  readonly strikeout?: boolean;
  readonly charset?: number;
}

/**
 * A Fusion object that draws nothing: an Active without any animation frame,
 * an extension without images, or a backdrop without a picture. Keeping the
 * definition as an empty Node2D preserves its placements and draw order without
 * pretending there is artwork to show.
 */
export interface EmptyDefinitionIR {
  readonly id: string;
  readonly kind: 'empty';
  readonly name: string;
  /** Reader's type name for the original object, e.g. "active" or "type-32". */
  readonly sourceType: string;
  /** Initial alterable values for extension objects that expose them. */
  readonly alterableValues?: readonly number[];
  readonly alterableStrings?: readonly string[];
  /** Obstacle role for collision-with-background tests. */
  readonly obstacle?: 'solid' | 'platform';
  /** Collision shape Fusion uses for this object (fine = alpha mask). */
  readonly collision?: 'box' | 'fine';
  /** Extension identity, when the object was read from an extension type. */
  readonly extensionName?: string;
  readonly extensionFile?: string;
  /**
   * A flat rectangle derived from a quick-backdrop solid/gradient fill. The
   * gradient colours are approximate (the primary colour fills the box); the
   * reader reports that approximation.
   */
  readonly rectangle?: PlainRectIR;
}

export interface PlainRectIR {
  readonly width: number;
  readonly height: number;
  readonly color: readonly [number, number, number];
  readonly color2?: readonly [number, number, number];
  /** True when the source used two colours; Godot still draws `color`. */
  readonly gradient: boolean;
}

/**
 * An event-editor object group / qualifier reference. `id` is the EvOb handle
 * that event items point at; `qualifier` is the id stored in each object's
 * qualifier slots. Members are resolved once at conversion time.
 */
export interface EventQualifierIR {
  readonly id: number;
  readonly qualifier: number;
  readonly name: string;
  readonly itemType: number;
  readonly definitionIds: readonly string[];
}

/** A parsed CTransition (frame fade-in/out or object fade). */
export interface TransitionIR {
  /** Transition provider file (usually cctrans.dll); may be empty. */
  readonly dllName: string;
  readonly moduleName: string;
  readonly moduleId: string;
  /** Duration in milliseconds as stored by Fusion. */
  readonly durationMs: number;
  /** Bit 0 says the transition uses `color`. Bit 1 is the Unicode flag. */
  readonly flags: number;
  /** RGBA; the alpha channel is not used by Fusion's transition colours. */
  readonly color: readonly [number, number, number, number];
  readonly dataSize: number;
}

export interface FrameIR {
  readonly id: string;
  /** 1-based order shown in Fusion. */
  readonly index: number;
  readonly name: string;
  /** Frame size; Fusion frames can differ from the application window. */
  readonly size?: { readonly width: number; readonly height: number };
  readonly background: readonly [number, number, number];
  readonly layers: readonly LayerIR[];
  /**
   * Event lines in file order. Absent in hand-written IRs and in projects
   * without an event program. Groups stay flat here; the runtime data builder
   * turns GROUP/ENDGROUP lines into a tree.
   */
  readonly events?: readonly EventIR[];
  /** Event-editor groups / qualifiers and their resolved member definitions. */
  readonly eventQualifiers?: readonly EventQualifierIR[];
  /**
   * True when at least one background obstacle could not be represented as a
   * collision shape (for example a quick backdrop or an image-less obstacle).
   * Background-collision conditions in the frame stay unsupported instead of
   * silently testing an incomplete mask.
   */
  readonly collisionMasksIncomplete?: boolean;
  /** Fade-in transition played when the frame starts. */
  readonly fadeIn?: TransitionIR;
  /** Fade-out transition played when the frame is left. */
  readonly fadeOut?: TransitionIR;
  /** Frame flag 0x0008: show the frame name in the window caption. */
  readonly showTitleInWindow?: boolean;
  /**
   * Frame flag 0x0400 ("Exclude global events"). When true this frame's event
   * program runs without the project-level global program.
   */
  readonly excludesGlobalEvents?: boolean;
  readonly sourceRange?: ByteRange;
}

export interface EventExpressionIR {
  readonly objectType: number;
  readonly id: number;
  readonly dataSize?: number;
  readonly objectInfo?: number;
  readonly objectInfoList?: number;
  /** Literal value decoded from the token, when the token carries one. */
  readonly value?: number | string;
  /** Extra 16-bit operand (global index, alterable-value index, ...). */
  readonly index?: number;
  /** Object expression target resolved through the frame's EvOb table. */
  readonly targetDefinitionId?: string;
  /** Qualifier/group target: member definitions and the EvOb handle. */
  readonly targetDefinitionIds?: readonly string[];
  readonly targetQualifierId?: number;
}

export interface EventObjectReferenceIR {
  readonly objectInfo: number;
  readonly objectInfoList: number;
  readonly objectType: number;
  /** Parameter object reference resolved through the frame's EvOb table. */
  readonly targetDefinitionId?: string;
  /** Qualifier/group target: member definitions and the EvOb handle. */
  readonly targetDefinitionIds?: readonly string[];
  readonly targetQualifierId?: number;
}

export interface EventPositionIR {
  readonly objectInfoParent: number;
  /** Parent object resolved through the frame's EvOb table. */
  readonly parentDefinitionId?: string;
  /** Qualifier/group parent: member definitions and the EvOb handle. */
  readonly parentDefinitionIds?: readonly string[];
  readonly parentQualifierId?: number;
  readonly flags: number;
  readonly x: number;
  readonly y: number;
  readonly slope: number;
  readonly angle: number;
  readonly direction: number;
  readonly typeParent: number;
  readonly objectInfoList: number;
  readonly layer: number;
}

export interface EventCreateIR {
  readonly position: EventPositionIR;
  readonly objectInstances: number;
  readonly objectInfo: number;
  /** Object to create, resolved through the frame's EvOb table. */
  readonly targetDefinitionId?: string;
  /** Qualifier/group create target, when the CREATE action names a group. */
  readonly targetDefinitionIds?: readonly string[];
  readonly targetQualifierId?: number;
  readonly targetObjectType?: number;
}

export interface EventGroupIR {
  readonly flags: number;
  readonly id: number;
}

export interface EventParameterIR {
  readonly code: number;
  readonly comparison?: number;
  readonly expressions?: readonly EventExpressionIR[];
  readonly short?: number;
  readonly int?: number;
  readonly key?: number;
  readonly object?: EventObjectReferenceIR;
  readonly group?: EventGroupIR;
  readonly groupPointer?: number;
  readonly time?: { readonly delay: number; readonly loops: number; readonly comparison?: number };
  readonly every?: { readonly delay: number; readonly counter: number };
  readonly position?: EventPositionIR;
  readonly create?: EventCreateIR;
  readonly string?: string;
  readonly color?: readonly [number, number, number];
  readonly sample?: {
    readonly handle: number;
    readonly flags: number;
    readonly name?: string;
  };
}

export interface EventItemIR {
  readonly objectType: number;
  readonly id: number;
  readonly flags: number;
  readonly parameterCount: number;
  readonly parameters: readonly EventParameterIR[];
  readonly objectInfo?: number;
  readonly objectInfoList?: number;
  readonly definitionType?: number;
  readonly identifier?: number;
  /** Resolved definition when the event targets a concrete object handle. */
  readonly targetDefinitionId?: string;
  /** Qualifier/group target: member definitions and the EvOb handle. */
  readonly targetDefinitionIds?: readonly string[];
  readonly targetQualifierId?: number;
  /** True when the parameter list stopped early and is incomplete. */
  readonly parametersTruncated?: boolean;
}

export interface EventIR {
  readonly id: string;
  /** 1-based position inside the frame's Evts block. */
  readonly index: number;
  readonly flags: number;
  /** Editor nesting level from the CEvent header (0 = top level). */
  readonly level?: number;
  readonly conditions: readonly EventItemIR[];
  readonly actions: readonly EventItemIR[];
}

export interface LayerIR {
  readonly id: string;
  readonly index: number;
  readonly name: string;
  readonly visible: boolean;
  /** Scroll coefficients; 1 = follows the camera, 0 = fixed to the screen. */
  readonly scroll: Vec2;
}

export interface InstanceIR {
  readonly id: string;
  readonly definitionId: string;
  readonly frameId: string;
  readonly layerId: string;
  readonly position: Vec2;
  /** Higher numbers draw later. Must be unique inside a frame. */
  readonly drawOrder: number;
  /** Per-placement origin override, as Fusion allows. */
  readonly originOverride?: Vec2;
  readonly visible?: boolean;
  readonly sourceRange?: ByteRange;
}

export interface ValidationResult {
  readonly ok: boolean;
  readonly ir: ProjectIR | null;
}

export function imageAssetFrame(asset: ImageAssetIR): number {
  return asset.width * asset.height * 4;
}
