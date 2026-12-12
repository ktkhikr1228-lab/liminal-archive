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
 * - 中心 (0, 0) からの距離（DEPTH）が深くなるほど暗く・不安定になり、
 *   深層では敵（融合体 / 規制モード巨大犬）やレア合体空間が出現する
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
 */
function get_region_biome_id(int $seed, int $rx, int $rz, bool $isRealDay = true): string
{
    // スタート地点 (0, 0) は必ず黄ばんだ廊下 / ロビー
    if ($rx === 0 && $rz === 0) {
        return 'lobby';
    }
    // すぐ隣に多彩な空間が出やすいように調整
    $dist = abs($rx) + abs($rz);
    $h = coord_hash($seed, $rx, $rz, 11);

    // 現実が昼なら深夜の駐車場、現実が夜なら偽物の青空が出やすい（昼夜逆転）
    $keys = ['lobby', 'poolrooms', 'suburbia', 'mall', 'library', 'parking', 'dreamcore'];
    if ($isRealDay) {
        $keys[] = 'parking';
    } else {
        $keys[] = 'dreamcore';
    }

    // 深層（dist >= 4）ではレア空間も混ぜる
    $id = $keys[$h % count($keys)];
    if ($dist === 1) {
        // 最初の部屋のすぐ隣 4 方向は必ず分かりやすい人気エリアにする
        $firstRing = ['poolrooms', 'mall', 'library', 'suburbia'];
        $idx = pos_mod($rx * 2 + $rz + 4, 4);
        return $firstRing[$idx];
    }
    return $id;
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

    // 部屋（3×3: lx=1..3, lz=1..3）
    if ($lx >= 1 && $lx <= 3 && $lz >= 1 && $lz <= 3) {
        return true;
    }
    // 廊下（十字の連絡通路: lx=2 または lz=2）
    if ($lx === 2 || $lz === 2) {
        return true;
    }
    // 屋外エリア（parking / dreamcore）は広く開けさせる
    $rx = floor_div_int($ox, 6);
    $rz = floor_div_int($oz, 6);
    $bId = get_region_biome_id($seed, $rx, $rz);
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
    $depth = (int)round(hypot($gx, $gz) * 4.5);

    // レア合体空間フラグ（最深部 dreamcore で駐車場の街灯が光る）
    $isRareHybrid = ($biomeId === 'dreamcore' && $depth >= 55 && (coord_hash($seed, $rx, $rz, 77) % 2 === 0));

    $isRoom = ($lx >= 1 && $lx <= 3 && $lz >= 1 && $lz <= 3);
    $isDoorway = (!$isRoom) && (($lx === 2 && ($lz === 0 || $lz === 4)) || ($lz === 2 && ($lx === 0 || $lx === 4)));

    // 4 方向の壁（隣接が通行不可なら壁）
    $walls = [
        'N' => !is_cell_walkable($seed, $gx, $gz - 1),
        'S' => !is_cell_walkable($seed, $gx, $gz + 1),
        'W' => !is_cell_walkable($seed, $gx - 1, $gz),
        'E' => !is_cell_walkable($seed, $gx + 1, $gz),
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
        if ($biomeId === 'lobby') {
            if ($isRoom && $lx === 2 && $lz === 2) {
                $props[] = 'pillar';
            } elseif ($walls['N'] && ($h % 5 === 0)) {
                $props[] = 'window_ruin';
            } elseif ($walls['W'] && ($h % 6 === 1)) {
                $props[] = 'painting';
            } elseif ($isRoom && ($h % 9 === 2)) {
                $props[] = 'vending';
                $interact = ['kind' => 'vending', 'label' => '[E] 自販機のボタンを押す（全売切）'];
            } elseif ($isRoom && ($h % 11 === 3)) {
                $term = GAME_TERMINALS[$h % count(GAME_TERMINALS)];
                $props[] = 'arcade';
                $interact = ['kind' => 'arcade', 'label' => '[E] ' . $term['name'] . ' を覗き込む', 'term' => $term];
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

        // 深層（depth >= 25）の部屋中央にたまに「脱出＆調査報告書ゲート」を配置
        if ($isRoom && $lx === 2 && $lz === 2 && $depth >= 25 && ($h % 13 === 0) && $interact === null) {
            $props[] = 'escape_gate';
            $interact = ['kind' => 'report', 'label' => '[E] 観測記録をまとめて脱出する（調査報告書）'];
        }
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
        'depth'        => $depth,
        'walls'        => $walls,
        'props'        => $props,
        'interact'     => $interact,
        'lightBad'     => ($h % 5 === 0) || ($depth >= 40 && $h % 2 === 0),
    ];
}

/**
 * 中心 (cx, cz) から半径 $radius の 9×9 チャンクを生成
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
