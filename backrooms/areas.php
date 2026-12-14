<?php
declare(strict_types=1);

/**
 * Level 0（ロビー）以降の遷移先エリア。エレベーター・床の穴・融合体に捕まったときに、ランダムにどれかへ移る。
 *
 * - library   無限図書館：壁はすべて木の本棚（高い天井）。読書机、観測記録の棚、自分の記録本。
 *             階段だけの吹き抜け・スケール崩壊（極低天井 → 超高天井）の通路も混じる
 * - pool      プール → 地下貯水池：白／淡青タイルのアーチの部屋（足首までの水）から、北へ進むと巨大な柱の並ぶ貯水池へ地続き
 * - hospital  歪な病院：閉院した待合室（暗い受付・赤い LED の 000・長椅子）、診察室、病室、不自然に広いホールを廊下でつなぐ
 * - parking   深夜の無人駐車場（屋外）：ナトリウム街灯・白線・車止め・カラーコーン・光る「満車 FULL」
 * - dreamcore 偽物の青空と芝生（屋外）：白いドア枠・宙に浮く窓・自立する扉。完全な無音
 * - culdesac  夜の袋小路（屋外）：同じ形の家が並ぶ行き止まりの道。1 軒だけカーテン越しにテレビの青い光
 *
 * どのエリアも、セル (0,-1) がエレベーターのかご（南の辺に扉）、(0,1) に階数のプレート。到着・目覚めはセル (0,0) 付近。
 * 壁は「辺」ごとに 1 つの関数（area_edge_wall）で決めるので、隣り合うセルで食い違わない。
 */
const AREA_IDS = ['library', 'pool', 'hospital', 'parking', 'dreamcore', 'culdesac'];
const AREA_INFO = [
    'library'   => ['name' => '無限図書館',           'outdoor' => false, 'wallH' => 620, 'water' => false],
    'pool'      => ['name' => 'プール／地下貯水池',   'outdoor' => false, 'wallH' => 380, 'water' => true],
    'hospital'  => ['name' => '歪な病院',             'outdoor' => false, 'wallH' => 290, 'water' => false],
    'parking'   => ['name' => '深夜の無人駐車場',     'outdoor' => true,  'wallH' => 110, 'water' => false],
    'dreamcore' => ['name' => '偽物の青空と芝生',     'outdoor' => true,  'wallH' => 110, 'water' => false],
    'culdesac'  => ['name' => '夜の袋小路',           'outdoor' => true,  'wallH' => 120, 'water' => false],
];
const POOL_RESERVOIR_Z = -10;       // これより北（gz <= -10）は地下貯水池

function area_is_cab(int $gx, int $gz): bool
{
    return $gx === 0 && $gz === -1;
}

/** 病院：6×6 の区画ごとに 3×3 の部屋と十字の廊下。ときどき 5×5 の不自然に広いホール */
function hosp_local(int $seed, int $gx, int $gz): array
{
    $ox = $gx + 2;
    $oz = $gz + 2;
    $rx = floor_div_int($ox, 6);
    $rz = floor_div_int($oz, 6);
    $big = !($rx === 0 && $rz === 0) && region_hash($seed, $rx, $rz, 5) % 4 === 0;
    return [pos_mod($ox, 6), pos_mod($oz, 6), $rx, $rz, $big];
}

function hosp_room_type(int $seed, int $rx, int $rz, bool $big): string
{
    if ($rx === 0 && $rz === 0) {
        return 'waiting';
    }
    if ($big) {
        return 'hall';
    }
    $r = region_hash($seed, $rx, $rz, 6) % 20;
    return $r < 6 ? 'waiting' : ($r < 13 ? 'exam' : 'ward');
}

function area_walkable(int $seed, string $area, int $gx, int $gz): bool
{
    if (area_is_cab($gx, $gz) || ($gx === 0 && ($gz === 0 || $gz === 1))) {
        return true;
    }
    if ($area === 'hospital') {
        [$lx, $lz, , , $big] = hosp_local($seed, $gx, $gz);
        $lim = $big ? [0, 4] : [1, 3];
        return ($lx >= $lim[0] && $lx <= $lim[1] && $lz >= $lim[0] && $lz <= $lim[1]) || $lx === 2 || $lz === 2;
    }
    if ($area === 'culdesac') {
        return (abs($gx) <= 1 && $gz >= -22 && $gz <= 3) || (abs($gx) <= 3 && $gz >= -26 && $gz <= -23);
    }
    return true;
}

/** (gx,gz) の東（'E'）または南（'S'）の辺に壁があるか */
function area_edge_wall(int $seed, string $area, int $gx, int $gz, string $dir): bool
{
    $nx = $dir === 'E' ? $gx + 1 : $gx;
    $nz = $dir === 'S' ? $gz + 1 : $gz;
    if (!area_walkable($seed, $area, $gx, $gz) || !area_walkable($seed, $area, $nx, $nz)) {
        return true;
    }
    if (area_is_cab($gx, $gz) || area_is_cab($nx, $nz)) {
        return !(area_is_cab($gx, $gz) && $dir === 'S');   // かごの扉（南の辺）だけ開いている
    }
    if ($area === 'library') {
        $lx = pos_mod($gx + 4, 8);
        $lz = pos_mod($gz + 4, 8);
        if ($dir === 'E') {
            return in_array($lx, [1, 3, 5], true) && $lz >= 1 && $lz <= 6 && coord_hash($seed, $gx, $gz, 41) % 11 !== 0;
        }
        return $lz === 7 && in_array($lx, [0, 1, 3, 4, 6], true) && coord_hash($seed, $gx, $gz, 42) % 9 !== 0;
    }
    if ($area === 'pool') {
        if (min($gz, $nz) <= POOL_RESERVOIR_Z) {
            return false;   // 貯水池は柱だけ（境目も開いている）
        }
        $lx = pos_mod($gx + 2, 4);
        $lz = pos_mod($gz + 2, 4);
        if ($dir === 'E') {
            return $lx === 3 && $lz !== 1 && coord_hash($seed, $gx, $gz, 43) % 7 !== 0;
        }
        return $lz === 3 && $lx !== 2 && coord_hash($seed, $gx, $gz, 44) % 7 !== 0;
    }
    return false;
}

function area_wall(int $seed, string $area, int $gx, int $gz, string $dir): bool
{
    switch ($dir) {
        case 'E': return area_edge_wall($seed, $area, $gx, $gz, 'E');
        case 'W': return area_edge_wall($seed, $area, $gx - 1, $gz, 'E');
        case 'S': return area_edge_wall($seed, $area, $gx, $gz, 'S');
        case 'N': return area_edge_wall($seed, $area, $gx, $gz - 1, 'S');
    }
    return true;
}

/** 図書館：区画ごとの異常（スケール崩壊の通路・階段の吹き抜け） */
function lib_scale_row(int $seed, int $gx, int $gz): bool
{
    $rx = floor_div_int($gx + 4, 8);
    $rz = floor_div_int($gz + 4, 8);
    return !($rx === 0 && $rz === 0) && pos_mod($gz + 4, 8) === 0 && region_hash($seed, $rx, $rz, 3) % 3 === 0;
}

function lib_stairwell(int $seed, int $gx, int $gz): bool
{
    $rx = floor_div_int($gx + 4, 8);
    $rz = floor_div_int($gz + 4, 8);
    return !($rx === 0 && $rz === 0) && pos_mod($gx + 4, 8) === 6 && pos_mod($gz + 4, 8) === 4
        && region_hash($seed, $rx, $rz, 4) % 3 === 1;
}

function area_height(int $seed, string $area, int $gx, int $gz): int
{
    if (area_is_cab($gx, $gz)) {
        return 260;
    }
    switch ($area) {
        case 'library':
            if (lib_stairwell($seed, $gx, $gz)) {
                return 1350;
            }
            if (lib_scale_row($seed, $gx, $gz)) {
                return [190, 240, 330, 480, 700, 1000, 1400, 1400][pos_mod($gx + 4, 8)];
            }
            return 620;
        case 'pool':
            return $gz <= POOL_RESERVOIR_Z ? 1150 : 380;
        case 'hospital':
            return hosp_local($seed, $gx, $gz)[4] ? 420 : 290;
    }
    return AREA_INFO[$area]['wallH'];
}

function area_generate_cell(int $seed, string $area, int $gx, int $gz): ?array
{
    if (!isset(AREA_INFO[$area]) || !area_walkable($seed, $area, $gx, $gz)) {
        return null;
    }
    $info = AREA_INFO[$area];
    $cab = area_is_cab($gx, $gz);
    $wh = area_height($seed, $area, $gx, $gz);
    $D = ['N' => [0, -1], 'S' => [0, 1], 'W' => [-1, 0], 'E' => [1, 0]];
    $walls = [];
    $steps = [];
    foreach ($D as $dir => [$dx, $dz]) {
        $walls[$dir] = area_wall($seed, $area, $gx, $gz, $dir);
        if (!$walls[$dir] && (!$info['outdoor'] || $cab)) {
            $nh = area_height($seed, $area, $gx + $dx, $gz + $dz);
            if ($nh < $wh && !($info['outdoor'] && !area_is_cab($gx + $dx, $gz + $dz))) {
                $steps[$dir] = $nh;
            }
        }
    }
    $wallDirs = array_keys(array_filter($walls));
    $anyWall = (bool)$wallDirs;
    $h = coord_hash($seed, $gx, $gz, 99 + strlen($area));
    $r = $h % 100;
    $nearSpawn = abs($gx) <= 2 && $gz >= -3 && $gz <= 3;
    $props = [];
    $edges = [];
    $interact = null;
    $pillar = null;
    $zone = $area;
    $biome = $area;
    $silent = false;
    $lightOff = false;
    $lightBad = $h % 13 === 0;
    $house = null;
    $book = ['kind' => 'book', 'label' => '[E] 本を開いて読む'];

    if ($cab) {
        $props[] = 'cab_panel';
        $edges['S'] = 'elev';
        $interact = ['kind' => 'elevator_in', 'label' => '[E] ▲ ボタンを押す'];
        $zone = 'cab';
        $biome = 'cab';
        $lightBad = false;
    } elseif ($gx === 0 && $gz === 1) {
        $props[] = 'floor_plate';
    } else {
        switch ($area) {
            case 'library':
                $zone = 'stacks';
                if (lib_stairwell($seed, $gx, $gz)) {
                    $zone = 'stair';
                    $props[] = 'stairwell';
                } elseif (lib_scale_row($seed, $gx, $gz)) {
                    $zone = $wh >= 1000 ? 'scale_high' : 'scale';
                }
                if ($props) {
                    break;
                }
                if ($gx === 1 && $gz === 0) {
                    $props[] = 'log_shelf';
                    $interact = ['kind' => 'logbook', 'label' => '[E] 観測記録の棚から 1 冊抜き出す'];
                } elseif ($gx === 0 && $gz === 2) {
                    $props[] = 'own_log';
                    $interact = ['kind' => 'ownlog', 'label' => '[E] 机の上の記録本を開く'];
                } elseif ($anyWall) {
                    if ($r < 16) {
                        $props[] = 'shelf_book';
                        $interact = ['kind' => 'book', 'label' => '[E] 棚から本を抜き出す'];
                    } elseif ($r < 19 && !$nearSpawn) {
                        $props[] = 'log_shelf';
                        $interact = ['kind' => 'logbook', 'label' => '[E] 観測記録の棚から 1 冊抜き出す'];
                    } elseif ($r < 25 && $wh < FOG_TOP_H) {
                        $props[] = 'painting';
                    }
                } else {
                    if ($r < 8) {
                        $props[] = 'reading_desk';
                        $interact = $book;
                    } elseif ($r < 10 && !$nearSpawn) {
                        $props[] = 'floor_hole';
                    } elseif ($r < 12) {
                        $props[] = 'chair';
                    }
                }
                $lightOff = $wh >= FOG_TOP_H || $h % 5 === 0;
                break;

            case 'pool':
                if ($gz <= POOL_RESERVOIR_Z) {
                    $zone = 'reservoir';
                    $biome = 'reservoir';
                    if (pos_mod($gx, 2) === 0 && pos_mod($gz, 2) === 0) {
                        $props[] = 'pillar';
                        $pillar = [165 + ($h % 4) * 15, ($h % 41) - 20, (intdiv($h, 41) % 41) - 20];
                    }
                    $lightOff = $h % 3 !== 0;
                } else {
                    $zone = 'pool';
                    $lx = pos_mod($gx + 2, 4);
                    $lz = pos_mod($gz + 2, 4);
                    if ($lx === 3 && !$walls['E']) {
                        $edges['E'] = 'arch';
                    }
                    if ($lz === 3 && !$walls['S']) {
                        $edges['S'] = 'arch';
                    }
                    if ($r < 6) {
                        $props[] = 'pool_float';
                    } elseif ($anyWall && $r < 13) {
                        $props[] = 'pool_ladder';
                    }
                }
                break;

            case 'hospital':
                [$lx, $lz, $rx, $rz, $big] = hosp_local($seed, $gx, $gz);
                $type = hosp_room_type($seed, $rx, $rz, $big);
                $lim = $big ? [0, 4] : [1, 3];
                $inRoom = $lx >= $lim[0] && $lx <= $lim[1] && $lz >= $lim[0] && $lz <= $lim[1];
                $zone = $inRoom ? $type : 'corridor';
                if ($inRoom && !$big) {
                    foreach (['N' => [2, 1], 'S' => [2, 3], 'W' => [1, 2], 'E' => [3, 2]] as $dir => [$ex, $ez]) {
                        if ($lx === $ex && $lz === $ez && !$walls[$dir]) {
                            $edges[$dir] = 'frame';
                        }
                    }
                }
                $pos = "$lx,$lz";
                if ($inRoom && $type === 'waiting') {
                    $props[] = ['1,1' => 'reception', '3,1' => 'bench_long', '1,3' => 'bench_long', '3,3' => 'plant', '1,2' => 'board', '3,2' => 'board'][$pos] ?? null;
                } elseif ($inRoom && $type === 'exam') {
                    $props[] = ['1,1' => 'bed_med', '3,1' => 'desk_monitor', '1,3' => 'cabinet', '3,3' => 'iv_stand', '1,2' => 'board'][$pos] ?? null;
                } elseif ($inRoom && $type === 'ward') {
                    $props[] = ['1,1' => 'bed_med', '3,1' => 'bed_med', '1,3' => 'bed_med', '3,3' => 'bed_med', '1,2' => 'iv_stand', '3,2' => 'iv_stand'][$pos] ?? null;
                } elseif ($inRoom && $type === 'hall') {
                    if (($lz === 1 || $lz === 3) && $lx !== 2) {
                        $props[] = 'bench_long';
                    } elseif ($anyWall && $r < 30) {
                        $props[] = 'board';
                    }
                } elseif (!$inRoom) {
                    if ($anyWall && $r < 12) {
                        $props[] = 'painting';
                    } elseif ($anyWall && $r < 18) {
                        $props[] = 'board';
                    } elseif ($anyWall && $r < 22) {
                        $props[] = 'bench_long';
                    } elseif ($r < 25 && !$nearSpawn) {
                        $props[] = 'floor_hole';
                    } elseif ($r < 28) {
                        $props[] = 'door_free';
                        $interact = ['kind' => 'door', 'label' => '[E] 扉を開ける'];
                    }
                }
                $props = array_values(array_filter($props));
                $lightBad = $h % 7 === 0;
                $lightOff = $h % 9 === 0;
                break;

            case 'parking':
                $lane = pos_mod($gz, 4) === 0;
                if ($lane && pos_mod($gx, 4) === 2) {
                    $props[] = 'streetlamp';
                }
                if (!$lane) {
                    $props[] = 'stall';
                    if ($r < 8) {
                        $props[] = 'cone';
                    }
                }
                if (pos_mod($gx, 10) === 5 && pos_mod($gz, 12) === 6) {
                    $props[] = 'full_sign';
                }
                break;

            case 'dreamcore':
                $silent = true;
                if ($r < 4) {
                    $props[] = 'white_doorframe';
                } elseif ($r < 7) {
                    $props[] = 'floating_window';
                } elseif ($r < 9) {
                    $props[] = 'door_free';
                    $interact = ['kind' => 'door', 'label' => '[E] 扉を開ける'];
                } elseif ($r < 10 && !$nearSpawn) {
                    $props[] = 'floor_hole';
                }
                break;

            case 'culdesac':
                // 家は道の外（隣の通れないマス）に建つ。向きは道の側
                if (abs($gx) === 1 && $gz >= -22 && $gz <= 3 && pos_mod($gz, 2) === 0) {
                    $house = ['dir' => $gx < 0 ? 'W' : 'E'];
                } elseif ($gz === -26 && in_array($gx, [-2, 0, 2], true)) {
                    $house = ['dir' => 'N'];
                } elseif (abs($gx) === 3 && $gz === -24) {
                    $house = ['dir' => $gx < 0 ? 'W' : 'E'];
                }
                if ($house !== null) {
                    $house['tv'] = $gx === -1 && $gz === -12;   // この 1 軒だけテレビの青い光が漏れている
                    $props[] = 'house';
                } elseif (abs($gx) === 1 && pos_mod($gz, 6) === 3) {
                    $props[] = 'streetlamp';
                }
                break;
        }
    }

    $fogTop = $wh >= FOG_TOP_H;
    return [
        'gx'        => $gx,
        'gz'        => $gz,
        'area'      => $area,
        'biome'     => $biome,
        'biomeName' => $info['name'],
        'outdoor'   => $info['outdoor'] && !$cab,
        'wallH'     => $wh,
        'water'     => $info['water'] && !$cab,
        'isRareHybrid' => false,
        'isRoom'    => true,
        'isDoorway' => false,
        'zone'      => $zone,
        'fogTop'    => $fogTop,
        // ビジュアル API の写真を置かない：屋外・プールと貯水池・天井の無い（白い霧の）区画
        'noVisual'  => $info['outdoor'] || $area === 'pool' || $fogTop,
        'inRoom'    => false,
        'level'     => 1,
        'depth'     => 0,
        'pillar'    => $pillar,
        'headers'   => [],
        'guide'     => null,
        'walls'     => $walls,
        'steps'     => (object)$steps,
        'edges'     => (object)$edges,
        'silent'    => $silent,
        'props'     => $props,
        'interact'  => $interact,
        'house'     => $house,
        'lightBad'  => $lightBad && !$cab,
        'lightOff'  => $lightOff && !$cab,
    ];
}
