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
| events | イベントプログラム（`Evts` / `EvOb` / `Rems` / `EvEd`） | **一部実行**。`EvOb` で対象オブジェクトを解決し、対応した条件・アクションだけ `game/custom/events/events.json` と同梱 GDScript に出力する（`docs/formats/mfu2-events.md`） |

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
| 2 | アクティブ | COICommon + CAnimations（アニメーション→方向→速度・ループ・フレームの画像ハンドル）。全アニメーションを IR に保持し、最初にフレームを持つ (アニメーション, 方向) を初期表示に使う |
| 3 | 文字列 | COICommon + ボックス・フォント・段落（本文と色を取り出し、Godot では Label にする） |
| 5 | スコア | COICommon + プレイヤー・画像・表示設定（Godot では未表現） |
| 6 | ライフ | COICommon + 画像・表示設定（初期値を Label にする） |
| 7 | カウンター | COICommon + 範囲・表示設定・画像（初期値を Label にする） |
| 8 | フォーマット済みテキスト | COICommon + ボックス・色・RTF 本文（Godot では未表現） |
| 9 | サブアプリ | COICommon + パス・サイズ・フラグ（Internal ならフレームハンドル）・末尾の語（Godot では未表現） |
| 32 以上 | 拡張 | COICommon + 任意の CAnimations + 拡張の同一性 + 長さ付きデータ（中身は保持しない）。画像があればスプライト、なければ空プレースホルダー |

Q&A（型 4）は未対応で、当たるとそのフレーム以降の解析を止めて位置を報告する。スコア・フォーマット済みテキスト・サブアプリは読むが、Godot のシーンにはまだ表さない（配置は警告付きで落ちる）。

### 画像のないオブジェクト

`veterok.mfa` で「画像なし」として落ちていた 21 件を調べた結果、原因は 2 種類に分かれた。

- Active 9 件（型 2）は、アニメーション 0 の方向 0 にフレームがなく、後ろのアニメーション（例: `PL_muzf` の 12 番目）に画像があった。以前の `readAnimations` はアニメーション 0・方向 0 のハンドルだけを拾っていたため、見た目があるのに画像なしと判定していた。**最初にフレームを持つ方向**を拾うよう修正し、9 件すべてをスプライトとして出力する。P3 で全アニメーションを IR に載せるようになったため、この「最初にフレームを持つ方向」は初期表示の選択にだけ使う（先頭フレームを `assetId` にする）。
- 拡張 12 件（型 32×1、33×4、34×4、35×1、37×1、38×1）は `hasAnimations` が 0 で、どのアニメーションにも画像がない。本当に見た目を持たないので、空の `Node2D` プレースホルダーとして定義と配置だけを残す（`DefinitionIR.kind = "empty"`）。画像のない背景（型 1）と、フレームが 1 枚もない Active（型 2）も同じ扱い。
- 見た目が未対応なだけのもの（スコア、フォーマット済みテキスト、サブアプリ、画像のないクイック背景、Q&A）はプレースホルダーにせず、従来どおり `W_UNSUPPORTED_ELEMENT` で落とす。プレースホルダーは `I_PLACEHOLDER_OBJECTS` として件数と配置数を 1 回だけ集計する。イベント領域があるファイルは内容を解析し、実行できる行が 1 つも無いフレームだけ `W_EVENTS_NOT_EXECUTED`、未対応の条件・アクションはフレームごとの `W_EVENT_*` で報告する。

### アニメーション（P3）

`CAnimations` のレイアウトは CTFAK の `AnimationObject.cs` と一致する。

- アニメーション数 UInt32。
- 各アニメーション: 名前 CString、方向数 UInt32。
- 各方向: 方向スロット Int32、最小速度 Int32、最大速度 Int32、repeat Int32、repeatFrom Int32、フレーム数 UInt32、画像ハンドル Int32 × フレーム数。

方向スロットは配列位置ではなくファイルに書かれた値（0..31）を使う。`veterok.mfa` では 309 方向レコードのうち 197 件が 0 以外で、0..31 の全スロットが出現した。方向が 0 件の空アニメーションは 336 件中 222 件。フレームが 0 枚の方向も IR には残すが、Godot の SpriteFrames には出さない（0 フレームのアニメーションは再生できないため）。

IR は `ActiveDefinitionIR.animations`（任意）にファイル順の `ActiveAnimationIR` を入れる。各方向は `direction`、`frames`（asset id の列）、`minSpeed` / `maxSpeed`（0..100）、`repeat`、`repeatFrom` を持つ。`assetId` は最初にフレームを持つ (アニメーション, 方向) の先頭フレーム、`frameIndex` はアニメーションを持たない旧 IR の静的 Sprite2D 用に残す。`animations` を持たない旧 IR はそのまま有効。

画像はすべてのアニメーション・方向・フレームのハンドルを解決し、**ハンドルごとに 1 アセットへ重複排除**する。`veterok.mfa` ではアニメーション用に 549 ハンドル、アニメーション外の画像 15 件を含めて 564 テクスチャになった（以前は最初の方向の 64 テクスチャだけ）。デコードできないフレームは理由を出してそのフレームだけ落とす。速度・repeat・repeatFrom の異常値は安全な範囲に丸め、`W_APPROXIMATE` / `W_UNSUPPORTED_ELEMENT` で報告する。

Godot では描画可能な (アニメーション, 方向) ごとに SpriteFrames アニメーションを 1 本作る。名前は `anim_<animation index>_<NFKC でサニタイズした名前>_dir_<direction>` で、名前が空・重複しても一意（同じ方向スロットが重複したら `_2` を付ける）。フレーム順はファイル順、FPS は `frameRate * (clamp(minSpeed) + clamp(maxSpeed)) / 2 / 100`、`loop` は `repeat == 0`。SpriteFrames は `sub_resource` としてオブジェクトシーンに埋め込み、AnimatedSprite2D の `animation` と `autoplay` を最初にフレームを持つ (アニメーション, 方向)、`frame = 0` にする。`centered = false` + `offset`、ActionPoint の Marker2D、配置位置・描画順は Sprite2D のときと同じ。アニメーションを持たない Active と旧 IR は Sprite2D のまま。

近似として残るもの:

- `repeat > 1` は SpriteFrames で回数を表現できないため 1 回再生（loop=false）になり、`W_APPROXIMATE` を出してそのオブジェクトシーンを `approximate` にする。`repeatFrom > 0` は無視され、repeat==0 のループは先頭フレームからになる。`veterok.mfa` では repeat>1 が 5 方向（3 定義）、repeatFrom>0 は 0 件。
- `minSpeed != maxSpeed` の FPS は移動速度を模擬しないため平均値。`veterok.mfa` では 9 方向が該当する。速度 0 は FPS 0（再生しても進まない）。
- 実行時に方向スロットが欠けていたら、円順で最も近い方向にフォールバックする。Fusion の三角関数テーブル（`anTrigo` / `anAntiTrigo`）による厳密な近似と、方向→角度の回転は未実装。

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

`Platformer Engine.mfa` は `node tools/test-fixtures.ts --real=<path>` で Godot 4.5.2 に読み込ませ、**14 シーン・18 テクスチャ・534 ノード**の位置と描画順が期待値と一致した（ZIP 221,683 バイト。イベントは 7 行すべて未実行なので `EventRuntime` は付かない）。`Template.mfa` は 2 シーン・7 ノード。`veterok.mfa` も同じコマンドで **94 シーン・564 テクスチャ・1112 ノード**が一致し、ZIP は 428,734 バイト。`veterok.mfa` は 89 オブジェクト定義と 291 配置をすべて出力し、そのうち 12 定義（配置 12 件）が拡張オブジェクトの空プレースホルダー。Fusion の Active（型 2）55 定義すべてがアニメーションを持ち、336 アニメーション・309 方向・816 フレーム参照を出力した（IR の active 定義 70 には背景系 15 を含む）。4 フレームすべてに `EventRuntime` が付き、38 イベント行が実行される。テクスチャ数と初期アニメーション・フレーム順は Godot 上で SpriteFrames の実値と照合している。どのファイルもリポジトリには含めない（配布元のライセンスに従い、バイナリを同梱しない方針）。

旧 `MMF2`（`mfaBuild` 4 / editor build 257）の手元サンプル 8 件も `complete` まで読めた。`mfaBuild >= 5` は実ファイル未確認。

## 未実装と次の一手

- **イベントの実行（P4 で部分対応）**: `Evts` 内の CEvent → 条件・アクション（負値の Int16 サイズ）、`EvOb` のイベント用オブジェクト表、`Rems` / `EvEd` などのエディタブロックを読む。`ObjectInfo` を `EvOb` のハンドルからフレームのオブジェクトへ解決し、パラメータ（位置・生成・キー・グループ・文字列・倍精度・式）を復号する。定数式だけを評価し、対応した条件・アクションを `game/custom/events/events.json` と `game/runtime/event_runtime.gd` で実行する。未対応の id・式・対象は `W_EVENT_CONDITION_UNSUPPORTED` / `W_EVENT_ACTION_UNSUPPORTED` としてフレームごとに報告する。対応表・実測・制限は `docs/formats/mfu2-events.md`。
- **アニメーションの近似（P3）**: `repeat > 1` と `repeatFrom > 0` は SpriteFrames では表現できず、前者は 1 回再生、後者は無視。`minSpeed != maxSpeed` は平均 FPS。方向の欠落は最近傍で代用し、Fusion の三角関数テーブルや方向→角度の回転は使わない。アニメーション条件（`ANIMPLAYING` / `CMPFRAME` など）、アニメーション付きビットマップフォント、サウンド、フレーム遷移は未対応。
- **インスタンスごとの原点・透明度・サイズ変更**: インスタンスチャンクに格納されている可能性が高い。
- **テキストの見た目**: Label で近似する（フォント・行間・色は Fusion と一致しない）。
- **RLE 画像**と**パレット画像**。
- **空プレースホルダーの中身**: 拡張オブジェクトの内部処理と、画像のない Active の動作は持たない。配置と描画順だけを保持する。
- 読むだけのオブジェクト: Q&A（型 4）、スコア（型 5）、フォーマット済みテキスト（型 8）、サブアプリ（型 9）。
- 大きなフレーム: リーダーは受け付けるが、変換 IR の検査は frameSize が 8192 まで。対応方針を決める必要がある。
- 旧 `MMF2` の `mfaBuild >= 5` と LCID、build 282 / 285 / 287 / 289 / 290、v7 固有の差分は未確認。
