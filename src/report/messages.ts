/**
 * Bilingual text for every issue code.
 *
 * Kept out of the pipeline on purpose: the pipeline only produces codes and
 * parameters, so the same IR always yields the same report regardless of the
 * interface language.
 */

import type { Issue, IssueCode } from '../core/diagnostics.ts';

export type Language = 'ja' | 'en';

type Template = { readonly ja: string; readonly en: string };

export const ISSUE_TEXT: Record<IssueCode, Template> = {
  E_INPUT_EMPTY: {
    ja: 'ファイルが空です。',
    en: 'The file is empty.',
  },
  E_INPUT_TOO_LARGE: {
    ja: '入力が上限 {limit} バイトを超えています（{size} バイト）。',
    en: 'The input exceeds the {limit} byte limit ({size} bytes).',
  },
  E_HEADER_TRUNCATED: {
    ja: '先頭 {size} バイトの範囲でヘッダーを読み切れませんでした（位置 {offset}）。ファイルが壊れているか、別形式です。',
    en: 'The header could not be read within the first {size} bytes (at {offset}). The file is truncated or is another format.',
  },
  E_PROFILE_UNKNOWN: {
    ja: '既知の MFA 形式と判定できませんでした（{reason}）。',
    en: 'The file does not match a known MFA layout ({reason}).',
  },
  E_PROFILE_UNVERIFIED: {
    ja: 'MFA として読めました（ビルド {mfaBuild} / 製品 {product} / 版 {buildVersion} / 言語 {languageId} / 銀行タグ {marker}）。ただしこのビルドは実物で検証していないため変換を止めました。fixtures/manifest.json に実サンプルを登録すると許可されます。',
    en: 'Read as MFA (build {mfaBuild} / product {product} / version {buildVersion} / language {languageId} / bank tag {marker}). The build is not verified against a real sample, so conversion stopped. Register a sample in fixtures/manifest.json to allow it.',
  },
  E_RANGE_OUT_OF_BOUNDS: {
    ja: '範囲外の読み取りを検出しました（位置 {offset}、長さ {length}、全体 {size}）。',
    en: 'Out-of-range read detected (offset {offset}, length {length}, size {size}).',
  },
  E_LIMIT_EXCEEDED: {
    ja: '上限 {limit} を超えました（値 {value}）。',
    en: 'Limit {limit} exceeded (value {value}).',
  },
  E_IR_INVALID: {
    ja: '中間データの {path} が不正です（期待: {expected}）。',
    en: 'Invalid intermediate data at {path} (expected: {expected}).',
  },
  E_IR_VERSION_UNSUPPORTED: {
    ja: '中間データの schemaVersion が {found} です。このビルドは {expected} のみ対応します。',
    en: 'The intermediate data uses schemaVersion {found}; this build supports {expected} only.',
  },
  E_DUPLICATE_ID: {
    ja: 'ID {id} が重複しています。',
    en: 'Duplicate id {id}.',
  },
  E_UNRESOLVED_REFERENCE: {
    ja: '{path} が参照先 {target} を解決できません。',
    en: '{path} references {target}, which does not exist.',
  },
  E_ASSET_UNSUPPORTED: {
    ja: '素材 {path} の形式はこの段階では未対応です。',
    en: 'The asset source at {path} is not supported yet.',
  },
  E_OUTPUT_PATH_UNSAFE: {
    ja: '出力パス {path} が安全でないため中止しました。',
    en: 'Refusing unsafe output path {path}.',
  },
  E_OUTPUT_TOO_LARGE: {
    ja: '出力が {budget} バイトの予算を超えます。素材別の分割書き出しを使ってください。',
    en: 'The output exceeds the {budget} byte budget. Use the per-asset split export.',
  },
  E_CANCELED: {
    ja: '利用者の操作で変換を中止しました。',
    en: 'Conversion was canceled.',
  },
  E_WORKER_FAILED: {
    ja: '変換処理が失敗しました（{code}）。',
    en: 'The conversion worker failed ({code}).',
  },
  W_APPROXIMATE: {
    ja: '{sourceId} の {effect} は近似です。Godot 側で確認してください。',
    en: '{sourceId} uses an approximation for {effect}. Check it in Godot.',
  },
  W_UNSUPPORTED_ELEMENT: {
    ja: '{sourceId} に未対応の要素（{element}）が {count} 件あり、変換しませんでした。',
    en: '{sourceId} contains {count} unsupported element(s) ({element}); they were not converted.',
  },
  W_EVENTS_NOT_EXECUTED: {
    ja: 'イベントは実行しません（{count} フレーム）。生データは game/custom/events/ に保存しました。',
    en: 'Events are not executed in {count} frame(s). Raw event data is preserved under game/custom/events/.',
  },
  W_EVENT_CONDITION_UNSUPPORTED: {
    ja: '未対応の条件 {objectType}:{id} が {count} 件あり、その条件を含む行（{sourceId}）は実行しません（理由: {reason}）。',
    en: 'Condition {objectType}:{id} occurs {count} time(s) and is not executed in {sourceId} (reason: {reason}).',
  },
  W_EVENT_ACTION_UNSUPPORTED: {
    ja: '未対応のアクション {objectType}:{id} が {count} 件あり、そのアクションを含む行（{sourceId}）は実行しません（理由: {reason}）。',
    en: 'Action {objectType}:{id} occurs {count} time(s) and is not executed in {sourceId} (reason: {reason}).',
  },
  W_EVENT_ACTION_APPROXIMATE: {
    ja: '外部プロセスの操作が {count} 件あります（{sourceId}）。要求として記録しますが、書き出した Godot ゲームでは実行しません。',
    en: '{count} external-process action(s) in {sourceId} are recorded as requests but not executed by the exported Godot game.',
  },
  W_AUDIO_FORMAT_UNSUPPORTED: {
    ja: '音声形式 {format} が {count} 件あり、Godot で再生できる形式へ変換できないため、元のバイト列を game/custom/audio/ にそのまま保存しました。',
    en: '{count} audio item(s) use the unsupported format {format}; the original bytes were preserved under game/custom/audio/ instead of being converted.',
  },
  W_FONT_APPROXIMATE: {
    ja: 'フォント「{font}」は MFA に埋め込まれていない参照（LOGFONTW）なので、Godot の SystemFont で近似しました（{count} か所）。',
    en: 'Font "{font}" is a reference (LOGFONTW), not embedded in the MFA; Godot approximates it with SystemFont ({count} label(s)).',
  },
  W_FONT_UNRESOLVED: {
    ja: 'フォントハンドル {handles} をフォント銀行で解決できず（{count} 種類）、Godot の既定フォントにしました。',
    en: 'Font handle(s) {handles} could not be resolved in the font bank ({count} distinct); Godot\'s default font was used.',
  },
  I_UNCHECKED_IN_GODOT: {
    ja: 'Godot での実行はまだ確認していません（構造と参照のみ検査済み）。',
    en: 'Not yet observed running in Godot; only structure and references were checked.',
  },
  I_PLACEHOLDER_OBJECTS: {
    ja: '画像を持たないオブジェクト定義 {count} 件（配置 {instances} 件）は、見た目が無いオブジェクトなので、空の Node2D プレースホルダーとして出力しました。位置と描画順は保持します。',
    en: 'Object definitions without images: {count} ({instances} placements) have no appearance and were emitted as empty Node2D placeholders. Positions and draw order are preserved.',
  },
  I_PREVIEW_SKIPPED: {
    ja: '先頭場面は {width}x{height}（{pixels} 画素）で静止プレビューの予算 {limit} 画素を超えるため、プレビュー PNG を作らずにスキップしました。Godot の場面とフレームサイズは通常どおり出力します。',
    en: 'The first frame is {width}x{height} ({pixels} pixels), which exceeds the {limit}-pixel still-preview budget; the preview PNG was skipped. The Godot scene and frame size are still emitted normally.',
  },
  W_UNCLASSIFIED_BYTES: {
    ja: '未解釈のバイト列が {bytes} バイトあります（範囲 {offset}）。',
    en: '{bytes} bytes remain unclassified (starting at {offset}).',
  },
};

const PLACEHOLDER = /\{([a-zA-Z0-9_]+)\}/g;

export function interpolate(template: string, params: Readonly<Record<string, string | number>> = {}): string {
  return template.replace(PLACEHOLDER, (match, key: string) => {
    const value = params[key];
    return value === undefined ? match : String(value);
  });
}

export function issueText(entry: Issue, language: Language): string {
  const template = ISSUE_TEXT[entry.code];
  const base = interpolate(template[language], {
    ...entry.params,
    ...(entry.sourceId === undefined ? {} : { sourceId: entry.sourceId }),
    ...(entry.eventPath === undefined ? {} : { eventPath: entry.eventPath }),
  });
  return base;
}

export const UI_TEXT = {
  title: { ja: 'Fusion 2.5 → Godot 4 変換', en: 'Fusion 2.5 to Godot 4 converter' },
  preparing: { ja: '準備中…', en: 'Preparing…' },
  ready: { ja: '準備完了', en: 'Ready' },
  selectFile: { ja: 'MFA を選ぶ', en: 'Choose an MFA' },
  selectDemo: { ja: '開発デモ（生成 IR）を試す', en: 'Try the developer demo (synthetic IR)' },
  dropHint: {
    ja: 'ここに .mfa またはデモ用 .json をドロップ',
    en: 'Drop an .mfa or a demo .json here',
  },
  demoBadge: {
    ja: '開発デモ：実 MFA ではありません',
    en: 'Developer demo: not a real MFA',
  },
  convert: { ja: '変換する', en: 'Convert' },
  cancel: { ja: '中止', en: 'Cancel' },
  save: { ja: 'Godot プロジェクトを保存', en: 'Save the Godot project' },
  discard: { ja: '作業データを消去', en: 'Discard the session' },
  issues: { ja: '警告一覧', en: 'Issues' },
  noIssues: { ja: '警告はありません。', en: 'No issues.' },
  inventory: { ja: '読み取り結果', en: 'Inventory' },
  preview: { ja: '先頭場面の静止プレビュー', en: 'Static preview of the first frame' },
  unverified: {
    ja: 'Godot 動作未確認：構造と参照のみ検査しました。',
    en: 'Not verified in Godot: only structure and references were checked.',
  },
  languageToggle: { ja: 'English', en: '日本語' },
  progress: { ja: '進捗', en: 'Progress' },
} as const satisfies Record<string, Template>;
