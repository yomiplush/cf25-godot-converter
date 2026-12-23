# cf25-godot-converter

Clickteam Fusion 2.5 の `.mfa` を、ブラウザ内だけで Godot 4 のプロジェクトに変換するアプリ。

- 入力も変換も端末の外へ出さない。初回ロード後は保存まで通信しない（本番の CSP は `connect-src 'none'`）。
- サーバー、Python、API キー、ログイン、クラウド AI を使わない。Cloudflare Pages の静的配信のみ。
- 変換できない要素は隠さず、`report/issues.json` と `report/summary.md` に残す。

## いまの状態

**P0（基盤・形式判定）・P1（合成 IR → Godot）・P2（実 MFA → IR）・P3（アニメーション）・P4（イベント実行、一部）と、音声・フォント、画像形式・オブジェクト型、フレーム遷移・入力の追加マイルストーンまで。P5 以降は未着手。**

| 段階 | 状態 |
|---|---|
| P0 形式判定 | 合格。`MFU2` を実ファイル 2 件で確認 |
| P1 合成 IR → ZIP | 合格。Godot 4.5.2 で読み込み、位置・原点・描画順・画素まで一致を確認 |
| P2 実 MFA → IR | 部分合格。フレーム・レイヤー・オブジェクト・配置・画像を変換し、Godot で 546 ノードの一致を確認 |
| P3 アニメーション | 部分合格。Active の全アニメーション・方向・フレームを IR に載せ、`AnimatedSprite2D` + `SpriteFrames` に変換する。repeat>1・repeatFrom・速度補間・向き補間は近似、アニメーション条件は未対応 |
| P4 イベント実行 | 部分合格。対応した条件・アクションのサブセットを `game/custom/events/events.json` と同梱 GDScript で実行する。`veterok.mfa` では実行可能 252/342 行、条件 884/884・アクション 691/691 に意味を実装（イベントの木・OR・高速ループ・CREATE・アニメーション・フレーム切替・qualifier/グループ・背景衝突・Move Safely 2・スコア/ライフのシステムアクション・Q&A の回答トリガー・カーソル・Window Control のサイズ変更・Clickteam Movement Controller の距離式を含む）。残る 90 行はコメントとグループ行だけで、未対応の行は無い。未対応要素は `report/issues.json` に出す |
| グローバルイベント・メニュー・振る舞い・性能 | 部分合格。プロジェクト全体の `CGlobalEvents`（`KLBE`/`DAEH`/`STVE`/`SJBO`）を読み、`SJBO` のショートカットを全フレームの同名・同型オブジェクトへ解決して、各フレームのイベントの後に実行する。veterok は 1 行・2 アクションとも実行可能で、`veterok.mfa` のグローバル値/文字列とプレイヤー入力の状態はフレームをまたいで保持する。フレーム側の「グローバルイベントを実行しない」フラグ（NoGlobalEvents）を適用。メニューバー（CMenuBar/CMenuItem/CAccel）は Godot の MenuBar として全フレームに出力し、MENUSELECTED / MENUCHECKED / MENUENABLED / MENUVISIBLE と MENU* アクションを実行する（3 サンプルとも 3 トップレベル・19 項目・9 アクセラレータ）。`CMenuImage` の画像は PNG にし、id がメニューコマンドと一致する場合だけ項目アイコンを設定する（実サンプルは id 0xFFFE のため `menu-images` 警告が残る）。トップレベルの Alt ニーモニックも実行する。オブジェクトに埋め込まれた振る舞いの `KLBE` イベントは所有者インスタンスごとに実行し、veterok は 16 件すべて（41 行中 25 行）、Platformer は 9 件中 8 件（139 行中 44 行）を実行する。振る舞いの条件・アクションは両サンプルとも全件に意味がある。Ini / The Big Box / Window Control の式、Active・Text の共通アクション、Compare alterable string、QUITAPPLICATION、プレイヤー別スコア/ライフを追加した。外部プログラム操作は要求を記録し `W_EVENT_ACTION_APPROXIMATE` を出す。振る舞いの生データは `game/custom/events/behaviours/` に保存する。`SPRG` / `NJBO` / `TYAL` は `!DNE` までスキップする。フレーム上限は 1,000,000 角・10^12 画素、プレビューは 32 MP 超で `I_PREVIEW_SKIPPED` を出して省略。PNG の圧縮レベル 6、画像の重複デコード共有、イベント解析のキャッシュで変換を短縮した |
| 音声・フォント | 部分合格。`veterok.mfa` の効果音 19 件（すべて RIFF/WAVE PCM）を `.wav` として書き出し、`PLAYSAMPLE` 34 件を実行可能にした。音楽は 0 件。フォントは LOGFONTW 参照を読み、Godot では `SystemFont` で近似する（`Platformer Engine.mfa` の `Free Pixel` 1 件）。未対応形式は `game/custom/audio/` に原物保存して報告する |
| 画像形式・オブジェクト型 | 部分合格。画像は全形式 0〜9（RLE/RLEW/RLET、パレット、JPEG パススルー、16-bit RLE、32-bit アルファ、別アルファ面、色キー）を扱う。RLEW/RLET は RLE と同じと仮定し、JPEG は透過を適用せずプレビューにも描かない。Q&A は質問 Label + 回答 Button の Control（回答クリックを QEXACT/QFALSE/QEQUAL に接続）、スコア/ライフは初期値の Label（`SETSCORE` などのシステムアクションで更新）、フォーマット済みテキストは RTF のプレーンテキスト + 最初のフォント、サブアプリは `[Sub-Application]` Label、固形/グラデーションのクイック背景は `ColorRect` にする。**RLE/パレット/JPEG と型 0/4/5/8/9 は手元の実サンプルに 0 件**で、合成フィクスチャのみで検証。型 10〜31 は公開資料に無く停止する |
| フレーム遷移・入力 | 部分合格。フレームの CTransition を読み、Godot では全画面 `ColorRect` のフェードで近似する（形状は再現せず `W_APPROXIMATE`）。フレーム名をウィンドウタイトルにするフラグ、プレイヤー操作のキー割り当てを読む。`GOLEVEL` は移動先フレームのフェードインを使う |
| P5 以降 | 未着手 |

詳しい実行結果と未検証事項は [docs/status.md](docs/status.md) にある。数字はすべてそこで記録している。

## 動かす

```sh
nvm use            # .nvmrc: Node 24.23.0
npm ci
npm run dev        # http://localhost:5173
```

画面には 2 つの入口がある。

- **開発デモを実行**: `fixtures/demo-project.json`（合成データ）から Godot プロジェクトを作る。実 MFA の変換結果ではない。
- **ファイルを選ぶ**: `.mfa`（MFU2）を渡すと、フレーム・レイヤー・オブジェクト・配置・画像を読み、Godot プロジェクトを出力する。対応したイベントも実行スクリプトとして同梱し、未対応の条件・アクションは警告付きの部分変換として表示する。

## コマンド

| コマンド | 内容 |
|---|---|
| `npm run typecheck` | アプリとツールの 2 プロジェクトを型検査 |
| `npm run test` | 単体・回帰テスト（vitest） |
| `npm run build` | 型検査 + 本番ビルド（`dist/`） |
| `npm run test:e2e` | 本番ビルドを配信して Playwright で操作（通信 0 件・自己修復も検査） |
| `npm run test:fixtures` | ZIP を展開し、Godot で読み込み・起動して期待値と比較（`-- --real=<file.mfa>` で実ファイルも） |
| `npm run demo:build` | デモの出力を `build/demo/` に書き出す |
| `npm run probe:mfa -- <file>` | MFA のヘッダー値と SHA-256 を表示（サンプル採取用） |
| `npm run bench:mfa -- <file> --runs=5` | Node 上で読み取りと変換の時間・メモリ・ZIP サイズを計測 |
| `npm run check:dist` | 成果物の健全性（`/src/` 参照・CSP・25 MiB 上限）を検査 |
| `npm run check:live -- <url>` | 配信中の URL がビルド済み成果物を返しているか検査 |

`test:fixtures` は Godot 4.5.x を必要とする。`GODOT=/path/to/Godot_v4.5.2-stable_linux.x86_64` で場所を指定できる。変換時に Godot を呼ぶことはない。

## 構成

```text
src/core/      範囲読み取り、上限、診断コード
src/profiles/  MFA の形式判定（検証済みビルドだけ通す）
src/ir/        中間データの型と検査
src/convert/   PNG、プレビュー合成、変換パイプライン
src/godot/     TSCN と project.godot の生成
src/output/    ZIP、出力パスの安全性
src/report/    変換明細、日英の文面
src/ui/ src/worker/  画面と Worker
tools/         デモ生成、Godot 検査、配信サイズ検査
docs/          形式の記録、サンプル採取手順、作業状況
fixtures/      合成デモと manifest（実作品は置かない）
```

## 配信

Cloudflare Pages の Git 連携で配信する。プロジェクト側の設定は次のとおりでなければならない（空だとリポジトリ直下が配信され、画面が真っ白／真っ黒になる）。

| 設定 | 値 |
|---|---|
| ビルドコマンド | `npm run build` |
| 出力ディレクトリ | `dist` |
| ルートディレクトリ | （空） |
| 本番ブランチ | `main` |

デプロイ後は `npm run check:live -- https://cf25-godot-converter.pages.dev/` で、ビルド済み JS・CSP・起動監視スクリプトが実際に配信されていることを確認する。

## 壊れたときの振る舞い

黒画面や操作不能で終わらせないための仕組みを入れてある。

- **起動監視** `public/boot-guard.js`: アプリのバンドルが読めない、起動時に例外が出る、6 秒以内に描画されない、のいずれかで診断パネルを出す（依存なし・ビルド対象外なので、アプリが壊れても動く）。
- **Worker が使えないとき**: 6 秒で判定し、同じ変換パイプラインをメインスレッドで実行する。結果は同じで、画面にその旨を表示する。
- **描画の例外**: `ErrorBoundary` が診断パネルを出す。
- **変換の失敗**: 直前の入力を保持し、`再試行` でやり直せる。

## データの境界

- 入力ファイルとログを遠隔へ送る経路を作らない。解析タグ、エラー送信、プリフェッチ、Service Worker は使わない。
- 出力パスは内部 ID から生成し、元のファイル名や絶対パスを成果物に含めない。
- 入力由来の HTML、JS、GDScript を実行しない。生成するスクリプトは固定テンプレートのみ（イベント実行用の `event_runtime.gd` は生成した JSON を読む）。

## ライセンスと同梱物

- このリポジトリのコードは MIT（`LICENSE`）。
- 同梱する第三者コードと、参照しただけの資料は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) に分けて記録している。
- 生成した Godot プロジェクトの権利は、変換元の作品の権利に従う。本人の作品ファイルはリポジトリに入れない。

## 次にやること

1. P3 の近似（repeat>1 / repeatFrom / 速度補間 / 向き補間）を実サンプルで詰め、アニメーション条件（ANIMPLAYING / CMPFRAME）と復元系アクションに対応する。
2. 実サンプルが 0 件の経路（RLE/RLEW/RLET、パレット、JPEG、Q&A、スコア/ライフ、フォーマット済みテキスト、サブアプリ、塗りだけのクイック背景、カーソル、Q&A のイベント、フレーム遷移）を集めて確認する。RTF の書式、Q&A の質問中の一時停止、プレイヤー別スコア/ライフ、クイック背景のグラデーション・枠・楕円もここで詰める。
3. 背景衝突の一般化（クイック背景・画像のない障害物・透明色・回転/拡大）、qualifier 選択の厳密化、移動エンジン・2.5+ のビルド差・拡張アダプター（P5）、音楽・音声の未確認形式。
4. 容量試験・異常系・ブラウザ差（P6）。
