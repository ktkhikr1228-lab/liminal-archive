# Lobby PBR Textures Sources (CC0 / 1K JPG / OpenGL Normal)

Backrooms / Level 0 ロビー（Three.js / WebGL）向けに調達した実写スキャン CC0 PBR テクスチャ 3 セットの出典・仕様一覧です。
すべて **1024×1024 (1K) `.jpg`**、**OpenGL 形式ノーマルマップ（`NormalGL` / `nor_gl`）**、4 マップ単独構成（`color.jpg` / `normal.jpg` / `roughness.jpg` / `ao.jpg`）で統一しています。

---

## 1. 壁（`wall/`）— Beige Wall 001
- **配布元**: Poly Haven
- **アセット ID**: `beige_wall_001`
- **URL**: https://polyhaven.com/a/beige_wall_001
- **ライセンス**: CC0 1.0 Universal (Public Domain)
- **解像度 / 形式**: 1024×1024 / JPG
- **Normal 形式**: OpenGL（Poly Haven `nor_gl` を取得）
- **マップ構成 & サイズ**（小計: 447.4 KB）:
  - `color.jpg` (`Diffuse`): 32.3 KB
  - `normal.jpg` (`nor_gl`): 149.8 KB
  - `roughness.jpg` (`Rough`): 147.7 KB
  - `ao.jpg` (`AO`): 117.6 KB
- **タイリング適性の所見**:
  - 大きなシミ・剥がれ・目立つ傷がない均一な微細凹凸のベージュ漆喰／壁紙質感。長い廊下で連続タイリングしても繰り返しパターンが目立ちにくく、Three.js の `material.color` で Level 0 特有の黄ばみへ自然に色味調整できます。

---

## 2. 床（`floor/`）— Carpet 016
- **配布元**: ambientCG
- **アセット ID**: `Carpet016`
- **URL**: https://ambientcg.com/view?id=Carpet016
- **ライセンス**: CC0 1.0 Universal (Public Domain)
- **解像度 / 形式**: 1024×1024 / JPG
- **Normal 形式**: OpenGL（`Carpet016_1K-JPG_NormalGL.jpg` を抽出。`NormalDX` は未使用）
- **マップ構成 & サイズ**（小計: 4,703.0 KB / 約 4.59 MB）:
  - `color.jpg` (`Color`): 1,179.4 KB
  - `normal.jpg` (`NormalGL`): 2,128.9 KB
  - `roughness.jpg` (`Roughness`): 670.7 KB
  - `ao.jpg` (`AmbientOcclusion`): 724.0 KB
- **タイリング適性の所見**:
  - ベージュ〜アイボリー系のループ／ウール調オフィスカーペット。毛足の細かな凹凸と Roughness / AO の陰影ムラが自然で、広いロビー床に敷き詰めても継ぎ目が出にくい構成です。

---

## 3. 天井（`ceiling/`）— Office Ceiling 001
- **配布元**: ambientCG
- **アセット ID**: `OfficeCeiling001`
- **URL**: https://ambientcg.com/view?id=OfficeCeiling001
- **ライセンス**: CC0 1.0 Universal (Public Domain)
- **解像度 / 形式**: 1024×1024 / JPG
- **Normal 形式**: OpenGL（`OfficeCeiling001_1K-JPG_NormalGL.jpg` を抽出。`NormalDX` は未使用）
- **マップ構成 & サイズ**（小計: 3,069.0 KB / 約 3.00 MB）:
  - `color.jpg` (`Color`): 150.1 KB
  - `normal.jpg` (`NormalGL`): 1,803.9 KB
  - `roughness.jpg` (`Roughness`): 296.6 KB
  - `ao.jpg` (`AmbientOcclusion`): 818.4 KB
- **タイリング適性の所見**:
  - オフィス用の吸音天井タイルグリッド。格子ラインと微細凹凸が規則的にタイル化されているため、Three.js の UV リピート数を部屋のグリッド幅と合わせるだけでそのままオフィス天井として違和感なく繋がります。

---

## 合計容量
- **全 12 ファイル合計**: **8.03 MB（8,219.3 KB）**
- ※ Three.js で `aoMap` を有効にする際は、対象ジオメトリに `uv2`（または Three.js r151+ の既定 `uv` 共有）を設定し、`normalMapType = THREE.TangentSpaceNormalMap`（既定・OpenGL）で使用してください。

---

## 取り込み時の再圧縮（liminal-archive）
- 上記の元ファイル（合計 8.03 MB）を 1024×1024 のまま Pillow で JPEG 品質 84・progressive に再圧縮
- `normal.jpg` は色差を間引かない 4:4:4（法線の向きが崩れないように）、`roughness.jpg` / `ao.jpg` は 1 チャンネル（グレースケール）
- 合計 **2.22 MB**：wall/color.jpg 22 KB / wall/normal.jpg 144 KB / wall/roughness.jpg 130 KB / wall/ao.jpg 100 KB / floor/color.jpg 166 KB / floor/normal.jpg 511 KB / floor/roughness.jpg 210 KB / floor/ao.jpg 245 KB / ceiling/color.jpg 36 KB / ceiling/normal.jpg 296 KB / ceiling/roughness.jpg 79 KB / ceiling/ao.jpg 336 KB
- Three.js では `color` のみ `SRGBColorSpace`、`normal` / `roughness` / `ao` は `NoColorSpace`。`aoMap.channel = 1`（`uv1` を使用）
