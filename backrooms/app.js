/**
 * 補助用 JS：
 * - スーパー地下 3D オープニング制御
 * - 無限チャンク（api_chunk.php）＋ 9×9 視界カリング描画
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
  };
  // 捕獲後の無敵時間と、敵を再配置する距離（セル数）
  const CAUGHT_INVINCIBLE_MS = 9000;
  const RESPAWN_MIN_CELLS = 10;
  const RESPAWN_MAX_CELLS = 12;

  // 1. スーパー地下 3D オープニング
  const opStage = document.getElementById("opening-stage");
  const opWorld = document.getElementById("opening-world");
  const opDoor = document.getElementById("op-door");
  const opCaption = document.getElementById("op-caption");

  function finishOpening() {
    inOpening = false;
    document.body.classList.remove("in-opening");
    if (opStage) {
      opStage.classList.add("fade-out");
      setTimeout(() => opStage.classList.add("hidden"), 650);
    }
  }

  document.getElementById("btn-open-door")?.addEventListener("click", () => {
    if (!opDoor || !opWorld) { finishOpening(); return; }
    opDoor.classList.add("open");
    if (opCaption) opCaption.textContent = "扉の向こうに、見覚えのある黄ばんだ空間が広がっている……";
    setTimeout(() => {
      opWorld.classList.add("stepping-in");
    }, 550);
    setTimeout(() => {
      opDoor.classList.remove("open");
      opDoor.classList.add("slam");
      if (opCaption) opCaption.textContent = "バタン！！ 背後で鉄扉が強制的に閉まった。もう戻れない。";
    }, 1500);
    setTimeout(finishOpening, 2250);
  });

  document.getElementById("btn-skip-op")?.addEventListener("click", finishOpening);

  // 2. セル描画は Three.js レイヤー（three_world.js）に移行。ここではセルデータの登録とカリングのみ行う
  const world = createWorld({ container: viewport, cellSize: CELL_SIZE });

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
    if (nearN && nearW && (!cellMap.has(`${gx - 1},${gz - 1}`))) return false;
    if (nearN && nearE && (!cellMap.has(`${gx + 1},${gz - 1}`))) return false;
    if (nearS && nearW && (!cellMap.has(`${gx - 1},${gz + 1}`))) return false;
    if (nearS && nearE && (!cellMap.has(`${gx + 1},${gz + 1}`))) return false;

    return true;
  }

  // 4. カメラ更新・最寄りインタラクト検出
  let activeInteract = null;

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

      if (cell.depth > stats.maxDepth) stats.maxDepth = cell.depth;
      const dHud = document.getElementById("depth-hud");
      if (dHud) {
        const elev = (BASE_ELEV - cell.depth * 0.6).toFixed(1);
        dHud.textContent = `DEPTH: ${cell.depth}m (標高 ${elev}m)`;
      }

      // 深層（depth >= 14）に入ったらエンティティ出現
      if (!entity.active && cell.depth >= 14) {
        entity.active = true;
        entity.x = camX + CELL_SIZE * 2.5;
        entity.z = camZ - CELL_SIZE * 2.5;
      }
    }

    // 周囲 3×3 から最寄りのインタラクト可能オブジェクトを検出
    activeInteract = null;
    let bestDist = 170;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const c = cellMap.get(`${gx + dx},${gz + dz}`);
        if (c && c.interact) {
          const tx = (c.gx + 0.5) * CELL_SIZE;
          const tz = (c.gz + 0.5) * CELL_SIZE;
          const d = Math.hypot(tx - camX, tz - camZ);
          if (d < bestDist) {
            bestDist = d;
            activeInteract = c.interact;
          }
        }
      }
    }
    if (interactPrompt) {
      if (activeInteract && !modalOpen && !inOpening) {
        interactPrompt.textContent = activeInteract.label;
        interactPrompt.classList.remove("hidden");
      } else {
        interactPrompt.classList.add("hidden");
      }
    }
  }

  // 5. エンティティ AI（遅い覗き込み → 見つかったら歩行より少し速い・ダッシュより遅い）
  function updateEntity(dt) {
    if (!entity.active || inOpening || modalOpen) return;

    // 捕獲直後の無敵時間：敵は遠くで止まり、追跡も捕獲もしない
    if (performance.now() < entity.cooldownUntil) {
      entity.chasing = false;
      world.setEntity(true, entity.x, entity.z);
      if (dangerPulse) dangerPulse.style.opacity = "0";
      return;
    }

    const dx = camX - entity.x;
    const dz = camZ - entity.z;
    const dist = Math.hypot(dx, dz);

    // 懐中電灯が ON だと遠くから見つかりやすい（OFF なら隠れやすい）
    const detectRange = flashlightOn ? 1100 : 520;
    entity.chasing = dist < detectRange;

    const speed = entity.chasing ? 540 : 185; // 歩行(500)より少し速く、走り(780)より遅い！
    if (dist > 40) {
      entity.x += (dx / dist) * speed * dt;
      entity.z += (dz / dist) * speed * dt;
    }

    // 常にプレイヤーのほうを向く（Three.js 側で回転）
    world.setEntity(true, entity.x, entity.z);

    // 画面端の赤 / ピンク点滅（距離が近いほど強い）
    if (dangerPulse) {
      const intensity = Math.max(0, Math.min(0.92, 1 - dist / 900));
      dangerPulse.style.opacity = intensity.toFixed(2);
    }

    // 捕獲判定（無敵時間中はここまで来ない）
    if (dist < 95) {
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
  }

  async function triggerInteract() {
    if (!activeInteract || modalOpen || inOpening) return;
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
        <div class="stat-box">遊んだ筐体 / 捕獲回数: <strong>${stats.arcadesPlayed} 回 / ${stats.caughtCount} 回</strong></div>`;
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

  document.getElementById("btn-toggle-hud")?.addEventListener("click", (e) => {
    const collapsed = document.getElementById("hud-panel")?.classList.toggle("collapsed");
    e.target.textContent = collapsed ? "表示" : "隠す";
  });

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
      camYaw += e.movementX * 0.22;
      camPitch = Math.max(-36, Math.min(36, camPitch - e.movementY * 0.22));
      applyCamera();
    }
  });

  window.addEventListener("keydown", (e) => {
    const k = e.key.toLowerCase();
    if (k === "escape" && modalOpen) { closeAllModals(); return; }
    if (inOpening || modalOpen) return;
    if (k === "f") { toggleFlashlight(); return; }
    if (k === "e") { triggerInteract(); return; }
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
          stepPhase += (wantSprint ? 18 : 13) * dt;
          applyCamera();
        }
      }

      updateEntity(dt);
    }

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

  // 11. 時々現れる文字化けテキスト API
  const glitchToast = document.getElementById("glitch-toast");
  function scheduleGlitch() {
    setTimeout(async () => {
      if (!inOpening && !modalOpen && glitchToast) {
        try {
          const res = await fetch(`api_glitch.php?t=${Date.now()}`);
          const data = await res.json();
          if (data?.ok && data.corrupted) {
            glitchToast.textContent = data.corrupted;
            glitchToast.classList.add("show");
            setTimeout(() => glitchToast.classList.remove("show"), 3600);
          }
        } catch (e) {}
      }
      scheduleGlitch();
    }, 9000 + Math.random() * 9000);
  }
  scheduleGlitch();

  applyCamera();
  requestAnimationFrame(loop);
})();
