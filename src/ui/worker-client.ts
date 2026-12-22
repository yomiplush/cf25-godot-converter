/**
 * Thin client around the conversion worker.
 *
 * Keeps the current job id and drops every message that does not belong to it,
 * so a canceled or superseded job cannot repaint the screen. A worker that fails
 * while idle, or one that never announces itself, is reported instead of being
 * left as a silent black page or a stuck progress bar.
 */

import { issue, type Issue } from '../core/diagnostics.ts';
import { MESSAGE_SCHEMA_VERSION } from '../version.ts';
import { isWorkerMessage, type StartMessage } from '../worker/protocol.ts';
import type { ConversionHandlers, StartInput } from './conversion-types.ts';

export class ConversionClient {
  readonly #worker: Worker;
  readonly #ready: Promise<void>;
  #currentJobId: string | null = null;
  #handlers: ConversionHandlers = {};
  #counter = 0;
  #readySettled = false;
  #disposed = false;

  constructor() {
    this.#worker = new Worker(new URL('../worker/convert.worker.ts', import.meta.url), {
      type: 'module',
      name: 'cf25-convert',
    });

    this.#ready = new Promise<void>((resolve, reject) => {
      const settle = (): void => {
        this.#readySettled = true;
        this.#worker.removeEventListener('message', onMessage);
        this.#worker.removeEventListener('error', onError);
      };
      const onMessage = (event: MessageEvent<unknown>): void => {
        const message = event.data;
        if (isWorkerMessage(message) && message.type === 'worker-ready') {
          settle();
          resolve();
        }
      };
      const onError = (event: ErrorEvent): void => {
        settle();
        reject(new Error(event.message.length > 0 ? event.message : 'worker failed to load'));
      };
      this.#worker.addEventListener('message', onMessage);
      this.#worker.addEventListener('error', onError);
    });

    this.#worker.addEventListener('message', (event: MessageEvent<unknown>) => {
      this.#handle(event.data);
    });

    // A worker that dies after start-up would otherwise leave a job hanging.
    this.#worker.addEventListener('error', (event: ErrorEvent) => {
      if (!this.#readySettled || this.#disposed) return;
      const detail = event.message.length > 0 ? event.message : 'worker error';
      this.#failCurrent([issue('E_WORKER_FAILED', { code: detail })]);
    });
  }

  whenReady(): Promise<void> {
    return this.#ready;
  }

  start(input: StartInput, handlers: ConversionHandlers): string {
    this.#handlers = handlers;
    this.#counter += 1;
    const jobId = `job-${this.#counter}`;
    this.#currentJobId = jobId;

    const start: StartMessage =
      input.kind === 'demo-json'
        ? {
            type: 'start',
            schemaVersion: MESSAGE_SCHEMA_VERSION,
            jobId,
            input: { kind: 'demo-json', name: input.name, text: input.text ?? '' },
            demo: true,
          }
        : {
            type: 'start',
            schemaVersion: MESSAGE_SCHEMA_VERSION,
            jobId,
            input: {
              kind: 'mfa',
              name: input.name,
              size: input.size ?? 0,
              bytes: input.bytes ?? new ArrayBuffer(0),
            },
            demo: false,
          };

    try {
      // Do not transfer the buffer: the interface keeps StartInput for retry,
      // and the main-thread runner may also need it. Structured clone copies
      // the bytes and leaves the caller's ArrayBuffer attached.
      this.#worker.postMessage(start);
    } catch (error) {
      this.#failCurrent([
        issue('E_WORKER_FAILED', { code: error instanceof Error ? error.message : 'postMessage' }),
      ]);
    }
    return jobId;
  }

  cancel(): void {
    if (this.#currentJobId === null) return;
    const jobId = this.#currentJobId;
    this.#currentJobId = null;
    this.#worker.postMessage({ type: 'cancel', schemaVersion: MESSAGE_SCHEMA_VERSION, jobId });
  }

  dispose(): void {
    this.#disposed = true;
    const jobId = this.#currentJobId ?? 'dispose';
    this.#currentJobId = null;
    this.#worker.postMessage({ type: 'dispose', schemaVersion: MESSAGE_SCHEMA_VERSION, jobId });
    this.#worker.terminate();
  }

  #failCurrent(issues: readonly Issue[]): void {
    if (this.#currentJobId === null) return;
    this.#currentJobId = null;
    this.#handlers.onFailed?.(issues);
  }

  #handle(raw: unknown): void {
    if (!isWorkerMessage(raw)) return;
    if (raw.type === 'worker-ready') return;
    if (this.#currentJobId === null || raw.jobId !== this.#currentJobId) return;

    switch (raw.type) {
      case 'inventory':
        this.#handlers.onInventory?.({
          counts: raw.counts,
          demo: raw.demo,
          partial: raw.partial,
          title: raw.title,
          ...(raw.profile === undefined ? {} : { profile: raw.profile }),
        });
        return;
      case 'progress':
        this.#handlers.onProgress?.(raw.stage, raw.done, raw.total);
        return;
      case 'issue':
        this.#handlers.onIssue?.(raw.issue);
        return;
      case 'preview': {
        const url = URL.createObjectURL(new Blob([raw.png], { type: 'image/png' }));
        this.#handlers.onPreview?.(url, raw.width, raw.height);
        return;
      }
      case 'done': {
        const zip = new Blob([raw.zip], { type: 'application/zip' });
        this.#handlers.onDone?.(zip, raw.fileName, raw.counts);
        return;
      }
      case 'failed':
        this.#handlers.onFailed?.(raw.issues, raw.profile);
        return;
      default:
        return;
    }
  }
}
