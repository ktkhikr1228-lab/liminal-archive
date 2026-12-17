<?php
declare(strict_types=1);

/**
 * plain：明るい独立家屋の通り → ほぼ無限の広大な平野（旧 dreamcore「偽物の青空と芝生」・culdesac「夜の袋小路」を統合）
 *
 * - チャンク 68m 四方（PL_C）。チャンク (cx, cz) は x ∈ [cx·C − C/2, cx·C + C/2)、z も同じ（セル (0,0) が中央付近）
 * - チャンク (0,0)：高い壁（西・北・南は完全に閉じ、東の壁の 1 か所だけ扉 [E]）で囲んだ明るい独立家屋の通り。
 *   同じ形の家 12 軒（隙間をあけて独立、中は Level 0 風の黄色いロビー）、道路の真ん中の深い谷底（落下でワープ）、
 *   エレベーターのかご（セル (0,-1)。areas.php の共通のかご）
 * - それ以外：シード (cx, cz, seed) だけで決まる起伏のある草原。地形・道路・柵はすべて世界座標の関数なので、隣のチャンクと必ず繋がる
 *   - 地形：4.25m 格子（PL_Q）の頂点の高さ。道路の帯は横断方向に水平
 *   - 道路：柵や丘と無関係な、x 一定（南北）・z 一定（東西）の直線。区間ごとに有無が決まり、分岐（T 字）・十字路・行き止まりができる
 *   - 柵：回転した格子の点を結ぶ、ピンと張った白い直線の柵（辺ごとに有無。閉じた区画にならないよう一部の辺だけ）。
 *     切れ目・道路との交差・通り抜け家（柵をまたぐ 2 階建て）で途切れる
 *   - 通り抜け家（柵の辺の中央付近、疎ら）・丘の独立家屋・給水塔／ぽつんと立つエレベーター（丘の上）・縦穴（草原・アスファルト）
 * - 屋外なので 7 API の画像（絵画・額縁・本）は一切置かない
 * 単位は cm。地形の高さは格子の頂点の値を三角形 (00,01,11)／(00,11,10) で補間する（クライアントと同じ）
 */

const PL_C = 6800;
const PL_HALF = 3400;
const PL_Q = 425;
const PL_N = 16;
const PL_WALL_H = 1400;
const PL_ROAD_P = 17000;
const PL_ROAD_W = 850;
const PL_FS = 7600;
const PL_POST = 250;
const PL_GATE = [3400, 275, 575];   // 東の壁の扉（x, z0, z1）

/** 混ぜたハッシュ（32bit） */
function pl_hash(int $seed, int $a, int $b, int $salt): int
{
    $h = (($seed * 0x27d4eb2d) ^ ($a * 0x165667b1) ^ ($b * 0x5bd1e995) ^ ($salt * 0x85ebca77)) & 0xffffffff;
    $h ^= $h >> 15;
    $h = ($h * 0x2c1b3c6d) & 0xffffffff;
    $h ^= $h >> 12;
    $h = ($h * 0x297a2d39) & 0xffffffff;
    $h ^= $h >> 15;
    return $h;
}

function pl_f(int $seed, int $a, int $b, int $salt): float
{
    return pl_hash($seed, $a, $b, $salt) / 4294967296.0;
}

function pl_fdiv(int $a, int $b): int
{
    return (int)floor($a / $b);
}

function pl_noise(int $seed, float $x, float $z, float $s, int $salt): float
{
    $fx = $x / $s;
    $fz = $z / $s;
    $ix = (int)floor($fx);
    $iz = (int)floor($fz);
    $tx = $fx - $ix;
    $tz = $fz - $iz;
    $tx = $tx * $tx * (3 - 2 * $tx);
    $tz = $tz * $tz * (3 - 2 * $tz);
    $a = pl_f($seed, $ix, $iz, $salt);
    $b = pl_f($seed, $ix + 1, $iz, $salt);
    $c = pl_f($seed, $ix, $iz + 1, $salt);
    $d = pl_f($seed, $ix + 1, $iz + 1, $salt);
    $u = $a + ($b - $a) * $tx;
    $v = $c + ($d - $c) * $tx;
    return $u + ($v - $u) * $tz;
}

/** 道路で平らにする前の地形の高さ。壁で囲んだ通り（チャンク (0,0)）のまわりは平らで、離れるほど丘になる */
function pl_raw(int $seed, float $x, float $z): float
{
    $d = max(abs($x), abs($z)) - PL_HALF;
    if ($d <= 0) {
        return 0.0;
    }
    $k = min(1.0, $d / 5200);
    $k = $k * $k * (3 - 2 * $k);
    $h = (pl_noise($seed, $x, $z, 30000, 1) - 0.5) * 2800
       + (pl_noise($seed, $x, $z, 9600, 2) - 0.5) * 1000
       + (pl_noise($seed, $x, $z, 3300, 3) - 0.5) * 160;
    return $h * $k;
}

// ---- 道路（x 一定の南北の道・z 一定の東西の道。帯の端は格子の頂点に揃う） ----
function pl_span(int $v): int
{
    return pl_fdiv($v + PL_HALF, PL_C);
}

function pl_vroad_x(int $seed, int $i): int
{
    return $i * PL_ROAD_P + 8500 + ((pl_hash($seed, $i, 0, 21) % 9) - 4) * PL_Q;
}

function pl_hroad_z(int $seed, int $j): int
{
    if ($j === 0) {
        return 0;   // 東の扉から外へ出ていく道
    }
    return $j * PL_ROAD_P + ((pl_hash($seed, $j, 0, 23) % 9) - 4) * PL_Q;
}

function pl_vspan(int $seed, int $i, int $s): bool
{
    return pl_f($seed, $i, $s, 22) < 0.7;
}

function pl_hspan(int $seed, int $j, int $t): bool
{
    if ($j === 0) {
        return $t >= 1 && ($t <= 2 || pl_f($seed, $j, $t, 24) < 0.7);   // 通りの中と西側には無い。扉の外の 2 チャンクは必ずある
    }
    return pl_f($seed, $j, $t, 24) < 0.7;
}

/** x 一定の道の帯にあるか（頂点：両側の区間のどちらかに道があれば。区画：その区間）。道の中心の x を返す */
function pl_vroad_at(int $seed, int $x, int $z, bool $vertex): ?int
{
    $i0 = pl_fdiv($x - 8500, PL_ROAD_P);
    for ($i = $i0 - 1; $i <= $i0 + 1; $i++) {
        $x0 = pl_vroad_x($seed, $i);
        if ($x < $x0 || $x > $x0 + PL_ROAD_W || (!$vertex && $x >= $x0 + PL_ROAD_W)) {
            continue;
        }
        $ok = $vertex ? (pl_vspan($seed, $i, pl_span($z - 1)) || pl_vspan($seed, $i, pl_span($z + 1))) : pl_vspan($seed, $i, pl_span($z));
        if ($ok) {
            return $x0 + PL_ROAD_W / 2;
        }
    }
    return null;
}

function pl_hroad_at(int $seed, int $x, int $z, bool $vertex): ?int
{
    $j0 = pl_fdiv($z, PL_ROAD_P);
    for ($j = $j0 - 1; $j <= $j0 + 1; $j++) {
        $z0 = pl_hroad_z($seed, $j);
        if ($z < $z0 || $z > $z0 + PL_ROAD_W || (!$vertex && $z >= $z0 + PL_ROAD_W)) {
            continue;
        }
        $ok = $vertex ? (pl_hspan($seed, $j, pl_span($x - 1)) || pl_hspan($seed, $j, pl_span($x + 1))) : pl_hspan($seed, $j, pl_span($x));
        if ($ok) {
            return $z0 + PL_ROAD_W / 2;
        }
    }
    return null;
}

/** 点が道路（＋余白）の上か */
function pl_on_road(int $seed, float $x, float $z, float $pad = 0): bool
{
    foreach ([[0, 0], [$pad, 0], [-$pad, 0], [0, $pad], [0, -$pad]] as [$dx, $dz]) {
        $px = (int)floor($x + $dx);
        $pz = (int)floor($z + $dz);
        if (pl_vroad_at($seed, $px, $pz, false) !== null || pl_hroad_at($seed, $px, $pz, false) !== null) {
            return true;
        }
    }
    return false;
}

/** 格子の頂点の高さ（道の帯は横断方向に水平、十字路は 1 つの高さ） */
function pl_vh(int $seed, int $x, int $z): int
{
    static $memo = [];
    $key = "$seed:$x:$z";
    if (isset($memo[$key])) {
        return $memo[$key];
    }
    if (count($memo) > 60000) {
        $memo = [];
    }
    $vr = pl_vroad_at($seed, $x, $z, true);
    $hr = pl_hroad_at($seed, $x, $z, true);
    if ($vr !== null && $hr !== null) {
        $h = pl_raw($seed, $vr, $hr);
    } elseif ($vr !== null) {
        $h = pl_raw($seed, $vr, $z);
    } elseif ($hr !== null) {
        $h = pl_raw($seed, $x, $hr);
    } else {
        $h = pl_raw($seed, $x, $z);
    }
    return $memo[$key] = (int)round($h);
}

/** 地面の高さ（格子の三角形補間。クライアントの plainGround と同じ） */
function pl_ground(int $seed, float $x, float $z): float
{
    if (max(abs($x), abs($z)) < PL_HALF) {
        return 0.0;
    }
    $gx = (int)floor($x / PL_Q);
    $gz = (int)floor($z / PL_Q);
    $tx = $x / PL_Q - $gx;
    $tz = $z / PL_Q - $gz;
    $h00 = pl_vh($seed, $gx * PL_Q, $gz * PL_Q);
    $h10 = pl_vh($seed, ($gx + 1) * PL_Q, $gz * PL_Q);
    $h01 = pl_vh($seed, $gx * PL_Q, ($gz + 1) * PL_Q);
    $h11 = pl_vh($seed, ($gx + 1) * PL_Q, ($gz + 1) * PL_Q);
    return $tx >= $tz ? $h00 + ($h10 - $h00) * $tx + ($h11 - $h10) * $tz : $h00 + ($h11 - $h01) * $tx + ($h01 - $h00) * $tz;
}

// ---- 柵：回転した格子の点を結ぶ直線 ----
function pl_fangle(int $seed): float
{
    return 0.35 + pl_f($seed, 0, 0, 31) * 0.5;
}

function pl_fpt(int $seed, int $i, int $j): array
{
    $th = pl_fangle($seed);
    $u = $i * PL_FS + (pl_f($seed, $i, $j, 32) - 0.5) * 0.36 * PL_FS;
    $v = $j * PL_FS + (pl_f($seed, $i, $j, 33) - 0.5) * 0.36 * PL_FS;
    return [$u * cos($th) - $v * sin($th), $u * sin($th) + $v * cos($th)];
}

/** 線分 p0→p1 が矩形 [x0,z0,x1,z1] の中にある t の区間（Liang–Barsky）。無ければ null */
function pl_clip(array $p0, array $p1, array $r): ?array
{
    $t0 = 0.0;
    $t1 = 1.0;
    $dx = $p1[0] - $p0[0];
    $dz = $p1[1] - $p0[1];
    foreach ([[-$dx, $p0[0] - $r[0]], [$dx, $r[2] - $p0[0]], [-$dz, $p0[1] - $r[1]], [$dz, $r[3] - $p0[1]]] as [$p, $q]) {
        if (abs($p) < 1e-9) {
            if ($q < 0) {
                return null;
            }
            continue;
        }
        $t = $q / $p;
        if ($p < 0) {
            $t0 = max($t0, $t);
        } else {
            $t1 = min($t1, $t);
        }
        if ($t0 > $t1) {
            return null;
        }
    }
    return [$t0, $t1];
}

/** 1 本の柵の辺（世界で 1 つ）。辺が無ければ null。gaps：柵の無い t 区間、house：通り抜け家 */
function pl_edge(int $seed, int $i, int $j, int $type): ?array
{
    static $memo = [];
    $key = "$seed:$i:$j:$type";
    if (array_key_exists($key, $memo)) {
        return $memo[$key];
    }
    if (count($memo) > 4000) {
        $memo = [];
    }
    $prob = [0.68, 0.55, 0.15][$type];
    if (pl_f($seed, $i, $j, 34 + $type) >= $prob) {
        return $memo[$key] = null;
    }
    [$di, $dj] = [[1, 0], [0, 1], [1, 1]][$type];
    $p0 = pl_fpt($seed, $i, $j);
    $p1 = pl_fpt($seed, $i + $di, $j + $dj);
    $L = hypot($p1[0] - $p0[0], $p1[1] - $p0[1]);
    $dir = [($p1[0] - $p0[0]) / $L, ($p1[1] - $p0[1]) / $L];
    $gaps = [];
    // 壁で囲んだ通り（＋余白）の中には柵を張らない
    $blk = pl_clip($p0, $p1, [-PL_HALF - 900, -PL_HALF - 900, PL_HALF + 900, PL_HALF + 900]);
    if ($blk !== null) {
        $gaps[] = $blk;
    }
    // 通り抜け家：辺の中ほどに、柵と直交する向きで跨ぐ（道路・通りに掛かるなら置かない）
    $house = null;
    if ($L > 4200 && pl_f($seed, $i, $j, 37 + $type) < 0.42) {
        $t = 0.5 + (pl_f($seed, $i, $j, 40 + $type) - 0.5) * 0.24;
        $c = [$p0[0] + $dir[0] * $L * $t, $p0[1] + $dir[1] * $L * $t];
        $ok = max(abs($c[0]), abs($c[1])) > PL_HALF + 1600;
        $ry = atan2(-$dir[1], $dir[0]);
        if ($ok) {
            foreach ([[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1.2], [0, 1.2], [0, 0]] as [$a, $b]) {
                [$wx, $wz] = pl_local($c, $ry, $a * 430, $b * 540);
                if (pl_on_road($seed, $wx, $wz, 150)) {
                    $ok = false;
                    break;
                }
            }
        }
        if ($ok) {
            $half = 430 / $L;
            $house = ['c' => $c, 'ry' => $ry, 't' => $t, 'id' => pl_hash($seed, $i, $j, 50 + $type)];
            $gaps[] = [$t - $half, $t + $half];
        }
    }
    // 切れ目（幅 5.2m）：1〜2 か所
    $n = pl_f($seed, $i, $j, 44 + $type) < 0.72 ? 1 : 2;
    for ($k = 0; $k < $n; $k++) {
        $t = 0.12 + pl_f($seed, $i, $j, 46 + $type * 2 + $k) * 0.76;
        $w = 260 / $L;
        if ($house && abs($t - $house['t']) < 0.2) {
            continue;
        }
        $gaps[] = [$t - $w, $t + $w];
    }
    // 道路と交差するところは切る（道の帯＋余白 1m）
    $xs = [min($p0[0], $p1[0]), max($p0[0], $p1[0])];
    $zs = [min($p0[1], $p1[1]), max($p0[1], $p1[1])];
    for ($ri = pl_fdiv((int)$xs[0] - 8500, PL_ROAD_P) - 1; $ri <= pl_fdiv((int)$xs[1] - 8500, PL_ROAD_P) + 1; $ri++) {
        $rx = pl_vroad_x($seed, $ri);
        $cl = pl_clip($p0, $p1, [$rx - 100, -1e9, $rx + PL_ROAD_W + 100, 1e9]);
        if ($cl !== null) {
            $tm = ($cl[0] + $cl[1]) / 2;
            if (pl_vspan($seed, $ri, pl_span((int)($p0[1] + ($p1[1] - $p0[1]) * $tm)))) {
                $gaps[] = $cl;
            }
        }
    }
    for ($rj = pl_fdiv((int)$zs[0], PL_ROAD_P) - 1; $rj <= pl_fdiv((int)$zs[1], PL_ROAD_P) + 1; $rj++) {
        $rz = pl_hroad_z($seed, $rj);
        $cl = pl_clip($p0, $p1, [-1e9, $rz - 100, 1e9, $rz + PL_ROAD_W + 100]);
        if ($cl !== null) {
            $tm = ($cl[0] + $cl[1]) / 2;
            if (pl_hspan($seed, $rj, pl_span((int)($p0[0] + ($p1[0] - $p0[0]) * $tm)))) {
                $gaps[] = $cl;
            }
        }
    }
    usort($gaps, fn($a, $b) => $a[0] <=> $b[0]);
    $runs = [];
    $cur = 0.0;
    foreach ($gaps as [$a, $b]) {
        if ($a > $cur) {
            $runs[] = [$cur, min(1.0, $a)];
        }
        $cur = max($cur, $b);
    }
    if ($cur < 1.0) {
        $runs[] = [$cur, 1.0];
    }
    return $memo[$key] = ['p0' => $p0, 'p1' => $p1, 'L' => $L, 'dir' => $dir, 'runs' => $runs, 'house' => $house, 'id' => [$i, $j, $type]];
}

/** 矩形（＋余白）に掛かり得る柵の辺 */
function pl_edges_near(int $seed, array $r): array
{
    $th = pl_fangle($seed);
    $us = [];
    $vs = [];
    foreach ([[$r[0], $r[1]], [$r[2], $r[1]], [$r[0], $r[3]], [$r[2], $r[3]]] as [$x, $z]) {
        $us[] = $x * cos($th) + $z * sin($th);
        $vs[] = -$x * sin($th) + $z * cos($th);
    }
    $out = [];
    for ($i = (int)floor(min($us) / PL_FS) - 2; $i <= (int)ceil(max($us) / PL_FS) + 1; $i++) {
        for ($j = (int)floor(min($vs) / PL_FS) - 2; $j <= (int)ceil(max($vs) / PL_FS) + 1; $j++) {
            for ($type = 0; $type < 3; $type++) {
                $e = pl_edge($seed, $i, $j, $type);
                if ($e === null) {
                    continue;
                }
                if (max($e['p0'][0], $e['p1'][0]) < $r[0] - 700 || min($e['p0'][0], $e['p1'][0]) > $r[2] + 700
                    || max($e['p0'][1], $e['p1'][1]) < $r[1] - 700 || min($e['p0'][1], $e['p1'][1]) > $r[3] + 700) {
                    continue;
                }
                $out[] = $e;
            }
        }
    }
    return $out;
}

/** 点と線分の距離 */
function pl_seg_dist(array $p, array $a, array $b): float
{
    $dx = $b[0] - $a[0];
    $dz = $b[1] - $a[1];
    $l2 = $dx * $dx + $dz * $dz;
    $t = $l2 > 0 ? max(0.0, min(1.0, (($p[0] - $a[0]) * $dx + ($p[1] - $a[1]) * $dz) / $l2)) : 0.0;
    return hypot($p[0] - $a[0] - $dx * $t, $p[1] - $a[1] - $dz * $t);
}

/** 局所座標 (lx, lz) → 世界（three.js の rotation.y = ry と同じ向き） */
function pl_local(array $c, float $ry, float $lx, float $lz): array
{
    return [$c[0] + $lx * cos($ry) + $lz * sin($ry), $c[1] - $lx * sin($ry) + $lz * cos($ry)];
}

// ---- 箱の組み立て（局所座標、cm） ----
final class PlBuild
{
    public array $b = [];     // [m, x0,y0,z0,x1,y1,z1, c]
    public array $ob = [];    // [m, cx,cy,cz, hx,hy,hz, ax, c]：x 軸まわりに ax 回した箱
    public array $tri = [];   // [m, x, z0, z1, y0, y1, th]：妻の三角（x 方向に厚み）
    public array $cyl = [];   // [m, x, y, z, r, h, c]
    public array $f = [];     // [kind, x, y, z, ry]
    public array $l = [];     // [x, y, z, color, k]

    public function box(string $m, float $x0, float $y0, float $z0, float $x1, float $y1, float $z1, int $c = 1): void
    {
        if ($x1 - $x0 < 0.5 || $y1 - $y0 < 0.5 || $z1 - $z0 < 0.5) {
            return;
        }
        $this->b[] = [$m, round($x0, 1), round($y0, 1), round($z0, 1), round($x1, 1), round($y1, 1), round($z1, 1), $c];
    }

    /** 壁の面 [a0,a1]×[y0,y1] から開口（[a, b, ya, yb, glass]）を抜いて箱に分ける。axis 'x'：壁は x 方向に延び、厚みは z ∈ [t0,t1] */
    public function wall(string $m, string $axis, float $t0, float $t1, float $a0, float $a1, float $y0, float $y1, array $ops = [], string $glass = 'glass'): void
    {
        $xs = [$a0, $a1];
        foreach ($ops as $o) {
            $xs[] = max($a0, min($a1, $o[0]));
            $xs[] = max($a0, min($a1, $o[1]));
        }
        $xs = array_values(array_unique($xs, SORT_REGULAR));
        sort($xs);
        for ($k = 0; $k + 1 < count($xs); $k++) {
            $sa = $xs[$k];
            $sb = $xs[$k + 1];
            if ($sb - $sa < 0.5) {
                continue;
            }
            $cuts = [];
            foreach ($ops as $o) {
                if ($o[0] <= $sa + 0.01 && $o[1] >= $sb - 0.01) {
                    $cuts[] = [$o[2], $o[3]];
                    if (!empty($o[4])) {
                        $tm = ($t0 + $t1) / 2;
                        $this->put($glass, $axis, $tm - 1.5, $tm + 1.5, $sa, $sb, $o[2], $o[3], 1);
                    }
                }
            }
            usort($cuts, fn($p, $q) => $p[0] <=> $q[0]);
            $y = $y0;
            foreach ($cuts as [$ya, $yb]) {
                if ($ya > $y) {
                    $this->put($m, $axis, $t0, $t1, $sa, $sb, $y, $ya, 1);
                }
                $y = max($y, $yb);
            }
            if ($y < $y1) {
                $this->put($m, $axis, $t0, $t1, $sa, $sb, $y, $y1, 1);
            }
        }
    }

    private function put(string $m, string $axis, float $t0, float $t1, float $a0, float $a1, float $y0, float $y1, int $c): void
    {
        if ($axis === 'x') {
            $this->box($m, $a0, $y0, $t0, $a1, $y1, $t1, $c);
        } else {
            $this->box($m, $t0, $y0, $a0, $t1, $y1, $a1, $c);
        }
    }

    /** 切妻屋根（棟は x 方向）：軒の高さ y0・棟の高さ y1、x の半幅 hw・z の半奥行き hd（軒の出を含む） */
    public function gable(string $roof, string $wall, float $hw, float $hd, float $y0, float $y1, float $wallHd): void
    {
        $rise = $y1 - $y0;
        $a = atan2($rise, $hd);
        $half = hypot($hd, $rise) / 2;
        foreach ([1, -1] as $sd) {
            $this->ob[] = [$roof, 0, round($y0 + $rise / 2 + 5, 1), round($sd * $hd / 2, 1), round($hw + 30, 1), 6, round($half + 8, 1), round($sd * $a, 4), 0];
        }
        foreach ([-1, 1] as $sd) {
            $this->tri[] = [$wall, round($sd * ($hw - 8), 1), -$wallHd, $wallHd, $y0, round($y0 + $rise * $wallHd / $hd, 1), 15];
        }
    }

    public function data(): array
    {
        return ['b' => $this->b, 'ob' => $this->ob, 'tri' => $this->tri, 'cyl' => $this->cyl, 'f' => $this->f, 'l' => $this->l];
    }
}

/** 階段の踏み板（見た目）＋当たりの斜面。z0 で y0、z1 で y1（z1 < z0 なら −z へ上る）。x ∈ [x0,x1] */
function pl_stairs(PlBuild $B, float $x0, float $x1, float $z0, float $z1, float $y0, float $y1, int $n, string $m = 'wood'): void
{
    $run = ($z1 - $z0) / $n;
    $rise = ($y1 - $y0) / $n;
    $base = min($y0, $y1) - 30;
    for ($k = 0; $k < $n; $k++) {
        $za = $z0 + $run * $k;
        $zb = $za + $run;
        $top = $y0 + $rise * ($k + 1);
        if ($rise < 0) {
            $top = $y0 + $rise * $k;   // 下り：手前の段の高さ
        }
        $B->box($m, $x0, $base, min($za, $zb), $x1, $top, max($za, $zb), 0);
    }
    // 当たり：段を結ぶ斜面（面は 8cm 上、厚み 20）。箱の局所 z を +z 向きの斜面の向きに合わせる（x 軸まわりに ax）
    $dzs = $z1 - $z0;
    $dys = $y1 - $y0;
    if ($dzs < 0) {
        $dzs = -$dzs;
        $dys = -$dys;
    }
    $a = atan2(-$dys, $dzs);
    $L = hypot($dzs, $dys);
    $cy = ($y0 + $y1) / 2 + 8 - 10 * cos($a);
    $cz = ($z0 + $z1) / 2 - 10 * sin($a);
    $B->ob[] = ['', round(($x0 + $x1) / 2, 1), round($cy, 1), round($cz, 1), round(($x1 - $x0) / 2, 1), 10, round($L / 2, 1), round($a, 4), 1];
}

/** 通り抜け家（2 階建て・木の階段・家具を数点）。局所：x は柵に沿って ±400、z は柵と直交して ±500（前 −z・後 +z）。床 y=0 */
function pl_through_house(int $seed, int $id, float $drop, string $tr, array &$pi, array $o, float $ry): array
{
    $B = new PlBuild();
    $W = 400;
    $D = 500;
    $T = 15;
    // 土台（down：床に下り階段の穴）
    $hole = $tr === 'down' ? [-360, 60, -250, 440] : null;
    $plinth = function (string $m, float $y0, float $y1, int $c) use ($B, $W, $D, $hole): void {
        if (!$hole) {
            $B->box($m, -$W, $y0, -$D, $W, $y1, $D, $c);
            return;
        }
        $B->box($m, -$W, $y0, -$D, $hole[0], $y1, $D, $c);
        $B->box($m, $hole[2], $y0, -$D, $W, $y1, $D, $c);
        $B->box($m, $hole[0], $y0, -$D, $hole[2], $y1, $hole[1], $c);
        $B->box($m, $hole[0], $y0, $hole[3], $hole[2], $y1, $D, $c);
    };
    $plinth('plinth', -$drop - 40, -2, 1);
    $plinth('floorwood', -2, 0, 1);
    // 玄関・裏口の外の段（地面まで）
    foreach ([-1, 1] as $sd) {
        $g = $o['gdoor'][$sd < 0 ? 0 : 1];
        $rise = -$g;   // 床からの下がり（cm、正）
        if ($rise > 16) {
            $n = (int)ceil($rise / 22);
            for ($k = 1; $k <= $n; $k++) {
                $top = -$rise * $k / ($n + 0.5);
                $z0 = $sd * ($D + 32 * ($k - 1));
                $z1 = $sd * ($D + 32 * $k);
                $B->box('plinth', -85, -$rise - 40, min($z0, $z1), 85, $top, max($z0, $z1), 1);
            }
        }
    }
    // 外壁（外：サイディング 8cm、内：漆喰 7cm）。1F の窓 y 90..200、2F の窓 y 390..520
    $doorOp = [-60, 60, 0, 222, false];
    $front = [$doorOp, [-320, -170, 90, 200, true], [170, 320, 90, 200, true], [-320, -120, 390, 520, true], [120, 320, 390, 520, true]];
    $sideL = [[-330, -170, 90, 200, true], [-300, -100, 390, 520, true], [100, 300, 390, 520, true]];
    $sideR = [[-330, -170, 90, 200, true], [-300, -100, 390, 520, true], [100, 300, 390, 520, true]];
    if ($tr === 'steel') {
        $sideL[] = [100, 220, 0, 215, false];
        $B->box('steel', -$W + 4, 0, 102, -$W + 12, 213, 218, 1);
        $B->box('steelframe', -$W + 2, 213, 96, -$W + 16, 222, 224, 0);
        $B->box('steelframe', -$W + 2, 0, 94, -$W + 16, 222, 102, 0);
        $B->box('steelframe', -$W + 2, 0, 218, -$W + 16, 222, 226, 0);
        $B->box('knob', -$W + 12, 100, 200, -$W + 18, 106, 212, 0);
        [$px, $pz] = pl_local([$o['c'][0], $o['c'][1]], $ry, -$W + 70, 160);
        $pi[] = ['p' => [round($px), round($o['F'] + 120), round($pz)], 'kind' => 'plain_door', 'label' => '[E] 異質な鋼鉄の扉を開ける'];
    } else {
        $sideL[] = [120, 280, 90, 200, true];
    }
    foreach ([['siding', 0, 8], ['wallin', 8, $T]] as [$m, $a, $b]) {
        $B->wall($m, 'x', -$D + $a, -$D + $b, -$W, $W, 0, 600, $front);
        $B->wall($m, 'x', $D - $b, $D - $a, -$W, $W, 0, 600, $front);
        $B->wall($m, 'z', -$W + $a, -$W + $b, -$D + $T, $D - $T, 0, 600, $sideL);
        $B->wall($m, 'z', $W - $b, $W - $a, -$D + $T, $D - $T, 0, 600, $sideR);
    }
    // 外壁の土台の見切り・軒
    $B->box('trim', -$W - 3, 596, -$D - 3, $W + 3, 606, $D + 3, 0);
    // 1F の間仕切り（中央の廊下 → 左右の部屋）
    $B->wall('wallin', 'z', -137, -123, -$D + $T, $D - $T, 0, 290, [[-300, -180, 0, 222, false]]);
    $B->wall('wallin', 'z', 123, 137, -$D + $T, $D - $T, 0, 290, [[-300, -180, 0, 222, false]]);
    // 2F の床（階段の穴 x 270..385, z −70..380）と屋根裏の床
    $B->box('floorwood', -$W + $T, 288, -$D + $T, 270, 300, $D - $T);
    $B->box('floorwood', 270, 288, -$D + $T, $W - $T, 300, -70);
    $B->box('floorwood', 270, 288, 380, $W - $T, 300, $D - $T);
    $B->box('wallin', -$W, 596, -$D, $W, 606, $D);
    // 木の階段（右の部屋の東の壁沿い、奥から手前へ上る）
    pl_stairs($B, 272, $W - $T - 2, 380, -70, 0, 300, 12);
    $B->box('wood', 262, 300, -70, 270, 395, 380);
    $B->box('wood', 262, 300, 380, $W - $T, 395, 388);
    // 屋根（切妻、棟は x 方向）
    $B->gable('roof', 'siding', $W, $D + 45, 606, 860, $D);
    // 下り階段（左の部屋の床の穴 → 暗闇へ）
    if ($hole) {
        [$hx0, $hz0, $hx1, $hz1] = $hole;
        foreach ([[$hx0 - 6, $hz0, $hx0, $hz1], [$hx1, $hz0, $hx1 + 6, $hz1]] as [$a, $b, $c, $d]) {
            $B->box('dark', $a, -240, $b, $c, 0, $d);
        }
        $B->box('dark', $hx0, -240, $hz1, $hx1, 0, $hz1 + 6);
        pl_stairs($B, $hx0, $hx1, $hz0, $hz0 + 300, 0, -200, 8, 'darkwood');
        $B->box('black', $hx0, -245, $hz0 + 300, $hx1, -200, $hz1);
        $B->box('wood', $hx0 - 8, 0, $hz0 + 20, $hx0, 95, $hz1, 1);
        $B->box('wood', $hx1, 0, $hz0 + 20, $hx1 + 8, 95, $hz1, 1);
        $B->box('wood', $hx0, 0, $hz1, $hx1, 95, $hz1 + 8, 1);
    }
    // 家具を数点だけ（GLB：sofa_worn・plant_potted・chair_wood・bed_white・cabinet_wood）
    $cand = [
        ['sofa', -260, 0, -380, 0.0, 95, 43, 85],
        ['plant', $hole ? -180 : -330, 0, 420, 0.0, 28, 28, 120],
        ['chair_wood', 205, 0, -390, 2.6, 26, 26, 86],
        ['bed', -250, 300, 250, 0.0, 50, 100, 60],
        ['cabinet', -362, 300, -250, M_PI / 2, 23, 45, 180],
        ['plant', 330, 300, -430, 0.0, 28, 28, 120],
    ];
    $pick = [0, 2, 3];
    if ($id % 3 === 0) {
        $pick = [1, 2, 4];
    } elseif ($id % 3 === 1) {
        $pick = [0, 1, 3, 5];
    }
    foreach ($pick as $k) {
        [$kind, $x, $y, $z, $r, $hx, $hz, $h] = $cand[$k];
        $B->f[] = [$kind, $x, $y, $z, $r];
        $sw = abs(cos($r)) > 0.5 ? [$hx, $hz] : [$hz, $hx];
        $B->box('', $x - $sw[0], $y, $z - $sw[1], $x + $sw[0], $y + $h, $z + $sw[1]);
    }
    $B->l[] = [0, 280, 0, 0xffe7c4, 0.55];
    $B->l[] = [0, 580, 0, 0xffe7c4, 0.5];
    return $B->data();
}

/** 丘の独立家屋（閉じた平屋。当たりは外形 1 つ） */
function pl_closed_house(float $drop, int $id): array
{
    $B = new PlBuild();
    $W = 450;
    $D = 400;
    $B->box('plinth', -$W, -$drop - 40, -$D, $W, 0, $D, 1);
    $ops = [[-340, -180, 90, 200, true], [180, 340, 90, 200, true]];
    $front = array_merge($ops, [[-55, 55, 0, 215, false]]);
    $B->wall('siding2', 'x', -$D, -$D + 12, -$W, $W, 0, 300, $front, 'glassd');
    $B->wall('siding2', 'x', $D - 12, $D, -$W, $W, 0, 300, $ops, 'glassd');
    $B->wall('siding2', 'z', -$W, -$W + 12, -$D + 12, $D - 12, 0, 300, [[-200, -40, 90, 200, true]], 'glassd');
    $B->wall('siding2', 'z', $W - 12, $W, -$D + 12, $D - 12, 0, 300, [[40, 200, 90, 200, true]], 'glassd');
    $B->box('door', -55, 0, -$D + 2, 55, 213, -$D + 8, 0);
    $B->box('trim', -$W - 3, 296, -$D - 3, $W + 3, 306, $D + 3, 0);
    $B->box('dark', -$W + 12, 0, -$D + 12, $W - 12, 296, $D - 12, 0);
    $B->gable($id % 2 ? 'roof2' : 'roof', 'siding2', $W, $D + 45, 306, 520, $D);
    $B->box('', -$W, 0, -$D, $W, 520, $D, 1);
    return $B->data();
}

/** 丘の上の給水塔（遠くから見える目印）。足元の点検口 [E] → 別エリア */
function pl_tower(array &$pi, array $c, float $g): array
{
    $B = new PlBuild();
    foreach ([[-220, -220], [220, -220], [-220, 220], [220, 220]] as [$x, $z]) {
        $B->box('metal', $x - 14, -120, $z - 14, $x + 14, 1520, $z + 14);
    }
    foreach ([520, 1020] as $y) {
        $B->box('metal', -220, $y, -224, 220, $y + 10, -216, 0);
        $B->box('metal', -220, $y, 216, 220, $y + 10, 224, 0);
        $B->box('metal', -224, $y, -220, -216, $y + 10, 220, 0);
        $B->box('metal', 216, $y, -220, 224, $y + 10, 220, 0);
    }
    $B->box('metal', -260, 1500, -260, 260, 1520, 260, 0);
    $B->cyl[] = ['tank', 0, 1520, 0, 330, 470, 0];
    $B->cyl[] = ['tank2', 0, 1990, 0, 345, 26, 0];
    $B->cyl[] = ['tank2', 0, 2016, 0, 120, 50, 0];
    $B->cyl[] = ['metal', 0, 2066, 0, 12, 90, 0];
    // 梯子
    foreach ([-24, 24] as $x) {
        $B->box('metal', 230 + 0, 0, $x - 3, 236, 1510, $x + 3, 0);
    }
    for ($y = 40; $y < 1500; $y += 40) {
        $B->box('metal', 230, $y, -24, 236, $y + 4, 24, 0);
    }
    // 点検口の小屋（鋼鉄の扉は +z）
    $B->box('conc', -120, -60, -120, 120, 240, 120);
    $B->box('trim', -128, 240, -128, 128, 252, 128, 0);
    $B->box('steel', -50, 0, 120, 50, 205, 126, 0);
    $B->box('knob', 30, 95, 126, 42, 101, 132, 0);
    [$px, $pz] = pl_local($c, 0, 0, 175);
    $pi[] = ['p' => [round($px), round($g + 120), round($pz)], 'kind' => 'plain_door', 'label' => '[E] 給水塔の点検口を開ける'];
    return $B->data();
}

/** 丘の上にぽつんと立つエレベーター（▲ だけ） */
function pl_lift(array &$pi, array $c, float $g): array
{
    $B = new PlBuild();
    $B->box('conc', -190, -100, -190, 190, 8, 190);
    $B->box('elev', -130, 8, -130, 130, 320, 130);
    $B->box('trim', -138, 320, -138, 138, 334, 138, 0);
    $B->box('steeld', -56, 8, 130, -1, 228, 134, 0);
    $B->box('steeld', 1, 8, 130, 56, 228, 134, 0);
    $B->box('frame', -66, 8, 130, -56, 238, 136, 0);
    $B->box('frame', 56, 8, 130, 66, 238, 136, 0);
    $B->box('frame', -66, 228, 130, 66, 238, 136, 0);
    $B->box('indicator', -22, 250, 130, 22, 268, 135, 0);
    $B->box('frame', 78, 110, 130, 96, 140, 135, 0);
    $B->box('btn', 83, 120, 134, 91, 128, 137, 0);
    $B->l[] = [0, 300, 175, 0xfff1d0, 0.35];
    [$px, $pz] = pl_local($c, 0, 0, 185);
    $pi[] = ['p' => [round($px), round($g + 120), round($pz)], 'kind' => 'plain_lift', 'label' => '[E] ▲ ボタンを押す'];
    return $B->data();
}

/** 1 つのチャンク */
function pl_chunk(int $seed, int $cx, int $cz): array
{
    if ($cx === 0 && $cz === 0) {
        return pl_street($seed);
    }
    $x0 = $cx * PL_C - PL_HALF;
    $z0 = $cz * PL_C - PL_HALF;
    $rect = [$x0, $z0, $x0 + PL_C, $z0 + PL_C];
    // 地形（外周 1 つ分の輪も：法線をチャンクの境目でそろえる）
    $h = [];
    for ($iz = -1; $iz <= PL_N + 1; $iz++) {
        for ($ix = -1; $ix <= PL_N + 1; $ix++) {
            $h[] = pl_vh($seed, $x0 + $ix * PL_Q, $z0 + $iz * PL_Q);
        }
    }
    $qt = '';
    for ($iz = 0; $iz < PL_N; $iz++) {
        for ($ix = 0; $ix < PL_N; $ix++) {
            $mx = $x0 + $ix * PL_Q + 212;
            $mz = $z0 + $iz * PL_Q + 212;
            $qt .= pl_on_road($seed, $mx, $mz) ? 'r' : 'g';
        }
    }
    // 道路の区間（中心線、チャンク内）
    $roads = [];
    for ($i = pl_fdiv($x0 - 8500, PL_ROAD_P) - 1; $i <= pl_fdiv($x0 + PL_C - 8500, PL_ROAD_P) + 1; $i++) {
        $rx = pl_vroad_x($seed, $i);
        if ($rx + PL_ROAD_W <= $x0 || $rx >= $x0 + PL_C || !pl_vspan($seed, $i, $cz)) {
            continue;
        }
        $roads[] = ['v', $rx + PL_ROAD_W / 2, $z0, $z0 + PL_C];
    }
    for ($j = pl_fdiv($z0, PL_ROAD_P) - 1; $j <= pl_fdiv($z0 + PL_C, PL_ROAD_P) + 1; $j++) {
        $rz = pl_hroad_z($seed, $j);
        if ($rz + PL_ROAD_W <= $z0 || $rz >= $z0 + PL_C || !pl_hspan($seed, $j, $cx)) {
            continue;
        }
        $roads[] = ['h', $rz + PL_ROAD_W / 2, $x0, $x0 + PL_C];
    }
    // 柵：区間の中点がこのチャンクに入る分だけ（隣のチャンクと同じ支柱の位置）
    $edges = pl_edges_near($seed, $rect);
    $fences = [];
    $segs = [];
    $items = [];
    $pi = [];
    $hw = [];
    $holes = [];
    $shafts = [];
    $cover = [];
    $stats = ['through' => 0, 'house' => 0, 'tower' => 0, 'lift' => 0, 'shaft' => 0, 'door' => 0, 'down' => 0, 'fenceM' => 0];
    $occ = [];   // 置いた物の円（中心・半径）
    foreach ($edges as $e) {
        $segs[] = [$e['p0'], $e['p1']];
        foreach ($e['runs'] as [$ta, $tb]) {
            $ts = [$ta];
            for ($k = (int)ceil($ta * $e['L'] / PL_POST + 1e-6); $k * PL_POST < $tb * $e['L'] - 1e-6; $k++) {
                $ts[] = $k * PL_POST / $e['L'];
            }
            $ts[] = $tb;
            $piece = [];
            for ($k = 0; $k + 1 < count($ts); $k++) {
                $tm = ($ts[$k] + $ts[$k + 1]) / 2;
                $mx = $e['p0'][0] + ($e['p1'][0] - $e['p0'][0]) * $tm;
                $mz = $e['p0'][1] + ($e['p1'][1] - $e['p0'][1]) * $tm;
                $in = $mx >= $x0 && $mx < $x0 + PL_C && $mz >= $z0 && $mz < $z0 + PL_C;
                if ($in) {
                    foreach ([$ts[$k], $ts[$k + 1]] as $t) {
                        $px = $e['p0'][0] + ($e['p1'][0] - $e['p0'][0]) * $t;
                        $pz = $e['p0'][1] + ($e['p1'][1] - $e['p0'][1]) * $t;
                        $pt = [round($px, 1), round($pz, 1), round(pl_ground($seed, $px, $pz), 1)];
                        if (!$piece || end($piece) !== $pt) {
                            $piece[] = $pt;
                        }
                    }
                    $stats['fenceM'] += ($ts[$k + 1] - $ts[$k]) * $e['L'] / 100;
                } elseif ($piece) {
                    $fences[] = $piece;
                    $piece = [];
                }
            }
            if ($piece) {
                $fences[] = $piece;
            }
        }
        // 通り抜け家（中心がこのチャンクにあるもの）
        $H = $e['house'];
        if ($H && $H['c'][0] >= $x0 && $H['c'][0] < $x0 + PL_C && $H['c'][1] >= $z0 && $H['c'][1] < $z0 + PL_C) {
            $gs = [];
            foreach ([[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]] as [$a, $b]) {
                [$wx, $wz] = pl_local($H['c'], $H['ry'], $a * 400, $b * 500);
                $gs[] = pl_ground($seed, $wx, $wz);
            }
            $r = pl_f($seed, $H['id'] & 0xffff, $H['id'] >> 16, 60);
            $tr = $r < 0.3 ? 'steel' : ($r < 0.45 ? 'down' : '');
            $F = max($gs) + ($tr === 'down' ? 240 : 15);
            $gd = [];
            foreach ([-1, 1] as $sd) {
                [$wx, $wz] = pl_local($H['c'], $H['ry'], 0, $sd * 560);
                $gd[] = pl_ground($seed, $wx, $wz) - $F;
            }
            $o = ['c' => $H['c'], 'F' => $F, 'gdoor' => $gd];
            $data = pl_through_house($seed, $H['id'], $F - min($gs), $tr, $pi, $o, $H['ry']);
            $items[] = ['t' => 'through', 'o' => [round($H['c'][0], 1), round($F, 1), round($H['c'][1], 1)], 'ry' => round($H['ry'], 5)] + $data;
            $occ[] = [$H['c'], 900];
            $stats['through']++;
            if ($tr === 'steel') {
                $stats['door']++;
            }
            if ($tr === 'down') {
                $stats['down']++;
                // 下り階段の底の暗闇 → 落下ワープ（局所の箱を世界の外接箱へ）
                $xs = [];
                $zs = [];
                foreach ([[-360, 280], [-250, 280], [-360, 440], [-250, 440]] as [$lx, $lz]) {
                    [$wx, $wz] = pl_local($H['c'], $H['ry'], $lx, $lz);
                    $xs[] = $wx;
                    $zs[] = $wz;
                }
                $hw[] = [round(min($xs)), round($F - 235), round(min($zs)), round(max($xs)), round($F - 125), round(max($zs))];
            }
            $cover[] = pl_cover($H['c'], $H['ry'], 450, 550, $F + 860);
        }
    }
    // 丘の上の目印・縦穴・独立家屋（チャンクごとの乱数）
    $rnd = function (int $k) use ($seed, $cx, $cz): float {
        return pl_f($seed, $cx * 131 + $k, $cz, 70);
    };
    $clear = function (array $p, float $rad, float $fencePad) use ($seed, $segs, &$occ, $x0, $z0): bool {
        if ($p[0] < $x0 + 500 || $p[0] > $x0 + PL_C - 500 || $p[1] < $z0 + 500 || $p[1] > $z0 + PL_C - 500) {
            return false;
        }
        if (max(abs($p[0]), abs($p[1])) < PL_HALF + 1500 || hypot($p[0] - PL_GATE[0], $p[1] - 425) < 2600) {
            return false;
        }
        if (pl_on_road($seed, $p[0], $p[1], $rad + 120)) {
            return false;
        }
        foreach ($segs as [$a, $b]) {
            if (pl_seg_dist($p, $a, $b) < $rad + $fencePad) {
                return false;
            }
        }
        foreach ($occ as [$c, $r]) {
            if (hypot($p[0] - $c[0], $p[1] - $c[1]) < $rad + $r + 300) {
                return false;
            }
        }
        return true;
    };
    $nT = $rnd(1) < 0.12 ? 0 : ($rnd(1) < 0.72 ? 1 : 2);
    for ($k = 0; $k < $nT; $k++) {
        $kind = $rnd(10 + $k);
        $kind = $kind < 0.32 ? 'tower' : ($kind < 0.55 ? 'lift' : 'shaft');
        if ($kind === 'shaft') {
            // 草原かアスファルトの 1 区画が抜けて縦穴
            $onRoad = $rnd(20 + $k) < 0.4 && strpos($qt, 'r') !== false;
            $best = null;
            for ($tryk = 0; $tryk < 40 && !$best; $tryk++) {
                $ix = 1 + (int)($rnd(30 + $k * 50 + $tryk) * (PL_N - 2));
                $iz = 1 + (int)($rnd(31 + $k * 50 + $tryk * 3) * (PL_N - 2));
                $t = $qt[$iz * PL_N + $ix];
                if ($onRoad ? $t !== 'r' : $t !== 'g') {
                    continue;
                }
                $c = [$x0 + ($ix + 0.5) * PL_Q, $z0 + ($iz + 0.5) * PL_Q];
                if ($onRoad) {
                    $ok = max(abs($c[0]), abs($c[1])) > PL_HALF + 1500 && hypot($c[0] - PL_GATE[0], $c[1] - 425) > 2600;
                    foreach ($occ as [$oc, $or]) {
                        $ok = $ok && hypot($c[0] - $oc[0], $c[1] - $oc[1]) > $or + 500;
                    }
                } else {
                    $ok = $clear($c, 320, 200);
                }
                if ($ok) {
                    $best = [$ix, $iz, $c];
                }
            }
            if (!$best) {
                continue;
            }
            [$ix, $iz, $c] = $best;
            $qt[$iz * PL_N + $ix] = 'h';
            $qx0 = $x0 + $ix * PL_Q;
            $qz0 = $z0 + $iz * PL_Q;
            $hh = [$h[($iz + 1) * (PL_N + 3) + $ix + 1], $h[($iz + 1) * (PL_N + 3) + $ix + 2], $h[($iz + 2) * (PL_N + 3) + $ix + 1], $h[($iz + 2) * (PL_N + 3) + $ix + 2]];
            $shafts[] = [$qx0, $qz0, $qx0 + PL_Q, $qz0 + PL_Q, ...$hh];
            $holes[] = [$qx0, $qz0, $qx0 + PL_Q, $qz0 + PL_Q];
            $hw[] = [$qx0 - 40, -9000, $qz0 - 40, $qx0 + PL_Q + 40, (int)(min($hh) - 650), $qz0 + PL_Q + 40];
            $occ[] = [$c, 400];
            $stats['shaft']++;
            continue;
        }
        // 丘の上：チャンクの中でいちばん高い空いた頂点
        $best = null;
        for ($iz = 2; $iz <= PL_N - 2; $iz++) {
            for ($ix = 2; $ix <= PL_N - 2; $ix++) {
                $g = $h[($iz + 1) * (PL_N + 3) + $ix + 1];
                if ($best && $g <= $best[1]) {
                    continue;
                }
                $c = [$x0 + $ix * PL_Q, $z0 + $iz * PL_Q];
                if ($clear($c, $kind === 'tower' ? 380 : 260, 300)) {
                    $best = [$c, $g];
                }
            }
        }
        if (!$best) {
            continue;
        }
        [$c, $g] = $best;
        $g = min(pl_ground($seed, $c[0] - 150, $c[1] - 150), pl_ground($seed, $c[0] + 150, $c[1] + 150), pl_ground($seed, $c[0] + 150, $c[1] - 150), pl_ground($seed, $c[0] - 150, $c[1] + 150), $g);
        $data = $kind === 'tower' ? pl_tower($pi, $c, $g) : pl_lift($pi, $c, $g);
        $items[] = ['t' => $kind, 'o' => [round($c[0], 1), round($g, 1), round($c[1], 1)], 'ry' => 0] + $data;
        $occ[] = [$c, $kind === 'tower' ? 380 : 260];
        $stats[$kind]++;
    }
    // 丘の斜面の独立家屋（閉じた平屋）
    $nH = $rnd(3) < 0.45 ? 0 : ($rnd(3) < 0.85 ? 1 : 2);
    for ($k = 0, $tries = 0; $k < $nH && $tries < 14; $tries++) {
        $c = [$x0 + 800 + $rnd(80 + $tries) * (PL_C - 1600), $z0 + 800 + $rnd(81 + $tries * 2) * (PL_C - 1600)];
        if (!$clear($c, 650, 400)) {
            continue;
        }
        $ry = $rnd(82 + $tries) * M_PI * 2;
        $gs = [];
        foreach ([[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]] as [$a, $b]) {
            [$wx, $wz] = pl_local($c, $ry, $a * 450, $b * 400);
            $gs[] = pl_ground($seed, $wx, $wz);
        }
        $F = max($gs) + 20;
        $items[] = ['t' => 'house', 'o' => [round($c[0], 1), round($F, 1), round($c[1], 1)], 'ry' => round($ry, 5)] + pl_closed_house($F - min($gs), $k + $tries);
        $occ[] = [$c, 650];
        $cover[] = pl_cover($c, $ry, 500, 450, $F + 520);
        $stats['house']++;
        $k++;
    }
    $stats['transit'] = $stats['tower'] + $stats['lift'] + $stats['shaft'] + $stats['door'] + $stats['down'];
    $stats['fenceM'] = round($stats['fenceM']);
    return [
        'cx' => $cx, 'cz' => $cz, 'x0' => $x0, 'z0' => $z0, 'q' => PL_Q, 'n' => PL_N, 'flat' => false,
        'h' => $h, 'qt' => $qt, 'roads' => $roads, 'fences' => $fences, 'items' => $items,
        'shafts' => $shafts, 'holes' => $holes, 'hw' => $hw, 'pi' => $pi, 'cover' => $cover, 'stats' => $stats,
    ];
}

/** 回した矩形の外接矩形（雨を消す範囲） */
function pl_cover(array $c, float $ry, float $hx, float $hz, float $top): array
{
    $ex = abs(cos($ry)) * $hx + abs(sin($ry)) * $hz;
    $ez = abs(sin($ry)) * $hx + abs(cos($ry)) * $hz;
    return [round($c[0] - $ex), round($c[1] - $ez), round($c[0] + $ex), round($c[1] + $ez), round($top)];
}

/** 矩形から矩形の集まりを引いた残り（x の帯に分ける） */
function pl_rect_minus(array $r, array $cuts): array
{
    $xs = [$r[0], $r[2]];
    foreach ($cuts as $c) {
        foreach ([$c[0], $c[2]] as $x) {
            if ($x > $r[0] && $x < $r[2]) {
                $xs[] = $x;
            }
        }
    }
    $xs = array_values(array_unique($xs));
    sort($xs);
    $out = [];
    for ($k = 0; $k + 1 < count($xs); $k++) {
        $a = $xs[$k];
        $b = $xs[$k + 1];
        $zc = [];
        foreach ($cuts as $c) {
            if ($c[0] <= $a && $c[2] >= $b) {
                $zc[] = [$c[1], $c[3]];
            }
        }
        usort($zc, fn($p, $q) => $p[0] <=> $q[0]);
        $z = $r[1];
        foreach ($zc as [$za, $zb]) {
            if ($za > $z) {
                $out[] = [$a, $z, $b, min($za, $r[3])];
            }
            $z = max($z, $zb);
        }
        if ($z < $r[3]) {
            $out[] = [$a, $z, $b, $r[3]];
        }
    }
    return $out;
}

/** 同じ形の通りの家（中は Level 0 風の黄色いロビー）。局所：x ±425、z ±500（前 −z、玄関は開いたまま）。床 y=0 */
function pl_street_house(): array
{
    $B = new PlBuild();
    $W = 425;
    $D = 500;
    $front = [[-55, 55, 0, 222, false], [-330, -170, 90, 200, true], [170, 330, 90, 200, true], [-330, -130, 380, 520, true], [130, 330, 380, 520, true]];
    $back = [[-300, -120, 90, 200, true], [120, 300, 90, 200, true], [-300, -120, 380, 520, true], [120, 300, 380, 520, true]];
    $side = [[-260, -100, 90, 200, true], [100, 260, 90, 200, true], [-200, 0, 380, 520, true]];
    $B->wall('siding', 'x', -$D, -$D + 8, -$W, $W, 0, 620, $front, 'glassd2');
    $B->wall('siding', 'x', $D - 8, $D, -$W, $W, 0, 620, $back, 'glassd2');
    $B->wall('siding', 'z', -$W, -$W + 8, -$D + 8, $D - 8, 0, 620, $side, 'glassd2');
    $B->wall('siding', 'z', $W - 8, $W, -$D + 8, $D - 8, 0, 620, $side, 'glassd2');
    // 内側（1F だけ）：黄色い壁紙
    $in = fn(array $ops) => array_values(array_filter($ops, fn($o) => $o[2] < 300));
    $B->wall('lobbywall', 'x', -$D + 8, -$D + 15, -$W + 8, $W - 8, 0, 285, $in($front));
    $B->wall('lobbywall', 'x', $D - 15, $D - 8, -$W + 8, $W - 8, 0, 285, $in($back));
    $B->wall('lobbywall', 'z', -$W + 8, -$W + 15, -$D + 15, $D - 15, 0, 285, $in($side));
    $B->wall('lobbywall', 'z', $W - 15, $W - 8, -$D + 15, $D - 15, 0, 285, $in($side));
    // 間仕切り（幅 1 マスの出入口だけ）
    $B->wall('lobbywall', 'x', 100, 114, -$W + 15, $W - 15, 0, 285, [[-60, 60, 0, 222, false]]);
    $B->wall('lobbywall', 'z', 150, 164, 114, $D - 15, 0, 285, [[250, 350, 0, 222, false]]);
    $B->box('carpet', -$W + 8, 0, -$D + 8, $W - 8, 1.5, $D - 8, 0);
    $B->box('lobbyceil', -$W + 8, 285, -$D + 8, $W - 8, 295, $D - 8);
    // 蛍光灯パネル 4 枚（手前の部屋に 2、奥の 2 部屋に 1 ずつ）
    foreach ([[-200, -200], [200, -200], [-140, 300], [290, 300]] as [$lx, $lz]) {
        $B->box('panel', $lx - 60, 283, $lz - 30, $lx + 60, 285, $lz + 30, 0);
        $B->l[] = [$lx, 280, $lz, 0xfff1b8, 1.15];
    }
    // 2F（入れない）：窓の奥は暗い部屋
    $B->box('dark', -$W + 8, 295, -$D + 8, $W - 8, 610, $D - 8, 0);
    $B->box('trim', -$W - 3, 616, -$D - 3, $W + 3, 626, $D + 3, 0);
    // 基礎の立ち上がり（外壁の外側だけ。床のカーペットは隠さない）。玄関の前は空ける
    $B->box('conc', -$W - 4, -10, -$D - 4, -55, 22, -$D, 0);
    $B->box('conc', 55, -10, -$D - 4, $W + 4, 22, -$D, 0);
    $B->box('conc', -$W - 4, -10, $D, $W + 4, 22, $D + 4, 0);
    $B->box('conc', -$W - 4, -10, -$D, -$W, 22, $D, 0);
    $B->box('conc', $W, -10, -$D, $W + 4, 22, $D, 0);
    $B->gable('roof', 'siding', $W, $D + 45, 626, 900, $D);
    // 玄関ポーチの庇と踏み石
    $B->box('trim', -95, 240, -$D - 90, 95, 250, -$D, 0);
    $B->box('conc', -70, 0, -$D - 200, 70, 3, -$D - 4, 0);
    return $B->data();
}

/** チャンク (0,0)：壁で囲んだ明るい独立家屋の通り */
function pl_street(int $seed): array
{
    $items = [];
    $S = new PlBuild();
    $Hf = PL_HALF;
    // 高い壁（西・北・南は閉じる、東は扉 1 か所）
    $S->box('wallc', -$Hf - 60, -200, -$Hf - 60, -$Hf, PL_WALL_H, $Hf + 60);
    $S->box('wallc', -$Hf, -200, -$Hf - 60, $Hf + 60, PL_WALL_H, -$Hf);
    $S->box('wallc', -$Hf, -200, $Hf, $Hf + 60, PL_WALL_H, $Hf + 60);
    $S->box('wallc', $Hf, -200, -$Hf, $Hf + 60, PL_WALL_H, PL_GATE[1] - 40);
    $S->box('wallc', $Hf, -200, PL_GATE[2] + 40, $Hf + 60, PL_WALL_H, $Hf);
    $S->box('wallc', $Hf, 300, PL_GATE[1] - 40, $Hf + 60, PL_WALL_H, PL_GATE[2] + 40);
    $S->box('gateframe', $Hf - 6, 0, PL_GATE[1] - 40, $Hf + 66, 300, PL_GATE[1]);
    $S->box('gateframe', $Hf - 6, 0, PL_GATE[2], $Hf + 66, 300, PL_GATE[2] + 40);
    $S->box('gateframe', $Hf - 6, 262, PL_GATE[1], $Hf + 66, 300, PL_GATE[2]);
    // 壁の笠木
    $S->box('trim', -$Hf - 70, PL_WALL_H, -$Hf - 70, $Hf + 70, PL_WALL_H + 14, -$Hf + 10, 0);
    $S->box('trim', -$Hf - 70, PL_WALL_H, $Hf - 10, $Hf + 70, PL_WALL_H + 14, $Hf + 70, 0);
    $S->box('trim', -$Hf - 70, PL_WALL_H, -$Hf, -$Hf + 10, PL_WALL_H + 14, $Hf, 0);
    $S->box('trim', $Hf - 10, PL_WALL_H, -$Hf, $Hf + 70, PL_WALL_H + 14, $Hf, 0);
    // 地面：道路（z 0..850）・歩道・芝生。谷底（x 900..2700, z 275..575）と、かご（x 0..340, z −340..0）は抜く
    $canyon = [900, 275, 2700, 575];
    $cab = [0, -340, 340, 0];
    foreach (pl_rect_minus([-$Hf, 0, $Hf, 850], [$canyon]) as $r) {
        $S->box('asph', $r[0], -30, $r[1], $r[2], 0, $r[3], 0);
    }
    foreach (pl_rect_minus([-$Hf, -200, $Hf, 0], [$cab]) as $r) {
        $S->box('curb', $r[0], -30, $r[1], $r[2], 12, $r[3]);
    }
    $S->box('curb', -$Hf, -30, 850, $Hf, 12, 1050);
    foreach ([[-$Hf, -$Hf, $Hf, -200], [-$Hf, 1050, $Hf, $Hf]] as $zone) {
        foreach (pl_rect_minus($zone, [$cab]) as $r) {
            $S->box('lawn', $r[0], -30, $r[1], $r[2], 0, $r[3], 0);
        }
    }
    // 道路の白線（谷底の手前で途切れる）
    foreach ([[-$Hf + 100, 880], [2720, $Hf]] as [$a, $b]) {
        for ($x = $a; $x < $b; $x += 800) {
            $S->box('paint', $x, 0, 418, min($b, $x + 450), 1, 432, 0);
        }
    }
    foreach ([30, 820] as $z) {
        $S->box('paint', -$Hf, 0, $z - 6, $Hf, 1, $z + 6, 0);
    }
    // 谷底：道路の真ん中に口を開けた深い裂け目（壁は暗い岩肌、底は見えない）
    $S->box('rock', $canyon[0], -4000, $canyon[1], $canyon[2], 0, $canyon[1] + 12, 0);
    $S->box('rock', $canyon[0], -4000, $canyon[3] - 12, $canyon[2], 0, $canyon[3], 0);
    $S->box('rock', $canyon[0], -4000, $canyon[1], $canyon[0] + 12, 0, $canyon[3], 0);
    $S->box('rock', $canyon[2] - 12, -4000, $canyon[1], $canyon[2], 0, $canyon[3], 0);
    $S->box('black', $canyon[0], -4020, $canyon[1], $canyon[2], -4000, $canyon[3], 0);
    // 電柱（明かりは点けない）
    foreach ([-2900, -1300, 1300, 2900] as $x) {
        $S->box('pole', $x - 14, 0, -130, $x + 14, 900, -102);
        $S->box('pole', $x - 70, 820, -122, $x + 70, 830, -110, 0);
    }
    $items[] = ['t' => 'street', 'o' => [0, 0, 0], 'ry' => 0] + $S->data();
    // 同じ形の家 12 軒（隙間 1.5m、北の列は南を向き、南の列は北を向く）
    $house = pl_street_house();
    $cover = [];
    foreach ([-2750, -1750, -750, 750, 1750, 2750] as $x) {
        $items[] = ['t' => 'shouse', 'o' => [$x, 0, -900], 'ry' => M_PI] + $house;
        $items[] = ['t' => 'shouse', 'o' => [$x, 0, 1750], 'ry' => 0] + $house;
        $cover[] = [$x - 470, -1450, $x + 470, -350, 900];
        $cover[] = [$x - 470, 1200, $x + 470, 2300, 900];
    }
    return [
        'cx' => 0, 'cz' => 0, 'x0' => -$Hf, 'z0' => -$Hf, 'q' => PL_Q, 'n' => PL_N, 'flat' => true,
        'h' => [], 'qt' => '', 'roads' => [], 'fences' => [], 'items' => $items, 'shafts' => [],
        'holes' => [$canyon], 'hw' => [[$canyon[0] - 20, -9000, $canyon[1] - 20, $canyon[2] + 20, -1400, $canyon[3] + 20]],
        'pi' => [['p' => [PL_GATE[0] - 70, 120, 425], 'kind' => 'plain_gate', 'label' => '[E] 扉を開ける']],
        'gate' => ['x' => PL_GATE[0], 'z0' => PL_GATE[1], 'z1' => PL_GATE[2], 'h' => 262, 'b' => [PL_GATE[0] - 4, 0, PL_GATE[1], PL_GATE[0] + 60, 262, PL_GATE[2]]],
        'cover' => $cover,
        'stats' => ['through' => 0, 'house' => 12, 'tower' => 0, 'lift' => 0, 'shaft' => 0, 'door' => 0, 'down' => 0, 'transit' => 2, 'fenceM' => 0],
    ];
}

/** セル（エレベーターのかご以外）：見た目はチャンクが描くので、セルは屋外の印だけ */
function pl_generate_cell(int $seed, int $gx, int $gz): array
{
    return [
        'gx'        => $gx,
        'gz'        => $gz,
        'area'      => 'plain',
        'biome'     => 'plain',
        'biomeName' => AREA_INFO['plain']['name'],
        'outdoor'   => true,
        'wallH'     => 300,
        'water'     => false,
        'isRareHybrid' => false,
        'isRoom'    => true,
        'isDoorway' => false,
        'zone'      => 'plain',
        'fogTop'    => false,
        'noVisual'  => true,
        'voidRect'  => null,
        'atrium'    => null,
        'inRoom'    => false,
        'level'     => 1,
        'depth'     => 0,
        'pillar'    => null,
        'headers'   => [],
        'guide'     => null,
        'walls'     => ['N' => false, 'S' => false, 'W' => false, 'E' => false],
        'steps'     => (object)[],
        'edges'     => (object)[],
        'silent'    => false,
        'props'     => [],
        'interact'  => null,
        'house'     => null,
        'lightBad'  => false,
        'lightOff'  => true,
        'up'        => null,
        'stair'     => null,
    ];
}
