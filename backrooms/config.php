<?php
declare(strict_types=1);

date_default_timezone_set('Asia/Tokyo');

// Pexels APIキー（任意。未設定でも Poly Haven / CSS フォールバックで動作）
define('PEXELS_API_KEY', getenv('PEXELS_API_KEY') ?: '');

// 通信設定
define('API_TIMEOUT', 4);
define('API_USER_AGENT', 'LiminalArchive/2.0 (https://github.com/ktkhikr1228-lab/liminal-archive)');

// キャッシュ・共有データ保存先
define('CACHE_DIR', __DIR__ . '/cache');
define('TRACES_FILE', CACHE_DIR . '/explorer_traces.json');
// テスターの自動観測記録（api_log.php）。Cloud Run のコンテナ内ファイルなので、インスタンスが入れ替わると消える
define('OBS_FILE', CACHE_DIR . '/observations.json');

// Backrooms Wiki (MediaWiki API)
define('BACKROOMS_API_URL', 'https://backrooms.fandom.com/api.php');

// 迷宮内に配置するアーケード筐体（ゲームの台）一覧
// Cloud Run 同梱時は board-shift/index.php、ローカル XAMPP 時は ../muscle_sushi/index.php を自動選択
define('BOARD_SHIFT_URL', is_dir(__DIR__ . '/board-shift') ? 'board-shift/index.php' : '../muscle_sushi/index.php');

const GAME_TERMINALS = [
    [
        'id'   => 'board-shift',
        'name' => 'ARCADE-01 // BOARD SHIFT',
        'desc' => 'オセロ × ミニ将棋 × World API',
        'url'  => BOARD_SHIFT_URL,
    ],
    [
        'id'   => 'azure-game',
        'name' => 'ARCADE-02 // EXTERNAL NODE',
        'desc' => '外部サーバー接続ゲーム',
        'url'  => 'https://green-grass-074a8ec00.8.azurestaticapps.net/',
    ],
    [
        // 同梱のオリジナルミニゲーム（単一 HTML・外部通信なし）。ローカル・Cloud Run とも同じ相対パス
        'id'   => 'sublevel-dodge',
        'name' => 'ARCADE-03 // SUB-LEVEL // DODGE',
        'desc' => '融合体から逃げ続ける Level 0 の一室',
        'url'  => 'arcade/sublevel-dodge/index.html',
    ],
];
