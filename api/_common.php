<?php
declare(strict_types=1);

require_once __DIR__ . '/../config.php';
require_once __DIR__ . '/../lib/engine.php';
require_once __DIR__ . '/../lib/world_rules.php';

session_start();

function json_out(array $payload, int $status = 200): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=UTF-8');
    header('Cache-Control: no-store');
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function read_json_body(): array
{
    $raw = (string)file_get_contents('php://input');
    if ($raw === '') {
        return $_POST;
    }
    $decoded = json_decode($raw, true);
    return is_array($decoded) ? $decoded : [];
}

function ensure_session_game(): array
{
    if (!isset($_SESSION['board_shift']) || !is_array($_SESSION['board_shift'])) {
        $rules = fetch_world_match_rules();
        $_SESSION['board_shift'] = create_initial_game_state($rules);
    }
    return $_SESSION['board_shift'];
}

/**
 * フロントエンド描画用の状態ペイロードを構築する。
 * 合法手一覧もサーバー側で計算して返す（JS にゲームロジックを持たせない）。
 */
function build_client_state(array $state): array
{
    $remaining = get_remaining_seconds($state);
    $validOthello = $state['status'] === 'playing' && $state['activePlayerBoard'] === 'othello'
        ? get_valid_othello_moves($state['othelloBoard'], 'player')
        : [];

    $shogiMovesByFrom = [];
    $shogiDropsByType = [];
    if ($state['status'] === 'playing' && $state['activePlayerBoard'] === 'shogi') {
        for ($r = 0; $r < SHOGI_SIZE; $r++) {
            for ($c = 0; $c < SHOGI_SIZE; $c++) {
                $p = $state['shogi']['board'][$r][$c];
                if ($p !== null && $p['owner'] === 'player') {
                    $shogiMovesByFrom["{$r},{$c}"] = get_piece_moves($state['shogi']['board'], ['row' => $r, 'col' => $c], $p);
                }
            }
        }
        $uniqueHands = array_values(array_unique($state['shogi']['hands']['player']));
        foreach ($uniqueHands as $type) {
            $shogiDropsByType[$type] = get_valid_drop_positions($state['shogi']['board'], $type, 'player');
        }
    }

    return [
        'ok'                 => true,
        'state'              => $state,
        'remainingSeconds'   => round($remaining, 2),
        'othelloCounts'      => count_othello_stones($state['othelloBoard']),
        'validOthelloMoves'  => $validOthello,
        'shogiMovesByFrom'   => $shogiMovesByFrom,
        'shogiDropsByType'   => $shogiDropsByType,
        'skills'             => GP_SKILLS,
        'pieceLabels'        => SHOGI_PIECE_LABELS,
        'timePresets'        => TIME_PRESETS,
    ];
}
