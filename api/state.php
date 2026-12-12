<?php
declare(strict_types=1);

require_once __DIR__ . '/_common.php';

$state = ensure_session_game();
json_out(build_client_state($state));
