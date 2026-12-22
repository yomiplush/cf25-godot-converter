/**
 * Shared contract between the two ways a conversion can run: in the worker, or
 * on the main thread when the worker cannot start.
 *
 * The interface exists so the interface component never knows which one it got;
 * that is what makes the fallback a repair instead of a second code path.
 */

import type { Issue } from '../core/diagnostics.ts';
import type { Stage } from '../worker/protocol.ts';

export interface Counts {
  readonly frames: number;
  readonly definitions: number;
  readonly instances: number;
  readonly assets: number;
}

export interface ProfileFacts {
  readonly mfaBuild: number;
  readonly product: number;
  readonly buildVersion: number;
  readonly languageId: number | null;
  readonly name: string;
  readonly bankMarker: string;
}

export interface StartInput {
  readonly kind: 'demo-json' | 'mfa';
  readonly name: string;
  readonly text?: string;
  readonly prefix?: ArrayBuffer;
  readonly size?: number;
}

export interface ConversionHandlers {
  readonly onInventory?: (counts: Counts) => void;
  readonly onProgress?: (stage: Stage, done: number, total: number) => void;
  readonly onIssue?: (entry: Issue) => void;
  readonly onPreview?: (url: string, width: number, height: number) => void;
  readonly onDone?: (zip: Blob, fileName: string, counts: Counts) => void;
  readonly onFailed?: (issues: readonly Issue[], profile?: ProfileFacts) => void;
}

export interface ConversionRunner {
  readonly kind: 'worker' | 'main-thread';
  start(input: StartInput, handlers: ConversionHandlers): string;
  cancel(): void;
  dispose(): void;
}

export function withTimeout<T>(promise: Promise<T>, milliseconds: number, reason: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(reason)), milliseconds);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}