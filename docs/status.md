# 作業状況

最終更新: 2026-12-23 / 対象段階: P0・P1・P2・P3・P4

設計書 `設計書.md` の「最初の実装セッション」に従い、P0（基盤と形式判定）と P1（合成 IR → Godot プロジェクト）を実装した。実 MFA の本文解析は P2 節、アニメーションは P3 節、イベント実行は P4 節に記録している。

## 実行環境（この記録を取った環境）

| 項目 | 値 |
|---|---|
| OS | Linux (x86_64) |
| Node | 24.23.0 |
| npm | 11.21.3 |
| Godot | 4.5.2.stable.official.6ce3de25a |
| Godot 配布物 | `Godot_v4.5.2-stable_linux.x86_64.zip` / sha256 `87f6e6be292929e363d15ed9052f277b2ba4e95ed994e1e099048097be2dfd03` |
| ブラウザ試験 | Playwright 1.66.1 / Chromium・Firefox（ヘッドレス） |
| Pages ビルド | Node 24.23.0（`.nvmrc`）/ npm 10.9.9（Pages 既定） |

Godot は開発機と CI の検査にだけ使い、変換時に呼ばない。

## P0: 基盤と形式判定 — 一部合格

実装したもの:

- Vite 8 + TypeScript 7（strict、`noUncheckedIndexedAccess`）+ Preact 11。依存はすべて固定版（`package.json` に完全一致、`package-lock.json` をコミット）。
- `src/core/bytes.ts`: `File.slice` 前提の `ByteSource` と、境界・符号・桁あふれを検査する `Cursor`。
- `src/core/limits.ts`: 上限を 1 か所に集約。値は `budget`（設計上の目標）と `measured`（実測）を区別する。現時点で `measured` は無い。
- `src/profiles/detect.ts`: `MMF2` マジックとヘッダー 5 項目の読み取り、未知入力の拒否。
- `src/ui`、`src/worker`: 「準備完了」まで入力を無効化し、以降は Worker とだけ通信する画面。

実行したコマンドと結果:

```sh
npm ci
npm run typecheck   # 成功（アプリ・ツールの 2 プロジェクト）
npm run test        # 93 tests passed
npm run build       # 成功。dist は gzip 前で worker 50 KiB + アプリ 80 KiB
npx playwright test # 12 passed (Chromium 6 + Firefox 6)
```

CI（GitHub Actions `ci`）でも同じ内容が通っている: typecheck / 93 tests / build / `check:dist` / ブラウザ試験 12 件 / Godot 受入試験。所要 1〜2 分。

合格:

- 空・切断・非 MFA（ZIP など）を例外ではなく診断コードで停止する（`tests/detect.test.ts`、`tests/bytes.test.ts`）。
- 保存ボタンまで通信が 0 件（`e2e/convert.spec.ts` が production ビルドで `request` を監視）。
- `public/_headers` の本番 CSP を実際に付けて動作する（CSP 違反 0 件）。`connect-src 'none'` でも Worker・Blob プレビュー・ZIP 保存が通る。
- Chromium と Firefox の両方で、デモ変換・保存 ZIP の中身・MFA 拒否・言語切替が通る。

未合格・未検証:

- **実 MFA での確認は 0 件。** `VERIFIED_PROFILES` は空で、実 MFA は必ず `E_PROFILE_UNVERIFIED` で止まる。読めたヘッダー値は画面に出すので、ビルド番号の採取には使える。
- `MMF2` 以降のレイアウトは第三者の参照実装から得た仮説であり、実物で確かめていない（`docs/formats/mfa-header.md`）。
- WebKit と iPad Safari は未実行。

次の作業:

1. `docs/fixtures/how-to-make-minimal-mfa.md` の手順で最小サンプルを採取し、`fixtures/manifest.json` に記録する。
2. 採取したビルドだけ `VERIFIED_PROFILES` に追加する。
3. ヘッダー以降のセクション境界を `docs/formats/` に追記する（P2 の前提）。

## P2: 実 MFA（MFU2）→ IR → Godot — 部分合格

`MFU2` の実ファイルを読み、フレーム・レイヤー・オブジェクト定義・配置・画像を変換できるようにした。イベントは読む（実行は P4 節）。

- 根拠: 公開仕様（mfa.ilikefemboys.com）、CTFAK（AGPL・参照のみ）、Anaconda（GPL・参照のみ）。**コードは複製していない**。詳細は `docs/formats/mfu2.md`。
- 変換できるもの: 場面名・サイズ・背景色、レイヤー（可視・スクロール係数）、アクティブ/背景/クイック背景/文字列/カウンター/ライフ/拡張の定義、配置（座標・レイヤー）、画像（zlib + RGB/RGBA/16bit、アルファ面、色キー）。音声バンク・音楽バンク・フォントバンクの内容は「音声・フォント」節で扱う。
- 画像のないオブジェクト: 最初のアニメーション/方向だけで画像ハンドルを集めていたため、`veterok.mfa` の Active 9 件が「画像なし」として落ちていた。実際はアニメーション 0 の方向 0 が空で、後ろのアニメーションに画像がある。**最初にフレームを持つ方向**を使うようリーダーを修正し、9 件すべてをスプライトとして出力した。拡張 12 件（型 32〜38）はどのアニメーションにも画像がなく、本当に見た目を持たないため、空の `Node2D` プレースホルダーとして定義と配置だけを残した。プレースホルダーは `I_PLACEHOLDER_OBJECTS` で 1 回だけ集計する。
- 追加した読み取り: editor build 284 の `veterok.mfa` で、CExtension の Unicode フラグが **4 バイト**（1 バイトではない）こと、frame の password 直後が build 291 以下では空の Unicode CString `0x80000000`、build 292 以上では 12 バイトの `Ibs\0` ペイロードであることを確認した。COIExtension の `hasAnimations` + CAnimations、スコア（型 5）・フォーマット済みテキスト（型 8）・サブアプリ（型 9）のローダも追加し、旧 `MMF2` ヘッダー（LCID は `mfaBuild >= 5` のみ、CExtension にフラグなし）も読む。
- 文字列・カウンター・ライフは **Label** として出力する（Fusion の独自描画のため近似）。フォントはフォントバンクの LOGFONTW 参照を読み、`SystemFont` による近似にする（「音声・フォント」節）。参照が無い場合は Godot 既定フォント。
- イベント: `Evts` ブロックを読み、CEvent の件数と条件/アクションの ID・フラグ・**組み込み条件/アクション名**を `report/events.json` に出す（Platformer Engine は 7 イベント / 7 条件 / 7 アクション。中身は REMARK が 5 件、ALWAYS→CDISPLAY が 1 件、アクティブのオブジェクト固有条件 2:−17 → アクション 2:2 が 2 件。オブジェクト固有の ID は公開仕様に表がないが、P3/P4 では CTFAK の Active アクション表から対応分だけ名前と意味を追加した。`.001` も同じ 7 件だった）。パラメータは `code` ごとの包みから CExpression を復号し、LONG リテラル値を取り出す。
当時は未復号だった文字列・倍精度などと実行系は P4 節で追加した（`REMARK` の本文は現在も未復号）。生バイトは `game/custom/events/*.bin` に保存し、`report` に明記する。イベントの警告は専用の `W_EVENTS_NOT_EXECUTED` に分け、`W_UNSUPPORTED_ELEMENT` は実際に変換できなかった要素（スコア・フォーマット済みテキスト・サブアプリなど）にだけ使う。
- 変換しないもの: RLE/パレット/JPEG 画像。停止位置と未解釈バイト数を必ず報告する。

実行した検証:

```sh
node tools/test-fixtures.ts --real="/path/to/Platformer Engine.mfa"
# demo-ir:        PASS scenes=3  textures=1  nodes=22
# event-ir:       PASS scenes=4  textures=1  nodes=24  zipBytes=12853 events=1 runtimes=1
# synthetic-mfu2: PASS scenes=4  textures=2  nodes=24  zipBytes=17268 events=1 runtimes=1
# real-mfa:       PASS scenes=14 textures=18 nodes=534  zipBytes=222994 events=0

node tools/test-fixtures.ts --real="/path/to/Template.mfa"
# real-mfa:       PASS scenes=2  textures=0  nodes=7    zipBytes=6259 events=0

node tools/test-fixtures.ts --real="/path/to/veterok.mfa"
# demo-ir:        PASS scenes=3  textures=1  nodes=22
# event-ir:       PASS scenes=4  textures=1  nodes=24  zipBytes=12853 events=1 runtimes=1
# synthetic-mfu2: PASS scenes=4  textures=2  nodes=24  zipBytes=17268 events=1 runtimes=1
# real-mfa:       PASS scenes=94 textures=564 nodes=1112 zipBytes=897802 events=4 runtimes=1
```

`npm run test` は音声・フォント追加後に 169 件成功（P0 当時 93 件、P2 当時 131 件、P4 当時 149 件、P3 完了時 162 件）。

| 実ファイル（非同梱） | 確認結果 |
|---|---|
| `Template.mfa`（v6.0 / build 292） | 1 フレーム・15 画像・`complete` まで読み切り。オブジェクトはなく、Godot で 2 シーン・7 ノードが一致 |
| `Platformer Engine.mfa`（v7.0 / build 292） | 1 フレーム 1280x360・2 レイヤー・12 オブジェクト・82 配置・33 画像・フォント 1 件を **すべて変換**（文字列は Label、`Free Pixel` は `SystemFont`）。イベントは `game/custom/events/f_0001.bin` に保存（2.1KB）。Godot で 14 シーン・18 テクスチャ・534 ノードが期待値と一致（ZIP 222,994 バイト） |
| `veterok.mfa`（v6.0 / build 284、第三者提供・非同梱） | 4 フレーム・5 レイヤー・89 オブジェクト・291 配置・593 画像・6 拡張・効果音 19 件を `complete` まで読み切り。**89 定義すべてを変換し、291 配置すべてを出力**。実画像 564 件（アニメーション用 549 ハンドル + アニメーション外 15 件）、効果音 19 件（`.wav` 19、形式未対応 0）、非表示プレースホルダー 12 件（配置 12 件、拡張オブジェクトのみ）。フォントバンクは 0 件。Godot 受入で 94 シーン・564 テクスチャ・1112 ノードが一致（ZIP 897,802 バイト） |

未検証・制約:

- インスタンス単位の原点・サイズ変更。フォントは LOGFONTW 参照からの近似で、埋め込みフォントやビットマップフォントは未対応（「音声・フォント」節）。
- 空の `Node2D` プレースホルダーは配置と描画順だけを保持し、見た目も拡張の内部処理も持たない（元から画像がないオブジェクト）。画像はあるが未対応の見た目（スコア・フォーマット済みテキスト・サブアプリ）は従来どおり警告付きで落とす。
- 2.5+ のビルド差は一部のみ確認。build 281〜296 のうち 282 / 285 / 287 / 289 / 290 は実サンプルなし。Version 6 と 7 を分けるレイアウトは未発見。旧 `MMF2` の `mfaBuild >= 5` は未確認。
- Q&A（型 4）は未対応。スコア（5）・フォーマット済みテキスト（8）・サブアプリ（9）は読むが Godot のシーンには出さない。
- 読めるフレーム寸法は Int32 の範囲に広げたが、変換 IR の検査は frameSize 8192 までのまま。
- 大きい作品（数百フレーム）の性能は未測定。

## P3: アニメーション — 部分合格

Fusion の Active が持つ `CAnimations` 全体を読み、IR に載せて Godot の `AnimatedSprite2D` + `SpriteFrames` に変換するようにした。P2 当時は最初に描画できる方向の 1 フレームだけを `Sprite2D` にしていた。

実装したもの:

- **リーダー** (`src/profiles/mfu2.ts`): CAnimations のアニメーション名・方向スロット・最小/最大速度・repeat・repeatFrom・フレーム画像ハンドルを `AnimationRecord` として保持する。方向スロット以下の数値は CTFAK と同じく符号付き Int32 として読む。Active（型 2）と、`hasAnimations` を持つ拡張（型 32 以上）の両方から読む。
- **IR** (`src/ir/types.ts`, `src/ir/validate.ts`): `ActiveDefinitionIR.animations` を追加（任意）。ファイル順の `ActiveAnimationIR` が `name` と `directions` を持ち、各方向は `direction`（0..31）、`frames`（asset id の列）、`minSpeed` / `maxSpeed`（0..100）、`repeat`、`repeatFrom` を持つ。アニメーション名は Fusion 同様に空・重複を許す。`animations` の無い旧 IR / JSON はそのまま有効。
- **IR 変換** (`src/profiles/mfu2-ir.ts`): すべてのアニメーション・方向・フレームの画像ハンドルを解決し、**ハンドル単位で 1 アセットに重複排除**する。デコードできない画像は理由を付けて報告し、そのフレームだけ落とす。空のアニメーションやフレーム 0 枚の方向は IR に残す。最初にフレームを持つ (アニメーション, 方向) の先頭フレームを `assetId` にして初期表示に使う。速度・repeat・repeatFrom の異常値は安全な範囲に丸め、`W_APPROXIMATE` または `W_UNSUPPORTED_ELEMENT` を出す。
- **Godot** (`src/godot/animations.ts`, `src/godot/build.ts`, `src/godot/tscn.ts`): 描画可能な (アニメーション, 方向) ごとに SpriteFrames アニメーションを 1 本作る。名前は `anim_<animation index>_<NFKC でサニタイズした名前>_dir_<direction>` で、名前が空・重複しても一意。フレーム順はファイル順、FPS は `frameRate * (clamp(minSpeed) + clamp(maxSpeed)) / 2 / 100`、`loop` は `repeat == 0`。SpriteFrames は `sub_resource` としてオブジェクトシーンに埋め込み、`AnimatedSprite2D` の `animation` / `autoplay` を最初にフレームを持つ (アニメーション, 方向)、`frame = 0` にする。`centered = false` + `offset`、ActionPoint の Marker2D、配置位置・描画順は従来どおり。アニメーションを持たない Active と旧 IR は `Sprite2D` のまま。
- **イベント** (`src/events/semantics.ts`, `src/events/runtime-data.ts`, `src/godot/event-runtime.ts`): Active のアニメーションアクション `2:17`（Set animation）、`2:18`（Force direction）、`2:23`（Set direction、既存を方向ビットマスク対応に修正）、`2:40`（Set frame）を追加した。`2:17` は 0 始まりのアニメーション index（code 10 の short または定数式）が対象に存在し、フレームを持つときだけ対応。`2:23` / `2:18` の code 29 は 32 方向のビットマスクで、1 bit ならその方向、0 / -1 は 32 方向から乱択、複数 bit は該当方向から乱択する。表示は AnimatedSprite2D のアニメーションを切り替え、欠けた方向は円順で最も近い方向にフォールバックする。`2:40` は現在のフレーム数に clamp する。復元系・速度・開始/停止は未対応。
- **検証** (`tools/godot/verify_scene.gd`, `tools/test-fixtures.ts`): `AnimatedSprite2D` の offset / centered、SpriteFrames のアニメーション一覧（Godot は名前順に返す）、各フレーム数、FPS、loop、テクスチャ順、初期 animation / frame を IR 由来の期待値と比較する。イベント実行後の `animationName` / `frame` も比較する。

実測:

| 項目 | 値 |
|---|---:|
| `veterok.mfa` のアニメーション対象 | Fusion の Active（型 2）55 定義すべて。IR の active 定義 70 には背景系 15 を含む |
| アニメーション / 方向 / フレーム参照 | 336 / 309 / 816。空のアニメーションは 222、フレーム 0 枚の方向は 0 |
| 方向スロット | 0..31 がすべて出現。309 方向のうち 197 が 0 以外。初期表示の方向が 0 でない Active は 2 件 |
| テクスチャ | 64 → 564（アニメーション用 549 ハンドル + アニメーション外 15 件） |
| Godot 受入 | 94 シーン・564 テクスチャ・1112 ノード・ZIP 897,802 バイト（音声 19 件を含む）。4 フレームすべてで実行可能 |
| `Platformer Engine.mfa` | Active 6 定義がアニメーション。6 アニメーション / 7 方向 / 13 フレーム、テクスチャ 11 → 18、ZIP 222,994 バイト |
| 速度・repeat | min/max が異なる方向 9、repeat>1 の方向 5（3 定義）、repeatFrom>0 は 0、速度 0 は 0（合成テストでは速度 0 を確認） |

未実装・近似:

- `repeat > 1` は SpriteFrames で回数を表せないため 1 回再生になり、`repeatFrom > 0` は無視される。該当するオブジェクトシーンは `approximate` にし、`W_APPROXIMATE` を出す（veterok では 3 定義）。`repeat == 1` は 1 回再生、`repeat == 0` は loop として厳密。
- `minSpeed != maxSpeed` の FPS は移動速度を模擬しないため平均。移動速度の読み取りと補間は未実装。
- 欠けた方向の最近傍フォールバックと、方向→角度の回転（Fusion の三角関数テーブル）は近似。`CAnimations` の移動・回転の挙動そのものは扱わない。
- アニメーション条件（`ANIMPLAYING` / `CMPFRAME` / `ANIMENDED` など）は未対応。復元系（`2:20` / `2:21` / `2:22` / `2:41`）、開始/停止（`2:15` / `2:16`）、速度上書き（`2:19`）、シャッフル（`2:25`）も未対応。
- アニメーション付きビットマップフォント、フレーム遷移は範囲外。効果音と音楽は「音声・フォント」節で部分対応した。

実行した検証:

```sh
npm run typecheck   # 成功
npm run test        # 169 tests passed
node tools/test-fixtures.ts --real=/tmp/veterok.mfa
# event-ir:       PASS scenes=4  textures=1  nodes=24  zipBytes=12853 events=1 runtimes=1
# synthetic-mfu2: PASS scenes=4  textures=2  nodes=24  zipBytes=17268 events=1 runtimes=1
# real-mfa:       PASS scenes=94 textures=564 nodes=1112 zipBytes=897802 events=4 runtimes=1

node tools/test-fixtures.ts --real="/tmp/Platformer Engine.mfa"
# real-mfa:       PASS scenes=14 textures=18 nodes=534 zipBytes=222994 events=0

node tools/test-fixtures.ts --real=/tmp/Template.mfa
# real-mfa:       PASS scenes=2  textures=0  nodes=7    zipBytes=5631 events=0
```

合成 MFU2（2 アニメーション × 2 方向、フレーム数・速度・repeat を変えたもの）で、リーダー、IR、画像アセットの重複排除、Godot の SpriteFrames 内容、イベントのアニメーション操作を検証している。イベント IR の Godot ケースでは、`2:23`（方向 5）、`2:17`（アニメーション 1）、`2:40`（フレーム 1）、`2:18`（表示方向 0）の実行後に、direction / forcedDirection / animation / animationName / frame が期待値と一致することを確認した。

## P4: イベント実行 — 部分合格

Fusion のイベントを IR に載せ、対応した条件・アクションだけを Godot の同梱 GDScript で実行できるようにした。対象は `veterok.mfa` の一部で、全件実行ではない。

実装したもの:

- `src/ir/types.ts`: `FrameIR.events`（`EventIR`、条件下位の `EventItemIR`、復号済み `EventParameterIR`、`EventExpressionIR`、`targetDefinitionId`）。イベントの無い旧 IR も有効。
- `src/ir/validate.ts`: イベント・パラメータ・式の検査（int16/int32 の範囲、参照解決、重複 ID）。イベントの無い旧 IR と開発デモは従来どおり有効。
- `src/profiles/mfu2-events.ts`: タグごとの形式を読み分け（`Evts` / `Rems` / `EvOb` / `EvEd` / `EvTs` / `EvLs` / `EvCs` / `E2Ts` / `!DNE`）、`EvOb` でイベントのオブジェクト参照をフレームの実ハンドルへ解決。文字列・倍精度・式の追加オペランドと、位置・生成・キー・グループ・時間などのパラメータを復号。`veterok` の全 4 フレームは `!DNE` まで到達し `eventsRead=true` になった。
- `src/events/semantics.ts`: 条件・アクションの id 対応表、パラメータと対象の検証、定数式の評価（+ - * / % ** & | ^、括弧、INT/ABS）、行ごとの「実行可能 / コメント / 構造 / 未対応」分類と統計。**未対応の条件・アクションは行ごと実行しない。**
- `src/events/runtime-data.ts` + `src/godot/event-runtime.ts` + `src/godot/build.ts`: 実行可能な行だけを `game/custom/events/events.json` に正規化して出し、`game/runtime/event_runtime.gd` と各フレームの `EventRuntime` ノードを生成する。グループは木構造にして GRPACTIVATE/GRPDEACTIVATE と初期状態を扱う。条件は対象定義ごとの選択リストで絞り込み、NOT を反転する。
- 警告: `W_EVENT_CONDITION_UNSUPPORTED` / `W_EVENT_ACTION_UNSUPPORTED` をフレーム × id × 理由（`not-implemented` / `parameters` / `target`）ごとに、件数付きで出す。`W_EVENTS_NOT_EXECUTED` は「イベント領域はあるが、そのフレームで実行する行が 0」のときだけにした（読者の粗い警告は変換側で置き換える）。`report/events.json` に全行・対応 id・フレーム統計・未対応集計を出す。

対応範囲（veterok で実際に意味を実装した id）:

- 条件: `ALWAYS`(-1:-1)、`NEVER`(-1:-2)、`REMARK`(-1:-9)、`GROUP`(-1:-10)、`ENDGROUP`(-1:-11)、`START`(-3:-1)、`EVERY2`(-4:-8)、`KBPRESSKEY`(-6:-1)、`JOYPUSHED`(-7:-6)、`JOYPRESSED`(-7:-4)、Counter 比較(7:-81)、アルテラブル値比較(2:-27)、フラグセット/リセット(2:-25/2:-24)、向き(2:-8)、X/Y 比較(2:-17/2:-16)（式は定数のみ）。
- アクション: `SKIP`(-1:0)、`GRPACTIVATE`/`GRPDEACTIVATE`(-1:6/-1:7)、`SETPOS`(2:1、親なしの絶対座標のみ)、`SETX`/`SETY`(2:2/2:3、定数式のみ)、向き設定(2:23、方向ビットマスクの乱択を含む)、アニメーション設定(2:17)、表示方向の強制(2:18)、アニメーションフレーム設定(2:40)、`DESTROY`(2:24)、`HIDE`/`SHOW`(2:26/2:27)、アルテラブル値の設定/加算/減算(2:31/2:32/2:33、定数式のみ)、フラグのセット/クリア(2:35/2:36)、奥/手前(2:58/2:59)、Counter の設定/加算/減算(7:80/7:81/7:82、定数式のみ)。音声アクション（`-2:0`〜`-2:5`）は後述の音声・フォント節。
- 詳細な表・制限は `docs/formats/mfu2-events.md`。

実測（`veterok.mfa`）:

| 項目 | 値 |
|---|---:|
| イベント行 | 342（うち SKIP だけのコメント・グループ行 90、実行可能 38） |
| 条件の意味実装 | 409 / 884（46.3%）。うち構造・コメント用（REMARK 58、GROUP/ENDGROUP 32）を除く挙動条件は 319 / 884（36.1%）。実行された行の条件出現 55 / 884（6.2%） |
| アクションの意味実装 | 441 / 691（63.8%、`PLAYSAMPLE` 34 件の追加後）。うち SKIP 90 を除く挙動アクションは 351 / 691（50.8%）。実行された行のアクション出現 57 / 691（8.2%） |
| 実行可能な行の割合 | 全 342 行の 11.7%（40 行）、アクションのある 252 行の 15.9% |

未対応の多いもの: アニメーション条件 `ANIMPLAYING` 104、式が定数でないアルテラブル値比較 61、`ISCOLLIDING` 55、背景重なり 42、`NOTALWAYS` 36、`ONLOOP` 31、`ORLOGICAL` 29、コリジョン 26、`CMPFRAME` 16、固定値比較 13、拡張 37 の条件 26。アクションは `CREATE` 58、`SPEED` 20、`STARTLOOP` 16、設定対象や式が未対応のアルテラブル値 16+6、`RESTANIM` 13、親付き `SETPOS` 12、`FORCESPEED` 10、`RESTFRAME` 10、方向パラメータが非定数の `SETDIR` 10、拡張 37 のアクション 23。`FORCEANIM` は 77 件中 75 件を実行可能にした（残る 2 件はアニメーション index が範囲外）。`PLAYSAMPLE` は 34 件すべて（34/34）がサンプルを解決して実行可能になったが、その行に他の未対応条件・アクションがあるため、行全体として実行可能なのは 2 行だけ。`Platformer Engine.mfa` は 7 行すべて未実行で `W_EVENTS_NOT_EXECUTED`、`Template.mfa` はイベント無し。

実行した検証:

```sh
npm run typecheck   # 成功
npm run test        # 169 tests passed
node tools/test-fixtures.ts --real=/tmp/veterok.mfa
# demo-ir:        PASS scenes=3  textures=1  nodes=22    zipBytes=5302  events=0
# event-ir:       PASS scenes=4  textures=1  nodes=24    zipBytes=12853 events=1 runtimes=1
# synthetic-mfu2: PASS scenes=4  textures=2  nodes=24    zipBytes=17268 events=1 runtimes=1
# real-mfa:       PASS scenes=94 textures=564 nodes=1112  zipBytes=897802 events=4 runtimes=1

node tools/test-fixtures.ts --real="/tmp/Platformer Engine.mfa"
# real-mfa:       PASS scenes=14 textures=18 nodes=534 zipBytes=222994 events=0
```

`tools/test-fixtures.ts` はイベント IR のケースで、シーンに `EventRuntime` があること、`events.json` と
`event_runtime.gd` が生成されること、Godot を 6 フレーム動かした後の状態（アルテラブル値 42、
フラグ 2、向き 5、表示方向 0、アニメーション index 1、`anim_1_run_dir_0`、フレーム 1、
Counter 7）が期待どおりであることを確認する。GDScript の構文・読み込みエラーは Godot の出力から検査する。

未実装・制限:

- アニメーション条件（`ANIMPLAYING` / `CMPFRAME` / `ANIMENDED` など）は未対応。Active アクションの復元系（`2:20` / `2:21` / `2:22` / `2:41`）、開始/停止（`2:15` / `2:16`）、速度上書き（`2:19`）、シャッフル（`2:25`）は未対応。`2:17` は対象アニメーションがフレームを持つ場合だけ、`2:40` は定数式だけを実行する。
- 衝突・背景判定（2:-4 / 2:-14 / 2:-23 / 2:-13）、CREATE の親・生成インスタンス、グループ参照（`EvOb` の ObjectType 3）、
  高速ループ（`STARTLOOP` / `ONLOOP`）、OR / ORLOGICAL、`NOTALWAYS`、固定値比較、拡張 37 の条件/アクション、フレーム遷移。
- 式は変換時に定数へ落とせるものだけ。オブジェクト式・グローバル値・文字列式は未実行として報告する。
- アルテラブルフラグの初期値とインスタンスごとの初期値は未読（0 と定義の値で開始）。カウンターの表示書式は近似。
- グループは宣言時の初期状態と GRPACTIVATE/GRPDEACTIVATE だけを扱う。イベント行のフラグ（ONCE/REPEAT など）は評価しない。
- 実行時状態は `EventRuntime.get_debug_state()` で取得できる。ランタイムは全フレームで開始し、フレーム切替は未実装。

## 音声・フォント（全要素の追加マイルストーン） — 部分合格

音声バンク `APMS`・音楽バンク `ASUM`・フォントバンク `ATNF` を IR に載せ、Godot の素材と
イベント実行に接続した。**音声は WAV/Ogg Vorbis のみ変換し、それ以外は原物保存**。
フォントは MFA に埋め込まれていない参照なので、Godot では `SystemFont` で近似する。

実装したもの:

- `src/profiles/mfu2.ts`: フォントバンクの 108 バイト固定レコード（ハンドル、LOGFONTW の高さ・幅・
  ウェイト・イタリック・下線・打ち消し線・文字集合・フェイス名 32 UTF-16）を読む。音声・音楽バンクは
  ハンドル、チェックサム、参照数、データ長、フラグ、周波数、名前を読み、名前の後ろのファイルバイトを
  取得する。音声は文書どおり名前込みのデータ長、音楽は文書どおりの平文レコードに加え、一部ビルドの
  「展開後サイズ + 圧縮後サイズ + zlib」レコードも、実際に zlib として展開できた場合だけ受け付ける。
  イベントの `PARAM_SAMPLE` / `PARAM_MUSIC`（code 6 / 7 / 35 / 36）もハンドル・フラグ・名前を復号する。
  文字列のフラグ（0x001 中央、0x002 右、0x004 上下中央、0x008 下）と、カウンター・スコア・ライフの
  色・フォント・幅・高さも読む。
- `src/ir/types.ts` / `src/ir/validate.ts`: `AssetIR` を画像と音声の共用体にし、`AudioAssetIR` に
  `audioKind`（sound / music）、ハンドル、実際の形式、出力先、変換可否を入れた。`TextDefinitionIR` に
  `font`（face / size / weight / italic など）と `alignment` / `verticalAlignment` を追加した。
- `src/profiles/mfu2-ir.ts`: 音声の形式は**バンクのフラグではなく先頭バイト**で判定する。
  RIFF/WAVE の PCM・IEEE float は `.wav`、Ogg Vorbis は `.ogg`。それ以外（MIDI、Ogg Opus、
  FLAC、MP3、MOD/XM/IT/S3M、非 PCM の WAV、判別不能）は `game/custom/audio/raw_NNNN.bin` に
  そのまま保存し、`W_AUDIO_FORMAT_UNSUPPORTED` を形式別の件数付きで出す。フォントハンドルが
  文字列・カウンター・ライフ・スコアから解決できた場合は `SystemFont` 用の属性にし、
  解決できなければ `W_FONT_UNRESOLVED`、解決できた場合は `W_FONT_APPROXIMATE` を出す。
  `report/audio.json` と `report/fonts.json` に全レコードと割り当てを出す。
- `src/godot/build.ts`: 音声は `game/assets/audio/a_NNNN.wav|ogg`、非対応は
  `game/custom/audio/raw_NNNN.bin`（状態 `preserved`）。Label には `SystemFont`
  （`font_names`、`font_weight`、`font_italic`）を `sub_resource` で付け、サイズ・色・水平/垂直の
  配置を設定する。
- `src/events/semantics.ts` / `src/godot/event-runtime.ts`: `-2:0 PLAYSAMPLE`、`-2:1 STOPSAMPLE`、
  `-2:2 PLAYMUSIC`、`-2:3 STOPMUSIC`、`-2:4 PLAYLOOPSAMPLE`、`-2:5 PLAYLOOPMUSIC` を実装した。
  サンプル/音楽ハンドルが対応する音声アセットに解決し、かつそのバイト列が再生可能な形式へ
  変換済みのときだけ実行可能とする。実行時は `AudioStreamPlayer` のプール（効果音）と、
  専用の音楽プレイヤーで再生し、ループ指定は `AudioStreamWAV` / `AudioStreamOggVorbis` の
  ループ設定に反映する。
- `tools/godot/verify_scene.gd` / `verify_events.gd` / `tools/test-fixtures.ts`: 生成した音声が
  Godot で `AudioStream` として読み込めること、Label の `SystemFont`・サイズ・色・配置・テキスト、
  イベント実行で `playSample` が実際に開始されたことを期待値と比較する。ヘッドレスのダミー音声
  ドライバが再生中に終了するとリソース残存エラーを出すため、イベント検証では実行を止めてから
  少し待って終了する（`shutdown_audio`）。

実測（`veterok.mfa`、前後比較）:

| 項目 | 変更前 | 変更後 |
|---|---:|---:|
| フォントバンク / サウンドバンク / 音楽バンク | 0 / 19 / 0 | 0 / 19 / 0 |
| IR の音声アセット | 0 | 19（すべて `.wav`、`decodable=true`） |
| 形式未対応で原物保存した音声 | 0 | 0 |
| ラベル数 / フォント付きラベル | 7 / 0 | 7 / 0（フォントバンクが空のため既定フォント） |
| `PLAYSAMPLE` の実行可能 / 全出現 | 0 / 34 | 34 / 34 |
| アクションの意味実装 | 407 / 691 | 441 / 691 |
| 実行された行のアクション出現 | 53 / 691 | 57 / 691 |
| 実行可能なイベント行 | 38 / 342 | 40 / 342 |

`veterok.mfa` の 19 件はすべて圧縮されていない RIFF/WAVE PCM だった（ZLIB ではない）。

| 形式（先頭バイトから判定） | 件数 |
|---|---:|
| PCM 8-bit mono 22050 Hz | 8 |
| PCM 8-bit mono 44100 Hz | 7 |
| PCM 16-bit mono 44100 Hz | 1 |
| PCM 16-bit mono 22050 Hz | 1 |
| PCM 16-bit stereo 22050 Hz | 1 |
| PCM 8-bit mono 8000 Hz | 1 |

`PLAYSAMPLE` 34 件はすべてサンプルを解決できるが、同じ行にある他の未対応条件・アクションのため、
行全体として実行可能になったのは 2 行。未対応のアクション警告は 41 件から 38 件に減った。
`veterok.mfa` の音楽は 0 件で、フォントバンクも 0 件のため、音声・フォントに関する新規警告は出ない。

`Platformer Engine.mfa` はフォント 1 件（`Free Pixel`、高さ −27、ウェイト 400）を読み、
文字列 `_ Debug Text` の Label が `SystemFont(font_names=["Free Pixel"])`、サイズ 27、
中央・上下中央、白になることを Godot で確認した。`W_FONT_APPROXIMATE` を 1 件出す。音声は 0 件。
`Template.mfa` はフォント・音声とも 0 件。

未対応・未検証（**事実として残す**）:

- **WAV の非 PCM コーデック（ADPCM など）**、**MIDI**、**Ogg Opus / Vorbis 以外の Ogg**、
  **FLAC**、**MP3**、**MOD / XM / IT / S3M などのトラッカー形式**、**Amiga IFF**、
  **未判別バイト列**はデコードせず `game/custom/audio/` に原物保存する。今回の 3 サンプルでは
  0 件だったため、原物保存の分岐は合成テスト（MIDI）でだけ確認している。
- **Ogg Vorbis の変換は実装したが、実 MFA の Ogg サンプルが手元に無く未確認**。
- **音楽バンクは 3 サンプルとも 0 件**。平文レイアウトは合成テストで確認した。
  zlib 付きレコードの判定は実装したが、実ファイルでは未確認。音楽再生（`PLAYMUSIC`）も
  合成 WAV でのみ確認しており、MIDI は原物保存のため実行できない。
- **フォントの埋め込みは未対応**。`ATNF` のレコードは LOGFONTW の参照だけで、フォントファイルや
  ビットマップ字形を持たない。フォントバンクの外にある埋め込みフォント（TrueType 等）は探索しておらず、
  文字列のビットマップフォントの取り出しも未実装。
- **ラベルの近似**: `SystemFont` は実行環境のフォントに依存し、フェイスが無ければ Godot が
  フォールバックする。下線・打ち消し線・文字集合は Label に反映していない。カウンター・
  スコア・ライフは Fusion のテキスト表示に合わせて右寄せ・上下中央にしている。行間・折返し・
  画像カウンター（数字画像）は未対応。文字列の配置フラグは読むが、複数段落・インライン書式は
  Label 1 つにまとめる。
- 音声のハンドルはバンク内の 0 始まりの値で、イベントのサンプルハンドルとそのまま照合した。
  ハンドルではなく名前で参照するイベントは未確認。

実行した検証:

```sh
npm run typecheck   # 成功
npm run test        # 169 tests passed（既存 162 件 + 音声・フォント 7 件）
node tools/test-fixtures.ts --real=/tmp/veterok.mfa
# demo-ir:        PASS scenes=3  textures=1  nodes=22    zipBytes=5302  events=0
# event-ir:       PASS scenes=4  textures=1  nodes=24    zipBytes=12853 events=1 runtimes=1
# synthetic-mfu2: PASS scenes=4  textures=2  nodes=24    zipBytes=17268 events=1 runtimes=1
# real-mfa:       PASS scenes=94 textures=564 nodes=1112  zipBytes=897802 events=4 runtimes=1

node tools/test-fixtures.ts --real="/tmp/Platformer Engine.mfa"
# real-mfa:       PASS scenes=14 textures=18 nodes=534 zipBytes=222994 events=0

node tools/test-fixtures.ts --real=/tmp/Template.mfa
# real-mfa:       PASS scenes=2  textures=0  nodes=7    zipBytes=6259 events=0
```

合成 MFU2 には、フォント 1 件、文字列 1 件（フォント参照、色、中央寄せ）、効果音 1 件（WAV）、
音楽 1 件（MIDI、原物保存）、`PLAYSAMPLE` イベントを含めた。Godot で Label の
`SystemFont`・サイズ・色・配置、WAV の `AudioStream` 読み込み、`playSample` の実行開始、
MIDI の原物保存と警告を確認している。

## P1: 合成 IR → ZIP → Godot — 合格（合成データのみ）

実装したもの:

- `src/ir`: schemaVersion 1 の型と実行時検査。ID 重複、参照切れ、座標、上限、制御文字を拒否する。
- `src/convert/png.ts`: fflate を使った決定的な PNG 書き出し（フィルタ 0 固定）。色キー透過に対応。
- `src/godot/tscn.ts` / `build.ts`: `format=3` の TSCN 直列化。オブジェクト定義と配置を分け、配置ごとの原点はインスタンスの子プロパティ上書きで表現する。
- `src/output/zip.ts`: fflate による決定的 ZIP（固定日時、パス順、PNG は無圧縮）。ブラウザ間で差が出る `CompressionStream` も、`data:` URL を fetch する同梱 WASM も使わない。
- `src/report`: `summary.md`、`items.json`（各ファイルの SHA-256）、`issues.json`、`source-map.json`、`README-ja.md`。
- `tools/test-fixtures.ts`: 生成 ZIP を実際に展開し、Godot でインポート・シーン読み込み・起動まで行い、期待値と比較する。

実行したコマンドと結果:

```sh
npm run test:fixtures
# PASS scenes=3 textures=1 nodes=22 zipBytes=5413  (約 9.5 秒)
```

Godot 上で確認できたこと（`tools/godot/verify_scene.gd` の出力と期待値の一致）:

| 確認項目 | 結果 |
|---|---|
| `main.tscn` から開始場面がインスタンス化される | 一致 |
| 個体 1 の位置 (120,64)、原点 (8,16) → 画像左上 (112,48) | 一致 |
| 発射点 (22,10) → 場面座標 (134,58)。Marker2D のローカル (14,−6) | 一致 |
| 個体 2 の原点上書き (16,16) → Sprite の offset (−16,−16)、Marker2D (6,−6) | 一致（Godot が子プロパティ上書きを適用） |
| 描画順: `Instance_0001` が兄弟索引 0、`Instance_0002` が 1 | 一致 |
| Sprite2D の `centered=false` とテクスチャ `res://assets/images/a_0001.png` | 一致 |
| 画像の画素（(0,0)(8,0)(0,8)(8,8)(31,31)）を Godot のインポーター経由で比較 | 完全一致 |
| `--quit-after 5` で起動し、スクリプト・参照エラーが出ない | 一致 |
| 同じ入力から 2 回生成した ZIP がバイト一致 | 一致（`tests/pipeline.test.ts`） |
| 同じ入力の ZIP が Node とブラウザで SHA-256 一致 | 一致（`e2e/convert.spec.ts` が Node 側の変換結果と比較） |

未対応・未検証:

- P1 時点では、実 MFA 入力（P2）、アニメーション（P3）、イベント実行（P4）、音声・フォントが未対応だった。音声とフォントは追加マイルストーンで部分対応したが、テキスト・カウンター等の UI オブジェクトは Label 近似のまま、原点以外の個体差は未対応。開発デモは画面にも「開発デモ」と表示する。
- レイヤーのスクロール係数が (1,1) 以外のときは `W_APPROXIMATE` を出して Node2D のまま出す（CanvasLayer 化は未実装）。
- フレームごとの背景は ColorRect 1 枚で表現している。Camera2D、視差、フレーム切替は未実装（イベントは P4 で部分対応）。
- プレビューは静止画である。イベント実行は P4 で Godot 上での部分検証を始めたが、実行ロジック全体の一致は判定していない。
- 出力はメモリ上で組み立てる（上限 128 MiB）。`showSaveFilePicker` があれば完成済みバッファを書き込むが、**ストリーミング ZIP は未実装**（P6 の課題）。OPFS、Service Worker、ZIP 分割も未実装。
- 大量の場面・巨大画像・ZIP64 の読み戻しは未試験。

## 配信の不具合（2026-12-22）と修正

症状: `https://cf25-godot-converter.pages.dev/` が真っ黒な画面になった。HTML は返るが、`<script type="module" src="/src/main.tsx">` という**開発時のままの HTML** が配信されていた。

原因: Pages プロジェクトの `build_config` が空（ビルドコマンド・出力ディレクトリとも未設定）で、リポジトリ直下がそのまま配信されていた。アプリのバグではなく配信設定の欠落。`_headers` も適用されていなかった。

修正:

| 対象 | 変更 |
|---|---|
| Pages プロジェクト | `build_command: npm run build` / `destination_dir: dist` を API で設定し、デプロイを再実行 |
| 独自ドメイン | `cf25-godot-converter.yomiplush.dev` は既に Pages に接続済みで、公開 DNS では解決していた。ブラウザ側の NXDOMAIN は端末の DNS キャッシュが原因（`resolvectl flush-caches` かブラウザ再起動で解消） |
| 再発防止（ビルド） | `tools/check-dist.ts` が `dist/index.html` の `/src/` 参照、ビルド済み JS、`_headers` の CSP を検査し、壊れた成果物なら失敗する |
| 再発防止（配信） | `tools/check-live.ts` が実際の URL を取得し、`/src/` 参照・CSP・バンドルと起動監視スクリプトの読み込みを検査する |
| アプリ側 | `public/boot-guard.js`（依存なしの起動監視）が、アプリのバンドルが読めない・起動時に例外が出る・描画が終わらない場合に、黒画面ではなく診断パネルを出す |

### 自己修復の追加

| 状況 | 以前 | 現在 |
|---|---|---|
| Worker を作れない / Worker のチャンクが読めない / 応答がない | 「準備中」のまま、以後すべて操作不能 | 6 秒で判定し、同じパイプラインをメインスレッドで実行。画面にその旨を表示 |
| 変換中に Worker が落ちた | 進捗が止まったまま | `E_WORKER_FAILED` として失敗を表示し、`再試行` を出す |
| アプリの描画が例外で失敗した | 黒画面 | `ErrorBoundary` が診断パネルを表示 |
| アプリのバンドル自体が読めない | 黒画面 | `public/boot-guard.js` が診断パネルと再読み込みボタンを表示 |
| 変換に失敗した | やり直し不可 | 直前の入力を保持し `再試行` で同じジョブを再実行 |
| 巨大なファイル / 空ファイル | 読んでから失敗 | 読む前に上限判定し、`E_LIMIT_EXCEEDED` / `E_INPUT_EMPTY` を表示 |

追加の検査: `npm run check:live`（配信 URL）、`npm run check:dist`（成果物）、ブラウザ試験 12 件（うち自己修復 4 件）。

### 配信後の確認（2026-12-22）

| 確認 | 結果 |
|---|---|
| `https://cf25-godot-converter.pages.dev/` | 200・CSP あり・ビルド済み JS・起動監視スクリプトあり・コンソールエラー 0 件 |
| `https://cf25-godot-converter.yomiplush.dev/` | 200・TLS 正常・デモ変換と保存が成功（公開 DNS では解決済み。端末側のキャッシュだけが古い） |
| `/nonexistent-path` | 404 と自前の案内ページを返す |
| `/assets/*.js` | `Cache-Control: public, max-age=31536000, immutable` |
| `/` | `Cache-Control: public, max-age=0, must-revalidate` |

残っている警告: 独自ドメインでは Cloudflare のゾーン設定（Web Analytics の自動挿入）が `static.cloudflareinsights.com` のタグを HTML に足すため、CSP 違反のコンソール警告が 2 件出る。CSP が script を止めるので送信は行われない。消したい場合は Cloudflare の Web Analytics をゾーン単位で無効にする（他のホストにも影響するため、このリポジトリでは変更していない）。

## 設計書からの意図的な差分

| 設計書 | 実装 | 理由 |
|---|---|---|
| 保存は出力ストリームを確保 | 完成バッファを書き込む | Worker から UI へストリームを渡す経路が未実装。上限判定は実装済み |
| Camera2D を含む場面階層 | 今回は Camera2D なし | 画面サイズ＝フレームサイズの基準テストに不要。P3 で追加 |
| `templates/godot` に固定 GDScript | 未作成 | P1 に実行時スクリプトが無いため。イベント層（P4）は生成プロジェクトに `game/runtime/event_runtime.gd` を同梱する |
| `src/core/reader` を先に用意 | 形式判定のみ | 実サンプルが無い状態で本文パーサーを書くと推測実装になるため |

## 再現手順

```sh
npm ci
npm run typecheck
npm run test
npm run build
npx playwright test
GODOT=/path/to/Godot_v4.5.2-stable_linux.x86_64 npm run test:fixtures
npm run demo:build   # build/demo と build/demo.zip を手元で確認する用
```
