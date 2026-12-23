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
- 変換できるもの: 場面名・サイズ・背景色、レイヤー（可視・スクロール係数）、オブジェクト型 0〜9（クイック背景・背景・アクティブ・文字列・Q&A・スコア・ライフ・カウンター・フォーマット済みテキスト・サブアプリ）と拡張（32 以上）、配置（座標・レイヤー）、画像（zlib、形式 0〜9、RLE/RLEW/RLET、パレット、JPEG パススルー、32-bit アルファ、別アルファ面、色キー）。音声バンク・音楽バンク・フォントバンクの内容は「音声・フォント」節で扱う。
- 画像のないオブジェクト: 最初のアニメーション/方向だけで画像ハンドルを集めていたため、`veterok.mfa` の Active 9 件が「画像なし」として落ちていた。実際はアニメーション 0 の方向 0 が空で、後ろのアニメーションに画像がある。**最初にフレームを持つ方向**を使うようリーダーを修正し、9 件すべてをスプライトとして出力した。拡張 12 件（型 32〜38）はどのアニメーションにも画像がなく、本当に見た目を持たないため、空の `Node2D` プレースホルダーとして定義と配置だけを残した。プレースホルダーは `I_PLACEHOLDER_OBJECTS` で 1 回だけ集計する。
- 追加した読み取り: editor build 284 の `veterok.mfa` で、CExtension の Unicode フラグが **4 バイト**（1 バイトではない）こと、frame の password 直後が build 291 以下では空の Unicode CString `0x80000000`、build 292 以上では 12 バイトの `Ibs\0` ペイロードであることを確認した。COIExtension の `hasAnimations` + CAnimations、スコア（型 5）・フォーマット済みテキスト（型 8）・サブアプリ（型 9）のローダも追加し、旧 `MMF2` ヘッダー（LCID は `mfaBuild >= 5` のみ、CExtension にフラグなし）も読む。
- 文字列・カウンター・ライフは **Label** として出力する（Fusion の独自描画のため近似）。フォントはフォントバンクの LOGFONTW 参照を読み、`SystemFont` による近似にする（「音声・フォント」節）。参照が無い場合は Godot 既定フォント。
- イベント: `Evts` ブロックを読み、CEvent の件数と条件/アクションの ID・フラグ・**組み込み条件/アクション名**を `report/events.json` に出す（Platformer Engine は 7 イベント / 7 条件 / 7 アクション。中身は REMARK が 5 件、ALWAYS→CDISPLAY が 1 件、アクティブのオブジェクト固有条件 2:−17 → アクション 2:2 が 2 件。オブジェクト固有の ID は公開仕様に表がないが、P3/P4 では CTFAK の Active アクション表から対応分だけ名前と意味を追加した。`.001` も同じ 7 件だった）。パラメータは `code` ごとの包みから CExpression を復号し、LONG リテラル値を取り出す。
当時は未復号だった文字列・倍精度などと実行系は P4 節で追加した（`REMARK` の本文は現在も未復号）。生バイトは `game/custom/events/*.bin` に保存し、`report` に明記する。イベントの警告は専用の `W_EVENTS_NOT_EXECUTED` に分け、`W_UNSUPPORTED_ELEMENT` は実際に落とした要素（範囲外のアニメーション方向など）にだけ使う。
- 変換しないもの: 公開資料が定義しないオブジェクト型 10〜31 と未知の画像形式。JPEG は再エンコードせず `.jpg` のまま渡し、RLEW / RLET は公開資料が仕様を明記していないため RLE と同じストリームと仮定して `W_APPROXIMATE` を付ける。停止位置と未解釈バイト数を必ず報告する。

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

`npm run test` は P4 拡張後に 185 件成功（P0 当時 93 件、P2 当時 131 件、P4 当時 149 件、P3 完了時 162 件、音声・フォント追加時 169 件）。

| 実ファイル（非同梱） | 確認結果 |
|---|---|
| `Template.mfa`（v6.0 / build 292） | 1 フレーム・15 画像・`complete` まで読み切り。オブジェクトはなく、Godot で 2 シーン・7 ノードが一致 |
| `Platformer Engine.mfa`（v7.0 / build 292） | 1 フレーム 1280x360・2 レイヤー・12 オブジェクト・82 配置・33 画像・フォント 1 件を **すべて変換**（文字列は Label、`Free Pixel` は `SystemFont`）。イベントは `game/custom/events/f_0001.bin` に保存（2.1KB）。Godot で 14 シーン・18 テクスチャ・536 ノードが期待値と一致（ZIP 240,602 バイト） |
| `veterok.mfa`（v6.0 / build 284、第三者提供・非同梱） | 4 フレーム・5 レイヤー・89 オブジェクト・291 配置・593 画像・6 拡張・効果音 19 件を `complete` まで読み切り。**89 定義すべてを変換し、291 配置すべてを出力**。実画像 564 件（アニメーション用 549 ハンドル + アニメーション外 15 件）、効果音 19 件（`.wav` 19、形式未対応 0）、非表示プレースホルダー 12 件（配置 12 件、拡張オブジェクトのみ）。フォントバンクは 0 件。Godot 受入で 94 シーン・564 テクスチャ・1112 ノードが一致（ZIP 920,741 バイト） |

未検証・制約:

- インスタンス単位の原点・サイズ変更。フォントは LOGFONTW 参照からの近似で、埋め込みフォントやビットマップフォントは未対応（「音声・フォント」節）。
- 空の `Node2D` プレースホルダーは配置と描画順だけを保持し、見た目も拡張の内部処理も持たない（画像も塗りもテキストもない定義）。テキストや塗りを持つオブジェクト（スコア・ライフ・Q&A・フォーマット済みテキスト・サブアプリ・固形/グラデーションのクイック背景）は Label / Control / `ColorRect` として近似出力する。
- 2.5+ のビルド差は一部のみ確認。build 281〜296 のうち 282 / 285 / 287 / 289 / 290 は実サンプルなし。Version 6 と 7 を分けるレイアウトは未発見。旧 `MMF2` の `mfaBuild >= 5` は未確認。
- Q&A（型 4）は質問と回答を読み、質問 Label と回答 Button の Control にする。スコア（5）・ライフ（6）はプロジェクトの初期値を Label にし、フォーマット済みテキスト（8）は RTF からプレーンテキストと最初のフォント/サイズを取り出して Label にする。サブアプリ（9）は `[Sub-Application]` Label、塗りだけのクイック背景（0）は色 1 の `ColorRect` にする。いずれも近似で、Q&A のボタン操作・RTF の書式・サブアプリの埋め込み・グラデーション/楕円/枠は再現しない（詳細は「画像形式とオブジェクト型」節）。
- 読めるフレーム寸法は Int32 の範囲に広げた。変換の上限は追加ラウンドで 1,000,000 角 / 10^12 画素にし、32 MP を超えるフレームはプレビューだけ省略する（後述）。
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

Fusion のイベントを IR に載せ、対応した条件・アクションだけを Godot の同梱 GDScript で実行する。veterok では 342 行中 **252 行（73.7%）** が実行可能で、残る 90 行は REMARK コメントと GROUP/ENDGROUP。条件 884/884・アクション 691/691 に意味を実装し、グローバルイベントの 1 行（START → Window Control の幅・高さ）も実行できる。イベントの木構造・OR・子イベント・高速ループ・CREATE・アニメーション条件/操作・フレーム切替に加え、**グループ（qualifier）参照・背景との衝突・Move Safely 2・Window Control・Clickteam Movement Controller の距離式・プレイヤー入力** を扱う。

> この下の「P4 初期実装」の数字は当時のもの。最新の実測は「追加ラウンド: メニュー出力と振る舞いイベント実行」にある。

実装したもの:

- `src/ir/types.ts` / `src/ir/validate.ts`: イベント対象の `targetDefinitionIds` / `targetQualifierId`（条件・アクション・式・位置・CREATE）、位置の `parentDefinitionIds` / `parentQualifierId`、フレームの `eventQualifiers` と `collisionMasksIncomplete`、定義の `obstacle` / `collision` / `extensionName` / `extensionFile` を追加。旧 IR は従来どおり有効。
- `src/profiles/mfu2-events.ts` / `mfu2.ts`: COICommon の qualifier スロット 8 個、`EvOb` ObjectType 3 の `SystemQualifier`、プロジェクトの qualifier 名とハンドル、背景（型 1）・クイック背景（型 0）の障害物種別・衝突種別・画像ハンドル、拡張レコードの handle を読む。拡張オブジェクトは型番号 32 以上から 32 を引いた値と **拡張レコードの handle** を照合する（並び順ではない）。
- `src/profiles/mfu2-ir.ts`: `EvOb` ObjectType 3 のグループを、同じ型で qualifier スロットにその id を持つオブジェクト定義の集合へ展開し、`EventQualifierIR` として IR に載せる。グループを対象にした条件・アクション・式・位置・CREATE の親を解決する。背景オブジェクトの障害物 / 衝突種別 / 拡張名を定義へ写し、クイック背景や画像のない障害物を含むフレームは `collisionMasksIncomplete` にする。
- `src/events/expressions.ts`: グループ対象の式を `qualifier:<EvObs handle>` へコンパイルする。Move Safely 2 の式 `37:80` GetX / `37:81` GetY / `37:82` GetFixed / `37:83` Numberofobjects / `37:84` Getloopindex / `37:85` GetDistance を、Move Safely 2 の定義を対象にしたときだけ扱う。単項マイナス/プラス（Fusion では二項演算子と同じ token id）と、`RANDOMRANGE` の引数区切り（`-1:-3`）・閉じ括弧の並びも式 IR にできる。
- `src/events/semantics.ts`: グループ対象の条件・アクションを合成 target としてコンパイルし、`targetDefinitionIds` の全定義が条件の種類に合うときだけ対応する。`2:-23` / `2:-13` の背景衝突、`37:-81` の On Safety トリガー、`37:80`〜`37:84` / `37:86` の Move Safely 2 アクション、`CREATE` のグループ親を追加。フレームのマスクが不完全な場合は背景衝突条件を `reason: "mask"` で報告する。未対応要素が 1 つでもあれば行全体を実行しない。
- `src/events/runtime-data.ts`: `targetGroups`（`qualifier:<id>` とメンバー定義の対応）、インスタンスの `layerIndex`、定義の背景衝突/拡張メタデータを実行 JSON に載せる。トリガーは `loop:<名前>` に加えて `safety:<Move Safely 2 の定義 id>` を集める。
- `src/godot/event-runtime.ts`: グループ target をメンバー定義のインスタンス集合として解決する。背景衝突は対象と障害物を同じレイヤーで比較し、`collision: "box"` は矩形、`"fine"` は実行時にテクスチャのアルファ面をキャッシュして画素単位で判定する。Move Safely 2 は保護リスト・Prepare / Commence / Add / Push out / Keep in / Release の状態を持ち、Commence の各ステップで On Safety を発火する。Push out は再入して `pushAgain` を立てる参照実装の再帰をそのまま扱う。GetFixed は現在の保護オブジェクトの固定値を返す。
- 警告・レポート: 未対応の理由は `not-implemented` / `parameters` / `target` / `mask`。`report/events.json` は全行、対応表、フレーム統計、未対応集計、`eventQualifiers`（IR 経由）を保持する。

対応した条件（veterok で実際に出現したもの）:

- 制御: `ALWAYS`、`NEVER`、`REMARK`、`GROUP`/`ENDGROUP`、`START`、`EVERY2`、`KEY`、`JOYPRESSED`/`JOYPUSHED`、`OR`、`ORLOGICAL`、`ONCE`、`NOTALWAYS`、`REPEAT`、`NOMORE`、`ONLOOP`。
- 対象の振る舞い: Counter 比較、アルテラブル値比較、アルテラブルフラグ、固定値比較、向き、X/Y 比較、アニメーション再生中/終了、現在フレーム比較、Active 同士の重なり。いずれも対象がグループならグループのメンバー定義すべてを対象に判定する（重なりは矩形）。
- 背景: `2:-23` / `2:-13`。フレーム内の solid / platform 障害物と、対象の現在の画像マスク（box は矩形）を同じレイヤーで比較する。
- 拡張オブジェクト: `37:-27`（アルテラブル値比較）、`37:-25`/`37:-24`（フラグ）、`37:-81`（Move Safely 2 の On Safety トリガー）。

対応したアクション:

- 制御: `SKIP`、`GRPACTIVATE`/`GRPDEACTIVATE`、`STARTLOOP`/`STOPLOOP`、`GOLEVEL`/`RESTARTLEVEL`、`CDISPLAY`。
- Active: `SETPOS`（絶対・親相対）、`SETX`/`SETY`、`SETDIRECTION`、`FORCEDIRECTION`、`SETANIMATION`、`FORCEANIMATION`、`STOPANIMATION`、`STARTANIMATION`、`FORCEANIMATIONSPEED`、`RESTOREANIMATION`、`RESTOREDIRECTION`、`RESTOREANIMATIONSPEED`、`SETFRAME`、`RESTOREFRAME`、`DESTROY`、`HIDE`/`SHOW`、`SET`/`ADD`/`SUB` アルテラブル値、`SET`/`CLEAR` フラグ、`MOVE TO BACK`/`FRONT`、`MOVE BEFORE`/`AFTER`、`SETSPEED`、`SETDECELERATION`、`LOOKAT`、`CREATE`。対象がグループの場合は全メンバーのインスタンスへ適用する。
- Counter: 設定・加算・減算。
- 音声: `PLAYSAMPLE`/`STOPSAMPLE`/`PLAYMUSIC`/`STOPMUSIC`/`PLAYLOOPSAMPLE`/`PLAYLOOPMUSIC`（音声・フォント節）。
- 拡張オブジェクト: `37:31`/`37:32`/`37:33`（アルテラブル値）、`37:35`/`37:36`（フラグ）。Move Safely 2 固有は `37:80` Prepare / `37:81` Commence / `37:82` Stop and push out / `37:83` Add object / `37:84` Stop and keep in obstacle / `37:86` Release。`37:85` Set Distance は追加ラウンドで対応（下記）。

### P4 初期実装の前後（veterok.mfa）

| 項目 | 変更前 | 変更後 |
|---|---:|---:|
| 実行可能なイベント行 | 192 / 342（56.1%） | **251 / 342（73.4%）** |
| 条件の意味実装 | 755 / 884（85.4%） | **884 / 884（100%）** |
| アクションの意味実装 | 648 / 691（93.8%） | **690 / 691（99.9%）** |
| 実行された行の条件出現 | 473 / 884（53.5%） | **793 / 884（89.7%）** |
| 実行された行のアクション出現 | 450 / 691（65.1%） | **600 / 691（86.8%）** |

- 342 行の内訳は実行可能 251、REMARK コメント 58、GROUP/ENDGROUP 32、未対応 1。
- フレーム別の実行可能行は 4/4、7/12、6/8、234/318。フレーム 2・3 の残りはコメントのみで、未対応行は無い。
- 未対応はアクション 2:33（1 件）のみ。式に含まれる拡張 38:135（Clickteam 移動コントローラー）の式をまだ解釈しないためで、条件の未対応は 0 件。
- 3 サンプルはいずれも背景障害物のマスクを完全に復号でき、`collisionMasksIncomplete` は付かない。

`Platformer Engine.mfa` は 7 行中 3 行が実行可能（ALWAYS → CDISPLAY、X 座標比較 → SETX の 2 行）で、条件 7/7・アクション 7/7 に意味を実装した。残りの行は REMARK。`Template.mfa` にはイベントが無い。

実行した検証:

```sh
npm run typecheck
npm run test        # 185 tests passed
npm run build
npm run check:dist
npx playwright test # 14 passed
node tools/test-fixtures.ts --real=/tmp/veterok.mfa
# demo-ir:        PASS scenes=3  textures=1  nodes=22   zipBytes=5302  events=0
# event-ir:       PASS scenes=10 textures=1  nodes=60   zipBytes=26448 events=1 runtimes=1
# synthetic-mfu2: PASS scenes=4  textures=2  nodes=24   zipBytes=27359 events=1 runtimes=1
# real-mfa:       PASS scenes=94 textures=564 nodes=1112 zipBytes=920700 events=4 runtimes=1

node tools/test-fixtures.ts --real="/tmp/Platformer Engine.mfa"
# real-mfa: PASS scenes=14 textures=18 nodes=536 zipBytes=240601 events=1 runtimes=1

node tools/test-fixtures.ts --real=/tmp/Template.mfa
# real-mfa: PASS scenes=2 textures=0 nodes=7 zipBytes=6541 events=0
```

`tools/test-fixtures.ts` の `event-ir` は、親子イベント、OR、高速ループ、CREATE、GOLEVEL、CDISPLAY、グローバル値/文字列、イベント修飾に加え、**グループを対象にした SETVAR、背景との衝突、Move Safely 2 の Add / Prepare / Commence と On Safety、GetFixed 比較** を Godot 上で実行する。`get_debug_state()` のアルテラブル値はプレイヤーが `42 / 5 / 1 / 9 / 3 / 10 / 3 / 0 / 1 / 1`（末尾 2 つが背景衝突と On Safety）、敵 2 体が `0: 9`、生成インスタンス、`get_runtime_info()` のフレーム要求・表示中心・グローバル値を比較する。`verify_events.gd` も実行時の `info` をダンプする。

制限:

- 背景衝突は Fusion のプリコンパイル済み colMask を再現せず、生成 PNG のアルファ面を使う。角丸・透明色キー・アンチエイリアス・回転/拡大は反映されない。対象と障害物は同じレイヤーのものだけを比較する近似で、Fusion の「レイヤー 0 の固定マスク」「背景スプライト」の区別も厳密ではない。`2:-13` の 1 回限り（no-repeat）トリガーは再現せず、毎 tick の重なりとして扱う。
- クイック背景、画像のない障害物、障害物指定のある文字列/カウンター等は実行時の衝突形状を持たない。そのフレームの背景衝突条件は `reason: "mask"` として実行しない。
- Active 同士の衝突は従来どおり AABB 矩形で、画像マスクは使わない。
- グループ（qualifier）のメンバーは、オブジェクトの qualifier スロットに id が入っているものだけを解決する。スロットに現れない組み込み qualifier は対象未解決のまま。グループの選択は `qualifier:<EvOb handle>` の合成 target で別に保持し、同じインスタンスに対する個別定義の選択とは自動的には混ざらない。
- Move Safely 2 の `37:85` Set Distance は追加ラウンドで対応した。保護オブジェクトの移動は整数座標で行い、ステップが 1 未満なら 1 に丸める。`37:-81` は Move Safely 2 の定義を対象にした場合だけ対応する。
- アニメーション復元（2:20 など）は既定アニメーション（初期 index、通常 0）へ戻す近似。アニメーション速度の強制は SpriteFrames の `speed_scale` 近似。
- 高速ループは上限 100000 回。無限ループ（負の回数）は未対応として報告する。
- フレーム切替は生成プロジェクトで `change_scene_to_file` を要求する。Godot の検証ハーネスでは現在シーンが無いため要求の記録だけになる。
- 実行状態は `EventRuntime.get_debug_state()`（インスタンス）と `get_runtime_info()`（フレーム要求・表示中心・グローバル）で取得できる。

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

この比較は音声追加時点のもの。その後のイベント実行の拡張で、件数は P4 節の表に更新された。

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

## 画像形式とオブジェクト型（追加ラウンド） — 部分合格

残っていた画像形式（RLE 系・パレット・JPEG）とオブジェクト型（Q&A・スコア・フォーマット済み
テキスト・サブアプリ・クイック背景の塗り）を、読むだけでなく Godot のシーンへ出すようにした。
**新形式・新オブジェクト型は手元の実ファイルに 0 件で、合成フィクスチャだけで検証している。**

実装したもの:

- `src/profiles/mfu2-images.ts`: RLE / RLEW / RLET の展開（コマンド 0 で終端、128 超は
  リテラル点、1〜128 は次の点の繰り返し）、16-bit 形式（形式 6/7）の RLE、LZX（zlib）→ RLE の順、
  2 バイト境界の行パディングとパディング無しのフォールバック、形式 3 のフレームパレット、
  JPEG のパススルー、別アルファ面、形式 8 の `Alpha` / `RGBA` フラグと透明色キー。
  行レイアウトは画素行とアルファ面の詰め/パディングの組み合わせをデータ長から選ぶ。
  実ファイルの「画素は詰め、アルファ面は 4 バイト境界」の組み合わせ（50×50、flags `0x18`）を
  正しく扱えるようになった（Platformer Engine と Template に各 1 件、アルファ付き画像 28 件中の 2 件）。
- `src/profiles/mfu2.ts`: 画像バンクとフレームのパレットを保持。Q&A（型 4）の質問・回答、
  フォーマット済みテキスト（型 8）のボックス・色・RTF 本文、サブアプリ（型 9）のサイズ・フラグ、
  クイック背景（型 0）の shape・枠・塗り・色・フラグを読む。画像形式 0〜9 はすべて受付。
  公開資料に無いオブジェクト型 10〜31 は `E_PROFILE_UNKNOWN`（`undocumented object type`）で停止する。
- `src/profiles/rtf.ts`: 新規。RTF からプレーンテキスト、デフォルトのフォントフェイス、
  最初のテキストのサイズ・太字・斜体を取り出す。表・画像・色・途中の書式変更は扱わない。
  `\'hh`、`\uN`、`\par`、`\line`、`\tab`、エスケープ、フォントテーブル、`\uc` に対応。
- `src/profiles/mfu2-ir.ts`: Q&A を質問 Label + 回答 Button の Control、スコア/ライフを
  プロジェクトの初期値を表示する Label、フォーマット済みテキストを抽出テキストの Label、
  サブアプリを `[Sub-Application]` Label、固形/グラデーションのクイック背景を色 1 の
  `ColorRect` にする。JPEG は `ImageAssetIR.source = encoded` として原本を保持する。
  近似は `W_APPROXIMATE`（`rtf-formatting`、
  `sub-application-placeholder`、`quick-backdrop-gradient` / `-shape` / `-border`、
  `jpeg-preview-omitted`、`jpeg-transparency`、`rle-variant-0x...`、
  `palette-image-shared-across-palettes`）で報告する。
- `src/ir/types.ts` / `src/godot/build.ts`: `TextDefinitionIR.answers`、`EmptyDefinitionIR.rectangle`、
  `EncodedImageSource` を追加。Godot では Q&A を `Node2D` → `VBoxContainer` → `Label` /
  `Button`、クイック背景の塗りを `Node2D` → `ColorRect`、JPEG を `game/assets/images/a_NNNN.jpg`
  として出力する。期待値（`SceneExpectation`）は Label の文字・色・フォント、Button の文字、
  `ColorRect` の色とサイズ、テクスチャの寸法と画素を検査できる。
- テスト: `tests/mfu2.test.ts` に RLE（8-bit/16-bit、行パディング）、パレット、32-bit アルファ、
  別アルファ面、JPEG、Q&A/RTF/サブアプリ/クイック背景、RLEW の警告、型 10〜31 の拒否を追加。
  `tests/rtf.test.ts` を新設。`tests/godot-build.test.ts` に Q&A の Control、塗りの `ColorRect`、
  JPEG の `.jpg` 出力を追加。Godot 受入には `synthetic-objects-images` を追加し、RLE/パレット/JPEG
  のテクスチャと Label / Button / `ColorRect` を Godot 上で照合する。

実サンプルの走査（ローカルの全 `.mfa`、重複を除いた 4 本来）:

| ファイル | オブジェクト | 画像 |
|---|---|---|
| `veterok.mfa`（`d869d9c4…`） | active 55 / backdrop 15 / counter 7 / 拡張 12（型 32〜38）= 89 | 593（すべて形式 4・flags `0x08`） |
| `Platformer Engine.mfa`（`2bac02a1…`） | active 6 / backdrop 5 / string 1 = 12 | 33（形式 4・flags `0x08` 19、`0x18` 14） |
| `Template.mfa`（`8c9caae5…`） | 0 | 15（形式 4・flags `0x08` 1、`0x18` 14） |
| CTFAK 同梱 `template.mfa` | active 1 | 2（形式 4・flags `0x08`） |

- 画像は合計 643 件、すべて形式 4。RLE / RLEW / RLET（flags `0x01`/`0x02`/`0x04`）、
  形式 3（パレット）、形式 5（JPEG）は **0 件**。
- オブジェクト型 0（クイック背景）・4（Q&A）・5（スコア）・8（フォーマット済みテキスト）・
  9（サブアプリ）は **0 件**。型 10〜31 も 0 件。
- したがって今回追加した経路は実ファイルで一度も実行されていない。実ファイルで確認できたのは
  既存の形式 4（LZX、一部は別アルファ面）の読み直しと、アルファ面のレイアウト修正（28 件中 2 件）。

実行した検証:

```sh
npm run typecheck
npm run test        # 199 tests passed（既存 185 件 + 今回 14 件、既存 1 件は期待値を更新）
npm run build
npm run check:dist
npx playwright test # 14 passed（Chromium 7 + Firefox 7）

node tools/test-fixtures.ts --real="/tmp/mfa-samples/veterok.mfa"
# demo-ir:                   PASS scenes=3  textures=1  nodes=22   zipBytes=5302   events=0
# event-ir:                  PASS scenes=10 textures=1  nodes=60   zipBytes=26448  events=1 runtimes=1
# synthetic-mfu2:            PASS scenes=4  textures=2  nodes=24   zipBytes=27360  events=1 runtimes=1
# synthetic-objects-images:  PASS scenes=10 textures=3  nodes=73   zipBytes=12840  events=0
# real-mfa:                  PASS scenes=94 textures=564 nodes=1112 zipBytes=920741 events=4 runtimes=1

node tools/test-fixtures.ts --real="/tmp/mfa-samples/Platformer Engine.mfa"
# real-mfa: PASS scenes=14 textures=18 nodes=536 zipBytes=240602 events=1 runtimes=1

node tools/test-fixtures.ts --real="/tmp/mfa-samples/Template.mfa"
# real-mfa: PASS scenes=2 textures=0 nodes=7 zipBytes=6541 events=0
```

未確認・残っている近似:

- RLEW / RLET は公開資料が仕様を明記していないため RLE と同じストリームと仮定している。
  RLE 系・パレット・JPEG の実ファイルは 0 件で、合成データ以外で確認していない。
- JPEG はパススルーで、透過（Alpha フラグ/透明色）を適用しない。静止プレビューにも描かない。
  変換後の Godot シーンでは `.jpg` を Godot のインポーターが読み込む。
- 同じパレット画像が複数フレームで別パレットを使う場合は最初のフレームのパレットで固定し、
  `palette-image-shared-across-palettes` を出す。パレットのインデックスが範囲外の画素は黒にする。
- Q&A の回答 Button は追加ラウンドで Fusion のイベント（QEXACT / QFALSE / QEQUAL）へ接続した。
  質問・回答のレリーフや回答側の配置フラグは Label / Button の配置に反映しない。
- RTF はプレーンテキストと最初のフォント/サイズだけを使い、色・太字/斜体の途中変更・表・
  画像・リンク・段落の書式は捨てる。
- サブアプリは埋め込まず `[Sub-Application]` Label にする。内部フレームハンドルは読むが使わない。
- クイック背景の gradient は色 2 を捨てて色 1 の `ColorRect` にし、楕円・線・枠は矩形で近似する。
  motif で画像が無い場合は空プレースホルダーにする。
- スコア・ライフは初期値の Label で、追加ラウンドでフレーム内の `SETSCORE` / `ADDSCORE` /
  `SUBSCORE` / `SETLIVES` / `ADDLIVES` / `SUBLIVES` によるラベル更新に対応した（下記）。
  Counter の 7:80〜7:82 は従来どおり実行できる。
- 公開資料が定義しないオブジェクト型 10〜31 は推測せず停止する。

## P4 追加: スコア/ライフ・Q&A・フレーム遷移・入力（追加ラウンド） — 部分合格

スコア/ライフのシステムアクション、Q&A の回答イベント、フレーム遷移、カーソル、ウィンドウ
タイトル、プレイヤー操作の読み取りを追加した。**3 サンプルのイベント対応数は前回と同じ**
（veterok: 実行可能 251 / 342 行、条件 884 / 884、アクション 690 / 691）。追加した機能は
いずれも 3 サンプルのイベントには出現せず、合成フィクスチャと Godot 受入で検証した。

> この節の数字は当時のもの。38:135 と Window Control のアクション、メニュー、
> 振る舞いイベントは後の追加ラウンドで対応した。

### 実装したもの

- `src/profiles/mfu2.ts`: フレームの CTransition を `dllName` / `moduleName` / `moduleId` /
  `duration` / `flags` / 色 / data size として保持し、`FrameRecord.fadeIn` / `fadeOut` に載せる。
  フレームのフラグ 0x0008 を IR の `showTitleInWindow` にする。インストーラ後の
  `CPlayerCtrl`（control type とキー配列）を `Mfu2Project.playerControls` に読む。
  Q&A の回答段落ごとの flags を読み、0x0100 を正解として IR に渡す（以前は回答列全体の
  共通フラグを全回答に付けていた）。
- `src/profiles/mfu2-ir.ts`: `FrameIR.fadeIn` / `fadeOut` / `showTitleInWindow`、
  `ProjectIR.playerControls`、`TextAnswerIR.flags` / `correct` を追加。フレーム遷移には
  `W_APPROXIMATE`（`frame-transition-color-fade`）を出す。Q&A の
  `qna-buttons-noninteractive` 警告はボタンをイベントへ接続したため削除した。
- `src/ir/types.ts` / `src/ir/validate.ts`: `TransitionIR`、`PlayerControlIR`、
  `FrameIR` の遷移・タイトル、`TextAnswerIR` の flags/correct を追加。旧 IR は有効。
- `src/events/semantics.ts`: スコア/ライフの `-7:0` SETSCORE / `-7:4` ADDSCORE /
  `-7:6` SUBSCORE / `-7:1` SETLIVES / `-7:5` ADDLIVES / `-7:7` SUBLIVES、カーソルの
  `-6:0` HIDECURSOR / `-6:1` SHOWCURSOR、Move Safely 2 の `37:85` Set Distance、
  Q&A の `4:80` ASK QUESTION と `4:-81` QEXACT / `4:-82` QFALSE / `4:-83` QEQUAL を追加。
  未実装の拡張式は `reason: "extension-expression"` で区別する（veterok の 2:33 はこの理由）。
- `src/events/runtime-data.ts`: Q&A の回答（正解フラグ付き）を定義データへ、Q&A トリガー
  `qexact` / `qfalse` / `qequal` を `triggers` へ、`playerControls` を実行 JSON へ追加。
- `src/godot/event-runtime.ts`: スコア/ライフの Label 更新、カーソル操作、Q&A の回答
  Button 接続（`QEXACT` / `QFALSE` / `QEQUAL` を発火）、`ASK QUESTION` の Q&A 生成、
  `Set Distance` の保護オブジェクトのステップ更新、プレイヤー操作による
  `JOYPRESSED` / `JOYPUSHED` のビット生成（Fusion の up=1, down=2, left=4, right=8 順に修正）。
  `GOLEVEL` / `RESTARTLEVEL` は `FrameFx` にフェードアウトを依頼する。
- `src/godot/frame-runtime.ts`（新規） / `src/godot/build.ts`: フレームに `FrameFx`
  （CanvasLayer + `res://runtime/frame_runtime.gd`）を追加。CTransition の duration と色で
  全画面 ColorRect をフェードし、フレーム名をウィンドウタイトルに設定する。遷移の形状は
  再現しないため必ず `frame-transition-color-fade` の近似警告を出す。
- テスト: `tests/events.test.ts` にスコア/ライフ・カーソル・Q&A 条件と ASK QUESTION・
  Set Distance・playerControls の 6 件、`tests/mfu2.test.ts` に遷移・タイトルフラグ・
  プレイヤー操作・Q&A 回答フラグの 1 件を追加。`fixtures/event-features.json` を新設し、
  `tools/test-fixtures.ts` に `event-features` 受入を追加。`verify_events.gd` は Q&A の
  回答 Button を押してトリガーを発生させ、`get_runtime_info()` はマウスモードと
  playerControls を返す。
- ドキュメント: `docs/formats/mfu2-events.md`、`docs/formats/mfu2.md`、`README.md` を更新。

### 今回の前後（veterok.mfa）

| 項目 | 前 | 後 |
|---|---:|---:|
| 実行可能なイベント行 | 251 / 342 | **251 / 342** |
| 条件の意味実装 | 884 / 884 | **884 / 884** |
| アクションの意味実装 | 690 / 691 | **690 / 691** |
| 実行された条件出現 | 793 / 884 | **793 / 884** |
| 実行されたアクション出現 | 600 / 691 | **600 / 691** |

イベント対応数が変わらないのは、追加した機能が veterok のイベントに無いため。唯一の
未対応行はアクション 2:33（式に 38:135 を含む）で、理由が `parameters` から
`extension-expression` に具体的になった。veterok のフレーム 4 は fade-in を持つが、
イベント数とは別のプレゼンテーション。

### 実サンプルでの確認

- `veterok.mfa`: フレーム 4 に fade-in（DLL/モジュール名・ID は空、1010 ms、flags 1、
  色 0,0,0,0、data size 0）。フレーム 2・3 と Platformer/Template のフレームはフラグ 0x68
  （0x0008 のウィンドウタイトル表示を含む）。プレイヤー操作は 4 人分、各 16 キー
  （`controlType` はすべて 5 = keyboard）。
- `veterok.mfa` に Q&A オブジェクト、スコア/ライフのシステムアクション、カーソルアクション、
  `JOYPRESSED` 以外の追加機能は出てこなかった。3 サンプルのイベント対応は従来のまま。
- ローカルに以前の 163 ファイルの corpus は見つからなかった。`find` で見つかった `.mfa` は
  重複を除くと 4 本（veterok、Platformer Engine、Template、CTFAK 同梱 template）。4 本の
  `W_EVENT_*_UNSUPPORTED` 集計は `action 2:33 / reason: extension-expression / count 1` だけで、
  実装可能な上位 ID は無い。追加分はサンプルに出現しない。

### 残っていること・制限

- 38:135 は Clickteam Movement Controller（型 38、veterok では拡張 handle 6、
  `clickteam-movement-controller.mfx`、名前「Clickteam 動作コントローラー」）の式で、2 つの
  fixed value を引数に取る。CTFAK の XNA ランタイムは `CRunclickteam_movement_controller` を
  登録するが実装クラスが同梱されず、公開表にも式の意味が無い。追加の調査用の資料でも
  確認できなかったため実装しない。推測で 0 や固定値には置き換えない。
- Q&A は回答クリックで QEXACT / QFALSE / QEQUAL を発火し、ASK QUESTION は指定位置に Q&A を
  生成する。Fusion の質問中の pause / resume は再現しない。Q&A のボタンのレリーフ・回答側の
  配置フラグは再現しない。
- フレーム遷移は ColorRect のフェードで、ディゾルブ・ボックス等の形状は再現しない。
  `GOLEVEL` による fade-out は実装したが、Godot の受入ハーネスは `current_scene` を持たない
  ため、シーン切替そのものは自動で実行されていない。移動先の fade-in はそのフレームの
  `FrameFx` が行う。
- スコア/ライフはフレーム内の全 `score` / `lives` Label を更新する。アプリ全体の値の
  フレーム間保持、Player ID ごとの値、スコア/ライフの条件（`-7:-2` / `-7:-3` / `-7:-5`）は
  未対応。
- プレイヤー操作は `JOYPRESSED` / `JOYPUSHED` にだけ使い、Fusion の内蔵移動エンジンには
  使っていない。`control type` が 1〜4 のときは物理パッドの device 0〜3 をそのまま使う。
- 実ファイルに無い経路（Q&A のイベント、スコア/ライフのアクション、カーソル、フレーム遷移
  以外の遷移、複数プレイヤーのスコア）は合成データだけで検証している。

### 実行した検証

```sh
npm run typecheck
npm run test        # 206 tests passed（前回 199 + 今回 7）
npm run build
npm run check:dist
npx playwright test # 14 passed（Chromium 7 + Firefox 7）

node tools/test-fixtures.ts --real="/tmp/mfa-samples/veterok.mfa"
# demo-ir:                   PASS scenes=3  textures=1  nodes=22   zipBytes=5302   events=0
# event-ir:                  PASS scenes=10 textures=1  nodes=60   zipBytes=27833  events=1 runtimes=1
# event-features:            PASS scenes=13 textures=1  nodes=79   zipBytes=30779  events=1 runtimes=1
# synthetic-mfu2:            PASS scenes=4  textures=2  nodes=24   zipBytes=29004  events=1 runtimes=1
# synthetic-objects-images:  PASS scenes=10 textures=3  nodes=73   zipBytes=12967  events=0
# real-mfa:                  PASS scenes=94 textures=564 nodes=1113 zipBytes=923878 events=4 runtimes=1

node tools/test-fixtures.ts --real="/tmp/mfa-samples/Platformer Engine.mfa"
# real-mfa: PASS scenes=14 textures=18 nodes=536 zipBytes=242256 events=1 runtimes=1

node tools/test-fixtures.ts --real="/tmp/mfa-samples/Template.mfa"
# real-mfa: PASS scenes=2 textures=0 nodes=7 zipBytes=6740 events=0
```

`event-features` は通常の `event-ir` に、スコア 140 / ライフ 6 を更新する `-7` アクション、
カーソルの HIDE/SHOW、フェード付きフレーム、`FrameFx`、QEXACT/QFALSE/QEQUAL のトリガー、
`ASK QUESTION` で生成した Q&A の回答 Button 押下を含む。プレイヤーのアルテラブル値 10 が
321、11 が 111、12 が 0 のままになることを確認する。

## 追加ラウンド: グローバルイベント・巨大フレーム・性能（2026-12-23） — 部分合格

プロジェクト全体のグローバルイベント、巨大フレームの扱い、変換時間の計測と最適化を追加した。
3 サンプルの Godot シーン・ノード数は変わらない。グローバルイベントは `veterok.mfa` だけが
持ち、その 1 行は Window Control の未対応アクション 2 件を含むため実行は 0 行。実行系の経路は
合成 MFU2 と Godot 受入ケースで検証した。

> この節の残件のうち、Window Control のアクション 2 件、NoGlobalEvents フラグ、
> メニューバー、振る舞い用イベントブロック、実行可能なグローバルイベントは、
> 下の「追加ラウンド: グローバルイベント実行・ウィンドウ制御・メニュー/振る舞い」で対応した。

### 実装したもの

- **リーダー (`src/profiles/mfu2.ts`, `src/profiles/mfu2-events.ts`)**: プロジェクトヘッダの
  グローバル値・文字列の直後にある、サイズ付きの `CGlobalEvents` を読む。`veterok.mfa` の
  959 バイトのブロックで、タグが `KLBE` / `DAEH` / `STVE` / `SJBO` / `!DNE` と逆向きに書かれ、
  `STVE` のペイロードがフレームと同じ `CEvent` 列、`SJBO` が同じ `EventObject` 列であることを
  確認した。`SMER` も読む。`SPRG` / `NJBO` / `TYAL` はエディタ用でレイアウトが公開されていない
  ため、最初の未知タグで止め、読めたイベントは保持して `truncated` と
  `W_UNSUPPORTED_ELEMENT`（`global-event-editor-chunks`）を出す。生ブロックは
  `game/custom/events/global.bin` に保存する。
- **IR (`src/ir/types.ts`, `src/ir/validate.ts`, `src/profiles/mfu2-ir.ts`)**:
  `ProjectIR.globalEvents` を追加。`events` はフレームと同じ `EventIR`（条件・アクション・
  パラメータ・式・位置・CREATE を含む）、`eventObjects` は `SJBO` のショートカット表、
  `eventQualifiers` は解決したターゲットグループ。`SJBO` の ObjectType 2 は全フレームから
  `ItemType` と `Name` が一致するオブジェクト定義を集め、ObjectType 3 は qualifier id と
  `ItemType` が一致するメンバーを集める。どちらも `qualifier:<合成 id>` の target group に
  する（フレームの qualifier handle と衝突しないよう、全フレームの最大 handle + 1 から採番）。
  `veterok.mfa` の shortcut handle 0 は、全 4 フレームの Window Control（型 34、名前一致）に
  解決した。
- **実行 (`src/events/runtime-data.ts`, `src/events/semantics.ts`)**: グローバルプログラムを
  1 回コンパイルし、各フレームのプログラム末尾（フレームイベントの後）に追加する。グローバル
  側のグループ id は `0x40000000` を足してフレームのグループと分ける。フレーム自身のイベントが
  無くても、実行可能なグローバルイベントがあれば `EventRuntime` と `events.json` をその
  フレームに付ける。条件・アクションの意味はフレームイベントと同じ `semantics.ts` を共有する。
- **レポート**: `report/events.json` に `global`（`eventsRead` / `truncated` / `tags` /
  `header` / `eventObjects` / `eventCount` / `conditionCount` / `actionCount` / `stats` /
  `unsupported` / `events`）を追加。`report/summary.md` にグローバルイベントの行を追加。
  未対応は `W_EVENT_CONDITION_UNSUPPORTED` / `W_EVENT_ACTION_UNSUPPORTED`、`sourceId=global`。
  ワーカーのプロフィールにも `globalEvents` 件数を出す。
- **フレームサイズ (`src/core/limits.ts`, `src/ir/validate.ts`, `src/profiles/mfu2-ir.ts`)**:
  8192 を撤去し、`maxFrameDimension = 1,000,000`、`maxFramePixels = 1,000,000,000,000` にした。
  プロジェクトの `frameSize` と各フレームの `size` の両方を検査し、MFU2 変換でも同じ上限を
  適用する。Godot のシーンは寸法だけを使い、ビットマップを確保しない。
- **プレビュー**: `maxPreviewPixels = 32 * 1024 * 1024`。これを超えるフレームはプレビューを
  作らず、`I_PREVIEW_SKIPPED`（幅・高さ・画素数・上限）を出して変換を続ける。`preview` は
  `null` になり、ワーカーとメインスレッドのフォールバックは preview メッセージを送らず、
  画面は「プレビューはありません」と表示する。合成の 9000x29728 フレームで、プレビューなし・
  シーンは寸法どおり・ZIP と PNG は通常どおりであることを確認した。3 サンプルはすべて
  32 MP 未満なのでプレビューは従来どおり出る。
- **最適化**: `encodePng` の既定を zlib level 9 から level 6 にした（`maxPixels` も指定可能）。
  画像のデコードは、形式・寸法・フラグ・パレット・格納バイト列が完全一致する場合だけ同じ
  RGBA オブジェクトを共有し、シーン側は同じオブジェクトの PNG を再エンコードしない。
  `analyzeProjectEvents` を `ProjectIR` ごとに WeakMap でキャッシュし、ビルド・レポート・
  変換の反復呼び出しを 1 回にした。メインスレッドのフォールバックは、インベントリのために
  読んだ `Mfu2Project` をそのまま変換に渡し、2 回読まない。ZIP では PNG に加えて JPEG と
  Ogg を再圧縮しない。ベンチ用に `tools/bench-mfa.ts` を追加した。

### 実サンプルでの確認

| サンプル | グローバルイベント | 結果 |
|---|---|---|
| `veterok.mfa` | 959 バイト、1 行・条件 1・アクション 2、shortcut 1 件（型 34「ウィンドウコントロール」、`LTCW`） | 条件は実行可能、アクション 34:83 / 34:84 が未対応なので実行行は 0。`W_EVENT_ACTION_UNSUPPORTED` を `sourceId=global` で 2 件 |
| `Platformer Engine.mfa` | サイズ 0 | 変化なし |
| `Template.mfa` | サイズ 0 | 変化なし |

このラウンドでは 3 サンプルの `W_UNSUPPORTED_ELEMENT` は 0 件だった（メニューと振る舞いの
警告は次の追加ラウンドで追加した。`I_PLACEHOLDER_OBJECTS` は info）。
グローバルイベント以外の残件は従来どおり（veterok の 2:33、Template の
`W_EVENTS_NOT_EXECUTED`、Platformer のフォント近似）。

Godot 受入には `synthetic-global-events` を追加した。ALWAYS → 「Logic」のアルテラブル値 0 を
1 にするグローバル 1 行を合成 MFU2 に埋め込み、Godot 上で実行後の値が 1 になることを比較する。
受入は合成 6 件 + 実ファイル 3 本で、既存の 5 件 + 実ファイル 3 本に 1 件追加した形。

### 計測（同一環境・同一 `tools/bench-mfa.ts`）

`taskset -c 0 node --expose-gc tools/bench-mfa.ts <file> --runs=5` の中央値（初回を除く
ウォームアップ後の値ではなく、5 回の中央値）。比較元は変更前のコミット（HEAD）を別ディレクトリに
展開し、同じツールをコピーして測った。

| ファイル | 変換前 | 変換後 | ZIP 前 | ZIP 後 |
|---|---:|---:|---:|---:|
| `veterok.mfa` | 916.2 ms | **684.1 ms** | 923,878 B | 926,656 B |
| `Platformer Engine.mfa` | 530.2 ms | **279.6 ms** | 242,256 B | 243,782 B |
| `Template.mfa` | 69.0 ms | **56.0 ms** | 6,740 B | 6,798 B |

実行環境の負荷で数十 % 変動するため絶対値は目安。`veterok.mfa` の 5 回変換後の RSS は
213 → 230 MiB、heapUsed は 28.0 → 15.8 MiB（RSS は Node が確保したヒープを含み、
実行ごとに増える）。変換のたびに作る画像・PNG の一時バッファは減っておらず、時間の短縮が
主な効果。メモリで大きいのは巨大フレームのプレビューを省略する方で、9000x29728 の
RGBA だけで約 1.02 GiB、PNG のフィルタ用バッファを合わせると約 2 GiB を確保せずに済む。
ZIP がわずかに増えたのは、グローバルイベントの生バイト（959 B）と
`report/events.json` の global 節、PNG の圧縮率を下げた分による。中身のファイル数は
693 → 694（`global.bin` の追加）。

### 実行した検証

```sh
npm run typecheck
npm run test        # 217 tests passed（変更前 206 + 今回 11）
npm run build
npm run check:dist
npx playwright test # 14 passed（Chromium 7 + Firefox 7）

GODOT=/path/to/Godot_v4.5.2-stable_linux.x86_64 node tools/test-fixtures.ts --real=/tmp/veterok.mfa
# demo-ir / event-ir / event-features / synthetic-mfu2 / synthetic-global-events /
# synthetic-objects-images は PASS。real-mfa: PASS scenes=94 textures=564 nodes=1113
# zipBytes=926656 events=4 runtimes=1
GODOT=... node tools/test-fixtures.ts --real="/tmp/Platformer Engine.mfa"
# real-mfa: PASS scenes=14 textures=18 nodes=536 zipBytes=243782 events=1 runtimes=1
GODOT=... node tools/test-fixtures.ts --real=/tmp/Template.mfa
# real-mfa: PASS scenes=2 textures=0 nodes=7 zipBytes=6798 events=0

node --expose-gc tools/bench-mfa.ts /tmp/veterok.mfa --runs=5
```

単体テスト 217 件は、グローバルイベント 8 件、巨大フレームの変換 1 件、IR の寸法検査 2 件を
追加したもの。Godot 受入は `synthetic-global-events` を追加し、合成 6 件 + 実ファイル 3 本
（同一コマンドでは合成 6 件 + real 1 件）。`synthetic-global-events` は Godot 上で
グローバル 1 行を実行し、`Logic` のアルテラブル値 0 が 1 になることを検証する。

PNG の圧縮だけを切り出した計測（画像 564 件、合計 301,302 画素）:

| 項目 | level 9 | level 6 |
|---|---:|---:|
| `veterok.mfa` の IDAT 合計 | 153,551 B | 154,904 B |
| 所要時間 | 342–366 ms | 122–128 ms |
| `Platformer Engine.mfa` の IDAT 合計 | 201,508 B | 202,966 B |
| 所要時間 | 152–294 ms | 62–68 ms |

ZIP 全体の圧縮レベル（`veterok.mfa`、3.37 MB）:

| level | 4 | 6 | 9 |
|---|---:|---:|---:|
| ZIP サイズ | 956,437 B | 926,656 B | 923,953 B |
| 所要時間 | 149 ms | 154–164 ms | 248 ms |

level 9 は level 6 より 0.3% 小さいだけでは時間が 1.5 倍。level 4 は 3% 大きいが少し速い。
既定の level 6 を「バランス」として採用し、ZIP は 6 のまま、PNG だけ 6 に下げた。fflate の
`mem` は自動選択のままにした（小画像では自動が最も速く、`mem` を固定すると遅くなった）。

### 残っていること・制限

- ショートカット（ObjectType 2）は、全フレームの `ItemType` と `Name` の一致で解決している。
  同名・同型のオブジェクトが同一フレームに複数ある場合は全部を対象にする。実ファイルで
  確認できたのは型 34 の Window Control 1 件だけ。Fusion が内部で何をキーにしているかは
  公開資料では確認できていない。
- `SJBO` の ObjectType 3（qualifier）は、qualifier id と ItemType が一致する全オブジェクトを
  メンバーにする。組み込み qualifier でスロットに id が書かれない場合は解決できない。
- `SPRG` / `NJBO` / `TYAL` と、拡張オブジェクト内に埋め込まれた振る舞い用のイベントブロックは
  読まない。`veterok.mfa` のフレーム内には同名の `KLBE` ブロックが 16 個あるが、これらは
  オブジェクトに埋め込まれた振る舞いのイベントで、プロジェクトのグローバルイベントではない。
- グローバルイベントの実行順は、フレームのイベントの後に置いている。合成テストと Godot
  受入で動作は確認したが、Fusion 本体の実行順とは照合していない。
- フレーム側でグローバルイベントを無効にするフラグ（CTFAK では `NoGlobalEvents` 相当）は
  未確認で、適用していない。3 サンプルのフレームには無効化する値は無かった。
- 実行可能なグローバルイベントを持つ実ファイルはまだ無い。`veterok.mfa` の 1 行は Window
  Control の拡張アクション（34:83 / 34:84）なので、実行系は合成入力だけで検証している。
- グローバルイベントの 34:83 / 34:84 は Window Control 拡張のアクションで、名前と意味が
  公開されていないため実装しない。34:83 / 34:84 の ID は `report/events.json` に残る。
- 32 MP を超えるフレームはプレビューが無い。メニューバー（CMenuBar）とそのセル・画像、
  グローバル文字列の表示は現在も読まない（グローバル文字列の値そのものは読んで実行式で使う）。
- プレビューを諦めても、Godot の `project.godot` の viewport と `ColorRect` のサイズは
  フレーム寸法そのまま。数千万画素のフレームを Godot 上で表示した場合の性能は未確認。

## 追加ラウンド: グローバルイベント実行・ウィンドウ制御・メニュー/振る舞い（2026-12-23） — 部分合格

> この節のメニューと振る舞いの記述は、次の「追加ラウンド: メニュー出力と振る舞いイベント実行」で
> 置き換えた。以下の実測はこの時点の記録として残す。

veterok の唯一の未実行行だったアクション 2:33 の式と、実行可能なグローバルイベント 1 行を
実行できるようにした。あわせて Window Control のアクション 34:83 / 34:84、プレイヤー入力の
システムアクション、NoGlobalEvents フラグ、メニューバー、オブジェクトに埋め込まれた振る舞いの
イベントブロックを追加した。

### 実装したもの

- **グローバル値・文字列**: `-1:3` SETVARG / `-1:4` SUBVARG / `-1:5` ADDVARG、
  `-1:27`〜`-1:38` の int/double 系、`-1:19` SETGLOBALSTRING を `semantics.ts` に追加。
  code 49 の short は 0 始まり、code 52 / 59 の式は 1 始まりで、実行時に -1 する。
  グローバル値・文字列・プレイヤー操作・入力マスク・プレイヤー名は
  `game/runtime/app_state.gd` の static な保存先に置き、`change_scene_to_file` をまたぐ。
- **Window Control**: 公式の `kcwctrl.mfx`（v3.0.228）のアクション表とヘルプから、
  34:83 = Set Width、34:84 = Set Height（どちらも code 22 の式パラメータ）を確認。
  数値式 34:82〜34:94（WindowWidth / WindowHeight / ClientWidth / ClientHeight /
  FrameWinXSize / FrameWinYSize など）を `expressions.ts` の `{ op: "window", id }` に追加。
  Godot では `DisplayServer.window_set_size` を呼ぶ。ヘッドレスの Window は 0×0 を返して
  大きさを変えないため、実行した要求を `get_runtime_info().windowRequests` に残して検証する。
- **プレイヤー入力**: `-7:2` NOINPUT / `-7:3` RESTINPUT / `-7:8` SETINPUT /
  `-7:9` SETINPUTKEY / `-7:10` SETPLAYERNAME を追加。入力マスク、control type、8 キー、
  プレイヤー名を実行時に更新し、`get_runtime_info()` に `inputEnabled` / `playerNames` を追加。
- **Clickteam Movement Controller**: 公式の `clickteam-movement-controller.mfx` の式ツリーから、
  38:135（拡張式の通し番号 55）が `DistObjects(fixed1, fixed2)` であることを確認。
  2 つの fixed value が指すオブジェクトの原点間距離を `Node2D.position.distance_to` で返す。
  移動エンジンそのものは実装しない。
- **NoGlobalEvents**: フレームのフラグ 0x0400 を `FrameIR.excludesGlobalEvents` にし、
  そのフレームではグローバルプログラムを実行しない。`report/events.json` のフレームに
  `excludesGlobalEvents` を出す。
- **メニューバー**: `CMenuBar` / `CMenuItem` / `CAccel` を再帰的に読む `MenuBarRecord` を追加。
  `Mfu2Project.menu` → `ProjectIR.menu` に載せ、`report/menu.json` に項目・アクセラレータ・
  メニュー画像を出す。メニューコマンドはまだ Godot のメニューとして出力しないため、
  `W_UNSUPPORTED_ELEMENT`（`menu-bar`）を出す。
- **振る舞いに埋め込まれたイベント**: オブジェクトの COICommon の behavior blob が
  `KLBE` / `EBLK` で始まる場合、グローバルイベントと同じリーダーで読み、名前・サイズ・
  イベント数・条件/アクション数・イベントオブジェクト数・タグ・truncated を
  `ProjectIR.behaviours` と `report/events.json` の `behaviours` に出す。生データは
  `game/custom/events/behaviours/NNNN.bin` に保存し、`rawPath` を報告する。実行はしないので
  `W_UNSUPPORTED_ELEMENT`（`behaviour-events`）を出す。`SPRG` / `NJBO` / `TYAL` 以降は
  エディタ用として止める（`eventsRead=true` でも `truncated` になることがある）。
- **実行時情報**: `get_runtime_info()` に `inputEnabled` / `playerNames` /
  `windowRequests` を追加。`windowRequests` は `{ kind, value }` の配列。既存の
  `playerControls` は更新後の値を返す。
- **受入**: `synthetic-global-events` にグローバル値/文字列、入力、Window Control、
  Clickteam Movement Controller の距離式を追加。`global-persistence` を新設し、`GOLEVEL` で
  実際にシーンを切り替えた先のフレームでもグローバル値が保持されることを確認する。
  `verify_events.gd` に `--allow-scene-switch` を追加し、`current_scene` を設定して
  GOLEVEL を実行させる。

### 実測（veterok.mfa, 342 行 / 884 条件 / 691 アクション）

| 項目 | 前 | 後 |
|---|---:|---:|
| 実行可能なイベント行 | 251 / 342 | **252 / 342** |
| 条件の意味実装 | 884 / 884 | **884 / 884** |
| アクションの意味実装 | 690 / 691 | **691 / 691** |
| 実行された行の条件出現 | 793 / 884 | **794 / 884** |
| 実行された行のアクション出現 | 600 / 691 | **601 / 691** |
| グローバルイベントの実行行 | 0 / 1 | **1 / 1** |

- 実行できない 90 行は REMARK コメント 58 と GROUP/ENDGROUP 32。未対応 ID の警告は無い。
- Platformer Engine は 3 / 7 行（残りは REMARK）、条件 7/7・アクション 7/7 のまま。
  Template はイベント無し。
- 3 サンプルのメニューバーはすべて同じ 3 トップレベル・合計 19 項目・アクセラレータ 9 件で、
  読み取りとレポートだけ行う。veterok は 16 件の振る舞い、Platformer は 9 件の振る舞いを読み、
  うちイベントプログラム付きは veterok 16 件・Platformer 9 件。Template に振る舞いは無い。
  このため `W_UNSUPPORTED_ELEMENT` は 3 サンプルとも `menu-bar` 19 件、振る舞いは
  veterok 16 件・Platformer 9 件になる。

Godot 受入は合成 7 件 + 実ファイル 3 本（同一コマンドでは合成 7 件 + real 1 件）。
`veterok.mfa` は 94 シーン・564 テクスチャ・1113 ノード・events=4、Platformer Engine は
14 シーン・18 テクスチャ・536 ノード、Template は 2 シーン・7 ノードで PASS。

### 実行した検証

```sh
npm run typecheck
npm run test        # 225 tests passed（前回 217 + 今回 8）
npm run build
npm run check:dist
npx playwright test # 14 passed（Chromium 7 + Firefox 7）
node tools/test-fixtures.ts --real=/tmp/veterok.mfa
node tools/test-fixtures.ts --real="/tmp/Platformer Engine.mfa"
node tools/test-fixtures.ts --real=/tmp/Template.mfa
```

### 残っていること・制限

- Window Control は幅と高さのアクションだけ。`adjust frame size` パラメータの意味は未確認で
  無視する。最前面・フォーカス・位置移動などのアクションは未実装。ヘッドレスでは
  `window_set_size` が実際に効かないため、受入は `windowRequests` で確認している。
- Clickteam Movement Controller は `DistObjects` だけ。移動エンジン（Path / Direction /
  Speed など）は実装しない。引数の fixed value が 0 のときの「最後に選択されたオブジェクト」
  フォールバックは実装していない。基準点は原点で、ヘルプの基準点の定義とは照合していない。
- メニューは解析・レポートのみ。`MenuBar` 生成と MENU 系の条件・アクションは未実装。
- 振る舞いのイベントは解析・レポートのみで、アニメーションやトリガーとして実行しない。
  振る舞いデータの `SPRG` / `NJBO` / `TYAL` 以降は読まない。
- グローバルイベントをフレームイベントの後に実行する順序は、Fusion 本体と照合していない
  （合成フィクスチャと veterok の受入では動作を確認）。フレームの NoGlobalEvents は実装した。
- スコア・ライフのアクションはプレイヤー code をまだ値に適用しない（フレーム内の Label を
  更新する）。プレイヤー別のスコア/ライフは未対応。
- 文字列式は現時点で文字列リテラルとグローバル文字列を中心に扱う。SETGLOBALSTRING の
  code 45 以外の生パラメータ形式は未確認。
- グローバル値の式参照（code 52 / 59）と short（code 49）は実ファイルで確認できたが、
  自動テストの一部は合成入力で確認している。クリックチーム公式の拡張ヘルプ・メタデータは
  調査用に取得しただけで、成果物には同梱しない。

## 追加ラウンド: メニュー出力と振る舞いイベント実行（2026-12-23） — 部分合格

メニューバーを Godot の MenuBar として出力し、MENU 系の条件・アクションを実行する。
オブジェクトに埋め込まれた振る舞いのイベントプログラムは、所有者インスタンスごとの
オブジェクトスコープで実行する。前節の一括警告 `menu-bar` と `behaviour-events` は、
それぞれメニューを出力したことと振る舞いを実行したことで解消した。

### 実装したもの

- **メニュー出力**: 各フレームに `MenuLayer`（CanvasLayer）→ `MenuBar` → トップレベルごとの
  `PopupMenu` を出し、`runtime/menu_runtime.gd` が `custom/ui/menu.json` から
  タイトル・項目・区切り線・サブメニュー・初期の disabled（フラグ 0x0001）/checked（0x0008）を
  構築する。項目名の `&` はニーモニックとして除去し、タブ以降のショートカット文字列は
  `CAccel` の command id と照合して Godot の `PopupMenu` のアクセラレータに写す。
  `CAccel.fVirt` は WinAPI の ACCEL に従い、0x01 仮想キー、0x04 Shift、0x08 Ctrl、0x10 Alt
  として扱い、未文書化の 0x80 は無視する。3 サンプルの F1 / F2 / F8 / Ctrl+P / Ctrl+Y /
  Ctrl+S / Ctrl+M / Alt+Enter / Alt+F4 はすべて対応する `Key` に写した。
- **メニュー状態とイベント**: `MENUSELECTED` はメニューコマンド id が一致したときに発火する
  トリガー、`MENUCHECKED` / `MENUENABLED` / `MENUVISIBLE` は現在のメニュー状態の条件。
  `MENUACTIVATE` / `MENUDEACTIVATE` / `MENUCHECK` / `MENUNCHECK` / `MENUSHOW` / `MENUHIDE` /
  `SENDMENUCMD` をアクションとして実行する。メニュー状態は `app_state.gd` の static 変数に
  置き、`GOLEVEL` をまたいで保持する。パース済みメニューに無い id は対象未解決として
  `W_EVENT_CONDITION_UNSUPPORTED` / `W_EVENT_ACTION_UNSUPPORTED`（理由 `target`）に残す。
  メニュー画像（`CMenuImage`）は構造が未文書化のため出力せず、`menu-images` として報告する。
- **振る舞いの所有者**: 振る舞いのイベント用ショートカット `SJBO` の Flags の bit 0
  （0x0001）が「このオブジェクト」を表す。イベント側に保存された名前は、振る舞いを別の
  オブジェクトへコピーしたときに古いまま残ることがあるため、名前ではなくフラグを優先して
  所有者定義へ結び付ける（実例: veterok の `GR_Giblet` の自己消滅は名前が `GR_16blood`）。
- **振る舞いの実行**: `ProjectIR.behaviours` に `frameId`、`events`、`eventObjects`、
  `eventQualifiers` を載せ、実行 JSON の各フレームに `behaviours` として
  `{ ownerDefinitionId, name, program }` を出す。`EventRuntime` はフレーム/グローバル
  プログラムの後に、所有者定義の生存インスタンスごとに 1 回ずつプログラムを実行し、
  所有者インスタンスを選択の初期値にする。所有者フレーム内のショートカット、フレーム内
  ハンドル、qualifier（ObjectType 3）、複数一致するショートカットを定義 ID / 合成
  target group に解決する。振る舞いの qualifier はフレーム側 qualifier の後、グローバルは
  振る舞いの後に採番する。振る舞い内のグループ id は `0x20000000 + index * 0x10000` で
  フレーム/グローバルと分離する。
- **振る舞い固有のイベント ID**: 条件 `2:-41`（オブジェクトの On loop）とアクション
  `2:76`（For Each object、ループ名つき）を、振る舞い内のループとして実行する。
  `STARTCHILDEVENT`（`-1:-42`）は振る舞いエディタが入れる目印で、SKIP だけの行はコメントと
  して扱う。メニュー・Q&A・Move Safely 2 のトリガーも振る舞いプログラムへ配信する。
- **パラメータのゼロ詰め**: 一部の Fusion ビルドの振る舞いイベントは、式パラメータの終端
  `(0, 0)` の後ろに宣言サイズの範囲でゼロを詰める（実測 18 バイト）。宣言サイズの中の
  末尾がすべて 0 のときだけ許容し、0 以外の未知データがあれば従来どおり
  `parametersTruncated` にする。これにより Platformer の `2:-25` / `2:-24` フラグ条件と
  `2:35` / `2:36` / `2:37` 周辺のパラメータが読めるようになった。
- **レポート・受入**: `report/events.json` の `behaviours` に各プログラムの `stats`、
  `unsupported`、`events` を追加した。`report/menu.json` に出力先と実行スクリプトを載せる。
  `report/summary.md` のメニュー/振る舞いの行を実行内容に合わせた。Godot 受入に
  `synthetic-menu-behaviour` を追加し、`verify_scene.gd` が MenuBar のタイトル・項目・
  id・checked/disabled・アクセラレータ・サブメニューを Godot の実値から比較する。
  `verify_events.gd` は `--menu-command=<id>` で PopupMenu の `id_pressed` を実際に発火し、
  メニュー状態とイベント結果を比較する。

### 実測

メニューは 3 サンプルとも同じ 3 トップレベル・合計 19 項目・アクセラレータ 9 件で、
すべて Godot の MenuBar として出力された。イベントから参照されるメニュー id は
veterok の振る舞いにある 1010 で、パース済みの項目と一致する。メニュー画像は各サンプル
1 件あり、`menu-images` として残る。

| 振る舞い | 件数 | イベントプログラム | 実行行のある振る舞い | 実行行 / 全行 | 条件の対応 | アクションの対応 |
|---|---:|---:|---:|---:|---:|---:|
| `veterok.mfa` | 16 | 16 | 11 | **17 / 41** | 44 / 49 | 35 / 50 |
| `Platformer Engine.mfa` | 9 | 9 | 6 | **38 / 139** | 170 / 170 | 171 / 180 |
| `Template.mfa` | 0 | 0 | 0 | 0 / 0 | 0 / 0 | 0 / 0 |

- 3 サンプルの `W_UNSUPPORTED_ELEMENT` は、前回の `menu-bar` 19 件と `behaviour-events`
  （veterok 16 件・Platformer 9 件）から、`menu-images` 各 1 件へ変わった。
  振る舞いの未対応条件・アクションは行単位の `W_EVENT_*` として残る。
- veterok の残る振る舞いイベントの未対応: 条件 `2:-36`（文字列比較）、`-3:-4`
  （QUITAPPLICATION）、アクション `-1:22`（外部プログラム）、`2:31` の拡張式、
  `32:24` / `32:80` / `32:81` / `32:85` / `32:86`（Ini 拡張）、`33:101`（FETS 拡張）。
- Platformer の残る振る舞いイベントの未対応: アクション `2:37`（アルテラブルフラグの反転）、
  `2:88`（Active の未確認アクション）、Text の `3:2` / `3:3` / `3:56` / `3:88`。
- フレームイベントの実測は変わらない（veterok 252 / 342 行、条件 884 / 884、アクション
  691 / 691。Platformer 3 / 7 行、条件 7 / 7、アクション 7 / 7。Template はイベント無し）。

Godot 受入の `synthetic-menu-behaviour` では、PopupMenu の `id_pressed(1010)` で
MENUSELECTED が発火し、MENUCHECKED / MENUENABLED / MENUVISIBLE の状態条件を通って
2 インスタンスのアルテラブル値 0 が 42、振る舞いの ALWAYS が 1 を 7、振る舞い側の
MENUSELECTED が 2 を 99 になる。MENUCHECK / MENUDEACTIVATE / MENUSHOW / MENUHIDE の後は
checked に 1011/1013、disabled に 1012/1014、visible=false になることを確認した。
振る舞いの ALWAYS → ForEach（2:76）→ On loop（2:-41）も実行され、アルテラブル値 3 が 5 に
なる。MenuBar のタイトル・項目・区切り線・id・checked/disabled・アクセラレータ・サブメニューは
Godot の実値と `custom/ui/menu.json` を比較する。実ファイルは veterok 94 シーン・564 テクスチャ・
1138 ノード（events=4）、Platformer Engine 14 シーン・18 テクスチャ・546 ノード（events=1）、
Template 2 シーン・17 ノード（events=0）で PASS。Template もメニューは出力されるが、
実行可能なイベントが無いため EventRuntime は付かない（`W_EVENTS_NOT_EXECUTED` は残る）。

### 実行した検証

```sh
npm run typecheck
npm run test        # 229 tests passed（前回 225 + 今回 4）
npm run build
npm run check:dist
npx playwright test # 14 passed（Chromium 7 + Firefox 7）
node tools/test-fixtures.ts
node tools/test-fixtures.ts --real=/tmp/veterok.mfa
node tools/test-fixtures.ts --real="/tmp/Platformer Engine.mfa"
node tools/test-fixtures.ts --real=/tmp/Template.mfa
```

### 残っていること・制限

- メニュー画像（`CMenuImage`）は未文書化で出力しない。メニュー項目アイコンも無い。
  トップレベルの Alt+ニーモニックはタイトルの `&` を除くだけで、キーボード操作としては
  実装していない。項目のアクセラレータは Godot の `PopupMenu` に載せている。
  読み取れない `CMenuBar` ブロックは従来どおり `W_UNSUPPORTED_ELEMENT`（`menu-bar`）で
  止め、メニューを出力しない。
- 振る舞いのイベント実行順はフレーム/グローバルの後。Fusion 本体の順序とは照合していない。
  所有者の複数インスタンスがあるときは、所有者参照を持たない行もインスタンスごとに実行する。
- 振る舞いイベントの対応 ID は上記の残件のとおり。イベントプログラムの `SPRG` / `NJBO` /
  `TYAL` 以降のエディタチャンクは読まない（STVE が読めていればイベントは実行する）。
  STVE を読めない振る舞いは生データを保存し、`behaviour-events-not-read` として報告する。
- 振る舞いの所有者を名前一致だけで解決するフォールバックは、フラグ bit 0 が無いファイル向け。
  複数一致は合成 target group にする。
- `MENUSELECTED` の選択は PopupMenu の信号から同期に実行し、`SENDMENUCMD` も再入を
  8 段までに制限して同期に実行する。メニューイベントがフレーム実行のどの時点で走るかは
  Fusion 本体と照合していない。
- パラメータ末尾のゼロ詰めは末尾がすべて 0 のときだけ受理する。0 以外の未知データが
  続く場合は従来どおり未対応として残す。

## 追加ラウンド: 振る舞いの残件・Ini/BigBox・テキスト・メニュー画像・ANSI（2026-12-23） — 部分合格

振る舞いイベントの残件を減らした。veterok の振る舞い実行行は **17 / 41 → 25 / 41**、Platformer Engine は **38 / 139 → 44 / 139**。振る舞いの条件・アクションは両サンプルとも全件に意味を実装した。フレームイベント（veterok 252 / 342 行、条件 884 / 884、アクション 691 / 691）とグローバルイベント（1 / 1 行）の実測は変わらない。

### 実装したもの

- **条件 `2:-36`（Compare alterable string）**: code 61 の文字列 index（code 62 の式にも対応）と code 46 の比較式を復号する。Active などの初期アルテラブル文字列を COICommon から読み、実行時に比較する。比較は Fusion と同じく辞書順・大文字小文字を区別する。
- **条件 `-3:-4`（QUITAPPLICATION）**: 終了時トリガーとして実装した。Godot の `NOTIFICATION_WM_CLOSE_REQUEST` で `quit` プログラムを実行する。受入用に `request_quit_trigger()` を公開した。
- **式**: `GetCommandItem`（-1:39、引数文字列、Android ランタイムと同じく空文字を返す）、`GetCommandLine`（-1:38）、`Str$`（-1:4）、文字列の `+` 連結を追加した。`2:19`（Active のアルテラブル文字列）と `2:83`（角度）を実行時に評価する。
- **拡張オブジェクトの同定**: 型 32 = Ini（`kcini.mfx`）、33 = The Big Box（`bigbox.mfx`）、34 = Window Control（`kcwctrl.mfx`）、38 = Clickteam Movement Controller。拡張アクションの id は 80 + 拡張内 index であることを KlikCore2 / Chowdren の実装と照合した。
- **Ini（32）**: 32:80 = 現在のグループ、32:81 = 現在の項目、32:85 = 文字列の設定、32:86 = ファイル読み込み、32:24 = 汎用 Destroy。式 32:80 は現在の項目を数値として返す。実行時は大文字小文字を区別しないセクション表を持ち、`user://` に読み書きする（Fusion のアプリ相対パスからの近似）。
- **The Big Box（33）**: 33:101 = 拡張 index 21 の「Kill process」。`-1:22` EXECPROG2 と合わせて、実行要求を `externalRequests` に記録する。書き出した Godot ゲームでは外部プロセスを起動・終了しない。この 2 アクションを含む行には新しい `W_EVENT_ACTION_APPROXIMATE` を出す。
- **Active / Text の共通アクション**: `2:37` フラグ反転、`2:88` 角度設定（2 番目のアンチエイリアス引数は Godot に対応が無いため無視）、`3:2` / `3:3` テキストの X/Y 設定、`3:56` 文字色（PARAM_COLOUR）、`3:88` テキスト設定。テキスト式 `3:40` / `3:41`（幅・高さ）も実行時に評価する。`2:31` は Ini の 32:80 式を値として使える。
- **Window Control の式**: 6（画面色深度、Godot は 32 として近似）、9（ウィンドウタイトル、プロジェクト名）、10（背景色、フレーム背景から計算）を追加した。9 は文字列式として扱う。
- **プレイヤー別スコア/ライフ**: Score / Lives オブジェクトの player フィールドを読み、`-7:0`〜`-7:7` の `objectInfo` をプレイヤー番号として実行時に該当オブジェクトだけを更新する。
- **メニュー画像**: `CMenuImage` の画像ハンドルを画像バンクから復号し、PNG アセットとして出力する。`report/menu.json` に `assetId` を出す。画像の id がメニューコマンド id と一致する場合は `PopupMenu.set_item_icon` でアイコンを設定する（合成フィクスチャで確認）。実サンプルは id が 0xFFFE でどのコマンドにも一致しないため、`menu-images` 警告は残る。
- **トップレベルの Alt ニーモニック**: `ファイル(&F)` などからニーモニック文字を取り出し、`menu.json` に `mnemonic` を出す。`MenuLayer` は Alt+文字でトップレベルメニューを開く `_unhandled_input` と `open_menu_by_mnemonic()` を持つ。Godot 受入ではメソッド呼び出しでポップアップが開くことと、メニューアイコンの有無を比較する（実際のキー入力イベントの注入は自動化していない）。
- **旧 MMF2 の ANSI メニュー名**: コンテナが旧 MMF2 のときは ANSI の NUL 終端文字列として読み、失敗したら反対のエンコーディングを 1 回試す。合成 MMF2（`unicodeStrings: false`）で確認した。メニューを持つ実 MMF2 サンプルは手元に無い。
- **エディタ用チャンク**: 振る舞いブロックの `SPRG` / `NJBO` / `TYAL` はサイズが未文書化のため、宣言長の中で `!DNE` 終端を探し、見つかればイベントを保持したまま `truncated` にしない。終端が無い場合だけ従来どおり `truncated` にする。veterok / Platformer の振る舞いの `truncated` は 0 件になった。
- **受入・デバッグ**: `get_debug_state()` に `strings` / `player` / `position` / `labelText` / `labelColor` / `angle` を追加し、`get_runtime_info()` に `externalRequests` と `title` を追加した。`verify_events.gd` は終了トリガーを呼び、`verify_scene.gd` はメニューのニーモニックと項目アイコンを比較する。新しい合成ケース `synthetic-extension-events` を追加した。

### 実測

| 項目 | 前 | 後 |
|---|---:|---:|
| veterok 振る舞い実行行 | 17 / 41 | **25 / 41** |
| veterok 振る舞い条件 | 44 / 49 | **49 / 49** |
| veterok 振る舞いアクション | 35 / 50 | **50 / 50** |
| Platformer 振る舞い実行行 | 38 / 139 | **44 / 139** |
| Platformer 振る舞い条件 | 170 / 170 | **170 / 170** |
| Platformer 振る舞いアクション | 171 / 180 | **180 / 180** |
| veterok フレームイベント | 252 / 342 行、条件 884 / 884、アクション 691 / 691 | 同じ |
| Platformer フレームイベント | 3 / 7 行、条件 7 / 7、アクション 7 / 7 | 同じ |

- 振る舞いの未対応条件・アクションの警告は両サンプルで 0 件。veterok には外部プロセス操作の `W_EVENT_ACTION_APPROXIMATE` が 5 件（`-1:22` 1 件、`33:101` 4 件）出る。
- メニューは 3 サンプルとも 3 トップレベル・19 項目・9 アクセラレータ・ニーモニック F / O / H。メニュー画像を復号したため画像アセットは veterok 564 → **565**、Platformer 18 → **19**、Template 0 → **1**。`W_UNSUPPORTED_ELEMENT`（`menu-images`）は各サンプル 1 件のまま。
- Godot 受入は veterok 94 シーン・565 テクスチャ・1138 ノード・events=4、Platformer 14 シーン・19 テクスチャ・546 ノード・events=1、Template 2 シーン・1 テクスチャ・17 ノード・events=0 で PASS。

### 実行した検証

```sh
npm run typecheck
npm run test        # 238 tests passed（前回 229 + 今回 9）
npm run build
npm run check:dist
npx playwright test # 14 passed
node tools/test-fixtures.ts                                  # 合成 9 件が PASS
CF25_REAL_MFA=/tmp/mfa-final-gaps/veterok.mfa node tools/test-fixtures.ts
CF25_REAL_MFA="/tmp/mfa-final-gaps/Platformer Engine.mfa" node tools/test-fixtures.ts
CF25_REAL_MFA=/tmp/mfa-final-gaps/Template.mfa node tools/test-fixtures.ts
```

### 残っていること

- `-1:22` EXECPROG2 と `33:101` Kill process は要求を記録するだけで、外部プロセスを実行しない。Godot の Web 書き出しでは不可能であり、デスクトップでも任意のプログラム起動を許可しない方針。
- `CMenuImage` の id 0xFFFE の意味は未確認で、実サンプルではメニューコマンドに結び付かない。id が一致する場合のアイコン設定だけを合成で確認した。
- トップレベルの Alt+キーは `open_menu_by_mnemonic()` の動作までを Godot で確認し、実キー入力イベントの注入は行っていない。
- Ini の保存先は `user://` に置き換えた近似で、Fusion のアプリ相対パスとは異なる。INI の自動保存設定は未読。
- Window Control の画面色深度は 32 固定、背景色はフレーム背景色、タイトルはプロジェクト名を返す。タイトル変更アクションは未実装。
- スコア/ライフのプレイヤー別値はフレーム内の Score / Lives オブジェクトをフィルタするだけで、フレームをまたぐアプリ全体の値としては保持しない。
- `2:88` の角度は Node2D の回転で近似し、Fusion のホットスポット回転やアンチエイリアス設定は再現しない。
- Text の幅/高さ式 `3:40` / `3:41` は定義のボックス幅/高さを返し、実行時の文字列から測った値ではない。
- `SPRG` / `NJBO` / `TYAL` の中身は読まず、`!DNE` までのスキップのみ。
- 既存の近似（repeat > 1 / repeatFrom、フェード形状、Move Safely 2、アクティブ同士の矩形衝突、メニューの disabled/checked 詳細など）は残る。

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
- フレームごとの背景は ColorRect 1 枚で表現している。CDISPLAY 実行時に限りイベントが Camera2D を作って表示中心を動かし、GOLEVEL/RESTARTLEVEL は生成シーンの切替を要求する（P4）。視差スクロールと通常のカメラ追従は未実装。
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
node --expose-gc tools/bench-mfa.ts /path/to/file.mfa --runs=5
```
