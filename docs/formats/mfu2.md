# MFU2（Clickteam Fusion 2.5 の .mfa）

このアプリが実際に読む形式。実ファイル（下記）と、旧 magic `MMF2` のサンプルで動作を確認済み。

## 根拠にした資料

| 資料 | ライセンス | 使い方 |
|---|---|---|
| [mfa.ilikefemboys.com](https://mfa.ilikefemboys.com/)（Yunivers） | 文書 | 各構造のフィールド順と意味。作者自身が「約 20% しか載っていない」と明記している |
| [CTFAK](https://github.com/CTFAK/CTFAK) | AGPL-3.0 | チャンク形式、オブジェクト／インスタンス／アニメーションの並び、画像の圧縮方法の確認。**コードは複製していない** |
| [Anaconda](https://github.com/fnmwolf/Anaconda)（旧 mmfparser） | GPL | チャンク形式（id 1 バイト + size 4 バイト、id 0 で終端）の裏取り。**コードは複製していない** |

3 資料のうち、ヘッダーについては文書と実ファイルが一致する。実ファイルには `MFU2` で始まる現在の形式と、`MMF2` で始まる旧 Multimedia Fusion 2 系の形式があり、両方を読む（「ビルド差・旧形式」を参照）。

## 読む範囲

`src/profiles/mfu2.ts` が次の順に読む。各段階で境界・件数・整合性を検査し、**壊れていればその場で止めて「どこまで読めたか」を返す**。

| 段階 | 構造 | 状態 |
|---|---|---|
| header | `MFU2` / Version / Sub-Version / Editor Version / Editor Build / LCID / 名前・説明・保存パス（CString） | 読む |
| preview | CPreviewImage（サイズ指定のビットマップ。寸法だけ取得） | 読む |
| banks | フォント `ATNF` / サウンド `APMS` / 音楽 `ASUM` / アイコン・画像 `AGMI` | 読む |
| project | 著者・版・会社・著作権、画面サイズ、フラグ、初期スコア・ライフ、フレームレート、ビルド種別、各種パス | 読む |
| installer | サイズ指定の不透明ブロック | スキップ |
| globals | グローバル値・文字列（CValue） | 読む |
| qualifiers | 修飾子名 | 読む |
| extensions | 拡張の一覧（末尾の Unicode フラグは UInt32） | 読む |
| frames | フレーム表（オフセット）→ 各フレームの名前・サイズ・背景・パレット・レイヤー・フェード・**オブジェクト定義・フォルダ・配置** | 読む |
| events | イベントプログラム（`Evts` タグ → CEvent → 条件/アクションの ID） | **識別まで**読む。パラメータは未復号、実行はしない |

### ビルド差・旧形式（実測）

editor build 284 の実ファイル `veterok.mfa` を読む過程で、次の差を確認した。Version 6 / 7 の間でレイアウトを分ける箇所は見つかっていない。

| 対象 | 条件 | 確認した形 |
|---|---|---|
| CExtension の末尾 | MFU2 | Unicode フラグは **UInt32**（4 バイト、実測値は 0 または 1）。公開文書も 4 バイト Boolean と記載している |
| CFrame の password 直後 | editor build 291 以下 | `0x80000000`（空の Unicode CString の長さ語、バイト列は `00 00 00 80`） |
| 同上 | editor build 292 以上 | 長さ `12` に続く 12 バイトの `Ibs\0` + UInt32 2 個（例: `0c 00 00 00 49 62 73 00 ...`） |
| COIExtension | 全ビルド | COICommon の直後に `hasAnimations`（u8）。真なら CAnimations、その後ろに拡張種別・同一性・データ |
| フレーム寸法 | 全ビルド | Int32。実ファイルに 62,400x3,700 があるため、リーダーの 16,384 上限は撤去した（変換 IR 側の上限は残る） |
| legacy MMF2 | magic `MMF2` | `mfaBuild` / product / build が UInt32。LCID は `mfaBuild >= 5` のときだけ存在。CExtension に Unicode フラグはない。ヘッダー以降は MFU2 と同じ順序 |

`veterok.mfa` でのバイト列:

- qualifier 数は 1075897 で 0、extension 数は 1075901 で 6、最初のレコードは 1075905 から。1 件目の flag は 1075949 の `01 00 00 00`。1 バイトだけ読むと次のループが handle を 1075950 の `0x01000000`、ファイル名長を 1075954 の `00 00 00 0A` と解釈し、1075958 で `E_LIMIT_EXCEEDED`（`maxStringBytes`）になる。実際の次のファイル名長は 1075957 の `0A 00 00 80`（`bigbox.mfx`）。
- 最初のフレームは 1076427 から。password は 1076463 の `00 00 00 80`、その直後の語 1076467 が `00 00 00 80`（空の Unicode CString）。1076471 が editor X。
- build 292 の `Template.mfa` では、同じ位置に 190853 の `0c 00 00 00 49 62 73 00 ...`（12 バイトの Ibs ペイロード）がある。

### オブジェクト

`CObjectInfo` の後にチャンク列（`id: u8`、`size: u32`、`id 0` で終端）があり、その後に型別ローダが続く。実装済みの型:

| 型 | 名前 | 読み取り |
|---|---|---|
| 0 | クイック背景 | 角丸・塗り・画像ハンドル |
| 1 | 背景 | 障害物種別・画像ハンドル |
| 2 | アクティブ | COICommon + アニメーション（動作→方向→画像ハンドル） |
| 3 | 文字列 | COICommon + ボックス・フォント・段落（本文と色を取り出し、Godot では Label にする） |
| 5 | スコア | COICommon + プレイヤー・画像・表示設定（Godot では未表現） |
| 6 | ライフ | COICommon + 画像・表示設定（初期値を Label にする） |
| 7 | カウンター | COICommon + 範囲・表示設定・画像（初期値を Label にする） |
| 8 | フォーマット済みテキスト | COICommon + ボックス・色・RTF 本文（Godot では未表現） |
| 9 | サブアプリ | COICommon + パス・サイズ・フラグ（Internal ならフレームハンドル）・末尾の語（Godot では未表現） |
| 32 以上 | 拡張 | COICommon + 任意の CAnimations + 拡張の同一性 + 長さ付きデータ（中身は保持しない） |

Q&A（型 4）は未対応で、当たるとそのフレーム以降の解析を止めて位置を報告する。スコア・フォーマット済みテキスト・サブアプリは読むが、Godot のシーンにはまだ表さない（配置は警告付きで落ちる）。

### 画像

`CImage` の画素データは次の順で復号する。

1. フラグ `0x08`（LZX と書かれている）のとき、先頭 UInt32 が展開後サイズで、残りは **zlib** ストリーム（CTFAK の実装で確認）。
2. 画素形式（`EImageFormat`）: 4（RGB888）/ 6（RGB555）/ 7（RGB565）/ 0・1・2・8・9（RGBA 系）に対応。
3. MFA は行パディングなしで詰めて格納される（実ファイルで確認）。パディングありのデータにも対応。
4. フラグ `0x10`（Alpha）のとき、画素データの後ろに 1 バイト/画素のアルファ面が続く。
5. RLE / RLET / RLEW、パレット形式、JPEG は未対応として理由付きで報告する。

## 実ファイルでの確認

| ファイル | SHA-256 | 結果 |
|---|---|---|
| `Template.mfa`（ctf-examples） | `8c9caae5…` | 1 フレーム / 0 オブジェクト / 15 画像、`complete` |
| `Platformer Engine.mfa`（ctf-examples） | `2bac02a1…` | 1 フレーム 1280x360 / 2 レイヤー / 12 オブジェクト / 82 配置 / 33 画像、`complete` |
| `veterok.mfa`（第三者提供・非同梱） | `d869d9c4…` | 4 フレーム / 5 レイヤー / 89 オブジェクト / 291 配置 / 593 画像 / 6 拡張、`complete` |

`Platformer Engine.mfa` は `node tools/test-fixtures.ts --real=<path>` で Godot 4.5.2 に読み込ませ、**14 シーン・11 テクスチャ・534 ノード**の位置と描画順が期待値と一致した。`veterok.mfa` も同じコマンドで **73 シーン・55 テクスチャ・1005 ノード**が一致し、ZIP は 156,143 バイト。どのファイルもリポジトリには含めない（配布元のライセンスに従い、バイナリを同梱しない方針）。

旧 `MMF2`（`mfaBuild` 4 / editor build 257）の手元サンプル 8 件も `complete` まで読めた。`mfaBuild >= 5` は実ファイル未確認。

## 未実装と次の一手

- **イベントの実行**（`CEvents` / `CCondition` / `CAction` / `CExpression`）: ブロックはタグ + サイズの並びで、`Evts` の中は CEvent（負値の Int16 サイズ）→条件・アクション（各自の UInt16 サイズ）で歩けることを実ファイルで確認した（`src/profiles/mfu2-events.ts`）。条件・アクションの ID とフラグまで読み、`report/events.json` に出す。**パラメータの復号と Godot 側での実行は未実装**。
- **インスタンスごとの原点・透明度・サイズ変更**: インスタンスチャンクに格納されている可能性が高い。
- **テキストの見た目**: Label で近似する（フォント・行間・色は Fusion と一致しない）。
- **RLE 画像**と**パレット画像**。
- 読むだけのオブジェクト: Q&A（型 4）、スコア（型 5）、フォーマット済みテキスト（型 8）、サブアプリ（型 9）。
- 大きなフレーム: リーダーは受け付けるが、変換 IR の検査は frameSize が 8192 まで。対応方針を決める必要がある。
- 旧 `MMF2` の `mfaBuild >= 5` と LCID、build 282 / 285 / 287 / 289 / 290、v7 固有の差分は未確認。
