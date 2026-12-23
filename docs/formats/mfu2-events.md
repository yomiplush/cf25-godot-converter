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
対象を解決する。`ObjectType == 3` は qualifier / グループ参照である。`SystemQualifier` に
qualifier id、`ItemType` にオブジェクト種別が入り、名前は `Group.霧` のようになる。これは
編集専用のラベルではなく、Fusion のイベントから実行時に参照できるグループである。メンバーは
フレーム内の各オブジェクトの COICommon qualifier スロット（Int16 × 8）にその id が入っていて、
オブジェクト種別が `ItemType` と一致するものに限る。IR では `FrameIR.eventQualifiers` に
EvOb handle（`id`）、qualifier id、名前、itemType、メンバー定義 ID を載せ、条件・アクション・式・
位置・CREATE の親がその EvOb handle を指す場合は `targetDefinitionIds` / `targetQualifierId`
（位置は `parentDefinitionIds` / `parentQualifierId`）へ展開する。実行時は
`qualifier:<EvOb handle>` を合成 target とし、`targetGroups` でメンバー定義を引く。

プロジェクトの qualifier 一覧（名前 + handle）も読むが、この 3 サンプルでは名前の補完に使う
だけで、実際に参照されるグループは EvOb ObjectType 3 とオブジェクトのスロットで決まる。
スロットに書かれない組み込み qualifier はメンバーを解決できず、対象未解決のまま残る。
`EvEd` の一覧はイベント編集画面用で、この対応には使わない。

`veterok.mfa` では、イベントハンドルとフレームハンドルが一致しないフレームがある
（例: 雛形の `ObjectInfo=13` は Counter `Cnt_KickR` = フレームハンドル 14）。
ハンドルを直接引くと別のオブジェクトを実行してしまうため、`EvOb` を必ず経由する。

## パラメータ

条件・アクションの後ろにはパラメータが `UInt16 size, UInt16 code` の包みで並ぶ。
式を持つ code では、包みの中身が `Int16 comparison` + CExpression の列で、
`objectType == 0` かつ `id == 0` で終端する。一部の Fusion ビルドが振る舞いイベントに書く
パラメータは、この終端の後ろに宣言サイズの範囲でゼロを詰める（実測 18 バイト）。リーダーは
残りがすべて 0 のときだけ詰め物として許容し、0 以外のデータが残れば従来どおり
`parametersTruncated` にする。

式トークン（CExpression）は `Int16 objectType, Int16 id, UInt16 dataSize` で始まる。
`objectType == -1` は組み込み式で、`id` が式の種類。`objectType > 0` または `-7` では
`objectInfo` / `objectInfoList` が続く。

復号した式:

| objectType:id | 意味 | 取り出した値 |
|---|---|---|
| -1:0 | LONG | Int32 の `value` |
| -1:3 | 文字列 | NUL 終端の文字列（Unicode ビルドは UTF-16LE） |
| -1:23 | DOUBLE | Float64 の `value` |
| -1:2 / -1:49 | 番号付きグローバル値 | 引数式。実行時に式を評価して index にする（1 始まり） |
| -1:24 / -1:50 | 名前付きグローバル値/文字列 | 16 ビットの `index`（1 始まり） |
| 0:2,4,6,8,10,12,14,16,18 | 演算子（+ - * / % ** & | ^） | トークンのみ |
| -1:-1 / -1:-2 | 開き/閉じ括弧 | トークンのみ |
| -1:-3 | 引数区切り（カンマ） | トークンのみ |
| -1:28 / -1:29 | INT / ABS | トークンのみ |
| 2:13 / 2:16 / 2:19 など | オブジェクト式 | `objectInfo` と、必要なら 16 ビットの `index` |
| 37:80〜37:85 | Move Safely 2 の式 | `objectInfo`。対象が Move Safely 2 の場合だけ解釈する |
| 34:82〜34:94 | Window Control の式 | `objectInfo`。対応する式だけ解釈する |
| 38:135 | Clickteam Movement Controller の DistObjects | `objectInfo`。fixed value 2 個を引数に取る |

式は `src/events/expressions.ts` で後置命令列へコンパイルする。定数だけの式は変換時に評価して
`value` に残すが、オブジェクト式・グローバル値・`LoopIndex` などを含む式は
`{ program: [...] }` として実行データに残し、同梱 GDScript が条件・アクションごとに評価する。
命令は数値・文字列リテラル、二項演算子 `{ op: "binary", id }`、関数呼び出し
`{ op: "call", id, argc }`、オブジェクト式 `{ op: "object", objectType, id, target, index? }`、
グローバル値 `{ op: "global", index }` / `{ op: "globalString", index }`、
Window Control の `{ op: "window", id }`、拡張関数の
`{ op: "extensionCall", objectType, id, argc }` を持つ。
解釈できない式トークン（未対応の拡張式など）は、その条件・アクションの `reason: "parameters"` になる。

- オブジェクト式の対象は `EvOb` を経由して IR の定義 ID へ解決する。グループなら
  `qualifier:<EvOb handle>` を target にする。
- 対応したオブジェクト式は Active の座標・左右上下端・向き・アルテラブル値・フラグ・固定値・
  アニメーション数・アクションポイント・幅/高さ、Counter の値/最小/最大、`LoopIndex`、`RND`、
  `RRND`、`INT`/`ABS`/`CEIL`/`FLOOR`/`ROUND`/`NOT`/`SIGN`/`MIN`/`MAX`/`ATAN2`。
- 名前付きグローバルは `-1:24`（値）/`-1:50`（文字列）の 16 ビット index、番号付きは
  `-1:2`/`-1:49` の引数式で参照する。アプリ全体の値は `events.json` の `globals` に入れる。
- Move Safely 2 の式 `37:80` GetX / `37:81` GetY / `37:82` GetFixed / `37:83` Numberofobjects /
  `37:84` Getloopindex / `37:85` GetDistance は、対象が Move Safely 2 のときだけ解釈する。
  GetFixed (37:82) は「現在処理中の保護オブジェクトの固定値」を返す。
- 拡張 38 の式 `38:135` は、公式の `clickteam-movement-controller.mfx` の式ツリーでは
  通し番号 55 の **`DistObjects(fixed1, fixed2)`**（2 つのオブジェクト間の距離）である。
  veterok では拡張レコード handle 6（型 38、ファイル
  `clickteam-movement-controller.mfx`、名前「Clickteam 動作コントローラー」）の
  Clickteam Movement Controller を対象にし、アクション 2:33 の式に現れる。
  2 つの fixed value が指すオブジェクトの原点間距離を、実行時に返す。
  移動エンジンそのものは実装しない。
- Window Control（型 34、`kcwctrl.mfx`）の式 34:82〜34:94 のうち、ウィンドウ位置/幅/高さ、
  クライアント幅/高さ、フレームウィンドウの位置/サイズ、画面幅/高さ、画面色深度（6）、
  背景色（10）を数値式として解釈する。ウィンドウタイトル（9）は文字列式で、プロジェクト名を
  返す。画面色深度は Godot に相当する API が無いため 32、背景色はフレームの背景 RGB から
  計算する。ウィンドウ幅/高さは装飾込みのウィンドウサイズ、クライアント幅/高さと
  フレームウィンドウの幅/高さはクライアント領域のサイズで近似する（フレームの X/Y は
  ウィンドウ位置で代用）。
- Ini（型 32、`kcini.mfx`）の式 32:80 は現在のグループ/項目の値を数値として返す。
  Active の式 2:19（アルテラブル文字列、index は 16 ビット）と 2:83（現在の角度）、
  Text の式 3:40 / 3:41（幅/高さ）も解釈する。
- システム式 `-1:4`（Str$）、`-1:38`（GetCommandLine、空文字）、`-1:39`（GetCommandItem、空文字）と、
  文字列同士の `+` 連結を追加した。GetCommandLine / GetCommandItem は Android ランタイムと
  同じく空文字を返す（コマンドラインはゲームに渡らない）。
- 単項マイナス/プラス（Fusion では二項の減算/加算と同じ token id）と、`RANDOMRANGE` の引数区切り
  (`-1:-3`)・閉じ括弧 (`-1:-2`) の並びも解釈する。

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
| 24 | 色 | `color: [R, G, B]`（4 バイト目は読み捨て。後ろのゼロ詰めは無視） |
| 37 | リマーク（リッチテキスト） | 未復号 |

オブジェクト参照の `objectInfo`、位置の `objectInfoParent`、CREATE の `objectInfo`、
オブジェクト式の `objectInfo` は `EvOb` を経由して IR の定義 ID（`targetDefinitionId` /
`parentDefinitionId` / `create.targetDefinitionId`）へ解決する。グループ（qualifier）を指す場合は
代わりに `targetDefinitionIds` / `targetQualifierId`、位置なら `parentDefinitionIds` /
`parentQualifierId` を入れる。`EventPosition.objectInfoParent` が 0xFFFF のときは親なし
（絶対座標）である。Counter の最小/最大は COICounter から読み、式 7:80/7:81/7:82 で参照できる。
グローバル値・文字列はプロジェクトの `CListVariables` から初期値と名前を読み、IR の `globals` に
載せる。

Active のアニメーション・方向アクションでは、code 10（PARAM_ANIMATION）の `short` が
0 始まりのアニメーション index、code 29（PARAM_NEWDIRECTION）の `int` が 32 方向の
ビットマスク、code 22（PARAM_EXPRESSION）の定数式が方向・アニメーション index・フレームの値になる。
code 26（PARAM_FRAME）の `short` は SETFRAME のフォールバックとしても読む。
ビットマスクは 1 bit ならその方向、0 または -1 なら 32 方向、複数 bit なら該当方向からの
乱択になる（Fusion の `get_Direction` と同じ）。

## 実行する条件・アクション

オブジェクト指向の条件は、そのオブジェクトのインスタンスを選択して絞り込む。
条件の NOT は選択結果を反転する。`EvOb` でフレームオブジェクトに解決できない参照は実行しない。
グループ（qualifier）を対象にした条件・アクションは、メンバー定義のインスタンスを 1 つの集合として
扱う。実行時は `qualifier:<EvOb handle>` を合成 target とし、個別定義の選択とは別に保持する。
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
| 2:-27 | アルテラブル値の比較 | 動的式を含む。対象は Active またはそのグループ |
| 2:-36 | アルテラブル文字列の比較 | code 61 の index または code 62 の式、code 46 の比較式。初期文字列は COICommon から読む |
| -3:-4 | QUITAPPLICATION | アプリ終了時トリガー。Godot の `NOTIFICATION_WM_CLOSE_REQUEST` で実行し、受入用に `request_quit_trigger()` を公開する |
| 2:-26 | 固定値の比較 | 対象は Active またはそのグループ。比較式に Move Safely 2 の GetFixed などを含められる。その他の未実装拡張式があると未対応 |
| 2:-25 / 2:-24 | アルテラブルフラグのセット/リセット | |
| 2:-17 / 2:-16 | X / Y 座標の比較 | 動的式を含む |
| 2:-8 | 向き | 32 方向マスク |
| 2:-3 / 2:-2 | アニメーション再生中 / 終了 | アニメーション index は定数または式 |
| 2:-1 | 現在のアニメーションフレームの比較 | 動的式を含む |
| 2:-4 / 2:-14 | Active 同士の重なり | 対象・相手とも単一オブジェクトかグループ。矩形で判定 |
| 2:-23 / 2:-13 | 背景との重なり | 背景の solid / platform 障害物と、同じレイヤーの対象画像マスク（box は矩形）で判定。2:-13 の 1 回限り（no-repeat）は未再現 |
| 4:-81 / 4:-82 | Q&A の正解 / 不正解 | 回答クリックで発火するトリガー。QEXACT / QFALSE。対象は回答を持つ Q&A 定義 |
| 4:-83 | Q&A の回答番号 | 回答クリックで発火するトリガー。1 始まりの回答番号と式を比較（QEQUAL） |
| 37:-27 | 拡張オブジェクトのアルテラブル値比較 | 汎用 id。Move Safely 2 など |
| 37:-25 / 37:-24 | 拡張オブジェクトのフラグ | 汎用 id |
| 37:-81 | Move Safely 2 の On Safety | 保護オブジェクトを 1 ステップ動かすたびに発火するトリガー |
| -1:-14 | MENUSELECTED | メニューコマンド id が選択されたときに発火するトリガー。パース済みメニューに無い id は未対応 |
| -1:-17 / -1:-18 | MENUCHECKED / MENUENABLED | メニュー項目の checked / enabled 状態。id は MENUSELECTED と同じ |
| -1:-19 | MENUVISIBLE | メニューバーが表示されているか |
| 2:-41 | オブジェクトの On loop | 振る舞い内の For Each（2:76）が回す名前つきループ。対象は Active またはそのグループ |
| -1:-42 | STARTCHILDEVENT | 振る舞いエディタが入れる目印。SKIP だけの行はコメントとして扱う |

対応したアクション:

| id | 意味 |
|---|---|
| -1:0 | SKIP（何もしない） |
| -1:3 / -1:4 / -1:5 | SETVARG / SUBVARG / ADDVARG。code 49 の short は 0 始まり、code 52 の式は 1 始まりで評価する |
| -1:27〜-1:38 | SETVARG / ADDVARG / SUBVARG の int / double 系。パラメータの意味は -1:3〜-1:5 と同じ |
| -1:19 | SETGLOBALSTRING。code 45 の文字列式をグローバル文字列へ代入する |
| -1:6 / -1:7 | GRPACTIVATE / GRPDEACTIVATE |
| -1:8 / -1:9 | MENUACTIVATE / MENUDEACTIVATE。メニュー項目 id の enabled を変更する |
| -1:10 / -1:11 | MENUCHECK / MENUNCHECK。メニュー項目 id の checked を変更する |
| -1:12 / -1:13 | MENUSHOW / MENUHIDE。メニューバーの表示を変更する |
| -1:18 | SENDMENUCMD。メニューコマンド id を MENUSELECTED として発火する（再入は 8 段まで） |
| -1:14 / -1:15 | STARTLOOP / STOPLOOP。名前は文字列式、回数は式。0 未満は未対応。振る舞い内ではその振る舞いのプログラムのループになる |
| -3:2 | GOLEVEL。code 26 の short は 0 始まりのフレーム番号、式は 1 始まりとして解釈 |
| -3:6 | RESTARTLEVEL |
| -3:7 | CDISPLAY（ディスプレイを指定位置へ中央合わせ。文字列ダイアログではない） |
| -5:0 | CREATE。生成先定義、位置、親オブジェクト、レイヤーを実行時に解決する |
| -6:0 / -6:1 | HIDECURSOR / SHOWCURSOR。Godot の `Input.set_mouse_mode` を HIDDEN / VISIBLE にする |
| -7:0 / -7:4 / -7:6 | SETSCORE / ADDSCORE / SUBSCORE。ObjectInfo をプレイヤー番号として、同じ player を持つフレーム内のスコア Label だけを更新する |
| -7:1 / -7:5 / -7:7 | SETLIVES / ADDLIVES / SUBLIVES。同じくプレイヤー番号でライフ Label を絞り込む |
| -7:2 / -7:3 | NOINPUT / RESTINPUT。プレイヤー（ObjectInfo 0〜3）の入力マスクを止める / 戻す |
| -7:8 | SETINPUT。code 22 の制御種別（0〜5 が対応）をプレイヤーに設定する |
| -7:9 | SETINPUTKEY。code 22 のキー index 0〜7 と、code 14/44 のキーコードをプレイヤーに設定する |
| -7:10 | SETPLAYERNAME。code 45 の文字列式をプレイヤー名にする |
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
| 2:35 / 2:36 / 2:37 | アルテラブルフラグのセット / クリア / 反転 |
| 2:40 | SETFRAME（現在のアニメーションのフレーム index、式・short） |
| 2:88 | 角度の設定。code 22 の角度を Node2D の回転に写す。2 番目のアンチエイリアス引数は無視 |
| 2:43 | SETDECELERATION（移動状態の記録） |
| 2:57 / 2:58 | 手前へ / 奥へ |
| 2:76 | For Each object。対象（Active またはそのグループ）の各インスタンスで、文字列式の名前つきループを回す |
| 2:59 / 2:60 | MOVE BEFORE / MOVE AFTER（対象オブジェクトを指定） |
| -1:22 | EXECPROG2。プログラム名・引数・ウィンドウモードを読み、`externalRequests` に記録する。実行はしない |
| 3:2 / 3:3 | Text オブジェクトの X / Y 座標設定（Active の 2:2 / 2:3 と同じ共通アクション） |
| 3:56 | Text の文字色。PARAM_COLOUR（code 24）または式を RGB として扱う |
| 3:88 | Text の文字列設定。code 45 の文字列式を Label に反映する |
| 32:24 | 拡張オブジェクトの Destroy（汎用 id） |
| 32:80 / 32:81 / 32:85 / 32:86 | Ini の現在グループ / 現在項目 / 文字列設定 / ファイル読み込み |
| 33:101 | The Big Box の拡張 index 21「Kill process」。`externalRequests` に記録する |
| 7:80 / 7:81 / 7:82 | Counter の設定・加算・減算（動的式） |
| 4:80 | ASK QUESTION。code 9 の CREATE パラメータから Q&A の定義と位置を解決し、実行時に Q&A インスタンスを作る |
| 37:31 / 37:32 / 37:33 | 拡張オブジェクトのアルテラブル値（汎用 id） |
| 37:35 / 37:36 | 拡張オブジェクトのフラグ（汎用 id） |
| 37:80〜37:86 | Move Safely 2 固有。Prepare / Commence / Stop and push out / Add object（対象とステップ）/ Stop and keep in obstacle / Set Distance / Release。Set Distance は保護中の全オブジェクトの 1 ステップ距離を設定する（拡張の文字列表 25050「01Set Distance %s」、パラメータ説明「Pixel Distance of each 'step'」） |
| 34:83 / 34:84 | Window Control の Set Width / Set Height。code 22 の式をウィンドウサイズとして `DisplayServer.window_set_size` に渡す。ヘッドレスでは実際に変わらないため `windowRequests` に残す。`adjust frame size` の第 2 パラメータは未解釈 |

Q&A の実行:

- 回答 Button のクリックは、その Q&A 定義の `answers` から正解フラグ（COIQnA の回答段落フラグ
  0x0100）を読み、`qequal:<定義 id>` を 1 回、続けて正解なら `qexact:<定義 id>`、不正解なら
  `qfalse:<定義 id>` のトリガーを実行する。`QEQUAL` 条件は 1 始まりの回答番号を式と比較する。
- 回答後は Fusion と同じく Q&A オブジェクトを非表示にして選択から外す。質問中に他のイベントを
  一時停止する挙動（Fusion の pause/resume）は再現していない。
- フレームに配置された Q&A はそのまま表示・操作できる。`ASK QUESTION` は位置を指定して
  新しい Q&A インスタンスを作る（配置済みの Q&A も残る）。

スコア・ライフの実行:

- `SETSCORE` などは、そのフレームの `sourceType` が `score` / `lives` の Label のうち、
  `player` がアクションの ObjectInfo（Player ID）と一致するものを更新する。Score / Lives
  オブジェクトの player フィールドはリーダーが読み、IR の `player` に載せる。
  Fusion のアプリ全体のスコア値はフレームをまたいで保持しないため、フレームをまたぐ値の保持は
  未対応。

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
  親イベントは `children` と `triggers`（`loop:<名前>`、`safety:<Move Safely 2 の定義 id>`、
  `qexact:<Q&A 定義 id>` / `qfalse:<Q&A 定義 id>` / `qequal:<Q&A 定義 id>`）を持つ。
- `game/runtime/event_runtime.gd`: 上記 JSON を読んで毎フレーム実行する同梱スクリプト。
  `playerControls`（プレイヤーごとのキーボード/ジョイスティック割り当て）も読み、
  `JOYPRESSED` / `JOYPUSHED` のビットを Godot のキー・ジョイスティックから作る。
- フレームにフェードまたはウィンドウタイトルフラグがある場合は、シーン直下に `FrameFx`
  （CanvasLayer）を追加し、`res://runtime/frame_runtime.gd` で遷移の ColorRect フェードと
  ウィンドウタイトルを扱う（`docs/formats/mfu2.md` の「フレーム遷移」）。
- `game/custom/events/events.json` には、対象定義ごとの `scenePath` / 幅 / 高さ / 原点 /
  アクションポイント / 初期値 / Counter 範囲 / アニメーション / `obstacle` / `collision` /
  `extensionFile`、`frameScenes`（フレーム番号 → シーンパス）、`globals`（値・文字列の初期値）、
  フレームの `layerPaths` とインスタンスの `layerIndex` も入れる。
- qualifier target は `qualifier:<EvOb handle>`、`targetGroups` にメンバー定義 ID を出す。
  グループのインスタンスはメンバー定義ごとのインスタンスの和集合になる。
- CREATE は対象定義のシーンを `PackedScene` として読み込み、親オブジェクトの下へ追加する。
  親にグループを指定した場合は、親の選択（なければ全メンバー）ごとに生成する。CREATE で作った
  インスタンスは `runtime:created:<連番>` の ID で状態に載る。

逆に、実行しない行は JSON に入れない。どの行を入れなかったかは `report/events.json` の
`kind` / `supported` / `reason` と `report/issues.json` の `W_EVENT_*` で確認できる。

## 未対応の報告

- `W_EVENT_CONDITION_UNSUPPORTED` / `W_EVENT_ACTION_UNSUPPORTED` を、フレーム × id × 理由
  （`not-implemented` / `parameters` / `target` / `mask` / `extension-expression`）ごとに 1 件出す。
  params は `{ objectType, id, count, reason }`。
- 条件もアクションも対応済みだが式が解釈できない場合は `reason: "parameters"`。
  未実装の拡張オブジェクト式を含む場合は `reason: "extension-expression"`。
- グループ参照など対象を解決できない場合は `reason: "target"`。
- フレームにクイック背景や画像のない障害物があり、背景の衝突形状を実行時に作れない場合は、
  そのフレームの背景衝突条件を `reason: "mask"` にする。
- `W_EVENTS_NOT_EXECUTED` は、イベント領域があり、かつそのフレームで実行する行が 1 つも無い
  フレームだけを数える。読者が出す粗い警告は変換側で置き換える。
- `report/events.json` には全イベント行（未対応も含む）と、フレームごとの
  `executableLines` / `supportedConditionOccurrences` / `executedConditionOccurrences` などの統計、
  未対応 id の集計を入れる。

## 実測（veterok.mfa, 342 イベント行 / 884 条件 / 691 アクション）

P4 初期実装から最終状態までの前後:

| 項目 | 変更前 | 変更後 |
|---|---:|---:|
| 実行可能なイベント行 | 192 / 342（56.1%） | **252 / 342（73.7%）** |
| 条件の意味実装 | 755 / 884（85.4%） | **884 / 884（100%）** |
| アクションの意味実装 | 648 / 691（93.8%） | **691 / 691（100%）** |
| 実行された行の条件出現 | 473 / 884（53.5%） | **794 / 884（89.8%）** |
| 実行された行のアクション出現 | 450 / 691（65.1%） | **601 / 691（87.0%）** |

- イベント行: 342 行のうち実行可能が **252 行（73.7%）**。REMARK コメント 58、GROUP/ENDGROUP 32、
  未対応 0。
- 条件: **884 / 884** に意味を実装。うち REMARK 58 と GROUP/ENDGROUP 32 を除く挙動条件は
  794 / 794（100%）。実行された行の条件出現は 793 / 884（89.7%）。
- アクション: **691 / 691（100%）** に意味を実装。うち SKIP 90 を除く挙動アクションは
  601 / 601（100%）。実行された行のアクション出現は 601 / 691（87.0%）。
- すべてのフレームで `eventsRead=true`。実行可能行が 1 つ以上あるため `W_EVENTS_NOT_EXECUTED` は出ない。
- フレーム別の実行可能行は 4/4、7/12、6/8、234/318。フレーム 2・3 の残りはコメントのみ。

未対応の内訳:

- 未対応の条件・アクションは無い。Clickteam Movement Controller の 38:135 は DistObjects と
  同定し、2:33 の式を実行できるようにした。
- 背景衝突の条件は、クイック背景や画像のない障害物を含むフレームでは `reason: "mask"` になる。
  3 サンプルはどちらも該当しない。
- グループ（qualifier）参照は 3 サンプルともすべて解決した。組み込み qualifier のように
  オブジェクトのスロットへ id が書かれない参照は、この方法では解決できない。

拡張オブジェクトの同定: veterok の `EvOb` で ObjectType 2 のイベント参照のうち
`ItemType=37` は「Move Safely 2 Object」（ファイル `MoveSafely2.mfx`、タイプ名 `llet`）で、
37:-27 と 37:31〜37:36 は拡張オブジェクト共通のアルテラブル値/フラグ操作、
37:-81 と 37:80〜37:86 は Move Safely 2 固有（On Safety / Prepare / Commence / Push out /
Add object / Keep in obstacle / Set Distance / Release）である。拡張の同一性は拡張レコードの
handle で決まる。veterok の Move Safely 2 は handle 5（オブジェクト型 37 = 32 + 5）で、
プロジェクトの拡張一覧の並び順（先頭から 5 番目、handle 4 は欠番）ではない点に注意する。
固有側はすべて実行系に実装した（37:85 Set Distance は追加ラウンド、下記）。

`Platformer Engine.mfa` は 7 行中 3 行（ALWAYS → CDISPLAY、X 座標比較 → SETX の 2 行）が実行可能で、
条件 7/7・アクション 7/7 に意味を実装した。式に現れる `-3:11`（フレームの仮想幅）と `-3:12`
（仮想高さ）はシステム式として実行時に評価する。残りの行は REMARK。`Template.mfa` にはイベントが無い。

## グローバルイベント（CGlobalEvents）

プロジェクト全体のイベントは、フレームのイベントと同じ CEvent / EventObject で書かれるが、
置き場所とタグが違う。グローバル値・文字列の直後に `UInt32 サイズ` があり、その範囲が
1 つのプログラム。サイズ 0 ならプログラムなし。バイト列の先頭はフレームと違って版情報の
4 バイトがなく、タグは逆順（`Evts` → `STVE`、`EvOb` → `SJBO`、`Rems` → `SMER`、
`HEAD` → `DAEH`）になる。`veterok.mfa` の 959 バイトで確認したブロックは
`KLBE`（4 B、データなし）→ `DAEH`（UInt16 × 2 + UInt32 flags）→ `STVE`（UInt32 サイズ +
CEvent 列）→ `SJBO`（UInt32 件数 + EventObject 列）→ `!DNE`。CEvent と EventObject の
フィールドはフレーム側と同一で、`SJBO` の ObjectType 2（ショートカット）は 4 バイトの
アイコンコードの後にアイコンバッファが続く。

`veterok.mfa` の実測:

- イベント 1 件。条件は `-3:-1`（START）、アクションは `34:83` / `34:84`（Window Control、
  TypeName `LTCW`、拡張 handle 2）の 2 件。どちらも式で幅・高さを計算し、実行行は 1 / 1。
- `SJBO` は 1 件。Handle 0、ObjectType 2、ItemType 34、名前「ウィンドウコントロール」。
- `Platformer Engine.mfa` / `Template.mfa` はサイズ 0。

条件・アクションの `ObjectInfo` はグローバルの `SJBO` ハンドルを指す。フレームの `EvOb`
ハンドルではない。`veterok` ではフレーム 0 の `EvOb` ハンドル 3 が同じ Window Control を
指すが、グローバル側はハンドル 0。ターゲットの解決規則:

- ObjectType 2（ショートカット）: 全フレームから `ItemType` と `Name` が一致する
  オブジェクト定義を集める。型は一致するが名前が違う、またはその逆は対象にしない。
- ObjectType 3（qualifier / グループ）: 全フレームから `ItemType` が一致し、クオリファイア
  スロットに `SystemQualifier` を含むオブジェクト定義を集める。
- 上記の集合は `qualifier:<合成 id>` の target group にする。合成 id はフレームの qualifier
  handle と衝突しないよう、全フレームの最大 handle + 1 から採番する。

IR は `ProjectIR.globalEvents` に `events` / `eventObjects` / `eventQualifiers` を持つ。
各条件・アクション・式・位置・CREATE はフレーム側と同じフィールドへ、ターゲットを
`targetDefinitionIds` / `targetQualifierId`（位置は `parent*`）として展開する。実行 JSON では
グローバルプログラムを 1 回コンパイルし、各フレームのプログラムの**末尾**（フレームイベント
の後）に追加する。グローバル側のグループ id は `0x40000000` を足し、フレームのグループと
混ぜない。フレームにフレームイベントが無くても、実行可能なグローバルイベントがあればその
フレームに `EventRuntime` を付ける。`report/events.json` には `global` 節を追加し、条件・
アクションの意味はフレームと同じ `semantics.ts` で判定する。未対応は `W_EVENT_*` を
`sourceId=global` で出す。生ブロックは `game/custom/events/global.bin` に保存する。

合成 MFU2 の `synthetic-global-events` 受入ケースは、グローバル値/文字列・入力・Window
Control・Clickteam Movement Controller の距離式を含む 1 行を Godot で実行し、値と実行時
要求を確認している。`global-persistence` ケースでは GOLEVEL で実際にフレームを切り替え、
移動先でもグローバル値が保持されることを確認している。veterok のグローバル 1 行も
実行できる（実行行 1 / 1、条件 1 / 1、アクション 2 / 2）。

### グローバル状態の保存先

グローバル値・文字列、プレイヤー操作、入力マスク、プレイヤー名は、各フレームの
`EventRuntime` ではなく `game/runtime/app_state.gd` の static 変数に置く。GDScript の
static 変数は `change_scene_to_file` をまたいで残るため、フレームを切り替えても状態が消えない。
`EventRuntime._ready` は初回だけ初期値で埋め、2 フレーム目以降は既存の値を使う。
`get_runtime_info()` は `globals` のほか、`inputEnabled` / `playerNames` / `playerControls` /
`windowRequests` を返す。

### メニューバーと振る舞い

プロジェクトのメニューバーは `CMenuBar`（ヘッダー 20 バイト + 項目 + アクセラレータ）を読み、
`MenuBarRecord` → `ProjectIR.menu` → `report/menu.json` に出す。項目はフラグ、必要なら id、
NUL 終端の UTF-16LE 名、子項目を持つ。`Parent` フラグ（0x0010）が無い項目だけが id を持ち、
`Footer`（0x0080）で兄弟列の終端を示す。追加ラウンドで `CMenuItem` の
Disabled（0x0001）と Checked（0x0008）を読み、ビルドが各フレームに
`MenuLayer` / `MenuBar` とトップレベルごとの `PopupMenu` を出すようにした。
`runtime/menu_runtime.gd` が `custom/ui/menu.json` からタイトル・項目・区切り線・サブメニュー・
初期 disabled/checked・アクセラレータを構築し、`MENUSELECTED`（トリガー）/
`MENUCHECKED` / `MENUENABLED` / `MENUVISIBLE` と `MENUACTIVATE` / `MENUDEACTIVATE` /
`MENUCHECK` / `MENUNCHECK` / `MENUSHOW` / `MENUHIDE` / `SENDMENUCMD` を実行する。
`CAccel` は WinAPI の fVirt（0x01 仮想キー、0x04 Shift、0x08 Ctrl、0x10 Alt。0x80 は未文書化で
無視）として Godot の `Key` に写す。メニュー状態は `app_state.gd` の static 変数に置き、
フレームをまたいで保持する。パース済みメニューに無い id は対象未解決として
`W_EVENT_CONDITION_UNSUPPORTED` / `W_EVENT_ACTION_UNSUPPORTED`（理由 `target`）に残す。
`CMenuImage` の画像は画像バンクから復号して PNG アセットにし、`report/menu.json` に
`assetId` を出す。画像 id がメニューコマンド id と一致する場合だけ項目アイコンを設定する。
実サンプルは id 0xFFFE のためコマンドに一致せず、`W_UNSUPPORTED_ELEMENT`（`menu-images`）を
残す。トップレベルのニーモニックは `menu.json` に出し、`MenuLayer` の Alt+文字で開く。

オブジェクトの COICommon の behavior blob が `KLBE` / `EBLK` で始まる場合は、グローバル
イベントと同じ CEvent リーダーで読み、`ProjectIR.behaviours` と `report/events.json` の
`behaviours` に名前・イベント数・条件/アクション数・イベントオブジェクト数・タグ・truncated・
stats・unsupported・events を出す。生データは `game/custom/events/behaviours/NNNN.bin` に
保存し、`rawPath` も報告する。各 `SJBO` の Flags bit 0（0x0001）は「このオブジェクト」を
表し、保存された名前が古くても所有者定義へ解決する（実例: veterok の `GR_Giblet` の自己消滅は
名前が `GR_16blood`）。所有者フレーム内で ObjectType 1 はフレームハンドル、3 は qualifier、
2 は ItemType と Name の一致で対象を解決し、複数一致は合成 target group にする。実行 JSON に
`{ ownerDefinitionId, name, program }` を出し、`EventRuntime` はフレーム/グローバルプログラムの
後に所有者インスタンスごとに 1 回実行する。振る舞い内のグループ id は
`0x20000000 + index * 0x10000` で分離し、振る舞いの qualifier はフレームの後、グローバルは
振る舞いの後に採番する。`eventsRead` が false のプログラムは生データを保存し
`W_UNSUPPORTED_ELEMENT`（`behaviour-events-not-read`）にする。STVE を読めていれば、
後続の `SPRG` / `NJBO` / `TYAL` で `truncated` になってもイベントは実行する。
veterok は 16 件（全件イベントプログラム付き、41 行中 25 行が実行可能）、Platformer Engine は
9 件（全件付き、139 行中 44 行が実行可能）を読む。振る舞いの条件・アクションは両サンプルとも
全件に意味がある。

未対応・制限:

- `SPRG` / `NJBO` / `TYAL` はエディタ用で、サイズが未文書化のため中身は読まない。ただし
  宣言長の中で `!DNE` 終端を探し、見つかればイベントを保持したまま `truncated` にしない。
  終端が無い場合だけ `truncated` にする。veterok / Platformer の振る舞いはすべて非 truncated。
- 拡張オブジェクト内の振る舞い用 `KLBE` ブロックは所有者インスタンスごとに実行する
  （veterok のフレーム内に 16 個ある）。`eventsRead` が false のプログラムだけを
  `behaviour-events-not-read` にする。
- 振る舞いのイベント実行順はフレーム/グローバルの後。所有者の複数インスタンスがある場合、
  所有者参照を持たない行もインスタンスごとに実行する。Fusion 本体の実行順とは照合していない。
- `CMenuImage` の画像ハンドルは復号して PNG アセットにし、`report/menu.json` に `assetId` を出す。
  画像 id がメニューコマンド id と一致する場合だけ項目アイコンを設定する。実サンプルは id 0xFFFE で
  どのコマンドにも一致しないため、`W_UNSUPPORTED_ELEMENT`（`menu-images`）は残る。
- トップレベルの Alt+ニーモニックは `menu.json` の `mnemonic` に出し、`MenuLayer` の
  `open_menu_by_mnemonic()` で開ける。Godot 受入はこのメソッドとメニューアイコンの有無を比較する。
  実際の Alt+キー入力イベントの注入は自動化していない。
- 旧 MMF2 のメニュー名は ANSI として読み、失敗したら UTF-16 を 1 回試す。合成 MMF2 で確認したが、
  メニューを持つ実 MMF2 サンプルは無い。
- ObjectType 2 の照合は `ItemType` と `Name`。同名・同型が 1 フレームに複数ある場合は
  全部を対象にする。Fusion 内部の実際のキーは公開資料では確認できていない。振る舞いでは
  同じショートカットでも Flags bit 0（0x0001）を「このオブジェクト」として優先する。
- 実行順はフレームイベントの後。Fusion 本体との突き合わせはしていない。
- フレームの「グローバルイベントを実行しない」フラグ（0x0400、NoGlobalEvents）は
  `FrameIR.excludesGlobalEvents` として適用し、`report/events.json` にも出す。
- 34:83 / 34:84（Window Control の幅・高さ）は対応した。その他の Window Control アクションは
  未対応。

## 追加ラウンド（スコア/ライフ・Q&A・フレーム遷移・入力）

このラウンド時点の veterok のイベント対応数は **251 / 342 行、条件 884 / 884、アクション 690 / 691**
で、2:33 の 38:135 が唯一の未対応として残っていた（38:135 と 34:83 / 34:84 は次の追加ラウンドで
対応した。現在の値は上記「実測」を参照）。以下の機能は 3 サンプルには出現せず（スコア/ライフの
システムアクション、Q&A のイベント、カーソルアクション、プレイヤー操作条件）、
合成フィクスチャと追加したテストで検証した。

対応したもの:

- スコア/ライフ: `-7:0` SETSCORE / `-7:4` ADDSCORE / `-7:6` SUBSCORE / `-7:1` SETLIVES /
  `-7:5` ADDLIVES / `-7:7` SUBLIVES。値は式（code 22）で、フレーム内の `score` / `lives` Label の
  カウンター状態と文字列を更新する。
- Q&A: 回答クリックで `qequal` → `qexact` / `qfalse` の順にトリガーし、`4:-81` QEXACT /
  `4:-82` QFALSE / `4:-83` QEQUAL を実行する。回答段落の正解フラグ（0x0100）と回答ごとの
  フラグを読む。`4:80` ASK QUESTION は code 9 の CREATE から Q&A を位置付きで生成する。
- カーソル: `-6:0` HIDECURSOR / `-6:1` SHOWCURSOR を Godot のマウスモードへ。
- フレーム遷移: フレームの `hasFadeIn` / `hasFadeOut` の CTransition を読み、`duration`（ms）・
  `flags`・色・モジュール名/ID を IR に載せる。Godot では `FrameFx` の全画面 ColorRect を
  指定時間でフェードする近似にし、`W_APPROXIMATE`（`frame-transition-color-fade`）を出す。
  形状は再現しない。`GOLEVEL` / `RESTARTLEVEL` は現在フレームのフェードアウトを待って
  シーンを切り替え、移動先フレームのフェードインはそのフレームの `FrameFx` が再生する。
- ウィンドウタイトル: フレームフラグ 0x0008 のとき `FrameFx` がフレーム名をウィンドウタイトルに
  設定する。プロジェクト名は従来どおり `project.godot` の `config/name`。
- プレイヤー操作: `CPlayerCtrl`（control type とキー配列）を読み、IR と実行 JSON に
  `playerControls` として載せる。`JOYPRESSED` / `JOYPUSHED` は keyboard（type 5）なら
  8 キーを up/down/left/right/button1..4 のビットに、ジョイスティックなら物理パッドの
  同じビットに割り当てる。Fusion のビット順（up=1, down=2, left=4, right=8）に合わせた。
- 読み取り: `Q&A` の回答段落ごとのフラグ、`CPlayerCtrl`、フレームの `CTransition` を追加。
  `veterok.mfa` のフレーム 4 は fade-in（module 名/ID は空、1010 ms、flags 1、色 0,0,0,0）を
  持つ。Platformer Engine と Template のフレームはフラグ 0x68 で、そのうち 0x0008 が
  ウィンドウタイトル表示。プレイヤー操作は 4 人分、キーは 16 個（実行時は先頭 8 個）読める。

未対応・近似:

- `38:135` はこのラウンドでは未対応だったが、次の追加ラウンドで公式式ツリーから
  `DistObjects` と同定し、実装した。
- Q&A の質問中の一時停止（Fusion の pause/resume）は行わず、他のイベントも動き続ける。
  Q&A のボタンの見た目（レリーフ・回答側の配置フラグ）は再現しない。
- フレーム遷移は形状（ディゾルブ・ボックスなど）を ColorRect のフェードで近似する。
- スコア/ライフはフレーム内の Label を更新するだけで、フレームをまたいだ値の保持と
  プレイヤー別スコアは未対応。
- プレイヤー操作は `JOYPUSHED` / `JOYPRESSED` にだけ反映する。Fusion の内蔵移動エンジン
  （プラットフォーム等）は未実装なので、オブジェクトの移動には使われない。

## 追加ラウンド（Window Control・入力・CMC・NoGlobalEvents）

最終状態は veterok で **252 / 342 行（73.7%）、条件 884 / 884、アクション 691 / 691**。
残る 90 行は REMARK コメント 58 と GROUP/ENDGROUP 32 で、未対応 ID は無い。グローバル
イベントも 1 行・2 アクションとも実行できる。追加したもの:

- グローバル値/文字列の書き換え: `-1:3` / `-1:4` / `-1:5`、`-1:27`〜`-1:38`、`-1:19`。
  short（code 49）は 0 始まり、式（code 52 / 59）は 1 始まり。
- Window Control: 34:83 Set Width / 34:84 Set Height と数値式 34:82〜34:94。
  ヘッドレスでは `DisplayServer.window_set_size` が効かないため、要求を
  `windowRequests` に残す。`adjust frame size` は未解釈。
- プレイヤー入力: `-7:2` / `-7:3` / `-7:8` / `-7:9` / `-7:10`。入力マスク・control type・
  キー・プレイヤー名を実行時に更新する。
- Clickteam Movement Controller: `38:135` を `DistObjects(fixed1, fixed2)` と同定し、
  2 オブジェクトの原点間距離を返す。移動エンジンは未対応。
- NoGlobalEvents（フレームフラグ 0x0400）を `FrameIR.excludesGlobalEvents` として適用。
- グローバル値/文字列・プレイヤー操作・入力マスク・プレイヤー名を
  `game/runtime/app_state.gd` の static 変数に置き、GOLEVEL でフレームを切り替えても保持する。
  `global-persistence` 受入ケースで実際に GOLEVEL を実行して確認した。
- `get_runtime_info()` に `inputEnabled` / `playerNames` / `windowRequests` を追加。
  受入の `verify_events.gd` は `--allow-scene-switch` で `current_scene` を設定し、フレーム
  切替後のランタイムを読む。

検証: `npm run typecheck`、`npm run test`（225 件）、`npm run build`、`npm run check:dist`、
`npx playwright test`（14 件）、Godot 受入は合成 7 件 + 実ファイル 3 本（veterok /
Platformer Engine / Template）がすべて PASS。

## 残っている作業

1. 背景衝突の一般化: クイック背景・画像のない障害物の形状化、Fusion のレイヤー 0 固定マスクと
   背景スプライトの区別、回転/拡大/透明色キー、`2:-13` の no-repeat、Active 同士の画像マスク。
2. 未実装の拡張式。Window Control のタイトル変更アクション、Clickteam Movement Controller の
   移動エンジン、Ini の自動保存設定など。38:135 は `DistObjects` として実装済み。
3. グループ選択と個別定義選択の混在時の厳密な選択規則、スロットに現れない組み込み qualifier。
4. Move Safely 2 の `37:85` Set Distance は追加ラウンドで実装済み。プレイヤー別スコア/ライフは
   フレーム内オブジェクトのフィルタまで実装したが、フレームをまたぐアプリ全体の値は未対応。
5. SETPOS/CREATE の親選択が複数の場合のペアリング、フレーム・レイヤー境界のスクロール制約。
6. アルテラブルフラグの初期値、インスタンスごとの初期アルテラブル値、カウンターの表示書式。
7. ジョイスティックとキーの実機・プラットフォーム差の確認。
8. グローバルイベント/振る舞いのエディタ用 `SPRG` / `NJBO` / `TYAL` の中身（`!DNE` までは
   スキップ済み）、`CMenuImage` の id 0xFFFE の意味、メニューを持つ実 MMF2 サンプルでの ANSI
   メニュー、実ファイルでの Ini / 拡張アクションの突き合わせ。


## 追加ラウンド（振る舞いの残件・拡張・メニュー画像・ANSI）

このラウンドで振る舞いの実行可能行は veterok **25 / 41**、Platformer Engine **44 / 139** に
増えた。未対応だった条件 `2:-36`（Compare alterable string）と `-3:-4`（QUITAPPLICATION）、
アクション `-1:22`（外部プログラム）、`2:31` の拡張式、`2:37`（フラグ反転）、`2:88`（角度）、
`32:24`（拡張 Destroy）、`32:80` / `32:81` / `32:85` / `32:86`（Ini）、`33:101`（The Big Box）、
`3:2` / `3:3`（Text の X/Y）、`3:56`（文字色）、`3:88`（文字設定）を実装した。
条件 `2:-36` の作成式 `GetCommandItem("L")` は Android ランタイムと同じく空文字を返す。

拡張オブジェクトの対応:

| 型 | 名前 / ファイル | 追加したもの |
|---|---|---|
| 32 | Ini / `kcini.mfx` | 32:80 / 81 / 85 / 86、式 32:80 |
| 33 | The Big Box / `bigbox.mfx` | 33:101（拡張 index 21 = Kill process。要求を記録） |
| 34 | Window Control / `kcwctrl.mfx` | 式 6 / 9 / 10 |
| 38 | Clickteam Movement Controller | 既存の 38:135 |

実行環境の制限:

- `-1:22` と `33:101` は外部プロセスを起動・終了する要求を `externalRequests` に記録するだけで、
  ゲームでは実行しない。この 2 アクションを含む行には `W_EVENT_ACTION_APPROXIMATE` を出す。
- Ini のファイルは `user://` に読み書きする近似で、Fusion のアプリ相対パスとは異なる。
- `2:88` は Node2D の回転で近似し、ホットスポット回転やアンチエイリアスは再現しない。
- Text の `3:2` / `3:3` / `3:56` / `3:88` は Godot の Label と Node2D に対して実行する。
  Fusion のテキスト整形（段落・行間・レリーフ）は再現しない。幅/高さ式 `3:40` / `3:41` は
  定義のボックス幅/高さを返し、実行時の文字列から測った値ではない。

受入:

- 合成ケース `synthetic-extension-events` を追加し、Ini の値→変数、文字列比較、QUITAPPLICATION、
  Text の文字列・色・位置、フラグ反転、角度、プレイヤー別スコア、外部プロセス要求、Ini の破棄を
  Godot 上で確認した。
- `synthetic-menu-behaviour` にメニュー画像（id 1010）とトップレベルの Alt ニーモニック確認を追加。
  `verify_scene.gd` は `CMenuImage` 由来の項目アイコン、メニューのニーモニック一覧、
  `get_mnemonic_map()` の内容を比較する。`verify_events.gd` は終了トリガーを呼び、
  `request_quit_trigger()` の結果を比較する。
