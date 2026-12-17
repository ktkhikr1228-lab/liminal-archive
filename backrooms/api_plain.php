<?php
declare(strict_types=1);

require_once __DIR__ . '/maze.php';

// plain（明るい独立家屋の通り → 平野）のチャンク（68m 四方）。シード (cx, cz, seed) だけで決まる。
// 複数のチャンクは c=cx,cz;cx,cz;…（最大 9 個）でまとめて返す
header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-store');

$seed = (int)($_GET['seed'] ?? 1);
$list = [];
foreach (array_slice(explode(';', (string)($_GET['c'] ?? '0,0')), 0, 9) as $pair) {
    $p = explode(',', $pair);
    if (count($p) === 2 && is_numeric($p[0]) && is_numeric($p[1])) {
        $cx = max(-100000, min(100000, (int)$p[0]));
        $cz = max(-100000, min(100000, (int)$p[1]));
        $list[] = pl_chunk($seed, $cx, $cz);
    }
}
echo json_encode(['ok' => true, 'chunks' => $list], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
