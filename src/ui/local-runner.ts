/**
 * Conversion on the main thread.
 *
 * Used when the worker cannot be created or does not announce itself in time.
 * The pipeline is the same function the worker calls, so the output is identical;
 * what is lost is only the off-main-thread execution.
 */

import { DiagnosticError, issue } from '../core/diagnostics.ts';
import { convertIrDocument, convertMfu2Project } from '../convert/pipeline.ts';
import { readMfu2 } from '../profiles/mfu2.ts';
import { outputFileName } from '../worker/protocol.ts';
import type {
  ConversionHandlers,
  ConversionRunner,
  StartInput,
} from './conversion-types.ts';

/** Copies into a plain ArrayBuffer so the value is a valid BlobPart. */
function asArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

export class LocalRunner implements ConversionRunner {
  readonly kind = 'main-thread';
  #controller: AbortController | null = null;
  #counter = 0;
  #disposed = false;

  start(input: StartInput, handlers: ConversionHandlers): string {
    this.#controller?.abort();
    const controller = new AbortController();
    this.#controller = controller;
    this.#counter += 1;
    const jobId = `local-${this.#counter}`;

    void this.#run(input, handlers, controller.signal).catch((error: unknown) => {
      if (controller.signal.aborted || this.#disposed) return;
      const code = error instanceof DiagnosticError ? error.code : 'E_WORKER_FAILED';
      const detail = error instanceof Error ? error.message : String(error);
      handlers.onFailed?.([issue(code, { code: detail })]);
    });

    return jobId;
  }

  cancel(): void {
    this.#controller?.abort();
    this.#controller = null;
  }

  dispose(): void {
    this.#disposed = true;
    this.cancel();
  }

  async #run(
    input: StartInput,
    handlers: ConversionHandlers,
    signal: AbortSignal,
  ): Promise<void> {
    if (input.kind === 'mfa') {
      const bytes = new Uint8Array(input.bytes ?? new ArrayBuffer(0));
      const read = readMfu2(bytes);
      if (read.project === null) {
        handlers.onFailed?.(read.issues);
        return;
      }
      // The inventory read already parsed the project; convert that same
      // object instead of reading the container a second time.
      const outcome = await convertMfu2Project(bytes, read.project, {
        demo: false,
        signal,
        onProgress: (event) => handlers.onProgress?.(event.stage, event.done, event.total),
      });
      if (signal.aborted || this.#disposed) return;
      if (!outcome.ok) {
        handlers.onFailed?.(outcome.issues);
        return;
      }
      handlers.onInventory?.({
        counts: outcome.counts,
        demo: true,
        partial: outcome.partial,
        title: input.name,
      });
      for (const entry of outcome.issues) handlers.onIssue?.(entry);
      if (outcome.preview !== null) {
        const previewUrl = URL.createObjectURL(
          new Blob([asArrayBuffer(outcome.preview.png)], { type: 'image/png' }),
        );
        handlers.onPreview?.(previewUrl, outcome.preview.width, outcome.preview.height);
      }
      handlers.onDone?.(
        new Blob([asArrayBuffer(outcome.zip)], { type: 'application/zip' }),
        outputFileName(false),
        outcome.counts,
      );
      return;
    }

    const outcome = await convertIrDocument(input.text ?? '', {
      demo: true,
      signal,
      onProgress: (event) => handlers.onProgress?.(event.stage, event.done, event.total),
    });

    if (signal.aborted || this.#disposed) return;

    if (!outcome.ok) {
      handlers.onFailed?.(outcome.issues);
      return;
    }

    handlers.onInventory?.({
      counts: outcome.counts,
      demo: true,
      partial: outcome.partial,
      title: input.name,
    });
    for (const entry of outcome.issues) handlers.onIssue?.(entry);
    if (outcome.preview !== null) {
      const previewUrl = URL.createObjectURL(
        new Blob([asArrayBuffer(outcome.preview.png)], { type: 'image/png' }),
      );
      handlers.onPreview?.(previewUrl, outcome.preview.width, outcome.preview.height);
    }
    handlers.onDone?.(
      new Blob([asArrayBuffer(outcome.zip)], { type: 'application/zip' }),
      outputFileName(outcome.demo),
      outcome.counts,
    );
  }
}