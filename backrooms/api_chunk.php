<?php
declare(strict_types=1);

require_once __DIR__ . '/maze.php';

header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-store');

$seed      = (int)($_GET['seed'] ?? 20261211);
$cx        = (int)($_GET['cx'] ?? 0);
$cz        = (int)($_GET['cz'] ?? 0);
$radius    = max(2, min(VIEW_RADIUS_CELLS, (int)($_GET['radius'] ?? VIEW_RADIUS_CELLS)));
$isRealDay = ((int)($_GET['day'] ?? 1)) === 1;

$cells = generate_world_window($seed, $cx, $cz, $radius, $isRealDay);

echo json_encode([
    'ok'       => true,
    'cx'       => $cx,
    'cz'       => $cz,
    'cellSize' => WORLD_CELL_SIZE,
    'cells'    => $cells,
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
