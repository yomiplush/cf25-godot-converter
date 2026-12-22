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
| 2 | UInt16 | フラグ |
| 8 | 4×UInt16 | 抑制カウンタ・識別子・Undo など（読んだ後に 14 バイト目から条件が始まる） |

条件は 16 バイトのヘッダ（サイズ、オブジェクト種別 Int16、条件 ID Int16、**ObjectInfo** UInt16、
ObjectInfoList Int16、フラグ UInt8/UInt8、パラメータ数 UInt8、定義種別 UInt8、識別子 UInt16）、
アクションは 14 バイトのヘッダ（識別子は無い）を持つ。条件のフラグ上位バイトは否定（NOT）。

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

定数式（上の LONG/DOUBLE/演算子/括弧/INT/ABS だけ）は変換時に評価し、実行データには値だけを残す。
オブジェクト式・グローバル値・文字列式などは構造は残すが、実行時には使わない（その条件・
アクションを含む行は未実行として報告する）。`2:-27` の比較対象に別オブジェクトの値を
使う行などがこれに当たる。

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
| -3:-1 | START | フレーム開始から 2 ループ |
| -4:-8 | EVERY2 | フレーム時間ベースのタイマー。一定間隔で true |
| -6:-1 | KBPRESSKEY | 対応表にあるキーの押下中。macOS/Windows の差は未検証 |
| -7:-4 / -7:-6 | JOYPRESSED / JOYPUSHED | ビットマスク（左右上下 + ボタン 4 個）。実機未検証 |
| 7:-81 | Counter の値を比較 | 定数式のみ |
| 2:-27 | アルテラブル値の比較 | 定数式のみ |
| 2:-25 / 2:-24 | アルテラブルフラグのセット/リセット | |
| 2:-17 | X 座標の比較 | 定数式のみ。Y 用の 2:-16 も同じ実装があるが veterok では 0 件 |
| 2:-8 | 向き | 32 方向マスク |

対応したアクション:

| id | 意味 |
|---|---|
| -1:0 | SKIP（何もしない） |
| -1:6 / -1:7 | GRPACTIVATE / GRPDEACTIVATE |
| -2:0 | PLAYSAMPLE。code 6 などのサンプルハンドルを音声バンクの sound に解決し、`AudioStreamPlayer` プールで再生する。解決できない・原物保存の形式なら未対応 |
| -2:1 | STOPSAMPLE。同じサンプルの再生を止める |
| -2:2 | PLAYMUSIC。音楽バンクの music に解決して専用プレイヤーで再生する |
| -2:3 | STOPMUSIC（ハンドル不要） |
| -2:4 | PLAYLOOPSAMPLE。WAV は `loop_mode = LOOP_FORWARD`、Ogg は `loop = true` にする |
| -2:5 | PLAYLOOPMUSIC |
| 2:1 | SETPOS（親が無い絶対座標のみ。親付きは未対応） |
| 2:2 / 2:3 | SETX / SETY（定数式のみ） |
| 2:23 | SETDIRECTION。code 29 の方向ビットマスクを解釈する。対象の AnimatedSprite2D のアニメーションも切り替える |
| 2:17 | SETANIMATION（アニメーション index。code 10 の short または定数式。フレームを持つアニメーションのみ） |
| 2:18 | FORCEDIRECTION（表示方向だけを強制。向きの状態は変えない） |
| 2:40 | SETFRAME（現在のアニメーションのフレーム index、定数式のみ、フレーム数に clamp） |
| 2:24 | DESTROY（非表示にして選択から外す。ノードは解放しない） |
| 2:26 / 2:27 | HIDE / SHOW |
| 2:31 / 2:32 / 2:33 | アルテラブル値の設定・加算・減算（定数式のみ） |
| 2:35 / 2:36 | アルテラブルフラグのセット/クリア |
| 2:58 / 2:59 | 奥へ / 手前へ（レイヤー内の順序） |
| 7:80 / 7:81 / 7:82 | Counter の設定・加算・減算（定数式のみ） |

Active のアニメーション状態:

- シーン側は (アニメーション, 方向) ごとの SpriteFrames アニメーションを持つ。イベント側の定義データには
  `animations`（アニメーション index → 方向スロット → Godot のアニメーション名）、`initialAnimation`、
  `initialDirection`、`initialFrame` を入れる。初期 animation index は最初にフレームを持つ
  アニメーション、初期 `direction` は Fusion の移動方向どおり 0、`forcedDirection` は -1（未設定）。
- `2:17` は `state.animation` を変え、`state.direction`（または `forcedDirection`）に合う
  アニメーション名を選ぶ。`2:23` は `state.direction` を変える（同じ値なら何もしない）。
  `2:18` は `forcedDirection` だけを変える。`2:40` は現在の SpriteFrames アニメーションの
  フレーム index を clamp して設定する。
- 要求された方向にフレームが無い場合は、円順で最も近い方向のアニメーションにフォールバックする。
  Fusion の三角関数テーブルによる厳密な近似ではない。

状態の初期値: Active のアルテラブル値は COICommon の値リストから読む（数値のみ）。
Counter の初期値はカウンターオブジェクトの値。アルテラブルフラグの初期値は未読のため 0。
向きは 0 から始まる。

## 生成物

実行できる行があるフレームには、シーンルート直下に `EventRuntime`（Node）を追加し、
`res://runtime/event_runtime.gd` を割り当てる。プロジェクト全体で次の 2 ファイルを追加する。

- `game/custom/events/events.json`: 実行する行だけをコンパイルしたデータ。
  条件・アクションは `{ kind: "varCompare", target, valueIndex, comparison, value, negate }` のような
  正規化済みの形。グループは `{ kind: "group", groupId, initialActive, children }` の木。
  対象オブジェクトは IR の定義 ID で参照し、インスタンスは IR のインスタンス ID とシーンノードパスを持つ。
- `game/runtime/event_runtime.gd`: 上記 JSON を読んで毎フレーム実行する同梱スクリプト。

逆に、実行しない行は JSON に入れない。どの行を入れなかったかは `report/events.json` の
`kind` / `supported` / `reason` と `report/issues.json` の `W_EVENT_*` で確認できる。

## 未対応の報告

- `W_EVENT_CONDITION_UNSUPPORTED` / `W_EVENT_ACTION_UNSUPPORTED` を、フレーム × id × 理由
  （`not-implemented` / `parameters` / `target`）ごとに 1 件出す。params は
  `{ objectType, id, count, reason }`。
- 条件もアクションも対応済みだが式が定数に落ちない場合は `reason: "parameters"`。
- グループ参照など対象を解決できない場合は `reason: "target"`。
- `W_EVENTS_NOT_EXECUTED` は、イベント領域があり、かつそのフレームで実行する行が 1 つも無い
  フレームだけを数える。読者が出す粗い警告は変換側で置き換える。
- `report/events.json` には全イベント行（未対応も含む）と、フレームごとの
  `executableLines` / `supportedConditionOccurrences` / `executedConditionOccurrences` などの統計、
  未対応 id の集計を入れる。

## 実測（veterok.mfa, 342 イベント行 / 884 条件 / 691 アクション）

- イベント行: 342 行のうち SKIP だけのコメント・グループ行が 90 行、実行可能行が **40 行**（11.7%）。
  アクションのある 252 行に対する割合は 15.9%。
- 条件: 意味を理解/実装した出現が **409 / 884（46.3%）**。このうち REMARK 58 と GROUP/ENDGROUP 32 は構造・コメント用で、
  挙動を持つ条件は 319 / 884（36.1%）。実行された行に含まれる条件出現は 55 / 884（6.2%）。
- アクション: 意味を理解/実装した出現が **441 / 691（63.8%）**。このうち SKIP 90 は行のプレースホルダーで、
  挙動を持つアクションは 351 / 691（50.8%）。実行された行に含まれるアクション出現は 57 / 691（8.2%）。
  `PLAYSAMPLE` は 34 件すべてがサンプルを解決するが、同じ行の他の未対応要素のため行全体が実行可能なのは 2 行。
- すべてのフレームで `eventsRead=true`。実行可能行が 1 つ以上あるため `W_EVENTS_NOT_EXECUTED` は出ない。
  未対応の条件・アクションはフレームごとに `W_EVENT_CONDITION_UNSUPPORTED` /
  `W_EVENT_ACTION_UNSUPPORTED` として出る。

未対応の多いもの（出現数）: ANIMPLAYING 104、式が定数でないアルテラブル値比較 61、
ISCOLLIDING 55、オーバーラップする背景 42、NOTALWAYS 36、ONLOOP 31、ORLOGICAL 29、
COLLISION 26、CMPFRAME 16、固定値比較 13、拡張 37 の条件 26。アクションでは
CREATE 58、SPEED 20、STARTLOOP 16、RESTANIM 13、
SETPOS（親付き）12、FORCESPEED 10、RESTFRAME 10、方向パラメータが非定数の SETDIR 10、
拡張 37 のアクション 23。FORCEANIM は 77 件中 75 件を実行可能にした。

`Platformer Engine.mfa` は 7 イベント行すべてが未実行（CDISPLAY、式付き SETX、REMARK など）。
`Template.mfa` にはイベントが無い。

## 残っている作業

1. アニメーション条件（ANIMPLAYING / CMPFRAME / ANIMENDED など）は未対応。Active アニメーションの復元系（2:20 / 2:21 / 2:22 / 2:41）、開始/停止（2:15 / 2:16）、速度上書き（2:19）、シャッフル（2:25）も未対応。
2. 衝突・背景判定（2:-4 / 2:-14 / 2:-23 / 2:-13）は形状・背景データが未変換。
3. CREATE / DESTROY の完全な選択リスト、生成位置の親オブジェクト、グループ（qualifier）参照。
4. 高速ループ（STARTLOOP / ONLOOP）、OR / ORLOGICAL、NOTALWAYS、固定値（CMPVARFIXED）、
   拡張 37 の条件・アクション、フレーム遷移（GOLEVEL / RESTARTLEVEL）。
5. 定数でない式の実行時評価（オブジェクト式・グローバル値・文字列式）。
6. アルテラブルフラグの初期値、インスタンスごとの初期アルテラブル値、カウンターの表示書式。
7. ジョイスティックとキーの実機・プラットフォーム差の確認。
