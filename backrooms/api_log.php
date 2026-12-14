<?php
declare(strict_types=1);

require_once __DIR__ . '/config.php';

header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-store');

/**
 * テスターの自動観測記録（プレイ中の行動ログ）を保存・取得する自作 API。フリーテキストは受け付けない。
 *
 * POST（JSON。navigator.sendBeacon の text/plain でも可）：
 *   { id, t: 滞在秒, dist: 移動距離 m, sprints: 疾走回数, stops: 異常区画での立ち止まり回数, contacts: 融合体接触回数,
 *     falls: 落下回数, rides: エレベーター回数, area: 現在のエリア, areas: [訪れたエリア], status: observing | lost }
 *   数値は範囲に丸め、エリア・状態は決まった値だけ通す。同じ id は上書き（最新の状態）。最大 200 件。
 * GET ?list=1&self=ID … 他のテスターの記録（新しい順・最大 12 件）。観測中のまま 10 分以上更新の無いものは「通信途絶」として返す。
 * GET ?id=ID … その記録 1 件。
 *
 * 保存先は cache/observations.json（Cloud Run ではインスタンスごとの一時領域。入れ替わると消える）。
 */
const OBS_AREAS = ['lobby', 'library', 'pool', 'hospital', 'parking', 'dreamcore', 'culdesac'];
const OBS_STATUS = ['observing', 'lost'];
const OBS_MAX = 200;
const OBS_STALE = 600;

function obs_read(): array
{
    if (!is_file(OBS_FILE)) {
        return [];
    }
    $d = json_decode((string)file_get_contents(OBS_FILE), true);
    return is_array($d) ? $d : [];
}

function obs_public(array $e): array
{
    $status = (string)($e['status'] ?? 'lost');
    if ($status === 'observing' && (int)($e['updated'] ?? 0) < time() - OBS_STALE) {
        $status = 'lost';
    }
    return [
        'no'       => (int)($e['no'] ?? 0),
        'tag'      => substr((string)($e['id'] ?? ''), 0, 4),
        't'        => (int)($e['t'] ?? 0),
        'dist'     => (int)($e['dist'] ?? 0),
        'sprints'  => (int)($e['sprints'] ?? 0),
        'stops'    => (int)($e['stops'] ?? 0),
        'contacts' => (int)($e['contacts'] ?? 0),
        'falls'    => (int)($e['falls'] ?? 0),
        'rides'    => (int)($e['rides'] ?? 0),
        'area'     => (string)($e['area'] ?? 'lobby'),
        'areas'    => array_values((array)($e['areas'] ?? [])),
        'status'   => $status,
        'started'  => date('Y-m-d H:i', (int)($e['started'] ?? time())),
        'updated'  => date('Y-m-d H:i', (int)($e['updated'] ?? time())),
    ];
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'POST') {
    $raw = (string)file_get_contents('php://input', false, null, 0, 4096);
    $b = json_decode($raw, true);
    $id = is_array($b) ? (string)($b['id'] ?? '') : '';
    if (!preg_match('/^[0-9a-f]{16,32}$/', $id)) {
        echo '{"ok":false}';   // エラーでも 200（ブラウザのコンソールを汚さない）
        exit;
    }
    $int = fn(string $k, int $max) => max(0, min($max, (int)round((float)($b[$k] ?? 0))));
    $area = in_array($b['area'] ?? '', OBS_AREAS, true) ? (string)$b['area'] : 'lobby';
    $areas = array_values(array_unique(array_filter((array)($b['areas'] ?? []), fn($a) => in_array($a, OBS_AREAS, true))));
    $status = in_array($b['status'] ?? '', OBS_STATUS, true) ? (string)$b['status'] : 'observing';

    if (!is_dir(CACHE_DIR)) {
        @mkdir(CACHE_DIR, 0775, true);
    }
    // 読み書きの間は排他ロック（同時に送られても記録が消えない）
    $fp = @fopen(OBS_FILE, 'c+');
    if (!$fp || !flock($fp, LOCK_EX)) {
        echo '{"ok":false}';
        exit;
    }
    $data = json_decode((string)stream_get_contents($fp), true);
    $data = is_array($data) ? $data : [];
    $prev = $data[$id] ?? null;
    $maxNo = 0;
    foreach ($data as $e) {
        $maxNo = max($maxNo, (int)($e['no'] ?? 0));
    }
    $data[$id] = [
        'id'       => $id,
        'no'       => is_array($prev) ? (int)$prev['no'] : $maxNo + 1,
        't'        => $int('t', 86400),
        'dist'     => $int('dist', 1000000),
        'sprints'  => $int('sprints', 100000),
        'stops'    => $int('stops', 100000),
        'contacts' => $int('contacts', 10000),
        'falls'    => $int('falls', 10000),
        'rides'    => $int('rides', 10000),
        'area'     => $area,
        'areas'    => array_slice($areas, 0, count(OBS_AREAS)),
        'status'   => $status,
        'started'  => is_array($prev) ? (int)$prev['started'] : time(),
        'updated'  => time(),
    ];
    if (count($data) > OBS_MAX) {
        uasort($data, fn($a, $b) => ($b['updated'] ?? 0) <=> ($a['updated'] ?? 0));
        $data = array_slice($data, 0, OBS_MAX, true);
    }
    ftruncate($fp, 0);
    rewind($fp);
    fwrite($fp, json_encode($data, JSON_UNESCAPED_UNICODE));
    fflush($fp);
    flock($fp, LOCK_UN);
    fclose($fp);
    echo json_encode(['ok' => true, 'entry' => obs_public($data[$id])], JSON_UNESCAPED_UNICODE);
    exit;
}

$data = obs_read();
if (isset($_GET['id'])) {
    $id = (string)$_GET['id'];
    echo json_encode(['ok' => isset($data[$id]), 'entry' => isset($data[$id]) ? obs_public($data[$id]) : null], JSON_UNESCAPED_UNICODE);
    exit;
}
$self = (string)($_GET['self'] ?? '');
$list = array_filter($data, fn($e) => ($e['id'] ?? '') !== $self && (int)($e['t'] ?? 0) >= 20);
uasort($list, fn($a, $b) => ($b['updated'] ?? 0) <=> ($a['updated'] ?? 0));
$out = array_map('obs_public', array_slice(array_values($list), 0, 12));
if (!$out) {
    // まだ誰の記録も無いときの見本（機関の過去の記録という体裁）
    $out = [
        ['no' => 3, 'tag' => '0e1a', 't' => 1260, 'dist' => 2140, 'sprints' => 31, 'stops' => 9, 'contacts' => 2, 'falls' => 1, 'rides' => 2,
         'area' => 'library', 'areas' => ['lobby', 'pool', 'library'], 'status' => 'lost', 'started' => '1999-08-31 02:14', 'updated' => '1999-08-31 02:35'],
        ['no' => 2, 'tag' => '7c42', 't' => 540, 'dist' => 830, 'sprints' => 12, 'stops' => 4, 'contacts' => 1, 'falls' => 0, 'rides' => 1,
         'area' => 'hospital', 'areas' => ['lobby', 'hospital'], 'status' => 'lost', 'started' => '1999-08-30 23:41', 'updated' => '1999-08-30 23:50'],
    ];
}
echo json_encode(['ok' => true, 'logs' => $out], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
