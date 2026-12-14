# AGENTS.md
- **仕様の唯一の正解は、リポジトリ直下の `CLAUDE.md` を参照すること**（`backrooms/DESIGN.md` や `docs/handoff.md` の古い記述と矛盾する場合は `CLAUDE.md` を優先する）
- 本番リポジトリ: `C:\Users\katao\Dev\liminal-archive`（GitHub `ktkhikr1228-lab/liminal-archive` の `main` ブランチ）
- デプロイ先: Google Cloud Run（`main` への `git push` で自動ビルド・デプロイ）
- 3D アセット（`.glb`）: `backrooms/assets/models/` に配置（`+Y Up`・底面 `Y=0`・全トランスフォーム適用）
- 引き継ぎ: 作業開始時に `docs/handoff.md` を読み、作業終了時に進捗と残タスクを更新すること
