/**
 * Messages between the interface and the conversion worker.
 *
 * Every message carries `schemaVersion` and `jobId`, as the design document
 * requires, so a response from a job the user abandoned is discarded instead of
 * landing in the new session's screen.
 */

import type { Issue } from '../core/diagnostics.ts';
import { MESSAGE_SCHEMA_VERSION } from '../version.ts';

export type Stage = 'probe' | 'validate' | 'assets' | 'scenes' | 'report' | 'zip';

export interface StartMessage {
  readonly type: 'start';
  readonly schemaVersion: typeof MESSAGE_SCHEMA_VERSION;
  readonly jobId: string;
  readonly input:
    | { readonly kind: 'demo-json'; readonly name: string; readonly text: string }
    | { readonly kind: 'mfa'; readonly name: string; readonly size: number; readonly bytes: ArrayBuffer };
  readonly demo: boolean;
}

export interface CancelMessage {
  readonly type: 'cancel';
  readonly schemaVersion: typeof MESSAGE_SCHEMA_VERSION;
  readonly jobId: string;
}

export interface DisposeMessage {
  readonly type: 'dispose';
  readonly schemaVersion: typeof MESSAGE_SCHEMA_VERSION;
  readonly jobId: string;
}

export type UiToWorker = StartMessage | CancelMessage | DisposeMessage;

export interface InventoryMessage {
  readonly type: 'inventory';
  readonly schemaVersion: typeof MESSAGE_SCHEMA_VERSION;
  readonly jobId: string;
  readonly demo: boolean;
  readonly partial: boolean;
  readonly title: string;
  readonly counts: {
    readonly frames: number;
    readonly definitions: number;
    readonly instances: number;
    readonly assets: number;
  };
  readonly profile?: MfaProfile;
}

export interface ProgressMessage {
  readonly type: 'progress';
  readonly schemaVersion: typeof MESSAGE_SCHEMA_VERSION;
  readonly jobId: string;
  readonly stage: Stage;
  readonly done: number;
  readonly total: number;
}

export interface IssueMessage {
  readonly type: 'issue';
  readonly schemaVersion: typeof MESSAGE_SCHEMA_VERSION;
  readonly jobId: string;
  readonly issue: Issue;
}

export interface PreviewMessage {
  readonly type: 'preview';
  readonly schemaVersion: typeof MESSAGE_SCHEMA_VERSION;
  readonly jobId: string;
  readonly png: ArrayBuffer;
  readonly width: number;
  readonly height: number;
}

export interface DoneMessage {
  readonly type: 'done';
  readonly schemaVersion: typeof MESSAGE_SCHEMA_VERSION;
  readonly jobId: string;
  readonly zip: ArrayBuffer;
  readonly fileName: string;
  readonly counts: InventoryMessage['counts'];
  readonly demo: boolean;
  /** `false` because no Godot run has happened for this job. */
  readonly verifiedInGodot: boolean;
}

export interface FailedMessage {
  readonly type: 'failed';
  readonly schemaVersion: typeof MESSAGE_SCHEMA_VERSION;
  readonly jobId: string;
  readonly issues: readonly Issue[];
  /** What was read from the container, shown even when conversion is refused. */
  readonly profile?: MfaProfile;
}

export interface WorkerReadyMessage {
  readonly type: 'worker-ready';
  readonly schemaVersion: typeof MESSAGE_SCHEMA_VERSION;
  readonly jobId: '';
}

export interface MfaProfile {
  readonly version: number;
  readonly subVersion: number;
  readonly editorVersion: number;
  readonly editorBuild: number;
  readonly language: number;
  readonly name: string;
  readonly frames: number;
  readonly layers: number;
  readonly images: number;
  /** Events identified in the frame Evts blocks. */
  readonly events: number;
  /** Events identified in the project-level global event program. */
  readonly globalEvents: number;
  readonly objectsRead: boolean;
  readonly stage: string;
  readonly unparsedBytes: number;
}

export type WorkerToUi =
  | WorkerReadyMessage
  | InventoryMessage
  | ProgressMessage
  | IssueMessage
  | PreviewMessage
  | DoneMessage
  | FailedMessage;

export function isWorkerMessage(value: unknown): value is WorkerToUi {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { type?: unknown; schemaVersion?: unknown; jobId?: unknown };
  return (
    typeof candidate.type === 'string' &&
    candidate.schemaVersion === MESSAGE_SCHEMA_VERSION &&
    typeof candidate.jobId === 'string'
  );
}

/** Output names are generated, never taken from the dropped file's name. */
export function outputFileName(demo: boolean): string {
  return demo ? 'cf25-demo-godot-project.zip' : 'cf25-godot-project.zip';
}