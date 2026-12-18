/**
 * 補助用 JS（描画は three_world.js、セルの生成は PHP）：
 * - 導入ムービー（暗転カットなし・自動）：真っ暗な地下倉庫 → 鉄扉をくぐる → 背後で扉が閉まって壁になる →
 *   暗闇で照明のスイッチを押す → 振り返った瞬間に蛍光灯が近い順に一斉に点き、そのまま操作がプレイヤーに渡る
 * - プレイ中の表示は中央の点と [E] の案内だけ。スタミナ切れは足が遅くなるのと画面の隅の脈打つ暗がりだけ。懐中電灯は無い
 * - ESC で一時停止メニュー（探索に戻る / 設定：マウス感度・カメラの揺れ・画質・音量・規制モード / 探索を終える）
 * - エリア：Level 0（固定のスタート）から、エレベーター（▲ だけ。表示は上がっていくのに地下へ降りている）・
 *   床の穴・融合体に捕まる、でランダムな別のエリアへ。穴と捕獲は暗転 → 目覚めの演出
 * - 無限図書館の本：青空文庫（api_book.php）・テスターの観測記録（api_log.php）。生成り紙の見開き、[E] / ESC で閉じる
 *   図書館の壁はすべて本棚で、どの壁に向かっても [E] で青空文庫を 1 冊抜き出せる（shelfWallAhead）。床の開いた本も [E] で読む
 * - 観測記録：滞在時間・移動距離・疾走回数・異常区画での立ち止まり・融合体との接触・終了状態を自動で送る
 *   （定期送信＋タブを閉じたとき sendBeacon）。フリーテキストは無い
 * - 階段だけの吹き抜け：上っても下りても同じ踊り場に戻される
 */
import * as THREE from "three";
import { createWorld, STAIR } from "./three_world.js";

(function () {
  const boot = JSON.parse(document.getElementById("boot-data")?.textContent || "{}");
  const viewport = document.getElementById("viewport");
  const dangerPulse = document.getElementById("danger-pulse");
  const interactPrompt = document.getElementById("interact-prompt");
  const blackout = document.getElementById("blackout");
  const eyelids = document.getElementById("eyelids");
  const caption = document.getElementById("op-caption");

  const CELL_SIZE = boot.cellSize || 340;
  const CS = CELL_SIZE;
  // シードはプレイごとにランダム（index.php が毎回作る。無ければここで作る）
  const SEED = boot.seed || 1 + Math.floor(Math.random() * 999999);
  const IS_REAL_DAY = boot.isRealDay ? 1 : 0;
  // 確定の全 6 エリア：Level 0（lobby、固定スタート）＋遷移先 5 つ。旧 dreamcore・culdesac は plain に統合
  const AREAS = ["library", "pool", "hospital", "parking", "plain"];
  const LEGACY_AREA = { dreamcore: "plain", culdesac: "plain" };
  const AREA_NAME = {
    lobby: "Level 0（ロビー）", library: "無限図書館", pool: "プール／地下貯水池", hospital: "歪な病院",
    parking: "深夜の無人駐車場", plain: "明るい独立家屋の通り",
  };
  // 蛍光灯の唸りの大きさ（エリアごと。明るい平野は唸りなし）
  const HUM = { lobby: 1, warehouse: 0.5, library: 0.35, pool: 0.6, reservoir: 0.3, hospital: 0.8, parking: 0.22, plain: 0, cab: 0.7 };

  // ---- セルのキャッシュと 13×13 の描画範囲 ----
  const cellMap = new Map();
  const VIEW_RADIUS = 10;   // 21×21 セル。maze.php の VIEW_RADIUS_CELLS と揃える
  const fetchedArea = new Set();
  const mountedCells = new Set();
  let lastChunkKey = "";
  let fetchingChunk = false;
  let area = "lobby";
  let areaGen = 0;            // エリアを入れ替えるたびに増やす（古いチャンクの応答を捨てる）

  // ---- プレイヤー ----
  // phase：intro（導入ムービー）/ play / ride（エレベーターで移動中）/ fall・caught（暗転まで）/ wake（目覚め）/ ended
  let phase = "intro";
  let camX = CS * 0.5, camZ = CS * 2.6, camYaw = 0, camPitch = 0;
  let stepPhase = 0, stamina = 100, exhausted = false, sprinting = false;
  let paused = false, pausedAt = 0, modalOpen = false, bookOpen = false;
  let bobAmp = 0, eyeDrop = 0, stairRise = 0, fatigueLevel = 0;
  // 2 層ブロック：足元の高さ（cm）。1 階 0・2 階 FLOOR_H、階段の上は進み具合で連続に変わる
  let posY = 0, velY = 0, airborne = false, landDip = 0;
  let dogMode = false, dragging = false;
  const keys = new Set();
  let sealState = 0;          // 0：倉庫側 / 1：扉が閉まった / 2：壁になった
  let playStartedAt = 0;      // 敵の出現タイマーの起点（Level 0 の照明が点いた時刻・エリアに着いた時刻）
  let levelPowered = false;   // Level 0 の照明のスイッチが入ったか（別エリアに着いた時点でも true）

  // ---- エンティティ（融合体）：壁の当たりありで通路を徘徊し、見えたときだけ追う（歩き 500 より少し速く、走り 780 より遅い） ----
  // goal：徘徊で向かっている隣のマス / from：直前にいたマス（引き返しにくくする）/ path：追跡・捜索の経路（マスの列）
  // heading：体の向き（rad。three_world の rotation.y と同じ atan2(dx, dz)）/ anim：Idle・Walk・Attack
  const entity = { active: false, x: 0, z: 0, chasing: false, lastSeen: null, lostAt: 0,
    goal: null, cur: null, from: null, path: null, pathAt: 0, waitUntil: 0, stuckT: 0, heading: 0, anim: "Idle", clock: 0 };
  const ENTITY_SPAWN_MS = 5000;
  const ENTITY_SPAWN_CELLS = 4;      // 視界の外の 4〜5 マス先に湧く（旧 6）
  // 追跡・捜索は 3.5% 落とした値（545 / 330 → 526 / 318）。徘徊は出会いやすさのため 230（リーシュ・寄せと合わせて）
  const ENTITY_SPEED_CHASE = 526;
  const ENTITY_SPEED_ROAM = 320;     // プレイヤーの探索に追いつける巡回の速さ（164 → 230 → 320）
  const ENTITY_ANIM_BASE = 164;      // Walk のモーション 1 倍速に合う移動の速さ（再生速度 = speed / これ）
  const ENTITY_SPEED_SEARCH = 318;
  const ENTITY_GIVEUP_MS = 3500;
  const ENTITY_DETECT = 1600;        // 視認できる距離（廊下の向こう約 16m。700 → 1200 → 1600）
  // リーシュ：徘徊中にプレイヤーから LEASH マス以上離れたら、視界の外の 4〜5 マス先（なるべく前方の角の先）へ静かに置き直す
  const ENTITY_LEASH_CELLS = 8;
  // 定期巡回：見つけていない状態が 8〜10 秒続いたら、その時点のプレイヤー付近の通れるマスへ entPath（壁を避ける経路）で通路沿いに向かう。
  // 着いたら（または途中で視認したら）通常の徘徊／追跡に戻り、次の巡回はまた 8〜10 秒後（常に追い続けるホーミングではない）
  const ENTITY_PATROL_MS = [8000, 10000];
  const ENTITY_DANGER_DIST = 1200;   // 画面の縁の脈動が出始める距離（旧 800）
  const ENTITY_FOV = 1.48;           // 視認できる前方の半角（rad、約 85°。旧 75°）
  const ENTITY_NEAR = 330;           // この距離以内は向きに関係なく気づく（旧 2.2m。背後に張り付かれにくい）
  // 融合体を出さないエリア：駐車場（5 層のデッキが重なり幅も狭い。AI は 1 層の平面しか歩けない）・平野（通りの中も含めて）
  const ENTITY_OFF_AREAS = new Set(["parking", "plain"]);

  const INTERACT_RANGE = 120;
  const PITCH_MAX = 78;              // 視線の上下（°）。真上・真下の手前まで見上げ・見下ろしできる
  const VENDING_MAX_CANS = 2;
  const vendingDispensed = new Map();

  // ---- 観測記録（自動。api_log.php） ----
  const obsId = (() => {
    const a = new Uint8Array(12);
    (window.crypto || {}).getRandomValues?.(a);
    return [...a].map((b) => b.toString(16).padStart(2, "0")).join("") || Math.random().toString(16).slice(2).padEnd(24, "0");
  })();
  const obs = { t: 0, dist: 0, sprints: 0, stops: 0, contacts: 0, falls: 0, rides: 0, areas: new Set(["lobby"]), status: "observing" };
  let stillFor = 0, stopCounted = false;

  // ---- 階（エレベーターの表示は上がっていくが、実際は地下へ降りている） ----
  let indicatorNum = 1;       // かごの表示（1F → 2F → …）
  let basement = 0;           // 本当の深さ（B?F）

  // ---- 設定（localStorage） ----
  const SETTINGS_KEY = "liminal.settings";
  const SENS_DEFAULT = 0.22;
  const settings = { sens: SENS_DEFAULT, bob: true, quality: "auto", volume: 0.6, dog: false };
  try { Object.assign(settings, JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}")); } catch (e) {}
  const saveSettings = () => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) {} };

  // ---- 描画レイヤー ----
  const world = createWorld({
    container: viewport, cellSize: CS, models: Array.isArray(boot.models) ? boot.models : null,
    // 犬の写真も同一オリジンのプロキシ経由（失敗してもコンソールにエラーを出さない）
    dogUrl: boot.ctx?.dog?.ok ? `api_visuals.php?u=${encodeURIComponent(boot.ctx.dog.url)}` : "",
  });
  world.setQuality(settings.quality);
  // 屋外エリアの霧・駐車場の雨と濡れたアスファルトを実際の天気（Open-Meteo）に合わせる
  let weatherSky = boot.ctx?.weather?.sky || "clear", weatherWind = +(boot.ctx?.weather?.wind ?? 0);
  world.setWeather(weatherSky, weatherWind);
  world.setPower(false);     // Level 0 の照明は導入ムービーのスイッチまで消えている
  // 屋内の額縁・掲示板・モニターの写真（5 種の API の共通プール）
  // 一覧が取れなければ（API の全滅・通信エラー）全枠を文字化けにする
  fetch("api_visuals.php?list=1")
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => world.setVisualList(d?.items || []))
    .catch(() => world.setVisualList([]));

  // ---- セルの登録・描画範囲 ----
  // 導入ムービーの照明スイッチ（Level 0 側、鉄扉の横）と、閉まった鉄扉を壁にする差し替え
  function sealPatch(c) {
    if (!c || c.area !== "lobby") return c;
    if (c.gx === 0 && c.gz === -1) {
      c.lightSwitch = "S";
      // スイッチは導入ムービーの終わりに自動で押される（[E] の対象にはしない）
      c.interact = null;
    }
    if (sealState < 2) return c;
    if (c.gx === 0 && c.gz === 0) {
      c.walls.N = true;
      if (c.edges) delete c.edges.N;
      if (c.steps) delete c.steps.N;
      c.interact = null;
    }
    if (c.gx === 0 && c.gz === -1) c.walls.S = true;
    return c;
  }
  function registerCells(cells) {
    for (const c of cells || []) cellMap.set(`${c.gx},${c.gz}`, sealPatch(c));
  }
  function markFetched(cx, cz, r) {
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) fetchedArea.add(`${cx + dx},${cz + dz}`);
  }
  function updateVisibleChunks(cx, cz) {
    const needed = new Set();
    for (let dz = -VIEW_RADIUS; dz <= VIEW_RADIUS; dz++) {
      for (let dx = -VIEW_RADIUS; dx <= VIEW_RADIUS; dx++) {
        const key = `${cx + dx},${cz + dz}`;
        if (!cellMap.has(key)) continue;
        needed.add(key);
        if (!mountedCells.has(key)) { world.mountCell(cellMap.get(key)); mountedCells.add(key); }
      }
    }
    for (const key of mountedCells) {
      if (!needed.has(key)) { world.unmountCell(key); mountedCells.delete(key); }
    }
  }
  async function fetchChunk(forArea, cx, cz) {
    const res = await fetch(`api_chunk.php?seed=${SEED}&cx=${cx}&cz=${cz}&radius=${VIEW_RADIUS}&day=${IS_REAL_DAY}&area=${forArea}`);
    const data = await res.json();
    return data && data.ok ? data.cells : null;
  }
  async function ensureChunkAround(cx, cz) {
    const key = `${cx},${cz}`;
    if (key === lastChunkKey || fetchingChunk) return;
    lastChunkKey = key;
    updateVisibleChunks(cx, cz);
    let missing = false;
    for (let dz = -VIEW_RADIUS; dz <= VIEW_RADIUS && !missing; dz++) {
      for (let dx = -VIEW_RADIUS; dx <= VIEW_RADIUS; dx++) {
        if (!fetchedArea.has(`${cx + dx},${cz + dz}`)) { missing = true; break; }
      }
    }
    if (!missing) return;
    fetchingChunk = true;
    const gen = areaGen;
    try {
      const cells = await fetchChunk(area, cx, cz);
      if (cells && gen === areaGen) {
        registerCells(cells);
        markFetched(cx, cz, VIEW_RADIUS);
        updateVisibleChunks(cx, cz);
      }
    } catch (e) {
      // オフライン時は既存キャッシュで継続
    } finally {
      fetchingChunk = false;
      if (gen !== areaGen) lastChunkKey = "";
    }
  }
  registerCells(boot.cells);
  markFetched(0, 0, boot.viewRadius || VIEW_RADIUS);
  updateVisibleChunks(0, 0);

  // ---- 当たり判定 ----
  const cellAt = (x = camX, z = camZ) => cellMap.get(`${Math.floor(x / CS)},${Math.floor(z / CS)}`) || null;

  // 2 階建ての棟（1 階 / 2 階）。足元が UPPER_Y 以上なら 2 階の壁・家具で判定する
  const FLOOR_H = 360;               // 2 階の床の高さ（cm）。layout.php の FLOOR_H と揃える
  const UPPER_Y = FLOOR_H - 60;
  const STEP = 45;                   // 段差として上り下りできる高さ（cm）
  // プール＋地下貯水池：床の高さ c.floorY（cm、水面 0）。プールの縁・中段から上れる段差は 100cm まで（pool_map.php の POOL_CLIMB）
  const POOL_CLIMB = 100;
  const DRAIN_WARP_Y = -400;         // 排水縦穴（-9m）をここまで落ちたら別エリアへ
  const wetAt = (c) => !!c?.water && (c.floorY ?? 0) < 0;
  const OPP = { N: "S", S: "N", W: "E", E: "W" };
  const ALL_WALLS = { N: true, S: true, W: true, E: true };
  // 階段のセル上の段の高さ（cm）。階段室は壁から壁までが段。
  // 見た目は 1 セル 12 段（1 段 = fh / 24。踏面の上端は (k + 1) 段分）なので、斜面を半段持ち上げて
  // 足元と踏面のずれを 0〜1 段（めり込み）から ±半段に揃える。踊り場（fh）より上には出さない
  const STAIR_STEPS = 12;
  function stairAt(c, x, z) {
    const s = c.stair, fh = c.up?.floorH || FLOOR_H;
    const lx = x - c.gx * CS, lz = z - c.gz * CS;
    let t;
    if (s.dir === "N") t = 1 - lz / CS;
    else if (s.dir === "S") t = lz / CS;
    else if (s.dir === "W") t = 1 - lx / CS;
    else t = lx / CS;
    t = Math.min(1, Math.max(0, t));
    return Math.min(fh, ((s.part + t) * fh) / 2 + fh / (4 * STAIR_STEPS));
  }
  // 2 階の高さでの壁：2 階の床のセルはそのセルの 2 階の壁。階段室は上る向き（2 段目は踊り場、1 段目は 2 段目）と、
  // 2 段目の後ろ（1 段目）だけ開いている。棟の外は全部壁
  function upperWalls(c) {
    const u = c.up;
    if (u?.kind === "floor") return u.walls;
    if (u?.kind === "shaft" && c.stair) {
      const out = { ...ALL_WALLS, [c.stair.dir]: false };
      if (c.stair.part === 1) out[OPP[c.stair.dir]] = false;
      return out;
    }
    return ALL_WALLS;
  }
  const wallsOf = (c, upper) => (upper ? upperWalls(c) : c.walls);
  // 無限図書館の本棚の壁：視線の先（正面 ±60°）SHELF_REACH 以内に今いるセルの壁があれば、そのセルのキー
  const SHELF_WALL = { kind: "book", label: "[E] 棚から本を抜き出す" };
  const SHELF_REACH = 105;
  function shelfWallAhead() {
    if (area !== "library" || gravMode) return "";
    const c = cellAt();
    if (!c || c.biome !== "library") return "";
    const upper = posY >= UPPER_Y;
    if (upper && c.up?.kind !== "floor") return "";
    if (!upper && posY > 150) return "";   // 階段の途中
    const W = wallsOf(c, upper);
    const rad = (camYaw * Math.PI) / 180, fx = Math.sin(rad), fz = -Math.cos(rad);
    const lx = camX - c.gx * CS, lz = camZ - c.gz * CS;
    let d = Infinity;
    if (W.N && fz < -0.5) d = Math.min(d, lz / -fz);
    if (W.S && fz > 0.5) d = Math.min(d, (CS - lz) / fz);
    if (W.W && fx < -0.5) d = Math.min(d, lx / -fx);
    if (W.E && fx > 0.5) d = Math.min(d, (CS - lx) / fx);
    return d <= SHELF_REACH ? `${c.gx},${c.gz}` : "";
  }
  // 足元の床の高さ（cm）：1 階の床・2 階の床（今の高さから届く場合だけ）・階段の段
  function groundAt(x, z, y) {
    const c = cellAt(x, z);
    if (!c) return 0;
    let g = c.floorY ?? 0;
    if (c.up?.kind === "floor" && y >= (c.up.floorH || FLOOR_H) - STEP) g = c.up.floorH || FLOOR_H;
    if (c.stair) {
      const hs = stairAt(c, x, z);
      if (hs <= y + STEP) g = Math.max(g, hs);
    }
    return g;
  }
  function canStand(x, z, y = posY) {
    const gx = Math.floor(x / CS), gz = Math.floor(z / CS);
    const cell = cellMap.get(`${gx},${gz}`);
    if (!cell) return false;
    const upper = y >= UPPER_Y;
    if (world.blocked(x, z, upper ? 1 : 0)) return false;
    // 階段：今の足元から上れる高さの段まで（階段室の両側は壁）
    if (cell.stair && stairAt(cell, x, z) > y + STEP) return false;
    if (upper && !cell.up) return false;
    // プール：今の足元から POOL_CLIMB より高い床（深水 → デッキなど）には上がれない
    if (!upper && cell.floorY !== undefined && cell.floorY > y + POOL_CLIMB) return false;
    const W = wallsOf(cell, upper);
    const margin = 52;
    const lx = x - gx * CS, lz = z - gz * CS;
    if (W.N && lz < margin) return false;
    if (W.S && lz > CS - margin) return false;
    if (W.W && lx < margin) return false;
    if (W.E && lx > CS - margin) return false;
    const nearN = lz < margin, nearS = lz > CS - margin, nearW = lx < margin, nearE = lx > CS - margin;
    const wallAt = (dx, dz, side) => {
      const n = cellMap.get(`${gx + dx},${gz + dz}`);
      return n ? wallsOf(n, upper)[side] : undefined;
    };
    const corner = (dx, dz, sx, sz) => !cellMap.has(`${gx + dx},${gz + dz}`)
      || wallAt(dx, 0, sz) || wallAt(0, dz, sx) || wallAt(dx, dz, sz === "N" ? "S" : "N") || wallAt(dx, dz, sx === "W" ? "E" : "W");
    if (nearN && nearW && corner(-1, -1, "W", "N")) return false;
    if (nearN && nearE && corner(1, -1, "E", "N")) return false;
    if (nearS && nearW && corner(-1, 1, "W", "S")) return false;
    if (nearS && nearE && corner(1, 1, "E", "S")) return false;
    return true;
  }

  // ---- [E] の対象 ----
  let activeInteract = null, activeInteractKey = "";
  const vendingLeft = (key) => VENDING_MAX_CANS - (vendingDispensed.get(key) || 0);
  function interactLabel(it, key) {
    if (it.kind === "vending") return vendingLeft(key) > 0 ? "[E] 売切ランプの点いたボタンを押す" : "……もう何も出てこない";
    if (it.kind === "door" || it.kind === "door_fake") return world.isDoorOpen(key) ? "[E] 扉を閉める" : "[E] 扉を開ける";
    if (it.kind === "steel_door") return world.isDoorOpen(key) ? "" : it.label;
    if (it.kind === "elevator") return elevCalled ? "" : it.label;
    if (it.kind === "roof_lift" || it.kind === "plain_lift") return liftCalling ? "" : it.label;
    if (it.kind === "elevator_in") return phase === "ride" ? "" : it.label;
    return it.label;
  }
  let promptMsg = "", promptMsgUntil = 0;
  function flashPrompt(text, ms = 3200) { promptMsg = text; promptMsgUntil = performance.now() + ms; }

  // 低い壁穴（crawl）に近づくと屈む量（m）
  function crawlDropTarget() {
    const gx = Math.floor(camX / CS), gz = Math.floor(camZ / CS);
    const lx = camX - gx * CS, lz = camZ - gz * CS;
    const cell = cellMap.get(`${gx},${gz}`);
    const sides = [["N", lz, lx, 0, -1, "S"], ["S", CS - lz, lx, 0, 1, "N"], ["W", lx, lz, -1, 0, "E"], ["E", CS - lx, lz, 1, 0, "W"]];
    for (const [dir, d, along, dx, dz, opp] of sides) {
      if (d > 100 || Math.abs(along - CS / 2) > 75) continue;
      if (cell?.edges?.[dir] === "crawl" || cellMap.get(`${gx + dx},${gz + dz}`)?.edges?.[opp] === "crawl") {
        return 0.7 * Math.min(1, Math.max(0, (100 - d) / 55));
      }
    }
    return 0;
  }

  // 階段だけの吹き抜け：上り階段（西半分）・下り階段（東半分）の上にいると目の高さが変わる。
  // 上り切る／下り切る直前でまばたき 1 回 → 同じ踊り場（入口）に戻される
  function stairState() {
    const cell = cellAt();
    if (!cell?.props?.includes("stairwell")) return null;
    const ux = (camX - (cell.gx + 0.5) * CS) / 100, uz = (camZ - (cell.gz + 0.5) * CS) / 100;
    const half = STAIR.run / 2;
    if (Math.abs(uz) > half) return { rise: 0 };
    if (ux > STAIR.ux0 && ux < STAIR.ux1) {
      const k = (half - uz) / STAIR.run;           // 南端 0 → 北端 1
      return { rise: k * STAIR.rise, k, up: true, cell };
    }
    if (ux > STAIR.wx0 && ux < STAIR.wx1) {
      const k = (uz + half) / STAIR.run;           // 北端 0 → 南端 1
      return { rise: -k * STAIR.rise, k, up: false, cell };
    }
    return { rise: 0 };
  }
  let stairBlinkAt = 0;
  function updateStairs() {
    const st = stairState();
    const target = st ? st.rise : 0;
    stairRise += (target - stairRise) * 0.35;
    if (st?.k > 0.7 && performance.now() - stairBlinkAt > 1200) {
      stairBlinkAt = performance.now();
      blink(260);
      const c = st.cell, half = STAIR.run / 2;
      const ux = st.up ? (STAIR.ux0 + STAIR.ux1) / 2 : (STAIR.wx0 + STAIR.wx1) / 2;
      const uz = st.up ? half + 0.05 : -half - 0.05;
      camX = (c.gx + 0.5) * CS + ux * 100;
      camZ = (c.gz + 0.5) * CS + uz * 100;
      stairRise = 0;
      playStep(0.5);
    }
  }

  // ---- ウォータースライダー（プール＋地下貯水池） ----
  // 経路（m の点列）に沿って滑る。速さは傾きで増減（3.5〜13 m/s）、A/D で樋の中を左右に寄れる・W/S で少しだけ加減速。
  // 終点で経路の外へ放り出され、重力で深水へ着水（大きな波紋・水しぶき）。暗闇のドロップは経路全体を閉じた管で覆う
  const SLIDE_CURVE = { kind: "slide", label: "[E] 湾曲スライダーで滑り降りる" };
  const SLIDE_DROP = { kind: "slide", label: "[E] 暗闇のスライダーへ飛び込む" };
  const SLIDE_VOID = { kind: "slide", label: "[E] 底の見えない穴へ続くスライダーで滑る" };
  let slideRide = null;      // { id, pts, cum, total, s, v, lat, dark }
  function startSlide(sl) {
    if (!sl || slideRide || phase !== "play") return;
    const pts = sl.path.map(([x, y, z]) => ({ x: x * 100, y: y * 100, z: z * 100 }));
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z));
    slideRide = { id: sl.id, pts, cum, total: cum[cum.length - 1], s: 0, v: sl.id === "c1" ? 900 : 300, lat: 0, dark: sl.id === "drop", t0: performance.now() };
    // 駐車場の C1 風の高架：バンク（カメラを傾ける）・トンネルの始まり。入ったら最後まで降りられない
    if (sl.id === "c1") { slideRide.bank = sl.bank || []; slideRide.tubeAt = slideRide.cum[sl.tube] ?? slideRide.total; slideRide.c1 = true; slideRide.maxBank = 0; }
    if (slideRide.dark) world.showSlideTube(sl.path.slice(0, sl.tube || sl.path.length));
    slideRide.tubeEnd = sl.tube ? slideRide.cum[sl.tube - 1] : slideRide.total;
    keys.clear();
    velY = 0; airborne = false;
    playSplash(0.25);
  }
  function slideAt(s) {
    const R = slideRide, P = R.pts;
    let i = 1;
    while (i < P.length - 1 && R.cum[i] < s) i++;
    const seg = R.cum[i] - R.cum[i - 1] || 1, t = Math.min(1, Math.max(0, (s - R.cum[i - 1]) / seg));
    const a = P[i - 1], b = P[i];
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t, dx: (b.x - a.x) / seg, dy: (b.y - a.y) / seg, dz: (b.z - a.z) / seg };
  }
  const _bankAxis = new THREE.Vector3(), _bankQ = new THREE.Quaternion();
  function updateSlide(dt, f, side) {
    const R = slideRide;
    const p0 = slideAt(R.s);
    // 傾き（下りの sin）で加速、摩擦で減速。W/S で ±150cm/s²
    if (R.c1) R.v = Math.min(2300, Math.max(900, R.v + (980 * Math.max(-0.2, -p0.dy) - 60 + f * 220) * dt));
    else R.v = Math.min(1300, Math.max(R.dark ? 750 : 350, R.v + (980 * Math.max(-0.2, -p0.dy) - 120 + f * 150) * dt));
    R.s = Math.min(R.total, R.s + R.v * dt);
    R.lat = Math.max(-22, Math.min(22, R.lat + side * 60 * dt - R.lat * 1.5 * dt));
    const p = slideAt(R.s);
    const hl = Math.hypot(p.dx, p.dz) || 1;
    const yaw = (Math.atan2(p.dx / hl, -p.dz / hl) * 180) / Math.PI;
    let dy = (((yaw - camYaw) % 360) + 540) % 360 - 180;
    camYaw = (camYaw + dy * Math.min(1, dt * 6) + 360) % 360;
    camPitch += (Math.max(-35, Math.min(5, (Math.atan2(p.dy, hl) * 180) / Math.PI * 0.8)) - camPitch) * Math.min(1, dt * 4);
    const rad = (camYaw * Math.PI) / 180;
    camX = p.x + Math.cos(rad) * R.lat;
    camZ = p.z + Math.sin(rad) * R.lat;
    posY = p.y - 10;
    if (!R.c1) eyeDrop += (0.85 - eyeDrop) * Math.min(1, dt * 6);    // 座った姿勢
    stepPhase += dt * 4;
    if (R.dark && R.s >= R.tubeEnd) world.hideSlideTube();   // 管を抜けたら外が見える
    if (R.c1) {
      // バンク：進行方向のまわりに視界を傾ける（右が下がる向きが正）。トンネルに入ったら暗闇へ落ちて別エリア
      let i = 1;
      while (i < R.pts.length - 1 && R.cum[i] < R.s) i++;
      const t = Math.min(1, Math.max(0, (R.s - R.cum[i - 1]) / ((R.cum[i] - R.cum[i - 1]) || 1)));
      const b = (R.bank[i - 1] ?? 0) * (1 - t) + (R.bank[i] ?? 0) * t;
      R.maxBank = Math.max(R.maxBank, Math.abs(b));
      _bankAxis.set(p.dx, p.dy, p.dz).normalize();
      _bankQ.setFromAxisAngle(_bankAxis, b * 0.85);
      world.setGravityQuat(_bankQ);
      R.inTunnel = R.s >= R.tubeAt;
      eyeDrop += (0.35 - eyeDrop) * Math.min(1, dt * 4);
      if (R.s >= R.total - 0.5) {
        slideRide = null;
        lastSlide = { id: R.id, at: [p.x, p.y, p.z], t: performance.now(), dur: (performance.now() - R.t0) / 1000, maxBankDeg: +(R.maxBank * 180 / Math.PI).toFixed(1) };
        eyeDrop = 0;
        startTransition("fall");
      }
      return true;
    }
    if (R.s >= R.total - 0.5) {
      // 底の見えない穴：水面を割って穴へ落ち、そのまま暗転して別エリアへ
      if (R.id === "void") {
        slideRide = null;
        lastSlide = { id: R.id, at: [p.x, p.y, p.z], t: performance.now(), dur: (performance.now() - R.t0) / 1000 };
        world.waveDrop(p.x, p.z, 0.6, 1.3);
        playSplash(1);
        eyeDrop = 0;
        startTransition("fall");
        return true;
      }
      endSlide(p);
    }
    return true;
  }
  function endSlide(p) {
    const R = slideRide;
    slideRide = null;
    world.hideSlideTube();
    eyeDrop = 0;
    // 放り出される：前へ少し飛び、重力で深水へ。着水点に大きな波紋（周りにも数か所）
    const hl = Math.hypot(p.dx, p.dz) || 1;
    camX = p.x + (p.dx / hl) * 40; camZ = p.z + (p.dz / hl) * 40;
    posY = Math.max(p.y, 20);
    velY = 260; airborne = true;
    world.waveDrop(camX, camZ, 0.6, 1.3);
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2;
      world.waveDrop(camX + Math.cos(a) * 90, camZ + Math.sin(a) * 90, 0.12, 0.4);
    }
    playSplash(1);
    lastSlide = { id: R.id, at: [camX, camZ], t: performance.now(), dur: (performance.now() - R.t0) / 1000 };
  }
  let lastSlide = null;
  const playSplash = (v = 1) => { burst(900 + Math.random() * 300, 0.6, 0.12 * v, 0.005, 0.5 + v * 0.4); burst(260, 0.8, 0.08 * v, 0.01, 0.35); };

  // ---- 水滴と、近くの融合体が起こす波紋 ----
  let dripIn = 0.8, entityRippleIn = 0;
  function updatePoolAmbience(dt) {
    // 天井や配管から定期的に落ちる水滴（周り 10m の水のマス）
    dripIn -= dt;
    if (dripIn <= 0) {
      dripIn = 0.5 + Math.random() * 1.1;
      for (let t = 0; t < 6; t++) {
        const x = camX + (Math.random() - 0.5) * 2000, z = camZ + (Math.random() - 0.5) * 2000;
        const c = cellAt(x, z);
        if (!wetAt(c) || c.drain) continue;
        world.waveDrop(x, z, 0.035 + Math.random() * 0.03, 0.18);
        drips++;
        if (Math.hypot(x - camX, z - camZ) < 700) burst(1500 + Math.random() * 900, 4, 0.02, 0.002, 0.12);
        break;
      }
    }
    // 融合体：視界の外でも、25m 以内で水の中を動いていれば波紋
    entityRippleIn -= dt;
    if (entity.active && entityRippleIn <= 0) {
      entityRippleIn = 0.35;
      const d = Math.hypot(entity.x - camX, entity.z - camZ);
      const ec = cellAt(entity.x, entity.z);
      if (d < 2500 && wetAt(ec) && (entity.x !== entity.px || entity.z !== entity.pz)) {
        world.waveDrop(entity.x, entity.z, 0.07, 0.55);
        entityRipples++;
      }
      entity.px = entity.x; entity.pz = entity.z;
    }
  }
  let drips = 0, entityRipples = 0;

  // ---- ジャンプ・重力 ----
  const GRAVITY = 980;     // 重力加速度（cm/s²）
  const JUMP_V = 390;      // Space で跳ぶ初速（cm/s）。跳び上がる高さ ≒ 78cm
  const HEAD_H = 175;      // 足元から頭のてっぺんまで（cm）。天井に頭が当たったら上昇を止める
  // 頭上の天井の高さ（cm）：2 階にいれば 2 階の天井、1 階はそのセルの天井（2 階のスラブの下）。屋外は無し
  function ceilingAt(x, z, y) {
    const c = cellAt(x, z);
    if (!c || c.outdoor) return Infinity;
    if (y >= UPPER_Y && c.up) return (c.up.floorH || FLOOR_H) + (c.up.wallH || 300);
    return c.wallH || 340;
  }
  // Space：接地しているときだけ跳ぶ（ムービー・タイトル・モーダル・ESC メニュー中は keydown の手前で弾く）
  function jump() {
    if (phase !== "play" || modalOpen || bookOpen || paused) return;
    if (gravityOn()) {
      if (gravGrounded) { velUp = JUMP_V; gravGrounded = false; }
      return;
    }
    if (airborne || velY !== 0) return;
    velY = -JUMP_V;
    airborne = true;
  }

  // 足元の高さの更新：段・2 階の床へは滑らかに。足場が無くなったら重力で落ちる。ジャンプ中（velY < 0）は上昇して頭を天井で止める
  function updateVertical(dt) {
    const g = groundAt(camX, camZ, posY);
    if (posY > g + STEP || velY < 0) {
      airborne = true;
      velY += GRAVITY * dt;
      posY = Math.max(g, posY - velY * dt);
      const ceil = ceilingAt(camX, camZ, posY);
      if (posY + HEAD_H > ceil) { posY = Math.max(g, ceil - HEAD_H); if (velY < 0) velY = 0; }
      // 壁際に落ちたら部屋の内側へ押し出す（着地後に壁の当たり判定へ食い込まないように）
      if (!canStand(camX, camZ, Math.min(posY, UPPER_Y - 1))) {
        const c = cellAt();
        if (c) {
          const tx = (c.gx + 0.5) * CS - camX, tz = (c.gz + 0.5) * CS - camZ, d = Math.hypot(tx, tz) || 1;
          camX += (tx / d) * Math.min(d, 260 * dt);
          camZ += (tz / d) * Math.min(d, 260 * dt);
        }
      }
    }
    if (posY <= g + STEP && velY >= 0) {
      if (airborne) {
        // 着地：膝が沈む。水の中なら水しぶきと波紋（強く落ちるほど大きい）
        const lc = cellAt();
        if (wetAt(lc) && velY > 150) {
          world.waveDrop(camX, camZ, Math.min(0.5, 0.06 + velY / 3000), Math.min(1.2, 0.35 + velY / 2000));
          playSplash(Math.min(1, velY / 900));
        }
        airborne = false;
        if (velY > 450) { landDip = Math.min(0.55, velY / 1600); playStep(1); }
        else if (velY > 250) playStep(0.6);
        velY = 0;
      }
      posY += (g - posY) * Math.min(1, dt * 16);
      if (Math.abs(g - posY) < 0.5) posY = g;
    }
    landDip *= Math.max(0, 1 - dt * 5);
  }

  // ---- 統一 up ベクトルの重力（0° → 90° → 180° を滑らかに回る） ----
  // playerUp：今の体の上方向。targetUp：向かう先。gravityQuat：+Y を playerUp へ回す基底（カメラ = gravityQuat * yaw * pitch）。
  // targetUp が変わると gravityQuat が targetQuat へ一定の角速度で球面補間（rotateTowards）する。
  // 重力が普通（+Y）で止まっている間は従来の床・階段・2 階の判定（updateVertical / canStand）をそのまま使い、
  // それ以外（壁歩き・天井・回転中）は「足元 (camX, posY, camZ) を今のセルの箱（床・天井・壁）に閉じ込める」汎用の判定で動く
  const UP0 = new THREE.Vector3(0, 1, 0);
  const playerUp = new THREE.Vector3(0, 1, 0), targetUp = new THREE.Vector3(0, 1, 0);
  const gravityQuat = new THREE.Quaternion(), targetQuat = new THREE.Quaternion();
  const GRAV_TURN = 2.4;   // 重力の向きが回る最高の速さ（rad/s）
  // 見た目の回転は一定速ではなく、加速して回り、目標の手前で減速する（入口で視界がガクッと回り出す・止まるのを和らげる。90° ≒ 0.9 秒、180° ≒ 1.6 秒）。
  // ねじれの廊下のように目標が少しずつ動くときは、残りの角度に比例した速さで滑らかに追う
  let gravW = 0;               // 今の回転の速さ（rad/s）
  const GRAV_ACC = 6.5;        // 回転の加速度（rad/s²）
  let snapGlide = null;        // 重力ゾーンの snapZ：瞬間移動ではなく 0.3 秒ほどで穴の中央へ寄せる
  let velUp = 0, gravGrounded = false, gravMode = false;
  const gravityOn = () => gravMode;
  const _v = new THREE.Vector3(), _mv = new THREE.Vector3(), _d = new THREE.Quaternion();
  function setGravityUp(x, y, z, axis = null) {
    const n = new THREE.Vector3(x, y, z);
    if (!(n.lengthSq() > 1e-8) || !Number.isFinite(n.x + n.y + n.z)) return false;
    n.normalize();
    // 今の目標から新しい目標への最短回転を積む（向きの基準が飛ばない。180° は垂直な軸で回る。axis があればその軸で 180°）
    if (axis && targetUp.dot(n) < -0.999) _d.setFromAxisAngle(new THREE.Vector3(axis[0], axis[1], axis[2]).normalize(), Math.PI);
    else _d.setFromUnitVectors(targetUp, n);
    targetQuat.premultiply(_d).normalize();
    targetUp.copy(n);
    if (!gravMode) { gravMode = true; velUp = -velY; velY = 0; gravGrounded = !airborne; }
    return true;
  }
  function resetGravity() {
    gravityQuat.identity(); targetQuat.identity();
    gravW = 0; snapGlide = null;
    playerUp.copy(UP0); targetUp.copy(UP0);
    gravMode = false; velUp = 0;
    world.setGravityQuat(gravityQuat);
  }
  // ---- 回転重力中の当たり判定：体を up 沿いの 3 つの球（足・腰・頭、半径 GRAV_R）で近似し、周りのセルの箱（cm）から押し出す ----
  // 箱：セルの床・天井・壁（穴は切り抜く）・段差の垂れ壁・2F の床と壁と手すり（cellBoxes）＋サーバーの hbox（病院の 3F・扉の廊下・ホールの天井・ベッド等）。
  // 押し出しが up 向きなら接地、逆向きなら頭を打った。1 フレームの移動は 15cm 以下の小さな段に分けて、薄い壁や床を抜けないようにする
  const GRAV_R = 34;
  const WALL_T_CM = 8;
  const boxCache = new WeakMap();
  const hospDoorOpen = new Set();   // 開けた扉の廊下の扉（番号）。当たり判定から外す
  function edgeBoxes(out, c, dir, ya, yb, hole, yBase = 0) {
    const x0 = c.gx * CS, z0 = c.gz * CS, x1 = x0 + CS, z1 = z0 + CS, T = WALL_T_CM;
    const strip = (ua, ub, y0, y1) => {
      if (ub - ua < 0.5 || y1 - y0 < 0.5) return;
      if (dir === "N") out.push([x0 + ua, y0, z0, x0 + ub, y1, z0 + T]);
      else if (dir === "S") out.push([x0 + ua, y0, z1 - T, x0 + ub, y1, z1]);
      else if (dir === "W") out.push([x0, y0, z0 + ua, x0 + T, y1, z0 + ub]);
      else out.push([x1 - T, y0, z0 + ua, x1, y1, z0 + ub]);
    };
    if (!hole) { strip(0, CS, ya, yb); return; }
    const ua = CS / 2 + hole[0] * 100, ub = CS / 2 + hole[1] * 100, ha = yBase + hole[2] * 100, hb = yBase + hole[3] * 100;
    strip(0, ua, ya, yb);
    strip(ub, CS, ya, yb);
    strip(ua, ub, ya, ha);
    strip(ua, ub, hb, yb);
  }
  function cellBoxes(c) {
    let out = boxCache.get(c);
    if (out) return out;
    out = [];
    if (!c.hv && !c.outdoor) {
      const x0 = c.gx * CS, z0 = c.gz * CS, x1 = x0 + CS, z1 = z0 + CS;
      const fy = c.floorY ?? 0, wh = c.wallH || 340, FH = c.up?.floorH || FLOOR_H;
      out.push([x0, fy - 40, z0, x1, fy, z1]);
      if (!c.skyOpen) out.push(c.up?.kind === "floor" ? [x0, wh, z0, x1, FH, z1] : [x0, wh, z0, x1, wh + 40, z1]);
      for (const d of ["N", "S", "W", "E"]) {
        if (c.walls?.[d]) edgeBoxes(out, c, d, fy - 40, wh + 40, c.holes?.[d]);
        const nh = c.steps?.[d];
        if (!c.walls?.[d] && nh !== undefined && nh < wh) edgeBoxes(out, c, d, nh, wh + 40);
      }
      const U = c.up;
      if (U?.kind === "floor") {
        const top = FH + (U.wallH || 300);
        for (const d of ["N", "S", "W", "E"]) {
          if (U.walls?.[d]) edgeBoxes(out, c, d, FH, top + 40, U.holes?.[d], FH);
          const r = U.rail?.[d];
          if (r === true) edgeBoxes(out, c, d, FH, FH + 105);
          else if (Array.isArray(r)) edgeBoxes(out, c, d, FH, FH + 105, [r[0], r[1], 0, 1.05], FH);
        }
        if (!U.skyOpen) out.push([x0, top, z0, x1, top + 40, z1]);
      }
    }
    boxCache.set(c, out);
    return out;
  }
  const _boxes = [];
  function gravBoxes() {
    _boxes.length = 0;
    const gx = Math.floor(camX / CS), gz = Math.floor(camZ / CS);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const c = cellMap.get(`${gx + dx},${gz + dz}`);
        if (!c) continue;
        for (const b of cellBoxes(c)) _boxes.push(b);
        for (const h of c.hbox || []) if (h.door === undefined || !hospDoorOpen.has(h.door)) _boxes.push(h.b || prepOBB(h));
      }
    }
    if (area === "plain") plainBoxes(_boxes);
    return _boxes;
  }
  // 回転した箱（駐車場の斜路・傾いたスラブ・車）：中心 o・半分の大きさ h・向き q（cm）。回転行列と外接箱を一度だけ作る
  function prepOBB(h) {
    if (h.m) return h;
    const [x, y, z, w] = h.q;
    h.m = [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
      2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
      2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
    const m = h.m, e = [0, 1, 2].map((r) => Math.abs(m[r * 3]) * h.h[0] + Math.abs(m[r * 3 + 1]) * h.h[1] + Math.abs(m[r * 3 + 2]) * h.h[2]);
    h.bb = [h.o[0] - e[0], h.o[1] - e[1], h.o[2] - e[2], h.o[0] + e[0], h.o[1] + e[1], h.o[2] + e[2]];
    return h;
  }
  function obbPush(sx, sy, sz, h) {
    const bb = h.bb;
    if (sx < bb[0] - GRAV_R || sx > bb[3] + GRAV_R || sy < bb[1] - GRAV_R || sy > bb[4] + GRAV_R || sz < bb[2] - GRAV_R || sz > bb[5] + GRAV_R) return false;
    const m = h.m, rx = sx - h.o[0], ry = sy - h.o[1], rz = sz - h.o[2];
    // 局所座標（回転行列の転置）
    const lx = m[0] * rx + m[3] * ry + m[6] * rz, ly = m[1] * rx + m[4] * ry + m[7] * rz, lz = m[2] * rx + m[5] * ry + m[8] * rz;
    if (!spherePush(lx, ly, lz, [-h.h[0], -h.h[1], -h.h[2], h.h[0], h.h[1], h.h[2]])) return false;
    const px = _push[0], py = _push[1], pz = _push[2];
    _push[0] = m[0] * px + m[1] * py + m[2] * pz;
    _push[1] = m[3] * px + m[4] * py + m[5] * pz;
    _push[2] = m[6] * px + m[7] * py + m[8] * pz;
    return true;
  }
  // 球の中心 (sx, sy, sz) を箱から押し出す量
  const _push = [0, 0, 0];
  function spherePush(sx, sy, sz, b) {
    const qx = Math.max(b[0], Math.min(sx, b[3])), qy = Math.max(b[1], Math.min(sy, b[4])), qz = Math.max(b[2], Math.min(sz, b[5]));
    const dx = sx - qx, dy = sy - qy, dz = sz - qz, d2 = dx * dx + dy * dy + dz * dz;
    if (d2 >= GRAV_R * GRAV_R) return false;
    if (d2 > 1e-6) {
      const d = Math.sqrt(d2), k = (GRAV_R - d) / d;
      _push[0] = dx * k; _push[1] = dy * k; _push[2] = dz * k;
      return true;
    }
    // 中心が箱の中：いちばん浅い面から外へ
    const pen = [sx - b[0], b[3] - sx, sy - b[1], b[4] - sy, sz - b[2], b[5] - sz];
    let i = 0;
    for (let j = 1; j < 6; j++) if (pen[j] < pen[i]) i = j;
    _push[0] = _push[1] = _push[2] = 0;
    _push[i >> 1] = (i % 2 ? 1 : -1) * (pen[i] + GRAV_R);
    return true;
  }
  let gravHits = 0, groundBest = 0, airT = 0, safetyResets = 0;
  const groundN = new THREE.Vector3(0, 1, 0);   // 最後に立った面の法線（斜面でずり落ちないよう、接地中の重力はこの向きに掛ける）
  function collideGravity() {
    const boxes = gravBoxes();
    let grounded = false, head = false;
    // 駐車場：体の向きは回転の途中でも新しい上方向（縁を回り込んだ先で、体がスラブの中に残らない）。視界だけがなめらかに回る
    const U = area === "parking" || area === "plain" ? targetUp : playerUp;
    for (let it = 0; it < 2; it++) {
      for (const k of [GRAV_R, HEAD_H * 0.5, HEAD_H - GRAV_R]) {
        for (const b of boxes) {
          const sx = camX + U.x * k, sy = posY + U.y * k, sz = camZ + U.z * k;
          if (!(b.m ? obbPush(sx, sy, sz, b) : spherePush(sx, sy, sz, b))) continue;
          camX += _push[0]; posY += _push[1]; camZ += _push[2];
          gravHits++;
          const len = Math.hypot(_push[0], _push[1], _push[2]) || 1;
          const along = (_push[0] * U.x + _push[1] * U.y + _push[2] * U.z) / len;
          if (along > 0.5) { grounded = true; if (along > groundBest) { groundBest = along; groundN.set(_push[0] / len, _push[1] / len, _push[2] / len); } }
          else if (along < -0.5) head = true;
        }
      }
      // plain：平らな地面（y = 0。縦穴の上は抜ける）。足元が地面より下なら押し上げて接地
      if (area === "plain") {
        const g = plainGround(camX, camZ);
        if (g !== null && posY <= g + 0.5) {
          if (posY < g) posY = g;
          grounded = true;
          if (groundBest < 1) { groundBest = 1; groundN.set(0, 1, 0); }
        }
      }
    }
    return { grounded, head };
  }
  // 普通の重力の判定（updateVertical / canStand）へ戻ってよい場所か。病院の 3F・3F だけのマス・壁のくぼみの中は回転重力の判定のまま
  function classicOK() {
    if (area === "parking" || area === "plain") return false;    // 駐車場・平野は常に回転重力の判定（スラブ・斜路・車・地形が 3D）
    if (area !== "hospital") return true;
    const c = cellAt();
    if (!c || c.hv || posY > FLOOR_H + 60) return false;
    const y = Math.min(posY, UPPER_Y - 1);
    return gravGrounded && canStand(camX, camZ, posY >= UPPER_Y ? posY : y) && Math.abs(posY - groundAt(camX, camZ, posY)) < 25;
  }
  function updateGravity(dt, f, s, dist) {
    const rem = gravityQuat.angleTo(targetQuat);
    const want = Math.min(GRAV_TURN, rem * 5);
    gravW += Math.max(-GRAV_ACC * dt, Math.min(GRAV_ACC * dt, want - gravW));
    gravityQuat.rotateTowards(targetQuat, Math.max(gravW, Math.min(rem, 0.05)) * dt + (rem < 0.002 ? rem : 0));
    if (snapGlide) {
      const dz = snapGlide.z - camZ;
      if (Math.abs(dz) < 1 || area !== snapGlide.area) { if (area === snapGlide.area) camZ = snapGlide.z; snapGlide = null; }
      else camZ += dz * Math.min(1, dt * 9);
    }
    playerUp.copy(UP0).applyQuaternion(gravityQuat).normalize();
    world.setGravityQuat(gravityQuat);
    // 前後左右は playerUp に直交する接平面（体の基底の XZ 面）で、重力とジャンプは playerUp 沿い
    const rad = (camYaw * Math.PI) / 180, len = Math.hypot(f, s) || 1;
    // 駐車場：歩く向きも回転後の基底（縁を回り込んだ直後に W を押し続けても、縁の外へ歩き出さない）
    _mv.set(Math.sin(rad) * f / len + Math.cos(rad) * s / len, 0, -Math.cos(rad) * f / len + Math.sin(rad) * s / len)
      .multiplyScalar(f || s ? dist : 0).applyQuaternion(area === "parking" || area === "plain" ? targetQuat : gravityQuat);
    velUp = Math.max(-1000, velUp - GRAVITY * dt);
    // 駐車場：斜路の上に立っている間は、重力を立っている面の法線の向きに掛ける（斜面をずり落ちない）
    const pk = area === "parking" || area === "plain", wasGrounded = gravGrounded;
    // 駐車場：重力は回転の途中でも新しい向き（targetUp）に掛ける（縁を回り込んだ直後に横へ流されない）
    if (pk && wasGrounded && velUp <= 0 && groundN.dot(targetUp) > 0.7) _v.copy(groundN).multiplyScalar(velUp * dt).add(_mv);
    else _v.copy(pk ? targetUp : playerUp).multiplyScalar(velUp * dt).add(_mv);
    const x0 = camX, y0 = posY, z0 = camZ;
    const n = Math.min(10, Math.max(1, Math.ceil(_v.length() / 15)));
    let grounded = false, head = false;
    groundBest = 0;
    for (let i = 0; i < n; i++) {
      camX += _v.x / n; posY += _v.y / n; camZ += _v.z / n;
      const r = collideGravity();
      grounded ||= r.grounded; head ||= r.head;
    }
    // 下り坂・段の縁：直前まで立っていて、ジャンプ中でなければ 24cm まで足元へ吸い付ける（離れなければ元に戻す）
    if (pk && wasGrounded && !grounded && velUp <= 0) {
      const sx = camX, sy = posY, sz = camZ;
      for (let i = 0; i < 3 && !grounded; i++) {
        camX -= targetUp.x * 8; posY -= targetUp.y * 8; camZ -= targetUp.z * 8;
        grounded = collideGravity().grounded;
      }
      if (!grounded) { camX = sx; posY = sy; camZ = sz; }
    }
    gravGrounded = grounded;
    if (!grounded) airT += dt; else airT = 0;
    if (grounded && velUp < 0) velUp = 0;      // 着地
    if (head && velUp > 0) velUp = 0;          // 頭を打った
    // 普通の重力に戻り切り、従来の判定で扱える場所なら、残った yaw の回りを視点の向きへ移して従来の判定へ戻す
    if (targetUp.distanceTo(UP0) < 1e-6 && gravityQuat.angleTo(targetQuat) < 1e-4 && classicOK()) {
      const yawRes = 2 * Math.atan2(targetQuat.y, targetQuat.w);
      camYaw = (((camYaw - (yawRes * 180) / Math.PI) % 360) + 360) % 360;
      velY = -velUp;
      airborne = true;
      resetGravity();
      // 念のため、立てない位置（家具・角）ならセルの中心へ寄せる
      const c = cellAt();
      for (let i = 0; c && i < 40 && !canStand(camX, camZ, Math.min(posY, UPPER_Y - 1)); i++) {
        const tx = (c.gx + 0.5) * CS - camX, tz = (c.gz + 0.5) * CS - camZ, d = Math.hypot(tx, tz) || 1;
        camX += (tx / d) * Math.min(d, 10); camZ += (tz / d) * Math.min(d, 10);
      }
    }
    return Math.hypot(camX - x0, posY - y0, camZ - z0) > 0.01 && (f || s) ? Math.hypot(_mv.x, _mv.y, _mv.z) : 0;
  }

  // ---- plain：明るい独立家屋の通り → 平野。68m のチャンクをプレイヤーのまわり 5×5 だけ読み、外れたものは捨てる ----
  const PLAIN_C = 6800, PLAIN_HALF = 3400, PLAIN_R = 2;
  // 平野のスポーン：壁で囲んだ通りの同じ形の家 12 軒（plain_map.php の pl_street。x は 6 列、北の列 z −900 は南向き・南の列 z 1750 は北向き）。
  // 玄関側の部屋（局所 x 0・z −200、蛍光灯 2 枚の下）に、玄関の方を向いて立つ
  const PLAIN_HOUSE_X = [-2750, -1750, -750, 750, 1750, 2750];
  function plainHouseSpawn() {
    const x = PLAIN_HOUSE_X[Math.floor(Math.random() * PLAIN_HOUSE_X.length)];
    return Math.random() < 0.5 ? { x, z: -900 + 200, yaw: 180 } : { x, z: 1750 - 200, yaw: 0 };
  }
  const plainChunks = new Map();     // "cx,cz" → チャンク（当たりの箱・地面・ゾーン付き）
  const plainLoading = new Set();
  const plainStat = { loaded: 0, unloaded: 0, maxActive: 0, requests: 0 };
  let plainGateOpen = false, plainCover = null;
  const plainKeyOf = (x, z) => [Math.floor((x + PLAIN_HALF) / PLAIN_C), Math.floor((z + PLAIN_HALF) / PLAIN_C)];
  function resetPlain() {
    plainChunks.clear();
    plainLoading.clear();
    plainGateOpen = false;
    plainCover = null;
  }
  // 局所 cm の箱（家・給水塔など）→ 当たりの箱。向きが 0 なら軸に沿った箱、それ以外は回転した箱（OBB）
  function plainColliders(d) {
    const out = [];
    const qY = (ry) => [0, Math.sin(ry / 2), 0, Math.cos(ry / 2)];
    const mul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
    for (const it of d.items || []) {
      const ry = it.ry || 0, co = Math.cos(ry), si = Math.sin(ry), o = it.o;
      const W = (x, y, z) => [o[0] + x * co + z * si, o[1] + y, o[2] - x * si + z * co];
      for (const [, x0, y0, z0, x1, y1, z1, c] of it.b || []) {
        if (!c) continue;
        if (ry === 0) { out.push({ b: [o[0] + x0, o[1] + y0, o[2] + z0, o[0] + x1, o[1] + y1, o[2] + z1] }); continue; }
        out.push(prepOBB({ o: W((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), h: [(x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2], q: qY(ry) }));
      }
      for (const [, cx, cy, cz, hx, hy, hz, ax, c] of it.ob || []) {
        if (!c) continue;
        out.push(prepOBB({ o: W(cx, cy, cz), h: [hx, hy, hz], q: mul(qY(ry), [Math.sin(ax / 2), 0, 0, Math.cos(ax / 2)]) }));
      }
      for (const [, x, y, z, r, h, c] of it.cyl || []) {
        if (c) out.push(prepOBB({ o: W(x, y + h / 2, z), h: [r, h / 2, r], q: qY(ry) }));
      }
    }
    // 柵：支柱の間ごとに、地面から 1.15m の板（ジャンプでは越えられない）
    for (const piece of d.fences || []) {
      for (let k = 0; k + 1 < piece.length; k++) {
        const [xa, za, ha] = piece[k], [xb, zb, hb] = piece[k + 1];
        const len = Math.hypot(xb - xa, zb - za);
        if (len < 1) continue;
        const lo = Math.min(ha, hb) - 60, hi = Math.max(ha, hb) + 118;
        out.push(prepOBB({ o: [(xa + xb) / 2, (lo + hi) / 2, (za + zb) / 2], h: [len / 2 + 5, (hi - lo) / 2, 6], q: qY(Math.atan2(-(zb - za), xb - xa)) }));
      }
    }
    for (const b of out) if (!b.bb) b.bb = b.b;
    return out;
  }
  async function fetchPlain(list) {
    const gen = areaGen;
    for (const k of list) plainLoading.add(k);
    plainStat.requests++;
    let data = null;
    try {
      const res = await fetch(`api_plain.php?seed=${SEED}&c=${list.join(";")}`);
      data = await res.json();
    } catch { data = null; }
    for (const k of list) plainLoading.delete(k);
    if (gen !== areaGen || area !== "plain" || !data?.ok) return;
    const [pcx, pcz] = plainKeyOf(camX, camZ);
    for (const d of data.chunks) {
      const key = `${d.cx},${d.cz}`;
      if (plainChunks.has(key) || Math.max(Math.abs(d.cx - pcx), Math.abs(d.cz - pcz)) > PLAIN_R) continue;
      d.col = plainColliders(d);
      if (d.gate) d.gateBox = { b: d.gate.b, bb: d.gate.b, gate: true };
      plainChunks.set(key, d);
      world.mountPlainChunk(d, plainGateOpen);
      plainStat.loaded++;
    }
    plainStat.maxActive = Math.max(plainStat.maxActive, plainChunks.size);
    plainCoverDirty = true;
  }
  let plainCoverDirty = false;
  function updatePlainChunks() {
    if (area !== "plain") return;
    const [pcx, pcz] = plainKeyOf(camX, camZ);
    for (const [key, d] of plainChunks) {
      if (Math.max(Math.abs(d.cx - pcx), Math.abs(d.cz - pcz)) <= PLAIN_R) continue;
      world.unmountPlainChunk(`pc:${key}`);
      plainChunks.delete(key);
      plainStat.unloaded++;
      plainCoverDirty = true;
    }
    if (plainLoading.size === 0) {
      const want = [];
      for (let dz = -PLAIN_R; dz <= PLAIN_R; dz++) {
        for (let dx = -PLAIN_R; dx <= PLAIN_R; dx++) {
          const key = `${pcx + dx},${pcz + dz}`;
          if (!plainChunks.has(key)) want.push([Math.hypot(dx, dz), key]);
        }
      }
      want.sort((a, b) => a[0] - b[0]);
      if (want.length) fetchPlain(want.slice(0, 5).map((w) => w[1]));
    }
    if (plainCoverDirty) {
      plainCoverDirty = false;
      plainCover = [...plainChunks.values()].flatMap((d) => d.cover || []);
      world.setRainCover(plainCover);
    }
  }
  // 地面の高さ（cm）：平野は起伏の無い平らな地面（0）。縦穴の上は null（落ちる）。チャンクが未読なら 0
  function plainGround(x, z) {
    const [cx, cz] = plainKeyOf(x, z);
    const d = plainChunks.get(`${cx},${cz}`);
    if (!d) return 0;
    for (const r of d.holes || []) if (x > r[0] && x < r[2] && z > r[1] && z < r[3]) return null;
    return 0;
  }
  function plainNear(fn) {
    const [pcx, pcz] = plainKeyOf(camX, camZ);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const d = plainChunks.get(`${pcx + dx},${pcz + dz}`);
      if (d) fn(d);
    }
  }
  function plainBoxes(out) {
    const r = 260;
    plainNear((d) => {
      const list = d.gateBox && !plainGateOpen ? [...d.col, d.gateBox] : d.col;
      for (const b of list) {
        const bb = b.bb;
        if (camX < bb[0] - r || camX > bb[3] + r || camZ < bb[2] - r || camZ > bb[5] + r || posY < bb[1] - 300 || posY > bb[4] + 60) continue;
        out.push(b.m ? b : b.b);   // 軸に沿った箱は配列のまま（spherePush）、回転した箱は OBB
      }
    });
  }
  // 落下ワープ（縦穴・下り階段の暗闇）と、ずっと下まで落ちたときの保険
  function checkPlainWarps() {
    if (phase !== "play") return;
    let hit = posY < -2500;
    plainNear((d) => { for (const w of d.hw || []) if (!hit && inBox(w, camX, posY, camZ)) hit = true; });
    if (hit) startTransition("fall");
  }

  // ---- 病院：重力の切り替えゾーン（hz）と落下ワープ（hw） ----
  // ゾーン：足元が箱の中、今の目標の上方向が from、move があればその向きへ歩いているとき → up へ回す。snapZ は穴の中央へ寄せる
  let zoneFired = 0, lastZone = null, twistT = null;
  // ねじれの廊下：筒の中では進み具合 t（z）に合わせて上方向を upA → upB（90° → 180°）へ連続して回す。
  // 目標の上方向がこの t の向きから 40° 以上ずれている（落下中・別の面に立っている）ときは触らない。
  // 筒の中では体も筒の軸 c のまわりに同じ角度だけ回す（床と一緒に回るので、軸から横にずれて歩いても足元が浮き沈みしない）
  function twistGravity(z) {
    if (!inBox(z.b, camX, posY, camZ)) return;
    const T = z.twist, t = Math.min(1, Math.max(0, (camZ - T.z0) / (T.z1 - T.z0)));
    const a = (t * Math.PI) / 2, ca = Math.cos(a), sa = Math.sin(a);
    const ux = T.upA[0] * ca + T.upB[0] * sa, uy = T.upA[1] * ca + T.upB[1] * sa, uz = T.upA[2] * ca + T.upB[2] * sa;
    const d = ux * targetUp.x + uy * targetUp.y + uz * targetUp.z;
    if (d < 0.766) return;
    twistT = t;
    if (d >= 0.9999995) return;
    if (T.c && camZ >= T.z0 && camZ <= T.z1) {
      // 古い上方向 → 新しい上方向の z 軸まわりの角度で、足元を軸のまわりに回す
      const da = Math.atan2(uy, ux) - Math.atan2(targetUp.y, targetUp.x), cd = Math.cos(da), sd = Math.sin(da);
      const rx = camX - T.c[0], ry = posY - T.c[1];
      camX = T.c[0] + rx * cd - ry * sd;
      posY = T.c[1] + rx * sd + ry * cd;
    }
    setGravityUp(ux, uy, uz);
    airT = 0;
  }
  const inBox = (b, x, y, z) => x >= b[0] && x <= b[3] && y >= b[1] && y <= b[4] && z >= b[2] && z <= b[5];
  function checkHospZones(mx, my, mz) {
    const gx = Math.floor(camX / CS), gz = Math.floor(camZ / CS);
    const ml = Math.hypot(mx, my, mz);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const c = cellMap.get(`${gx + dx},${gz + dz}`);
        for (const w of c?.hw || []) {
          if (inBox(w, camX, posY, camZ) && phase === "play") { startTransition("fall"); return; }
        }
        for (const z of c?.hz || []) {
          if (z.twist) { twistGravity(z); continue; }
          if (z.from[0] * targetUp.x + z.from[1] * targetUp.y + z.from[2] * targetUp.z < 0.999) continue;
          if (!inBox(z.b, camX, posY, camZ)) continue;
          if (z.move && !(ml > 0.01 && (mx * z.move[0] + my * z.move[1] + mz * z.move[2]) / ml > 0.5)) continue;
          // 駐車場の C1 風の高架：入ったら一方通行の滑走（戻れない）
          if (z.act === "c1") { startSlide(z.slide); zoneFired++; lastZone = { b: z.b, act: "c1", t: performance.now() }; return; }
          if (z.snapZ !== undefined) snapGlide = { z: z.snapZ, area };
          // pos：縁を回り込んだ先（スロープの裏・表、スラブの上）へ足を移す。axis：180° の反転をその軸（縁の向き）で回す
          if (z.pos) {
            if (z.pos[0] !== null) camX = z.pos[0];
            if (z.pos[1] !== null) posY = z.pos[1];
            if (z.pos[2] !== null) camZ = z.pos[2];
            velUp = 0;
          }
          setGravityUp(z.up[0], z.up[1], z.up[2], z.axis);
          zoneFired++;
          airT = 0;
          lastZone = { b: z.b, up: z.up, t: performance.now() };
          return;
        }
      }
    }
  }

  // ---- 1 階 / 2 階の描き分け：1 階にいる間は 2 階を描かない（階段室の 2 マス以内に近づいたら両方描く） ----
  function updateFloorView(gx, gz) {
    let near = false;
    for (let dz = -2; dz <= 2 && !near; dz++) {
      for (let dx = -2; dx <= 2; dx++) {
        if (cellMap.get(`${gx + dx},${gz + dz}`)?.stair) { near = true; break; }
      }
    }
    world.setFloorView(posY > FLOOR_H / 2 ? 1 : 0, posY < FLOOR_H - 30 || near, posY > 30 || near);
  }

  let lastCover = null, weatherAudioArea = "";
  // ---- カメラ・周囲の判定 ----
  function applyCamera() {
    const bobV = settings.bob ? Math.sin(stepPhase) * 3.5 * bobAmp : 0;
    const sway = settings.bob ? Math.sin(stepPhase / 2) * 1.2 * bobAmp : 0;
    if (phase !== "intro" && phase !== "wake") {
      if (gravMode) world.setCamera(camX, camZ, camYaw, camPitch, bobV, sway, eyeDrop + landDip, posY);
      else world.setCamera(camX, camZ, camYaw, camPitch, bobV + rideShake(), sway, eyeDrop - stairRise - posY / 100 + landDip);
    }
    const gx = Math.floor(camX / CS), gz = Math.floor(camZ / CS);
    ensureChunkAround(gx, gz);
    updatePlainChunks();
    const cell = cellMap.get(`${gx},${gz}`);
    updateFloorView(gx, gz);
    if (cell) {
      document.body.dataset.biome = cell.biome;
      world.setBiome(cell);
      // スイッチ前の Level 0 は蛍光灯の唸りもない
      if (phase !== "intro") setHum(cell.silent || (area === "lobby" && !levelPowered) ? 0 : HUM[cell.biome] ?? HUM[area] ?? 0.5);
      if (cell.cover && cell.cover !== lastCover && area !== "plain") { lastCover = cell.cover; world.setRainCover(cell.cover); }
      if (cell.area !== weatherAudioArea) { weatherAudioArea = cell.area; updateWeatherAudio(); }
    }
    // 敵：操作を渡してから（エリアに着いてから）一定時間で、霧の外の通れる場所に出る
    if (ENTITY_OFF_AREAS.has(area) && entity.active) hideEntity();
    if (!entity.active && phase === "play" && playStartedAt && performance.now() - playStartedAt > ENTITY_SPAWN_MS && !ENTITY_OFF_AREAS.has(area)) {
      const spot = hiddenSpot(ENTITY_SPAWN_CELLS, ENTITY_SPAWN_CELLS + 1) || farSpot(ENTITY_SPAWN_CELLS);
      if (spot) Object.assign(entity, { active: true, x: spot.x, z: spot.z, chasing: false, lastSeen: null, heading: Math.random() * Math.PI * 2, patrol: null, patrolAt: 0 });
    }
    // 周囲 3×3 から、正面が INTERACT_RANGE 以内の最寄りの対象
    activeInteract = null;
    activeInteractKey = "";
    let best = posY > 150 ? -1 : INTERACT_RANGE;   // 2 階・階段の上からは 1 階の物に手が届かない
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const key = `${gx + dx},${gz + dz}`;
        const c = cellMap.get(key);
        if (!c?.interact) continue;
        const at = world.interactPoint(key) || { x: (c.gx + 0.5) * CS, z: (c.gz + 0.5) * CS };
        const d = Math.hypot(at.x - camX, at.z - camZ);
        if (d < best) { best = d; activeInteract = c.interact; activeInteractKey = key; }
      }
    }
    // プールの 2F の連絡橋：スライダーの乗り口
    if (!activeInteract && !slideRide && area === "pool" && posY >= UPPER_Y) {
      const sc = cellAt();
      const sl = sc?.slide;
      if (sl && Math.hypot(sl.at[0] * 100 - camX, sl.at[2] * 100 - camZ) < 160) {
        activeInteract = sl.id === "drop" ? SLIDE_DROP : SLIDE_CURVE;
        activeInteractKey = `${sc.gx},${sc.gz}`;
      }
    }
    // 大きなプールの縁の塔：底の見えない穴へのスライダー（1F の床から。塔の隣 1.7m 以内）
    if (!activeInteract && !slideRide && area === "pool" && posY < UPPER_Y) {
      for (let dz = -1; dz <= 1 && !activeInteract; dz++) for (let dx = -1; dx <= 1; dx++) {
        const sc = cellMap.get(`${gx + dx},${gz + dz}`), sl = sc?.slide;
        if (sl?.ground && Math.hypot(sl.at[0] * 100 - camX, sl.at[2] * 100 - camZ) < 170) {
          activeInteract = SLIDE_VOID;
          activeInteractKey = `${sc.gx},${sc.gz}`;
          break;
        }
      }
    }
    // 駐車場：屋上のエレベーターなど（3D の距離 2.4m 以内）
    if (!activeInteract && area === "parking" && !slideRide) {
      const gx = Math.floor(camX / CS), gz = Math.floor(camZ / CS);
      let bd = 240;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        for (const p of cellMap.get(`${gx + dx},${gz + dz}`)?.pi || []) {
          const d = Math.hypot(p.p[0] - camX, p.p[1] - (posY + 120), p.p[2] - camZ);
          if (d < bd) { bd = d; activeInteract = p; activeInteractKey = `pi${p.kind}`; }
        }
      }
    }
    // plain：東の壁の扉・丘のエレベーター・給水塔の点検口・通り抜け家の鋼鉄の扉（3D の距離 2.4m 以内）
    if (!activeInteract && area === "plain") {
      let bd = 240;
      plainNear((d) => {
        for (const p of d.pi || []) {
          if (p.kind === "plain_gate" && plainGateOpen) continue;
          const dd = Math.hypot(p.p[0] - camX, p.p[1] - (posY + 120), p.p[2] - camZ);
          if (dd < bd) { bd = dd; activeInteract = p; activeInteractKey = `pi${p.kind}`; }
        }
      });
    }
    // 歪な病院：扉の廊下の床（元の壁）の扉。視線の先 2.3m 以内の閉じた扉
    if (!activeInteract && area === "hospital" && gravMode) {
      const d = hospDoorAhead();
      if (d) { activeInteract = { kind: "hdoor", label: "[E] 扉を開ける", i: d.i }; activeInteractKey = `hd${d.i}`; }
    }
    // 無限図書館の壁はすべて本棚：ほかに手の届く対象が無ければ、正面の本棚の壁からどこでも [E] で青空文庫を 1 冊抜き出せる
    if (!activeInteract) {
      const shelfKey = shelfWallAhead();
      if (shelfKey) { activeInteract = SHELF_WALL; activeInteractKey = shelfKey; }
    }
    if (interactPrompt) {
      const label = performance.now() < promptMsgUntil ? promptMsg : activeInteract ? interactLabel(activeInteract, activeInteractKey) : "";
      const show = label && !modalOpen && !bookOpen && !paused && (phase === "play" || phase === "ride");
      interactPrompt.textContent = show ? label : "";
      interactPrompt.classList.toggle("hidden", !show);
    }
  }
  const _fw = new THREE.Vector3();
  function hospDoorAhead() {
    const ex = camX + playerUp.x * 160, ey = posY + playerUp.y * 160, ez = camZ + playerUp.z * 160;
    const yr = (camYaw * Math.PI) / 180, pr = (camPitch * Math.PI) / 180;
    _fw.set(Math.sin(yr) * Math.cos(pr), Math.sin(pr), -Math.cos(yr) * Math.cos(pr)).applyQuaternion(gravityQuat);
    const gx = Math.floor(camX / CS), gz = Math.floor(camZ / CS);
    let best = null, bd = -1;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const d of cellMap.get(`${gx + dx},${gz + dz}`)?.hd || []) {
          if (hospDoorOpen.has(d.i)) continue;
          const tx = d.p[0] - ex, ty = d.p[1] - ey, tz = d.p[2] - ez, dist = Math.hypot(tx, ty, tz);
          // 視線の向きにいちばん近い扉（足の下の扉より、見ている先の扉）
          const dot = (tx * _fw.x + ty * _fw.y + tz * _fw.z) / dist;
          if (dist < 230 && dot > 0.8 && dot > bd) { bd = dot; best = d; }
        }
      }
    }
    return best;
  }
  // 出現位置：プレイヤーから n マス以上離れた、融合体が立てるマス
  function farSpot(n) {
    const pgx = Math.floor(camX / CS), pgz = Math.floor(camZ / CS);
    for (let t = 0; t < 48; t++) {
      const ang = Math.random() * Math.PI * 2, r = n + Math.random() * 4;
      const gx = Math.floor(camX / CS + Math.cos(ang) * r), gz = Math.floor(camZ / CS + Math.sin(ang) * r);
      if (Math.max(Math.abs(gx - pgx), Math.abs(gz - pgz)) < n) continue;
      const c = cellMap.get(`${gx},${gz}`);
      if (entWalkable(c)) return { x: (gx + 0.5) * CS, z: (gz + 0.5) * CS };
    }
    return null;
  }

  // ---- 融合体の歩ける場所と経路（1 階の高さのマスだけ。壁・家具・柱の当たりはプレイヤーと同じ canStand） ----
  const ENT_DIRS = { N: [0, -1], S: [0, 1], W: [-1, 0], E: [1, 0] };
  const ENT_Y = 100;                 // 平野の家の箱を調べる高さ（cm）
  // 平野：壁で囲んだ通り（チャンク (0,0)）の家・壁・閉じた扉の箱
  function entPlainBlocked(x, z) {
    if (Math.abs(x) > PLAIN_HALF - 80 || Math.abs(z) > PLAIN_HALF - 80) return true;
    const d = plainChunks.get("0,0");
    if (!d) return false;
    const list = d.gateBox && !plainGateOpen ? [...d.col, d.gateBox] : d.col;
    for (const b of list) {
      const bb = b.bb;
      if (x < bb[0] - 80 || x > bb[3] + 80 || z < bb[2] - 80 || z > bb[5] + 80 || ENT_Y < bb[1] - 80 || ENT_Y > bb[4] + 80) continue;
      if (b.m ? obbPush(x, ENT_Y, z, b) : spherePush(x, ENT_Y, z, b.b)) return true;
    }
    return false;
  }
  function entFree(x, z) {
    if (area === "plain") return !!cellAt(x, z) && !entPlainBlocked(x, z);
    return canStand(x, z, 0);
  }
  // 立てるマス：倉庫・かご・階段・3F だけのマス・排水口・深い水／高い床は避ける
  function entWalkable(c) {
    if (!c || c.biome === "warehouse" || c.zone === "cab" || c.stair || c.hv || c.drain) return false;
    const fy = c.floorY ?? 0;
    if (fy < -60 || fy > 60) return false;
    return entFree((c.gx + 0.5) * CS, (c.gz + 0.5) * CS);
  }
  // 壁の開いた隣のマス（target はプレイヤーのいるマス：中心に物があっても行き先としては認める）
  function entNeighbor(c, dir, target = null) {
    if (c.walls?.[dir]) return null;
    const [dx, dz] = ENT_DIRS[dir];
    const n = cellMap.get(`${c.gx + dx},${c.gz + dz}`);
    if (!n || n.walls?.[OPP[dir]]) return null;
    return n === target || entWalkable(n) ? n : null;
  }
  // マスの幅優先探索（読み込み済みのマスだけ、最大 700 マス）。from を除いた to までのマスの列。届かなければ null
  function entPath(from, to) {
    if (from === to) return [];
    const key = (c) => `${c.gx},${c.gz}`;
    const prev = new Map([[key(from), null]]);
    const q = [from];
    for (let i = 0; i < q.length && prev.size < 700; i++) {
      const c = q[i];
      for (const dir of ["N", "S", "W", "E"]) {
        const n = entNeighbor(c, dir, to);
        if (!n || prev.has(key(n))) continue;
        prev.set(key(n), c);
        if (n === to) {
          const path = [];
          for (let p = n; p && p !== from; p = prev.get(key(p))) path.unshift(p);
          return path;
        }
        q.push(n);
      }
    }
    return null;
  }
  // 徘徊の次のマス：来た方向へは、行き止まりのときだけ戻る
  function entPickRoam(c) {
    const opts = [];
    for (const dir of ["N", "S", "W", "E"]) { const n = entNeighbor(c, dir); if (n) opts.push(n); }
    const fwd = opts.filter((n) => n !== entity.from);
    const pool = fwd.length ? fwd : opts;
    return pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
  }
  // 湧き・リーシュの置き場所：プレイヤーのマスからチェビシェフ lo〜hi マスの通れるマスで、視界の外
  //（カメラの前方 ±70° かつ見通せる場所は除く）。前方の半分で見通せない場所（角の先）を優先し、無ければ視界の外のどこか。見つからなければ null
  // プレイヤーの近くの通れるマス（プレイヤーのマス → 周り 1〜2 マス）を近い順に。並びはリングごとにランダム
  function cellsNearPlayer() {
    const pgx = Math.floor(camX / CS), pgz = Math.floor(camZ / CS), out = [];
    for (let r = 0; r <= 2; r++) {
      const ring = [];
      for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const c = cellMap.get(`${pgx + dx},${pgz + dz}`);
        if (entWalkable(c)) ring.push(c);
      }
      for (let i = ring.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ring[i], ring[j]] = [ring[j], ring[i]]; }
      out.push(...ring);
    }
    return out;
  }
  // start から融合体が歩いて行けるマスの集合（キー。最大 limit マス）
  function entReach(start, limit = 1200) {
    const key = (c) => `${c.gx},${c.gz}`;
    const seen = new Set([key(start)]), q = [start];
    for (let i = 0; i < q.length && seen.size < limit; i++) {
      for (const dir of ["N", "S", "W", "E"]) {
        const n = entNeighbor(q[i], dir);
        if (n && !seen.has(key(n))) { seen.add(key(n)); q.push(n); }
      }
    }
    return seen;
  }
  function hiddenSpot(lo, hi) {
    const pgx = Math.floor(camX / CS), pgz = Math.floor(camZ / CS);
    // プレイヤーのいる側から歩いて来られるマスだけ（家具で区切られた袋の中に置かない）
    const anchor = cellsNearPlayer()[0];
    const reach = anchor ? entReach(anchor) : null;
    const yr = (camYaw * Math.PI) / 180, fx = Math.sin(yr), fz = -Math.cos(yr);
    const ahead = [], other = [];
    for (let dz = -hi; dz <= hi; dz++) for (let dx = -hi; dx <= hi; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) < lo) continue;
      const c = cellMap.get(`${pgx + dx},${pgz + dz}`);
      if (!entWalkable(c) || (reach && !reach.has(`${c.gx},${c.gz}`))) continue;
      const x = (c.gx + 0.5) * CS, z = (c.gz + 0.5) * CS, d = Math.hypot(x - camX, z - camZ);
      const cos = ((x - camX) * fx + (z - camZ) * fz) / d;
      const los = lineOfSight(camX, camZ, x, z);
      if (cos > Math.cos((70 * Math.PI) / 180) && los) continue;
      (cos > 0 && !los ? ahead : other).push({ x, z });
    }
    const list = ahead.length ? ahead : other;
    return list.length ? list[Math.floor(Math.random() * list.length)] : null;
  }
  // 定期巡回の目標と経路：プレイヤーのマス → 周り 1〜2 マスの通れるマスを近い順に試し、here から経路が引けた最初のマス
  function patrolPlan(here) {
    for (const c of cellsNearPlayer().slice(0, 10)) {
      const path = entPath(here, c);
      if (path?.length) return { target: c, path };
    }
    return null;
  }
  const nextPatrolAt = (now) => now + ENTITY_PATROL_MS[0] + Math.random() * (ENTITY_PATROL_MS[1] - ENTITY_PATROL_MS[0]);
  // (tx, tz) へ speed で 1 歩。x・z を別々に試して壁沿いに滑る。動いた距離（cm）
  function entMove(tx, tz, speed, dt) {
    const mx = tx - entity.x, mz = tz - entity.z, md = Math.hypot(mx, mz);
    if (md < 1) return 0;
    const step = Math.min(md, speed * dt), dx = (mx / md) * step, dz = (mz / md) * step;
    const x0 = entity.x, z0 = entity.z;
    if (entFree(entity.x + dx, entity.z)) entity.x += dx;
    if (entFree(entity.x, entity.z + dz)) entity.z += dz;
    const moved = Math.hypot(entity.x - x0, entity.z - z0);
    if (moved > 0.01) entity.heading = Math.atan2(entity.x - x0, entity.z - z0);
    return moved;
  }
  const cellCenter = (c) => ({ x: (c.gx + 0.5) * CS, z: (c.gz + 0.5) * CS });
  function lineOfSight(x0, z0, x1, z1) {
    const steps = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 40);
    let pgx = Math.floor(x0 / CS), pgz = Math.floor(z0 / CS);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const gx = Math.floor((x0 + (x1 - x0) * t) / CS), gz = Math.floor((z0 + (z1 - z0) * t) / CS);
      if (gx === pgx && gz === pgz) continue;
      const from = cellMap.get(`${pgx},${pgz}`), to = cellMap.get(`${gx},${gz}`);
      if (!from || !to) return false;
      if (gx > pgx && from.walls.E) return false;
      if (gx < pgx && from.walls.W) return false;
      if (gz > pgz && from.walls.S) return false;
      if (gz < pgz && from.walls.N) return false;
      if (gx !== pgx && gz !== pgz && !cellMap.get(`${gx},${pgz}`) && !cellMap.get(`${pgx},${gz}`)) return false;
      pgx = gx; pgz = gz;
    }
    return true;
  }

  // ---- 融合体の AI：通路をランダムに徘徊（壁・家具の当たりあり）→ 視認したら追う → 見失ったら最後に見た場所へ →
  //      見失って ENTITY_GIVEUP_MS（3.5 秒）で徘徊へ戻る。捕まったら別の階で目を覚ます。モーションは Idle（立ち止まり）・Walk（移動）・Attack（間近） ----
  function updateEntity(dt) {
    if (!entity.active || phase !== "play" || modalOpen || bookOpen || paused) return;
    // AI の時計（ms）は動いている間の dt だけ進める（一時停止・本を読んでいる間は見失いの 3.5 秒も止まる）
    entity.clock += dt * 1000;
    const now = entity.clock;
    const dist = Math.hypot(camX - entity.x, camZ - entity.z);
    let sees = false;
    if (posY < 150 && dist < ENTITY_DETECT && (dist < 160 || lineOfSight(entity.x, entity.z, camX, camZ))) {
      const off = Math.abs((((Math.atan2(camX - entity.x, camZ - entity.z) - entity.heading) % (Math.PI * 2)) + Math.PI * 3) % (Math.PI * 2) - Math.PI);
      sees = entity.chasing || dist < ENTITY_NEAR || off < ENTITY_FOV;
    }
    if (sees) { entity.chasing = true; entity.lastSeen = { x: camX, z: camZ }; entity.lostAt = 0; entity.waitUntil = 0; entity.patrol = null; }
    else if (entity.chasing) {
      if (!entity.lostAt) entity.lostAt = now;
      if (now - entity.lostAt > ENTITY_GIVEUP_MS) Object.assign(entity, { chasing: false, lastSeen: null, path: null, goal: null, patrolAt: nextPatrolAt(now) });
    }
    // リーシュ（徘徊中だけ。1 秒ごとに判定）：離れすぎたら視界の外の 4〜5 マス先（なるべく前方の角の先）へ静かに置き直す
    if (!entity.chasing && dist >= ENTITY_LEASH_CELLS * CS && now - (entity.leashAt || 0) > 1000) {
      entity.leashAt = now;
      const s = hiddenSpot(4, 5);
      if (s) { Object.assign(entity, { x: s.x, z: s.z, goal: null, cur: null, from: null, path: null, patrol: null, waitUntil: 0, stuckT: 0 }); entity.leashes = (entity.leashes || 0) + 1; }
    }
    const here = cellAt(entity.x, entity.z);
    let speed = 0, moved = 0;
    if (entity.chasing && entity.lastSeen) {
      // 追跡（見えている）・捜索（最後に見た場所へ）：マスの経路をたどり、同じマスに入ったらまっすぐ
      const T = entity.lastSeen, tc = cellAt(T.x, T.z);
      speed = sees ? ENTITY_SPEED_CHASE : ENTITY_SPEED_SEARCH;
      if (!entity.path || now - entity.pathAt > 350) { entity.path = here && tc ? entPath(here, tc) : null; entity.pathAt = now; }
      const path = entity.path;
      while (path?.length && (cellAt(entity.x, entity.z) === path[0]
        && Math.hypot(cellCenter(path[0]).x - entity.x, cellCenter(path[0]).z - entity.z) < 70)) path.shift();
      const p = path?.length ? cellCenter(path[0]) : T;
      moved = entMove(p.x, p.z, speed, dt);
      if (!sees && !path?.length && Math.hypot(T.x - entity.x, T.z - entity.z) < 50) { entity.lastSeen = null; entity.path = null; }
      entity.goal = null;
    } else if (now >= entity.waitUntil && here) {
      // 定期巡回：見つけていない状態が 8〜10 秒続いたら、その時点のプレイヤー付近のマスへ通路沿いの経路で向かう
      if (!entity.patrolAt) entity.patrolAt = nextPatrolAt(now);
      if (!entity.patrol && now >= entity.patrolAt) {
        const plan = patrolPlan(here);
        if (plan) { entity.patrol = { ...plan, t0: now }; entity.patrols = (entity.patrols || 0) + 1; }
        else entity.patrolAt = now + 3000;     // 経路が無い（読み込み外など）：少し待って引き直す
      }
      const P = entity.patrol;
      if (P) {
        while (P.path.length && cellAt(entity.x, entity.z) === P.path[0]
          && Math.hypot(cellCenter(P.path[0]).x - entity.x, cellCenter(P.path[0]).z - entity.z) < 70) P.path.shift();
        const tcc = cellCenter(P.target);
        if (!P.path.length || Math.hypot(tcc.x - entity.x, tcc.z - entity.z) < CS * 1.5 || now - P.t0 > 25000) {
          // 着いた（または長すぎる）：通常のランダム徘徊へ。次の巡回は 8〜10 秒後
          Object.assign(entity, { patrol: null, goal: null, patrolAt: nextPatrolAt(now) });
        } else {
          const g = cellCenter(P.path[0]);
          speed = ENTITY_SPEED_ROAM;
          moved = entMove(g.x, g.z, speed, dt);
          entity.cur = cellAt(entity.x, entity.z);
          entity.goal = null;
        }
      }
      if (!entity.patrol && !entity.goal) { entity.cur = here; entity.goal = entPickRoam(here); }
      if (!entity.patrol && entity.goal) {
        const g = cellCenter(entity.goal);
        speed = ENTITY_SPEED_ROAM;
        moved = entMove(g.x, g.z, speed, dt);
        if (Math.hypot(g.x - entity.x, g.z - entity.z) < 30) {
          entity.from = entity.cur;
          entity.cur = entity.goal;
          entity.goal = entPickRoam(entity.cur);
          if (Math.random() < 0.14) entity.waitUntil = now + 700 + Math.random() * 1300;
        }
      }
    }
    // 引っかかった（0.8 秒ほぼ動けない）：経路と行き先を選び直す
    if (speed > 0 && moved < speed * dt * 0.25) {
      entity.stuckT += dt;
      if (entity.stuckT > 0.8) {
        entity.stuckT = 0; entity.path = null; entity.from = entity.goal; entity.goal = null;
        if (entity.patrol) { entity.patrol = null; entity.patrolAt = entity.clock + 2000; }   // 巡回の経路で引っかかった：少し後で引き直す
      }
    } else entity.stuckT = 0;
    if (sees && dist < 260) entity.heading = Math.atan2(camX - entity.x, camZ - entity.z);
    entity.anim = sees && dist < 260 ? "Attack" : moved > speed * dt * 0.25 && speed > 0 ? "Walk" : "Idle";
    world.setEntity(true, entity.x, entity.z, entity.anim, entity.heading, speed / ENTITY_ANIM_BASE);
    if (dangerPulse) dangerPulse.style.opacity = Math.max(0, Math.min(0.85, 1 - dist / ENTITY_DANGER_DIST)).toFixed(2);
    if (dist < 85 && posY < 100) startTransition("caught");
  }
  function hideEntity() {
    Object.assign(entity, { active: false, chasing: false, lastSeen: null, goal: null, cur: null, from: null, path: null, patrol: null, patrolAt: 0, waitUntil: 0, stuckT: 0, anim: "Idle" });
    world.setEntity(false, 0, 0);
    if (dangerPulse) dangerPulse.style.opacity = "0";
  }

  // ---- エリアの入れ替え ----
  // 全 6 層（開始の lobby を含む）を訪れたあとの次の遷移は、別のエリアではなく本のエンディングへ
  const ALL_AREAS = ["lobby", ...AREAS];
  const allVisited = () => ALL_AREAS.every((a) => obs.areas.has(a));
  // 行き先は未訪問のエリアだけ（1 ゲームで同じエリアは二度出ない）。全部訪れたら呼ばれる前にエンディングへ分岐するが、念のため今のエリア以外へ
  function pickArea() {
    let pool = AREAS.filter((a) => !obs.areas.has(a));
    if (!pool.length) pool = AREAS.filter((a) => a !== area);
    return pool[Math.floor(Math.random() * pool.length)];
  }
  // 新しいエリアのセル（スタート付近）を読み、世界を作り直す。カメラは呼び出し側で置く
  async function loadArea(next) {
    next = LEGACY_AREA[next] || next;
    const cells = await fetchChunk(next, 0, 0).catch(() => null);
    if (!cells) return false;
    areaGen++;
    world.resetWorld();
    cellMap.clear();
    fetchedArea.clear();
    mountedCells.clear();
    lastChunkKey = "";
    area = next;
    obs.areas.add(next);
    registerCells(cells);
    markFetched(0, 0, VIEW_RADIUS);
    posY = 0; velY = 0; airborne = false; landDip = 0;
    resetGravity();
    hospDoorOpen.clear();
    resetPlain();
    world.setPower(true, 0);                 // 着いた先の照明は最初から点いている
    levelPowered = true; hidePeek();
    world.setElevatorDoor("0,-1", false);    // 落ちた／目覚めた先の到着のかごは閉じたまま（押せない。本来の出口を探す）
    arrivalCabSealed = true;
    updateVisibleChunks(0, 0);
    world.setBiome(cellMap.get("0,0"));
    world.setPlateText(`B${Math.max(1, basement)}F`, `地下 ${Math.max(1, basement)} 階`);
    world.setElevatorFloor(`${indicatorNum}F`);
    hideEntity();
    playStartedAt = performance.now();
    sendLog("observing");
    return true;
  }

  // ---- 到着のかご（どのエリアもセル (0,-1)）：押せない。エレベーターで着いたら開いていて、外へ出たら静かに閉じて二度と開かない ----
  let arrivalCabSealed = true;
  function sealArrivalCab() {
    if (arrivalCabSealed || phase !== "play" || area === "lobby") return;
    if (camZ < 70 && camX > -40 && camX < CS + 40) return;   // かごの中・扉の敷居の上では閉めない（扉の当たりに挟まない）
    arrivalCabSealed = true;
    world.setElevatorDoor("0,-1", false);
    playMotor(0.7);
  }

  // ---- エレベーター：呼ぶ（ロビーのホール）→ 乗って ▲ → 扉が閉まり、表示は上がっていく → 着いた先は地下の別のエリア ----
  let elevCalled = false;
  let ride = null;            // { t0, steps, next, cabKey, loaded, swapped, openAt }
  function callElevator(it) {
    if (elevCalled) return;
    elevCalled = true;
    world.pressElevator();
    playMotor(2.2);
    const cabKey = Array.isArray(it.cab) ? `${it.cab[0]},${it.cab[1]}` : "0,-17";
    setTimeout(() => { world.setElevatorDoor(cabKey, true); playDing(); elevCalled = false; }, 2200);
  }
  // 単独のエレベーター（駐車場の屋上・平野の草原）：▲ → 少し待って扉が左右に開く → 暗いかごの中へ吸い込まれるように暗転して別エリアへ
  let liftCalling = false;
  function callLift(it) {
    if (liftCalling || phase !== "play") return;
    liftCalling = true;
    const gen = areaGen;
    world.pressElevator();
    playMotor(1.1);
    setTimeout(() => {
      if (gen !== areaGen) { liftCalling = false; return; }
      world.openLiftNear(it.p[0], it.p[2]);
      playDing();
      setTimeout(() => {
        liftCalling = false;
        if (gen === areaGen && phase === "play") startTransition("lift");
      }, 1700);
    }, 1100);
  }
  function startRide(cabKey) {
    if (ride) return;
    const cab = cellMap.get(cabKey);
    const lz = camZ - (cab?.gz ?? 0) * CS;
    if (!cab || cellAt() !== cab) { flashPrompt("……かごの中に入らないと動かない"); return; }
    if (lz > CS - 75) { flashPrompt("……扉から少し離れる"); return; }
    if (allVisited()) { endRun("archived"); return; }
    world.pressElevator();
    world.setElevatorDoor(cabKey, false);
    playDing();
    const steps = 3 + Math.floor(Math.random() * 4);
    ride = { t0: performance.now(), steps, next: pickArea(), cabKey, cells: null, swapped: false, openAt: 0, startNum: indicatorNum };
    phase = "ride";
    hideEntity();
    setTimeout(() => playMotor(steps * 0.95 + 1.2), 1300);
    obs.rides++;
  }
  function rideShake() {
    if (!ride || ride.swapped && performance.now() > ride.openAt) return 0;
    const t = (performance.now() - ride.t0) / 1000;
    return t > 1.3 ? Math.sin(t * 37) * 0.4 + Math.sin(t * 11) * 0.3 : 0;
  }
  function updateRide(now) {
    if (!ride) return;
    const t = (now - ride.t0) / 1000;
    // 表示は 1 階ずつ上がっていく（矢印は ▲）
    if (t > 1.3 && !ride.swapped) {
      const k = Math.min(ride.steps, Math.floor((t - 1.3) / 0.95) + 1);
      world.setElevatorFloor(`${ride.startNum + k}F`, true);
    }
    // 走行中に行き先のセルを読んでおき、扉が閉まっている間にエリアを入れ替える（かごの中は同じ見た目）
    if (!ride.loading && t > 1.4) {
      ride.loading = true;
      fetchChunk(ride.next, 0, 0).then((cells) => { if (ride) ride.cells = cells || []; }).catch(() => { if (ride) ride.cells = []; });
    }
    if (!ride.swapped && ride.cells && t > 1.3 + ride.steps * 0.95 + 0.6) {
      if (!ride.cells.length) { ride.cells = null; ride.loading = false; return; }   // 読めなければ待ち直す
      const cab = cellMap.get(ride.cabKey);
      const ox = camX - cab.gx * CS, oz = camZ - cab.gz * CS;
      indicatorNum = ride.startNum + ride.steps;
      basement += ride.steps;
      areaGen++;
      world.resetWorld();
      cellMap.clear(); fetchedArea.clear(); mountedCells.clear(); lastChunkKey = ""; resetPlain();
      area = ride.next;
      obs.areas.add(area);
      registerCells(ride.cells);
      markFetched(0, 0, VIEW_RADIUS);
      world.setPower(true, 0);
      levelPowered = true; hidePeek();
      camX = 0 * CS + ox; camZ = -1 * CS + oz;        // 新しいエリアのかご (0,-1) の同じ位置へ
      // 平野だけは、かごではなく通りの家の中へ（扉が閉まっている間にまばたきして入れ替わる）
      if (area === "plain") {
        const s = plainHouseSpawn();
        camX = s.x; camZ = s.z; camYaw = s.yaw;
        blink(650);
      }
      updateVisibleChunks(Math.floor(camX / CS), Math.floor(camZ / CS));
      world.setBiome(cellMap.get("0,0"));
      world.setPlateText(`B${Math.max(1, basement)}F`, `地下 ${Math.max(1, basement)} 階`);
      world.setElevatorFloor(`${indicatorNum}F`, true);
      ride.swapped = true;
      ride.openAt = now + 700;
      playStartedAt = now;
      sendLog("observing");
    }
    if (ride.swapped && now > ride.openAt) {
      world.setElevatorDoor("0,-1", true);
      arrivalCabSealed = false;     // 外へ出たら閉じる（sealArrivalCab）
      world.setElevatorFloor(`${indicatorNum}F`);
      playDing();
      ride = null;
      phase = "play";
    }
  }

  // ---- 暗転 → 目覚め（床の穴に落ちる・融合体に捕まる） ----
  let trans = null;           // { kind, t0, next }
  function startTransition(kind) {
    if (trans || phase !== "play") return;
    if (allVisited()) { endRun("archived"); return; }
    phase = kind === "fall" ? "fall" : "caught";
    keys.clear();
    // lift：駐車場の屋上のエレベーター（扉が閉まり、▲ のまま降りて別エリアへ）
    // door：平野の給水塔の点検口・通り抜け家の鋼鉄の扉（開けた先の暗闇へ入って別エリアへ）
    if (kind === "fall") { obs.falls++; playFall(); } else if (kind === "lift") { obs.rides++; playDing(); playMotor(2.2); } else if (kind === "door") { obs.rides++; } else { obs.contacts++; playCaught(); }
    trans = { kind, t0: performance.now(), next: pickArea(), loaded: false, failed: false };
    // 捕まったとき：暗転していく間、融合体は目の前（1.5m）で Attack のまま（次のエリアの読み込み・目覚めで消える）
    const grab = kind === "caught" && entity.active ? Math.atan2(entity.x - camX, entity.z - camZ) : null;
    hideEntity();
    if (grab !== null) world.setEntity(true, camX + Math.sin(grab) * 150, camZ + Math.cos(grab) * 150, "Attack", grab + Math.PI, 1);
    if (blackout) {
      blackout.textContent = kind === "caught" && dogMode ? "巨大な犬に押し倒されて、顔じゅうを舐められた……" : "";
      blackout.classList.toggle("slow", kind === "caught");
      blackout.classList.add("on");
    }
    basement += 1 + Math.floor(Math.random() * 3);
    setTimeout(async () => {
      const ok = await loadArea(trans.next);
      if (!ok) { trans.failed = true; return; }
      camX = 0.5 * CS; camZ = 0.55 * CS; camYaw = 180; camPitch = 0;
      posY = 0; velY = 0; airborne = false;
      resetGravity();
      // 平野：どの来かたでも、壁で囲んだ通りの家（12 軒のどれか）の 1F の中で目を覚ます
      let home = null;
      if (area === "plain") {
        const s = plainHouseSpawn();
        camX = s.x; camZ = s.z; camYaw = s.yaw;
        home = { x: s.x, z: s.z };
        // 家の壁の当たり（通りのチャンク）が読めてからベッドの場所を選ぶ（暗転のまま最大 4 秒待つ）
        for (let w = 0; w < 80 && !plainChunks.has("0,0"); w++) await new Promise((r) => setTimeout(r, 50));
      }
      if (kind === "caught" || kind === "fall") {
        // 落ちた・捕まったとき：スタート付近の白いベッド（bed_white.glb）の上で目を覚まし、横へ降りて立つ。
        // 置ける場所が見つからないことが無いよう、3 段階で探す（findWakeSpot）
        const spot = findWakeSpot(home);
        if (spot) {
          world.placeWakeBed(spot.bedX, spot.bedZ, spot.ry);
          trans.bed = spot;
          camX = spot.standX; camZ = spot.standZ; camYaw = spot.yaw;
        }
        lastWake = { kind, area, stage: spot ? spot.stage : 0 };
      }
      trans.loaded = true;
    }, kind === "fall" ? 900 : 1400);
  }
  // 目覚めのベッドを置く場所。ベッド（1.0×2.0m）が什器（world.rectFree）にも、壁・床・天井・病院や駐車場の箱・平野の家（boxesClear）にも重ならず、
  // ベッドの横（長辺から 1.1m）に立てる向きを選ぶ。見つからないことが無いよう 3 段階で探す：
  //   1. セル (0,0) から 4 マス以内の、置き物の無い普通のセルの中央（かご・階段・2 階の階段室・柱を除く。プールは足首までの水まで）
  //   2. 7 マス以内なら置き物のあるセルも、セルの中央から ±0.7m ずらした所も
  //   3. 目を覚ます地点（平野は家の中のスポーン）のまわり 1.1〜3.2m を 16 方向
  const BED_HALF = { w: 50, d: 100 };
  let lastWake = null;        // 直近の目覚め（検証用）：{ kind, area, stage }（stage 0 はベッド無し）
  // 中心 (x, z) の幅 2hx × 奥行き 2hz・床から 5〜130cm の範囲が、当たり判定の箱と重ならないか（足・腰の高さの球を並べて調べる）
  function boxesClear(x, z, hx, hz) {
    const sx = camX, sz = camZ, sy = posY;
    camX = x; camZ = z; posY = 0;
    const boxes = [...gravBoxes()];
    camX = sx; camZ = sz; posY = sy;
    const nx = Math.max(1, Math.ceil((2 * hx - 1.6 * GRAV_R) / 40)), nz = Math.max(1, Math.ceil((2 * hz - 1.6 * GRAV_R) / 40));
    for (let i = 0; i <= nx; i++) {
      for (let j = 0; j <= nz; j++) {
        const px = x - hx + 0.8 * GRAV_R + Math.max(0, 2 * hx - 1.6 * GRAV_R) * (i / nx);
        const pz = z - hz + 0.8 * GRAV_R + Math.max(0, 2 * hz - 1.6 * GRAV_R) * (j / nz);
        for (const py of [40, 95]) {
          for (const b of boxes) if (b.m ? obbPush(px, py, pz, b) : spherePush(px, py, pz, b)) return false;
        }
      }
    }
    return true;
  }
  const GRAV_AREAS = new Set(["parking", "hospital", "plain"]);
  function standClear(x, z) {
    if (!boxesClear(x, z, 22, 22)) return false;
    return GRAV_AREAS.has(area) ? (area === "plain" || !!cellMap.get(`${Math.floor(x / CS)},${Math.floor(z / CS)}`)) : canStand(x, z, 0);
  }
  function bedAt(x, z, stage) {
    for (const along of ["z", "x"]) {
      const hx = along === "z" ? BED_HALF.w : BED_HALF.d, hz = along === "z" ? BED_HALF.d : BED_HALF.w;
      if (!world.rectFree(x, z, hx + 10, hz + 10) || !boxesClear(x, z, hx + 6, hz + 6)) continue;
      for (const side of [1, -1]) {
        const sx = along === "z" ? x + side * 110 : x, sz = along === "z" ? z : z + side * 110;
        if (!standClear(sx, sz)) continue;
        // 立つ位置はベッドの横。ベッドを背にして部屋の方を向く
        const yaw = along === "z" ? (side > 0 ? 90 : 270) : (side > 0 ? 180 : 0);
        return { bedX: x, bedZ: z, ry: along === "z" ? 0 : Math.PI / 2, standX: sx, standZ: sz, yaw, stage };
      }
    }
    return null;
  }
  function findWakeSpot(home = null) {
    const ok = (c, r) => Math.abs(c.gx) <= r && Math.abs(c.gz) <= r && c.zone !== "cab" && !c.stair && c.up?.kind !== "shaft" && !c.pillar
      && Math.abs(c.floorY ?? 0) < 40 && !c.hv;
    const near = (a, b) => Math.hypot(a.gx, a.gz - 1) - Math.hypot(b.gx, b.gz - 1);
    if (!home) {
      const strict = [...cellMap.values()].filter((c) => ok(c, 4) && !(c.props || []).length && !c.interact).sort(near);
      for (const c of strict) { const s = bedAt((c.gx + 0.5) * CS, (c.gz + 0.5) * CS, 1); if (s) return s; }
      const loose = [...cellMap.values()].filter((c) => ok(c, 7)).sort(near);
      for (const c of loose) {
        for (const [ox, oz] of [[0, 0], [70, 0], [-70, 0], [0, 70], [0, -70]]) {
          const s = bedAt((c.gx + 0.5) * CS + ox, (c.gz + 0.5) * CS + oz, 2);
          if (s) return s;
        }
      }
    }
    const h = home || { x: 0.5 * CS, z: 0.55 * CS };
    for (const r of [110, 150, 200, 260, 320]) {
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        const s = bedAt(h.x + Math.sin(a) * r, h.z + Math.cos(a) * r, 3);
        if (s) return s;
      }
    }
    return null;
  }
  function updateTransition(now) {
    if (!trans) return;
    const t = (now - trans.t0) / 1000;
    if (phase === "fall") {
      // 床を抜けて落ちる：目の高さが一気に下がる
      eyeDrop = Math.min(3.2, t * t * 7);
      camPitch = Math.max(-50, camPitch - 60 * (1 / 60));
    } else if (phase === "caught") {
      camPitch += (8 - camPitch) * 0.05;
    }
    if (trans.failed) {
      // 読み込みに失敗したら、同じ場所でそのまま目を覚ます
      trans.loaded = true;
      trans.failed = false;
      eyeDrop = 0;
    }
    if (trans.loaded && phase !== "wake") {
      phase = "wake";
      if (!entity.active) world.setEntity(false, 0, 0);
      trans.wakeAt = now + 900;
      eyeDrop = 0;
      if (eyelids) eyelids.classList.add("shut");
    }
    if (phase === "wake") {
      if (now < trans.wakeAt) return;
      if (blackout?.classList.contains("on")) { blackout.classList.remove("on"); eyelids?.classList.remove("shut"); eyelids?.classList.add("opening"); }
      // 床に倒れた姿勢（目の高さ 0.3m・天井を見上げる）から起き上がる。
      // 捕まったときはベッドの上（目の高さ 0.85m）に仰向けで目を開け、身を起こしてベッドの横へ降りる
      const k = Math.min(1, (now - trans.wakeAt) / 2600);
      const e = 1 - Math.pow(1 - k, 3);
      const bed = trans.bed;
      if (bed) {
        const m = Math.min(1, Math.max(0, (k - 0.35) / 0.65)), em = ease(m);
        world.setCamera(lerp(bed.bedX, camX, em), lerp(bed.bedZ, camZ, em), camYaw, 70 * (1 - e), 0, 0, 0.75 * (1 - em));
      } else {
        const lie = 1.3 * (1 - e);
        world.setCamera(camX, camZ, camYaw, 70 * (1 - e), 0, 0, lie);
      }
      viewport.style.filter = k < 1 ? `blur(${(1 - e) * 5}px)` : "";
      if (k >= 1) {
        eyelids?.classList.remove("opening");
        phase = "play";
        trans = null;
        camPitch = 0;
        playStartedAt = now;
        applyCamera();
      }
    }
  }
  // まばたき（階段で戻されるとき）
  function blink(ms) {
    if (!eyelids) return;
    eyelids.classList.add("shut");
    setTimeout(() => eyelids.classList.remove("shut"), ms);
  }

  // ---- 導入ムービー ----
  // スタート画面：閉店後のスーパー 1F バックヤード（地下倉庫の真上、床 3.6m）の、地下へ下りる階段の上。
  // 経路（px）：階段を下りて地下倉庫へ → 奥の鉄扉の前 → くぐる（Level 0 は蛍光灯が消えた薄暗がり）→ 背後で閉まって壁になる →
  // 振り返って壁のスイッチの前で操作が渡る → プレイヤーが [E] で押した瞬間に蛍光灯が近い順に一斉に点く。
  // スイッチ前は、部屋の東の出入口（セル (3,-2) の東の辺）の陰から融合体がうっすら覗いては引っ込む（無害・捕獲判定なし）。点灯した時にはもういない
  const ease = (k) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
  const lerp = (a, b, k) => a + (b - a) * k;
  // 1F の踊り場（セル (0,4)）。待機中はバックヤード（西の壁の棚・段ボール）の方を向き、始まると振り返って北へ下りる
  const STORE_TOP = { x: 170, z: 1530, yaw: -55, pitch: -6 };
  const MOVIE = [
    // [開始 ms, 終了 ms, 始点 {x,z,yaw,pitch}, 終点, 歩くか]
    [0, 1400, { x: 170, z: 1530, yaw: -55, pitch: -6 }, { x: 170, z: 1500, yaw: 0, pitch: -12 }, false],
    [1400, 5600, { x: 170, z: 1500, yaw: 0, pitch: -12 }, { x: 170, z: 560, yaw: 0, pitch: -3 }, true],
    [5600, 7600, { x: 170, z: 560, yaw: 0, pitch: -3 }, { x: 170, z: 78, yaw: 0, pitch: 1 }, true],
    [7600, 8600, { x: 170, z: 78, yaw: 0, pitch: 1 }, { x: 170, z: 72, yaw: 0, pitch: 0 }, false],
    [8600, 10400, { x: 170, z: 72, yaw: 0, pitch: 0 }, { x: 175, z: -170, yaw: 3, pitch: 1 }, true],
    [10400, 11800, { x: 175, z: -170, yaw: 3, pitch: 1 }, { x: 175, z: -170, yaw: 72, pitch: 0 }, false],   // 出入口の方へ目をやる（yaw は setupIntroExit で出入口の向きに合わせる）
    [11800, 12600, { x: 175, z: -170, yaw: 72, pitch: 0 }, { x: 222, z: -92, yaw: 158, pitch: -12 }, true],
    [12600, 13200, { x: 222, z: -92, yaw: 158, pitch: -12 }, { x: 228, z: -80, yaw: 160, pitch: -14 }, false],
  ];
  const MOVIE_END = 13200;
  const T_OPEN = 7600, T_CLOSE = 9800, T_SEAL = 10300;
  let movie = null;           // { t0, flags }
  const introStage = document.getElementById("opening-stage");
  // ムービー中の目の高さ：踊り場（2 階の床）→ 段 → 地下倉庫の床
  function movieCamera(bob) {
    posY = groundAt(camX, camZ, posY);
    const gx = Math.floor(camX / CS), gz = Math.floor(camZ / CS);
    updateFloorView(gx, gz);
    world.setCamera(camX, camZ, camYaw, camPitch, bob, 0, -posY / 100);
    ensureChunkAround(gx, gz);
    const cell = cellAt();
    if (cell) world.setBiome(cell);
  }
  function introIdle(now) {
    // クリック待ち：薄暗いスーパー 1F のバックヤードで、地下へ下りる階段の上に立っている
    const t = now / 1000;
    camX = STORE_TOP.x; camZ = STORE_TOP.z;
    camYaw = STORE_TOP.yaw + Math.sin(t * 0.3) * 2; camPitch = STORE_TOP.pitch + Math.sin(t * 0.5) * 0.6;
    posY = FLOOR_H;
    movieCamera(0);
    world.setExposure(0.8 * (Math.random() < 0.01 ? 0.75 : 1));
  }
  function startMovie() {
    if (movie || phase !== "intro") return;
    movie = { t0: performance.now(), flags: {} };
    introStage?.classList.add("playing");
    startAudio();
    lockPointer();
  }
  // ---- スイッチ前に覗く融合体（見た目だけ。entity.active は立てないので追跡・捕獲は起きない） ----
  // 開始部屋の出入口はシードで東・西・北（セル (0,-1) の startExit）。スイッチの前 (175,-170) から出入口ごしに見える所まで、廊下の陰から顔を出しては引っ込む
  //   東 (3,-2)：北へ折れる角 (5,-2) で、北の廊下の陰 → 出入口の真正面
  //   西 (0,-2)：北へ折れた先の廊下 (-2,-4) 付近。出入口を斜めに抜ける視線の先
  //   北 (2,-5)：まっすぐ北の廊下の奥、折れる角 (2,-8) → 出入口のすぐ先
  const PEEKS = {
    E: { hx: 1870, hz: -1000, sx: 1870, sz: -540 },
    W: { hx: -510, hz: -2000, sx: -510, sz: -1450 },
    N: { hx: 850, hz: -2550, sx: 850, sz: -1980 },
  };
  let PEEK = { ...PEEKS.E, period: 5200 };
  let introExitSet = false;
  // 出入口の向きに合わせて、覗く位置と「出入口の方へ目をやる」向きを決める（セル (0,-1) が読めてから 1 回）
  function setupIntroExit() {
    if (introExitSet) return;
    const c = cellMap.get("0,-1");
    if (!c) return;
    introExitSet = true;
    const dir = c.startExit?.dir || "E";
    PEEK = { ...(PEEKS[dir] || PEEKS.E), period: 5200 };
    const look = Math.atan2(PEEK.sx - 175, -(PEEK.sz + 170)) * 180 / Math.PI;   // -180〜180（直前の yaw 3 から近回り）
    MOVIE[5][3].yaw = look;
    MOVIE[6][2].yaw = look;
    // 続く振り返り（スイッチの方、yaw 158）も近回りに：差が 180° を超えるなら 360° ずらす（同じ向き）
    MOVIE[6][3].yaw = 158 - look > 180 ? 158 - 360 : 158;
  }
  let peekShown = false;
  function updatePeek(now) {
    if (levelPowered || area !== "lobby" || sealState < 1) { hidePeek(); return; }
    const ph = (now % PEEK.period) / PEEK.period;
    // 0〜0.25 出てくる / 〜0.55 じっとして少し揺れる / 〜0.75 引っ込む / 残りは隠れている
    let k = ph < 0.25 ? ease(ph / 0.25) : ph < 0.55 ? 1 : ph < 0.75 ? 1 - ease((ph - 0.55) / 0.2) : 0;
    // 近づかれたら引っ込んだまま
    if (Math.hypot(camX - PEEK.sx, camZ - PEEK.sz) < 700) k = 0;
    const sway = Math.sin(now / 420) * 10 * k;
    world.setEntity(true, lerp(PEEK.hx, PEEK.sx, k) + sway, lerp(PEEK.hz, PEEK.sz, k));
    peekShown = true;
  }
  function hidePeek() {
    if (!peekShown) return;
    peekShown = false;
    if (!entity.active) world.setEntity(false, 0, 0);
  }
  // 壁のスイッチを [E] で押した瞬間：Level 0 の照明・霧・蛍光灯を立ち上げ、覗いていた融合体は消す
  function pressLightSwitch(now) {
    if (levelPowered) return;
    levelPowered = true;
    hidePeek();
    world.setLightSwitch(true);
    const c = cellMap.get("0,-1");
    if (c) c.interact = null;
    remount("0,-1");
    playClick();
    world.setPower(true, now);
    playRelay();
    playStartedAt = now;   // 敵の出現タイマーは照明が点いてから
  }
  function updateMovie(now) {
    if (!movie) { introIdle(now); return; }
    const t = movie.freeze ?? now - movie.t0, F = movie.flags;
    setupIntroExit();
    const seg = MOVIE.find(([a, b]) => t >= a && t < b) || MOVIE[MOVIE.length - 1];
    const [a, b, p0, p1, walk] = seg;
    const k = ease(Math.min(1, (t - a) / (b - a)));
    const bob = walk && settings.bob ? Math.sin((t / 1000) * 9) * 3 : 0;
    camX = lerp(p0.x, p1.x, k); camZ = lerp(p0.z, p1.z, k);
    camYaw = lerp(p0.yaw, p1.yaw, k); camPitch = lerp(p0.pitch, p1.pitch, k);
    movieCamera(bob);
    world.setExposure(Math.min(1, 0.8 + t / 2000 * 0.1));
    if (walk && Math.floor(t / 520) !== F.lastStep) { F.lastStep = Math.floor(t / 520); playStep(0.35); }
    // 出来事
    if (t > T_OPEN && !F.open) { F.open = true; world.toggleDoor("0,0"); playDoor(true, true); }
    if (t > T_CLOSE && !F.close) { F.close = true; world.toggleDoor("0,0"); playThud(); sealState = 1; }
    if (t > T_SEAL && !F.seal) { F.seal = true; sealNow(); }
    updatePeek(now);
    // スイッチの前で、導入の流れのまま自動で押す（[E] の案内は出さない）→ 蛍光灯が点いて操作が渡る
    if (t >= MOVIE_END && !F.on) {
      F.on = true;
      pressLightSwitch(now);
      handControl(now);
    }
    if (caption && t > 3600) caption.classList.add("gone");
  }
  function sealNow() {
    sealState = 2;
    for (const k of ["0,0", "0,-1"]) {
      const c = cellMap.get(k);
      if (c) { sealPatch(c); remount(k); }
    }
  }
  function remount(k) {
    const c = cellMap.get(k);
    if (c && mountedCells.has(k)) world.remountCell(c);
  }
  function handControl(now) {
    phase = "play";
    movie = null;
    playStartedAt = levelPowered ? now : 0;   // 照明が点くまで敵は出ない
    introStage?.classList.add("hidden");
    document.body.classList.remove("in-opening");
    world.setExposure(1);
    applyCamera();
    sendLog("observing");
  }
  // ---- タイトル・メニュー（#opening-stage）：「探索を始める」を押したときだけ導入ムービーが始まる ----
  // 画面のほかの場所のクリックやキーでは始まらない（操作方法・設定を見ている最中の誤操作を防ぐ）。音と視点のロックにユーザー操作が要るので、ボタンの click の中で startMovie を呼ぶ
  const titlePanes = { main: document.getElementById("tm-main"), howto: document.getElementById("tm-howto"), settings: document.getElementById("tm-settings") };
  function showTitlePane(which) {
    for (const [k, el] of Object.entries(titlePanes)) el?.classList.toggle("hidden", k !== which);
    // 設定は一時停止メニューの #pause-settings をタイトルへ移して使い、閉じたら元の場所へ戻す（項目・保存先は 1 つ）
    if (which === "settings") { titlePanes.settings?.appendChild(pauseSettings); pauseSettings?.classList.remove("hidden"); }
    else restorePauseSettings();
    const first = titlePanes[which]?.querySelector("button, input, select");
    first?.focus({ preventScroll: true });
  }
  document.getElementById("btn-start")?.addEventListener("click", (e) => {
    e.currentTarget.blur();
    restorePauseSettings();
    startMovie();              // メニューは CSS（.playing）でフェードアウトし、そのままムービーへ
  });
  document.getElementById("btn-howto")?.addEventListener("click", () => showTitlePane("howto"));
  document.getElementById("btn-howto-back")?.addEventListener("click", () => showTitlePane("main"));
  document.getElementById("btn-title-settings")?.addEventListener("click", () => showTitlePane("settings"));

  // ---- インタラクト ----
  function openModal() {
    modalOpen = true;
    dragging = false;
    keys.clear();
    if (document.pointerLockElement) document.exitPointerLock();
  }
  function closeAllModals() {
    modalOpen = false;
    ["arcade-modal", "can-modal"].forEach((id) => document.getElementById(id)?.classList.add("hidden"));
    const iframe = document.getElementById("arcade-iframe");
    if (iframe) iframe.src = "about:blank";   // ゲームのループ・音を残さない
    document.getElementById("arcade-tabs")?.replaceChildren();
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) document.activeElement.blur();
    if (phase === "play" || phase === "ride") lockPointer();
  }
  // ---- ゲーム台：CRT 画面内のセレクター（3 本）。覗き込んだ台のゲームを最初に選ぶ ----
  const GAMES = Array.isArray(boot.games) && boot.games.length ? boot.games : [];
  function selectArcade(t) {
    document.getElementById("arcade-title").textContent = `${t.name} — ${t.desc}`;
    document.getElementById("arcade-ext").href = t.url;
    document.getElementById("arcade-iframe").src = t.url;
    for (const b of document.querySelectorAll("#arcade-tabs .arcade-tab")) {
      const on = b.dataset.id === t.id;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    }
  }
  function openArcade(term) {
    const list = GAMES.length ? GAMES : [term];
    const tabs = document.getElementById("arcade-tabs");
    tabs.replaceChildren(...list.map((t) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "arcade-tab"; b.dataset.id = t.id; b.textContent = t.name;
      b.setAttribute("role", "tab");
      b.addEventListener("click", () => selectArcade(t));
      return b;
    }));
    selectArcade(list.find((t) => t.id === term?.id) || list[0]);
    document.getElementById("arcade-modal").classList.remove("hidden");
  }
  // iframe の中にフォーカスがあると ESC が親に届かない：同じオリジンのゲームは keydown を拾い、同梱ゲームは postMessage で閉じる
  const arcadeFrame = document.getElementById("arcade-iframe");
  arcadeFrame?.addEventListener("load", () => {
    try {
      arcadeFrame.contentWindow.addEventListener("keydown", (e) => { if (e.key === "Escape" && modalOpen) closeAllModals(); });
    } catch { /* 別オリジン（ARCADE-02）は ESC ボタン／閉じるボタンで */ }
  });
  window.addEventListener("message", (e) => {
    if (e.origin === location.origin && e.source === arcadeFrame?.contentWindow && e.data?.type === "arcade:close" && modalOpen) closeAllModals();
  });
  function triggerInteract() {
    if (!activeInteract || modalOpen || bookOpen || paused || (phase !== "play" && phase !== "ride")) return;
    const it = activeInteract, key = activeInteractKey;
    if (it.kind === "elevator_in") { if (phase === "play") startRide(key); return; }
    if (phase === "ride") return;
    if (it.kind === "vending" && vendingLeft(key) <= 0) return;
    if (it.kind === "door" || it.kind === "door_fake") { playDoor(world.toggleDoor(key)); return; }
    if (it.kind === "light_switch") { pressLightSwitch(performance.now()); return; }
    if (it.kind === "steel_door") { if (!world.isDoorOpen(key)) { world.toggleDoor(key); playDoor(true, true); } return; }
    if (it.kind === "elevator") { callElevator(it); return; }
    if (it.kind === "slide") { startSlide(cellMap.get(key)?.slide); return; }
    if (it.kind === "roof_lift") { callLift(it); return; }
    if (it.kind === "plain_gate") { if (!plainGateOpen) { plainGateOpen = true; world.openPlainGate(); playDoor(true, true); } return; }
    if (it.kind === "plain_lift") { callLift(it); return; }
    if (it.kind === "plain_door") { if (phase === "play") { playDoor(true, true); startTransition("door"); } return; }
    if (it.kind === "library_exit") { openLibraryExit(key); return; }
    if (it.kind === "library_tome") { openForbiddenTome(key); return; }
    if (it.kind === "hdoor") { hospDoorOpen.add(it.i); world.openHDoor(it.i); playDoor(true); return; }
    if (it.kind === "elev_wing") { world.pressElevator(); flashPrompt("……ランプは点いたが、何も来ない"); return; }
    if (it.kind === "book") { openBook("aozora"); return; }
    if (it.kind === "logbook") { openBook("logs"); return; }
    if (it.kind === "ownlog") { openBook("own"); return; }
    if (it.kind === "arcade") {
      openModal();
      openArcade(it.term);
    } else if (it.kind === "vending") {
      openModal();
      vendingDispensed.set(key, (vendingDispensed.get(key) || 0) + 1);
      document.getElementById("can-modal").classList.remove("hidden");
    }
  }
  // 図書館の異質な本棚：手前へ扉のように開き（約 1.1 秒）、奥の暗闇へ吸い込まれるように別エリアへ（遷移 door）
  let libExitAt = 0;
  function openLibraryExit(key) {
    if (phase !== "play" || libExitAt) return;
    const c = cellMap.get(key);
    if (c) c.interact = null;            // 二度押せない（[E] の案内も消える）
    world.openSecretShelf(key);
    playDoor(true, true);
    libExitAt = performance.now();
    keys.clear();
    setTimeout(() => { libExitAt = 0; if (phase === "play" && area === "library") startTransition("door"); }, 1150);
  }
  // 閲覧台の禁書：開くと白紙のページに自分の足取りが書き足されていき、そのまま吸い込まれるように暗転して別エリアへ
  function openForbiddenTome(key) {
    if (phase !== "play" || libExitAt) return;
    const c = cellMap.get(key);
    if (c) c.interact = null;
    playPage();
    flashPrompt("……白紙のページに、いまの自分の足取りが書き足されていく", 1500);
    libExitAt = performance.now();
    keys.clear();
    setTimeout(() => { libExitAt = 0; if (phase === "play" && area === "library") startTransition("door"); }, 1300);
  }
  document.getElementById("btn-drink-can")?.addEventListener("click", () => { stamina = 100; exhausted = false; closeAllModals(); });
  ["arcade-close", "btn-close-can"].forEach((id) => document.getElementById(id)?.addEventListener("click", closeAllModals));

  // ---- 本（生成り紙の見開き。[E] / ESC で閉じる） ----
  const bookModal = document.getElementById("book-modal");
  const bookTitle = document.getElementById("book-title");
  const bookAuthor = document.getElementById("book-author");
  const bookBody = document.getElementById("book-body");
  const bookSource = document.getElementById("book-source");
  const bookStamp = document.getElementById("book-stamp");
  let logCursor = 0;
  const STATUS_JA = { observing: "観測中", lost: "通信途絶" };
  // 取得に失敗した本は文字化けで出す（UTF-8 を Shift_JIS として読んだような崩れ方）
  const MOJI = "縺繧譁蟄怜喧縺代€繝ｻ螟ｱ謨励ヱ繧ｹ蜿門ｾ礼ｵ先棡繧ｨ繝ｩ繝ｼ譛ｪ遏･縺ｮ譛ｬ譁�ｒ隱ｭ縺ｿ霎ｼ繧√∪縺帙ｓ縲ゅ�ｽ";
  const mojibake = (n) => Array.from({ length: n }, (_, i) => (i % 23 === 22 ? "\n" : MOJI[(Math.random() * MOJI.length) | 0])).join("");
  const showMojibake = () => showBook({ title: mojibake(7), author: mojibake(4), body: mojibake(260), source: "",
    stamp: "判読不能", stampKind: "lost" });
  function fmtTime(sec) { const m = Math.floor(sec / 60), s = Math.floor(sec % 60); return `${m} 分 ${String(s).padStart(2, "0")} 秒`; }
  function logText(e, own) {
    const areas = (e.areas || []).map((a) => AREA_NAME[LEGACY_AREA[a] || a] || a).join("、");
    return [
      `観測開始　${e.started || "—"}`,
      `滞在時間　${fmtTime(e.t || 0)}`,
      `移動距離　${Math.round(e.dist || 0)} メートル`,
      `疾走回数　${e.sprints || 0} 回`,
      `異常区画での立ち止まり　${e.stops || 0} 回`,
      `融合体との接触　${e.contacts || 0} 回`,
      `落下　${e.falls || 0} 回　昇降機　${e.rides || 0} 回`,
      `経由した階層　${areas || "—"}`,
      `最終観測地点　${AREA_NAME[LEGACY_AREA[e.area] || e.area] || "—"}`,
      own ? "（この記録は現在も書き足されている）" : `最終更新　${e.updated || "—"}`,
    ].join("\n");
  }
  function showBook({ title, author, body, source, stamp, stampKind = "" }) {
    bookTitle.textContent = title;
    bookAuthor.textContent = author;
    bookBody.textContent = body;
    bookSource.textContent = source;
    bookStamp.textContent = stamp;
    bookStamp.dataset.kind = stampKind;
  }
  async function openBook(kind) {
    bookOpen = true;
    keys.clear();
    bookModal.classList.remove("hidden");
    playPage();
    showBook({ title: "……", author: "", body: "頁をめくっている。", source: "", stamp: "" });
    if (kind === "own") {
      const e = { ...ownEntry(), started: startedAt };
      showBook({ title: "観測記録", author: `被験者 #${obsId.slice(0, 4)}（あなた）`, body: logText(e, true), source: "テスター自動観測記録", stamp: "観測中", stampKind: "observing" });
      return;
    }
    if (kind === "logs") {
      try {
        const d = await (await fetch(`api_log.php?list=1&self=${obsId}`)).json();
        const list = d.logs || [];
        if (!bookOpen) return;
        if (!list.length) throw new Error("empty");
        const e = list[logCursor++ % list.length];
        showBook({ title: `観測記録　第 ${e.no} 号`, author: `被験者 #${e.tag}`, body: logText(e, false), source: "テスター自動観測記録",
          stamp: STATUS_JA[e.status] || "通信途絶", stampKind: e.status });
      } catch (err) {
        if (bookOpen) showMojibake();
      }
      return;
    }
    try {
      const d = await (await fetch(`api_book.php?t=${Date.now()}`)).json();
      if (!bookOpen) return;
      if (d?.kind !== "aozora") { showMojibake(); return; }
      showBook({ title: d.title || "無題", author: d.author || "", body: d.body || "", source: "青空文庫より（パブリックドメイン）",
        stamp: "青空文庫", stampKind: "aozora" });
    } catch (err) {
      if (bookOpen) showMojibake();
    }
  }
  function closeBook() {
    if (!bookOpen) return;
    bookOpen = false;
    bookModal.classList.add("hidden");
    playPage();
    lockPointer();
  }
  document.getElementById("book-close")?.addEventListener("click", closeBook);

  // ---- 観測記録の送信 ----
  const startedAt = new Date().toLocaleString("ja-JP", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  function ownEntry() {
    return { t: Math.round(obs.t), dist: Math.round(obs.dist), sprints: obs.sprints, stops: obs.stops, contacts: obs.contacts,
      falls: obs.falls, rides: obs.rides, area, areas: [...obs.areas], status: obs.status };
  }
  function sendLog(status, beacon = false) {
    obs.status = status;
    const body = JSON.stringify({ id: obsId, ...ownEntry(), status });
    try {
      if (beacon && navigator.sendBeacon) navigator.sendBeacon("api_log.php", new Blob([body], { type: "text/plain" }));
      else fetch("api_log.php", { method: "POST", headers: { "Content-Type": "text/plain" }, body, keepalive: true }).catch(() => {});
    } catch (e) {}
  }
  setInterval(() => { if (phase !== "intro" && phase !== "ended" && !document.hidden) sendLog("observing"); }, 20000);
  // タブを閉じた・隠した：通信途絶として送る（戻ってきたら次の定期送信で「観測中」に戻る）
  window.addEventListener("pagehide", () => { if (phase !== "intro") sendLog("lost", true); });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && phase !== "intro") sendLog("lost", true);
    else if (!document.hidden && phase !== "intro" && phase !== "ended") sendLog("observing");
  });

  // ---- 終わり：本にされて無限図書館へ収められる ----
  // archived：全 6 層を巡ったあとの次の遷移で、巨大な開いた本の上へ落ち、本が閉じる
  // manual：ESC メニューの「探索を終える」。落下は無く、開いた本が閉じるだけ
  const ENDING_TEXT = {
    archived: { title: "一冊として保管された",
      lead: "全 6 層を巡った末、落ちた先は見開きの大きな本だった。ページが閉じ、あなたの歩みは無限図書館の書架へ収められた。" },
    manual: { title: "記録は閉じられた",
      lead: "ここで探索を終えた。途中までの歩みは一冊の記録として無限図書館の書架へ収められた。" },
  };
  // 本が閉じた音：紙のあおり（バサッ）と、低く短い着地（ドン）。master を通すので音量設定・0 でミュートに従う
  const playBookShut = () => { burst(1400, 0.7, 0.22, 0.03, 0.22, "bandpass"); setTimeout(() => { tone(64, 38, 0.45, 0.006, 0.55); burst(220, 0.8, 0.3, 0.004, 0.3, "lowpass"); }, 70); };
  let endingKind = null;
  function endRun(kind = "manual") {
    if (phase === "ended") return;
    if (kind !== "archived") kind = "manual";
    endingKind = kind;
    phase = "ended";
    setPaused(false);
    keys.clear();
    hideEntity();
    sendLog("lost");
    if (document.pointerLockElement) document.exitPointerLock();
    const text = ENDING_TEXT[kind];
    const log = logText({ ...ownEntry(), started: startedAt }, false).replace(/\n?最終更新.*$/, "");
    document.getElementById("ending-title").textContent = text.title;
    document.getElementById("ending-lead").textContent = text.lead;
    document.getElementById("ending-log").textContent = log;
    const st = document.getElementById("ending-stamp");
    st.textContent = "収蔵済";
    st.dataset.kind = "archived";
    // 3D の終わりの演出：暗闇の中、巨大な開いた本の見開き（左に観測記録の前半・右に後半）へ落ち、
    // 左右のページがカメラごと閉じる → 暗転 → 観測記録のカード（three_world.js の startEndingBook）
    const lines = log.split("\n"), half = Math.ceil(lines.length / 2);
    document.body.classList.add("is-ending");   // 中心の点・[E] の表示・操作ガイドを消す（style.css）
    let shown = false;
    const showEnding = () => {
      if (shown) return;
      shown = true;
      document.getElementById("ending")?.classList.remove("hidden");
      startEndingIdle();
    };
    try {
      const T = world.startEndingBook({
        left: lines.slice(0, half), right: lines.slice(half), kind,
        onLand: () => { if (kind === "archived") playThud(); },
        onClose: () => playPage(),
        onShut: () => playBookShut(),
        onDone: showEnding,
      });
      // 描画が止まっていても（タブが裏など）カードは必ず出す
      setTimeout(showEnding, (T.done + 1.5) * 1000);
    } catch (e) {
      console.error(e);
      showEnding();
    }
  }
  document.getElementById("btn-again")?.addEventListener("click", () => location.reload());
  // 終了画面：観測記録を読む時間は残しつつ、無操作が ENDING_IDLE_S 秒続いたら自動で最初（スタート画面）へ戻る。残り秒数を控えめに出す
  const ENDING_IDLE_S = 105;
  let endingShownAt = 0, endingIdleAt = 0, endingTimer = 0;
  function startEndingIdle() {
    endingShownAt = endingIdleAt = performance.now();
    const el = document.getElementById("ending-auto");
    clearInterval(endingTimer);
    const tick = () => {
      const left = Math.ceil(ENDING_IDLE_S - (performance.now() - endingIdleAt) / 1000);
      if (left <= 0) { clearInterval(endingTimer); location.reload(); return; }
      if (el) el.textContent = `操作がなければ ${left} 秒後に最初へ戻ります`;
    };
    tick();
    endingTimer = setInterval(tick, 1000);
  }
  const endingActive = () => phase === "ended" && endingShownAt > 0;
  for (const ev of ["mousemove", "mousedown", "wheel", "touchstart", "keydown"]) {
    window.addEventListener(ev, () => { if (endingActive()) endingIdleAt = performance.now(); }, { passive: true });
  }
  document.getElementById("ending")?.addEventListener("scroll", () => { if (endingActive()) endingIdleAt = performance.now(); }, true);

  // ---- 一時停止メニュー・設定 ----
  const pauseMenu = document.getElementById("pause-menu");
  const pauseMain = document.getElementById("pause-main");
  const pauseSettings = document.getElementById("pause-settings");
  const pauseSettingsHome = pauseSettings?.parentNode, pauseSettingsNext = pauseSettings?.nextSibling;
  function restorePauseSettings() {
    if (!pauseSettings || pauseSettings.parentNode === pauseSettingsHome) return;
    pauseSettingsHome.insertBefore(pauseSettings, pauseSettingsNext);
    pauseSettings.classList.add("hidden");
  }
  function showPausePane(which) {
    pauseMain?.classList.toggle("hidden", which !== "main");
    pauseSettings?.classList.toggle("hidden", which !== "settings");
  }
  function setPaused(p) {
    if (p && (phase === "intro" || phase === "ended" || modalOpen || bookOpen)) return;
    paused = p;
    pausedAt = performance.now();
    pauseMenu?.classList.toggle("hidden", !p);
    document.body.classList.toggle("paused", p);
    if (p) {
      keys.clear();
      dragging = false;
      showPausePane("main");
      if (document.pointerLockElement) document.exitPointerLock();
    }
  }
  function lockPointer() {
    if (document.pointerLockElement === viewport || !viewport.requestPointerLock) return;
    try { Promise.resolve(viewport.requestPointerLock()).catch(() => {}); } catch (e) {}
  }
  function resume() { setPaused(false); lockPointer(); }
  document.addEventListener("pointerlockchange", () => {
    if (document.pointerLockElement === viewport) return;
    if ((phase === "play" || phase === "ride") && !modalOpen && !bookOpen && !paused) setPaused(true);
  });
  document.getElementById("btn-resume")?.addEventListener("click", resume);
  document.getElementById("btn-settings")?.addEventListener("click", () => showPausePane("settings"));
  // 設定の「戻る」：タイトルから開いているときはタイトルのメニューへ、一時停止中は一時停止メニューへ
  document.getElementById("btn-settings-back")?.addEventListener("click", () => {
    if (phase === "intro" && !movie) showTitlePane("main");
    else showPausePane("main");
  });
  document.getElementById("btn-quit")?.addEventListener("click", () => endRun("manual"));

  const bindRange = (id, labelId, get, set, fmt) => {
    const el = document.getElementById(id), lb = document.getElementById(labelId);
    if (!el) return;
    el.value = String(get());
    const show = () => { if (lb) lb.textContent = fmt(get()); };
    el.addEventListener("input", () => { set(Number(el.value)); saveSettings(); show(); });
    el.addEventListener("change", () => el.blur());
    show();
  };
  bindRange("set-sens", "set-sens-v", () => settings.sens, (v) => { settings.sens = v || SENS_DEFAULT; }, (v) => (v / SENS_DEFAULT).toFixed(1) + "x");
  bindRange("set-volume", "set-volume-v", () => settings.volume, (v) => {
    settings.volume = v;
    if (master) master.gain.setTargetAtTime(v, audioCtx.currentTime, 0.05);
  }, (v) => Math.round(v * 100) + "%");
  const setBob = document.getElementById("set-bob");
  if (setBob) {
    setBob.checked = !!settings.bob;
    setBob.addEventListener("change", () => { settings.bob = setBob.checked; saveSettings(); });
  }
  const setQualityEl = document.getElementById("set-quality");
  if (setQualityEl) {
    setQualityEl.value = settings.quality;
    setQualityEl.addEventListener("change", () => { settings.quality = setQualityEl.value; saveSettings(); world.setQuality(settings.quality); });
  }
  // 規制モードも localStorage に残す（タイトルの設定で選んでから始められる）
  const setDog = document.getElementById("set-dog");
  const applyDog = (on) => {
    dogMode = !!on;
    document.body.dataset.mode = dogMode ? "dog" : "normal";
    world.setDogMode(dogMode);
  };
  if (setDog) {
    setDog.checked = !!settings.dog;
    if (settings.dog) applyDog(true);
    setDog.addEventListener("change", () => { settings.dog = setDog.checked; saveSettings(); applyDog(setDog.checked); });
  }

  // ---- 音（Web Audio）：蛍光灯の唸り・足音・扉・鉄扉・スイッチ・リレー・エレベーター・落下・捕獲・頁 ----
  let audioCtx = null, master = null, humGain = null, humLevel = -1;
  function startAudio() {
    if (audioCtx) { audioCtx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audioCtx = new AC();
    master = audioCtx.createGain();
    master.gain.value = settings.volume;
    master.connect(audioCtx.destination);
    humGain = audioCtx.createGain();
    humGain.gain.value = 0;
    humGain.connect(master);
    const lp = audioCtx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 480;
    lp.connect(humGain);
    for (const [f, g] of [[60, 0.032], [120, 0.014]]) {
      const o = audioCtx.createOscillator(), og = audioCtx.createGain();
      o.type = "sawtooth";
      o.frequency.value = f;
      og.gain.value = g;
      o.connect(og);
      og.connect(lp);
      o.start();
    }
    setHum(phase === "intro" ? 0.03 : 0.35);
  }
  // 雨（帯域のノイズ）と風（低域のノイズを揺らす）：駐車場で、天気が rain / storm のとき（風は風速に応じて）
  let rainGain = null, windGain = null, windLfo = null;
  function updateWeatherAudio() {
    const out = (area === "parking" || area === "plain") && phase !== "intro";
    const rainL = out ? ({ rain: 0.05, storm: 0.09 }[weatherSky] || 0) : 0;
    const windL = out ? Math.min(0.06, 0.008 + weatherWind * 0.0018) : 0;
    weatherAudio = { rain: rainL, wind: +windL.toFixed(4), ctx: !!audioCtx };
    if (!audioCtx) return;
    if (!rainGain) {
      const mk = (type, freq, q) => {
        const n = noise(), f = audioCtx.createBiquadFilter(), g = audioCtx.createGain();
        n.loop = true; f.type = type; f.frequency.value = freq; f.Q.value = q; g.gain.value = 0;
        n.connect(f); f.connect(g); g.connect(master); n.start();
        return { g, f };
      };
      rainGain = mk("bandpass", 2600, 0.5).g;
      const w = mk("lowpass", 380, 0.7);
      windGain = w.g;
      windLfo = audioCtx.createOscillator();
      const lg = audioCtx.createGain();
      windLfo.frequency.value = 0.13; lg.gain.value = 160;
      windLfo.connect(lg); lg.connect(w.f.frequency); windLfo.start();
    }
    rainGain.gain.setTargetAtTime(rainL, audioCtx.currentTime, 0.8);
    windGain.gain.setTargetAtTime(windL, audioCtx.currentTime, 0.8);
  }
  let weatherAudio = { rain: 0, wind: 0 };
  function setHum(level) {
    if (!humGain || level === humLevel) return;
    humLevel = level;
    humGain.gain.setTargetAtTime(level, audioCtx.currentTime, level === 0 ? 0.03 : 0.5);
  }
  let noiseBuf = null;
  function noise() {
    if (!noiseBuf) {
      noiseBuf = audioCtx.createBuffer(1, audioCtx.sampleRate, audioCtx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const n = audioCtx.createBufferSource();
    n.buffer = noiseBuf;
    return n;
  }
  function env(g, t, peak, attack, release) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + release);
  }
  function burst(freq, q, peak, attack, release, type = "bandpass") {
    if (!audioCtx) return;
    const t = audioCtx.currentTime;
    const n = noise(), f = audioCtx.createBiquadFilter(), g = audioCtx.createGain();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    env(g, t, peak, attack, release);
    n.connect(f); f.connect(g); g.connect(master); n.start(t); n.stop(t + attack + release + 0.1);
  }
  function tone(f0, f1, peak, attack, release, type = "sine") {
    if (!audioCtx) return;
    const t = audioCtx.currentTime;
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f1, t + attack + release);
    env(g, t, peak, attack, release);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + attack + release + 0.1);
  }
  const playThud = () => { tone(72, 30, 0.9, 0.008, 1.3); burst(260, 0.7, 0.6, 0.005, 0.5, "lowpass"); };
  const playDoor = (open, heavy = false) => burst(heavy ? 380 : open ? 900 : 650, 6, heavy ? 0.5 : 0.22, 0.05, heavy ? 0.9 : 0.35);
  const playStep = (v = 0.3) => burst(180 + Math.random() * 60, 1.2, 0.08 * v * 3, 0.004, 0.09, "lowpass");
  const playClick = () => { burst(2400, 4, 0.25, 0.002, 0.04); tone(900, 700, 0.08, 0.002, 0.05, "square"); };
  const playRelay = () => { for (let i = 0; i < 5; i++) setTimeout(() => { burst(500 + Math.random() * 300, 3, 0.18, 0.003, 0.08); }, i * 90 + Math.random() * 60); };
  const playDing = () => { tone(1320, 1310, 0.12, 0.005, 1.2); setTimeout(() => tone(1050, 1045, 0.1, 0.005, 1.3), 260); };
  const playPage = () => burst(3000, 0.8, 0.08, 0.02, 0.18, "highpass");
  const playFall = () => { burst(400, 0.6, 0.5, 0.05, 1.0, "lowpass"); tone(220, 40, 0.3, 0.05, 1.0, "sawtooth"); };
  // 捕まったとき：派手な音は鳴らさず、遠くで家具がきしむような低い音だけ
  const playCaught = () => { tone(70, 48, 0.12, 0.25, 1.8, "sine"); burst(160, 0.9, 0.08, 0.2, 1.4, "lowpass"); };
  function playMotor(sec = 4.5) {
    if (!audioCtx) return;
    const t = audioCtx.currentTime;
    const o = audioCtx.createOscillator(), f = audioCtx.createBiquadFilter(), g = audioCtx.createGain();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(42, t);
    o.frequency.linearRampToValueAtTime(55, t + 1.5);
    f.type = "lowpass"; f.frequency.value = 220;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.22, t + 1.0);
    g.gain.setValueAtTime(0.22, t + Math.max(1.1, sec - 1.5));
    g.gain.exponentialRampToValueAtTime(0.0001, t + sec);
    o.connect(f); f.connect(g); g.connect(master); o.start(t); o.stop(t + sec + 0.1);
  }

  // ---- 入力 ----
  viewport.addEventListener("click", () => { if ((phase === "play" || phase === "ride") && !modalOpen && !bookOpen && !paused) lockPointer(); });
  viewport.addEventListener("mousedown", (e) => {
    if ((phase !== "play" && phase !== "ride") || modalOpen || bookOpen || paused) return;
    if (e.button === 2) document.body.classList.add("is-zooming");
    else dragging = true;
  });
  viewport.addEventListener("contextmenu", (e) => e.preventDefault());
  window.addEventListener("mouseup", (e) => { if (e.button === 2) document.body.classList.remove("is-zooming"); dragging = false; });
  window.addEventListener("blur", () => { keys.clear(); dragging = false; document.body.classList.remove("is-zooming"); });
  window.addEventListener("mousemove", (e) => {
    if ((phase !== "play" && phase !== "ride") || modalOpen || bookOpen || paused) return;
    if (document.pointerLockElement === viewport || dragging) {
      camYaw += e.movementX * settings.sens;
      camPitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, camPitch - e.movementY * settings.sens));
    }
  });
  window.addEventListener("keydown", (e) => {
    const k = e.key.toLowerCase();
    // 終了画面：Enter / Space ですぐにもう一度（出た直後 1 秒は押しっぱなしの誤操作を避けて受け付けない）
    if (endingActive()) {
      if ((k === "enter" || k === " ") && !e.repeat && performance.now() - endingShownAt > 1000) { e.preventDefault(); location.reload(); }
      return;
    }
    if (phase === "intro") return;   // スタート画面はクリックでだけ始まる
    if (bookOpen) { if (k === "escape" || k === "e") closeBook(); return; }
    if (k === "escape") {
      if (modalOpen) { closeAllModals(); return; }
      if (phase === "ended") return;
      if (paused) { if (performance.now() - pausedAt > 350) resume(); return; }
      setPaused(true);
      return;
    }
    if (modalOpen || paused || (phase !== "play" && phase !== "ride")) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    if (k === "e") { triggerInteract(); return; }
    if (k === " ") { e.preventDefault(); if (!e.repeat) jump(); return; }
    keys.add(k);
  });
  window.addEventListener("keyup", (e) => keys.delete(e.key.toLowerCase()));

  // ---- メインループ ----
  const fatigueEl = document.getElementById("fatigue");
  const ANOMALY_PROPS = new Set(["furn_pile", "furn_merge", "chair_scaled", "ceiling_furn", "atrium_furn", "atrium_door", "door_free", "door_fake",
    "floor_hole", "stairwell", "white_doorframe", "floating_window", "full_sign", "elevator", "house"]);
  const isAnomalous = (c) => !!c && (c.fogTop || c.silent || ["atrium", "stair", "scale", "scale_high"].includes(c.zone)
    || (c.props || []).some((p) => ANOMALY_PROPS.has(p)) || Object.values(c.edges || {}).some((k) => ["peek", "sunk", "half", "outlet", "crawl"].includes(k)));
  let lastFrame = performance.now();

  const keyGuide = document.getElementById("key-guide");
  let keyGuideOn = null;
  function loop(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000));
    lastFrame = now;
    const canMove = (phase === "play" || phase === "ride") && !modalOpen && !bookOpen && !paused;
    // 左下の操作ガイド：歩ける間だけ（導入ムービー・暗転・目覚め・一時停止・本・台・終了画面では消す）
    if (keyGuide && canMove !== keyGuideOn) { keyGuideOn = canMove; keyGuide.classList.toggle("hidden", !canMove); }

    if (phase === "intro") updateMovie(now);
    else if (!levelPowered) updatePeek(now);
    if (canMove) {
      obs.t += dt;
      let f = 0, s = 0;
      if (keys.has("w") || keys.has("arrowup")) f += 1;
      if (keys.has("s") || keys.has("arrowdown")) f -= 1;
      if (keys.has("a") || keys.has("arrowleft")) s -= 1;
      if (keys.has("d") || keys.has("arrowright")) s += 1;
      const moving = f !== 0 || s !== 0;
      const wantSprint = keys.has("shift") && moving && !exhausted;
      if (wantSprint && !sprinting) obs.sprints++;
      sprinting = wantSprint;
      if (wantSprint) { stamina = Math.max(0, stamina - 34 * dt); if (stamina <= 1) exhausted = true; }
      else { stamina = Math.min(100, stamina + 20 * dt); if (stamina >= 25) exhausted = false; }
      // 疲れ：画面の隅がごくわずかに暗く脈打つ（バーは出さない）
      const fatigueTarget = exhausted ? 0.5 + 0.22 * Math.sin((now / 1000) * 2.4) : stamina < 35 ? ((35 - stamina) / 35) * 0.3 : 0;
      fatigueLevel += (fatigueTarget - fatigueLevel) * Math.min(1, dt * 3);
      if (fatigueEl) fatigueEl.style.opacity = fatigueLevel.toFixed(3);

      let moved = false;
      if (slideRide) {
        moved = updateSlide(dt, f, s);
      } else if (gravMode) {
        // 壁歩き・天井・回転中：接平面の移動と up 沿いの重力（従来の床・階段の判定は使わない）
        const cur = cellAt();
        const dist = (wantSprint ? 780 : exhausted ? 330 : 500) * (cur?.water ? 0.82 : 1.0) * dt;
        const d = updateGravity(dt, f, s, dist);
        if (d > 0.01) {
          moved = true;
          obs.dist += d / 100;
          const prev = Math.floor(stepPhase / Math.PI);
          stepPhase += (wantSprint ? 16 : exhausted ? 9.5 : 12) * dt;
          if (gravGrounded && Math.floor(stepPhase / Math.PI) !== prev) playStep(0.3);
        }
      } else if (moving) {
        const len = Math.hypot(f, s), rad = (camYaw * Math.PI) / 180;
        const cur = cellAt();
        // 水の中は重い（浅瀬 0.8・深水 0.6）。プールのデッキ・キャットウォークは普通
        const waterMul = area === "pool" ? (wetAt(cur) ? ((cur.floorY ?? 0) <= -100 ? 0.6 : 0.8) : 1.0) : cur?.water ? 0.82 : 1.0;
        const dist = (wantSprint ? 780 : exhausted ? 330 : 500) * waterMul * dt;
        const dx = (Math.sin(rad) * (f / len) + Math.cos(rad) * (s / len)) * dist;
        const dz = (-Math.cos(rad) * (f / len) + Math.sin(rad) * (s / len)) * dist;
        const x0 = camX, z0 = camZ;
        if (canStand(camX + dx, camZ)) camX += dx;
        if (canStand(camX, camZ + dz)) camZ += dz;
        const d = Math.hypot(camX - x0, camZ - z0);
        if (d > 0.01) {
          moved = true;
          obs.dist += d / 100;
          const prev = Math.floor(stepPhase / Math.PI);
          stepPhase += (wantSprint ? 16 : exhausted ? 9.5 : 12) * dt;
          if (Math.floor(stepPhase / Math.PI) !== prev) {
            const wet = area === "pool" ? wetAt(cur) && posY < 20 : cur?.water;
            playStep(wet ? 0.6 : 0.3);
            // 浅瀬・水の中を歩くと足元に波紋（走ると強い）
            if (area === "pool" && wet) world.waveDrop(camX + Math.sin(rad) * 25, camZ - Math.cos(rad) * 25, wantSprint ? 0.09 : 0.055, 0.3);
          }
        }
      }
      // 異常区画での立ち止まり（2.5 秒以上止まったら 1 回）
      if (moved) { stillFor = 0; stopCounted = false; }
      else {
        stillFor += dt;
        if (stillFor > 2.5 && !stopCounted && isAnomalous(cellAt())) { obs.stops++; stopCounted = true; }
      }
      bobAmp += ((moved ? 1 : 0) - bobAmp) * Math.min(1, dt * 6);
      eyeDrop += (crawlDropTarget() - eyeDrop) * Math.min(1, dt * 7);
      if (!gravMode && !slideRide) { updateVertical(dt); updateStairs(); }
      // プール：底の見えない穴（大きな部屋の深水の底）の上へ泳いで入ると、吸い込まれるように落ちて別エリアへ
      if (area === "pool" && phase === "play" && !slideRide) {
        const vh = cellAt()?.voidHole;
        if (vh && Math.hypot(vh[0] - camX, vh[1] - camZ) < 85 && posY < -40) startTransition("fall");
      }
      if (area === "parking" && phase === "play" && !slideRide) {
        if (!gravMode) setGravityUp(0, 1, 0);
        // 横倒しのスラブ・スロープの裏から外れて宙に浮いたまま（0.7 秒）なら、普通の重力へ戻して下の階・地面へ落とす
        if (targetUp.y < 0.999 && airT > 0.7 && performance.now() - (lastZone?.t || 0) > 1500) {
          const rad = (camYaw * Math.PI) / 180;
          setGravityUp(0, 1, 0, [Math.cos(rad), 0, Math.sin(rad)]);
          airT = 0;
          safetyResets++;
        }
        checkHospZones(_mv.x, _mv.y, _mv.z);
      }
      if (area === "plain" && phase === "play") {
        if (!gravMode) setGravityUp(0, 1, 0);
        checkPlainWarps();
      }
      if (area === "hospital" && phase === "play") {
        // 3F・3F だけのマスは従来の判定（1F・2F の床しか知らない）では扱えないので、回転重力の判定（上は +Y のまま）へ移す
        if (!gravMode && (posY > FLOOR_H + 60 || cellAt()?.hv)) setGravityUp(0, 1, 0);
        if (gravMode) checkHospZones(_mv.x, _mv.y, _mv.z);
        else {
          const len = Math.hypot(f, s) || 1, rad = (camYaw * Math.PI) / 180;
          checkHospZones(moving ? (Math.sin(rad) * f + Math.cos(rad) * s) / len : 0, 0, moving ? (-Math.cos(rad) * f + Math.sin(rad) * s) / len : 0);
        }
      }
      applyCamera();
      if (area === "pool") {
        updatePoolAmbience(dt);
        // 排水縦穴：-4m より深く落ちたら別エリアへ
        if (phase === "play" && posY < DRAIN_WARP_Y && cellAt()?.drain) startTransition("fall");
      }
      // 床の穴：中心から 45cm 以内に踏み込むと落ちる（ジャンプで上昇中・重力が回っている間は落ちない）
      const c = cellAt();
      if (phase === "play" && !gravMode && posY < 30 && velY >= 0 && c?.props?.includes("floor_hole")
        && Math.hypot(camX - (c.gx + 0.5) * CS, camZ - (c.gz + 0.5) * CS) < 45) startTransition("fall");
      updateEntity(dt);
      sealArrivalCab();
    }
    if (phase === "ride") updateRide(now);
    if (trans) {
      updateTransition(now);
      if (phase === "fall" || phase === "caught") world.setCamera(camX, camZ, camYaw, camPitch, 0, 0, eyeDrop - Math.min(0, posY) / 100);
    }
    world.render(now);
    requestAnimationFrame(loop);
  }

  // ?debug=1 のときだけ、検証用に状態を公開する
  if (new URLSearchParams(location.search).has("debug")) window.__liminal = {
    world, cellMap, keys, entity, obs, obsId,
    teleport(x, z, yaw = camYaw, y = 0, pitch = camPitch) { camX = x; camZ = z; camYaw = yaw; posY = y; camPitch = pitch; velY = 0; velUp = 0; airborne = false; applyCamera(); },
    // 重力の上方向を (x, y, z) へ滑らかに回す（例：(1,0,0) で西の壁に立つ、(0,-1,0) で天井に立つ、(0,1,0) で元に戻る）
    setGravityUp, resetGravity, jump,
    gravity: () => ({ mode: gravMode, grounded: gravMode ? gravGrounded : !airborne, velUp, velY,
      playerUp: playerUp.toArray(), targetUp: targetUp.toArray(), quat: gravityQuat.toArray(), angleDeg: +(playerUp.angleTo(UP0) * 180 / Math.PI).toFixed(2) }),
    state: () => ({ phase, area, paused, modalOpen, bookOpen, sealState, camX, camZ, camYaw, camPitch, stamina, exhausted, eyeDrop, stairRise, posY, airborne,
      basement, indicatorNum, ride: !!ride, interact: activeInteract?.kind || null, interactKey: activeInteractKey,
      prompt: interactPrompt?.classList.contains("hidden") ? "" : interactPrompt?.textContent }),
    interact: () => triggerInteract(), setPaused: (p) => setPaused(p), startMovie, canStand, lineOfSight,
    // 融合体の AI だけを dt 秒ずつ n 回進める（描画の遅い環境での徘徊・追跡の検証用）。各回の位置・状態を返す
    entityStep(dt = 1 / 60, n = 1) { const out = []; for (let i = 0; i < n; i++) { updateEntity(dt); out.push([entity.x, entity.z, entity.anim, entity.chasing, entity.active]); } return out; },
    entWalkable,
    // 回転重力の移動（駐車場・病院・平野）を dt 秒ずつ n 回進める：(tx, tz) へ向かって歩く。経路の到達の検証用
    async walkTo(tx, tz, n = 400, dt = 1 / 30) {
      for (let i = 0; i < n; i++) {
        if (!gravMode || phase !== "play" || slideRide) break;
        if (i % 10 === 0) {
          // 先のセルを読み込ませてから進む（読み込み前のセルには床の箱が無い）
          const gx = Math.floor(camX / CS), gz = Math.floor(camZ / CS);
          ensureChunkAround(gx, gz);
          for (let w = 0; w < 40 && ![-1, 0, 1].every((d) => [-1, 0, 1].every((e) => fetchedArea.has?.(`${gx + d},${gz + e}`) ?? true)); w++) await new Promise((r) => setTimeout(r, 50));
          await new Promise((r) => setTimeout(r, 0));
        }
        if (Math.hypot(tx - camX, tz - camZ) < 30) break;
        camYaw = Math.atan2(tx - camX, -(tz - camZ)) * 180 / Math.PI;
        updateGravity(dt, 1, 0, 500 * dt);
        if (area === "parking" || area === "hospital") checkHospZones(_mv.x, _mv.y, _mv.z);
      }
      return { pos: [Math.round(camX), Math.round(posY), Math.round(camZ)], d: Math.round(Math.hypot(tx - camX, tz - camZ)), slide: !!slideRide, phase, up: targetUp.toArray().map((v) => +v.toFixed(2)) };
    },
    // ムービーを飛ばして照明のスイッチも押した状態にする（デバッグ・スモークテスト用）
    skipMovie() { if (phase === "intro") { if (!movie) startMovie(); movie.t0 = performance.now() - MOVIE_END + 50; movie.flags.autoPress = true; } },
    // ムービーを ms の時点で止める（null で再開）。輝度の実測用
    freezeMovie(ms) { if (phase !== "intro") return; if (!movie) startMovie(); if (ms == null) { movie.t0 = performance.now() - movie.freeze; delete movie.freeze; } else movie.freeze = ms; },
    transition: (k) => startTransition(k), loadArea: (a) => loadArea(a), endRun, sendLog,
    areas: () => ["lobby", ...AREAS],
    visited: () => [...obs.areas], endingKind: () => endingKind,
    // 平野：読み込んでいるチャンク・地面・扉・時刻と天気
    plain: () => ({ ...world.plainInfo(), active: plainChunks.size, loading: plainLoading.size, stat: { ...plainStat }, gateOpen: plainGateOpen,
      chunk: plainKeyOf(camX, camZ), ground: plainGround(camX, camZ), pos: [Math.round(camX), Math.round(posY), Math.round(camZ)],
      weather: { sky: weatherSky, wind: weatherWind, source: boot.ctx?.weather?.source || "", audio: weatherAudio } }),
    plainChunk: (cx, cz) => { const d = plainChunks.get(`${cx},${cz}`); return d ? { stats: d.stats, items: d.items.map((i) => ({ t: i.t, o: i.o, ry: i.ry })), pi: d.pi, hw: d.hw, holes: d.holes, roads: d.roads } : null; },
    setPlainTime: (t) => world.setPlainTime(t),
    findWakeSpot, lastWake: () => lastWake, wakeBedInfo: () => world.wakeBedInfo?.(), endingBook: () => world.endingBookInfo(),
    setStamina(v) { stamina = v; exhausted = v <= 1; },
    // プール：スライダー（滑走中の状態・最後の着水）、波紋の発生源の数
    slide: () => ({ ride: slideRide ? { id: slideRide.id, s: Math.round(slideRide.s), total: Math.round(slideRide.total), v: Math.round(slideRide.v) } : null, last: lastSlide }),
    startSlide: (key) => startSlide(cellMap.get(key)?.slide),
    ripples: () => ({ drips, entityRipples }),
    // 駐車場：天気の上書き（検証用）・描いた車や信号機・雨・環境音の状態
    setWeather(sky, wind = weatherWind) { weatherSky = sky; weatherWind = wind; world.setWeather(sky, wind); updateWeatherAudio(); return weatherAudio; },
    park: () => ({ ...world.parkInfo(), weather: { sky: weatherSky, wind: weatherWind, source: boot.ctx?.weather?.source || "", audio: weatherAudio },
      safetyResets, zoneFired, lastZone, targetUp: targetUp.toArray().map((v) => +v.toFixed(3)), airT: +airT.toFixed(2), embed: (() => {
        // 体の 3 球がどこかの箱に 3cm を超えてめり込んでいる数（壁・床・天井・車・斜路）
        let n = 0;
        for (const b of gravBoxes()) for (const k of [GRAV_R, HEAD_H * 0.5, HEAD_H - GRAV_R]) {
          const sx = camX + targetUp.x * k, sy = posY + targetUp.y * k, sz = camZ + targetUp.z * k;
          if ((b.m ? obbPush(sx, sy, sz, b) : spherePush(sx, sy, sz, b)) && Math.hypot(_push[0], _push[1], _push[2]) > 3) n++;
        }
        return n;
      })(), groundN: groundN.toArray().map((v) => +v.toFixed(3)), slide: slideRide ? { s: Math.round(slideRide.s), total: Math.round(slideRide.total), v: Math.round(slideRide.v), tunnel: !!slideRide.inTunnel } : null }),
    // 病院：重力ゾーンの発火数・最後のゾーン・当たり判定の押し出し回数・開けた扉
    hosp: () => ({ zoneFired, lastZone, twistT, up: targetUp.toArray().map((v) => +v.toFixed(4)), playerUp: playerUp.toArray().map((v) => +v.toFixed(4)), gravHits, doorsOpen: [...hospDoorOpen], boxesNear: gravBoxes().length, classicOK: classicOK() }),
  };

  requestAnimationFrame(loop);
})();
