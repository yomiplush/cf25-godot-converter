# 作業状況

最終更新: 2026-12-22 / 対象段階: P0・P1・P2

設計書 `設計書.md` の「最初の実装セッション」に従い、P0（基盤と形式判定）と P1（合成 IR → Godot プロジェクト）を実装した。実 MFA の本文解析は P2 節に記録している。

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

`MFU2` の実ファイルを読み、フレーム・レイヤー・オブジェクト定義・配置・画像を変換できるようにした。イベントは読むが実行はしない。

- 根拠: 公開仕様（mfa.ilikefemboys.com）、CTFAK（AGPL・参照のみ）、Anaconda（GPL・参照のみ）。**コードは複製していない**。詳細は `docs/formats/mfu2.md`。
- 変換できるもの: 場面名・サイズ・背景色、レイヤー（可視・スクロール係数）、アクティブ/背景/クイック背景/文字列/カウンター/ライフ/拡張の定義、配置（座標・レイヤー）、画像（zlib + RGB/RGBA/16bit、アルファ面、色キー）。
- 画像のないオブジェクト: 最初のアニメーション/方向だけで画像ハンドルを集めていたため、`veterok.mfa` の Active 9 件が「画像なし」として落ちていた。実際はアニメーション 0 の方向 0 が空で、後ろのアニメーションに画像がある。**最初にフレームを持つ方向**を使うようリーダーを修正し、9 件すべてをスプライトとして出力した。拡張 12 件（型 32〜38）はどのアニメーションにも画像がなく、本当に見た目を持たないため、空の `Node2D` プレースホルダーとして定義と配置だけを残した。プレースホルダーは `W_PLACEHOLDER_OBJECTS` で 1 回だけ集計する。
- 追加した読み取り: editor build 284 の `veterok.mfa` で、CExtension の Unicode フラグが **4 バイト**（1 バイトではない）こと、frame の password 直後が build 291 以下では空の Unicode CString `0x80000000`、build 292 以上では 12 バイトの `Ibs\0` ペイロードであることを確認した。COIExtension の `hasAnimations` + CAnimations、スコア（型 5）・フォーマット済みテキスト（型 8）・サブアプリ（型 9）のローダも追加し、旧 `MMF2` ヘッダー（LCID は `mfaBuild >= 5` のみ、CExtension にフラグなし）も読む。
- 文字列・カウンター・ライフは **Label** として出力する（Fusion の独自描画のため近似。位置と大きさは合わせるが、フォントは Godot 既定）。
- イベント: `Evts` ブロックを読み、CEvent の件数と条件/アクションの ID・フラグ・**組み込み条件/アクション名**を `report/events.json` に出す（Platformer Engine は 7 イベント / 7 条件 / 7 アクション。中身は REMARK が 5 件、ALWAYS→CDISPLAY が 1 件、アクティブのオブジェクト固有条件 2:−17 → アクション 2:2 が 2 件。オブジェクト固有の ID は公開仕様に表がなく、実行系には対応表の追加が必要。`.001` も同じ 7 件だった）。パラメータは `code` ごとの包みから CExpression を復号し、LONG リテラル値を取り出す。
未復号は文字列・倍精度・`REMARK`(code 37)・`CDISPLAY`(code 16)。**イベントの実行は未実装**。生バイトは `game/custom/events/*.bin` に保存し、`report` に明記する。イベントの警告は専用の `W_EVENTS_NOT_EXECUTED` に分け、`W_UNSUPPORTED_ELEMENT` は実際に変換できなかった要素（スコア・フォーマット済みテキスト・サブアプリなど）にだけ使う。
- 変換しないもの: イベントの実行、RLE/パレット/JPEG 画像。停止位置と未解釈バイト数を必ず報告する。

実行した検証:

```sh
node tools/test-fixtures.ts --real="/path/to/Platformer Engine.mfa"
# demo-ir:        PASS scenes=3  textures=1  nodes=22
# synthetic-mfu2: PASS scenes=2  textures=0  nodes=9
# real-mfa:       PASS scenes=14 textures=11 nodes=534  zipBytes=214270

node tools/test-fixtures.ts --real="/path/to/Template.mfa"
# real-mfa:       PASS scenes=2  textures=0  nodes=7    zipBytes=5149

node tools/test-fixtures.ts --real="/path/to/veterok.mfa"
# demo-ir:        PASS scenes=3  textures=1  nodes=22
# synthetic-mfu2: PASS scenes=2  textures=0  nodes=9
# real-mfa:       PASS scenes=94 textures=64 nodes=1107 zipBytes=167769
```

`npm run test` は 131 件成功（追加前は 124 件）。

| 実ファイル（非同梱） | 確認結果 |
|---|---|
| `Template.mfa`（v6.0 / build 292） | 1 フレーム・15 画像・`complete` まで読み切り。オブジェクトはなく、Godot で 2 シーン・7 ノードが一致 |
| `Platformer Engine.mfa`（v7.0 / build 292） | 1 フレーム 1280x360・2 レイヤー・12 オブジェクト・82 配置・33 画像を **すべて変換**（文字列は Label）。イベントは `game/custom/events/f_0001.bin` に保存（2.1KB）。Godot で 14 シーン・11 テクスチャ・534 ノードが期待値と一致（ZIP 214,270 バイト） |
| `veterok.mfa`（v6.0 / build 284、第三者提供・非同梱） | 4 フレーム・5 レイヤー・89 オブジェクト・291 配置・593 画像・6 拡張を `complete` まで読み切り。**89 定義すべてを変換し、291 配置すべてを出力**。素材は実画像 64 件（アクティブ 9 件分の画像を追加）、非表示プレースホルダー 12 件（配置 12 件、拡張オブジェクトのみ）。Godot 受入で 94 シーン・64 テクスチャ・1107 ノードが期待値と一致（ZIP 167,769 バイト） |

未検証・制約:

- イベントの実行、インスタンス単位の原点・サイズ変更、フォント（現在は Godot 既定で近似）。
- 空の `Node2D` プレースホルダーは配置と描画順だけを保持し、見た目も拡張の内部処理も持たない（元から画像がないオブジェクト）。画像はあるが未対応の見た目（スコア・フォーマット済みテキスト・サブアプリ）は従来どおり警告付きで落とす。
- 2.5+ のビルド差は一部のみ確認。build 281〜296 のうち 282 / 285 / 287 / 289 / 290 は実サンプルなし。Version 6 と 7 を分けるレイアウトは未発見。旧 `MMF2` の `mfaBuild >= 5` は未確認。
- Q&A（型 4）は未対応。スコア（5）・フォーマット済みテキスト（8）・サブアプリ（9）は読むが Godot のシーンには出さない。
- 読めるフレーム寸法は Int32 の範囲に広げたが、変換 IR の検査は frameSize 8192 までのまま。
- 大きい作品（数百フレーム）の性能は未測定。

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

- 実 MFA からの入力（P2）。開発デモは画面にも「開発デモ」と表示する。
- アニメーション（P3）、音声、テキスト・カウンター等の UI オブジェクト、原点以外の個体差、フォント。
- レイヤーのスクロール係数が (1,1) 以外のときは `W_APPROXIMATE` を出して Node2D のまま出す（CanvasLayer 化は未実装）。
- フレームごとの背景は ColorRect 1 枚で表現している。Camera2D、視差、フレーム切替、イベントは未実装。
- 実行ロジックの一致は一切判定していない。プレビューは静止画である。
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
| `templates/godot` に固定 GDScript | 未作成 | P1 に実行時スクリプトが無いため。イベント層（P4）で追加 |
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
