<?php
declare(strict_types=1);

/**
 * 駐車場（parking）：深夜の屋外の地上駐車場＋壁の無い混沌の立体駐車場（固定の骨格・シードで車の並びが変わる）。
 *
 * 座標は cm（x 東・y 上・z 南）。セル 340cm。マップは gx -9..9 × gz -4..16（外周は偽の鏡のガラス）。
 * - 立体駐車場（x 680..3400 × z 1020..5780）：内壁なし。床スラブ 2F〜5F＋屋上（y 380/760/1140/1520/1900）、柱、ガードレールの断片だけ。
 *   西の 2 本の帯（A：x 680..1020、B：1020..1360）を交互にのぼる斜路（12.6°）。交差するデッキ・床から突き出す傾いたスラブ・
 *   北の 90° に立てたスラブ（壁歩きで 2F へ）。
 * - 地上：西の空き地に途切れた長いスロープ S（表裏の 180° 走行・ジャンプで越える隙間）、車道の真ん中の信号機、途切れた横断歩道、
 *   倒れた標識、満車 FULL、ナトリウム灯。
 * - 出口：屋上のエレベーター（[E]）／4F（L3）の西から分岐する C1 風の高架（入ると一方通行の滑走 → 暗いトンネルへ落ちて別エリア）。
 * - 外周：雨筋のガラスの奥に、近くのスラブ・柱・車・街灯を鏡写しに置く（プレイヤーと融合体は映らない）。
 *
 * セルへの出力（cm）：hr（描く物）・hbox（当たり判定：{b} の軸平行の箱か {o,h,q} の回転した箱）・hz（重力のゾーン）・hw（落下ワープ）・
 * pi（[E] の対象）・cover（雨の当たらない屋根）。
 */

const PK_CS = 340;
const PK_X0 = -3060;
const PK_X1 = 3400;
const PK_Z0 = -1360;
const PK_Z1 = 5780;
const PK_GX0 = 680;          // 立体駐車場
const PK_GZ0 = 1020;
const PK_LV = [1 => 380, 2 => 760, 3 => 1140, 4 => 1520, 5 => 1900];
const PK_T = 30;             // スラブの厚み
const PK_MIRROR_D = 1600;    // 鏡に写す距離
const PK_SLOPE = 0.21988;    // atan(380/1700)

function pk_rng(int $seed): Closure
{
    $s = (coord_hash($seed, 9241, 17, 577) | 1) & 0xffffffff;
    return function (int $n) use (&$s): int {
        $s ^= ($s << 13) & 0xffffffff;
        $s ^= $s >> 17;
        $s ^= ($s << 5) & 0xffffffff;
        $s &= 0xffffffff;
        return $n > 0 ? $s % $n : 0;
    };
}

// ---- 四元数（[x, y, z, w]） ----
function pk_qaxis(float $ax, float $ay, float $az, float $a): array
{
    $l = sqrt($ax * $ax + $ay * $ay + $az * $az) ?: 1.0;
    $s = sin($a / 2);
    return [$ax / $l * $s, $ay / $l * $s, $az / $l * $s, cos($a / 2)];
}

function pk_qmul(array $a, array $b): array
{
    return [
        $a[3] * $b[0] + $a[0] * $b[3] + $a[1] * $b[2] - $a[2] * $b[1],
        $a[3] * $b[1] - $a[0] * $b[2] + $a[1] * $b[3] + $a[2] * $b[0],
        $a[3] * $b[2] + $a[0] * $b[1] - $a[1] * $b[0] + $a[2] * $b[3],
        $a[3] * $b[3] - $a[0] * $b[0] - $a[1] * $b[1] - $a[2] * $b[2],
    ];
}

function pk_qrot(array $q, array $v): array
{
    [$x, $y, $z, $w] = $q;
    $tx = 2 * ($y * $v[2] - $z * $v[1]);
    $ty = 2 * ($z * $v[0] - $x * $v[2]);
    $tz = 2 * ($x * $v[1] - $y * $v[0]);
    return [
        $v[0] + $w * $tx + $y * $tz - $z * $ty,
        $v[1] + $w * $ty + $z * $tx - $x * $tz,
        $v[2] + $w * $tz + $x * $ty - $y * $tx,
    ];
}

/** 回転した箱の外接箱 [x0,y0,z0,x1,y1,z1] */
function pk_obb_aabb(array $o, array $h, array $q): array
{
    $lo = [INF, INF, INF];
    $hi = [-INF, -INF, -INF];
    foreach ([-1, 1] as $sx) {
        foreach ([-1, 1] as $sy) {
            foreach ([-1, 1] as $sz) {
                $p = pk_qrot($q, [$sx * $h[0], $sy * $h[1], $sz * $h[2]]);
                for ($i = 0; $i < 3; $i++) {
                    $lo[$i] = min($lo[$i], $o[$i] + $p[$i]);
                    $hi[$i] = max($hi[$i], $o[$i] + $p[$i]);
                }
            }
        }
    }
    return [$lo[0], $lo[1], $lo[2], $hi[0], $hi[1], $hi[2]];
}

/** 斜路（帯の幅 w、x 中央 cx）：低い端 (zLo, yLo) → 高い端 (zHi, yHi) の上面を通る回転した箱 */
function pk_ramp(float $cx, float $w, float $zLo, float $yLo, float $zHi, float $yHi): array
{
    $dz = $zHi - $zLo;
    $dy = $yHi - $yLo;
    $len = sqrt($dz * $dz + $dy * $dy);
    // 局所 +z を斜面に沿って z が増える向き (0, uy, uz) に合わせる（x 軸まわり a）。局所 +y が上向きの法線になる
    [$uy, $uz] = $dz > 0 ? [$dy / $len, $dz / $len] : [-$dy / $len, -$dz / $len];
    $a = atan2(-$uy, $uz);
    $q = pk_qaxis(1, 0, 0, $a);
    $n = pk_qrot($q, [0, 1, 0]);
    $mid = [$cx, ($yLo + $yHi) / 2, ($zLo + $zHi) / 2];
    $o = [$mid[0] - $n[0] * PK_T / 2, $mid[1] - $n[1] * PK_T / 2, $mid[2] - $n[2] * PK_T / 2];
    return ['o' => $o, 'h' => [$w / 2, PK_T / 2, $len / 2], 'q' => $q, 'n' => $n];
}

const PK_CAR = [
    'car_sedan'  => [176, 145, 440],
    'car_dented' => [176, 144, 434],
    'car_van'    => [176, 190, 450],
];
const PK_TINTS = [0x141416, 0x1a1a1c, 0x202124, 0x26282b, 0x2e3033, 0x34363a, 0x3d3f43, 0x45474b, 0x15181f, 0x231b1b, 0x1c2520, 0x2b2a26];

function pk_map(int $seed): array
{
    static $memo = [];
    if (isset($memo[$seed])) {
        return $memo[$seed];
    }
    if (count($memo) > 6) {
        $memo = [];
    }
    return $memo[$seed] = pk_build($seed);
}

function pk_build(int $seed): array
{
    $rnd = pk_rng($seed);
    $frand = fn(): float => $rnd(100000) / 100000;
    $R = [];      // 描く物
    $B = [];      // 当たり判定
    $Z = [];      // ゾーン
    $W = [];      // ワープ
    $PI = [];     // [E] の対象
    $occ = [];    // 車を置かない長方形 [x0,z0,x1,z1]
    $box = function (array $b, ?string $m, bool $col = true) use (&$R, &$B): void {
        if ($m !== null) {
            $R[] = ['t' => 'box', 'b' => $b, 'm' => $m];
        }
        if ($col) {
            $B[] = ['b' => $b];
        }
    };
    $obox = function (array $o, array $h, array $q, ?string $m, bool $col = true) use (&$R, &$B): void {
        if ($m !== null) {
            $R[] = ['t' => 'obox', 'o' => $o, 'h' => $h, 'q' => $q, 'm' => $m];
        }
        if ($col) {
            $B[] = ['o' => $o, 'h' => $h, 'q' => $q];
        }
    };

    // ---- 地面（全面のアスファルト。描くのはセルの床） ----
    $box([PK_X0, -60, PK_Z0, PK_X1, 0, PK_Z1], null);
    // 外周：偽の鏡のガラス（当たり判定は外側の厚い箱）
    $glassH = 2800;
    $R[] = ['t' => 'glass', 'b' => [PK_X0, 0, PK_Z0, PK_X0 + 4, $glassH, PK_Z1], 'n' => [1, 0, 0]];
    $R[] = ['t' => 'glass', 'b' => [PK_X1 - 4, 0, PK_Z0, PK_X1, $glassH, PK_Z1], 'n' => [-1, 0, 0]];
    $R[] = ['t' => 'glass', 'b' => [PK_X0 + 4, 0, PK_Z0, PK_X1 - 4, $glassH, PK_Z0 + 4], 'n' => [0, 0, 1]];
    $R[] = ['t' => 'glass', 'b' => [PK_X0 + 4, 0, PK_Z1 - 4, PK_X1 - 4, $glassH, PK_Z1], 'n' => [0, 0, -1]];
    // ガラスの桟（縦の細い枠）
    for ($x = PK_X0 + 680; $x < PK_X1; $x += 680) {
        $R[] = ['t' => 'box', 'b' => [$x - 6, 0, PK_Z0 + 4, $x + 6, $glassH, PK_Z0 + 14], 'm' => 'rail'];
        $R[] = ['t' => 'box', 'b' => [$x - 6, 0, PK_Z1 - 14, $x + 6, $glassH, PK_Z1 - 4], 'm' => 'rail'];
    }
    for ($z = PK_Z0 + 680; $z < PK_Z1; $z += 680) {
        $R[] = ['t' => 'box', 'b' => [PK_X0 + 4, 0, $z - 6, PK_X0 + 14, $glassH, $z + 6], 'm' => 'rail'];
        $R[] = ['t' => 'box', 'b' => [PK_X1 - 14, 0, $z - 6, PK_X1 - 4, $glassH, $z + 6], 'm' => 'rail'];
    }
    // ガラスの当たり：境界のすぐ内側（外側の箱はマップのセルの外になり、読み込まれない）
    $box([PK_X0, -100, PK_Z0, PK_X0 + 4, 3400, PK_Z1], null);
    $box([PK_X1 - 4, -100, PK_Z0, PK_X1, 3400, PK_Z1], null);
    $box([PK_X0, -100, PK_Z0, PK_X1, 3400, PK_Z0 + 4], null);
    $box([PK_X0, -100, PK_Z1 - 4, PK_X1, 3400, PK_Z1], null);
    $W[] = [PK_X0 - 200, -4000, PK_Z0 - 200, PK_X1 + 200, -700, PK_Z1 + 200];

    // ---- 立体駐車場：床スラブ ----
    $decks = [];   // [level, x0, z0, x1, z1]
    foreach ([1, 3] as $k) {
        $decks[] = [$k, 680, 1020, 1360, 2720];
    }
    foreach ([2, 4] as $k) {
        $decks[] = [$k, 680, 4420, 1360, 5780];
    }
    $decks[] = [5, 680, 1020, 1360, 2720];
    // 主部（x 1360..3400）：階ごとに欠け・ずれ
    $decks[] = [1, 1360, 1020, 3400, 3740];
    $decks[] = [1, 1360, 3740, 2040, 4420];
    $decks[] = [1, 2720, 3740, 3400, 4420];
    $decks[] = [1, 1360, 4420, 3400, 5780];
    $decks[] = [2, 1360, 1020, 2380, 3740];
    $decks[] = [2, 2380, 1020, 3400, 1700];
    $decks[] = [2, 3060, 1700, 3400, 2380];
    $decks[] = [2, 2380, 2380, 3400, 3740];
    $decks[] = [2, 1700, 3740, 3400, 5780];      // x 1360..1700 は抜けている（帯との間はジャンプ）
    $decks[] = [3, 1360, 1020, 3400, 2720];
    $decks[] = [3, 2040, 2720, 3400, 5100];
    $decks[] = [4, 1700, 2040, 3400, 5780];
    $decks[] = [5, 1360, 1020, 3400, 4080];
    $slabAt = function (int $k, float $x, float $z) use (&$decks): bool {
        foreach ($decks as [$kk, $x0, $z0, $x1, $z1]) {
            if ($kk === $k && $x >= $x0 && $x <= $x1 && $z >= $z0 && $z <= $z1) {
                return true;
            }
        }
        return false;
    };
    foreach ($decks as [$k, $x0, $z0, $x1, $z1]) {
        $y = PK_LV[$k];
        $box([$x0, $y - PK_T, $z0, $x1, $y, $z1], 'conc');
        // 縁の黄色い線
        $R[] = ['t' => 'box', 'b' => [$x0, $y, $z0, $x1, $y + 0.6, $z0 + 12], 'm' => 'yellow'];
        $R[] = ['t' => 'box', 'b' => [$x0, $y, $z1 - 12, $x1, $y + 0.6, $z1], 'm' => 'yellow'];
    }
    // 斜路（帯 A は北へ、帯 B は南へのぼる）
    $ramps = [];
    for ($k = 1; $k <= 5; $k++) {
        $y0 = $k === 1 ? 0 : PK_LV[$k - 1];
        $y1 = PK_LV[$k];
        $ramps[] = $k % 2 === 1 ? pk_ramp(850, 340, 4420, $y0, 2720, $y1) : pk_ramp(1190, 340, 2720, $y0, 4420, $y1);
    }
    foreach ($ramps as $rp) {
        $obox($rp['o'], $rp['h'], $rp['q'], 'conc');
        // 中央の白い矢印の線
        $obox(pk_add($rp['o'], pk_mul($rp['n'], PK_T / 2 + 0.6)), [8, 0.6, $rp['h'][2] - 60], $rp['q'], 'paint', false);
    }
    // 交差するデッキ（2F と 3F の間を斜めに横切る）・床から突き出す傾いたスラブ（4F）
    $obox([2420, 600, 2900], [1150, 15, 210], pk_qaxis(0, 1, 0, 0.62), 'conc');
    $obox([2760, 1150, 4100], [480, 15, 820], pk_qmul(pk_qaxis(0, 1, 0, 0.32), pk_qaxis(1, 0, 0, -0.24)), 'conc');
    // 宙に浮いた 90° 横倒しのスラブ（5F の南の縁の外、飾り）
    $obox([2200, 1300, 5500], [700, 260, 15], pk_qaxis(0, 0, 1, 0.08), 'conc');
    // 北の 90° に立てたスラブ：地上から壁歩きで 2F（L1）へ
    $box([1360, 0, 900, 2040, 420, 940], 'conc');
    $Z[] = ['b' => [1400, -5, 820, 2000, 110, 902], 'from' => [0, 1, 0], 'up' => [0, 0, -1], 'move' => [0, 0, 1]];
    $Z[] = ['b' => [1360, 425, 800, 2040, 700, 905], 'from' => [0, 0, -1], 'up' => [0, 1, 0], 'pos' => [null, 440, 1160]];
    $Z[] = ['b' => [1360, -5, 800, 2040, 90, 905], 'from' => [0, 0, -1], 'up' => [0, 1, 0], 'move' => [0, -1, 0]];

    // ---- 柱（スラブを貫いて、その位置のいちばん上のスラブまで。いくつかは途中で折れている） ----
    foreach ([1400, 2080, 2760, 3340] as $px) {
        foreach ([1060, 1740, 2420, 3100, 3780, 4460, 5140, 5720] as $pz) {
            $top = 0;
            for ($k = 5; $k >= 1; $k--) {
                if ($slabAt($k, $px, $pz)) {
                    $top = PK_LV[$k];
                    break;
                }
            }
            if ($top === 0) {
                $top = 760 + 380 * $rnd(3);
            }
            if ($rnd(7) === 0) {
                $top = max(260, $top - 200 - $rnd(300));   // 折れた柱
            }
            $box([$px - 30, 0, $pz - 30, $px + 30, $top, $pz + 30], 'pillar');
            $occ[] = [$px - 40, $pz - 40, $px + 40, $pz + 40];
        }
    }
    // ---- ガードレールの断片（北と西の縁。切れ目だらけ） ----
    foreach ($decks as [$k, $x0, $z0, $x1, $z1]) {
        if ($x0 < 1360) {
            continue;
        }
        $y = PK_LV[$k];
        for ($x = $x0 + 40; $x < $x1 - 200; $x += 340) {
            if ($rnd(3) === 0 || $z0 <= 1020 && $x < 1400) {
                continue;
            }
            $len = 140 + $rnd(180);
            $box([$x, $y, $z0 + 4, $x + $len, $y + 92, $z0 + 14], 'rail');
        }
        if ($x0 > 1360 || !$slabAt($k, 1300, ($z0 + $z1) / 2)) {
            for ($z = $z0 + 40; $z < $z1 - 200; $z += 340) {
                if ($rnd(2) === 0) {
                    continue;
                }
                $box([$x0 + 4, $y, $z, $x0 + 14, $y + 92, $z + 120 + $rnd(200)], 'rail');
            }
        }
    }
    // ---- 照明：各階のスラブの裏（1F は L1 の裏）・屋上の街灯 ----
    foreach ([1740, 2420, 3060] as $lx) {
        foreach ([1400, 2160, 2900, 3660, 4400, 5400] as $lz) {
            for ($k = 1; $k <= 5; $k++) {
                if (!$slabAt($k, $lx, $lz)) {
                    continue;
                }
                $bad = $rnd(6) === 0;
                $R[] = ['t' => 'light', 'p' => [$lx, PK_LV[$k] - PK_T - 3, $lz], 'panel' => [30, 120], 'k' => 0.55, 'bad' => $bad, 'col' => 0xdfeaff, 'real' => ($lz % 2) === 0];
            }
        }
    }
    foreach ([[1500, 1160, 0.6], [3260, 3940, -2.4], [1500, 3940, 0.9]] as [$lx, $lz, $ry]) {
        $R[] = ['t' => 'proc', 'k' => 'lamp', 'p' => [$lx, PK_LV[5], $lz], 'ry' => $ry, 'h' => 620];
        $box([$lx - 12, PK_LV[5], $lz - 12, $lx + 12, PK_LV[5] + 620, $lz + 12], null);
    }
    // 屋上のエレベーター（[E] で別エリアへ）
    $R[] = ['t' => 'proc', 'k' => 'lift', 'p' => [3000, PK_LV[5], 1030], 'ry' => 0.0];
    $box([2840, PK_LV[5], 1020, 3160, PK_LV[5] + 300, 1170], null);
    $PI[] = ['p' => [3000, PK_LV[5] + 120, 1230], 'kind' => 'roof_lift', 'label' => '[E] ▲ ボタンを押す'];
    $R[] = ['t' => 'proc', 'k' => 'full', 'p' => [2500, PK_LV[5], 1200], 'ry' => 0.0];
    $box([2490, PK_LV[5], 1190, 2510, PK_LV[5] + 330, 1210], null);

    // ---- 地上：途切れた長いスロープ S（表と裏の 180°）・隙間 ----
    $s1 = pk_ramp(-1360, 680, 5100, 0, 3400, 380);
    $s2 = pk_ramp(-1360, 680, 3220, 420, 1520, 800);
    foreach ([$s1, $s2] as $sp) {
        $obox($sp['o'], $sp['h'], $sp['q'], 'conc');
        foreach ([-300, 300] as $ex) {
            $obox(pk_add(pk_add($sp['o'], [$ex, 0, 0]), pk_mul($sp['n'], PK_T / 2 + 0.6)), [5, 0.6, $sp['h'][2] - 20], $sp['q'], 'yellow', false);
        }
    }
    $occ[] = [-1720, 1480, -1000, 5140];
    $tanS = tan(PK_SLOPE);
    $under = fn(float $z): float => 800 - ($z - 1520) * $tanS - PK_T / cos(PK_SLOPE);
    // S2 の高い端：表 → 裏（縁の x 軸まわりに 180°）、裏 → 表
    $Z[] = ['b' => [-1700, 760, 1300, -1020, 920, 1510], 'from' => [0, 1, 0], 'up' => [0, -1, 0], 'move' => [0, 0, -1],
        'axis' => [1, 0, 0], 'pos' => [null, round($under(1590) - 3, 1), 1590]];
    $Z[] = ['b' => [-1700, 560, 1300, -1020, 870, 1517], 'from' => [0, -1, 0], 'up' => [0, 1, 0], 'move' => [0, 0, -1],
        'axis' => [1, 0, 0], 'pos' => [null, 796, 1560]];
    // 裏を歩いて隙間（低い端）まで来たら、普通の重力で地面へ落ちる（足をスラブの下へ出し、進む向きのまわりに 180° 回る＝向きを保つ）
    $Z[] = ['b' => [-1720, 100, 3200, -1000, 520, 3420], 'from' => [0, -1, 0], 'up' => [0, 1, 0], 'axis' => [0, 0, 1],
        'pos' => [null, round($under(3220) - 200, 1), null]];
    // スロープの裏に逆さまに貼り付いた車（S2 の裏）
    $qS = $s2['q'];
    $qFlip = pk_qmul($qS, pk_qaxis(0, 0, 1, M_PI));
    foreach ([[-1560, 2050, 0.05], [-1150, 2480, -0.08], [-1500, 2900, 3.1]] as [$cx, $cz, $yaw]) {
        $kind = $cx > -1300 ? 'car_van' : 'car_sedan';
        $uy = $under($cz);
        pk_car($R, $B, $kind, [$cx, $uy, $cz], pk_qmul($qFlip, pk_qaxis(0, 1, 0, $yaw)), PK_TINTS[$rnd(count(PK_TINTS))], 'flip');
    }
    // スロープの表に停まった車（傾いたまま）
    foreach ([[-1560, 4600], [-1180, 2300]] as [$cx, $cz]) {
        $sp = $cz > 3300 ? $s1 : $s2;
        $topY = $cz > 3300 ? 380 - ($cz - 3400) * $tanS : 800 - ($cz - 1520) * $tanS;
        pk_car($R, $B, $rnd(3) === 0 ? 'car_dented' : 'car_sedan', [$cx, $topY, $cz], pk_qmul($sp['q'], pk_qaxis(0, 1, 0, $rnd(2) ? 0.0 : M_PI)), PK_TINTS[$rnd(count(PK_TINTS))], 'slope');
    }

    // ---- 地上の道具：車道（x 0..340）の真ん中の信号機・途切れた横断歩道・倒れた標識・満車 FULL・街灯 ----
    $R[] = ['t' => 'proc', 'k' => 'signal', 'p' => [170, 0, 2380], 'ry' => 0.0];
    $box([155, 0, 2365, 185, 420, 2395], null);
    $occ[] = [-60, -400, 400, PK_Z1];
    foreach (range(0, 7) as $i) {
        if ($i === 2 || $i === 5) {
            continue;
        }
        $x = -150 + 90 * $i;
        $len = $i === 6 ? 140 : 300;
        $R[] = ['t' => 'box', 'b' => [$x, 0, 1600, $x + 45, 1.2, 1600 + $len], 'm' => 'paint'];
    }
    // 車道の白線（破線）
    for ($z = 500; $z < PK_Z1 - 200; $z += 600) {
        $R[] = ['t' => 'box', 'b' => [-10, 0, $z, 0, 1.0, $z + 300], 'm' => 'paint'];
        $R[] = ['t' => 'box', 'b' => [340, 0, $z, 350, 1.0, $z + 300], 'm' => 'paint'];
    }
    $R[] = ['t' => 'proc', 'k' => 'fallen', 'p' => [-380, 0, 3100], 'ry' => 0.4];
    $box([-560, 0, 3020, -200, 40, 3180], null);
    $occ[] = [-640, 2900, -120, 3300];
    $R[] = ['t' => 'proc', 'k' => 'full', 'p' => [560, 0, 700], 'ry' => 0.0];
    $box([550, 0, 690, 570, 330, 710], null);
    $occ[] = [480, 620, 640, 780];
    $lamps = [[-2380, -900], [-700, -900], [900, -900], [2400, -900], [-1900, 2200], [-1900, 4300], [-700, 1300],
        [-700, 3900], [-700, 5500], [500, 3000], [500, 5300]];
    foreach ($lamps as [$lx, $lz]) {
        $R[] = ['t' => 'proc', 'k' => 'lamp', 'p' => [$lx, 0, $lz], 'ry' => $lx < 170 ? M_PI / 2 : -M_PI / 2, 'h' => 800];
        $box([$lx - 12, 0, $lz - 12, $lx + 12, 800, $lz + 12], null);
        $occ[] = [$lx - 60, $lz - 60, $lx + 60, $lz + 60];
    }
    // かご（0,-1）の周り
    $occ[] = [-120, -460, 460, 420];

    // ---- C1 風の高架：L3（4F）の帯 A の西から分岐 → 巨大なバンクのループ → 暗いトンネルへ落ちる ----
    $box([0, 1110, 1700, 680, 1140, 2040], 'conc');                                 // 取り付けの橋（歩ける）
    $box([0, 1140, 1700, 680, 1230, 1712], 'rail');
    $box([0, 1140, 2028, 680, 1230, 2040], 'rail');
    $c1 = pk_c1_path();
    $Z[] = ['b' => [0, 1100, 1700, 110, 1360, 2040], 'from' => [0, 1, 0], 'up' => [0, 1, 0], 'move' => [-1, 0, 0], 'act' => 'c1'];
    // 標識（入口・ループの手前）
    $R[] = ['t' => 'proc', 'k' => 'gantry', 'p' => [300, 1140, 1870], 'ry' => M_PI / 2, 'w' => 340, 'text' => 'entry'];
    // 橋脚・街灯・標識（道路は hw の区切りでセルごとに描く）
    $pts = $c1['pts'];
    $n = count($pts);
    $acc = 0.0;
    $nextPier = 900.0;
    $nextLamp = 500.0;
    $signs = 0;
    for ($i = 1; $i < $n; $i++) {
        [$x, $y, $z] = $pts[$i];
        $acc += sqrt(($x - $pts[$i - 1][0]) ** 2 + ($z - $pts[$i - 1][2]) ** 2 + ($y - $pts[$i - 1][1]) ** 2);
        $tx = $x - $pts[$i - 1][0];
        $tz = $z - $pts[$i - 1][2];
        $tl = sqrt($tx * $tx + $tz * $tz) ?: 1.0;
        $sx = -$tz / $tl;   // 進行方向の右
        $sz = $tx / $tl;
        if ($acc >= $nextPier && $y > 260 && !pk_in($x, $z, [-1720, 1480, -1000, 5140]) && !pk_in($x, $z, [-60, -400, 400, PK_Z1])) {
            $nextPier = $acc + 1500;
            $box([$x - 70, 0, $z - 70, $x + 70, $y - 70, $z + 70], 'pillar');
            $occ[] = [$x - 300, $z - 300, $x + 300, $z + 300];
        }
        if ($acc >= $nextLamp && $y > 60 && $i < $c1['tube']) {
            $nextLamp = $acc + 1700;
            $bank = $c1['bank'][$i];
            $side = $bank >= 0 ? -1 : 1;    // バンクの外側
            $R[] = ['t' => 'proc', 'k' => 'hwlamp', 'p' => [$x + $sx * 330 * $side, $y + ($side > 0 ? -1 : 1) * sin($bank) * 330, $z + $sz * 330 * $side],
                'ry' => atan2($sx * -$side, $sz * -$side), 'h' => 650];
        }
        if ($signs < 2 && (($signs === 0 && $acc > 2300) || ($signs === 1 && $acc > 13800))) {
            $R[] = ['t' => 'proc', 'k' => 'gantry', 'p' => [$x, $y, $z], 'ry' => atan2($tx, $tz), 'w' => 760, 'text' => $signs === 0 ? 'loop' : 'tunnel', 'bank' => $c1['bank'][$i]];
            $signs++;
        }
    }
    // トンネルの坑口（地上の暗い口。中は滑走中だけ通る）
    $R[] = ['t' => 'proc', 'k' => 'portal', 'p' => [-2640, 0, 940], 'ry' => 0.0, 'z1' => 2300];
    $box([-3030, 0, 900, -2250, 1000, 2300], null);
    $occ[] = [-3060, 700, -2200, 2400];

    // ---- 車：地上の区画・立体駐車場の 1F と各階・半分埋まった車・柱に突き刺さった車・天井に逆さま ----
    $cars = 0;
    $place = function (float $x, float $y, float $z, float $ry, float $fill) use (&$R, &$B, &$occ, $rnd, $frand, &$cars): void {
        if ($frand() > $fill) {
            return;
        }
        $hx = abs(cos($ry)) * 95 + abs(sin($ry)) * 225;
        $hz = abs(sin($ry)) * 95 + abs(cos($ry)) * 225;
        if ($y < 1) {
            foreach ($occ as $o) {
                if ($x + $hx > $o[0] && $x - $hx < $o[2] && $z + $hz > $o[1] && $z - $hz < $o[3]) {
                    return;
                }
            }
        }
        $r = $rnd(100);
        $kind = $r < 26 ? 'car_dented' : ($r < 48 ? 'car_van' : 'car_sedan');
        $ry += ($frand() - 0.5) * 0.12;
        pk_car($R, $B, $kind, [$x + ($frand() - 0.5) * 30, $y, $z + ($frand() - 0.5) * 30], pk_qaxis(0, 1, 0, $ry), PK_TINTS[$rnd(count(PK_TINTS))], 'park');
        $cars++;
    };
    // 地上の区画
    for ($z = 3400; $z <= 5500; $z += 270) {
        $place(-2020, 0, $z, M_PI / 2 * ($rnd(2) ? 1 : -1), 0.95);
    }
    for ($z = 900; $z <= 5500; $z += 270) {
        $place(-500, 0, $z, M_PI / 2 * ($rnd(2) ? 1 : -1), 0.85);
    }
    for ($x = -2700; $x <= -1100; $x += 280) {
        $place($x, 0, -1050, $rnd(2) ? 0.0 : M_PI, 0.8);
    }
    // 立体駐車場の 1F と各階（柱の間に 2 台ずつ・4 列）
    foreach ([1570, 1910, 2250, 2590, 2900, 3200] as $cx) {
        foreach ([1400, 2900, 4400, 5400] as $cz) {
            $place($cx, 0, $cz, $rnd(2) ? 0.0 : M_PI, 0.78);
            for ($k = 1; $k <= 4; $k++) {
                if ($slabAt($k, $cx - 100, $cz - 230) && $slabAt($k, $cx + 100, $cz + 230) && !pk_in($cx, $cz, [2380, 1700, 3060, 2380])) {
                    $place($cx, PK_LV[$k], $cz, $rnd(2) ? 0.0 : M_PI, 0.55);
                }
            }
        }
    }
    // アスファルトに斜めに半分埋まった車
    $buried = [[-2300, 2700, 0.4, -0.5], [-900, 4800, 2.2, 0.45], [-1000, -400, -0.9, -0.6], [700, 3400, 0.2, 0.55],
        [-2500, -300, 1.7, -0.4], [2400, 0, 0.3, 0.5]];
    foreach ($buried as [$bx, $bz, $ry, $pitch]) {
        $q = pk_qmul(pk_qaxis(0, 1, 0, $ry), pk_qaxis(1, 0, 0, $pitch));
        pk_car($R, $B, $rnd(2) ? 'car_dented' : 'car_sedan', [$bx, -70 - $rnd(40), $bz], $q, PK_TINTS[$rnd(count(PK_TINTS))], 'buried');
    }
    // 柱に突き刺さった車（1F）
    foreach ([[2080, 3100, 0.35, -0.32], [2760, 4460, -0.5, 0.28]] as [$px, $pz, $ry, $pitch]) {
        $q = pk_qmul(pk_qaxis(0, 1, 0, $ry), pk_qmul(pk_qaxis(1, 0, 0, $pitch), pk_qaxis(0, 0, 1, 0.18)));
        $off = pk_qrot($q, [0, 0, 150]);
        pk_car($R, $B, 'car_dented', [$px + $off[0], -30, $pz + $off[2]], $q, PK_TINTS[$rnd(count(PK_TINTS))], 'pillar');
    }
    // 1F の天井（L1 の裏）に逆さまに貼り付いた車
    foreach ([[1910, 2160], [2900, 4100], [2250, 5100]] as [$cx, $cz]) {
        pk_car($R, $B, $rnd(2) ? 'car_van' : 'car_sedan', [$cx, PK_LV[1] - PK_T, $cz], pk_qmul(pk_qaxis(0, 0, 1, M_PI), pk_qaxis(0, 1, 0, $frand() * 0.3)), PK_TINTS[$rnd(count(PK_TINTS))], 'flip');
    }

    // ---- 白線：地上の区画・各階 ----
    foreach ([1400, 2900, 4400, 5400] as $cz) {
        foreach ([1400, 1740, 2080, 2420, 2760, 3060, 3380] as $lx) {
            $R[] = ['t' => 'box', 'b' => [$lx - 5, 0, $cz - 250, $lx + 5, 1.0, $cz + 250], 'm' => 'paint'];
            for ($k = 1; $k <= 4; $k++) {
                if ($slabAt($k, $lx, $cz - 250) && $slabAt($k, $lx, $cz + 250)) {
                    $R[] = ['t' => 'box', 'b' => [$lx - 5, PK_LV[$k], $cz - 250, $lx + 5, PK_LV[$k] + 1.0, $cz + 250], 'm' => 'paint'];
                }
            }
        }
    }
    for ($z = 3265; $z <= 5635; $z += 270) {
        $R[] = ['t' => 'box', 'b' => [-2270, 0, $z - 5, -1780, 1.0, $z + 5], 'm' => 'paint'];
    }
    for ($z = 765; $z <= 5635; $z += 270) {
        $R[] = ['t' => 'box', 'b' => [-750, 0, $z - 5, -260, 1.0, $z + 5], 'm' => 'paint'];
    }

    // ---- 偽の鏡：外周のガラスの奥に、近くの物を鏡写しで置く（プレイヤー・融合体は描かない） ----
    $planes = [['x', PK_X0], ['x', PK_X1], ['z', PK_Z0], ['z', PK_Z1]];
    $mir = [];
    foreach ($R as $idx => $it) {
        if (!in_array($it['t'], ['box', 'obox', 'car', 'light', 'proc'], true) || in_array($it['k'] ?? '', ['portal', 'gantry', 'hwlamp'], true)) {
            continue;
        }
        $bb = pk_item_aabb($it);
        foreach ($planes as [$ax, $v]) {
            $i0 = $ax === 'x' ? 0 : 2;
            $d = $v < 0 ? $bb[$i0] - $v : $v - $bb[$i0 + 3];
            if ($d < -1 || $d > ($it['t'] === 'car' ? 1100 : PK_MIRROR_D)) {
                continue;
            }
            $m = pk_mirror_item($it, $ax, (float)$v);
            $m['mir'] = 1;
            $m['src'] = $idx;
            $mir[] = $m;
        }
    }
    // 鏡の向こうの地面
    $gw = PK_MIRROR_D + 400;
    $mir[] = ['t' => 'box', 'b' => [PK_X0 - $gw, -2, PK_Z0 - $gw, PK_X0, 0, PK_Z1 + $gw], 'm' => 'asph', 'mir' => 1, 'cell' => [PK_X0 + 10, PK_Z0 + 3000]];
    $mir[] = ['t' => 'box', 'b' => [PK_X1, -2, PK_Z0 - $gw, PK_X1 + $gw, 0, PK_Z1 + $gw], 'm' => 'asph', 'mir' => 1, 'cell' => [PK_X1 - 10, PK_Z0 + 3000]];
    $mir[] = ['t' => 'box', 'b' => [PK_X0, -2, PK_Z0 - $gw, PK_X1, 0, PK_Z0], 'm' => 'asph', 'mir' => 1, 'cell' => [0, PK_Z0 + 10]];
    $mir[] = ['t' => 'box', 'b' => [PK_X0, -2, PK_Z1, PK_X1, 0, PK_Z1 + $gw], 'm' => 'asph', 'mir' => 1, 'cell' => [0, PK_Z1 - 10]];

    // ---- セルへ配る ----
    $M = ['cells' => [], 'render' => [], 'box' => [], 'zones' => [], 'warps' => [], 'pi' => [], 'c1' => $c1, 'cars' => 0, 'mirrored' => 0];
    for ($gz = intdiv(PK_Z0, PK_CS); $gz < intdiv(PK_Z1, PK_CS); $gz++) {
        for ($gx = intdiv(PK_X0, PK_CS); $gx < intdiv(PK_X1, PK_CS); $gx++) {
            $M['cells']["$gx,$gz"] = true;
        }
    }
    $cellOf = function (float $x, float $z): string {
        $gx = max(intdiv(PK_X0, PK_CS), min(intdiv(PK_X1, PK_CS) - 1, floor_div_int((int)floor($x), PK_CS)));
        $gz = max(intdiv(PK_Z0, PK_CS), min(intdiv(PK_Z1, PK_CS) - 1, floor_div_int((int)floor($z), PK_CS)));
        return "$gx,$gz";
    };
    $cellsOf = function (array $bb) use (&$M): array {
        $out = [];
        $gx0 = floor_div_int((int)floor($bb[0]), PK_CS);
        $gx1 = floor_div_int((int)ceil($bb[3]) - 1, PK_CS);
        $gz0 = floor_div_int((int)floor($bb[2]), PK_CS);
        $gz1 = floor_div_int((int)ceil($bb[5]) - 1, PK_CS);
        for ($gz = $gz0; $gz <= $gz1; $gz++) {
            for ($gx = $gx0; $gx <= $gx1; $gx++) {
                if (isset($M['cells']["$gx,$gz"])) {
                    $out[] = "$gx,$gz";
                }
            }
        }
        return $out;
    };
    foreach ($R as $it) {
        if ($it['t'] === 'box' || $it['t'] === 'glass') {
            // 軸平行の箱はセルの境目で切って配る（大きなスラブでも、そのセルの分だけ描く）
            foreach (pk_split($it['b']) as [$key, $piece]) {
                if (isset($M['cells'][$key])) {
                    $M['render'][$key][] = ['b' => $piece] + $it;
                }
            }
            continue;
        }
        if ($it['t'] === 'car') {
            $M['cars']++;
        }
        $c = pk_item_center($it);
        $M['render'][$cellOf($c[0], $c[2])][] = $it;
    }
    foreach ($mir as $it) {
        $src = isset($it['src']) ? pk_item_center($R[$it['src']]) : [$it['cell'][0], 0, $it['cell'][1]];
        unset($it['src'], $it['cell']);
        $M['render'][$cellOf($src[0], $src[2])][] = $it;
        $M['mirrored']++;
    }
    foreach ($B as $b) {
        if (isset($b['b'])) {
            foreach (pk_split($b['b']) as [$key, $piece]) {
                if (isset($M['cells'][$key])) {
                    $M['box'][$key][] = ['b' => $piece];
                }
            }
        } else {
            foreach ($cellsOf(pk_obb_aabb($b['o'], $b['h'], $b['q'])) as $key) {
                $M['box'][$key][] = $b;
            }
        }
    }
    foreach ($Z as $z) {
        if (($z['act'] ?? '') === 'c1') {
            $z['slide'] = ['id' => 'c1', 'path' => $c1['path'], 'bank' => $c1['bank'], 'tube' => $c1['tube']];
        }
        foreach ($cellsOf($z['b']) as $key) {
            $M['zones'][$key][] = $z;
        }
    }
    foreach ($W as $w) {
        foreach ($cellsOf($w) as $key) {
            $M['warps'][$key][] = $w;
        }
    }
    foreach ($PI as $p) {
        $M['pi'][$cellOf($p['p'][0], $p['p'][2])][] = $p;
    }
    // 高架の道路・トンネル：16 点ごとに区切り、中点のセルで描く
    $pts = $c1['pts'];
    $n = count($pts);
    for ($i = 0; $i < $n - 1; $i += 12) {
        $j = min($n - 1, $i + 13);
        $mid = $pts[intdiv($i + $j, 2)];
        $seg = ['t' => 'hw', 'pts' => array_slice($pts, $i, $j - $i + 1), 'bank' => array_slice($c1['bank'], $i, $j - $i + 1), 'i0' => $i, 'tube' => $c1['tube']];
        $M['render'][$cellOf($mid[0], $mid[2])][] = $seg;
    }
    $M['carList'] = array_values(array_filter($R, fn($it) => $it['t'] === 'car'));
    $M['decks'] = $decks;
    return $M;
}

function pk_add(array $a, array $b): array
{
    return [$a[0] + $b[0], $a[1] + $b[1], $a[2] + $b[2]];
}

function pk_mul(array $a, float $k): array
{
    return [$a[0] * $k, $a[1] * $k, $a[2] * $k];
}

function pk_in(float $x, float $z, array $r): bool
{
    return $x >= $r[0] && $x <= $r[2] && $z >= $r[1] && $z <= $r[3];
}

/** 車 1 台（描画＋回転した箱の当たり判定）。p は原点（タイヤの接地面の中心）、q は向き */
function pk_car(array &$R, array &$B, string $kind, array $p, array $q, int $tint, string $how): void
{
    [$w, $h, $l] = PK_CAR[$kind];
    $R[] = ['t' => 'car', 'k' => $kind, 'p' => array_map(fn($v) => round($v, 1), $p), 'q' => array_map(fn($v) => round($v, 5), $q), 'tint' => $tint, 'how' => $how];
    $c = pk_qrot($q, [0, $h / 2, 0]);
    $B[] = ['o' => [$p[0] + $c[0], $p[1] + $c[1], $p[2] + $c[2]], 'h' => [$w / 2 - 4, $h / 2 - 6, $l / 2 - 8], 'q' => $q];
}

function pk_item_aabb(array $it): array
{
    switch ($it['t']) {
        case 'box':
        case 'glass':
            return $it['b'];
        case 'obox':
            return pk_obb_aabb($it['o'], $it['h'], $it['q']);
        case 'car':
            [$w, $h, $l] = PK_CAR[$it['k']];
            $c = pk_qrot($it['q'], [0, $h / 2, 0]);
            return pk_obb_aabb(pk_add($it['p'], $c), [$w / 2, $h / 2, $l / 2], $it['q']);
        default:
            $p = $it['p'];
            return [$p[0] - 60, $p[1], $p[2] - 60, $p[0] + 60, $p[1] + 400, $p[2] + 60];
    }
}

function pk_item_center(array $it): array
{
    if ($it['t'] === 'hw') {
        return $it['pts'][intdiv(count($it['pts']), 2)];
    }
    $b = pk_item_aabb($it);
    return [($b[0] + $b[3]) / 2, ($b[1] + $b[4]) / 2, ($b[2] + $b[5]) / 2];
}

/** 鏡写し（軸 ax の平面 v）。回転は S R S、車は左右対称なので負の拡大を使わずに同じ形で置ける */
function pk_mirror_item(array $it, string $ax, float $v): array
{
    $i = $ax === 'x' ? 0 : 2;
    $mq = function (array $q) use ($ax): array {
        return $ax === 'x' ? [$q[0], -$q[1], -$q[2], $q[3]] : [-$q[0], -$q[1], $q[2], $q[3]];
    };
    $m = $it;
    switch ($it['t']) {
        case 'box':
            $b = $it['b'];
            $b[$i] = 2 * $v - $it['b'][$i + 3];
            $b[$i + 3] = 2 * $v - $it['b'][$i];
            $m['b'] = $b;
            break;
        case 'obox':
            $m['o'][$i] = 2 * $v - $it['o'][$i];
            $m['q'] = $mq($it['q']);
            break;
        case 'car':
            $m['p'][$i] = 2 * $v - $it['p'][$i];
            // x の鏡：左右対称なので S R S のまま。z の鏡：前後が逆になるので、さらに y まわり 180°
            $m['q'] = $ax === 'x' ? $mq($it['q']) : pk_qmul($mq($it['q']), [0, 1, 0, 0]);
            break;
        default:
            $m['p'][$i] = 2 * $v - $it['p'][$i];
            if (isset($it['ry'])) {
                $m['ry'] = $ax === 'x' ? -$it['ry'] : M_PI - $it['ry'];
            }
            if ($it['t'] === 'light') {
                $m['real'] = false;
            }
    }
    return $m;
}

/** 軸平行の箱をセルの境目で切る：[[key, piece], ...] */
function pk_split(array $b): array
{
    $out = [];
    $gx0 = floor_div_int((int)floor($b[0]), PK_CS);
    $gx1 = floor_div_int((int)ceil($b[3]) - 1, PK_CS);
    $gz0 = floor_div_int((int)floor($b[2]), PK_CS);
    $gz1 = floor_div_int((int)ceil($b[5]) - 1, PK_CS);
    for ($gz = $gz0; $gz <= $gz1; $gz++) {
        for ($gx = $gx0; $gx <= $gx1; $gx++) {
            $x0 = max($b[0], $gx * PK_CS);
            $x1 = min($b[3], ($gx + 1) * PK_CS);
            $z0 = max($b[2], $gz * PK_CS);
            $z1 = min($b[5], ($gz + 1) * PK_CS);
            if ($x1 - $x0 > 0.01 && $z1 - $z0 > 0.01) {
                $out[] = ["$gx,$gz", [$x0, $b[1], $z0, $x1, $b[4], $z1]];
            }
        }
    }
    return $out;
}

/**
 * C1 風の高架の中心線（cm）とバンク（右が下がる向きが正）。
 * 西へ → 右へ 90° → 北へ → 左へ 540° の巨大なループ（下りながら）→ 南へ下って地面の坑口 → 暗いトンネルを急降下。
 * path は m（app.js の滑走）、tube はトンネル（地下）の始まりの点の番号
 */
function pk_c1_path(): array
{
    $segs = [
        [700, 0, -20],
        [1100, 90, -60],       // 半径 700
        [600, 0, -60],
        [650 * 3 * M_PI, -540, -730],
        [1400, 0, -350],
        [1200, 0, -1500],
        [1500, 0, -900],
    ];
    $p = [60.0, 1140.0, 1870.0];
    $h = [-1.0, 0.0];
    $pts = [$p];
    $curv = [0.0];
    $ds = 150.0;
    foreach ($segs as [$len, $turn, $dy]) {
        $n = max(1, (int)ceil($len / $ds));
        $da = deg2rad($turn) / $n;
        $step = $len / $n;
        for ($i = 0; $i < $n; $i++) {
            $c = cos($da);
            $s = sin($da);
            $h = [$h[0] * $c - $h[1] * $s, $h[0] * $s + $h[1] * $c];
            $p = [$p[0] + $h[0] * $step, $p[1] + $dy / $n, $p[2] + $h[1] * $step];
            $pts[] = $p;
            $curv[] = $da / $step;
        }
    }
    // バンク：曲率に比例（最大 34°）、なめらかに
    $n = count($pts);
    $bank = [];
    for ($i = 0; $i < $n; $i++) {
        $sum = 0.0;
        $cnt = 0;
        for ($j = max(0, $i - 5); $j <= min($n - 1, $i + 5); $j++) {
            $sum += $curv[$j];
            $cnt++;
        }
        $bank[] = round(max(-0.6, min(0.6, ($sum / $cnt) * 600)), 4);
    }
    $tube = $n - 1;
    for ($i = 0; $i < $n; $i++) {
        if ($pts[$i][1] < 40) {
            $tube = max(1, $i - 1);
            break;
        }
    }
    $pts = array_map(fn($q) => [round($q[0], 1), round($q[1], 1), round($q[2], 1)], $pts);
    return ['pts' => $pts, 'bank' => $bank, 'tube' => $tube,
        'path' => array_map(fn($q) => [round($q[0] / 100, 3), round($q[1] / 100, 3), round($q[2] / 100, 3)], $pts)];
}

function pk_map_cell(int $seed, int $gx, int $gz): bool
{
    return isset(pk_map($seed)['cells']["$gx,$gz"]);
}

function pk_generate_cell(int $seed, int $gx, int $gz): ?array
{
    $M = pk_map($seed);
    $key = "$gx,$gz";
    if (!isset($M['cells'][$key])) {
        return null;
    }
    return [
        'gx'        => $gx,
        'gz'        => $gz,
        'area'      => 'parking',
        'biome'     => 'parking',
        'biomeName' => AREA_INFO['parking']['name'],
        'outdoor'   => true,
        'wallH'     => AREA_INFO['parking']['wallH'],
        'water'     => false,
        'isRareHybrid' => false,
        'isRoom'    => false,
        'isDoorway' => false,
        'zone'      => 'lot',
        'fogTop'    => false,
        'noVisual'  => true,      // 屋外：7 API の画像・本は置かない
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
        'hr'        => $M['render'][$key] ?? [],
        'hbox'      => $M['box'][$key] ?? [],
        'hz'        => $M['zones'][$key] ?? [],
        'hw'        => $M['warps'][$key] ?? [],
        'pi'        => $M['pi'][$key] ?? [],
        'cover'     => [[PK_GX0, PK_GZ0, PK_X1, PK_Z1, PK_LV[5]]],
        'pkBounds'  => [PK_X0, PK_Z0, PK_X1, PK_Z1],
    ];
}
