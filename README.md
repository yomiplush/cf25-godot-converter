# cf25-godot-converter

Clickteam Fusion 2.5 の `.mfa` を、ブラウザ内だけで Godot 4 のプロジェクトに変換するアプリ。

- 入力も変換も端末の外へ出さない。初回ロード後は保存まで通信しない（本番の CSP は `connect-src 'none'`）。
- サーバー、Python、API キー、ログイン、クラウド AI を使わない。Cloudflare Pages の静的配信のみ。
- 変換できない要素は隠さず、`report/issues.json` と `report/summary.md` に残す。

## いまの状態

**P0（基盤・形式判定）と P1（合成 IR → Godot プロジェクト）まで。実 MFA の本文解析は未実装。**

| 段階 | 状態 |
|---|---|
| P0 形式判定 | 一部合格。実 MFA は形式判定のあと `E_PROFILE_UNVERIFIED` で意図的に停止する（検証済みビルドがまだ 0 件のため） |
| P1 合成 IR → ZIP | 合格。Godot 4.5.2 で読み込み、位置・原点・描画順・画素まで一致を確認 |
| P2 以降 | 未着手 |

詳しい実行結果と未検証事項は [docs/status.md](docs/status.md) にある。数字はすべてそこで記録している。

## 動かす

```sh
nvm use            # .nvmrc: Node 24.23.0
npm ci
npm run dev        # http://localhost:5173
```

画面には 2 つの入口がある。

- **開発デモを実行**: `fixtures/demo-project.json`（合成データ）から Godot プロジェクトを作る。実 MFA の変換結果ではない。
- **ファイルを選ぶ**: `.mfa` を渡すと形式判定だけを行い、読めたヘッダー値と停止理由を表示する。

## コマンド

| コマンド | 内容 |
|---|---|
| `npm run typecheck` | アプリとツールの 2 プロジェクトを型検査 |
| `npm run test` | 単体・回帰テスト（vitest） |
| `npm run build` | 型検査 + 本番ビルド（`dist/`） |
| `npm run test:e2e` | 本番ビルドを配信して Playwright で操作（通信 0 件も検査） |
| `npm run test:fixtures` | ZIP を展開し、Godot で読み込み・起動して期待値と比較 |
| `npm run demo:build` | デモの出力を `build/demo/` に書き出す |
| `npm run probe:mfa -- <file>` | MFA のヘッダー値と SHA-256 を表示（サンプル採取用） |
| `npm run check:dist` | Pages の 25 MiB 上限を検査 |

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

## データの境界

- 入力ファイルとログを遠隔へ送る経路を作らない。解析タグ、エラー送信、プリフェッチ、Service Worker は使わない。
- 出力パスは内部 ID から生成し、元のファイル名や絶対パスを成果物に含めない。
- 入力由来の HTML、JS、GDScript を実行しない。生成するスクリプトは固定テンプレートのみ（現時点では実行時スクリプト自体が無い）。

## ライセンスと同梱物

- このリポジトリのコードは MIT（`LICENSE`）。
- 同梱する第三者コードと、参照しただけの資料は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) に分けて記録している。
- 生成した Godot プロジェクトの権利は、変換元の作品の権利に従う。本人の作品ファイルはリポジトリに入れない。

## 次にやること

1. `docs/fixtures/how-to-make-minimal-mfa.md` の手順で最小 MFA を採取し、`fixtures/manifest.json` に記録する。
2. 採取できたビルドだけ `src/profiles/detect.ts` の `VERIFIED_PROFILES` に追加する。
3. ヘッダー以降のセクション境界を確定し、P2（実 MFA → IR）に進む。