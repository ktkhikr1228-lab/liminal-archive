/**
 * Three.js 描画レイヤー（第1段階）
 * - 迷路セル（床・壁・天井・垂れ壁・水面・照明パネル）を maze.php のセルデータから生成
 * - 天井照明はカメラ近くの数灯だけ実ライト（PointLight プール）、残りは発光パネル
 * - 霧・バイオーム別の背景色（屋外は透明にして CSS の空レイヤーを見せる）
 * - RoomEnvironment の環境マップで金属マテリアルが暗くならないようにする
 * - 家具は汎用の受け口（FURN_SRC）：assets/models/ に GLB（bed_white / chair_wood / sofa_worn / cabinet_wood /
 *   plant_potted、既存の test_vending / desk / chair）があれば読み、無ければローポリの手続き家具（PROC）。
 *   どちらも部品（マテリアル）ごとの InstancedMesh で全台まとめて描画し、接地影と当たり判定を付ける。
 *   融合体（敵）は entity_amalgamation.glb（家具の集合体の GLB。旧仮モデルの箱と光る目は廃止）。イントロの覗きと徘徊・追跡で同じ 1 体
 *   捕まったあとは別エリアのスタート付近に bed_white.glb を 1 台置き、その上で目覚める（placeWakeBed）
 * - Level 0 は 24×24 セルの非対称建築（maze.php）：セルごとの天井高（2.5m / 3.2m / 吹き抜け 13.5m）、
 *   天井高の違う部屋の境目には段差の垂れ壁。吹き抜けは高さで白い霧に溶ける（addHeightFog）
 * - 辺の構造（ドア枠・縦半分が壁に埋まったドア・くぐれる低い壁穴・倉庫の鉄扉・覗くだけの壁穴・沈んだ扉・コンセント）、
 *   開け閉めできる扉（自立ドア・壁の扉・鉄扉）、エレベーター（▲ボタンと階数表示）
 * - リミナルな異変：家具の山・融合・めり込み・サイズ違い・天井の逆さま家具・吹き抜けの壁に横向きの扉と家具
 * - スタートの地下倉庫（コンクリート・スチール棚・段ボール）
 * - 画質：自動（FPS が 35 未満の状態が続くと DPR 1 → Bloom オフ）/ 高 / 軽量
 * - 天井の蛍光灯は位置・向き・間隔に不規則さを入れ、一部を消灯・減光（数セル単位の暗い一角もできる）
 *   自販機は壁際かつ部屋の隅に寄せ、通路側に余裕を持たせる
 * - 屋内の額縁・掲示板・モニター・床の開いた本は api_visuals.php の共通プール（Met・Cleveland・GBIF・国土地理院・Open Library・NASA・Commons）を
 *   同一オリジンのプロキシ経由で fetch。ART_SLOTS 枠に振り分け、読めない枠は文字化けのグリッチ画面にする
 * - GLB の無い什器（筐体・扉・誘導灯など）は原色の箱にせず、落ち着いた色の複数パーツで組む
 * - ロビー（Level 0）はクリーンな写真寄り：実写 PBR 4 マップ（assets/textures/lobby/）、ワールド座標 UV、
 *   頂点カラーの擬似 AO（壁の床際・天井際、床・天井の壁際）、巾木、自販機・筐体の接地影
 *   他のセルの自販機は第1段階では仮の箱（第2段階で GLB 化）
 * - 壁紙は実写カラーに縦縞＋約 90cm 間隔の継ぎ目を合成。窓はアルミサッシ＋すりガラス越しの夜景
 * - 天井照明の実ライトは下向きのスポット（天井を照らさず床・壁に光溜まりを作る）。
 *   EffectComposer＋UnrealBloomPass（高しきい値・低強度・1/2 解像度）で蛍光灯パネルと自販機の内照だけ滲ませる
 *
 * - エリア（Level 0 以降の遷移先）：無限図書館・プール→地下貯水池・歪な病院・深夜の無人駐車場・偽物の青空と芝生・夜の袋小路。
 *   エリアごとの床・壁・天井の質感（手続きテクスチャ）、屋外は空のドーム（グラデーション）、プールは 2 層の浅い水面。
 *   エレベーターのかご（どのエリアも同じ形。扉は左右に開く）・階数のプレート・階段だけの吹き抜け・床の穴
 * - 懐中電灯は無い。導入ムービー用に「電源」（setPower）：消灯 → スイッチで近い順に蛍光灯が点く
 * - 屋内の額縁・掲示板・モニター・床の開いた本の画像は api_visuals.php の共通プール（7 種の API）。
 *   置くのは Level 0・無限図書館・歪な病院の屋内だけ（visualOK）。プール＋地下貯水池・屋外・天井の無い区画には置かない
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
// 階段の吹き抜け（セル中心からの m）：西半分に上り階段（南端 → 北端で 2.6m 上る）、東半分に下り階段の穴（北端 → 南端で 2.6m 下る）
export const STAIR = { ux0: -1.45, ux1: -0.15, wx0: 0.15, wx1: 1.45, run: 2.9, rise: 2.6, steps: 14 };
const WATER_Y = [0.13, 0.1];   // 2 層の水面の高さ（m）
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
// 描画距離：app.js の VIEW_RADIUS（21×21 セル）の端は最短でも 10×3.4 ≒ 34m 先。
// 屋内の霧は最小限：24m までは霧なしで、ライトの減衰と影で奥行きを出す。端のセルの出し入れを隠すためだけに 24〜34m で閉じる
// 屋外エリアは BIOMES の fogNear / fogFar に、Open-Meteo の天気（setWeatherFog）で霧を足す
const FOG_NEAR = 24, FOG_FAR = 34, CAMERA_FAR = 48;
const DARK_FOG = 0x020203;   // 導入ムービーでスイッチを押す前の Level 0 の霧・背景（ほぼ黒）
const PANEL_OFF_COLOR = 0x3a3a38;   // 消えている天井パネル（lightOff・スイッチ前）のダークグレー
// スイッチ前の Level 0 の薄暗さ：弱い環境光＋鉄扉の上の非常灯 1 灯。壁・角・スイッチの位置がうっすら分かる程度
const PRE_HEMI = 0.06, PRE_ENV = 0.02, EMERGENCY_I = 2.2;
const WAREHOUSE_LIGHT_DIST = 6.5; // 倉庫の実ライトの届く距離（m）。壁を貫通して扉の向こうを照らさないよう倉庫内に収める
const VENDING_URL = "assets/models/test_vending.glb";
const DESK_URL = "assets/models/desk.glb";     // 1.2 × 0.7 × 0.72m、正面（引き出し側）+Z
const CHAIR_URL = "assets/models/chair.glb";   // パイプ椅子 0.44 × 0.5 × 0.82m、正面（座る人の向き）+Z
// （VENDING_URL / DESK_URL / CHAIR_URL は FURN_SRC の既定。読み込みは makeInstancer）

// バイオーム別の色（style.css の配色を踏襲）
const BIOMES = {
  // ロビーは PBR の color マップへの乗算色。蛍光灯は約 4200K（わずかに黄緑寄りの暖白）、霧は暗めのベージュグレー
  lobby:     { floor: 0xc9b07a, wall: 0xfff4cc, ceil: 0xeee6cc, light: 0xf7e8c0, fog: 0x5e5749, pbr: true },
  // 遷移先のエリア。tex：[床, 壁, 天井] の手続きテクスチャ（AREA_TEX）。hemi：環境光、sky：屋外の空 [天頂, 地平]
  library:   { floor: 0xb08a62, wall: 0xffffff, ceil: 0x4a3524, light: 0xffd9a0, fog: 0x1d140d, hemi: 0.42, tex: "library", hfog: true },
  // lightK / panelK：天井の実ライト・発光パネルの強さの倍率（既定 1）。プールは静かなトーンに抑える
  pool:      { hemiSky: 0xdbeef2, hemiGround: 0x9fc6cf, floor: 0xcfdbe0, wall: 0xcfdbe0, ceil: 0xf3f8f8, light: 0xe4f6fa, fog: 0x6f969e, hemi: 0.18, lightK: 0.35, panelK: 0.45, tex: "pool", fogNear: 18, fogFar: 46 },
  reservoir: { hemiSky: 0xb9c4c6, hemiGround: 0x3d4344, floor: 0x8a8781, wall: 0x9a978f, ceil: 0x5e5b55, light: 0xdfe9ea, fog: 0x242b2d, hemi: 0.34, tex: "reservoir", fogNear: 24, fogFar: 38 },
  // 病院：白い壁と床に蛍光灯が強く返ってまぶしいので、環境光 0.4 → 0.33・実ライト 0.75 倍・パネルの発光（ブルームのにじみ）0.55 倍に抑える
  hospital:  { hemiSky: 0xeef4f2, hemiGround: 0x8a968f, floor: 0xd2dbd4, wall: 0xffffff, ceil: 0xeef1ee, light: 0xe8f4ff, fog: 0x283030, hemi: 0.33, lightK: 0.75, panelK: 0.55, tex: "hospital" },
  cab:       { floor: 0x2b2b2b, wall: 0xc9ccd0, ceil: 0xb9bcbf, light: 0xf4f1e6, fog: 0x5e5749, hemi: 0.5, tex: "cab" },
  // スタートの地下倉庫（閉店後のスーパー）：コンクリート・ブロック壁・冷たい蛍光灯
  warehouse: { floor: 0x8d8b86, wall: 0xa7a59f, ceil: 0x4a4945, light: 0xdfe7ea, fog: 0x17191a },
  parking:   { hemiSky: 0x2a3040, hemiGround: 0x3a2a1a, floor: 0x77787b, wall: 0x8a8c90, ceil: 0x1f2937, light: 0xffa24a, fog: 0x1a1410, outdoor: true, hemi: 0.34, tex: "parking", sky: [0x020308, 0x2a1d12], fogNear: 14, fogFar: 78 },
  // 明るい独立家屋の通り → 平野：空・太陽・霧は updateDaylight が時刻と Open-Meteo の天気で毎フレーム決める（ここは初期値）
  plain:     { hemiSky: 0xd2e4ff, hemiGround: 0x5c7a3c, floor: 0x7fbf5a, wall: 0xf2efe6, ceil: 0xe8e4da, light: 0xfff1b8, fog: 0xc2dcf4, outdoor: true, hemi: 0.95, tex: "plain", sky: [0x2f72d4, 0xc2dcf4], fogNear: 45, fogFar: 175 },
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

// 文字化けのグリッチ画面：API の取得・画像の読み込みに失敗した額縁・モニター・掲示板に出す。
// UTF-8 を Shift_JIS として読んだような文字列を、色ずれ・横ずれ・走査線つきで描く（描き直すたびに崩れ方が変わる）
const MOJIBAKE = "縺繧譁蟄怜喧縺代€繝ｻ�ｽ�螟ｱ謨励ヱ繧ｹ蜿門ｾ礼ｵ先棡繧ｨ繝ｩ繝ｼ譛ｪ遏･縺ｮ逕ｻ蜒上ｒ隱ｭ縺ｿ霎ｼ繧√∪縺帙ｓ�ｿｽ▓▒░";
function drawMojibake(g, w, h) {
  g.fillStyle = "#05070a"; g.fillRect(0, 0, w, h);
  g.font = "bold 17px monospace"; g.textBaseline = "top";
  for (let y = 4; y < h; y += 19) {
    let line = "";
    const n = 10 + ((Math.random() * 8) | 0);
    for (let i = 0; i < n; i++) line += MOJIBAKE[(Math.random() * MOJIBAKE.length) | 0];
    const dx = Math.random() < 0.25 ? (Math.random() - 0.5) * 50 : 0;
    g.fillStyle = "rgba(255,40,90,.55)"; g.fillText(line, 6 + dx + 2, y);
    g.fillStyle = "rgba(40,220,255,.5)"; g.fillText(line, 6 + dx - 2, y + 1);
    g.fillStyle = Math.random() < 0.12 ? "#ffffff" : "#bfe9c9"; g.fillText(line, 6 + dx, y);
  }
  for (let i = 0; i < 6; i++) {                                   // 横に裂けた帯
    const y = (Math.random() * h) | 0, bh = 3 + ((Math.random() * 16) | 0), dx = ((Math.random() - 0.5) * 70) | 0;
    g.drawImage(g.canvas, 0, y, w, bh, dx, y, w, bh);
  }
  g.fillStyle = "rgba(0,0,0,.38)";                                // 走査線
  for (let y = 0; y < h; y += 3) g.fillRect(0, y, w, 1);
  g.fillStyle = "rgba(255,255,255,.09)"; g.fillRect(0, Math.random() * h, w, 8 + Math.random() * 10);
}
// 額縁絵画の代わりに出す絵（画像が来るまで）。無地の板にならないよう人物の肖像風に描く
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

// ---- 高さの白い霧（ハイトフォグ）：廃止 ----
// 見上げたときに上の階（3F〜6F+）の積層が白く潰れないよう、HEIGHT_FOG を false にしてシェーダーを差し替えない（呼び出し側はそのまま）
const HEIGHT_FOG = false;
const HFOG_FROM = 4.2, HFOG_TO = 12.6;
function addHeightFog(mat) {
  if (!HEIGHT_FOG) return mat;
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
  car_sedan: [1.76, 4.4, 1.45], car_dented: [1.76, 4.34, 1.44], car_van: [1.76, 4.5, 1.9],
};
// 各種類の GLB 候補（assets/models/ にあるものを順に試し、無ければ PROC の家具）
const FURN_SRC = {
  vending: { urls: ["test_vending.glb"], max: 64, proc: "vending" },
  desk: { urls: ["desk.glb"], max: 220, proc: "desk" },
  chair: { urls: ["chair.glb"], max: 360, proc: "chair" },
  chair_wood: { urls: ["chair_wood.glb", "chair.glb"], max: 120, proc: "chair" },
  sofa: { urls: ["sofa_worn.glb"], max: 200, proc: "sofa" },
  cabinet: { urls: ["cabinet_wood.glb"], max: 200, proc: "cabinet" },
  bed: { urls: ["bed_white.glb"], max: 140, proc: "bed" },
  plant: { urls: ["plant_potted.glb"], max: 180, proc: "plant" },
  shelf: { urls: [], max: 160, proc: "shelf" },
  cbox: { urls: [], max: 64, proc: "cbox" },
  pallet: { urls: [], max: 8, proc: "pallet" },
  // 駐車場の車（鏡の向こうの分も含む）。ボディ（car_body）だけインスタンスごとの色を掛ける
  car_sedan: { urls: ["car_sedan.glb"], max: 200, proc: "cbox", tint: "car_body" },
  car_dented: { urls: ["car_dented.glb"], max: 120, proc: "cbox", tint: "car_body" },
  car_van: { urls: ["car_van.glb"], max: 120, proc: "cbox", tint: "car_body" },
};
const MODEL_BASE = "assets/models/";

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

// ---- 遷移先エリアの手続きテクスチャ（1 リピートの実寸 m は AREA_TEX の tile） ----
const seeded = (seed) => { let s = seed; return () => ((s = (s * 16807) % 2147483647) / 2147483647); };
// 木の本棚：棚板 4 段（1 段 0.4m）、背表紙の色と高さはばらばら
const bookshelfTex = (aniso) => canvasTexture(512, 512, (g, w, h) => {
  const rnd = seeded(11);
  g.fillStyle = "#2a1a0e"; g.fillRect(0, 0, w, h);
  const cols = ["#5b2a22", "#2f3f2c", "#273449", "#6b5a3a", "#4a2f3d", "#7a6a55", "#3b2c22", "#59452c", "#1f2a2e", "#8a7a62"];
  for (let r = 0; r < 4; r++) {
    const y0 = r * 128;
    let x = 0;
    while (x < w) {
      const bw = 7 + rnd() * 14, bh = 70 + rnd() * 44;
      g.fillStyle = cols[Math.floor(rnd() * cols.length)];
      g.fillRect(x, y0 + 128 - 12 - bh, bw - 1, bh);
      g.fillStyle = "rgba(255,240,200,0.12)"; g.fillRect(x + 2, y0 + 128 - 12 - bh + 10, bw - 5, 3);  // 背表紙の金文字
      g.fillStyle = "rgba(0,0,0,0.25)"; g.fillRect(x + bw - 2, y0 + 128 - 12 - bh, 1, bh);
      x += bw;
      if (rnd() < 0.05) x += 10 + rnd() * 30;   // 抜けた隙間
    }
    g.fillStyle = "#4b3220"; g.fillRect(0, y0 + 116, w, 12);   // 棚板
    g.fillStyle = "rgba(0,0,0,0.45)"; g.fillRect(0, y0 + 128 - 12 - 4, w, 4);
  }
  g.fillStyle = "#3a2616"; g.fillRect(0, 0, 10, h);   // 縦の仕切り
}, 1, 1, aniso);
// プールの小さな正方形タイル（白と、ところどころ淡い青）
const poolTileTex = (aniso) => canvasTexture(512, 512, (g, w, h) => {
  const rnd = seeded(5);
  const n = 8, t = w / n;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    g.fillStyle = rnd() < 0.14 ? "#cfe9ef" : rnd() < 0.5 ? "#f6f8f8" : "#eef3f4";
    g.fillRect(i * t, j * t, t, t);
  }
  g.fillStyle = "rgba(90,120,125,0.45)";
  for (let i = 0; i < n; i++) { g.fillRect(i * t, 0, 3, h); g.fillRect(0, i * t, w, 3); }
  speckle(g, w, h, 0.03, 3000);
}, 1, 1, aniso);
// 病院：リノリウムの床（淡い緑灰色・タイルの継ぎ目）／腰壁が淡い緑の壁（1 リピート = 高さ 3m）
const linoleumTex = (aniso) => canvasTexture(512, 512, (g, w, h) => {
  g.fillStyle = "#e6ece7"; g.fillRect(0, 0, w, h);
  speckle(g, w, h, 0.05, 16000);
  g.fillStyle = "rgba(60,80,70,0.18)"; g.fillRect(0, 0, w, 2); g.fillRect(0, 0, 2, h);
}, 1, 1, aniso);
const hospWallTex = (aniso) => canvasTexture(256, 512, (g, w, h) => {
  g.fillStyle = "#f1f3ef"; g.fillRect(0, 0, w, h);
  g.fillStyle = "#b9cdbf"; g.fillRect(0, h * (1 - 1.0 / 3), w, h / 3);          // 腰壁（床から 1m）
  g.fillStyle = "#8fa597"; g.fillRect(0, h * (1 - 1.0 / 3) - 6, w, 6);          // 手すりの線
  speckle(g, w, h, 0.025, 2500);
}, 1, 1, aniso);
// 芝生・アスファルト・木の塀・ステンレス・木の床
const grassTex = (aniso) => canvasTexture(512, 512, (g, w, h) => {
  const rnd = seeded(3);
  g.fillStyle = "#7fbf5a"; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = rnd() < 0.5 ? "rgba(60,120,40,0.35)" : "rgba(170,220,120,0.3)";
    g.fillRect(rnd() * w, rnd() * h, 1.5, 4 + rnd() * 5);
  }
}, 1, 1, aniso);
const asphaltTex = (aniso) => canvasTexture(512, 512, (g, w, h) => {
  g.fillStyle = "#6c6d70"; g.fillRect(0, 0, w, h);
  speckle(g, w, h, 0.16, 26000);
  const rnd = seeded(9);
  for (let i = 0; i < 18; i++) {
    const x = rnd() * w, y = rnd() * h, r = 30 + rnd() * 90;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, "rgba(20,20,22,0.18)"); gr.addColorStop(1, "rgba(20,20,22,0)");
    g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
  }
}, 1, 1, aniso);
const fenceTex = (aniso) => canvasTexture(256, 256, (g, w, h) => {
  g.fillStyle = "#a08c70"; g.fillRect(0, 0, w, h);
  for (let x = 0; x < w; x += 32) { g.fillStyle = "rgba(40,28,18,0.45)"; g.fillRect(x, 0, 3, h); }
  speckle(g, w, h, 0.06, 3000);
}, 1, 1, aniso);
const steelTex = (aniso) => canvasTexture(256, 256, (g, w, h) => {
  g.fillStyle = "#c9ccd0"; g.fillRect(0, 0, w, h);
  const rnd = seeded(13);
  for (let y = 0; y < h; y++) { g.fillStyle = `rgba(${rnd() < 0.5 ? "0,0,0" : "255,255,255"},${0.03 + rnd() * 0.05})`; g.fillRect(0, y, w, 1); }
  g.fillStyle = "rgba(0,0,0,0.25)"; g.fillRect(0, 0, 2, h);   // パネルの継ぎ目
}, 1, 1, aniso);
const woodFloorTex = (aniso) => canvasTexture(512, 512, (g, w, h) => {
  const rnd = seeded(21);
  for (let r = 0; r < 8; r++) {
    const off = rnd() * w;
    for (let k = -1; k < 3; k++) {
      g.fillStyle = `hsl(28, ${30 + rnd() * 12}%, ${26 + rnd() * 9}%)`;
      g.fillRect(off + k * 256, r * 64, 256, 64);
      g.fillStyle = "rgba(0,0,0,0.35)"; g.fillRect(off + k * 256, r * 64, 2, 64);
    }
    g.fillStyle = "rgba(0,0,0,0.4)"; g.fillRect(0, r * 64, w, 2);
  }
  speckle(g, w, h, 0.05, 8000);
}, 1, 1, aniso);
// 波紋（水面の 2 層目。ゆっくり流す）
const rippleTex = (aniso) => canvasTexture(256, 256, (g, w, h) => {
  const rnd = seeded(17);
  g.fillStyle = "#7a9aa0"; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 60; i++) {
    g.strokeStyle = `rgba(255,255,255,${0.08 + rnd() * 0.14})`; g.lineWidth = 1 + rnd() * 2;
    g.beginPath(); g.ellipse(rnd() * w, rnd() * h, 10 + rnd() * 40, 4 + rnd() * 12, rnd() * 3, 0, Math.PI * 2); g.stroke();
  }
}, 1, 1, aniso);
// エリアごとの [床, 壁, 天井]：[テクスチャ, 1 リピートの実寸 m, roughness, metalness]
const AREA_TEX = {
  library:   { floor: [woodFloorTex, 2.4, 0.7], wall: [bookshelfTex, 1.6, 0.85], ceil: [woodFloorTex, 3.0, 0.9] },
  pool:      { floor: [poolTileTex, 1.0, 0.25], wall: [poolTileTex, 1.0, 0.25], ceil: [poolTileTex, 1.6, 0.5] },
  reservoir: { floor: [concreteTex, 3.0, 0.7], wall: [concreteTex, 2.6, 0.85], ceil: [concreteTex, 4.0, 0.95] },
  hospital:  { floor: [linoleumTex, 0.6, 0.45], wall: [hospWallTex, 3.0, 0.8], ceil: [gridTexA, 0.6, 0.95] },
  parking:   { floor: [asphaltTex, 3.0, 0.9], wall: [concreteTex, 2.0, 0.9], ceil: [concreteTex, 3.0, 0.9] },
  plain:     { floor: [grassTex, 2.0, 0.95], wall: [concreteTex, 2.0, 0.6], ceil: [concreteTex, 3.0, 0.9] },
  cab:       { floor: [concreteTex, 1.2, 0.8], wall: [steelTex, 1.0, 0.35, 0.6], ceil: [steelTex, 1.0, 0.4, 0.5] },
};
function gridTexA(aniso) { return gridTex(1, 6, aniso); }
// 文字の板（階数プレート・満車表示・受付の LED・エレベーターの階数表示）
function textTex(w, h, draw) {
  const t = canvasTexture(w, h, draw, 1, 1, 4);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}


export function createWorld({ container, cellSize, models = null, dogUrl = "" }) {
  // models：assets/models/ にある GLB のファイル名一覧（index.php が渡す）。null なら候補をすべて試す
  const CS = cellSize * PX;

  // ---- renderer / scene / camera ----
  // デュアル GPU（RTX 3060 + Intel UHD）で必ず dGPU を使わせる
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.92; // 白飛びさせない写真寄り
  renderer.domElement.className = "three-canvas";
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(BIOMES.lobby.fog, FOG_NEAR, FOG_FAR);
  scene.background = new THREE.Color(BIOMES.lobby.fog);   // 以後は色だけ書き換える（applyEnv）
  const fogBase = new THREE.Color(BIOMES.lobby.fog);       // 今いるバイオームの本来の霧色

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

  // 屋外の空：カメラに追従する内向きの球。天頂 → 地平のグラデーション（地平は霧の色に合わせる）。偽物の青空には雲
  const skyMat = new THREE.ShaderMaterial({
    uniforms: { top: { value: new THREE.Color() }, bottom: { value: new THREE.Color() }, clouds: { value: 0 } },
    vertexShader: "varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: `uniform vec3 top; uniform vec3 bottom; uniform float clouds; varying vec3 vP;
      void main(){
        float h = clamp(vP.y * 1.4 + 0.04, 0.0, 1.0);
        vec3 c = mix(bottom, top, pow(h, 0.65));
        float n = sin(vP.x * 7.0 + sin(vP.z * 5.0) * 1.7) * sin(vP.z * 6.0 + vP.x * 2.0) * 0.5 + 0.5;
        float cl = clouds * smoothstep(0.62, 0.85, n) * smoothstep(0.08, 0.3, vP.y) * (1.0 - smoothstep(0.7, 0.95, vP.y));
        gl_FragColor = vec4(mix(c, vec3(1.0), cl * 0.85), 1.0);
      }`,
    side: THREE.BackSide, depthWrite: false, fog: false,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(CAMERA_FAR - 2, 32, 16), skyMat);
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  sky.visible = false;
  scene.add(sky);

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
    } else if (b.tex && AREA_TEX[b.tex]) {
      // 遷移先エリア：手続きテクスチャをワールド座標（tile m ごと）で貼る
      const T = AREA_TEX[b.tex];
      const mk = (color, [fn, tile, rough, metal = 0]) => {
        const mat = new THREE.MeshStandardMaterial({ color, map: fn(maxAniso), roughness: rough, metalness: metal, vertexColors: true });
        mat.userData.tile = tile;
        return mat;
      };
      floor = mk(b.floor, T.floor);
      wall = mk(b.wall, T.wall);
      ceil = mk(b.ceil, T.ceil);
      header = wall;
      if (b.hfog) { addHeightFog(wall); addHeightFog(floor); }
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
      // 点灯パネルの地色もダークグレー（スイッチ前の消灯中に黒い穴ではなく暗い灰色のカバーに見える）
      light: new THREE.MeshStandardMaterial({ color: PANEL_OFF_COLOR, emissive: b.light, emissiveIntensity: PANEL_EMISSIVE }),
      lightBad: new THREE.MeshStandardMaterial({ color: PANEL_OFF_COLOR, emissive: b.light, emissiveIntensity: PANEL_EMISSIVE }),
      lightDim: new THREE.MeshStandardMaterial({ color: PANEL_OFF_COLOR, emissive: b.light, emissiveIntensity: PANEL_EMISSIVE * 0.32 }),
      lightOff: new THREE.MeshStandardMaterial({ color: PANEL_OFF_COLOR, roughness: 0.6, emissive: b.light, emissiveIntensity: 0.03 }), // 消えた管（ダークグレーのカバー）
    };
    biomeMats.set(biome, m);
    return m;
  }
  // 足首までの浅い水面（2 層）：上は澄んだ反射面、下はゆっくり流れる波紋。貯水池は暗い色
  const rippleMap = rippleTex(maxAniso);
  rippleMap.repeat.set(0.4, 0.4);
  const waterMats = {
    pool: [
      new THREE.MeshStandardMaterial({ color: 0xbfeaf2, transparent: true, opacity: 0.32, roughness: 0.04, metalness: 0.3, depthWrite: false }),
      new THREE.MeshStandardMaterial({ color: 0x5fc4da, map: rippleMap, transparent: true, opacity: 0.3, roughness: 0.2, depthWrite: false }),
    ],
    reservoir: [
      new THREE.MeshStandardMaterial({ color: 0x5d6a6b, transparent: true, opacity: 0.4, roughness: 0.05, metalness: 0.4, depthWrite: false }),
      new THREE.MeshStandardMaterial({ color: 0x2f3b3d, map: rippleMap, transparent: true, opacity: 0.35, roughness: 0.25, depthWrite: false }),
    ],
  };

  // ======== プール＋地下貯水池 ========
  // 床の高さ（c.floorY cm、水面は 0 固定）・cisternFactor（c.cf：0 = 白いプールタイル → 1 = 打ちっぱなしコンクリート）
  const POOL_FY = (c) => ((c.floorY ?? 0) * PX);
  // 移行水路の材質：プールのタイルとコンクリートを cf の割合で混ぜる（8 段階。0・1 は元の材質）
  const blendMats = new Map();
  function cisternMats(cf) {
    const b = Math.round((cf || 0) * 8);
    if (b <= 0) return matsFor("pool");
    if (b >= 8) return matsFor("reservoir");
    if (blendMats.has(b)) return blendMats.get(b);
    const t = b / 8, P = matsFor("pool"), R = matsFor("reservoir");
    const mix = (pm, rm) => {
      const mat = pm.clone();
      mat.userData = { ...pm.userData };
      mat.color = pm.color.clone().lerp(rm.color, t);
      mat.roughness = pm.roughness + (rm.roughness - pm.roughness) * t;
      const u = { uMap2: { value: rm.map }, uMix: { value: t }, uScale2: { value: (pm.userData.tile || 1) / (rm.userData.tile || 1) } };
      mat.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, u);
        sh.fragmentShader = "uniform sampler2D uMap2;\nuniform float uMix;\nuniform float uScale2;\n" + sh.fragmentShader.replace("#include <map_fragment>",
          "#ifdef USE_MAP\n\tvec4 sampledDiffuseColor = mix(texture2D(map, vMapUv), texture2D(uMap2, vMapUv * uScale2), uMix);\n\tdiffuseColor *= sampledDiffuseColor;\n#endif");
      };
      mat.customProgramCacheKey = () => "cistern-blend";
      return mat;
    };
    const m = { ...P, floor: mix(P.floor, R.floor), wall: mix(P.wall, R.wall), ceil: mix(P.ceil, R.ceil) };
    m.header = m.wall;
    blendMats.set(b, m);
    return m;
  }

  // ---- 2D 波動方程式のピンポン・シミュレーション（WebGLRenderTarget 2 枚を交互に更新） ----
  // カメラの周り WAVE_SIZE m 四方を WAVE_N² テクセルで持つ。R = 今の高さ、G = 1 つ前の高さ。
  // 障害物（壁・デッキ・柱・キャットウォーク）はマスク 0：そこでは高さ 0 に固定され、波は壁や柱で反射する。
  // 浮動小数点テクスチャ（HalfFloat / Float）に描けない環境だけ、水面のシェーダーが波紋イベントの配列から同心円を描く
  const WAVE_N = 256, WAVE_SIZE = 48, WAVE_HZ = 40, WAVE_MAX_DROPS = 16;
  const gl = renderer.getContext();
  const waveFloat = renderer.capabilities.isWebGL2
    ? (renderer.extensions.has("EXT_color_buffer_float") || renderer.extensions.has("EXT_color_buffer_half_float"))
    : (renderer.extensions.has("OES_texture_half_float") && renderer.extensions.has("EXT_color_buffer_half_float"));
  const wave = {
    mode: waveFloat ? "pingpong" : "events",
    origin: new THREE.Vector2(0, 0), steps: 0, drops: 0, acc: 0, pending: [], maskDirty: true, maskAt: 0, maskWater: 0,
    events: Array.from({ length: WAVE_MAX_DROPS }, () => new THREE.Vector4(0, 0, -100, 0)), eventIdx: 0, active: false, recenters: 0,
  };
  const waveRT = wave.mode === "pingpong" ? [0, 1].map(() => new THREE.WebGLRenderTarget(WAVE_N, WAVE_N, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    depthBuffer: false, stencilBuffer: false, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
  })) : null;
  let waveCur = 0;
  const maskData = new Uint8Array(WAVE_N * WAVE_N);
  const maskTex = new THREE.DataTexture(maskData, WAVE_N, WAVE_N, THREE.RedFormat, THREE.UnsignedByteType);
  maskTex.needsUpdate = true;
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const QUAD_VS = "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";
  const simMat = new THREE.ShaderMaterial({
    uniforms: {
      uPrev: { value: null }, uMask: { value: maskTex }, uTexel: { value: new THREE.Vector2(1 / WAVE_N, 1 / WAVE_N) },
      uShift: { value: new THREE.Vector2() }, uDamp: { value: 0.994 },
      uDrops: { value: Array.from({ length: WAVE_MAX_DROPS }, () => new THREE.Vector4()) }, uDropN: { value: 0 },
    },
    vertexShader: QUAD_VS,
    fragmentShader: `
      uniform sampler2D uPrev; uniform sampler2D uMask; uniform vec2 uTexel; uniform vec2 uShift; uniform float uDamp;
      uniform vec4 uDrops[${WAVE_MAX_DROPS}]; uniform int uDropN;
      varying vec2 vUv;
      float H(vec2 uv) { return (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) ? 0.0 : texture2D(uPrev, uv).r; }
      float M(vec2 uv) { return texture2D(uMask, uv).r; }
      void main() {
        vec2 uv = vUv + uShift;
        bool outside = uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0;
        vec4 s = outside ? vec4(0.0) : texture2D(uPrev, uv);
        float h = s.r, hp = s.g;
        // 障害物の隣は自分の高さを返す（ノイマン境界：波は反射する）
        vec2 dx = vec2(uTexel.x, 0.0), dz = vec2(0.0, uTexel.y);
        float n0 = M(vUv + dx) > 0.5 ? H(uv + dx) : h;
        float n1 = M(vUv - dx) > 0.5 ? H(uv - dx) : h;
        float n2 = M(vUv + dz) > 0.5 ? H(uv + dz) : h;
        float n3 = M(vUv - dz) > 0.5 ? H(uv - dz) : h;
        float nh = ((n0 + n1 + n2 + n3) * 0.5 - hp) * uDamp;
        for (int i = 0; i < ${WAVE_MAX_DROPS}; i++) {
          if (i >= uDropN) break;
          vec4 d = uDrops[i];
          vec2 r = (vUv - d.xy) / d.z;
          nh -= d.w * exp(-dot(r, r));
        }
        nh *= step(0.5, M(vUv));
        gl_FragColor = vec4(clamp(nh, -2.0, 2.0), h, 0.0, 1.0);
      }`,
    depthTest: false, depthWrite: false,
  });
  const simScene = new THREE.Scene();
  simScene.add(new THREE.Mesh(quadGeo, simMat));
  // 波の高さの確認用：64×64 に縮めて |h| を 8bit で読み出す（rendererInfo / 検査）
  const probeRT = new THREE.WebGLRenderTarget(64, 64, { depthBuffer: false });
  const probeMat = new THREE.ShaderMaterial({
    uniforms: { uWave: { value: null } }, vertexShader: QUAD_VS,
    fragmentShader: "uniform sampler2D uWave; varying vec2 vUv; void main(){ float h = abs(texture2D(uWave, vUv).r); gl_FragColor = vec4(clamp(h * 4.0, 0.0, 1.0), step(0.0005, h), 0.0, 1.0); }",
    depthTest: false, depthWrite: false,
  });
  const probeScene = new THREE.Scene();
  probeScene.add(new THREE.Mesh(quadGeo, probeMat));

  // マスク：今描いているプールのセル（poolCells）から、テクセルごとに「水か」を決める
  const poolCells = new Map();   // "gx,gz" → セルのデータ
  function waterAt(x, z) {
    const gx = Math.floor(x / CS), gz = Math.floor(z / CS);
    const c = poolCells.get(`${gx},${gz}`);
    if (!c || c.drain) return false;
    const lx = x - gx * CS, lz = z - gz * CS;
    const wt = WALL_T + 0.04;
    if ((c.walls.N && lz < wt) || (c.walls.S && lz > CS - wt) || (c.walls.W && lx < wt) || (c.walls.E && lx > CS - wt)) return false;
    if (c.catwalk) {
      const hw = CATWALK_HW + 0.06, ux = Math.abs(lx - CS / 2), uz = Math.abs(lz - CS / 2);
      const open = new Set(c.catwalk);
      if (ux < hw && uz < hw) return false;
      if (ux < hw && ((open.has("N") && lz < CS / 2) || (open.has("S") && lz > CS / 2))) return false;
      if (uz < hw && ((open.has("W") && lx < CS / 2) || (open.has("E") && lx > CS / 2))) return false;
      return true;
    }
    if ((c.floorY ?? 0) >= 0) return false;
    for (const s of solidsByCell.get(`${gx},${gz}`) || []) {
      if ((s.lv ?? 0) === 0 && !s.off && Math.abs(x - s.cx) < s.hx && Math.abs(z - s.cz) < s.hz) return false;
    }
    return true;
  }
  function rebuildMask() {
    wave.maskDirty = false;
    let n = 0;
    const ox = wave.origin.x - WAVE_SIZE / 2, oz = wave.origin.y - WAVE_SIZE / 2, k = WAVE_SIZE / WAVE_N;
    for (let j = 0; j < WAVE_N; j++) {
      const z = oz + (j + 0.5) * k;
      for (let i = 0; i < WAVE_N; i++) {
        const w = waterAt(ox + (i + 0.5) * k, z);
        maskData[i + j * WAVE_N] = w ? 255 : 0;
        if (w) n++;
      }
    }
    wave.maskWater = n;
    maskTex.needsUpdate = true;
  }
  // 波紋を起こす：x, z（px）・強さ（おおよそ m）・半径（m）
  function waveDrop(xPx, zPx, amp = 0.05, radius = 0.35) {
    if (!wave.active) return;
    const x = xPx * PX, z = zPx * PX;
    wave.drops++;
    if (wave.mode === "pingpong") {
      if (wave.pending.length < WAVE_MAX_DROPS) wave.pending.push([x, z, amp, radius]);
    } else {
      wave.events[wave.eventIdx].set(x, z, performance.now() / 1000, amp);
      wave.eventIdx = (wave.eventIdx + 1) % WAVE_MAX_DROPS;
    }
  }
  function stepWave(dt, camX, camZ) {
    if (!wave.active) return;
    // 領域の中心をカメラへ寄せる（3m 単位。ずらした分は次の 1 ステップでテクスチャごと平行移動する）
    const snap = WAVE_SIZE / 16;
    const tx = Math.round(camX / snap) * snap, tz = Math.round(camZ / snap) * snap;
    let shift = null;
    if (Math.abs(tx - wave.origin.x) > WAVE_SIZE / 6 || Math.abs(tz - wave.origin.y) > WAVE_SIZE / 6) {
      shift = [(tx - wave.origin.x) / WAVE_SIZE, (tz - wave.origin.y) / WAVE_SIZE];
      wave.origin.set(tx, tz);
      wave.maskDirty = true;
      wave.recenters++;
    }
    const now = performance.now();
    if (wave.maskDirty && (shift || now - wave.maskAt > 400)) { wave.maskAt = now; rebuildMask(); }
    if (wave.mode !== "pingpong") return;
    wave.acc = Math.min(wave.acc + dt, 3 / WAVE_HZ);
    let n = 0;
    while (wave.acc >= 1 / WAVE_HZ && n < 3) {
      wave.acc -= 1 / WAVE_HZ;
      n++;
      const u = simMat.uniforms;
      u.uPrev.value = waveRT[waveCur].texture;
      u.uShift.value.set(shift ? shift[0] : 0, shift ? shift[1] : 0);
      shift = null;
      const drops = wave.pending.splice(0, WAVE_MAX_DROPS);
      drops.forEach(([x, z, amp, r], i) => u.uDrops.value[i].set(
        (x - wave.origin.x) / WAVE_SIZE + 0.5, (z - wave.origin.y) / WAVE_SIZE + 0.5, Math.max(r, 0.12) / WAVE_SIZE, amp));
      u.uDropN.value = drops.length;
      waveCur ^= 1;
      renderer.setRenderTarget(waveRT[waveCur]);
      renderer.render(simScene, quadCam);
      wave.steps++;
    }
    renderer.setRenderTarget(null);
    waterUniforms.uWave.value = waveRT[waveCur].texture;
  }
  function waveProbe() {
    if (wave.mode !== "pingpong") return { mode: wave.mode, events: wave.events.filter((e) => e.w > 0).length };
    probeMat.uniforms.uWave.value = waveRT[waveCur].texture;
    renderer.setRenderTarget(probeRT);
    renderer.render(probeScene, quadCam);
    const px = new Uint8Array(64 * 64 * 4);
    renderer.readRenderTargetPixels(probeRT, 0, 0, 64, 64, px);
    renderer.setRenderTarget(null);
    let max = 0, moving = 0;
    for (let i = 0; i < 64 * 64; i++) { max = Math.max(max, px[i * 4]); if (px[i * 4 + 1] > 127) moving++; }
    return { mode: wave.mode, maxAbs: +(max / 255 / 4).toFixed(4), movingTexels: moving, steps: wave.steps, drops: wave.drops, maskWater: wave.maskWater };
  }

  // ---- 静かな鏡面：水面（y = 0）で反転したカメラから半分の解像度で 1 回だけ描き、全部の水面が共有する ----
  const mirrorRT = new THREE.WebGLRenderTarget(256, 256, { type: THREE.HalfFloatType });
  const mirrorCam = new THREE.PerspectiveCamera();
  const mirrorTexMat = new THREE.Matrix4();
  const mirror = { on: false, renders: 0, enabled: true };
  const _mv0 = new THREE.Vector3(), _mv1 = new THREE.Vector3(), _mv2 = new THREE.Vector3(), _mRot = new THREE.Matrix4(), _mPlane = new THREE.Plane(), _mClip = new THREE.Vector4(), _mQ = new THREE.Vector4();
  const MIRROR_N = new THREE.Vector3(0, 1, 0);
  function renderMirror() {
    camera.updateMatrixWorld();
    const camPos = _mv0.setFromMatrixPosition(camera.matrixWorld);
    mirror.on = wave.active && mirror.enabled && camPos.y > 0.05;
    waterUniforms.uMirrorOn.value = mirror.on ? 1 : 0;
    if (!mirror.on) return;
    const size = renderer.getDrawingBufferSize(_mv2);
    const w = Math.max(64, Math.round(size.x / 2)), h = Math.max(64, Math.round(size.y / 2));
    if (mirrorRT.width !== w || mirrorRT.height !== h) mirrorRT.setSize(w, h);
    _mRot.extractRotation(camera.matrixWorld);
    const view = _mv1.set(camPos.x, -camPos.y, camPos.z);
    const look = _mv2.set(0, 0, -1).applyMatrix4(_mRot).add(camPos);
    look.y = -look.y;
    mirrorCam.position.copy(view);
    mirrorCam.up.set(0, 1, 0).applyMatrix4(_mRot).reflect(MIRROR_N);
    mirrorCam.lookAt(look);
    mirrorCam.far = camera.far;
    mirrorCam.updateMatrixWorld();
    mirrorCam.projectionMatrix.copy(camera.projectionMatrix);
    mirrorTexMat.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    mirrorTexMat.multiply(mirrorCam.projectionMatrix).multiply(mirrorCam.matrixWorldInverse);
    // 斜めのクリップ面：水面より下を映さない
    _mPlane.setFromNormalAndCoplanarPoint(MIRROR_N, _mv0.set(0, 0, 0)).applyMatrix4(mirrorCam.matrixWorldInverse);
    _mClip.set(_mPlane.normal.x, _mPlane.normal.y, _mPlane.normal.z, _mPlane.constant);
    const pm = mirrorCam.projectionMatrix.elements;
    _mQ.set((Math.sign(_mClip.x) + pm[8]) / pm[0], (Math.sign(_mClip.y) + pm[9]) / pm[5], -1, (1 + pm[10]) / pm[14]);
    _mClip.multiplyScalar(2 / _mClip.dot(_mQ));
    pm[2] = _mClip.x; pm[6] = _mClip.y; pm[10] = _mClip.z + 1 - 0.003; pm[14] = _mClip.w;
    for (const m of poolWaterMats.values()) m.visible = false;
    renderer.setRenderTarget(mirrorRT);
    renderer.clear();
    renderer.render(scene, mirrorCam);
    renderer.setRenderTarget(null);
    for (const m of poolWaterMats.values()) m.visible = true;
    waterUniforms.uMirrorMatrix.value.copy(mirrorTexMat);
    mirror.renders++;
  }

  // ---- 水面のシェーダー：鏡面の映り込み（波で歪む）＋水の色。波の高さはシミュレーション（またはイベントの同心円）から法線にする ----
  const waterUniforms = {
    uWave: { value: waveRT ? waveRT[0].texture : null }, uWaveOrigin: { value: wave.origin }, uWaveSize: { value: WAVE_SIZE },
    uTexel: { value: WAVE_SIZE / WAVE_N }, uMode: { value: wave.mode === "pingpong" ? 0 : 1 },
    uEvents: { value: wave.events }, uTime: { value: 0 },
    uMirror: { value: mirrorRT.texture }, uMirrorOn: { value: 0 }, uMirrorMatrix: { value: new THREE.Matrix4() },
  };
  const poolWaterMats = new Map();
  function poolWaterMat(cf, deep) {
    const key = `${Math.round((cf || 0) * 4)}:${deep ? 1 : 0}`;
    if (poolWaterMats.has(key)) return poolWaterMats.get(key);
    const t = Math.round((cf || 0) * 4) / 4;
    const base = new THREE.Color(deep ? 0x2a8fa8 : 0x7fd0dc).lerp(new THREE.Color(deep ? 0x10181a : 0x2c3638), t);
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...THREE.UniformsLib.fog, ...waterUniforms, uColor: { value: base }, uAmb: { value: 0.62 - 0.45 * t },
        uOpacity: { value: (deep ? 0.72 : 0.42) + 0.2 * t } },
      vertexShader: `
        uniform mat4 uMirrorMatrix;
        varying vec3 vWorld; varying vec4 vMirror;
        #include <fog_pars_vertex>
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          vMirror = uMirrorMatrix * wp;
          vec4 mvPosition = viewMatrix * wp;
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: `
        uniform sampler2D uWave; uniform vec2 uWaveOrigin; uniform float uWaveSize; uniform float uTexel; uniform float uMode;
        uniform vec4 uEvents[${WAVE_MAX_DROPS}]; uniform float uTime;
        uniform sampler2D uMirror; uniform float uMirrorOn;
        uniform vec3 uColor; uniform float uAmb; uniform float uOpacity;
        varying vec3 vWorld; varying vec4 vMirror;
        #include <fog_pars_fragment>
        float hAt(vec2 w) {
          if (uMode < 0.5) {
            vec2 uv = (w - uWaveOrigin) / uWaveSize + 0.5;
            if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
            return texture2D(uWave, uv).r;
          }
          float h = 0.0;
          for (int i = 0; i < ${WAVE_MAX_DROPS}; i++) {
            vec4 e = uEvents[i];
            float age = uTime - e.z;
            if (e.w <= 0.0 || age < 0.0 || age > 6.0) continue;
            float r = length(w - e.xy), k = r - age * 1.4;
            h += e.w * sin(k * 14.0) * exp(-k * k * 5.0) * exp(-age * 0.7) / (1.0 + r * 1.5);
          }
          return h;
        }
        void main() {
          float d = uTexel;
          float hx = hAt(vWorld.xz + vec2(d, 0.0)) - hAt(vWorld.xz - vec2(d, 0.0));
          float hz = hAt(vWorld.xz + vec2(0.0, d)) - hAt(vWorld.xz - vec2(0.0, d));
          vec3 n = normalize(vec3(-hx / (2.0 * d) * 4.0, 1.0, -hz / (2.0 * d) * 4.0));
          vec3 V = normalize(cameraPosition - vWorld);
          float fres = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
          vec3 refl;
          if (uMirrorOn > 0.5) {
            vec2 muv = vMirror.xy / vMirror.w + n.xz * 0.035;
            refl = texture2D(uMirror, muv).rgb;
          } else {
            refl = uColor * 0.35 + vec3(0.05);
          }
          vec3 L = normalize(vec3(0.35, 1.0, 0.2));
          float spec = pow(max(dot(reflect(-V, n), L), 0.0), 90.0) * 0.35 * (1.0 - uMode * 0.0);
          float ripple = clamp(length(vec2(hx, hz)) / (2.0 * d) * 3.0, 0.0, 1.0);
          vec3 col = mix(uColor * uAmb, refl, clamp(fres * 1.4 + 0.3, 0.0, 1.0)) + vec3(spec) + ripple * 0.06 * vec3(0.8, 0.95, 1.0);
          gl_FragColor = vec4(col, clamp(mix(uOpacity, 1.0, fres) + ripple * 0.15, 0.0, 1.0));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
        }`,
      transparent: true, depthWrite: false, fog: true,
    });
    poolWaterMats.set(key, mat);
    return mat;
  }

  // ---- ウォータースライダー：経路（m の点列）に沿った半割りの樋（湾曲）／閉じた管（暗闇のドロップ） ----
  const slideMats = {
    curve: new THREE.MeshStandardMaterial({ color: 0x2f9fc4, roughness: 0.22, metalness: 0.05, side: THREE.DoubleSide }),
    dark: new THREE.MeshStandardMaterial({ color: 0x1b2427, roughness: 0.5, metalness: 0.1, side: THREE.DoubleSide }),
    ring: new THREE.MeshBasicMaterial({ color: 0x3a5a60 }),
    pole: new THREE.MeshStandardMaterial({ color: 0xd7dde0, roughness: 0.4, metalness: 0.6 }),
  };
  const _sUp = new THREE.Vector3(0, 1, 0);
  function slideGeometry(pts, R, closed) {
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
    const n = Math.max(4, Math.ceil(curve.getLength() / 0.22)), seg = closed ? 14 : 10;
    const pos = [], uv = [], idx = [];
    const T = new THREE.Vector3(), side = new THREE.Vector3(), up = new THREE.Vector3(), P = new THREE.Vector3();
    for (let i = 0; i <= n; i++) {
      curve.getPointAt(i / n, P);
      curve.getTangentAt(i / n, T);
      side.crossVectors(T, _sUp);
      if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
      side.normalize();
      up.crossVectors(side, T).normalize();
      for (let j = 0; j <= seg; j++) {
        const a = closed ? (j / seg) * Math.PI * 2 : (j / seg) * Math.PI;
        const cx = Math.cos(a) * R, cy = -Math.sin(a) * R;
        pos.push(P.x + side.x * cx + up.x * cy, P.y + R + side.y * cx + up.y * cy, P.z + side.z * cx + up.z * cy);
        uv.push(j / seg, i / n);
      }
    }
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < seg; j++) {
        const a = i * (seg + 1) + j, b = a + seg + 1;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return { geo, curve };
  }
  function buildSlide(group, s) {
    const dark = !!s.dark;
    const { geo, curve } = slideGeometry(s.path, dark ? 0.62 : 0.46, dark);
    const mesh = new THREE.Mesh(geo, dark ? slideMats.dark : slideMats.curve);
    mesh.userData.keepUV = true;
    group.add(mesh);
    const len = curve.getLength(), P = new THREE.Vector3();
    if (!dark) {
      // 支柱（深水の底まで）
      for (let d = 1.2; d < len - 1; d += 2.4) {
        curve.getPointAt(d / len, P);
        const y0 = -1.25, y1 = P.y + 0.02;
        if (y1 - y0 > 0.3) addBox(group, slideMats.pole, 0.09, y1 - y0, 0.09, P.x, (y0 + y1) / 2, P.z);
      }
    } else {
      // 管の入口・出口の縁（ほの暗い輪）
      for (const t of [0, 1]) {
        curve.getPointAt(t, P);
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.66, 0.05, 6, 20), slideMats.ring);
        const T = curve.getTangentAt(t);
        ring.position.set(P.x, P.y + 0.62, P.z);
        ring.lookAt(P.x + T.x, P.y + 0.62 + T.y, P.z + T.z);
        ring.userData.keepUV = true;
        group.add(ring);
      }
    }
  }
  // 滑走中だけ出す、経路全体の閉じた管（暗闇のドロップ：外が見えない）
  let rideTube = null;
  function showSlideTube(pathM) {
    hideSlideTube();
    const { geo, curve } = slideGeometry(pathM, 0.66, true);
    rideTube = new THREE.Group();
    rideTube.add(new THREE.Mesh(geo, slideMats.dark));
    const len = curve.getLength(), P = new THREE.Vector3(), T = new THREE.Vector3();
    for (let d = 2; d < len; d += 3.2) {
      curve.getPointAt(d / len, P);
      curve.getTangentAt(d / len, T);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.64, 0.025, 4, 18), slideMats.ring);
      ring.position.set(P.x, P.y + 0.66, P.z);
      ring.lookAt(P.x + T.x, P.y + 0.66 + T.y, P.z + T.z);
      rideTube.add(ring);
    }
    scene.add(rideTube);
  }
  function hideSlideTube() {
    if (!rideTube) return;
    scene.remove(rideTube);
    rideTube.traverse((o) => o.geometry && o.geometry.dispose());
    rideTube = null;
  }
  const CATWALK_HW = 0.75;   // キャットウォークの半幅（m）
  // 吹き抜けホールの 3F〜6F の回廊・天窓、貯水池の梁の材質
  const hallLedgeMat = new THREE.MeshStandardMaterial({ color: 0xdfe9ec, roughness: 0.6, emissive: 0x2a3a40, emissiveIntensity: 0.5 });
  const hallRailMat = new THREE.MeshStandardMaterial({ color: 0xc9d2d6, roughness: 0.35, metalness: 0.6, emissive: 0x1c2428 });
  const skyGlassMat = new THREE.MeshBasicMaterial({ color: 0xdff4ff });
  const darkOpeningMat = new THREE.MeshBasicMaterial({ color: 0x0b1112 });
  const beamMat = new THREE.MeshStandardMaterial({ color: 0x8d8a83, roughness: 0.92, emissive: 0x2b2a27, emissiveIntensity: 0.9 });
  const grateMat = new THREE.MeshBasicMaterial({ color: 0x7c8c8e });
  const fallMat = new THREE.MeshBasicMaterial({ color: 0xbfd4d8, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false });
  const rustMat = new THREE.MeshStandardMaterial({ color: 0x5a4636, roughness: 0.8, metalness: 0.5 });
  const ladderMat = new THREE.MeshStandardMaterial({ color: 0xd9dee0, roughness: 0.3, metalness: 0.8 });
  // 歪な病院：物入れの中（薄暗い白）・縦穴の壁（奥ほど暗い）・扉の小窓（正解は明るい・落とし穴は真っ黒・物入れは薄暗い）・暗い受付
  const hospDimMat = new THREE.MeshStandardMaterial({ color: 0x8f9894, roughness: 0.9 });
  // ねじれの廊下：床と壁の境目の巾木（くすんだ緑）と床の中央線。断面ごとに回るので、ねじれが目で追える
  const twistBaseMat = new THREE.MeshStandardMaterial({ color: 0x5f7d72, roughness: 0.6 });
  const twistLineMat = new THREE.MeshStandardMaterial({ color: 0x9fb8ae, roughness: 0.7 });
  const hospPitMat = new THREE.MeshStandardMaterial({ color: 0x6d7572, roughness: 0.95 });
  const hospWinMat = { exit: new THREE.MeshBasicMaterial({ color: 0xeaf6ff }), trap: new THREE.MeshBasicMaterial({ color: 0x010101 }),
    closet: new THREE.MeshBasicMaterial({ color: 0x5f6664 }) };
  const hospDoorMat = new THREE.MeshStandardMaterial({ color: 0xe9ece8, roughness: 0.55 });
  const recepMat = new THREE.MeshStandardMaterial({ color: 0x23262a, roughness: 0.6 });
  // ---- 駐車場の材質・信号機・高架・偽の鏡のガラス・雨 ----
  const pkCellStats = new Map();     // セル → 描いた車・鏡の車・ガラス・信号機の数（検証用）
  const pkPillarMat = new THREE.MeshStandardMaterial({ color: 0x9a9892, roughness: 0.92, vertexColors: true });
  pkPillarMat.map = concreteTex(4); pkPillarMat.userData.tile = 2.0;
  const pkPaintMat = new THREE.MeshStandardMaterial({ color: 0xd9d6cc, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const pkYellowMat = new THREE.MeshStandardMaterial({ color: 0xc9a227, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const pkRailMat = new THREE.MeshStandardMaterial({ color: 0xb8bcbf, roughness: 0.35, metalness: 0.7 });
  const pkSignalBody = new THREE.MeshStandardMaterial({ color: 0x2c2f33, roughness: 0.6 });
  const pkSignalMats = {
    g: new THREE.MeshStandardMaterial({ color: 0x0a1a14, emissive: 0x2dffb0, emissiveIntensity: 0.05 }),
    y: new THREE.MeshStandardMaterial({ color: 0x1a160a, emissive: 0xffb020, emissiveIntensity: 0.05 }),
    r: new THREE.MeshStandardMaterial({ color: 0x1a0a0a, emissive: 0xff2a1a, emissiveIntensity: 0.05 }),
  };
  let signalState = "g";
  const pkSignRed = new THREE.MeshStandardMaterial({ color: 0xb3201c, roughness: 0.5 });
  const pkSignBlue = new THREE.MeshStandardMaterial({ color: 0x1d4f9a, roughness: 0.5 });
  const pkTunnelMat = new THREE.MeshStandardMaterial({ color: 0x1b1c1e, roughness: 0.95, side: THREE.DoubleSide });
  const hwRoadMat = new THREE.MeshStandardMaterial({ color: 0x2f3033, roughness: 0.85, side: THREE.DoubleSide });
  const hwLineMat = new THREE.MeshStandardMaterial({ color: 0xd8d4c8, roughness: 0.6, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const hwWallMat = new THREE.MeshStandardMaterial({ color: 0x8b8a84, roughness: 0.9, side: THREE.DoubleSide });
  const hwPanelMat = new THREE.MeshStandardMaterial({ color: 0x9fbcc4, roughness: 0.2, metalness: 0.1, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false });
  const hwLampMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xff9a40, emissiveIntensity: 1.2 });
  const hwSign = (lines) => new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveIntensity: 0.55, emissiveMap: textTex(512, 176, (g, w, h) => {
    g.fillStyle = "#13663a"; g.fillRect(0, 0, w, h);
    g.strokeStyle = "#e8efe8"; g.lineWidth = 5; g.strokeRect(8, 8, w - 16, h - 16);
    g.fillStyle = "#f2f5f2"; g.textAlign = "center"; g.textBaseline = "middle";
    g.font = "bold 54px sans-serif"; g.fillText(lines[0], w / 2, h * 0.36);
    g.font = "bold 34px sans-serif"; g.fillText(lines[1], w / 2, h * 0.74);
  }) });
  // 屋上のエレベーターの階数表示（R ▼）。ほかのエリアのエレベーターの表示とは別
  const pkRoofIndMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveIntensity: 0.9,
    emissiveMap: textTex(128, 64, (g, w, h) => {
      g.fillStyle = "#0b0a08"; g.fillRect(0, 0, w, h);
      g.fillStyle = "#ffb347"; g.font = "bold 40px monospace"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText("R", w / 2 + 14, h / 2 + 2);
      g.beginPath(); g.moveTo(14, 20); g.lineTo(30, 46); g.lineTo(46, 20); g.closePath(); g.fill();
    }) });
  const pkHwSignMats = { entry: hwSign(["C1 都心環状線", "入口 → 戻れません"]), loop: hwSign(["環状線 内回り", "出口 なし  NO EXIT"]), tunnel: hwSign(["トンネル", "この先 地下"]) };
  // 偽の鏡：半透明の暗いガラスに雨の筋（奥の鏡写しの地形が透けて見える。プレイヤーは描かないので映らない）
  const rainGlassTex = (() => {
    const cv = document.createElement("canvas");
    cv.width = 256; cv.height = 512;
    const g = cv.getContext("2d");
    g.fillStyle = "rgba(150,170,185,0.16)"; g.fillRect(0, 0, 256, 512);
    let s = 11;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 70; i++) {
      const x = rnd() * 256, y0 = rnd() * 512, len = 40 + rnd() * 260, wv = 0.6 + rnd() * 1.6;
      g.strokeStyle = `rgba(215,228,240,${0.12 + rnd() * 0.25})`; g.lineWidth = wv;
      g.beginPath(); g.moveTo(x, y0);
      for (let t = 0; t < len; t += 12) g.lineTo(x + Math.sin((y0 + t) * 0.03) * 0.8, y0 + t);
      g.stroke();
      g.fillStyle = `rgba(225,235,245,${0.25 + rnd() * 0.3})`;
      g.beginPath(); g.arc(x, y0 + len, wv * 1.6, 0, Math.PI * 2); g.fill();
    }
    for (let i = 0; i < 400; i++) { g.fillStyle = `rgba(220,232,242,${0.1 + rnd() * 0.25})`; g.fillRect(rnd() * 256, rnd() * 512, 1.5, 2); }
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  })();
  const pkGlassMat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: rainGlassTex, transparent: true, roughness: 0.08, metalness: 0.4, depthWrite: false, side: THREE.DoubleSide });
  pkGlassMat.userData.tile = 4.0;
  // 高架の道路（左右の高欄・半透明の遮音壁・車線の破線）。地下の区間は暗いトンネルの管で包む
  function buildHighway(group, hw, lights, addLight) {
    const pts = hw.pts.map((p) => new THREE.Vector3(p[0] * PX, p[1] * PX, p[2] * PX));
    const n = pts.length;
    const T = new THREE.Vector3(), S0 = new THREE.Vector3(), U0 = new THREE.Vector3(), S = new THREE.Vector3(), U = new THREE.Vector3();
    const frames = [];
    for (let i = 0; i < n; i++) {
      T.subVectors(pts[Math.min(n - 1, i + 1)], pts[Math.max(0, i - 1)]).normalize();
      S0.crossVectors(T, _sUp);
      if (S0.lengthSq() < 1e-6) S0.set(1, 0, 0);
      S0.normalize();
      U0.crossVectors(S0, T).normalize();
      const b = hw.bank[i] || 0;
      S.copy(S0).multiplyScalar(Math.cos(b)).addScaledVector(U0, -Math.sin(b));
      U.crossVectors(S, T).normalize();
      frames.push({ P: pts[i], S: S.clone(), U: U.clone(), under: hw.i0 + i >= hw.tube });
    }
    const HW = 3.6;
    const strip = (mat, f, from = 0, to = n - 1) => {
      const pos = [], uv = [], idx = [];
      let len = 0;
      for (let i = from; i <= to; i++) {
        if (i > from) len += frames[i].P.distanceTo(frames[i - 1].P);
        const [a, b] = f(frames[i]);
        pos.push(a.x, a.y, a.z, b.x, b.y, b.z);
        uv.push(0, len / 4, 1, len / 4);
      }
      for (let i = 0; i < to - from; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
      if (to - from < 1) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.userData.keepUV = true;
      group.add(mesh);
    };
    const at = (F, u, v) => F.P.clone().addScaledVector(F.S, u).addScaledVector(F.U, v);
    strip(hwRoadMat, (F) => [at(F, -HW, 0.02), at(F, HW, 0.02)]);
    strip(hwWallMat, (F) => [at(F, -HW, -0.9), at(F, HW, -0.9)]);
    for (const sd of [-1, 1]) {
      strip(hwWallMat, (F) => [at(F, sd * HW, -0.9), at(F, sd * HW, 1.1)]);
      strip(hwWallMat, (F) => [at(F, sd * (HW + 0.3), -0.9), at(F, sd * (HW + 0.3), 1.1)]);
      strip(hwWallMat, (F) => [at(F, sd * HW, 1.1), at(F, sd * (HW + 0.3), 1.1)]);
      // 遮音壁（地上の区間だけ）
      let a = -1;
      for (let i = 0; i <= n; i++) {
        const on = i < n && !frames[i].under;
        if (on && a < 0) a = i;
        if (!on && a >= 0) { strip(hwPanelMat, (F) => [at(F, sd * (HW + 0.15), 1.1), at(F, sd * (HW + 0.15), 3.3)], a, i - 1); a = -1; }
      }
      // 車線の破線（中央から ±1.2m）
      for (let i = 0; i < n - 1; i += 2) strip(hwLineMat, (F) => [at(F, sd * 1.2 - 0.07, 0.035), at(F, sd * 1.2 + 0.07, 0.035)], i, i + 1);
    }
    // 地下の区間：暗い管と、まばらな橙の灯
    const t0 = Math.max(0, hw.tube - hw.i0 - 1);
    if (t0 < n - 1) {
      const sl = hw.pts.slice(t0).map((p) => [p[0] * PX, p[1] * PX, p[2] * PX]);
      if (sl.length >= 2) {
        const { geo } = slideGeometry(sl, 4.4, true);
        const tube = new THREE.Mesh(geo, pkTunnelMat);
        tube.userData.keepUV = true;
        group.add(tube);
        for (let i = t0; i < n; i += 4) {
          const F = frames[i], q = at(F, 0, 8.0);
          addBox(group, hwLampMat, 0.5, 0.06, 0.18, q.x, q.y, q.z);
        }
      }
    }
  }
  // 壁掛けの絵・窓：壁から少し浮かせ、さらに polygonOffset で手前に描いて Z-fighting を防ぐ
  const decalOpts = { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 };
  // 額縁絵画：ART_SLOTS 枚分のマテリアル。一覧が届くまで（または全滅時）は肖像風の手描きの絵
  const ART_SLOTS = 12;
  const ART_INNER_ASPECT = (0.9 - 0.16) / (1.1 - 0.16); // 額縁の内側（幅 / 高さ）
  const portraitTex = portraitFallbackTex();
  const paintingMats = Array.from({ length: ART_SLOTS }, () =>
    new THREE.MeshStandardMaterial({ map: portraitTex, roughness: 0.8, ...decalOpts }));
  // すりガラス：景色は emissiveMap（外の光）、表面はわずかに光沢があり環境マップ・照明を薄く映す
  const frostTex = frostedWindowTex();
  const windowMat = new THREE.MeshStandardMaterial({
    color: 0x2a2a2c, emissiveMap: frostTex, emissive: 0xffffff, emissiveIntensity: 0.75,
    roughness: 0.34, metalness: 0, envMapIntensity: 1.6, ...decalOpts, // 低すぎると映り込みが点で白飛びする
  });
  // アルミサッシ（つや消しの陽極酸化アルミ）
  const sashMat = new THREE.MeshStandardMaterial({ color: 0x9a9c9e, metalness: 0.85, roughness: 0.38 });
  // 画像は同一オリジンのプロキシ（api_visuals.php?u=）から fetch で読む。プロキシは失敗しても HTTP 200 の JSON
  // （X-Vis-Fallback: mojibake）を返すので、ブラウザのコンソールにエラーは出ない。画像でなければ null
  const imgCache = new Map();
  function loadImageTex(url) {
    if (!imgCache.has(url)) {
      imgCache.set(url, (async () => {
        try {
          const r = await fetch(url);
          if (!r.ok || !(r.headers.get("content-type") || "").startsWith("image/")) return null;
          const obj = URL.createObjectURL(await r.blob());
          const img = new Image();
          img.src = obj;
          try { await img.decode(); } finally { URL.revokeObjectURL(obj); }
          const tex = new THREE.Texture(img);
          tex.needsUpdate = true;
          return tex;
        } catch (e) {
          return null;
        }
      })());
    }
    return imgCache.get(url);
  }
  async function loadFirst(urls) {
    for (const url of urls) {
      const tex = await loadImageTex(url);
      if (tex) return { tex, url };
    }
    return null;
  }
  // 絵の縦横比を保ったまま額縁の内側を埋める（はみ出す側を中央で切り抜く）
  function fitArt(tex) {
    const img = tex.image;
    const a = img && img.height ? img.width / img.height : ART_INNER_ASPECT;
    tex.repeat.set(1, 1); tex.offset.set(0, 0);
    if (a > ART_INNER_ASPECT) { tex.repeat.x = ART_INNER_ASPECT / a; tex.offset.x = (1 - tex.repeat.x) / 2; }
    else { tex.repeat.y = a / ART_INNER_ASPECT; tex.offset.y = (1 - tex.repeat.y) / 2; }
  }
  const artState = { items: [], slots: Array(ART_SLOTS).fill(null), sources: {} };
  // 文字化けの枠：自発光のキャンバス。render() で少しずつ描き直して崩れ方を動かす
  const glitch = [];
  let glitchTurn = 0, glitchAt = 0;
  function setGlitch(k) {
    let G = glitch[k];
    if (!G) {
      const cv = document.createElement("canvas");
      cv.width = 256; cv.height = 320;
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      G = glitch[k] = { g: cv.getContext("2d"), tex, on: false };
    }
    drawMojibake(G.g, 256, 320);
    G.tex.needsUpdate = true;
    G.on = true;
    const m = paintingMats[k];
    m.map = G.tex; m.emissiveMap = G.tex; m.emissive.set(0xffffff); m.emissiveIntensity = 0.6; m.needsUpdate = true;
    artState.slots[k] = { via: "mojibake" };
  }
  function animateGlitch(now) {
    if (now - glitchAt < 120) return;
    glitchAt = now;
    for (let i = 0; i < ART_SLOTS; i++) {
      const G = glitch[(glitchTurn + i) % ART_SLOTS];
      if (G?.on) { drawMojibake(G.g, 256, 320); G.tex.needsUpdate = true; glitchTurn = (glitchTurn + i + 1) % ART_SLOTS; return; }
    }
  }
  function setImage(k, tex) {
    if (glitch[k]) glitch[k].on = false;
    const m = paintingMats[k];
    m.map = tex; m.emissiveMap = null; m.emissive.set(0x000000); m.emissiveIntensity = 1; m.needsUpdate = true;
  }
  // ビジュアル API の共通プール（api_visuals.php?list=1）：枠 k に k 番目、失敗したら次の候補を順に試す。
  // 一覧が空（API が全滅）・候補がすべて失敗した枠は文字化け
  let artGen = 0;
  function setVisualList(items) {
    const list = (items || []).filter((it) => it && it.src);
    const gen = ++artGen;
    artState.items = list;
    for (let k = 0; k < ART_SLOTS; k++) {
      if (!list.length) { setGlitch(k); continue; }
      const order = [...new Set([0, 1, 2].map((j) => list[(k + j * ART_SLOTS) % list.length]))];
      loadFirst(order.map((it) => it.src)).then((r) => {
        if (gen !== artGen) return;
        if (!r) { setGlitch(k); return; }
        const it = order.find((o) => o.src === r.url) || order[0];
        const tex = r.tex.clone(); // 枠ごとに切り抜きが違うので複製（画像は共有）
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = maxAniso;
        fitArt(tex);
        tex.needsUpdate = true;
        setImage(k, tex);
        artState.slots[k] = { via: "proxy", source: it.source, title: it.title, w: tex.image?.width, h: tex.image?.height };
        artState.sources[it.source] = (artState.sources[it.source] || 0) + 1;
      });
    }
  }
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
  // 塗装鋼の扉枠と扉（宙に浮いた扉・低い扉など）
  const doorFrameMat = addHeightFog(new THREE.MeshStandardMaterial({ color: 0xb4afa5, roughness: 0.6, metalness: 0.2 }));
  const doorLeafMat = addHeightFog(new THREE.MeshStandardMaterial({ color: 0x6c7266, roughness: 0.5, metalness: 0.3 }));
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
  // 屋内共通 7 API の画像・本（額縁・掲示板・モニター・受付・床の開いた本）を置いてよい区画か。
  // サーバーの noVisual に加えて、描画側でもエリア・水・屋外・天井の無い区画を二重に確かめる（プール＋地下貯水池・屋外には一切出さない）
  const VIS_AREAS = new Set(["lobby", "library", "hospital"]);
  const visualOK = (c) => !c.noVisual && !c.outdoor && !c.water && !c.fogTop && VIS_AREAS.has(c.area)
    && !["pool", "reservoir", "warehouse", "cab"].includes(c.biome);
  // 壁 side に沿って、直交する壁がある側（部屋の隅）へ寄せる量。通路側に余白を残すため
  const ALONG = { N: ["W", "E", 1, 0], S: ["W", "E", 1, 0], W: ["N", "S", 0, 1], E: ["N", "S", 0, 1] };
  function slideToCorner(c, side, f, halfW) {
    const [neg, pos, ax, az] = ALONG[side];
    const room = CS / 2 - WALL_T - halfW - 0.04;  // 隅の壁との隙間 4cm
    const dir = c.walls[neg] ? -1 : c.walls[pos] ? 1 : 0;
    return { ...f, x: f.x + ax * dir * room, z: f.z + az * dir * room };
  }

  // ---- bed_white.glb（フレームだけ）の寝具：フレームの Box3 にぴったり収まる白いマットレス・枕・掛け布 ----
  // テンプレート（GLB の root）に子として足すので、部品ごとの InstancedMesh（通常のベッド・目覚めのベッド・病院の 80 床と病室）すべてに効く。
  // 寝台の面の高さはフレームの中央部（幅 70%・長さ 60%）の頂点の最高点（すのこ・スプリングの上面）、頭側は背の高い板のある端
  const beddingMats = {
    mattress: new THREE.MeshStandardMaterial({ name: "mattress", color: 0xf0eee8, roughness: 0.88, metalness: 0 }),
    pillow: new THREE.MeshStandardMaterial({ name: "pillow", color: 0xf6f5f1, roughness: 0.9, metalness: 0 }),
    blanket: new THREE.MeshStandardMaterial({ name: "blanket", color: 0xe7e5df, roughness: 0.92, metalness: 0 }),
  };
  // 角を半径 r で丸めた箱（puff > 0 なら縁ほど薄く膨らみを付ける：枕）
  function softBoxGeo(w, h, d, r, sx = 6, sy = 2, sz = 10, puff = 0) {
    let g = new THREE.BoxGeometry(w, h, d, sx, sy, sz);
    g.deleteAttribute("normal");
    g.deleteAttribute("uv");
    g = mergeVertices(g);
    const p = g.attributes.position, v = new THREE.Vector3(), c = new THREE.Vector3(), hx = w / 2 - r, hy = h / 2 - r, hz = d / 2 - r;
    const cl = (a, m) => Math.max(-m, Math.min(m, a));
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      c.set(cl(v.x, hx), cl(v.y, hy), cl(v.z, hz));
      v.sub(c);
      if (v.lengthSq() > 1e-12) v.setLength(r);
      v.add(c);
      if (puff) v.y *= 1 - puff * Math.min(1, (v.x / (w / 2)) ** 2 + (v.z / (d / 2)) ** 2);
      p.setXYZ(i, v.x, v.y, v.z);
    }
    g.computeVertexNormals();
    return g;
  }
  function addBedding(root) {
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3()), ctr = box.getCenter(new THREE.Vector3()), v = new THREE.Vector3();
    let support = -Infinity, headTall = -Infinity, footTall = -Infinity;
    root.traverse((o) => {
      if (!o.isMesh) return;
      const pos = o.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
        const fx = (v.x - ctr.x) / size.x, fz = (v.z - ctr.z) / size.z;
        if (Math.abs(fx) < 0.35 && Math.abs(fz) < 0.3) support = Math.max(support, v.y);
        if (fz < -0.45) headTall = Math.max(headTall, v.y);
        if (fz > 0.45) footTall = Math.max(footTall, v.y);
      }
    });
    if (!Number.isFinite(support)) support = box.min.y + size.y * 0.4;
    const hz = headTall >= footTall ? -1 : 1;                       // 頭側の向き（z）
    const mw = size.x - 0.06, ml = size.z * 0.85, mh = 0.17;        // マットレス：側枠の内側・頭板と足板の間
    const top = support + mh;
    const add = (geo, mat, x, y, z) => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z);
      root.add(mesh);
    };
    add(softBoxGeo(mw, mh, ml, 0.045, 8, 3, 14), beddingMats.mattress, ctr.x, support + mh / 2, ctr.z);
    // 枕（頭側の端から 6cm）
    const pw = mw * 0.64, pd = 0.36, ph = 0.13;
    add(softBoxGeo(pw, ph, pd, 0.05, 8, 3, 6, 0.55), beddingMats.pillow, ctr.x, top + ph / 2 - 0.015, ctr.z + hz * (ml / 2 - pd / 2 - 0.06));
    // 掛け布：足側から長さの 62%。上面（3cm）と、両脇・足元に 15cm 垂れる耳。頭側の端は折り返し（厚み 5cm・幅 16cm）
    const bl = ml * 0.62 + 0.03, bw = mw + 0.05, bz = ctr.z - hz * (ml / 2 - bl / 2 + 0.03), drop = 0.15;
    const parts = [
      softBoxGeo(bw, 0.03, bl, 0.012, 6, 1, 10).translate(0, 0.015, 0),
      ...[-1, 1].map((sd) => softBoxGeo(0.02, drop, bl, 0.008, 1, 2, 10).translate(sd * (bw / 2 - 0.01), -drop / 2 + 0.03, 0)),
      softBoxGeo(bw, drop, 0.02, 0.008, 6, 2, 1).translate(0, -drop / 2 + 0.03, -hz * (bl / 2 - 0.01)),
      softBoxGeo(bw - 0.01, 0.05, 0.16, 0.02, 6, 2, 3).translate(0, 0.03, hz * (bl / 2 - 0.08)),
    ];
    add(mergeGeometries(parts, false), beddingMats.blanket, ctr.x, top, bz);
    parts.forEach((g) => g.dispose());
  }

  // ---- 什器：種類ごとに 1 回だけ読み込み、部品（マテリアル）ごとの InstancedMesh で全台を描く ----
  // assets/models/ にある GLB（index.php が一覧を渡す）を FURN_SRC の順に試し、無ければローポリの手続き家具（PROC）を
  // 同じ仕組みで描く。台数が増えても draw call は種類ごとの部品数のまま。アンカー（Group）は位置・向き・拡縮だけを持つ
  const _vm = new THREE.Matrix4();
  const _tintC = new THREE.Color();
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
        for (let i = 0; i < n; i++) {
          p.inst.setMatrixAt(i, _vm.multiplyMatrices(anchors[i].matrixWorld, p.local));
          if (p.tint) p.inst.setColorAt(i, _tintC.setHex(anchors[i].userData.tint ?? 0xffffff));
        }
        p.inst.count = n;
        p.inst.instanceMatrix.needsUpdate = true;
        if (p.tint && p.inst.instanceColor) p.inst.instanceColor.needsUpdate = true;
      }
    };
    const use = (root, from) => {
      if (label === "bed" && from !== "procedural") addBedding(root);
      root.updateMatrixWorld(true);
      const list = [];
      root.traverse((o) => {
        if (!o.isMesh) return;
        const tint = !!src.tint && o.material.name === src.tint;
        const mat = tint ? o.material.clone() : o.material;
        if (tint) mat.color.setHex(0xffffff);
        const inst = new THREE.InstancedMesh(o.geometry, addHeightFog(mat), max);
        inst.count = 0;
        inst.frustumCulled = false; // インスタンスが散らばるので境界球での判定はしない
        if (o.material.transparent) inst.renderOrder = 2;
        inst.name = `${label}:${o.material.name || "part"}`;
        scene.add(inst);
        list.push({ inst, local: o.matrixWorld.clone(), tint });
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
      setVisible(v) { for (const p of parts || []) p.inst.visible = v; },
    };
  }
  const instancers = Object.fromEntries(Object.entries(FURN_SRC).map(([k, s]) => [k, makeInstancer(k, s)]));

  // ---- 無限図書館の 3D 本棚：棚板・側板・背板と、色・高さ・厚みのばらばらな背表紙を InstancedMesh でまとめて描く ----
  // セルごとに行列（と背表紙の色）の配列を作っておき、カメラのセルから SHELF_R セル以内のものだけを 4 つの InstancedMesh へ詰め直す。
  // near：1F・2F の本棚（照明を受ける）／ stack：吹き抜けの上の層 3F〜8F（照明の届かない高さなので無照明。明るさは層ごとに焼き込む）
  const SHELF_R = 6, STACK_R = 9;
  const SPINE_COLORS = [0x6b1f1a, 0x2f4a32, 0x1f2d4a, 0x5a3a22, 0x8a6a2e, 0x1c1a18, 0xc8b894, 0x7a4a3a, 0x3e5a5e, 0x4a2a3a, 0x9a8a6a, 0x2a2420]
    .map((h) => new THREE.Color(h));
  function makeBatch(name, mat, max, colored) {
    const mesh = new THREE.InstancedMesh(unitBox, mat, max);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.name = name;
    if (colored) mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
    scene.add(mesh);
    return mesh;
  }
  const shelfBatch = {
    nb: makeBatch("shelf:boards", new THREE.MeshStandardMaterial({ color: 0x4a2e1c, roughness: 0.78 }), 24000, false),
    ns: makeBatch("shelf:spines", new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.86 }), 120000, true),
    sb: makeBatch("stack:boards", new THREE.MeshBasicMaterial({ color: 0x3c281a }), 12000, false),
    ss: makeBatch("stack:spines", new THREE.MeshBasicMaterial({ color: 0xffffff }), 60000, true),
    sr: makeBatch("stack:rails", new THREE.MeshBasicMaterial({ color: 0x8a6a3c }), 12000, false),
  };
  let shelfDirty = true, shelfCellKey = "";
  const _bm = new THREE.Matrix4(), _bq = new THREE.Quaternion(), _bp = new THREE.Vector3(), _bs = new THREE.Vector3(), _be = new THREE.Euler();
  function pushBox(arr, x, y, z, w, h, d, ry = 0, rz = 0) {
    _be.set(0, ry, rz, "YXZ");
    _bq.setFromEuler(_be);
    _bm.compose(_bp.set(x, y, z), _bq, _bs.set(w, h, d));
    for (let i = 0; i < 16; i++) arr.push(_bm.elements[i]);
  }
  const newShelfLists = () => ({ nb: [], ns: [], nsc: [], sb: [], ss: [], ssc: [], sr: [] });
  // 壁際の本棚 1 台（f：壁の面の中心と部屋向きの ry、y0：床、span：幅、H：高さ）。near=false は上の層（shade で暗く）
  function shelfUnit(S, near, f, y0, span, H, rnd, shade = 1) {
    const B = near ? S.nb : S.sb, SP = near ? S.ns : S.ss, C = near ? S.nsc : S.ssc;
    const co = Math.cos(f.ry), si = Math.sin(f.ry);
    const at = (u, v) => [f.x + u * co + v * si, f.z - u * si + v * co];
    const D = 0.3;
    let [x, z] = at(0, 0.012);
    pushBox(B, x, y0 + H / 2, z, span, H, 0.02, f.ry);                       // 背板
    const bays = Math.max(1, Math.round(span / 0.9)), bw = span / bays;
    for (let k = 0; k <= bays; k++) {                                        // 側板・仕切り
      [x, z] = at(-span / 2 + k * bw, D / 2);
      pushBox(B, x, y0 + H / 2, z, 0.035, H, D, f.ry);
    }
    const rows = 5, rh = (H - 0.08) / rows;
    for (let r = 0; r <= rows; r++) {                                        // 棚板（いちばん下は台輪）
      [x, z] = at(0, D / 2);
      pushBox(B, x, y0 + 0.06 + r * rh, z, span, 0.025, D, f.ry);
    }
    for (let r = 0; r < rows; r++) {
      const yb = y0 + 0.0725 + r * rh;
      for (let k = 0; k < bays; k++) {
        let u = -span / 2 + k * bw + 0.03;
        const uEnd = -span / 2 + (k + 1) * bw - 0.02;
        for (;;) {
          if (rnd() < 0.035) u += 0.05 + rnd() * 0.14;                    // ところどころ抜けている
          const w = 0.022 + rnd() * 0.04;
          if (u + w > uEnd) break;
          const h = Math.min(rh - 0.05, 0.19 + rnd() * 0.21);
          const d = 0.16 + rnd() * 0.09;
          const lean = rnd() < 0.04 ? (rnd() - 0.5) * 0.4 : 0;
          [x, z] = at(u + w / 2, 0.035 + d / 2);
          pushBox(SP, x, yb + h / 2, z, w, h, d, f.ry, lean);
          const col = SPINE_COLORS[(rnd() * SPINE_COLORS.length) | 0], v = (0.7 + rnd() * 0.4) * shade;
          C.push(col.r * v, col.g * v, col.b * v);
          u += w + 0.002;
        }
      }
    }
  }
  function composeShelves() {
    shelfDirty = false;
    const cgx = Math.floor(camera.position.x / CS), cgz = Math.floor(camera.position.z / CS);
    const n = { nb: 0, ns: 0, sb: 0, ss: 0, sr: 0 };
    const put = (k, arr, col) => {
      const mesh = shelfBatch[k], cnt = arr.length / 16;
      if (!cnt || n[k] + cnt > mesh.instanceMatrix.count) return;
      mesh.instanceMatrix.array.set(arr, n[k] * 16);
      if (col) mesh.instanceColor.array.set(col, n[k] * 3);
      n[k] += cnt;
    };
    for (const [key, b] of mounted) {
      const [gx, gz] = key.split(",").map(Number);
      const d = Math.max(Math.abs(gx - cgx), Math.abs(gz - cgz));
      for (const S of [b.shelf, b.upper?.shelf]) {
        if (!S) continue;
        if (d <= SHELF_R) { put("nb", S.nb); put("ns", S.ns, S.nsc); }
        if (d <= STACK_R) { put("sb", S.sb); put("ss", S.ss, S.ssc); put("sr", S.sr); }
      }
    }
    for (const [k, mesh] of Object.entries(shelfBatch)) {
      mesh.count = n[k];
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }
  const shelfInfo = () => Object.fromEntries(Object.entries(shelfBatch).map(([k, m]) => [k, m.count]));

  // 吹き抜けの上の層（3F〜8F）の材質：照明の届かない高さなので、本棚の壁は自分のテクスチャでうっすら光らせて奥行きを見せる
  const stackSlabMat = new THREE.MeshStandardMaterial({ color: 0x5b3f2a, roughness: 0.85, emissive: 0x2a1a0e });
  const stackRailMat = new THREE.MeshStandardMaterial({ color: 0x8c6a3c, roughness: 0.45, metalness: 0.5, emissive: 0x1c130a });
  const stackLampMat = new THREE.MeshBasicMaterial({ color: 0xffd9a0 });
  const stackPillarMat = new THREE.MeshStandardMaterial({ color: 0x3e281a, roughness: 0.8, emissive: 0x160d07 });
  let stackWallMats = null;
  function stackWallMat(k) {
    if (!stackWallMats) {
      const base = matsFor("library").wall;
      stackWallMats = Array.from({ length: 8 }, (_, i) => {
        const m2 = base.clone();
        m2.emissive = new THREE.Color(0xffe6c4);
        m2.emissiveMap = base.map;
        m2.emissiveIntensity = Math.max(0.12, 0.34 - i * 0.035);
        return m2;
      });
    }
    return stackWallMats[Math.min(k, 7)];
  }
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
  // 歪な病院の「扉の上を歩く廊下」の扉（番号 i → 開いているか）。板は回転するので結合しない
  const hdoorOpen = new Set();
  const hdoorsMounted = new Map();   // i → { pivot, angle, target }
  function openHDoor(i) {
    hdoorOpen.add(i);
    const d = hdoorsMounted.get(i);
    if (d) d.target = d.openAngle;
  }
  // 信号機：青 4.5 秒 → 黄 1.5 秒 → 赤 4 秒（すべての信号機で同じ）
  function animateSignals(now) {
    const t = (now / 1000) % 10;
    signalState = t < 4.5 ? "g" : t < 6 ? "y" : "r";
    for (const k of ["g", "y", "r"]) pkSignalMats[k].emissiveIntensity = k === signalState ? 3.2 : 0.05;
  }
  // ---- 雨（Open-Meteo の rain / storm）：カメラの周りの線分。立体駐車場の屋根の下には降らせない ----
  const RAIN_N = 2600, RAIN_R = 16, RAIN_H = 22;
  const rainPos = new Float32Array(RAIN_N * 6);
  const rainGeo = new THREE.BufferGeometry();
  rainGeo.setAttribute("position", new THREE.BufferAttribute(rainPos, 3));
  const rainMat = new THREE.LineBasicMaterial({ color: 0x9aa8b8, transparent: true, opacity: 0.38, depthWrite: false });
  const rain = new THREE.LineSegments(rainGeo, rainMat);
  rain.frustumCulled = false;
  rain.visible = false;
  scene.add(rain);
  const rainSeed = new Float32Array(RAIN_N * 3);
  for (let i = 0; i < RAIN_N; i++) { rainSeed[i * 3] = Math.random(); rainSeed[i * 3 + 1] = Math.random(); rainSeed[i * 3 + 2] = Math.random(); }
  let rainLevel = 0, rainWind = 0, rainCover = [], rainT = 0, rainShown = 0, wetOn = false;
  const WEATHER_RAIN = { clear: 0, cloudy: 0, fog: 0, rain: 1, storm: 1.6 };
  function setWeather(sky, wind = 0) {
    setWeatherFog(sky);
    rainLevel = WEATHER_RAIN[sky] ?? 0;
    rainWind = Math.min(1, wind / 30);
    applyWet();
  }
  // 濡れたアスファルト：駐車場の床だけ、雨のときに暗く・つややかに（街灯の映り込み）
  function applyWet() {
    const on = rainLevel > 0;
    const f = matsFor("parking").floor;
    if (!f.userData.dry) f.userData.dry = { r: f.roughness, m: f.metalness, c: f.color.getHex() };
    const d = f.userData.dry;
    f.roughness = on ? 0.3 : d.r;
    f.metalness = on ? 0.1 : d.m;
    f.color.setHex(d.c);
    if (on) f.color.multiplyScalar(0.72);
    wetOn = on;
  }
  function setRainCover(rects) { rainCover = rects || []; }
  function animateRain(dt) {
    const on = rainLevel > 0 && (currentBiome === "parking" || currentBiome === "plain");
    rain.visible = on;
    if (!on) { rainShown = 0; return; }
    rainT += dt;
    const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
    const n = Math.floor(RAIN_N * Math.min(1, 0.55 + rainLevel * 0.3));
    const fall = 9 + rainLevel * 3, len = 0.5 + rainLevel * 0.25, wx = rainWind * 2.2;
    let shown = 0;
    for (let i = 0; i < RAIN_N; i++) {
      const o = i * 6;
      if (i >= n) { rainPos.fill(0, o, o + 6); rainPos[o + 1] = rainPos[o + 4] = -999; continue; }
      const sx = rainSeed[i * 3], sy = rainSeed[i * 3 + 1], sz = rainSeed[i * 3 + 2];
      const x = cx + (((sx * 2 * RAIN_R - (cx % (2 * RAIN_R))) % (2 * RAIN_R)) + 2 * RAIN_R) % (2 * RAIN_R) - RAIN_R;
      const z = cz + (((sz * 2 * RAIN_R - (cz % (2 * RAIN_R))) % (2 * RAIN_R)) + 2 * RAIN_R) % (2 * RAIN_R) - RAIN_R;
      const y = cy - RAIN_H / 2 + ((((sy * RAIN_H - rainT * fall) % RAIN_H) + RAIN_H) % RAIN_H);
      let hide = y < -0.2;
      for (const r of rainCover) if (!hide && x > r[0] * PX && x < r[2] * PX && z > r[1] * PX && z < r[3] * PX && y < r[4] * PX) hide = true;
      if (hide) { rainPos[o + 1] = rainPos[o + 4] = -999; continue; }
      rainPos[o] = x; rainPos[o + 1] = y; rainPos[o + 2] = z;
      rainPos[o + 3] = x - wx * len * 0.12; rainPos[o + 4] = y + len; rainPos[o + 5] = z;
      shown++;
    }
    rainShown = shown;
    rainGeo.attributes.position.needsUpdate = true;
  }
  function animateHDoors(dt) {
    for (const d of hdoorsMounted.values()) {
      const target = d.target ?? 0;
      if (Math.abs(target - d.angle) < 1e-3) continue;
      d.angle += (target - d.angle) * Math.min(1, dt * 5);
      d.pivot.rotation.y = d.angle;
    }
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
  // 床の開いた本の表紙と活字
  const bookCoverMat = new THREE.MeshStandardMaterial({ color: 0x5a2a1e, roughness: 0.75 });
  const bookInkMat = new THREE.MeshStandardMaterial({ color: 0x4a443c, roughness: 0.9 });

  // エレベーター：▲ボタンと階数表示（1F）。押すと光り、稼働音だけ（次のステップで階層移動につなぐ）
  const elevBtnMat = new THREE.MeshStandardMaterial({ color: 0x1a1712, emissive: 0xffc27a, emissiveIntensity: 0.25, roughness: 0.4 });
  // 階数表示は書き換えられるキャンバス（かごの中で 1F → 2F → … と上がっていく）
  const indicatorCanvas = document.createElement("canvas");
  indicatorCanvas.width = 128; indicatorCanvas.height = 64;
  const indicatorTex = new THREE.CanvasTexture(indicatorCanvas);
  indicatorTex.colorSpace = THREE.SRGBColorSpace;
  function setElevatorFloor(text, arrow = false) {
    const g = indicatorCanvas.getContext("2d"), w = 128, h = 64;
    g.fillStyle = "#0b0a08"; g.fillRect(0, 0, w, h);
    g.fillStyle = "#ffb347"; g.font = "bold 40px monospace"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(text, arrow ? w / 2 + 14 : w / 2, h / 2 + 2);
    if (arrow) { g.beginPath(); g.moveTo(14, 44); g.lineTo(30, 18); g.lineTo(46, 44); g.closePath(); g.fill(); }
    indicatorTex.needsUpdate = true;
  }
  setElevatorFloor("1F");
  const indicatorMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: indicatorTex, emissiveIntensity: 0.9 });
  const brushedMat = new THREE.MeshStandardMaterial({ color: 0x9a9c9e, roughness: 0.32, metalness: 0.9 });
  let elevPressedAt = -1e9;
  const blackMat = new THREE.MeshBasicMaterial({ color: 0x030303 });
  const atriumTopMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.45, 1.42, 1.34), fog: false });
  const outletMat = new THREE.MeshStandardMaterial({ color: 0xe6e0d0, roughness: 0.5 });
  let switchOn = false;            // 導入ムービーの照明スイッチ（押すと remountCell で描き直す）
  const UP = new THREE.Vector3(0, 1, 0);
  const NORMAL = { N: [0, 1], S: [0, -1], W: [1, 0], E: [-1, 0] };

  // ---- 遷移先エリアの什器のマテリアル ----
  const M = {
    white: propMat(0xeeeeea), steel: new THREE.MeshStandardMaterial({ color: 0xaeb2b6, roughness: 0.35, metalness: 0.8 }),
    darkSteel: new THREE.MeshStandardMaterial({ color: 0x3d4145, roughness: 0.5, metalness: 0.6 }),
    wood: propMat(0x5a3a22), woodLight: propMat(0x9a7650), cushion: propMat(0x6d8a8c), vinyl: propMat(0x40576b),
    sheet: propMat(0xf2f2ee), curtain: new THREE.MeshStandardMaterial({ color: 0xb9d4c6, roughness: 0.9, side: THREE.DoubleSide }),
    cork: propMat(0x9a7044), paper: propMat(0xf3ecd9), binder: propMat(0x4b5866), binder2: propMat(0x5d4b42),
    paint: new THREE.MeshStandardMaterial({ color: 0xe9e6da, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    concrete: propMat(0x8f8c86), cone: propMat(0xe06a1c), coneBand: propMat(0xeeeeee),
    houseWall: propMat(0xcfc6b4), roof: propMat(0x3b3a3d), door: propMat(0x5b4030), trim: propMat(0xe8e4da),
    glassDark: new THREE.MeshStandardMaterial({ color: 0x0c1016, roughness: 0.15, metalness: 0.5 }),
    lampShade: new THREE.MeshStandardMaterial({ color: 0x1d3b2a, emissive: 0xffd9a0, emissiveIntensity: 0.6, roughness: 0.5 }),
    sodium: new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffa24a, emissiveIntensity: 3.0 }),
    porch: new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffc98a, emissiveIntensity: 2.0 }),
    windowSky: new THREE.MeshStandardMaterial({ color: 0x9fd0f5, emissive: 0x9fd0f5, emissiveIntensity: 0.55, roughness: 0.1 }),
    hole: new THREE.MeshBasicMaterial({ color: 0x000000, fog: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }),
    rim: new THREE.MeshStandardMaterial({ color: 0x241c12, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    well: new THREE.MeshBasicMaterial({ color: 0x050403 }),
  };
  // テレビの青い光（カーテン越し。render でちらつかせる）
  const tvMat = new THREE.MeshStandardMaterial({ color: 0x0b1020, emissive: 0x5d8cff, emissiveIntensity: 1.2, roughness: 0.8 });
  const curtainLitMat = new THREE.MeshStandardMaterial({ color: 0x1a1d2a, emissive: 0x7aa2ff, emissiveIntensity: 0.9, roughness: 0.9 });
  // 文字の板
  const fullSignMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveIntensity: 1.6, emissiveMap: textTex(256, 128, (g, w, h) => {
    g.fillStyle = "#120505"; g.fillRect(0, 0, w, h);
    g.fillStyle = "#ff4a2a"; g.textAlign = "center"; g.textBaseline = "middle";
    g.font = "bold 58px sans-serif"; g.fillText("満車", w / 2, h * 0.38);
    g.font = "bold 34px sans-serif"; g.fillText("FULL", w / 2, h * 0.78);
  }) });
  const ledMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveIntensity: 1.8, emissiveMap: textTex(128, 64, (g, w, h) => {
    g.fillStyle = "#0a0202"; g.fillRect(0, 0, w, h);
    g.fillStyle = "#ff2a1a"; g.font = "bold 44px monospace"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText("000", w / 2, h / 2 + 2);
  }) });
  const logLabelMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, map: textTex(256, 64, (g, w, h) => {
    g.fillStyle = "#efe7d2"; g.fillRect(0, 0, w, h);
    g.fillStyle = "#3a2a1a"; g.font = "bold 30px serif"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText("観測記録", w / 2, h / 2 + 2);
  }) });
  // 階数プレート（到着したエリアで書き換える。例：B7F / 地下 7 階）
  const plateCanvas = document.createElement("canvas");
  plateCanvas.width = 256; plateCanvas.height = 192;
  const plateTex = new THREE.CanvasTexture(plateCanvas);
  plateTex.colorSpace = THREE.SRGBColorSpace;
  const plateMat = new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.4, metalness: 0.2 });
  function setPlateText(big, small = "") {
    const g = plateCanvas.getContext("2d"), w = 256, h = 192;
    g.fillStyle = "#e9e7e1"; g.fillRect(0, 0, w, h);
    g.strokeStyle = "#2a2a2a"; g.lineWidth = 6; g.strokeRect(8, 8, w - 16, h - 16);
    g.fillStyle = "#1d1d1d"; g.textAlign = "center"; g.textBaseline = "middle";
    g.font = "bold 92px sans-serif"; g.fillText(big, w / 2, h * 0.42);
    g.font = "bold 28px sans-serif"; g.fillText(small, w / 2, h * 0.8);
    plateTex.needsUpdate = true;
  }
  setPlateText("B?F");

  // ---- エレベーターの扉（左右に開く 2 枚。かごのセルが持つ）：状態はセルを出し入れしても保つ ----
  const elevOpen = new Map();     // かごのキー → true / false
  const elevMounted = new Map();  // かごのキー → { leaves: [{ mesh, u0, du, F }], solid, k }
  function setElevatorDoor(key, open) {
    elevOpen.set(key, !!open);
    const e = elevMounted.get(key);
    if (e && !open) e.solid.off = false;
  }
  // 単独で立つエレベーター（駐車場の屋上・平野の草原）の左右 2 枚の扉。[E] で開いてから暗転して別エリアへ
  // holder：局所座標の Group（+z が扉の正面）。leaves：[{ mesh, x0, dx }]。動くので結合しない
  const liftDoors = [];
  function addLiftDoors(group, x, y, z, ry, w, h, t, mat) {
    const holder = new THREE.Group();
    holder.position.set(x, y, z);
    holder.rotation.y = ry;
    const e = { holder, leaves: [], k: 0, open: false };
    for (const s of [-1, 1]) {
      const leaf = new THREE.Mesh(unitBox, mat);
      leaf.scale.set(w / 2 - 0.01, h, t);
      leaf.position.set(s * w / 4, h / 2, 0);
      leaf.castShadow = true; leaf.receiveShadow = true;
      holder.add(leaf);
      e.leaves.push({ mesh: leaf, x0: s * w / 4, dx: s * (w / 2 - 0.04) });
    }
    group.add(holder);
    liftDoors.push(e);
  }
  // (x, z) cm から 4m 以内のいちばん近い単独エレベーターの扉を開ける。開けたら true
  function openLiftNear(xCm, zCm) {
    let best = null, bd = 400 * PX;
    const p = new THREE.Vector3();
    for (const e of liftDoors) {
      if (!e.holder.parent?.parent) continue;
      e.holder.getWorldPosition(p);
      const d = Math.hypot(p.x - xCm * PX, p.z - zCm * PX);
      if (d < bd) { bd = d; best = e; }
    }
    if (best) best.open = true;
    return !!best;
  }
  function animateLiftDoors(dt) {
    for (let i = liftDoors.length - 1; i >= 0; i--) {
      const e = liftDoors[i];
      if (!e.holder.parent?.parent) { liftDoors.splice(i, 1); continue; }   // 外したセル・チャンクの分
      const target = e.open ? 1 : 0;
      if (Math.abs(target - e.k) < 1e-3) continue;
      e.k += Math.sign(target - e.k) * Math.min(Math.abs(target - e.k), dt * 1.1);
      const s = e.k * e.k * (3 - 2 * e.k);
      for (const L of e.leaves) L.mesh.position.x = L.x0 + L.dx * s;
    }
  }
  function animateElevators(dt) {
    for (const [key, e] of elevMounted) {
      const target = elevOpen.get(key) ? 1 : 0;
      if (Math.abs(target - e.k) < 1e-3) { e.solid.off = target === 1; continue; }
      e.k += Math.sign(target - e.k) * Math.min(Math.abs(target - e.k), dt * 0.9);
      for (const L of e.leaves) {
        const u = L.u0 + L.du * e.k;
        L.mesh.position.set(L.F.ex + L.F.ax * u + L.F.nx * L.d, L.mesh.position.y, L.F.ez + L.F.az * u + L.F.nz * L.d);
      }
      e.solid.off = e.k > 0.92;
    }
  }

  // ---- 電源（導入ムービー）：消灯中は Level 0 側の照明が消え、点灯すると近い順に蛍光灯が点く ----
  let powerOnAt = 0;              // 0：常に点灯 / Infinity：消灯 / それ以外：点灯した時刻（ms）
  const powerOrigin = new THREE.Vector3();
  function setPower(on, now = performance.now()) {
    powerOnAt = on ? now : Infinity;
    if (on) powerOrigin.copy(camera.position);
  }
  // 1 灯ごとの点灯度（0〜1）。点く直前に数回ちらつく
  function lightPower(L, now) {
    if (L.biome === "warehouse" || powerOnAt === 0) return 1;
    if (powerOnAt === Infinity) return 0;
    const t = (now - powerOnAt) / 1000 - L.pos.distanceTo(powerOrigin) * 0.035;
    if (t < 0) return 0;
    if (t < 0.28) return Math.random() < 0.45 ? 1 : 0.05;
    return 1;
  }
  function panelPower(now) {
    if (powerOnAt === 0) return 1;
    if (powerOnAt === Infinity) return 0;
    const t = (now - powerOnAt) / 1000;
    if (t < 0) return 0;
    if (t < 0.5) return Math.random() < 0.5 ? 1 : 0.04;
    return 1;
  }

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

  // ---- 2 階へ上がる階段室の階段（2 セル分。part 0 が上り口側、part 1 が踊り場側）。壁から壁までの幅で、段は床まで詰まった箱 ----
  function buildStair(group, c, m, cellUV) {
    const s = c.stair, FH = (c.up?.floorH || 360) * PX, n = 12;
    const cx = c.gx * CS + CS / 2, cz = c.gz * CS + CS / 2;
    const [ax, az] = { N: [0, -1], S: [0, 1], W: [-1, 0], E: [1, 0] }[s.dir];   // 上る向き
    const run = CS / n, rise = FH / 2 / n, L = CS - 2 * WALL_T;
    for (let k = 0; k < n; k++) {
      const along = -CS / 2 + run * (k + 0.5);
      const top = (s.part * n + k + 1) * rise;
      const b = addBox(group, m.floor, ax ? run + 0.002 : L, top, az ? run + 0.002 : L, cx + ax * along, top / 2, cz + az * along);
      b.userData.cellUV = cellUV;
      // 段鼻（濃い色の滑り止め）
      addBox(group, M.darkSteel, ax ? 0.04 : L, 0.012, az ? 0.04 : L, cx + ax * (along - run / 2 + 0.02), top + 0.006, cz + az * (along - run / 2 + 0.02));
    }
    // 両側の壁の手すり：段の上 0.85m を斜めに。壁から持ち出す金物 3 本
    const y0 = (s.part * FH) / 2, len = Math.hypot(CS, FH / 2), ang = Math.atan2(FH / 2, CS);
    for (const sd of [-1, 1]) {
      const off = L / 2 - 0.07;
      const ox = az ? sd * off : 0, oz = ax ? sd * off : 0;
      const rail = addBox(group, M.darkSteel, ax ? len : 0.05, 0.05, az ? len : 0.05, cx + ox, y0 + FH / 4 + 0.85, cz + oz);
      if (ax) rail.rotation.z = ax * ang;
      else rail.rotation.x = -az * ang;
      for (const t of [0.15, 0.5, 0.85]) {
        const along = -CS / 2 + CS * t, yb = y0 + (FH / 2) * t + 0.85;
        const bx = az ? sd * (L / 2 - 0.035) : 0, bz = ax ? sd * (L / 2 - 0.035) : 0;
        addBox(group, M.darkSteel, az ? 0.07 : 0.03, 0.03, ax ? 0.07 : 0.03, cx + ax * along + bx, yb - 0.04, cz + az * along + bz);
      }
    }
  }

  // 3D の本棚を付けない壁（壁掛け・壁際の置き物がある最初の壁）
  const LIB_WALL_PROPS = new Set(["painting", "board", "log_shelf", "odd_shelf", "reading_desk", "forbidden_desk", "own_log", "log_desk", "desk_monitor", "reception"]);
  // 吹き抜けの上の層：外周のマス（階段室を含む）ごとに、各層の床スラブ・外周の本棚の壁と 3D の棚・吹き抜け側の手すりと読書灯。
  // 最上部（top）は天井スラブ。A は areas.php の atrium（グリッド座標）
  function buildAtriumStack(group, A, S, rnd) {
    const inRect = (gx, gz) => gx >= A.x && gx < A.x + A.w && gz >= A.z && gz < A.z + A.d;
    const isVoid = (gx, gz) => A.voids.some(([vx, vz]) => vx === gx && vz === gz);
    const D4 = { N: [0, -1], S: [0, 1], W: [-1, 0], E: [1, 0] };
    const step = A.step * PX, wallH = step - 0.3;
    for (let k = 0; k <= A.levels; k++) {
      const F = k === A.levels ? A.top * PX : (A.base + k * A.step) * PX;
      const shade = Math.max(0.35, 0.9 - k * 0.1);
      for (let gz = A.z; gz < A.z + A.d; gz++) {
        for (let gx = A.x; gx < A.x + A.w; gx++) {
          if (isVoid(gx, gz)) continue;
          const cxx = gx * CS + CS / 2, czz = gz * CS + CS / 2;
          addBox(group, stackSlabMat, CS, 0.28, CS, cxx, F - 0.14, czz);    // 床スラブ（下から見るとその層の天井。2F の天井面とは 2cm 離す）
          if (k === A.levels) continue;
          for (const [dir, [dx, dz]] of Object.entries(D4)) {
            const nx = gx + dx, nz = gz + dz, cc = { gx, gz };
            if (!inRect(nx, nz)) {
              const f = wallFrame(cc, dir, WALL_T / 2), ns = dir === "N" || dir === "S";
              addBox(group, stackWallMat(k), ns ? CS : WALL_T, wallH, ns ? WALL_T : CS, f.x, F + wallH / 2, f.z);
              shelfUnit(S, false, wallFrame(cc, dir, WALL_T), F, CS - 0.9, 2.4, rnd, shade);
            } else if (isVoid(nx, nz)) {
              const E = edgeFrame(cc, dir);
              const at = (u, d) => [E.ex + E.ax * u + E.nx * d, E.ez + E.az * u + E.nz * d];
              edgeBox(group, stackRailMat, E, -CS / 2, CS / 2, F + 1.0, F + 1.06, 0.02, 0.1);
              for (let u = -CS / 2 + 0.09; u < CS / 2; u += 0.16) {          // 手すりの支柱（InstancedMesh）
                const [x, z] = at(u, 0.06);
                pushBox(S.sr, x, F + 0.5, z, 0.022, 1.0, 0.022);
              }
              // 読書灯：上のスラブから吊るした小さな灯り（照明は当てず、灯り自体が光って見える）
              const [lx, lz] = at(0, 0.7);
              addBox(group, stackRailMat, 0.02, 0.5, 0.02, lx, F + wallH - 0.25, lz);
              addBox(group, stackLampMat, 0.22, 0.12, 0.22, lx, F + wallH - 0.56, lz);
            }
          }
        }
      }
    }
  }
  // プールの吹き抜けホール：頭上 3F〜6F の回廊（壁際の張り出し・手すり・行き先の無い暗い出入口）と、最上部の天窓
  function buildSkylight(group, A, lights, addLight) {
    const x0 = A.x * CS + WALL_T, z0 = A.z * CS + WALL_T, W = A.w * CS - WALL_T * 2, D = A.d * CS - WALL_T * 2, top = A.top * PX;
    const LD = 0.9;
    for (let k = 0; k < A.levels; k++) {
      const F = (A.base + k * A.step) * PX;
      addBox(group, hallLedgeMat, W, 0.24, LD, x0 + W / 2, F - 0.12, z0 + LD / 2);
      addBox(group, hallLedgeMat, W, 0.24, LD, x0 + W / 2, F - 0.12, z0 + D - LD / 2);
      addBox(group, hallLedgeMat, LD, 0.24, D - LD * 2, x0 + LD / 2, F - 0.12, z0 + D / 2);
      addBox(group, hallLedgeMat, LD, 0.24, D - LD * 2, x0 + W - LD / 2, F - 0.12, z0 + D / 2);
      // 内側の縁の手すり（上の横木・中の横木・支柱）
      const xa = x0 + LD, xb = x0 + W - LD, za = z0 + LD, zb = z0 + D - LD;
      for (const y of [F + 1.0, F + 0.5]) {
        addBox(group, hallRailMat, xb - xa, 0.04, 0.04, (xa + xb) / 2, y, za);
        addBox(group, hallRailMat, xb - xa, 0.04, 0.04, (xa + xb) / 2, y, zb);
        addBox(group, hallRailMat, 0.04, 0.04, zb - za, xa, y, (za + zb) / 2);
        addBox(group, hallRailMat, 0.04, 0.04, zb - za, xb, y, (za + zb) / 2);
      }
      for (const [px, pz] of [[xa, za], [xb, za], [xa, zb], [xb, zb]]) addBox(group, hallRailMat, 0.06, 1.0, 0.06, px, F + 0.5, pz);
      // 行き先の無い暗い出入口（層ごとに位置をずらす）。mirror（病院の西の翼）は東西を反転
      const u = 0.25 + ((k * 0.37) % 0.5);
      addBox(group, darkOpeningMat, 1.0, 2.1, 0.02, x0 + W * (A.mirror ? 1 - u : u), F + 1.05, z0 + 0.012);
      addBox(group, darkOpeningMat, 0.02, 2.1, 1.0, A.mirror ? x0 + 0.012 : x0 + W - 0.012, F + 1.05, z0 + D * (1 - u));
    }
    // 天窓：最上部のガラス面（昼の光）と格子
    const glass = new THREE.Mesh(unitPlane, skyGlassMat);
    glass.rotation.x = Math.PI / 2;
    glass.scale.set(W, D, 1);
    glass.position.set(x0 + W / 2, top - 0.02, z0 + D / 2);
    glass.userData.keepUV = true;
    group.add(glass);
    for (let x = x0 + 0.85; x < x0 + W - 0.2; x += 0.85) addBox(group, hallRailMat, 0.07, 0.14, D, x, top - 0.09, z0 + D / 2);
    for (let z = z0 + 0.85; z < z0 + D - 0.2; z += 0.85) addBox(group, hallRailMat, W, 0.14, 0.07, x0 + W / 2, top - 0.1, z);
    // ホールの照明：天窓からの光（高い位置）と、深水プールの上の灯り
    addLight(x0 + W / 2, top - 3, z0 + D / 2, 0xe6f4ff, 2.4);
    addLight(x0 + W * (A.mirror ? 0.4 : 0.6), 6.2, z0 + D * 0.55, 0xe6f4ff, 1.6);
  }
  // 地下貯水池の部屋：3F〜6F の高さに巨大なコンクリートの梁（層ごとに向きを変える）と、最上部の格子から漏れる光
  function buildBeams(group, B) {
    const x0 = B.x * CS + WALL_T, z0 = B.z * CS + WALL_T, W = B.w * CS - WALL_T * 2, D = B.d * CS - WALL_T * 2, top = B.top * PX;
    for (let k = 0; k < B.levels; k++) {
      const F = (B.base + k * B.step) * PX;
      if (k % 2 === 0) {
        for (let j = 0; j < B.d; j++) {
          const z = B.z * CS + (j + 0.5) * CS;
          addBox(group, beamMat, W, 0.95, 0.7, x0 + W / 2, F, z);
          for (const ex of [x0 + 0.45, x0 + W - 0.45]) addBox(group, beamMat, 0.9, 1.6, 1.0, ex, F - 0.3, z);   // 持ち送り
        }
      } else {
        for (let i = 0; i < B.w; i++) {
          const x = B.x * CS + (i + 0.5) * CS;
          addBox(group, beamMat, 0.7, 0.95, D, x, F, z0 + D / 2);
          for (const ez of [z0 + 0.45, z0 + D - 0.45]) addBox(group, beamMat, 1.0, 1.6, 0.9, x, F - 0.3, ez);
        }
      }
    }
    for (let i = 0; i < Math.min(B.w, 2); i++) addBox(group, grateMat, 1.2, 0.04, 1.2, B.x * CS + (i + 0.5) * CS * (B.w / 2), top - 0.03, z0 + D / 2);
  }
  // ==== plain：明るい独立家屋の通り → ほぼ無限の平野。68m のチャンク（app.js が 5×5 だけ読む）を 1 つのグループにして展開する ====
  // 箱は局所 cm（サーバーの plain_map.php）。地形は 4.25m 格子の頂点の高さ、道路の白線・柵・家・給水塔・エレベーター・縦穴・扉
  const plainGrassTex = canvasTexture(512, 512, (g, w, h) => {
    const rnd = seeded(41);
    g.fillStyle = "#6fa646"; g.fillRect(0, 0, w, h);
    // 端をまたぐものは反対側にも描いて、継ぎ目のないタイルにする（3m ごとの格子模様を出さない）
    const wrap = (x, y, r, fn) => {
      for (const ox of [0, -w, w]) for (const oy of [0, -h, h]) {
        if ((ox && (x + ox < -r || x + ox > w + r)) || (oy && (y + oy < -r || y + oy > h + r))) continue;
        fn(x + ox, y + oy);
      }
    };
    for (let i = 0; i < 260; i++) {
      const x = rnd() * w, y = rnd() * h, r = 20 + rnd() * 70;
      const c = rnd() < 0.5 ? "rgba(52,96,30,0.22)" : "rgba(150,196,84,0.2)";
      wrap(x, y, r, (px, py) => {
        const gr = g.createRadialGradient(px, py, 0, px, py, r);
        gr.addColorStop(0, c); gr.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = gr; g.fillRect(px - r, py - r, r * 2, r * 2);
      });
    }
    for (let i = 0; i < 22000; i++) {
      const x = rnd() * w, y = rnd() * h, l = 3 + rnd() * 7;
      g.strokeStyle = rnd() < 0.55 ? `rgba(${40 + rnd() * 30 | 0},${90 + rnd() * 50 | 0},${22 + rnd() * 20 | 0},0.5)` : `rgba(${140 + rnd() * 50 | 0},${190 + rnd() * 40 | 0},${80 + rnd() * 40 | 0},0.38)`;
      g.lineWidth = 1 + rnd() * 0.8;
      const dx = (rnd() - 0.5) * 3;
      wrap(x, y, 12, (px, py) => { g.beginPath(); g.moveTo(px, py); g.lineTo(px + dx, py - l); g.stroke(); });
    }
  }, 1, 1, maxAniso);
  const sidingTex = canvasTexture(256, 256, (g, w, h) => {
    g.fillStyle = "#f1ece2"; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 16) { g.fillStyle = "rgba(90,80,60,0.16)"; g.fillRect(0, y, w, 2); g.fillStyle = "rgba(255,255,255,0.35)"; g.fillRect(0, y + 2, w, 1); }
    speckle(g, w, h, 0.04, 2500);
  }, 1, 1, maxAniso);
  const woodTex = canvasTexture(256, 256, (g, w, h) => {
    const rnd = seeded(17);
    g.fillStyle = "#a57a4f"; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 32) { g.fillStyle = `rgba(${60 + rnd() * 30 | 0},40,20,0.25)`; g.fillRect(0, y, w, 1); }
    for (let i = 0; i < 500; i++) { g.fillStyle = "rgba(70,45,25,0.12)"; g.fillRect(rnd() * w, rnd() * h, 20 + rnd() * 60, 1); }
  }, 1, 1, maxAniso);
  const pstd = (color, extra = {}, tile = 0) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness: 0.8, metalness: 0, ...extra });
    if (tile) m.userData.tile = tile;
    return m;
  };
  const concP = concreteTex(maxAniso), asphP = asphaltTex(maxAniso);
  const PM = {
    grass: new THREE.MeshStandardMaterial({ map: plainGrassTex, vertexColors: true, roughness: 0.96 }),
    road: new THREE.MeshStandardMaterial({ map: asphP, color: 0xaeafb2, roughness: 0.9 }),
    lawn: pstd(0xffffff, { map: plainGrassTex, roughness: 0.96 }, 3),
    asph: pstd(0xaeafb2, { map: asphP, roughness: 0.9 }, 4),
    paint: new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    fence: pstd(0xf6f6f2, { roughness: 0.55 }),
    curb: pstd(0xc9c6bf, { map: concP, roughness: 0.85 }, 2),
    conc: pstd(0xc4c1ba, { map: concP, roughness: 0.88 }, 2),
    plinth: pstd(0xb9b5ad, { map: concP, roughness: 0.9 }, 2),
    wallc: pstd(0xe2ded6, { map: concP, roughness: 0.85 }, 3),
    rock: pstd(0x4a4540, { map: concP, roughness: 1, side: THREE.DoubleSide }, 3),
    siding: pstd(0xffffff, { map: sidingTex, roughness: 0.7 }, 2),
    siding2: pstd(0xdfe6e8, { map: sidingTex, roughness: 0.7 }, 2),
    wallin: pstd(0xf2ede2, { roughness: 0.9 }),
    floorwood: pstd(0xffffff, { map: woodTex, roughness: 0.6 }, 1.6),
    wood: pstd(0xd9b48a, { map: woodTex, roughness: 0.65 }, 1.2),
    darkwood: pstd(0x5a3d26, { map: woodTex, roughness: 0.8 }, 1.2),
    trim: pstd(0xf7f5ef, { roughness: 0.5 }),
    roof: pstd(0x5d4a40, { roughness: 0.75 }),
    roof2: pstd(0x46525c, { roughness: 0.7 }),
    door: pstd(0x6e4a30, { roughness: 0.6 }),
    glass: new THREE.MeshStandardMaterial({ color: 0xbfd6e4, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.22, depthWrite: false }),
    glassd: pstd(0x26323c, { roughness: 0.12, metalness: 0.55 }),
    glassd2: pstd(0x2e3a44, { roughness: 0.1, metalness: 0.5 }),
    steel: pstd(0x7e868c, { roughness: 0.35, metalness: 0.7 }),
    steeld: pstd(0xb4b9bd, { roughness: 0.3, metalness: 0.75 }),
    steelframe: pstd(0x4b5054, { roughness: 0.4, metalness: 0.6 }),
    frame: pstd(0x9aa0a5, { roughness: 0.35, metalness: 0.6 }),
    knob: pstd(0xc7a55a, { roughness: 0.3, metalness: 0.9 }),
    metal: pstd(0x9aa1a7, { roughness: 0.45, metalness: 0.6 }),
    tank: pstd(0xe6e3dc, { roughness: 0.4, metalness: 0.35 }),
    tank2: pstd(0xb8bcc0, { roughness: 0.4, metalness: 0.5 }),
    elev: pstd(0xd5d8da, { roughness: 0.3, metalness: 0.55 }),
    gateframe: pstd(0x5e6266, { roughness: 0.4, metalness: 0.6 }),
    pole: pstd(0x8f8a80, { map: concP, roughness: 0.85 }, 2),
    dark: pstd(0x1c1d1f, { roughness: 0.9 }),
    black: new THREE.MeshBasicMaterial({ color: 0x000000, fog: false }),
    shaft: pstd(0x2c2925, { map: concP, roughness: 1, side: THREE.DoubleSide }, 3),
    indicator: indicatorMat,
    btn: elevBtnMat,
  };
  const PLAIN_UV = { cx: 0, cz: 0, rot: 0, off: 0 };
  const plainMat = (m) => {
    if (PM[m]) return PM[m];
    const lm = matsFor("lobby");
    return { lobbywall: lm.wall, carpet: lm.floor, lobbyceil: lm.ceil, panel: lm.light }[m] || PM.wallin;
  };

  // 太陽（影つき、プレイヤーのまわり 90m 四方）と、時刻・天気で塗る空
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const sun = new THREE.DirectionalLight(0xffffff, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -45, right: 45, top: 45, bottom: -45, near: 1, far: 320 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  sun.visible = false;
  scene.add(sun, sun.target);
  // 空の色（方向 d → 色）。空の球（plainSkyMat）と、平野の壁・扉の「青空」（plainSkyWallMat）で共用する
  const PLAIN_SKY_FN = `uniform vec3 sunDir; uniform vec3 zenith; uniform vec3 horizon; uniform vec3 ground; uniform vec3 sunCol; uniform vec3 cloudCol;
      uniform float cloudK; uniform float uTime;
      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y); }
      float fbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * vn(p); p = p * 2.03 + 1.7; a *= 0.5; } return s; }
      vec3 skyCol(vec3 d){
        float up = max(d.y, 0.0);
        vec3 c = mix(horizon, zenith, pow(up, 0.45));
        if (d.y < 0.0) c = mix(horizon, ground, smoothstep(0.0, 0.3, -d.y));
        float sd = max(dot(d, sunDir), 0.0);
        c += sunCol * (smoothstep(0.9994, 0.9998, sd) * 6.0 + pow(sd, 90.0) * 0.5 + pow(sd, 7.0) * 0.12);
        if (d.y > 0.0) {
          vec2 uv = d.xz / (d.y + 0.12) * 1.4 + vec2(uTime * 0.006, uTime * 0.0025);
          float n = fbm(uv);
          float cov = smoothstep(0.6 - cloudK * 0.4, 0.92 - cloudK * 0.28, n) * smoothstep(0.0, 0.16, d.y);
          vec3 cc = cloudCol * (0.78 + 0.3 * fbm(uv * 2.4 + 7.0)) + sunCol * pow(sd, 6.0) * 0.3;
          c = mix(c, cc, cov * 0.94);
        }
        return c;
      }`;
  const plainSkyMat = new THREE.ShaderMaterial({
    uniforms: {
      sunDir: { value: new THREE.Vector3(0, 1, 0) }, zenith: { value: new THREE.Color() }, horizon: { value: new THREE.Color() },
      ground: { value: new THREE.Color() }, sunCol: { value: new THREE.Color() }, cloudCol: { value: new THREE.Color(1, 1, 1) },
      cloudK: { value: 0.2 }, uTime: { value: 0 },
    },
    vertexShader: "varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: PLAIN_SKY_FN + "varying vec3 vP; void main(){ gl_FragColor = vec4(skyCol(normalize(vP)), 1.0); }",
    side: THREE.BackSide, depthWrite: false, fog: false,
  });
  // 平野の壁・扉の青空：視線の向きの空（太陽・雲・時刻・天気も同じ uniforms）をそのまま塗り、境界が空に溶けて見える。
  // 目の高さより下は上下を折り返して空のまま（地平の下の地面色にしない）。霧は掛けない
  const plainSkyWallMat = new THREE.ShaderMaterial({
    uniforms: plainSkyMat.uniforms,
    vertexShader: "varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
    fragmentShader: PLAIN_SKY_FN + "varying vec3 vW; void main(){ vec3 d = normalize(vW - cameraPosition); d.y = abs(d.y); gl_FragColor = vec4(skyCol(normalize(d)), 1.0); }",
    fog: false,
  });
  PM.skywall = plainSkyWallMat;
  // 時刻の鍵：[t, 太陽の高度°, 方位°（東 90・南 180）, 太陽の色, 強さ, 天頂, 地平, 環境光の空, 地面, 環境光の強さ]。真っ暗にはならない
  const DAY_KEYS = [
    [0.00, 9, 80, 0xffd6a8, 2.3, 0x4f86c9, 0xf3dcc2, 0xc4d8ef, 0x5b6a3a, 0.8],
    [0.22, 62, 170, 0xfff4e2, 3.3, 0x2f72d4, 0xc2dcf4, 0xd2e4ff, 0x5c7a3c, 1.0],
    [0.50, 12, 250, 0xffb36b, 2.7, 0x4878c0, 0xffcf96, 0xf2d6b4, 0x6a6638, 0.85],
    [0.70, 3, 283, 0xff9c7c, 1.6, 0x5a6db5, 0xf7b8a4, 0xdcc4d8, 0x4f5a3a, 0.78],
    [0.86, 4, 400, 0xffc4a6, 1.5, 0x6585c2, 0xf0cbbb, 0xd4d4e6, 0x55603c, 0.78],
    [1.00, 9, 440, 0xffd6a8, 2.3, 0x4f86c9, 0xf3dcc2, 0xc4d8ef, 0x5b6a3a, 0.8],
  ];
  const WEATHER_DAY = {
    clear: { sun: 1, cloud: 0.2, grey: 0, fog: [45, 175] }, cloudy: { sun: 0.45, cloud: 0.8, grey: 0.35, fog: [40, 165] },
    rain: { sun: 0.2, cloud: 1, grey: 0.62, fog: [25, 120] }, storm: { sun: 0.12, cloud: 1, grey: 0.78, fog: [18, 92] },
    fog: { sun: 0.38, cloud: 0.6, grey: 0.5, fog: [8, 55] },
  };
  const DAY_CYCLE = 1200;   // 朝 → 真昼 → 黄金の夕方 → 明るい薄暮 → 朝 を 20 分で一巡
  const PLAIN_FAR = 300;
  let weatherName = "clear", dayOffset = null, dayNow = 0;
  // 実際の時刻から一巡の位置へ（5 時 = 朝、12 時 = 真昼、17 時 = 黄金の夕方、19 時半 = 明るい薄暮、夜は薄暮 → 夜明け）
  function realDayT() {
    const d = new Date(), h = d.getHours() + d.getMinutes() / 60;
    if (h >= 5 && h < 12) return ((h - 5) / 7) * 0.22;
    if (h >= 12 && h < 17) return 0.22 + ((h - 12) / 5) * 0.28;
    if (h >= 17 && h < 19.5) return 0.5 + ((h - 17) / 2.5) * 0.2;
    const hh = h >= 19.5 ? h - 19.5 : h + 4.5;
    return 0.7 + (hh / 9.5) * 0.3;
  }
  const dayT = (now) => {
    if (dayOffset === null) dayOffset = realDayT() - now / 1000 / DAY_CYCLE;
    return (((dayOffset + now / 1000 / DAY_CYCLE) % 1) + 1) % 1;
  };
  function setPlainTime(t) { dayOffset = t - performance.now() / 1000 / DAY_CYCLE; }
  const _cA = new THREE.Color(), _cB = new THREE.Color(), _grey = new THREE.Color(0xb7bdc3), _greyZ = new THREE.Color(0x8e98a3);
  const lerpHex = (out, a, b, k) => out.set(a).lerp(_cB.set(b), k);
  const _warmSky = new THREE.Color(0xf6ecc8), _warmGround = new THREE.Color(0xb59a62);
  let indoorK = 0, dtDay = 0, lastDayNow = 0;
  const dayState = { t: 0, elev: 0, sunI: 0, hemiI: 0, weather: "clear", far: 0 };
  function updateDaylight(now) {
    const on = currentBiome === "plain";
    if (!on) {
      if (sun.visible) {
        sun.visible = false;
        sky.material = skyMat;
        camera.far = CAMERA_FAR;
        camera.updateProjectionMatrix();
      }
      return;
    }
    if (!sun.visible || sky.material !== plainSkyMat) {
      sun.visible = true;
      sky.material = plainSkyMat;
      sky.visible = true;
      camera.far = PLAIN_FAR;
      camera.updateProjectionMatrix();
    }
    dtDay = lastDayNow ? Math.min(0.25, (now - lastDayNow) / 1000) : 0;
    lastDayNow = now;
    const t = dayT(now);
    let i = 0;
    while (i < DAY_KEYS.length - 2 && t > DAY_KEYS[i + 1][0]) i++;
    const A = DAY_KEYS[i], B = DAY_KEYS[i + 1];
    let k = (t - A[0]) / (B[0] - A[0]);
    k = k * k * (3 - 2 * k);
    const lerp = (a, b) => a + (b - a) * k;
    const w = WEATHER_DAY[weatherName] || WEATHER_DAY.clear;
    const el = (lerp(A[1], B[1]) * Math.PI) / 180, az = (lerp(A[2], B[2]) * Math.PI) / 180;
    const dir = _v3.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));
    sun.position.copy(camera.position).addScaledVector(dir, 150);
    sun.target.position.copy(camera.position);
    sun.target.updateMatrixWorld();
    lerpHex(sun.color, A[3], B[3], k);
    sun.intensity = lerp(A[4], B[4]) * w.sun;
    const u = plainSkyMat.uniforms;
    u.sunDir.value.copy(dir);
    lerpHex(u.zenith.value, A[5], B[5], k).lerp(_greyZ, w.grey);
    lerpHex(u.horizon.value, A[6], B[6], k).lerp(_grey, w.grey);
    u.ground.value.copy(u.horizon.value).multiplyScalar(0.55);
    u.sunCol.value.copy(sun.color).multiplyScalar(1 - w.grey * 0.85);
    u.cloudCol.value.set(0xffffff).lerp(_grey, w.grey * 0.7);
    u.cloudK.value = w.cloud;
    u.uTime.value = now / 1000;
    lerpHex(hemi.color, A[7], B[7], k).lerp(_grey, w.grey * 0.6);
    lerpHex(hemi.groundColor, A[8], B[8], k);
    hemi.intensity = lerp(A[9], B[9]) * (1 + w.grey * 0.25);
    // 家の中（屋根の下）では空の青・芝の緑の環境光を、蛍光灯の暖かい白へ寄せる（Level 0 の黄色い壁紙が濁らない）
    const p = camera.position;
    let inside = false;
    for (const r of rainCover) if (p.x > r[0] * PX && p.x < r[2] * PX && p.z > r[1] * PX && p.z < r[3] * PX && p.y < r[4] * PX) { inside = true; break; }
    indoorK += ((inside ? 1 : 0) - indoorK) * Math.min(1, dtDay * 4);
    if (indoorK > 0.001) {
      hemi.color.lerp(_warmSky, indoorK);
      hemi.groundColor.lerp(_warmGround, indoorK);
      hemi.intensity *= 1 - indoorK * 0.25;
    }
    scene.environmentIntensity = 0.3;
    scene.fog.color.copy(u.horizon.value);
    scene.background.copy(scene.fog.color);
    scene.fog.near = w.fog[0];
    scene.fog.far = w.fog[1];
    Object.assign(dayState, { t: +t.toFixed(4), elev: +(el * 180 / Math.PI).toFixed(1), sunI: +sun.intensity.toFixed(2), hemiI: +hemi.intensity.toFixed(2), weather: weatherName, far: camera.far, fog: [scene.fog.near, scene.fog.far], indoor: +indoorK.toFixed(2) });
  }
  const _v3 = new THREE.Vector3();

  // 局所 cm の箱・x 軸まわりに回した箱・妻の三角・円柱・家具・照明を sub（局所 m）へ
  function plainParts(sub, it, anchors, lights, group) {
    for (const [m, x0, y0, z0, x1, y1, z1] of it.b || []) {
      if (!m) continue;
      const mesh = addBox(sub, plainMat(m), (x1 - x0) * PX, (y1 - y0) * PX, (z1 - z0) * PX, ((x0 + x1) / 2) * PX, ((y0 + y1) / 2) * PX, ((z0 + z1) / 2) * PX);
      if (m === "carpet" || m === "lobbyceil") mesh.userData.cellUV = PLAIN_UV;
    }
    for (const [m, cx, cy, cz, hx, hy, hz, ax] of it.ob || []) {
      if (!m) continue;
      const mesh = new THREE.Mesh(unitBox, plainMat(m));
      mesh.scale.set(hx * 2 * PX, hy * 2 * PX, hz * 2 * PX);
      mesh.position.set(cx * PX, cy * PX, cz * PX);
      mesh.rotation.x = ax;
      sub.add(mesh);
    }
    for (const [m, x, z0, z1, y0, y1, th] of it.tri || []) {
      const zm = (z0 + z1) / 2;
      const sh = new THREE.Shape([new THREE.Vector2(-z0 * PX, y0 * PX), new THREE.Vector2(-z1 * PX, y0 * PX), new THREE.Vector2(-zm * PX, y1 * PX)]);
      const g0 = new THREE.ExtrudeGeometry(sh, { depth: th * PX, bevelEnabled: false });
      g0.rotateY(Math.PI / 2);
      g0.translate((x - th / 2) * PX, 0, 0);
      const g = mergeVertices(g0);
      g0.dispose();
      sub.add(new THREE.Mesh(g, plainMat(m)));
    }
    for (const [m, x, y, z, r, h] of it.cyl || []) {
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r * PX, r * PX, h * PX, 24), plainMat(m));
      mesh.position.set(x * PX, (y + h / 2) * PX, z * PX);
      sub.add(mesh);
    }
    sub.position.set(it.o[0] * PX, it.o[1] * PX, it.o[2] * PX);
    sub.rotation.y = it.ry || 0;
    sub.updateMatrix();
    const co = Math.cos(it.ry || 0), si = Math.sin(it.ry || 0);
    const W = (x, y, z) => new THREE.Vector3((it.o[0] + x * co + z * si) * PX, (it.o[1] + y) * PX, (it.o[2] - x * si + z * co) * PX);
    for (const [kind, x, y, z, r] of it.f || []) {
      if (!instancers[kind]) continue;
      const anchor = new THREE.Group();
      anchor.position.copy(W(x, y, z));
      anchor.rotation.y = (it.ry || 0) + r;
      group.add(anchor);
      anchors.push({ kind, anchor });
    }
    for (const [x, y, z, color, k] of it.l || []) {
      lights.push({ pos: W(x, y, z), color, bad: false, k, biome: "plain", dist: 9, lv: -1 });
    }
    // 草原のエレベーターの扉（[x, y, z, 幅, 高さ, 厚み] cm、正面は局所 +z）
    for (const [x, y, z, w, h, t] of it.ld || []) {
      const P0 = W(x, y, z);
      addLiftDoors(group, P0.x, P0.y, P0.z, it.ry || 0, w * PX, h * PX, t * PX, plainMat("steeld"));
    }
  }
  // 平らな地面（y = 0。起伏・谷は無い）：4.25m 区画ごとに草／道路のマテリアル、縦穴の区画は抜く
  function plainGroundMesh(d) {
    const N = d.n, Q = d.q * PX, x0 = d.x0 * PX, z0 = d.z0 * PX;
    const V = (N + 1) * (N + 1);
    const pos = new Float32Array(V * 3), nor = new Float32Array(V * 3), uv = new Float32Array(V * 2), col = new Float32Array(V * 3);
    for (let iz = 0; iz <= N; iz++) {
      for (let ix = 0; ix <= N; ix++) {
        const i = iz * (N + 1) + ix, x = x0 + ix * Q, z = z0 + iz * Q;
        pos.set([x, 0, z], i * 3);
        nor.set([0, 1, 0], i * 3);
        uv.set([x / 3, z / 3], i * 2);
        // 大きなまだら（明るい黄緑 ↔ 深い緑）。世界座標の関数なので隣のチャンクと続く
        const n1 = 0.5 + 0.25 * Math.sin(x * 0.043 + Math.sin(z * 0.031) * 2.1) + 0.25 * Math.sin(z * 0.051 + x * 0.017);
        const n2 = 0.5 + 0.5 * Math.sin(x * 0.11 + z * 0.07 + Math.sin(x * 0.05) * 1.3);
        col.set([0.86 + 0.22 * n1 + 0.05 * n2, 0.93 + 0.12 * n1, 0.8 + 0.08 * n2], i * 3);
      }
    }
    const gi = [], ri = [];
    for (let iz = 0; iz < N; iz++) {
      for (let ix = 0; ix < N; ix++) {
        const t = d.qt[iz * N + ix];
        if (t === "h") continue;
        const a = iz * (N + 1) + ix, b = a + N + 1, c = b + 1, e = a + 1;
        (t === "r" ? ri : gi).push(a, b, c, a, c, e);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    geo.setIndex([...gi, ...ri]);
    geo.addGroup(0, gi.length, 0);
    geo.addGroup(gi.length, ri.length, 1);
    const mesh = new THREE.Mesh(geo, [PM.grass, PM.road]);
    mesh.receiveShadow = true;
    return mesh;
  }
  // 道路の白線（中央の破線と両端の実線）。地面は平らなので高さは一定（1.2cm 浮かせる）
  function plainRoadLines(d) {
    const N = d.n, Q = d.q;
    const pts = [];
    const quad = (xa, za, ya, xb, zb, yb, w, vert) => {
      const ox = vert ? w : 0, oz = vert ? 0 : w;
      pts.push(xa - ox, ya, za - oz, xa + ox, ya, za + oz, xb + ox, yb, zb + oz, xa - ox, ya, za - oz, xb + ox, yb, zb + oz, xb - ox, yb, zb - oz);
    };
    for (const [ax, c, a0, a1] of d.roads) {
      const vert = ax === "v";
      const hAt = () => 0.012;
      const cross = d.roads.filter((r) => r[0] !== ax);
      for (let k = 0; k < N; k++) {
        const a = (vert ? d.z0 : d.x0) + k * Q, b = a + Q;
        if (cross.some((r) => r[1] + 425 > a - 1 && r[1] - 425 < b + 1)) continue;   // 十字路・T 字の中は描かない
        const ya = hAt(k), yb = hAt(k + 1);
        const at = (off, s) => (vert ? [(c + off) * PX, s * PX] : [s * PX, (c + off) * PX]);
        for (const off of [-370, 370]) {
          const p = (vert ? d.x0 : d.z0) <= c + off && c + off < (vert ? d.x0 : d.z0) + N * Q;
          if (!p) continue;
          const [xa, za] = at(off, a), [xb, zb] = at(off, b);
          quad(xa, za, ya, xb, zb, yb, 0.06, vert);
        }
        if (Math.round(a / Q) % 2 === 0 && (vert ? d.x0 : d.z0) <= c && c < (vert ? d.x0 : d.z0) + N * Q) {
          const [xa, za] = at(0, a + 60), [xb, zb] = at(0, b - 60);
          quad(xa, za, ya, xb, zb, yb, 0.06, vert);
        }
      }
    }
    if (!pts.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pts), 3));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, PM.paint);
    mesh.receiveShadow = true;
    return mesh;
  }
  // 縦穴の内壁（地面の縁の高さから 20m 下まで）と暗い底
  function plainShafts(d) {
    const pts = [];
    for (const [x0, z0, x1, z1, h00, h10, h01, h11] of d.shafts) {
      const lo = Math.min(h00, h10, h01, h11) - 2000;
      const wall = (xa, za, ha, xb, zb, hb) => pts.push(xa, ha, za, xb, hb, zb, xb, lo, zb, xa, ha, za, xb, lo, zb, xa, lo, za);
      wall(x0, z0, h00, x1, z0, h10);
      wall(x1, z0, h10, x1, z1, h11);
      wall(x1, z1, h11, x0, z1, h01);
      wall(x0, z1, h01, x0, z0, h00);
      pts.push(x0, lo, z0, x1, lo, z0, x1, lo, z1, x0, lo, z0, x1, lo, z1, x0, lo, z1);
    }
    if (!pts.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pts.map((v) => v * PX)), 3));
    geo.computeVertexNormals();
    const uvs = new Float32Array((pts.length / 3) * 2);
    for (let i = 0; i < pts.length / 3; i++) { uvs[i * 2] = (pts[i * 3] + pts[i * 3 + 2]) * PX / 3; uvs[i * 2 + 1] = pts[i * 3 + 1] * PX / 3; }
    geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    return new THREE.Mesh(geo, PM.shaft);
  }
  // 東の壁の扉（2 枚、外へ開く）
  let plainGate = null;
  function buildPlainGate(group, g, open) {
    const x = (g.x + 30) * PX, z0 = g.z0 * PX, z1 = g.z1 * PX, h = g.h * PX, w = (z1 - z0) / 2;
    const mk = (z, sd) => {
      const pivot = new THREE.Group();
      pivot.position.set(x, 0, z);
      const leaf = new THREE.Mesh(unitBox, PM.skywall);   // 扉も壁と同じ青空（取っ手だけが浮かぶ）
      leaf.scale.set(0.06, h, w - 0.01);
      leaf.position.set(0, h / 2, (sd * w) / 2);
      const bar = new THREE.Mesh(unitBox, PM.knob);
      bar.scale.set(0.1, 0.04, 0.3);
      bar.position.set(-0.05, 1.05, sd * (w - 0.25));
      pivot.add(leaf, bar);
      group.add(pivot);
      return pivot;
    };
    const a = mk(z0, 1), b = mk(z1, -1);
    plainGate = { a, b, k: open ? 1 : 0, target: open ? 1 : 0 };
    a.rotation.y = 1.4 * plainGate.k;
    b.rotation.y = -1.4 * plainGate.k;
  }
  function openPlainGate() { if (plainGate) plainGate.target = 1; }
  // 図書館の異質な本棚（odd_shelf）：セルのキー → { pivot, k（0 閉 〜 1 開）, target }
  const secretShelves = new Map();
  function openSecretShelf(key) {
    const s = secretShelves.get(key);
    if (s) s.target = 1;
    return !!s;
  }
  function animateSecretShelves(dt) {
    for (const s of secretShelves.values()) {
      if (s.k >= s.target) continue;
      s.k = Math.min(1, s.k + dt * 0.9);
      s.pivot.rotation.y = -1.25 * s.k * s.k * (3 - 2 * s.k);   // 手前（部屋の側）へ開く
    }
  }
  function animatePlainGate(dt) {
    const g = plainGate;
    if (!g || g.k === g.target) return;
    g.k = Math.min(1, g.k + dt * 0.8);
    const e = g.k * g.k * (3 - 2 * g.k);
    g.a.rotation.y = 1.4 * e;
    g.b.rotation.y = -1.4 * e;
  }
  function mountPlainChunk(d, gateOpen = false) {
    const key = `pc:${d.cx},${d.cz}`;
    if (mounted.has(key)) return;
    const group = new THREE.Group();
    const lights = [], anchors = [];
    for (const it of d.items || []) {
      const sub = new THREE.Group();
      plainParts(sub, it, anchors, lights, group);
      bakeInto(group, sub);
    }
    // 柵：白い支柱と 3 本の横木（支柱の間を地面に沿って張る）
    for (const piece of d.fences || []) {
      for (const [x, z, h] of piece) addBox(group, PM.fence, 0.09, 1.3, 0.09, x * PX, (h + 52) * PX, z * PX);
      for (let k = 0; k + 1 < piece.length; k++) {
        const [xa, za, ha] = piece[k], [xb, zb, hb] = piece[k + 1];
        const dx = xb - xa, dz = zb - za, len = Math.hypot(dx, dz);
        if (len < 1) continue;
        const ry = Math.atan2(-dz, dx), pitch = Math.atan2(hb - ha, len);
        for (const r of [38, 74, 110]) {
          const mesh = new THREE.Mesh(unitBox, PM.fence);
          mesh.scale.set(Math.hypot(len, hb - ha) * PX, 0.07, 0.025);
          mesh.position.set(((xa + xb) / 2) * PX, ((ha + hb) / 2 + r) * PX, ((za + zb) / 2) * PX);
          mesh.rotation.set(0, ry, pitch, "YZX");
          group.add(mesh);
        }
      }
    }
    const merged = mergeStatic(group);
    for (const ch of group.children) if (ch.isMesh) { ch.castShadow = !ch.material.transparent; ch.receiveShadow = true; }
    if (!d.flat) {
      const terr = plainGroundMesh(d);
      group.add(terr);
      merged.push(terr.geometry);
      const lines = plainRoadLines(d);
      if (lines) { group.add(lines); merged.push(lines.geometry); }
    }
    const sh = plainShafts(d);
    if (sh) { group.add(sh); merged.push(sh.geometry); }
    if (d.gate) buildPlainGate(group, d.gate, gateOpen);
    scene.add(group);
    for (const a of anchors) instancers[a.kind].add(a.anchor);
    mounted.set(key, { group, lights, solids: [], anchors, merged, interactAt: null, vis: 0, shelf: null, open: true, plain: d.stats || {} });
    lightsDirty = true;
  }
  function unmountPlainChunk(key) {
    if (key === "pc:0,0") plainGate = null;
    unmountCell(key);
  }
  function plainInfo() {
    const keys = [...mounted.keys()].filter((k) => k.startsWith("pc:"));
    const sum = {};
    for (const k of keys) for (const [s, v] of Object.entries(mounted.get(k).plain || {})) sum[s] = (sum[s] || 0) + v;
    return { chunks: keys.length, keys, sum, day: { ...dayState }, gate: plainGate ? plainGate.k : null, shadow: sun.visible && sun.castShadow };
  }

  function buildCell(c) {
    const pool = c.area === "pool" && c.floorY !== undefined;
    const m = pool && c.cf > 0 && c.cf < 1 ? cisternMats(c.cf) : matsFor(c.biome);
    // プール＋地下貯水池：床の高さ（m）。キャットウォークは中央の桟橋だけが +0.35m で、まわりは深水
    const fy = pool ? (c.catwalk ? -1.25 : POOL_FY(c)) : 0;
    const wh = (c.wallH || 320) * PX;
    const x0 = c.gx * CS, z0 = c.gz * CS, cx = x0 + CS / 2, cz = z0 + CS / 2;
    const group = new THREE.Group();
    const lights = [];
    const solids = [];
    const anchors = [];
    let interactAt = null;   // [E] の反応位置（プロップの正面）。null ならセル中心
    let vis = 0;             // 置いた 7 API の画像・本の数（検査用）
    const S = newShelfLists();   // 3D 本棚のインスタンス（行列・背表紙の色）
    const key = `${c.gx},${c.gz}`;
    // plain：見た目はチャンク（mountPlainChunk）が描く。セルはかご以外は空
    if (c.area === "plain" && c.zone !== "cab") return { group, lights, solids, anchors, merged: [], interactAt: null, vis: 0, shelf: null };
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
    // 実ライトの候補（カメラに近い順に MAX_LIGHTS 灯だけ点く）。biome は電源（導入ムービー）の判定用
    const addLight = (x, y, z, color, k = 1, bad = false, dist = 0) => lights.push({ pos: new THREE.Vector3(x, y, z), color, bad, k, biome: c.biome, dist });
    // ry は椅子の正面（座った人の向き、GLB の +Z）の向き
    const addChair = (grp, sol, x, z, ry, kind = "chair") => {
      addAnchor(kind, x, z, ry);
      addShadow(grp, 0.75, 0.75, x, z, ry);
      sol.push({ cx: x, cz: z, hx: CHAIR_HALF, hz: CHAIR_HALF });
    };

    // ---- 駐車場：サーバーが cm で渡す箱・回転した箱・車・道具・高架（hr）。mir は外周の偽の鏡の向こう（当たり判定・実ライトなし） ----
    const parkItems = () => {
      const st = { cars: 0, mirrorCars: 0, how: {}, glass: 0, signals: 0, full: 0 };
      pkCellStats.set(`${c.gx},${c.gz}`, st);
      const PM = { conc: m.wall, pillar: pkPillarMat, asph: m.floor, paint: pkPaintMat, yellow: pkYellowMat, rail: pkRailMat };
      const P = (a) => new THREE.Vector3(a[0] * PX, a[1] * PX, a[2] * PX);
      const Q = (a) => new THREE.Quaternion(a[0], a[1], a[2], a[3]);
      for (const it of c.hr || []) {
        if (it.t === "box") {
          const [a0, a1, a2, b0, b1, b2] = it.b.map((v) => v * PX);
          addBox(group, PM[it.m] || m.wall, b0 - a0, b1 - a1, b2 - a2, (a0 + b0) / 2, (a1 + b1) / 2, (a2 + b2) / 2);
          if (!it.mir && it.m === "pillar" && a1 < 0.05) addShadow(group, b0 - a0 + 0.35, b2 - a2 + 0.35, (a0 + b0) / 2, (a2 + b2) / 2, 0);
          continue;
        }
        if (it.t === "glass") {
          const [a0, a1, a2, b0, b1, b2] = it.b.map((v) => v * PX);
          addBox(group, pkGlassMat, b0 - a0, b1 - a1, b2 - a2, (a0 + b0) / 2, (a1 + b1) / 2, (a2 + b2) / 2);
          st.glass++;
          continue;
        }
        if (it.t === "obox") {
          const mesh = new THREE.Mesh(unitBox, PM[it.m] || m.wall);
          mesh.scale.set(it.h[0] * 2 * PX, it.h[1] * 2 * PX, it.h[2] * 2 * PX);
          mesh.position.copy(P(it.o));
          mesh.quaternion.copy(Q(it.q));
          group.add(mesh);
          continue;
        }
        if (it.t === "hw") { buildHighway(group, it, lights, addLight); continue; }
        const p = P(it.p);
        if (it.t === "car") {
          const a = addAnchor(it.k, p.x, p.z, 0, { y: p.y, quat: Q(it.q) });
          a.userData.tint = it.tint;
          if (it.mir) st.mirrorCars++;
          else {
            st.cars++;
            st.how[it.how] = (st.how[it.how] || 0) + 1;
            if (it.how === "park" && p.y < 0.05) addShadow(group, 2.2, 4.9, p.x, p.z, new THREE.Euler().setFromQuaternion(Q(it.q), "YXZ").y);
          }
          continue;
        }
        if (it.t === "light") {
          const [pw, pd] = (it.panel || [60, 60]).map((v) => v * PX);
          addBox(group, it.bad ? m.lightBad : m.light, pw, 0.04, pd, p.x, p.y + 0.02, p.z);
          if (!it.mir && it.real !== false) addLight(p.x, p.y - 0.1, p.z, it.col ?? 0xdfeaff, it.k ?? 1, !!it.bad);
          continue;
        }
        const sub = new THREE.Group();
        const k = it.k;
        if (k === "lamp" || k === "hwlamp") {
          // ナトリウム灯：柱・腕・灯具（オレンジの発光）。高架の灯は道路の外側の縁から道路の上へ腕を伸ばす
          const h = (it.h || 800) * PX;
          subBox(sub, M.darkSteel, 0.16, h, 0.16, 0, h / 2, 0);
          subBox(sub, M.darkSteel, 0.1, 0.1, 2.2, 0, h - 0.05, 1.1);
          subBox(sub, M.darkSteel, 0.42, 0.14, 0.7, 0, h - 0.12, 2.15);
          subBox(sub, M.sodium, 0.34, 0.04, 0.6, 0, h - 0.2, 2.15);
          sub.position.copy(p);
          sub.rotation.y = it.ry || 0;
          if (!it.mir) {
            const hp = new THREE.Vector3(0, h - 0.4, 2.15).applyEuler(sub.rotation).add(p);
            addLight(hp.x, hp.y, hp.z, 0xffa24a, k === "hwlamp" ? 1.3 : 1.6);
          }
        } else if (k === "signal") {
          // 車道の真ん中に立つ信号機（横型・両面）。灯は時間で青 → 黄 → 赤（render で切り替え）
          subBox(sub, M.darkSteel, 0.14, 3.7, 0.14, 0, 1.85, 0);
          subBox(sub, M.darkSteel, 0.08, 0.08, 1.0, 0, 3.6, 0);
          subBox(sub, pkSignalBody, 1.32, 0.46, 0.3, 0, 3.95, 0);
          ["g", "y", "r"].forEach((col, i) => {
            for (const sd of [1, -1]) {
              const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.04, 16), pkSignalMats[col]);
              lamp.rotation.x = Math.PI / 2;
              lamp.position.set(-0.42 + i * 0.42, 3.95, sd * 0.17);
              sub.add(lamp);
              subBox(sub, pkSignalBody, 0.36, 0.04, 0.16, -0.42 + i * 0.42, 4.14, sd * 0.24);
            }
          });
          st.signals++;
        } else if (k === "full") {
          subBox(sub, M.darkSteel, 0.12, 2.6, 0.12, 0, 1.3, 0);
          subBox(sub, M.darkSteel, 1.36, 0.72, 0.16, 0, 2.9, 0);
          for (const sd of [1, -1]) {
            const pl = new THREE.Mesh(unitPlane, fullSignMat);
            pl.scale.set(1.24, 0.62, 1);
            pl.position.set(0, 2.9, sd * 0.082);
            pl.rotation.y = sd > 0 ? 0 : Math.PI;
            pl.userData.keepUV = true;
            sub.add(pl);
          }
          if (!it.mir) addLight(p.x, p.y + 2.4, p.z + 0.6, 0xff4a2a, 0.5);
          st.full++;
        } else if (k === "fallen") {
          // 地面に倒れた標識（柱と逆三角の板）
          subBox(sub, M.darkSteel, 3.2, 0.08, 0.08, 0, 0.05, 0);
          const tri = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.52, 0.03, 3), pkSignRed);
          tri.rotation.set(0.12, 0.3, 0);
          tri.position.set(1.85, 0.06, 0.1);
          sub.add(tri);
          const disk = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.03, 18), pkSignBlue);
          disk.rotation.set(-0.08, 0, 0.5);
          disk.position.set(-1.2, 0.16, 0.45);
          sub.add(disk);
        } else if (k === "lift") {
          // 屋上のエレベーター：鋼鉄の箱・閉じた扉・▲ のボタン・階数表示
          subBox(sub, M.darkSteel, 3.2, 3.0, 0.2, 0, 1.5, 0.1);
          subBox(sub, M.darkSteel, 0.2, 3.0, 1.5, -1.5, 1.5, 0.75);
          subBox(sub, M.darkSteel, 0.2, 3.0, 1.5, 1.5, 1.5, 0.75);
          subBox(sub, M.darkSteel, 3.2, 0.2, 1.5, 0, 2.9, 0.75);
          // 扉の 2 枚は動くので焼き込まない（[E] で左右へ開く）。奥は暗いかご
          subBox(sub, M.darkSteel, 2.8, 2.7, 0.04, 0, 1.35, 0.25);
          { const co = Math.cos(it.ry || 0), si = Math.sin(it.ry || 0);
            addLiftDoors(group, p.x + 1.42 * si, p.y, p.z + 1.42 * co, it.ry || 0, 1.36, 2.3, 0.05, steelLeafMat); }
          subBox(sub, M.darkSteel, 1.9, 0.18, 0.06, 0, 2.38, 1.44);
          subBox(sub, M.darkSteel, 0.16, 0.3, 0.05, 1.05, 1.2, 1.47);
          subBox(sub, elevBtnMat, 0.06, 0.06, 0.03, 1.05, 1.22, 1.5);
          const ind = new THREE.Mesh(unitPlane, pkRoofIndMat);
          ind.scale.set(0.4, 0.16, 1);
          ind.position.set(0, 2.62, 1.5);
          ind.userData.keepUV = true;
          sub.add(ind);
          if (!it.mir) addLight(p.x, p.y + 2.7, p.z + 2.0, 0xd8e6ff, 0.6);
        } else if (k === "gantry") {
          // 都市高速風の案内標識（門型）。看板は進行方向の手前を向く
          const w = (it.w || 700) * PX;
          for (const sx of [-w / 2 - 0.3, w / 2 + 0.3]) subBox(sub, M.darkSteel, 0.3, 6.4, 0.3, sx, 3.2, 0);
          subBox(sub, M.darkSteel, w + 1.0, 0.3, 0.3, 0, 6.2, 0);
          const sign = new THREE.Mesh(unitPlane, pkHwSignMats[it.text] || pkHwSignMats.entry);
          sign.scale.set(Math.min(5.6, w * 0.8), 1.9, 1);
          sign.position.set(0, 5.4, -0.2);
          sign.rotation.y = Math.PI;
          sign.userData.keepUV = true;
          sub.add(sign);
          subBox(sub, M.darkSteel, Math.min(5.6, w * 0.8) + 0.1, 2.0, 0.06, 0, 5.4, -0.15);
        } else if (k === "portal") {
          // トンネルの坑口（中は暗い。滑走中にここから地下へ落ちる）
          const L = ((it.z1 || 2300) - it.p[2]) * PX;
          subBox(sub, pkTunnelMat, 1.0, 10, L, -3.4, 5, L / 2);
          subBox(sub, pkTunnelMat, 1.0, 10, L, 3.4, 5, L / 2);
          subBox(sub, pkTunnelMat, 7.8, 1.0, L, 0, 9.5, L / 2);
          subBox(sub, m.wall, 9.0, 2.2, 0.6, 0, 9.6, -0.1);
          subBox(sub, blackMat, 5.8, 9.0, 0.1, 0, 4.5, L - 0.2);
        }
        sub.position.copy(p);
        if (k !== "lamp" && k !== "hwlamp") sub.rotation.y = it.ry || 0;
        bakeInto(group, sub);
      }
    };
    // ---- ねじれの廊下：進み具合 t（z）での上方向 u = upA·cos(t·90°) + upB·sin(t·90°)、横方向 s（u を z 軸まわりに +90°）。
    // 床（-u 側）・天井（+u 側）・左右の壁（±s 側）・巾木・床の中央線は、断面の向きを 2n 段でなめらかにつないだねじれ面（内向きの面）。
    // 天井の照明は n 枚の断面ごとに回した箱。当たり判定はサーバーの hbox（n 枚の断面ごとの回転した箱、継ぎ目のずれは端で 7cm 以内）----
    const buildTwist = (it) => {
      const cx = it.c[0] * PX, cy = it.c[1] * PX, z0 = it.z[0] * PX, z1 = it.z[1] * PX, n = it.n, hf = it.half * PX, seg = (z1 - z0) / n;
      const rows = n * 2, cols = 6;
      const frameAt = (t) => {
        const a = t * Math.PI / 2, ca = Math.cos(a), sa = Math.sin(a);
        const ux = it.upA[0] * ca + it.upB[0] * sa, uy = it.upA[1] * ca + it.upB[1] * sa;
        return [ux, uy, -uy, ux];
      };
      // 面：中心からの距離 off（u 方向 du・s 方向 ds の単位）に置き、幅方向 w（u か s）に [wa, wb] だけ張る。inward：内向きの法線の符号
      const surface = (mat, du, ds, wu, ws, wa, wb, flip) => {
        const pos = [], uv = [], idx = [];
        for (let i = 0; i <= rows; i++) {
          const t = i / rows, [ux, uy, sx, sy] = frameAt(t), z = z0 + (z1 - z0) * t;
          for (let j = 0; j <= cols; j++) {
            const w = wa + ((wb - wa) * j) / cols;
            const ox = ux * du + sx * ds + (ux * wu + sx * ws) * w, oy = uy * du + sy * ds + (uy * wu + sy * ws) * w;
            pos.push(cx + ox, cy + oy, z);
            uv.push(w / 1.7, z / 1.7);
          }
        }
        for (let i = 0; i < rows; i++) {
          for (let j = 0; j < cols; j++) {
            const a = i * (cols + 1) + j, b = a + 1, c2 = a + cols + 1, d = c2 + 1;
            if (flip) idx.push(a, c2, b, b, c2, d);
            else idx.push(a, b, c2, b, d, c2);
          }
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
        g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
        g.setIndex(idx);
        g.computeVertexNormals();
        const mesh = new THREE.Mesh(g, mat);
        mesh.userData.keepUV = true;
        group.add(mesh);
      };
      // 床（法線 +u）・天井（-u）・+s の壁（-s）・-s の壁（+s）
      surface(m.floor, -hf, 0, 0, 1, -hf, hf, false);
      surface(m.ceil, hf, 0, 0, 1, -hf, hf, true);
      surface(m.wall, 0, hf, 1, 0, -hf, hf, false);
      surface(m.wall, 0, -hf, 1, 0, -hf, hf, true);
      surface(twistBaseMat, 0, hf - 0.008, 1, 0, -hf, -hf + 0.1, false);       // 巾木
      surface(twistBaseMat, 0, -hf + 0.008, 1, 0, -hf, -hf + 0.1, true);
      surface(twistLineMat, -hf + 0.004, 0, 0, 1, -0.04, 0.04, false);         // 床の中央線
      for (let k = 0; k < n; k++) {
        const a = ((k + 0.5) / n) * Math.PI / 2, ca = Math.cos(a), sa = Math.sin(a);
        const ux = it.upA[0] * ca + it.upB[0] * sa, uy = it.upA[1] * ca + it.upB[1] * sa, sx = -uy, sy = ux, ang = Math.atan2(uy, ux);
        const zc = z0 + (k + 0.5) * seg, L = seg + 0.012;
        // du / ds：u・s 方向の中心のずれ、hu / hs：u・s 方向の大きさ（m）
        const piece = (mat, du, ds, hu, hs, len = L, dz = 0) => {
          const b = new THREE.Mesh(unitBox, mat);
          b.scale.set(hu, hs, len);
          b.position.set(cx + ux * du + sx * ds, cy + uy * du + sy * ds, zc + dz);
          b.rotation.z = ang;
          group.add(b);
          return b;
        };
        if (k % 3 === 1) {
          piece(k === 10 ? m.lightBad : m.light, hf - 0.02, 0, 0.03, 0.42, 0.42);
          if (k % 6 === 1) addLight(cx + ux * (hf - 0.12), cy + uy * (hf - 0.12), zc, BIOMES.hospital.light, 0.5, k === 7);
        }
      }
    };
    // ---- 歪な病院：サーバーが cm で渡す箱（hr）・物（ベッド・額縁・受付・ベンチ・エレベーター）・扉の廊下の扉（hd） ----
    const hospItems = () => {
      const HM = { wall: m.wall, floor: m.floor, ceil: m.ceil, dark: darkOpeningMat, black: blackMat, dim: hospDimMat, pit: hospPitMat, rail: hallRailMat, tape: tapeMat };
      const P = (a) => new THREE.Vector3(a[0] * PX, a[1] * PX, a[2] * PX);
      const qOf = (it) => new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, it.roll || 0))
        .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, it.ry || 0, 0)));
      // 置いた物の床の上の占有（2D の当たり判定）：体の高さ（0〜1.8m）にかかる物だけ
      const solidOf = (p, q, w, d, h) => {
        const lo = new THREE.Vector3(Infinity, Infinity, Infinity), hi = new THREE.Vector3(-Infinity, -Infinity, -Infinity), v = new THREE.Vector3();
        for (const x of [-w / 2, w / 2]) for (const y of [0, h]) for (const z of [-d / 2, d / 2]) {
          v.set(x, y, z).applyQuaternion(q).add(p);
          lo.min(v); hi.max(v);
        }
        if (lo.y < 1.8 && hi.y > 0.05) solids.push({ cx: (lo.x + hi.x) / 2, cz: (lo.z + hi.z) / 2, hx: (hi.x - lo.x) / 2 + 0.02, hz: (hi.z - lo.z) / 2 + 0.02 });
      };
      for (const it of c.hr || []) {
        if (it.t === "box") {
          const [a0, a1, a2, b0, b1, b2] = it.b.map((v) => v * PX);
          addBox(group, HM[it.m] || m.wall, b0 - a0, b1 - a1, b2 - a2, (a0 + b0) / 2, (a1 + b1) / 2, (a2 + b2) / 2);
          continue;
        }
        if (it.t === "twist") { buildTwist(it); continue; }
        const p = P(it.p);
        if (it.t === "light") {
          // flip：逆さの通路の「天井」（下側の面）に上向きで付く照明
          const [pw, pd] = (it.panel || [60, 60]).map((v) => v * PX), fl = it.flip ? -1 : 1;
          addBox(group, it.bad ? m.lightBad : m.light, pw, 0.04, pd, p.x, p.y + 0.02 * fl, p.z);
          addLight(p.x, p.y - 0.06 * fl, p.z, BIOMES.hospital.light, it.k ?? 1, !!it.bad);
          continue;
        }
        const q = qOf(it);
        if (it.t === "obj") {
          addAnchor(it.k, p.x, p.z, 0, { y: p.y, quat: q });
          const [w, d, h] = FD[it.k] || [0.6, 0.6, 1];
          if (!it.roll) addShadow(group, w + 0.45, d + 0.45, p.x, p.z, it.ry || 0);
          solidOf(p, q, w, d, h);
          continue;
        }
        const sub = new THREE.Group();
        if (it.k === "frame") {
          // 7 API の額縁（傾き tilt は壁の面の中での回転）
          const slot = paintingMats[(it.slot || 0) % ART_SLOTS];
          subBox(sub, propMat(0x4a3018), 0.9, 1.1, 0.06, 0, 0, 0.03);
          const pl = new THREE.Mesh(unitPlane, slot);
          pl.scale.set(0.74, 0.94, 1);
          pl.position.set(0, 0, 0.065);
          pl.userData.keepUV = true;
          sub.add(pl);
          sub.position.copy(p);
          sub.quaternion.setFromEuler(new THREE.Euler(0, it.ry || 0, 0)).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, it.tilt || 0)));
          bakeInto(group, sub);
          vis++;
          continue;
        }
        if (it.k === "reception") {
          // 暗い受付カウンター・壁の赤い LED「000」・カウンターのモニター（7 API）
          subBox(sub, recepMat, 2.4, 1.05, 0.5, 0, 0.525, 1.0);
          subBox(sub, M.darkSteel, 2.5, 0.04, 0.62, 0, 1.07, 1.0);
          subBox(sub, M.darkSteel, 0.98, 0.44, 0.06, 0, 2.2, WALL_T + 0.03);
          const lp = new THREE.Mesh(unitPlane, ledMat);
          lp.scale.set(0.9, 0.36, 1);
          lp.position.set(0, 2.2, WALL_T + 0.065);
          lp.userData.keepUV = true;
          sub.add(lp);
          subBox(sub, M.darkSteel, 0.5, 0.36, 0.06, 0.6, 1.39, 0.95);
          subBox(sub, M.darkSteel, 0.06, 0.12, 0.06, 0.6, 1.15, 0.95);
          const sc = new THREE.Mesh(unitPlane, paintingMats[(it.slot || 0) % ART_SLOTS]);
          sc.scale.set(0.44, 0.3, 1);
          sc.position.set(0.6, 1.39, 0.982);
          sc.userData.keepUV = true;
          sub.add(sc);
          vis++;
        } else if (it.k === "elev") {
          // 翼のエレベーター：閉じたままの鋼鉄の扉と ▲ のボタン、階数の表示
          subBox(sub, M.darkSteel, 1.5, 2.5, 0.08, 0, 1.25, 0.04);
          subBox(sub, steelLeafMat, 0.58, 2.2, 0.04, -0.3, 1.1, 0.09);
          subBox(sub, steelLeafMat, 0.58, 2.2, 0.04, 0.3, 1.1, 0.09);
          subBox(sub, M.darkSteel, 0.16, 0.3, 0.04, 0.95, 1.2, 0.03);
          subBox(sub, elevBtnMat, 0.06, 0.06, 0.03, 0.95, 1.22, 0.06);
          const ind = new THREE.Mesh(unitPlane, indicatorMat);
          ind.scale.set(0.4, 0.16, 1);
          ind.position.set(0, 2.62, 0.05);
          ind.userData.keepUV = true;
          sub.add(ind);
          const s = Math.cos(it.ry || 0) >= 0 ? 1 : -1;
          interactAt = { x: p.x + 0.95 * s, z: p.z + 0.5 * s };
        } else if (it.k === "bench") {
          for (let i = 0; i < 4; i++) {
            subBox(sub, M.vinyl, 0.48, 0.06, 0.45, -0.78 + i * 0.52, 0.44, 0);
            subBox(sub, M.vinyl, 0.48, 0.42, 0.05, -0.78 + i * 0.52, 0.7, -0.22);
          }
          subBox(sub, M.darkSteel, 2.1, 0.05, 0.08, 0, 0.38, -0.05);
          for (const sx of [-0.9, 0.9]) subBox(sub, M.darkSteel, 0.05, 0.38, 0.4, sx, 0.19, 0);
          solidOf(p, q, 2.1, 0.5, 0.82);
          if (!it.roll) addShadow(group, 2.5, 0.8, p.x, p.z, it.ry || 0);
        } else if (it.k === "iv") {
          subBox(sub, M.steel, 0.025, 1.9, 0.025, 0, 0.95, 0);
          subBox(sub, M.steel, 0.5, 0.02, 0.02, 0, 0.02, 0);
          subBox(sub, M.steel, 0.02, 0.02, 0.5, 0, 0.02, 0);
          subBox(sub, M.sheet, 0.14, 0.22, 0.05, 0.1, 1.72, 0);
          solidOf(p, q, 0.3, 0.3, 1.9);
        }
        sub.position.copy(p);
        sub.quaternion.copy(it.k === "reception" || it.k === "elev" ? new THREE.Quaternion().setFromEuler(new THREE.Euler(0, it.ry || 0, 0)) : q);
        bakeInto(group, sub);
      }
      // 扉の廊下の扉：蝶番は北の端（縦の軸）。開くと面の裏（物入れ・落とし穴・トンネル）へ倒れる
      for (const d of c.hd || []) {
        const w = d.w * PX, h = d.h * PX, p = P(d.p);
        const pivot = new THREE.Group();
        pivot.position.set(p.x, p.y - h / 2, p.z - w / 2);
        const leaf = new THREE.Mesh(unitBox, hospDoorMat);
        leaf.scale.set(0.06, h, w);
        leaf.position.set(0, h / 2, w / 2);
        const win = new THREE.Mesh(unitBox, hospWinMat[d.kind] || hospWinMat.closet);
        win.scale.set(0.075, 0.36, 0.26);
        win.position.set(0, h * 0.72, w / 2);
        const knob = new THREE.Mesh(unitBox, knobMat);
        knob.scale.set(0.14, 0.04, 0.04);
        knob.position.set(0, h * 0.47, w - 0.12);
        pivot.add(leaf, win, knob);
        group.add(pivot);
        const openAngle = -1.45 * (d.n?.[0] || 1);
        const open = hdoorOpen.has(d.i);
        pivot.rotation.y = open ? openAngle : 0;
        hdoorsMounted.set(d.i, { pivot, angle: pivot.rotation.y, target: open ? openAngle : 0, openAngle, kind: d.kind });
      }
    };
    if (c.hv) {
      hospItems();
      const merged = mergeStatic(group);
      return { group, lights, solids, anchors, merged, interactAt, vis, shelf: null };
    }

    // セルごとの UV 回転（90° 単位）とオフセット：同じ模様の連続感を抑える
    const hc = (Math.imul(c.gx, 73856093) ^ Math.imul(c.gz, 19349663)) >>> 0;
    const cellUV = { cx, cz, rot: hc % 4, off: ((hc >>> 4) % 97) / 97 };
    // 背表紙の並びの擬似乱数（セル固定。xorshift32）
    let sst = (hc ^ (c.up ? 0 : 0x9e3779b9) ^ ((c.floorH || 0) * 2654435761)) >>> 0 || 1;
    const srnd = () => { sst ^= sst << 13; sst >>>= 0; sst ^= sst >>> 17; sst ^= sst << 5; sst >>>= 0; return sst / 4294967296; };

    // 床（階段の吹き抜けは、下り階段の穴を空けて 4 枚に分ける）
    const props = c.props || [];
    if (props.includes("stairwell")) {
      const piece = (xa, xb, za, zb) => {
        const b = addBox(group, m.floor, xb - xa, 0.02, zb - za, cx + (xa + xb) / 2, -0.01, cz + (za + zb) / 2);
        b.userData.cellUV = cellUV;
      };
      const h = CS / 2;
      piece(-h, STAIR.wx0, -h, h);
      piece(STAIR.wx1, h, -h, h);
      piece(STAIR.wx0, STAIR.wx1, -h, -STAIR.run / 2);
      piece(STAIR.wx0, STAIR.wx1, STAIR.run / 2, h);
    } else {
      const floor = new THREE.Mesh(bandPlane, m.floor);
      floor.rotation.x = -Math.PI / 2;
      floor.scale.set(CS, CS, 1);
      floor.position.set(cx, fy, cz);
      floor.userData.ao = aoEdges(c, 0.72);
      floor.userData.cellUV = cellUV;
      group.add(floor);
    }

    // 天井＋照明パネル（屋外は天井なし）。吹き抜けは天井の代わりに白い霧の面、照明は霧の上から落ちてくる光だけ
    // （Level 0 の吹き抜けは白い霧にせず、天井と照明のある高い空間）
    const atrium = c.fogTop || (c.zone === "atrium" && c.area !== "lobby");
    if (atrium) {
      addBox(group, atriumTopMat, CS, 0.02, CS, cx, wh, cz);
      if ((c.gx + c.gz) % 2 === 0) addLight(cx, 5.2, cz, BIOMES[c.biome]?.light ?? BIOMES.lobby.light, 0.85);
    } else if (!c.outdoor && !c.skyOpen) {
      const ceil = new THREE.Mesh(bandPlane, m.ceil);
      ceil.rotation.x = Math.PI / 2;
      ceil.scale.set(CS, CS, 1);
      ceil.position.set(cx, wh, cz);
      ceil.userData.ao = aoEdges(c, 0.8);
      ceil.userData.cellUV = cellUV;
      group.add(ceil);
      if (c.zone === "cab") addBox(group, m.wall, CS, 0.1, CS, cx, wh + 0.05, cz);   // 屋根（屋外から見ても箱に見える）
      const lp = c.lightOff ? null : c.zone === "cab" ? { dx: 0, dz: 0, rot: false, state: "on" } : c.lp ? { ...c.lp } : ceilingLight(c, hc);
      if (lp) {
        const lx = cx + lp.dx, lz = cz + lp.dz;
        const pm = lp.state === "off" ? m.lightOff : lp.state === "dim" ? m.lightDim : c.lightBad ? m.lightBad : m.light;
        if (c.lampY) {
          // 天井の高い貯水池・キャットウォーク：吊り下げ灯（コードの先の小さな笠）
          const ly = c.lampY * PX;
          addBox(group, M.darkSteel, 0.02, wh - ly, 0.02, lx, (wh + ly) / 2, lz);
          addBox(group, rustMat, 0.42, 0.14, 0.42, lx, ly + 0.07, lz);
          addBox(group, pm, 0.3, 0.03, 0.3, lx, ly - 0.01, lz);
          if (lp.state !== "off") addLight(lx, ly - 0.1, lz, 0xd8e2e0, (lp.state === "dim" ? 0.3 : 0.62) * (1 - 0.3 * (c.cf || 0)), !!c.lightBad);
        } else {
          addBox(group, pm, lp.rot ? 0.48 : 1.15, 0.04, lp.rot ? 1.15 : 0.48, lx, wh - 0.02, lz);
          if (lp.state !== "off") {
            // 地下倉庫は薄暗く（導入ムービーの暗い倉庫）。天井の高い部屋は光を強めに。移行水路は奥（cf → 1）ほど暗い
            addLight(lx, wh - 0.06, lz, BIOMES[c.biome]?.light ?? 0xfffbe0,
              (lp.state === "dim" ? 0.3 : 1) * (c.biome === "warehouse" ? 0.32 : wh > 5 ? 1.8 : wh > 3.6 ? 1.3 : 1) * (pool ? 1 - 0.55 * (c.cf || 0) : 1), !!c.lightBad);
          }
        }
      }
    }

    // プール＋地下貯水池の水面（y = 0 固定）：鏡面＋波動シミュレーションの波紋。排水縦穴には水面が無い
    if (pool && c.water && !c.drain) {
      const water = new THREE.Mesh(unitPlane, poolWaterMat(c.cf, fy <= -1 || !!c.catwalk));
      water.rotation.x = -Math.PI / 2;
      water.scale.set(CS, CS, 1);
      water.position.set(cx, 0, cz);
      water.userData.keepUV = true;
      water.renderOrder = 1;
      group.add(water);
    } else if (c.water && !pool) {
    // 水面（足首まで：2 層。上の澄んだ面 13cm、下の波紋 10cm）
      const wm = waterMats[c.biome === "reservoir" ? "reservoir" : "pool"];
      wm.forEach((mat, i) => {
        const water = new THREE.Mesh(unitPlane, mat);
        water.rotation.x = -Math.PI / 2;
        water.scale.set(CS, CS, 1);
        water.position.set(cx, WATER_Y[i], cz);
        water.userData.keepUV = true;
        water.renderOrder = 1;
        group.add(water);
      });
    }

    // 壁（セルの内側に厚み WALL_T で張る → 隣接セルの壁と重ならない）。床際・天井際に擬似 AO の帯
    const aoW = (x, y, z) => aoWall(x, y, z, wh);
    const aoWC = aoWallCorner(c, wh);
    // 階段室の 2 段目：踊り場（2 階の床）の側の辺は、壁を 2 階の床の高さで止める（その上は 2 階の踊り場へ抜ける）
    const FH = (c.up?.floorH || 360) * PX;
    const topOf = (dir) => (c.up?.cap?.[dir] ? Math.min(wh, FH) : wh);
    // 穴の開いた壁（病院のニッチ・トンネルの出口）：hole = [u0, u1, y0, y1]（m、u は辺の中心から）
    const holeAt = (dir) => c.holes?.[dir];
    const holeWall = (dir, top) => {
      const F = edgeFrame(c, dir), [u0, u1, y0, y1] = c.holes[dir];
      edgeBox(group, m.wall, F, -CS / 2, u0, 0, top, 0, WALL_T, aoW);
      edgeBox(group, m.wall, F, u1, CS / 2, 0, top, 0, WALL_T, aoW);
      if (y0 > 0.001) edgeBox(group, m.wall, F, u0, u1, 0, y0, 0, WALL_T, aoW);
      if (y1 < top - 0.001) edgeBox(group, m.wall, F, u0, u1, y1, top, 0, WALL_T, aoW);
    };
    if (c.walls.N && c.edges?.N !== "peek") { if (holeAt("N")) holeWall("N", topOf("N")); else addBand(group, m.wall, CS, topOf("N"), WALL_T, cx, z0 + WALL_T / 2, aoWC); }
    if (c.walls.S && c.edges?.S !== "peek") { if (holeAt("S")) holeWall("S", topOf("S")); else addBand(group, m.wall, CS, topOf("S"), WALL_T, cx, z0 + CS - WALL_T / 2, aoWC); }
    if (c.walls.W && c.edges?.W !== "peek") { if (holeAt("W")) holeWall("W", topOf("W")); else addBand(group, m.wall, WALL_T, topOf("W"), CS, x0 + WALL_T / 2, cz, aoWC); }
    if (c.walls.E && c.edges?.E !== "peek") { if (holeAt("E")) holeWall("E", topOf("E")); else addBand(group, m.wall, WALL_T, topOf("E"), CS, x0 + CS - WALL_T / 2, cz, aoWC); }
    // 巾木（屋内のみ）
    if (!c.outdoor) {
      const bt = WALL_T + BASEBOARD_T, by = BASEBOARD_H / 2;
      const bb = (w, d, x, z) => { addBox(group, m.wall, w, BASEBOARD_H, d, x, by, z).userData.ao = aoBaseboard; };
      const lowHole = (d) => (c.holes?.[d]?.[2] ?? 1) < 0.2;   // 床から開いた穴（ニッチ）には巾木を通さない
      if (c.walls.N && !lowHole("N")) bb(CS, bt, cx, z0 + bt / 2);
      if (c.walls.S && !lowHole("S")) bb(CS, bt, cx, z0 + CS - bt / 2);
      if (c.walls.W && !lowHole("W")) bb(bt, CS, x0 + bt / 2, cz);
      if (c.walls.E && !lowHole("E")) bb(bt, CS, x0 + CS - bt / 2, cz);
      // 廻り縁（天井との境目の細い縁）
      const ct = WALL_T + CROWN_T, cy = wh - CROWN_H / 2;
      const cr = (w, d, x, z) => { addBox(group, m.wall, w, CROWN_H, d, x, cy, z).userData.ao = aoCrownAt(wh); };
      if (c.walls.N && !c.up?.cap?.N) cr(CS, ct, cx, z0 + ct / 2);
      if (c.walls.S && !c.up?.cap?.S) cr(CS, ct, cx, z0 + CS - ct / 2);
      if (c.walls.W && !c.up?.cap?.W) cr(ct, CS, x0 + ct / 2, cz);
      if (c.walls.E && !c.up?.cap?.E) cr(ct, CS, x0 + CS - ct / 2, cz);
    }

    // プール＋地下貯水池：水面より下の壁（プールの側壁）・隣のマスとの段差の立ち上がり・上るための中段（段差 50cm 超）
    if (pool && fy < 0) {
      for (const dir of ["N", "S", "W", "E"]) {
        const F = edgeFrame(c, dir);
        if (c.walls[dir]) {
          edgeBox(group, m.wall, F, -CS / 2, CS / 2, fy, 0.001, 0, WALL_T);
        } else {
          const nf = (c.nfy?.[dir] ?? 0) * PX;
          if (nf <= fy + 0.01) continue;
          edgeBox(group, m.wall, F, -CS / 2, CS / 2, fy, nf, 0, 0.05);
          if (nf - fy > 0.5 && !c.catwalk && !c.drain) edgeBox(group, m.floor, F, -0.85, 0.85, fy, fy + (nf - fy) / 2, 0.05, 0.5);
        }
      }
    }
    if (pool && c.catwalk) {
      // キャットウォーク：中央の桟橋（幅 1.5m・+0.35m）と開いた辺への腕。外側は深水、縁に手すり。桟橋の外へは出られない
      const hw = CATWALK_HW, open = new Set(c.catwalk), top = 0.35;
      addBox(group, m.floor, hw * 2, top + 1.25, hw * 2, cx, (top - 1.25) / 2, cz);
      const arm = { N: [0, -1], S: [0, 1], W: [-1, 0], E: [1, 0] };
      for (const [dir, [ax, az]] of Object.entries(arm)) {
        const len = CS / 2 - hw;
        const mx = cx + ax * (hw + len / 2), mz = cz + az * (hw + len / 2);
        if (open.has(dir)) {
          addBox(group, m.floor, ax ? len : hw * 2, top + 1.25, ax ? hw * 2 : len, mx, (top - 1.25) / 2, mz);
          for (const sd of [-1, 1]) {
            const rx = ax ? mx : cx + sd * hw, rz = ax ? cz + sd * hw : mz;
            addBox(group, hallRailMat, ax ? len : 0.04, 0.04, ax ? 0.04 : len, rx, top + 1.0, rz);
            addBox(group, hallRailMat, ax ? len : 0.03, 0.03, ax ? 0.03 : len, rx, top + 0.5, rz);
          }
        } else {
          addBox(group, hallRailMat, ax ? 0.04 : hw * 2, 0.04, ax ? hw * 2 : 0.04, cx + ax * hw, top + 1.0, cz + az * hw);
          addBox(group, hallRailMat, ax ? 0.03 : hw * 2, 0.03, ax ? hw * 2 : 0.03, cx + ax * hw, top + 0.5, cz + az * hw);
          solids.push({ cx: mx, cz: mz, hx: ax ? len / 2 : hw, hz: ax ? hw : len / 2 });
        }
      }
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const a = CS / 2 - hw;
        solids.push({ cx: cx + sx * (hw + a / 2), cz: cz + sz * (hw + a / 2), hx: a / 2, hz: a / 2 });
        addBox(group, hallRailMat, 0.05, 1.0, 0.05, cx + sx * hw, top + 0.5, cz + sz * hw);
      }
    }
    if (pool && c.voidHole) {
      // 底の見えない穴（大きなプールの中央の深水の底）：真っ黒な円と、縁のほの暗い輪。スライダーはここへ落ちる。歩いて入っても落ちる（app.js）
      const hx = c.voidHole[0] * PX, hz = c.voidHole[1] * PX;
      const disc = new THREE.Mesh(new THREE.CircleGeometry(0.95, 28), blackMat);
      disc.rotation.x = -Math.PI / 2;
      disc.position.set(hx, fy + 0.012, hz);
      disc.userData.keepUV = true;
      group.add(disc);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.97, 0.045, 6, 28), rustMat);
      rim.rotation.x = -Math.PI / 2;
      rim.position.set(hx, fy + 0.02, hz);
      rim.userData.keepUV = true;
      group.add(rim);
    }
    if (pool && c.drain) {
      // 排水縦穴（-9m）：縁の錆びた枠、隣の水面から流れ落ちる水の膜、底は真っ暗
      addBox(group, blackMat, CS, 0.02, CS, cx, fy - 0.01, cz);
      for (const dir of ["N", "S", "W", "E"]) {
        const F = edgeFrame(c, dir);
        const nf = (c.nfy?.[dir] ?? 0) * PX;
        if (!c.walls[dir]) {
          edgeBox(group, rustMat, F, -CS / 2, CS / 2, nf - 0.12, nf + 0.03, 0, 0.12);
          if (nf < 0) edgeBox(group, fallMat, F, -CS / 2 + 0.2, CS / 2 - 0.2, fy + 0.5, 0, 0.14, 0.16);
        }
      }
    }

    // 天井高の違う部屋の境目：高い側が、低い側の天井から自分の天井まで段差の垂れ壁を下ろす
    // steps はどのエリアもサーバーから cm で届くので m に直して比べる
    // （以前はプールと病院だけ直していて、ロビーと図書館は cm のまま m と比べたため段差の垂れ壁が描かれず、低い隣への開口の上に隙間が空いていた）
    const stepH = (dir) => (c.steps?.[dir] !== undefined ? c.steps[dir] * PX : undefined);
    for (const dir of Object.keys(c.steps || {})) {
      const h2 = stepH(dir);
      if (h2 < topOf(dir)) edgeBox(group, m.wall, edgeFrame(c, dir), -CS / 2, CS / 2, h2, topOf(dir), 0, WALL_T, aoW);
    }
    // 辺の構造（持ち主のセルだけが描く。境目をまたいで両側に厚みを持つものは隣の部屋の高さまで）
    const mOther = c.biome === "warehouse" ? matsFor("lobby").wall : m.wall;
    for (const [dir, kind] of Object.entries(c.edges || {})) {
      const F = edgeFrame(c, dir);
      const H = Math.min(topOf(dir), stepH(dir) ?? wh);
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
        // 初見でも分かるように、壁穴の両側の床に案内テープと同じ黄色の破線（穴の正面 0.45〜2.9m、0.22m ごとに 0.18m 空ける）
        for (const s of [1, -1]) {
          for (let k = 0; k < 7; k++) {
            const a = 0.45 + k * 0.4, b = a + 0.22;
            edgeBox(group, tapeMat, F, -0.025, 0.025, 0.0005, 0.0045, s > 0 ? a : -b, s > 0 ? b : -a);
          }
        }
      } else if (kind === "steel") {
        // 地下倉庫の重い鉄扉（倉庫側へ開く）。向こう側は Level 0 の壁紙
        holedWall(group, solids, F, [-0.55, 0.55, 0, 2.1], H, m.wall, mOther, aoW);
        casing(group, F, -0.55, 0.55, 2.1, 0.08);
        const cross = F.ax * F.nz - F.az * F.nx;
        addDoorLeaf(group, solids, key, F.ex - F.ax * 0.53, F.ez - F.az * 0.53, F.ax ? 0 : -Math.PI / 2, 1.06, 2.08, 0.06, steelLeafMat, -cross * 1.45);
      } else if (kind === "elev") {
        // エレベーターの扉：開口 1.5 × 2.25m。左右 2 枚のステンレスの扉が壁の中へ引き込まれる。上に階数表示（両面）
        const outer = c.area === "lobby" ? matsFor("lobby").wall : BIOMES[c.area]?.outdoor ? m.wall : matsFor(c.area === "pool" ? "pool" : c.area).wall;
        holedWall(group, solids, F, [-0.75, 0.75, 0, 2.25], H, m.wall, outer, aoW);
        casing(group, F, -0.75, 0.75, 2.25, 0.07);
        const e = { leaves: [], solid: null, k: elevOpen.get(key) ? 1 : 0 };
        // 扉は Group に入れておく（mergeStatic はセルの直下の Mesh だけを 1 つに焼き込むので、直下に置くと動かしても見た目が閉じたまま）
        const leafHolder = new THREE.Group();
        group.add(leafHolder);
        for (const [u0, du] of [[-0.375, -0.72], [0.375, 0.72]]) {
          const leaf = new THREE.Mesh(unitBox, brushedMat);
          leaf.scale.set(F.ax ? 0.76 : 0.04, 2.24, F.ax ? 0.04 : 0.76);
          const u = u0 + du * e.k;
          leaf.position.set(F.ex + F.ax * u, 1.12, F.ez + F.az * u);
          leaf.castShadow = true; leaf.receiveShadow = true;
          leafHolder.add(leaf);
          e.leaves.push({ mesh: leaf, u0, du, F, d: 0 });
        }
        const solid = { cx: F.ex, cz: F.ez, hx: F.ax ? 0.75 : 0.06, hz: F.ax ? 0.06 : 0.75, off: e.k > 0.92 };
        solids.push(solid);
        e.solid = solid;
        elevMounted.set(key, e);
        for (const sd of [1, -1]) {
          const ind = new THREE.Mesh(unitPlane, indicatorMat);
          ind.scale.set(0.34, 0.15, 1);
          const d = sd * (WALL_T + 0.012);
          ind.position.set(F.ex + F.nx * d, 2.52, F.ez + F.nz * d);
          ind.rotation.y = Math.atan2(F.nx * sd, F.nz * sd);
          ind.userData.keepUV = true;
          group.add(ind);
        }
      } else if (kind === "arch") {
        // プールの丸アーチ：幅 2.2m・高さ 2.6m の開口の上を、円弧の形に段々の箱で埋める
        holedWall(group, solids, F, [-1.1, 1.1, 0, 2.6], H, m.wall, m.wall, aoW);
        const R = 1.1, n = 7;
        for (let i = 0; i < n; i++) {
          const a0 = (i / n) * Math.PI, a1 = ((i + 1) / n) * Math.PI;
          const u0 = -Math.cos(a0) * R, u1 = -Math.cos(a1) * R, y = 2.6 - R + Math.min(Math.sin(a0), Math.sin(a1)) * R;
          edgeBox(group, m.wall, F, Math.min(u0, u1), Math.max(u0, u1), Math.max(1.5, y), 2.6, -WALL_T, WALL_T, aoW);
        }
      } else if (kind === "arch_low") {
        // 狭路・水路の途中のアーチ（幅 2.0m・頂部 2.8m、天井が低い所は天井の 12cm 下まで）。
        // 以前は幅 1.6m・頂部 2.05m（肩 1.25m）で、目の高さ 1.6m のすぐ上を円弧がかすめて圧迫感があった。肩は 1.8m（目線より上）
        const R = 1.0, top = Math.min(2.8, H - 0.12), n = 8;
        holedWall(group, solids, F, [-R, R, -2, top], H, m.wall, m.wall, aoW);
        if (fy < 0) for (const [a, b] of [[-CS / 2, -R], [R, CS / 2]]) edgeBox(group, m.wall, F, a, b, fy, 0.001, -WALL_T, WALL_T);
        for (let i = 0; i < n; i++) {
          const a0 = (i / n) * Math.PI, a1 = ((i + 1) / n) * Math.PI;
          const u0 = -Math.cos(a0) * R, u1 = -Math.cos(a1) * R, y = top - R + Math.min(Math.sin(a0), Math.sin(a1)) * R;
          edgeBox(group, m.wall, F, Math.min(u0, u1), Math.max(u0, u1), Math.max(top - R, y), top, -WALL_T, WALL_T, aoW);
        }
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

    // 照明のスイッチ（導入ムービーで押す。鉄扉の Level 0 側の壁、扉の東 0.85m・高さ 1.25m）
    if (c.lightSwitch) {
      const f = wallFrame(c, c.lightSwitch, WALL_T);
      const u = -0.85;   // S の壁（ry = π）では u < 0 が東
      const sub = new THREE.Group();
      subBox(sub, outletMat, 0.09, 0.13, 0.012, u, 1.25, 0.006);
      subBox(sub, blackMat, 0.026, 0.04, 0.012, u, switchOn ? 1.27 : 1.23, 0.016);
      sub.position.set(f.x, 0, f.z);
      sub.rotation.y = f.ry;
      bakeInto(group, sub);
      // [E] の反応位置：スイッチの 0.5m 手前（Level 0 側）
      const sx = f.x + u * Math.cos(f.ry), sz = f.z - u * Math.sin(f.ry);
      if (c.interact?.kind === "light_switch") interactAt = { x: sx + Math.sin(f.ry) * 0.5, z: sz + Math.cos(f.ry) * 0.5 };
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

    // ---- 無限図書館：壁はすべて 3D の本棚（高さ 2.4m。その上は壁の本棚テクスチャが続く）。壁掛けの置き物のある壁は除く ----
    if (c.biome === "library" && !c.stair && !props.includes("stairwell")) {
      const wallProp = props.some((p) => LIB_WALL_PROPS.has(p)) ? firstWall(c) : null;
      for (const dir of ["N", "S", "W", "E"]) {
        if (!c.walls[dir] || dir === wallProp) continue;
        shelfUnit(S, true, wallFrame(c, dir, WALL_T), 0, CS - 0.9, Math.min(2.4, wh - 0.4), srnd);
      }
    }
    // 図書館の側廊 2F：吹き抜けに面した辺に手すり（落ちない当たり判定）と、1F の天井〜2F の床のスラブの小口
    for (const dir of Object.keys(c.rail || {})) {
      const F = edgeFrame(c, dir);
      // rail[dir] が [u0, u1] なら、その区間は手すりを切る（プールのスライダーの乗り口。当たり判定は切らない）
      const gap = Array.isArray(c.rail[dir]) ? c.rail[dir] : null;
      for (const [a, b] of gap ? [[-CS / 2, gap[0]], [gap[1], CS / 2]] : [[-CS / 2, CS / 2]]) {
        edgeBox(group, stackRailMat, F, a, b, 1.0, 1.06, 0.02, 0.1);
        edgeBox(group, stackRailMat, F, a, b, 0.08, 0.12, 0.035, 0.085);
      }
      for (let u = -CS / 2 + 0.09; u < CS / 2; u += 0.16) {
        if (gap && u > gap[0] - 0.02 && u < gap[1] + 0.02) continue;
        edgeBox(group, stackRailMat, F, u - 0.011, u + 0.011, 0.12, 1.0, 0.049, 0.071);
      }
      edgeBox(group, stackSlabMat, F, -CS / 2, CS / 2, -0.22, 0.0, 0, 0.06);
      edgeSolid(solids, F, -CS / 2, CS / 2, 0, 0.12);
    }
    // 吹き抜けの四隅の柱（1F の床から最上部まで。1F・2F とも当たり判定）
    if (c.voidRect) {
      const [vx0, vz0, vx1, vz1] = c.voidRect;
      for (const [px, pz] of [[c.gx, c.gz], [c.gx + 1, c.gz], [c.gx, c.gz + 1], [c.gx + 1, c.gz + 1]]) {
        if ((px !== vx0 && px !== vx1) || (pz !== vz0 && pz !== vz1)) continue;
        addBox(group, stackPillarMat, 0.38, wh, 0.38, px * CS, wh / 2, pz * CS);
        solids.push({ cx: px * CS, cz: pz * CS, hx: 0.21, hz: 0.21 }, { cx: px * CS, cz: pz * CS, hx: 0.21, hz: 0.21, lv: 1 });
      }
    }
    // 吹き抜けの上の層 3F〜8F（吹き抜けの 1 マス目がまとめて描く。視覚だけで当たり判定なし）
    if (c.atrium) buildAtriumStack(group, c.atrium, S, srnd);
    if (c.skylight) buildSkylight(group, c.skylight, lights, addLight);
    if (c.area === "hospital") hospItems();
    if (c.area === "parking" && c.hr) {
      parkItems();
      for (const L of lights) L.lv = -1;     // 屋外・立体駐車場：どの高さにいても近い灯から点ける
    }
    if (c.beams) buildBeams(group, c.beams);
    for (const sl of c.slideMesh || []) buildSlide(group, sl);

    // ---- プロップ（自販機は GLB、それ以外は落ち着いた色のパーツで組んだ什器） ----
    for (const p of c.props || []) {
      if (p === "vending") {
        const side = firstWall(c);
        const f = side
          ? slideToCorner(c, side, wallFrame(c, side, WALL_T + VENDING_BACK + 0.01), VENDING_HALF_W)
          : { x: cx, z: cz, ry: 0 };
        addAnchor("vending", f.x, f.z, f.ry, { y: pool ? Math.max(0, fy) : 0 });   // プールのデッキ（+0.35m）の上に立てる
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
        if (fy < 0) addBox(group, m.wall, pw, -fy, pw, ppx, fy / 2, ppz);   // 水面の下（深水の底まで）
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
        // エレベーターホール側の呼びボタン（▲ だけ）。扉そのものは北隣のかごのセルが持つ（辺 elev）
        const f = wallFrame(c, "N", WALL_T);
        const sub = new THREE.Group();
        subBox(sub, outletMat, 0.13, 0.24, 0.02, -1.08, 1.2, 0.01);
        subBox(sub, elevBtnMat, 0.055, 0.055, 0.02, -1.08, 1.24, 0.025);
        sub.position.set(f.x, 0, f.z);
        sub.rotation.y = f.ry;
        bakeInto(group, sub);
        const co = Math.cos(f.ry), si = Math.sin(f.ry);
        interactAt = { x: f.x - 1.08 * co + 0.45 * si, z: f.z + 1.08 * si + 0.45 * co };
      } else if (p === "cab_panel") {
        // かごの中：扉の脇の操作盤（▲ だけ）と手すり
        const f = wallFrame(c, "S", WALL_T);
        const sub = new THREE.Group();
        subBox(sub, brushedMat, 0.2, 0.5, 0.02, -1.05, 1.15, 0.01);
        subBox(sub, elevBtnMat, 0.06, 0.06, 0.02, -1.05, 1.2, 0.025);
        sub.position.set(f.x, 0, f.z);
        sub.rotation.y = f.ry;
        bakeInto(group, sub);
        for (const side of ["N", "W", "E"]) {
          const g2 = wallFrame(c, side, WALL_T + 0.05);
          addBox(group, M.steel, side === "N" ? CS - 0.5 : 0.04, 0.04, side === "N" ? 0.04 : CS - 0.5, g2.x, 0.9, g2.z);
        }
        const co = Math.cos(f.ry), si = Math.sin(f.ry);
        interactAt = { x: f.x - 1.05 * co + 0.5 * si, z: f.z + 1.05 * si + 0.5 * co };
      } else if (p === "floor_plate") {
        // 階数プレート：かごの扉の正面に立つ白い柱と琺瑯の板（北＝かごの方を向く）
        const px = cx, pz = z0 + 0.9;
        addBox(group, M.white, 0.12, 2.2, 0.12, px, 1.1, pz + 0.02);
        addBox(group, M.darkSteel, 0.8, 0.62, 0.04, px, 1.95, pz - 0.03);
        const pl = new THREE.Mesh(unitPlane, plateMat);
        pl.scale.set(0.74, 0.56, 1);
        pl.position.set(px, 1.95, pz - 0.052);
        pl.rotation.y = Math.PI;
        pl.userData.keepUV = true;
        group.add(pl);
        addShadow(group, 0.6, 0.6, px, pz);
        solids.push({ cx: px, cz: pz, hx: 0.42, hz: 0.1 });
      } else if (p === "floor_hole") {
        // 床の穴：ぎざぎざの黒い穴と、めくれた床材の縁。落ちると別の階で目を覚ます
        const n = 18, pts = [];
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2, r = 0.62 + (((hc >>> (i % 24)) % 7) - 3) * 0.035;
          pts.push(new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r));
        }
        const shp = new THREE.Shape(pts);
        const hole = new THREE.Mesh(new THREE.ShapeGeometry(shp), M.hole);
        hole.rotation.x = -Math.PI / 2;
        hole.position.set(cx, 0.008, cz);
        hole.userData.keepUV = true;
        const rim = new THREE.Mesh(new THREE.RingGeometry(0.6, 0.78, 18), M.rim);
        rim.rotation.x = -Math.PI / 2;
        rim.position.set(cx, 0.006, cz);
        rim.userData.keepUV = true;
        group.add(rim, hole);
      } else if (p === "stairwell") {
        // 階段だけの吹き抜け：西半分の上り階段は 4 階分つづら折りに霧の中へ消える（歩けるのは最初の 1 段分）、
        // 東半分は下り階段の穴。上っても下りても同じ踊り場に戻される（app.js）
        const S = STAIR, n = S.steps, rise = S.rise / n, run = S.run / n;
        const flight = (ux0, ux1, y0, dirZ, solidUnder) => {
          for (let i = 0; i < n; i++) {
            const zc = cz + dirZ * (S.run / 2 - run * (i + 0.5));
            const top = y0 + rise * (i + 1);
            const hgt = solidUnder ? top : rise + 0.06;
            addBox(group, m.floor, ux1 - ux0, hgt, run + 0.002, cx + (ux0 + ux1) / 2, top - hgt / 2, zc).userData.cellUV = cellUV;
          }
          // 手すり（両側）
          for (const ux of [ux0 + 0.03, ux1 - 0.03]) {
            const len = Math.hypot(S.run, S.rise);
            const rail = addBox(group, M.darkSteel, 0.04, 0.05, len, cx + ux, y0 + S.rise / 2 + 0.95, cz);
            rail.rotation.x = dirZ * Math.atan2(S.rise, S.run);
          }
        };
        flight(S.ux0, S.ux1, 0, 1, true);
        for (let k = 1; k < 4; k++) {
          const [ux0, ux1] = k % 2 ? [S.wx0, S.wx1] : [S.ux0, S.ux1];
          addBox(group, m.floor, S.wx1 - S.ux0, 0.12, 0.5, cx + (S.ux0 + S.wx1) / 2, S.rise * k - 0.06, cz + (k % 2 ? -1 : 1) * (S.run / 2 + 0.25));
          flight(ux0, ux1, S.rise * k, k % 2 ? -1 : 1, false);
        }
        // 下り：段は 1 段ずつ下がり、穴の側面と奥は暗い壁
        for (let i = 0; i < n; i++) {
          const zc = cz - S.run / 2 + run * (i + 0.5), top = -rise * (i + 1);
          addBox(group, m.floor, S.wx1 - S.wx0, 0.06, run + 0.002, cx + (S.wx0 + S.wx1) / 2, top - 0.03, zc).userData.cellUV = cellUV;
        }
        addBox(group, M.well, 0.04, S.rise + 0.6, S.run, cx + S.wx0, -(S.rise + 0.6) / 2, cz);
        addBox(group, M.well, 0.04, S.rise + 0.6, S.run, cx + S.wx1, -(S.rise + 0.6) / 2, cz);
        addBox(group, M.well, S.wx1 - S.wx0, S.rise + 0.6, 0.04, cx + (S.wx0 + S.wx1) / 2, -(S.rise + 0.6) / 2, cz + S.run / 2);
        addBox(group, M.well, S.wx1 - S.wx0, 0.04, S.run, cx + (S.wx0 + S.wx1) / 2, -S.rise - 0.6, cz);
        for (const ux of [S.wx0, S.wx1]) addBox(group, M.darkSteel, 0.04, 0.05, S.run, cx + ux, 0.95, cz);
        // 当たり判定：上り階段は南端からだけ、下り階段の穴は北端からだけ入れる
        const rail = (x0r, x1r, z0r, z1r) => solids.push({ cx: cx + (x0r + x1r) / 2, cz: cz + (z0r + z1r) / 2, hx: (x1r - x0r) / 2, hz: (z1r - z0r) / 2 });
        rail(S.ux0 - 0.04, S.ux0, -S.run / 2, S.run / 2 - 0.3);
        rail(S.ux1, S.wx0, -S.run / 2, S.run / 2);
        rail(S.wx1, S.wx1 + 0.04, -S.run / 2 + 0.3, S.run / 2);
        rail(S.ux0, S.ux1, -S.run / 2 - 0.04, -S.run / 2);
        rail(S.wx0, S.wx1, S.run / 2, S.run / 2 + 0.04);
      } else if (p === "open_book") {
        // 床に開いたまま落ちている大判の本：左の頁に 7 API の画像（額縁と同じ枠のマテリアル）、右の頁に活字の行。[E] で拾って読む
        if (!visualOK(c)) continue;
        const side = firstWall(c);
        const f = side ? wallFrame(c, side, WALL_T + 0.75)
          : { x: cx + (rr(4) - 0.5) * 0.8, z: cz + (rr(6) - 0.5) * 0.8, ry: rr(8) * Math.PI * 2 };
        const ry = f.ry + (rr(11) - 0.5) * 0.9;
        const co = Math.cos(ry), si = Math.sin(ry);
        const at = (u, v) => ({ x: f.x + u * co + v * si, z: f.z - u * si + v * co });
        addBox(group, bookCoverMat, 0.68, 0.018, 0.46, f.x, 0.009, f.z, ry);
        const L = at(-0.165, 0), R = at(0.165, 0);
        addBox(group, M.paper, 0.32, 0.016, 0.43, L.x, 0.026, L.z, ry - 0.02);
        addBox(group, M.paper, 0.32, 0.016, 0.43, R.x, 0.026, R.z, ry + 0.02);
        const pl = new THREE.Mesh(unitPlane, paintingMats[(hc >>> 9) % ART_SLOTS]);
        pl.scale.set(0.26, 0.34, 1);
        pl.rotation.set(-Math.PI / 2, ry, 0, "YXZ");
        pl.position.set(L.x, 0.0352, L.z);
        pl.userData.keepUV = true;
        group.add(pl);
        for (let i = 0; i < 11; i++) {
          const q = at(0.165, -0.17 + i * 0.034);
          addBox(group, bookInkMat, i === 10 ? 0.14 : 0.25, 0.001, 0.009, q.x, 0.0347, q.z, ry);
        }
        addShadow(group, 0.9, 0.65, f.x, f.z, ry);
        interactAt = { x: f.x, z: f.z };
        vis++;
      } else if (p === "board" || p === "desk_monitor" || p === "reception" || p === "painting") {
        // 7 API の写真を使う什器（プール＋地下貯水池・屋外・天井の無い区画には置かない）
        if (!visualOK(c)) continue;
        const side = firstWall(c);
        if (!side) continue;
        vis++;
        const slot = paintingMats[(hc >>> 9) % ART_SLOTS];
        if (p === "painting") {
          const f = wallFrame(c, side, WALL_T + 0.03);
          addBox(group, propMat(0x4a3018), 0.9, 1.1, 0.06, f.x, 1.6, f.z, f.ry);
          const g2 = wallFrame(c, side, WALL_T + 0.07);
          const pl = new THREE.Mesh(unitPlane, slot);
          pl.scale.set(0.74, 0.94, 1);
          pl.position.set(g2.x, 1.6, g2.z);
          pl.rotation.y = g2.ry;
          pl.userData.keepUV = true;
          group.add(pl);
        } else if (p === "board") {
          // 掲示板：コルクに古い写真が 1 枚と、色あせた紙が数枚
          const f = wallFrame(c, side, WALL_T);
          const sub = new THREE.Group();
          subBox(sub, M.wood, 1.3, 0.9, 0.03, 0, 1.45, 0.015);
          subBox(sub, M.cork, 1.22, 0.82, 0.01, 0, 1.45, 0.035);
          subBox(sub, M.paper, 0.22, 0.3, 0.004, -0.42, 1.55, 0.042);
          subBox(sub, M.paper, 0.18, 0.24, 0.004, 0.44, 1.3, 0.042);
          sub.position.set(f.x, 0, f.z);
          sub.rotation.y = f.ry;
          bakeInto(group, sub);
          const g2 = wallFrame(c, side, WALL_T + 0.045);
          const pl = new THREE.Mesh(unitPlane, slot);
          pl.scale.set(0.5, 0.38, 1);
          pl.position.set(g2.x, 1.48, g2.z);
          pl.rotation.y = g2.ry + 0.03;
          pl.userData.keepUV = true;
          group.add(pl);
        } else {
          // 事務机＋モニター（受付はカウンター＋赤い LED の 000）
          const recept = p === "reception";
          const f = wallFurn(recept ? "cabinet" : "desk", side, { noShadow: recept });
          const co = Math.cos(f.ry), si = Math.sin(f.ry);
          const at = (u, v, y) => ({ x: f.x + u * co + v * si, z: f.z - u * si + v * co, y });
          if (recept) {
            const k1 = at(0, 1.0);
            addBox(group, M.woodLight, 2.4, 1.05, 0.5, k1.x, 0.525, k1.z, f.ry);
            addBox(group, M.white, 2.5, 0.04, 0.62, k1.x, 1.07, k1.z, f.ry);
            solids.push(aabb(k1.x, k1.z, f.ry, 2.5, 0.62));
            const led = wallFrame(c, side, WALL_T + 0.01);
            addBox(group, M.darkSteel, 0.62, 0.3, 0.05, led.x, 2.2, led.z, led.ry);
            const lp = new THREE.Mesh(unitPlane, ledMat);
            lp.scale.set(0.56, 0.24, 1);
            const lw = wallFrame(c, side, WALL_T + 0.04);
            lp.position.set(lw.x, 2.2, lw.z);
            lp.rotation.y = lw.ry;
            lp.userData.keepUV = true;
            group.add(lp);
          }
          const mp = recept ? at(0.6, 0.95) : at(0.1, 0.0);
          const my = recept ? 1.09 : 0.72;
          addBox(group, M.darkSteel, 0.5, 0.36, 0.06, mp.x, my + 0.3, mp.z, f.ry);
          addBox(group, M.darkSteel, 0.06, 0.12, 0.06, mp.x, my + 0.06, mp.z, f.ry);
          const sc = new THREE.Mesh(unitPlane, slot);
          sc.scale.set(0.44, 0.3, 1);
          sc.position.set(mp.x + si * 0.032, my + 0.3, mp.z + co * 0.032);
          sc.rotation.y = f.ry;
          sc.userData.keepUV = true;
          group.add(sc);
        }
      } else if (p === "shelf_book") {
        // 棚から 1 冊だけ少し飛び出した本（[E] で抜き出して読む）
        const side = firstWall(c);
        if (side) {
          const f = wallFrame(c, side, WALL_T + (c.biome === "library" ? 0.3 : 0.08));   // 図書館は 3D の棚から飛び出す
          addBox(group, propMat(0x7a2a22), 0.05, 0.3, 0.22, f.x, 1.38, f.z, f.ry);
          interactAt = { x: f.x + Math.sin(f.ry) * 0.5, z: f.z + Math.cos(f.ry) * 0.5 };
        }
      } else if (p === "odd_shelf") {
        // 異質な本棚（図書館の奥の行き止まりの小部屋）：黒い枠に、題のない同じ暗紅の背表紙だけが隙間なく並び、
        // 縁の隙間から赤い光が漏れる。[E] で手前へ扉のように開き、奥の暗闇が見える（app.js が別エリアへ遷移）
        const side = firstWall(c) || "N";
        const f = wallFrame(c, side, WALL_T);
        const co = Math.cos(f.ry), si = Math.sin(f.ry);
        const at = (u, v) => ({ x: f.x + u * co + v * si, z: f.z - u * si + v * co });
        const root = new THREE.Group();
        root.position.set(f.x, 0, f.z);
        root.rotation.y = f.ry;
        group.add(root);
        const hole = new THREE.Mesh(unitBox, blackMat);
        hole.scale.set(1.3, 2.36, 0.02);
        hole.position.set(0, 1.18, 0.012);
        root.add(hole);
        const glow = propMat(0x2a0000, 0xff2a1a, 1.6);
        for (const [w, h, x, y] of [[0.025, 2.42, -0.69, 1.21], [0.025, 2.42, 0.69, 1.21], [1.4, 0.025, 0, 2.43]]) {
          const g = new THREE.Mesh(unitBox, glow);
          g.scale.set(w, h, 0.02);
          g.position.set(x, y, 0.03);
          root.add(g);
        }
        const pivot = new THREE.Group();
        pivot.position.set(-0.68, 0, 0);
        root.add(pivot);
        const leaf = new THREE.Group();
        leaf.position.set(0.68, 0, 0.24);
        pivot.add(leaf);
        const frameM = propMat(0x0d0908), spineA = propMat(0x4a0c0c), spineB = propMat(0x2c0707);
        subBox(leaf, frameM, 1.34, 2.4, 0.03, 0, 1.2, -0.2);
        for (const sx of [-0.645, 0.645]) subBox(leaf, frameM, 0.05, 2.4, 0.46, sx, 1.2, 0);
        for (const y of [0.04, 0.6, 1.16, 1.72, 2.37]) subBox(leaf, frameM, 1.34, 0.05, 0.46, 0, y, 0);
        for (let r2 = 0; r2 < 4; r2++) for (let i = 0; i < 15; i++) {
          const bh = 0.4 + ((hc >>> ((i + r2 * 3) % 24)) % 7) * 0.012;
          subBox(leaf, (i + r2) % 3 ? spineA : spineB, 0.075, bh, 0.32, -0.56 + i * 0.08, 0.065 + r2 * 0.56 + bh / 2, 0.02);
        }
        const mid = at(0, 0.24);
        solids.push(aabb(mid.x, mid.z, f.ry, 1.36, 0.48));
        addShadow(group, 1.8, 0.9, mid.x, mid.z, f.ry);
        const lp = at(0, 0.9);
        addLight(lp.x, 1.3, lp.z, 0xff4a30, 0.18);
        secretShelves.set(key, { pivot, k: 0, target: 0 });
        interactAt = at(0, 0.75);
      } else if (p === "log_shelf") {
        // 観測記録の棚：灰色の背表紙がそろった低い棚と「観測記録」の札
        const side = firstWall(c);
        const f = side ? wallFrame(c, side, WALL_T + 0.22) : { x: cx, z: cz, ry: rr(3) * Math.PI * 2 };
        const sub = new THREE.Group();
        subBox(sub, M.wood, 1.6, 1.5, 0.04, 0, 0.75, -0.18);
        for (const y of [0.02, 0.5, 1.0, 1.48]) subBox(sub, M.wood, 1.6, 0.04, 0.4, 0, y, 0);
        for (const sx of [-0.78, 0.78]) subBox(sub, M.wood, 0.04, 1.5, 0.4, sx, 0.75, 0);
        for (let r2 = 0; r2 < 3; r2++) for (let i = 0; i < 20; i++) {
          subBox(sub, (i + r2) % 5 === 0 ? M.binder2 : M.binder, 0.06, 0.38, 0.3, -0.7 + i * 0.074, 0.04 + r2 * 0.49 + 0.19, 0.02);
        }
        const lab = new THREE.Mesh(unitPlane, logLabelMat);
        lab.scale.set(0.5, 0.12, 1);
        lab.position.set(0, 1.58, 0.21);
        lab.userData.keepUV = true;
        sub.add(lab);
        sub.position.set(f.x, 0, f.z);
        sub.rotation.y = f.ry;
        bakeInto(group, sub);
        solids.push(aabb(f.x, f.z, f.ry, 1.64, 0.44));
        addShadow(group, 2.0, 0.8, f.x, f.z, f.ry);
        interactAt = { x: f.x + Math.sin(f.ry) * 0.7, z: f.z + Math.cos(f.ry) * 0.7 };
      } else if (p === "shelf_free") {
        // 部屋の中に自立する両面の本棚（背中合わせの 2 台。[E] で 1 冊抜き出す）
        const ry = (hc >>> 5) % 2 ? 0 : Math.PI / 2;
        const co = Math.cos(ry), si = Math.sin(ry);
        for (const sgn of [1, -1]) {
          const fr = { x: cx - sgn * si * 0.02, z: cz - sgn * co * 0.02, ry: sgn > 0 ? ry : ry + Math.PI };
          shelfUnit(S, true, fr, 0, 2.0, 2.2, srnd);
        }
        addBox(group, propMat(0x4a2e1c), 2.06, 0.05, 0.66, cx, 2.225, cz, ry);
        solids.push(aabb(cx, cz, ry, 2.06, 0.66));
        addShadow(group, 2.5, 1.1, cx, cz, ry);
        interactAt = { x: cx + si * 0.75, z: cz + co * 0.75 };
      } else if (p === "own_log" || p === "reading_desk" || p === "log_desk" || p === "forbidden_desk") {
        // 読書机：緑のシェードの読書灯と本。own_log は開いたままの 1 冊（自分の記録本）
        const side = firstWall(c);
        const f = side ? wallFurn("desk", side) : (furn("desk", cx, cz, rr(3) * Math.PI * 2), { x: cx, z: cz, ry: rr(3) * Math.PI * 2 });
        const co = Math.cos(f.ry), si = Math.sin(f.ry);
        const at = (u, v) => ({ x: f.x + u * co + v * si, z: f.z - u * si + v * co });
        const lamp = at(-0.42, -0.12);
        addBox(group, M.darkSteel, 0.03, 0.32, 0.03, lamp.x, 0.88, lamp.z);
        addBox(group, M.lampShade, 0.32, 0.08, 0.14, lamp.x, 1.06, lamp.z, f.ry);
        addLight(lamp.x, 1.02, lamp.z, 0xffd9a0, 0.22);
        const bk = at(0.1, 0.05);
        if (p === "log_desk") {
          // 閲覧台：灰色の観測記録の綴じ込みが積まれ、1 冊だけ開いている
          for (let k = 0; k < 4; k++) addBox(group, k % 2 ? M.binder2 : M.binder, 0.26, 0.045, 0.33, bk.x - co * 0.28, 0.745 + k * 0.046, bk.z + si * 0.28, f.ry + (k - 1.5) * 0.06);
          addBox(group, M.paper, 0.22, 0.012, 0.3, bk.x + co * 0.02, 0.727, bk.z - si * 0.02, f.ry - 0.04);
          addBox(group, M.paper, 0.22, 0.012, 0.3, bk.x + co * 0.25, 0.727, bk.z - si * 0.25, f.ry + 0.04);
          addBox(group, M.binder, 0.47, 0.01, 0.32, bk.x + co * 0.135, 0.72, bk.z - si * 0.135, f.ry);
        } else if (p === "forbidden_desk") {
          // 禁書：黒い革の表紙が開いたまま、白紙のページの縁から赤い光が薄く漏れる（[E] で開くと別エリアへ）
          const glow = propMat(0x2a0000, 0xff2a1a, 1.2);
          addBox(group, propMat(0x0b0807), 0.52, 0.016, 0.36, bk.x, 0.722, bk.z, f.ry);
          addBox(group, propMat(0xf4f1ea, 0xffffff, 0.12), 0.235, 0.014, 0.32, bk.x - co * 0.123, 0.731, bk.z + si * 0.123, f.ry - 0.03);
          addBox(group, propMat(0xf4f1ea, 0xffffff, 0.12), 0.235, 0.014, 0.32, bk.x + co * 0.123, 0.731, bk.z - si * 0.123, f.ry + 0.03);
          addBox(group, glow, 0.5, 0.004, 0.006, bk.x - si * 0.165, 0.73, bk.z - co * 0.165, f.ry);
          addBox(group, glow, 0.5, 0.004, 0.006, bk.x + si * 0.165, 0.73, bk.z + co * 0.165, f.ry);
          addLight(bk.x, 0.95, bk.z, 0xff3a22, 0.16);
        } else if (p === "own_log") {
          addBox(group, M.paper, 0.22, 0.012, 0.3, bk.x - co * 0.115, 0.727, bk.z + si * 0.115, f.ry - 0.04);
          addBox(group, M.paper, 0.22, 0.012, 0.3, bk.x + co * 0.115, 0.727, bk.z - si * 0.115, f.ry + 0.04);
          addBox(group, propMat(0x23324a), 0.47, 0.01, 0.32, bk.x, 0.72, bk.z, f.ry);
        } else {
          addBox(group, propMat(0x4a2a1e), 0.2, 0.05, 0.28, bk.x, 0.745, bk.z, f.ry + 0.3);
        }
        const front = at(0, 0.75);
        interactAt = { x: front.x, z: front.z };
        if (p === "reading_desk" || p === "forbidden_desk") addChair(group, solids, front.x, front.z, f.ry + Math.PI + (rr(9) - 0.5) * 0.6, "chair_wood");
      } else if (p === "bench_long") {
        // 待合室の長椅子（4 人掛け。鉄の脚にビニールの座面）
        const side = firstWall(c);
        const f = side ? wallFrame(c, side, WALL_T + 0.35) : { x: cx, z: cz, ry: (hc >>> 3) % 2 ? 0 : Math.PI };
        const sub = new THREE.Group();
        for (let i = 0; i < 4; i++) {
          subBox(sub, M.vinyl, 0.48, 0.06, 0.45, -0.78 + i * 0.52, 0.44, 0);
          subBox(sub, M.vinyl, 0.48, 0.42, 0.05, -0.78 + i * 0.52, 0.7, -0.22);
        }
        subBox(sub, M.darkSteel, 2.1, 0.05, 0.08, 0, 0.38, -0.05);
        for (const sx of [-0.9, 0.9]) subBox(sub, M.darkSteel, 0.05, 0.38, 0.4, sx, 0.19, 0);
        sub.position.set(f.x, 0, f.z);
        sub.rotation.y = f.ry;
        bakeInto(group, sub);
        solids.push(aabb(f.x, f.z, f.ry, 2.1, 0.5));
        addShadow(group, 2.5, 0.8, f.x, f.z, f.ry);
      } else if (p === "bed_med") {
        // 病院のベッド（白いシーツ・頭側が少し起きている）と天井のカーテンレール
        const side = firstWall(c);
        if (side) {
          const f = slideToCorner(c, side, wallFrame(c, side, WALL_T + 1.05), 0.5);
          const sub = new THREE.Group();
          subBox(sub, M.steel, 0.95, 0.08, 2.0, 0, 0.5, 0);
          for (const sx of [-0.42, 0.42]) for (const sz of [-0.9, 0.9]) subBox(sub, M.steel, 0.04, 0.5, 0.04, sx, 0.25, sz);
          subBox(sub, M.sheet, 0.9, 0.16, 1.4, 0, 0.62, 0.28);
          const head = new THREE.Mesh(unitBox, M.sheet);
          head.scale.set(0.9, 0.14, 0.62);
          head.position.set(0, 0.74, -0.62);
          head.rotation.x = 0.45;
          sub.add(head);
          subBox(sub, M.steel, 0.95, 0.5, 0.04, 0, 0.75, -1.0);
          sub.position.set(f.x, 0, f.z);
          sub.rotation.y = f.ry;
          bakeInto(group, sub);
          solids.push(aabb(f.x, f.z, f.ry, 0.98, 2.05));
          addShadow(group, 1.3, 2.3, f.x, f.z, f.ry);
          // カーテン（ベッドの片側だけ引かれている）
          const co = Math.cos(f.ry), si = Math.sin(f.ry);
          const cu = (u, v) => ({ x: f.x + u * co + v * si, z: f.z - u * si + v * co });
          const rl = cu(0.75, 0);
          addBox(group, M.steel, 0.03, 0.03, 2.3, rl.x, Math.min(2.6, wh - 0.1), rl.z, f.ry);
          const cp = cu(0.75, 0.35);
          addBox(group, M.curtain, 0.02, Math.min(2.45, wh - 0.2) - 0.25, 1.3, cp.x, (Math.min(2.45, wh - 0.2) + 0.25) / 2, cp.z, f.ry);
        }
      } else if (p === "iv_stand") {
        const x = cx + (rr(3) - 0.5) * 1.2, z = cz + (rr(5) - 0.5) * 1.2;
        addBox(group, M.steel, 0.025, 1.9, 0.025, x, 0.95, z);
        addBox(group, M.steel, 0.5, 0.02, 0.02, x, 0.02, z);
        addBox(group, M.steel, 0.02, 0.02, 0.5, x, 0.02, z);
        addBox(group, M.steel, 0.3, 0.02, 0.02, x, 1.88, z);
        addBox(group, propMat(0xdfe9e6), 0.1, 0.18, 0.04, x + 0.12, 1.72, z);
        solids.push({ cx: x, cz: z, hx: 0.2, hz: 0.2 });
      } else if (p === "stall") {
        // 駐車枠の白線（西の辺に 1 本）と車止め
        addBox(group, M.paint, 0.1, 0.004, CS - 0.5, x0 + 0.05, 0.003, cz);
        const row = ((c.gz % 4) + 4) % 4;
        const sz = row === 3 ? z0 + 0.55 : z0 + CS - 0.55;
        addBox(group, M.concrete, 1.5, 0.12, 0.16, cx, 0.06, sz);
        addBox(group, propMat(0xd9c23a), 0.3, 0.005, 0.17, cx - 0.5, 0.122, sz);
        addBox(group, propMat(0xd9c23a), 0.3, 0.005, 0.17, cx + 0.5, 0.122, sz);
      } else if (pool && p === "slide_tower") {
        // 底の見えない穴へのスライダーの塔：浅瀬に立つ 4 本脚の台（上面 1.45m）と、部屋の内側へ下りる梯子。台の縁から樋が始まる
        const topY = 1.45;
        for (const [ux, uz] of [[-0.55, -0.55], [0.55, -0.55], [-0.55, 0.55], [0.55, 0.55]]) addBox(group, slideMats.pole, 0.09, topY - fy, 0.09, cx + ux, (fy + topY) / 2, cz + uz);
        addBox(group, slideMats.pole, 1.25, 0.08, 1.25, cx, topY - 0.04, cz);
        for (const [ux, uz, w, d] of [[0, -0.6, 1.25, 0.04], [0, 0.6, 1.25, 0.04], [-0.6, 0, 0.04, 1.25], [0.6, 0, 0.04, 1.25]]) addBox(group, ladderMat, w, 0.04, d, cx + ux, topY + 0.85, cz + uz);
        for (const [ux, uz] of [[-0.6, -0.6], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6]]) addBox(group, ladderMat, 0.04, 0.85, 0.04, cx + ux, topY + 0.42, cz + uz);
        for (let y = fy + 0.3; y < topY; y += 0.3) addBox(group, ladderMat, 0.5, 0.03, 0.04, cx, y, cz + 0.66);
        solids.push(aabb(cx, cz, 0, 1.3, 1.3));
      } else if (pool && p === "pool_ladder") {
        // プールの梯子：底からデッキの高さの上まで、手すり 2 本と踏み桟
        const side = firstWall(c);
        if (side) {
          const f = wallFrame(c, side, WALL_T + 0.12);
          const co = Math.cos(f.ry), si = Math.sin(f.ry), y1 = 1.25;
          for (const u of [-0.25, 0.25]) addBox(group, ladderMat, 0.04, y1 - fy, 0.04, f.x + u * co, (fy + y1) / 2, f.z - u * si);
          for (let y = fy + 0.3; y < 0.4; y += 0.28) addBox(group, ladderMat, 0.5, 0.03, 0.04, f.x, y, f.z, f.ry);
        }
      } else if (p === "sunk_stair") {
        // 水中に沈んで途切れる階段：壁際のデッキの高さから水の中へ下り、深水の途中で切れている
        const side = firstWall(c);
        if (side) {
          for (let k = 0; k < 6; k++) {
            const f = wallFrame(c, side, WALL_T + 0.15 + k * 0.3);
            const top = 0.35 - k * 0.24;
            addBox(group, m.wall, 1.4, 0.22, 0.3, f.x, top - 0.11, f.z, f.ry);
          }
        }
      } else if (p === "sluice_gate") {
        // 制水門：壁の鋼製の枠・半分水に浸かった扉板・ハンドル
        const side = firstWall(c);
        if (side) {
          const f = wallFrame(c, side, WALL_T + 0.08), co = Math.cos(f.ry), si = Math.sin(f.ry);
          const at = (u, d = 0) => [f.x + u * co + d * si, f.z - u * si + d * co];
          for (const u of [-0.95, 0.95]) { const [x, z] = at(u); addBox(group, rustMat, 0.16, 3.8 - fy, 0.16, x, (fy + 3.8) / 2, z, f.ry); }
          let [x, z] = at(0);
          addBox(group, rustMat, 2.1, 0.22, 0.22, x, 3.7, z, f.ry);
          addBox(group, M.darkSteel, 1.74, 1.35 - fy, 0.05, x, (fy + 1.35) / 2, z, f.ry);
          [x, z] = at(1.35, 0.25);
          addBox(group, rustMat, 0.12, 1.0 - fy, 0.12, x, (fy + 1.0) / 2, z, f.ry);
          const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.03, 6, 18), rustMat);
          wheel.position.set(x, 1.12, z);
          wheel.rotation.x = -Math.PI / 2;
          wheel.userData.keepUV = true;
          group.add(wheel);
        }
      } else if (p === "drain_shaft") {
        // 排水縦穴の上の格子の名残（中央は抜けている）
        for (const sd of [-1, 1]) addBox(group, grateMat, CS - 0.3, 0.04, 0.06, cx, -0.06, cz + sd * (CS / 2 - 0.25));
      } else if (p === "pool_float") {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.1, 8, 16), propMat(0xd98a9c));
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(cx + (rr(3) - 0.5) * 1.5, pool ? 0.04 : WATER_Y[0] + 0.03, cz + (rr(5) - 0.5) * 1.5);
        ring.userData.keepUV = true;
        group.add(ring);
      } else if (p === "streetlamp") {
        // 街灯：駐車場はオレンジのナトリウム灯（高さ 6m）
        const tall = c.area === "parking";
        const H2 = tall ? 6.0 : 4.2;
        const x = cx;
        addBox(group, M.darkSteel, 0.14, H2, 0.14, x, H2 / 2, cz);
        const dirX = 0;
        addBox(group, M.darkSteel, dirX ? 0.9 : 0.1, 0.08, dirX ? 0.1 : 0.9, x + dirX * 0.45, H2, cz + (dirX ? 0 : 0.45));
        addBox(group, tall ? M.sodium : M.porch, 0.42, 0.1, 0.22, x + dirX * 0.85, H2 - 0.08, cz + (dirX ? 0 : 0.85));
        addLight(x + dirX * 0.85, H2 - 0.2, cz + (dirX ? 0 : 0.85), tall ? 0xffa24a : 0xffc98a, tall ? 2.6 : 1.5);
        solids.push({ cx: x, cz, hx: 0.12, hz: 0.12 });
      } else if (p === "cone") {
        const x = cx + (rr(3) - 0.5) * 1.6, z = cz + (rr(5) - 0.5) * 1.6;
        const cone = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.62, 10), M.cone);
        cone.position.set(x, 0.33, z);
        group.add(cone);
        addBox(group, M.cone, 0.38, 0.03, 0.38, x, 0.015, z);
        const band = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.1, 0.1, 10), M.coneBand);
        band.position.set(x, 0.38, z);
        group.add(band);
        solids.push({ cx: x, cz: z, hx: 0.2, hz: 0.2 });
      } else if (p === "full_sign") {
        // 1 台も停まっていないのに光る「満車 FULL」
        addBox(group, M.darkSteel, 0.12, 2.6, 0.12, cx, 1.3, cz);
        addBox(group, M.darkSteel, 1.36, 0.72, 0.16, cx, 2.9, cz);
        for (const sd of [1, -1]) {
          const pl = new THREE.Mesh(unitPlane, fullSignMat);
          pl.scale.set(1.24, 0.62, 1);
          pl.position.set(cx, 2.9, cz + sd * 0.082);
          pl.rotation.y = sd > 0 ? 0 : Math.PI;
          pl.userData.keepUV = true;
          group.add(pl);
        }
        addLight(cx, 2.4, cz, 0xff4a2a, 0.5);
        solids.push({ cx, cz, hx: 0.15, hz: 0.15 });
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
      } else if (p === "window_ruin") {
        const side = firstWall(c);
        if (side) addWindow(group, m, wallFrame(c, side, WALL_T), 1.6, 1.1, 1.75);
      } else {
        // 壁掛け系：最初に見つかった壁に貼る
        const FACE_PROPS = {};
        const WALL_PROPS = {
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

    // ---- 階段室の階段（2 セル分）。2 階のセル（c.up.kind === "floor"）は mountCell で別のグループとして作る ----
    if (c.stair) buildStair(group, c, m, cellUV);

    const merged = mergeStatic(group);
    const any = S.nb.length || S.sb.length || S.sr.length;
    const shelf = any ? Object.fromEntries(Object.entries(S).map(([k, a]) => [k, new Float32Array(a)])) : null;
    return { group, lights, solids, anchors, merged, interactAt, vis, shelf };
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

  // 2 階のセル（c.up.kind === "floor"）は 1 階と同じ描画関数で作り、2 階の床の高さへ持ち上げた別のグループにする。
  // 当たり判定は lv 1、照明は lv 1。階段室の照明は lv -1（どちらの階にいても候補）。
  // 表示は setFloorView：1 階にいる間は 2 階のグループを隠し（階段の近くを除く）、2 階にいる間は 1 階を隠す
  function mountCell(c) {
    const key = `${c.gx},${c.gz}`;
    if (mounted.has(key)) return;
    const built = buildCell(c);
    built.isStair = !!c.stair;
    // 図書館の吹き抜け室：1F と側廊 2F は互いに見えるので、どちらの階にいても両方描き、照明も両方の階で使う
    // プールの吹き抜けホール（階段・2F の連絡橋）も同じ
    // 歪な病院は 3F・天井（180°）からも 1F・2F が見えるので、すべて両方の階を描く
    built.open = c.zone === "lib_atrium" || (c.area === "pool" && c.zone === "hall") || c.area === "hospital" || c.area === "parking";
    for (const L of built.lights) L.lv = c.stair || built.open ? -1 : 0;
    scene.add(built.group);
    if (c.up?.kind === "floor") {
      const FH = (c.up.floorH || 360) * PX;
      const upper = buildCell({ ...c.up, gx: c.gx, gz: c.gz });
      upper.group.position.y = FH;
      scene.add(upper.group);
      upper.group.updateMatrixWorld(true);
      for (const L of upper.lights) { L.pos.y += FH; L.lv = built.open ? -1 : 1; }
      for (const s of upper.solids) s.lv = 1;
      if (upper.shelf) for (const k of ["nb", "ns", "sb", "ss", "sr"]) for (let i = 13; i < upper.shelf[k].length; i += 16) upper.shelf[k][i] += FH;
      built.upper = upper;
      built.lights.push(...upper.lights);
      built.solids.push(...upper.solids);
      built.anchors.push(...upper.anchors);
    }
    applyFloorView(built);
    for (const a of built.anchors) instancers[a.kind].add(a.anchor);
    mounted.set(key, built);
    solidsByCell.set(key, built.solids);
    lightsDirty = true;
    if (built.shelf || built.upper?.shelf) shelfDirty = true;
    if (c.area === "pool" && c.floorY !== undefined) { poolCells.set(key, c); wave.maskDirty = true; }
  }
  let floorView = { level: 0, show1: true, show2: false };
  function applyFloorView(b) {
    b.group.visible = floorView.show1 || b.isStair || b.open;
    if (b.upper) b.upper.group.visible = floorView.show2 || b.open;
  }
  // level：プレイヤーの階（0 / 1）。show1 / show2：1 階・2 階のグループを描くか
  function setFloorView(level, show1, show2) {
    if (floorView.level === level && floorView.show1 === show1 && floorView.show2 === show2) return;
    if (floorView.level !== level) lightsDirty = true;
    floorView = { level, show1, show2 };
    for (const b of mounted.values()) applyFloorView(b);
  }

  function unmountCell(key) {
    const built = mounted.get(key);
    if (!built) return;
    scene.remove(built.group);
    if (built.upper) {
      scene.remove(built.upper.group);
      built.upper.merged.forEach((g) => g.dispose());
    }
    doorsMounted.delete(key);
    elevMounted.delete(key);
    secretShelves.delete(key);
    pkCellStats.delete(key);
    built.merged.forEach((g) => g.dispose());
    for (const a of built.anchors) instancers[a.kind].remove(a.anchor);
    mounted.delete(key);
    solidsByCell.delete(key);
    if (poolCells.delete(key)) wave.maskDirty = true;
    if (built.shelf || built.upper?.shelf) shelfDirty = true;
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
  function blocked(xPx, zPx, lv = 0) {
    const x = xPx * PX, z = zPx * PX;
    const gx = Math.floor(x / CS), gz = Math.floor(z / CS);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const s of solidsByCell.get(`${gx + dx},${gz + dz}`) || []) {
          if (!s.off && (s.lv || 0) === lv && Math.abs(x - s.cx) < s.hx + PLAYER_R && Math.abs(z - s.cz) < s.hz + PLAYER_R) return true;
        }
      }
    }
    if (lv === 0) for (const s of wakeSolids) if (Math.abs(x - s.cx) < s.hx + PLAYER_R && Math.abs(z - s.cz) < s.hz + PLAYER_R) return true;
    return false;
  }

  // ---- カメラ・状態 ----
  let lightsDirty = true;
  let lastLightCell = "";
  let dogMode = false;
  let currentBiome = "lobby";

  // ---- 重力の基底（統一 up ベクトル）：カメラの姿勢 = gravityQuat * yaw * pitch ----
  // gravityQuat は「普通の床の上（up = +Y）」から今の重力の上方向への回転。単位元なら従来どおり
  const gravityQuat = new THREE.Quaternion();
  const _qYaw = new THREE.Quaternion(), _qPitch = new THREE.Quaternion(), _off = new THREE.Vector3();
  const AXIS_X = new THREE.Vector3(1, 0, 0), AXIS_Y = new THREE.Vector3(0, 1, 0);
  function setGravityQuat(q) { gravityQuat.copy(q).normalize(); }

  // bobPx：上下の揺れ、swayPx：左右の重心移動（視線に直交）、dropM：屈んだぶん目の高さを下げる量（m）
  // feetYPx：足元のワールド y（px）。重力が回っている間は足元の 3 次元位置（xPx, feetYPx, zPx）から、
  // 体の上方向（gravityQuat で回した +Y）へ目の高さだけ離れた位置にカメラを置く
  function setCamera(xPx, zPx, yawDeg, pitchDeg, bobPx, swayPx = 0, dropM = 0, feetYPx = 0) {
    const yr = THREE.MathUtils.degToRad(yawDeg);
    _off.set(Math.cos(yr) * swayPx * PX, EYE_H - dropM + bobPx * PX, Math.sin(yr) * swayPx * PX).applyQuaternion(gravityQuat);
    camera.position.set(xPx * PX + _off.x, feetYPx * PX + _off.y, zPx * PX + _off.z);
    _qYaw.setFromAxisAngle(AXIS_Y, THREE.MathUtils.degToRad(-yawDeg));
    _qPitch.setFromAxisAngle(AXIS_X, THREE.MathUtils.degToRad(pitchDeg));
    camera.quaternion.copy(gravityQuat).multiply(_qYaw).multiply(_qPitch);
    const cellKey = `${Math.floor(camera.position.x / CS)},${Math.floor(camera.position.z / CS)}`;
    if (cellKey !== lastLightCell) { lastLightCell = cellKey; lightsDirty = true; }
  }

  let baseHemi = HEMI_LOBBY;
  // 電源（導入ムービー）に応じた霧色・背景・環境光。戻り値は発光パネルの点灯度
  // ・スイッチ前（powerOnAt === Infinity）に Level 0 側へ入ったら消灯（isBlackout）：霧・背景 0x020203、
  //   hemi PRE_HEMI・environment PRE_ENV・鉄扉の上の非常灯で薄暗く見せる。実ライト（倉庫の分も含む）と発光パネルは render で 0 にする
  // ・スイッチ前の地下倉庫：倉庫の hemi は全体に効くので、扉の向こうの Level 0 が浮かないよう弱める
  // ・スイッチ後：panelPower に合わせて霧色・hemi・蛍光灯が一斉に立ち上がる
  const darkFog = new THREE.Color(DARK_FOG);
  // スイッチ前の Level 0：蛍光灯（実ライト・発光パネル）は render で 0。完全な暗闇にはせず、弱い環境光と非常灯で薄暗く見せる
  const isBlackout = () => powerOnAt === Infinity && currentBiome !== "warehouse";
  // 鉄扉（セル (0,0) の北の辺）の Level 0 側、扉の上の非常灯。スイッチ前の Level 0 にいる間だけ点く
  const emergency = new THREE.PointLight(0xc8d6c4, 0, 9, 2);
  emergency.position.set(CS / 2, 2.85, -0.3);
  scene.add(emergency);
  function applyEnv(now) {
    if (isBlackout()) {
      hemi.intensity = PRE_HEMI;
      scene.environmentIntensity = PRE_ENV;
      scene.fog.color.copy(darkFog);
      scene.background.copy(darkFog);
      emergency.intensity = currentBiome === "lobby" ? EMERGENCY_I : 0;
      return 0;
    }
    emergency.intensity = 0;
    const pp = panelPower(now);
    const k = currentBiome === "warehouse" ? 1 : pp;
    let hemiK, envI;
    if (currentBiome === "warehouse") {
      hemiK = powerOnAt === Infinity ? 0.4 : 1;
      envI = 0.22 * hemiK;
    } else {
      hemiK = pp;
      envI = 0.22 * pp;
    }
    hemi.intensity = Math.max(baseHemi * hemiK, 0.005);
    scene.environmentIntensity = Math.max(envI, 0.005);
    scene.fog.color.copy(darkFog).lerp(fogBase, k);
    scene.background.copy(scene.fog.color);
    return pp;
  }
  // Open-Meteo の天気（api_client.php の sky：clear / cloudy / rain / storm / fog）→ 屋外の霧の near / far の倍率
  const WEATHER_FOG = { clear: [1, 1], cloudy: [0.95, 1], rain: [0.6, 0.75], storm: [0.45, 0.6], fog: [0.25, 0.45] };
  const weatherFog = { near: 1, far: 1 };
  function setWeatherFog(sky) {
    weatherName = WEATHER_DAY[sky] ? sky : "clear";
    const [n, f] = WEATHER_FOG[sky] || WEATHER_FOG.clear;
    weatherFog.near = n; weatherFog.far = f;
    const b = BIOMES[currentBiome];
    if (b?.outdoor) {
      scene.fog.near = (b.fogNear ?? FOG_NEAR + 2) * n;
      scene.fog.far = (b.fogFar ?? FOG_FAR) * f;
    }
  }
  function setBiome(cell) {
    // かごの中では霧・空を変えない（乗った階のまま。エリアが入れ替わってもかごの中は同じ見た目）
    if (!cell || cell.biome === currentBiome || cell.biome === "cab") return;
    currentBiome = cell.biome;
    const b = BIOMES[currentBiome] || BIOMES.lobby;
    fogBase.set(b.fog);
    scene.fog.near = b.fogNear ?? (b.outdoor ? FOG_NEAR + 2 : FOG_NEAR);
    scene.fog.far = b.fogFar ?? FOG_FAR;
    // 屋外だけ、実際の天気（Open-Meteo）で霧を濃くする
    if (b.outdoor) { scene.fog.near *= weatherFog.near; scene.fog.far *= weatherFog.far; }
    baseHemi = b.hemi ?? (currentBiome === "warehouse" ? 0.32 : b.pbr ? HEMI_LOBBY : 0.6);
    // 霧色・環境光の強さは applyEnv だけが決める（スイッチ前の Level 0 で明るい値が一瞬でも出ないように）
    applyEnv(performance.now());
    hemi.color.set(b.hemiSky ?? HEMI_SKY);
    hemi.groundColor.set(b.hemiGround ?? HEMI_GROUND);
    sky.visible = !!b.sky;
    if (b.sky) {
      skyMat.uniforms.top.value.set(b.sky[0]);
      skyMat.uniforms.bottom.value.set(b.fog);
      skyMat.uniforms.clouds.value = b.clouds ? 1 : 0;
    }
  }

  function setDogMode(on) {
    dogMode = on;
    applyEntityLook();
  }

  // ---- 融合体（Amalgamation）：家具の集合体の GLB（assets/models/entity_amalgamation.glb）----
  // イントロの覗き（app.js の updatePeek）と通常の徘徊・追跡（updateEntity）は、どちらもこの 1 体を setEntity で動かす。
  // 原点は足元の中心（GLB の外接箱から合わせ直す）、実寸（高さ約 2.2m・幅 1.44m）のまま。乾いたマット質感にそろえる。
  // 規制モード（Dog CEO）では犬の写真の板に差し替える（写真が読めないときは融合体のまま）
  const ENTITY_URL = "entity_amalgamation.glb";
  const entity = new THREE.Group();
  entity.visible = false;
  scene.add(entity);
  let entityModel = null;     // 揺らぎアニメーションを掛ける中間のグループ（中に GLB の scene）
  let entityLoaded = "";      // 読み込みの状態（検査用）：""（読み込み中）/ "glb" / "error"
  let entityMixer = null;     // GLB 収録アニメーション再生用（Idle / Walk / Attack）
  let entityClips = {};       // { Idle, Walk, Attack }
  let entityAnimState = "";   // 再生中のクリップ名
  let entityLastPos = null;   // 移動速度から Walk / Idle を自動判定するための前フレーム座標
  let entityMoveSpeed = 0;    // 推定移動速度 (m/s)
  let entityHint = "";        // app.js の AI が決めたクリップ（徘徊 Walk・立ち止まり Idle・間近 Attack）。空なら移動速度から自動
  let entityRate = 1;         // Walk の再生速度（追跡中は速足）
  function switchEntityAnim(name, fadeSec = 0.22) {
    if (!entityMixer || !entityClips[name] || entityAnimState === name) return;
    const next = entityClips[name];
    const prev = entityAnimState ? entityClips[entityAnimState] : null;
    next.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play();
    if (prev && prev !== next) prev.crossFadeTo(next, fadeSec, false);
    entityAnimState = name;
  }
  function applyEntityLook() {
    const dogPic = dogMode && !!dogPlane;
    if (entityModel) entityModel.visible = !dogPic;
    if (dogPlane) dogPlane.visible = dogPic;
  }
  // 規制モードの巨大犬：Dog CEO API の写真を 2.8m の板にして、常にこちらを向かせる
  let dogPlane = null;
  if (dogUrl) {
    loadImageTex(dogUrl).then((tex) => {
      if (!tex) return;
      tex.colorSpace = THREE.SRGBColorSpace;
      const a = tex.image && tex.image.height ? tex.image.width / tex.image.height : 1;
      dogPlane = new THREE.Mesh(new THREE.PlaneGeometry(2.8 * a, 2.8), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9, side: THREE.DoubleSide }));
      dogPlane.position.y = 1.4;
      entity.add(dogPlane);
      applyEntityLook();
    });
  }
  if (hasModel(ENTITY_URL)) {
    gltfLoader.load(MODEL_BASE + ENTITY_URL, (g) => {
      const root = g.scene;
      root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(root);
      const ctr = box.getCenter(new THREE.Vector3());
      root.position.set(-ctr.x, -box.min.y, -ctr.z);       // 足元の中心を原点へ
      root.traverse((o) => {
        if (!o.isMesh) return;
        o.frustumCulled = false;
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          if (m.isMeshStandardMaterial) { m.roughness = Math.max(m.roughness ?? 1, 0.8); m.metalness = Math.min(m.metalness ?? 0, 0.05); }
        }
      });
      entityModel = new THREE.Group();
      entityModel.name = "amalgamation";
      entityModel.add(root);
      entity.add(entityModel);
      if (g.animations && g.animations.length > 0) {
        entityMixer = new THREE.AnimationMixer(root);
        entityClips = Object.fromEntries(g.animations.map((c) => [c.name, entityMixer.clipAction(c)]));
        switchEntityAnim(entityClips.Idle ? "Idle" : g.animations[0].name, 0);
      }
      entityLoaded = "glb";
      applyEntityLook();
    }, undefined, (err) => { entityLoaded = "error"; console.warn(`[three_world] ${ENTITY_URL} を読み込めません`, err?.message || err); });
  } else {
    entityLoaded = "error";
  }

  // heading（rad）を渡すと体をその向きへ（徘徊・追跡の進行方向）。省略時はカメラの方を向く（イントロの覗き）
  function setEntity(visible, xPx, zPx, animHint, heading, rate = 1) {
    entity.visible = visible;
    entityHint = visible && animHint && entityClips[animHint] ? animHint : "";
    entityRate = Math.max(0.6, Math.min(2.2, rate || 1));
    if (!visible) { entityLastPos = null; entityMoveSpeed = 0; return; }
    const nx = xPx * PX, nz = zPx * PX;
    if (entityLastPos) {
      const dist = Math.hypot(nx - entityLastPos.x, nz - entityLastPos.z);
      entityMoveSpeed = dist > 1e-4 ? dist : entityMoveSpeed * 0.75;
    } else {
      entityMoveSpeed = 0;
    }
    entityLastPos = { x: nx, z: nz };
    entity.position.set(nx, 0, nz);
    if (typeof heading === "number") {
      // 向きは急に変えず、1 フレームで最大 0.2rad ずつ回す
      const d = ((((heading - entity.rotation.y) % (Math.PI * 2)) + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      entity.rotation.y += Math.max(-0.2, Math.min(0.2, d));
    } else {
      entity.rotation.y = Math.atan2(camera.position.x - entity.position.x, camera.position.z - entity.position.z);
    }
    if (entityHint) switchEntityAnim(entityHint);
  }
  // モーション更新：ボーンアニメ付き GLB は AnimationMixer（Idle / Walk / Attack 自動切替）、静止 GLB は従来の揺らぎへフォールバック
  function animateEntity(now, dtr) {
    if (!entity.visible || !entityModel) return;
    if (entityMixer) {
      const distCam = Math.hypot(camera.position.x - entity.position.x, camera.position.z - entity.position.z);
      const want = entityHint || (distCam < 2.6 && entityClips.Attack ? "Attack"
        : entityMoveSpeed > 0.008 && entityClips.Walk ? "Walk"
        : entityClips.Idle ? "Idle" : entityAnimState);
      if (want) switchEntityAnim(want);
      if (entityClips.Walk) entityClips.Walk.timeScale = entityAnimState === "Walk" && entityHint ? entityRate : 1;
      entityMixer.update(dtr || 0);
      entityModel.rotation.set(0, 0, 0);
      entityModel.scale.set(1, 1, 1);
      entityModel.position.y = 0;
      entityMoveSpeed *= 0.85;
      return;
    }
    const t = now / 1000;
    entityModel.rotation.set(Math.sin(t * 0.9) * 0.025, Math.sin(t * 0.37) * 0.06, Math.sin(t * 1.3 + 1.1) * 0.03, "YXZ");
    entityModel.scale.set(1, 1 - (0.5 + 0.5 * Math.sin(t * 1.7)) * 0.025, 1);
    entityModel.position.y = 0.02;   // 傾いても脚が床に沈まない
  }

  // ---- 捕まったあとに目覚めるベッド（bed_white.glb。別エリアのスタート付近の空いたセルに 1 台だけ置く） ----
  let wakeBed = null;         // { anchor, solid }
  const wakeSolids = [];      // blocked() が見る、セルに属さない当たり判定
  function clearWakeBed() {
    if (!wakeBed) return;
    instancers.bed.remove(wakeBed.anchor);
    scene.remove(wakeBed.anchor);
    wakeSolids.length = 0;
    wakeBed = null;
  }
  // 中心 (xPx, zPx)、ry（ラジアン。0 で長手が z 方向）
  function placeWakeBed(xPx, zPx, ry) {
    clearWakeBed();
    const anchor = new THREE.Group();
    anchor.position.set(xPx * PX, 0, zPx * PX);
    anchor.rotation.y = ry;
    scene.add(anchor);
    anchor.updateMatrixWorld(true);
    instancers.bed.add(anchor);
    const [w, d] = FD.bed, co = Math.abs(Math.cos(ry)), si = Math.abs(Math.sin(ry));
    const solid = { cx: xPx * PX, cz: zPx * PX, hx: (w * co + d * si) / 2 + 0.02, hz: (w * si + d * co) / 2 + 0.02 };
    wakeSolids.push(solid);
    wakeBed = { anchor, solid };
  }
  // 長方形（px・半幅）が什器の当たり判定と重ならないか（ベッドを置く場所を探すとき用）
  function rectFree(xPx, zPx, hxPx, hzPx) {
    const x = xPx * PX, z = zPx * PX, hx = hxPx * PX, hz = hzPx * PX;
    const gx = Math.floor(x / CS), gz = Math.floor(z / CS);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      for (const s of solidsByCell.get(`${gx + dx},${gz + dz}`) || []) {
        if (!s.off && !(s.lv || 0) && Math.abs(x - s.cx) < s.hx + hx && Math.abs(z - s.cz) < s.hz + hz) return false;
      }
    }
    return true;
  }

  // ---- 天井照明プール：カメラに近い順に実ライトを割り当て ----
  let activeLights = [];
  function refreshLights() {
    lightsDirty = false;
    const all = [];
    // 今いる階の照明だけ（階段室の照明はどちらの階でも）。床スラブ越しに別の階の壁を照らさない
    for (const b of mounted.values()) for (const L of b.lights) if (L.lv === -1 || (L.lv || 0) === floorView.level) all.push(L);
    const p = camera.position;
    all.sort((a, b) => a.pos.distanceToSquared(p) - b.pos.distanceToSquared(p));
    activeLights = all.slice(0, MAX_LIGHTS);
    lightPool.forEach((pl, i) => {
      const L = activeLights[i];
      pl.visible = !!L;
      if (L) {
        pl.position.copy(L.pos); pl.color.set(L.color);
        pl.distance = L.dist || (L.biome === "warehouse" ? WAREHOUSE_LIGHT_DIST : 9);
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

  // ---- 終わりの演出（3D）：暗闇の中、巨大な開いた本の見開きへ落ち、左右のページがカメラごと閉じる ----
  // 世界の描画は止め、専用のシーン（本・スポットライト・遠くの書架の影）だけを描く。時間の進みは performance.now() 基準（ヘッドレスの低 fps でも長さは同じ）
  let endStage = null;
  function endPageTexture(lines, side, kind) {
    const cv = document.createElement("canvas");
    cv.width = 1024; cv.height = 1400;
    const g = cv.getContext("2d");
    // 紙の地（小口側がわずかに焼けた色）と、綴じ目側の影
    const grad = g.createLinearGradient(0, 0, 1024, 0);
    grad.addColorStop(0, "#ddd2b6"); grad.addColorStop(0.12, "#efe6cf"); grad.addColorStop(0.88, "#f1e9d4"); grad.addColorStop(1, "#ddd2b6");
    g.fillStyle = grad; g.fillRect(0, 0, 1024, 1400);
    const gx = side < 0 ? 1024 : 0, gs = g.createLinearGradient(gx, 0, gx + side * 150, 0);
    gs.addColorStop(0, "rgba(60,45,25,.45)"); gs.addColorStop(1, "rgba(60,45,25,0)");
    g.fillStyle = gs; g.fillRect(side < 0 ? 874 : 0, 0, 150, 1400);
    const FONT = '"Yu Mincho","Hiragino Mincho ProN","Noto Serif JP",serif';
    g.fillStyle = "rgba(30,22,12,.92)";
    g.font = `50px ${FONT}`;
    g.textBaseline = "top";
    let y = 150;
    if (side < 0) { g.font = `36px ${FONT}`; g.fillText("観 測 記 録", 110, 86); g.font = `50px ${FONT}`; y = 180; }
    for (const ln of lines) {
      // 長い行は折り返す
      let rest = ln;
      do {
        let n = rest.length;
        while (n > 1 && g.measureText(rest.slice(0, n)).width > 810) n--;
        g.fillText(rest.slice(0, n), 110, y);
        rest = rest.slice(n);
        y += 96;
      } while (rest && y < 1300);
      if (y >= 1300) break;
    }
    if (side > 0 && kind === "archived") {
      // 収蔵印（朱）
      g.save(); g.translate(760, 1180); g.rotate(-0.12);
      g.strokeStyle = "rgba(168,36,28,.8)"; g.lineWidth = 7; g.strokeRect(-110, -54, 220, 108);
      g.fillStyle = "rgba(168,36,28,.8)"; g.font = 'bold 58px "Yu Mincho","Hiragino Mincho ProN","Noto Serif JP",serif';
      g.textAlign = "center"; g.textBaseline = "middle"; g.fillText("収蔵済", 0, 4); g.restore();
    }
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }
  function startEndingBook({ left = [], right = [], kind = "archived", onLand, onClose, onShut, onDone } = {}) {
    stopEndingBook();
    const sc = new THREE.Scene();
    sc.background = new THREE.Color(0x020202);
    sc.fog = new THREE.Fog(0x020202, 9, 26);
    const W = 3.3, D = 4.6, BH = 0.28;     // ページ 1 枚の幅・天地（m）・紙束の厚み
    const cover = new THREE.MeshStandardMaterial({ color: 0x1f2a1d, roughness: 0.75 });
    const edge = new THREE.MeshStandardMaterial({ color: 0xd8cdb0, roughness: 0.95 });
    const halves = [];
    for (const side of [-1, 1]) {
      // 回転軸＝綴じ目（ページ面の高さ）。閉じると両方のページ面が x=0 の面で合わさる
      const half = new THREE.Group();
      half.position.set(0, BH, 0);
      const geo = new THREE.PlaneGeometry(W, D, 24, 1);
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const u = (pos.getX(i) + W / 2) / W;           // 0..1（side<0 は 1 が綴じ目側）
        const d = side < 0 ? 1 - u : u;                 // 綴じ目からの割合
        pos.setZ(i, -0.09 * Math.exp(-d * 9) + 0.035 * Math.sin(Math.PI * Math.min(1, d * 1.15)));
      }
      geo.computeVertexNormals();
      const page = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: endPageTexture(side < 0 ? left : right, side, kind), roughness: 0.92 }));
      page.rotation.x = -Math.PI / 2;
      page.position.x = side * W / 2;
      half.add(page);
      const block = new THREE.Mesh(new THREE.BoxGeometry(W - 0.04, BH - 0.02, D - 0.08), edge);
      block.position.set(side * W / 2, -BH / 2 - 0.01, 0);
      half.add(block);
      const cv = new THREE.Mesh(new THREE.BoxGeometry(W + 0.12, 0.05, D + 0.2), cover);
      cv.position.set(side * (W / 2 + 0.06), -BH - 0.025, 0);
      half.add(cv);
      sc.add(half);
      halves.push({ half, side });
    }
    const spine = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, D + 0.2, 12, 1, false, Math.PI / 2, Math.PI), cover);
    spine.rotation.x = Math.PI / 2;
    spine.position.y = -0.04;
    sc.add(spine);
    // 遠くの書架の影（無限図書館の底。ほとんど闇に沈んでいる）
    const shelfMat = new THREE.MeshStandardMaterial({ color: 0x2a2017, roughness: 1 });
    for (let i = 0; i < 22; i++) {
      const a = (i / 22) * Math.PI * 2 + (i % 3) * 0.07, r = 13 + (i % 4) * 2.2;
      const m = new THREE.Mesh(new THREE.BoxGeometry(3.2, 9 + (i % 5), 0.6), shelfMat);
      m.position.set(Math.cos(a) * r, 3.5, Math.sin(a) * r);
      m.lookAt(0, 3.5, 0);
      sc.add(m);
    }
    const spot = new THREE.SpotLight(0xffe2b0, 0, 40, 0.42, 0.55, 1.2);
    spot.position.set(0.6, 14, 2.2);
    spot.target.position.set(0, 0, -0.2);
    sc.add(spot, spot.target);
    const hemi = new THREE.HemisphereLight(0x8a7a60, 0x050403, 0);
    sc.add(hemi);
    const cam = new THREE.PerspectiveCamera(58, camera.aspect, 0.02, 80);
    const arch = kind === "archived";
    const T = { fall: arch ? 1.5 : 0.7, read: 1.6, close: 1.7, dark: 0.6 };
    T.land = T.fall; T.closeAt = T.fall + T.read; T.shutAt = T.closeAt + T.close; T.done = T.shutAt + T.dark;
    endStage = { sc, cam, halves, spot, hemi, T, arch, t0: performance.now(), fired: {}, cb: { onLand, onClose, onShut, onDone }, theta: 0 };
    return { ...T };
  }
  function stopEndingBook() {
    if (!endStage) return;
    endStage.sc.traverse((o) => { o.geometry?.dispose(); if (o.material) { o.material.map?.dispose(); o.material.dispose(); } });
    endStage = null;
  }
  const _endLook = new THREE.Vector3();
  function updateEndingBook(now) {
    const E = endStage, T = E.T, t = (now - E.t0) / 1000;
    const fire = (k, at) => { if (t >= at && !E.fired[k]) { E.fired[k] = true; try { E.cb[k]?.(); } catch (e) { console.error(e); } } };
    fire("onLand", T.land); fire("onClose", T.closeAt); fire("onShut", T.shutAt); fire("onDone", T.done);
    const sm = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
    const cam = E.cam;
    cam.aspect = camera.aspect;
    // 照明：落ちるにつれて明るく、閉じるにつれて暗く、閉じたら真っ暗
    const lit = sm(t / (T.fall * 0.8)) * (1 - sm((t - T.closeAt - T.close * 0.35) / (T.close * 0.75)));
    E.spot.intensity = 95 * lit;
    E.hemi.intensity = 0.22 * lit;
    // 着地の目の高さ：ページ面（+0.28m）の上 1.6m。手前の天（下端）寄りに立ち、見開き全体を見下ろす
    const EY = 1.9, EZ = 2.15;
    let x = 0, y, z = EZ, lx = 0, ly = 0, lz = -0.75, roll = 0;
    if (t < T.fall) {
      // 落下：加速しながら見開きへ。わずかに回転しながら
      const f = t / T.fall, h0 = E.arch ? 24 : 6;
      y = EY + (h0 - EY) * (1 - f * f);
      z = EZ + (1 - f) * 0.8;
      roll = (1 - f) * (E.arch ? 0.5 : 0.15);
    } else if (t < T.closeAt) {
      // 着地：少し沈んで戻る（紙束の弾み）
      const f = (t - T.land) / 0.4;
      y = EY - (f < 1 ? Math.sin(Math.PI * f) * 0.18 : 0);
    } else {
      // 閉じる：綴じ目へ沈みながら顔を上げ、起き上がる左右のページの間に挟まれる
      const f = sm((t - T.closeAt) / T.close);
      y = EY - 1.0 * f; z = EZ - 1.0 * f;
      ly = 0.9 * f; lz = -0.75 - 1.3 * f;
    }
    E.theta = (Math.PI / 2) * 0.995 * Math.pow(sm((t - T.closeAt) / T.close), 1.35);
    for (const { half, side } of E.halves) half.rotation.z = side < 0 ? -E.theta : E.theta;
    cam.position.set(x, y, z);
    cam.up.set(Math.sin(roll), Math.cos(roll), 0);
    cam.lookAt(_endLook.set(lx, ly, lz));
    cam.updateProjectionMatrix();
  }
  const endingBookInfo = () => endStage && { t: +((performance.now() - endStage.t0) / 1000).toFixed(2), theta: +(endStage.theta * 180 / Math.PI).toFixed(1), fired: Object.keys(endStage.fired), cam: endStage.cam.position.toArray().map((v) => +v.toFixed(2)), light: +endStage.spot.intensity.toFixed(1) };

  function render(now) {
    if (endStage) {
      lastRenderAt = now;
      updateEndingBook(now);
      renderer.render(endStage.sc, endStage.cam);
      return;
    }
    const dtr = lastRenderAt ? Math.min(0.1, (now - lastRenderAt) / 1000) : 0;
    trackFps(now);
    animateDoors(dtr);
    animateHDoors(dtr);
    animateSignals(now);
    animateRain(dtr);
    animateElevators(dtr);
    animateLiftDoors(dtr);
    animateGlitch(now);
    animateEntity(now, dtr);
    const camKey = `${Math.floor(camera.position.x / CS)},${Math.floor(camera.position.z / CS)}`;
    if (camKey !== shelfCellKey) { shelfCellKey = camKey; shelfDirty = true; }
    if (shelfDirty) composeShelves();
    sky.position.copy(camera.position);
    rippleMap.offset.set((now * 0.00002) % 1, (now * 0.000013) % 1);
    curtainLitMat.emissiveIntensity = 0.55 + Math.abs(Math.sin(now * 0.0071) * Math.sin(now * 0.0023)) * 0.9 + (Math.random() < 0.05 ? 0.6 : 0);
    const pp = applyEnv(now);
    updateDaylight(now);
    animatePlainGate(dtr);
    animateSecretShelves(dtr);
    const pressed = now - elevPressedAt < 4000;
    elevBtnMat.emissiveIntensity = pressed ? 2.6 : 0.25;
    indicatorMat.emissiveIntensity = pressed && Math.random() < 0.25 ? 0.15 : 0.9;
    if (lightsDirty) refreshLights();

    // 不調な蛍光灯の明滅（共有マテリアルなので全セル同時）
    const flick = Math.sin(now * 0.013) > 0.6 || Math.random() < 0.04 ? 0.15 : 1;
    const blackout = isBlackout();
    for (const [bn, m] of biomeMats) {
      const k = blackout ? 0 : bn === "warehouse" ? 1 : pp;
      m.lightOff.emissiveIntensity = blackout ? 0 : 0.03;
      const pk = k * (BIOMES[bn]?.panelK ?? 1);
      m.lightBad.emissiveIntensity = PANEL_EMISSIVE * flick * pk;
      m.light.emissiveIntensity = PANEL_EMISSIVE * pk;
      m.lightDim.emissiveIntensity = PANEL_EMISSIVE * 0.32 * pk;
    }
    lightPool.forEach((pl, i) => {
      const L = activeLights[i];
      if (L) pl.intensity = blackout ? 0 : 11 * (L.k ?? 1) * (BIOMES[L.biome]?.lightK ?? 1) * (L.bad ? flick : 1) * lightPower(L, now);
    });

    // 右クリック ズーム（縦画角を滑らかに切り替える）
    const target = document.body.classList.contains("is-zooming") ? FOV_ZOOM_DEG : FOV_DEG;
    const fov = camera.fov + (target - camera.fov) * 0.2;
    if (Math.abs(fov - camera.fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }

    // プール＋地下貯水池：波動シミュレーションを進め、水面の鏡像を描く（ほかのエリアでは止める）
    const wasActive = wave.active;
    wave.active = poolCells.size > 0;
    if (wave.active) {
      if (!wasActive) clearWave();
      stepWave(dtr, camera.position.x, camera.position.z);
      waterUniforms.uTime.value = now / 1000;
      renderMirror();
    }

    renderer.info.reset();
    composer.render();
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

  // エリアの入れ替え：展開中のセルをすべて外し、扉の状態も忘れる（新しいエリアの同じ座標に持ち越さない）
  function clearWave() {
    if (waveRT) for (const rt of waveRT) { renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); }
    renderer.setRenderTarget(null);
    wave.pending.length = 0;
    wave.events.forEach((e) => e.set(0, 0, -100, 0));
    wave.maskDirty = true;
  }
  function resetWorld() {
    hideSlideTube();
    clearWakeBed();
    for (const key of [...mounted.keys()]) unmountCell(key);
    doorOpen.clear();
    hdoorOpen.clear();
    hdoorsMounted.clear();
    elevOpen.clear();
    elevMounted.clear();
    liftDoors.length = 0;
    currentBiome = "";
  }
  function setLightSwitch(on) { switchOn = on; }

  return {
    mountCell, unmountCell, remountCell, blocked, interactPoint, setCamera, setFloorView, setBiome, setDogMode, setEntity, render,
    setVisualList, setExposure, setQuality, toggleDoor, isDoorOpen: (k) => !!doorOpen.get(k),
    setPower, setLightSwitch, setGravityQuat, setWeatherFog, setElevatorDoor, openLiftNear,
    liftDoorInfo: () => liftDoors.filter((e) => e.holder.parent?.parent).map((e) => { const p = e.holder.getWorldPosition(new THREE.Vector3()); return { x: Math.round(p.x / PX), z: Math.round(p.z / PX), k: +e.k.toFixed(2), open: e.open }; }), isElevatorOpen: (k) => (elevMounted.get(k)?.k ?? 0) > 0.92,
    elevatorInfo: () => [...elevMounted].map(([k, e]) => ({ key: k, k: +e.k.toFixed(3), open: !!elevOpen.get(k), solidOff: !!e.solid.off })),
    setElevatorFloor, setPlateText, resetWorld, placeWakeBed, rectFree, shelfInfo,
    // 検査用：融合体の読み込み状態と見た目、目覚めのベッド
    entityInfo: () => {
      let meshes = 0, eyes = 0;
      entity.traverse((o) => {
        if (!o.isMesh) return;
        meshes++;
        // 旧仮モデルの「黄色く光る目」（自発光・黄色の球）が残っていないか
        const m = o.material;
        if (o.geometry?.type === "SphereGeometry" || (m?.isMeshBasicMaterial && m.color?.getHex() === 0xfef08a)) eyes++;
      });
      const box = entityModel ? new THREE.Box3().setFromObject(entityModel) : null;
      return { loaded: entityLoaded, visible: entity.visible, meshes, eyes, dogPlane: !!dogPlane?.visible,
        anim: entityAnimState, clips: Object.keys(entityClips), rotY: +entity.rotation.y.toFixed(3),
        pos: entity.position.toArray(), size: box ? box.getSize(new THREE.Vector3()).toArray().map((v) => +v.toFixed(2)) : null,
        minY: box ? +box.min.y.toFixed(3) : null, bedSource: instancers.bed.source(),
        wakeBed: wakeBed ? { x: wakeBed.anchor.position.x / PX, z: wakeBed.anchor.position.z / PX, ry: wakeBed.anchor.rotation.y } : null };
    },
    pressElevator() { elevPressedAt = performance.now(); },
    openHDoor, setWeather, setRainCover,
    mountPlainChunk, unmountPlainChunk, openPlainGate, plainInfo, setPlainTime, openSecretShelf,
    secretShelfInfo: () => [...secretShelves.entries()].map(([k, s]) => ({ key: k, k: +s.k.toFixed(2), rotY: +s.pivot.rotation.y.toFixed(3) })),
    // 検証用：車の描画だけを止める（swiftshader で歩行の検証を速くする。当たり判定はサーバーの箱なので変わらない）
    debugCars(v) { for (const k of ["car_sedan", "car_dented", "car_van"]) instancers[k].setVisible(v); },
    parkInfo: () => {
      const sum = { cars: 0, mirrorCars: 0, how: {}, glass: 0, signals: 0, full: 0 };
      for (const st of pkCellStats.values()) {
        for (const k of ["cars", "mirrorCars", "glass", "signals", "full"]) sum[k] += st[k];
        for (const [h, v] of Object.entries(st.how)) sum.how[h] = (sum.how[h] || 0) + v;
      }
      const inst = Object.fromEntries(["car_sedan", "car_dented", "car_van"].map((k) => [k, instancers[k].count()]));
      const src = Object.fromEntries(["car_sedan", "car_dented", "car_van"].map((k) => [k, instancers[k].source()]));
      return { ...sum, inst, src, signal: signalState, rain: { level: rainLevel, visible: rain.visible, shown: rainShown, wet: wetOn, roughness: matsFor("parking").floor.roughness } };
    },
    hospInfo: () => ({ beds: instancers.bed.count(), bedSource: instancers.bed.source(), hdoors: hdoorsMounted.size, open: [...hdoorOpen],
      openAngles: [...hdoorsMounted].map(([i, d]) => [i, +d.angle.toFixed(2)]) }),
    waveDrop, waveProbe, showSlideTube, hideSlideTube, startEndingBook, stopEndingBook, endingBookInfo,
    waveInfo: () => ({ mode: wave.mode, active: wave.active, floatRT: waveFloat, n: WAVE_N, size: WAVE_SIZE, hz: WAVE_HZ, steps: wave.steps, drops: wave.drops,
      maskWater: wave.maskWater, recenters: wave.recenters, origin: wave.origin.toArray(), mirror: mirror.on, mirrorRenders: mirror.renders, poolCells: poolCells.size }),
    rendererInfo: () => ({ powerPreference: renderer.getContext().getContextAttributes()?.powerPreference ?? null, fogNear: scene.fog.near, fogFar: scene.fog.far,
      cam: camera.position.toArray(), quat: camera.quaternion.toArray(),
      // 7 API の画像・本：置いた数（読み込み中のセル）と、画像の枠のマテリアルを使うシーン内のメッシュ数
      visualProps: [...mounted.values()].reduce((n, b) => n + (b.vis || 0) + (b.upper?.vis || 0), 0),
      visualMeshes: (() => { const set = new Set(paintingMats); let n = 0; scene.traverse((o) => { if (o.isMesh && set.has(o.material)) n++; }); return n; })() }),
    qualityState: () => ({ quality, autoStage, dpr: renderer.getPixelRatio(), bloom: bloomPass.enabled, fps: +fpsAvg.toFixed(1) }),
    three: {
      scene, camera, renderer, composer, bloomPass, sceneInfo: () => sceneInfo, artState, vendingCount: () => instancers.vending.count(),
      currentBiome: () => currentBiome, skyVisible: () => sky.visible,
      furnitureCount: () => Object.fromEntries(Object.entries(instancers).map(([k, v]) => [k, v.count()])),
      furnitureSource: () => Object.fromEntries(Object.entries(instancers).map(([k, v]) => [k, v.source()])),
    },
  };
}
