<?php
declare(strict_types=1);

/**
 * Level 0（ロビー）以降の遷移先エリア。エレベーター・床の穴・融合体に捕まったときに、ランダムにどれかへ移る。
 *
 * - library   無限図書館：天井の高い閲覧室と、狭い本棚の迷路が切り替わる。2 階建ての棟の 2 階も本棚の部屋と閲覧室。
 *             観測記録の棚、自分の記録本。階段だけの吹き抜け・スケール崩壊（極低天井 → 超高天井）の通路も混じる
 * - pool      プール → 地下貯水池：大小のプール室・アーチの廊下・柱のホール（足首までの水）。2 階は更衣室と観覧席の廊下。
 *             北へ進むと、緩やかにうねった境界の手前で「タイル壁と巨大なコンクリート柱が混ざる移行帯」を挟んで、巨大な柱の並ぶ貯水池へ地続き
 * - hospital  歪な病院：長い細廊下・広い待合ホール・極端に狭い病室／診察室を非対称につなぐ（2 階も病棟）
 * - parking   深夜の無人駐車場（屋外）：ナトリウム街灯・白線・車止め・カラーコーン・光る「満車 FULL」
 * - dreamcore 偽物の青空と芝生（屋外）：白いドア枠・宙に浮く窓・自立する扉。完全な無音
 * - culdesac  夜の袋小路（屋外）：同じ形の家が並ぶ行き止まりの道。1 軒だけカーテン越しにテレビの青い光
 *
 * 屋内の 3 エリア（図書館・プール・病院）は Level 0 と同じ 24×24 区画の非対称 BSP（layout.php の reg_build）を
 * エリアごとのパラメータで回す。部屋と廊下はすべて壁で囲み、1 マス幅の出入口だけでつなぐ（地下貯水池だけは柱の並ぶ大空間）。
 * 区画の中には 2 階建ての棟（1 階の上に別の間取りの 2 階。壁で囲まれた階段室でつながる）も入る。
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
const AR_OX = 12;   // セル (0,0) が区画 (0,0) の lx=12, lz=12 になるようにずらす
const AR_OZ = 12;

function area_is_cab(int $gx, int $gz): bool
{
    return $gx === 0 && $gz === -1;
}

function area_indoor(string $area): bool
{
    return $area === 'library' || $area === 'pool' || $area === 'hospital';
}

/**
 * プールと地下貯水池の境界：x に沿って緩やかにうねる曲線（z = 約 -6〜-16）。
 * 曲線より北は貯水池、曲線から 3 セルは移行帯、それより南はプール
 */
function pool_zone(int $seed, int $gx, int $gz): string
{
    $p1 = (coord_hash($seed, 17, 3, 61) % 628) / 100;
    $p2 = (coord_hash($seed, 5, 29, 62) % 628) / 100;
    $zb = -11 + (int)round(3 * sin($gx * 0.23 + $p1) + 2 * sin($gx * 0.085 + $p2));
    if ($gz <= $zb) {
        return 'reservoir';
    }
    return $gz <= $zb + 3 ? 'transition' : 'pool';
}

/** 屋内エリアの区画のレイアウト（メモ化） */
function ar_layout(int $seed, string $area, int $rx, int $rz): array
{
    static $memo = [];
    $key = "$seed:$area:$rx:$rz";
    if (isset($memo[$key])) {
        return $memo[$key];
    }
    if (count($memo) > 128) {
        $memo = [];
    }
    $start = $rx === 0 && $rz === 0;
    // 開始区画：かご (12,11)・到着の部屋 (10..14, 12..14) の周りには 2 階建ての棟を置かない
    $reserved = $start ? [[9, 10, 7, 6]] : [];
    $cellOk = null;
    if ($area === 'pool') {
        // 2 階建ての棟はプール側にだけ（移行帯・貯水池にはかからない）
        $cellOk = fn(int $lx, int $lz): bool => pool_zone($seed, $rx * REG_R + $lx - AR_OX, $rz * REG_R + $lz - AR_OZ) === 'pool';
    }
    $override = $start ? function (array &$S) use ($area): void { ar_start_override($S, $area); } : null;
    return $memo[$key] = reg_build($seed, $area, $rx, $rz, $reserved, $cellOk, $override);
}

/** 到着の部屋（5×3）とエレベーターのかごを上書き */
function ar_start_override(array &$S, string $area): void
{
    $R = REG_R;
    $base = $S['nextId'];
    $roomType = ['library' => 'stacks', 'pool' => 'pool_big', 'hospital' => 'waiting'][$area] ?? 'room';
    $rooms = [[$roomType, 10, 12, 5, 3], ['cab', 12, 11, 1, 1]];
    $cells = [];
    foreach ($rooms as $k => [$t, $x, $z, $w, $d]) {
        $id = $base + $k;
        $S['type'][$id] = $t;
        $S['h'][$id] = reg_type_h($area, $t);
        for ($zz = $z; $zz < $z + $d; $zz++) {
            for ($xx = $x; $xx < $x + $w; $xx++) {
                $i = $xx + $zz * $R;
                $S['leafOf'][$i] = $id;
                $cells[] = $i;
            }
        }
    }
    foreach ($cells as $i) {
        unset($S['pillars'][$i], $S['deco'][$i], $S['cellH'][$i], $S['dead'][$S['leafOf'][$i]]);
        $lx = $i % $R;
        $lz = intdiv($i, $R);
        foreach ([[$i, 'E', $lx < $R - 1 ? $i + 1 : -1], [$i, 'S', $lz < $R - 1 ? $i + $R : -1],
                  [$i - 1, 'E', $lx > 0 ? $i - 1 : -1], [$i - $R, 'S', $lz > 0 ? $i - $R : -1]] as [$o, $dir, $j]) {
            if ($j < 0) {
                continue;
            }
            $other = $o === $i ? $j : $o;
            $wall = $S['leafOf'][$i] !== $S['leafOf'][$other];
            if ($dir === 'E') {
                $S['wE'][$o] = $wall;
            } else {
                $S['wS'][$o] = $wall;
            }
            unset($S['deco'][$o][$dir]);
            $S['locked']["$o:$dir"] = true;
        }
    }
    // かご ⇔ 到着の部屋（扉はかご側のセルが描く）、到着の部屋から周りへ 5 か所
    $S['wS'][12 + 11 * $R] = false;
    foreach ([[9, 13, 'E'], [14, 13, 'E'], [11, 14, 'S'], [10, 11, 'S'], [14, 11, 'S']] as [$lx, $lz, $dir]) {
        if ($dir === 'E') {
            $S['wE'][$lx + $lz * $R] = false;
        } else {
            $S['wS'][$lx + $lz * $R] = false;
        }
    }
}

/** セル (gx, gz) の区画とその中の位置：[layout, i, lx, lz] */
function ar_locate(int $seed, string $area, int $gx, int $gz): array
{
    $ox = $gx + AR_OX;
    $oz = $gz + AR_OZ;
    $lx = pos_mod($ox, REG_R);
    $lz = pos_mod($oz, REG_R);
    return [ar_layout($seed, $area, floor_div_int($ox, REG_R), floor_div_int($oz, REG_R)), $lx + $lz * REG_R, $lx, $lz];
}

function area_walkable(int $seed, string $area, int $gx, int $gz): bool
{
    if (area_is_cab($gx, $gz) || ($gx === 0 && ($gz === 0 || $gz === 1))) {
        return true;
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
    if (!area_indoor($area)) {
        return false;
    }
    [$L, $i, $lx, $lz] = ar_locate($seed, $area, $gx, $gz);
    $wall = reg_wall($L, $i, $lx, $lz, $gx, $gz, $dir,
        fn(bool $v, int $line, int $pos): bool => reg_boundary_open($seed, $area, $v, $line, $pos, AR_OX, AR_OZ));
    if ($area === 'pool') {
        $za = pool_zone($seed, $gx, $gz);
        $zb = pool_zone($seed, $nx, $nz);
        if ($za === 'reservoir' || $zb === 'reservoir') {
            return false;   // 貯水池は柱だけ（境目も開いている）
        }
        if ($za === 'transition' || $zb === 'transition') {
            // 移行帯：タイルの壁が途切れ途切れに残る
            return $wall && coord_hash($seed, $gx, $gz, $dir === 'E' ? 43 : 44) % 100 < 45;
        }
    }
    return $wall;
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

/** 屋内エリアのセルの部屋の種類・天井高・部屋番号 */
function area_kind(int $seed, string $area, int $gx, int $gz): array
{
    [$L, $i] = ar_locate($seed, $area, $gx, $gz);
    $id = $L['leafOf'][$i];
    return [$L['type'][$id], $L['cellH'][$i] ?? $L['h'][$id], $id];
}

function area_height(int $seed, string $area, int $gx, int $gz): int
{
    if (area_is_cab($gx, $gz)) {
        return 260;
    }
    if (!area_indoor($area)) {
        return AREA_INFO[$area]['wallH'];
    }
    if ($area === 'pool') {
        $z = pool_zone($seed, $gx, $gz);
        if ($z === 'reservoir') {
            return 1150;
        }
        if ($z === 'transition') {
            return 780;
        }
    }
    return area_kind($seed, $area, $gx, $gz)[1];
}

function area_generate_cell(int $seed, string $area, int $gx, int $gz): ?array
{
    if (!isset(AREA_INFO[$area]) || !area_walkable($seed, $area, $gx, $gz)) {
        return null;
    }
    $info = AREA_INFO[$area];
    $cab = area_is_cab($gx, $gz);
    $wh = area_height($seed, $area, $gx, $gz);
    // 図書館の吹き抜け（中央の 1×2 マス）：周りの側廊へ段差の垂れ壁を下ろさない（手すり越しに上の層まで見通せる）
    $atVoid = null;
    if ($area === 'library' && !$cab) {
        [$Lv, $iv] = ar_locate($seed, $area, $gx, $gz);
        $atVoid = $Lv['atVoid'][$iv] ?? null;
    }
    $D = ['N' => [0, -1], 'S' => [0, 1], 'W' => [-1, 0], 'E' => [1, 0]];
    $walls = [];
    $steps = [];
    foreach ($D as $dir => [$dx, $dz]) {
        $walls[$dir] = area_wall($seed, $area, $gx, $gz, $dir);
        if (!$walls[$dir] && (!$info['outdoor'] || $cab) && $atVoid === null) {
            $nh = area_height($seed, $area, $gx + $dx, $gz + $dz);
            if ($nh < $wh && !($info['outdoor'] && !area_is_cab($gx + $dx, $gz + $dz))) {
                $steps[$dir] = $nh;
            }
        }
    }
    $wallDirs = array_keys(array_filter($walls));
    $anyWall = (bool)$wallDirs;
    $corner = (($walls['N'] || $walls['S']) && ($walls['W'] || $walls['E']));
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
    $up = null;
    $stairInfo = null;
    $entry = false;
    $type = '';
    $dead = false;
    $first = false;
    $lpillar = null;
    $L = null;
    $id = 0;
    $book = ['kind' => 'book', 'label' => '[E] 本を開いて読む'];
    $shelfBook = ['kind' => 'book', 'label' => '[E] 棚から本を抜き出す'];
    $floorBook = ['kind' => 'book', 'label' => '[E] 床の本を拾って読む'];
    $logBook = ['kind' => 'logbook', 'label' => '[E] 観測記録の棚から 1 冊抜き出す'];
    $logDesk = ['kind' => 'logbook', 'label' => '[E] 閲覧台の観測記録を開く'];
    $atrium = null;
    $voidRect = null;

    if (area_indoor($area) && !$cab) {
        [$L, $i, $lx, $lz] = ar_locate($seed, $area, $gx, $gz);
        $id = $L['leafOf'][$i];
        $type = $L['type'][$id];
        $edges = $L['deco'][$i] ?? [];
        $up = reg_up_cell($L, $i, $lx, $lz, $area, $gx, $gz, intdiv($h, 7));
        $stairInfo = $L['stair'][$i] ?? null;
        $entry = in_array($i, $L['entries'] ?? [], true);
        $dead = isset($L['dead'][$id]);
        $first = ($L['first'][$id] ?? -1) === $i;
        $lpillar = $L['pillars'][$i] ?? null;
        // 開口が無くなった辺（BFS 前の deco が残っていても、壁なら描かない）
        $edges = array_filter($edges, fn($k, $d) => !$walls[$d], ARRAY_FILTER_USE_BOTH);
    }

    if ($cab) {
        $props[] = 'cab_panel';
        $edges['S'] = 'elev';
        $interact = ['kind' => 'elevator_in', 'label' => '[E] ▲ ボタンを押す'];
        $zone = 'cab';
        $biome = 'cab';
        $lightBad = false;
    } elseif ($gx === 0 && $gz === 1) {
        $props[] = 'floor_plate';
    } elseif ($stairInfo !== null) {
        $zone = 'stairs';       // 2 階へ上がる階段室（置き物なし）
    } elseif ($entry) {
        $zone = $type;          // 階段室の上り口（置き物なし）
    } else {
        switch ($area) {
            case 'library':
                $zone = $type === 'reading' ? 'reading' : 'stacks';
                if ($type === 'stair') {
                    $zone = 'stair';
                    if (l0_leaf_center($L, $id) === $i) {
                        $props[] = 'stairwell';
                    }
                    break;
                }
                if ($type === 'scale') {
                    $zone = $wh >= FOG_TOP_H ? 'scale_high' : 'scale';
                }
                if ($type === 'lib_atrium') {
                    // 吹き抜け室：外周の 1F は壁際に本棚・額縁、吹き抜けの床には閲覧台（観測記録の本）と読書机
                    $zone = 'lib_atrium';
                    $lightOff = $h % 5 === 0;
                    if ($atVoid !== null) {
                        $A = $L['atriums'][$atVoid];
                        $gx0 = $gx - ($lx - $A['x']);
                        $gz0 = $gz - ($lz - $A['z']);
                        $toG = fn(int $k): array => [$gx0 + ($k % REG_R) - $A['x'], $gz0 + intdiv($k, REG_R) - $A['z']];
                        $vs = array_map($toG, $A['voids']);
                        $voidRect = [min(array_column($vs, 0)), min(array_column($vs, 1)), max(array_column($vs, 0)) + 1, max(array_column($vs, 1)) + 1];
                        $lightOff = true;   // 吹き抜けの天井（26m）には照明を付けない
                        if ($A['voids'][0] === $i) {
                            // 吹き抜けの 1 マス目が上の層（3F〜8F）をまとめて描く
                            $atrium = ['x' => $gx0, 'z' => $gz0, 'w' => $A['w'], 'd' => $A['d'], 'voids' => $vs,
                                'shaft' => array_map($toG, $A['shaft']), 'base' => LIB_LAYER_BASE, 'step' => LIB_LAYER_STEP,
                                'levels' => LIB_LAYERS, 'top' => LIB_ATRIUM_TOP];
                            $props[] = 'log_desk';
                            $interact = $logDesk;
                        } elseif ($r < 60) {
                            $props[] = 'reading_desk';
                            $interact = $book;
                        }
                    } elseif ($anyWall) {
                        if ($r < 22) {
                            $props[] = 'shelf_book';
                            $interact = $shelfBook;
                        } elseif ($r < 40) {
                            $props[] = 'painting';
                        } elseif ($r < 52) {
                            $props[] = 'open_book';
                            $interact = $floorBook;
                        }
                    }
                    break;
                }
                if ($gx === 1 && $gz === 0) {
                    $props[] = 'log_desk';   // 開始の部屋の閲覧台：他のテスターの観測記録
                    $interact = $logDesk;
                } elseif ($gx === 0 && $gz === 2) {
                    $props[] = 'own_log';
                    $interact = ['kind' => 'ownlog', 'label' => '[E] 机の上の記録本を開く'];
                } elseif ($dead) {
                    // 行き止まりの小部屋：棚と額縁だけ
                    if ($anyWall) {
                        if ($r < 35) {
                            $props[] = 'shelf_book';
                            $interact = $shelfBook;
                        } elseif ($r < 45 && !$nearSpawn) {
                            $props[] = 'log_shelf';
                            $interact = $logBook;
                        } elseif ($r < 85) {
                            $props[] = 'painting';
                        }
                    }
                } elseif ($anyWall) {
                    if ($r < ($type === 'reading' ? 22 : 16)) {
                        $props[] = 'shelf_book';
                        $interact = $shelfBook;
                    } elseif ($r < 19 && !$nearSpawn) {
                        $props[] = 'log_shelf';
                        $interact = $logBook;
                    } elseif ($r < 34 && $wh < FOG_TOP_H) {
                        $props[] = 'painting';
                    }
                } else {
                    $desk = $type === 'reading' ? 20 : 6;
                    if ($r < $desk) {
                        $props[] = 'reading_desk';
                        $interact = $book;
                    } elseif ($r < $desk + 2 && !$nearSpawn) {
                        $props[] = 'floor_hole';
                    } elseif ($r < $desk + 14 && $wh < FOG_TOP_H) {
                        $props[] = 'open_book';   // 床に開いたまま落ちている本（[E] で拾って読む）
                        $interact = $floorBook;
                    } elseif ($r < $desk + 18) {
                        $props[] = 'chair';
                    } elseif ($r < $desk + 40 && $type !== 'aisle' && $type !== 'scale' && !$nearSpawn) {
                        $props[] = 'shelf_free';  // 部屋の中に自立する両面の本棚（[E] で 1 冊抜き出す）
                        $interact = $shelfBook;
                    }
                }
                $lightOff = $h % 5 === 0;   // 図書館の高い天井は白い霧にしない（暗い木の天井と照明）
                break;

            case 'pool':
                $pz = pool_zone($seed, $gx, $gz);
                if ($pz === 'reservoir') {
                    $zone = 'reservoir';
                    $biome = 'reservoir';
                    if ($r < 28 && !$nearSpawn) {
                        $props[] = 'pillar';
                        $pillar = [165 + ($h % 4) * 15, ($h % 41) - 20, (intdiv($h, 41) % 41) - 20];
                    }
                    $lightOff = $h % 3 !== 0;
                    $edges = [];
                } elseif ($pz === 'transition') {
                    // 移行帯：タイルとコンクリートの区画が混ざり、巨大な柱が立ち始める
                    $zone = 'transition';
                    $biome = intdiv($h, 100) % 100 < 50 ? 'reservoir' : 'pool';
                    if ($r < 34 && !$nearSpawn) {
                        $props[] = 'pillar';
                        $pillar = [150 + ($h % 4) * 15, ($h % 31) - 15, (intdiv($h, 31) % 31) - 15];
                    }
                    $lightOff = $h % 2 === 0;
                    $edges = array_filter($edges, fn($k) => $k === 'arch');
                } else {
                    $zone = $type;
                    if ($lpillar !== null) {
                        $props[] = 'pillar';
                        $pillar = $lpillar;
                    } elseif ($dead && $anyWall) {
                        $props[] = $r < 40 ? 'pool_ladder' : ($r < 60 ? 'pool_float' : null);
                    } elseif ($r < 6) {
                        $props[] = 'pool_float';
                    } elseif ($anyWall && $r < 13) {
                        $props[] = 'pool_ladder';
                    }
                    $props = array_values(array_filter($props));
                }
                break;

            case 'hospital':
                $zone = $type === 'corr' ? 'corridor' : $type;
                if ($lpillar !== null) {
                    $props[] = 'pillar';
                    $pillar = $lpillar;
                } elseif ($type === 'waiting' || $type === 'hall') {
                    if ($first && $anyWall) {
                        $props[] = 'reception';
                    } elseif (!$anyWall && $r < 26) {
                        $props[] = 'bench_long';
                    } elseif ($anyWall && $r < 12) {
                        $props[] = 'board';
                    } elseif ($anyWall && $corner && $r < 22) {
                        $props[] = 'plant';
                    } elseif ($anyWall && $r < 30) {
                        $props[] = 'bench_long';
                    } elseif ($anyWall && $r < 42) {
                        $props[] = 'painting';
                    } elseif (!$anyWall && $r < 36) {
                        $props[] = 'open_book';
                        $interact = $floorBook;
                    }
                } elseif ($type === 'exam') {
                    if ($anyWall) {
                        $props[] = $r < 28 ? 'bed_med' : ($r < 46 ? 'desk_monitor' : ($r < 60 ? 'cabinet' : ($r < 72 ? 'iv_stand' : ($r < 80 ? 'board' : null))));
                    }
                } elseif ($type === 'ward') {
                    if ($anyWall) {
                        $props[] = $r < 55 ? 'bed_med' : ($r < 75 ? 'iv_stand' : ($r < 82 ? 'cabinet' : null));
                    } elseif ($r < 20) {
                        $props[] = 'iv_stand';
                    }
                } else {
                    // 長い細廊下
                    if ($anyWall && $r < 18) {
                        $props[] = 'painting';
                    } elseif ($anyWall && $r < 24) {
                        $props[] = 'board';
                    } elseif ($anyWall && $r < 28) {
                        $props[] = 'bench_long';
                    } elseif ($r < 31 && !$nearSpawn) {
                        $props[] = 'floor_hole';
                    } elseif ($r < 34) {
                        $props[] = 'door_free';
                        $interact = ['kind' => 'door', 'label' => '[E] 扉を開ける'];
                    } elseif ($r < 42) {
                        $props[] = 'open_book';
                        $interact = $floorBook;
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

    $fogTop = $wh >= FOG_TOP_H && $area !== 'library';
    // 7 API の画像・本を置かない：プール＋地下貯水池・屋外エリア・天井の無い（白い霧の）区画（vis_props_allowed）
    $noVisual = $cab || !vis_props_allowed($area, $info['outdoor'], $fogTop);
    if ($noVisual) {
        if (in_array('open_book', $props, true) && ($interact['kind'] ?? '') === 'book') {
            $interact = null;
        }
        $props = vis_strip($props);
    }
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
        // 7 API の画像・本を置かない：屋外・プールと貯水池（2 階も含む）・天井の無い（白い霧の）区画
        'noVisual'  => $noVisual,
        // 図書館の吹き抜け：voidRect は吹き抜けのマスの範囲 [gx0, gz0, gx1, gz1)（柱を立てる）。atrium は上の層を描く 1 マス目だけ
        'voidRect'  => $voidRect,
        'atrium'    => $atrium,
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
        // 2 階（棟の中だけ）：階段室は {kind: shaft}、それ以外は 2 階のセルの完全なデータ（kind: floor）
        'up'        => $up,
        'stair'     => $stairInfo === null ? null : ['dir' => $stairInfo[0], 'part' => $stairInfo[1]],
    ];
}
