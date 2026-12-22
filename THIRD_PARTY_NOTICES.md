# THIRD_PARTY_NOTICES

このアプリは Cloudflare Pages で配信する静的サイトで、変換はすべてブラウザ内で完結する。ビルドに含まれる第三者コードと、参照しただけの資料を分けて記録する。

## 1. `dist/` に同梱されるコード（アプリ本体）

| パッケージ | 版 | ライセンス | 用途 | 著作権者 |
|---|---|---|---|---|
| [preact](https://github.com/preactjs/preact) | 11.3.0 | MIT | 画面の描画 | Preact Authors |
| [fflate](https://github.com/101arrowz/fflate) | 0.8.4 | MIT | PNG の deflate と ZIP の作成 | Arjun Barrett |

- どれも固定版で `package-lock.json` に記録している。CDN からは取得せず、ビルド時にバンドルする。
- ZIP の圧縮は fflate の純 JavaScript 実装だけを使う。プラットフォームの `CompressionStream` はブラウザごとに出力が変わり、zip.js の同梱 WebAssembly は `data:` URL を fetch するため本番 CSP（`connect-src 'none'`）で止まり、無圧縮に落ちてしまっていた。どちらも再現性を壊すので採用していない。
- MIT と BSD-3-Clause の全文は各パッケージの `LICENSE` に含まれ、`node_modules` と一緒に配布されることはない。再配布時はこの表と各ライセンス全文を添えること。

## 2. 生成した Godot プロジェクト（`game/`）

- 第三者コードを同梱しない。Godot の標準ノード（`Node2D`、`Sprite2D`、`AnimatedSprite2D`、`Marker2D`、`ColorRect`、`CanvasLayer`、`Control`、`Button`、`VBoxContainer`、`Label`、`Tween`）、標準リソース（`SpriteFrames`）、このアプリが生成した PNG と実行用 GDScript だけで構成する。
- Godot Engine 自体は同梱しない。利用者が自分の端末で用意する。
- 生成物の権利は変換元の作品に従う。

## 3. 開発時だけ使うもの（配布物には入らない）

| パッケージ | 版 | ライセンス |
|---|---|---|
| [vite](https://github.com/vitejs/vite) | 8.4.5 | MIT |
| [typescript](https://github.com/microsoft/TypeScript) | 7.1.2 | Apache-2.0 |
| [vitest](https://github.com/vitest-dev/vitest) | 5.1.2 | MIT |
| [@playwright/test](https://github.com/microsoft/playwright) | 1.66.1 | Apache-2.0 |
| [@zip.js/zip.js](https://github.com/gildas-lormeau/zip.js) | 2.28.0 | BSD-3-Clause | テストとツールで生成 ZIP を読むためだけに使う（配布物には入らない） |
| [fast-png](https://github.com/image-js/fast-png) | 8.0.0 | MIT |
| [@types/node](https://github.com/DefinitelyTyped/DefinitelyTyped) | 24.11.0 | MIT |

`fast-png` はテストで PNG をデコードして画素を照合するためだけに使う。アプリ本体の PNG 書き出しは `src/convert/png.ts` の自前実装である。`@zip.js/zip.js` も同じくテスト専用で、配布物には含まれない。

Godot 4.5.2 は CI と開発機の検査にだけ使い、成果物には含めない。CI は配布 ZIP の SHA-256 を固定して取得する。

## 4. 調査資料（コードは取り込んでいない）

| 資料 | ライセンス | 使い方 |
|---|---|---|
| [mfa.ilikefemboys.com](https://mfa.ilikefemboys.com/)（Yunivers） | 文書（著作権は著者） | MFU2 の各構造のフィールド順と意味。事実の記録は `docs/formats/mfu2.md` |
| [CTFAK](https://github.com/CTFAK/CTFAK) | AGPL-3.0 | チャンク形式・オブジェクト/インスタンス/アニメーション・画像圧縮の確認。**コードは参照のみで複製していない**（AGPL のコードを混入させない） |
| [Darkwire Software - Fusion 2 Extension List](https://dark-wire.com/storage/extlist.php) | データベース | Clickteam Movement Controller が Andrew Mather 作の built-in 拡張（`clickteam-movement-controller.mfx`、説明「Controller for the Clickteam movements」）であることの確認。コードは使っていない |
| [Anaconda](https://github.com/fnmwolf/Anaconda) | GPL | チャンク形式の裏取り。**コードは参照のみで複製していない** |
| [spindlymist/knytt_map_exporter](https://github.com/spindlymist/knytt_map_exporter)（`mmfparser/data/mfa.py`） | GPL-3.0 | 初期調査。ヘッダーの前提（`MMF2`）は実ファイルと一致せず、現在は使っていない |
| Halo Zero R36S port（Chowdren 由来の Move Safely 2 解析メモと参照実装、および GPL 版 mmfparser の画像デコーダ） | GPL-3.0 | Move Safely 2 の On Safety / Prepare / Commence / Push out / Add / Release と GetFixed の意味、ステップ計算の確認。あわせて RLE 画像のコマンド配置（0 で終端、128 超はリテラル点、1〜128 は次の点の繰り返し、2 バイト行パディング）の確認。**コードは参照のみで複製していない** |

GPL のコードを混入させないため、参照実装からは「読む順序」と「意味」だけを記録し、実装は独立に書いている。条件が不明なものは取り込まない方針を維持する。

## 5. 更新のしかた

依存を上げるときは、次の 3 点を同じ変更で更新する。

1. `package.json` の固定版と `package-lock.json`
2. この表の版
3. `npm run test:fixtures` の ZIP ハッシュ（zip.js の圧縮実装が変わると出力バイトが変わる）
