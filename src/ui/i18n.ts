/**
 * Interface text. Japanese is the default, English is one click away, and both
 * live here so no component holds a stray sentence (design section 2).
 */

import type { Language } from '../report/messages.ts';
import type { Stage } from '../worker/protocol.ts';

export const STAGE_TEXT: Record<Stage, { ja: string; en: string }> = {
  probe: { ja: '形式判定', en: 'Identifying' },
  validate: { ja: '中間データの検査', en: 'Validating' },
  assets: { ja: '素材の変換', en: 'Assets' },
  scenes: { ja: 'シーンの構築', en: 'Scenes' },
  report: { ja: '変換明細', en: 'Report' },
  zip: { ja: 'ZIP の作成', en: 'Packing' },
};

export const EXTRA_TEXT = {
  dropzone: {
    ja: 'ここに .mfa（実物）または .json（開発デモ）をドロップ',
    en: 'Drop an .mfa (real project) or a .json (developer demo) here',
  },
  chooseFile: { ja: 'ファイルを選ぶ', en: 'Choose a file' },
  runDemo: { ja: '開発デモを実行', en: 'Run the developer demo' },
  demoNote: {
    ja: '開発デモは合成した中間データです。実 MFA の変換結果ではありません。',
    en: 'The demo uses synthetic intermediate data and is not a real MFA conversion.',
  },
  mfaNote: {
    ja: '実 MFA（MFU2）から場面・レイヤー・オブジェクト・配置・画像を変換します。イベントと一部のオブジェクト種別は未対応です。',
    en: 'Reads a real MFU2 project and converts frames, layers, objects, placements and artwork. Events and some object types are not supported yet.',
  },
  profile: { ja: '読み取り結果', en: 'What was read' },
  saveHint: {
    ja: '保存した ZIP を展開し、Godot のインポートから game/project.godot を選びます。',
    en: 'Unpack the saved ZIP, then import game/project.godot from Godot.',
  },
  canceling: { ja: '中止しています…', en: 'Canceling…' },
  canceled: { ja: '変換を中止しました。', en: 'Conversion canceled.' },
  counts: {
    ja: '{frames} 場面 / {definitions} オブジェクト / {instances} 配置 / {assets} 画像',
    en: '{frames} frames / {definitions} objects / {instances} placements / {assets} images',
  },
  failedTitle: { ja: '変換できませんでした', en: 'Conversion failed' },
  noPreview: { ja: 'プレビューはありません。', en: 'No preview.' },
  session: { ja: 'セッション', en: 'Session' },
  workerFailed: {
    ja: '変換処理を起動できませんでした。ページを再読み込みしてください。',
    en: 'The conversion worker could not start. Reload the page.',
  },
  unverifiedBadge: {
    ja: 'Godot 動作未確認',
    en: 'Not verified in Godot',
  },
  demoBadge: { ja: '開発デモ', en: 'Developer demo' },
  partialBadge: { ja: '部分変換', en: 'Partial conversion' },
  mainThread: {
    ja: 'Worker を使えないため、メインスレッドで変換します（結果は同じです）',
    en: 'The worker is unavailable, so conversion runs on the main thread (same output)',
  },
  retry: { ja: '再試行', en: 'Try again' },
  fileTooLarge: {
    ja: 'ファイルが上限 {limit} バイトを超えています（{size} バイト）。',
    en: 'The file exceeds the {limit} byte limit ({size} bytes).',
  },
  emptyFile: { ja: 'ファイルが空です。', en: 'The file is empty.' },
  runnerUnavailable: {
    ja: '変換処理を開始できませんでした。ページを再読み込みしてください。',
    en: 'Conversion could not start. Reload the page.',
  },
} as const;

export type TextKey = keyof typeof EXTRA_TEXT;

export function text(key: TextKey, language: Language): string {
  return EXTRA_TEXT[key][language];
}

export function interpolateCounts(
  template: string,
  counts: { frames: number; definitions: number; instances: number; assets: number },
): string {
  return template
    .replace('{frames}', String(counts.frames))
    .replace('{definitions}', String(counts.definitions))
    .replace('{instances}', String(counts.instances))
    .replace('{assets}', String(counts.assets));
}