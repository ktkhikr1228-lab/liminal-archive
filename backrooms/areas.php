<?php
declare(strict_types=1);

require_once __DIR__ . '/pool_map.php';
require_once __DIR__ . '/hospital_map.php';
require_once __DIR__ . '/parking_map.php';
require_once __DIR__ . '/plain_map.php';

/**
 * Level 0（ロビー）以降の遷移先エリア。エレベーター・床の穴・融合体に捕まったときに、ランダムにどれかへ移る。
 *
 * - library   無限図書館：天井の高い閲覧室と、狭い本棚の迷路が切り替わる。2 階建ての棟の 2 階も本棚の部屋と閲覧室。
 *             観測記録の棚、自分の記録本。階段だけの吹き抜け・スケール崩壊（極低天井 → 超高天井）の通路も混じる
 * - pool      プール＋地下貯水池：13〜15 部屋の有限マップ（pool_map.php）。プール側の A* 狭路・貯水池側のキャットウォーク、
 *             湾曲した移行水路（cisternFactor 0→1）、床の高さと水位、2 本のウォータースライダー、2F の連絡橋、排水縦穴
 * - hospital  歪な病院：固定の骨格の完全な左右対称（hospital_map.php）。双子の待合室・アトリウム、80 床のベッドホール、
 *             2F の回廊 → 90° の壁歩きで 3F → 扉の上を歩く廊下 → 180° の天井
 * - parking   深夜の屋外駐車場＋壁の無い混沌の立体駐車場（parking_map.php の有限マップ）：傾いた・交差する・横倒しのスラブ、
 *             スロープの表裏、車 90 台前後、道路の真ん中の信号機・満車 FULL、屋上のエレベーターと C1 風の高架、外周の偽の鏡
 * - plain     明るい独立家屋の通り → ほぼ無限の広大な平野（plain_map.php。旧 dreamcore・culdesac を統合）：
 *             チャンク (0,0) の壁で囲んだ通り（同じ形の家 12 軒・谷底・かご、東の壁の扉 1 か所）、扉の外は 68m のチャンクを
 *             プレイヤーのまわり 5×5 だけ動的に生成する丘陵草原（白い直線の柵・通り抜け家・道路・給水塔・エレベーター・縦穴）
 *
 * 図書館は Level 0 と同じ 24×24 区画の非対称 BSP（layout.php の reg_build）をエリアのパラメータで回す。
 * 部屋と廊下はすべて壁で囲み、1 マス幅の出入口だけでつなぐ。プール＋地下貯水池は pool_map.php、病院は hospital_map.php の有限マップ。
 * 区画の中には 2 階建ての棟（1 階の上に別の間取りの 2 階。壁で囲まれた階段室でつながる）も入る。
 * どのエリアも、セル (0,-1) がエレベーターのかご（南の辺に扉。到着専用で押せない）、(0,1) に階数のプレート。到着・目覚めはセル (0,0) 付近。
 * 壁は「辺」ごとに 1 つの関数（area_edge_wall）で決めるので、隣り合うセルで食い違わない。
 */
// 確定の全 6 エリア＝Level 0（lobby、固定スタート）＋ここの 5 つ
const AREA_IDS = ['library', 'pool', 'hospital', 'parking', 'plain'];
const AREA_INFO = [
    'library'   => ['name' => '無限図書館',           'outdoor' => false, 'wallH' => 620, 'water' => false],
    'pool'      => ['name' => 'プール／地下貯水池',   'outdoor' => false, 'wallH' => 380, 'water' => true],
    'hospital'  => ['name' => '歪な病院',             'outdoor' => false, 'wallH' => 290, 'water' => false],
    'parking'   => ['name' => '深夜の無人駐車場',     'outdoor' => true,  'wallH' => 110, 'water' => false],
    'plain'     => ['name' => '明るい独立家屋の通り', 'outdoor' => true,  'wallH' => 300, 'water' => false],
];
const AR_OX = 12;   // セル (0,0) が区画 (0,0) の lx=12, lz=12 になるようにずらす
const AR_OZ = 12;
const LIB_EXIT_MIN = 8;   // 図書館の異質な本棚（出口）は開始地点からこのマス数（チェビシェフ距離）以上奥だけ
const LIB_TOME_MIN = 6;   // 閲覧台の禁書（もう 1 つの出口）は開始地点からこのマス数以上奥だけ

function area_is_cab(int $gx, int $gz): bool
{
    return $gx === 0 && $gz === -1;
}

function area_indoor(string $area): bool
{
    return $area === 'library' || $area === 'pool' || $area === 'hospital';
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
    if ($area === 'pool') {
        return pool_map_cell($seed, $gx, $gz) !== null;
    }
    if ($area === 'hospital') {
        return hosp_map_cell($seed, $gx, $gz) !== null;
    }
    if ($area === 'parking') {
        return pk_map_cell($seed, $gx, $gz);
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
    if ($area === 'pool') {
        return pool_wall($seed, $gx, $gz, $dir);
    }
    if ($area === 'hospital') {
        return hosp_wall($seed, $gx, $gz, $dir);
    }
    [$L, $i, $lx, $lz] = ar_locate($seed, $area, $gx, $gz);
    $wall = reg_wall($L, $i, $lx, $lz, $gx, $gz, $dir,
        fn(bool $v, int $line, int $pos): bool => reg_boundary_open($seed, $area, $v, $line, $pos, AR_OX, AR_OZ));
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
        return pool_height($seed, $gx, $gz);
    }
    if ($area === 'hospital') {
        return hosp_height($seed, $gx, $gz);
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
    if ($area === 'pool' && !$cab) {
        return pool_generate_cell($seed, $gx, $gz);
    }
    if ($area === 'hospital' && !$cab) {
        return hosp_generate_cell($seed, $gx, $gz);
    }
    if ($area === 'parking' && !$cab) {
        return pk_generate_cell($seed, $gx, $gz);
    }
    if ($area === 'plain' && !$cab) {
        return pl_generate_cell($seed, $gx, $gz);
    }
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
        // 到着のかごは押せない（着いた直後に背後からすぐ次のエリアへ行けないように）。外へ出ると扉が閉じて二度と開かない（app.js の sealArrivalCab）
        $interact = null;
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
                } elseif ($dead && $first && $anyWall && max(abs($gx), abs($gz)) >= LIB_EXIT_MIN) {
                    // 行き止まりの小部屋の奥：異質な本棚（[E] で開くと奥の暗闇へ → 別エリア。捕まる以外の自発的な出口）
                    $props[] = 'odd_shelf';
                    $interact = ['kind' => 'library_exit', 'label' => '[E] 異質な本棚を調べる'];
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
                    if ($r < $desk && !$nearSpawn && max(abs($gx), abs($gz)) >= LIB_TOME_MIN && coord_hash($seed, $gx, $gz, 77) % 4 === 0) {
                        // 閲覧台の禁書：黒い革の本が開いたまま。[E] で開くと白紙のページに吸い込まれて別エリアへ（異質な本棚と並ぶ自発的な出口）
                        $props[] = 'forbidden_desk';
                        $interact = ['kind' => 'library_tome', 'label' => '[E] 黒い革の禁書を開く'];
                    } elseif ($r < $desk) {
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

            // hospital は hospital_map.php（hosp_generate_cell）が組み立てる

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
