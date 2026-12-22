/// <reference lib="webworker" />

/**
 * Conversion worker entry point.
 *
 * The worker owns no UI state and talks only through the message protocol. It
 * answers a stale job with nothing at all: the interface discards such messages,
 * and the worker stops as soon as a cancel arrives.
 */

import { DiagnosticError, issue, type Issue } from '../core/diagnostics.ts';
import { convertIrDocument, type Stage } from '../convert/pipeline.ts';
import { probeMfaHeader } from '../profiles/detect.ts';
import { MESSAGE_SCHEMA_VERSION } from '../version.ts';
import {
  outputFileName,
  type FailedMessage,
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
    // P0 scope: identify the file and report what was read. No MFA body parsing
    // exists yet, so this must not look like a conversion attempt.
    const prefix = new Uint8Array(message.input.prefix);
    post({
      type: 'progress',
      schemaVersion: MESSAGE_SCHEMA_VERSION,
      jobId,
      stage: 'probe',
      done: 0,
      total: 1,
    });
    const probe = probeMfaHeader(prefix);
    const facts = probe.facts;
    fail(jobId, probe.issues, facts === null ? undefined : {
      mfaBuild: facts.mfaBuild,
      product: facts.product,
      buildVersion: facts.buildVersion,
      languageId: facts.languageId,
      name: facts.name,
      bankMarker: facts.bankMarker,
    });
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
      title: message.input.name,
      counts: outcome.counts,
    });
  }

  for (const entry of outcome.issues) {
    post({ type: 'issue', schemaVersion: MESSAGE_SCHEMA_VERSION, jobId, issue: entry });
  }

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

  const zipCopy = outcome.zip.slice();
  post(
    {
      type: 'done',
      schemaVersion: MESSAGE_SCHEMA_VERSION,
      jobId,
      zip: zipCopy.buffer as ArrayBuffer,
      fileName: outputFileName(outcome.demo),
      counts: outcome.counts,
      demo: outcome.demo,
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