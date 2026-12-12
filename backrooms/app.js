/**
 * 補助用 JS：
 * - スーパー地下 3D オープニング制御
 * - 無限チャンク（api_chunk.php）＋ 13×13 視界カリング描画
 * - WASD 歩行 / Shift ダッシュ（スタミナ） / F 懐中電灯 / 右クリック VHS ズーム / E インタラクト
 * - 2.5〜3m 融合体 AI ＆ 規制モード（巨大犬）＋ 画面端赤/ピンク点滅
 * - 逆行する時計・文字化け API・自販機・図書館の本・アーケード筐体・調査報告書・Web Audio 環境音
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
  const BASE_ELEV = Number(boot.ctx?.elevation?.elevation ?? 14.2);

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
  let camX = CELL_SIZE * 0.5;
  let camZ = CELL_SIZE * 0.5;
  let camYaw = 0;
  let camPitch = 0;
  let stepPhase = 0;
  let stamina = 100;
  let exhausted = false;
  let flashlightOn = true;
  let dogMode = false;
  let dragging = false;
  const keys = new Set();

  // 統計（調査報告書用）
  const stats = {
    maxDepth: 0,
    biomes: new Set(["黄ばんだ廊下 / ロビー"]),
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

  // マウス感度（度 / px）。localStorage に保存
  const SENS_KEY = "liminal.mouseSens";
  const SENS_DEFAULT = 0.22;
  let mouseSens = Number(localStorage.getItem(SENS_KEY)) || SENS_DEFAULT;

  // 1. オープニング：Three.js のロビーをそのまま背景に、ゆっくり漂うカメラで見せる。
  //    「扉を開けて中へ入る」でカメラをプレイヤーの視点まで滑らかに動かし（暗さから目が慣れる露出の変化付き）、そのまま操作開始
  const opStage = document.getElementById("opening-stage");
  const opCaption = document.getElementById("op-caption");
  // 開始セル (0,0) の後ろ寄りから北を見る（開始セルには筐体などの障害物が置かれない。隣のセルは置かれることがある）
  const OPENING_POSE = { x: CELL_SIZE * 0.5, z: CELL_SIZE * 0.9, yaw: 0, pitch: 1.5 };
  const ENTER_MS = 2200;
  const OPENING_EXPOSURE = 0.55;
  const openingT0 = performance.now();
  let openingPose = { ...OPENING_POSE };
  let entering = null; // { t0, from }
  function openingCamera(now) {
    if (entering) {
      const k = Math.min(1, (now - entering.t0) / ENTER_MS);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2; // ease-in-out
      const f = entering.from;
      const bob = Math.sin(k * Math.PI * 4) * 5 * (1 - k); // 踏み出す足取り
      world.setCamera(f.x + (camX - f.x) * e, f.z + (camZ - f.z) * e, f.yaw + (camYaw - f.yaw) * e, f.pitch + (camPitch - f.pitch) * e, bob);
      world.setExposure(OPENING_EXPOSURE + (1 - OPENING_EXPOSURE) * e);
      if (k >= 1) finishOpening();
      return;
    }
    const t = (now - openingT0) / 1000;
    openingPose = {
      x: OPENING_POSE.x + Math.sin(t * 0.21) * 16,
      z: OPENING_POSE.z - Math.min(t * 4, 60),
      yaw: Math.sin(t * 0.13) * 7,
      pitch: OPENING_POSE.pitch + Math.sin(t * 0.3) * 0.8,
    };
    world.setCamera(openingPose.x, openingPose.z, openingPose.yaw, openingPose.pitch, 0);
    // 不安定な蛍光灯：たまに一瞬暗くなる
    world.setExposure(OPENING_EXPOSURE * (Math.random() < 0.015 ? 0.55 : 1));
  }

  function finishOpening() {
    if (!inOpening) return;
    inOpening = false;
    entering = null;
    world.setExposure(1);
    applyCamera();
    playStartedAt = performance.now();
    document.body.classList.remove("in-opening");
    if (opStage) {
      opStage.classList.add("fade-out");
      setTimeout(() => opStage.classList.add("hidden"), 650);
    }
    showObjective();
    // 左上の説明パネルは開始から数秒後（または最初に歩いたとき）に自動で折りたたむ
    setTimeout(autoCollapseHud, 6000);
  }

  // 開始直後に 1 行だけ目標を出してフェードアウト
  function showObjective() {
    const el = document.getElementById("objective-toast");
    if (!el) return;
    setTimeout(() => el.classList.add("show"), 700);
    setTimeout(() => el.classList.remove("show"), 5200);
  }

  // 説明パネルの折りたたみ（手動トグルを触った後は自動では動かさない）
  const hudPanel = document.getElementById("hud-panel");
  const btnToggleHud = document.getElementById("btn-toggle-hud");
  let hudTouched = false;
  function setHudCollapsed(collapsed) {
    hudPanel?.classList.toggle("collapsed", collapsed);
    if (btnToggleHud) btnToggleHud.textContent = collapsed ? "説明を表示" : "隠す";
  }
  function autoCollapseHud() {
    if (hudTouched || inOpening) return;
    hudTouched = true;
    setHudCollapsed(true);
  }

  document.getElementById("btn-open-door")?.addEventListener("click", () => {
    if (!inOpening || entering) return;
    entering = { t0: performance.now(), from: { ...openingPose } };
    opStage?.classList.add("entering");
    if (opCaption) opCaption.textContent = "一歩踏み込むと、背後で鉄扉が閉まる重い音がした。もう戻れない。";
  });

  document.getElementById("btn-skip-op")?.addEventListener("click", finishOpening);

  // 2. セル描画は Three.js レイヤー（three_world.js）に移行。ここではセルデータの登録とカリングのみ行う
  // 額縁絵画の画像は api_art.php 経由で同一オリジンにする（WebGL テクスチャは CORS なしの外部画像を使えない）
  const artSrc = boot.ctx?.art?.ok && boot.ctx.art.url ? `api_art.php?u=${encodeURIComponent(boot.ctx.art.url)}` : "";
  const world = createWorld({ container: viewport, cellSize: CELL_SIZE, artUrl: artSrc });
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
  };

  function registerCells(cells) {
    for (const c of cells || []) {
      cellMap.set(`${c.gx},${c.gz}`, c);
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
    if (it.kind !== "vending") return it.label;
    return vendingLeft(key) > 0
      ? "[E] 自販機のボタンを押す"
      : "自販機：売切ランプが点いている（もう何も出てこない）";
  }

  function applyCamera() {
    root.style.setProperty("--cam-x", camX.toFixed(1) + "px");
    root.style.setProperty("--cam-z", camZ.toFixed(1) + "px");
    root.style.setProperty("--cam-yaw", camYaw.toFixed(1) + "deg");
    root.style.setProperty("--cam-pitch", camPitch.toFixed(1) + "deg");
    root.style.setProperty("--cam-bob", (Math.sin(stepPhase) * 6).toFixed(1) + "px");
    world.setCamera(camX, camZ, camYaw, camPitch, Math.sin(stepPhase) * 6);

    const gx = Math.floor(camX / CELL_SIZE);
    const gz = Math.floor(camZ / CELL_SIZE);
    ensureChunkAround(gx, gz);

    const cell = cellMap.get(`${gx},${gz}`);
    if (cell) {
      document.body.dataset.biome = cell.biome;
      world.setBiome(cell);
      const bHud = document.getElementById("biome-hud");
      if (bHud) bHud.textContent = cell.biomeName;
      stats.biomes.add(cell.biomeName);

      // DEPTH は階層で決まる（Level 0 の間は 0m。横に歩いても増えない）
      if (cell.depth > stats.maxDepth) stats.maxDepth = cell.depth;
      const dHud = document.getElementById("depth-hud");
      if (dHud) {
        const elev = (BASE_ELEV - cell.depth * 0.6).toFixed(1);
        dHud.textContent = `LEVEL ${cell.level ?? 0} / DEPTH: ${cell.depth}m (標高 ${elev}m)`;
      }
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
      if (activeInteract && !modalOpen && !inOpening) {
        interactPrompt.textContent = interactLabel(activeInteract, activeInteractKey);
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
      if (cellMap.has(`${gx},${gz}`)) return { x: (gx + 0.5) * CELL_SIZE, z: (gz + 0.5) * CELL_SIZE };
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
    if (!entity.active || inOpening || modalOpen) return;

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
  }

  async function triggerInteract() {
    if (!activeInteract || modalOpen || inOpening) return;
    if (activeInteract.kind === "vending" && vendingLeft(activeInteractKey) <= 0) return; // 本当に売切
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
      vendingDispensed.set(activeInteractKey, (vendingDispensed.get(activeInteractKey) || 0) + 1);
      document.getElementById("can-modal").classList.remove("hidden");
      document.getElementById("can-label").textContent = "印刷中...";
      try {
        const res = await fetch(`api_glitch.php?t=${Date.now()}`);
        const data = await res.json();
        document.getElementById("can-label").textContent = (data.corrupted || "ERR").slice(0, 26);
      } catch (e) {
        document.getElementById("can-label").textContent = "ERR://SOLD_OUT";
      }
    } else if (activeInteract.kind === "report") {
      openReportModal();
    }
  }

  document.getElementById("btn-drink-can")?.addEventListener("click", () => {
    stats.cansDrunk++;
    stamina = 100;
    exhausted = false;
    reverseLeft += 5; // 時計が 5 秒逆行！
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

  document.getElementById("btn-open-report")?.addEventListener("click", openReportModal);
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

  // 7. クイックバー切替（規制モード・懐中電灯・環境音・HUD折りたたみ）
  const btnMode = document.getElementById("btn-mode");
  btnMode?.addEventListener("click", () => {
    dogMode = !dogMode;
    document.body.dataset.mode = dogMode ? "dog" : "normal";
    btnMode.textContent = dogMode ? "🐶 規制モード (巨大犬)" : "👁 通常モード";
    world.setDogMode(dogMode);
  });

  const btnLight = document.getElementById("btn-light");
  function toggleFlashlight() {
    flashlightOn = !flashlightOn;
    document.body.classList.toggle("light-off", !flashlightOn);
    world.setFlashlight(flashlightOn);
    if (btnLight) btnLight.textContent = flashlightOn ? "🔦 懐中電灯: ON (F)" : "🔦 懐中電灯: OFF (F)";
  }
  btnLight?.addEventListener("click", toggleFlashlight);

  // 右上のメニュー（既定は折りたたみ。M キーでも開閉、画面をクリックしてプレイに戻ると閉じる）
  const quickBar = document.getElementById("quick-bar");
  const btnMenu = document.getElementById("btn-menu");
  function setMenuOpen(open) {
    quickBar?.classList.toggle("collapsed", !open);
    btnMenu?.setAttribute("aria-expanded", String(open));
    if (btnMenu) btnMenu.textContent = open ? "⚙ 閉じる" : "⚙ メニュー";
  }
  btnMenu?.addEventListener("click", () => setMenuOpen(quickBar?.classList.contains("collapsed")));
  document.getElementById("viewport")?.addEventListener("mousedown", () => setMenuOpen(false));

  btnToggleHud?.addEventListener("click", () => {
    hudTouched = true;
    setHudCollapsed(!hudPanel?.classList.contains("collapsed"));
  });

  // マウス感度スライダー
  const sensInput = document.getElementById("sens-range");
  const sensValue = document.getElementById("sens-value");
  function showSens() {
    if (sensValue) sensValue.textContent = (mouseSens / SENS_DEFAULT).toFixed(1) + "x";
  }
  if (sensInput) {
    sensInput.value = String(mouseSens);
    sensInput.addEventListener("input", () => {
      mouseSens = Number(sensInput.value) || SENS_DEFAULT;
      localStorage.setItem(SENS_KEY, String(mouseSens));
      showSens();
    });
    // 調整後はフォーカスを外し、WASD / 矢印キーがスライダーに取られないようにする
    sensInput.addEventListener("change", () => sensInput.blur());
  }
  showSens();

  // Web Audio 60Hz 蛍光灯ブーン音（任意 ON/OFF）
  let audioCtx = null, osc = null, gainNode = null, audioOn = false;
  const btnAudio = document.getElementById("btn-audio");
  btnAudio?.addEventListener("click", () => {
    audioOn = !audioOn;
    if (audioOn) {
      if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        osc = audioCtx.createOscillator();
        gainNode = audioCtx.createGain();
        osc.type = "sawtooth";
        osc.frequency.value = 60;
        gainNode.gain.value = 0.015;
        osc.connect(gainNode);
        gainNode.connect(audioCtx.destination);
        osc.start();
      } else {
        audioCtx.resume();
      }
      btnAudio.textContent = "🔊 音: ON";
    } else {
      audioCtx?.suspend();
      btnAudio.textContent = "🔇 音: OFF";
    }
  });

  // 8. 入力ハンドリング（マウス・キーボード・右クリック VHS ズーム）
  viewport.addEventListener("click", () => {
    if (inOpening || modalOpen) return;
    if (!document.pointerLockElement && viewport.requestPointerLock) {
      Promise.resolve(viewport.requestPointerLock()).catch(() => {});
    }
  });
  viewport.addEventListener("mousedown", (e) => {
    if (inOpening || modalOpen) return;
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
    if (inOpening || modalOpen) return;
    if (document.pointerLockElement === viewport || dragging) {
      camYaw += e.movementX * mouseSens;
      camPitch = Math.max(-36, Math.min(36, camPitch - e.movementY * mouseSens));
      applyCamera();
    }
  });

  window.addEventListener("keydown", (e) => {
    const k = e.key.toLowerCase();
    if (k === "escape" && modalOpen) { closeAllModals(); return; }
    if (inOpening || modalOpen) return;
    if (e.target instanceof HTMLInputElement) return; // 感度スライダーなどの操作中
    if (k === "f") { toggleFlashlight(); return; }
    if (k === "e") { triggerInteract(); return; }
    if (k === "m") { setMenuOpen(quickBar?.classList.contains("collapsed")); return; }
    keys.add(k);
  });
  window.addEventListener("keyup", (e) => keys.delete(e.key.toLowerCase()));

  // 9. メインループ（歩行・Shift ダッシュ・スタミナ・エンティティ AI）
  const staminaFill = document.getElementById("stamina-fill");
  let lastFrame = performance.now();

  function loop(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000));
    lastFrame = now;

    if (!inOpening && !modalOpen) {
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
      if (staminaFill) staminaFill.style.width = stamina.toFixed(0) + "%";

      if (moving) {
        const len = Math.hypot(f, s);
        const rad = (camYaw * Math.PI) / 180;
        const curCell = getCurrentCell();
        const waterMul = curCell?.water ? 0.68 : 1.0; // プール水中は速度低下
        const baseSpeed = wantSprint ? 780 : 500;
        const dist = baseSpeed * waterMul * dt;

        const dx = (Math.sin(rad) * (f / len) + Math.cos(rad) * (s / len)) * dist;
        const dz = (-Math.cos(rad) * (f / len) + Math.sin(rad) * (s / len)) * dist;

        let moved = false;
        if (canStand(camX + dx, camZ)) { camX += dx; moved = true; }
        if (canStand(camX, camZ + dz)) { camZ += dz; moved = true; }
        if (moved) {
          if (!hudTouched) autoCollapseHud();
          stepPhase += (wantSprint ? 18 : 13) * dt;
          applyCamera();
        }
      }

      updateEntity(dt);
    }

    if (inOpening) openingCamera(now);
    world.render(now);
    requestAnimationFrame(loop);
  }

  // 10. たまに逆行する時計
  const clockEl = document.getElementById("vhs-clock");
  let clockMs = Date.now();
  let reverseLeft = 0;
  const pad2 = (n) => String(n).padStart(2, "0");

  setInterval(() => {
    if (!clockEl) return;
    if (reverseLeft > 0) {
      clockMs -= 1000;
      reverseLeft--;
      clockEl.classList.add("reversing");
    } else {
      clockMs += 1000;
      clockEl.classList.remove("reversing");
      if (Math.random() < 0.12) reverseLeft = 2 + Math.floor(Math.random() * 4);
    }
    const d = new Date(clockMs);
    const year = Math.random() < 0.05 ? 1998 + Math.floor(Math.random() * 2) : d.getFullYear();
    clockEl.textContent = `${reverseLeft > 0 ? "◀ " : ""}${year}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }, 1000);

  // 11. 時々現れる文字化けテキスト API（画面右下の隅に、控えめな頻度で）
  const glitchToast = document.getElementById("glitch-toast");
  function scheduleGlitch() {
    setTimeout(async () => {
      if (!inOpening && !modalOpen && glitchToast && Math.random() < 0.7) {
        try {
          const res = await fetch(`api_glitch.php?t=${Date.now()}`);
          const data = await res.json();
          if (data?.ok && data.corrupted) {
            glitchToast.textContent = data.corrupted;
            glitchToast.classList.add("show");
            setTimeout(() => glitchToast.classList.remove("show"), 3000);
          }
        } catch (e) {}
      }
      scheduleGlitch();
    }, 28000 + Math.random() * 22000);
  }
  scheduleGlitch();

  applyCamera();
  requestAnimationFrame(loop);
})();
