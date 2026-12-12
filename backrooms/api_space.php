<?php
declare(strict_types=1);

require_once __DIR__ . '/api_client.php';
require_once __DIR__ . '/maze.php';

header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-store');

$space = load_liminal_space();
$maze  = generate_backrooms_maze();

echo json_encode([
    'ok'       => true,
    'entry'    => $space['entry'],
    'bg'       => $space['bg'],
    'status'   => $space['status'],
    'maze'     => $maze,
    'mazeHtml' => render_maze_html($maze),
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
