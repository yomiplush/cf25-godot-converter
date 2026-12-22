/**
 * Chooses how a conversion runs, and repairs the choice when it fails.
 *
 * Preferred: the dedicated worker. If the worker cannot be constructed, fails to
 * load (a CSP or deployment problem), or never announces itself, the same
 * pipeline runs on the main thread instead of leaving the page unusable. The
 * caller is told which one it got so the interface can say so.
 */

import { ConversionClient } from './worker-client.ts';
import { LocalRunner } from './local-runner.ts';
import {
  withTimeout,
  type ConversionRunner,
  type ConversionHandlers,
  type StartInput,
} from './conversion-types.ts';

export const WORKER_READY_TIMEOUT_MS = 6000;

class WorkerRunner implements ConversionRunner {
  readonly kind = 'worker';
  readonly #client: ConversionClient;

  constructor(client: ConversionClient) {
    this.#client = client;
  }

  start(input: StartInput, handlers: ConversionHandlers): string {
    return this.#client.start(input, handlers);
  }

  cancel(): void {
    this.#client.cancel();
  }

  dispose(): void {
    this.#client.dispose();
  }
}

export type RunnerChoice = {
  readonly runner: ConversionRunner;
  /** Why the main-thread runner was used, when it was. */
  readonly fallbackReason?: string;
};

export async function createConversionRunner(
  options: { readonly readyTimeoutMs?: number } = {},
): Promise<RunnerChoice> {
  if (typeof Worker === 'undefined') {
    return { runner: new LocalRunner(), fallbackReason: 'Worker is not available in this browser' };
  }

  let client: ConversionClient;
  try {
    client = new ConversionClient();
  } catch (error) {
    return {
      runner: new LocalRunner(),
      fallbackReason: error instanceof Error ? error.message : 'worker construction failed',
    };
  }

  try {
    await withTimeout(
      client.whenReady(),
      options.readyTimeoutMs ?? WORKER_READY_TIMEOUT_MS,
      'worker did not become ready',
    );
    return { runner: new WorkerRunner(client) };
  } catch (error) {
    client.dispose();
    return {
      runner: new LocalRunner(),
      fallbackReason: error instanceof Error ? error.message : 'worker did not become ready',
    };
  }
}