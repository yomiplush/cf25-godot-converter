import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Issue } from '../src/core/diagnostics.ts';
import { MESSAGE_SCHEMA_VERSION } from '../src/version.ts';
import type { StartInput } from '../src/ui/conversion-types.ts';
import { LocalRunner } from '../src/ui/local-runner.ts';
import { ConversionClient } from '../src/ui/worker-client.ts';

interface Posted {
  readonly message: unknown;
}

/**
 * A Worker stand-in with the one browser behavior the client depends on:
 * postMessage transfers buffers and therefore detaches the sender's ArrayBuffer.
 */
class FakeWorker {
  static instances: FakeWorker[] = [];
  readonly posted: Posted[] = [];
  readonly #listeners = new Map<string, Set<(event: unknown) => void>>();
  terminated = false;

  constructor(readonly url: URL, readonly options?: WorkerOptions) {
    FakeWorker.instances.push(this);
    queueMicrotask(() => {
      this.#emit('message', {
        data: { type: 'worker-ready', schemaVersion: MESSAGE_SCHEMA_VERSION, jobId: '' },
      });
    });
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let listeners = this.#listeners.get(type);
    if (listeners === undefined) {
      listeners = new Set();
      this.#listeners.set(type, listeners);
    }
    listeners.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.#listeners.get(type)?.delete(listener);
  }

  postMessage(message: unknown, transfer: Transferable[] = []): void {
    const copy = structuredClone(message, { transfer });
    this.posted.push({ message: copy });
  }

  terminate(): void {
    this.terminated = true;
  }

  #emit(type: string, event: unknown): void {
    for (const listener of this.#listeners.get(type) ?? []) listener(event);
  }
}

const originalWorker = globalThis.Worker;

beforeEach(() => {
  FakeWorker.instances.length = 0;
  (globalThis as unknown as { Worker: unknown }).Worker = FakeWorker;
});

afterEach(() => {
  if (originalWorker === undefined) {
    delete (globalThis as { Worker?: unknown }).Worker;
  } else {
    (globalThis as unknown as { Worker: unknown }).Worker = originalWorker;
  }
});

function brokenMfaInput(): StartInput {
  const bytes = Uint8Array.from([0x6e, 0x6f, 0x70, 0x65]);
  return { kind: 'mfa', name: 'broken.mfa', bytes: bytes.buffer, size: bytes.length };
}

describe('conversion runners', () => {
  it('leaves the start input intact for a retry', async () => {
    const client = new ConversionClient();
    await client.whenReady();
    const input = brokenMfaInput();
    const failures: (readonly Issue[])[] = [];
    const handlers = {
      onFailed: (issues: readonly Issue[]): void => {
        failures.push(issues);
      },
    };

    client.start(input, handlers);
    expect(failures).toEqual([]);
    expect(input.bytes?.byteLength).toBe(4);

    client.start(input, handlers);
    expect(failures).toEqual([]);

    const starts = FakeWorker.instances[0]!.posted
      .map((entry) => entry.message as { type?: string; input?: { kind?: string; bytes?: ArrayBuffer } })
      .filter((message) => message.type === 'start');
    expect(starts).toHaveLength(2);
    for (const start of starts) {
      expect(start.input?.kind).toBe('mfa');
      expect(start.input?.bytes?.byteLength).toBe(4);
      expect([...new Uint8Array(start.input?.bytes ?? new ArrayBuffer(0))]).toEqual([0x6e, 0x6f, 0x70, 0x65]);
    }
    client.dispose();
  });

  it('leaves the same input readable by the main-thread runner', async () => {
    const client = new ConversionClient();
    await client.whenReady();
    const input = brokenMfaInput();

    client.start(input, {});
    const local = new LocalRunner();
    const issues = await new Promise<readonly Issue[]>((resolve) => {
      local.start(input, { onFailed: resolve });
    });

    expect(issues.map((entry) => entry.code)).toEqual(['E_PROFILE_UNKNOWN']);
    local.dispose();
    client.dispose();
  });
});
