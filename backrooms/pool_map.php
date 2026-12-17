<?php
declare(strict_types=1);

/**
 * プール＋地下貯水池（pool エリア）の有限マップ。シードごとに 1 枚を生成してメモ化する。
 *
 * - 部屋 13〜15：プール側（南。開始の部屋・スライダーの吹き抜けホールを含む）と地下貯水池側（北）。部屋は最大 3×4
 * - 部屋どうしは幅 1 マスの通路だけでつなぐ：プール側は重み付き A* の狭路（タイル）、貯水池側はコンクリートのキャットウォーク
 * - プール側の部屋から貯水池側の部屋へ、緩やかに湾曲した移行水路（浅瀬）を 1 本。cisternFactor（cf）は水路に沿って 0.0 → 1.0
 * - 床の高さ（cm、水面 waterY = 0 固定）：乾いたデッキ +35／浅瀬 -30／深水 -125／排水縦穴 -900（落ちると別エリアへ）
 *   上れる段差は 100cm まで（デッキ⇔浅瀬 65・浅瀬⇔深水 95）。深水はデッキと隣り合わない
 * - スライダーの吹き抜けホール（3×4）：階段で 2F の連絡橋へ。橋から湾曲スライダー（ホールの深水プールへ着水）と、
 *   暗闇のドロップスライダー（地下の管を抜けて貯水池の部屋の深水へ着水）。頭上は 3F〜6F の回廊と天窓
 * - 貯水池の部屋：天井 18m、3F〜6F の高さに巨大なコンクリートの梁。1 部屋に排水縦穴
 * - 生成後に 4 連結の到達性（開始 → 全部屋・出口、全マス → 開始）を検査し、満たさなければ作り直す
 * - 画像 API（絵画・本・額縁）は置かない
 */

const POOL_DECK = 35;
const POOL_SHALLOW = -30;
const POOL_DEEP = -125;
const POOL_DRAIN = -900;
const POOL_CLIMB = 100;            // 上れる段差（app.js の POOL_CLIMB と揃える）
const POOL_ROOM_H = 420;
const POOL_BIG_H = 620;            // 大きなプールの部屋の天井
const POOL_CORR_H = 300;
const POOL_CHANNEL_H = 380;
const POOL_HALL_TOP = 2000;        // 吹き抜けホールの天窓
const POOL_CIST_TOP = 1800;        // 貯水池の天井
const POOL_LAYER_BASE = 720;       // 3F の床（以降 330 ごとに 4F・5F・6F）
const POOL_LAYER_STEP = 330;
const POOL_LAYERS = 4;
const POOL_BRIDGE_CEIL = 340;      // 2F の橋の下（1F）の天井

function pool_rng(int $seed, int $try): Closure
{
    $s = (coord_hash($seed, 911 + $try, 37, 77) | 1) & 0xffffffff;
    return function (int $n) use (&$s): int {
        $s ^= ($s << 13) & 0xffffffff;
        $s ^= $s >> 17;
        $s ^= ($s << 5) & 0xffffffff;
        $s &= 0xffffffff;
        return $n > 0 ? $s % $n : 0;
    };
}

function pool_map(int $seed): array
{
    static $memo = [];
    if (isset($memo[$seed])) {
        return $memo[$seed];
    }
    if (count($memo) > 8) {
        $memo = [];
    }
    $M = null;
    for ($try = 0; $try < 60 && $M === null; $try++) {
        $M = pool_try($seed, $try);
    }
    return $memo[$seed] = $M ?? pool_try($seed, -1, true);
}

/** 1 回分の生成。条件（部屋の配置・通路・到達性）を満たさなければ null */
function pool_try(int $seed, int $try, bool $force = false): ?array
{
    $rnd = pool_rng($seed, $try);
    $D = ['N' => [0, -1], 'S' => [0, 1], 'W' => [-1, 0], 'E' => [1, 0]];
    $OPP = ['N' => 'S', 'S' => 'N', 'W' => 'E', 'E' => 'W'];
    $k = fn(int $x, int $z): string => "$x,$z";
    $cab = [0, -1];

    // ---- 部屋の配置 ----
    $rooms = [];
    $occ = [];   // "x,z" => 部屋番号
    $fits = function (int $x, int $z, int $w, int $d, array $box) use (&$rooms, $cab): bool {
        if ($x < $box[0] || $z < $box[1] || $x + $w - 1 > $box[2] || $z + $d - 1 > $box[3]) {
            return false;
        }
        if ($cab[0] >= $x - 1 && $cab[0] <= $x + $w && $cab[1] >= $z - 1 && $cab[1] <= $z + $d && !($x === -1 && $z === 0)) {
            return false;
        }
        foreach ($rooms as $r) {
            if ($x - 1 <= $r['x'] + $r['w'] && $r['x'] - 1 <= $x + $w && $z - 1 <= $r['z'] + $r['d'] && $r['z'] - 1 <= $z + $d) {
                return false;   // 1 マス以上の隙間（通路が通る）
            }
        }
        return true;
    };
    $add = function (array $r) use (&$rooms, &$occ): int {
        $id = count($rooms);
        $r['id'] = $id;
        $rooms[] = $r;
        for ($zz = $r['z']; $zz < $r['z'] + $r['d']; $zz++) {
            for ($xx = $r['x']; $xx < $r['x'] + $r['w']; $xx++) {
                $occ["$xx,$zz"] = $id;
            }
        }
        return $id;
    };
    $POOL_BOX = [-13, 0, 13, 15];
    $CIST_BOX = [-13, -26, 13, -12];

    $add(['type' => 'start', 'reg' => 'pool', 'x' => -1, 'z' => 0, 'w' => 3, 'd' => 3]);
    // スライダーの吹き抜けホール（3×4）：北寄り
    $hall = null;
    for ($t = 0; $t < 60 && $hall === null; $t++) {
        $hx = $rnd(2) ? -11 + $rnd(7) : 3 + $rnd(7);
        $hz = $rnd(3);
        if ($fits($hx, $hz, 3, 4, $POOL_BOX)) {
            $hall = $add(['type' => 'hall', 'reg' => 'pool', 'x' => $hx, 'z' => $hz, 'w' => 3, 'd' => 4]);
        }
    }
    if ($hall === null) {
        return null;
    }
    $H = $rooms[$hall];
    // ドロップスライダーの着水先：ホールの真北の貯水池の部屋
    $land = null;
    for ($t = 0; $t < 60 && $land === null; $t++) {
        $w = 3;
        $d = 3 + $rnd(2);
        $x = $H['x'] + 1 - $rnd(3);
        $z = -12 - $d + 1;
        if ($fits($x, $z, $w, $d, $CIST_BOX)) {
            $land = $add(['type' => 'cistern', 'reg' => 'cist', 'x' => $x, 'z' => $z, 'w' => $w, 'd' => $d]);
        }
    }
    if ($land === null) {
        return null;
    }
    // 大きなプールの部屋（5〜6 × 4〜5 マス、天井 6.2m）：1〜2 部屋。中央は深水、縁は浅瀬。1 つ目に「底の見えない穴」へのスライダー
    $nBig = 1 + $rnd(2);
    for ($b = 0; $b < $nBig; $b++) {
        for ($t = 0; $t < 160; $t++) {
            $w = 5 + $rnd(2);
            $d = 4 + $rnd(2);
            if ($rnd(2)) {
                [$w, $d] = [$d, $w];
            }
            $x = $POOL_BOX[0] + $rnd($POOL_BOX[2] - $POOL_BOX[0] - $w + 2);
            $z = $POOL_BOX[1] + $rnd($POOL_BOX[3] - $POOL_BOX[1] - $d + 2);
            if ($fits($x, $z, $w, $d, $POOL_BOX)) {
                $add(['type' => 'pool_big', 'reg' => 'pool', 'x' => $x, 'z' => $z, 'w' => $w, 'd' => $d]);
                break;
            }
        }
    }
    $bigRooms = array_values(array_filter($rooms, fn($r) => $r['type'] === 'pool_big'));
    if (!$bigRooms) {
        return null;
    }
    $total = 13 + $rnd(3) + count($bigRooms);
    $nCist = 5 + $rnd(2);
    $nPool = $total - $nCist;
    $place = function (string $reg, int $want) use (&$rooms, $rnd, $fits, $add, $POOL_BOX, $CIST_BOX): bool {
        $box = $reg === 'pool' ? $POOL_BOX : $CIST_BOX;
        $have = count(array_filter($rooms, fn($r) => $r['reg'] === $reg));
        for ($t = 0; $t < 600 && $have < $want; $t++) {
            $w = 2 + $rnd(2);
            $d = 2 + $rnd(3);
            if ($w * $d < 4 || $w * $d > 12) {
                continue;
            }
            if ($rnd(2)) {
                [$w, $d] = [$d, $w];
            }
            $x = $box[0] + $rnd($box[2] - $box[0] - $w + 2);
            $z = $box[1] + $rnd($box[3] - $box[1] - $d + 2);
            if (!$fits($x, $z, $w, $d, $box)) {
                continue;
            }
            $type = $reg === 'cist' ? 'cistern' : (min($w, $d) >= 3 && $rnd(100) < 60 ? 'pool_deep' : 'pool_shallow');
            $add(['type' => $type, 'reg' => $reg, 'x' => $x, 'z' => $z, 'w' => $w, 'd' => $d]);
            $have++;
        }
        return $have === $want;
    };
    if (!$place('pool', $nPool) || !$place('cist', $nCist)) {
        return null;
    }

    // ---- マスの表：kind（room / corr / catwalk / channel / cab）・開いている辺 ----
    $C = [];
    foreach ($rooms as $r) {
        for ($zz = $r['z']; $zz < $r['z'] + $r['d']; $zz++) {
            for ($xx = $r['x']; $xx < $r['x'] + $r['w']; $xx++) {
                $C["$xx,$zz"] = ['x' => $xx, 'z' => $zz, 'kind' => 'room', 'room' => $r['id'], 'open' => [], 'edges' => [], 'cf' => $r['reg'] === 'cist' ? 1.0 : 0.0];
            }
        }
    }
    $C['0,-1'] = ['x' => 0, 'z' => -1, 'kind' => 'cab', 'room' => -1, 'open' => ['S' => true], 'edges' => [], 'cf' => 0.0];
    $C['0,0']['open']['N'] = true;
    $link = function (int $x, int $z, string $dir) use (&$C, $D, $OPP): void {
        [$dx, $dz] = $D[$dir];
        $C["$x,$z"]['open'][$dir] = true;
        $C[($x + $dx) . ',' . ($z + $dz)]['open'][$OPP[$dir]] = true;
    };
    // 部屋の中は全部つながっている
    foreach ($C as $key => $c) {
        if ($c['kind'] !== 'room') {
            continue;
        }
        foreach ($D as $dir => [$dx, $dz]) {
            $n = $C[($c['x'] + $dx) . ',' . ($c['z'] + $dz)] ?? null;
            if ($n && $n['kind'] === 'room' && $n['room'] === $c['room']) {
                $C[$key]['open'][$dir] = true;
            }
        }
    }
    // 出入口にできる部屋のマス：ホールは南西の上り口だけ。開始の部屋は北の列（かごの側）を除く
    $doorable = function (array $r, int $x, int $z): bool {
        if ($r['type'] === 'hall') {
            return $x === $r['x'] && $z === $r['z'] + 3;
        }
        if ($r['type'] === 'start' && $z === $r['z']) {
            return false;
        }
        return $x === $r['x'] || $x === $r['x'] + $r['w'] - 1 || $z === $r['z'] || $z === $r['z'] + $r['d'] - 1;
    };
    $doors = [];   // "x,z" => true（部屋の出入口のマス：デッキにする）

    // ---- 湾曲移行水路：北端のプールの部屋 → 南端の貯水池の部屋 ----
    $cands = array_values(array_filter($rooms, fn($r) => $r['reg'] === 'pool' && $r['type'] !== 'start' && $r['type'] !== 'hall'));
    usort($cands, fn($a, $b) => [$a['z'], abs($a['x'] + 1)] <=> [$b['z'], abs($b['x'] + 1)]);
    $cists = array_values(array_filter($rooms, fn($r) => $r['reg'] === 'cist'));
    $channel = null;
    foreach (array_slice($cands, 0, 3) as $o) {
        usort($cists, fn($a, $b) => [-($a['z'] + $a['d']), abs($a['x'] - $o['x'])] <=> [-($b['z'] + $b['d']), abs($b['x'] - $o['x'])]);
        foreach (array_slice($cists, 0, 3) as $tg) {
            for ($t = 0; $t < 8 && $channel === null; $t++) {
                $sx = $o['x'] + $rnd($o['w']);
                $sz = $o['z'] - 1;
                $tx = $tg['x'] + $rnd($tg['w']);
                $tz = $tg['z'] + $tg['d'];
                $n = $sz - $tz;
                if ($n < 6) {
                    continue;
                }
                $amp = (2 + $rnd(3)) * ($rnd(2) ? 1 : -1);
                $pts = [];
                for ($i = 0; $i <= $n; $i++) {
                    $f = $i / $n;
                    $pts[] = [(int)round($sx + ($tx - $sx) * $f + $amp * sin(M_PI * $f)), $sz - $i];
                }
                $path = [[$pts[0][0], $pts[0][1]]];
                for ($i = 1; $i <= $n; $i++) {
                    [$px, $pz] = end($path);
                    while ($px !== $pts[$i][0]) {
                        $px += $pts[$i][0] > $px ? 1 : -1;
                        $path[] = [$px, $pz];
                    }
                    $path[] = [$px, $pts[$i][1]];
                }
                // 端の調整：始点は部屋の真上、終点は部屋の真下
                $ok = $path[0][0] === $sx && end($path)[0] >= $tg['x'] && end($path)[0] < $tg['x'] + $tg['w'];
                foreach ($path as [$px, $pz]) {
                    if (isset($C["$px,$pz"]) || abs($px) > 14) {
                        $ok = false;
                        break;
                    }
                }
                if ($ok) {
                    $channel = ['o' => $o['id'], 't' => $tg['id'], 'path' => $path];
                }
            }
            if ($channel) {
                break;
            }
        }
        if ($channel) {
            break;
        }
    }
    if ($channel === null) {
        return null;
    }
    $cp = $channel['path'];
    $cn = count($cp);
    foreach ($cp as $i => [$px, $pz]) {
        $C["$px,$pz"] = ['x' => $px, 'z' => $pz, 'kind' => 'channel', 'room' => -1, 'open' => [], 'edges' => [], 'cf' => round($i / max(1, $cn - 1), 3)];
    }
    $dirTo = function (array $a, array $b) use ($D): string {
        foreach ($D as $dir => [$dx, $dz]) {
            if ($a[0] + $dx === $b[0] && $a[1] + $dz === $b[1]) {
                return $dir;
            }
        }
        return '';
    };
    for ($i = 0; $i < $cn - 1; $i++) {
        $dir = $dirTo($cp[$i], $cp[$i + 1]);
        $link($cp[$i][0], $cp[$i][1], $dir);
        if ($i % 3 === 1) {
            $C[$cp[$i][0] . ',' . $cp[$i][1]]['edges'][$dir] = 'arch_low';   // アーチをくぐる（幅 2.0m・頂部 2.8m。描画は three_world.js の arch_low）
        }
    }
    $link($cp[0][0], $cp[0][1] + 1, 'N');               // 起点の部屋 → 水路
    $doors[$cp[0][0] . ',' . ($cp[0][1] + 1)] = true;
    [$ex, $ez] = end($cp);
    $link($ex, $ez, 'N');                               // 水路 → 貯水池の部屋
    $doors[$ex . ',' . ($ez - 1)] = true;

    // ---- 部屋どうしの通路：最小全域木＋ループ 1 本。重み付き A*（幅 1 マス） ----
    foreach (['pool' => [$POOL_BOX, 'corr'], 'cist' => [$CIST_BOX, 'catwalk']] as $reg => [$box, $kind]) {
        $ids = array_values(array_map(fn($r) => $r['id'], array_filter($rooms, fn($r) => $r['reg'] === $reg)));
        $cen = fn(int $id): array => [$rooms[$id]['x'] + $rooms[$id]['w'] / 2, $rooms[$id]['z'] + $rooms[$id]['d'] / 2];
        $in = [$ids[0] => true];
        $edges = [];
        while (count($in) < count($ids)) {
            $best = null;
            foreach ($ids as $a) {
                if (!isset($in[$a])) {
                    continue;
                }
                foreach ($ids as $b) {
                    if (isset($in[$b])) {
                        continue;
                    }
                    $d = hypot($cen($a)[0] - $cen($b)[0], $cen($a)[1] - $cen($b)[1]);
                    if ($best === null || $d < $best[2]) {
                        $best = [$a, $b, $d];
                    }
                }
            }
            $in[$best[1]] = true;
            $edges[] = [$best[0], $best[1]];
        }
        // ループ：まだ直接つながっていない近い組を 1 つ
        $extra = null;
        foreach ($ids as $a) {
            foreach ($ids as $b) {
                if ($a >= $b || in_array([$a, $b], $edges, true) || in_array([$b, $a], $edges, true)) {
                    continue;
                }
                $d = hypot($cen($a)[0] - $cen($b)[0], $cen($a)[1] - $cen($b)[1]) + $rnd(4);
                if ($extra === null || $d < $extra[2]) {
                    $extra = [$a, $b, $d];
                }
            }
        }
        if ($extra) {
            $edges[] = [$extra[0], $extra[1]];
        }
        $wgt = [];
        foreach ($edges as $ei => [$a, $b]) {
            // 始点：部屋 a の出入口にできるマスの外側の空きマス。終点：部屋 b の同様のマス
            $ends = function (int $id) use ($rooms, $C, $D, $doorable, $box, $kind): array {
                $r = $rooms[$id];
                $out = [];
                for ($zz = $r['z']; $zz < $r['z'] + $r['d']; $zz++) {
                    for ($xx = $r['x']; $xx < $r['x'] + $r['w']; $xx++) {
                        if (!$doorable($r, $xx, $zz)) {
                            continue;
                        }
                        foreach ($D as $dir => [$dx, $dz]) {
                            $nx = $xx + $dx;
                            $nz = $zz + $dz;
                            $n = $C["$nx,$nz"] ?? null;
                            if ($nx < $box[0] - 1 || $nx > $box[2] + 1 || $nz < $box[1] - 1 || $nz > $box[3] + 1) {
                                continue;
                            }
                            if ($n === null || $n['kind'] === $kind) {
                                $out["$nx,$nz"][] = [$xx, $zz, $dir];
                            }
                        }
                    }
                }
                return $out;
            };
            $A = $ends($a);
            $B = $ends($b);
            // A*（ヒューリスティック：b の中心までのマンハッタン距離）
            $bc = $cen($b);
            $open = new SplPriorityQueue();
            $g = [];
            $prev = [];
            foreach ($A as $key => $_) {
                $g[$key] = 0;
                [$x0, $z0] = array_map('intval', explode(',', $key));
                $open->insert($key, -(abs($x0 - $bc[0]) + abs($z0 - $bc[1])));
            }
            $goal = null;
            $closed = [];
            while (!$open->isEmpty()) {
                $key = $open->extract();
                if (isset($closed[$key])) {
                    continue;
                }
                $closed[$key] = true;
                if (isset($B[$key])) {
                    $goal = $key;
                    break;
                }
                [$x0, $z0] = array_map('intval', explode(',', $key));
                foreach ($D as [$dx, $dz]) {
                    $nx = $x0 + $dx;
                    $nz = $z0 + $dz;
                    $nk = "$nx,$nz";
                    if ($nx < $box[0] - 1 || $nx > $box[2] + 1 || $nz < $box[1] - 1 || $nz > $box[3] + 1) {
                        continue;
                    }
                    $n = $C[$nk] ?? null;
                    if ($n !== null && $n['kind'] !== $kind) {
                        continue;
                    }
                    $wgt[$nk] ??= 1 + $rnd(4) * 0.35;      // 重み：曲がりくねった狭路にする
                    $cost = $g[$key] + ($n !== null ? 0.45 : $wgt[$nk]);
                    if (!isset($g[$nk]) || $cost < $g[$nk]) {
                        $g[$nk] = $cost;
                        $prev[$nk] = $key;
                        $open->insert($nk, -($cost + abs($nx - $bc[0]) + abs($nz - $bc[1])));
                    }
                }
            }
            if ($goal === null) {
                return null;
            }
            $path = [$goal];
            while (isset($prev[end($path)])) {
                $path[] = $prev[end($path)];
            }
            $path = array_reverse($path);
            foreach ($path as $i => $key) {
                [$px, $pz] = array_map('intval', explode(',', $key));
                if (!isset($C[$key])) {
                    $C[$key] = ['x' => $px, 'z' => $pz, 'kind' => $kind, 'room' => -1, 'open' => [], 'edges' => [], 'cf' => $reg === 'cist' ? 1.0 : 0.0];
                }
                if ($i > 0) {
                    [$qx, $qz] = array_map('intval', explode(',', $path[$i - 1]));
                    $dir = $dirTo([$qx, $qz], [$px, $pz]);
                    $link($qx, $qz, $dir);
                    if (($i + $ei) % 4 === 0 && $kind === 'corr') {
                        $C["$qx,$qz"]['edges'][$dir] = 'arch_low';
                    }
                }
            }
            // 部屋の出入口
            foreach ([[$path[0], $A], [end($path), $B]] as [$key, $E]) {
                [$rx, $rz, $dir] = $E[$key][0];
                $link($rx, $rz, $dir);
                $doors["$rx,$rz"] = true;
            }
        }
    }

    // ---- 床の高さ ----
    $fy = [];
    $hallCell = fn(int $x, int $z): ?array => ($x >= $H['x'] && $x < $H['x'] + 3 && $z >= $H['z'] && $z < $H['z'] + 4) ? [$x - $H['x'], $z - $H['z']] : null;
    foreach ($C as $key => $c) {
        if ($c['kind'] === 'cab') {
            $fy[$key] = 0;
        } elseif ($c['kind'] === 'channel') {
            $fy[$key] = POOL_SHALLOW;
        } elseif ($c['kind'] !== 'room') {
            $fy[$key] = POOL_DECK;
        } elseif (isset($doors[$key])) {
            $fy[$key] = POOL_DECK;
        } else {
            $r = $rooms[$c['room']];
            $fy[$key] = match ($r['type']) {
                'start' => POOL_DECK,
                'hall' => (function () use ($hallCell, $c): int {
                    [$hc, $hr] = $hallCell($c['x'], $c['z']);
                    if ($hc === 0) {
                        return POOL_DECK;               // 階段の列（上り口・階段・踊り場の下）
                    }
                    return $hr === 1 || $hr === 2 ? POOL_DEEP : POOL_SHALLOW;
                })(),
                default => POOL_SHALLOW,
            };
        }
    }
    // 深水：出入口（デッキ）と隣り合わない部屋のマス
    $nearDoor = function (int $x, int $z) use ($D, $doors, $fy): bool {
        foreach ($D as [$dx, $dz]) {
            $nk = ($x + $dx) . ',' . ($z + $dz);
            if (isset($doors[$nk]) || ($fy[$nk] ?? 0) === POOL_DECK) {
                return true;
            }
        }
        return false;
    };
    foreach ($rooms as $r) {
        if (!in_array($r['type'], ['pool_deep', 'pool_shallow', 'cistern', 'pool_big'], true)) {
            continue;
        }
        for ($zz = $r['z']; $zz < $r['z'] + $r['d']; $zz++) {
            for ($xx = $r['x']; $xx < $r['x'] + $r['w']; $xx++) {
                $key = "$xx,$zz";
                if ($fy[$key] !== POOL_SHALLOW || $nearDoor($xx, $zz)) {
                    continue;
                }
                $inner = $xx > $r['x'] && $xx < $r['x'] + $r['w'] - 1 && $zz > $r['z'] && $zz < $r['z'] + $r['d'] - 1;
                $p = match ($r['type']) { 'pool_deep' => 85, 'cistern' => $inner ? 70 : 35, 'pool_big' => $inner ? 100 : 0, default => $inner ? 30 : 0 };
                if ($rnd(100) < $p) {
                    $fy[$key] = POOL_DEEP;
                }
            }
        }
    }
    // ドロップスライダーの着水マス（着水先の部屋で、出入口から離れたマス。深水にする）
    $L = $rooms[$land];
    $landCell = null;
    $bestD = 1e9;
    for ($zz = $L['z']; $zz < $L['z'] + $L['d']; $zz++) {
        for ($xx = $L['x']; $xx < $L['x'] + $L['w']; $xx++) {
            if (isset($doors["$xx,$zz"]) || $nearDoor($xx, $zz)) {
                continue;
            }
            $d = abs($xx - ($H['x'] + 2)) + ($L['z'] + $L['d'] - 1 - $zz) * 0.8;
            if ($d < $bestD) {
                $bestD = $d;
                $landCell = [$xx, $zz];
            }
        }
    }
    if ($landCell === null) {
        return null;
    }
    $fy[$landCell[0] . ',' . $landCell[1]] = POOL_DEEP;
    // 排水縦穴：着水先以外の貯水池の部屋の、出入口でない角のマス（角を抜いても部屋はつながったまま）
    $drain = null;
    $order = array_values(array_filter($rooms, fn($r) => $r['reg'] === 'cist' && $r['id'] !== $land));
    usort($order, fn($a, $b) => $a['z'] <=> $b['z']);
    foreach ($order as $r) {
        foreach ([[$r['x'], $r['z']], [$r['x'] + $r['w'] - 1, $r['z']], [$r['x'], $r['z'] + $r['d'] - 1], [$r['x'] + $r['w'] - 1, $r['z'] + $r['d'] - 1]] as [$xx, $zz]) {
            if (!isset($doors["$xx,$zz"])) {
                $drain = [$xx, $zz];
                break 2;
            }
        }
    }
    if ($drain === null) {
        return null;
    }
    $fy[$drain[0] . ',' . $drain[1]] = POOL_DRAIN;

    // 底の見えない穴（1 つ目の大きな部屋の、内側の深水のいちばん中央のマス）と、縁のスライダーの塔（出入口から離れた浅瀬の縁のマス）
    $BR = $bigRooms[0];
    $holeCell = null;
    $bestD = 1e9;
    for ($zz = $BR['z'] + 1; $zz < $BR['z'] + $BR['d'] - 1; $zz++) {
        for ($xx = $BR['x'] + 1; $xx < $BR['x'] + $BR['w'] - 1; $xx++) {
            if (($fy["$xx,$zz"] ?? 0) !== POOL_DEEP) {
                continue;
            }
            $d = hypot($xx + 0.5 - ($BR['x'] + $BR['w'] / 2), $zz + 0.5 - ($BR['z'] + $BR['d'] / 2));
            if ($d < $bestD) {
                $bestD = $d;
                $holeCell = [$xx, $zz];
            }
        }
    }
    $towerCell = null;
    $bestD = -1;
    for ($zz = $BR['z']; $zz < $BR['z'] + $BR['d']; $zz++) {
        for ($xx = $BR['x']; $xx < $BR['x'] + $BR['w']; $xx++) {
            $edge = $xx === $BR['x'] || $xx === $BR['x'] + $BR['w'] - 1 || $zz === $BR['z'] || $zz === $BR['z'] + $BR['d'] - 1;
            if (!$edge || isset($doors["$xx,$zz"]) || $nearDoor($xx, $zz) || ($fy["$xx,$zz"] ?? 0) !== POOL_SHALLOW || $holeCell === null) {
                continue;
            }
            $dd = 1e9;
            foreach ($doors as $dk => $_) {
                [$ax, $az] = array_map('intval', explode(',', $dk));
                $dd = min($dd, abs($ax - $xx) + abs($az - $zz));
            }
            $score = $dd * 10 - hypot($xx - $holeCell[0], $zz - $holeCell[1]);
            if ($score > $bestD) {
                $bestD = $score;
                $towerCell = [$xx, $zz];
            }
        }
    }
    if ($holeCell === null || $towerCell === null) {
        return null;
    }
    // 開始の部屋の自販機（出入口でない南の角か東西の列）
    $vendCell = null;
    foreach (['1,2', '-1,2', '1,1', '-1,1'] as $vk) {
        if (!isset($doors[$vk])) {
            $vendCell = $vk;
            break;
        }
    }

    // ---- 4 連結の到達性 ----
    $step = function (string $a, string $dir) use ($C, $D, $fy): ?string {
        if (empty($C[$a]['open'][$dir])) {
            return null;
        }
        [$dx, $dz] = $D[$dir];
        $b = ($C[$a]['x'] + $dx) . ',' . ($C[$a]['z'] + $dz);
        if (!isset($C[$b]) || $fy[$a] === POOL_DRAIN) {
            return null;
        }
        return $fy[$b] <= $fy[$a] + POOL_CLIMB ? $b : null;
    };
    $bfs = function (bool $reverse) use ($C, $D, $OPP, $step): array {
        $seen = ['0,0' => true];
        $q = ['0,0'];
        while ($q) {
            $a = array_shift($q);
            foreach ($D as $dir => [$dx, $dz]) {
                if ($reverse) {
                    $b = ($C[$a]['x'] + $dx) . ',' . ($C[$a]['z'] + $dz);
                    if (!isset($C[$b]) || $step($b, $OPP[$dir]) !== $a) {
                        continue;
                    }
                } else {
                    $b = $step($a, $dir);
                }
                if ($b !== null && !isset($seen[$b])) {
                    $seen[$b] = true;
                    $q[] = $b;
                }
            }
        }
        return $seen;
    };
    $fw = $bfs(false);
    $bw = $bfs(true);
    $drainKey = $drain[0] . ',' . $drain[1];
    foreach ($C as $key => $c) {
        if (!isset($fw[$key]) || (!isset($bw[$key]) && $key !== $drainKey)) {
            if (!$force) {
                return null;
            }
        }
    }

    // ---- スライダーの経路（m、ワールド座標） ----
    $S = WORLD_CELL_SIZE / 100;
    $hx = $H['x'];
    $hz = $H['z'];
    // 1) 湾曲スライダー：橋（col1）の南寄り 3.85m から南へ滑り出し、深水プールの中心の周りを 1.25 周の螺旋で下りて、深水へ着水
    $cX = ($hx + 2) * $S;
    $cZ = ($hz + 2) * $S;
    $curve = [];
    $nIn = 8;
    for ($i = 0; $i < $nIn; $i++) {
        $f = $i / $nIn;
        $curve[] = [round($cX - 1.7, 3), round(3.85 - 0.95 * $f, 3), round($cZ - 3.95 + 3.95 * $f, 3)];
    }
    $nSp = 46;
    for ($i = 0; $i <= $nSp; $i++) {
        $f = $i / $nSp;
        $ang = M_PI - 2.5 * M_PI * $f;
        $rad = 1.7 - 0.6 * $f;
        $curve[] = [round($cX + cos($ang) * $rad, 3), round(2.9 - 2.45 * $f, 3), round($cZ + sin($ang) * $rad, 3)];
    }
    [$px, , $pz] = $curve[count($curve) - 1];
    [$qx, , $qz] = $curve[count($curve) - 2];
    $tl = hypot($px - $qx, $pz - $qz) ?: 1;
    $curve[] = [round($px + ($px - $qx) / $tl * 1.2, 3), 0.3, round($pz + ($pz - $qz) / $tl * 1.2, 3)];
    // 2) 暗闇のドロップスライダー：橋（col2）から北の壁の管へ → 一気に落ちて地下の管 → 着水先の部屋の南の壁から深水へ
    [$lx, $lz] = $landCell;
    $sx = ($hx + 2.5) * $S;
    $tx = ($lx + 0.5) * $S;
    $z0 = $hz * $S + 1.1;
    $zWall = ($L['z'] + $L['d']) * $S;      // 着水先の部屋の南の壁
    $zEnd = ($lz + 0.5) * $S;
    $drop = [];
    $len = $z0 - $zWall;
    $nD = max(20, (int)ceil($len / 0.55));
    for ($i = 0; $i <= $nD; $i++) {
        $f = $i / $nD;
        $z = $z0 - $len * $f;
        $xx = $sx + ($tx - $sx) * (0.5 - 0.5 * cos(M_PI * min(1, max(0, ($f - 0.25) / 0.6))));
        $y = $f < 0.16 ? 3.85 - 2.45 * sin(M_PI / 2 * $f / 0.16) : 1.4 - 0.3 * ($f - 0.16) / 0.84;
        $drop[] = [round($xx, 3), round($y, 3), round($z, 3)];
    }
    $nE = 6;
    for ($i = 1; $i <= $nE; $i++) {
        $f = $i / $nE;
        $drop[] = [round($tx, 3), round(1.1 - 0.85 * $f * $f, 3), round($zWall - ($zWall - $zEnd) * $f, 3)];
    }
    // 3) 底の見えない穴へのスライダー：縁の塔（滑り出し 1.75m）から穴のまわりを 0.85 周、下りながら回り込み、
    //    水面を割って穴の中心へまっすぐ落ちる（終点で暗転して別エリアへ）
    $hX = ($holeCell[0] + 0.5) * $S;
    $hZ = ($holeCell[1] + 0.5) * $S;
    $tX = ($towerCell[0] + 0.5) * $S;
    $tZ = ($towerCell[1] + 0.5) * $S;
    $a0 = atan2($tZ - $hZ, $tX - $hX);
    $r0 = max(1.6, hypot($tX - $hX, $tZ - $hZ) - 0.2);
    $void = [];
    $nV = 40;
    for ($i = 0; $i <= $nV; $i++) {
        $f = $i / $nV;
        $ang = $a0 + 1.7 * M_PI * $f;
        $rad = $r0 + (0.55 - $r0) * $f;
        $void[] = [round($hX + cos($ang) * $rad, 3), round(1.75 - 1.45 * $f, 3), round($hZ + sin($ang) * $rad, 3)];
    }
    foreach ([-0.4, -1.3, -2.6, -4.2] as $k => $yy) {
        $void[] = [round($hX + cos($a0 + 1.7 * M_PI) * 0.4 * (1 - ($k + 1) / 4), 3), $yy, round($hZ + sin($a0 + 1.7 * M_PI) * 0.4 * (1 - ($k + 1) / 4), 3)];
    }

    return [
        'rooms' => $rooms, 'cells' => $C, 'fy' => $fy, 'doors' => $doors, 'hall' => $hall, 'land' => $land,
        'landCell' => $landCell, 'drain' => $drain, 'channel' => $channel, 'curve' => $curve, 'drop' => $drop,
        'void' => $void, 'holeCell' => $holeCell, 'towerCell' => $towerCell, 'vendCell' => $vendCell,
        'reachAll' => count($fw) === count($C), 'try' => $try,
    ];
}

/** (gx,gz) のマス（マップの外は null） */
function pool_map_cell(int $seed, int $gx, int $gz): ?array
{
    return pool_map($seed)['cells']["$gx,$gz"] ?? null;
}

function pool_wall(int $seed, int $gx, int $gz, string $dir): bool
{
    $c = pool_map_cell($seed, $gx, $gz);
    return $c === null || empty($c['open'][$dir]);
}

function pool_height(int $seed, int $gx, int $gz): int
{
    $M = pool_map($seed);
    $c = $M['cells']["$gx,$gz"] ?? null;
    if ($c === null) {
        return POOL_ROOM_H;
    }
    return match ($c['kind']) {
        'cab' => 260,
        'corr' => POOL_CORR_H,
        'catwalk' => POOL_CORR_H + 60,
        'channel' => POOL_CHANNEL_H,
        default => (function () use ($M, $c): int {
            $r = $M['rooms'][$c['room']];
            if ($r['type'] === 'hall') {
                return $c['z'] === $r['z'] ? POOL_BRIDGE_CEIL : POOL_HALL_TOP;
            }
            if ($r['type'] === 'pool_big') {
                return POOL_BIG_H;
            }
            return $r['reg'] === 'cist' ? POOL_CIST_TOP : POOL_ROOM_H;
        })(),
    };
}

/** プール＋地下貯水池のセル（クライアントに渡す完全なデータ）。かごは呼び出し側（areas.php）が作る */
function pool_generate_cell(int $seed, int $gx, int $gz): ?array
{
    $M = pool_map($seed);
    $key = "$gx,$gz";
    $c = $M['cells'][$key] ?? null;
    if ($c === null) {
        return null;
    }
    $D = ['N' => [0, -1], 'S' => [0, 1], 'W' => [-1, 0], 'E' => [1, 0]];
    $walls = [];
    foreach ($D as $dir => $_) {
        $walls[$dir] = empty($c['open'][$dir]);
    }
    $wh = pool_height($seed, $gx, $gz);
    $fy = $M['fy'][$key];
    $room = $c['room'] >= 0 ? $M['rooms'][$c['room']] : null;
    $type = $room['type'] ?? $c['kind'];
    // 天井の段差：同じ部屋の中（ホールの橋の下など）には垂れ壁を下ろさない
    $steps = [];
    foreach ($D as $dir => [$dx, $dz]) {
        if ($walls[$dir]) {
            continue;
        }
        $n = $M['cells'][($gx + $dx) . ',' . ($gz + $dz)] ?? null;
        if ($n === null || ($n['room'] >= 0 && $n['room'] === $c['room'])) {
            continue;
        }
        $nh = pool_height($seed, $gx + $dx, $gz + $dz);
        if ($nh < $wh) {
            $steps[$dir] = $nh;
        }
    }
    $h = coord_hash($seed, $gx, $gz, 4242);
    $r = $h % 100;
    $cf = (float)$c['cf'];
    $wallDirs = array_keys(array_filter($walls));
    $props = [];
    $pillar = null;
    $interact = null;
    $up = null;
    $stair = null;
    $extra = [];
    $lightOff = false;
    $lampY = null;
    $isDoor = isset($M['doors'][$key]);
    $zone = match ($c['kind']) { 'corr' => 'pool_corr', 'catwalk' => 'catwalk', 'channel' => 'channel', default => $type };

    if ($gx === 0 && $gz === 1) {
        $props[] = 'floor_plate';
    } elseif ($key === $M['vendCell']) {
        // 開始の部屋の自販機（Level 0 と同じ。缶で走れる量が戻る）
        $props[] = 'vending';
        $interact = ['kind' => 'vending', 'label' => '[E] 自販機のボタンを押す'];
    } elseif ($key === $M['towerCell'][0] . ',' . $M['towerCell'][1]) {
        // 底の見えない穴へのスライダーの塔（[E] で滑り出す。終点は穴の中 → 別エリア）
        $props[] = 'slide_tower';
        $extra['slide'] = ['id' => 'void', 'path' => $M['void'], 'at' => $M['void'][0], 'ground' => true];
        $extra['slideMesh'] = [['id' => 'void', 'path' => array_slice($M['void'], 0, count($M['void']) - 3), 'dark' => false]];
    } elseif ($key === $M['holeCell'][0] . ',' . $M['holeCell'][1]) {
        $extra['voidHole'] = [round(($gx + 0.5) * WORLD_CELL_SIZE), round(($gz + 0.5) * WORLD_CELL_SIZE)];
    } elseif ($type === 'hall') {
        [$hc, $hr] = [$gx - $room['x'], $gz - $room['z']];
        $lightOff = $hr !== 0;   // 吹き抜けの照明は skylight を描くマスが置く。橋の下（天井 3.4m）は普通の天井灯
        if ($hc === 0 && ($hr === 1 || $hr === 2)) {
            $stair = ['dir' => 'N', 'part' => $hr === 2 ? 0 : 1];
            $up = ['kind' => 'shaft', 'floorH' => FLOOR_H, 'cap' => (object)($hr === 1 ? ['N' => true] : [])];
        } elseif ($hr === 0) {
            // 2F の連絡橋（踊り場 → 橋）：北は壁、吹き抜け側（南）は手すり
            $uw = ['N' => true, 'S' => false, 'W' => $hc === 0, 'E' => $hc === 2];
            $up = [
                'kind' => 'floor', 'floorH' => FLOOR_H, 'gx' => $gx, 'gz' => $gz, 'area' => 'pool', 'biome' => 'pool',
                'outdoor' => false, 'wallH' => POOL_HALL_TOP - FLOOR_H, 'water' => false, 'zone' => 'bridge', 'fogTop' => false,
                'noVisual' => true, 'isRoom' => true, 'pillar' => null, 'headers' => [], 'guide' => null, 'walls' => $uw,
                'steps' => (object)[], 'edges' => (object)[], 'rail' => (object)($hc === 0 ? [] : ['S' => $hc === 1 ? [-0.62, 0.62] : true]), 'silent' => false,
                'props' => [], 'interact' => null, 'lightBad' => false, 'lightOff' => true, 'floorY' => 0, 'skyOpen' => true,
            ];
            if ($hc === 1) {
                $extra['slide'] = ['id' => 'curve', 'path' => $M['curve'], 'at' => $M['curve'][0]];
            } elseif ($hc === 2) {
                // tube：管の中を滑る点の数（それより先は貯水池の部屋の中を水面へ落ちる）
                $extra['slide'] = ['id' => 'drop', 'path' => $M['drop'], 'at' => $M['drop'][0], 'tube' => count($M['drop']) - 6];
            }
        } elseif ($hc === 1 && $hr === 2) {
            // ホールの描画の起点：3F〜6F の回廊・天窓・2 本のスライダーの見える部分
            $extra['skylight'] = ['x' => $room['x'], 'z' => $room['z'], 'w' => 3, 'd' => 4, 'base' => POOL_LAYER_BASE,
                'step' => POOL_LAYER_STEP, 'levels' => POOL_LAYERS, 'top' => POOL_HALL_TOP];
            $extra['slideMesh'] = [
                ['id' => 'curve', 'path' => $M['curve'], 'dark' => false],
                ['id' => 'drop', 'path' => array_slice($M['drop'], 0, 4), 'dark' => true],
            ];
        } elseif ($hr === 3 && $hc === 2) {
            $props[] = 'pool_ladder';
        }
    } elseif ($room !== null && $room['reg'] === 'cist') {
        $lightOff = true;
        $lampY = 520;
        if ($gx === $room['x'] && $gz === $room['z']) {
            $extra['beams'] = ['x' => $room['x'], 'z' => $room['z'], 'w' => $room['w'], 'd' => $room['d'], 'base' => POOL_LAYER_BASE,
                'step' => POOL_LAYER_STEP, 'levels' => POOL_LAYERS, 'top' => POOL_CIST_TOP];
        }
        if (($gx + $gz) % 2 === 0) {
            $lightOff = false;   // 吊り下げ灯（暗め）
        }
        if ($key === $M['landCell'][0] . ',' . $M['landCell'][1]) {
            // 管の出口：着水先の部屋の南の壁まで（その先は空中を水面へ）
            $extra['slideMesh'] = [['id' => 'drop', 'path' => array_slice($M['drop'], count($M['drop']) - 11, 5), 'dark' => true]];
            $extra['slideLand'] = true;
        } elseif ($fy === POOL_DRAIN) {
            $extra['drain'] = true;
            $props[] = 'drain_shaft';
        } elseif (!$isDoor && $r < 40) {
            $props[] = 'pillar';
            $pillar = [150 + ($h % 3) * 20, ($h % 31) - 15, (intdiv($h, 31) % 31) - 15];
        } elseif ($wallDirs && $r < 58) {
            $props[] = 'sluice_gate';      // 制水門
        } elseif ($wallDirs && $fy === POOL_DEEP && $r < 75) {
            $props[] = 'sunk_stair';       // 水中に沈んで途切れる階段
        }
    } elseif ($room !== null && $room['reg'] === 'pool' && $type !== 'start') {
        if ($fy === POOL_DEEP && $wallDirs && $r < 30) {
            $props[] = 'sunk_stair';
        } elseif ($fy < 0 && $wallDirs && $r < 45) {
            $props[] = 'pool_ladder';
        } elseif ($fy < 0 && !$wallDirs && $r < 60) {
            $props[] = 'pool_float';
        } elseif ($fy === POOL_DECK && $wallDirs && $r < 30) {
            $props[] = 'bench_long';
        }
    } elseif ($c['kind'] === 'catwalk') {
        $lightOff = $h % 3 !== 0;
        $lampY = 300;
    } elseif ($c['kind'] === 'channel') {
        $lightOff = $h % 4 === 0 || ($cf > 0.6 && $h % 2 === 0);
    } elseif ($c['kind'] === 'corr') {
        $lightOff = $h % 6 === 0;
    }
    if ($c['kind'] === 'catwalk') {
        $extra['catwalk'] = array_keys(array_filter($c['open']));
    }
    if ($type === 'hall' && $wh === POOL_HALL_TOP) {
        $extra['skyOpen'] = true;   // 天井を描かない（天窓は skylight）
    }
    // 開いた辺の向こうの床の高さ（段差の立ち上がり・中段を描く）
    $nfy = [];
    foreach ($D as $dir => [$dx, $dz]) {
        if (!$walls[$dir]) {
            $nfy[$dir] = $M['fy'][($gx + $dx) . ',' . ($gz + $dz)] ?? 0;
        }
    }
    $extra['nfy'] = (object)$nfy;
    return [
        'gx'        => $gx,
        'gz'        => $gz,
        'area'      => 'pool',
        'biome'     => $cf < 0.5 ? 'pool' : 'reservoir',
        'biomeName' => AREA_INFO['pool']['name'],
        'outdoor'   => false,
        'wallH'     => $wh,
        'water'     => $fy < 0 || $c['kind'] === 'catwalk',
        'isRareHybrid' => false,
        'isRoom'    => $room !== null,
        'isDoorway' => false,
        'zone'      => $zone,
        'fogTop'    => false,
        'noVisual'  => true,
        'voidRect'  => null,
        'atrium'    => null,
        'inRoom'    => false,
        'level'     => 1,
        'depth'     => 0,
        'pillar'    => $pillar,
        'headers'   => [],
        'guide'     => null,
        'walls'     => $walls,
        'steps'     => (object)$steps,
        'edges'     => (object)$c['edges'],
        'silent'    => false,
        'props'     => vis_strip($props),
        'interact'  => $interact,
        'house'     => null,
        'lightBad'  => $h % 11 === 0,
        'lightOff'  => $lightOff,
        'up'        => $up,
        'stair'     => $stair,
        // プール＋地下貯水池だけのキー：床の高さ（cm、水面 0）・cisternFactor・吊り下げ灯の高さ
        'floorY'    => $fy,
        'cf'        => $cf,
        'lampY'     => $lampY,
    ] + $extra;
}
