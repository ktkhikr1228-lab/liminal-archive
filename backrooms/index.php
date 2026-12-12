<?php
declare(strict_types=1);

require_once __DIR__ . '/api_client.php';
require_once __DIR__ . '/maze.php';

function h(string $s): string
{
    return htmlspecialchars($s, ENT_QUOTES, 'UTF-8');
}

$ctx  = load_world_context();
$seed = (int)($_GET['seed'] ?? mt_rand(10000, 999999));
$isRealDay = !empty($ctx['weather']['isDay']);
$initialCells = generate_world_window($seed, 0, 0, VIEW_RADIUS_CELLS, $isRealDay);

$bootData = [
    'seed'      => $seed,
    'cellSize'  => WORLD_CELL_SIZE,
    'viewRadius' => VIEW_RADIUS_CELLS,
    'isRealDay' => $isRealDay,
    'cells'     => $initialCells,
    'ctx'       => $ctx,
];
$bootJson = json_encode($bootData, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) ?: '{}';

$waterTex = (string)($ctx['water']['url'] ?? '');
$artUrl   = (string)($ctx['art']['url'] ?? '');
$dogUrl   = (string)($ctx['dog']['url'] ?? '');
$inlineVars = '';
if ($waterTex !== '') $inlineVars .= "--water-tex: url('" . h($waterTex) . "');";
if ($artUrl !== '')   $inlineVars .= "--art-tex: url('" . h($artUrl) . "');";
if ($dogUrl !== '')   $inlineVars .= "--dog-tex: url('" . h($dogUrl) . "');";
?>
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>LIMINAL ARCHIVE // 3D Backrooms × Web API</title>
<link rel="stylesheet" href="style.css">
<script type="importmap">
{
  "imports": {
    "three": "./vendor/three/build/three.module.js",
    "three/addons/": "./vendor/three/addons/"
  }
}
</script>
</head>
<body data-biome="lobby" data-sky="<?= h((string)$ctx['weather']['sky']) ?>" data-mode="normal" class="in-opening" style="<?= $inlineVars ?>">

  <!-- 0. スーパーの地下 3D リアルタイム・オープニング -->
  <section class="opening-stage" id="opening-stage" aria-label="オープニング：スーパーの地下">
    <div class="opening-world" id="opening-world">
      <div class="op-plane op-floor"></div>
      <div class="op-plane op-ceiling"><div class="op-tube"></div></div>
      <div class="op-plane op-wall-l"></div>
      <div class="op-plane op-wall-r"></div>
      <div class="op-plane op-box b1"></div>
      <div class="op-plane op-box b2"></div>
      <!-- 重い鉄扉（開くと奥に黄色い空間が見える） -->
      <div class="op-plane op-back-glow"></div>
      <div class="op-plane op-door-frame">
        <div class="op-door" id="op-door">
          <span class="op-sign">関係者以外立入禁止<br><small>STAFF ONLY // B2F</small></span>
          <span class="op-knob"></span>
        </div>
      </div>
    </div>
    <div class="opening-ui" id="opening-ui">
      <div class="op-loc">SUPERMARKET BASEMENT // 標高 <?= h((string)$ctx['elevation']['elevation']) ?>m 地下</div>
      <p class="op-caption" id="op-caption">閉店後のスーパーの地下通路。奥の重い鉄扉から、低い蛍光灯の唸り声が聞こえる……。</p>
      <div class="op-btns">
        <button type="button" class="btn-main" id="btn-open-door">🚪 扉を開けて中へ入る</button>
        <button type="button" class="btn-sub" id="btn-skip-op">スキップ</button>
      </div>
    </div>
  </section>

  <!-- 屋外用の空・月背景レイヤー -->
  <div class="sky-backdrop" id="sky-backdrop" aria-hidden="true">
    <div class="sky-moon" id="sky-moon"><?= h((string)$ctx['moon']['icon']) ?></div>
  </div>

  <!-- Three.js ビューポート（迷路・自販機 GLB・エンティティを WebGL で描画） -->
  <div class="viewport" id="viewport"></div>

  <!-- 懐中電灯・接近パルス・VHS オーバーレイ -->
  <div class="flashlight-overlay" id="flashlight-overlay" aria-hidden="true"></div>
  <div class="danger-pulse" id="danger-pulse" aria-hidden="true"></div>
  <div class="scanlines" aria-hidden="true"></div>
  <div class="vignette" aria-hidden="true"></div>
  <div class="crosshair" aria-hidden="true">+</div>

  <!-- 文字化けテキスト用レイヤー（右下の隅。クリック・Pointer Lock を妨げない） -->
  <div class="glitch-toast" id="glitch-toast" aria-live="polite"></div>
  <!-- 開始直後に数秒だけ出す目標 -->
  <div class="objective-toast" id="objective-toast" aria-live="polite">目標：出口を探し、空間の記録を集める</div>
  <!-- インタラクト案内 -->
  <div class="interact-prompt hidden" id="interact-prompt"></div>

  <!-- 上部 VHS HUD -->
  <header class="vhs-hud">
    <span class="rec">● REC</span>
    <span class="cam" id="biome-hud">黄ばんだ廊下 / ロビー</span>
    <span class="clock" id="vhs-clock"><?= h((string)$ctx['loadedAt']) ?></span>
    <span class="depth-hud" id="depth-hud">DEPTH: 0m (標高 <?= h((string)$ctx['elevation']['elevation']) ?>m)</span>
  </header>

  <!-- 左上：観測レポート＆API ステータス（折りたたみ可） -->
  <aside class="hud-panel" id="hud-panel">
    <div class="terminal-top">
      <span class="badge" id="hud-stability">STABILITY <?= h((string)$ctx['geo']['stability']) ?>% (Kp <?= h((string)$ctx['geo']['kp']) ?>)</span>
      <span class="meta-inline">天気: <?= h((string)$ctx['weather']['label']) ?> / 月: <?= h((string)$ctx['moon']['phase']) ?></span>
      <button type="button" class="btn-mini" id="btn-toggle-hud">隠す</button>
    </div>
    <div class="hud-body">
      <h1 class="level-title"><?= h((string)$ctx['entry']['title']) ?></h1>
      <p class="report-text"><?= nl2br(h((string)$ctx['entry']['extract'])) ?></p>
      <div class="api-pills">
        <span><?= h((string)$ctx['entry']['source']) ?></span>
        <span><?= h((string)$ctx['weather']['source']) ?></span>
        <span><?= h((string)$ctx['moon']['source']) ?></span>
        <span><?= h((string)$ctx['geo']['source']) ?></span>
        <span><?= h((string)$ctx['water']['source']) ?></span>
        <span><?= h((string)$ctx['art']['source']) ?></span>
        <span><?= h((string)$ctx['dog']['source']) ?></span>
        <span><?= h((string)$ctx['elevation']['source']) ?></span>
      </div>
    </div>
  </aside>

  <!-- 右上：モード切替・装備・報告書ボタン（既定は「⚙ メニュー」1 つに折りたたむ） -->
  <div class="quick-bar collapsed" id="quick-bar">
    <button type="button" class="btn-chip btn-menu" id="btn-menu" aria-expanded="false" aria-controls="quick-items" title="メニュー（M）">⚙ メニュー</button>
    <div class="quick-items" id="quick-items">
    <button type="button" class="btn-chip" id="btn-mode">👁 通常モード</button>
    <button type="button" class="btn-chip" id="btn-light">🔦 懐中電灯: ON (F)</button>
    <button type="button" class="btn-chip" id="btn-audio">🔇 音: OFF</button>
    <button type="button" class="btn-chip btn-report" id="btn-open-report">📋 調査報告書</button>
    <label class="btn-chip sens-chip" title="マウス感度（ブラウザに保存）">
      🖱 感度 <input type="range" id="sens-range" min="0.05" max="0.6" step="0.01" value="0.22"> <span id="sens-value">1.0x</span>
    </label>
    </div>
  </div>

  <!-- 左下：スタミナバー＆操作ガイド -->
  <div class="bottom-bar">
    <div class="stamina-wrap">
      <span class="stamina-label">STAMINA (Shiftで走る)</span>
      <div class="stamina-track"><div class="stamina-fill" id="stamina-fill"></div></div>
    </div>
    <div class="ctrl-hint">
      クリック: マウス視点(ESC解除) / WASD: 移動 / Shift: 走る / F: 懐中電灯 / 右クリック: VHSズーム / E: 調べる / M: メニュー
    </div>
  </div>

  <!-- アーケード筐体（CRT画面レイヤー：背後に3D空間がうっすら見える） -->
  <div class="overlay-modal hidden" id="arcade-modal" role="dialog" aria-modal="true">
    <div class="crt-cabinet">
      <div class="modal-bar">
        <span class="modal-title" id="arcade-title">ARCADE CABINET</span>
        <div class="modal-actions">
          <a href="#" target="_blank" rel="noopener noreferrer" class="btn-chip" id="arcade-ext">別タブで開く ↗</a>
          <button type="button" class="btn-chip btn-danger" id="arcade-close">台から離れる (ESC)</button>
        </div>
      </div>
      <iframe id="arcade-iframe" class="arcade-iframe" src="about:blank" title="Arcade Game" sandbox="allow-scripts allow-same-origin allow-forms allow-popups"></iframe>
    </div>
  </div>

  <!-- 無限図書館：古い本オーバーレイ -->
  <div class="overlay-modal hidden" id="book-modal" role="dialog" aria-modal="true">
    <div class="book-sheet">
      <div class="modal-bar">
        <span class="modal-title" id="book-title">古い書物</span>
        <button type="button" class="btn-chip btn-danger" id="book-close">本を閉じる (ESC)</button>
      </div>
      <div class="book-meta" id="book-meta"></div>
      <div class="book-body" id="book-body">読み込み中...</div>
    </div>
  </div>

  <!-- 自販機：謎の白い缶オーバーレイ -->
  <div class="overlay-modal hidden" id="can-modal" role="dialog" aria-modal="true">
    <div class="can-card">
      <div class="can-visual">
        <div class="can-label" id="can-label">LOADING...</div>
      </div>
      <div class="can-info">
        <h3>謎の白い缶（取り出し口から落下）</h3>
        <p class="can-meta">賞味期限: 1998.08.31 / 成分: 蛍光灯 60%・湿気 40%</p>
        <p id="can-effect">飲むとスタミナが全回復するが、時計が 5 秒逆行する。</p>
        <div class="modal-actions">
          <button type="button" class="btn-main" id="btn-drink-can">飲む</button>
          <button type="button" class="btn-sub" id="btn-close-can">置いていく</button>
        </div>
      </div>
    </div>
  </div>

  <!-- 捕獲オーバーレイ（通常：融合体 / 規制モード：巨大犬に顔を舐められる！） -->
  <div class="overlay-modal hidden" id="caught-modal" role="dialog" aria-modal="true">
    <div class="caught-box" id="caught-box">
      <div class="caught-img" id="caught-img"></div>
      <h2 id="caught-title">捕まった！</h2>
      <p id="caught-desc"></p>
      <button type="button" class="btn-main" id="btn-respawn">距離を取って探索を続ける</button>
    </div>
  </div>

  <!-- 調査報告書＆前の探索者の痕跡モーダル -->
  <div class="overlay-modal hidden" id="report-modal" role="dialog" aria-modal="true">
    <div class="report-sheet">
      <div class="modal-bar">
        <span class="modal-title">📋 LIMINAL ARCHIVE // 調査報告書</span>
        <button type="button" class="btn-chip btn-danger" id="report-close">探索へ戻る (ESC)</button>
      </div>
      <div class="report-stats" id="report-stats"></div>
      <form id="trace-form" class="trace-form">
        <label>あなたの痕跡を壁に残す（次の探索者に見えます）：</label>
        <div class="trace-inputs">
          <input type="text" id="trace-name" maxlength="20" placeholder="名前（例: 探索者A）">
          <input type="text" id="trace-note" maxlength="80" placeholder="一言メモ（例: プール奥に何かいた）">
          <button type="submit" class="btn-main">痕跡を記録</button>
        </div>
      </form>
      <div class="traces-list-wrap">
        <h4>過去の探索者の痕跡（PHP サーバー共有ログ）</h4>
        <ul id="traces-list" class="traces-list"></ul>
      </div>
    </div>
  </div>

  <script id="boot-data" type="application/json"><?= $bootJson ?></script>
  <script type="module" src="app.js"></script>
</body>
</html>
