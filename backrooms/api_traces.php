<?php
declare(strict_types=1);

require_once __DIR__ . '/config.php';

header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-store');

/**
 * 前の探索者（クラスメイト等）の痕跡を PHP サーバーに保存・取得する自作 API。
 */
function read_traces(): array
{
    if (!is_file(TRACES_FILE)) {
        return [
            ['name' => '探索者#01', 'depth' => 38, 'gx' => 1, 'gz' => -2, 'note' => '窓の外に何かいた。懐中電灯を消せば巻ける。', 'mode' => 'normal', 'at' => '1999-08-31'],
            ['name' => '探索者#02', 'depth' => 64, 'gx' => -2, 'gz' => 1, 'note' => '規制モードの犬がデカすぎて顔を舐められた', 'mode' => 'dog', 'at' => '2026-12-11'],
        ];
    }
    $data = json_decode((string)file_get_contents(TRACES_FILE), true);
    return is_array($data) ? $data : [];
}

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST') {
    $raw = (string)file_get_contents('php://input');
    $body = json_decode($raw, true);
    if (!is_array($body)) {
        $body = $_POST;
    }

    $name = trim(mb_substr((string)($body['name'] ?? '名無しの探索者'), 0, 20, 'UTF-8'));
    if ($name === '') $name = '名無しの探索者';
    $note = trim(mb_substr((string)($body['note'] ?? 'ここに到達した。'), 0, 80, 'UTF-8'));
    if ($note === '') $note = 'ここに到達した。';

    $entry = [
        'name'  => $name,
        'depth' => max(0, (int)($body['depth'] ?? 0)),
        'gx'    => (int)($body['gx'] ?? 0),
        'gz'    => (int)($body['gz'] ?? 0),
        'note'  => $note,
        'mode'  => ($body['mode'] ?? '') === 'dog' ? 'dog' : 'normal',
        'at'    => date('Y-m-d H:i'),
    ];

    $traces = read_traces();
    array_unshift($traces, $entry);
    $traces = array_slice($traces, 0, 30);

    if (!is_dir(CACHE_DIR)) {
        mkdir(CACHE_DIR, 0777, true);
    }
    file_put_contents(TRACES_FILE, json_encode($traces, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT), LOCK_EX);

    echo json_encode(['ok' => true, 'traces' => $traces], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

echo json_encode(['ok' => true, 'traces' => read_traces()], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
