# Handoff
## 現在の状態
- 本番リポジトリは `C:\Users\katao\Dev\liminal-archive`（GitHub `ktkhikr1228-lab/liminal-archive` の `main`。push で Cloud Run に自動デプロイ）
- 描画は Three.js（`backrooms/three_world.js`、r187 を `backrooms/vendor/three/` に同梱）。計画と第2段階以降の案：`docs/threejs-migration.md`
- 自販機 GLB `backrooms/assets/models/test_vending.glb` を開始の部屋（セル -1,-1）に 1 台表示（当たり判定あり）
- 映像方針：VHS ノイズではなくクリーンな写真リアル。Level 0（ロビー）は実写 PBR（`backrooms/assets/textures/lobby/`）で仕上げ済み

### 2026-12-12 ステップ 2：ロビー（Level 0）のクリーン写真リアル化
- **実写 PBR**：`backrooms/assets/textures/lobby/{wall,floor,ceiling}/{color,normal,roughness,ao}.jpg`（CC0、出典は同フォルダの `SOURCES.md`）。
  8.03 MB → 1024×1024 のまま品質 84 で再圧縮して 2.22 MB（normal は 4:4:4、roughness / ao はグレースケール）。
  `color` だけ `SRGBColorSpace`、他は `NoColorSpace`。`aoMap.channel = 1` で、結合前に全ジオメトリへ `uv1`（= uv のコピー）を付与
- **UV**：ロビーの壁・垂れ壁・柱・巾木はワールド座標の箱投影（1 リピート 1.6m、セルをまたいで連続）。
  床・天井はセルごとに 90° 単位の回転（床はさらにオフセット）で繰り返し感を抑制。天井はテクスチャが 6×6 枚のボードなので 1 リピート/セル（ボード ≒ 57cm）
- **色・光**：ACES Filmic、露出 1.15 → 0.92。蛍光灯（PointLight・発光パネル）は約 4200K の `0xf7e8c0`。
  HemisphereLight は天井側 `0xf1e7cc`／地面側（カーペットの照り返し）`0x6e5a32`。霧・背景は暗めのベージュグレー `0x5e5749`。
  天井ボードの目地（roughness 〜0.2）が筋状に光るので、天井だけ roughness の下限 0.6（`onBeforeCompile`）
- **接地感**：壁は床際 34cm・天井際 28cm に頂点の段を入れ、頂点カラーで床際 0.6／天井際 0.8 に暗く（擬似 AO）。床・天井も壁のある辺を暗く。
  巾木（高さ 9cm・厚み 1.5cm）は壁と同じマテリアルで頂点カラーを焦げ茶寄りにしてセル単位の結合に含めた（draw call 増なし）。
  自販機（GLB・仮の箱）とアーケード筐体の足元にぼかした接地影（半透明の板 1 枚、セル単位で結合）
- **VHS 整理・画角**：走査線オーバーレイを非表示、周辺減光と懐中電灯の縁の暗さを大幅に弱めた。画角は窓の高さに依存しない縦 62° 固定（ズーム時 40°）
- **自販機 GLB**（Blender 5.3.1 ヘッドレスで既存 GLB を読み込んで加工）：無地の箱だったボディを面取り（22mm・2 段）したものに置換。
  側面に継ぎ目で囲ったサイドパネル（やや暗い赤 `VM_BodyPanel`）、白いブランド帯、下部の通気スリット 7 本（庇付き）、背面に縦リブ 4 本と放熱スリット。
  塗装：`VM_Body` を彩度を少し落とし metallic 0.25 / roughness 0.36。底面 Y=0・+Y Up・1408 三角形
- **`api_art.php` のセキュリティ確認**：元から `https` かつホスト `images.metmuseum.org` のみ・リダイレクト無効で任意 URL のプロキシにはなっていなかった。
  念のため強化：ユーザー情報・ポート・クエリ・フラグメント付きを拒否、パスは `/CRDImages/…(.jpg|.png|.webp)` のみ・`..` 拒否、
  curl を HTTPS 限定（`CURLPROTO_HTTPS`、PHP 8.2 対応）・`CURLOPT_MAXFILESIZE`、キャッシュは最大 32 枚

#### 確認済み（PHP 組み込みサーバー＋ヘッドレス Chrome、seed=123）
- JS エラーなし。PBR 12 枚すべて 1024px で読み込み完了。床・壁・天井とも map=srgb、normal/roughness/ao=NoColorSpace、`aoMap.channel=1`、結合ジオメトリに `uv1` と `color` あり
- toneMapping=ACES Filmic、露出 0.92、縦画角 62°。走査線 `display:none`
- スクショで確認：巾木、壁際の擬似 AO、天井ボード、自販機の側面（パネル・帯・スリット）と接地影、筐体の接地影
- draw call：開始位置 127（ステップ 1 では 117〜118）、ほか 115〜140。三角形は約 1.6k → 2.3k〜4.8k（壁の段と自販機の面取りぶん）
- `api_art.php`：正規の絵画は 200、不正な 9 パターン（別ホスト、`@` 付き、ポート指定、`..`、別パス、http、クエリ付き、file://、IP 直指定）はすべて 400

#### 未確認
- 実 GPU での FPS と見た目（特にモバイル。テクスチャ 12 枚・約 2.2MB の初回読み込み時間）
- Blender のプレビュー以外での自販機の背面（壁際に置くので通常は見えない）
- 他バイオーム（現状は到達不可）。Canvas テクスチャのまま、壁の段（擬似 AO）だけ共通で入る

### 2026-12-12 ステップ 1：ロビー単一階層化＋試遊フィードバック修正
- **Level 0 は lobby のみ**：`maze.php` の `get_region_biome_id()` に `$level` 引数（既定 0）を追加。Level 0 は常に `lobby` を返す
  （開始区画の隣 4 方向へ別バイオームを強制していた処理と混在処理を外した）。混在ロジックと `WORLD_BIOMES` の他 6 バイオームは、
  エレベーター／床の穴で遷移させる Level 1 以降のために残してある（現状どこからも `$level >= 1` で呼ばれていない）
- **文字化け断片**：画面中央 → 左下（スタミナバーの上）に小さく表示。`pointer-events: none !important`。間隔 9〜18 秒 → 28〜50 秒（さらに 3 割は出さない）、表示 3 秒
- **左上の説明パネル**：開始 6 秒後、または最初に歩いた時点で自動で折りたたむ（ボタン「説明を表示」で再表示。手動で触った後は自動では動かさない）
- **自販機**：壁際かつ部屋の隅（直交する壁のある側）へ寄せた（`three_world.js` の `slideToCorner`、仮の箱の自販機も同様）。
  開始の部屋（セル -1,-1）では自販機の端から北の廊下側に 1.8m 以上の空き。
  `[E]` はセル中心ではなくプロップ正面（`world.interactPoint`）から 120cm 以内だけ反応（`app.js` の `INTERACT_RANGE`）。
  白い缶は 1 台 2 本まで（`VENDING_MAX_CANS`）、以降は「売切ランプ」表示で何も出ない
- **ポスター（額縁絵画）**：原因は 2 つ。(1) Three.js 版は額縁を無地の箱で描いており、窓（`window_ruin`）も濃紺の無地板だった。
  (2) 旧 CSS 版の絵は Met Museum 画像を外部 URL のまま `background` に使い、取得に失敗すると濃紺グラデーションにフォールバックしていた。
  対応：`api_art.php`（images.metmuseum.org 限定の画像プロキシ、`cache/` に保存）で同一オリジン化し、額縁の 1cm 手前の面に貼る。
  壁・額縁と同一平面にせず `polygonOffset` も付けて Z-fighting を防止。画像が届くまで／失敗時は肖像風の手描きテクスチャを出す。窓には廃墟の夜景テクスチャ
- **目標表示**：開始直後に「目標：出口を探し、空間の記録を集める」を約 4.5 秒表示してフェードアウト。調査報告書にヒント 1 行を追加
- **マウス感度**：右上のクイックバーにスライダー（0.05〜0.6 度/px、既定 0.22）。`localStorage` の `liminal.mouseSens` に保存
- `?debug=1` のときだけ `window.__liminal`（`world` / `cellMap` / `teleport(x, z, yaw)`）を公開（検証用）

#### 確認済み（PHP 組み込みサーバー＋ヘッドレス Chrome、seed=123）
- JS エラーなし。`api_art.php` 200（image/jpeg）、絵画テクスチャが額縁に表示される（スクショ確認）。窓も廃墟テクスチャで表示
- 初期 13×13 と、遠方 (±20,0)(0,±20)(37,-41) のチャンク API がすべて `lobby` のみ
- 文字化け断片：computed `pointer-events: none`、断片の上でも画面中央でも `elementFromPoint` はキャンバス（クリックが素通し）
- 自販機：正面 50cm でプロンプト表示 → E で缶 2 回 → 3 回目はモーダルが開かず売切表示。正面から 130cm 以上離れるとプロンプトは消える。横 1.6m でも出ない
- 説明パネルの自動折りたたみ、感度スライダーの保存（`localStorage`）、目標表示の位置・文言（スクショ）

#### 未確認
- 実機（実 GPU）での見え方・操作感。ヘッドレスは 1〜7 FPS のため、歩行による通り抜けは当たり判定の走査で代用した
- フェードのタイミング（ヘッドレスでは CSS トランジションとタイマーが遅れるため、表示位置と class の切り替えのみ確認）
- Cloud Run 上での `api_art.php`（外向き通信と `cache/` への書き込み。失敗しても手描きの絵が出る）
- 実 Pointer Lock 中の感度スライダー操作（ESC で解除してから操作する想定）

### 2026-12-12 実機テストの指摘への対応
1. **描画距離**：描画半径 4→6 セル（9×9→13×13）。霧 6〜20m、`camera.far` 26m（カリングの端 ≒20.4m より手前で霧が閉じる）。
   セルごとに静的メッシュをマテリアル単位で結合し、draw call を抑えた（13×13 表示でおよそ 100〜115 calls）。
   半径は `maze.php` の `VIEW_RADIUS_CELLS` と `app.js` の `VIEW_RADIUS` の 2 か所（揃えること）。`api_chunk.php` の上限も前者に連動。
   あわせて、通行不可セルを「未取得」と誤判定してセル移動のたびに `api_chunk.php` を呼んでいた問題を修正（`fetchedArea`）。
2. **再捕獲**：捕獲後 9 秒の無敵（敵は停止・追跡も捕獲もしない、モーダルを閉じた時点から計測）。敵はランダムな方向へ 10〜12 セル離して再配置。
   立ち止まっていても再捕獲まで約 23 秒かかる計算。定数は `app.js` の `CAUGHT_INVINCIBLE_MS` / `RESPAWN_MIN_CELLS` / `RESPAWN_MAX_CELLS`。
3. **テクスチャ**：床・天井 512px、壁 256×1024px（縦方向も鮮明に）に変更。`anisotropy = getMaxAnisotropy()`、`LinearMipmapLinearFilter`＋ミップマップ、`setPixelRatio(min(dpr, 2))`。
- 実機確認用：URL に `?debug=1` を付けると右下に FPS・draw call・三角形数・表示セル数・霧の距離を表示

### 確認済み・未確認
- 確認済み（PHP 組み込みサーバー＋ヘッドレス Chrome）：JS エラーなし、13×13 セル表示、奥の廊下が霧の中まで見える、壁紙・床の目地が鮮明、チャンク API は新しい範囲に入ったときだけ呼ばれる
- 未確認：実 GPU での FPS（ヘッドレスはソフトウェア描画のため参考にならない）、捕獲→無敵→再配置の実際の流れ（深層まで行かないと敵が出ないため）、プール・屋外の見た目、高 DPI 画面での負荷

## 次のタスク
- Cloud Run の実機で `?debug=1` を付けて FPS を確認。重ければ `VIEW_RADIUS` を 5 に下げる、または DPR の上限を 1.5 に戻す
- 実機で捕獲後の流れと他バイオームを確認
- 第2段階：GLB 差し込み口の汎用化、エンティティ GLB 化ほか（`docs/threejs-migration.md`）
- ロビー以外のバイオームも PBR 化（同じ `loadPbr` / ワールド UV の仕組みを流用）、仮の箱（アーケード筐体など）の GLB 化
- 次のステップ：エレベーター／床の穴から Level 1 以降（`get_region_biome_id(..., $level)`）へ遷移させる。`api_chunk.php`・`index.php`・セルデータに階層を通す必要がある
