/**
 * One conversion, from document text to a ZIP.
 *
 * Deliberately free of DOM and worker APIs: the browser worker, the Node tests
 * and the fixture tool all call this function, so "works in the test" and "works
 * in the app" are the same statement (design section 3).
 */

import { DiagnosticError, issue, type Issue } from '../core/diagnostics.ts';
import { parseIrDocument } from '../ir/validate.ts';
import { readMfu2, type Mfu2Project } from '../profiles/mfu2.ts';
import { mfu2ToConversion } from '../profiles/mfu2-ir.ts';
import type { EncodedMfaImage } from '../profiles/mfu2-images.ts';
import type { ProjectIR } from '../ir/types.ts';
import { buildGodotProject, type GeneratedFile, type SceneExpectation } from '../godot/build.ts';
import { analyzeProjectEvents } from '../events/semantics.ts';
import { generateImage, encodePng, type RgbaImage } from '../convert/png.ts';
import { composeFrame } from '../convert/preview.ts';
import { buildReportFiles, type VerificationState } from '../report/report.ts';
import { createZipBuffer, type ZipEntry } from '../output/zip.ts';
import { assertSafeOutputPath, findPathCollisions } from '../output/paths.ts';
import { limitValue } from '../core/limits.ts';

export type Stage = 'validate' | 'assets' | 'scenes' | 'report' | 'zip';

export interface ProgressEvent {
  readonly stage: Stage;
  readonly done: number;
  readonly total: number;
}

export interface ConversionOptions {
  /** True when the input is a synthetic demo document, not a real MFA. */
  readonly demo: boolean;
  readonly signal?: AbortSignal;
  readonly onProgress?: (event: ProgressEvent) => void;
}

/** What the input contained, before any conversion happened. */
export interface Inventory {
  readonly kind: 'demo' | 'mfu2';
  readonly title: string;
  readonly frames: number;
  readonly layers: number;
  readonly images: number;
  readonly objectsRead: boolean;
  readonly editorBuild?: number;
  readonly editorVersion?: number;
  readonly stage?: string;
}

export interface ConversionResult {
  readonly files: readonly GeneratedFile[];
  readonly zip: Uint8Array;
  readonly issues: readonly Issue[];
  readonly counts: {
    readonly frames: number;
    readonly definitions: number;
    readonly instances: number;
    readonly assets: number;
    readonly transparentPixels: number;
  };
  /** Still preview of the first frame; null when the frame exceeds the preview budget. */
  readonly preview: { readonly png: Uint8Array; readonly width: number; readonly height: number } | null;
  readonly demo: boolean;
  readonly partial: boolean;
  readonly verification: VerificationState;
  /** What the Godot verification tool compares against, derived from the IR. */
  readonly expectations: readonly SceneExpectation[];
}

export interface ConversionFailure {
  readonly ok: false;
  readonly issues: readonly Issue[];
}

export type ConversionOutcome = ({ readonly ok: true } & ConversionResult) | ConversionFailure;

function report(options: ConversionOptions, stage: Stage, done: number, total: number): void {
  options.onProgress?.({ stage, done, total });
}

function checkAbort(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new DiagnosticError('E_CANCELED');
}

export async function convertIrDocument(text: string, options: ConversionOptions): Promise<ConversionOutcome> {
  try {
    return await runPipeline(text, options);
  } catch (error) {
    // Cancellation and limit failures are outcomes, not crashes: the worker has
    // to report them with a code the UI can translate.
    if (error instanceof DiagnosticError) {
      return { ok: false, issues: [issue(error.code, { ...error.params })] };
    }
    throw error;
  }
}

async function runPipeline(text: string, options: ConversionOptions): Promise<ConversionOutcome> {
  report(options, 'validate', 0, 1);
  const validation = parseIrDocument(text);
  if (!validation.ok || validation.ir === null) {
    return { ok: false, issues: validation.issues };
  }
  report(options, 'validate', 1, 1);
  const ir = validation.ir;
  return executeIr(ir, options, [], {
    kind: 'demo',
    title: ir.title,
    frames: ir.frames.length,
    layers: ir.frames.reduce((sum, frame) => sum + frame.layers.length, 0),
    images: ir.assets.length,
    objectsRead: true,
  });
}

/**
 * Reads a real Fusion project and converts the documented part of it.
 *
 * The reader stops at `CChunk`, so the resulting project contains frames,
 * sizes, backgrounds and layers but no objects. It is returned as a partial
 * conversion, never as a complete one.
 */
export async function convertMfu2Document(
  bytes: Uint8Array,
  options: ConversionOptions,
): Promise<ConversionOutcome> {
  report(options, 'validate', 0, 1);
  const read = readMfu2(bytes);
  report(options, 'validate', 1, 1);
  if (read.project === null) return { ok: false, issues: read.issues };
  return convertMfu2Project(bytes, read.project, options);
}

/**
 * Same as `convertMfu2Document`, but reuses a project that has already been
 * parsed (the worker reads it once for the inventory before converting).
 */
export async function convertMfu2Project(
  bytes: Uint8Array,
  project: Mfu2Project,
  options: ConversionOptions,
): Promise<ConversionOutcome> {
  try {
    // The reader only knows that an event area exists. The conversion replaces
    // this coarse warning with one based on what the runtime will execute.
    const read = {
      issues: project.issues.filter((entry) => entry.code !== 'W_EVENTS_NOT_EXECUTED'),
    };
    const conversion = mfu2ToConversion(bytes, project);
    if (conversion === null) {
      return {
        ok: false,
        issues: [
          ...read.issues,
          issue('E_PROFILE_UNKNOWN', { reason: 'no frames in the documented range' }),
        ],
      };
    }
    const inventory: Inventory = {
      kind: 'mfu2',
      title: project.header.name,
      frames: project.frames.length,
      layers: project.frames.reduce((sum, frame) => sum + frame.layers.length, 0),
      images: project.banks.images.length,
      objectsRead: project.frames.some((frame) => frame.objects.length > 0),
      editorBuild: project.header.editorBuild,
      editorVersion: project.header.editorVersion,
      stage: project.stage,
    };
    return await executeIr(
      conversion.ir,
      options,
      [...read.issues, ...conversion.issues],
      inventory,
      conversion.images,
      conversion.audio,
      conversion.preserved,
      conversion.reports,
      conversion.encodedImages,
    );
  } catch (error) {
    if (error instanceof DiagnosticError) {
      return { ok: false, issues: [issue(error.code, { ...error.params })] };
    }
    throw error;
  }
}

async function executeIr(
  ir: ProjectIR,
  options: ConversionOptions,
  initialIssues: readonly Issue[],
  inventory: Inventory,
  prebuiltImages?: ReadonlyMap<string, RgbaImage>,
  prebuiltAudio?: ReadonlyMap<string, Uint8Array>,
  preserved: readonly { path: string; bytes: Uint8Array; sourceId: string }[] = [],
  reports: readonly { path: string; bytes: Uint8Array }[] = [],
  prebuiltEncodedImages?: ReadonlyMap<string, EncodedMfaImage>,
): Promise<ConversionOutcome> {
  checkAbort(options.signal);

  const imageAssets = ir.assets.filter((asset) => asset.kind === 'image');
  report(options, 'assets', 0, imageAssets.length);
  const images = new Map<string, RgbaImage>();
  for (const [index, asset] of imageAssets.entries()) {
    checkAbort(options.signal);
    if (asset.source.kind === 'encoded') {
      report(options, 'assets', index + 1, imageAssets.length);
      continue;
    }
    const prebuilt = prebuiltImages?.get(asset.id);
    images.set(asset.id, prebuilt ?? generateImage(asset));
    report(options, 'assets', index + 1, imageAssets.length);
  }

  report(options, 'scenes', 0, ir.frames.length + ir.definitions.length);
  const build = buildGodotProject(ir, images, prebuiltAudio, prebuiltEncodedImages);
  report(options, 'scenes', ir.frames.length + ir.definitions.length, ir.frames.length + ir.definitions.length);
  checkAbort(options.signal);

  // No Godot run has happened at this point, so say so instead of implying more.
  const verification: VerificationState = {
    godot: 'not-run',
    detail: '構造と参照のみ検査済み。プレビューは静止画で、実行ロジックの一致は判定していません。',
  };

  // The verification state and the preview are reported separately; a still
  // preview clipping instances outside the frame is not a conversion gap.
  const issues: Issue[] = [...initialIssues, ...build.issues];

  // A frame far larger than the preview budget still converts: its Godot scene
  // only needs the dimensions, not a bitmap. Previewing it would allocate a
  // full RGBA copy (and another buffer for PNG filtering), so the still image
  // is skipped with an explicit notice instead.
  const previewPixels = ir.frameSize.width * ir.frameSize.height;
  let preview: ConversionResult['preview'] = null;
  if (previewPixels <= limitValue('maxPreviewPixels')) {
    const previewFrame = composeFrame(ir, ir.startFrame, images);
    preview = {
      png: encodePng(previewFrame.image, { maxPixels: limitValue('maxPreviewPixels') }),
      width: previewFrame.image.width,
      height: previewFrame.image.height,
    };
  } else {
    issues.push(
      issue(
        'I_PREVIEW_SKIPPED',
        {
          width: ir.frameSize.width,
          height: ir.frameSize.height,
          pixels: previewPixels,
          limit: limitValue('maxPreviewPixels'),
        },
        { sourceId: 'preview' },
      ),
    );
  }

  if (options.demo) {
    // JSON/demo inputs do not pass through the MFU2 event reader, which is the
    // other place that emits these warnings. Keep the reporting contract the
    // same for both paths.
    const analysis = analyzeProjectEvents(ir);
    let framesWithoutExecutableEvents = 0;
    if (analysis.global !== undefined) {
      for (const summary of analysis.global.unsupported) {
        issues.push(
          issue(
            summary.kind === 'condition'
              ? 'W_EVENT_CONDITION_UNSUPPORTED'
              : 'W_EVENT_ACTION_UNSUPPORTED',
            {
              objectType: summary.objectType,
              id: summary.id,
              count: summary.count,
              reason: summary.reason,
            },
            { sourceId: 'global' },
          ),
        );
      }
    }
    for (const frame of analysis.frames) {
      for (const summary of frame.unsupported) {
        issues.push(
          issue(
            summary.kind === 'condition'
              ? 'W_EVENT_CONDITION_UNSUPPORTED'
              : 'W_EVENT_ACTION_UNSUPPORTED',
            {
              objectType: summary.objectType,
              id: summary.id,
              count: summary.count,
              reason: summary.reason,
            },
            { sourceId: frame.frameId },
          ),
        );
      }
      if (frame.stats.eventLines > 0 && frame.stats.executableLines === 0) {
        framesWithoutExecutableEvents += 1;
      }
    }
    if (framesWithoutExecutableEvents > 0) {
      issues.push(
        issue(
          'W_EVENTS_NOT_EXECUTED',
          { count: framesWithoutExecutableEvents },
          { sourceId: 'ir:events' },
        ),
      );
    }
  }

  report(options, 'report', 0, 1);
  const reportFiles = await buildReportFiles({
    ir,
    build,
    issues,
    demo: options.demo,
    verification,
  });
  issues.push(...reportFiles.issues);
  report(options, 'report', 1, 1);
  checkAbort(options.signal);

  const preservedFiles: GeneratedFile[] = preserved.map((block) => ({
    path: block.path,
    bytes: block.bytes,
    mediaType: 'application/octet-stream',
    sourceIds: [block.sourceId],
    state: 'preserved',
  }));
  const summaryFiles: GeneratedFile[] = reports.map((reportFile) => ({
    path: reportFile.path,
    bytes: reportFile.bytes,
    mediaType: 'application/json',
    sourceIds: [ir.id],
    state: 'preserved',
  }));
  const files: GeneratedFile[] = [...build.files, ...preservedFiles, ...summaryFiles, ...reportFiles.files];
  const paths = files.map((file) => file.path);
  for (const path of paths) assertSafeOutputPath(path);
  const collisions = findPathCollisions(paths);
  if (collisions.length > 0) {
    return {
      ok: false,
      issues: [issue('E_OUTPUT_PATH_UNSAFE', { path: collisions[0] ?? '' })],
    };
  }

  report(options, 'zip', 0, files.length);
  const entries: ZipEntry[] = files.map((file) => ({
    path: file.path,
    bytes: file.bytes,
    // PNG/JPEG/Ogg are already compressed; deflating them spends CPU for
    // little or negative gain. Everything else (scenes, JSON, WAV) is text or
    // raw media that benefits.
    compress:
      file.mediaType !== 'image/png' &&
      file.mediaType !== 'image/jpeg' &&
      file.mediaType !== 'audio/ogg',
  }));
  const zipped = await createZipBuffer(entries);
  if (zipped.issues.length > 0) return { ok: false, issues: zipped.issues };
  report(options, 'zip', files.length, files.length);

  return {
    ok: true,
    files,
    zip: zipped.bytes,
    issues,
    counts: build.counts,
    preview,
    demo: options.demo,
    // A real project is partial while anything is unsupported or approximated.
    partial:
      inventory.kind === 'mfu2' &&
      (initialIssues.some((entry) => entry.severity !== 'info') || !inventory.objectsRead),
    verification,
    expectations: build.expectations,
  };
}
