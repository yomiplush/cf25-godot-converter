# MFU2（Clickteam Fusion 2.5 の .mfa）

このアプリが実際に読む形式。実ファイル（下記）と、旧 magic `MMF2` のサンプルで動作を確認済み。

## 根拠にした資料

| 資料 | ライセンス | 使い方 |
|---|---|---|
| [mfa.ilikefemboys.com](https://mfa.ilikefemboys.com/)（Yunivers） | 文書 | 各構造のフィールド順と意味。作者自身が「約 20% しか載っていない」と明記している |
| [CTFAK](https://github.com/CTFAK/CTFAK) | AGPL-3.0 | チャンク形式、オブジェクト／インスタンス／アニメーションの並び、画像の圧縮方法の確認。**コードは複製していない** |
| [Anaconda](https://github.com/fnmwolf/Anaconda)（旧 mmfparser） | GPL | チャンク形式（id 1 バイト + size 4 バイト、id 0 で終端）の裏取り。**コードは複製していない** |
| Halo Zero R36S port の GPL 版 mmfparser | GPL-3.0 | RLE 画像のコマンド配置（0 終端、128 超のリテラル、1〜128 の繰り返し、2 バイト行パディング）の確認。**コードは複製していない** |

3 資料のうち、ヘッダーについては文書と実ファイルが一致する。実ファイルには `MFU2` で始まる現在の形式と、`MMF2` で始まる旧 Multimedia Fusion 2 系の形式があり、両方を読む（「ビルド差・旧形式」を参照）。

## 読む範囲

`src/profiles/mfu2.ts` が次の順に読む。各段階で境界・件数・整合性を検査し、**壊れていればその場で止めて「どこまで読めたか」を返す**。

| 段階 | 構造 | 状態 |
|---|---|---|
| header | `MFU2` / Version / Sub-Version / Editor Version / Editor Build / LCID / 名前・説明・保存パス（CString） | 読む |
| preview | CPreviewImage（サイズ指定のビットマップ。寸法だけ取得） | 読む |
| banks | フォント `ATNF` / サウンド `APMS` / 音楽 `ASUM` / アイコン・画像 `AGMI` | 読む（フォント・音声・音楽はレコードとペイロードまで読む） |
| project | 著者・版・会社・著作権、画面サイズ、フラグ、初期スコア・ライフ、フレームレート、ビルド種別、各種パス | 読む |
| playerControls | プレイヤー数、各プレイヤーの control type、キー配列 | 読む（IR と実行 JSON に載せる） |
| installer | サイズ指定の不透明ブロック | スキップ |
| menu | `CMenuBar`（項目・アクセラレータ）と MDI ウィンドウメニュー・メニュー画像 | 読む。各フレームの `MenuLayer`/`MenuBar`、`runtime/menu_runtime.gd`、`custom/ui/menu.json` として出力し、MENUSELECTED / MENUCHECKED / MENUENABLED / MENUVISIBLE と MENU* アクションを実行する。`CMenuImage` の画像は PNG アセットにし、id がコマンドと一致する場合だけ項目アイコンを設定する。画像 id の対応は未確定のため `menu-images` 警告を残す |
| globals | グローバル値・文字列（CValue） | 読む |
| globalEvents | `CGlobalEvents`（UInt32 サイズ + イベントプログラム） | 読む（下記）。veterok は 959 バイト、他 2 本は 0 |
| qualifiers | 修飾子名と handle | 読む |
| extensions | 拡張の一覧（handle・fileName・name・subType、末尾の Unicode フラグは UInt32） | 読む |
| frames | フレーム表（オフセット）→ 各フレームの名前・サイズ・背景・フラグ・パレット・レイヤー・フェード（CTransition の中身）・**オブジェクト定義・フォルダ・配置** | 読む |
| events | フレームのイベントプログラム（`Evts` / `EvOb` / `Rems` / `EvEd`） | **一部実行**。`EvOb` で対象オブジェクトを解決し、対応した条件・アクションだけ `game/custom/events/events.json` と同梱 GDScript に出力する（`docs/formats/mfu2-events.md`） |
| globalEvents | プロジェクトレベルのイベントプログラム（`KLBE` / `DAEH` / `STVE` / `SJBO`） | **一部実行**。`SJBO` のショートカットを全フレームのオブジェクトへ解決し、各フレームのイベントの後に実行する（下記） |

### ビルド差・旧形式（実測）

editor build 284 の実ファイル `veterok.mfa` を読む過程で、次の差を確認した。Version 6 / 7 の間でレイアウトを分ける箇所は見つかっていない。

| 対象 | 条件 | 確認した形 |
|---|---|---|
| CExtension の末尾 | MFU2 | Unicode フラグは **UInt32**（4 バイト、実測値は 0 または 1）。公開文書も 4 バイト Boolean と記載している |
| CExtension の handle | 全ビルド | オブジェクト型 32 以上から 32 を引いた値と照合する。`veterok.mfa` は handle 0,1,2,3,5,6 で 4 が欠けており、並び順（0 始まりの index）とは一致しない |
| CFrame の password 直後 | editor build 291 以下 | `0x80000000`（空の Unicode CString の長さ語、バイト列は `00 00 00 80`） |
| 同上 | editor build 292 以上 | 長さ `12` に続く 12 バイトの `Ibs\0` + UInt32 2 個（例: `0c 00 00 00 49 62 73 00 ...`） |
| COIExtension | 全ビルド | COICommon の直後に `hasAnimations`（u8）。真なら CAnimations、その後ろに拡張種別・同一性・データ |
| フレーム寸法 | 全ビルド | Int32。実ファイルに 62,400x3,700 があるため、リーダーの固定上限は撤去した。変換側は `maxFrameDimension = 1,000,000` と `maxFramePixels = 1,000,000,000,000`、プレビューは 32 MP まで（超えたら `I_PREVIEW_SKIPPED` でプレビューだけ省略） |
| legacy MMF2 | magic `MMF2` | `mfaBuild` / product / build が UInt32。LCID は `mfaBuild >= 5` のときだけ存在。CExtension に Unicode フラグはない。ヘッダー以降は MFU2 と同じ順序 |

`veterok.mfa` でのバイト列:

- qualifier 数は 1075897 で 0、extension 数は 1075901 で 6、最初のレコードは 1075905 から。1 件目の flag は 1075949 の `01 00 00 00`。1 バイトだけ読むと次のループが handle を 1075950 の `0x01000000`、ファイル名長を 1075954 の `00 00 00 0A` と解釈し、1075958 で `E_LIMIT_EXCEEDED`（`maxStringBytes`）になる。実際の次のファイル名長は 1075957 の `0A 00 00 80`（`bigbox.mfx`）。
- 最初のフレームは 1076427 から。password は 1076463 の `00 00 00 80`、その直後の語 1076467 が `00 00 00 80`（空の Unicode CString）。1076471 が editor X。
- build 292 の `Template.mfa` では、同じ位置に 190853 の `0c 00 00 00 49 62 73 00 ...`（12 バイトの Ibs ペイロード）がある。

### フレーム遷移・ウィンドウタイトル・プレイヤー操作

フレームの `CLayers` の直後は `hasFadeIn`（u8）、真なら CTransition、`hasFadeOut`（u8）、
真なら CTransition の順。CTransition は公開仕様どおり
`DLL 名 CString / モジュール名 CString / DLL handle UInt32 / モジュール ID ASCII 4 /
duration Int32 / flags UInt32 / 色 RGBA 4 バイト / data size UInt32 / data`。
veterok のフレーム 4（雛形）は fade-in だけを持ち、DLL 名・モジュール名・モジュール ID は空、
duration 1010 ms、flags 1、色 0,0,0,0、data size 0 だった。他の 3 フレームと他サンプルには
フレーム遷移が無い。`Mfu2Project.frames[].fadeIn` / `fadeOut` に全フィールドを保持し、
IR では `FrameIR.fadeIn` / `fadeOut`（`durationMs` など）になる。

Godot では遷移の形状（フェード・ディゾルブ・ボックス等）を再現できないため、フレームの
`FrameFx`（CanvasLayer）が全画面の `ColorRect` を確保し、`durationMs` の間だけアルファを
1→0（fade-in）または 0→1（fade-out）にする。色は CTransition の RGB を使い、アルファは 1 に
固定する。この近似は `W_APPROXIMATE`（`frame-transition-color-fade`）で必ず報告する。
`GOLEVEL` / `RESTARTLEVEL` は現在フレームの fade-out を待ってシーンを切り替え、移動先フレームの
fade-in はそのフレーム自身の `FrameFx` が再生する。

フレームフラグ `0x0008`（ウィンドウキャプションにフレーム名を表示）は
`FrameIR.showTitleInWindow` になる。`FrameFx` はフレーム名を `get_window().title` に設定する。
フレームフラグ `0x0400` は「グローバルイベントを実行しない」（NoGlobalEvents）で、
`FrameIR.excludesGlobalEvents` になる。このフレームではグローバルプログラムを実行せず、
`report/events.json` にも `excludesGlobalEvents` として出す。
プロジェクト名は従来どおり `project.godot` の `config/name` に、フレーム名は
`showTitleInWindow` が真のときだけウィンドウタイトルに使う。Platformer Engine と Template の
フレームはフラグ 0x68 で、このビットが立っている。

プレイヤー操作はインストーラ・バイナリ一覧の後、メニュー・グローバル値の前に
`プレイヤー数 Int32`、各プレイヤーの `control type UInt32` と `キー数 Int32`、キー配列
（UInt32 × キー数）が並ぶ。実ファイルは 4 人分・各 16 キー、合成ビルダーは 8 キーで、
リーダーは両方を受け付ける。`control type` は ECtrlType（0 mouse、1〜4 joystick 1〜4、
5 keyboard）。`Mfu2Project.playerControls`、`ProjectIR.playerControls`、実行 JSON の
`playerControls` に先頭 8 キーを載せる。`JOYPRESSED` / `JOYPUSHED` は keyboard のとき
キー配列を Fusion のビット順（up=1, down=2, left=4, right=8, button1..4=16..128）に変換し、
ジョイスティックのときは物理パッドの同じビットを使う。Fusion の内蔵移動エンジンは
未実装なので、この割り当ては移動そのものにはまだ使われない。

### グローバルイベント（CGlobalEvents）

プロジェクトヘッダのグローバル値・文字列の後、グラフィックモード・アイコンハンドル・
qualifier・拡張の直前に、`UInt32 サイズ` とそのバイト数のブロックがある。サイズ 0 は
プログラムなし。フレームのイベント領域に似ているが、先頭の 4 バイト版情報がなく、4 バイトの
タグは逆向きに書かれる（フレームの `Evts` が `STVE`、`EvOb` が `SJBO`、`Rems` が `SMER`、
`HEAD` が `DAEH`）。`veterok.mfa` の 959 バイトのブロックで確認した並び:

| タグ | ペイロード |
|---|---|
| `KLBE` | 4 バイト、ペイロードなし |
| `DAEH` | UInt16 2 個 + UInt32 flags（`veterok` は 1029, 1, 48） |
| `STVE` | UInt32 サイズ + そのバイト数の CEvent 列。CEvent の形はフレームと同じ |
| `SJBO` | UInt32 件数 + EventObject 列。形はフレームの `EvOb` と同じ。ショートカット（ObjectType 2）は 4 バイトのアイコンコード（`OIC2` なら UInt32 の長さ + バイト列、`OIC0` ならコードのみ）が続く |
| `SMER` | 未確認。`Rems` と同じ「件数 + (handle, MFA 文字列)」と仮定して読み、合わなければ止める |
| `!DNE` | 終端 |

`veterok.mfa` の内容は次のとおり。

- `STVE` に CEvent が 1 件。条件はオブジェクト種別 -3・ID -1（START）、アクションは
  オブジェクト種別 34（拡張）・ID 83 / 84 の 2 件。どちらも Window Control の幅・高さを
  式で計算するアクションで、実行行は 1 / 1（条件 1/1、アクション 2/2）。
- `SJBO` にショートカットが 1 件。Handle 0、ObjectType 2、ItemType 34、名前
  「ウィンドウコントロール」、TypeName `LTCW`。`OIC2` のアイコンバッファは 679 バイト。
- `Platformer Engine.mfa` と `Template.mfa` のグローバルイベントはサイズ 0。

グローバルの `SJBO` ハンドルはフレームの `EvOb` ハンドルではない。veterok では
フレーム 0 の `EvOb` ハンドル 3 が同じ Window Control を指すが、グローバル側はハンドル 0。
リーダーは `SJBO` をそのまま `Mfu2Project.globalEvents` に保持し、IR では次のように解決する。

- ObjectType 2（ショートカット）: 全フレームを走査し、`ItemType` と `Name` が一致する
  オブジェクトの定義 ID を集めて 1 つの target group にする。veterok の Window Control は
  全 4 フレームの定義に解決した。
- ObjectType 3（qualifier）: 全フレームのオブジェクトのうち `ItemType` が一致し、COICommon の
  qualifier スロットに `SystemQualifier` を含むものを集める。
- フレーム側の `EvOb` ハンドル（0..）と衝突しないよう、合成する target group の id は
  全フレームの qualifier handle の最大 + 1 から採番する。

IR は `ProjectIR.globalEvents` に `events`（フレームと同じ `EventIR`）、`eventObjects`
（`SJBO` の写し）、`eventQualifiers`（target group）を持つ。実行 JSON では、グローバル
プログラムを 1 回コンパイルして各フレームのプログラムの末尾に追加し、target group を
各フレームの `targetGroups` に加える。グローバルのグループ id は `0x40000000` を足して
フレーム側と分ける。フレーム自身のイベントが 0 行でも、実行可能なグローバルイベントが
あればそのフレームに `EventRuntime` を付ける。

エディタ用の `SPRG` / `NJBO` / `TYAL` はサイズが未文書化のため中身は読まない。ただし宣言長の中で
`!DNE` 終端を探し、見つかればイベントを保持したまま `truncated` にしない。終端が無い場合だけ
`truncated` にする。拡張オブジェクトの behavior blob に埋め込まれた `KLBE` イベントは別の
リーダーで解析し、所有者インスタンスごとのオブジェクトスコープで実行する。
`ProjectIR.behaviours` に所有者・frameId・イベント・対象グループを載せ、`report/events.json` に
統計と行ごとの未対応を出す。`veterok.mfa` のフレーム内には 16 個あり、いずれもプロジェクトの
グローバルイベントではない。

### メニューバー（CMenuBar）

プレイヤー操作・インストーラ・バイナリ一覧の後、グローバル値・文字列の前に `UInt32 サイズ` の
メニューブロックがある。サイズ 0 はメニューなし。中身は 20 バイトのヘッダ:

| フィールド | 型 | 備考 |
|---|---|---|
| headerSize | UInt32 | 20 |
| menuOffset | UInt32 | ヘッダ先頭からの相対位置。実際は 20 |
| menuSize | UInt32 | 項目列（先頭の 4 バイト 0 と全項目）のバイト数 |
| accelOffset | UInt32 | ヘッダ先頭からの相対位置 |
| accelSize | UInt32 | 8 バイト × アクセラレータ件数 |

項目列は先頭の 4 バイト 0 の後、`CMenuItem` の兄弟列。各項目は `UInt16 flags`、`Parent`
フラグ（0x0010）が立っていなければ `UInt16 id`、NUL 終端の UTF-16LE 名、`Parent` なら
子項目列が続く。`Footer` フラグ（0x0080）はその兄弟列の終端。アクセラレータは
`shift u8, pad u8, key u16, command u16, pad u16` の 8 バイト。実ファイル 3 本は同じ
3 トップレベル・合計 19 項目・アクセラレータ 9 件の既定メニューを持つ。項目名には
`\tF2` のようなショートカット表記が含まれ、空名の項目は区切り線。

`Mfu2Project.menu` → `ProjectIR.menu` に項目・アクセラレータ・MDI ウィンドウメニュー index・
メニュー画像を持たせる。ビルドは各フレームに `MenuLayer` / `MenuBar` とトップレベルごとの
`PopupMenu` を出し、`runtime/menu_runtime.gd` が `custom/ui/menu.json` から項目・区切り線・
サブメニュー・初期 disabled/checked・アクセラレータ・トップレベルのニーモニックを構築する。
`MENUSELECTED`（トリガー）/ `MENUCHECKED` / `MENUENABLED` / `MENUVISIBLE` と
`MENUACTIVATE` / `MENUDEACTIVATE` / `MENUCHECK` / `MENUNCHECK` / `MENUSHOW` / `MENUHIDE` /
`SENDMENUCMD` を実行し、パース済みメニューに無い id は `W_EVENT_*`（理由 `target`）に残す。
`CMenuImage` の画像ハンドルは画像バンクから復号して PNG アセットにし、`report/menu.json` に
`assetId` を出す。画像 id がメニューコマンド id と一致する場合だけ `PopupMenu.set_item_icon` で
項目アイコンを設定する。実サンプルは id が 0xFFFE でどのコマンドにも一致しないため
`menu-images` 警告は残る。項目列が読めない `CMenuBar` はメニューを出力せず、
`W_UNSUPPORTED_ELEMENT`（`menu-bar`）で止める。

旧 MMF2 のメニュー名は ANSI の NUL 終端文字列として読み、失敗したら UTF-16 を 1 回試す。
メニューの項目名の `&` は取り除き、トップレベルの 1 文字をニーモニックとして `menu.json` に残す。
`MenuLayer` は Alt+文字でそのメニューを開ける。項目名の `\t` 以降はショートカット表記として
取り除く。

### 振る舞いに埋め込まれたイベント

各オブジェクトの COICommon には `UInt32 ビヘイビア数`、各ビヘイビアの
`MFA 文字列の名前`、`UInt32 データサイズ`、`そのバイト数` が並ぶ。データが
`KLBE` / `EBLK` で始まる場合は、グローバルイベントと同じ `KLBE` / `DAEH` / `STVE` /
`SJBO` / `!DNE` のリーダーで読む。解析結果は `ProjectIR.behaviours` と
`report/events.json` の `behaviours` に名前・データサイズ・イベント数・条件/アクション数・
イベントオブジェクト数・タグ・truncated を出す。生データは
`game/custom/events/behaviours/NNNN.bin` に保存し、`rawPath` も報告する。所有者定義の
インスタンスごとにイベントを実行する。`SJBO` の Flags bit 0（0x0001）が「このオブジェクト」
を表し、保存された名前が古くても所有者へ解決する。`eventsRead` が false のプログラムは
`behaviour-events-not-read` として警告する。veterok は 16 件、Platformer Engine は 9 件を
持ち、すべてイベントプログラムを含む（実行可能行は veterok 25/41、Platformer 44/139）。
Template は 0 件。

### オブジェクト

`CObjectInfo` の後にチャンク列（`id: u8`、`size: u32`、`id 0` で終端）があり、その後に型別ローダが続く。実装済みの型:

| 型 | 名前 | 読み取り |
|---|---|---|
| 0 | クイック背景 | 障害物種別・衝突種別・幅/高さ・shape・枠・塗り・色 1/2・フラグ・画像ハンドル。画像があればスプライト、画像がなく solid / gradient なら `ColorRect`、それ以外は空プレースホルダー |
| 1 | 背景 | 障害物種別・衝突種別・画像ハンドル |
| 2 | アクティブ | COICommon + CAnimations（アニメーション→方向→速度・ループ・フレームの画像ハンドル）。全アニメーションを IR に保持し、最初にフレームを持つ (アニメーション, 方向) を初期表示に使う。初期アルテラブル文字列も IR に載せる |
| 3 | 文字列 | COICommon + ボックス・フォントハンドル・色・配置フラグ・段落（本文を Label にする） |
| 4 | Q&A | COICommon + ボックス・質問のフォント/色/フラグ・質問段落・回答のフォント/色/フラグ・回答段落列（Label 1 つ + Button 列）。回答段落ごとの flags を読み、0x0100 を「正解」として IR の `correct` に入れる |
| 5 | スコア | COICommon + プレイヤー・画像・テキストフラグ・色・フォントハンドル・幅・高さ（プロジェクトの初期スコアを Label にし、player を IR に載せる） |
| 6 | ライフ | COICommon + プレイヤー・画像・テキストフラグ・色・フォントハンドル・幅・高さ（プロジェクトの初期ライフを Label にし、player を IR に載せる） |
| 7 | カウンター | COICommon + 範囲・表示設定・色 1/2・画像・フォントハンドル・幅・高さ（初期値を Label にする） |
| 8 | フォーマット済みテキスト | COICommon + ボックス・フラグ・色・RTF 本文（プレーンテキストと最初のフォント/サイズを Label にする） |
| 9 | サブアプリ | COICommon + パス・サイズ・フラグ（Internal ならフレームハンドル）・末尾の語（`[Sub-Application]` の Label プレースホルダー） |
| 32 以上 | 拡張 | COICommon + 任意の CAnimations + 拡張の同一性 + 長さ付きデータ（中身は保持しない）。拡張は型番号 32 以上から 32 を引いた値と拡張レコードの handle を照合する。画像があればスプライト、なければ空プレースホルダー |

公開資料の `CObjectInfo` が定義する型は 0〜9 と 32 以上の拡張で、10〜31 は表にない。
10〜31 に当たると `E_PROFILE_UNKNOWN`（`undocumented object type`）で停止し、読めた位置を報告する。

COICommon の値リスト（数値）に加え、文字列リストも読み、Active / 空プレースホルダー / Text の
IR 定義に初期アルテラブル文字列として載せる。Score / Lives の player はリーダーが読み、
実行時のシステムアクションのプレイヤー番号でフィルタする。

### 修飾子（qualifier）とイベント用グループ

プロジェクトの qualifiers セクションは `CQualifier`（名前 CString + handle UInt32）の列で、
リーダーは名前と handle を別々に保持する（`Mfu2Project.qualifiers` / `qualifierHandles`）。
各オブジェクトの COICommon には qualifier スロットが 9 個分（Int16 × 9、実質 8 + 余白）あり、
所属する qualifier の id が入る。イベントの `EvOb` では ObjectType 3 が qualifier / グループ参照で、
`SystemQualifier` がスロットの id、`ItemType` がオブジェクト種別、名前が `Group.霧` などの
表示名になる。これは実行時に参照できるグループであり、編集専用のラベルではない。
`mfu2ToConversion` は同じ種別でスロットに id を持つオブジェクト定義をメンバーとして
`FrameIR.eventQualifiers` に展開し、条件・アクション・式・位置・CREATE の親を
`targetDefinitionIds` / `targetQualifierId`（位置は `parentDefinitionIds` / `parentQualifierId`）へ
解決する。実行 JSON では `qualifier:<EvOb handle>` をキーに `targetGroups` でメンバー定義を引く。

`veterok.mfa` と `Platformer Engine.mfa` ではプロジェクト側の qualifier 一覧は 0 件で、
実際にイベントが参照するグループは EvOb ObjectType 3 にだけ存在した。組み込み qualifier のように
オブジェクトのスロットへ id が書かれないものは、この方式ではメンバーを解決できない。

### 背景の障害物と衝突マスク

背景（型 1、COIBackdrop）は障害物種別（EObstacleType: 0 none / 1 solid / 2 platform / 3 ladder /
4 transparent）、衝突種別（ECollisionType: 0 fine / 1 box）、画像ハンドルを持つ。クイック背景
（型 0、COIQuickBackdrop）は同じ 2 種別に加えて幅・高さ・shape・枠・塗り・画像ハンドルを持つ。
IR の Active / Empty 定義には、背景由来なら `obstacle`（solid / platform のみ）と `collision`
（box / fine）を、拡張なら `extensionName` / `extensionFile` を入れる。Active や拡張でも
`OEFLAG_BACKGROUND` (0x2) と障害物ビット（newObjectFlags の 0x10 solid / 0x20 platform）が
立っていれば障害物として扱い、0x4 で box 衝突になる。

実行時の `2:-23` / `2:-13` は、対象と同じレイヤーの solid / platform 障害物だけを対象にする。
none / ladder / transparent は障害物として数えない。box は矩形、fine は生成したテクスチャの
アルファ面で判定する。Fusion のプリコンパイル済み colMask は再現しない。クイック背景や画像の
ない障害物は実行時の形状を作れないため、そのフレームには `collisionMasksIncomplete` が付き、
背景衝突条件は `reason: "mask"` で実行しない。

### 画像のないオブジェクト

`veterok.mfa` で「画像なし」として落ちていた 21 件を調べた結果、原因は 2 種類に分かれた。

- Active 9 件（型 2）は、アニメーション 0 の方向 0 にフレームがなく、後ろのアニメーション（例: `PL_muzf` の 12 番目）に画像があった。以前の `readAnimations` はアニメーション 0・方向 0 のハンドルだけを拾っていたため、見た目があるのに画像なしと判定していた。**最初にフレームを持つ方向**を拾うよう修正し、9 件すべてをスプライトとして出力する。P3 で全アニメーションを IR に載せるようになったため、この「最初にフレームを持つ方向」は初期表示の選択にだけ使う（先頭フレームを `assetId` にする）。
- 拡張 12 件（型 32×1、33×4、34×4、35×1、37×1、38×1）は `hasAnimations` が 0 で、どのアニメーションにも画像がない。本当に見た目を持たないので、空の `Node2D` プレースホルダーとして定義と配置だけを残す（`DefinitionIR.kind = "empty"`）。画像のない背景（型 1）と、フレームが 1 枚もない Active（型 2）も同じ扱い。
- スコア・ライフ・カウンター・文字列・フォーマット済みテキスト・Q&A・サブアプリは Label / Control として出力する。画像のないクイック背景は塗りが solid / gradient なら `ColorRect`、それ以外は空の `Node2D` にする。追加の近似は `W_APPROXIMATE`（`rtf-formatting`、`sub-application-placeholder`、`quick-backdrop-gradient` / `quick-backdrop-shape` / `quick-backdrop-border` など）で報告する。画像も塗りもない定義（Active・背景・拡張・画像のないクイック背景）は空の `Node2D` プレースホルダーとし、`I_PLACEHOLDER_OBJECTS` で件数と配置数を 1 回だけ集計する。イベント領域があるファイルは内容を解析し、実行できる行が 1 つも無いフレームだけ `W_EVENTS_NOT_EXECUTED`、未対応の条件・アクションはフレームごとの `W_EVENT_*` で報告する。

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
2. 画素形式（`EImageFormat`）: 0〜9 すべてに対応。3（パレット）はフレームのパレット、フレームに無ければ画像バンクのパレットを使う。5（JPEG）はデコードせず原本の `.jpg` を Godot のインポーターへ渡す。
3. フラグ `0x01`（RLE）/ `0x02`（RLEW）/ `0x04`（RLET）は CTFAK の `ImageHelper.ReadRLE` のコマンド列に従う。0 で終端、128 より大きい値は `(値 - 128)` 個のリテラル点、1〜128 は次の点をその回数繰り返す。点のサイズは形式ごとに 1/2/3/4 バイト。行は 2 バイト境界に揃えるパディング点を含む場合と含まない場合があるため、両方を試す。公開資料は RLEW / RLET の仕様を明記していないので RLE と同じストリームと仮定し、`W_APPROXIMATE`（`rle-variant-0x...`）を出す。
4. LZX の展開結果に対して RLE を適用する。別アルファ面は RLE ストリームの後ろに続く。
5. 行レイアウトはデータ長から選ぶ。MFA は画素を詰めるが、コンパイル済みビルドは 4 バイト境界にパディングする。画素行とアルファ面の詰め/パディングの組み合わせを列挙し、長さが完全一致する候補を優先する。実ファイルには「画素は詰め、アルファ面は 4 バイト境界」の組み合わせ（50×50、flags `0x18`）があり、以前は画素行をパディングありと誤判定していた。Platformer Engine と Template に各 1 件、合計 28 件のアルファ付き画像のうち 2 件がこの組み合わせだった。
6. フラグ `0x10`（Alpha）のとき、パレット・4・6・7・8 に 1 バイト/画素の別アルファ面を適用する。`0x80`（RGBA）は形式 8 の 4 バイト目をアルファとして使う。`0x10` と `0x80` のどちらも無いパレット・4・6・7・8 は透明色キーを適用する。
7. format 5（JPEG）は再エンコードせず `.jpg` として出力する。LZX なら展開後のバイト列を渡す。透過（Alpha フラグや透明色）は JPEG のパススルーでは適用できないため `W_APPROXIMATE`（`jpeg-transparency`）にし、静止プレビューには描かない（`jpeg-preview-omitted`）。
8. 未知の形式、パレットの無い形式 3、壊れた RLE/JPEG は理由付きで `E_ASSET_UNSUPPORTED` にし、その画像だけを落とす。

実サンプル（3 本 + CTFAK 同梱の template）の画像 643 件はすべて形式 4、flags `0x08` または `0x18` だった。RLE / RLEW / RLET、形式 3（パレット）、形式 5（JPEG）は実ファイルでは 0 件で、新しい経路は合成フィクスチャだけで確認している。CTFAK / Anaconda の実装は画素の並びとフラグの意味の裏取りに使い、コードは複製していない。

### 音声バンク（APMS / ASUM）

どちらも `ASCII 4 バイト + UInt32 件数` の後ろに固定形式のレコードが続く。

| フィールド | 型 | 内容 |
|---|---|---|
| Handle | UInt32 | サウンド/音楽のハンドル。`veterok.mfa` では 0 始まり（0..18） |
| Checksum | UInt32 | 内容のチェックサムとされるが未使用 |
| References | UInt32 | 参照数 |
| Data Size | UInt32 | データ長。通常は名前のバイト数を含む |
| Flags | UInt32 | 下記。`veterok.mfa` の 19 件はすべて `0x0001` |
| Frequency | UInt32 | 常に 0 のサンプルだけを確認 |
| Name Length | Int32 | 名前の UTF-16 コード単位数 |
| Name | UTF-16LE | 名前。固定長の余りは NUL |
| Data | UInt8[] | ファイル本体（名前を除く） |

フラグ（公開仕様）: `0x0001` WAVE、`0x0002` MIDI、`0x0010` Load on Call、
`0x0020` Play from Disk。0x20 が立つ場合は名前が Data Size に含まれない形なので、
名前を先に読んでから Data Size バイトを読む。それ以外は Data Size 全体を読み、先頭の
`Name Length * 2` バイトを名前として分離する。名前の末尾の NUL は取り除く。

**実測**: `veterok.mfa` の 19 件はすべて `APMS` の平文レコードで、Data は無圧縮の
RIFF/WAVE PCM だった。サウンドバンクを zlib で包む例は今回のサンプルには無い。
`Template.mfa` / `Platformer Engine.mfa` はサウンド 0 件、3 サンプルとも音楽 0 件。

音楽バンクは公開仕様ではサウンドと同じ平文レイアウト。ただし CTFAK の音楽読み取りは
ハンドルの後に「展開後サイズ UInt32 + 圧縮後サイズ UInt32 + zlib」を読む実装になっており、
書き込み側は平文を書いている。本リーダーは公開仕様どおり平文を既定とし、ハンドルの後ろが
実際に zlib として展開できるレコードだけを圧縮形として受け付ける。実ファイルでの確認は
音楽 0 件のため未実施で、合成テストは平文レコードだけを使っている。

イベントからの参照は `PARAM_SAMPLE` / `PARAM_MUSIC`（パラメータ code 6 / 7 / 35 / 36）。
中身は `Int16 handle, UInt16 flags, 名前` で、名前は長さ UInt32 の後に UTF-16LE
（この用途では長さ語の Unicode ビットが立たない実ファイルがあるため、MFA では UTF-16 として読む）。
`veterok.mfa` の `PLAYSAMPLE` 34 件は、それぞれこのハンドルでサウンドを指していた。

形式の判定はバンクのフラグではなく先頭バイトで行う。

| 判定 | 出力 |
|---|---|
| `RIFF` + `WAVE`、fmt の形式コード 1（PCM）または 3（IEEE float） | `.wav` のまま `game/assets/audio/` |
| `OggS` で先頭 256 バイトに `vorbis` | `.ogg` のまま `game/assets/audio/` |
| 非 PCM の WAV（ADPCM など）、Ogg Opus / 不明コーデック、MIDI、FLAC、MP3、MOD/XM/IT/S3M、Amiga IFF、未判別 | 変換せず `game/custom/audio/raw_NNNN.bin` に原物保存し、`W_AUDIO_FORMAT_UNSUPPORTED` を形式別件数付きで出す |

WAV のチャンネル・サンプルレート・ビット数はヘッダから読み、`report/audio.json` に記録する。
Godot のインポーターが扱えない形式を拡張子だけ変えて通すことはしない。

### フォントバンク（ATNF）とテキスト

`ATNF` の後ろは `UInt32 件数`、その後に 108 バイト固定のレコードが続く。

| フィールド | 型 |
|---|---|
| Handle | UInt32 |
| Checksum / References / 未使用サイズ | UInt32 × 3 |
| LOGFONTW | 92 バイト（下記） |

LOGFONTW は `height, width, escapement, orientation, weight` の Int32 × 5、
`italic, underline, strikeOut, charset, outPrecision, clipPrecision, quality, pitchAndFamily` の
UInt8 × 8、フェイス名 32 個の UTF-16 コード単位（64 バイト）。

**バンクにフォントファイルやビットマップ字形は無い**。`ATNF` はフェイス名と属性の参照だけで、
フォントの実体は実行環境（Windows）のフォントに依存する。フォントバンクの外にある埋め込み
フォント（TrueType 等）は探索しておらず、実装も未対応。Godot では `SystemFont` の `font_names` にフェイス名を入れ、
`font_weight` / `font_italic` を設定する近似にしている。フェイスが無い環境では Godot の
システムフォールバックになる。

オブジェクトからの参照:

| オブジェクト | フォントの位置 | 追加で読むもの |
|---|---|---|
| 文字列（型 3） | COICommon + 幅・高さの直後の UInt32 | 色（RGBA）、配置フラグ（0x001 中央、0x002 右、0x004 上下中央、0x008 下、0x200 レリーフなど）、段落 |
| カウンター（型 7） | 画像配列の後ろの UInt32 | 色 1 / 色 2、幅・高さ |
| スコア（型 5）/ ライフ（型 6） | テキストフラグ・色の後ろの UInt32 | プレイヤー、画像、テキストフラグ、色、幅・高さ |

`0xFFFFFFFF` のフォントハンドルは「フォント未指定」で、その場合は Godot の既定フォントになる。
実ファイルの `Platformer Engine.mfa` はフォント 1 件（ハンドル 1、フェイス `Free Pixel`、
高さ −27、ウェイト 400）で、文字列のフォントハンドルは 1 だった。`veterok.mfa` は
フォントバンク 0 件で、カウンターのフォントハンドルはすべて `0xFFFFFFFF`。

Godot の Label には `SystemFont` のサブリソース、`theme_override_font_sizes/font_size`、
テキスト色、`horizontal_alignment` / `vertical_alignment` を設定する。サイズは LOGFONT の
高さの絶対値（−27 なら 27）。カウンター・スコア・ライフは Fusion のテキスト表示に合わせて
右寄せ・上下中央、文字列は配置フラグから決める。フォントを参照しているのに解決できない場合は
`W_FONT_UNRESOLVED`、解決できた参照は `W_FONT_APPROXIMATE` として報告する。

未対応: 下線・打ち消し線・文字集合の Label への反映、行間、複数段落のレイアウト、
文字列のビットマップフォント、埋め込み TrueType の取り出し。カウンターの数字画像表示も
Label 1 つに近似している。

## 実ファイルでの確認

| ファイル | SHA-256 | 結果 |
|---|---|---|
| `Template.mfa`（ctf-examples） | `8c9caae5…` | 1 フレーム / 0 オブジェクト / 15 画像 / フォント・音声 0、`complete` |
| `Platformer Engine.mfa`（ctf-examples） | `2bac02a1…` | 1 フレーム 1280x360 / 2 レイヤー / 12 オブジェクト / 82 配置 / 33 画像 / フォント 1 / 音声 0、`complete` |
| `veterok.mfa`（第三者提供・非同梱） | `d869d9c4…` | 4 フレーム / 5 レイヤー / 89 オブジェクト / 291 配置 / 593 画像 / 6 拡張 / 効果音 19（すべて WAV PCM）/ フォント 0、`complete` |

`Platformer Engine.mfa` は `node tools/test-fixtures.ts --real=<path>` で Godot 4.5.2 に読み込ませ、**14 シーン・19 テクスチャ・546 ノード**の位置と描画順が期待値と一致した（ZIP 276,121 バイト。文字列の Label は `SystemFont` の `Free Pixel`、サイズ 27、中央・上下中央、白で一致）。`Template.mfa` は 2 シーン・1 テクスチャ・17 ノード（ZIP 13,214 バイト）。`veterok.mfa` も同じコマンドで **94 シーン・565 テクスチャ・1138 ノード**が一致し、ZIP は 950,068 バイト（効果音 19 件の `.wav`、グローバルイベントの `global.bin`、振る舞いの生データ、`app_state.gd`、メニューの `runtime/menu_runtime.gd` と `custom/ui/menu.json` を含む）。`veterok.mfa` は 89 オブジェクト定義と 291 配置をすべて出力し、そのうち 12 定義（配置 12 件）が拡張オブジェクトの空プレースホルダー。Fusion の Active（型 2）55 定義すべてがアニメーションを持ち、336 アニメーション・309 方向・816 フレーム参照を出力した（IR の active 定義 70 には背景系 15 を含む）。4 フレームすべてに `EventRuntime` が付き、フレームイベントは 342 行中 252 行、振る舞いイベントは 16 件・41 行中 25 行が実行可能（`PLAYSAMPLE` 34 件はすべて解決し、そのうち 2 行が実行可能）。テクスチャ数と初期アニメーション・フレーム順は Godot 上で SpriteFrames の実値と照合している。どのファイルもリポジトリには含めない（配布元のライセンスに従い、バイナリを同梱しない方針）。

旧 `MMF2`（`mfaBuild` 4 / editor build 257）の手元サンプル 8 件も `complete` まで読めた。`mfaBuild >= 5` は実ファイル未確認。

## 未実装と次の一手

- **イベントの実行（P4 で部分対応）**: `Evts` 内の CEvent → 条件・アクション（負値の Int16 サイズ）、`EvOb` のイベント用オブジェクト表、`Rems` / `EvEd` などのエディタブロックを読む。プロジェクトの `CGlobalEvents` も同じ CEvent / EventObject で読み、各フレームのイベントの後に実行する（上記）。veterok は 342 行中 252 行が実行可能で、条件 884/884・アクション 691/691 に意味を実装した。振る舞い用の埋め込みイベントは所有者インスタンスごとに実行し、メニューバーは Godot の MenuBar として出力して MENU* 条件・アクションを実行する。`SPRG` / `NJBO` / `TYAL` はサイズが未文書化のため中身は読まないが、宣言長の中で `!DNE` 終端を探し、見つかれば `truncated` にしない。`ObjectInfo` を `EvOb` のハンドルからフレームのオブジェクトへ解決し、パラメータ（位置・生成・キー・グループ・文字列・色・倍精度・式）を復号する。定数式だけでなく、オブジェクト式・グローバル値/文字列・Window Control の式（6 / 9 / 10 を含む）・Clickteam Movement Controller の `DistObjects`・Ini の式 32:80・Active の式 2:19 / 2:83・Text の式 3:40 / 3:41 を実行時に評価し、対応した条件・アクションを `game/custom/events/events.json` と `game/runtime/event_runtime.gd` で実行する。`CMenuImage` は画像を PNG にし、id がコマンドと一致する場合だけ項目アイコンにする。未対応の id・式・対象は `W_EVENT_CONDITION_UNSUPPORTED` / `W_EVENT_ACTION_UNSUPPORTED` としてフレームごとに報告し、外部プログラム操作は `W_EVENT_ACTION_APPROXIMATE` として記録だけを行う。対応表・実測・制限は `docs/formats/mfu2-events.md`。
- **アニメーションの近似（P3）**: `repeat > 1` と `repeatFrom > 0` は SpriteFrames では表現できず、前者は 1 回再生、後者は無視。`minSpeed != maxSpeed` は平均 FPS。方向の欠落は最近傍で代用し、Fusion の三角関数テーブルや方向→角度の回転は使わない。アニメーション条件（`ANIMPLAYING` / `CMPFRAME` など）、アニメーション付きビットマップフォントは未対応。フレーム遷移は `FrameFx` の ColorRect フェードで近似する（上記）。
- **音声の未対応形式**: 非 PCM WAV（ADPCM など）、MIDI、Ogg Opus、FLAC、MP3、トラッカー形式、Amiga IFF、未判別のバイト列は原物保存。Ogg Vorbis は実装したが実ファイル未確認。音楽バンクは 3 サンプルとも 0 件で、実データでの再生は未確認。
- **フォントの近似**: `ATNF` は LOGFONTW 参照のみで、埋め込みフォントとビットマップフォントは未対応。Label では下線・打ち消し線・文字集合・行間・複数段落を扱わず、`SystemFont` が実行環境に無い場合はフォールバックする。
- **インスタンスごとの原点・透明度・サイズ変更**: インスタンスチャンクに格納されている可能性が高い。
- **テキストの見た目**: Label で近似する（フォントは `SystemFont`、行間・折返しは未対応で Fusion と一致しない）。フォーマット済みテキストは RTF のプレーンテキストと最初のフォント/サイズだけを使い、色・太字/斜体の途中変更・表・画像・リンクは捨てる。Q&A の質問と回答は Label / Button にし、回答クリックを QEXACT / QFALSE / QEQUAL のイベントへ接続した。質問中の一時停止とボタンのレリーフ・配置フラグは再現しない。
- **空プレースホルダーの中身**: 拡張オブジェクトの内部処理と、画像のない Active の動作は持たない。配置と描画順だけを保持する。
- **画像の未確認部分**: RLEW / RLET は RLE と同じストリームと仮定している（`W_APPROXIMATE` を出す）。JPEG はパススルーで、透過は適用せず静止プレビューにも描かない。RLE・パレット・JPEG の実ファイルは手元に 0 件で、合成フィクスチャのみで検証した。同じパレット画像が複数フレームで別パレットを使う場合は最初のフレームのパレットで固定し、`palette-image-shared-across-palettes` を報告する。
- **オブジェクトの未確認部分**: クイック背景の gradient は色 2 を捨てて色 1 の `ColorRect` にし、楕円・線・枠は矩形に近似する。サブアプリは埋め込まず `[Sub-Application]` Label にする。Q&A の回答ボタンは操作でき、Q&A の条件・アクションは実行できる（質問中の一時停止は未再現）。スコアとライフは初期値の Label で、`SETSCORE` / `ADDSCORE` / `SUBSCORE` / `SETLIVES` / `ADDLIVES` / `SUBLIVES` によるフレーム内の Label 更新と、player 番号による対象の絞り込みに対応したが、フレームをまたぐ値の保持は未対応。Q&A・スコア・フォーマット済みテキスト・サブアプリ・塗りだけのクイック背景・カーソルアクション・スコア/ライフのシステムアクションは実ファイルに 0 件で、合成フィクスチャのみで検証した。
- 公開資料が定義しないオブジェクト型 10〜31 は推測せず `E_PROFILE_UNKNOWN` で停止する。
- 大きなフレーム: 上限は `maxFrameDimension` 1,000,000 / `maxFramePixels` 10^12。32 MP を超えるフレームは Godot のシーンとサイズは出力するが、静止プレビューを `I_PREVIEW_SKIPPED` 付きで省略する。数千万画素のフレームを Godot で描画した場合の性能は未確認。
- 旧 `MMF2` の `mfaBuild >= 5` と LCID、build 282 / 285 / 287 / 289 / 290、v7 固有の差分は未確認。
