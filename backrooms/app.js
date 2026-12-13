/**
 * 補助用 JS：
 * - オープニング：閉店後のスーパーの地下倉庫（3D）から暗転なしで操作開始 → 奥の鉄扉 [E] → Level 0。
 *   踏み込むと背後で鉄扉が閉まり、見ていないうちにただの壁になる（戻れない）
 * - 無限チャンク（api_chunk.php）＋ 13×13 視界カリング描画
 * - プレイ中は HUD なし（中央の点と [E] の案内だけ）。ESC / ロック解除で一時停止メニュー（設定は localStorage）
 * - WASD 歩行 / Shift ダッシュ（疲れると遅くなり、画面の隅がわずかに暗く脈打つ） / F 懐中電灯 / 右クリック ズーム / E 調べる
 * - 扉の開閉・エレベーター（準備中：稼働音だけ）・くぐる壁穴（近づくと屈む）・無音の部屋
 * - 2.5〜3m 融合体 AI ＆ 規制モード（巨大犬）＋ 画面端赤/ピンク点滅
 * - 自販機（冷たい白い缶でスタミナ回復）・図書館の本・アーケード筐体・調査報告書・Web Audio 環境音
 */
import { createWorld } from "./three_world.js";

(function () {
  const boot = JSON.parse(document.getElementById("boot-data")?.textContent || "{}");
  const root = document.documentElement;
  const viewport = document.getElementById("viewport");
  const dangerPulse = document.getElementById("danger-pulse");
  const interactPrompt = document.getElementById("interact-prompt");

  const CELL_SIZE = boot.cellSize || 340;
  const SEED = boot.seed || 20261211;
  const IS_REAL_DAY = boot.isRealDay ? 1 : 0;

  // セルキャッシュ（key = "gx,gz"）
  const cellMap = new Map();
  // 描画半径（セル数）。13×13。index.php の初期ウィンドウ・api_chunk.php の上限と揃える
  const VIEW_RADIUS = 6;
  // 取得済みの座標（通行不可で null のセルも含む）。未取得の判定に使う
  const fetchedArea = new Set();
  function markFetched(cx, cz, r) {
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) fetchedArea.add(`${cx + dx},${cz + dz}`);
  }
  const mountedCells = new Set();
  let lastChunkKey = "";
  let fetchingChunk = false;

  // カメラ＆プレイヤー状態
  let inOpening = true;
  let modalOpen = false;
  // 開始位置：地下倉庫 (0,4) の手前。北（-z）の突き当たり (0,0) の北の辺に鉄扉
  let camX = CELL_SIZE * 0.5;
  let camZ = CELL_SIZE * 4.35;
  let camYaw = 0;
  let camPitch = 0;
  let stepPhase = 0;
  let stamina = 100;
  let exhausted = false;
  let flashlightOn = true;
  let paused = false;
  let pausedAt = 0;
  let bobAmp = 0;       // 歩いている間だけ 1 に近づく（止まると揺れが収まる）
  let eyeDrop = 0;      // 低い壁穴の前で屈んだ量（m）
  let fatigueLevel = 0;
  // 鉄扉の状態（registerCells が最初に使うので、ここで宣言する）
  let sealState = 0;   // 0：倉庫側 / 1：閉まった / 2：壁になった
  let sealClosedAt = 0;
  let dogMode = false;
  let dragging = false;
  const keys = new Set();

  // 統計（調査報告書用）
  const stats = {
    maxDepth: 0,
    biomes: new Set(),
    booksRead: 0,
    cansDrunk: 0,
    arcadesPlayed: 0,
    caughtCount: 0,
  };

  // 2.5〜3m エンティティ状態
  const entity = {
    active: false,
    x: CELL_SIZE * 4.5,
    z: CELL_SIZE * -4.5,
    chasing: false,
    cooldownUntil: 0,
    lastSeen: null,      // 最後に見えた位置 { x, z }
    lostAt: 0,
  };
  // 敵の出現：Level 0 では距離ではなく、プレイ開始から一定時間後に遠く（霧の外）へ現れる
  const ENTITY_SPAWN_MS = 45000;
  const ENTITY_SPAWN_CELLS = 6;
  // 敵の速さ（px/秒）。歩き 500・走り 780 より明確に遅く、歩いて逃げ切れる
  const ENTITY_SPEED_CHASE = 400;
  const ENTITY_SPEED_ROAM = 140;
  const ENTITY_SPEED_SEARCH = 260;      // 見失った地点へ向かう速さ
  const ENTITY_GIVEUP_MS = 3500;        // 見失ってからあきらめるまで
  let playStartedAt = 0;
  // 捕獲後の無敵時間と、敵を再配置する距離（セル数）
  const CAUGHT_INVINCIBLE_MS = 9000;
  const RESPAWN_MIN_CELLS = 10;
  const RESPAWN_MAX_CELLS = 12;

  // [E] インタラクトの反応距離（px = cm）。プロップの正面からこの距離以内だけ反応する
  const INTERACT_RANGE = 120;
  // 自販機 1 台から白い缶が出る回数の上限（以降は本当に売切）
  const VENDING_MAX_CANS = 2;
  const vendingDispensed = new Map(); // セルキー → 出た本数

  // 設定（マウス感度・歩行の揺れ・画質・音量）。localStorage に保存
  const SETTINGS_KEY = "liminal.settings";
  const SENS_DEFAULT = 0.22;
  const settings = { sens: Number(localStorage.getItem("liminal.mouseSens")) || SENS_DEFAULT, bob: true, quality: "auto", volume: 0.6 };
  try { Object.assign(settings, JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}")); } catch (e) {}
  const saveSettings = () => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) {} };

  // 1. オープニング：地下倉庫（Three.js のライブ描画）をゆっくり漂うカメラで見せる。
  //    ボタンでカメラをプレイヤーの視点まで滑らかに動かし（暗転なし）、そのまま操作開始
  const opStage = document.getElementById("opening-stage");
  const OPENING_POSE = { x: CELL_SIZE * 0.64, z: CELL_SIZE * 4.8, yaw: -9, pitch: 3 };
  const ENTER_MS = 1600;
  const OPENING_EXPOSURE = 0.8;
  const openingT0 = performance.now();
  let openingPose = { ...OPENING_POSE };
  let entering = null; // { t0, from }
  function openingCamera(now) {
    if (entering) {
      const k = Math.min(1, (now - entering.t0) / ENTER_MS);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2; // ease-in-out
      const f = entering.from;
      const bob = settings.bob ? Math.sin(k * Math.PI * 4) * 3 * (1 - k) : 0; // 踏み出す足取り
      world.setCamera(f.x + (camX - f.x) * e, f.z + (camZ - f.z) * e, f.yaw + (camYaw - f.yaw) * e, f.pitch + (camPitch - f.pitch) * e, bob);
      world.setExposure(OPENING_EXPOSURE + (1 - OPENING_EXPOSURE) * e);
      if (k >= 1) finishOpening();
      return;
    }
    const t = (now - openingT0) / 1000;
    openingPose = {
      x: OPENING_POSE.x + Math.sin(t * 0.21) * 10,
      z: OPENING_POSE.z - Math.min(t * 2, 20),
      yaw: OPENING_POSE.yaw + Math.sin(t * 0.13) * 6,
      pitch: OPENING_POSE.pitch + Math.sin(t * 0.3) * 0.8,
    };
    world.setCamera(openingPose.x, openingPose.z, openingPose.yaw, openingPose.pitch, 0);
    // 古い蛍光灯：たまに一瞬暗くなる
    world.setExposure(OPENING_EXPOSURE * (Math.random() < 0.012 ? 0.6 : 1));
  }

  function finishOpening() {
    if (!inOpening) return;
    inOpening = false;
    entering = null;
    world.setExposure(1);
    applyCamera();
    document.body.classList.remove("in-opening");
    opStage?.classList.add("hidden");
  }

  document.getElementById("btn-open-door")?.addEventListener("click", () => {
    if (!inOpening || entering) return;
    entering = { t0: performance.now(), from: { ...openingPose } };
    opStage?.classList.add("fade-out");
    startAudio();
    lockPointer(); // クリック（ユーザー操作）の中で要求する。失敗してもドラッグで視点を動かせる
  });

  // 2. セル描画は Three.js レイヤー（three_world.js）に移行。ここではセルデータの登録とカリングのみ行う
  // 額縁絵画の画像は api_art.php 経由で同一オリジンにする（WebGL テクスチャは CORS なしの外部画像を使えない）
  const artSrc = boot.ctx?.art?.ok && boot.ctx.art.url ? `api_art.php?u=${encodeURIComponent(boot.ctx.art.url)}` : "";
  const world = createWorld({ container: viewport, cellSize: CELL_SIZE, artUrl: artSrc, models: Array.isArray(boot.models) ? boot.models : null });
  world.setQuality(settings.quality);
  // 額縁に掛ける名画の一覧（Art Institute of Chicago、だめなら Met）。届いた順に各額縁へ
  fetch("api_art.php?list=1")
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => { if (d?.items?.length || d?.met?.length) world.setArtList(d.items, d.met); })
    .catch(() => {});
  // ?debug=1 のときだけ、検証用に描画レイヤーとセルデータを公開する
  if (new URLSearchParams(location.search).has("debug")) window.__liminal = {
    world, cellMap,
    teleport(x, z, yaw = camYaw) { camX = x; camZ = z; camYaw = yaw; applyCamera(); },
    entity, canStand: (x, z) => canStand(x, z), lineOfSight: (...a) => lineOfSight(...a),
    state: () => ({
      inOpening, paused, modalOpen, sealState, camX, camZ, camYaw, stamina, exhausted, eyeDrop, fatigue: fatigueLevel,
      interact: activeInteract?.kind || null, interactKey: activeInteractKey,
      prompt: interactPrompt?.classList.contains("hidden") ? "" : interactPrompt?.textContent,
    }),
    interact: () => triggerInteract(), setPaused: (p) => setPaused(p), keys,
    setStamina(v) { stamina = v; exhausted = v <= 1; },
  };

  function registerCells(cells) {
    for (const c of cells || []) {
      cellMap.set(`${c.gx},${c.gz}`, sealPatch(c));
    }
  }

  // 13×13 視界カリング（カメラ周囲のみ Three.js に展開）
  function updateVisibleChunks(cx, cz) {
    const needed = new Set();
    const radius = VIEW_RADIUS;
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const key = `${cx + dx},${cz + dz}`;
        if (cellMap.has(key)) {
          needed.add(key);
          if (!mountedCells.has(key)) {
            world.mountCell(cellMap.get(key));
            mountedCells.add(key);
          }
        }
      }
    }
    for (const key of mountedCells) {
      if (!needed.has(key)) {
        world.unmountCell(key);
        mountedCells.delete(key);
      }
    }
  }

  async function ensureChunkAround(cx, cz) {
    const key = `${cx},${cz}`;
    if (key === lastChunkKey || fetchingChunk) return;
    lastChunkKey = key;
    updateVisibleChunks(cx, cz);

    // 未取得の座標があれば PHP サーバーから 13×13 チャンク取得
    // （通行不可のセルは API が返さないので cellMap ではなく fetchedArea で判定する）
    let missing = false;
    for (let dz = -VIEW_RADIUS; dz <= VIEW_RADIUS && !missing; dz++) {
      for (let dx = -VIEW_RADIUS; dx <= VIEW_RADIUS; dx++) {
        if (!fetchedArea.has(`${cx + dx},${cz + dz}`)) {
          missing = true;
          break;
        }
      }
    }
    if (!missing) return;

    fetchingChunk = true;
    try {
      const res = await fetch(`api_chunk.php?seed=${SEED}&cx=${cx}&cz=${cz}&radius=${VIEW_RADIUS}&day=${IS_REAL_DAY}`);
      const data = await res.json();
      if (data && data.ok) {
        registerCells(data.cells);
        markFetched(cx, cz, VIEW_RADIUS);
        updateVisibleChunks(cx, cz);
      }
    } catch (e) {
      // オフライン時は既存キャッシュで継続
    } finally {
      fetchingChunk = false;
    }
  }

  // 初期チャンク登録
  registerCells(boot.cells);
  markFetched(0, 0, boot.viewRadius || 4);
  updateVisibleChunks(0, 0);

  // 3. 当たり判定（壁の厚み＋角すり抜け防止）
  function getCurrentCell(x = camX, z = camZ) {
    const gx = Math.floor(x / CELL_SIZE);
    const gz = Math.floor(z / CELL_SIZE);
    return cellMap.get(`${gx},${gz}`) || null;
  }

  function canStand(x, z) {
    const gx = Math.floor(x / CELL_SIZE);
    const gz = Math.floor(z / CELL_SIZE);
    const cell = cellMap.get(`${gx},${gz}`);
    if (!cell) return false;
    if (world.blocked(x, z)) return false; // 自販機・柱などの立体プロップ

    const margin = 52;
    const lx = x - gx * CELL_SIZE;
    const lz = z - gz * CELL_SIZE;

    if (cell.walls.N && lz < margin) return false;
    if (cell.walls.S && lz > CELL_SIZE - margin) return false;
    if (cell.walls.W && lx < margin) return false;
    if (cell.walls.E && lx > CELL_SIZE - margin) return false;

    const nearN = lz < margin, nearS = lz > CELL_SIZE - margin;
    const nearW = lx < margin, nearE = lx > CELL_SIZE - margin;
    // 角：斜め隣が無い、または角に接する隣のセルの壁（途中で途切れる仕切り壁の端）がある
    const wallAt = (dx, dz, side) => cellMap.get(`${gx + dx},${gz + dz}`)?.walls?.[side];
    const corner = (dx, dz, sx, sz) => !cellMap.has(`${gx + dx},${gz + dz}`)
      || wallAt(dx, 0, sz) || wallAt(0, dz, sx) || wallAt(dx, dz, sz === "N" ? "S" : "N") || wallAt(dx, dz, sx === "W" ? "E" : "W");
    if (nearN && nearW && corner(-1, -1, "W", "N")) return false;
    if (nearN && nearE && corner(1, -1, "E", "N")) return false;
    if (nearS && nearW && corner(-1, 1, "W", "S")) return false;
    if (nearS && nearE && corner(1, 1, "E", "S")) return false;

    return true;
  }

  // 4. カメラ更新・最寄りインタラクト検出
  let activeInteract = null;
  let activeInteractKey = "";

  function vendingLeft(key) {
    return VENDING_MAX_CANS - (vendingDispensed.get(key) || 0);
  }
  function interactLabel(it, key) {
    if (it.kind === "vending") {
      return vendingLeft(key) > 0 ? "[E] 売切ランプの点いたボタンを押す" : "……もう何も出てこない";
    }
    if (it.kind === "door" || it.kind === "door_fake") return world.isDoorOpen(key) ? "[E] 扉を閉める" : "[E] 扉を開ける";
    if (it.kind === "steel_door") return world.isDoorOpen(key) ? "" : it.label;
    return it.label;
  }
  // 一時的な一言（エレベーターなど）。[E] の案内の位置に数秒だけ出す
  let promptMsg = "", promptMsgUntil = 0;
  function flashPrompt(text, ms = 3800) {
    promptMsg = text;
    promptMsgUntil = performance.now() + ms;
    applyCamera();
  }

  // 低い壁穴（crawl）に近づくと屈む量（m）。自分のセルの辺と、隣のセルが持つ向かいの辺を見る
  function crawlDropTarget() {
    const gx = Math.floor(camX / CELL_SIZE), gz = Math.floor(camZ / CELL_SIZE);
    const lx = camX - gx * CELL_SIZE, lz = camZ - gz * CELL_SIZE;
    const cell = cellMap.get(`${gx},${gz}`);
    const sides = [["N", lz, lx, 0, -1, "S"], ["S", CELL_SIZE - lz, lx, 0, 1, "N"], ["W", lx, lz, -1, 0, "E"], ["E", CELL_SIZE - lx, lz, 1, 0, "W"]];
    for (const [dir, d, along, dx, dz, opp] of sides) {
      if (d > 100 || Math.abs(along - CELL_SIZE / 2) > 75) continue;
      if (cell?.edges?.[dir] === "crawl" || cellMap.get(`${gx + dx},${gz + dz}`)?.edges?.[opp] === "crawl") {
        return 0.7 * Math.min(1, Math.max(0, (100 - d) / 55));
      }
    }
    return 0;
  }

  function applyCamera() {
    root.style.setProperty("--cam-x", camX.toFixed(1) + "px");
    root.style.setProperty("--cam-z", camZ.toFixed(1) + "px");
    root.style.setProperty("--cam-yaw", camYaw.toFixed(1) + "deg");
    root.style.setProperty("--cam-pitch", camPitch.toFixed(1) + "deg");
    // 歩行の揺れ：上下 ±3.5cm と、左右への小さな重心移動（±1.2cm、歩幅の半分の周期）。設定でオフにできる
    const bobV = settings.bob ? Math.sin(stepPhase) * 3.5 * bobAmp : 0;
    const sway = settings.bob ? Math.sin(stepPhase / 2) * 1.2 * bobAmp : 0;
    if (!inOpening) world.setCamera(camX, camZ, camYaw, camPitch, bobV, sway, eyeDrop);

    const gx = Math.floor(camX / CELL_SIZE);
    const gz = Math.floor(camZ / CELL_SIZE);
    ensureChunkAround(gx, gz);

    const cell = cellMap.get(`${gx},${gz}`);
    if (cell) {
      document.body.dataset.biome = cell.biome;
      world.setBiome(cell);
      stats.biomes.add(cell.biomeName);
      // DEPTH は階層で決まる（Level 0 の間は 0m）。画面には出さず、調査報告書にだけ載せる
      if (cell.depth > stats.maxDepth) stats.maxDepth = cell.depth;
      // 蛍光灯の唸り：無音の部屋に入った瞬間だけ完全に途切れる
      if (!inOpening) setHum(cell.silent ? 0 : cell.biome === "warehouse" ? 0.5 : 1);
    }

    // プレイ開始から一定時間で、霧の外の通れる場所にエンティティ出現（距離・深さでは決めない）
    if (!entity.active && !inOpening && playStartedAt && performance.now() - playStartedAt > ENTITY_SPAWN_MS) {
      const spot = farSpot(ENTITY_SPAWN_CELLS);
      if (spot) {
        entity.active = true;
        entity.x = spot.x;
        entity.z = spot.z;
      }
    }

    // 周囲 3×3 から、プロップの正面が INTERACT_RANGE 以内にある最寄りの対象を検出
    // （セル中心ではなく実際の置き場所で測るので、離れればすぐ消え、隣の対象を奪わない）
    activeInteract = null;
    activeInteractKey = "";
    let bestDist = INTERACT_RANGE;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const key = `${gx + dx},${gz + dz}`;
        const c = cellMap.get(key);
        if (c && c.interact) {
          const at = world.interactPoint(key) || { x: (c.gx + 0.5) * CELL_SIZE, z: (c.gz + 0.5) * CELL_SIZE };
          const d = Math.hypot(at.x - camX, at.z - camZ);
          if (d < bestDist) {
            bestDist = d;
            activeInteract = c.interact;
            activeInteractKey = key;
          }
        }
      }
    }
    if (interactPrompt) {
      const label = performance.now() < promptMsgUntil ? promptMsg
        : activeInteract ? interactLabel(activeInteract, activeInteractKey) : "";
      if (label && !modalOpen && !inOpening && !paused) {
        interactPrompt.textContent = label;
        interactPrompt.classList.remove("hidden");
      } else {
        interactPrompt.classList.add("hidden");
      }
    }
  }

  // プレイヤーから n セルほど離れた、読み込み済みの床のセル中心（見つからなければ null）
  function farSpot(n) {
    for (let t = 0; t < 24; t++) {
      const ang = Math.random() * Math.PI * 2;
      const gx = Math.floor(camX / CELL_SIZE + Math.cos(ang) * n);
      const gz = Math.floor(camZ / CELL_SIZE + Math.sin(ang) * n);
      const c = cellMap.get(`${gx},${gz}`);
      if (c && c.biome !== "warehouse") return { x: (gx + 0.5) * CELL_SIZE, z: (gz + 0.5) * CELL_SIZE };
    }
    return null;
  }

  // 見通しの判定：2 点を結ぶ線が壁・未生成のセルを横切らないか（セル単位でたどる）
  function lineOfSight(x0, z0, x1, z1) {
    const steps = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 40);
    let pgx = Math.floor(x0 / CELL_SIZE), pgz = Math.floor(z0 / CELL_SIZE);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const gx = Math.floor((x0 + (x1 - x0) * t) / CELL_SIZE), gz = Math.floor((z0 + (z1 - z0) * t) / CELL_SIZE);
      if (gx === pgx && gz === pgz) continue;
      const from = cellMap.get(`${pgx},${pgz}`), to = cellMap.get(`${gx},${gz}`);
      if (!from || !to) return false;
      if (gx > pgx && from.walls.E) return false;
      if (gx < pgx && from.walls.W) return false;
      if (gz > pgz && from.walls.S) return false;
      if (gz < pgz && from.walls.N) return false;
      if (gx !== pgx && gz !== pgz) {
        // 斜めにまたいだ：間の 2 セルのどちらかが抜けていれば見える
        const a = cellMap.get(`${gx},${pgz}`), b = cellMap.get(`${pgx},${gz}`);
        if (!a && !b) return false;
      }
      pgx = gx; pgz = gz;
    }
    return true;
  }

  // 5. エンティティ AI（ゆっくり徘徊 → 見えたら追う。歩き・走りより遅い。
  //    壁の陰に入って見失わせると、最後に見た場所へ向かってからあきらめる → 角を曲がって巻ける）
  function updateEntity(dt) {
    if (!entity.active || inOpening || modalOpen || paused) return;

    // 捕獲直後の無敵時間：敵は遠くで止まり、追跡も捕獲もしない
    if (performance.now() < entity.cooldownUntil) {
      entity.chasing = false;
      entity.lastSeen = null;
      world.setEntity(true, entity.x, entity.z);
      if (dangerPulse) dangerPulse.style.opacity = "0";
      return;
    }

    const now = performance.now();
    const dx = camX - entity.x;
    const dz = camZ - entity.z;
    const dist = Math.hypot(dx, dz);

    // 懐中電灯が ON だと遠くから見つかりやすい（OFF なら隠れやすい）。見通しが無ければ気づかない（ごく近くを除く）
    const detectRange = flashlightOn ? 850 : 420;
    const sees = dist < detectRange && (dist < 160 || lineOfSight(entity.x, entity.z, camX, camZ));
    if (sees) {
      entity.chasing = true;
      entity.lastSeen = { x: camX, z: camZ };
      entity.lostAt = 0;
    } else if (entity.chasing) {
      if (!entity.lostAt) entity.lostAt = now;
      if (now - entity.lostAt > ENTITY_GIVEUP_MS) {
        entity.chasing = false;
        entity.lastSeen = null;
      }
    }

    // 移動先：見えていればプレイヤー、見失っていれば最後に見た場所、それ以外はプレイヤーの方へゆっくり徘徊
    let tx = camX, tz = camZ, speed = ENTITY_SPEED_ROAM;
    if (sees) speed = ENTITY_SPEED_CHASE;
    else if (entity.chasing && entity.lastSeen) {
      tx = entity.lastSeen.x; tz = entity.lastSeen.z; speed = ENTITY_SPEED_SEARCH;
    }
    const mx = tx - entity.x, mz = tz - entity.z, md = Math.hypot(mx, mz);
    if (md > 40) {
      entity.x += (mx / md) * speed * dt;
      entity.z += (mz / md) * speed * dt;
    }

    // 常にプレイヤーのほうを向く（Three.js 側で回転）
    world.setEntity(true, entity.x, entity.z);

    // 画面端の赤 / ピンク点滅（距離が近いほど強い）
    if (dangerPulse) {
      const intensity = Math.max(0, Math.min(0.85, 1 - dist / 800));
      dangerPulse.style.opacity = intensity.toFixed(2);
    }

    // 捕獲判定（無敵時間中はここまで来ない）
    if (dist < 85) {
      triggerCaught();
    }
  }

  function triggerCaught() {
    stats.caughtCount++;
    modalOpen = true;
    dragging = false;
    keys.clear();
    if (document.pointerLockElement) document.exitPointerLock();

    const modal = document.getElementById("caught-modal");
    const box = document.getElementById("caught-box");
    const img = document.getElementById("caught-img");
    const title = document.getElementById("caught-title");
    const desc = document.getElementById("caught-desc");

    if (dogMode) {
      box?.classList.add("dog-caught");
      if (img) img.style.backgroundImage = "var(--dog-tex)";
      if (title) title.textContent = "🐶 巨大犬に拘束されて顔をペロペロ舐められた！";
      if (desc) desc.textContent = "2.8m のもふもふ犬に押し倒され、顔をびしょびしょに舐められました（規制モード）。";
    } else {
      box?.classList.remove("dog-caught");
      if (img) img.style.backgroundImage = "radial-gradient(circle, #fef08a 6%, #18181b 45%, #020305 100%)";
      if (title) title.textContent = "👁 融合体に捕まった……";
      if (desc) desc.textContent = "縫合跡の隙間から一つの目がこちらを覗き込んでいる。なんとか振り払って逃げ出した。";
    }
    modal?.classList.remove("hidden");
  }

  document.getElementById("btn-respawn")?.addEventListener("click", () => {
    document.getElementById("caught-modal")?.classList.add("hidden");
    modalOpen = false;
    lockPointer();
    // 無敵時間はモーダルを閉じた時点から数える
    entity.cooldownUntil = performance.now() + CAUGHT_INVINCIBLE_MS;
    // ランダムな方向へ 10〜12 セル離して再配置（霧の外なので見えない）
    const angle = Math.random() * Math.PI * 2;
    const cells = RESPAWN_MIN_CELLS + Math.random() * (RESPAWN_MAX_CELLS - RESPAWN_MIN_CELLS);
    entity.x = camX + Math.cos(angle) * cells * CELL_SIZE;
    entity.z = camZ + Math.sin(angle) * cells * CELL_SIZE;
    entity.chasing = false;
    if (dangerPulse) dangerPulse.style.opacity = "0";
  });

  // 6. インタラクト実行（アーケード筐体・自販機・図書館の本・調査報告書）
  function closeAllModals() {
    modalOpen = false;
    ["arcade-modal", "book-modal", "can-modal", "report-modal"].forEach((id) => {
      document.getElementById(id)?.classList.add("hidden");
    });
    const iframe = document.getElementById("arcade-iframe");
    if (iframe) iframe.src = "about:blank";
    applyCamera(); // 売切などでプロンプトの文言が変わるので更新
    if (!inOpening) lockPointer();
  }

  async function triggerInteract() {
    if (!activeInteract || modalOpen || inOpening || paused) return;
    if (activeInteract.kind === "vending" && vendingLeft(activeInteractKey) <= 0) return; // 本当に売切
    // その場で済むもの（モーダルを開かない）：扉・鉄扉・エレベーター
    const it = activeInteract, key = activeInteractKey;
    if (it.kind === "door" || it.kind === "door_fake") {
      playDoor(world.toggleDoor(key));
      applyCamera();
      return;
    }
    if (it.kind === "steel_door") {
      if (!world.isDoorOpen(key)) { world.toggleDoor(key); playDoor(true, true); }
      applyCamera();
      return;
    }
    if (it.kind === "elevator") {
      // 次のステップで階層移動につなぐ受け口：今はボタンが灯って稼働音がするだけ
      world.pressElevator();
      playMotor();
      flashPrompt("……ボタンが灯り、上のほうで巻き上げ機の唸りだけが響いている（準備中）");
      window.dispatchEvent(new CustomEvent("liminal:elevator", { detail: { cell: key, floor: "1F", dir: "up" } }));
      return;
    }
    modalOpen = true;
    dragging = false;
    keys.clear();
    if (document.pointerLockElement) document.exitPointerLock();

    if (activeInteract.kind === "arcade") {
      stats.arcadesPlayed++;
      const t = activeInteract.term;
      document.getElementById("arcade-title").textContent = `${t.name} — ${t.desc}`;
      document.getElementById("arcade-ext").href = t.url;
      document.getElementById("arcade-iframe").src = t.url;
      document.getElementById("arcade-modal").classList.remove("hidden");
    } else if (activeInteract.kind === "book") {
      stats.booksRead++;
      const cell = getCurrentCell();
      const depth = cell ? cell.depth : 0;
      document.getElementById("book-modal").classList.remove("hidden");
      document.getElementById("book-body").textContent = "ページを開いています...";
      try {
        const res = await fetch(`api_book.php?depth=${depth}&t=${Date.now()}`);
        const data = await res.json();
        document.getElementById("book-title").textContent = data.title || "無題の書物";
        document.getElementById("book-meta").textContent = `SOURCE: ${data.source} / DEPTH: ${data.depth}m`;
        document.getElementById("book-body").textContent = data.body || "";
      } catch (e) {
        document.getElementById("book-body").textContent = "インクが滲んで読めない……";
      }
    } else if (activeInteract.kind === "vending") {
      // 全部売切の自販機から、なぜか冷たい無地の白い缶が落ちてくる
      vendingDispensed.set(activeInteractKey, (vendingDispensed.get(activeInteractKey) || 0) + 1);
      document.getElementById("can-modal").classList.remove("hidden");
    } else if (activeInteract.kind === "report") {
      openReportModal();
    }
  }

  document.getElementById("btn-drink-can")?.addEventListener("click", () => {
    stats.cansDrunk++;
    stamina = 100;
    exhausted = false;
    closeAllModals();
  });
  ["arcade-close", "book-close", "btn-close-can", "report-close"].forEach((id) => {
    document.getElementById(id)?.addEventListener("click", closeAllModals);
  });

  // 調査報告書＆前の探索者の痕跡
  async function openReportModal() {
    modalOpen = true;
    dragging = false;
    keys.clear();
    if (document.pointerLockElement) document.exitPointerLock();

    const statsEl = document.getElementById("report-stats");
    if (statsEl) {
      statsEl.innerHTML = `
        <div class="stat-box">最大到達 DEPTH: <strong>${stats.maxDepth}m</strong></div>
        <div class="stat-box">発見した空間数: <strong>${stats.biomes.size} 箇所</strong></div>
        <div class="stat-box">読んだ本 / 飲んだ缶: <strong>${stats.booksRead} 冊 / ${stats.cansDrunk} 本</strong></div>
        <div class="stat-box">遊んだ筐体 / 捕獲回数: <strong>${stats.arcadesPlayed} 回 / ${stats.caughtCount} 回</strong></div>
        <div class="stat-box report-hint">ヒント：本・缶・筐体・新しい空間がすべて記録になる。深く潜った部屋の中央には、緑に光る脱出ゲートがあるらしい。</div>`;
    }
    setPaused(false);
    document.getElementById("report-modal")?.classList.remove("hidden");
    await loadTracesList();
  }

  async function loadTracesList() {
    const ul = document.getElementById("traces-list");
    if (!ul) return;
    try {
      const res = await fetch("api_traces.php");
      const data = await res.json();
      ul.innerHTML = "";
      for (const tr of data.traces || []) {
        const li = document.createElement("li");
        const icon = tr.mode === "dog" ? "🐶" : "👁";
        li.textContent = `${icon} [${tr.at}] ${tr.name} (DEPTH ${tr.depth}m): 「${tr.note}」`;
        ul.appendChild(li);
      }
    } catch (e) {
      ul.innerHTML = "<li>痕跡を読み込めませんでした。</li>";
    }
  }

  document.getElementById("trace-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = document.getElementById("trace-name")?.value || "";
    const note = document.getElementById("trace-note")?.value || "";
    const gx = Math.floor(camX / CELL_SIZE);
    const gz = Math.floor(camZ / CELL_SIZE);
    await fetch("api_traces.php", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, note, depth: stats.maxDepth, gx, gz, mode: dogMode ? "dog" : "normal" }),
    });
    document.getElementById("trace-note").value = "";
    await loadTracesList();
  });

  // 7. 一時停止メニュー（ESC / マウスのロック解除で開く）・設定・懐中電灯・規制モード
  const pauseMenu = document.getElementById("pause-menu");
  const pauseMain = document.getElementById("pause-main");
  const pauseSettings = document.getElementById("pause-settings");
  function showPausePane(which) {
    pauseMain?.classList.toggle("hidden", which !== "main");
    pauseSettings?.classList.toggle("hidden", which !== "settings");
  }
  function setPaused(p) {
    if (p && (inOpening || modalOpen)) return;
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
    applyCamera();
  }
  function lockPointer() {
    if (document.pointerLockElement === viewport || !viewport.requestPointerLock) return;
    try { Promise.resolve(viewport.requestPointerLock()).catch(() => {}); } catch (e) {}
  }
  function resume() {
    setPaused(false);
    lockPointer();
  }
  document.addEventListener("pointerlockchange", () => {
    if (document.pointerLockElement === viewport) return;
    if (!inOpening && !modalOpen && !paused) setPaused(true);
  });
  document.getElementById("btn-resume")?.addEventListener("click", resume);
  document.getElementById("btn-settings")?.addEventListener("click", () => showPausePane("settings"));
  document.getElementById("btn-settings-back")?.addEventListener("click", () => showPausePane("main"));
  document.getElementById("btn-quit")?.addEventListener("click", openReportModal);

  // 設定の各項目
  const bindRange = (id, labelId, get, set, fmt) => {
    const el = document.getElementById(id), lb = document.getElementById(labelId);
    if (!el) return;
    el.value = String(get());
    const show = () => { if (lb) lb.textContent = fmt(get()); };
    el.addEventListener("input", () => { set(Number(el.value)); saveSettings(); show(); });
    el.addEventListener("change", () => el.blur()); // WASD がスライダーに取られないように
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
  const setQuality = document.getElementById("set-quality");
  if (setQuality) {
    setQuality.value = settings.quality;
    setQuality.addEventListener("change", () => { settings.quality = setQuality.value; saveSettings(); world.setQuality(settings.quality); });
  }
  const setDog = document.getElementById("set-dog");
  setDog?.addEventListener("change", () => {
    dogMode = setDog.checked;
    document.body.dataset.mode = dogMode ? "dog" : "normal";
    world.setDogMode(dogMode);
  });

  function toggleFlashlight() {
    flashlightOn = !flashlightOn;
    document.body.classList.toggle("light-off", !flashlightOn);
    world.setFlashlight(flashlightOn);
  }

  // Web Audio：蛍光灯の唸り（60Hz + 120Hz）・鉄扉の閉まる音・扉の軋み・エレベーターの稼働音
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
    setHum(0.5);
  }
  // level：0（無音）〜1。無音の部屋では一瞬で消え、出ると戻ってくる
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
  function playThud() {
    if (!audioCtx) return;
    const t = audioCtx.currentTime;
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.setValueAtTime(72, t);
    o.frequency.exponentialRampToValueAtTime(30, t + 0.7);
    env(g, t, 0.9, 0.008, 1.3);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + 1.4);
    const n = noise(), f = audioCtx.createBiquadFilter(), ng = audioCtx.createGain();
    f.type = "lowpass"; f.frequency.value = 260;
    env(ng, t, 0.6, 0.005, 0.5);
    n.connect(f); f.connect(ng); ng.connect(master); n.start(t); n.stop(t + 0.6);
  }
  function playDoor(open, heavy = false) {
    if (!audioCtx) return;
    const t = audioCtx.currentTime;
    const n = noise(), f = audioCtx.createBiquadFilter(), g = audioCtx.createGain();
    f.type = "bandpass"; f.frequency.value = heavy ? 380 : open ? 900 : 650; f.Q.value = 6;
    env(g, t, heavy ? 0.5 : 0.22, 0.05, heavy ? 0.9 : 0.35);
    n.connect(f); f.connect(g); g.connect(master); n.start(t); n.stop(t + 1.2);
  }
  function playMotor() {
    if (!audioCtx) return;
    const t = audioCtx.currentTime;
    const o = audioCtx.createOscillator(), f = audioCtx.createBiquadFilter(), g = audioCtx.createGain();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(42, t);
    o.frequency.linearRampToValueAtTime(55, t + 1.5);
    f.type = "lowpass"; f.frequency.value = 220;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.22, t + 1.0);
    g.gain.setValueAtTime(0.22, t + 3.0);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 4.5);
    o.connect(f); f.connect(g); g.connect(master); o.start(t); o.stop(t + 4.6);
  }

  // 鉄扉：Level 0 側へ踏み込むと背後で閉まり、見ていないうちに（または離れたら）ただの壁になる。戻る道はない
  const STEEL_KEY = "0,0";
  function sealPatch(c) {
    if (sealState < 2 || !c) return c;
    if (c.gx === 0 && c.gz === 0) {
      c.walls.N = true;
      if (c.edges) delete c.edges.N;
      if (c.steps) delete c.steps.N;
      c.interact = null;
    }
    if (c.gx === 0 && c.gz === -1) c.walls.S = true;
    return c;
  }
  function updateSeal(now) {
    if (sealState === 0) {
      if (camZ < -110 && world.isDoorOpen(STEEL_KEY)) {
        world.toggleDoor(STEEL_KEY);
        sealState = 1;
        sealClosedAt = now;
        playThud();
        playStartedAt = now; // 敵の出現までの時間は Level 0 に入ってから数える
      }
    } else if (sealState === 1 && now - sealClosedAt > 900) {
      const yr = (camYaw * Math.PI) / 180;
      const tx = CELL_SIZE * 0.5 - camX, tz = -camZ, d = Math.hypot(tx, tz);
      const facing = (Math.sin(yr) * tx - Math.cos(yr) * tz) / Math.max(1, d);
      if (facing < 0.26 || d > CELL_SIZE * 2.5 || now - sealClosedAt > 20000) {
        sealState = 2;
        for (const k of ["0,0", "0,-1"]) {
          const c = cellMap.get(k);
          if (!c) continue;
          sealPatch(c);
          if (mountedCells.has(k)) world.remountCell(c);
        }
      }
    }
  }

  // 8. 入力ハンドリング（マウス・キーボード・右クリック VHS ズーム）
  viewport.addEventListener("click", () => {
    if (inOpening || modalOpen || paused) return;
    lockPointer();
  });
  viewport.addEventListener("mousedown", (e) => {
    if (inOpening || modalOpen || paused) return;
    if (e.button === 2) document.body.classList.add("is-zooming");
    else dragging = true;
  });
  viewport.addEventListener("contextmenu", (e) => e.preventDefault());
  window.addEventListener("mouseup", (e) => {
    if (e.button === 2) document.body.classList.remove("is-zooming");
    dragging = false;
  });
  window.addEventListener("blur", () => {
    keys.clear();
    dragging = false;
    document.body.classList.remove("is-zooming");
  });
  window.addEventListener("mousemove", (e) => {
    if (inOpening || modalOpen || paused) return;
    if (document.pointerLockElement === viewport || dragging) {
      camYaw += e.movementX * settings.sens;
      camPitch = Math.max(-36, Math.min(36, camPitch - e.movementY * settings.sens));
      applyCamera();
    }
  });

  window.addEventListener("keydown", (e) => {
    const k = e.key.toLowerCase();
    if (k === "escape") {
      if (modalOpen) { closeAllModals(); return; }
      if (inOpening) return;
      // ロック中の ESC はブラウザがロック解除に使う（pointerlockchange で一時停止）。直後に届く ESC は無視
      if (paused) { if (performance.now() - pausedAt > 350) resume(); return; }
      setPaused(true);
      return;
    }
    if (inOpening || modalOpen || paused) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    if (k === "f") { toggleFlashlight(); return; }
    if (k === "e") { triggerInteract(); return; }
    keys.add(k);
  });
  window.addEventListener("keyup", (e) => keys.delete(e.key.toLowerCase()));

  // 9. メインループ（歩行・Shift ダッシュ・スタミナ・エンティティ AI）
  const fatigueEl = document.getElementById("fatigue");
  let lastFrame = performance.now();

  function loop(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000));
    lastFrame = now;

    if (!inOpening && !modalOpen && !paused) {
      let f = 0, s = 0;
      if (keys.has("w") || keys.has("arrowup")) f += 1;
      if (keys.has("s") || keys.has("arrowdown")) f -= 1;
      if (keys.has("a") || keys.has("arrowleft")) s -= 1;
      if (keys.has("d") || keys.has("arrowright")) s += 1;

      const moving = f !== 0 || s !== 0;
      const wantSprint = keys.has("shift") && moving && !exhausted;

      if (wantSprint) {
        stamina = Math.max(0, stamina - 34 * dt);
        if (stamina <= 1) exhausted = true;
      } else {
        stamina = Math.min(100, stamina + 20 * dt);
        if (stamina >= 25) exhausted = false;
      }
      // 疲れ：画面の隅がごくわずかに暗く脈打つ（バーは出さない）
      const fatigueTarget = exhausted ? 0.5 + 0.22 * Math.sin(now / 1000 * 2.4) : stamina < 35 ? ((35 - stamina) / 35) * 0.3 : 0;
      fatigueLevel += (fatigueTarget - fatigueLevel) * Math.min(1, dt * 3);
      if (fatigueEl) fatigueEl.style.opacity = fatigueLevel.toFixed(3);

      if (moving) {
        const len = Math.hypot(f, s);
        const rad = (camYaw * Math.PI) / 180;
        const curCell = getCurrentCell();
        const waterMul = curCell?.water ? 0.68 : 1.0; // プール水中は速度低下
        const baseSpeed = wantSprint ? 780 : exhausted ? 330 : 500; // 息切れ中は自然に足が遅くなる
        const dist = baseSpeed * waterMul * dt;

        const dx = (Math.sin(rad) * (f / len) + Math.cos(rad) * (s / len)) * dist;
        const dz = (-Math.cos(rad) * (f / len) + Math.sin(rad) * (s / len)) * dist;

        let moved = false;
        if (canStand(camX + dx, camZ)) { camX += dx; moved = true; }
        if (canStand(camX, camZ + dz)) { camZ += dz; moved = true; }
        if (moved) stepPhase += (wantSprint ? 16 : exhausted ? 9.5 : 12) * dt;
      }
      // 揺れの強さ・屈む量はなめらかに追従させる
      bobAmp += ((moving ? 1 : 0) - bobAmp) * Math.min(1, dt * 6);
      eyeDrop += (crawlDropTarget() - eyeDrop) * Math.min(1, dt * 7);
      applyCamera();

      updateSeal(now);
      updateEntity(dt);
    }

    if (inOpening) openingCamera(now);
    world.render(now);
    requestAnimationFrame(loop);
  }

  applyCamera();
  requestAnimationFrame(loop);
})();
