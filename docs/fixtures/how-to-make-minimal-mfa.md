# 最小 MFA の作り方（実物サンプルの採取手順）

目的は 2 つある。

1. 実 MFA のビルドを特定し、`E_PROFILE_UNVERIFIED` を解く。
2. 一度に 1 要素だけ変えたペアを作り、どのバイトが何を意味するかを差分で確定する。

**本人の作品はこのリポジトリに入れない。** `fixtures/local/` に置き、コミットしない（`.gitignore` 済み）。公開してよいのは再配布可能な最小素材だけで、それも CI 用に限る。

## 準備

```sh
mkdir -p fixtures/local
```

- 保存に使う Fusion 2.5 のビルドを 1 つに固定する。以後のサンプルはすべて同じビルドで保存する。
- エディターの「バージョン情報」を控える（製品版、2.5+ の有無、言語）。
- 各サンプルについて、エディター上で見えている値（場面数、オブジェクト数、配置数、画像数）を手で記録する。**推測で埋めない。**

## サンプル一覧（この順に作る）

| ID | 作り方 | 期待する差分 |
|---|---|---|
| `empty-01` | 新規作成し、何も置かずに保存 | 基準 |
| `empty-02` | `empty-01` を開き、変更せず別名保存 | 保存ごとに変わる範囲（時刻・GUID など）の特定 |
| `backdrop-01` | `empty-01` に背景を 1 枚追加 | 背景 1 件分の増加 |
| `x-plus-1` | `backdrop-01` のアクティブの X を 1 だけ増やす | 座標 1 か所の差分 |
| `jp-string-01` | 文字列を日本語 1 語に変える | 文字列の格納方法と文字コード |
| `condition-01` | 条件を 1 行追加 | イベント 1 行分の増加 |

各ペアは「片方だけを変える」こと。2 か所変えると差分が混ざり、確定に使えなくなる。

## 記録する内容

サンプルごとに次を `fixtures/manifest.json` の `samples` に追記する。

```json
{
  "id": "sample-0001-empty",
  "file": "fixtures/local/empty-01.mfa",
  "sha256": "…",
  "bytes": 12345,
  "product": 0,
  "mfaBuild": 0,
  "buildVersion": 0,
  "language": "ja",
  "fusionEdition": "Fusion 2.5 Developer",
  "plus2_5": false,
  "editorSteps": "新規作成し、何も置かずに保存",
  "expected": { "frames": 1, "definitions": 0, "instances": 0, "assets": 0 },
  "redistributable": false,
  "confirmedBy": "名前と日付",
  "notes": ""
}
```

## ヘッダーの読み取り

```sh
npm run probe:mfa -- fixtures/local/empty-01.mfa
```

出力の `mfaBuild` / `product` / `buildVersion` / `languageId` / `bankMarker` を、エディターの表示と突き合わせる。一致しなければ `docs/formats/mfa-header.md` の仮説がそのビルドでは成り立っていない。

この値がそろって初めて、`src/profiles/detect.ts` の `VERIFIED_PROFILES` に 1 件追加できる。追加すると実 MFA が「未検証で停止」から先へ進めるようになる。ただし P2（本文の解析）はまだ存在しないため、次に必要なのは `docs/formats/` のセクション調査である。

## やってはいけないこと

- 推測した値を manifest に書く。
- 1 つのサンプルから複数ビルドを推定する。
- 作品ファイルを `fixtures/` の追跡対象に置く。
- 解析できない領域を「たぶんこうだろう」で読み飛ばす（未解析として残す）。