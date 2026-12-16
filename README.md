# Liminal Archive

閉店後のスーパーの地下倉庫から迷い込む、一人称 3D リミナルスペース探索ゲーム（PHP 8.x + Three.js r187 + 外部 Web API 連携）。

> **開発仕様の正本**：詳細な仕様・禁止事項は [`CLAUDE.md`](./CLAUDE.md) を参照してください。直近の作業履歴は [`docs/handoff.md`](./docs/handoff.md) に記録しています。

## 特徴
* **サーバー側プロシージャル生成 × Three.js r187 描画**：21×21 セル視界カリング、実写 PBR テクスチャ・GLB 家具、1F/2F 実階段・エレベーター遷移に対応。
* **7 つの探索エリア**：Level 0（ロビー・固定スタート）／無限図書館／プール＆地下貯水池／歪な病院／深夜の駐車場／偽物の青空と芝生（Dreamcore）／夜の袋小路。
* **API キー不要の外部 Web API 連携**（PHP プロキシ＆ローカルキャッシュ＋エラー時フォールバック付き）：
  * 青空文庫（図書館の本）
  * Metropolitan Museum of Art Collection API / 国土地理院空中写真 / Open Library Covers / NASA Images / Wikimedia Commons（屋内ビジュアル展示）
  * Dog CEO API（規制モード）
  * Open-Meteo / USNO 月齢 / NOAA 宇宙天気 / 国土地理院 標高 API 等

## ディレクトリ構成

```text
liminal-archive/
├── backrooms/              # Liminal Archive 本体（Cloud Run の `/` にデプロイ）
│   ├── index.php           # エントリポイント
│   ├── maze.php            # Level 0 生成・ワールドウィンドウ生成
│   ├── layout.php          # 屋内 4 エリア共通レイアウト生成（BSP・2F・BFS）
│   ├── areas.php           # 遷移先 6 エリア定義・生成
│   ├── api_*.php           # チャンク配信・外部 Web API プロキシ群
│   ├── app.js              # 移動・当たり判定・インタラクト・進行管理
│   ├── three_world.js      # Three.js r187 描画・ライティング・GLB ローダー
│   ├── assets/             # CC0 PBR テクスチャ＆正規化済み GLB モデル
│   └── vendor/three/       # Three.js r187（MIT、ローカル同梱）
├── api/, lib/, css/, js/, index.php, config.php
│                           # 同梱アプリ BOARD SHIFT（Cloud Run の `/board-shift/` に配置）
├── docs/handoff.md         # 開発引き継ぎ・変更ログ
├── CLAUDE.md               # 仕様の唯一の正本
├── AGENTS.md               # エージェント向け参照ルール
└── Dockerfile              # Google Cloud Run 用ビルド定義
```

## ローカル実行

### PHP 組み込みサーバー（最速）
```bash
php -S 127.0.0.1:8080 -t backrooms
```
ブラウザで `http://127.0.0.1:8080/` を開きます。

### Docker
```bash
docker build -t liminal-archive .
docker run --rm -p 8080:8080 liminal-archive
```

## デプロイ
`main` ブランチへの `git push` で Google Cloud Run に自動ビルド・デプロイされます。

## アセットクレジット
* 3D 家具・PBR テクスチャ：Poly Haven（CC0 1.0）— 詳細は [`backrooms/assets/models/SOURCES.md`](./backrooms/assets/models/SOURCES.md) および [`backrooms/assets/textures/lobby/SOURCES.md`](./backrooms/assets/textures/lobby/SOURCES.md) を参照。
* 3D エンジン：Three.js r187（MIT License）。
