/**
 * 補助用 JavaScript：
 * - 自作 PHP API（api/*.php）への fetch 通信
 * - サーバーから受け取った状態・合法手の描画
 * - CSS アニメーション用クラスの付け外し
 * - 残り時間の表示（時間切れ判定はサーバー側で実施）
 */
(function () {
  let payload = null;
  let selectedCell = null; // {row, col}
  let selectedHand = null; // pieceType
  let busy = false;
  let localRemaining = 0;
  let lastTick = performance.now();

  const el = (id) => document.getElementById(id);

  function esc(str) {
    const d = document.createElement("div");
    d.textContent = String(str ?? "");
    return d.innerHTML;
  }

  function triggerBoardFlip() {
    const frame = el("board-frame");
    frame.classList.remove("flipping");
    void frame.offsetWidth;
    frame.classList.add("flipping");
  }

  async function apiCall(url, method = "GET", body = null) {
    if (busy) return null;
    busy = true;
    try {
      const opt = { method, headers: {} };
      if (body !== null) {
        opt.headers["Content-Type"] = "application/json";
        opt.body = JSON.stringify(body);
      }
      const res = await fetch(url, opt);
      const data = await res.json();
      if (data && data.ok) {
        const prevTurn = payload?.state?.turn;
        const prevBoard = payload?.state?.activePlayerBoard;
        payload = data;
        localRemaining = Number(data.remainingSeconds ?? 0);
        lastTick = performance.now();
        if (prevTurn !== undefined && (prevTurn !== data.state.turn || prevBoard !== data.state.activePlayerBoard)) {
          selectedCell = null;
          selectedHand = null;
          triggerBoardFlip();
        }
        render();
      }
      return data;
    } finally {
      busy = false;
    }
  }

  function renderWorldMeta(meta) {
    if (!meta) return;
    document.body.dataset.theme = meta.theme || "normal";
    el("world-note").textContent = meta.anyFallback
      ? "一部API取得失敗のため既定ルールで補完しています"
      : "3つの外部Web APIから、この試合のルールを自動生成しました";

    const html = (meta.sources || [])
      .map((s) => {
        const badge = s.ok ? (s.cached ? "CACHE" : `LIVE ${s.ms}ms`) : "FALLBACK";
        return `
          <div class="world-card ${s.ok ? "ok" : "fallback"}">
            <div class="world-card-top">
              <strong>${esc(s.api)}</strong>
              <span class="pill">${esc(badge)}</span>
            </div>
            <div class="world-summary">${esc(s.summary)}</div>
            <div class="world-effect">▶ ${esc(s.effect)}</div>
          </div>`;
      })
      .join("");
    el("world-cards").innerHTML = html;
  }

  function renderOthello(isMini) {
    const st = payload.state;
    const validSet = new Set(
      (!isMini ? payload.validOthelloMoves : []).map((m) => `${m.row},${m.col}`)
    );
    const flippedSet = new Set(
      (st.lastOthelloFlipped || []).map((f) => `${f.row},${f.col}`)
    );

    const wrap = document.createElement("div");
    wrap.className = "othello-board" + (isMini ? " mini" : "");

    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const cell = st.othelloBoard[r][c];
        const key = `${r},${c}`;
        const isValid = validSet.has(key);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "o-cell" + (isValid ? " valid" : "");
        if (!isMini && isValid) {
          btn.addEventListener("click", () => {
            apiCall("api/move.php", "POST", { board: "othello", pos: { row: r, col: c } });
          });
        }
        if (cell) {
          const stone = document.createElement("span");
          stone.className =
            "stone " +
            cell.owner +
            (cell.lockedTurns > 0 ? " locked" : "") +
            (flippedSet.has(key) ? " flipped" : "");
          if (!isMini && cell.lockedTurns > 0) stone.textContent = "🔒";
          btn.appendChild(stone);
        } else if (isValid) {
          const dot = document.createElement("span");
          dot.className = "o-dot";
          btn.appendChild(dot);
        }
        wrap.appendChild(btn);
      }
    }
    return wrap;
  }

  function getShogiTargets() {
    if (selectedHand) {
      return payload.shogiDropsByType[selectedHand] || [];
    }
    if (selectedCell) {
      return payload.shogiMovesByFrom[`${selectedCell.row},${selectedCell.col}`] || [];
    }
    return [];
  }

  function renderShogi(isMini) {
    const st = payload.state;
    const labels = payload.pieceLabels;
    const targets = isMini ? [] : getShogiTargets();
    const targetSet = new Set(targets.map((t) => `${t.row},${t.col}`));

    const wrap = document.createElement("div");
    wrap.className = "shogi-board" + (isMini ? " mini" : "");

    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        const piece = st.shogi.board[r][c];
        const isSel = !isMini && selectedCell && selectedCell.row === r && selectedCell.col === c;
        const isTgt = !isMini && targetSet.has(`${r},${c}`);

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "s-cell" + (isSel ? " selected" : "") + (isTgt ? " target" : "");

        if (!isMini && st.status === "playing" && st.activePlayerBoard === "shogi") {
          btn.addEventListener("click", () => {
            if (selectedHand && isTgt) {
              apiCall("api/move.php", "POST", {
                board: "shogi",
                action: { kind: "drop", pieceType: selectedHand, to: { row: r, col: c } },
              });
              return;
            }
            if (selectedCell && isTgt) {
              apiCall("api/move.php", "POST", {
                board: "shogi",
                action: { kind: "move", from: selectedCell, to: { row: r, col: c } },
              });
              return;
            }
            if (piece && piece.owner === "player") {
              selectedHand = null;
              selectedCell = { row: r, col: c };
            } else {
              selectedCell = null;
              selectedHand = null;
            }
            render();
          });
        }

        if (piece) {
          const sp = document.createElement("span");
          sp.className = "s-piece " + piece.owner + (piece.promoted ? " promoted" : "");
          sp.textContent = piece.promoted ? labels[piece.type].promoted : labels[piece.type].base;
          btn.appendChild(sp);
        }
        wrap.appendChild(btn);
      }
    }
    return wrap;
  }

  function render() {
    if (!payload) return;
    const st = payload.state;

    // Mode buttons active state
    document.querySelectorAll(".btn-mode").forEach((b) => {
      b.classList.toggle("active", b.dataset.newMatch === st.timeMode);
    });

    renderWorldMeta(st.worldMeta);

    const boardJa = st.activePlayerBoard === "othello" ? "オセロ" : "ミニ将棋";
    el("hud-turn").textContent = `${st.turn} / ${st.maxTurns} (${boardJa})`;
    el("hud-gp").textContent = `${st.gp.player} GP / ${st.gp.cpu} GP`;
    el("hud-counts").textContent = `黒 ${payload.othelloCounts.player} - 白 ${payload.othelloCounts.cpu} | 捕獲 ${st.shogi.capturedCount.player} - ${st.shogi.capturedCount.cpu}`;

    // Winner banner
    const wb = el("winner-banner");
    if (st.status === "finished") {
      wb.classList.remove("hidden");
      wb.textContent =
        st.winner === "player"
          ? "🏆 勝利！過半数の勝利条件を制圧しました！"
          : st.winner === "cpu"
          ? "💀 敗北... CPU に勝利条件を奪われました"
          : "🤝 引き分け！";
    } else {
      wb.classList.add("hidden");
    }

    // Active board
    el("stage-title").textContent =
      st.activePlayerBoard === "othello" ? "現在の操作盤面：オセロ（黒）" : "現在の操作盤面：ミニ将棋（先手）";

    const passBtn = el("btn-pass");
    const canPass =
      st.status === "playing" &&
      st.activePlayerBoard === "othello" &&
      payload.validOthelloMoves.length === 0;
    passBtn.classList.toggle("hidden", !canPass);

    const activeWrap = el("active-board");
    activeWrap.innerHTML = "";
    activeWrap.appendChild(st.activePlayerBoard === "othello" ? renderOthello(false) : renderShogi(false));

    // Back board
    el("back-board-title").textContent =
      "裏盤面（CPU操作中：" + (st.activePlayerBoard === "othello" ? "ミニ将棋" : "オセロ") + "）";
    const backWrap = el("back-board");
    backWrap.innerHTML = "";
    backWrap.appendChild(st.activePlayerBoard === "othello" ? renderShogi(true) : renderOthello(true));

    // Shogi hand
    const handBox = el("shogi-hand-box");
    handBox.classList.toggle("hidden", st.activePlayerBoard !== "shogi");
    if (st.activePlayerBoard === "shogi") {
      const handList = el("shogi-hand-list");
      handList.innerHTML = "";
      const hand = st.shogi.hands.player;
      if (hand.length === 0) {
        handList.innerHTML = '<span style="font-size:0.75rem;color:#64748b">なし</span>';
      } else {
        hand.forEach((pType) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "hand-btn" + (selectedHand === pType ? " selected" : "");
          b.textContent = payload.pieceLabels[pType].base;
          b.addEventListener("click", () => {
            selectedCell = null;
            selectedHand = selectedHand === pType ? null : pType;
            render();
          });
          handList.appendChild(b);
        });
      }
    }

    // Victory conditions
    el("conditions-list").innerHTML = st.conditions
      .map((c) => {
        const cls = c.claimedBy === "player" ? "player" : c.claimedBy === "cpu" ? "cpu" : "";
        const status = c.claimedBy === "player" ? "✅ あなた" : c.claimedBy === "cpu" ? "❌ CPU" : "未確定";
        const tag = c.timing === "instant" ? "先取" : "終了時";
        return `
          <div class="cond-item ${cls}">
            <div>
              <div class="cond-title">${esc(c.title)}<span class="cond-tag">${tag}</span></div>
              <div class="cond-desc">${esc(c.description)}</div>
            </div>
            <div class="cond-status">${status}</div>
          </div>`;
      })
      .join("");

    // GP skills
    const sg = el("skills-grid");
    sg.innerHTML = "";
    payload.skills.forEach((sk) => {
      const disabled =
        st.status !== "playing" ||
        st.gp.player < sk.cost ||
        (sk.id === "lock_stone" && (st.activePlayerBoard !== "othello" || st.pendingLockStone)) ||
        (sk.id === "force_shift" && st.shiftedThisTurn) ||
        (sk.id === "cross_convert" && payload.othelloCounts.player < 2);

      const b = document.createElement("button");
      b.type = "button";
      b.className = "skill-btn";
      b.disabled = disabled;
      b.innerHTML = `
        <div class="skill-top"><span>${esc(sk.name)}</span><span class="skill-cost">${sk.cost}GP</span></div>
        <p class="skill-desc">${esc(sk.description)}</p>`;
      b.addEventListener("click", () => {
        apiCall("api/skill.php", "POST", { skillId: sk.id });
      });
      sg.appendChild(b);
    });

    // Logs
    el("log-list").innerHTML = st.logs.map((l) => `<li>${esc(l)}</li>`).join("");

    renderTimer();
  }

  function renderTimer() {
    if (!payload) return;
    const st = payload.state;
    const tEl = el("hud-timer");
    if (st.status !== "playing") {
      tEl.textContent = "終了";
      tEl.className = "hud-value";
      return;
    }
    const sec = Math.max(0, Math.ceil(localRemaining));
    const quick = localRemaining / st.turnDuration >= 0.5 ? " (クイック+2GP圏内)" : "";
    tEl.textContent = `${sec}s${quick}`;
    tEl.className = "hud-value " + (sec <= 5 ? "timer-warn" : "timer-ok");
  }

  // 表示用タイマー（0になったらサーバーの timeout.php へ通知）
  setInterval(() => {
    if (!payload || payload.state.status !== "playing" || busy) return;
    const now = performance.now();
    const dt = (now - lastTick) / 1000;
    lastTick = now;
    localRemaining = Math.max(0, localRemaining - dt);
    renderTimer();
    if (localRemaining <= 0) {
      apiCall("api/timeout.php", "POST", {});
    }
  }, 250);

  // Event bindings
  document.querySelectorAll("[data-new-match]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.newMatch || "";
      selectedCell = null;
      selectedHand = null;
      apiCall("api/match.php", "POST", { timeMode: mode });
    });
  });

  el("btn-pass").addEventListener("click", () => {
    apiCall("api/move.php", "POST", { board: "othello", pos: null });
  });

  // Initial load
  apiCall("api/state.php", "GET");
})();
