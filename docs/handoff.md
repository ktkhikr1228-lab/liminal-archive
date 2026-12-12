# Handoff
## 現在の状態
- `C:\Users\katao\Dev\backrooms` に `backrooms-proto` の worktree を作成済み
- Blender 5.3.1 で作成したローポリ自販機 `backrooms/assets/models/test_vending.glb` を配置済み（高さ1.8m・+Y Up・底面Y=0）
- 2026-12-12：描画レイヤーの Three.js 移行・第1段階を実装し `backrooms-proto` に push 済み（Cloud Run でオーナーが実機確認中）
  - 計画と第2段階以降の案：`docs/threejs-migration.md`
  - 追加：`backrooms/three_world.js`（描画）、`backrooms/vendor/three/`（Three.js r187 同梱）
  - 変更：`backrooms/app.js`（DOM 生成 → `world.*` 呼び出し、当たり判定に立体プロップを追加）、`backrooms/index.php`（`.world` 削除・importmap・module 化）、`backrooms/style.css`（canvas 用 1 行）
  - 確認済み：PHP 組み込みサーバー＋ヘッドレス Chrome で JS エラーなし、全モジュールと GLB が 200、ロビーで迷路・照明・霧・自販機（開始の部屋 セル -1,-1）が表示、金属が暗くならない、自販機に当たり判定あり
  - 未確認：ロビー以外のバイオーム（プール・屋外）の見た目、実 GPU でのフレームレート、Pointer Lock 操作、扉が開くオープニング演出

## 次のタスク
- Cloud Run での実機確認の結果を反映（不具合があれば修正）
- 実機ブラウザで他バイオームと操作感を確認
- 第2段階：GLB 差し込み口の汎用化、エンティティ GLB 化ほか（`docs/threejs-migration.md`）
