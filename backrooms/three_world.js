/**
 * Three.js 描画レイヤー（第1段階）
 * - 迷路セル（床・壁・天井・垂れ壁・水面・照明パネル）を maze.php のセルデータから生成
 * - 天井照明はカメラ近くの数灯だけ実ライト（PointLight プール）、残りは発光パネル
 * - 霧・バイオーム別の背景色（屋外は透明にして CSS の空レイヤーを見せる）
 * - RoomEnvironment の環境マップで金属マテリアルが暗くならないようにする
 * - 開始の部屋の "vending" プロップ（セル -1,-1）に assets/models/test_vending.glb を 1 台配置（当たり判定あり）
 *   自販機は壁際かつ部屋の隅に寄せ、通路側に余裕を持たせる
 * - 額縁絵画は Met Museum の画像（api_art.php で同一オリジン化）をテクスチャに貼る
 * - ロビー（Level 0）はクリーンな写真寄り：実写 PBR 4 マップ（assets/textures/lobby/）、ワールド座標 UV、
 *   頂点カラーの擬似 AO（壁の床際・天井際、床・天井の壁際）、巾木、自販機・筐体の接地影
 *   他のセルの自販機は第1段階では仮の箱（第2段階で GLB 化）
 *
 * 座標系：app.js は CSS 時代の px 単位（1px = 1cm、y は下向き、床 y=+160px）。
 * ここでは 1 unit = 1m、y 上向き、床 y=0、目の高さ 1.6m に変換する。
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const PX = 0.01;           // app.js の px → m
const EYE_H = 1.6;         // 目の高さ（CSS の floorY=160px）
const WALL_T = 0.12;       // 壁の厚み（各セルの内側に張る）
const FOV_DEG = 62;        // 縦画角。広すぎない建築写真寄り
const FOV_ZOOM_DEG = 40;   // 右クリック ズーム時（旧 CSS perspective 580px → 960px と同じ倍率）
const MAX_LIGHTS = 6;      // 実ライトにする天井照明の数
// 描画距離：app.js の VIEW_RADIUS（13×13 セル）の端は最短でも 6×3.4 ≒ 20.4m 先。
// 霧をその手前で閉じ、セルの出し入れが見えないようにする（Fog は線形なので near/far で濃さを調整）
const FOG_NEAR = 6, FOG_FAR = 20, CAMERA_FAR = 26;
const VENDING_URL = "assets/models/test_vending.glb";
const GLB_VENDING_CELL = "-1,-1"; // maze.php が開始の部屋に必ず置く自販機セル

// バイオーム別の色（style.css の配色を踏襲）
const BIOMES = {
  // ロビーは PBR の color マップへの乗算色。蛍光灯は約 4200K（わずかに黄緑寄りの暖白）、霧は暗めのベージュグレー
  lobby:     { floor: 0xc9b07a, wall: 0xfff4cc, ceil: 0xeee6cc, light: 0xf7e8c0, fog: 0x5e5749, pbr: true },
  poolrooms: { floor: 0x0284c7, wall: 0xbae6fd, ceil: 0xcfeff5, light: 0xecfeff, fog: 0x5aa6b8 },
  suburbia:  { floor: 0x3f3b33, wall: 0xbfb5a2, ceil: 0x4a443c, light: 0xffd9a0, fog: 0x2a2520 },
  mall:      { floor: 0x2d2133, wall: 0x56375e, ceil: 0x2a1f30, light: 0xf5e1ff, fog: 0x1c1420 },
  library:   { floor: 0x3b2618, wall: 0x633d24, ceil: 0x2e1d10, light: 0xfef08a, fog: 0x1e140c },
  parking:   { floor: 0x1c2026, wall: 0x374151, ceil: 0x1f2937, light: 0xfff1c4, fog: 0x111827, outdoor: true },
  dreamcore: { floor: 0x4d7c3f, wall: 0xe2e8f0, ceil: 0xe2e8f0, light: 0xffffff, fog: 0xbfe3f5, outdoor: true },
};

// ---- 手続き生成テクスチャ（タイル目地・壁紙の縦縞） ----
// 2 の累乗サイズ＋ミップマップ＋最大異方性フィルタで、斜めから見ても滲まないようにする
function canvasTexture(w, h, draw, repeatX, repeatY, anisotropy) {
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  draw(cv.getContext("2d"), w, h);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = anisotropy;
  return tex;
}
// うっすらした粒状ノイズ（カーペット・天井ボードの質感）
function speckle(g, w, h, alpha, count) {
  for (let i = 0; i < count; i++) {
    g.fillStyle = Math.random() < 0.5 ? `rgba(0,0,0,${alpha})` : `rgba(255,255,255,${alpha})`;
    g.fillRect(Math.random() * w, Math.random() * h, 2, 2);
  }
}
// 1 リピート = タイル 1 枚。目地は 2 本（上・左）だけ描き、つなぎ目で太さが揃うようにする
const gridTex = (repeat, line, aniso) => canvasTexture(512, 512, (g, w, h) => {
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);
  speckle(g, w, h, 0.05, 6000);
  g.fillStyle = "rgba(0,0,0,0.24)"; g.fillRect(0, 0, w, line); g.fillRect(0, 0, line, h);
  g.fillStyle = "rgba(255,255,255,0.10)"; g.fillRect(0, line, w, 2); g.fillRect(line, 0, 2, h);
}, repeat, repeat, aniso);
// 壁紙：横 1 リピート = 縦縞 1 周期、縦は壁 1 枚ぶん（縦長キャンバスで高さ方向も鮮明に）
const stripeTex = (aniso) => canvasTexture(256, 1024, (g, w, h) => {
  const grad = g.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, "#fff"); grad.addColorStop(0.86, "#e6e6e6"); grad.addColorStop(0.93, "#9a9a9a"); grad.addColorStop(1, "#555");
  g.fillStyle = grad; g.fillRect(0, 0, w, h);
  g.fillStyle = "rgba(0,0,0,0.10)"; g.fillRect(0, 0, w / 2, h);
  g.fillStyle = "rgba(0,0,0,0.12)"; g.fillRect(w / 2 - 3, 0, 3, h);   // 縞の境目に細い影
  g.fillStyle = "rgba(255,255,255,0.10)"; g.fillRect(w / 2, 0, 3, h);
  speckle(g, w, h * 0.86, 0.03, 2500);
  g.fillStyle = "rgba(0,0,0,0.35)"; g.fillRect(0, h - 40, w, 6);         // 巾木の上端
}, 10, 1, aniso);

// 額縁絵画の代わりに出す絵（画像が来るまで／取得失敗時）。無地の板にならないよう人物の肖像風に描く
const portraitFallbackTex = () => canvasTexture(256, 320, (g, w, h) => {
  const bg = g.createRadialGradient(w * 0.5, h * 0.4, 10, w * 0.5, h * 0.5, h * 0.7);
  bg.addColorStop(0, "#6b5a3a"); bg.addColorStop(1, "#1f170d");
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  g.fillStyle = "#2a2118";                                   // 肩・胴
  g.beginPath(); g.ellipse(w * 0.5, h * 1.02, w * 0.42, h * 0.36, 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = "#b08a64";                                   // 顔
  g.beginPath(); g.ellipse(w * 0.5, h * 0.42, w * 0.15, h * 0.15, 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = "#3a2a1a";                                   // 髪
  g.beginPath(); g.ellipse(w * 0.5, h * 0.33, w * 0.17, h * 0.1, 0, Math.PI, Math.PI * 2); g.fill();
  speckle(g, w, h, 0.06, 3000);                              // 古い油絵のひび
}, 1, 1, 4);
// 窓の向こうの廃墟（夜空・崩れたビル・隙間の怪物の目）
const ruinWindowTex = () => canvasTexture(512, 352, (g, w, h) => {
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, "#0b1222"); sky.addColorStop(1, "#334155");
  g.fillStyle = sky; g.fillRect(0, 0, w, h);
  g.fillStyle = "#05070c";
  const bld = [[0.02, 0.45, 0.16], [0.2, 0.3, 0.14], [0.37, 0.55, 0.12], [0.62, 0.25, 0.2], [0.85, 0.5, 0.14]];
  for (const [x, top, bw] of bld) g.fillRect(x * w, top * h, bw * w, h);
  g.fillStyle = "rgba(253,224,71,0.55)";                     // まばらな窓明かり
  for (let i = 0; i < 18; i++) g.fillRect(((i * 97) % 100) / 100 * w, (0.55 + ((i * 37) % 40) / 100) * h, 5, 7);
  g.fillStyle = "#fef08a";                                   // 隙間の怪物の目
  g.beginPath(); g.arc(w * 0.565, h * 0.62, 3, 0, Math.PI * 2); g.fill();
  g.fillStyle = "#475569";                                   // 窓の十字の桟
  g.fillRect(w / 2 - 6, 0, 12, h); g.fillRect(0, h / 2 - 6, w, 12);
}, 1, 1, 4);

// ---- 実写 PBR（ロビー）。color だけ sRGB、normal / roughness / ao はリニア ----
const PBR_BASE = "assets/textures/lobby/";
function loadPbr(loader, part, aniso) {
  const load = (name, srgb) => {
    const t = loader.load(`${PBR_BASE}${part}/${name}.jpg`);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = aniso;
    return t;
  };
  const aoMap = load("ao", false);
  aoMap.channel = 1; // aoMap は uv1 を使う（mergeStatic で uv をコピーして用意する）
  return { map: load("color", true), normalMap: load("normal", false), roughnessMap: load("roughness", false), aoMap };
}
// ワールド座標で UV を張るときの 1 リピートの大きさ（m）
const TILE_WALL = 1.6;
// 床・天井はセル 3.4m あたりの枚数（整数なのでセル境界で模様が揃う）。
// 天井テクスチャは 6×6 枚のボードなので 1 枚/セル → ボード 1 枚 ≒ 57cm（実際のオフィス天井と同程度）
const CELL_DIV_FLOOR = 3, CELL_DIV_CEIL = 1;

// 接地影（中心が濃く外へぼける黒の円）
const blobShadowTex = () => {
  const t = canvasTexture(128, 128, (g, w, h) => {
    const r = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    r.addColorStop(0, "rgba(0,0,0,0.62)"); r.addColorStop(0.55, "rgba(0,0,0,0.32)"); r.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = r; g.fillRect(0, 0, w, h);
  }, 1, 1, 1);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
};

// 擬似 AO 用の帯の幅（m）
const AO_WALL_LO = 0.34, AO_WALL_HI = 0.28, AO_FLOOR = 0.42;

export function createWorld({ container, cellSize, artUrl = "" }) {
  const CS = cellSize * PX;

  // ---- renderer / scene / camera ----
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.92; // 白飛びさせない写真寄り
  renderer.domElement.className = "three-canvas";
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(BIOMES.lobby.fog, FOG_NEAR, FOG_FAR);
  scene.background = new THREE.Color(BIOMES.lobby.fog);

  // 環境マップ（金属・ガラスの映り込み用。部屋全体のベースの明るさにもなる）
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.3;
  pmrem.dispose();

  // 間接光：天井側は蛍光灯の暖白、地面側はカーペットの照り返し（くすんだ黄土色）
  const HEMI_SKY = 0xf1e7cc, HEMI_GROUND = 0x6e5a32, HEMI_LOBBY = 0.8;
  const hemi = new THREE.HemisphereLight(HEMI_SKY, HEMI_GROUND, HEMI_LOBBY);
  scene.add(hemi);

  const camera = new THREE.PerspectiveCamera(FOV_DEG, 1, 0.05, CAMERA_FAR);
  camera.rotation.order = "YXZ";
  scene.add(camera);

  // 懐中電灯（カメラに追従するスポットライト）
  const flashlight = new THREE.SpotLight(0xfff3d6, 14, 16, 0.5, 0.55, 1.6);
  flashlight.position.set(0.15, -0.15, 0);
  flashlight.target.position.set(0, 0, -1);
  camera.add(flashlight, flashlight.target);

  // 天井照明の実ライト・プール
  const lightPool = [];
  for (let i = 0; i < MAX_LIGHTS; i++) {
    const pl = new THREE.PointLight(BIOMES.lobby.light, 0, 9, 1.6);
    scene.add(pl);
    lightPool.push(pl);
  }

  // ---- 共有ジオメトリ・マテリアル ----
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const unitPlane = new THREE.PlaneGeometry(1, 1);
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const floorMap = gridTex(7, 10, maxAniso);   // 0.49m 角のカーペットタイル
  const ceilMap = gridTex(5, 14, maxAniso);    // 0.68m 角の天井ボード
  const wallMap = stripeTex(maxAniso);

  // ロビーの実写 PBR（読み込みは 1 回。12 枚・約 2.2MB）
  const texLoader = new THREE.TextureLoader();
  let lobbyPbr = null;
  const pbrFor = () => lobbyPbr || (lobbyPbr = {
    wall: loadPbr(texLoader, "wall", maxAniso),
    floor: loadPbr(texLoader, "floor", maxAniso),
    ceil: loadPbr(texLoader, "ceiling", maxAniso),
  });

  const biomeMats = new Map();
  function matsFor(biome) {
    if (biomeMats.has(biome)) return biomeMats.get(biome);
    const b = BIOMES[biome] || BIOMES.lobby;
    let floor, wall, ceil, header;
    if (b.pbr) {
      // UV はワールド座標（mergeStatic で張る）。roughness は roughnessMap にそのまま従う
      const t = pbrFor();
      const std = (color, maps, tile, extra = {}) => {
        const mat = new THREE.MeshStandardMaterial({ color, ...maps, roughness: 1, metalness: 0, vertexColors: true, ...extra });
        mat.userData.tile = tile;
        return mat;
      };
      wall = std(b.wall, t.wall, TILE_WALL, { normalScale: new THREE.Vector2(0.8, 0.8) });
      header = std(new THREE.Color(b.wall).multiplyScalar(0.82), t.wall, TILE_WALL);
      floor = std(b.floor, t.floor, null, { normalScale: new THREE.Vector2(1.2, 1.2) });
      ceil = std(b.ceil, t.ceil, null);
      floor.userData.cellUV = "floor";
      ceil.userData.cellUV = "ceil";
      // 天井ボードの目地は roughness が低く（〜0.2）、蛍光灯の映り込みが筋状に光るので下限を設ける
      ceil.onBeforeCompile = (sh) => {
        sh.fragmentShader = sh.fragmentShader.replace("#include <roughnessmap_fragment>",
          "#include <roughnessmap_fragment>\n\troughnessFactor = max(roughnessFactor, 0.6);");
      };
      ceil.customProgramCacheKey = () => "lobby-ceil-rough-min";
    } else {
      floor = new THREE.MeshStandardMaterial({ color: b.floor, map: floorMap, roughness: 0.95, vertexColors: true });
      wall = new THREE.MeshStandardMaterial({ color: b.wall, map: wallMap, roughness: 0.9, vertexColors: true });
      ceil = new THREE.MeshStandardMaterial({ color: b.ceil, map: ceilMap, roughness: 0.95, vertexColors: true });
      header = new THREE.MeshStandardMaterial({ color: new THREE.Color(b.wall).multiplyScalar(0.6), roughness: 0.9 });
    }
    const m = {
      floor, wall, ceil, header,
      light: new THREE.MeshStandardMaterial({ color: 0x000000, emissive: b.light, emissiveIntensity: 1.6 }),
      lightBad: new THREE.MeshStandardMaterial({ color: 0x000000, emissive: b.light, emissiveIntensity: 1.6 }),
    };
    biomeMats.set(biome, m);
    return m;
  }
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x22d3ee, transparent: true, opacity: 0.45, roughness: 0.08, metalness: 0.1, depthWrite: false,
  });
  // 壁掛けの絵・窓：壁から少し浮かせ、さらに polygonOffset で手前に描いて Z-fighting を防ぐ
  const decalOpts = { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 };
  const paintingMat = new THREE.MeshStandardMaterial({ map: portraitFallbackTex(), roughness: 0.8, ...decalOpts });
  const ruinTex = ruinWindowTex();
  const windowMat = new THREE.MeshStandardMaterial({
    map: ruinTex, emissiveMap: ruinTex, emissive: 0xffffff, emissiveIntensity: 0.55, roughness: 0.3, ...decalOpts,
  });
  if (artUrl) {
    // 読み込み完了後に map を差し替える（差し替え前もフォールバックの絵が出ているので無地にはならない）
    new THREE.TextureLoader().load(artUrl, (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = maxAniso;
      const old = paintingMat.map;
      paintingMat.map = tex;
      paintingMat.needsUpdate = true;
      old?.dispose();
    }, undefined, () => console.warn("[three_world] 絵画画像の読み込みに失敗。代わりの絵を表示します"));
  }
  const shadowMat = new THREE.MeshBasicMaterial({
    map: blobShadowTex(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  });
  const propMats = {};
  const propMat = (color, emissive = 0, ei = 0) => {
    const key = `${color}/${emissive}/${ei}`;
    return propMats[key] || (propMats[key] = new THREE.MeshStandardMaterial({
      color, emissive, emissiveIntensity: ei, roughness: 0.7,
    }));
  };

  function addBox(group, mat, w, h, d, x, y, z, ry = 0) {
    const mesh = new THREE.Mesh(unitBox, mat);
    mesh.scale.set(w, h, d);
    mesh.position.set(x, y, z);
    mesh.rotation.y = ry;
    group.add(mesh);
    return mesh;
  }

  // 床際・天井際に頂点の段を入れた箱（擬似 AO の帯用）。底面 y=0。側面の v は高さに比例させて元の貼り方を保つ
  function bandBox(w, h, d) {
    const geo = new THREE.BoxGeometry(w, h, d, 1, 3, 1);
    const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv;
    const lo = Math.min(AO_WALL_LO, h * 0.3), hi = Math.min(AO_WALL_HI, h * 0.3);
    for (let i = 0; i < pos.count; i++) {
      const t = Math.round((pos.getY(i) / h + 0.5) * 3); // 0..3 の段
      const y = [0, lo, h - hi, h][t];
      pos.setY(i, y);
      if (Math.abs(nor.getY(i)) < 0.5) uv.setY(i, y / h);
    }
    return geo;
  }
  function addBand(group, mat, w, h, d, x, z, ao) {
    const mesh = new THREE.Mesh(bandBox(w, h, d), mat);
    mesh.position.set(x, 0, z);
    mesh.userData.ao = ao;
    group.add(mesh);
    return mesh;
  }
  // 床・天井用：外周から AO_FLOOR の位置に段を入れた 3×3 分割の平面（単位サイズ。uv は位置どおり）
  const bandPlane = (() => {
    const geo = new THREE.PlaneGeometry(1, 1, 3, 3);
    const pos = geo.attributes.position, uv = geo.attributes.uv;
    const inner = 0.5 - AO_FLOOR / CS;
    const remap = (v) => (Math.abs(Math.abs(v) - 1 / 6) < 1e-4 ? Math.sign(v) * inner : v);
    for (let i = 0; i < pos.count; i++) {
      pos.setXY(i, remap(pos.getX(i)), remap(pos.getY(i)));
      uv.setXY(i, pos.getX(i) + 0.5, pos.getY(i) + 0.5);
    }
    return geo;
  })();
  // 擬似 AO（頂点カラー）：壁は床際 0.6 → 帯の上で 1、天井際 0.8
  const aoWall = (x, y, z, h) => (y < 1e-3 ? 0.6 : y > h - 1e-3 ? 0.8 : 1);
  // 床・天井は壁のある辺に近い頂点ほど暗く
  function aoEdges(c, edgeDark) {
    const x0 = c.gx * CS, z0 = c.gz * CS;
    return (x, y, z) => {
      const e = 1e-3;
      const near = (c.walls.N && z - z0 < e) || (c.walls.S && z0 + CS - z < e) ||
                   (c.walls.W && x - x0 < e) || (c.walls.E && x0 + CS - x < e);
      return near ? edgeDark : 1;
    };
  }
  // 巾木（高さ 9cm・厚み 1.5cm）：壁と同じマテリアルで頂点カラーを焦げ茶寄りにし、draw call を増やさない
  const BASEBOARD_H = 0.09, BASEBOARD_T = 0.015, BASEBOARD_TINT = [0.5, 0.43, 0.33];
  const aoBaseboard = (x, y) => (y > BASEBOARD_H - 1e-3 ? BASEBOARD_TINT.map((v) => v * 1.12) : BASEBOARD_TINT.map((v) => v * 0.8));
  // 接地影（足元に 1 枚）
  function addShadow(group, w, d, x, z, ry = 0) {
    const sh = new THREE.Mesh(unitPlane, shadowMat);
    sh.rotation.set(-Math.PI / 2, ry, 0, "YXZ"); // 寝かせてから向きを合わせる
    sh.scale.set(w, d, 1);
    sh.position.set(x, 0.004, z);
    sh.userData.keepUV = true;
    group.add(sh);
  }

  // 壁の内側（セル中心側）の位置と、壁から部屋へ向く回転
  function wallFrame(c, side, inset) {
    const x0 = c.gx * CS, z0 = c.gz * CS, cx = x0 + CS / 2, cz = z0 + CS / 2;
    switch (side) {
      case "N": return { x: cx, z: z0 + inset, ry: 0 };
      case "S": return { x: cx, z: z0 + CS - inset, ry: Math.PI };
      case "W": return { x: x0 + inset, z: cz, ry: Math.PI / 2 };
      case "E": return { x: x0 + CS - inset, z: cz, ry: -Math.PI / 2 };
    }
    return null;
  }
  const firstWall = (c) => ["N", "S", "W", "E"].find((s) => c.walls[s]) || null;
  // 壁 side に沿って、直交する壁がある側（部屋の隅）へ寄せる量。通路側に余白を残すため
  const ALONG = { N: ["W", "E", 1, 0], S: ["W", "E", 1, 0], W: ["N", "S", 0, 1], E: ["N", "S", 0, 1] };
  function slideToCorner(c, side, f, halfW) {
    const [neg, pos, ax, az] = ALONG[side];
    const room = CS / 2 - WALL_T - halfW - 0.04;  // 隅の壁との隙間 4cm
    const dir = c.walls[neg] ? -1 : c.walls[pos] ? 1 : 0;
    return { ...f, x: f.x + ax * dir * room, z: f.z + az * dir * room };
  }

  // ---- 自販機 GLB（1 回だけ読み込んで各アンカーに複製） ----
  let vendingTemplate = null;
  let vendingFailed = false;
  const vendingAnchors = new Set();
  function fillVendingAnchor(anchor) {
    if (anchor.userData.filled) return;
    if (vendingTemplate) {
      anchor.add(vendingTemplate.clone(true));
    } else if (vendingFailed) {
      addBox(anchor, propMat(0xb91c1c, 0x7f1d1d, 0.4), 0.92, 1.8, 0.8, 0, 0.9, 0.0175);
    } else {
      return;
    }
    anchor.userData.filled = true;
  }
  new GLTFLoader().load(
    VENDING_URL,
    (gltf) => {
      vendingTemplate = gltf.scene;
      vendingAnchors.forEach(fillVendingAnchor);
    },
    undefined,
    (err) => {
      console.warn("[three_world] vending GLB の読み込みに失敗。仮の箱で代用します", err);
      vendingFailed = true;
      vendingAnchors.forEach(fillVendingAnchor);
    },
  );
  // GLB の寸法（Blender 書き出し時）：幅 0.92 / 奥行 -0.385〜+0.42（正面 +Z）
  const VENDING_BACK = 0.385, VENDING_FRONT = 0.42, VENDING_HALF_W = 0.46;

  // ---- セル生成 ----
  const mounted = new Map();   // key → { group, lights: [{pos, color, bad}], solids: [box], anchors }
  const solidsByCell = new Map();

  function buildCell(c) {
    const m = matsFor(c.biome);
    const wh = (c.wallH || 320) * PX;
    const x0 = c.gx * CS, z0 = c.gz * CS, cx = x0 + CS / 2, cz = z0 + CS / 2;
    const group = new THREE.Group();
    const lights = [];
    const solids = [];
    const anchors = [];
    let interactAt = null;   // [E] の反応位置（プロップの正面）。null ならセル中心

    // セルごとの UV 回転（90° 単位）とオフセット：同じ模様の連続感を抑える
    const hc = (Math.imul(c.gx, 73856093) ^ Math.imul(c.gz, 19349663)) >>> 0;
    const cellUV = { cx, cz, rot: hc % 4, off: ((hc >>> 4) % 97) / 97 };

    // 床
    const floor = new THREE.Mesh(bandPlane, m.floor);
    floor.rotation.x = -Math.PI / 2;
    floor.scale.set(CS, CS, 1);
    floor.position.set(cx, 0, cz);
    floor.userData.ao = aoEdges(c, 0.72);
    floor.userData.cellUV = cellUV;
    group.add(floor);

    // 天井＋照明パネル（屋外は天井なし）
    if (!c.outdoor) {
      const ceil = new THREE.Mesh(bandPlane, m.ceil);
      ceil.rotation.x = Math.PI / 2;
      ceil.scale.set(CS, CS, 1);
      ceil.position.set(cx, wh, cz);
      ceil.userData.ao = aoEdges(c, 0.8);
      ceil.userData.cellUV = cellUV;
      group.add(ceil);
      if ((c.gx + c.gz) % 2 === 0) {
        addBox(group, c.lightBad ? m.lightBad : m.light, 1.15, 0.04, 0.48, cx, wh - 0.02, cz);
        lights.push({ pos: new THREE.Vector3(cx, wh - 0.3, cz), color: BIOMES[c.biome]?.light ?? 0xfffbe0, bad: !!c.lightBad });
      }
    }

    // 水面
    if (c.water) {
      const water = new THREE.Mesh(unitPlane, waterMat);
      water.rotation.x = -Math.PI / 2;
      water.scale.set(CS, CS, 1);
      water.position.set(cx, 0.52, cz);
      water.renderOrder = 1;
      group.add(water);
    }

    // 壁（セルの内側に厚み WALL_T で張る → 隣接セルの壁と重ならない）。床際・天井際に擬似 AO の帯
    const aoW = (x, y, z) => aoWall(x, y, z, wh);
    if (c.walls.N) addBand(group, m.wall, CS, wh, WALL_T, cx, z0 + WALL_T / 2, aoW);
    if (c.walls.S) addBand(group, m.wall, CS, wh, WALL_T, cx, z0 + CS - WALL_T / 2, aoW);
    if (c.walls.W) addBand(group, m.wall, WALL_T, wh, CS, x0 + WALL_T / 2, cz, aoW);
    if (c.walls.E) addBand(group, m.wall, WALL_T, wh, CS, x0 + CS - WALL_T / 2, cz, aoW);
    // 巾木（屋内のみ）
    if (!c.outdoor) {
      const bt = WALL_T + BASEBOARD_T, by = BASEBOARD_H / 2;
      const bb = (w, d, x, z) => { addBox(group, m.wall, w, BASEBOARD_H, d, x, by, z).userData.ao = aoBaseboard; };
      if (c.walls.N) bb(CS, bt, cx, z0 + bt / 2);
      if (c.walls.S) bb(CS, bt, cx, z0 + CS - bt / 2);
      if (c.walls.W) bb(bt, CS, x0 + bt / 2, cz);
      if (c.walls.E) bb(bt, CS, x0 + CS - bt / 2, cz);
    }

    // 部屋⇔廊下の境目の垂れ壁
    if (c.isDoorway && !c.outdoor) {
      const alongX = c.walls.W && c.walls.E;
      addBox(group, m.header, alongX ? CS : 0.14, 0.74, alongX ? 0.14 : CS, cx, wh - 0.37, cz);
    }

    // ---- プロップ（自販機は GLB、それ以外は第1段階の仮ジオメトリ） ----
    for (const p of c.props || []) {
      if (p === "vending" && `${c.gx},${c.gz}` !== GLB_VENDING_CELL) {
        // 第1段階：GLB は 1 台だけ。ほかの自販機は仮の箱
        const side = firstWall(c);
        const f = side ? slideToCorner(c, side, wallFrame(c, side, WALL_T + 0.41), 0.46) : { x: cx, z: cz, ry: 0 };
        addBox(group, propMat(0x991b1b, 0x7f1d1d, 0.3), 0.92, 1.8, 0.8, f.x, 0.9, f.z, f.ry);
        addShadow(group, 1.3, 1.15, f.x, f.z, f.ry);
        solids.push({ cx: f.x, cz: f.z, hx: 0.46, hz: 0.46 });
        interactAt = { x: f.x + Math.sin(f.ry) * 0.4, z: f.z + Math.cos(f.ry) * 0.4 };
      } else if (p === "vending") {
        const side = firstWall(c);
        const f = side
          ? slideToCorner(c, side, wallFrame(c, side, WALL_T + VENDING_BACK + 0.01), VENDING_HALF_W)
          : { x: cx, z: cz, ry: 0 };
        const anchor = new THREE.Group();
        anchor.position.set(f.x, 0, f.z);
        anchor.rotation.y = f.ry;
        group.add(anchor);
        anchors.push(anchor);
        // 接地影（本体の中心は正面方向へ (FRONT-BACK)/2 ずれている）
        const so = (VENDING_FRONT - VENDING_BACK) / 2;
        addShadow(group, 1.3, 1.2, f.x + Math.sin(f.ry) * so, f.z + Math.cos(f.ry) * so, f.ry);
        // 当たり判定（向きに合わせた AABB）
        const along = Math.abs(Math.sin(f.ry)) > 0.5; // 正面が ±X 向き
        const hx = along ? (VENDING_BACK + VENDING_FRONT) / 2 : VENDING_HALF_W;
        const hz = along ? VENDING_HALF_W : (VENDING_BACK + VENDING_FRONT) / 2;
        const off = (VENDING_FRONT - VENDING_BACK) / 2; // 中心のずれ（正面方向）
        solids.push({
          cx: f.x + Math.sin(f.ry) * off, cz: f.z + Math.cos(f.ry) * off, hx, hz,
        });
        interactAt = { x: f.x + Math.sin(f.ry) * VENDING_FRONT, z: f.z + Math.cos(f.ry) * VENDING_FRONT }; // 正面パネル
      } else if (p === "pillar") {
        addBand(group, m.wall, 0.68, wh, 0.68, cx, cz, aoW);
        solids.push({ cx, cz, hx: 0.34, hz: 0.34 });
      } else if (p === "arcade") {
        addBox(group, propMat(0x2a1640), 0.75, 1.9, 0.7, cx, 0.95, cz);
        addBox(group, propMat(0x000000, 0x5eead4, 1.2), 0.55, 0.42, 0.02, cx, 1.42, cz + 0.36);
        addShadow(group, 1.15, 1.1, cx, cz);
        solids.push({ cx, cz, hx: 0.375, hz: 0.35 });
        interactAt = { x: cx, z: cz + 0.35 };
      } else if (p === "escape_gate") {
        addBox(group, propMat(0x0b3d1f, 0x22c55e, 1.4), 1.2, 2.3, 0.15, cx, 1.15, cz);
      } else if (p === "pool_float") {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.1, 8, 16), propMat(0xf472b6));
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(cx, 0.56, cz);
        group.add(ring);
      } else if (p === "streetlamp") {
        addBox(group, propMat(0x4b5563), 0.12, 4.0, 0.12, cx, 2.0, cz);
        addBox(group, propMat(0x000000, 0xfff1c4, 2), 0.5, 0.12, 0.3, cx, 4.0, cz);
        lights.push({ pos: new THREE.Vector3(cx, 3.8, cz), color: 0xfff1c4, bad: false });
      } else if (p === "cone") {
        const cone = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.5, 8), propMat(0xf97316));
        cone.position.set(cx, 0.25, cz);
        group.add(cone);
      } else if (p === "full_sign") {
        addBox(group, propMat(0x000000, 0xef4444, 1.4), 1.2, 0.5, 0.08, cx, 1.2, cz);
      } else if (p === "white_doorframe") {
        const w = propMat(0xf8fafc);
        addBox(group, w, 0.1, 2.2, 0.12, cx - 0.5, 1.1, cz);
        addBox(group, w, 0.1, 2.2, 0.12, cx + 0.5, 1.1, cz);
        addBox(group, w, 1.1, 0.1, 0.12, cx, 2.2, cz);
      } else if (p === "floating_window") {
        addBox(group, propMat(0x1e293b, 0x93c5fd, 0.5), 1.2, 1.0, 0.06, cx, 2.0, cz);
      } else {
        // 壁掛け系：最初に見つかった壁に貼る
        const FACE_PROPS = {
          window_ruin: { mat: windowMat, border: 0.07 },
          painting:    { mat: paintingMat, border: 0.08 },
        };
        const WALL_PROPS = {
          window_ruin:  { w: 1.6, h: 1.1, y: 1.75, mat: propMat(0x1f2937) },   // 窓枠
          painting:     { w: 0.9, h: 1.1, y: 1.75, mat: propMat(0x5b3a1e) },   // 額縁
          house_porch:  { w: 1.2, h: 2.2, y: 1.1,  mat: propMat(0x7c4a24, 0xf59e0b, 0.25) },
          bookshelf:    { w: 2.6, h: 2.4, y: 1.2,  mat: propMat(0x4a2c17) },
          reading_desk: { w: 2.6, h: 2.4, y: 1.2,  mat: propMat(0x4a2c17) },
          shutter:      { w: 2.6, h: 2.2, y: 1.1,  mat: propMat(0x6b7280) },
          pool_ladder:  { w: 0.6, h: 1.5, y: 0.75, mat: propMat(0xd1d5db) },
        };
        const spec = WALL_PROPS[p];
        const side = spec && firstWall(c);
        if (side) {
          const f = wallFrame(c, side, WALL_T + 0.03);
          addBox(group, spec.mat, spec.w, spec.h, 0.06, f.x, spec.y, f.z, f.ry);
          const face = FACE_PROPS[p];
          if (face) {
            // 額縁（箱）の手前 1cm に絵・景色の面を貼る（壁・額縁と同一平面にしない）
            const g = wallFrame(c, side, WALL_T + 0.07);
            const pl = new THREE.Mesh(unitPlane, face.mat);
            pl.scale.set(spec.w - face.border * 2, spec.h - face.border * 2, 1);
            pl.position.set(g.x, spec.y, g.z);
            pl.rotation.y = g.ry;
            group.add(pl);
          }
          if (p === "bookshelf" || p === "reading_desk") interactAt = { x: f.x + Math.sin(f.ry) * 0.3, z: f.z + Math.cos(f.ry) * 0.3 };
        }
        // それ以外（exit_sign / bench / diving_board など）は第2段階で GLB 化
      }
    }

    const merged = mergeStatic(group);
    return { group, lights, solids, anchors, merged, interactAt };
  }

  // セル内の静的メッシュ（床・壁・天井・仮プロップ）をマテリアルごとに 1 つへ結合する。
  // 描画半径を広げても draw call が「セル数 × マテリアル数」程度に収まる。自販機アンカー（Group）は対象外
  function mergeStatic(group) {
    const buckets = new Map();
    for (const child of [...group.children]) {
      if (!child.isMesh) continue;
      child.updateMatrix();
      const geo = child.geometry.clone().applyMatrix4(child.matrix);
      prepareAttributes(geo, child);
      if (!buckets.has(child.material)) buckets.set(child.material, { geos: [], meshes: [] });
      const b = buckets.get(child.material);
      b.geos.push(geo);
      b.meshes.push(child);
    }
    const created = [];
    for (const [material, b] of buckets) {
      const geo = b.geos.length === 1 ? b.geos[0] : mergeGeometries(b.geos, false);
      if (!geo) { b.geos.forEach((g) => g.dispose()); continue; } // 属性が揃わないときは元のまま
      if (geo !== b.geos[0]) b.geos.forEach((g) => g.dispose());
      for (const m of b.meshes) {
        group.remove(m);
        if (m.geometry !== unitBox && m.geometry !== unitPlane && m.geometry !== bandPlane) m.geometry.dispose(); // セル専用（帯付きの箱・円錐など）
      }
      const mesh = new THREE.Mesh(geo, material);
      if (material.transparent) mesh.renderOrder = 1;
      group.add(mesh);
      created.push(geo);
    }
    return created;
  }

  // 結合前にワールド座標で UV・uv1・頂点カラー（擬似 AO）を揃える。
  // mergeGeometries は全ジオメトリの属性が同じ必要があるので、uv1 と color は全メッシュに付ける
  function prepareAttributes(geo, mesh) {
    const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv;
    const mat = mesh.material;
    if (!mesh.userData.keepUV && mat.userData.tile) {
      // 箱投影：法線の主軸で面を決め、メートル単位で貼る（セルをまたいでも模様が連続する）
      const t = mat.userData.tile;
      for (let i = 0; i < pos.count; i++) {
        const ax = Math.abs(nor.getX(i)), ay = Math.abs(nor.getY(i)), az = Math.abs(nor.getZ(i));
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (ay >= ax && ay >= az) uv.setXY(i, x / t, z / t);
        else if (ax >= az) uv.setXY(i, z / t, y / t);
        else uv.setXY(i, x / t, y / t);
      }
    } else if (mat.userData.cellUV && mesh.userData.cellUV) {
      // 床・天井：セル 3.4m に 3 枚。セル中心まわりに 90° 単位で回転（格子は崩れない）。床はさらにずらす
      const { cx, cz, rot, off } = mesh.userData.cellUV;
      const div = mat.userData.cellUV === "floor" ? CELL_DIV_FLOOR : CELL_DIV_CEIL;
      const n = div / CS;
      const shift = mat.userData.cellUV === "floor" ? off : 0;
      for (let i = 0; i < pos.count; i++) {
        let u = (pos.getX(i) - cx) * n, v = (pos.getZ(i) - cz) * n;
        for (let r = 0; r < rot; r++) [u, v] = [-v, u];
        uv.setXY(i, u + div / 2 + shift, v + div / 2 + shift);
      }
    }
    geo.setAttribute("uv1", uv.clone());
    const col = new Float32Array(pos.count * 3).fill(1);
    const ao = mesh.userData.ao;
    if (ao) {
      for (let i = 0; i < pos.count; i++) {
        const k = ao(pos.getX(i), pos.getY(i), pos.getZ(i));
        if (Array.isArray(k)) col.set(k, i * 3);
        else col.fill(k, i * 3, i * 3 + 3);
      }
    }
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  }

  function mountCell(c) {
    const key = `${c.gx},${c.gz}`;
    if (mounted.has(key)) return;
    const built = buildCell(c);
    scene.add(built.group);
    for (const a of built.anchors) { vendingAnchors.add(a); fillVendingAnchor(a); }
    mounted.set(key, built);
    solidsByCell.set(key, built.solids);
    lightsDirty = true;
  }

  function unmountCell(key) {
    const built = mounted.get(key);
    if (!built) return;
    scene.remove(built.group);
    built.merged.forEach((g) => g.dispose());
    for (const a of built.anchors) vendingAnchors.delete(a);
    mounted.delete(key);
    solidsByCell.delete(key);
    lightsDirty = true;
  }

  // [E] インタラクトの反応位置（px）。未展開のセルは null
  function interactPoint(key) {
    const at = mounted.get(key)?.interactAt;
    return at ? { x: at.x / PX, z: at.z / PX } : null;
  }

  // プレイヤー（半径 PLAYER_R）がプロップに食い込むか（px 座標で受け取る）
  const PLAYER_R = 0.45; // 壁の margin (52px) に近い値。小さいと自販機に顔が埋まる
  function blocked(xPx, zPx) {
    const x = xPx * PX, z = zPx * PX;
    const gx = Math.floor(x / CS), gz = Math.floor(z / CS);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const s of solidsByCell.get(`${gx + dx},${gz + dz}`) || []) {
          if (Math.abs(x - s.cx) < s.hx + PLAYER_R && Math.abs(z - s.cz) < s.hz + PLAYER_R) return true;
        }
      }
    }
    return false;
  }

  // ---- カメラ・状態 ----
  let lightsDirty = true;
  let lastLightCell = "";
  let dogMode = false;
  let currentBiome = "lobby";

  function setCamera(xPx, zPx, yawDeg, pitchDeg, bobPx) {
    camera.position.set(xPx * PX, EYE_H + bobPx * PX, zPx * PX);
    camera.rotation.y = THREE.MathUtils.degToRad(-yawDeg);
    camera.rotation.x = THREE.MathUtils.degToRad(pitchDeg);
    const cellKey = `${Math.floor(camera.position.x / CS)},${Math.floor(camera.position.z / CS)}`;
    if (cellKey !== lastLightCell) { lastLightCell = cellKey; lightsDirty = true; }
  }

  function setBiome(cell) {
    if (!cell || cell.biome === currentBiome) return;
    currentBiome = cell.biome;
    const b = BIOMES[currentBiome] || BIOMES.lobby;
    scene.fog.color.set(b.fog);
    // 屋外は背景を透明にして、CSS の空（.sky-backdrop）を透かす
    scene.background = b.outdoor ? null : new THREE.Color(b.fog);
    scene.fog.near = b.outdoor ? FOG_NEAR + 2 : FOG_NEAR;
    hemi.intensity = currentBiome === "dreamcore" ? 1.6 : b.outdoor ? 0.25 : b.pbr ? HEMI_LOBBY : 0.6;
  }

  function setFlashlight(on) { flashlight.visible = on; }
  function setDogMode(on) {
    dogMode = on;
    entityBody.material = on ? entityDogMat : entityMat;
    entityEye.visible = !on;
  }

  // ---- エンティティ（第1段階は仮の立体。第2段階で GLB 化） ----
  const entity = new THREE.Group();
  const entityMat = new THREE.MeshStandardMaterial({ color: 0x1c1917, roughness: 0.85 });
  const entityDogMat = new THREE.MeshStandardMaterial({ color: 0xf9a8d4, roughness: 0.9 });
  const entityBody = addBox(entity, entityMat, 0.9, 2.7, 0.55, 0, 1.35, 0);
  const entityEye = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8),
    new THREE.MeshBasicMaterial({ color: 0xfef08a }));
  entityEye.position.set(0, 2.35, 0.3);
  entity.add(entityEye);
  entity.visible = false;
  scene.add(entity);

  function setEntity(visible, xPx, zPx) {
    entity.visible = visible;
    if (!visible) return;
    entity.position.set(xPx * PX, 0, zPx * PX);
    entity.rotation.y = Math.atan2(camera.position.x - entity.position.x, camera.position.z - entity.position.z);
  }

  // ---- 天井照明プール：カメラに近い順に実ライトを割り当て ----
  let activeLights = [];
  function refreshLights() {
    lightsDirty = false;
    const all = [];
    for (const b of mounted.values()) all.push(...b.lights);
    const p = camera.position;
    all.sort((a, b) => a.pos.distanceToSquared(p) - b.pos.distanceToSquared(p));
    activeLights = all.slice(0, MAX_LIGHTS);
    lightPool.forEach((pl, i) => {
      const L = activeLights[i];
      pl.visible = !!L;
      if (L) { pl.position.copy(L.pos); pl.color.set(L.color); }
    });
  }

  // ---- リサイズ ----
  function resize() {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener("resize", resize);
  resize();

  function render(now) {
    if (lightsDirty) refreshLights();

    // 不調な蛍光灯の明滅（共有マテリアルなので全セル同時）
    const flick = Math.sin(now * 0.013) > 0.6 || Math.random() < 0.04 ? 0.15 : 1;
    for (const m of biomeMats.values()) m.lightBad.emissiveIntensity = 1.6 * flick;
    lightPool.forEach((pl, i) => {
      const L = activeLights[i];
      if (L) pl.intensity = 4.5 * (L.bad ? flick : 1);
    });

    // 右クリック ズーム（縦画角を滑らかに切り替える）
    const target = document.body.classList.contains("is-zooming") ? FOV_ZOOM_DEG : FOV_DEG;
    const fov = camera.fov + (target - camera.fov) * 0.2;
    if (Math.abs(fov - camera.fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }

    renderer.render(scene, camera);
    if (debugEl) updateDebug(now);
  }

  // ?debug=1 で FPS・draw call・三角形数・表示セル数を右下に出す（実機での描画距離の調整用）
  const debugEl = new URLSearchParams(location.search).has("debug") ? document.createElement("div") : null;
  let debugFrames = 0, debugSince = performance.now();
  if (debugEl) {
    debugEl.style.cssText = "position:fixed;right:8px;bottom:64px;z-index:30;padding:4px 8px;font:12px monospace;color:#0f0;background:rgba(0,0,0,.7);pointer-events:none;white-space:pre";
    document.body.appendChild(debugEl);
  }
  function updateDebug(now) {
    debugFrames++;
    if (now - debugSince < 500) return;
    const fps = (debugFrames * 1000) / (now - debugSince);
    const info = renderer.info.render;
    debugEl.textContent = `FPS ${fps.toFixed(0)}  DPR ${renderer.getPixelRatio()}\ncalls ${info.calls}  tris ${info.triangles}\ncells ${mounted.size}  fog ${scene.fog.near}-${scene.fog.far}m`;
    debugFrames = 0;
    debugSince = now;
  }

  return { mountCell, unmountCell, blocked, interactPoint, setCamera, setBiome, setFlashlight, setDogMode, setEntity, render, three: { scene, camera, renderer } };
}
