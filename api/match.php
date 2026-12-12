<?php
declare(strict_types=1);

require_once __DIR__ . '/_common.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    json_out(['ok' => false, 'error' => 'method_not_allowed'], 405);
}

$body = read_json_body();
$overrideMode = isset($body['timeMode']) && is_string($body['timeMode']) && $body['timeMode'] !== ''
    ? $body['timeMode']
    : null;

$rules = fetch_world_match_rules($overrideMode);
$state = create_initial_game_state($rules);
$_SESSION['board_shift'] = $state;

json_out(build_client_state($state));
