# Backrooms：CSS 3D → Three.js 描画移行計画

## 方針
- **データとロジックはそのまま、描画レイヤーだけ差し替える。**
  - そのまま使うもの：`maze.php` / `api_chunk.php` のセルデータ、`app.js` の移動・当たり判定（`canStand`）・スタミナ・エンティティ AI・インタラクト・モーダル・HUD、オープニング（CSS のまま）
  - 置き換えるもの：`buildCellElement`（DOM 生成）と CSS の `.world` 変換 → `backrooms/three_world.js`
- 座標系：`app.js` は px のまま（1px = 1cm、CSS の y 下向き）。`three_world.js` が m・y 上向きに変換する。床 y=0、目の高さ 1.6m、セル 3.4m、ロビーの壁 3.2m。
- Three.js r187 は `backrooms/vendor/three/` に同梱し、importmap で読み込む（CDN 不要。Cloud Run のイメージにそのまま入る）。ライセンスは `vendor/three/LICENSE`（MIT）。

## 第1段階（実装済み）：迷路＋ライト＋霧＋自販機 1 台
| 項目 | 内容 |
|---|---|
| 迷路 | 床・壁（厚み 0.12m、各セルの内側に張る）・天井・垂れ壁・プール水面。表示範囲は 13×13 セル（12-12 の実機テスト後に 9×9 から拡大、セル単位でマテリアルごとに結合） |
| 照明 | 天井の発光パネル＋カメラに近い 6 灯だけ PointLight（不調灯は明滅）、懐中電灯 SpotLight（F で ON/OFF）、HemisphereLight |
| 環境マップ | `RoomEnvironment` → `scene.environment`（強度 0.35）。金属（VM_Metal）が暗くならない |
| 霧・空 | バイオーム別の Fog / 背景色。屋外は背景を透明にして CSS の `.sky-backdrop` を透かす |
| 自販機 GLB | 開始の部屋の自販機セル (-1,-1) に `assets/models/test_vending.glb` を 1 台（壁に背を付けて部屋側を向く、床 y=0、当たり判定あり） |
| 仮表示 | ほかのセルの自販機・柱・アーケード・看板・エンティティは仮の箱（自販機・柱・アーケードは当たり判定あり）。exit_sign / bench / diving_board などは未表示 |
| ズーム | 右クリックで CSS と同じ比率（580→960px 相当）で画角を変える |

## 第2段階以降（案）
1. **GLB の差し込み口を汎用化**：`PROP_MODELS = { vending: "assets/models/vending.glb", arcade: ..., entity: ... }` の表を作り、ファイルがあれば GLB、なければ仮の箱にする
2. **エンティティを GLB 化**＋規制モードの犬（Dog CEO の画像をビルボードにするか、犬の GLB）
3. **質感**：Poly Haven テクスチャ（水面・タイル）、VHS 風のポストエフェクト（今は CSS オーバーレイで代用）
4. **パフォーマンス**：同じマテリアルの床・壁を `InstancedMesh` かチャンク単位の結合で描画回数を減らす
5. **CSS 時代の残り**：`.world` / `.c-*` / `.prop-*` / `.entity-*` の CSS を削除し、`--cam-*` 変数の更新もやめる（オープニング用の CSS は残す）
