# MFU2 のイベント

実ファイル 3 件（`Platformer Engine.mfa` / `Template.mfa` / `veterok.mfa`）で確認した範囲と、
P4 で実装した実行系の範囲。**対応した条件・アクションは一部**で、残りは警告に出す。

## ブロックの並び

フレームの配置一覧の後、フレーム末尾までがイベント領域。先頭 4 バイトの版情報のあとに
4 バイトの ASCII タグが続く。タグごとにペイロードの読み方が違うので、`Evts` 以外は
「タグ + UInt32 サイズ」と決めつけない。

| タグ | 内容 | 読み方 |
|---|---|---|
| `Evts` | イベント本体（CEvent の配列） | タグ + UInt32 の**バイト数**。その範囲を CEvent で歩く |
| `Rems` | エディタ用のリマーク | タグ + UInt32 の**件数**。各件は UInt32 ハンドル + MFA 文字列 |
| `EvOb` | イベント用オブジェクト表 | タグ + UInt32 の**件数**。`EventObject` を読む（下記） |
| `EvEd` | イベント編集画面のオブジェクト一覧 | タグ直後に Int16 件数（-1 なら UInt16 件数が続く）、型・ハンドル・フラグの UInt16 配列、フォルダ |
| `EvTs` | エディタのカーソル位置 | 固定長（タグ + 22 バイト） |
| `EvLs` | エディタの行情報 | 固定長（タグ + 18 バイト） |
| `EvCs` | 条件列の幅など | 固定長（タグ + 20 バイト） |
| `E2Ts` | エディタ専用 | 固定長（タグ + 12 バイト） |
| `!DNE` | 終端 | ここで止める |

`Evts` の UInt32 は自分自身を含まないバイト数。`EvOb` と `Rems` の UInt32 は件数、
`EvEd` にはサイズが無い。以前は全部を「サイズ」として飛ばしていたため、`Rems` や
`EvOb` の後でタグが合わず `eventsRead=false` になっていた。`veterok.mfa` の 4 フレームは
`!DNE` まで到達するようになり、`eventsRead=true` になった。`!DNE` の後ろには 127 バイト
前後のエディタ用データが残るが、イベント本体ではないので読まない。

実測（`veterok.mfa`）: `Evts` は 4 フレームで 4 / 12 / 8 / 318 件、`EvOb` は 5 / 6 / 4 / 62 件。

## CEvent

| サイズ | 型 | フィールド |
|---|---|---|
| 2 | Int16 | サイズ（**負値**。絶対値を使う） |
| 1 | UInt8 | 条件数 |
| 1 | UInt8 | アクション数 |
| 2 | UInt16 | フラグ（ONCE=0x0001、NOTALWAYS=0x0002、REPEAT=0x0004、NOMORE=0x0008、SHUFFLE=0x0010、HAS CHILDREN=0x0040、BREAK=0x0080、ORINGROUP=0x0400、STOPINGROUP=0x0800、ORLOGICAL=0x1000、GROUPED=0x2000、INACTIVE=0x4000、HAS PARENT=0x8000） |
| 2 | UInt16 | エディタ用の値（実ファイルでは 0x0010 / 0x0020 など） |
| 2 | UInt16 | **ネスト段**（0 = トップレベル。親の子は +1） |
| 2 | UInt16 | イベント識別子（連番） |
| 2 | UInt16 | 直前のイベント識別子など（Undo 用） |

条件は 16 バイトのヘッダ（サイズ、オブジェクト種別 Int16、条件 ID Int16、**ObjectInfo** UInt16、
ObjectInfoList Int16、フラグ UInt8/UInt8、パラメータ数 UInt8、定義種別 UInt8、識別子 UInt16）、
アクションは 14 バイトのヘッダ（識別子は無い）を持つ。条件のフラグ上位バイトは否定（NOT）。

`Evts` はこのレコードがファイル順に並ぶだけの平坦な列で、木構造は **ネスト段** から再構成する。
あるイベントの直後に、それより深い段のイベントが続くなら、それらはそのイベントの子（サブイベント）である。
GROUP 行（-1:-10）の子は次の段に並び、対応する ENDGROUP（-1:-11）は同じ段に現れる。
この版ではグループを `{ kind: "group" }`、親イベントを `children` 付きのノードとして
`game/custom/events/events.json` に出す。グループ化された行のフラグ 0x2000 と、
条件 0x80 が付く行（トリガー条件を含む行）はフラグとして保持する。REMARK を親に持つ子は実行しない。

## オブジェクト参照（`EvOb`）

条件・アクションの `ObjectInfo` は、フレームのオブジェクトハンドルでもファイル上の順番でもなく、
**`EvOb` の `EventObject.Handle`** への参照。`EvOb` の各レコードは次の形。

| フィールド | 型 |
|---|---|
| Handle | UInt32（イベントが参照する番号） |
| ObjectType | UInt16（1 = フレーム内オブジェクト、2 = ショートカット、3 = システム/グループ） |
| ItemType | UInt16（実オブジェクトの型。Active は 2、Counter は 7 など） |
| Name / TypeName | MFA 文字列（長さ UInt32、上位ビットで Unicode） |
| Flags | UInt16 |
| FrameItem のとき | ItemHandle（フレーム内の実ハンドル）UInt32、InstanceHandle UInt32 |
| Shortcut のとき | 4 バイトのコード（`OIC2` ならアイコンの文字列が続く） |
| System/Group のとき | SystemQualifier UInt16 |

`ObjectType == 1` の `ItemHandle` をフレームのオブジェクト定義に対応させることで、条件・アクションの
対象を解決する。`ObjectType == 3`（「Group.霧」などのグループ参照）は複数オブジェクトを指すため、
この版では解決せず「対象未解決」として報告する。`EvEd` の一覧はイベント編集画面用で、
この対応には使わない。

`veterok.mfa` では、イベントハンドルとフレームハンドルが一致しないフレームがある
（例: 雛形の `ObjectInfo=13` は Counter `Cnt_KickR` = フレームハンドル 14）。
ハンドルを直接引くと別のオブジェクトを実行してしまうため、`EvOb` を必ず経由する。

## パラメータ

条件・アクションの後ろにはパラメータが `UInt16 size, UInt16 code` の包みで並ぶ。
式を持つ code では、包みの中身が `Int16 comparison` + CExpression の列で、
`objectType == 0` かつ `id == 0` で終端する。

式トークン（CExpression）は `Int16 objectType, Int16 id, UInt16 dataSize` で始まる。
`objectType == -1` は組み込み式で、`id` が式の種類。`objectType > 0` または `-7` では
`objectInfo` / `objectInfoList` が続く。

復号した式:

| objectType:id | 意味 | 取り出した値 |
|---|---|---|
| -1:0 | LONG | Int32 の `value` |
| -1:3 | 文字列 | NUL 終端の文字列（Unicode ビルドは UTF-16LE） |
| -1:23 | DOUBLE | Float64 の `value` |
| -1:24 / -1:50 | 名前付きグローバル値/文字列 | 16 ビットの `index`（値そのものは未実装） |
| 0:2,4,6,8,10,12,14,16,18 | 演算子（+ - * / % ** & | ^） | トークンのみ |
| -1:-1 / -1:-2 | 開き/閉じ括弧 | トークンのみ |
| -1:28 / -1:29 | INT / ABS | トークンのみ |
| 2:13 / 2:16 / 2:19 など | オブジェクト式 | `objectInfo` と、必要なら 16 ビットの `index` |

式は `src/events/expressions.ts` で後置命令列へコンパイルする。定数だけの式は変換時に評価して
`value` に残すが、オブジェクト式・グローバル値・`LoopIndex` などを含む式は
`{ program: [...] }` として実行データに残し、同梱 GDScript が条件・アクションごとに評価する。
命令は数値・文字列リテラル、二項演算子 `{ op: "binary", id }`、関数呼び出し
`{ op: "call", id, argc }`、オブジェクト式 `{ op: "object", objectType, id, target, index? }`、
グローバル値 `{ op: "global", index }` / `{ op: "globalString", index }` を持つ。
解釈できない式トークン（未対応の拡張式など）は、その条件・アクションの `reason: "parameters"` になる。

- オブジェクト式の対象は `EvOb` を経由して IR の定義 ID へ解決する。
- 対応したオブジェクト式は Active の座標・左右上下端・向き・アルテラブル値・フラグ・固定値・
  アニメーション数・アクションポイント・幅/高さ、Counter の値/最小/最大、`LoopIndex`、`RND`、
  `RRND`、`INT`/`ABS`/`CEIL`/`FLOOR`/`ROUND`/`NOT`/`SIGN`/`MIN`/`MAX`/`ATAN2`。
- 名前付きグローバルは `-1:24`（値）/`-1:50`（文字列）の 16 ビット index、番号付きは
  `-1:2`/`-1:49` の引数式で参照する。アプリ全体の値は `events.json` の `globals` に入れる。
- 拡張 37 の固有式（例: 37:82 Move Safely 2 の GetFixed）はまだ解釈しない。

パラメータ code の復号:

| code | 内容 | 取り出したフィールド |
|---|---|---|
| 1 | オブジェクト参照 | `object: { objectInfo, objectInfoList, objectType }` |
| 2 | 時間 | `time: { delay, loops, comparison? }` |
| 3,4,10,11,12,17,26,31,43,50,57,58,60,61 | 16 ビット値 | `short` |
| 5,25,29,34,48,56,67,70 | 32 ビット値 | `int` |
| 9,21 | 生成（位置 + オブジェクト参照） | `position` と `create: { position, objectInstances, objectInfo }` |
| 13 | 周期 | `every: { delay, counter }` |
| 14,44 | キー | `key` |
| 16 | 位置 | `position: { objectInfoParent, flags, x, y, slope, angle, direction, typeParent, objectInfoList, layer }` |
| 38 | グループ | `group: { flags, id }` |
| 39 | グループ参照 | `groupPointer` |
| 40,41,63 | 文字列 | `string` |
| 6,7,35,36 | サンプル/音楽 | `sample: { handle, flags, name? }`。Int16 handle、UInt16 flags、長さ付き名前（MFA では UTF-16LE） |
| 37 | リマーク（リッチテキスト） | 未復号 |

オブジェクト参照の `objectInfo`、位置の `objectInfoParent`、CREATE の `objectInfo`、
オブジェクト式の `objectInfo` は `EvOb` を経由して IR の定義 ID（`targetDefinitionId` /
`parentDefinitionId` / `create.targetDefinitionId`）へ解決する。`EventPosition.objectInfoParent`
が 0xFFFF のときは親なし（絶対座標）である。Counter の最小/最大は COICounter から読み、
式 7:80/7:81/7:82 で参照できる。グローバル値・文字列はプロジェクトの `CListVariables` から
初期値と名前を読み、IR の `globals` に載せる。

Active のアニメーション・方向アクションでは、code 10（PARAM_ANIMATION）の `short` が
0 始まりのアニメーション index、code 29（PARAM_NEWDIRECTION）の `int` が 32 方向の
ビットマスク、code 22（PARAM_EXPRESSION）の定数式が方向・アニメーション index・フレームの値になる。
code 26（PARAM_FRAME）の `short` は SETFRAME のフォールバックとしても読む。
ビットマスクは 1 bit ならその方向、0 または -1 なら 32 方向、複数 bit なら該当方向からの
乱択になる（Fusion の `get_Direction` と同じ）。

## 実行する条件・アクション（veterok で発生したもの）

オブジェクト指向の条件は、そのオブジェクトのインスタンスを選択して絞り込む。
条件の NOT は選択結果を反転する。`EvOb` でフレームオブジェクトに解決できない参照は実行しない。
Active（型 2）のアクション id は CTFAK の XNA ランタイム
（`RuntimeData/xnaruntime/.../Actions/CAct.cs`）で確認した。公開仕様の名前表に無い
オブジェクト固有 id も、`report/events.json` では確認できたものだけ名前を付ける。

対応した条件:

| id | 意味 | 備考 |
|---|---|---|
| -1:-1 / -1:-2 / -1:-9 | ALWAYS / NEVER / REMARK | REMARK はコメントとして扱う |
| -1:-10 / -1:-11 | GROUP / ENDGROUP | 行ではなくグループとして構造化。初期状態はグループのフラグ |
| -1:-24 / -1:-25 | OR / ORLOGICAL | 条件列の区切り。分岐ごとに選択を分け、真の分岐の選択をまとめてアクションへ渡す |
| -1:-4 / -1:-5 / -1:-6 / -1:-7 | NOMORE / REPEAT / ONCE / NOTALWAYS | イベント修飾。ONCE は 1 回、NOTALWAYS は実行のたびに交互、REPEAT/NOMORE は回数・間隔として扱う |
| -1:-16 | ONLOOP | STARTLOOP が同じ名前のループを回す間だけ真。名前は文字列式（定数） |
| -3:-1 | START | フレーム開始から 2 ループ |
| -4:-8 | EVERY2 | フレーム時間ベースのタイマー。一定間隔で true |
| -6:-1 | KBPRESSKEY | 対応表にあるキーの押下中。macOS/Windows の差は未検証 |
| -7:-4 / -7:-6 | JOYPRESSED / JOYPUSHED | ビットマスク（左右上下 + ボタン 4 個）。実機未検証 |
| 7:-81 | Counter の値を比較 | 比較式は動的式を含む |
| 2:-27 | アルテラブル値の比較 | 動的式を含む。対象は Active |
| 2:-26 | 固定値の比較 | 対象は Active。比較式に拡張式が現れると未対応 |
| 2:-25 / 2:-24 | アルテラブルフラグのセット/リセット | |
| 2:-17 / 2:-16 | X / Y 座標の比較 | 動的式を含む |
| 2:-8 | 向き | 32 方向マスク |
| 2:-3 / 2:-2 | アニメーション再生中 / 終了 | アニメーション index は定数または式 |
| 2:-1 | 現在のアニメーションフレームの比較 | 動的式を含む |
| 2:-4 / 2:-14 | Active 同士の重なり | 対象と相手の矩形で判定。相手がグループ参照なら未対応 |
| 2:-23 / 2:-13 | 背景との重なり | 背景マスクを持たないため未対応 |
| 37:-27 | 拡張オブジェクトのアルテラブル値比較 | 汎用 id。Move Safely 2 など |
| 37:-25 / 37:-24 | 拡張オブジェクトのフラグ | 汎用 id |
| 37:-81 | Move Safely 2 の On Safety | 拡張固有。実行時に発生させる機構が未実装のため未対応 |

対応したアクション:

| id | 意味 |
|---|---|
| -1:0 | SKIP（何もしない） |
| -1:6 / -1:7 | GRPACTIVATE / GRPDEACTIVATE |
| -1:14 / -1:15 | STARTLOOP / STOPLOOP。名前は文字列式、回数は式。0 未満は未対応 |
| -3:2 | GOLEVEL。code 26 の short は 0 始まりのフレーム番号、式は 1 始まりとして解釈 |
| -3:6 | RESTARTLEVEL |
| -3:7 | CDISPLAY（ディスプレイを指定位置へ中央合わせ。文字列ダイアログではない） |
| -5:0 | CREATE。生成先定義、位置、親オブジェクト、レイヤーを実行時に解決する |
| -2:0 | PLAYSAMPLE。code 6 などのサンプルハンドルを音声バンクの sound に解決し、`AudioStreamPlayer` プールで再生する。解決できない・原物保存の形式なら未対応 |
| -2:1 | STOPSAMPLE。同じサンプルの再生を止める |
| -2:2 | PLAYMUSIC。音楽バンクの music に解決して専用プレイヤーで再生する |
| -2:3 | STOPMUSIC（ハンドル不要） |
| -2:4 | PLAYLOOPSAMPLE。WAV は `loop_mode = LOOP_FORWARD`、Ogg は `loop = true` にする |
| -2:5 | PLAYLOOPMUSIC |
| 2:1 | SETPOS。親なしは絶対座標、親ありは親の選択・アクションポイント・向き・スロープから算出 |
| 2:2 / 2:3 | SETX / SETY（動的式） |
| 2:6 | SETSPEED（移動状態の記録。移動エンジンは未実装） |
| 2:14 | LOOKAT。位置パラメータへの向きを計算 |
| 2:15 / 2:16 | STOPANIMATION / STARTANIMATION |
| 2:17 | SETANIMATION（アニメーション index は定数または式） |
| 2:18 | FORCEDIRECTION（表示方向だけを強制。向きの状態は変えない） |
| 2:19 | FORCEANIMATIONSPEED。SpriteFrames の `speed_scale` で近似 |
| 2:20 / 2:21 / 2:22 / 2:41 | RESTOREANIMATION / RESTOREDIRECTION / RESTOREANIMATIONSPEED / RESTOREFRAME |
| 2:23 | SETDIRECTION。code 29 の方向ビットマスクまたは式による方向 |
| 2:24 | DESTROY（非表示にして選択から外す。ノードは解放しない） |
| 2:25 | SHUFFLE | フレーム順のシャッフルを未実装のため未対応 |
| 2:26 / 2:27 | HIDE / SHOW |
| 2:31 / 2:32 / 2:33 / 2:34 | アルテラブル値の設定・加算・減算・ディスパッチ（動的式） |
| 2:35 / 2:36 | アルテラブルフラグのセット/クリア |
| 2:40 | SETFRAME（現在のアニメーションのフレーム index、式・short） |
| 2:43 | SETDECELERATION（移動状態の記録） |
| 2:57 / 2:58 | 手前へ / 奥へ |
| 2:59 / 2:60 | MOVE BEFORE / MOVE AFTER（対象オブジェクトを指定） |
| 7:80 / 7:81 / 7:82 | Counter の設定・加算・減算（動的式） |
| 37:31 / 37:32 / 37:33 | 拡張オブジェクトのアルテラブル値（汎用 id） |
| 37:35 / 37:36 | 拡張オブジェクトのフラグ（汎用 id） |
| 37:80〜37:86 | Move Safely 2 固有。未対応（37:86 は Release） |

Active のアニメーション状態:

- シーン側は (アニメーション, 方向) ごとの SpriteFrames アニメーションを持つ。イベント側の定義データには
  `animations`（アニメーション index → 方向スロット → Godot のアニメーション名）、`initialAnimation`、
  `initialDirection`、`initialFrame` を入れる。初期 animation index は最初にフレームを持つ
  アニメーション、初期 `direction` は Fusion の移動方向どおり 0、`forcedDirection` は -1（未設定）。
- `2:17` は `state.animation` を変え、`state.direction`（または `forcedDirection`）に合う
  アニメーション名を選ぶ。`2:23` は `state.direction` を変える（同じ値なら何もしない）。
  `2:18` は `forcedDirection` だけを変える。`2:40` は現在の SpriteFrames アニメーションの
  フレーム index を clamp して設定する。
- `2:20` は既定アニメーション（通常 0）へ戻す近似、`2:41` はフレームを 0 に戻して再開する近似。
- 要求された方向にフレームが無い場合は、円順で最も近い方向のアニメーションにフォールバックする。
  Fusion の三角関数テーブルによる厳密な近似ではない。

状態の初期値: Active のアルテラブル値は COICommon の値リストから読む（数値のみ）。
Counter の初期値・最小・最大はカウンターオブジェクトから読む。インスタンスごとの固定値は
実行時に一意な値を割り当てる（元の creation id は再現しない）。アルテラブルフラグの初期値は
未読のため 0。向きは 0 から始まる。

## 生成物

実行できる行があるフレームには、シーンルート直下に `EventRuntime`（Node）を追加し、
`res://runtime/event_runtime.gd` を割り当てる。プロジェクト全体で次の 2 ファイルを追加する。

- `game/custom/events/events.json`: 実行する行だけをコンパイルしたデータ。
  条件・アクションは `{ kind: "varCompare", target, valueIndex, comparison, value, negate }` のような
  正規化済みの形。グループは `{ kind: "group", groupId, initialActive, children }` の木。
  親イベントは `children` と `triggers`（`loop:<名前>`）を持つ。
- `game/runtime/event_runtime.gd`: 上記 JSON を読んで毎フレーム実行する同梱スクリプト。
- `game/custom/events/events.json` には、対象定義ごとの `scenePath` / 幅 / 高さ / 原点 /
  アクションポイント / 初期値 / Counter 範囲 / アニメーション、`frameScenes`（フレーム番号 →
  シーンパス）、`globals`（値・文字列の初期値）、フレームの `layerPaths` も入れる。
- CREATE は対象定義のシーンを `PackedScene` として読み込み、親オブジェクトの下へ追加する。
  CREATE で作ったインスタンスは `runtime:created:<連番>` の ID で状態に載る。

逆に、実行しない行は JSON に入れない。どの行を入れなかったかは `report/events.json` の
`kind` / `supported` / `reason` と `report/issues.json` の `W_EVENT_*` で確認できる。

## 未対応の報告

- `W_EVENT_CONDITION_UNSUPPORTED` / `W_EVENT_ACTION_UNSUPPORTED` を、フレーム × id × 理由
  （`not-implemented` / `parameters` / `target`）ごとに 1 件出す。params は
  `{ objectType, id, count, reason }`。
- 条件もアクションも対応済みだが式が解釈できない場合は `reason: "parameters"`。
- グループ参照など対象を解決できない場合は `reason: "target"`。
- `W_EVENTS_NOT_EXECUTED` は、イベント領域があり、かつそのフレームで実行する行が 1 つも無い
  フレームだけを数える。読者が出す粗い警告は変換側で置き換える。
- `report/events.json` には全イベント行（未対応も含む）と、フレームごとの
  `executableLines` / `supportedConditionOccurrences` / `executedConditionOccurrences` などの統計、
  未対応 id の集計を入れる。

## 実測（veterok.mfa, 342 イベント行 / 884 条件 / 691 アクション）

- イベント行: 342 行のうち実行可能が **192 行（56.1%）**。REMARK コメント 58、GROUP/ENDGROUP 32、
  未対応 60。アクションのある 252 行に対する割合は 76.2%。
- 条件: 意味を実装した出現が **755 / 884（85.4%）**。うち REMARK 58 と GROUP/ENDGROUP 32 を除く
  挙動条件は 665 / 794（83.8%）。実行された行の条件出現は 473 / 884（53.5%）。
- アクション: 意味を実装した出現が **648 / 691（93.8%）**。うち SKIP 90 を除く挙動アクションは
  558 / 601（92.8%）。実行された行のアクション出現は 450 / 691（65.1%）。
- すべてのフレームで `eventsRead=true`。実行可能行が 1 つ以上あるため `W_EVENTS_NOT_EXECUTED` は出ない。

未対応の内訳（主なもの、単位は条件/アクションの出現数）:

- 背景判定 2:-23（42）と 2:-13（3）。
- グループ（qualifier）参照による対象未解決: 2:-4（47）、2:-14（4）、2:-26（6）、2:-8（4）、
  2:-2（2）、アクションの SETX/SETY/SETVAR/MOVE などの一部。
- 拡張 37 の Move Safely 2 固有: 条件 37:-81（13）、アクション 37:80（4）/37:81（4）/37:82（5）/
  37:83（2）/37:86（2）。
- 比較式に拡張式 37:82 を含む 2:-26（7）と、式が未対応の 2:2/2:3/2:23/2:33（各 1 前後）。
- SETPOS の一部（CREATE の位置や対象未解決）。

拡張オブジェクトの同定: veterok の `EvOb` で ObjectType 2 のイベント参照のうち
`ItemType=37` は「Move Safely 2 Object」（ファイル `MoveSafely2.mfx`、タイプ名 `llet`）で、
37:-27 と 37:31〜37:36 は拡張オブジェクト共通のアルテラブル値/フラグ操作、
37:-81 と 37:80〜37:86 は Move Safely 2 固有（On Safety / Prepare / Commence / Push out /
Add object / Release）と判断した。固有側の実行時挙動はまだ実装していない。

`Platformer Engine.mfa` は 7 行中 3 行（ALWAYS → CDISPLAY、X 座標比較 → SETX の 2 行）が実行可能で、
条件 7/7・アクション 7/7 に意味を実装した。式に現れる `-3:11`（フレームの仮想幅）と `-3:12`
（仮想高さ）はシステム式として実行時に評価する。残りの行は REMARK。`Template.mfa` にはイベントが無い。

## 残っている作業

1. 背景・障害物判定（2:-23 / 2:-13）と、画像マスクを使う厳密な衝突判定。
2. グループ（qualifier）参照を `frame object` の集合へ展開し、条件・アクション・CREATE の位置対象に使う。
3. Move Safely 2 固有の On Safety トリガーと移動・押し出し処理（37:-81 / 37:80〜37:86）および
   GetFixed などの拡張式。
4. SETPOS/CREATE の親選択が複数の場合のペアリング、フレーム・レイヤー境界のスクロール制約。
5. アルテラブルフラグの初期値、インスタンスごとの初期アルテラブル値、カウンターの表示書式。
6. ジョイスティックとキーの実機・プラットフォーム差の確認。
