# MFA 先頭ヘッダー（未確認の仮説）

状態: **仮説。実物での確認はまだない。** この文書は「何を読んでいるか」を残すためのもので、確定仕様ではない。

## 根拠

[spindlymist/knytt_map_exporter](https://github.com/spindlymist/knytt_map_exporter) に含まれる `mmfparser/data/mfa.py` を読解資料として参照した。同リポジトリは GPL-3.0 で、コードは一切取り込んでいない。取り込んだのはフィールドの並びと意味という事実だけである（`THIRD_PARTY_NOTICES.md` 参照）。

## 読み取っている範囲

`src/profiles/detect.ts` は先頭 64 KiB 以内で次を読む。

| 位置 | 型 | 内容 | 確度 |
|---|---|---|---|
| 0 | ASCII 4 | `MMF2` | 参照実装の定数。実物では未確認 |
| 4 | u32 LE | `mfaBuild` | 同上 |
| 8 | u32 LE | `product` | 同上 |
| 12 | u32 LE | `buildVersion` | 同上 |
| 16 | u32 LE | `languageId`（`mfaBuild >= 5` のときだけ存在） | 同上 |
| 20 以降 | 長さ付き文字列 | `name`。`description`、`path`、`stamp` が続く | 同上 |

そのあとに銀行タグ（`ATNF` または `FNTA`）が現れる、というのが参照実装の読み方である。順序が逆の 4 バイト定数を使っているため、この実装では両方の並びを探し、見つかった方を記録する。

## 判定方針

- `MMF2` で始まらなければ `E_PROFILE_UNKNOWN`。
- ヘッダーを読み切れなければ `E_HEADER_TRUNCATED`（推測で読み進めない）。
- 読めたビルドが `VERIFIED_PROFILES` に無ければ `E_PROFILE_UNVERIFIED`。読めた値はそのまま利用者に見せる。
- `VERIFIED_PROFILES` は現在 **空** である。実物 1 件で確認するまで、実 MFA は必ず止まる。

`E_PROFILE_UNVERIFIED` は「壊れている」ではなく「まだ検証していない」の意味である。ここを緩めて通すと、間違った解釈のまま Godot プロジェクトを作ってしまう。

## 確認する手順

1. `docs/fixtures/how-to-make-minimal-mfa.md` の手順で最小サンプルを作る。
2. `npm run probe:mfa -- fixtures/local/<file>.mfa` を実行し、`mfaBuild` / `product` / `buildVersion` / `languageId` / `bankMarker` を記録する。エディターの「バージョン情報」と一致するか人間が確認する。
3. `fixtures/manifest.json` の `samples` に SHA-256、件数、作成手順を記録する。
4. 一致を確認できた組み合わせだけ `src/profiles/detect.ts` の `VERIFIED_PROFILES` に追加する。

## 未確認のまま残っていること

- `product` の値と製品版の対応。
- `languageId` の意味と、2.5 と 2.5+ の区別がどこに現れるか。
- 文字列の文字コード（UTF-8 とみなしているが、確証はない）。
- 長さ付き文字列の長さがバイト数か文字数か。
- 銀行タグの正式な並び。
- ヘッダー以降のセクション境界（`docs/formats/` に追記する）。