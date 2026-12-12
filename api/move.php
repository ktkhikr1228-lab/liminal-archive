<?php
declare(strict_types=1);

require_once __DIR__ . '/_common.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    json_out(['ok' => false, 'error' => 'method_not_allowed'], 405);
}

$state = ensure_session_game();
if ($state['status'] !== 'playing') {
    json_out(build_client_state($state));
}

// サーバー時刻で時間切れを判定
$remaining = get_remaining_seconds($state);
if ($remaining <= 0.0) {
    $next = perform_timeout_auto_move($state);
    $_SESSION['board_shift'] = $next;
    $out = build_client_state($next);
    $out['timedOut'] = true;
    json_out($out);
}

$body = read_json_body();
$board = (string)($body['board'] ?? '');
$ratio = $state['turnDuration'] > 0 ? ($remaining / (float)$state['turnDuration']) : 0.0;

if ($board === 'othello') {
    $pos = isset($body['pos']) && is_array($body['pos'])
        ? ['row' => (int)($body['pos']['row'] ?? -1), 'col' => (int)($body['pos']['col'] ?? -1)]
        : null;
    $next = resolve_turn($state, ['board' => 'othello', 'pos' => $pos], $ratio, false);
} elseif ($board === 'shogi') {
    $action = isset($body['action']) && is_array($body['action']) ? $body['action'] : null;
    $next = resolve_turn($state, ['board' => 'shogi', 'action' => $action], $ratio, false);
} else {
    json_out(['ok' => false, 'error' => 'invalid_board'], 400);
}

$_SESSION['board_shift'] = $next;
json_out(build_client_state($next));
