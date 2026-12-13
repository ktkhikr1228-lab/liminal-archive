/**
 * Three.js 描画レイヤー（第1段階）
 * - 迷路セル（床・壁・天井・垂れ壁・水面・照明パネル）を maze.php のセルデータから生成
 * - 天井照明はカメラ近くの数灯だけ実ライト（PointLight プール）、残りは発光パネル
 * - 霧・バイオーム別の背景色（屋外は透明にして CSS の空レイヤーを見せる）
 * - RoomEnvironment の環境マップで金属マテリアルが暗くならないようにする
 * - 家具は汎用の受け口（FURN_SRC）：assets/models/ に GLB（bed_white / chair_wood / sofa_worn / cabinet_wood /
 *   plant_potted、既存の test_vending / desk / chair）があれば読み、無ければローポリの手続き家具（PROC）。
 *   どちらも部品（マテリアル）ごとの InstancedMesh で全台まとめて描画し、接地影と当たり判定を付ける。
 *   entity_amalgamation.glb があれば融合体の見た目に使う
 * - Level 0 は 24×24 セルの非対称建築（maze.php）：セルごとの天井高（2.5m / 3.2m / 吹き抜け 13.5m）、
 *   天井高の違う部屋の境目には段差の垂れ壁。吹き抜けは高さで白い霧に溶ける（addHeightFog）
 * - 辺の構造（ドア枠・縦半分が壁に埋まったドア・くぐれる低い壁穴・倉庫の鉄扉・覗くだけの壁穴・沈んだ扉・コンセント）、
 *   開け閉めできる扉（自立ドア・壁の扉・鉄扉）、エレベーター（▲ボタンと階数表示）
 * - リミナルな異変：家具の山・融合・めり込み・サイズ違い・天井の逆さま家具・吹き抜けの壁に横向きの扉と家具
 * - スタートの地下倉庫（コンクリート・スチール棚・段ボール）
 * - 画質：自動（FPS が 35 未満の状態が続くと DPR 1 → Bloom オフ）/ 高 / 軽量
 * - 天井の蛍光灯は位置・向き・間隔に不規則さを入れ、一部を消灯・減光（数セル単位の暗い一角もできる）
 *   自販機は壁際かつ部屋の隅に寄せ、通路側に余裕を持たせる
 * - 額縁絵画は実在の名画（api_art.php?list=1：Art Institute of Chicago の IIIF を CORS で直接、だめならプロキシ、
 *   さらにだめなら Met）。額縁ごとに ART_SLOTS 枠のどれかを割り当て、違う絵が並ぶようにする
 * - GLB の無い什器（筐体・非常口の扉・誘導灯など）は原色の箱にせず、落ち着いた色の複数パーツで組む
 * - ロビー（Level 0）はクリーンな写真寄り：実写 PBR 4 マップ（assets/textures/lobby/）、ワールド座標 UV、
 *   頂点カラーの擬似 AO（壁の床際・天井際、床・天井の壁際）、巾木、自販機・筐体の接地影
 *   他のセルの自販機は第1段階では仮の箱（第2段階で GLB 化）
 * - 壁紙は実写カラーに縦縞＋約 90cm 間隔の継ぎ目を合成。窓はアルミサッシ＋すりガラス越しの夜景
 * - 天井照明の実ライトは下向きのスポット（天井を照らさず床・壁に光溜まりを作る）。
 *   EffectComposer＋UnrealBloomPass（高しきい値・低強度・1/2 解像度）で蛍光灯パネルと自販機の内照だけ滲ませる
 *
 * 座標系：app.js は CSS 時代の px 単位（1px = 1cm、y は下向き、床 y=+160px）。
 * ここでは 1 unit = 1m、y 上向き、床 y=0、目の高さ 1.6m に変換する。
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

const PX = 0.01;           // app.js の px → m
const EYE_H = 1.6;         // 目の高さ（CSS の floorY=160px）
const WALL_T = 0.12;       // 壁の厚み（各セルの内側に張る）
const FOV_DEG = 62;        // 縦画角。広すぎない建築写真寄り
const FOV_ZOOM_DEG = 40;   // 右クリック ズーム時（旧 CSS perspective 580px → 960px と同じ倍率）
const MAX_LIGHTS = 6;      // 実ライトにする天井照明の数
// Bloom：トーンマッピング前（HDR）の輝度で判定。発光パネル（emissive 3.2）と自販機の内照だけが超える値にする
const BLOOM = { strength: 0.25, radius: 0.2, threshold: 1.0, scale: 0.5 }; // scale：Bloom 用バッファの解像度倍率
// ぼかしの段ごとの重み（既定 1.0〜0.2）。大きい段を弱め、画面全体に霞がかからないようにする
const BLOOM_FACTORS = [1.0, 0.6, 0.3, 0.12, 0.04];
const PANEL_EMISSIVE = 3.2;
// 描画距離：app.js の VIEW_RADIUS（13×13 セル）の端は最短でも 6×3.4 ≒ 20.4m 先。
// 霧をその手前で閉じ、セルの出し入れが見えないようにする（Fog は線形なので near/far で濃さを調整）
const FOG_NEAR = 6, FOG_FAR = 20, CAMERA_FAR = 26;
const VENDING_URL = "assets/models/test_vending.glb";
const DESK_URL = "assets/models/desk.glb";     // 1.2 × 0.7 × 0.72m、正面（引き出し側）+Z
const CHAIR_URL = "assets/models/chair.glb";   // パイプ椅子 0.44 × 0.5 × 0.82m、正面（座る人の向き）+Z
// （VENDING_URL / DESK_URL / CHAIR_URL は FURN_SRC の既定。読み込みは makeInstancer）

// バイオーム別の色（style.css の配色を踏襲）
const BIOMES = {
  // ロビーは PBR の color マップへの乗算色。蛍光灯は約 4200K（わずかに黄緑寄りの暖白）、霧は暗めのベージュグレー
  lobby:     { floor: 0xc9b07a, wall: 0xfff4cc, ceil: 0xeee6cc, light: 0xf7e8c0, fog: 0x5e5749, pbr: true },
  poolrooms: { floor: 0x0284c7, wall: 0xbae6fd, ceil: 0xcfeff5, light: 0xecfeff, fog: 0x5aa6b8 },
  suburbia:  { floor: 0x3f3b33, wall: 0xbfb5a2, ceil: 0x4a443c, light: 0xffd9a0, fog: 0x2a2520 },
  mall:      { floor: 0x2d2133, wall: 0x56375e, ceil: 0x2a1f30, light: 0xf5e1ff, fog: 0x1c1420 },
  library:   { floor: 0x3b2618, wall: 0x633d24, ceil: 0x2e1d10, light: 0xfef08a, fog: 0x1e140c },
  // スタートの地下倉庫（閉店後のスーパー）：コンクリート・ブロック壁・冷たい蛍光灯
  warehouse: { floor: 0x8d8b86, wall: 0xa7a59f, ceil: 0x4a4945, light: 0xdfe7ea, fog: 0x17191a },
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
// すりガラス越しの夜景：低解像度で描いた景色（暗い空・廃墟のシルエット・街明かり・人影）を
// 拡大＋ぼかしで滲ませ、すりガラスの粒子と内側からの白っぽい曇りを重ねる（くっきりは描かない）
const frostedWindowTex = () => canvasTexture(512, 352, (g, w, h) => {
  const sw = 96, shh = 66;
  const sc = document.createElement("canvas");
  sc.width = sw; sc.height = shh;
  const s = sc.getContext("2d");
  const sky = s.createLinearGradient(0, 0, 0, shh);
  sky.addColorStop(0, "#07090f"); sky.addColorStop(0.55, "#161a24"); sky.addColorStop(0.8, "#3a3128"); sky.addColorStop(1, "#1a1612");
  s.fillStyle = sky; s.fillRect(0, 0, sw, shh);
  // 崩れたビルのシルエット（上端をぎざぎざに）
  s.fillStyle = "#06070a";
  const bld = [[0, 0.52, 0.17], [0.15, 0.36, 0.13], [0.3, 0.6, 0.1], [0.42, 0.42, 0.16], [0.62, 0.3, 0.12], [0.76, 0.5, 0.1], [0.88, 0.4, 0.14]];
  for (const [x, top, bw] of bld) {
    s.beginPath(); s.moveTo(x * sw, shh);
    const steps = 5;
    for (let i = 0; i <= steps; i++) {
      const jag = ((i * 37 + x * 100) % 7) / 7 * 0.06;
      s.lineTo((x + bw * i / steps) * sw, (top + jag) * shh);
    }
    s.lineTo((x + bw) * sw, shh); s.fill();
  }
  // 滲む街明かり（暖色と青白をまばらに）
  const lights = [[0.08, 0.7, "255,196,120"], [0.2, 0.55, "255,214,160"], [0.47, 0.62, "190,210,255"], [0.5, 0.74, "255,190,110"],
    [0.66, 0.45, "255,220,170"], [0.8, 0.66, "255,200,130"], [0.92, 0.58, "200,220,255"], [0.35, 0.82, "255,180,100"]];
  for (const [x, y, c] of lights) {
    const r = s.createRadialGradient(x * sw, y * shh, 0, x * sw, y * shh, 3.2);
    r.addColorStop(0, `rgba(${c},0.9)`); r.addColorStop(1, `rgba(${c},0)`);
    s.fillStyle = r; s.fillRect(x * sw - 4, y * shh - 4, 8, 8);
  }
  // ガラスのすぐ向こうに立つ、かすかな人影（右寄り）
  s.fillStyle = "rgba(4,4,6,0.55)";
  s.beginPath(); s.ellipse(sw * 0.71, shh * 0.5, 3.2, 3.8, 0, 0, Math.PI * 2); s.fill();
  s.beginPath(); s.ellipse(sw * 0.71, shh * 0.95, 9, 16, 0, 0, Math.PI * 2); s.fill();
  // 拡大＋ぼかし（filter 非対応のブラウザでも、2 段の拡大補間でぼける）
  const mid = document.createElement("canvas");
  mid.width = 192; mid.height = 132;
  const m = mid.getContext("2d");
  m.imageSmoothingEnabled = true; m.imageSmoothingQuality = "high";
  m.drawImage(sc, 0, 0, mid.width, mid.height);
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
  if ("filter" in g) g.filter = "blur(7px)";
  g.drawImage(mid, -12, -12, w + 24, h + 24);
  g.filter = "none";
  // すりガラス：内側の光を拾う白っぽい曇り（下ほど濃い）＋細かな粒子
  const haze = g.createLinearGradient(0, 0, 0, h);
  haze.addColorStop(0, "rgba(150,150,145,0.10)"); haze.addColorStop(1, "rgba(175,170,160,0.22)");
  g.fillStyle = haze; g.fillRect(0, 0, w, h);
  speckle(g, w, h, 0.045, 9000);
}, 1, 1, 4);

// 誘導灯（非常口）：緑地に白い人の形と EXIT。発光は控えめ（Bloom しきい値未満）
const exitSignTex = () => canvasTexture(256, 96, (g, w, h) => {
  g.fillStyle = "#1f7a45"; g.fillRect(0, 0, w, h);
  g.fillStyle = "#f4f7f2";
  g.fillRect(8, 8, 80, 80);                                       // 扉
  g.fillStyle = "#1f7a45";
  g.beginPath(); g.arc(44, 26, 8, 0, Math.PI * 2); g.fill();      // 走る人（簡略）
  g.lineWidth = 9; g.strokeStyle = "#1f7a45"; g.lineCap = "round";
  g.beginPath(); g.moveTo(42, 38); g.lineTo(36, 60); g.lineTo(24, 78); g.moveTo(36, 60); g.lineTo(52, 74);
  g.moveTo(40, 44); g.lineTo(58, 50); g.moveTo(40, 44); g.lineTo(26, 50); g.stroke();
  g.fillStyle = "#f4f7f2"; g.font = "bold 44px sans-serif"; g.textBaseline = "middle";
  g.fillText("EXIT", 104, 50);
}, 1, 1, 4);

// ---- 実写 PBR（ロビー）。color だけ sRGB、normal / roughness / ao はリニア ----
const PBR_BASE = "assets/textures/lobby/";
function loadPbr(loader, part, aniso) {
  const load = (name, srgb) => {
    const t = loader.load(`${PBR_BASE}${part}/${name}.jpg`, (tex) => tex.userData.onLoad?.());
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = aniso;
    return t;
  };
  const aoMap = load("ao", false);
  aoMap.channel = 1; // aoMap は uv1 を使う（mergeStatic で uv をコピーして用意する）
  return { map: load("color", true), normalMap: load("normal", false), roughnessMap: load("roughness", false), aoMap };
}
// ワールド座標で UV を張るときの 1 リピートの大きさ（m）。壁紙 1 幅 90cm × 2 幅
const TILE_WALL = 1.8;
// 実写の壁カラーに、ごく控えめな縦縞（1 リピートに 36 本 ≒ 5cm）と 90cm ごとの壁紙の継ぎ目を合成する。
// 継ぎ目は法線マップにも浅い溝として入れる。幅ごとにわずかに色味をずらす（ロット差）
function wallpaperize(colorTex, normalTex) {
  const onReady = (tex, draw) => {
    const apply = () => {
      const img = tex.image;
      const cv = document.createElement("canvas");
      cv.width = img.width; cv.height = img.height;
      const g = cv.getContext("2d");
      g.drawImage(img, 0, 0);
      draw(g, cv.width, cv.height);
      tex.image = cv;
      tex.needsUpdate = true;
    };
    if (tex.image && tex.image.width) apply(); else tex.userData.onLoad = apply;
  };
  onReady(colorTex, (g, w, h) => {
    const stripes = 36, sw = w / stripes;
    for (let i = 0; i < stripes; i++) {
      g.fillStyle = i % 2 ? "rgba(255,250,235,0.017)" : "rgba(90,75,40,0.015)";
      g.fillRect(i * sw, 0, sw, h);
      g.fillStyle = "rgba(80,64,30,0.025)";                // 縞の境の細い線（木目に見えないようごく薄く）
      g.fillRect(i * sw, 0, 1, h);
    }
    g.fillStyle = "rgba(255,248,230,0.02)"; g.fillRect(w / 2, 0, w / 2, h); // 2 幅目はわずかに明るい
    // 経年ムラ：大小のぼんやりした染み・日焼け（低周波）。下の方ほどわずかにくすむ
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 70; i++) {
      const x = rnd() * w, y = rnd() * h, r = 40 + rnd() * 170;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      const c = rnd() < 0.6 ? "120,96,52" : "255,250,236";
      gr.addColorStop(0, `rgba(${c},${(0.015 + rnd() * 0.025).toFixed(3)})`); gr.addColorStop(1, `rgba(${c},0)`);
      g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    const low = g.createLinearGradient(0, h * 0.75, 0, h);
    low.addColorStop(0, "rgba(90,70,40,0)"); low.addColorStop(1, "rgba(90,70,40,0.05)");
    g.fillStyle = low; g.fillRect(0, h * 0.75, w, h * 0.25);
    for (const x of [0, w / 2]) {                             // 継ぎ目：細い影＋片側の明るい縁
      g.fillStyle = "rgba(60,48,25,0.1)"; g.fillRect(x, 0, 2, h);
      g.fillStyle = "rgba(60,48,25,0.05)"; g.fillRect(x + 2, 0, 3, h);
      g.fillStyle = "rgba(255,252,240,0.08)"; g.fillRect(x - 2, 0, 2, h);
    }
  });
  onReady(normalTex, (g, w, h) => {
    for (const x of [0, w / 2]) {                             // 浅い溝（左右で法線を逆向きに傾ける）
      g.fillStyle = "rgb(110,128,252)"; g.fillRect(x - 2, 0, 2, h);
      g.fillStyle = "rgb(146,128,252)"; g.fillRect(x, 0, 2, h);
    }
  });
}
// 床・天井はセル 3.4m あたりの枚数（整数なのでセル境界で模様が揃う）。
// 床のカーペットは 1 リピート 1.7m（近くで毛足の質感が見える大きさ）。
// 天井テクスチャは 6×6 枚のボードなので 1 枚/セル → ボード 1 枚 ≒ 57cm（実際のオフィス天井と同程度）
const CELL_DIV_FLOOR = 2, CELL_DIV_CEIL = 1;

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
const AO_WALL_LO = 0.34, AO_WALL_HI = 0.28, AO_FLOOR = 0.42, AO_CORNER = 0.42;

// ---- 白フォグの吹き抜け：高さで白い霧に溶ける（ワールド座標の y で白へ混ぜる。床〜天井 3m 台のセルには影響しない） ----
const HFOG_FROM = 4.2, HFOG_TO = 12.6;
function addHeightFog(mat) {
  if (!mat || mat.userData.hfog) return mat;
  mat.userData.hfog = true;
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey ? mat.customProgramCacheKey.bind(mat) : null;
  mat.onBeforeCompile = (sh, r) => {
    prev?.call(mat, sh, r);
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying float vHFogY;")
      .replace("#include <fog_vertex>", "#include <fog_vertex>\n{ vec4 hfP = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\n hfP = instanceMatrix * hfP;\n#endif\n vHFogY = (modelMatrix * hfP).y; }");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vHFogY;")
      .replace("#include <fog_fragment>", `#include <fog_fragment>\ngl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(1.45, 1.42, 1.34), smoothstep(${HFOG_FROM.toFixed(2)}, ${HFOG_TO.toFixed(2)}, vHFogY));`);
  };
  mat.customProgramCacheKey = () => (prevKey ? prevKey() : "") + "|hfog";
  mat.needsUpdate = true;
  return mat;
}

// ---- GLB が無いときのローポリ家具（部品をマテリアルごとに結合した Group。正面 +Z・底面 y=0） ----
function assemble(parts) {
  const byMat = new Map();
  for (const [mat, geo] of parts) {
    if (!byMat.has(mat)) byMat.set(mat, []);
    byMat.get(mat).push(geo);
  }
  const root = new THREE.Group();
  for (const [mat, geos] of byMat) {
    const g = geos.length === 1 ? geos[0] : mergeGeometries(geos.map((x) => x.index ? x.toNonIndexed() : x), false);
    root.add(new THREE.Mesh(g, mat));
  }
  return root;
}
const _e = new THREE.Euler(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _mm = new THREE.Matrix4();
function bx(parts, mat, w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.applyMatrix4(_mm.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz, "YXZ")), _s.set(1, 1, 1)));
  parts.push([mat, g]);
}
function cy(parts, mat, rt, rb, h, x, y, z, seg = 10) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg);
  g.translate(x, y, z);
  parts.push([mat, g]);
}
const fmat = (color, rough = 0.85, metal = 0, name = "") => {
  const m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
  m.name = name;
  return m;
};
const PROC = {
  // くたびれたソファ（幅 1.9 × 奥行 0.85 × 高さ 0.85）
  sofa() {
    const p = [], fab = fmat(0x5e5a45, 0.95, 0, "fabric"), fab2 = fmat(0x4d4a39, 0.97, 0, "fabric_worn"), leg = fmat(0x2a2118, 0.6, 0, "leg");
    bx(p, fab, 1.9, 0.25, 0.85, 0, 0.22, 0);
    bx(p, fab2, 0.86, 0.14, 0.62, -0.44, 0.41, 0.07, 0.03);
    bx(p, fab, 0.86, 0.14, 0.62, 0.44, 0.41, 0.07);
    bx(p, fab, 1.9, 0.52, 0.2, 0, 0.6, -0.325);
    bx(p, fab2, 0.84, 0.36, 0.14, -0.44, 0.64, -0.2, -0.18);
    bx(p, fab, 0.84, 0.36, 0.14, 0.44, 0.64, -0.2, -0.12);
    for (const s of [-1, 1]) bx(p, fab, 0.18, 0.3, 0.85, s * 0.86, 0.5, 0);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) bx(p, leg, 0.05, 0.1, 0.05, sx * 0.85, 0.05, sz * 0.35);
    return assemble(p);
  },
  // 木の収納棚（幅 0.9 × 奥行 0.45 × 高さ 1.8）
  cabinet() {
    const p = [], wood = fmat(0x5b3d24, 0.72, 0, "wood"), dark = fmat(0x241a12, 0.8, 0, "dark"), metal = fmat(0x8a8579, 0.4, 0.8, "metal");
    bx(p, wood, 0.9, 1.72, 0.45, 0, 0.94, 0);
    bx(p, wood, 0.94, 0.03, 0.48, 0, 1.815, 0);
    bx(p, dark, 0.86, 0.08, 0.4, 0, 0.04, 0);
    bx(p, dark, 0.008, 1.6, 0.006, 0, 0.98, 0.226);
    bx(p, dark, 0.86, 0.008, 0.006, 0, 0.42, 0.226);
    for (const s of [-1, 1]) bx(p, metal, 0.025, 0.12, 0.03, s * 0.05, 1.0, 0.24);
    return assemble(p);
  },
  // 白いパイプベッド（幅 1.0 × 長さ 2.0。頭側 -Z）
  bed() {
    const p = [], frame = fmat(0xd9d6cf, 0.45, 0.3, "frame"), sheet = fmat(0xe6e1d6, 0.92, 0, "sheet"), blanket = fmat(0xcfc8b8, 0.95, 0, "blanket");
    bx(p, sheet, 0.96, 0.2, 1.95, 0, 0.45, 0);
    bx(p, sheet, 0.6, 0.1, 0.35, 0, 0.6, -0.75, 0.1);
    bx(p, blanket, 0.98, 0.07, 0.7, 0, 0.585, 0.55);
    for (const s of [-1, 1]) {
      bx(p, frame, 0.04, 0.05, 2.0, s * 0.5, 0.33, 0);
      bx(p, frame, 0.04, 0.98, 0.04, s * 0.5, 0.49, -1.0);
      bx(p, frame, 0.04, 0.64, 0.04, s * 0.5, 0.32, 1.0);
    }
    for (const z of [-1, 1]) bx(p, frame, 1.04, 0.05, 0.04, 0, 0.33, z);
    bx(p, frame, 1.04, 0.04, 0.04, 0, 0.96, -1.0);
    bx(p, frame, 1.04, 0.04, 0.04, 0, 0.62, 1.0);
    for (let i = -2; i <= 2; i++) bx(p, frame, 0.02, 0.5, 0.02, i * 0.18, 0.72, -1.0);
    return assemble(p);
  },
  // 観葉植物（鉢 + 細長い葉）
  plant() {
    const p = [], pot = fmat(0x8a4f32, 0.85, 0, "pot"), soil = fmat(0x2a1d14, 1, 0, "soil"), leaf = fmat(0x3d5a2c, 0.75, 0, "leaf"), leaf2 = fmat(0x55703a, 0.75, 0, "leaf2");
    cy(p, pot, 0.2, 0.15, 0.36, 0, 0.18, 0, 12);
    cy(p, soil, 0.185, 0.185, 0.02, 0, 0.35, 0, 12);
    for (let i = 0; i < 11; i++) {
      const a = i * 2.39, t = 0.25 + (i % 4) * 0.12, L = 0.5 + (i % 3) * 0.18;
      bx(p, i % 2 ? leaf : leaf2, 0.11, L, 0.015, Math.sin(a) * 0.08, 0.36 + L / 2 * Math.cos(t), Math.cos(a) * 0.08, t, a);
    }
    return assemble(p);
  },
  // 倉庫のスチール棚（幅 2.6 × 奥行 0.6 × 高さ 2.4）と段ボール
  shelf() {
    const p = [], steel = fmat(0x5c6066, 0.55, 0.6, "steel"), card = fmat(0x9c7a4e, 0.92, 0, "cardboard"), card2 = fmat(0x7f6340, 0.95, 0, "cardboard_old");
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) bx(p, steel, 0.05, 2.4, 0.05, sx * 1.27, 1.2, sz * 0.27);
    const levels = [0.12, 0.78, 1.44, 2.1];
    for (const y of levels) bx(p, steel, 2.6, 0.03, 0.6, 0, y, 0);
    let k = 0;
    for (const y of levels.slice(0, 3)) {
      for (let x = -1.05; x < 1.1; x += 0.55 + ((k * 13) % 5) * 0.04) {
        k++;
        if (k % 5 === 3) continue;
        const w = 0.42 + (k % 3) * 0.06, h = 0.28 + (k % 4) * 0.07, d = 0.42 + (k % 2) * 0.08;
        bx(p, k % 3 ? card : card2, w, h, d, x, y + 0.015 + h / 2, (k % 2) * 0.04 - 0.02, 0, (k % 4 - 1.5) * 0.06);
      }
    }
    return assemble(p);
  },
  // 段ボール 1 箱（0.5 × 0.4 × 0.36、上面にテープ）
  cbox() {
    const p = [], card = fmat(0x9c7a4e, 0.92, 0, "cardboard"), tape = fmat(0xbfa775, 0.6, 0, "tape");
    bx(p, card, 0.5, 0.36, 0.4, 0, 0.18, 0);
    bx(p, tape, 0.5, 0.004, 0.06, 0, 0.362, 0);
    bx(p, tape, 0.004, 0.08, 0.06, 0.251, 0.32, 0);
    return assemble(p);
  },
  // 木のパレット（1.2 × 1.0 × 0.14）
  pallet() {
    const p = [], wood = fmat(0x8f7552, 0.9, 0, "pallet");
    for (let i = 0; i < 6; i++) bx(p, wood, 1.2, 0.022, 0.12, 0, 0.129, -0.44 + i * 0.176);
    for (const x of [-0.55, 0, 0.55]) for (const z of [-0.44, 0, 0.44]) bx(p, wood, 0.1, 0.096, 0.12, x, 0.07, z);
    for (const x of [-0.55, 0, 0.55]) bx(p, wood, 0.12, 0.022, 1.0, x, 0.011, 0);
    return assemble(p);
  },
  desk() {
    const p = [], steel = fmat(0x2a2b2c, 0.5, 0.8, "Steel"), top = fmat(0x6b665c, 0.6, 0, "DeskTop");
    bx(p, top, 1.2, 0.03, 0.7, 0, 0.705, 0);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) bx(p, steel, 0.045, 0.69, 0.045, sx * 0.55, 0.345, sz * 0.3);
    return assemble(p);
  },
  chair() {
    const p = [], pipe = fmat(0x8c8e90, 0.35, 1, "Pipe"), vinyl = fmat(0x0d0d0e, 0.55, 0, "Vinyl");
    bx(p, vinyl, 0.42, 0.035, 0.4, 0, 0.45, 0);
    bx(p, vinyl, 0.38, 0.19, 0.025, 0, 0.7, -0.22);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) bx(p, pipe, 0.022, 0.45, 0.022, sx * 0.2, 0.225, sz * 0.18);
    return assemble(p);
  },
  vending() {
    const p = [];
    bx(p, fmat(0x6e1518, 0.5, 0.1, "body"), 0.92, 1.8, 0.7, 0, 0.9, -0.03);
    return assemble(p);
  },
};
// 家具の名目寸法 [幅, 奥行, 高さ]（m）。配置・当たり判定・接地影に使う（GLB もこの寸法で作る前提）
const FD = {
  desk: [1.2, 0.7, 0.72], chair: [0.44, 0.5, 0.82], chair_wood: [0.44, 0.5, 0.86], sofa: [1.9, 0.85, 0.85],
  cabinet: [0.9, 0.45, 1.8], bed: [1.0, 2.0, 0.6], plant: [0.55, 0.55, 1.2], shelf: [2.6, 0.6, 2.4],
  cbox: [0.5, 0.4, 0.36], pallet: [1.2, 1.0, 0.14],
};
// 各種類の GLB 候補（assets/models/ にあるものを順に試し、無ければ PROC の家具）
const FURN_SRC = {
  vending: { urls: ["test_vending.glb"], max: 64, proc: "vending" },
  desk: { urls: ["desk.glb"], max: 160, proc: "desk" },
  chair: { urls: ["chair.glb"], max: 240, proc: "chair" },
  chair_wood: { urls: ["chair_wood.glb", "chair.glb"], max: 120, proc: "chair" },
  sofa: { urls: ["sofa_worn.glb"], max: 120, proc: "sofa" },
  cabinet: { urls: ["cabinet_wood.glb"], max: 120, proc: "cabinet" },
  bed: { urls: ["bed_white.glb"], max: 80, proc: "bed" },
  plant: { urls: ["plant_potted.glb"], max: 100, proc: "plant" },
  shelf: { urls: [], max: 24, proc: "shelf" },
  cbox: { urls: [], max: 64, proc: "cbox" },
  pallet: { urls: [], max: 8, proc: "pallet" },
};
const MODEL_BASE = "assets/models/";

// エレベーターの階数表示（黒地に琥珀色の 1F）
const floorIndicatorTex = () => canvasTexture(128, 64, (g, w, h) => {
  g.fillStyle = "#0b0a08"; g.fillRect(0, 0, w, h);
  g.fillStyle = "#ffb347"; g.font = "bold 44px monospace"; g.textAlign = "center"; g.textBaseline = "middle";
  g.fillText("1F", w / 2, h / 2 + 2);
}, 1, 1, 4);
// 倉庫：打ちっぱなしのコンクリート床・塗装したブロック壁
const concreteTex = (aniso) => canvasTexture(512, 512, (g, w, h) => {
  g.fillStyle = "#b9b7b2"; g.fillRect(0, 0, w, h);
  let s = 7;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 40; i++) {
    const x = rnd() * w, y = rnd() * h, r = 20 + rnd() * 90;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, `rgba(60,55,48,${0.05 + rnd() * 0.08})`); gr.addColorStop(1, "rgba(60,55,48,0)");
    g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  speckle(g, w, h, 0.08, 14000);
  g.fillStyle = "rgba(0,0,0,0.25)"; g.fillRect(0, 0, w, 2); g.fillRect(0, 0, 2, h);   // 目地
}, 1, 1, aniso);
const blockTex = (aniso) => canvasTexture(512, 512, (g, w, h) => {
  g.fillStyle = "#d4d2cc"; g.fillRect(0, 0, w, h);
  speckle(g, w, h, 0.06, 9000);
  g.fillStyle = "rgba(0,0,0,0.16)";
  for (let r = 0; r < 4; r++) {
    g.fillRect(0, r * 128, w, 4);
    const off = r % 2 ? 128 : 0;
    for (let x = off; x < w + 256; x += 256) g.fillRect(x % w, r * 128, 4, 128);
  }
}, 1, 1, aniso);

export function createWorld({ container, cellSize, artUrl = "", models = null }) {
  // models：assets/models/ にある GLB のファイル名一覧（index.php が渡す）。null なら候補をすべて試す
  // artUrl：起動時に取れている Met の絵（プロキシ経由）。名画一覧の画像がすべて失敗したときの予備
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
  scene.environmentIntensity = 0.22;
  pmrem.dispose();

  // 間接光：天井側は蛍光灯の暖白、地面側はカーペットの照り返し（くすんだ黄土色）。
  // 控えめにして、天井照明の直下と、壁の四隅・廊下の奥との明暗差（光溜まり）を出す
  const HEMI_SKY = 0xf1e7cc, HEMI_GROUND = 0x8a7448, HEMI_LOBBY = 0.4; // 消灯した一角が暗く沈むよう控えめ
  const hemi = new THREE.HemisphereLight(HEMI_SKY, HEMI_GROUND, HEMI_LOBBY);
  scene.add(hemi);

  const camera = new THREE.PerspectiveCamera(FOV_DEG, 1, 0.05, CAMERA_FAR);
  camera.rotation.order = "YXZ";
  scene.add(camera);

  // 懐中電灯（カメラに追従するスポットライト）
  // 照明の点いたロビーでは補助光。強すぎると壁が白飛びして Bloom まで拾うので控えめに
  const flashlight = new THREE.SpotLight(0xfff3d6, 7, 16, 0.5, 0.55, 1.6);
  flashlight.position.set(0.15, -0.15, 0);
  flashlight.target.position.set(0, 0, -1);
  camera.add(flashlight, flashlight.target);

  // 天井照明の実ライト・プール。埋め込みの蛍光灯は下向きにしか光らないので、真下向きの広いスポットにする
  // （天井を直接照らさない → 天井は間接光だけでやや暗く、床と壁の下側に光溜まりができる）
  const lightPool = [];
  for (let i = 0; i < MAX_LIGHTS; i++) {
    const pl = new THREE.SpotLight(BIOMES.lobby.light, 0, 9, 1.32, 0.75, 2);
    scene.add(pl, pl.target);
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
    wall: (() => { const t = loadPbr(texLoader, "wall", maxAniso); wallpaperize(t.map, t.normalMap); return t; })(),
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
      wall = std(b.wall, t.wall, TILE_WALL, { normalScale: new THREE.Vector2(1.6, 1.6) });
      header = wall; // 垂れ壁も壁と同じ質感（陰影は頂点カラーの擬似 AO で付ける）
      floor = std(b.floor, t.floor, null, { normalScale: new THREE.Vector2(1.2, 1.2), aoMapIntensity: 1.25 });
      ceil = std(b.ceil, t.ceil, null);
      floor.userData.cellUV = "floor";
      ceil.userData.cellUV = "ceil";
      // 天井ボードの目地は roughness が低く（〜0.2）、蛍光灯の映り込みが筋状に光るので下限を設ける
      ceil.onBeforeCompile = (sh) => {
        sh.fragmentShader = sh.fragmentShader.replace("#include <roughnessmap_fragment>",
          "#include <roughnessmap_fragment>\n\troughnessFactor = max(roughnessFactor, 0.6);");
      };
      ceil.customProgramCacheKey = () => "lobby-ceil-rough-min";
    } else if (biome === "warehouse") {
      const tiled = (mat, tile) => { mat.userData.tile = tile; return mat; };
      floor = tiled(new THREE.MeshStandardMaterial({ color: b.floor, map: concreteTex(maxAniso), roughness: 0.82, vertexColors: true }), 2.4);
      wall = tiled(new THREE.MeshStandardMaterial({ color: b.wall, map: blockTex(maxAniso), roughness: 0.9, vertexColors: true }), 1.6);
      ceil = tiled(new THREE.MeshStandardMaterial({ color: b.ceil, map: concreteTex(maxAniso), roughness: 0.95, vertexColors: true }), 3.0);
      header = wall;
    } else {
      floor = new THREE.MeshStandardMaterial({ color: b.floor, map: floorMap, roughness: 0.95, vertexColors: true });
      wall = new THREE.MeshStandardMaterial({ color: b.wall, map: wallMap, roughness: 0.9, vertexColors: true });
      ceil = new THREE.MeshStandardMaterial({ color: b.ceil, map: ceilMap, roughness: 0.95, vertexColors: true });
      header = new THREE.MeshStandardMaterial({ color: new THREE.Color(b.wall).multiplyScalar(0.6), roughness: 0.9 });
    }
    if (b.pbr) { addHeightFog(wall); addHeightFog(floor); }
    const m = {
      floor, wall, ceil, header,
      light: new THREE.MeshStandardMaterial({ color: 0x000000, emissive: b.light, emissiveIntensity: PANEL_EMISSIVE }),
      lightBad: new THREE.MeshStandardMaterial({ color: 0x000000, emissive: b.light, emissiveIntensity: PANEL_EMISSIVE }),
      lightDim: new THREE.MeshStandardMaterial({ color: 0x000000, emissive: b.light, emissiveIntensity: PANEL_EMISSIVE * 0.32 }),
      lightOff: new THREE.MeshStandardMaterial({ color: 0x8d8a82, roughness: 0.55, emissive: b.light, emissiveIntensity: 0.03 }), // 消えた管（乳白のカバー）
    };
    biomeMats.set(biome, m);
    return m;
  }
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x22d3ee, transparent: true, opacity: 0.45, roughness: 0.08, metalness: 0.1, depthWrite: false,
  });
  // 壁掛けの絵・窓：壁から少し浮かせ、さらに polygonOffset で手前に描いて Z-fighting を防ぐ
  const decalOpts = { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 };
  // 額縁絵画：ART_SLOTS 枚分のマテリアル。一覧が届くまで（または全滅時）は肖像風の手描きの絵
  const ART_SLOTS = 8;
  const ART_INNER_ASPECT = (0.9 - 0.16) / (1.1 - 0.16); // 額縁の内側（幅 / 高さ）
  const portraitTex = portraitFallbackTex();
  const paintingMats = Array.from({ length: ART_SLOTS }, () =>
    new THREE.MeshStandardMaterial({ map: portraitTex, roughness: 0.8, ...decalOpts }));
  // すりガラス：景色は emissiveMap（外の光）、表面はわずかに光沢があり環境マップ・照明を薄く映す
  const frostTex = frostedWindowTex();
  const windowMat = new THREE.MeshStandardMaterial({
    color: 0x2a2a2c, emissiveMap: frostTex, emissive: 0xffffff, emissiveIntensity: 0.75,
    roughness: 0.34, metalness: 0, envMapIntensity: 1.6, ...decalOpts, // 低すぎると懐中電灯の映り込みが点で白飛びする
  });
  // アルミサッシ（つや消しの陽極酸化アルミ）
  const sashMat = new THREE.MeshStandardMaterial({ color: 0x9a9c9e, metalness: 0.85, roughness: 0.38 });
  // URL を順に試して最初に読めた画像を使う（AIC の IIIF を CORS で直接 → プロキシ → Met）
  const artCache = new Map();
  const artLoader = new THREE.TextureLoader(); // crossOrigin = "anonymous"（CORS ヘッダが無い画像は失敗扱い）
  function loadFirst(urls) {
    const key = urls.join("|");
    if (!artCache.has(key)) {
      artCache.set(key, new Promise((resolve) => {
        const next = (i) => {
          if (i >= urls.length) { resolve(null); return; }
          artLoader.load(urls[i], (tex) => resolve({ tex, url: urls[i] }), undefined, () => next(i + 1));
        };
        next(0);
      }));
    }
    return artCache.get(key);
  }
  // 絵の縦横比を保ったまま額縁の内側を埋める（はみ出す側を中央で切り抜く）
  function fitArt(tex) {
    const img = tex.image;
    const a = img && img.height ? img.width / img.height : ART_INNER_ASPECT;
    tex.repeat.set(1, 1); tex.offset.set(0, 0);
    if (a > ART_INNER_ASPECT) { tex.repeat.x = ART_INNER_ASPECT / a; tex.offset.x = (1 - tex.repeat.x) / 2; }
    else { tex.repeat.y = a / ART_INNER_ASPECT; tex.offset.y = (1 - tex.repeat.y) / 2; }
  }
  const artState = { items: [], met: [], slots: Array(ART_SLOTS).fill(null) };
  // 枠 k：AIC の k 番目（CORS で直接 → プロキシ）→ Met の k 番目（プロキシ）→ 起動時の Met の絵、の順に試す
  let artGen = 0;
  function setArtList(items, met = []) {
    const gen = ++artGen; // 後から呼ばれた一覧を優先（古い読み込みの完了で上書きしない）
    artState.items = (items || []).filter((it) => it && it.src);
    artState.met = (met || []).filter((it) => it && it.src);
    for (let k = 0; k < ART_SLOTS; k++) {
      const it = artState.items.length ? artState.items[k % artState.items.length] : null;
      const mt = artState.met.length ? artState.met[k % artState.met.length] : null;
      const urls = [it?.src, it?.alt, mt?.src, artUrl].filter(Boolean);
      if (!urls.length) continue;
      loadFirst(urls).then((r) => {
        if (gen !== artGen) return;
        if (!r) { console.warn("[three_world] 絵画画像の読み込みに失敗。代わりの絵を表示します", it?.title); return; }
        const tex = r.tex.clone(); // 枠ごとに切り抜きが違うので複製（画像は共有）
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = maxAniso;
        fitArt(tex);
        tex.needsUpdate = true;
        paintingMats[k].map = tex;
        paintingMats[k].needsUpdate = true;
        const via = r.url === it?.src ? "aic-direct" : r.url === it?.alt ? "aic-proxy" : r.url === mt?.src ? "met" : "met-boot";
        artState.slots[k] = { via, title: via.startsWith("aic") ? it.title : via === "met" ? mt.title : "(boot)", w: tex.image?.width, h: tex.image?.height };
      });
    }
  }
  if (artUrl) setArtList([]); // 一覧が届くまでは起動時の Met の絵を全枠に
  // 誘導灯
  const exitTex = exitSignTex();
  const exitMat = new THREE.MeshStandardMaterial({ map: exitTex, emissiveMap: exitTex, emissive: 0xffffff, emissiveIntensity: 0.8, roughness: 0.4, ...decalOpts });
  const shadowMat = new THREE.MeshBasicMaterial({
    map: blobShadowTex(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  });
  const propMats = {};
  const propMat = (color, emissive = 0, ei = 0) => {
    const key = `${color}/${emissive}/${ei}`;
    return propMats[key] || (propMats[key] = addHeightFog(new THREE.MeshStandardMaterial({
      color, emissive, emissiveIntensity: ei, roughness: 0.7,
    })));
  };

  function addBox(group, mat, w, h, d, x, y, z, ry = 0) {
    const mesh = new THREE.Mesh(unitBox, mat);
    mesh.scale.set(w, h, d);
    mesh.position.set(x, y, z);
    mesh.rotation.y = ry;
    group.add(mesh);
    return mesh;
  }

  // 床際・天井際に頂点の段を入れた箱（擬似 AO の帯用）。底面 y=0。側面の v は高さに比例させて元の貼り方を保つ。
  // 長い辺（1m 超）は両端から AO_CORNER の位置にも段を入れ、部屋の隅を暗くできるようにする
  function bandBox(w, h, d) {
    const sx = w > 1 ? 3 : 1, sz = d > 1 ? 3 : 1;
    const geo = new THREE.BoxGeometry(w, h, d, sx, 3, sz);
    const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv;
    const lo = Math.min(AO_WALL_LO, h * 0.3), hi = Math.min(AO_WALL_HI, h * 0.3);
    // 3 分割の内側の段（±L/6）を端から c の位置へ寄せる。uv は 1/3・2/3 → c/L・1-c/L（左右対称なので向きによらない）
    const edge = (v, L) => (Math.abs(Math.abs(v) - L / 6) < 1e-4 ? Math.sign(v) * (L / 2 - AO_CORNER) : v);
    const edgeUV = (u, L) => (Math.abs(u - 1 / 3) < 1e-4 ? AO_CORNER / L : Math.abs(u - 2 / 3) < 1e-4 ? 1 - AO_CORNER / L : u);
    for (let i = 0; i < pos.count; i++) {
      const t = Math.round((pos.getY(i) / h + 0.5) * 3); // 0..3 の段
      const y = [0, lo, h - hi, h][t];
      pos.setY(i, y);
      const side = Math.abs(nor.getY(i)) < 0.5;
      if (sx === 3) pos.setX(i, edge(pos.getX(i), w));
      if (sz === 3) pos.setZ(i, edge(pos.getZ(i), d));
      if (side) {
        uv.setY(i, y / h);
        if (sx === 3 && Math.abs(nor.getZ(i)) > 0.5) uv.setX(i, edgeUV(uv.getX(i), w));
        if (sz === 3 && Math.abs(nor.getX(i)) > 0.5) uv.setX(i, edgeUV(uv.getX(i), d));
      }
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
  // 部屋の隅（直交する壁がある端）は縦方向にも暗くする。壁の箱はセルの端まで伸びている（見える角は WALL_T 内側）
  function aoWallCorner(c, h) {
    const x0 = c.gx * CS, z0 = c.gz * CS, e = 1e-3;
    return (x, y, z) => {
      const nearN = z - z0 < WALL_T + e, nearS = z0 + CS - z < WALL_T + e;   // 南北の壁の上の頂点
      const nearW = x - x0 < WALL_T + e, nearE = x0 + CS - x < WALL_T + e;
      let k = aoWall(x, y, z, h);
      const atEnd = (nearN || nearS)
        ? (x - x0 < e && c.walls.W) || (x0 + CS - x < e && c.walls.E)
        : (z - z0 < e && c.walls.N) || (z0 + CS - z < e && c.walls.S);
      if ((nearN || nearS || nearW || nearE) && atEnd) k *= 0.55;
      return k;
    };
  }
  // 垂れ壁：天井際ほど暗く、底面はやや暗め（真下からの光しか当たらない）
  const aoHeader = (wh) => (x, y) => (y > wh - 1e-3 ? 0.62 : 0.84);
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
  // 廻り縁：壁より少し明るいクリーム色。下面だけわずかに暗く（天井の影）
  const CROWN_H = 0.055, CROWN_T = 0.02, CROWN_TINT = [0.95, 0.9, 0.78];
  const aoCrownAt = (wh) => (x, y) => (y < wh - 0.03 ? CROWN_TINT.map((v) => v * 0.82) : CROWN_TINT);
  // ドア枠付きの開口：幅 1.4m・高さ 2.15m、壁厚 0.24m（隣のセル側には壁を立てない）
  const DOOR_W = 1.4, DOOR_H = 2.15, DOOR_WALL_T = 0.24;
  const casingMat = addHeightFog(new THREE.MeshStandardMaterial({ color: 0x5d574c, roughness: 0.5, metalness: 0.4 })); // 塗装鋼のドア枠
  // 床の案内テープ（くすんだ黄色。わずかに浮かせ、床と同一平面にしない）
  const tapeMat = new THREE.MeshStandardMaterial({ color: 0xa8892e, roughness: 0.65, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });

  // 天井の蛍光灯：基本は 1 マスおきの市松だが、セルごとに位置（±45cm）・向き（たまに 90°）・有無をずらす。
  // 数セル単位（3×3）で「暗い一角」を作り、そこでは消灯・減光が多い。開始地点の周りは常に点灯
  const lightHash = (x, z, salt) => {
    let h = (Math.imul(x, 374761393) + Math.imul(z, 668265263) + Math.imul(salt, 2246822519)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return (h ^ (h >>> 16)) >>> 0;
  };
  function ceilingLight(c, hc) {
    if ((c.props || []).includes("pillar")) return null;            // 柱の中に埋まるので付けない
    const h = lightHash(c.gx, c.gz, 7);
    const on = (c.gx + c.gz) % 2 === 0 ? h % 9 !== 0 : h % 11 === 0; // 市松から少し欠け、たまに増える
    if (!on) return null;
    const nearStart = Math.abs(c.gx) <= 2 && Math.abs(c.gz) <= 2;
    let state = "on";
    if (!nearStart && BIOMES[c.biome]?.pbr) {
      const dark = lightHash(Math.floor(c.gx / 3), Math.floor(c.gz / 3), 11) % 4 === 0;
      const r = (h >>> 8) % 100;
      if (dark) state = r < 55 ? "off" : r < 85 ? "dim" : "on";
      else state = r < 8 ? "off" : r < 18 ? "dim" : "on";
    }
    const j = nearStart ? 0 : 0.45;
    return {
      dx: (((h >>> 12) % 101) / 50 - 1) * j, dz: (((h >>> 19) % 101) / 50 - 1) * j,
      rot: !nearStart && (h >>> 26) % 4 === 0, state,
    };
  }
  // 接地影（足元に 1 枚）
  function addShadow(group, w, d, x, z, ry = 0) {
    const sh = new THREE.Mesh(unitPlane, shadowMat);
    sh.rotation.set(-Math.PI / 2, ry, 0, "YXZ"); // 寝かせてから向きを合わせる
    sh.scale.set(w, d, 1);
    sh.position.set(x, 0.004, z);
    sh.userData.keepUV = true;
    group.add(sh);
  }

  // 垂れ壁：下の 2 辺を 1.5cm 面取りした断面を押し出す（角がパキッと浮かないように）。底面 y=0
  function headerGeo(w, h, d) {
    const alongX = w > d, t = alongX ? d : w, L = alongX ? w : d, ch = 0.015;
    const sh = new THREE.Shape();
    sh.moveTo(-t / 2 + ch, 0); sh.lineTo(t / 2 - ch, 0); sh.lineTo(t / 2, ch); sh.lineTo(t / 2, h);
    sh.lineTo(-t / 2, h); sh.lineTo(-t / 2, ch); sh.closePath();
    const geo = new THREE.ExtrudeGeometry(sh, { depth: L, bevelEnabled: false, steps: 1 });
    geo.translate(0, 0, -L / 2);
    if (alongX) geo.rotateY(Math.PI / 2);
    // 箱（インデックス付き）と一緒に結合できるようインデックス化する
    const indexed = mergeVertices(geo);
    geo.dispose();
    return indexed;
  }
  // 窓：壁紙と同じ素材の額縁（6cm 張り出し）の内側に、壁面から 0.5〜3.5cm のアルミサッシと中桟、
  // さらに奥（額縁の前面から 5cm）にすりガラス。f は壁面上の中心と向き
  function addWindow(group, m, f, W, H, y) {
    const cs = Math.cos(f.ry), sn = Math.sin(f.ry);
    const put = (mat, w, h, d, along, out, yy, ao) => {
      const b = addBox(group, mat, w, h, d, f.x + cs * along + sn * out, yy, f.z - sn * along + cs * out, f.ry);
      if (ao) b.userData.ao = ao;
      return b;
    };
    const CT = 0.07, CD = 0.06, trim = () => 0.93, reveal = () => 0.8;
    put(m.wall, W + CT * 2, CT, CD, 0, CD / 2, y + H / 2 + CT / 2, trim);           // 上枠
    put(m.wall, CT, H, CD, -(W / 2 + CT / 2), CD / 2, y, reveal);                   // 左右の枠（内側は陰る）
    put(m.wall, CT, H, CD, W / 2 + CT / 2, CD / 2, y, reveal);
    put(m.wall, W + CT * 2 + 0.06, 0.035, CD + 0.03, 0, (CD + 0.03) / 2, y - H / 2 - 0.0175, trim); // 窓台
    const FW = 0.045, FD = 0.03, FO = 0.02;
    put(sashMat, W, FW, FD, 0, FO, y + H / 2 - FW / 2);                              // サッシ（上下左右）
    put(sashMat, W, FW, FD, 0, FO, y - H / 2 + FW / 2);
    put(sashMat, FW, H, FD, -(W / 2 - FW / 2), FO, y);
    put(sashMat, FW, H, FD, W / 2 - FW / 2, FO, y);
    put(sashMat, 0.05, H - FW * 2, FD + 0.008, 0, FO + 0.002, y);                    // 中桟（引き違いの召し合わせ）
    put(sashMat, 0.03, 0.06, 0.02, 0, FO + FD / 2 + 0.012, y - 0.05);                // クレセント錠
    const gl = new THREE.Mesh(unitPlane, windowMat);
    gl.scale.set(W - FW, H - FW, 1);
    gl.position.set(f.x + sn * 0.012, y, f.z + cs * 0.012);
    gl.rotation.y = f.ry;
    gl.userData.keepUV = true;
    group.add(gl);
  }

  // アーケード筐体（GLB が無いので落ち着いた色の複数パーツで組む）。正面 +Z、中心 (x, z)
  const cabinetMat = new THREE.MeshStandardMaterial({ color: 0x1c1a19, roughness: 0.55, metalness: 0.05 });
  const cabinetSideMat = new THREE.MeshStandardMaterial({ color: 0x2b2724, roughness: 0.7 });
  const crtMat = new THREE.MeshStandardMaterial({ color: 0x050707, emissive: 0x1d3530, emissiveIntensity: 0.9, roughness: 0.18 });
  const marqueeMat = new THREE.MeshStandardMaterial({ color: 0x3a342a, emissive: 0xd9c9a2, emissiveIntensity: 0.45, roughness: 0.5 });
  const panelMat = new THREE.MeshStandardMaterial({ color: 0x3b3b3d, metalness: 0.6, roughness: 0.45 });
  function addArcade(group, x, z) {
    addBox(group, cabinetMat, 0.68, 1.02, 0.66, x, 0.51, z - 0.02);                 // 下部
    addBox(group, cabinetMat, 0.68, 0.82, 0.46, x, 1.43, z - 0.12);                 // 上部（画面の箱）
    addBox(group, cabinetSideMat, 0.025, 1.92, 0.72, x - 0.352, 0.96, z);           // 側板
    addBox(group, cabinetSideMat, 0.025, 1.92, 0.72, x + 0.352, 0.96, z);
    addBox(group, panelMat, 0.66, 0.06, 0.24, x, 1.04, z + 0.3).rotation.x = 0.28; // 操作パネル（手前に傾ける）
    addBox(group, crtMat, 0.54, 0.42, 0.02, x, 1.46, z + 0.115).rotation.x = -0.1;  // ブラウン管（暗く、わずかに光る）
    addBox(group, marqueeMat, 0.64, 0.17, 0.03, x, 1.79, z + 0.125);                // 上部の看板
    addBox(group, panelMat, 0.2, 0.28, 0.015, x, 0.5, z + 0.31);                    // コインドア
    addBox(group, cabinetSideMat, 0.7, 0.06, 0.7, x, 0.03, z);                       // 台座
  }
  // 非常口の扉（部屋の中にぽつんと立つ扉）：塗装鋼の枠と扉、レバーハンドル、上に誘導灯
  const doorFrameMat = addHeightFog(new THREE.MeshStandardMaterial({ color: 0xb4afa5, roughness: 0.6, metalness: 0.2 }));
  const doorLeafMat = addHeightFog(new THREE.MeshStandardMaterial({ color: 0x6c7266, roughness: 0.5, metalness: 0.3 }));
  function addExitDoor(group, m, x, z) {
    addBox(group, doorFrameMat, 0.08, 2.2, 0.18, x - 0.55, 1.1, z);
    addBox(group, doorFrameMat, 0.08, 2.2, 0.18, x + 0.55, 1.1, z);
    addBox(group, doorFrameMat, 1.18, 0.08, 0.18, x, 2.24, z);
    addBox(group, doorLeafMat, 1.02, 2.16, 0.05, x, 1.08, z);
    for (const sd of [1, -1]) {
      addBox(group, sashMat, 0.13, 0.025, 0.03, x + 0.36, 1.02, z + sd * 0.045);   // レバー
      const pl = new THREE.Mesh(unitPlane, exitMat);                                // 誘導灯
      pl.scale.set(0.42, 0.14, 1);
      pl.position.set(x, 2.46, z + sd * 0.031);
      pl.rotation.y = sd > 0 ? 0 : Math.PI;
      pl.userData.keepUV = true;
      group.add(pl);
    }
    addBox(group, propMat(0xd9d6cf), 0.46, 0.17, 0.05, x, 2.46, z);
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

  // ---- 什器：種類ごとに 1 回だけ読み込み、部品（マテリアル）ごとの InstancedMesh で全台を描く ----
  // assets/models/ にある GLB（index.php が一覧を渡す）を FURN_SRC の順に試し、無ければローポリの手続き家具（PROC）を
  // 同じ仕組みで描く。台数が増えても draw call は種類ごとの部品数のまま。アンカー（Group）は位置・向き・拡縮だけを持つ
  const _vm = new THREE.Matrix4();
  const gltfLoader = new GLTFLoader();
  const hasModel = (f) => !models || models.includes(f);
  function makeInstancer(label, src) {
    let parts = null;      // [{ inst, local }]
    let source = "";
    const anchors = [];    // インスタンス番号順
    const max = src.max;
    const write = () => {
      if (!parts) return;
      const n = Math.min(anchors.length, max);
      for (const p of parts) {
        for (let i = 0; i < n; i++) p.inst.setMatrixAt(i, _vm.multiplyMatrices(anchors[i].matrixWorld, p.local));
        p.inst.count = n;
        p.inst.instanceMatrix.needsUpdate = true;
      }
    };
    const use = (root, from) => {
      root.updateMatrixWorld(true);
      const list = [];
      root.traverse((o) => {
        if (!o.isMesh) return;
        const inst = new THREE.InstancedMesh(o.geometry, addHeightFog(o.material), max);
        inst.count = 0;
        inst.frustumCulled = false; // インスタンスが散らばるので境界球での判定はしない
        if (o.material.transparent) inst.renderOrder = 2;
        inst.name = `${label}:${o.material.name || "part"}`;
        scene.add(inst);
        list.push({ inst, local: o.matrixWorld.clone() });
      });
      parts = list;
      source = from;
      write();
    };
    const urls = src.urls.filter(hasModel);
    const tryLoad = (k) => {
      if (k >= urls.length) { use(PROC[src.proc](), "procedural"); return; }
      gltfLoader.load(MODEL_BASE + urls[k], (g) => use(g.scene, urls[k]), undefined, (err) => {
        console.warn(`[three_world] ${urls[k]} を読み込めません。次の候補へ`, err?.message || err);
        tryLoad(k + 1);
      });
    };
    tryLoad(0);
    return {
      add(anchor) { anchor.updateWorldMatrix(true, false); anchors.push(anchor); write(); },
      remove(anchor) { const i = anchors.indexOf(anchor); if (i >= 0) anchors.splice(i, 1); write(); },
      count: () => anchors.length,
      source: () => source,
    };
  }
  const instancers = Object.fromEntries(Object.entries(FURN_SRC).map(([k, s]) => [k, makeInstancer(k, s)]));
  const DESK_W = 1.2, DESK_D = 0.7, CHAIR_HALF = 0.23;

  // ---- 辺（セルの境目）の構造：ドア枠・縦半分が壁に埋まったドア・くぐれる低い壁穴・鉄扉・覗くだけの壁穴 ----
  // F：辺の中心 (ex, ez)、辺に沿った向き (ax, az)、持ち主のセルへの内向き (nx, nz)
  function edgeFrame(c, dir) {
    const x0 = c.gx * CS, z0 = c.gz * CS;
    switch (dir) {
      case "N": return { ex: x0 + CS / 2, ez: z0, ax: 1, az: 0, nx: 0, nz: 1 };
      case "S": return { ex: x0 + CS / 2, ez: z0 + CS, ax: 1, az: 0, nx: 0, nz: -1 };
      case "W": return { ex: x0, ez: z0 + CS / 2, ax: 0, az: 1, nx: 1, nz: 0 };
      default:  return { ex: x0 + CS, ez: z0 + CS / 2, ax: 0, az: 1, nx: -1, nz: 0 };
    }
  }
  // 辺に沿った箱：u = 辺に沿った位置（辺の中心が 0）、d = 内向きの距離（持ち主側が +、隣のセル側が -）
  function edgeBox(group, mat, F, u0, u1, y0, y1, d0, d1, ao) {
    const u = (u0 + u1) / 2, d = (d0 + d1) / 2, L = u1 - u0, T = d1 - d0;
    const mesh = addBox(group, mat, F.ax ? L : T, y1 - y0, F.ax ? T : L, F.ex + F.ax * u + F.nx * d, (y0 + y1) / 2, F.ez + F.az * u + F.nz * d);
    if (ao) mesh.userData.ao = ao;
    return mesh;
  }
  function edgeSolid(solids, F, u0, u1, d0, d1) {
    const u = (u0 + u1) / 2, d = (d0 + d1) / 2, L = (u1 - u0) / 2, T = (d1 - d0) / 2;
    solids.push({ cx: F.ex + F.ax * u + F.nx * d, cz: F.ez + F.az * u + F.nz * d, hx: F.ax ? L : T, hz: F.ax ? T : L });
  }
  // 穴の開いた壁（hole = [u0, u1, y0, y1]）。mOther があれば境目をまたいで両側に厚みを持つ
  function holedWall(group, solids, F, hole, H, mOwn, mOther, ao) {
    const [u0, u1, y0, y1] = hole, h = CS / 2;
    for (const [a, b, ya, yb] of [[-h, u0, 0, H], [u1, h, 0, H], [u0, u1, Math.min(y1, H), H], [u0, u1, 0, y0]]) {
      if (b - a < 1e-3 || yb - ya < 1e-3) continue;
      edgeBox(group, mOwn, F, a, b, ya, yb, 0, WALL_T, ao);
      if (mOther) edgeBox(group, mOther, F, a, b, ya, yb, -WALL_T, 0, ao);
      if (ya < 0.3) edgeSolid(solids, F, a, b, mOther ? -WALL_T : 0, WALL_T); // 床まで届く部分だけ（くぐる穴の上は通れる）
    }
  }
  // 両面の枠（ドア枠の縦 2 本と上 1 本）
  function casing(group, F, u0, u1, top, t = 0.06) {
    const D = WALL_T + 0.025;
    edgeBox(group, casingMat, F, u0 - t, u0, 0, top + t, -D, D);
    edgeBox(group, casingMat, F, u1, u1 + t, 0, top + t, -D, D);
    edgeBox(group, casingMat, F, u0 - t, u1 + t, top, top + t, -D, D);
  }

  // ---- 開け閉めできる扉（自立ドア・壁の扉・鉄扉）：蝶番を軸に回す。開閉の状態はセルを出し入れしても保つ ----
  const doorOpen = new Map();     // key → true / false
  const doorsMounted = new Map(); // key → { pivot, base, angle, openAngle, solid }
  const knobMat = addHeightFog(new THREE.MeshStandardMaterial({ color: 0xb8b2a4, roughness: 0.35, metalness: 0.85 }));
  const steelLeafMat = new THREE.MeshStandardMaterial({ color: 0x4b4f52, roughness: 0.45, metalness: 0.6 });
  // 蝶番 (x, z) から向き ry（扉の板はローカル +X 方向へ伸びる）。openAngle だけ回ると開いた状態
  function addDoorLeaf(group, solids, key, x, z, ry, w, h, t, mat, openAngle, y = 0) {
    const pivot = new THREE.Group();
    pivot.position.set(x, y, z);
    const leaf = new THREE.Mesh(unitBox, mat);
    leaf.scale.set(w, h, t);
    leaf.position.set(w / 2, h / 2, 0);
    const knob = new THREE.Mesh(unitBox, knobMat);
    knob.scale.set(0.035, 0.035, t + 0.08);
    knob.position.set(w - 0.09, Math.min(1.0, h * 0.48), 0);
    pivot.add(leaf, knob);
    group.add(pivot);
    const open = !!doorOpen.get(key);
    const angle = open ? openAngle : 0;
    pivot.rotation.y = ry + angle;
    const co = Math.cos(ry), si = Math.sin(ry);
    const solid = {
      cx: x + co * w / 2, cz: z - si * w / 2,
      hx: Math.abs(co) * w / 2 + Math.abs(si) * t / 2 + 0.02, hz: Math.abs(si) * w / 2 + Math.abs(co) * t / 2 + 0.02, off: open,
    };
    solids.push(solid);
    doorsMounted.set(key, { pivot, base: ry, angle, openAngle, solid });
  }
  function toggleDoor(key) {
    const open = !doorOpen.get(key);
    doorOpen.set(key, open);
    const d = doorsMounted.get(key);
    if (d) d.solid.off = open;
    return open;
  }
  function animateDoors(dt) {
    for (const [key, d] of doorsMounted) {
      const target = doorOpen.get(key) ? d.openAngle : 0;
      if (Math.abs(target - d.angle) < 1e-3) continue;
      d.angle += (target - d.angle) * Math.min(1, dt * 4);
      d.pivot.rotation.y = d.base + d.angle;
    }
  }
  // 部品をローカル座標（壁の面や扉の中心を原点）で組み、まとめてワールドへ移してセルに足す（結合の対象になる）
  function bakeInto(group, sub) {
    sub.updateMatrix();
    for (const ch of [...sub.children]) {
      ch.applyMatrix4(sub.matrix);
      group.add(ch);
    }
  }
  const subBox = (sub, mat, w, h, d, x, y, z) => addBox(sub, mat, w, h, d, x, y, z);

  // エレベーター：▲ボタンと階数表示（1F）。押すと光り、稼働音だけ（次のステップで階層移動につなぐ）
  const elevBtnMat = new THREE.MeshStandardMaterial({ color: 0x1a1712, emissive: 0xffc27a, emissiveIntensity: 0.25, roughness: 0.4 });
  const indicatorMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: floorIndicatorTex(), emissiveIntensity: 0.9 });
  const brushedMat = new THREE.MeshStandardMaterial({ color: 0x9a9c9e, roughness: 0.32, metalness: 0.9 });
  let elevPressedAt = -1e9;
  const blackMat = new THREE.MeshBasicMaterial({ color: 0x030303 });
  const atriumTopMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.45, 1.42, 1.34), fog: false });
  const outletMat = new THREE.MeshStandardMaterial({ color: 0xe6e0d0, roughness: 0.5 });
  const UP = new THREE.Vector3(0, 1, 0);
  const NORMAL = { N: [0, 1], S: [0, -1], W: [1, 0], E: [-1, 0] };

  // ---- 画質（自動 / 高 / 軽量）。自動：移動平均 FPS が 35 未満の状態が 3 秒続いたら DPR 1 → それでも低ければ Bloom オフ ----
  let quality = "auto", autoStage = 0, fpsAvg = 60, lowSince = 0, lastRenderAt = 0;
  function applyQuality() {
    const maxDpr = Math.min(window.devicePixelRatio || 1, 2);
    let dpr = maxDpr, bloom = true;
    if (quality === "light") { dpr = 1; bloom = false; }
    else if (quality === "auto") { if (autoStage >= 1) dpr = 1; if (autoStage >= 2) bloom = false; }
    if (renderer.getPixelRatio() !== dpr) { renderer.setPixelRatio(dpr); resize(); }
    bloomPass.enabled = bloom;
  }
  function setQuality(q) {
    quality = ["auto", "high", "light"].includes(q) ? q : "auto";
    autoStage = 0;
    lowSince = 0;
    applyQuality();
  }
  function trackFps(now) {
    const dt = now - lastRenderAt;
    lastRenderAt = now;
    if (dt <= 0 || dt > 1500) return;         // タブ切り替え直後などは数えない（1 FPS 前後の極端に重い環境は数える）
    fpsAvg += (1000 / dt - fpsAvg) * 0.05;     // 約 20 フレームの移動平均
    if (quality !== "auto" || autoStage >= 2) return;
    if (fpsAvg < 35) {
      if (!lowSince) lowSince = now;
      else if (now - lowSince > 3000) { autoStage++; lowSince = 0; fpsAvg = 45; applyQuality(); }
    } else lowSince = 0;
  }
  // GLB の寸法（Blender 書き出し時）：幅 0.92 / 奥行 -0.387〜+0.312（正面 +Z。展示窓は前面に埋め込み）
  const VENDING_BACK = 0.387, VENDING_FRONT = 0.32, VENDING_HALF_W = 0.46;

  // ---- セル生成 ----
  const mounted = new Map();   // key → { group, lights: [{pos, color, bad, k}], solids: [box], anchors: [{kind, anchor}] }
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
    const key = `${c.gx},${c.gz}`;
    // o：y（高さ）・rx / rz（傾き。YXZ 順）・quat（任意の向き）・s（拡縮）
    const addAnchor = (kind, x, z, ry, o = {}) => {
      const anchor = new THREE.Group();
      anchor.position.set(x, o.y || 0, z);
      if (o.quat) anchor.quaternion.copy(o.quat);
      else anchor.rotation.set(o.rx || 0, ry, o.rz || 0, "YXZ");
      if (o.s) anchor.scale.setScalar(o.s);
      group.add(anchor);
      anchors.push({ kind, anchor });
      return anchor;
    };
    const rr = (k) => ((hc >>> k) % 1000) / 1000;   // 0〜1 の擬似乱数（セル固定）
    const aabb = (x, z, ry, w, d, pad = 0.02) => {
      const co = Math.abs(Math.cos(ry)), si = Math.abs(Math.sin(ry));
      return { cx: x, cz: z, hx: (w * co + d * si) / 2 + pad, hz: (w * si + d * co) / 2 + pad };
    };
    // 家具を 1 つ置く（接地影・当たり判定付き）
    const furn = (kind, x, z, ry, o = {}) => {
      const [w, d] = FD[kind];
      const sc = o.s || 1;
      addAnchor(kind, x, z, ry, o);
      if (!o.noShadow) addShadow(group, w * sc + 0.45, d * sc + 0.45, x, z, ry);
      if (!o.noSolid) solids.push(aabb(x, z, ry, w * sc, d * sc));
    };
    // 壁際に背を付けて置く。push：壁へめり込ませる量（m）
    const wallFurn = (kind, side, o = {}) => {
      const [w, d] = FD[kind];
      let f = wallFrame(c, side, WALL_T + d / 2 + 0.04 - (o.push || 0));
      if (o.slide !== false) f = slideToCorner(c, side, f, w / 2 + 0.08);
      const ry = f.ry + (rr(5) - 0.5) * 0.1;
      furn(kind, f.x, f.z, ry, o);
      return { ...f, ry };
    };
    // 目線の高さ（1.58m）のコンセントプレート
    const outletOn = (side) => {
      const f = wallFrame(c, side, WALL_T);
      const sub = new THREE.Group();
      subBox(sub, outletMat, 0.075, 0.12, 0.012, 0.35, 1.58, 0.006);
      for (const u of [0.338, 0.362]) subBox(sub, blackMat, 0.008, 0.024, 0.006, u, 1.6, 0.012);
      sub.position.set(f.x, 0, f.z);
      sub.rotation.y = f.ry;
      bakeInto(group, sub);
    };
    // ry は椅子の正面（座った人の向き、GLB の +Z）の向き
    const addChair = (grp, sol, x, z, ry, kind = "chair") => {
      addAnchor(kind, x, z, ry);
      addShadow(grp, 0.75, 0.75, x, z, ry);
      sol.push({ cx: x, cz: z, hx: CHAIR_HALF, hz: CHAIR_HALF });
    };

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

    // 天井＋照明パネル（屋外は天井なし）。吹き抜けは天井の代わりに白い霧の面、照明は霧の上から落ちてくる光だけ
    const atrium = c.zone === "atrium";
    if (atrium) {
      addBox(group, atriumTopMat, CS, 0.02, CS, cx, wh, cz);
      if ((c.gx + c.gz) % 2 === 0) lights.push({ pos: new THREE.Vector3(cx, 5.2, cz), color: BIOMES.lobby.light, bad: false, k: 0.85 });
    } else if (!c.outdoor) {
      const ceil = new THREE.Mesh(bandPlane, m.ceil);
      ceil.rotation.x = Math.PI / 2;
      ceil.scale.set(CS, CS, 1);
      ceil.position.set(cx, wh, cz);
      ceil.userData.ao = aoEdges(c, 0.8);
      ceil.userData.cellUV = cellUV;
      group.add(ceil);
      const lp = ceilingLight(c, hc);
      if (lp) {
        const lx = cx + lp.dx, lz = cz + lp.dz;
        const pm = lp.state === "off" ? m.lightOff : lp.state === "dim" ? m.lightDim : c.lightBad ? m.lightBad : m.light;
        addBox(group, pm, lp.rot ? 0.48 : 1.15, 0.04, lp.rot ? 1.15 : 0.48, lx, wh - 0.02, lz);
        if (lp.state !== "off") {
          lights.push({ pos: new THREE.Vector3(lx, wh - 0.06, lz), color: BIOMES[c.biome]?.light ?? 0xfffbe0, bad: !!c.lightBad,
            k: (lp.state === "dim" ? 0.3 : 1) * (c.biome === "warehouse" ? 0.5 : 1) });
        }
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
    const aoWC = aoWallCorner(c, wh);
    if (c.walls.N && c.edges?.N !== "peek") addBand(group, m.wall, CS, wh, WALL_T, cx, z0 + WALL_T / 2, aoWC);
    if (c.walls.S && c.edges?.S !== "peek") addBand(group, m.wall, CS, wh, WALL_T, cx, z0 + CS - WALL_T / 2, aoWC);
    if (c.walls.W && c.edges?.W !== "peek") addBand(group, m.wall, WALL_T, wh, CS, x0 + WALL_T / 2, cz, aoWC);
    if (c.walls.E && c.edges?.E !== "peek") addBand(group, m.wall, WALL_T, wh, CS, x0 + CS - WALL_T / 2, cz, aoWC);
    // 巾木（屋内のみ）
    if (!c.outdoor) {
      const bt = WALL_T + BASEBOARD_T, by = BASEBOARD_H / 2;
      const bb = (w, d, x, z) => { addBox(group, m.wall, w, BASEBOARD_H, d, x, by, z).userData.ao = aoBaseboard; };
      if (c.walls.N) bb(CS, bt, cx, z0 + bt / 2);
      if (c.walls.S) bb(CS, bt, cx, z0 + CS - bt / 2);
      if (c.walls.W) bb(bt, CS, x0 + bt / 2, cz);
      if (c.walls.E) bb(bt, CS, x0 + CS - bt / 2, cz);
      // 廻り縁（天井との境目の細い縁）
      const ct = WALL_T + CROWN_T, cy = wh - CROWN_H / 2;
      const cr = (w, d, x, z) => { addBox(group, m.wall, w, CROWN_H, d, x, cy, z).userData.ao = aoCrownAt(wh); };
      if (c.walls.N) cr(CS, ct, cx, z0 + ct / 2);
      if (c.walls.S) cr(CS, ct, cx, z0 + CS - ct / 2);
      if (c.walls.W) cr(ct, CS, x0 + ct / 2, cz);
      if (c.walls.E) cr(ct, CS, x0 + CS - ct / 2, cz);
    }

    // 天井高の違う部屋の境目：高い側が、低い側の天井から自分の天井まで段差の垂れ壁を下ろす
    for (const [dir, h2] of Object.entries(c.steps || {})) {
      if (h2 < wh) edgeBox(group, m.wall, edgeFrame(c, dir), -CS / 2, CS / 2, h2, wh, 0, WALL_T, aoW);
    }
    // 辺の構造（持ち主のセルだけが描く。境目をまたいで両側に厚みを持つものは隣の部屋の高さまで）
    const mOther = c.biome === "warehouse" ? matsFor("lobby").wall : m.wall;
    for (const [dir, kind] of Object.entries(c.edges || {})) {
      const F = edgeFrame(c, dir);
      const H = Math.min(wh, c.steps?.[dir] ?? wh);
      if (kind === "frame") {
        holedWall(group, solids, F, [-DOOR_W / 2, DOOR_W / 2, 0, DOOR_H], H, m.wall, m.wall, aoW);
        casing(group, F, -DOOR_W / 2, DOOR_W / 2, DOOR_H);
      } else if (kind === "half") {
        // 幅 2.1m のドアの左半分が壁に埋まっている。右半分の隙間（1.05m）から通れる
        holedWall(group, solids, F, [-0.2, 0.85, 0, DOOR_H], H, m.wall, m.wall, aoW);
        casing(group, F, -1.25, 0.85, DOOR_H);
        edgeBox(group, doorLeafMat, F, -1.2, -0.22, 0.02, DOOR_H - 0.02, WALL_T, WALL_T + 0.02);
        edgeBox(group, doorLeafMat, F, -1.2, -0.22, 0.02, DOOR_H - 0.02, -WALL_T - 0.02, -WALL_T);
      } else if (kind === "crawl") {
        // 屈んでくぐれる低い壁穴（幅 1.2m・高さ 1.15m。近づくと視点が下がる）
        holedWall(group, solids, F, [-0.6, 0.6, 0, 1.15], H, m.wall, m.wall, aoW);
        edgeBox(group, casingMat, F, -0.62, 0.62, 1.15, 1.19, -WALL_T - 0.01, WALL_T + 0.01);
      } else if (kind === "steel") {
        // 地下倉庫の重い鉄扉（倉庫側へ開く）。向こう側は Level 0 の壁紙
        holedWall(group, solids, F, [-0.55, 0.55, 0, 2.1], H, m.wall, mOther, aoW);
        casing(group, F, -0.55, 0.55, 2.1, 0.08);
        const cross = F.ax * F.nz - F.az * F.nx;
        addDoorLeaf(group, solids, key, F.ex - F.ax * 0.53, F.ez - F.az * 0.53, F.ax ? 0 : -Math.PI / 2, 1.06, 2.08, 0.06, steelLeafMat, -cross * 1.45);
      } else if (kind === "peek") {
        // 覗くだけの高い壁穴（1.95〜2.27m）。奥は真っ暗
        holedWall(group, solids, F, [-0.22, 0.24, 1.95, 2.27], wh, m.wall, null, aoW);
        edgeBox(group, blackMat, F, -0.22, 0.24, 1.95, 2.27, -0.1, WALL_T - 0.04);
      } else if (kind === "sunk") {
        // 下半分が床に沈んだ扉（取っ手が床すれすれ）
        const d0 = WALL_T, d1 = WALL_T + 0.05;
        edgeBox(group, doorFrameMat, F, -0.54, -0.47, -1.0, 1.15, d0, d1);
        edgeBox(group, doorFrameMat, F, 0.47, 0.54, -1.0, 1.15, d0, d1);
        edgeBox(group, doorFrameMat, F, -0.54, 0.54, 1.12, 1.19, d0, d1);
        edgeBox(group, doorLeafMat, F, -0.46, 0.46, -0.95, 1.12, d0, d0 + 0.035);
        edgeBox(group, knobMat, F, 0.32, 0.36, 0.09, 0.13, d0, d0 + 0.09);
      } else if (kind === "outlet") {
        outletOn(dir);
      }
    }

    // 床の案内ライン（くすんだ黄色のテープ。数セルごとに矢印）
    if (c.guide && !c.outdoor) {
      const ax = c.guide.axis === "x";
      addBox(group, tapeMat, ax ? CS : 0.05, 0.004, ax ? 0.05 : CS, cx, 0.002, cz);
      if (c.guide.arrow) {
        const th = (ax ? -Math.PI / 2 : Math.PI) + ((c.guide.dir ?? 1) < 0 ? Math.PI : 0); // 矢印の向き：+x / +z（dir < 0 なら逆）
        for (const sx of [-1, 1]) {
          // ローカル（-z 向き）で先端 (0,-0.2) から (±0.2, 0.05) への棒を、th だけ回して置く
          const lx = sx * 0.1, lz = -0.075, phi = Math.atan2(sx * 0.2, 0.25);
          const wx = cx + lx * Math.cos(th) + lz * Math.sin(th), wz = cz - lx * Math.sin(th) + lz * Math.cos(th);
          addBox(group, tapeMat, 0.05, 0.004, Math.hypot(0.2, 0.25) + 0.03, wx, 0.002, wz, th + phi);
        }
      }
    }

    // 部屋⇔廊下の境目の垂れ壁
    if (c.isDoorway && !c.outdoor) {
      const alongX = c.walls.W && c.walls.E;
      const hd = new THREE.Mesh(headerGeo(alongX ? CS : 0.14, 0.74, alongX ? 0.14 : CS), m.header);
      hd.position.set(cx, wh - 0.74, cz);
      hd.userData.ao = aoHeader(wh);
      group.add(hd);
    }

    // ---- プロップ（自販機は GLB、それ以外は落ち着いた色のパーツで組んだ什器） ----
    for (const p of c.props || []) {
      if (p === "vending") {
        const side = firstWall(c);
        const f = side
          ? slideToCorner(c, side, wallFrame(c, side, WALL_T + VENDING_BACK + 0.01), VENDING_HALF_W)
          : { x: cx, z: cz, ry: 0 };
        addAnchor("vending", f.x, f.z, f.ry);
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
        // 太い角柱。太さ（0.9〜1.35m）と位置のずれはサーバー側で決める（c.pillar = [幅 cm, ずれ x, ずれ z]）
        const [pwCm, oxCm, ozCm] = c.pillar || [68, 0, 0];
        const pw = pwCm / 100, ppx = cx + oxCm / 100, ppz = cz + ozCm / 100;
        addBand(group, m.wall, pw, wh, pw, ppx, ppz, aoW);
        if (!c.outdoor) {
          // 柱の足元にも巾木と柔らかい接地影（床に刺さって見えないように）、上端に廻り縁
          const pb = pw + BASEBOARD_T * 2, pc = pw + CROWN_T * 2;
          addBox(group, m.wall, pb, BASEBOARD_H, pb, ppx, BASEBOARD_H / 2, ppz).userData.ao = aoBaseboard;
          addBox(group, m.wall, pc, CROWN_H, pc, ppx, wh - CROWN_H / 2, ppz).userData.ao = aoCrownAt(wh);
          addShadow(group, pw + 0.65, pw + 0.65, ppx, ppz);
        }
        solids.push({ cx: ppx, cz: ppz, hx: pw / 2, hz: pw / 2 });
      } else if (p === "desk") {
        // 事務机：壁に背を付け、部屋の隅へ寄せる。向きは数度ずらし、椅子は手前に少し乱れた向きで
        const side = firstWall(c);
        const r = (k) => ((hc >>> k) % 1000) / 1000; // 0〜1 の擬似乱数（セル固定）
        const base = side
          ? slideToCorner(c, side, wallFrame(c, side, WALL_T + DESK_D / 2 + 0.05), DESK_W / 2 + 0.1)
          : { x: cx, z: cz, ry: r(3) * Math.PI * 2 };
        const ry = base.ry + (r(5) - 0.5) * 0.12;
        const fx = Math.sin(base.ry), fz = Math.cos(base.ry); // 正面（部屋側）
        const sl = side ? (r(7) - 0.5) * 0.3 : 0;              // 壁に沿ったずれ
        const dx = base.x + fz * sl, dz = base.z - fx * sl;
        addAnchor("desk", dx, dz, ry);
        addShadow(group, DESK_W + 0.5, DESK_D + 0.45, dx, dz, ry);
        const along = Math.abs(fx) > 0.5;
        solids.push({ cx: dx, cz: dz, hx: (along ? DESK_D : DESK_W) / 2 + 0.03, hz: (along ? DESK_W : DESK_D) / 2 + 0.03 });
        // 椅子：机の手前（引いた状態）。たまに大きく離れて斜めを向いている
        const away = r(11) < 0.3;
        const dist = DESK_D / 2 + (away ? 0.95 : 0.42);
        const side2 = (r(13) - 0.5) * (away ? 1.0 : 0.4);
        const chx = dx + fx * dist - fz * side2, chz = dz + fz * dist + fx * side2;
        const chy = base.ry + Math.PI + (away ? (r(17) - 0.5) * 2.4 : (r(17) - 0.5) * 0.6); // 机（壁）の方を向く
        addChair(group, solids, chx, chz, chy);
      } else if (p === "chair") {
        // 広い空間の真ん中にポツンと 1 脚（中心から少しずらし、向きはばらばら）
        const r = (k) => ((hc >>> k) % 1000) / 1000;
        // ぽつんと置かれた椅子（木の椅子。GLB が無ければパイプ椅子）
        addChair(group, solids, cx + (r(3) - 0.5) * 1.2, cz + (r(7) - 0.5) * 1.2, r(11) * Math.PI * 2, c.biome === "lobby" ? "chair_wood" : "chair");
      } else if (p === "sofa" || p === "cabinet" || p === "bed" || p === "plant") {
        // 生活家具：壁に背を付けて部屋の隅へ。壁が無ければ真ん中にばらばらの向き
        const side = firstWall(c);
        if (side) wallFurn(p, side);
        else furn(p, cx + (rr(3) - 0.5) * 0.8, cz + (rr(7) - 0.5) * 0.8, rr(11) * Math.PI * 2);
      } else if (p === "furn_sunk") {
        // 壁や床に 10〜15% めり込んだ家具
        const k = ["sofa", "cabinet", "desk", "bed"][(hc >>> 3) % 4];
        const side = firstWall(c);
        const [, d, H] = FD[k];
        if (side && (hc >>> 7) % 2) wallFurn(k, side, { push: d * (0.1 + rr(9) * 0.05) });
        else if (side) wallFurn(k, side, { y: -H * (0.1 + rr(9) * 0.05) });
      } else if (p === "furn_pile") {
        // 家具の山：机の上に椅子、その上に逆さまの椅子、脇に傾いた棚
        const ry = rr(3) * Math.PI * 2, x = cx + (rr(5) - 0.5) * 0.6, z = cz + (rr(7) - 0.5) * 0.6;
        furn("desk", x, z, ry, { noSolid: true });
        addAnchor("chair", x + 0.12, z - 0.05, ry + 0.6, { y: 0.72 });
        addAnchor("chair_wood", x - 0.1, z + 0.06, ry + 2.2, { y: 0.72 + 0.47 + 0.82, rx: Math.PI });
        addAnchor("cabinet", x + Math.cos(ry) * 0.95, z - Math.sin(ry) * 0.95, ry + 1.57, { rz: 0.3 });
        addShadow(group, 2.6, 1.6, x, z, ry);
        solids.push(aabb(x, z, ry, 2.3, 1.2));
      } else if (p === "furn_merge") {
        // 2 つの家具が同じ座標に重なって融合している
        const pair = [["sofa", "bed"], ["desk", "cabinet"], ["sofa", "desk"], ["bed", "cabinet"]][(hc >>> 3) % 4];
        const ry = rr(5) * Math.PI * 2, x = cx + (rr(7) - 0.5) * 0.5, z = cz + (rr(9) - 0.5) * 0.5;
        furn(pair[0], x, z, ry);
        furn(pair[1], x + 0.08, z - 0.05, ry + 0.5 + rr(11) * 0.8);
      } else if (p === "chair_scaled") {
        // 1 脚だけ 1.4 倍 / 0.6 倍にサイズが狂った椅子
        furn("chair_wood", cx + (rr(3) - 0.5) * 0.8, cz + (rr(7) - 0.5) * 0.8, rr(11) * Math.PI * 2, { s: (hc >>> 5) % 2 ? 1.4 : 0.6 });
      } else if (p === "ceiling_furn") {
        // 見上げないと気づかない、天井に逆さまに付いた家具
        const k = c.zone === "low" ? ["chair", "desk"][(hc >>> 3) % 2] : ["desk", "chair", "sofa", "bed", "cabinet"][(hc >>> 3) % 5];
        addAnchor(k, cx + (rr(5) - 0.5) * 0.8, cz + (rr(7) - 0.5) * 0.8, rr(9) * Math.PI * 2, { y: wh, rx: Math.PI });
      } else if (p === "atrium_furn" || p === "atrium_door") {
        // 吹き抜けの重力異常：12〜15m の壁を床に見立てて張り付いた家具・90° 横向きの扉
        const side = firstWall(c);
        if (side) {
          const [nx, nz] = NORMAL[side];
          const n = new THREE.Vector3(nx, 0, nz);
          const f = wallFrame(c, side, WALL_T + 0.01);
          const along = (rr(3) - 0.5) * 1.2;
          const px = f.x + nz * along, pz = f.z - nx * along;   // 壁に沿ってずらす
          const y = 4.6 + rr(7) * 4.2;
          if (p === "atrium_furn") {
            const k = ["sofa", "desk", "chair", "bed", "cabinet"][(hc >>> 3) % 5];
            const q = new THREE.Quaternion().setFromAxisAngle(n, rr(11) * Math.PI * 2).multiply(new THREE.Quaternion().setFromUnitVectors(UP, n));
            addAnchor(k, px, pz, 0, { y, quat: q });
          } else {
            const sub = new THREE.Group();
            subBox(sub, doorFrameMat, 0.08, 2.2, 0.12, -0.55, 1.1, 0.06);
            subBox(sub, doorFrameMat, 0.08, 2.2, 0.12, 0.55, 1.1, 0.06);
            subBox(sub, doorFrameMat, 1.18, 0.08, 0.12, 0, 2.24, 0.06);
            subBox(sub, doorLeafMat, 1.02, 2.12, 0.05, 0, 1.06, 0.05);
            subBox(sub, knobMat, 0.04, 0.04, 0.12, 0.4, 1.0, 0.1);
            sub.position.set(px, y, pz);
            sub.quaternion.setFromAxisAngle(n, (hc >>> 9) % 2 ? Math.PI / 2 : -Math.PI / 2)
              .multiply(new THREE.Quaternion().setFromAxisAngle(UP, f.ry));
            bakeInto(group, sub);
          }
        }
      } else if (p === "door_free") {
        // 壁なしで自立し、開け閉めできる扉（案内テープの上では通り道をふさぐ向き）
        const ry = c.guide ? (c.guide.axis === "z" ? 0 : Math.PI / 2) : Math.round(rr(3) * 4) * (Math.PI / 2) + (rr(5) - 0.5) * 0.3;
        const co = Math.cos(ry), si = Math.sin(ry);
        const sub = new THREE.Group();
        subBox(sub, doorFrameMat, 0.07, 2.18, 0.13, -0.5, 1.09, 0);
        subBox(sub, doorFrameMat, 0.07, 2.18, 0.13, 0.5, 1.09, 0);
        subBox(sub, doorFrameMat, 1.07, 0.07, 0.13, 0, 2.15, 0);
        subBox(sub, doorFrameMat, 1.2, 0.02, 0.3, 0, 0.01, 0); // 敷居（床に置かれているだけ）
        sub.position.set(cx, 0, cz);
        sub.rotation.y = ry;
        bakeInto(group, sub);
        addDoorLeaf(group, solids, key, cx - co * 0.465, cz + si * 0.465, ry, 0.93, 2.1, 0.04, doorLeafMat, -1.7);
        for (const s of [-1, 1]) solids.push({ cx: cx + co * 0.5 * s, cz: cz - si * 0.5 * s, hx: 0.06, hz: 0.06 });
        addShadow(group, 1.5, 0.5, cx, cz, ry);
        interactAt = { x: cx + si * 0.55, z: cz + co * 0.55 };
      } else if (p === "door_fake") {
        // 壁から少し張り出した箱に扉。開けると 15cm 奥がすぐ壁、または 1 畳の極小観葉植物部屋
        const side = firstWall(c);
        if (side) {
          const f = wallFrame(c, side, WALL_T);
          const Wb = 1.5, Dp = 1.0, ow = 0.85, oh = 2.05;
          const sub = new THREE.Group();
          for (const s of [-1, 1]) {
            subBox(sub, m.wall, 0.08, wh, Dp, s * (Wb / 2 - 0.04), wh / 2, Dp / 2);
            subBox(sub, m.wall, (Wb - ow) / 2, wh, 0.08, s * (ow / 2 + (Wb - ow) / 4), wh / 2, Dp - 0.04);
            subBox(sub, casingMat, 0.05, oh + 0.05, 0.1, s * (ow / 2 + 0.025), (oh + 0.05) / 2, Dp - 0.03);
          }
          subBox(sub, m.wall, ow, wh - oh, 0.08, 0, (wh + oh) / 2, Dp - 0.04);
          subBox(sub, casingMat, ow + 0.1, 0.05, 0.1, 0, oh + 0.025, Dp - 0.03);
          const plant = c.interact?.variant === "plant";
          if (!plant) subBox(sub, m.wall, Wb - 0.16, oh + 0.05, 0.06, 0, (oh + 0.05) / 2, Dp - 0.08 - 0.15 - 0.03);
          else subBox(sub, propMat(0x000000, 0xf1ead2, 1.4), 0.4, 0.02, 0.2, 0, Math.min(2.35, wh - 0.05), Dp / 2);
          sub.position.set(f.x, 0, f.z);
          sub.rotation.y = f.ry;
          bakeInto(group, sub);
          const co = Math.cos(f.ry), si = Math.sin(f.ry);
          const at = (u, v) => ({ x: f.x + u * co + v * si, z: f.z - u * si + v * co });
          if (plant) {
            const pc = at(0, Dp / 2 - 0.05);
            addAnchor("plant", pc.x, pc.z, f.ry, { s: 0.75 });
          }
          const hg = at(-ow / 2, Dp);
          addDoorLeaf(group, [], key, hg.x, hg.z, f.ry, ow, oh - 0.02, 0.04, doorLeafMat, -1.75);
          const bc = at(0, Dp / 2);
          solids.push(aabb(bc.x, bc.z, f.ry, Wb, Dp));
          interactAt = at(0, Dp + 0.35);
        }
      } else if (p === "elevator") {
        // エレベーター入口：ステンレスの扉 2 枚・▲ボタン 1 つ・3D の階数表示 1F
        const side = firstWall(c) || "N";
        const f = wallFrame(c, side, WALL_T);
        const sub = new THREE.Group();
        for (const s of [-1, 1]) {
          subBox(sub, casingMat, 0.12, 2.36, 0.12, s * 0.79, 1.18, 0.06);
          subBox(sub, brushedMat, 0.74, 2.26, 0.04, s * 0.375, 1.13, 0.03);
        }
        subBox(sub, casingMat, 1.7, 0.16, 0.12, 0, 2.44, 0.06);
        subBox(sub, blackMat, 0.01, 2.26, 0.045, 0, 1.13, 0.03);
        subBox(sub, casingMat, 0.42, 0.2, 0.05, 0, 2.72, 0.025);
        subBox(sub, outletMat, 0.13, 0.24, 0.02, 1.08, 1.2, 0.01);
        subBox(sub, elevBtnMat, 0.055, 0.055, 0.02, 1.08, 1.24, 0.025);
        const ind = new THREE.Mesh(unitPlane, indicatorMat);
        ind.scale.set(0.34, 0.15, 1);
        ind.position.set(0, 2.72, 0.052);
        ind.userData.keepUV = true;
        sub.add(ind);
        sub.position.set(f.x, 0, f.z);
        sub.rotation.y = f.ry;
        bakeInto(group, sub);
        solids.push(aabb(f.x, f.z, f.ry, 1.8, 0.14));
        const co = Math.cos(f.ry), si = Math.sin(f.ry);
        interactAt = { x: f.x + 1.08 * co + 0.45 * si, z: f.z - 1.08 * si + 0.45 * co };
      } else if (p === "outlet") {
        const side = firstWall(c);
        if (side) outletOn(side);
      } else if (p === "shelf") {
        const side = firstWall(c);
        if (side) wallFurn("shelf", side, { slide: false });
      } else if (p === "boxes" || p === "pallet") {
        // 段ボールの山（パレットの上に積むこともある）
        const x = cx + (rr(3) - 0.5) * 0.9, z = cz + (rr(5) - 0.5) * 0.9, ry = (rr(7) - 0.5) * 0.6;
        let base = 0;
        if (p === "pallet") { furn("pallet", x, z, ry, { noSolid: true }); base = 0.14; }
        const n = 2 + ((hc >>> 4) % 4);
        for (let i = 0; i < n; i++) {
          const col = i % 2, row = Math.floor(i / 2);
          addAnchor("cbox", x + (col - 0.5) * 0.52 * Math.cos(ry), z - (col - 0.5) * 0.52 * Math.sin(ry), ry + (rr(9 + i) - 0.5) * 0.25,
            { y: base + row * 0.365 });
        }
        if (n >= 4 && (hc >>> 8) % 2) addAnchor("cbox", x, z, ry + 0.4, { y: base + 0.73 });
        addShadow(group, 1.5, 1.2, x, z, ry);
        solids.push(aabb(x, z, ry, 1.2, 1.0));
      } else if (p === "steel_door") {
        // 鉄扉の [E] は倉庫側の扉の前
        interactAt = { x: cx, z: z0 + 0.55 };
      } else if (p === "arcade") {
        addArcade(group, cx, cz);
        addShadow(group, 1.15, 1.1, cx, cz);
        solids.push({ cx, cz, hx: 0.375, hz: 0.35 });
        interactAt = { x: cx, z: cz + 0.35 };
      } else if (p === "escape_gate") {
        addExitDoor(group, m, cx, cz);
        addShadow(group, 1.5, 0.6, cx, cz);
        solids.push({ cx, cz, hx: 0.62, hz: 0.1 });
      } else if (p === "exit_sign" && !c.outdoor) {
        // 天井から吊った誘導灯（開始地点の真上より少し先）
        addBox(group, propMat(0xd9d6cf), 0.46, 0.17, 0.05, cx, wh - 0.42, cz - 0.6);
        addBox(group, sashMat, 0.02, 0.33, 0.02, cx - 0.16, wh - 0.17, cz - 0.6);
        addBox(group, sashMat, 0.02, 0.33, 0.02, cx + 0.16, wh - 0.17, cz - 0.6);
        for (const sd of [1, -1]) {
          const pl = new THREE.Mesh(unitPlane, exitMat);
          pl.scale.set(0.42, 0.14, 1);
          pl.position.set(cx, wh - 0.42, cz - 0.6 + sd * 0.027);
          pl.rotation.y = sd > 0 ? 0 : Math.PI;
          pl.userData.keepUV = true;
          group.add(pl);
        }
      } else if (p === "pool_float") {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.1, 8, 16), propMat(0xd98a9c));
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
        addBox(group, propMat(0x3a1414, 0x8a2a24, 0.5), 1.2, 0.5, 0.08, cx, 1.2, cz); // 満車表示（くすんだ赤）
      } else if (p === "white_doorframe") {
        const w = propMat(0xf8fafc);
        addBox(group, w, 0.1, 2.2, 0.12, cx - 0.5, 1.1, cz);
        addBox(group, w, 0.1, 2.2, 0.12, cx + 0.5, 1.1, cz);
        addBox(group, w, 1.1, 0.1, 0.12, cx, 2.2, cz);
      } else if (p === "window_ruin") {
        const side = firstWall(c);
        if (side) addWindow(group, m, wallFrame(c, side, WALL_T), 1.6, 1.1, 1.75);
      } else if (p === "floating_window") {
        addBox(group, propMat(0x1e2530, 0x7f95ad, 0.35), 1.2, 1.0, 0.06, cx, 2.0, cz);
      } else {
        // 壁掛け系：最初に見つかった壁に貼る
        const FACE_PROPS = {
          painting:    { mat: paintingMats[(hc >>> 9) % ART_SLOTS], border: 0.08 },
        };
        const WALL_PROPS = {
          painting:     { w: 0.9, h: 1.1, y: 1.6, mat: propMat(0x4a3018) },    // 額縁（濃い木）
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
            pl.userData.keepUV = true;
            pl.rotation.y = g.ry;
            group.add(pl);
          }
          if (p === "bookshelf" || p === "reading_desk") interactAt = { x: f.x + Math.sin(f.ry) * 0.3, z: f.z + Math.cos(f.ry) * 0.3 };
        }
        // それ以外（bench / diving_board など。Level 0 には出ない）は第2段階で GLB 化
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
    for (const a of built.anchors) instancers[a.kind].add(a.anchor);
    mounted.set(key, built);
    solidsByCell.set(key, built.solids);
    lightsDirty = true;
  }

  function unmountCell(key) {
    const built = mounted.get(key);
    if (!built) return;
    scene.remove(built.group);
    doorsMounted.delete(key);
    built.merged.forEach((g) => g.dispose());
    for (const a of built.anchors) instancers[a.kind].remove(a.anchor);
    mounted.delete(key);
    solidsByCell.delete(key);
    lightsDirty = true;
  }

  // セルのデータが変わったとき（鉄扉が閉じて壁になる等）に作り直す
  function remountCell(c) {
    unmountCell(`${c.gx},${c.gz}`);
    mountCell(c);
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
          if (!s.off && Math.abs(x - s.cx) < s.hx + PLAYER_R && Math.abs(z - s.cz) < s.hz + PLAYER_R) return true;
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

  // bobPx：上下の揺れ、swayPx：左右の重心移動（視線に直交）、dropM：屈んだぶん目の高さを下げる量（m）
  function setCamera(xPx, zPx, yawDeg, pitchDeg, bobPx, swayPx = 0, dropM = 0) {
    const yr = THREE.MathUtils.degToRad(yawDeg);
    camera.position.set((xPx + Math.cos(yr) * swayPx) * PX, EYE_H - dropM + bobPx * PX, (zPx + Math.sin(yr) * swayPx) * PX);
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
    hemi.intensity = currentBiome === "dreamcore" ? 1.6 : currentBiome === "warehouse" ? 0.32 : b.outdoor ? 0.25 : b.pbr ? HEMI_LOBBY : 0.6;
  }

  function setFlashlight(on) { flashlight.visible = on; }
  function setDogMode(on) {
    dogMode = on;
    entityBody.material = on ? entityDogMat : entityMat;
    applyEntityLook();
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
  // 融合体の GLB（entity_amalgamation.glb）があれば差し替える（高さ 2.7m に合わせる。規制モードでは従来の犬）
  let entityModel = null;
  function applyEntityLook() {
    const glb = !!entityModel && !dogMode;
    if (entityModel) entityModel.visible = glb;
    entityBody.visible = !glb;
    entityEye.visible = !glb && !dogMode;
  }
  if (models?.includes("entity_amalgamation.glb")) {
    gltfLoader.load(MODEL_BASE + "entity_amalgamation.glb", (g) => {
      const box = new THREE.Box3().setFromObject(g.scene);
      g.scene.scale.setScalar(2.7 / Math.max(0.1, box.max.y - box.min.y));
      entityModel = g.scene;
      entity.add(entityModel);
      applyEntityLook();
    }, undefined, (err) => console.warn("[three_world] entity_amalgamation.glb を読み込めません", err?.message || err));
  }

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
      if (L) {
        pl.position.copy(L.pos); pl.color.set(L.color);
        pl.target.position.set(L.pos.x, L.pos.y - 3, L.pos.z);
        pl.target.updateMatrixWorld();
      }
    });
  }

  // ---- ポストプロセス：RenderPass → UnrealBloomPass → OutputPass（トーンマッピング・sRGB 変換はここ） ----
  // DPR 2 の画面では MSAA を省いて帯域を節約（画素が細かいのでジャギーは目立たない）
  const sceneRT = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType, samples: renderer.getPixelRatio() >= 1.5 ? 0 : 4,
  });
  const composer = new EffectComposer(renderer, sceneRT);
  const renderPass = new RenderPass(scene, camera);
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), BLOOM.strength, BLOOM.radius, BLOOM.threshold);
  const bloomSetSize = bloomPass.setSize.bind(bloomPass);
  bloomPass.setSize = (w, h) => bloomSetSize(Math.max(2, Math.round(w * BLOOM.scale)), Math.max(2, Math.round(h * BLOOM.scale)));
  bloomPass.compositeMaterial.uniforms.bloomFactors.value = BLOOM_FACTORS;
  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());
  // draw call は 1 フレーム分を合算して見る（Composer は複数回 render するため自動リセットを止める）
  renderer.info.autoReset = false;
  let sceneInfo = { calls: 0, triangles: 0 };
  const baseRenderPass = renderPass.render.bind(renderPass);
  renderPass.render = (...a) => {
    baseRenderPass(...a);
    sceneInfo = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
  };

  // ---- リサイズ ----
  function resize() {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener("resize", resize);
  resize();

  function render(now) {
    const dtr = lastRenderAt ? Math.min(0.1, (now - lastRenderAt) / 1000) : 0;
    trackFps(now);
    animateDoors(dtr);
    const pressed = now - elevPressedAt < 4000;
    elevBtnMat.emissiveIntensity = pressed ? 2.6 : 0.25;
    indicatorMat.emissiveIntensity = pressed && Math.random() < 0.25 ? 0.15 : 0.9;
    if (lightsDirty) refreshLights();

    // 不調な蛍光灯の明滅（共有マテリアルなので全セル同時）
    const flick = Math.sin(now * 0.013) > 0.6 || Math.random() < 0.04 ? 0.15 : 1;
    for (const m of biomeMats.values()) m.lightBad.emissiveIntensity = PANEL_EMISSIVE * flick;
    lightPool.forEach((pl, i) => {
      const L = activeLights[i];
      if (L) pl.intensity = 11 * (L.k ?? 1) * (L.bad ? flick : 1);
    });

    // 右クリック ズーム（縦画角を滑らかに切り替える）
    const target = document.body.classList.contains("is-zooming") ? FOV_ZOOM_DEG : FOV_DEG;
    const fov = camera.fov + (target - camera.fov) * 0.2;
    if (Math.abs(fov - camera.fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }

    renderer.info.reset();
    // 屋外は背景を透明にして CSS の空を見せるため、Composer（不透明のバッファ）を通さず直接描く
    if (scene.background) composer.render();
    else { renderer.render(scene, camera); sceneInfo = { ...renderer.info.render }; }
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
    const post = renderer.info.render.calls - sceneInfo.calls;
    debugEl.textContent = `FPS ${fps.toFixed(0)}  DPR ${renderer.getPixelRatio()}  ${quality}/${autoStage}${bloomPass.enabled ? "" : " nobloom"}\ncalls ${sceneInfo.calls} (+post ${post})  tris ${sceneInfo.triangles}\ncells ${mounted.size}  fog ${scene.fog.near}-${scene.fog.far}m`;
    debugFrames = 0;
    debugSince = now;
  }

  // オープニングの「目が慣れる」演出用（トーンマッピングの露出）
  const BASE_EXPOSURE = renderer.toneMappingExposure;
  function setExposure(k) { renderer.toneMappingExposure = BASE_EXPOSURE * k; }

  return {
    mountCell, unmountCell, remountCell, blocked, interactPoint, setCamera, setBiome, setFlashlight, setDogMode, setEntity, render,
    setArtList, setExposure, setQuality, toggleDoor, isDoorOpen: (k) => !!doorOpen.get(k),
    pressElevator() { elevPressedAt = performance.now(); },
    qualityState: () => ({ quality, autoStage, dpr: renderer.getPixelRatio(), bloom: bloomPass.enabled, fps: +fpsAvg.toFixed(1) }),
    three: {
      scene, camera, renderer, composer, bloomPass, sceneInfo: () => sceneInfo, artState, vendingCount: () => instancers.vending.count(),
      furnitureCount: () => Object.fromEntries(Object.entries(instancers).map(([k, v]) => [k, v.count()])),
      furnitureSource: () => Object.fromEntries(Object.entries(instancers).map(([k, v]) => [k, v.source()])),
    },
  };
}
