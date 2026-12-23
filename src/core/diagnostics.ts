/**
 * Diagnostics model.
 *
 * Every rejected input, every degraded conversion and every unchecked area gets
 * an issue. The UI and `report/issues.json` render the same codes, so the
 * Japanese and English text lives in `src/report/messages.ts` and never in the
 * conversion pipeline.
 */

export type Severity = 'info' | 'warning' | 'error';

/**
 * Conversion state from the design document section 1. Verification state is
 * tracked separately (`verification`), because a structurally valid conversion
 * is not the same thing as one that has been observed running in Godot.
 */
export type ConversionState =
  | 'native'
  | 'runtime'
  | 'approximate'
  | 'preserved'
  | 'blocked';

export type IssueCode =
  | 'E_INPUT_EMPTY'
  | 'E_INPUT_TOO_LARGE'
  | 'E_HEADER_TRUNCATED'
  | 'E_PROFILE_UNKNOWN'
  | 'E_PROFILE_UNVERIFIED'
  | 'E_RANGE_OUT_OF_BOUNDS'
  | 'E_LIMIT_EXCEEDED'
  | 'E_IR_INVALID'
  | 'E_IR_VERSION_UNSUPPORTED'
  | 'E_DUPLICATE_ID'
  | 'E_UNRESOLVED_REFERENCE'
  | 'E_ASSET_UNSUPPORTED'
  | 'E_OUTPUT_PATH_UNSAFE'
  | 'E_OUTPUT_TOO_LARGE'
  | 'E_CANCELED'
  | 'E_WORKER_FAILED'
  | 'W_APPROXIMATE'
  | 'W_UNSUPPORTED_ELEMENT'
  | 'W_EVENTS_NOT_EXECUTED'
  | 'W_EVENT_CONDITION_UNSUPPORTED'
  | 'W_EVENT_ACTION_UNSUPPORTED'
  | 'W_EVENT_ACTION_APPROXIMATE'
  | 'W_AUDIO_FORMAT_UNSUPPORTED'
  | 'W_FONT_APPROXIMATE'
  | 'W_FONT_UNRESOLVED'
  | 'I_PLACEHOLDER_OBJECTS'
  | 'I_PREVIEW_SKIPPED'
  | 'W_UNCLASSIFIED_BYTES'
  | 'I_UNCHECKED_IN_GODOT';

export type IssueParams = Readonly<Record<string, string | number>>;

export interface Issue {
  readonly code: IssueCode;
  readonly severity: Severity;
  readonly params?: IssueParams;
  /** IR identifier the issue belongs to, e.g. "frame:1/instance:2". */
  readonly sourceId?: string;
  /** Event path once the event layer exists, e.g. "frame 2 > group > row 37". */
  readonly eventPath?: string;
}

export type DiagnosticErrorCode = Extract<IssueCode, `E_${string}`>;

/** An error that carries a stable code instead of only a message. */
export class DiagnosticError extends Error {
  readonly code: DiagnosticErrorCode;
  readonly params: IssueParams;

  constructor(code: DiagnosticErrorCode, params: IssueParams = {}) {
    super(code);
    this.name = 'DiagnosticError';
    this.code = code;
    this.params = params;
  }
}

export function issue(
  code: IssueCode,
  params?: IssueParams,
  extra?: { sourceId?: string; eventPath?: string },
): Issue {
  const severity = severityOf(code);
  const result: Issue = { code, severity };
  const withParams = params === undefined ? result : { ...result, params };
  if (extra === undefined) return withParams;
  const withSource = extra.sourceId === undefined ? withParams : { ...withParams, sourceId: extra.sourceId };
  return extra.eventPath === undefined ? withSource : { ...withSource, eventPath: extra.eventPath };
}

export function severityOf(code: IssueCode): Severity {
  if (code.startsWith('E_')) return 'error';
  if (code.startsWith('W_')) return 'warning';
  return 'info';
}

export function hasErrors(issues: readonly Issue[]): boolean {
  return issues.some((entry) => entry.severity === 'error');
}
