<?php
declare(strict_types=1);

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/lib/engine.php';
require_once __DIR__ . '/lib/world_rules.php';

session_start();

function h(string $s): string
{
    return htmlspecialchars($s, ENT_QUOTES, 'UTF-8');
}

if (!isset($_SESSION['board_shift']) || !is_array($_SESSION['board_shift'])) {
    $rules = fetch_world_match_rules();
    $_SESSION['board_shift'] = create_initial_game_state($rules);
}
$g = $_SESSION['board_shift'];
$worldMeta = $g['worldMeta'] ?? ['theme' => 'normal', 'anyFallback' => false, 'sources' => []];
$theme = (string)($worldMeta['theme'] ?? 'normal');
?>
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>BOARD SHIFT × WORLD API</title>
<link rel="stylesheet" href="css/style.css">
</head>
<body data-theme="<?= h($theme) ?>">
<div class="app">
  <header class="header">
    <div class="brand">
      <h1>BOARD SHIFT <span class="sub">Othello × Mini Shogi × World API</span></h1>
      <p class="tagline">毎ターン盤面が入れ替わる2盤同時対戦。現実世界のWeb APIデータが毎試合のルールを決める。</p>
    </div>
    <div class="header-actions">
      <button type="button" class="btn btn-primary" data-new-match="">🌐 現実データで新規対局</button>
      <div class="mode-group" aria-label="時間モード指定">
        <button type="button" class="btn btn-mode" data-new-match="blitz">Blitz 10s</button>
        <button type="button" class="btn btn-mode" data-new-match="standard">Standard 25s</button>
        <button type="button" class="btn btn-mode" data-new-match="tactical">Tactical 60s</button>
      </div>
    </div>
  </header>

  <!-- 外部 Web API ルール決定バナー -->
  <section class="world-panel" id="world-panel" aria-label="現実データによる試合ルール">
    <div class="world-panel-head">
      <span class="world-badge">LIVE WORLD RULES</span>
      <span class="world-note" id="world-note">
        <?php if (!empty($worldMeta['anyFallback'])): ?>
          一部API取得失敗のため既定ルールで補完しています
        <?php else: ?>
          3つの外部Web APIから、この試合のルールを自動生成しました
        <?php endif; ?>
      </span>
    </div>
    <div class="world-cards" id="world-cards">
      <?php foreach (($worldMeta['sources'] ?? []) as $src): ?>
        <div class="world-card <?= !empty($src['ok']) ? 'ok' : 'fallback' ?>">
          <div class="world-card-top">
            <strong><?= h((string)($src['api'] ?? '')) ?></strong>
            <span class="pill"><?= !empty($src['ok']) ? (!empty($src['cached']) ? 'CACHE' : 'LIVE ' . (int)($src['ms'] ?? 0) . 'ms') : 'FALLBACK' ?></span>
          </div>
          <div class="world-summary"><?= h((string)($src['summary'] ?? '')) ?></div>
          <div class="world-effect">▶ <?= h((string)($src['effect'] ?? '')) ?></div>
        </div>
      <?php endforeach; ?>
    </div>
  </section>

  <!-- 上部 HUD -->
  <section class="hud" aria-label="試合ステータス">
    <div class="hud-card">
      <div class="hud-label">TURN / BOARD</div>
      <div class="hud-value" id="hud-turn">1 / 16</div>
    </div>
    <div class="hud-card">
      <div class="hud-label">残り時間（サーバー判定）</div>
      <div class="hud-value" id="hud-timer">--s</div>
    </div>
    <div class="hud-card">
      <div class="hud-label">所持 GP（あなた / CPU）</div>
      <div class="hud-value" id="hud-gp">3 GP / 3 GP</div>
    </div>
    <div class="hud-card">
      <div class="hud-label">オセロ石数 / 将棋捕獲</div>
      <div class="hud-value hud-small" id="hud-counts">黒 2 - 白 2 | 捕獲 0 - 0</div>
    </div>
  </section>

  <!-- 勝敗バナー -->
  <div id="winner-banner" class="winner-banner hidden" role="status"></div>

  <!-- メインエリア -->
  <main class="main-grid">
    <!-- 左：アクティブ盤面 -->
    <section class="board-stage">
      <div class="stage-bar">
        <span class="stage-title" id="stage-title">現在の操作盤面：オセロ（黒）</span>
        <button type="button" id="btn-pass" class="btn btn-danger hidden">置ける場所なし（パスで +4 GP）</button>
      </div>

      <div class="board-frame" id="board-frame">
        <div id="active-board"></div>
      </div>

      <!-- 将棋の持ち駒 -->
      <div id="shogi-hand-box" class="hand-box hidden">
        <div class="hand-label">持ち駒（クリックして空マスへ打つ / 二歩禁止）</div>
        <div id="shogi-hand-list" class="hand-list"></div>
      </div>
    </section>

    <!-- 右：勝利条件・GPスキル・裏盤面・ログ -->
    <aside class="sidebar">
      <section class="panel">
        <h2>今回の勝利条件（3つ中 過半数で勝利）</h2>
        <div id="conditions-list" class="conditions-list"></div>
      </section>

      <section class="panel">
        <h2>GP スキル</h2>
        <div id="skills-grid" class="skills-grid"></div>
      </section>

      <div class="sub-grid">
        <section class="panel mini-panel">
          <h2 id="back-board-title">裏盤面（CPU操作中）</h2>
          <div id="back-board" class="back-board"></div>
        </section>

        <section class="panel log-panel">
          <h2>アクションログ</h2>
          <ul id="log-list" class="log-list"></ul>
        </section>
      </div>
    </aside>
  </main>
</div>

<script src="js/app.js"></script>
</body>
</html>
