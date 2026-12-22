/// <reference lib="webworker" />

/**
 * Conversion worker entry point.
 *
 * The worker owns no UI state and talks only through the message protocol. It
 * answers a stale job with nothing at all: the interface discards such messages,
 * and the worker stops as soon as a cancel arrives.
 */

import { DiagnosticError, issue, type Issue } from '../core/diagnostics.ts';
import { convertIrDocument, convertMfu2Project, type Stage } from '../convert/pipeline.ts';
import { readMfu2 } from '../profiles/mfu2.ts';
import { MESSAGE_SCHEMA_VERSION } from '../version.ts';
import {
  outputFileName,
  type FailedMessage,
  type MfaProfile,
  type UiToWorker,
  type WorkerToUi,
} from './protocol.ts';

const scope = self as unknown as DedicatedWorkerGlobalScope;

let currentJobId: string | null = null;
let controller: AbortController | null = null;

function post(message: WorkerToUi, transfer: Transferable[] = []): void {
  scope.postMessage(message, transfer);
}

function fail(jobId: string, issues: readonly Issue[], profile?: FailedMessage['profile']): void {
  const message: FailedMessage = {
    type: 'failed',
    schemaVersion: MESSAGE_SCHEMA_VERSION,
    jobId,
    issues: [...issues],
    ...(profile === undefined ? {} : { profile }),
  };
  post(message);
}

async function handleStart(message: Extract<UiToWorker, { type: 'start' }>): Promise<void> {
  if (currentJobId !== null && currentJobId !== message.jobId) {
    controller?.abort();
  }
  currentJobId = message.jobId;
  controller = new AbortController();
  const { jobId } = message;

  if (message.input.kind === 'mfa') {
    const bytes = new Uint8Array(message.input.bytes);
    const read = readMfu2(bytes);
    const project = read.project;
    if (project === null) {
      fail(jobId, read.issues);
      return;
    }
    const profile: MfaProfile = {
      version: project.header.version,
      subVersion: project.header.subVersion,
      editorVersion: project.header.editorVersion,
      editorBuild: project.header.editorBuild,
      language: project.header.language,
      name: project.header.name,
      frames: project.frames.length,
      layers: project.frames.reduce((sum, frame) => sum + frame.layers.length, 0),
      images: project.banks.images.length,
      objectsRead: false,
      stage: project.stage,
      events: project.frames.reduce((sum, frame) => sum + frame.events.length, 0),
      globalEvents: project.globalEvents.events.length,
      unparsedBytes: project.unparsed?.length ?? 0,
    };
    if (project.frames.length === 0) {
      fail(jobId, read.issues);
      return;
    }

    // convertMfu2Document returns the reader's issues as part of the outcome, so
    // they are not posted twice.
    const outcome = await convertMfu2Project(bytes, project, {
      demo: false,
      signal: controller.signal,
      onProgress: (event) => {
        if (currentJobId !== jobId) return;
        post({
          type: 'progress',
          schemaVersion: MESSAGE_SCHEMA_VERSION,
          jobId,
          stage: event.stage as Stage,
          done: event.done,
          total: event.total,
        });
      },
    });
    if (currentJobId !== jobId) return;
    if (!outcome.ok) {
      fail(jobId, outcome.issues);
      return;
    }
    // The first inventory reports what the reader found; this one reports what
    // was actually converted (objects and placements only exist after this step).
    post({
      type: 'inventory',
      schemaVersion: MESSAGE_SCHEMA_VERSION,
      jobId,
      demo: false,
      partial: outcome.partial,
      title: project.header.name,
      counts: outcome.counts,
      profile,
    });
    postConverted(jobId, outcome, false);
    return;
  }

  let inventorySent = false;
  const outcome = await convertIrDocument(message.input.text, {
    demo: message.demo,
    signal: controller.signal,
    onProgress: (event) => {
      if (currentJobId !== jobId) return;
      post({
        type: 'progress',
        schemaVersion: MESSAGE_SCHEMA_VERSION,
        jobId,
        stage: event.stage as Stage,
        done: event.done,
        total: event.total,
      });
    },
  });

  if (currentJobId !== jobId) return;

  if (!outcome.ok) {
    fail(jobId, outcome.issues);
    return;
  }

  if (!inventorySent) {
    inventorySent = true;
    post({
      type: 'inventory',
      schemaVersion: MESSAGE_SCHEMA_VERSION,
      jobId,
      demo: outcome.demo,
      partial: outcome.partial,
      title: message.input.name,
      counts: outcome.counts,
    });
  }

  postConverted(jobId, outcome, false);
}

type ConvertedOutcome = Extract<Awaited<ReturnType<typeof convertIrDocument>>, { ok: true }>;

function postConverted(jobId: string, outcome: ConvertedOutcome, demo: boolean): void {
  for (const entry of outcome.issues) {
    post({ type: 'issue', schemaVersion: MESSAGE_SCHEMA_VERSION, jobId, issue: entry });
  }

  if (outcome.preview !== null) {
    const previewCopy = outcome.preview.png.slice();
    post(
      {
        type: 'preview',
        schemaVersion: MESSAGE_SCHEMA_VERSION,
        jobId,
        png: previewCopy.buffer as ArrayBuffer,
        width: outcome.preview.width,
        height: outcome.preview.height,
      },
      [previewCopy.buffer as ArrayBuffer],
    );
  }

  const zipCopy = outcome.zip.slice();
  post(
    {
      type: 'done',
      schemaVersion: MESSAGE_SCHEMA_VERSION,
      jobId,
      zip: zipCopy.buffer as ArrayBuffer,
      fileName: outputFileName(demo),
      counts: outcome.counts,
      demo,
      verifiedInGodot: outcome.verification.godot !== 'not-run',
    },
    [zipCopy.buffer as ArrayBuffer],
  );
}

// Announced before any file is offered, so the interface only enables the picker
// once the worker module is actually loaded.
post({ type: 'worker-ready', schemaVersion: MESSAGE_SCHEMA_VERSION, jobId: '' });

scope.addEventListener('message', (event: MessageEvent<UiToWorker>) => {
  const message = event.data;
  if (message.schemaVersion !== MESSAGE_SCHEMA_VERSION) {
    fail(message.jobId, [issue('E_WORKER_FAILED', { code: 'schemaVersion' })]);
    return;
  }

  switch (message.type) {
    case 'start':
      void handleStart(message).catch((error: unknown) => {
        const code = error instanceof DiagnosticError ? error.code : 'E_WORKER_FAILED';
        const detail = error instanceof Error ? error.message : String(error);
        fail(message.jobId, [issue(code, { code: detail })]);
      });
      return;
    case 'cancel':
      if (currentJobId === message.jobId) {
        controller?.abort();
        currentJobId = null;
      }
      return;
    case 'dispose':
      currentJobId = null;
      controller?.abort();
      return;
    default:
      return;
  }
});