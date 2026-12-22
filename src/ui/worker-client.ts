/**
 * Thin client around the conversion worker.
 *
 * Keeps the current job id and drops every message that does not belong to it,
 * so a canceled or superseded job cannot repaint the screen.
 */

import type { Issue } from '../core/diagnostics.ts';
import { MESSAGE_SCHEMA_VERSION } from '../version.ts';
import {
  isWorkerMessage,
  type StartMessage,
  type Stage,
  type WorkerToUi,
} from '../worker/protocol.ts';

export interface ConversionHandlers {
  readonly onInventory?: (message: Extract<WorkerToUi, { type: 'inventory' }>) => void;
  readonly onProgress?: (stage: Stage, done: number, total: number) => void;
  readonly onIssue?: (entry: Issue) => void;
  readonly onPreview?: (url: string, width: number, height: number) => void;
  readonly onDone?: (zip: Blob, fileName: string, counts: { frames: number; definitions: number; instances: number; assets: number }) => void;
  readonly onFailed?: (
    issues: readonly Issue[],
    profile?: Extract<WorkerToUi, { type: 'failed' }>['profile'],
  ) => void;
}

export interface StartInput {
  readonly kind: 'demo-json' | 'mfa';
  readonly name: string;
  readonly text?: string;
  readonly prefix?: ArrayBuffer;
  readonly size?: number;
}

export class ConversionClient {
  readonly #worker: Worker;
  readonly #ready: Promise<void>;
  #currentJobId: string | null = null;
  #handlers: ConversionHandlers = {};
  #counter = 0;

  constructor() {
    this.#worker = new Worker(new URL('../worker/convert.worker.ts', import.meta.url), {
      type: 'module',
      name: 'cf25-convert',
    });
    this.#ready = new Promise<void>((resolve) => {
      const listener = (event: MessageEvent<unknown>): void => {
        const message = event.data;
        if (isWorkerMessage(message) && message.type === 'worker-ready') {
          this.#worker.removeEventListener('message', listener);
          resolve();
        }
      };
      this.#worker.addEventListener('message', listener);
    });
    this.#worker.addEventListener('message', (event: MessageEvent<unknown>) => {
      this.#handle(event.data);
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
              prefix: input.prefix ?? new ArrayBuffer(0),
            },
            demo: false,
          };
    this.#worker.postMessage(start, input.prefix === undefined ? [] : [input.prefix]);
    return jobId;
  }

  cancel(): void {
    if (this.#currentJobId === null) return;
    const jobId = this.#currentJobId;
    this.#currentJobId = null;
    this.#worker.postMessage({ type: 'cancel', schemaVersion: MESSAGE_SCHEMA_VERSION, jobId });
  }

  dispose(): void {
    const jobId = this.#currentJobId ?? 'dispose';
    this.#currentJobId = null;
    this.#worker.postMessage({ type: 'dispose', schemaVersion: MESSAGE_SCHEMA_VERSION, jobId });
    this.#worker.terminate();
  }

  #handle(raw: unknown): void {
    if (!isWorkerMessage(raw)) return;
    if (raw.type === 'worker-ready') return;
    if (this.#currentJobId === null || raw.jobId !== this.#currentJobId) return;

    switch (raw.type) {
      case 'inventory':
        this.#handlers.onInventory?.(raw);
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
