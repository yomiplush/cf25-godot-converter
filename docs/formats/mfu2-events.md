# MFU2 のイベント

実ファイル 2 件（`Platformer Engine.mfa` / `Template.mfa`）で確認した範囲。**パラメータの復号と実行は未実装**。

## ブロックの並び

フレームの配置一覧の後、フレーム末尾までがイベント領域。先頭 4 バイトの版情報のあとに、
4 バイトの ASCII タグ + UInt32 サイズのブロックが続く。

| タグ | 内容 | 読み方 |
|---|---|---|
| `Evts` | イベント本体（CEvent の配列） | サイズぶんを歩く |
| `Rems` | エディタ用のリマーク | サイズでスキップ |
| その他 | エディタ専用（`EvEd` など） | サイズでスキップ。サイズが合わなければ読むのを止める |

サイズは「自分自身を含まない」。実測: Platformer の `Evts` は UInt32=1160 で、その直後
12 バイト目から 7 件の CEvent がちょうど 1160 バイトに収まり、続く `Rems` タグに移る。

## CEvent

| サイズ | 型 | フィールド |
|---|---|---|
| 2 | Int16 | サイズ（**負値**。絶対値を使う） |
| 1 | UInt8 | 条件数 |
| 1 | UInt8 | アクション数 |
| 2 | UInt16 | フラグ |
| 8 | 4×UInt16 | 未文書の値（読んだ後に 14 バイト目から条件が始まる） |

条件・アクションはそれぞれ先頭の UInt16 が自分のサイズ（これも自分自身を含む）。
条件は 16 バイトのヘッダ（オブジェクト種別 Int16、条件 ID Int16、情報、フラグ、パラメータ数 UInt8…）、
アクションは 14 バイトのヘッダを持つ。

## 実測

| ファイル | イベント | 条件 | アクション | 内容 |
|---|---:|---:|---:|---|
| `Platformer Engine.mfa` | 7 | 7 | 7 | `REMARK` ×5、`ALWAYS`→`CDISPLAY` ×1、アクティブ固有 `2:−17`→`2:2` ×2 |
| `Template.mfa` | 0 | 0 | 0 | イベントなし |

組み込み条件 110 件・アクション 141 件は公開仕様の表から `src/profiles/mfu2-event-names.ts` に生成。
**オブジェクト固有の ID（`2:−17` / `2:2` など）は仕様に表がなく、未対応**。

## パラメータ

条件・アクションの後ろにはパラメータが `UInt16 size, UInt16 code` の包みで並ぶ（bare な CExpression ではない）。
式を持つ code では、包みの中身が `Int16 comparison` + CExpression の列で、`objectType == 0` **かつ** `id == 0` で終端する。
CExpression は `Int16 objectType, Int16 id, UInt16 dataSize` で、`objectType > 0` または `== -7` のとき
`objectInfo` / `objectInfoList` が続く。終端を `objectType == 0` だけで判定すると誤る（実ファイルで確認）。

実装は `EventParameterRecord { code, comparison?, expressions? }`。式以外の code（`REMARK` の 37、`CDISPLAY` の 16 など）は
中身を推測せず `{ code }` としてサイズぶんスキップする。組み込み LONG 式（objectType -1, id 0）だけは
Int32 のリテラル値を `value` に取り出す（文字列・倍精度・グローバル名は未復号）。

実測（Platformer Engine）: 条件 7・アクション 7 のうち、式パラメータ 4 件から CExpression 8 個・LONG 値 4 個（すべて 1）を復号。
`REMARK` の code 37 が 4 件、`CDISPLAY` の code 16 が 1 件は未復号のまま。

## 次にやること

1. 未復号のパラメータ（文字列・倍精度・REMARK のリッチテキスト、`CDISPLAY` の位置指定）
2. 実行に必要な条件/アクションの対応表（`ALWAYS`、`COMPARE`、キー入力、座標設定、生成・破棄、ダイアログ表示、アクティブ固有 `2:−17` / `2:2`）
3. 構造化したイベントを IR に載せ、同梱 GDScript の実行系に接続する（P4）
