/**
 * One conversion, from document text to a ZIP.
 *
 * Deliberately free of DOM and worker APIs: the browser worker, the Node tests
 * and the fixture tool all call this function, so "works in the test" and "works
 * in the app" are the same statement (design section 3).
 */

import { DiagnosticError, issue, type Issue } from '../core/diagnostics.ts';
import { parseIrDocument } from '../ir/validate.ts';
import type { ProjectIR } from '../ir/types.ts';
import { buildGodotProject, type GeneratedFile, type SceneExpectation } from '../godot/build.ts';
import { generateImage, encodePng, type RgbaImage } from '../convert/png.ts';
import { composeFrame } from '../convert/preview.ts';
import { buildReportFiles, type VerificationState } from '../report/report.ts';
import { createZipBuffer, type ZipEntry } from '../output/zip.ts';
import { assertSafeOutputPath, findPathCollisions } from '../output/paths.ts';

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
  readonly preview: { readonly png: Uint8Array; readonly width: number; readonly height: number };
  readonly demo: boolean;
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
  const ir: ProjectIR = validation.ir;
  report(options, 'validate', 1, 1);
  checkAbort(options.signal);

  report(options, 'assets', 0, ir.assets.length);
  const images = new Map<string, RgbaImage>();
  for (const [index, asset] of ir.assets.entries()) {
    checkAbort(options.signal);
    images.set(asset.id, generateImage(asset));
    report(options, 'assets', index + 1, ir.assets.length);
  }

  report(options, 'scenes', 0, ir.frames.length + ir.definitions.length);
  const build = buildGodotProject(ir, images);
  report(options, 'scenes', ir.frames.length + ir.definitions.length, ir.frames.length + ir.definitions.length);
  checkAbort(options.signal);

  const previewFrame = composeFrame(ir, ir.startFrame, images);
  const previewPng = encodePng(previewFrame.image);

  // No Godot run has happened at this point, so say so instead of implying more.
  const verification: VerificationState = {
    godot: 'not-run',
    detail: '構造と参照のみ検査済み。プレビューは静止画で、実行ロジックの一致は判定していません。',
  };

  const issues: Issue[] = [...build.issues, issue('I_UNCHECKED_IN_GODOT')];
  if (previewFrame.clippedInstances > 0) {
    issues.push(
      issue(
        'W_APPROXIMATE',
        { effect: `preview-clipped-instances:${previewFrame.clippedInstances}` },
        { sourceId: ir.startFrame },
      ),
    );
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

  const files: GeneratedFile[] = [...build.files, ...reportFiles.files];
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
    // PNG is already deflated; spending CPU to gain a few bytes is not worth it.
    compress: file.mediaType !== 'image/png',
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
    preview: { png: previewPng, width: previewFrame.image.width, height: previewFrame.image.height },
    demo: options.demo,
    verification,
    expectations: build.expectations,
  };
}
