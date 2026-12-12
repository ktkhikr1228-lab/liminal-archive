# Handoff
## 現在の状態
- 本番リポジトリは `C:\Users\katao\Dev\liminal-archive`（GitHub `ktkhikr1228-lab/liminal-archive` の `main`。push で Cloud Run に自動デプロイ）
- 描画は Three.js（`backrooms/three_world.js`、r187 を `backrooms/vendor/three/` に同梱）。計画と第2段階以降の案：`docs/threejs-migration.md`
- 自販機 GLB `backrooms/assets/models/test_vending.glb` を開始の部屋（セル -1,-1）に 1 台表示（当たり判定あり）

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
