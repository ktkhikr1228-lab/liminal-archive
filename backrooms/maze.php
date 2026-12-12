<?php
declare(strict_types=1);

require_once __DIR__ . '/config.php';

/**
 * 無限チャンク（∞ × ∞）の「部屋＋廊下」3D ワールド生成エンジン（PHP サーバー側）。
 *
 * 構造：
 * - 6×6 マスを 1 つのマクロ区画（1 バイオーム）とする
 * - 各区画の中央 3×3（lx=1..3, lz=1..3）は「広い部屋（Room）」
 * - lx=2, lz=2 のラインは隣接区画へ繋がる「幅 1 マスの廊下（Corridor）」
 * - 部屋と廊下の境目には垂れ壁・アーチ（doorway）を配置
 * - Level 0（ロビー）は「境界が曖昧なオープンプラン」。区画ごとにレイアウト（lobby_region_layout）を作る：
 *   open（全面が床。太い角柱と途中で途切れる仕切り壁、一部に床の案内ライン）が主体、
 *   office（オープンフロアの中に壁で半ば囲われた小部屋。広い開口部かドア枠でつながる）、
 *   winding / deadend（少し狭い通路・行き止まり。たまに混ざって緩急をつける）。
 *   開始区画 (0, 0) は 3×3 の部屋（start）で、四方の開口からオープンフロアへ出る。
 *   壁は「隣が床でない」辺のほか、床どうしの間の仕切り壁（区画内の辺だけ）でも立つ。
 *   どのレイアウトも区画の 4 辺の接続口（lx=2 の上下端・lz=2 の左右端）を床にし、
 *   仕切り壁は区画内の連結を BFS で確かめてから足すので、孤立エリアはできない
 * - DEPTH は「階層」で決まる（Level 0 の間は 0。横に歩いても増えない）。
 *   距離で暗く・不安定になる演出はやめ、空間全体を一定の不気味さにする
 */

const WORLD_CELL_SIZE = 340;
// Three.js の描画半径（セル数）。app.js の VIEW_RADIUS と揃える
const VIEW_RADIUS_CELLS = 6;

const WORLD_BIOMES = [
    'lobby' => [
        'id'      => 'lobby',
        'name'    => '黄ばんだ廊下 / ロビー',
        'outdoor' => false,
        'wallH'   => 320,
        'water'   => false,
    ],
    'poolrooms' => [
        'id'      => 'poolrooms',
        'name'    => '無人プール (Poolrooms)',
        'outdoor' => false,
        'wallH'   => 340,
        'water'   => true,
    ],
    'suburbia' => [
        'id'      => 'suburbia',
        'name'    => '室内アトリウム × 民家の玄関',
        'outdoor' => false,
        'wallH'   => 400,
        'water'   => false,
    ],
    'mall' => [
        'id'      => 'mall',
        'name'    => '閉店後のショッピングモール',
        'outdoor' => false,
        'wallH'   => 360,
        'water'   => false,
    ],
    'library' => [
        'id'      => 'library',
        'name'    => '無限図書館 (Library)',
        'outdoor' => false,
        'wallH'   => 400,
        'water'   => false,
    ],
    'parking' => [
        'id'      => 'parking',
        'name'    => '【屋外】深夜の無人駐車場',
        'outdoor' => true,
        'wallH'   => 120,
        'water'   => false,
    ],
    'dreamcore' => [
        'id'      => 'dreamcore',
        'name'    => '【屋外】偽物の青空と芝生',
        'outdoor' => true,
        'wallH'   => 160,
        'water'   => false,
    ],
];

function coord_hash(int $seed, int $x, int $z, int $salt = 0): int
{
    $h = ($seed * 73856093) ^ ($x * 19349663) ^ ($z * 83492791) ^ ($salt * 2654435761);
    return abs($h) & 0x7fffffff;
}

function floor_div_int(int $a, int $b): int
{
    return (int)floor($a / $b);
}

function pos_mod(int $a, int $b): int
{
    return (($a % $b) + $b) % $b;
}

/**
 * マクロ区画 (rx, rz) のバイオームを決定
 *
 * 現在の初期階層（Level 0）はどの方向へ歩いても lobby のみ。
 * 他のバイオーム（WORLD_BIOMES の poolrooms 〜 dreamcore）は、後のステップで
 * エレベーターや床の穴から別階層（$level >= 1）へ遷移させるために残している。
 */
function get_region_biome_id(int $seed, int $rx, int $rz, bool $isRealDay = true, int $level = 0): string
{
    if ($level === 0) {
        return 'lobby';
    }

    // ---- 以下は Level 1 以降（未接続）：区画ごとにバイオームを混在させる ----
    // 現実が昼なら深夜の駐車場、現実が夜なら偽物の青空が出やすい（昼夜逆転）
    $keys = ['lobby', 'poolrooms', 'suburbia', 'mall', 'library', 'parking', 'dreamcore'];
    $keys[] = $isRealDay ? 'parking' : 'dreamcore';
    $h = coord_hash($seed, $rx, $rz, 11);
    return $keys[$h % count($keys)];
}

/**
 * 狭い区画のテンプレート（6×6。行 = lz 0..5、列 = lx 0..5、'#' が通行可能）。
 * いずれも 4 つの接続口 (2,0) (2,5) (0,2) (5,2) を含み、区画内で 1 つにつながっている
 */
const LOBBY_TEMPLATES = [
    // 少し狭いクランク通路（1 マス幅）
    'winding' => [
        ['..#...', '.##...', '##.###', '.#.#..', '.###..', '..#...'],
        ['..#...', '..###.', '##..##', '.#..#.', '.####.', '..#...'],
    ],
    // 十字の通路から 1〜2 マスの行き止まりが生える：(4,1) (4,4) (1,4) が突き当たり
    'deadend' => [
        ['..#...', '..#.#.', '######', '..#.#.', '.##.#.', '..#...'],
    ],
];

/**
 * 区画用のハッシュ。coord_hash は abs() のため (x, z) と (x, -z) が似た値になりやすいので、
 * 座標をずらしてから追加で攪拌する
 */
function region_hash(int $seed, int $rx, int $rz, int $salt): int
{
    $h = coord_hash($seed, $rx + 4099, $rz + 8209, $salt);
    $h = (($h ^ ($h >> 15)) * 1274126177) & 0x7fffffff;
    return $h ^ ($h >> 13);
}

/**
 * Level 0（ロビー）の区画 (rx, rz) の種類
 */
function lobby_region_kind(int $seed, int $rx, int $rz): string
{
    if ($rx === 0 && $rz === 0) {
        return 'start';
    }
    $h = region_hash($seed, $rx, $rz, 23) % 20;
    if ($h < 11) {
        return 'open';     // 55%：広大なオープンプラン
    }
    if ($h < 16) {
        return 'office';   // 25%：半ば囲われた小部屋
    }
    return $h < 18 ? 'winding' : 'deadend'; // 20%：狭い通路・行き止まり
}

/**
 * 区画内の連結チェック：通行可能なセルが（仕切り壁を避けて）すべて接続口 (2,0) から行けるか
 */
function lobby_layout_connected(array $open, array $hw, array $vw): bool
{
    $seen = ['2,0' => true];
    $q = [[2, 0]];
    while ($q) {
        [$x, $z] = array_pop($q);
        $next = [];
        if ($z > 0 && !isset($hw["$x," . ($z - 1)])) $next[] = [$x, $z - 1];
        if ($z < 5 && !isset($hw["$x,$z"])) $next[] = [$x, $z + 1];
        if ($x > 0 && !isset($vw[($x - 1) . ",$z"])) $next[] = [$x - 1, $z];
        if ($x < 5 && !isset($vw["$x,$z"])) $next[] = [$x + 1, $z];
        foreach ($next as [$nx, $nz]) {
            if ($open[$nz][$nx] && !isset($seen["$nx,$nz"])) {
                $seen["$nx,$nz"] = true;
                $q[] = [$nx, $nz];
            }
        }
    }
    for ($z = 0; $z < 6; $z++) {
        for ($x = 0; $x < 6; $x++) {
            if ($open[$z][$x] && !isset($seen["$x,$z"])) {
                return false;
            }
        }
    }
    return true;
}

/**
 * 区画 (rx, rz) のレイアウト（メモ化）。
 * - open[lz][lx]：床があるか
 * - hw["lx,lz"]：(lx,lz) と (lx,lz+1) の間の仕切り壁 / vw["lx,lz"]：(lx,lz) と (lx+1,lz) の間の仕切り壁
 * - pillars["lx,lz"]：太い角柱 [幅 cm, セル中心からのずれ x, z (cm)]
 * - headers["lx,lz"]：その辺の上に垂れ壁（ドア枠）を付ける方向の一覧
 * - room["lx,lz"]：小部屋の中 / guide：案内ラインの向き（'x' は lz=2 の行、'z' は lx=2 の列）
 */
function lobby_region_layout(int $seed, int $rx, int $rz): array
{
    static $memo = [];
    $key = "$seed:$rx:$rz";
    if (isset($memo[$key])) {
        return $memo[$key];
    }
    if (count($memo) > 4096) {
        $memo = [];
    }
    $kind = lobby_region_kind($seed, $rx, $rz);
    $r = fn(int $salt): int => region_hash($seed, $rx, $rz, $salt);
    $open = array_fill(0, 6, array_fill(0, 6, true));
    $hw = [];
    $vw = [];
    $pillars = [];
    $headers = [];
    $room = [];
    $guide = null;

    if ($kind === 'winding' || $kind === 'deadend') {
        $tpls = LOBBY_TEMPLATES[$kind];
        $tpl = $tpls[$r(24) % count($tpls)];
        for ($z = 0; $z < 6; $z++) {
            for ($x = 0; $x < 6; $x++) {
                $open[$z][$x] = $tpl[$z][$x] === '#';
            }
        }
    } else {
        // 小部屋：start は中央 3×3、office は 2〜3 × 2〜3 の部屋を区画の内側に
        if ($kind === 'start') {
            [$x0, $z0, $w, $d] = [1, 1, 3, 3];
        } elseif ($kind === 'office') {
            $w = 2 + $r(31) % 2;
            $d = 2 + $r(32) % 2;
            $x0 = 1 + $r(33) % (5 - $w);
            $z0 = 1 + $r(34) % (5 - $d);
        }
        if (isset($x0)) {
            for ($z = $z0; $z < $z0 + $d; $z++) {
                for ($x = $x0; $x < $x0 + $w; $x++) {
                    $room["$x,$z"] = true;
                }
            }
            // 部屋の外周の辺：[壁の種類, キー, 部屋側のセル, 部屋側から見た向き]
            $edges = [];
            for ($x = $x0; $x < $x0 + $w; $x++) {
                $edges[] = ['h', "$x," . ($z0 - 1), "$x,$z0", 'N'];
                $edges[] = ['h', "$x," . ($z0 + $d - 1), "$x," . ($z0 + $d - 1), 'S'];
            }
            for ($z = $z0; $z < $z0 + $d; $z++) {
                $edges[] = ['v', ($x0 - 1) . ",$z", "$x0,$z", 'W'];
                $edges[] = ['v', ($x0 + $w - 1) . ",$z", ($x0 + $w - 1) . ",$z", 'E'];
            }
            // 開口部：start は四方の接続口の列・行（ドア枠付き）。office は 1〜2 か所（2 辺ぶんの広い開口か、ドア枠付きの 1 辺）
            $gaps = [];
            if ($kind === 'start') {
                foreach ($edges as $i => $e) {
                    [$cx, $cz] = array_map('intval', explode(',', $e[2]));
                    if (($e[3] === 'N' || $e[3] === 'S') ? $cx === 2 : $cz === 2) {
                        $gaps[$i] = 'door';
                    }
                }
            } else {
                $n = 1 + $r(35) % 2;
                for ($k = 0; $k < $n; $k++) {
                    $i = $r(36 + $k) % count($edges);
                    $wide = $r(40 + $k) % 2 === 0;
                    $gaps[$i] = $wide ? 'wide' : 'door';
                    if ($wide) {
                        // 同じ向きの隣の辺もまとめて開ける
                        foreach ([$i - 2, $i + 2] as $j) {
                            if (isset($edges[$j]) && $edges[$j][3] === $edges[$i][3]) {
                                $gaps[$j] = 'wide';
                                break;
                            }
                        }
                    }
                }
            }
            foreach ($edges as $i => $e) {
                if (isset($gaps[$i])) {
                    if ($gaps[$i] === 'door') {
                        $headers[$e[2]][] = $e[3];
                    }
                    continue;
                }
                if ($e[0] === 'h') {
                    $hw[$e[1]] = true;
                } else {
                    $vw[$e[1]] = true;
                }
            }
        }

        // 太い角柱：奇数行・奇数列の候補に確率で置き、位置を少しずらす（規則的なようで揃っていない）
        $pp = $kind === 'open' ? 70 : 35;
        for ($z = 1; $z < 6; $z += 2) {
            for ($x = 1; $x < 6; $x += 2) {
                if (isset($room["$x,$z"]) || $kind === 'start') {
                    continue;
                }
                $ph = coord_hash($seed, $rx * 6 + $x, $rz * 6 + $z, 51);
                if ($ph % 100 < $pp) {
                    $pillars["$x,$z"] = [90 + ($ph >> 7) % 4 * 15, (($ph >> 9) % 81) - 40, (($ph >> 13) % 81) - 40];
                }
            }
        }

        if ($kind === 'open') {
            // 床の案内ライン（3 区画に 1 つ）。ラインを横切る仕切り壁は立てない
            if ($r(60) % 3 === 0) {
                $guide = $r(61) % 2 === 0 ? 'x' : 'z';
            }
            // 途中で途切れる仕切り壁：1〜3 マスの長さで 2〜4 本。区画内の連結を確かめてから足す
            $runs = 2 + $r(50) % 3;
            for ($i = 0; $i < $runs; $i++) {
                $a = $r(70 + $i);
                $len = 1 + ($a >> 3) % 3;
                $alongX = ($a >> 6) % 2 === 0;
                $sx = ($a >> 8) % 6;
                $sz = ($a >> 11) % 6;
                $try = [];
                for ($k = 0; $k < $len; $k++) {
                    if ($alongX) {
                        $x = $sx + $k;
                        if ($x > 5 || $sz > 4 || ($guide === 'z' && $x === 2)) {
                            break;
                        }
                        $try['h'][] = "$x,$sz";
                    } else {
                        $z = $sz + $k;
                        if ($z > 5 || $sx > 4 || ($guide === 'x' && $z === 2)) {
                            break;
                        }
                        $try['v'][] = "$sx,$z";
                    }
                }
                $nh = $hw;
                $nv = $vw;
                foreach ($try['h'] ?? [] as $k2) $nh[$k2] = true;
                foreach ($try['v'] ?? [] as $k2) $nv[$k2] = true;
                if ($try && lobby_layout_connected($open, $nh, $nv)) {
                    $hw = $nh;
                    $vw = $nv;
                }
            }
        }
    }
    return $memo[$key] = [
        'kind' => $kind, 'open' => $open, 'hw' => $hw, 'vw' => $vw,
        'pillars' => $pillars, 'headers' => $headers, 'room' => $room, 'guide' => $guide,
    ];
}

/**
 * Level 0 で、セル (gx, gz) の dir 側の辺に仕切り壁があるか（区画内の辺だけ。区画の境目には立てない）
 */
function lobby_edge_wall(int $seed, int $gx, int $gz, string $dir): bool
{
    $ox = $gx + 2;
    $oz = $gz + 2;
    $lx = pos_mod($ox, 6);
    $lz = pos_mod($oz, 6);
    $L = lobby_region_layout($seed, floor_div_int($ox, 6), floor_div_int($oz, 6));
    switch ($dir) {
        case 'N': return $lz > 0 && isset($L['hw']["$lx," . ($lz - 1)]);
        case 'S': return $lz < 5 && isset($L['hw']["$lx,$lz"]);
        case 'W': return $lx > 0 && isset($L['vw'][($lx - 1) . ",$lz"]);
        case 'E': return $lx < 5 && isset($L['vw']["$lx,$lz"]);
    }
    return false;
}

/**
 * セル (gx, gz) が歩行可能（床がある）かどうか
 */
function is_cell_walkable(int $seed, int $gx, int $gz): bool
{
    // スタート区画 (0,0) の中心 (0,0) は必ず部屋の中央 (lx=2, lz=2) になるようオフセット
    $ox = $gx + 2;
    $oz = $gz + 2;
    $lx = pos_mod($ox, 6);
    $lz = pos_mod($oz, 6);
    $rx = floor_div_int($ox, 6);
    $rz = floor_div_int($oz, 6);
    $bId = get_region_biome_id($seed, $rx, $rz);

    if ($bId === 'lobby') {
        return lobby_region_layout($seed, $rx, $rz)['open'][$lz][$lx];
    }
    // 部屋（3×3: lx=1..3, lz=1..3）と十字の連絡通路
    if (($lx >= 1 && $lx <= 3 && $lz >= 1 && $lz <= 3) || $lx === 2 || $lz === 2) {
        return true;
    }
    // 屋外エリア（parking / dreamcore）は広く開けさせる
    if ($bId === 'parking' || $bId === 'dreamcore') {
        // ところどころに障害物ブロックを残すだけ
        return (coord_hash($seed, $gx, $gz, 33) % 7) !== 0;
    }
    return false;
}

/**
 * 1 マス分の完全なセルデータを生成（壁・ドア枠・オブジェクト・インタラクト）
 */
function generate_world_cell(int $seed, int $gx, int $gz, bool $isRealDay = true): ?array
{
    if (!is_cell_walkable($seed, $gx, $gz)) {
        return null;
    }

    $ox = $gx + 2;
    $oz = $gz + 2;
    $rx = floor_div_int($ox, 6);
    $rz = floor_div_int($oz, 6);
    $lx = pos_mod($ox, 6);
    $lz = pos_mod($oz, 6);

    $biomeId = get_region_biome_id($seed, $rx, $rz, $isRealDay);
    $biome = WORLD_BIOMES[$biomeId];
    // DEPTH は階層で決まる（Level 0 は 0。横移動では増えない。Level 1 以降へ遷移したら 階層 × 100m などで増やす）
    $level = 0;
    $depth = $level * 100;

    // レア合体空間フラグ（最深部 dreamcore で駐車場の街灯が光る）
    $isRareHybrid = ($biomeId === 'dreamcore' && $depth >= 55 && (coord_hash($seed, $rx, $rz, 77) % 2 === 0));

    $L = $biomeId === 'lobby' ? lobby_region_layout($seed, $rx, $rz) : null;
    $kind = $L ? $L['kind'] : 'standard';
    $inRoom = $L ? isset($L['room']["$lx,$lz"]) : false;
    $isRoom = $L ? ($kind === 'open' || $inRoom) : ($lx >= 1 && $lx <= 3 && $lz >= 1 && $lz <= 3);
    $isDoorway = !$L && (!$isRoom)
        && (($lx === 2 && ($lz === 0 || $lz === 4)) || ($lz === 2 && ($lx === 0 || $lx === 4)));
    $pillar = $L['pillars']["$lx,$lz"] ?? null;
    $headers = $L['headers']["$lx,$lz"] ?? [];
    $guide = null;
    if ($L && $L['guide'] !== null) {
        $onLine = $L['guide'] === 'x' ? $lz === 2 : $lx === 2;
        if ($onLine) {
            $along = $L['guide'] === 'x' ? $lx : $lz;
            $guide = ['axis' => $L['guide'], 'arrow' => $along % 3 === 1];
        }
    }

    // 4 方向の壁（隣接が通行不可、または仕切り壁）
    $edge = fn(string $d): bool => $L !== null && lobby_edge_wall($seed, $gx, $gz, $d);
    $walls = [
        'N' => !is_cell_walkable($seed, $gx, $gz - 1) || $edge('N'),
        'S' => !is_cell_walkable($seed, $gx, $gz + 1) || $edge('S'),
        'W' => !is_cell_walkable($seed, $gx - 1, $gz) || $edge('W'),
        'E' => !is_cell_walkable($seed, $gx + 1, $gz) || $edge('E'),
    ];

    $h = coord_hash($seed, $gx, $gz, 99);
    $props = [];
    $interact = null;

    // スタート地点 (0, 0) には最初の観測メモと窓を配置してすぐ面白さを伝える
    if ($gx === 0 && $gz === 0) {
        $props[] = 'exit_sign';
    } elseif ($gx === 1 && $gz === -1) {
        // 最初の部屋の壁に「向かいの廃墟＋天気＋隙間の怪物」が見える窓！
        $props[] = 'window_ruin';
    } elseif ($gx === -1 && $gz === -1) {
        // 最初の部屋に光る自販機（謎の白い缶）を 1 台
        $props[] = 'vending';
        $interact = ['kind' => 'vending', 'label' => '[E] 自販機のボタンを押す（全売切）'];
    } elseif ($gx === 1 && $gz === 1) {
        // 最初の部屋の隅にアーケード筐体（BOARD SHIFT）を 1 台
        $term = GAME_TERMINALS[0];
        $props[] = 'arcade';
        $interact = [
            'kind'  => 'arcade',
            'label' => '[E] ' . $term['name'] . ' を覗き込む',
            'term'  => $term,
        ];
    } else {
        // 各バイオーム固有のオブジェクト配置
        $anyWall = $walls['N'] || $walls['S'] || $walls['W'] || $walls['E'];
        $wallCount = (int)$walls['N'] + (int)$walls['S'] + (int)$walls['W'] + (int)$walls['E'];
        if ($biomeId === 'lobby' && ($kind === 'winding' || $kind === 'deadend')) {
            // 狭い通路・行き止まり：ほぼ何もない。行き止まりにポツンと自販機や額縁
            if ($kind === 'deadend' && $lx === 4 && $lz === 4) {
                $props[] = 'vending';
                $interact = ['kind' => 'vending', 'label' => '[E] 自販機のボタンを押す（全売切）'];
            } elseif ($kind === 'deadend' && $lx === 1 && $lz === 4) {
                $props[] = 'painting';
            } elseif ($kind === 'deadend' && $lx === 4 && $lz === 1) {
                $props[] = ($h % 2 === 0) ? 'window_ruin' : 'desk';
            } elseif ($anyWall && ($h % 11 === 0)) {
                $props[] = 'painting';
            }
        } elseif ($biomeId === 'lobby') {
            // オープンフロア・小部屋：太い角柱、壁際の机・額縁・窓・自販機、ぽつんと置かれた椅子
            if ($pillar !== null) {
                $props[] = 'pillar';
            } elseif ($inRoom && $anyWall && ($h % 3 === 0)) {
                $props[] = 'desk'; // 小部屋の壁際に机（椅子付き）
            } elseif (!is_cell_walkable($seed, $gx, $gz - 1) && ($h % 9 === 0)) {
                $props[] = 'window_ruin'; // 窓は外周の壁だけ（仕切り壁には付けない）
            } elseif ($anyWall && ($h % 8 === 1)) {
                $props[] = 'painting';
            } elseif ($anyWall && ($h % 13 === 2)) {
                $props[] = 'vending';
                $interact = ['kind' => 'vending', 'label' => '[E] 自販機のボタンを押す（全売切）'];
            } elseif ($anyWall && ($h % 10 === 3)) {
                $props[] = 'desk';
            } elseif ($guide === null && $wallCount === 0 && ($h % 17 === 4)) {
                $props[] = 'chair'; // 広い空間の真ん中に椅子が 1 脚だけ
            } elseif ($guide === null && $kind === 'open' && ($h % 31 === 5)) {
                $term = GAME_TERMINALS[$h % count(GAME_TERMINALS)];
                $props[] = 'arcade';
                $interact = ['kind' => 'arcade', 'label' => '[E] ' . $term['name'] . ' を覗き込む', 'term' => $term];
            } elseif ($guide === null && $kind === 'open' && ($h % 151 === 6)) {
                $props[] = 'escape_gate';
                $interact = ['kind' => 'report', 'label' => '[E] 観測記録をまとめて脱出する（調査報告書）'];
            }
        } elseif ($biomeId === 'poolrooms') {
            if ($isRoom && $lx === 2 && $lz === 2) {
                $props[] = ($h % 2 === 0) ? 'pool_float' : 'diving_board';
            } elseif (($walls['N'] || $walls['W']) && ($h % 4 === 0)) {
                $props[] = 'pool_ladder';
            } elseif ($isDoorway) {
                $props[] = 'pool_portal';
            }
        } elseif ($biomeId === 'suburbia') {
            if ($walls['N'] || $walls['E']) {
                $props[] = 'house_porch';
            }
            if ($isRoom && $lx === 2 && $lz === 2) {
                $props[] = 'balcony_rail';
            }
        } elseif ($biomeId === 'mall') {
            if ($walls['N'] || $walls['W']) {
                $props[] = 'shutter';
            }
            if ($isRoom && $lx === 2 && $lz === 2) {
                $term = GAME_TERMINALS[$h % count(GAME_TERMINALS)];
                $props[] = 'arcade';
                $interact = ['kind' => 'arcade', 'label' => '[E] ' . $term['name'] . ' を覗き込む', 'term' => $term];
            } elseif ($isRoom && ($h % 7 === 0)) {
                $props[] = 'vending';
                $interact = ['kind' => 'vending', 'label' => '[E] 自販機のボタンを押す（全売切）'];
            } elseif ($isRoom && ($h % 5 === 1)) {
                $props[] = 'bench';
            }
        } elseif ($biomeId === 'library') {
            if ($walls['N'] || $walls['W'] || $walls['E']) {
                $props[] = 'bookshelf';
                if ($h % 3 === 0) {
                    $interact = ['kind' => 'book', 'label' => '[E] 本棚から古い本を開いて読む'];
                }
            }
            if ($isRoom && $lx === 2 && $lz === 2) {
                $props[] = 'reading_desk';
                $interact = ['kind' => 'book', 'label' => '[E] 机の上の本を開いて読む'];
            }
        } elseif ($biomeId === 'parking') {
            if ($lx === 2 && $lz === 2) {
                $props[] = 'streetlamp';
            } elseif ($h % 6 === 0) {
                $props[] = 'cone';
            } elseif ($h % 11 === 0) {
                $props[] = 'full_sign';
            }
        } elseif ($biomeId === 'dreamcore') {
            if ($lx === 2 && $lz === 2) {
                $props[] = $isRareHybrid ? 'streetlamp' : 'white_doorframe';
            } elseif ($h % 8 === 0) {
                $props[] = 'floating_window';
            } elseif ($h % 9 === 1) {
                $props[] = 'bench';
            }
        }

        // （脱出ゲートは Level 0 のオープンフロアにまれに置く。距離による出現条件は廃止）
    }

    return [
        'gx'           => $gx,
        'gz'           => $gz,
        'biome'        => $biomeId,
        'biomeName'    => $isRareHybrid ? '【異常合体】青空 × 点灯した無人駐車場' : $biome['name'],
        'outdoor'      => $biome['outdoor'],
        'wallH'        => $biome['wallH'],
        'water'        => $biome['water'],
        'isRareHybrid' => $isRareHybrid,
        'isRoom'       => $isRoom,
        'isDoorway'    => $isDoorway,
        'zone'         => $kind,
        'inRoom'       => $inRoom,
        'level'        => $level,
        'pillar'       => $pillar,
        'headers'      => $headers,
        'guide'        => $guide,
        'depth'        => $depth,
        'walls'        => $walls,
        'props'        => $props,
        'interact'     => $interact,
        'lightBad'     => ($h % 13 === 0), // 不調な蛍光灯（距離では増やさない）
    ];
}

/**
 * 中心 (cx, cz) から半径 $radius のチャンク（(2r+1)×(2r+1)）を生成
 */
function generate_world_window(int $seed, int $cx, int $cz, int $radius = 4, bool $isRealDay = true): array
{
    $cells = [];
    for ($dz = -$radius; $dz <= $radius; $dz++) {
        for ($dx = -$radius; $dx <= $radius; $dx++) {
            $cell = generate_world_cell($seed, $cx + $dx, $cz + $dz, $isRealDay);
            if ($cell !== null) {
                $cells[] = $cell;
            }
        }
    }
    return $cells;
}
