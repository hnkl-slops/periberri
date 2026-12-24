# PeriBerri の設計

PeriBerri は、TypeScript でゲームを作るためのエンジンと、そのエディタです。
この文書は、今の実装の設計をまとめたものです。
動かない物や未接続の物は、各章の「制限」と最後の章に書きます。

最初の設計と当時の計画は、次の文書に残しています。

```text
researches/2026-12-20-pelican-engine-design.md
```

パッケージごとの使い方は、それぞれの `README.md` にあります。

## 目次

1. [設計の方針](#1-設計の方針)
2. [全体の構成](#2-全体の構成)
3. [ゲームが起動して1フレーム進むまで](#3-ゲームが起動して1フレーム進むまで)
4. [コア](#4-コア)
5. [HAL](#5-hal)
6. [描画](#6-描画)
7. [ゲーム内UI](#7-ゲーム内ui)
8. [アセットとビルド](#8-アセットとビルド)
9. [台本とノベル](#9-台本とノベル)
10. [オーディオ](#10-オーディオ)
11. [通信](#11-通信)
12. [レベルとAI](#12-レベルとai)
13. [任意の拡張](#13-任意の拡張)
14. [ゲームのプロジェクト](#14-ゲームのプロジェクト)
15. [Webへの出力](#15-webへの出力)
16. [ネイティブへの出力](#16-ネイティブへの出力)
17. [PeriBerri Studio](#17-periberri-studio)
18. [Studio の配布](#18-studio-の配布)
19. [Rust のクレート](#19-rust-のクレート)
20. [開発の仕組み](#20-開発の仕組み)
21. [未実装と未確認](#21-未実装と未確認)

---

## 1. 設計の方針

**1つの TypeScript のコードを、ブラウザとネイティブの両方で動かします。**
ブラウザでは WebGPU で描きます。
ネイティブでは Perry が TypeScript を AOT コンパイルし、`wgpu` で描きます。

**OS とブラウザの違いは HAL に閉じ込めます。**
ゲームとエンジンは `@periberri/hal` のインターフェースだけを使います。
canvas と HAL を作るのはゲームではなく、ゲームを動かす側です。

**ゲームの状態は1つの `WorldStore` に置きます。**
セーブ、シーンの退避、同期用のスナップショット、Studio の World State は、どれも同じ状態を読みます。

**毎フレームの処理でオブジェクトを作りません。**
表の列は TypedArray です。
ビヘイビアは、使い回す1つのカーソルを通して行を読み書きします。
`Proxy` は使いません。

**ジャンルの事情をエンジンに持ち込みません。**
`@periberri/core` には「アイテム」や「好感度」のような概念がありません。
ノベルの部品は `@periberri/novel` に分かれています。

**Three.js や DOM の互換層は作りません。**
描画は WGSL で書きます。
ゲーム内UIも `GpuDevice` で描けます。

---

## 2. 全体の構成

### 2.1 リポジトリ

| フォルダ | 役割 |
| :-- | :-- |
| `pkgs/` | エンジンのパッケージ、Studio、サイト |
| `examples/` | エンジンを使うゲームのプロジェクト |
| `native/` | OS につなぐ Rust のクレート |
| `researches/` | 設計と調査の記録 |

`pkgs/*` と `examples/*` は pnpm の workspace です。
`native/` は独立した Cargo の workspace です。

### 2.2 層

```mermaid
flowchart TB
    Game["ゲームのプロジェクト"]

    subgraph Kits["上位の部品と拡張"]
        Novel["novel"]
        Platform["platform"]
        Addons["addons-gltf / addons-vrm"]
    end

    subgraph Subsystems["サブシステム"]
        Render["render"]
        Gui["gui"]
        Audio["audio"]
        Dialogue["dialogue"]
        Level["level"]
        AI["ai"]
    end

    subgraph Base["土台"]
        Core["core"]
        Net["net"]
        Asset["asset"]
    end

    HAL["hal"]

    subgraph Backends["HAL の実装"]
        Web["web: WebGPU / Web Audio / DOM"]
        Native["native: wgpu / winit"]
        Headless["Headless: テスト用"]
    end

    Game --> Kits
    Game --> Subsystems
    Kits --> Subsystems
    Subsystems --> Base
    Base --> HAL
    Web -. 実装 .-> HAL
    Native -. 実装 .-> HAL
    Headless -. 実装 .-> HAL
```

`@periberri/builder` はビルドの時だけ使います。
`@periberri/testing` はテストの時だけ使います。
`app`、`website` は React のアプリで、エンジンの一部ではありません。

### 2.3 パッケージの依存

| パッケージ | 役割 | 依存する `@periberri/*` |
| :-- | :-- | :-- |
| `fetch` | Fetch Standard のクラス | なし |
| `hal` | プラットフォームの差を隠すインターフェースと実装 | `fetch` |
| `asset` | `.pak` の読み書き、暗号化、PNG のデコード | なし |
| `net` | バイナリのコーデック、部屋、シグナリング | `hal` |
| `core` | 状態、シーン、ビヘイビア、入力、ループ、数学 | `net` `hal` |
| `render` | 2D と 3D の描画 | `core` `hal` `asset` |
| `gui` | ゲーム内UI | `core` `hal` `render` |
| `audio` | 音の合成とミキサー | `core` `hal` `asset` |
| `dialogue` | `.pbtalk` のコンパイラ、実行、言語サービス | `asset` `core` |
| `level` | レベルのデータ、地形、ナビ | `core` `net` |
| `ai` | 自律するエージェント | `core` `net` `hal` `level` |
| `novel` | ノベルの部品 | `core` `net` `render` `gui` `dialogue` `audio` |
| `platform` | 配信基盤の抽象 | `hal` `core` |
| `addons-gltf` | GLB の解析 | なし |
| `addons-vrm` | VRM のキャラクター | `addons-gltf` `asset` `render` |
| `builder` | アセットのビルド | `asset` `core` `dialogue` |
| `testing` | テストの中でゲームを動かす部品 | `core` `hal` `gui` `builder` |
| `app` | PeriBerri Studio | `asset` `builder` `core` `dialogue` `level` |

`core` が `net` に依存するのは、セーブとスナップショットが `net` のコーデックを使うからです。

### 2.4 パッケージにビルド工程はない

各 `package.json` の `exports` は、`src/` の `.ts` を直接指します。
import には拡張子 `.ts` を付けます。
Vite、Vitest、Perry、Node.js が、同じソースをそれぞれの方法で読みます。

---

## 3. ゲームが起動して1フレーム進むまで

### 3.1 `defineGame` と実行側

ゲームの入口は `export default defineGame({...})` です。
`defineGame` は `GameApp` を返すだけで、まだ何も動かしません。

実行側は次の3つです。

| 実行側 | HAL を作る関数 |
| :-- | :-- |
| Studio のプレビュー | `createWebHal` |
| Web バンドル | `createWebHal` |
| ネイティブの実行ファイル | `createNativeHal` |

どの実行側も、次の手順でゲームを起動します。

1. プロジェクトのシーンとプレハブを `app.loadScenes` に渡します。
2. 描画面と HAL を用意します。
3. `app.run(hal)` を呼びます。
4. `run` が `entryScene` のシーンを開きます。
5. `run` が `onInit` を1度だけ呼びます。
6. `hal.window.startLoop` が毎フレーム `app.stepFrame` を呼びます。

手順1と2は、ネイティブでは逆の順番です。
どちらも `run` の前に終わるので、ゲームから見た動きは同じです。

### 3.2 描画

ゲームは `hal.gpu` だけで描きます。
実行側が `GpuDevice` を開いて渡すので、同じコードがブラウザとネイティブの両方で動きます。
図形や文字を直接描くゲームは、`@periberri/gui` の `GpuCanvas` を使います。

### 3.3 1フレームの順番

```mermaid
sequenceDiagram
    participant W as WindowSurface
    participant A as GameApp
    participant I as InputDevice
    participant S as WorldStore
    participant G as ゲーム

    W->>A: フレームの時刻
    A->>I: poll
    A->>A: ActionMapStack を更新
    loop 固定 tick が 0 回以上
        A->>S: advanceTick
        A->>S: ビヘイビアを配列の順に実行
        A->>G: onFixedTick
        A->>S: propagateTransforms
    end
    A->>G: onRender
    A->>W: gpu.present
    A->>I: endFrame
```

`PlatformService` を渡した時は、入力を読む前にそのコールバックも処理します。

`FixedLoop` の既定値は次の通りです。

| 項目 | 既定値 | 目的 |
| :-- | :-- | :-- |
| `hz` | 60 | 固定 tick の頻度 |
| `maxSubSteps` | 5 | 1フレームで進める tick の上限 |
| `maxFrameDt` | 0.25 秒 | 長く止まった後の飛びを抑える |

上限まで進めても1 tick より長い時間が余ったら、余りを捨てます。
`onRender` は、tick の間のどこにいるかを表す `alpha` を受け取ります。
ゲームはこの値で動きを補間できます。

### 3.4 一時停止とコマ送り

`app.paused` が真の間も描画は続きます。
この時 `stepFrame` に渡る時間は 0 で、固定 tick は進みません。
Studio の一時停止はこの値を変えます。
Studio のコマ送りは `app.stepFrame` を1度だけ呼びます。

---

## 4. コア

### 4.1 `WorldStore`

状態の置き方は2種類です。

| 種類 | 定義 | 使い道 |
| :-- | :-- | :-- |
| Resource | `defineResource` | 世界に1つだけの値 |
| Table | `defineTable` | エンティティごとに1行を持つ値 |

列の型は `f32`、`f64`、`i32`、`u32`、`bool`、`str`、`entity` です。
数の列は TypedArray です。
文字列の列は配列です。

表は、行番号とエンティティIDを結ぶ索引を持ちます。
変更は tick の番号で記録します。
`changedTick` を前回の値と比べると、表が変わったかがわかります。

### 4.2 寿命と同期

Resource と Table には、寿命と同期の設定を付けます。

| `lifetime` | 残る範囲 |
| :-- | :-- |
| `ephemeral` | 作業用。保存しない |
| `scene` | シーンの間 |
| `session` | 1回のプレイ。セーブデータに入る |
| `profile` | プレイをまたぐ。既読や設定など |

`sync` は `local` か `replicated` です。
`isPrivate` を付けた状態は、保存と退避の対象から外れます。

| 操作 | 関数 | 対象 |
| :-- | :-- | :-- |
| セーブとロード | `saveLifetime` `loadLifetime` | `session` か `profile` |
| シーンの退避と復帰 | `hibernateScene` `wakeScene` | `scene` |
| シーンの破棄 | `unloadScene` | `scene` と `ephemeral` |
| 同期用の書き出しと反映 | `saveReplicatedSnapshot` `applyReplicatedSnapshot` | `replicated` |
| 試し実行のための複製 | `fork` | `profile` 以外を写す。`profile` は既定では読み取り専用で共有する |

保存の形式は `.psav` です。
中の表と列は名前で対応させます。
後から足した列には既定値が入ります。
消した列は読み飛ばします。

行は、保存した時のエンティティIDで戻ります。
シーンのエンティティは開くたびに新しいIDになるので、保存したIDが別の物に使われている事があります。
その寿命の行だけを持っていたエンティティは、IDがぶつかると新しいIDに移ります。
セーブの中の `entity` の列も、移った先を指します。
シーンのエンティティに付いた `session` の行は、同じIDのエンティティに戻ります。
データの破損は CRC32 で見つけます。

### 4.3 `SceneArena`

`scene` と `ephemeral` の数の列は、`SceneArena` のページから切り出します。
シーンを破棄すると、ページの先頭に戻して使い回します。
シーンの切り替えのたびに大きな `ArrayBuffer` を作り直さないためです。

標準のページは 256 KiB です。
破棄した後も標準のページを4枚まで残します。

### 4.4 ビヘイビア

`defineBehavior` は、状態の表と、それを動かす関数の組です。
エンティティに付けると、状態の表に1行が増えます。
エンティティごとのクラスのインスタンスはありません。

| 項目 | 内容 |
| :-- | :-- |
| `state` | 状態の列。`defineTable` で作った表も渡せる |
| `scratch` | 保存しない作業用の列 |
| `use` | 同じエンティティに必要なほかの表 |
| `onMount` | シーンを組み立てた後に1度呼ぶ |
| `onEach` | 固定 tick ごとに各行で呼ぶ |
| `onTickBatch` | 固定 tick ごとに表全体で1度呼ぶ |
| `onInteract` `onOverlap` | ゲームが `interact` や `overlap` を呼んだ時に動く |

`Transform` は、どのビヘイビアでも必須です。
`use` の表が足りないエンティティには付けられません。
状態の表の寿命は、指定がなければ `session` です。

ビヘイビアは `defineGame` に渡した配列の順に動きます。
順番を自動で決める仕組みはありません。

表の1行を普通のオブジェクトのように読み書きする時は、`bindRow` を使います。
Resource には `bindResource` を使います。

### 4.5 プロシージャ

`defineProcedure` は、名前で呼び出せる関数です。
シーンは `onEnter` でプロシージャを呼べます。
`ProcedureRegistry` が名前を整数のIDに対応させます。

### 4.6 シーンとプレハブ

シーンは `.scene.yaml` です。
プレハブは `.prefab.yaml` です。
どちらもコードを含まない、ただのデータです。

| シーンの項目 | エンジンの扱い |
| :-- | :-- |
| `id` | シーンの名前 |
| `entities` | エンティティとして作る |
| `onEnter` | 組み立てた後にプロシージャを呼ぶ |
| `ui` | `MountedScene` に入れて渡す。`@periberri/gui` の `SceneUi` が画面に出す |

エンティティは、名前、親、プレハブ、`transform`、`components`、`behaviors` を持ちます。
プレハブを使うエンティティは、値の一部だけを上書きできます。
`enabled: false` のエンティティは、子ごと作られません。

`mountScene` は次の順でシーンを組み立てます。

1. プレハブを展開し、内容を検査します。
2. エンティティと `Transform` を作ります。
3. 親子関係を `Hierarchy` に入れます。
4. コンポーネントの行を入れます。
5. ビヘイビアを付けます。
6. `onMount` を呼びます。
7. `onEnter` のプロシージャを呼びます。

知らない名前や型の合わない値があると、何も作らずにエラーになります。
シーンで使える表とビヘイビアは、`defineGame` の `tables` と `behaviors` に渡した物です。

`app.openScene` は、今のシーンのエンティティを消してから次のシーンを開きます。
この時 `unloadScene` は呼びません。
そのため、ゲームが自分で足したエンティティは残ります。

### 4.7 座標と親子

`Transform` はローカルの位置、回転、拡大率です。
回転の単位はラジアンです。
`Hierarchy` は親と深さを持つ平らな表です。
`propagateTransforms` は、深さの順に1度だけたどって世界行列を作ります。

`socketId` は保存されますが、座標の計算には使われません。

### 4.8 入力

`ActionMapStack` は、キーやボタンを「撃つ」「決定」のような論理アクションに変えます。
`InputContext` を優先度の順に積みます。
上の Context が使った入力は、下の Context に届きません。
`consumeAll` を付けた Context は、下に何も通しません。
メニューを開いた時は、Context を1つ積めばゲームの操作を止められます。

短い押下も取りこぼしません。
フレームの間に押してすぐ離したキーも、押した事として数えます。

画面の上のスティックとボタンは、`actions.touch` の `TouchControls` が扱います。
それぞれが、キーやゲームパッドの代わりになります。
そのため、割り当てを書き換えずに指で遊べます。
`TouchControls` は見た目を持ちません。
ゲームが `states` を受け取って描きます。

### 4.9 そのほか

- `BoxIndex` は、箱とレイの交差を速く調べる空間の索引です。
- `Rng` は、シードから同じ列を作る乱数です。
- 数学の関数は、結果を引数の `Float32Array` に書き込みます。

---

## 5. HAL

### 5.1 インターフェース

`HalBundle` は、次の物を1つにまとめます。

| 名前 | 型 | 役割 |
| :-- | :-- | :-- |
| `gpu` | `GpuDevice` | WebGPU に近い形の描画 |
| `window` | `WindowSurface` | 大きさ、タイトル、全画面、フレームのループ |
| `input` | `InputDevice` | キー、マウス、タッチ、ゲームパッド |
| `audio` | `AudioSink` | 音を計算して鳴らす出力 |
| `net` | `NetTransport` | HTTP、WebSocket、ピア接続 |
| `storage` | `AssetStorage` | ファイルの読み書き |
| `createWorkerPool` | `WorkerPool` | `ArrayBuffer` を往復させる仕事の口 |

`GpuDevice` のバッファやテクスチャは、番号のハンドルで表します。
JavaScript のオブジェクトを FFI の向こうに渡さずに済むからです。

### 5.2 実装の対応

| 機能 | Web | ネイティブ |
| :-- | :-- | :-- |
| 描画 | WebGPU | `periberri-wgpu` |
| 窓 | canvas | winit。iOS は UIKit |
| キーとマウス | あり | あり |
| ゲームパッド | あり | 届かない |
| タッチ | あり | iOS だけ |
| 音 | Web Audio API | `periberri-audio` |
| HTTP | `fetch` | `periberri-fetch` |
| WebSocket | あり | `periberri-fetch` |
| ピア接続 | WebRTC | なし |
| 保存 | IndexedDB | ファイル |

`createNativeHal` は、FFI の関数を渡された時だけネイティブの実装を使います。
渡されない時は `Headless*` の実装に切り替わります。

`Headless*` は、画面も音もない実装です。
テストは `HeadlessGpuDevice` に記録された命令を調べます。
`HeadlessGpuDevice` は、破棄した物や、パイプラインとレイアウトの合わない bind group を使う命令を送信した時に例外を投げます。

### 5.3 `WorkerPool`

どの `createWorkerPool` も、今は `InlineWorkerPool` を返します。
これは呼び出したスレッドで仕事をします。
`WebWorkerPool` は本物の Web Worker に仕事を渡します。
使う時は、ゲームが自分で作って Worker のスクリプトを渡します。

### 5.4 ゲームが使えるグローバル

ゲームが触れるのは、全ての環境にある物だけです。
JavaScript 自体の機能のほかは、`console`、`performance`、`setTimeout`、`TextEncoder`、`URL`、`crypto` などです。
ブラウザの `document` や `localStorage`、Node.js の `process` は使えません。
環境に関わる事は、全て `app.hal` を通します。

| したい事 | 使う物 |
| :-- | :-- |
| 設定やセーブを残す | `hal.storage` |
| 音を鳴らす | `AudioMixer` と `hal.audio` |
| 絵を描く | `hal.gpu`、または `GpuCanvas` |
| 通信する | `hal.net` |
| ページの URL を読み書きする | `hal.page`。ネイティブでは `null` |
| CPU のスレッド数を知る | `hal.processorCount` |

プレビュー、Web バンドル、ネイティブのビルドは、どれも最初に次のスクリプトで検査します。
使えない物があると、場所と代わりの方法を示して止まります。

```text
pkgs/app/scripts/checkGameGlobals.mjs
```

### 5.5 ゲームが起動する Worker

重い計算は、ゲームが自分の Worker に移せます。
Worker は次の形で import します。

```ts
import CrewWorker from './crew.worker.ts?worker&inline';
```

`new CrewWorker()` は、ブラウザの `Worker` と同じ `postMessage`、`onmessage`、`terminate` を持ちます。
Worker の側は `onmessage` に代入して受け取り、`postMessage` で返します。

プレビューと Web バンドルでは、Vite が Worker のコードをページのスクリプトの中に入れます。
ネイティブでは、ステージングがこの import を書き換えます。
Worker は Perry の `node:worker_threads` で、別のスレッドとして動きます。

`05-urban-deathmatch` の試合とボットは、この形で動きます。

ネイティブの Worker は、パフォーマンストレースに自分の行を持ちます。
記録の仕組みは `pkgs/hal/src/trace.ts` にあります。
HAL の中も測るので、全てのパッケージより下の `hal` に置いています。
使い方は `pkgs/core/README.md` にあります。

### 5.6 ゲームを Worker で動かす HAL

ゲーム全体を専用の Worker で動かすための部品があります。

| 部品 | 動く場所 | 役割 |
| :-- | :-- | :-- |
| `hostWorkerGame` | メインスレッド | Worker を起動し、DOM の仕事を受け持つ |
| `createWorkerHal` | Worker | ゲームに渡す HAL を作る |

canvas は OffscreenCanvas として Worker に渡します。
`hostWorkerGame` は、canvas の代わりにフルスクリーンにする要素も受け取れます。
入力、音の計算と出力、ポインターロック、全画面、WebRTC はメインスレッドに残します。
両者は `MessagePort` でやり取りします。

Studio のプレビューと Web バンドルは、まだこの部品を使っていません。
どちらもゲームをメインスレッドで動かします。

設計と検証の記録は、次の文書にあります。

```text
researches/2026-12-22-game-runtime-in-worker.md
```

---

## 6. 描画

### 6.1 `RenderGraph`

`RenderGraph` は、登録した `RenderPass` を順番に実行します。
順番は `order` の値で決まり、同じ値なら登録した順です。
名前の付いた描画先は `RenderGraphResources` が持ちます。
画面の大きさに合わせる描画先は、大きさが変わると作り直します。

`RenderGraph` は画面に表示しません。
HUD などを重ねた後に、`defineGame` のループがフレームに 1 回だけ `present` を呼びます。

GPU の命令は、送信するまで番号だけを持ちます。
そのフレームのためだけに作ったバッファや bind group は、送信するまで破棄できません。
パスは `RenderPassContext.afterSubmit` に後始末を渡し、`RenderGraph` が送信の後に呼びます。

全てのパスは `GpuDevice` を通して描きます。
同じ WGSL が、ブラウザの WebGPU とネイティブの `wgpu` で動きます。

### 6.2 3D

3D は、場面、パス、表示の3つに分かれます。

| クラス | 役割 |
| :-- | :-- |
| `Scene3D` | ノードの木 |
| `Scene3DRenderer` | カリングと並べ替えをして描く |
| `Scene3DPass` | GPU の命令を作る |
| `SceneView3D` | `WorldStore` の表を `Scene3D` に写す |

ノードには、メッシュ、スキン付きメッシュ、インスタンス、スプライト、線、点光源があります。
光は、太陽1つ、環境光、点光源8つまでです。
霧、空、ガラスの材質、壁越しの表示も描けます。
既定では4倍のマルチサンプルで描きます。

`Scene3DRenderer` は、画面の代わりにテクスチャにも描けます。

`SceneView3D` が読む表は次の4つです。

| 表 | 内容 |
| :-- | :-- |
| `Environment3D` | 背景、霧、太陽、環境光 |
| `Camera3DLens` | 視野角と描く距離 |
| `PointLight3D` | 点光源 |
| `Mesh3D` | 箱、球、円柱、平面と、その材質 |

`sceneTables3D` を `defineGame` に渡すと、シーンのファイルにこれらを書けます。
ゲームは毎フレーム `SceneView3D.sync` を呼んでから描きます。

### 6.3 2D

2D には、スプライト、タイルマップ、9-Slice、画面の切り替え、MSDF の文字のパスがあります。
文字の組版は、禁則、縦書き、ルビ、傍点、縦中横に対応します。

### 6.4 使われている所

| 部品 | 使っている所 |
| :-- | :-- |
| `Scene3DRenderer` `SceneView3D` | `05-urban-deathmatch` と Studio の 3D テンプレート |
| `SpriteBatchPass` | `04-mini-arena` と `06-meme-quest` |
| `TilemapPass` `TransitionPostPass` | `06-meme-quest` |
| ほかの2Dのパス | テストだけ |
| `HybridAoPass` `SkinnedMeshPass` | テストだけ |

テストだけの部品は、実際の GPU での動作を確かめていません。

### 6.5 制限

- 影のマップ、法線マップ、3Dのポストエフェクトはありません。
- MSDF のフォントアトラスを作る仕組みはありません。
- モデルのファイル形式は扱いません。`addons-gltf` と `addons-vrm` が読み、`Scene3D` のノードに変えます。

---

## 7. ゲーム内UI

### 7.1 流れ

`@periberri/gui` は、TSX で書く UI です。
React は使いません。
JSX のランタイム、フック、差分の更新は自前の実装です。

```mermaid
flowchart LR
    TSX["TSX とフック"] --> Root["GuiRoot<br/>差分の更新"]
    Root --> Yoga["Yoga<br/>レイアウト"]
    Yoga --> Commands["GuiDrawCommand の列"]
    Commands --> Gpu["GpuGuiRenderer"]
```

描く命令を中間に挟むので、描画の方法を差し替えられます。
テストは描画せずに、命令の列を調べます。

### 7.2 レイアウト

レイアウトは Yoga が計算します。

| 環境 | Yoga の実装 |
| :-- | :-- |
| ブラウザ | `yoga-layout` の WebAssembly |
| ネイティブ | `native/periberri-gui` の Yoga |

UI の木は、まず数の列に変わります。
この列を、環境ごとの Yoga が解きます。
数の並びは TypeScript と Rust の両方で定義しています。
片方を変える時は、もう片方も変えます。

```text
pkgs/gui/src/yogaSpec.ts
native/periberri-gui/src/layout.rs
```

`yoga-layout` は top-level await を使います。
そのため、`@periberri/gui` を含むバンドルは ES モジュールで出力します。

### 7.3 Studio で編集するUI

`content/<まとまり>/ui/` の `.ui.tsx` は、普通の TSX の部品です。
Studio は、これを木として見せ、コードを書き換えます。
読み書きは `@periberri/builder` の `uiLayerFile.ts` が行います。
触る所だけを変えるので、周りのコードとコメントは残ります。
値に要る `import` とフックは、Studio が書き足します。

シーンは、公開した部品を名前で挙げます。
部品は `ProjectIndex` がソースから見つけるので、登録は要りません。
起動コードは、シーンが挙げる部品だけを import し、`setUiComponents` に渡します。
ゲームの物を引数に取る部品は、`GameUi` の `components` で渡します。

プレビューは、編集した `.ui.tsx` だけを `bundleUiLayers.mjs` で作り直します。
作ったモジュールは、ページが持っているエンジンとゲームのモジュールを使います。
`replaceUiComponent` が動いている部品と差し替えるので、ゲームは止まりません。
差し替えた部品の中の状態は、初期値に戻ります。

`GameUi` は、`GuiRoot`、描画、ポインターの受け渡しをまとめた物です。
新しいプロジェクトのひな形が使います。

決めた理由は次の文書にあります。

```text
researches/2026-12-24-ui-layout-editing-design.md
```

### 7.4 `GpuGuiRenderer`

`GpuGuiRenderer` は `GpuDevice` で UI を描きます。
3D の場面と同じ描画先に重ねられます。

1. フレームの命令を集めます。
2. 命令を、図形と三角形のインスタンスに変えます。
3. まとめて GPU に送ります。
4. `filter` の付いた要素を、内側から順にテクスチャへ描きます。
5. 残りを、1つの描画パスで順番に描きます。

角丸、枠、影は、距離関数で描きます。
自由な形は CPU で三角形に分けます。
`backdropFilter` は、描いた後ろの絵をぼかします。
`style.shader` に `GuiShader` を渡すと、箱を自前の WGSL で塗れます。
`style.filter` に `GuiFilter` を渡すと、要素と子を描いた絵を、自前の WGSL で加工できます。
どちらの WGSL も、`setBackdrop` に渡した後ろの絵を `guiBackdrop` で読めます。
`surface` は、`GuiPainter` で線や塗りを直接描く部品です。

文字は `GuiTextRasterizer` が1行ずつ絵にします。
`Text` に `tags` か `visibleChars` を渡すと、`TextPieces` が行を分けて描きます。
改行の位置は全文で決めるので、文字送りの間も動きません。
タグの中の文字は1文字ずつ絵にして、ずらして回します。動いている間も、部品の描き直しと配置の計算は起きません。

| 環境 | 文字を絵にする物 |
| :-- | :-- |
| ブラウザ | Canvas 2D |
| ネイティブ | `native/periberri-gui` の cosmic-text |

ネイティブの実行ファイルは、起動の時に `installNativeGui` で実装を差し込みます。

### 7.5 3D 空間に置くUI

`GuiPanel3D` は、UI をテクスチャに描いて 3D の平面に貼ります。
画面上の点をパネルの座標に戻せるので、クリックも受け取れます。

### 7.6 Studio の UI との関係

Studio の画面は React で作っています。
部品は `pkgs/app/src/components/` にあります。
ゲーム内UIの `@periberri/gui` とは別の実装です。

---

## 8. アセットとビルド

### 8.1 ビルドの流れ

```mermaid
flowchart LR
    Yaml["periberri.yaml"] --> Pipeline["pipeline の手順"]
    Pipeline --> Files["content/*/assets/"]
    Files --> Build["buildProject"]
    Pbtalk[".pbtalk"] --> Build
    Ftl[".ftl"] --> Build
    Build --> Pak["boot.pak と言語ごとの .pak"]
    Build --> Gen["assets.gen.ts"]
```

コマンドと Studio は同じスクリプトを使います。

```text
pkgs/builder/scripts/buildProject.mjs
```

### 8.2 `pipeline`

`pipeline` は、アセットを作るスクリプトの一覧です。
各手順は、動かすモジュール、入力、出力、先に終わるべき手順を持ちます。
前回から変わっていない手順は飛ばします。
前回の状態は `periberri.lock.yaml` に残します。
出力は `build.cacheDir` のフォルダーにも残します。
手順と入力が同じなら、出力のない場所でもそこから戻します。
出力先は、各まとまりの `assets/` の中にします。

### 8.3 変換する物としない物

| 入力 | 出力 |
| :-- | :-- |
| `.pbtalk` | `.pbc` のバイトコード |
| `.ftl` | 言語ごとの文字列の表 |
| 画像、音、モデル、フォント | 元のバイト列のまま |

VRM は、中の利用条件を調べます。
再配布を禁じる VRM は、リリース用のビルドで止めます。

`assets.gen.ts` は、アセットの名前とIDの対応を型付きで持つ、生成されたファイルです。
`dialogueScenes.gen.d.ts` は、台本の `@scene` の名前を `@periberri/dialogue` の型に足します。
`startScene` にコードで直接書いた名前は、この型で検査されます。
セーブやシーンから読んだ `string` の値は、検査せずに受け取ります。

### 8.4 `.pak`

`.pak` は1つのファイルに多くのアセットを詰めた形式です。

| 部分 | 大きさ |
| :-- | :-- |
| ヘッダ | 16 バイト |
| 目次の1件 | 32 バイト |
| 中身の境界 | 16 バイト単位 |

中身は、プロジェクトの根元からのパスのハッシュで引きます。
元のファイル名は入りません。
暗号化を選ぶと、目次と中身を ChaCha20 で暗号化します。
暗号化はリリースだけの処理です。リリースの起動コードが鍵を設定するので、ゲームのコードは同じままで読めます。
鍵の元になる文字列は、環境変数 `PERIBERRI_PAK_KEY` で渡します。

`AssetManager` は、複数の `.pak` を優先度の順に重ねて読みます。
言語ごとの `.pak` は、実行中に切り替えられます。

### 8.5 制限

- ゲームは `.pak` を `hal.storage.readPak` で自分で読み込みます。エンジンは自動では読みません。
- プレビューと Run Native は、始める前に `.pak` を `.periberri/` の下に作ります。`dist/` は変えません。
- `native/periberri-fs` の `.pak` は、ここで書いた物と形式が違います。
- 鍵はゲームの実行ファイルやプロジェクトに含まれる事があります。暗号化は、簡単な抜き取りを防ぐ物です。
- Fluent の複数形と選択子には対応していません。

---

## 9. 台本とノベル

### 9.1 `.pbtalk`

`.pbtalk` は会話と演出の台本の形式です。
ゲームのロジックは TypeScript に書き、台本には書きません。

```mermaid
flowchart LR
    Pbtalk[".pbtalk"] --> Parser["parsePbtalk"]
    Parser --> Compiler["compilePbtalk"]
    Compiler --> Pbc[".pbc"]
    Pbc --> Runner["DialogueRunner"]
    Runner --> Host["ホスト<br/>表示、音、プロシージャ"]
```

`DialogueRunner` は台本を進めるだけです。
表示、音、TypeScript の呼び出しは、ホストが受け持ちます。
`bindScriptCalls` は、登録済みのプロシージャを台本から呼べるようにします。
各行のIDは翻訳と既読の管理に使います。

`@periberri/dialogue/lsp` は、診断、補完、説明の表示、定義への移動を提供します。
Studio の Script エディタが、このサービスを直接呼びます。

### 9.2 文字を動かすタグ

ゲームは、台詞の一部の文字を動かすタグを `defineTextTag` で宣言できます。
台本では `[~crumble strength=2]もうむり[/~crumble]` のように書きます。
`~` があるので、宣言を見なくてもゲームのタグだと分かります。

```mermaid
flowchart LR
    Script["台本と翻訳"] --> Markup["parseInlineMarkup<br/>名前、引数、範囲"]
    Markup --> Text["Text の tags"]
    Code["defineTextTag"] --> Game["defineGame の textTags"]
    Game --> Root["GuiRoot"]
    Root --> Text
    Code --> Index["ProjectIndex"]
    Index --> Check["checkTextTags"]
    Script --> Check
```

| 置き場所 | 受け持つ事 |
| :-- | :-- |
| `@periberri/core` | 宣言の型。`defineGame` に渡す物なので、台本にも UI にも依存しない |
| `@periberri/dialogue` | 構文の解析と、宣言との突き合わせ |
| `@periberri/gui` | 文字の配置、時間、描画 |

`gui` と `dialogue` は互いに依存しません。
解析の結果をそのまま `Text` に渡せるように、型の形だけを揃えています。

既定値と動きは、実行時に名前で引きます。
`.pbc` と `.pak` には書き込みません。
後から配信した台本も、ゲーム本体の今の値で動きます。
宣言のないタグの文章は、動かさずに表示します。警告はコンソールに1回だけ出ます。

`checkTextTags` は、エディタとビルドの両方が使います。
エディタでは、宣言のないタグはエラーです。知らない引数と型の違う値は警告です。
ビルドではどれも警告なので、ビルドは止まりません。
宣言は `ProjectIndex` がソースから読みます。名前と既定値は、値を直接書いた物だけが見つかります。

`@periberri/novel` のビューも、話している行の文字を動かします。
タグは、`SpeechChannelTable` が元から持つ `rawText` から読みます。
NVL の前の段落と履歴の文字は動きません。

### 9.3 翻訳

台本の行は CSV に書き出せます。
翻訳した CSV は、検査してから取り込みます。

ビルドは言語ごとに `lang-<言語>.pak` を作ります。
中の表は、行のIDから文章を引きます。
`app.locales` に、`periberri.yaml` の言語が既定の言語を先頭にして入ります。
ゲームは `@periberri/dialogue` の `LocaleTexts` で全部の言語を読み、`DialogueRunner` の `localeResolver` に渡します。
画面の言葉も同じ表に入れられます。

言語を変えた後は `reloadTexts` を呼びます。
`DialogueRunner` の `reloadTexts` は、表示中の行を新しい言語で引き直します。
`NovelController` の `reloadTexts` は、選択肢と履歴と章の題も引き直します。
セーブや巻き戻しは記録した時の言語の文章を戻すので、その後にも呼びます。

`01-2d-novel` と `06-meme-quest` は、実行中に言語を切り替えます。

### 9.4 `@periberri/novel`

ノベルの状態は、普通の Resource と Table です。
既読と CG の記録は `profile` の寿命を持ちます。

| 部品 | 役割 |
| :-- | :-- |
| `NovelController` | `DialogueRunner` と `WorldStore` をつなぐ |
| `CheckpointRingBuffer` | 巻き戻しのための状態を64個まで持つ |
| `startSceneReplay` | 世界を `fork` して回想を再生する |
| ビュー | メッセージ窓、選択肢、履歴などの UI |
| `NovelSkin` | 見た目の設定 |

### 9.5 制限

- 演出の途中は補間しません。時間が来た時に最後の状態になります。
- 声のファイルは自動では探しません。`voices/<id>` という名前をホストに渡します。
- ルビと傍点は解析しますが、`@periberri/novel` のビューでは描きません。
- 言語サービスを stdio で起動する入口はありません。

---

## 10. オーディオ

`@periberri/audio` は、効果音の合成と、ゲームの音の再生を受け持ちます。

- DSP は、ガラスや金属などの材質から打撃音を合成します。
- `AudioMixer` は、BGM、環境音、効果音、声のバスを持ちます。
- 声の音量から、キャラクターの口の開きを動かせます。
- `mixer.placed` は、世界の中の位置から音を鳴らします。
- `setRoomReverb` に部屋の響きを録った音を渡すと、位置のある音がその部屋で響きます。
- 曲ごとに、別のホールの響きを付けられます。
- 大きな音が重なった時は、割れないように全体の音量を下げます。

位置のある音の向きは、同時に16個までを頭の形の測定データ（HRTF）で、残りを左右の音量差で表します。
距離に応じて小さくなり、壁の向こうの音をこもらせる指定もできます。

`AudioMixer` は、何を鳴らすかを覚えるだけです。
音の計算は、`AudioSink.startMixer` が返す `PlatformMixer` に任せます。
どの環境でも、Web Audio API のノードで同じ組み立てを作り、ゲームとは別のスレッドで計算します。

| 環境 | 計算する物 |
| :-- | :-- |
| ブラウザ | ブラウザの Web Audio API |
| ネイティブ | `periberri-audio` が使う `web-audio-api` クレート |
| テスト | 音は作らず、時間だけを進める |

HRTF の測定データは、ブラウザとネイティブで違います。
そのため、前後の聞こえ方は少し違います。

ブラウザは、プレイヤーが最初にクリックかキー入力をするまで音を出せません。
`AudioSink` がそれを待ち、`running` で鳴っているかを示します。
Worker で動くゲームの音は、メインスレッドが受け持ちます。

ネイティブで計算するスレッドは、OS にリアルタイムの優先度を頼みます。
計算した音は約 10 ミリ秒分を溜め、OS の音のスレッドが読み出します。
途切れた時は、溜める長さを 40 ミリ秒まで伸ばします。

制限は次の通りです。

- ネイティブでは、溜める分とデバイスが一度に取る分で、約 16 ミリ秒遅れます。機器の遅れは含みません。
- Worker の中で動くゲームは、圧縮した音声ファイルを復号できません。

16 ビットの WAV は `decodeWav` で読みます。
圧縮した音声ファイルは `AudioSink.decode` で読みます。
どの環境でも Ogg Vorbis を読めます。
ただし、18.4 より前の Safari は読めません。
AAC などは、ブラウザだけが読めます。

---

## 11. 通信

### 11.1 コーデック

`Field<T>` は、読み方と書き方を1つにした部品です。
`structOf` や `arrayOf` で組み合わせます。
型の形からハッシュを作り、形の違うデータを読まないようにします。

保存と通信のデータは、20バイトのヘッダが付いた封筒に入れます。
封筒は、種類、版、形のハッシュ、CRC32 を持ちます。

### 11.2 部屋

部屋は、ホストを中心にした星型です。
ゲストはホストとだけ直接つながります。

```mermaid
sequenceDiagram
    participant G as ゲスト
    participant W as Cloudflare Worker
    participant H as ホスト

    H->>W: 部屋に入る
    G->>W: 部屋に入る
    W->>H: ゲストが来た
    H->>W: 接続の情報
    W->>G: 接続の情報
    G->>H: WebRTC で直接つながる
```

`joinRoom` がこの手順を行います。
Worker が扱うのは、つながるまでのやり取りだけです。
ゲームのデータは Worker を通りません。
1つの部屋は8人までです。
ホストが抜けると部屋は終わります。

Worker は、ゲームのページも配れます。
TURN の鍵を Worker に設定すると、期限付きの認証情報をプレイヤーに渡します。

`LoopbackRooms` は、1つのプロセスの中で部屋を試すための実装です。

### 11.3 制限

- ピア接続は Web だけです。
- Worker は `wrangler dev` でだけ動かしました。
- 違うネットワークの間の接続は確かめていません。
- WebTransport と QUIC はありません。
- 予測と補正の仕組みはエンジンにありません。

---

## 12. レベルとAI

### 12.1 `@periberri/level`

- レベルのデータは、箱、地形、仕掛けなどを持つプレーンなデータです。
- `bakeTacticalNav` は、移動の経路、遮蔽物、高い足場を前もって計算します。

### 12.2 `@periberri/ai`

- `defineAgent` は、記憶と、移動や射撃などのチャネルを持つエージェントを作ります。
- 記憶の値には、時間、1回の命、1試合などの寿命を付けます。
- 行動は、点数、状態機械、優先順位で選びます。
- 演出などから、一部のチャネルだけを上書きできます。
- `AgentCrew` は、多くのエージェントを組に分けて更新します。

`AgentCrew` は既定では、呼び出したスレッドで動きます。

---

## 13. 任意の拡張

| パッケージ | 今できる事 | できない事 |
| :-- | :-- | :-- |
| `platform` | 何もしない実装と、メモリ上の Steam の代用品 | 本物の Steam につなぐ |
| `addons-gltf` | GLB のメッシュ、スキン、材質、画像の解析 | アニメーションの読み込み |
| `addons-vrm` | VRM 0.x と 1.0 の表示と、骨の姿勢付け | 揺れ物、表情、MToon の再現 |

`addons-` で始まるパッケージは、使うゲームだけが import します。
エンジンのほかのパッケージは、これらに依存しません。

Studio の設定にある Steamworks のスイッチは、SDK をビルドに足しません。

---

## 14. ゲームのプロジェクト

### 14.1 `periberri.yaml`

プロジェクトの根元に `periberri.yaml` を置きます。
Studio とビルドは、同じ `decodeProjectManifest` で読みます。

| 項目 | 内容 |
| :-- | :-- |
| `name` `version` | 名前と版 |
| `entryScript` | `defineGame` を公開するモジュール |
| `entryScene` | 最初に開く `.scene.yaml` |
| `defaultLocale` `locales` | 言語 |
| `speakerAliases` | 台本の話者名とIDの対応 |
| `pipeline` | アセットを作る手順 |
| `bundle` | アプリのID、アイコン、署名 |
| `display` | スマホの orientation、PC の aspect ratio、title bar の置き方、余白の色 |
| `encryption` `packaging` | `.pak` の作り方 |
| `targets` `extensions` | 出力先と拡張の選択 |

`entryScene` が `.scene.yaml` でない時は、シーンを読み込みません。

`display` の値は `decodeDisplaySettings` が読み、`checkDisplaySettings` が検査します。

| 環境 | orientation | aspect ratio |
| :-- | :-- | :-- |
| ブラウザのPC | 使わない | canvas を `.periberri-screen` の箱の中央に置く。箱がフルスクリーンになる |
| ブラウザのスマホ | フルスクリーンの時に固定する。向きが違う間は、端末を回す図を出す | 使わない |
| macOS、Windows | 使わない | 帯が要る時は、ゲームを中間の texture に描かせ、present の時に surface の中央へ描く |
| iOS | ビルドが `Info.plist` の向きを書き換える | 使わない |

`hal.window` と `hal.gpu` の大きさ、ポインターの座標は、帯の内側を基準にします。
帯の上で押したボタンは、ゲームに届きません。

### 14.2 フォルダーの構成

ゲームのデータは `content/` に、コードは `src/` に置きます。
`content/` の直下は、章や DLC のような大きなまとまりで分けます。
分けないゲームは `content/main/` だけを使います。

| 場所 | 置く物 |
| :-- | :-- |
| `content/<まとまり>/scenes/` | `.scene.yaml` |
| `content/<まとまり>/prefabs/` | `.prefab.yaml` |
| `content/<まとまり>/scenarios/` | `.pbtalk` |
| `content/<まとまり>/locales/` | `<言語>.ftl` か、`<言語>/` の中の複数の `.ftl` |
| `content/<まとまり>/assets/` | `images/` `models/` `audio/` `fonts/` に分けた素材 |
| `content/<まとまり>/ui/` | `.ui.tsx`。Studio で編集できる UI レイヤー |
| `content/main/ui/theme.yaml` | ゲーム内UIの見た目 |
| `src/` | コード。題材ごとに分ける |
| `tools/` | 素材を作るスクリプト。ゲームには入らない |
| `sandbox/` | 試作。プレビューとビルドは読まない |

素材は `content/main/assets/images/car.png` のように、プロジェクトの根元からのパスで参照します。

ビルドは、この構成に合わない所を知らせます。
ゲームの中身が欠ける物は、エラーです。
読まれない場所の素材、見つからない素材への参照、ほかの章への参照、`sandbox/` の読み込みがこれに当たります。
それ以外は警告です。
場所の定義と検査は、次のファイルにあります。

```text
pkgs/builder/src/projectLayout.ts
```

決めた理由は次の文書にあります。

```text
researches/2026-12-23-project-layout-design.md
```

### 14.3 サンプル

| プロジェクト | 描画 | シーンのファイル | ネイティブ |
| :-- | :-- | :-- | :-- |
| `01-2d-novel` | `GpuGuiRenderer` | あり | 動く |
| `02-hybrid-ambush` | `Scene3DRenderer` と `GpuGuiRenderer` | あり | 起動まで確認 |
| `04-mini-arena` | `SpriteBatchPass` | あり | 動く |
| `05-urban-deathmatch` | `Scene3DRenderer` と `GpuGuiRenderer` | あり | 動く |
| `06-meme-quest` | `TilemapPass` `SpriteBatchPass` `TransitionPostPass` と `GpuGuiRenderer` | あり | 動く |

`05-urban-deathmatch` は、エンジンの使い方が最もそろった例です。
ステージはシーンとプレハブです。試合の状態は、試合を動かす Worker の `WorldStore` の表です。
BOT の思考と一部のルールは、まだゲームのクラスの中にあります。
試合の進行と BOT は、別々の Worker で動きます。
ページは毎 tick の合図と操作を送り、届いたスナップショットを描きます。

---

## 15. Webへの出力

プレビューと Web バンドルは、同じスクリプトで作ります。

```text
pkgs/app/scripts/bundleProjectPreview.mjs
```

1. `periberri.yaml` から `entryScript` を読みます。
2. シーンとプレハブを集めます。
3. 起動用のコードを足し、Vite で1つの HTML にまとめます。

プレビューの HTML は、エンジン、ゲーム、起動用のコードを別々のスクリプトで持ちます。
それぞれの元になったファイルのハッシュを `build.cacheDir` のフォルダーに残します。
次からは、ファイルが変わったスクリプトだけをまとめ直します。
Web バンドルは1つのスクリプトにします。
ゲームが使わないエンジンのコードを除くためです。

エディタの未保存の内容は、ディスクの内容より優先します。

起動用のコードは、Studio の iframe の中では次の情報を `postMessage` で送ります。

- 準備の完了と、フレームレート
- コンソールの出力
- 元のファイルの行に直したエラー
- `app.store` の内容
- シーンで使えるコンポーネントとビヘイビア

iframe の外では、同じページが単体のゲームとして動きます。

セーブは、プロジェクトごとに別の IndexedDB に入ります。
プレビューはどれも同じオリジンで動くので、分けないと同じ名前のスロットを上書きし合うからです。
データベースの名前には `bundle.identifier` を使います。
なければフォルダの名前を使います。
ネイティブのビルドも、同じ名前のフォルダにセーブします。

Web 用のビルドは、プロジェクトのスクリプトから行います。
Studio の Release タブは Web に対応していません。

---

## 16. ネイティブへの出力

### 16.1 流れ

```mermaid
flowchart LR
    Project["プロジェクト"] --> Stage["stageNativeProject"]
    Engine["エンジンの TypeScript"] --> Stage
    Stage --> Perry["perry compile<br/>AOT コンパイル"]
    Wgpu["periberri-wgpu"] --> Perry
    Gui["periberri-gui"] --> Perry
    Audio["periberri-audio"] --> Perry
    Fetch["periberri-fetch"] --> Perry
    Perry --> Exe["実行ファイル"]
    Exe --> App["macOS と iOS は .app<br/>Windows は .exe<br/>Linux は実行ファイル"]
```

`stageNativeProject` は、`.periberri/native-build/` にコンパイルの入力をそろえます。

1. ゲームとエンジンのソースを写します。
2. `.tsx` を普通の関数呼び出しに変えます。Perry が JSX を自前の HTML 用の実装に渡してしまうからです。
3. Yoga と通信の実装をネイティブ用に差し替えます。
4. 窓を開いて `game.run(hal)` を呼ぶ入口を作ります。
5. `@periberri/gui` を使うゲームにだけ `periberri-gui` を足します。

Run Native、Release タブ、`periberri-studio build` は、同じ手順を使います。

`periberri-studio build` は、CI のように窓を開けない場所でのビルドに使います。
素材を詰める所から `.app` や `.exe` を作る所までを行います。
`--mode dev` では、`.pak` を暗号化せず、デバッグ用の記号を残します。
ほかの設定は、Release タブと同じく `periberri.yaml` から読みます。

コンパイルの結果は、`build.cacheDir` のフォルダーに残します。
既定は `.periberri/cache/` です。
Perry はファイルの絶対パスも見るので、プロジェクトの場所が変わると使えません。

### 16.2 `periberri-wgpu`

`periberri-wgpu` は、窓と入力、`wgpu` の描画を C ABI で公開します。
窓は winit で開きます。iOS では UIKit を使います。
Perry が、この関数を TypeScript から直接呼べる形でつなぎます。
関数の一覧は、次のファイルの `perry.nativeLibrary` にあります。

```text
native/periberri-wgpu/package.json
```

`NativeGpuDevice` は、`GpuDevice` の呼び出しをこの関数に渡します。

### 16.3 対象

対象は macOS、Windows、Linux、iOS です。
Studio が動いている OS 向けにだけ出力します。
iOS 向けは Mac で出力します。

`@periberri/hal/web` を import するゲームは、コンパイルの前に止めます。

### 16.4 Windows の事情

- `.pak` は常に `.exe` の隣に置きます。実行ファイルへの埋め込みには clang が要るからです。
- リンクには Visual Studio か Build Tools の C++ の道具が要ります。
- 使っている版の Perry が扱えない最適化を、環境変数で切っています。

### 16.5 iOS の事情

- UIKit は、戻ってこない `UIApplicationMain` の中でだけ動きます。そのため、実行ファイルの入口を `periberri_ios_main` に替えています。UIKit を始めてから、その中でゲームの `main` を呼びます。
- Perry の標準ライブラリの iOS 版は、リンクするとゲームを落とします。代わりに `native/perry-ios-stdlib` をリンクします。理由は `native/periberri-fetch/README.md` にあります。
- `.pak` は常に `.app` の中に置きます。Perry が iOS 向けの埋め込みに対応していないからです。
- 出力には Xcode と Rust が要ります。インストールした Studio からは出力できません。
- 実機向けの `.app` には署名しません。

### 16.6 Linux の事情

- Perry は Clang 15 以降をアセンブラとして使います。リンクには `cc` を使います。
- `yoga` のために C++ の標準ライブラリを、`cpal` のために ALSA をリンクします。
- Vulkan、X11、Wayland、xkbcommon は、ゲームが起動した時に開きます。リンクはしません。
- セーブは `$XDG_DATA_HOME` に置きます。設定されていない時は `~/.local/share` に置きます。
- インストールした Studio からは出力できません。Perry もコンパイル済みのライブラリも持たないからです。リポジトリから起動した Studio は、その機械の Perry と Rust を使います。

### 16.7 制限

- ゲームパッドとピア接続は動きません。タッチは iOS でだけ届きます。
- iOS 向けのゲームはシミュレータでだけ動かしました。
- Windows 向けのゲームは Wine でだけ動かしました。
- 04と05は、arm64のDebian 13のX11で動きました。GPUの代わりにソフトウェアのVulkanで描きました。x86_64、Wayland、音は確かめていません。

---

## 17. PeriBerri Studio

### 17.1 構成

| 部分 | 技術 | 役割 |
| :-- | :-- | :-- |
| 画面 | React 19、Tailwind CSS v4、valtio | 編集とプレビュー |
| バックエンド | Tauri v2、Rust | ファイル、窓、外部プログラムの起動 |
| スクリプト | Node.js | バンドル、アセットのビルド、ネイティブの準備 |

画面から Rust への呼び出しは、1つのファイルにまとめています。
ブラウザで開いた時の代わりの処理も、ここにあります。

```text
pkgs/app/src/bridge/tauriBridge.ts
```

Studio はブラウザでも開けます。
ブラウザで作ったプロジェクトは、ブラウザ専用のファイル領域に保存します。

### 17.2 状態

画面全体の状態は、valtio の `studioStore` です。
プロジェクトは、実際に読んだファイルだけから組み立てます。

開いているシーンは `LoroDoc` に入れます。
`LoroDoc` は、変更の履歴と合流を扱えるデータ構造です。
シーンの編集は、次の順に進みます。

1. 今のシーンの写しを編集します。
2. 変わった所だけを、名前の付いた1つの変更として `LoroDoc` に書きます。
3. `LoroDoc` から読み直した内容を画面に出します。

親子関係は、名前ではなく木の構造で持ちます。
そのため、親の名前を変えても子とのつながりは切れません。
ファイルに書く時に、エンジンの `SceneDefinition` の形へ戻します。

各変更には、利用者、読み込み、外部などの出どころが付きます。
元に戻す操作の対象は、利用者の変更だけです。

### 17.3 保存と復元

ファイルは、保存した時かビルドした時に書きます。
書き込みは、途中で止まっても元のファイルが壊れない方法で行います。
書き込みには `native/periberri-fs` を使います。

未保存の編集は、専用の領域に写しを残します。
写しは、編集が止まって 0.8 秒後に書きます。
異常終了の後にプロジェクトを開くと、写しから戻すかを尋ねます。

名前の変更と削除は、すぐディスクに反映します。
プレビューがディスクのファイルも読むので、古い名前を残さないためです。

シーンを保存しても、編集していない所は変わりません。
コメントとエンティティの並び順は、元のファイルのままです。
ファイルで `id` のないエンティティには、開いている間だけ使う `id` を付けます。
この `id` は保存しません。

デスクトップ版では、ファイルの一覧に落としたファイルとフォルダをプロジェクトにコピーします。
同じ名前のファイルがある時は、置き換えるかを尋ねます。
`periberri.yaml`、開いているシーン、未保存の編集があるファイルは置き換えません。

### 17.4 外部での変更

開いているプロジェクトのファイルは、他のプログラムも変えます。
Studio はフォルダを監視し、変更が 0.25 秒止まるとまとめて読み直します。
変更が続く間も、2 秒ごとに読み直します。

デスクトップ版の監視は、Rust の `notify` で行います。
`pnpm studio:dev` のブラウザ版では、Vite のサーバーが `examples/` を監視します。
ブラウザ専用のファイル領域にあるプロジェクトは監視しません。

```text
pkgs/app/src-tauri/src/project_watch.rs
pkgs/app/scripts/projectDisk.ts
```

変更の有無は、通知ではなく本文で判断します。
Studio は、ディスクで最後に見た本文をファイルごとに覚えています。
読んだ本文がそれと違うファイルだけが、外部での変更です。
そのため、Studio 自身の保存は変更になりません。

```text
pkgs/app/src/state/externalChanges.ts
```

未保存の編集がないファイルは、すぐに読み直します。
未保存の編集があるファイルは、どちらの内容を残すかを利用者が選びます。
選ぶまで、保存はそのファイルを書きません。
デスクトップ版は、保存の直前にもディスクの本文を確かめます。
監視の通知より先に保存しても、外部の変更を上書きしないためです。

読めない内容のシーンは反映しません。
`periberri.yaml` が読めない間は、最後に読めた設定を使います。

素材の変更でも、プレビューを始め直します。
`pipeline` の `outputs` にあるファイルと `periberri.lock.yaml` の変更では、始め直しません。
プレビューの準備がこれらを書くので、始め直すと終わらなくなるためです。

### 17.5 プレビュー

| 種類 | 動かす物 | 使う時 |
| :-- | :-- | :-- |
| Script Runtime | `entryScript` のゲーム全体 | 普通のゲーム。最初に開く |
| Dialogue preview | `.pbtalk` だけを `DialogueRunner` で | 台本の確認 |
| Run Native | AOT コンパイルした実行ファイル | ネイティブの確認 |

Script Runtime は iframe で動きます。
メニューの「表示」で選んだ言語は `app.requestLocale` で伝え、ゲームは `onLocaleChange` で受け取ります。
受け取らないゲームの言語は変わりません。
開発サーバーでは Vite のミドルウェアがバンドルを作ります。
デスクトップ版では Rust が Node.js を起動して作ります。

### 17.6 シーンの編集

Inspector は、プロジェクトで使えるコンポーネントとビヘイビアを候補に出します。
候補は、まずソースの文字から探します。
プレビューが始まると、ゲームが報告した内容に置き換わります。

`.ui.tsx` のレイヤーは、一覧で部品を足し、並べ替え、Inspector で値を変えます。
一覧の部品はソースから、今ある個数は `GuiRoot.describeElements` から取り、TSX の行と列で突き合わせます。
条件や繰り返しが作る部品は、値だけを変えられます。
取り消しはシーンと同じ履歴に入り、レイヤーの作成は1回で戻ります。

World State は、動いているゲームの `app.store` を表示します。
各表の先頭の5行だけを出します。
ゲームが自分で作った `WorldStore` は表示しません。

### 17.7 エディタ

コードは Monaco で編集します。
Monaco は `@periberri/*` のソースを持っているので、オフラインでも型の情報を出せます。

### 17.8 サイトへの埋め込み

`@periberri/website` は、`@periberri/app` の `embed.tsx` を通して Studio をページに埋め込みます。

---

## 18. Studio の配布

### 18.1 同梱する物

インストールした Studio は、リポジトリも Node.js も Perry も Rust も必要としません。
`packEngine.mjs` が、必要な物を `engine.tar.gz` に詰めます。

- エンジンのソースとサンプル
- Studio のスクリプトと、それが使う npm のパッケージ
- ゲームのテストを動かす Vitest
- ビルドに使った Node.js
- macOS と Windows では、Perry と、コンパイル済みの `periberri-wgpu`、`periberri-gui`、`periberri-audio`、`periberri-fetch`
- 含まれるソフトウェアのライセンス

Apple の Command Line Tools と Visual Studio の道具は同梱しません。
どちらもライセンスが再配布を認めていないからです。
Windows で見つからない時は、入手先を画面に出します。

### 18.2 展開

アーカイブは、初めて使う時に利用者のデータの場所へ展開します。
署名した後のアプリの中身は変えられないからです。
展開先のフォルダには、アーカイブのハッシュの名前を付けます。

リポジトリから起動した Studio は、リポジトリと、その機械の道具を直接使います。

### 18.3 ビルド

GitHub Actions が、macOS、Linux、Windows のインストーラーを作ります。
このワークフローは手動でだけ動きます。
macOS と Windows では、できた Studio で `04-mini-arena` もコンパイルします。

```text
.github/workflows/studio.yml
```

---

## 19. Rust のクレート

| クレート | 役割 | つながり |
| :-- | :-- | :-- |
| `periberri-wgpu` | 窓、入力、描画 | ネイティブのゲーム |
| `periberri-gui` | Yoga のレイアウトと文字 | ネイティブのゲーム |
| `periberri-audio` | 音の出力 | ネイティブのゲーム |
| `periberri-fetch` | HTTP と WebSocket | ネイティブのゲーム |
| `periberri-fs` | 安全なファイル保存、別形式の `.pak` | Studio のバックエンド |
| `periberri-net` | UDP の通信 | 未接続 |
| `periberri-steam` | Steamworks の薄い包み | 未接続 |

外部のライブラリや SDK が要る実装は、feature で分けています。
`periberri-wgpu` は `wgpu-native`、`periberri-gui` は `gui-native`、`periberri-audio` は `audio-native`、`periberri-fetch` は `fetch-native` で有効になります。

ネイティブのゲームとリンクする入口は、各クレートの `perry/` にあります。

Studio の Rust は、この workspace に含まれません。

---

## 20. 開発の仕組み

### 20.1 2つの JSX

| 場所 | JSX のランタイム |
| :-- | :-- |
| エンジンのパッケージとサンプル | `@periberri/gui` |
| `app` `website` | React |

### 20.2 名前の解決

パッケージにビルド工程がないので、`@periberri/*` の場所を道具ごとに設定しています。
パッケージを足す時に直すファイルの一覧は `CLAUDE.md` にあります。

### 20.3 Node.js で直接動くコード

`.mjs` のスクリプトは `.ts` を直接 import します。
Node.js は型を取り除くだけです。
そのため、スクリプトから読むコードでは `enum` やコンストラクタの引数でのプロパティ宣言を使えません。

### 20.4 テスト

テストは Vitest で、Node.js の環境で動きます。
GPU を使うコードは `HeadlessGpuDevice` で試します。
Rust のテストは、`native/` と Studio のバックエンドで別々に動かします。

ゲームのテストは、Studio の「テストを実行」で動かします。
Studio が持つ Vitest を使うので、プロジェクトに `node_modules/` は要りません。
対象は、プロジェクトの中の `*.test.ts` と `*.test.tsx` です。
ファイルの一覧から、1つのファイルやフォルダーだけを動かす事もできます。
ファイルごとの結果は、Vitest のレポーターが `.periberri/vitest/report.txt` に書きます。
Studio はそれを読んで、ファイルと親フォルダーに印を付けます。

ゲームのテストは、`@periberri/testing` の `startGame` でゲームを始めます。
`startGame` は `periberri.yaml` を読んで、言語、シーン、プレハブをゲームに渡します。
シーンとプレハブは `@periberri/builder/projectScenes` の `readProjectScenes` で読みます。
プレビューとビルドも同じ関数を使います。
ゲームの時間は、テストがフレームを進めた分だけ進みます。
テストは、画面の要素を文字や id で探して、マウスで操作できます。
要素は、Studio のプレビューと同じ `@periberri/gui` の調査機能で探します。
セーブはメモリに置きます。
テストが答えを用意していない通信は失敗します。

---

## 21. 未実装と未確認

### 21.1 未実装

- Android 向けのゲームの出力
- Linux 版の Studio への、Perry とコンパイル済みのライブラリの同梱
- ネイティブのゲームパッドとピア接続、iOS 以外でのタッチ
- 画像、モデル、フォント、音のビルド時の変換
- `.pak` の自動の読み込み
- 影のマップ、法線マップ、3Dのポストエフェクト
- 本物の Steam への接続
- Worker の中でゲームを動かすプレビュー
- タイルマップやスプライトの配置エディタ

### 21.2 未確認

- Windows 版の Studio を Windows で使う事
- Windows 向けのゲームを Windows で動かす事
- Linux向けのゲームの、x86_64とWaylandでの実行、本物のGPUでの描画、音
- iOS 向けのゲームを実機で動かす事
- 公開したサーバーでのオンライン対戦

Linux 版の Studio は、Ubuntu 22.04 での起動だけを確かめました。
その環境の WebView には WebGPU がなく、`hal.gpu` で描くゲームのプレビューは動きませんでした。
