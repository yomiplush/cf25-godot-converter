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
}

export type AssetIR = ImageAssetIR;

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
 * P1 has no asset ingestion yet, so images are produced by a named generator.
 * Real MFA images arrive as `rgba8` byte ranges once the reader lands (P2/P3);
 * that variant is deliberately absent instead of half-implemented.
 */
export type ImageSource = GeneratedCheckerSource | DecodedImageSource;

/**
 * Pixels supplied out of band by a reader (the MFU2 path decodes them from the
 * project). The IR never carries image bytes inline.
 */
export interface DecodedImageSource {
  readonly kind: 'decoded';
  readonly ref: string;
}

export interface GeneratedCheckerSource {
  readonly kind: 'generated';
  readonly generator: 'checker';
  readonly cell: number;
  readonly colors: readonly [string, string];
}

export type DefinitionIR = ActiveDefinitionIR | TextDefinitionIR | EmptyDefinitionIR;

export interface ActiveDefinitionIR {
  readonly id: string;
  readonly kind: 'active';
  readonly name: string;
  readonly assetId: string;
  /** Fusion object origin in image pixels. Godot gets `centered = false`. */
  readonly origin: Vec2;
  /** Fusion action point in image pixels; emitted as Marker2D. */
  readonly actionPoint: Vec2;
  /** Displayed frame of the animation; P3 replaces this with full animations. */
  readonly frameIndex: number;
  readonly sourceRange?: ByteRange;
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
  readonly sourceRange?: ByteRange;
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
