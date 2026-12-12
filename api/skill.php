<?php
declare(strict_types=1);

require_once __DIR__ . '/_common.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    json_out(['ok' => false, 'error' => 'method_not_allowed'], 405);
}

$state = ensure_session_game();
$body = read_json_body();
$skillId = (string)($body['skillId'] ?? '');

$next = use_gp_skill($state, $skillId);
$_SESSION['board_shift'] = $next;

json_out(build_client_state($next));
