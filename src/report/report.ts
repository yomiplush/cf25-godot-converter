/**
 * Human- and machine-readable output of one conversion.
 *
 * `report/` is part of the contract with the user (design section 6): it says
 * what was converted, what was approximated, and what has not been checked in
 * Godot. `README-ja.md` repeats the shortest path from the ZIP to a running
 * project, because that is the file people open first.
 */

import type { Issue, ConversionState } from '../core/diagnostics.ts';
import { sha256Hex } from '../core/hash.ts';
import type { ProjectIR } from '../ir/types.ts';
import type { GeneratedFile, ProjectBuild } from '../godot/build.ts';
import { issueText, type Language } from './messages.ts';
import { analyzeProjectEvents } from '../events/semantics.ts';
import { CONVERTER_VERSION, IR_SCHEMA_VERSION } from '../version.ts';

function countMenuItems(items: readonly { readonly children?: readonly unknown[] }[]): number {
  let count = 0;
  for (const item of items) {
    count += 1;
    if (item.children !== undefined) {
      count += countMenuItems(item.children as readonly { readonly children?: readonly unknown[] }[]);
    }
  }
  return count;
}

export interface VerificationState {
  /** `not-run`: never opened in Godot. `structure-only`: parsed and compared. */
  readonly godot: 'not-run' | 'structure-only' | 'run';
  readonly godotVersion?: string;
  readonly detail?: string;
}

export interface ReportInput {
  readonly ir: ProjectIR;
  readonly build: ProjectBuild;
  readonly issues: readonly Issue[];
  readonly demo: boolean;
  readonly verification: VerificationState;
  readonly previewNote?: string;
}

const encoder = new TextEncoder();

function encodeText(text: string): Uint8Array {
  return encoder.encode(text);
}

const STATE_LABELS: Record<Language, Record<ConversionState, string>> = {
  ja: {
    native: '標準ノード',
    runtime: '同梱ランタイム',
    approximate: '近似',
    preserved: '保持',
    blocked: '停止',
  },
  en: {
    native: 'native node',
    runtime: 'bundled runtime',
    approximate: 'approximate',
    preserved: 'preserved',
    blocked: 'blocked',
  },
};

const VERIFICATION_LABELS: Record<Language, Record<VerificationState['godot'], string>> = {
  ja: {
    'not-run': 'Godot での起動は未確認',
    'structure-only': 'Godot の読み込みと座標・描画順のみ確認',
    run: 'Godot で起動を確認',
  },
  en: {
    'not-run': 'not opened in Godot',
    'structure-only': 'Godot load, positions and draw order checked',
    run: 'started in Godot',
  },
};

function escapeMarkdown(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
}

function sourceKind(id: string): string {
  const separator = id.indexOf(':');
  return separator === -1 ? 'unknown' : id.slice(0, separator);
}

export async function buildReportFiles(input: ReportInput): Promise<{ files: GeneratedFile[]; issues: Issue[] }> {
  const { ir, build, issues, demo } = input;
  const files: GeneratedFile[] = [];

  const hashed = await Promise.all(
    build.files.map(async (file) => ({ file, sha256: await sha256Hex(file.bytes) })),
  );

  const items = {
    schemaVersion: 1,
    converterVersion: CONVERTER_VERSION,
    irSchemaVersion: IR_SCHEMA_VERSION,
    source: {
      kind: demo ? 'demo' : 'mfa',
      projectId: ir.id,
      title: ir.title,
    },
    verification: input.verification,
    counts: build.counts,
    files: hashed.map(({ file, sha256 }) => ({
      path: file.path,
      mediaType: file.mediaType,
      state: file.state,
      bytes: file.bytes.length,
      sha256,
      sourceIds: file.sourceIds,
    })),
  };

  const issueItems = issues.map((entry) => ({
    code: entry.code,
    severity: entry.severity,
    ...(entry.sourceId === undefined ? {} : { sourceId: entry.sourceId }),
    ...(entry.eventPath === undefined ? {} : { eventPath: entry.eventPath }),
    ...(entry.params === undefined ? {} : { params: entry.params }),
    message: {
      ja: issueText(entry, 'ja'),
      en: issueText(entry, 'en'),
    },
  }));

  const sourceMap = {
    schemaVersion: 1,
    entries: hashed.map(({ file }) => ({
      output: file.path,
      rule: `rule:${
        file.mediaType === 'image/png' || file.mediaType === 'image/jpeg'
          ? 'image'
          : file.mediaType.startsWith('audio/')
            ? 'audio'
            : 'scene'
      }`,
      sources: file.sourceIds.map((id) => ({ kind: sourceKind(id), id })),
    })),
  };

  const summary = renderSummary(input, hashed);
  const readme = renderReadme(input);

  files.push({
    path: 'report/items.json',
    bytes: encodeText(`${JSON.stringify(items, null, 2)}\n`),
    mediaType: 'application/json',
    sourceIds: [ir.id],
    state: 'native',
  });
  files.push({
    path: 'report/issues.json',
    bytes: encodeText(`${JSON.stringify({ schemaVersion: 1, total: issueItems.length, items: issueItems }, null, 2)}\n`),
    mediaType: 'application/json',
    sourceIds: issues.flatMap((entry) => (entry.sourceId === undefined ? [] : [entry.sourceId])),
    state: 'native',
  });
  files.push({
    path: 'report/source-map.json',
    bytes: encodeText(`${JSON.stringify(sourceMap, null, 2)}\n`),
    mediaType: 'application/json',
    sourceIds: [ir.id],
    state: 'native',
  });
  files.push({
    path: 'report/summary.md',
    bytes: encodeText(summary),
    mediaType: 'text/markdown',
    sourceIds: [ir.id],
    state: 'native',
  });
  files.push({
    path: 'README-ja.md',
    bytes: encodeText(readme),
    mediaType: 'text/markdown',
    sourceIds: [ir.id],
    state: 'native',
  });

  return { files, issues: [] };
}

function renderSummary(
  input: ReportInput,
  hashed: readonly { file: GeneratedFile; sha256: string }[],
): string {
  const { ir, build, issues, demo, verification } = input;
  const lines: string[] = [];
  lines.push('# 変換明細');
  lines.push('');
  lines.push(`- 変換元: ${demo ? '開発デモ（生成 IR、実 MFA ではありません）' : 'MFA'}`);
  lines.push(`- 作品名: ${escapeMarkdown(ir.title)}`);
  lines.push(`- 変換器: ${CONVERTER_VERSION} / 中間データ schemaVersion ${IR_SCHEMA_VERSION}`);
  const partial = issues.some((entry) => entry.severity !== 'info');
  lines.push(`- 変換の範囲: ${partial ? '部分変換（未対応または近似の要素があります。下の警告を確認してください）' : '標準'} `);
  lines.push(`- 場面: ${build.counts.frames} 件 / オブジェクト定義: ${build.counts.definitions} 件 / 配置: ${build.counts.instances} 件 / 素材: ${build.counts.assets} 件`);
  const audioAssets = ir.assets.filter((asset) => asset.kind === 'audio');
  if (audioAssets.length > 0) {
    const sounds = audioAssets.filter((asset) => asset.audioKind === 'sound').length;
    const music = audioAssets.filter((asset) => asset.audioKind === 'music').length;
    const raw = audioAssets.filter((asset) => !asset.decodable).length;
    lines.push(
      `- 音声: 効果音 ${sounds} 件 / 音楽 ${music} 件（再生可能へ変換 ${audioAssets.length - raw} 件、形式未対応で保持 ${raw} 件）`,
    );
  }
  const fontFaces = new Set(
    ir.definitions.flatMap((definition) =>
      definition.kind === 'text' && definition.font !== undefined ? [definition.font.face] : [],
    ),
  );
  if (fontFaces.size > 0) {
    lines.push(`- フォント: ${fontFaces.size} 種（${[...fontFaces].join(', ')}）。MFA は LOGFONTW 参照のみで、Godot では SystemFont による近似です。`);
  }
  const eventAnalysis = analyzeProjectEvents(ir);
  if (eventAnalysis.totals.eventLines > 0) {
    lines.push(
      `- イベント: ${eventAnalysis.totals.eventLines} 行のうち ${eventAnalysis.totals.executableLines} 行を実行（条件 ${eventAnalysis.totals.supportedConditionOccurrences}/${eventAnalysis.totals.conditionOccurrences}、アクション ${eventAnalysis.totals.supportedActionOccurrences}/${eventAnalysis.totals.actionOccurrences} に対応）`,
    );
  }
  if (eventAnalysis.global !== undefined && eventAnalysis.global.stats.eventLines > 0) {
    const global = eventAnalysis.global.stats;
    lines.push(
      `- グローバルイベント: ${global.eventLines} 行のうち ${global.executableLines} 行を全フレームで実行（条件 ${global.supportedConditionOccurrences}/${global.conditionOccurrences}、アクション ${global.supportedActionOccurrences}/${global.actionOccurrences} に対応）`,
    );
  }
  if (ir.menu !== undefined) {
    lines.push(
      `- メニューバー: トップレベル ${ir.menu.items.length} 件 / 項目 ${countMenuItems(ir.menu.items)} 件 / アクセラレータ ${ir.menu.accelerators.length} 件を Godot の MenuBar として全フレームに出力し、MENUSELECTED と MENU* 条件/アクションを実行します（report/menu.json）`,
    );
  }
  if (ir.behaviours !== undefined && ir.behaviours.length > 0) {
    const withEvents = ir.behaviours.filter((behaviour) => behaviour.hasEventBlock);
    const linesWithEvents = withEvents.reduce((sum, behaviour) => sum + behaviour.eventCount, 0);
    const behaviourAnalysis = eventAnalysis.behaviours ?? [];
    const executableLines = behaviourAnalysis.reduce(
      (sum, behaviour) => sum + behaviour.stats.executableLines,
      0,
    );
    const executableBehaviours = behaviourAnalysis.filter(
      (behaviour) => behaviour.stats.executableLines > 0,
    ).length;
    lines.push(
      `- 振る舞い: ${ir.behaviours.length} 件（イベントプログラム付き ${withEvents.length} 件、${linesWithEvents} 行のうち ${executableLines} 行を ${executableBehaviours} 件の振る舞いで所有者インスタンスごとに実行）。未対応の条件/アクションは行単位で report/events.json に記録します`,
    );
  }
  lines.push(`- 検証: ${VERIFICATION_LABELS.ja[verification.godot]}`);
  if (verification.godotVersion !== undefined) {
    lines.push(`- 使用した Godot: ${escapeMarkdown(verification.godotVersion)}`);
  }
  if (verification.detail !== undefined) {
    lines.push(`- 検証の内容: ${escapeMarkdown(verification.detail)}`);
  }
  lines.push('');
  lines.push('## 出力ファイル');
  lines.push('');
  lines.push('| パス | 状態 | バイト | SHA-256 | 由来 |');
  lines.push('|---|---|---:|---|---|');
  for (const { file, sha256 } of hashed) {
    lines.push(
      `| ${escapeMarkdown(file.path)} | ${STATE_LABELS.ja[file.state]} | ${file.bytes.length} | ${sha256.slice(0, 16)}… | ${escapeMarkdown(file.sourceIds.join(', '))} |`,
    );
  }
  if (ir.frames.length > 0) {
    lines.push('');
    lines.push('## 場面');
    lines.push('');
    lines.push('| 場面 | サイズ | レイヤー | 配置 |');
    lines.push('|---|---|---:|---:|');
    for (const frame of ir.frames) {
      const size = frame.size ?? ir.frameSize;
      const placements = ir.instances.filter((instance) => instance.frameId === frame.id).length;
      lines.push(
        `| ${escapeMarkdown(frame.name)} | ${size.width}x${size.height} | ${frame.layers.length} | ${placements} |`,
      );
    }
  }

  lines.push('');
  lines.push(`## 警告・未対応 (${issues.length} 件)`);
  lines.push('');
  if (issues.length === 0) {
    lines.push('なし。');
  } else {
    for (const entry of issues) {
      const location = entry.sourceId === undefined ? '' : ` (${escapeMarkdown(entry.sourceId)})`;
      lines.push(`- \`${entry.code}\`${location}: ${issueText(entry, 'ja')}`);
    }
  }
  lines.push('');
  lines.push('## 手直し');
  lines.push('');
  lines.push(
    '- 変換後の手直しは展開した `game/` の中で行い、再変換の成果物は別のフォルダへ展開してください。',
  );
  lines.push('- 位置のずれは `game/frames/*.tscn` の `position` と `game/objects/*.tscn` の `offset` で確認できます。');
  lines.push(
    '- イベントは同梱の GDScript が `game/custom/events/events.json` を読み、対応済みの条件・アクションだけを実行します。未対応の id は `report/events.json` と `report/issues.json` にあります。',
  );
  lines.push('- 実行ロジックの一致は未検証です。プレビューは静止画のみで、イベントの動作を保証しません。');
  lines.push('');
  return lines.join('\n');
}

function renderReadme(input: ReportInput): string {
  const { ir, verification, demo } = input;
  const lines: string[] = [];
  lines.push('# Godot 4 プロジェクトの開き方');
  lines.push('');
  lines.push(`作品名: ${escapeMarkdown(ir.title)}`);
  lines.push('');
  lines.push('## 手順');
  lines.push('');
  lines.push('1. ZIP を展開します。');
  lines.push('2. Godot 4.5 系を起動し、「インポート」から展開した `game/project.godot` を選びます。');
  lines.push('3. インポートが終わったら `game/main.tscn` を開き、F5 で実行します。');
  lines.push('4. 警告は `report/issues.json` と `report/summary.md` にあります。');
  lines.push('');
  lines.push('## この出力について');
  lines.push('');
  if (demo) {
    lines.push(
      '- これは開発デモです。合成した中間データから生成したもので、実 MFA の変換結果ではありません。座標・描画順・素材の受け渡しを確認するための最小構成です。',
    );
  } else {
    lines.push('- 実 MFA から生成しました。未対応の要素は警告に残しています。');
  }
  lines.push(`- 検証状態: ${VERIFICATION_LABELS.ja[verification.godot]}`);
  lines.push('- 変換の状態（標準ノード・近似・保持・停止）は `report/items.json` の各ファイルに記録しています。');
  lines.push('- `report/` と `README-ja.md` は Godot のプロジェクトには不要です。削除しても動作します。');
  lines.push('');
  lines.push('## 同梱物とライセンス');
  lines.push('');
  lines.push('- 生成した `game/` の内容は、変換元の作品の権利に従います。');
  lines.push('- 変換器自体の依存とライセンスは配布元の `THIRD_PARTY_NOTICES.md` に記録しています。');
  lines.push('');
  return lines.join('\n');
}
