/**
 * Hard limits for everything the converter reads or writes.
 *
 * Design rule (section 8): every bound lives here, and exceeding one reports the
 * place and the way out instead of failing silently. Values marked `measured`
 * were confirmed on this machine; the rest are provisional budgets from the
 * design document and are labelled as such.
 */

export const MiB = 1024 * 1024;

export interface LimitDefinition {
  readonly value: number;
  /** "budget" = design target, "measured" = confirmed by a run on a real machine. */
  readonly kind: 'budget' | 'measured';
  readonly note: string;
}

function budget(value: number, note: string): LimitDefinition {
  return { value, kind: 'budget', note };
}

export const LIMITS = {
  /** Largest input file we accept at all (design: P6 capacity test decides). */
  maxInputBytes: budget(512 * MiB, 'MFA 入力の上限。実測で置き換える'),
  /** Bytes read while identifying a file; enough for header + name fields. */
  maxProbeBytes: budget(64 * 1024, '形式判定で読む量'),
  /** Largest single range read, so one bad request cannot allocate the heap. */
  maxReadChunkBytes: budget(16 * MiB, '1 回の範囲読み取り'),
  /** Per-image pixel budget, checked before any allocation. */
  maxImagePixels: budget(4096 * 4096, '画像 1 枚の画素'),
  /** In-memory ZIP budget when the browser cannot stream to a file handle. */
  maxOutputBytes: budget(128 * MiB, 'Blob 出力の予算'),
  /** Single expanded image budget when decoding compressed assets. */
  maxDecodedImageBytes: budget(64 * MiB, '画像 1 枚の展開'),
  /**
   * Frame width/height. Real projects reach 62,400 x 3,700 and 9,000 x 29,728;
   * this bound is far above those but keeps Int32 dimensions from being used
   * as unbounded UI or scene coordinates.
   */
  maxFrameDimension: budget(1_000_000, 'フレームの幅・高さ'),
  /**
   * Frame area limit. This is not a bitmap allocation: scenes only carry the
   * dimensions, and the preview is skipped separately above maxPreviewPixels.
   */
  maxFramePixels: budget(1_000_000_000_000, 'フレームの画素数'),
  maxOutputEntries: budget(8192, 'ZIP のエントリー数'),
  maxStringBytes: budget(1 * MiB, '長さ付き文字列 1 件'),
  maxCollectionCount: budget(65536, '配列・個数の上限'),
  maxRecursionDepth: budget(32, '入れ子の深さ'),
  maxPathBytes: budget(1024, '出力パスの長さ'),
  /**
   * Largest frame for which a still preview is rendered. Larger frames still
   * convert; only the preview is skipped with an explicit notice. 32 MP keeps
   * the preview RGBA buffer at 128 MiB before PNG compression.
   */
  maxPreviewPixels: budget(32 * 1024 * 1024, '静止プレビューの画素'),
} as const satisfies Record<string, LimitDefinition>;

export type LimitName = keyof typeof LIMITS;

export function limitValue(name: LimitName): number {
  return LIMITS[name].value;
}