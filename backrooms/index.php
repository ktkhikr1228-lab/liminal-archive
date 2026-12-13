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
    // assets/models/ にある GLB の一覧（three_world.js は一覧にあるものだけ読み、無ければ手続き家具に切り替える）
    'models'    => array_values(array_map('basename', glob(__DIR__ . '/assets/models/*.glb') ?: [])),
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

  <!-- 0. オープニング：背後は Three.js の地下倉庫（閉店後のスーパー）をそのまま描画。
       ボタンを押すとカメラがプレイヤーの視点へ滑らかに移り、暗転なしでそのまま操作開始 -->
  <section class="opening-stage" id="opening-stage" aria-label="オープニング：閉店後のスーパー地下倉庫">
    <div class="opening-ui" id="opening-ui">
      <h2 class="op-title">LIMINAL ARCHIVE</h2>
      <div class="op-loc">閉店後のスーパー / 地下倉庫 — 23:41</div>
      <p class="op-caption" id="op-caption">閉店作業の途中、店長に「地下倉庫から変な音がするから、ちょっと見てきてくれ」と頼まれた。<br>
        懐中電灯を手に階段を降りると、奥の重い鉄扉の向こうから、蛍光灯のような低い唸りが聞こえる……。</p>
      <div class="op-btns">
        <button type="button" class="btn-main" id="btn-open-door">倉庫の奥を見に行く</button>
      </div>
      <p class="op-hint">WASD 移動 / Shift 走る / E 調べる / F 懐中電灯 / ESC 一時停止</p>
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
  <!-- 疲れたときだけ、画面の隅がごくわずかに暗く脈打つ（スタミナの代わり） -->
  <div class="fatigue" id="fatigue" aria-hidden="true"></div>
  <!-- プレイ中に出す UI は中央の小さな点と [E] の案内だけ -->
  <div class="crosshair" aria-hidden="true"></div>
  <div class="interact-prompt hidden" id="interact-prompt"></div>

  <!-- 一時停止メニュー（ESC / マウスのロック解除で開く） -->
  <div class="pause-menu hidden" id="pause-menu" role="dialog" aria-modal="true" aria-label="一時停止">
    <div class="pause-card">
      <div class="pause-title">一時停止</div>
      <div class="pause-main" id="pause-main">
        <button type="button" class="pause-btn" id="btn-resume">探索に戻る</button>
        <button type="button" class="pause-btn" id="btn-settings">設定</button>
        <button type="button" class="pause-btn" id="btn-quit">探索を終える</button>
      </div>
      <div class="pause-settings hidden" id="pause-settings">
        <label class="set-row">マウス感度 <input type="range" id="set-sens" min="0.05" max="0.6" step="0.01"> <span id="set-sens-v"></span></label>
        <label class="set-row">歩行の揺れ <input type="checkbox" id="set-bob"></label>
        <label class="set-row">画質
          <select id="set-quality">
            <option value="auto">自動</option><option value="high">高</option><option value="light">軽量</option>
          </select>
        </label>
        <label class="set-row">音量 <input type="range" id="set-volume" min="0" max="1" step="0.05"> <span id="set-volume-v"></span></label>
        <label class="set-row">規制モード（敵を犬にする） <input type="checkbox" id="set-dog"></label>
        <button type="button" class="pause-btn pause-back" id="btn-settings-back">戻る</button>
      </div>
      <div class="pause-credits">
        <?= h((string)$ctx['entry']['source']) ?> · <?= h((string)$ctx['weather']['source']) ?> · <?= h((string)$ctx['moon']['source']) ?> ·
        <?= h((string)$ctx['geo']['source']) ?> · <?= h((string)$ctx['water']['source']) ?> · <?= h((string)$ctx['art']['source']) ?> ·
        <?= h((string)$ctx['dog']['source']) ?> · <?= h((string)$ctx['elevation']['source']) ?>
      </div>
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
      </div>
      <div class="can-info">
        <h3>冷たい白い缶</h3>
        <p class="can-meta">全部「売切」のランプが点いているのに、なぜか取り出し口に落ちてきた。ラベルも文字も何もない。</p>
        <p id="can-effect">よく冷えている。飲むと息切れが治まる。</p>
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
