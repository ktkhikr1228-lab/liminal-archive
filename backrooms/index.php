<?php
declare(strict_types=1);

require_once __DIR__ . '/api_client.php';
require_once __DIR__ . '/maze.php';

function h(string $s): string
{
    return htmlspecialchars($s, ENT_QUOTES, 'UTF-8');
}

// キャッシュ対策：自前の JS / CSS に更新時刻を付け、デプロイ後に古いファイルが使われないようにする
function asset_v(string $file): string
{
    $t = @filemtime(__DIR__ . '/' . $file);
    return $file . '?v=' . ($t === false ? '0' : (string)$t);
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
    // ゲーム台の CRT セレクターに並べる 3 本
    'games'     => GAME_TERMINALS,
    'models'    => array_values(array_map('basename', glob(__DIR__ . '/assets/models/*.glb') ?: [])),
];
$bootJson = json_encode($bootData, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) ?: '{}';

?>
<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>LIMINAL ARCHIVE // 3D Backrooms × Web API</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="<?= h(asset_v('style.css')) ?>">
<!-- app.js の import "./three_world.js" もここでバージョン付きの URL に置き換える -->
<script type="importmap">
{
  "imports": {
    "./three_world.js": "./<?= h(asset_v('three_world.js')) ?>",
    "three": "./vendor/three/build/three.module.js",
    "three/addons/": "./vendor/three/addons/"
  }
}
</script>
</head>
<body data-biome="warehouse" data-mode="normal" class="in-opening">

  <!-- 0. タイトル・メニュー → 導入ムービー：背後は Three.js の薄暗いスーパー 1F のバックヤード（地下へ下りる階段の上、カメラはゆっくり揺れる）。
       タイトル画面の「探索を始める」を押したときだけ自動のムービーが始まり（画面のほかの場所のクリック・キーでは始まらない）、
       暗転カットなしで階段を下りて地下倉庫へ → 鉄扉をくぐる（蛍光灯の消えた薄暗い Level 0。奥の出入口から融合体が一瞬覗く）→ 扉が閉まる → スイッチが自動で押されて蛍光灯が点き、操作が渡る。
       開始時の場所・階の表示（旧 .op-time「閉店後のスーパー 1F バックヤード」）は出さない -->
  <section class="opening-stage" id="opening-stage" aria-label="タイトル">
    <div class="title-menu" id="title-menu">
      <header class="tm-head">
        <p class="tm-kicker">観測記録 ／ OBSERVATION LOG</p>
        <h1 class="tm-title">LIMINAL ARCHIVE</h1>
        <p class="tm-sub">閉店後のバックヤード。階段の下で、蛍光灯が低く唸っている。</p>
      </header>
      <div class="tm-panel" id="tm-main">
        <button type="button" class="tm-btn tm-primary" id="btn-start">探索を始める</button>
        <button type="button" class="tm-btn" id="btn-howto">操作方法</button>
        <button type="button" class="tm-btn" id="btn-title-settings">設定</button>
      </div>
      <div class="tm-panel hidden" id="tm-howto">
        <div class="tm-pane-title">操作方法</div>
        <dl class="tm-keys">
          <dt><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd></dt><dd>移動</dd>
          <dt><kbd>Shift</kbd></dt><dd>走る</dd>
          <dt><kbd>Space</kbd></dt><dd>ジャンプ</dd>
          <dt><kbd>Ctrl</kbd><kbd>C</kbd></dt><dd>しゃがむ</dd>
          <dt><kbd>マウス</kbd></dt><dd>視点</dd>
          <dt><kbd>右クリック</kbd></dt><dd>ズーム</dd>
          <dt><kbd>E</kbd></dt><dd>調べる・扉・ボタン</dd>
          <dt><kbd>ESC</kbd></dt><dd>一時停止</dd>
        </dl>
        <p class="tm-note">探索が始まると視点がマウスに固定されます。ESC で一時停止メニューへ。</p>
        <button type="button" class="tm-btn tm-back" id="btn-howto-back">戻る</button>
      </div>
      <!-- 設定：一時停止メニューの設定（#pause-settings）をここへ移して使う（同じ項目・同じ localStorage） -->
      <div class="tm-panel hidden" id="tm-settings">
        <div class="tm-pane-title">設定</div>
      </div>
    </div>
    <p class="op-caption" id="op-caption">階段の下、地下倉庫の奥の鉄扉の向こうから、蛍光灯のような低い唸りが聞こえる。</p>
  </section>

  <!-- Three.js ビューポート -->
  <div class="viewport" id="viewport"></div>

  <!-- 画面効果（HUD ではない）：接近の脈動・周辺減光・疲労・まぶた・暗転 -->
  <div class="danger-pulse" id="danger-pulse" aria-hidden="true"></div>
  <div class="vignette" aria-hidden="true"></div>
  <div class="fatigue" id="fatigue" aria-hidden="true"></div>
  <div class="eyelids" id="eyelids" aria-hidden="true"></div>
  <div class="blackout" id="blackout" aria-hidden="true"></div>
  <!-- プレイ中に出す UI は中央の小さな点と [E] の案内、左下の控えめな操作ガイド（試遊で初めての人にも分かるように常時表示）だけ -->
  <div class="crosshair" aria-hidden="true"></div>
  <div class="interact-prompt hidden" id="interact-prompt"></div>
  <div class="key-guide hidden" id="key-guide" aria-hidden="true">
    <span><kbd>WASD</kbd>移動</span><span><kbd>E</kbd>調べる</span><span><kbd>ESC</kbd>ポーズ</span>
  </div>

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
        <label class="set-row">カメラの揺れ <input type="checkbox" id="set-bob"></label>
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
        WASD 移動 / Shift 走る / E 調べる / ESC 一時停止<br>
        本文：青空文庫（aozorahack/aozorabunko_text） · 額縁と掲示：The Metropolitan Museum of Art Collection API ·
        国土地理院 空中写真（1974〜1978） · Open Library Covers · NASA Image and Video Library · Wikimedia Commons ·
        <?= h((string)$ctx['weather']['source']) ?> · <?= h((string)$ctx['dog']['source']) ?>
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
      <div class="arcade-tabs" id="arcade-tabs" role="tablist" aria-label="ゲームを選ぶ"></div>
      <iframe id="arcade-iframe" class="arcade-iframe" src="about:blank" title="Arcade Game" sandbox="allow-scripts allow-same-origin allow-forms allow-popups"></iframe>
    </div>
  </div>

  <!-- 無限図書館の本：生成り紙の見開き（縦書き・明朝体）。右下にステータスの印。[E] / ESC ですぐ閉じる -->
  <div class="book-modal hidden" id="book-modal" role="dialog" aria-modal="true" aria-label="本">
    <div class="book-spread">
      <button type="button" class="book-close" id="book-close">[E] 閉じる</button>
      <div class="book-text">
        <h2 class="book-title" id="book-title"></h2>
        <p class="book-author" id="book-author"></p>
        <p class="book-body" id="book-body"></p>
      </div>
      <div class="book-source" id="book-source"></div>
      <div class="book-stamp" id="book-stamp"></div>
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

  <!-- 終わり：本にされて無限図書館の書架へ収められた。観測記録を 1 枚だけ見せる -->
  <div class="ending hidden" id="ending" role="dialog" aria-modal="true" aria-label="収蔵">
    <div class="ending-card">
      <h2 id="ending-title"></h2>
      <p id="ending-lead"></p>
      <pre id="ending-log"></pre>
      <button type="button" id="btn-again" class="btn-again">もう一度、地下倉庫へ<small>Enter / Space</small></button>
      <p class="ending-auto" id="ending-auto" aria-live="off"></p>
      <div class="book-stamp" id="ending-stamp"></div>
    </div>
  </div>

  <script id="boot-data" type="application/json"><?= $bootJson ?></script>
  <script type="module" src="<?= h(asset_v('app.js')) ?>"></script>
</body>
</html>
