<?php
declare(strict_types=1);

require_once __DIR__ . '/_common.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    json_out(['ok' => false, 'error' => 'method_not_allowed'], 405);
}

$state = ensure_session_game();
if ($state['status'] === 'playing' && get_remaining_seconds($state) <= 0.25) {
    $state = perform_timeout_auto_move($state);
    $_SESSION['board_shift'] = $state;
}

json_out(build_client_state($state));
