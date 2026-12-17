<?php
declare(strict_types=1);

/**
 * Level 0（ロビー）の有限マップ：docs/stage_map_v5 の 48×48（1 マス 3.4m、約 163m 四方）
 * Solid-First ＋ 重み付き A* 細廊下。シードごとに 1 枚（メモ化）。
 *
 * - 盤面全体を躯体（null）で埋め、部屋どうしの間に 3 マスの余白を空けて置く。掘っていないセルはすべて壁で閉じる
 * - 地下倉庫（開始前室・5×5）→ 鉄扉 → 開始部屋（4×5）→ 東の出入口 → クランクの先のロング廊下（18〜22 マス、床の案内テープ）
 *   ロング廊下には入口 1 つの途中部屋（1 つは低天井）、西端から北へ 2 段目のクランク廊下
 * - 吹き抜け（高天井 13.5m）・ELV ▲1F（かご）・スケール崩壊廊下（2 マス幅、天井 1.9m → 14m）・柱の大広間・
 *   低天井の小部屋（2.5m、1 つに白いベッド）・2 階建ての棟（1F↔2F の階段室）・ふつうの部屋（L 字あり）
 * - 部屋の出入口は 1〜2 口（同じ辺から 2 口は出さない）。部屋どうしは重み付き A* の幅 1 マスの廊下でつなぎ、
 *   廊下は既存の部屋・廊下に横付けしない（並走禁止）。既存の廊下への T 字合流を優先、広域ループは最大 2 本
 * - 大きな部屋の中に途中で切れた仕切り壁と、不規則な位置の太い角柱
 * 生成後に制約（全セル到達・出入口 1〜2・並走／横付け 0・外周の開口 0）を検査し、満たさなければ別の乱数で作り直す。
 *
 * 座標：マップの (x, z)（0..47）とセル (gx, gz) は gx = x − ox、gz = z − LB_OZ。セル (0,0) は地下倉庫の北端（鉄扉）
 */

const LB_N = 48;
const LB_OZ = 41;            // 地下倉庫（gz 0..4）がマップの z 41..45
const LB_ELV_MIN = 20;       // エレベーターホール（かご・張り出しを含む）とスタート地点（スイッチの前のセル (ox, oz−1)）の最小距離（チェビシェフ距離、マス）

/** 乱数（xorshift32。シードと試行番号ごと） */
function lb_rng(int $seed, int $try): Closure
{
    $s = (($seed * 2654435761) ^ ($try * 40503 + 0x9E3779B9)) & 0xffffffff;
    if ($s === 0) {
        $s = 0x1234567;
    }
    return function (int $n) use (&$s): int {
        $s ^= ($s << 13) & 0xffffffff;
        $s ^= $s >> 17;
        $s ^= ($s << 5) & 0xffffffff;
        $s &= 0xffffffff;
        return $n <= 1 ? 0 : $s % $n;
    };
}

/** シードのマップ（メモ化）。制約を満たすまで最大 40 回作り直す */
function lb_map(int $seed): array
{
    static $memo = [];
    if (isset($memo[$seed])) {
        return $memo[$seed];
    }
    if (count($memo) > 8) {
        $memo = [];
    }
    $last = null;
    for ($try = 0; $try < 40; $try++) {
        $M = lb_try($seed, $try);
        if ($M === null) {
            continue;
        }
        $M['check'] = lb_check($M);
        $M['try'] = $try;
        $last = $M;
        if ($M['check']['ok']) {
            break;
        }
    }
    return $memo[$seed] = $last;
}

/** 1 回分の生成。置けなければ null */
function lb_try(int $seed, int $try): ?array
{
    $N = LB_N;
    $rnd = lb_rng($seed, $try);
    $frand = fn(): float => $rnd(1 << 20) / (1 << 20);
    $choice = fn(array $a) => $a[$rnd(count($a))];
    $ox = 26 + $rnd(7);
    $oz = LB_OZ;
    $T = array_fill(0, $N * $N, null);     // セルの種類（null は躯体）
    $RID = array_fill(0, $N * $N, -1);     // 部屋の番号（廊下は -1）
    $H = [];                                // セルごとの天井高の上書き（cm）
    $rooms = [];
    $doors = [];                            // "i:j"（i<j）→ 持ち主のセル（扉の枠を描く側）
    $part = [];                             // 部屋の中の仕切り壁 "i:j"
    $deco = [];                             // deco[i][dir]
    $doorCells = [];                        // 出入口の廊下側のセル（近くに別の出入口を作らない）
    $spots = [];
    $pillars = [];
    $guide = [];
    $tut = [];
    $stair = [];
    $entries = [];
    $idx = fn(int $x, int $z): int => $x + $z * $N;
    $in = fn(int $x, int $z): bool => $x >= 0 && $z >= 0 && $x < $N && $z < $N;
    $key = fn(int $a, int $b): string => $a < $b ? "$a:$b" : "$b:$a";
    $D = ['N' => [0, -1], 'S' => [0, 1], 'W' => [-1, 0], 'E' => [1, 0]];
    $OPP = ['N' => 'S', 'S' => 'N', 'W' => 'E', 'E' => 'W'];

    $canPlace = function (int $x0, int $z0, int $w, int $h, int $pad = 3) use (&$T, $N, $idx): bool {
        if ($x0 < 2 || $z0 < 2 || $x0 + $w > $N - 2 || $z0 + $h > $N - 2) {
            return false;
        }
        for ($z = $z0 - $pad; $z < $z0 + $h + $pad; $z++) {
            for ($x = $x0 - $pad; $x < $x0 + $w + $pad; $x++) {
                if ($x >= 0 && $z >= 0 && $x < $N && $z < $N && $T[$idx($x, $z)] !== null) {
                    return false;
                }
            }
        }
        return true;
    };
    $addRoom = function (int $x0, int $z0, int $w, int $h, string $type, ?array $ext = null, string $tag = '', int $max = 2)
        use (&$T, &$RID, &$rooms, $N, $idx): array {
        $rid = count($rooms);
        $cells = [];
        $put = function (int $x, int $z) use (&$T, &$RID, &$cells, $rid, $type, $idx): void {
            $i = $idx($x, $z);
            $T[$i] = $type;
            $RID[$i] = $rid;
            $cells[$i] = true;
        };
        for ($z = $z0; $z < $z0 + $h; $z++) {
            for ($x = $x0; $x < $x0 + $w; $x++) {
                $put($x, $z);
            }
        }
        if ($ext) {
            [$ex, $ez, $ew, $eh] = $ext;
            for ($z = $ez; $z < $ez + $eh; $z++) {
                for ($x = $ex; $x < $ex + $ew; $x++) {
                    if ($x >= 2 && $z >= 2 && $x < $N - 2 && $z < $N - 2 && ($T[$idx($x, $z)] === null || $RID[$idx($x, $z)] === $rid)) {
                        $put($x, $z);
                    }
                }
            }
        }
        $cells = array_keys($cells);
        $xs = array_map(fn($i) => $i % $N, $cells);
        $zs = array_map(fn($i) => intdiv($i, $N), $cells);
        $rooms[$rid] = ['id' => $rid, 'type' => $type, 'cells' => $cells, 'cx' => array_sum($xs) / count($xs), 'cz' => array_sum($zs) / count($zs),
            'bbox' => [min($xs), min($zs), max($xs), max($zs)], 'tag' => $tag, 'max' => $max, 'doors' => 0, 'sides' => []];
        return $rooms[$rid];
    };
    $regDoor = function (int $rid, string $side, int $roomCell, int $other) use (&$rooms, &$doors, &$doorCells, $key): void {
        if ($rid >= 0) {
            $rooms[$rid]['doors']++;
            $rooms[$rid]['sides'][$side] = true;
        }
        $doors[$key($roomCell, $other)] = $roomCell;
        $doorCells[$other] = true;
    };
    $setCorr = function (int $x, int $z) use (&$T, $idx): void {
        $T[$idx($x, $z)] = 'corr';
    };

    // ---- 1. 地下倉庫（gx -2..2, gz 0..4）＋ 1F から下りる階段（(0,2)〜(0,3)、南へ上る）→ 鉄扉 → 開始部屋 4×5（gx 0..3, gz -5..-1） ----
    $wh = $addRoom($ox - 2, $oz, 5, 5, 'warehouse', null, 'warehouse', 2);
    $sh = $addRoom($ox, $oz + 2, 1, 2, 'shaft', null, 'store', 1);
    foreach ($sh['cells'] as $c) {
        $rooms[$wh['id']]['cells'] = array_values(array_diff($rooms[$wh['id']]['cells'], [$c]));
    }
    $stair[$idx($ox, $oz + 2)] = ['S', 0];
    $stair[$idx($ox, $oz + 3)] = ['S', 1];
    $entries[$idx($ox, $oz + 1)] = true;
    $doors[$key($idx($ox, $oz + 1), $idx($ox, $oz + 2))] = $idx($ox, $oz + 1);
    $rooms[$wh['id']]['doors']++;
    $entry = $addRoom($ox, $oz - 5, 4, 5, 'room', null, 'entry', 2);
    $regDoor($entry['id'], 'S', $idx($ox, $oz - 1), $idx($ox, $oz));
    $rooms[$wh['id']]['doors']++;
    $deco[$idx($ox, $oz)]['N'] = 'steel';
    $doors[$key($idx($ox, $oz - 1), $idx($ox, $oz))] = $idx($ox, $oz);   // 鉄扉は倉庫側のセルが持つ

    // ---- 2. クランクのロング廊下：開始部屋の出入口はシードで東・西・北のどれか ----
    //   東 (3,-2)：東へ 2 → 北へ → 部屋の上を越えて西へロング廊下 18〜22 マス
    //   西 (0,-2)：西へ 2 → 北へ → さらに西へロング廊下
    //   北 (2,-5)：北へ 3 → 西（余白があれば 1/3 で東）へロング廊下
    //   どの場合も、ロング廊下の端から北へ 2 段目のクランク → 上で折り返す
    $exitDir = ['E', 'W', 'N'][$rnd(3)];
    $tape = [];
    if ($exitDir === 'N') {
        $nx = $ox + 2;
        $tz = $oz - 8;
        $regDoor($entry['id'], 'N', $idx($nx, $oz - 5), $idx($nx, $oz - 6));
        for ($z = $oz - 6; $z >= $tz; $z--) {
            $setCorr($nx, $z);
        }
        $turnX = $nx;
        $ld = $N - 5 - $nx >= 12 && $rnd(3) === 0 ? 1 : -1;   // 東は余白が 12 マス以上あるときだけ
        for ($z = $oz - 2; $z >= $tz; $z--) {
            $tape[] = [$nx, $z, 'z', -1];
        }
        $exitInfo = ['dir' => 'N', 'door' => [$nx - $ox, -5], 'turn' => [$nx - $ox, $tz - $oz], 'ld' => $ld];
    } else {
        $sx = $exitDir === 'E' ? 1 : -1;
        $dX = $sx > 0 ? $ox + 3 : $ox;            // 出入口のある部屋側のセル
        $c2 = $dX + 2 * $sx;                       // 北へ折れる角
        $setCorr($dX + $sx, $oz - 2);
        $setCorr($c2, $oz - 2);
        $regDoor($entry['id'], $exitDir, $idx($dX, $oz - 2), $idx($dX + $sx, $oz - 2));
        $tz = $oz - 7;
        for ($z = $oz - 3; $z >= $tz; $z--) {
            $setCorr($c2, $z);
        }
        $turnX = $c2;
        $ld = -1;   // 東口は部屋の上を越えて西へ折り返す（コの字）、西口はそのまま西へ（階段状のクランク）
        for ($x = $dX - 2 * $sx; $x !== $c2 + $sx; $x += $sx) {
            $tape[] = [$x, $oz - 2, 'x', $sx];
        }
        for ($z = $oz - 3; $z >= $tz; $z--) {
            $tape[] = [$c2, $z, 'z', -1];
        }
        $exitInfo = ['dir' => $exitDir, 'door' => [$dX - $ox, -2], 'turn' => [$c2 - $ox, -2], 'ld' => $ld];
    }
    $longLen = 18 + $rnd(5);
    $endX = $ld < 0 ? max(4, $turnX - $longLen) : min($N - 5, $turnX + $longLen);
    $longLen = abs($turnX - $endX);
    for ($x = min($endX, $turnX); $x <= max($endX, $turnX); $x++) {
        $setCorr($x, $tz);
    }
    // 途中部屋（入口 1 つの行き止まり。1 つ目は低天井）
    $mid = [];
    foreach ([5, 11, $longLen - 3] as $k => $off) {
        $mx = $turnX + $ld * $off;
        if ($mx < 6 || $mx > $N - 6 || abs($mx - $endX) < 4) {
            continue;
        }
        $south = $k % 2 === 0;
        $rw = 3 + $rnd(2);
        $rh = 3 + $rnd(2);
        $rx = max(3, min($N - 3 - $rw, $mx - intdiv($rw, 2)));
        $rz = $south ? $tz + 2 : $tz - 1 - $rh;
        if ($south && $rx < $ox + 7 && $rx + $rw > $ox - 3) {
            continue;   // 開始部屋の上には置かない
        }
        if ($rx <= $endX + 1 && $rx + $rw - 1 >= $endX - 1) {
            continue;   // 2 段目のクランク廊下（x = endX）に横付けしない
        }
        if (!$canPlace($rx, $rz, $rw, $rh, 1)) {
            continue;
        }
        $r = $addRoom($rx, $rz, $rw, $rh, $k === 0 ? 'low' : 'room', null, "mid$k", 1);
        $dz = $south ? $tz + 1 : $tz - 1;
        $dx = max($rx, min($rx + $rw - 1, $mx));
        $setCorr($dx, $dz);
        $regDoor($r['id'], $south ? 'N' : 'S', $idx($dx, $south ? $dz + 1 : $dz - 1), $idx($dx, $dz));
        $mid[] = $r['id'];
    }
    // 2 段目のクランク：ロング廊下の端から北へ 14〜18、上でロング廊下と逆向きへ 8〜12
    $northLen = 14 + $rnd(5);
    $nz = max(5, $tz - $northLen);
    for ($z = $nz; $z < $tz; $z++) {
        if ($T[$idx($endX, $z)] === null) {
            $setCorr($endX, $z);
        }
    }
    $hook = 8 + $rnd(5);
    for ($q = 0; $q <= $hook; $q++) {
        $x = $endX - $ld * $q;
        if ($x < 3 || $x > $N - 4) {
            break;
        }
        if ($T[$idx($x, $nz)] === null) {
            $setCorr($x, $nz);
        }
    }

    // ---- 3. ランドマーク（余白 3 マス） ----
    $atr = null;
    for ($k = 0; $k < 100 && !$atr; $k++) {
        [$aw, $ah] = $choice([[7, 6], [6, 7], [7, 7]]);
        $ax = 14 + $rnd(11);
        $az = 4 + $rnd(9);
        if ($canPlace($ax, $az, $aw, $ah)) {
            $atr = $addRoom($ax, $az, $aw, $ah, 'atrium', null, 'atrium', 2);
        }
    }
    // ELV ▲1F：北端のセルの真北を 1×1 のかごにする（かごの東・西・北は躯体）。
    // スタート地点の近くには置かない：ホールの外接矩形（かご z−1・南の張り出し z+5 まで）がスタートから LB_ELV_MIN マス以上
    $elv = null;
    $farFromStart = function (int $x0, int $z0, int $x1, int $z1) use ($ox, $oz): bool {
        $dx = max(0, $x0 - $ox, $ox - $x1);
        $dz = max(0, $z0 - ($oz - 1), ($oz - 1) - $z1);
        return max($dx, $dz) >= LB_ELV_MIN;
    };
    for ($k = 0; $k < 100 && !$elv; $k++) {
        $ex = 34 + $rnd(6);
        $ez = 4 + $rnd(7);
        if ($canPlace($ex, $ez - 1, 5, 5) && $farFromStart($ex, $ez - 1, $ex + 4, $ez + 5)) {
            $ext = $canPlace($ex + 2, $ez + 4, 3, 2, 2) ? [$ex + 2, $ez + 3, 3, 3] : null;
            $elv = $addRoom($ex, $ez, 5, 4, 'room', $ext, 'elv', 2);
        }
    }
    $cab = -1;
    if ($elv) {
        $cx = $elv['bbox'][0] + 1 + $rnd(3);
        $cz = $elv['bbox'][1] - 1;
        $cab = $idx($cx, $cz);
        $c = $addRoom($cx, $cz, 1, 1, 'cab', null, 'cab', 1);
        $doors[$key($cab, $cab + $N)] = $cab;
        $deco[$cab]['S'] = 'elev';
        $spots[$cab + $N] = 'elevator';
    }
    $scale = null;
    for ($k = 0; $k < 80 && !$scale; $k++) {
        $sw = 9 + $rnd(4);
        $sx = 16 + $rnd(max(1, $N - 4 - $sw - 16));
        $sz = 16 + $rnd(7);
        if ($canPlace($sx, $sz, $sw, 2)) {
            $scale = $addRoom($sx, $sz, $sw, 2, 'scale', null, 'scale', 2);
            // 一方の端 1.9m → もう一方の端 14m（列ごとに指数的に）
            $flip = $rnd(2) === 1;
            for ($k2 = 0; $k2 < $sw; $k2++) {
                $kk = $flip ? $sw - 1 - $k2 : $k2;
                $hh = (int)round(190 * pow(1400 / 190, $kk / ($sw - 1)));
                $H[$idx($sx + $k2, $sz)] = $hh;
                $H[$idx($sx + $k2, $sz + 1)] = $hh;
            }
        }
    }
    $hall = null;
    for ($k = 0; $k < 200 && !$hall; $k++) {
        $px = $k < 80 ? 30 + $rnd(8) : 3 + $rnd($N - 13);
        $pz = $k < 80 ? 22 + $rnd(9) : 3 + $rnd($N - 11);
        if ($canPlace($px, $pz, 8, 6)) {
            $hall = $addRoom($px, $pz, 8, 6, 'hall', null, 'pillar_hall', 2);
        }
    }
    // 2 階建ての棟：西の列に階段室（上り口 e → 1 段目 → 2 段目 → 2 階の踊り場 l、南へ上る）
    $wing = null;
    for ($k = 0; $k < 160 && !$wing; $k++) {
        $ww = 4 + $rnd(3);
        $wd = 5 + $rnd(2);
        $wx = 3 + $rnd($N - 6 - $ww);
        $wz = 3 + $rnd($N - 7 - $wd);
        if ($canPlace($wx, $wz, $ww, $wd)) {
            $wing = $addRoom($wx, $wz, $ww, $wd, 'room', null, 'wing', 2);
        }
    }
    $wingShaft = null;
    if ($wing) {
        [$wx, $wz] = $wing['bbox'];
        $sc = $rnd(2) === 1 ? $wing['bbox'][2] : $wx;   // 西か東の列
        $z0 = $wz + $rnd($wing['bbox'][3] - $wz - 2);
        $e = $idx($sc, $z0);
        $b = $idx($sc, $z0 + 1);
        $t = $idx($sc, $z0 + 2);
        $l = $idx($sc, $z0 + 3);
        $s = $addRoom($sc, $z0 + 1, 1, 2, 'shaft', null, 'wing_shaft', 1);
        $rooms[$wing['id']]['cells'] = array_values(array_diff($rooms[$wing['id']]['cells'], [$b, $t]));
        $stair[$b] = ['S', 0];
        $stair[$t] = ['S', 1];
        $entries[$e] = true;
        $doors[$key($e, $b)] = $e;
        $wingShaft = ['id' => $s['id'], 'e' => $e, 'b' => $b, 't' => $t, 'l' => $l, 'dir' => 'S'];
    }
    // 低天井の行き止まり小部屋（入口 1 つ）。1 つ目に白いベッド
    $lows = [];
    for ($k = 0; $k < 120 && count($lows) < 3; $k++) {
        [$rw, $rh] = $choice([[3, 4], [4, 3], [4, 4], [3, 3]]);
        $rx = 3 + $rnd($N - 6 - $rw);
        $rz = 3 + $rnd($N - 7 - $rh);
        if ($canPlace($rx, $rz, $rw, $rh)) {
            $lows[] = $addRoom($rx, $rz, $rw, $rh, 'low', null, 'low', 1)['id'];
        }
    }
    // ふつうの部屋（L 字あり）：通行できるセルが 34% を超えるまで
    $sizes = [[7, 5], [6, 5], [6, 4], [5, 5], [5, 4], [4, 5], [4, 4], [6, 3], [3, 6]];
    for ($k = 0; $k < 420; $k++) {
        $walk = 0;
        foreach ($T as $v) {
            if ($v !== null) {
                $walk++;
            }
        }
        if ($walk / ($N * $N) > 0.34) {
            break;
        }
        [$rw, $rh] = $choice($sizes);
        $rx = 3 + $rnd($N - 6 - $rw);
        $rz = 3 + $rnd($N - 7 - $rh);
        if (!$canPlace($rx, $rz, $rw, $rh)) {
            continue;
        }
        $ext = null;
        if ($frand() < 0.4) {
            [$ew, $eh] = $choice([[3, 3], [4, 2], [2, 4]]);
            $ex = $frand() < 0.5 ? $rx + $rw - 1 : $rx - $ew + 1;
            $ez = $frand() < 0.5 ? $rz + $rh - 1 : $rz - $eh + 1;
            if ($canPlace($ex, $ez, $ew, $eh)) {
                $ext = [$ex, $ez, $ew, $eh];
            }
        }
        $md = ($rw * $rh >= 20 || $ext) ? 2 : 1 + $rnd(2);
        $addRoom($rx, $rz, $rw, $rh, 'room', $ext, '', $md);
    }

    // ---- 4. 辺が開いているか ----
    $open = function (int $a, int $b) use (&$T, &$RID, &$doors, &$part, $key): bool {
        if ($T[$a] === null || $T[$b] === null) {
            return false;
        }
        $k = $key($a, $b);
        if (isset($part[$k])) {
            return false;
        }
        if (isset($doors[$k])) {
            return true;
        }
        if ($RID[$a] >= 0 && $RID[$a] === $RID[$b]) {
            return true;
        }
        return $T[$a] === 'corr' && $T[$b] === 'corr' && $RID[$a] < 0 && $RID[$b] < 0;
    };
    $nbrs = function (int $i) use ($N): array {
        $x = $i % $N;
        $z = intdiv($i, $N);
        $out = [];
        if ($x > 0) {
            $out[] = $i - 1;
        }
        if ($x < $N - 1) {
            $out[] = $i + 1;
        }
        if ($z > 0) {
            $out[] = $i - $N;
        }
        if ($z < $N - 1) {
            $out[] = $i + $N;
        }
        return $out;
    };
    $components = function () use (&$T, $N, $nbrs, $open): array {
        $comp = array_fill(0, $N * $N, -1);
        $out = [];
        for ($i = 0; $i < $N * $N; $i++) {
            if ($T[$i] === null || $comp[$i] >= 0) {
                continue;
            }
            $cid = count($out);
            $q = [$i];
            $comp[$i] = $cid;
            $cells = [];
            for ($h = 0; $h < count($q); $h++) {
                $c = $q[$h];
                $cells[] = $c;
                foreach ($nbrs($c) as $j) {
                    if ($comp[$j] < 0 && $open($c, $j)) {
                        $comp[$j] = $cid;
                        $q[] = $j;
                    }
                }
            }
            $out[] = $cells;
        }
        return [$out, $comp];
    };

    // ---- 5. 重み付き A* の細廊下 ----
    $noExit = [];   // 出入口を作らない部屋のセル（階段室の上り口・踊り場の下・かごの前）
    if ($wingShaft) {
        $noExit[$wingShaft['e']] = true;
        $noExit[$wingShaft['l']] = true;
    }
    if ($cab >= 0) {
        $noExit[$cab + $N] = true;
    }
    $exitCands = function (array $r, bool $full) use (&$T, &$doorCells, &$noExit, $N, $D): array {
        if (!$full && $r['doors'] >= $r['max']) {
            return [];
        }
        if (in_array($r['type'], ['cab', 'shaft', 'warehouse'], true)) {
            return [];
        }
        $out = [];
        foreach ($r['cells'] as $c) {
            if (isset($noExit[$c])) {
                continue;
            }
            $x = $c % $N;
            $z = intdiv($c, $N);
            foreach ($D as $side => [$dx, $dz]) {
                if (!$full && isset($r['sides'][$side])) {
                    continue;
                }
                $nx = $x + $dx;
                $nz = $z + $dz;
                if ($nx < 2 || $nz < 2 || $nx >= $N - 2 || $nz >= $N - 2 || $T[$nx + $nz * $N] !== null) {
                    continue;
                }
                $near = false;
                foreach ($doorCells as $dc => $_) {
                    if (abs($nx - $dc % $N) + abs($nz - intdiv($dc, $N)) <= 4) {
                        $near = true;
                        break;
                    }
                }
                if ($near) {
                    continue;
                }
                // 出入口の両脇・その先は躯体（1 マスのくびれ）
                if ($T[($nx - $dz) + ($nz + $dx) * $N] !== null || $T[($nx + $dz) + ($nz - $dx) * $N] !== null
                    || $T[($nx + $dx) + ($nz + $dz) * $N] !== null) {
                    continue;
                }
                $out[] = [$nx, $nz, $dx, $dz, $r['id'], $side, $c];
            }
        }
        return $out;
    };
    $route = function (array $src, array $targetCells) use (&$T, &$RID, &$rooms, &$doorCells, $N, $exitCands, $regDoor, $idx): bool {
        $starts = $exitCands($rooms[$src['id']], false);
        if (!$starts) {
            return false;
        }
        $goal = [];
        foreach ($targetCells as $c) {
            if ($T[$c] === 'corr' && $RID[$c] < 0) {
                $near = false;
                foreach ($doorCells as $dc => $_) {
                    if (abs($c % $N - $dc % $N) + abs(intdiv($c, $N) - intdiv($dc, $N)) <= 2) {
                        $near = true;
                        break;
                    }
                }
                if (!$near) {
                    $goal[$c] = [null, null, 0.0, null];
                }
            }
        }
        $trids = [];
        foreach ($targetCells as $c) {
            if ($RID[$c] >= 0) {
                $trids[$RID[$c]] = true;
            }
        }
        foreach (array_keys($trids) as $trid) {
            $tr = $rooms[$trid];
            if ($tr['doors'] < $tr['max']) {
                foreach ($exitCands($tr, false) as [$gx, $gz, , , $rid, $side, $rc]) {
                    $gi = $gx + $gz * $N;
                    if (!isset($goal[$gi])) {
                        $goal[$gi] = [$rid, $side, 4.0, $rc];
                    }
                }
            }
        }
        if (!$goal) {
            return false;
        }
        $g0 = null;
        $bd = INF;
        foreach ($goal as $gi => $_) {
            $d = abs($gi % $N - $src['cx']) + abs(intdiv($gi, $N) - $src['cz']);
            if ($d < $bd) {
                $bd = $d;
                $g0 = $gi;
            }
        }
        $gx0 = $g0 % $N;
        $gz0 = intdiv($g0, $N);
        $pq = new SplPriorityQueue();
        $pq->setExtractFlags(SplPriorityQueue::EXTR_DATA);
        $best = [];
        $parent = [];
        $meta = [];
        $seq = 0;
        foreach ($starts as [$sx, $sz, $dx, $dz, $srid, $side, $rc]) {
            $st = "$sx,$sz,$dx,$dz";
            if (isset($best[$st])) {
                continue;
            }
            $best[$st] = 0.0;
            $parent[$st] = null;
            $meta[$st] = [$srid, $side, $rc];
            $pq->insert([$sx, $sz, $dx, $dz, 0.0], [-(abs($sx - $gx0) + abs($sz - $gz0)), $seq--]);
        }
        $found = null;
        $walkable = fn(int $x, int $z): bool => $x >= 0 && $z >= 0 && $x < $N && $z < $N && $T[$x + $z * $N] !== null;
        $pops = 0;
        while (!$pq->isEmpty()) {
            [$x, $z, $pdx, $pdz, $cost] = $pq->extract();
            if (++$pops > 60000) {
                break;
            }
            $st = "$x,$z,$pdx,$pdz";
            if ($cost > ($best[$st] ?? INF)) {
                continue;
            }
            if (isset($goal[$x + $z * $N])) {
                $found = $st;
                break;
            }
            foreach ([[1, 0], [-1, 0], [0, 1], [0, -1]] as [$dx, $dz]) {
                $nx = $x + $dx;
                $nz = $z + $dz;
                if ($nx < 2 || $nz < 2 || $nx >= $N - 2 || $nz >= $N - 2) {
                    continue;
                }
                $ni = $nx + $nz * $N;
                $isGoal = isset($goal[$ni]);
                if ($T[$ni] !== null && !$isGoal) {
                    continue;
                }
                $step = 1.0;
                if ($dx !== $pdx || $dz !== $pdz) {
                    $step += 2.2;
                }
                if (!$isGoal) {
                    // 横付け・並走は禁止（真横が既存の部屋・廊下なら通らない）。1 マス空けた並走・斜めの接触も強く避ける
                    $bad = false;
                    foreach ([[-$dz, $dx], [$dz, -$dx], [$dx, $dz]] as [$sx, $sz]) {
                        $fi = ($nx + $sx) + ($nz + $sz) * $N;
                        if ($walkable($nx + $sx, $nz + $sz) && !isset($goal[$fi])) {
                            $bad = true;
                        }
                    }
                    if ($bad) {
                        continue;
                    }
                    foreach ([[-$dz * 2, $dx * 2], [$dz * 2, -$dx * 2]] as [$sx, $sz]) {
                        if ($walkable($nx + $sx, $nz + $sz)) {
                            $step += 7.0;
                        }
                    }
                    foreach ([[-1, -1], [1, -1], [-1, 1], [1, 1]] as [$sx, $sz]) {
                        if ($walkable($nx + $sx, $nz + $sz)) {
                            $step += 2.0;
                        }
                    }
                } else {
                    $step += $goal[$ni][2];
                }
                $nc = $cost + $step;
                $nst = "$nx,$nz,$dx,$dz";
                if ($nc < ($best[$nst] ?? INF)) {
                    $best[$nst] = $nc;
                    $parent[$nst] = $st;
                    $pq->insert([$nx, $nz, $dx, $dz, $nc], [-($nc + abs($nx - $gx0) + abs($nz - $gz0)), $seq--]);
                }
            }
        }
        if ($found === null) {
            return false;
        }
        $path = [];
        $cur = $found;
        $first = null;
        while ($cur !== null) {
            [$px, $pz] = array_map('intval', explode(',', $cur));
            $path[] = $px + $pz * $N;
            if ($parent[$cur] === null) {
                $first = $cur;
            }
            $cur = $parent[$cur];
        }
        $path = array_reverse($path);
        // 経路が自分自身に横付けしていないか（U ターン）
        $onPath = array_flip($path);
        foreach ($path as $k => $p) {
            foreach ([1, -1, $N, -$N] as $o) {
                $q = $p + $o;
                if (isset($onPath[$q]) && abs($onPath[$q] - $k) > 1) {
                    return false;
                }
            }
        }
        $goalCell = $path[count($path) - 1];
        foreach ($path as $p) {
            if ($T[$p] === null) {
                $T[$p] = 'corr';
            }
        }
        [$srid, $side, $rc] = $meta[$first];
        $regDoor($srid, $side, $rc, $path[0]);
        [$trid, $tside, , $trc] = $goal[$goalCell];
        if ($trid !== null) {
            $regDoor($trid, $tside, $trc, $goalCell);
        } else {
            $doorCells[$goalCell] = true;
        }
        return true;
    };

    for ($k = 0; $k < 80; $k++) {
        [$comps, $comp] = $components();
        if (count($comps) <= 1) {
            break;
        }
        $main = $comp[$entry['cells'][0]];
        $mainCells = $comps[$main];
        $bestRoom = null;
        $bd = INF;
        foreach ($comps as $ci => $cells) {
            if ($ci === $main) {
                continue;
            }
            $rids = [];
            foreach ($cells as $c) {
                if ($RID[$c] >= 0) {
                    $rids[$RID[$c]] = true;
                }
            }
            foreach (array_keys($rids) as $rid) {
                $r = $rooms[$rid];
                if (in_array($r['type'], ['cab', 'shaft', 'warehouse'], true) || $r['doors'] >= $r['max']) {
                    continue;
                }
                for ($m = 0; $m < count($mainCells); $m += 4) {
                    $mc = $mainCells[$m];
                    $d = abs($r['cx'] - $mc % $N) + abs($r['cz'] - intdiv($mc, $N));
                    if ($d < $bd) {
                        $bd = $d;
                        $bestRoom = $r;
                    }
                }
            }
        }
        if ($bestRoom === null || !$route($bestRoom, $mainCells)) {
            return null;   // つなげない部屋がある：別の乱数で作り直す
        }
    }
    // 広域ループ（最大 2 本。14 マス以上離れた廊下へ）
    $loopC = [];
    foreach ($rooms as $r) {
        if ($r['doors'] < $r['max'] && !in_array($r['tag'], ['warehouse', 'entry', 'cab', 'store', 'wing_shaft'], true) && $r['max'] >= 2) {
            $loopC[] = $r['id'];
        }
    }
    for ($k = count($loopC) - 1; $k > 0; $k--) {
        $j = $rnd($k + 1);
        [$loopC[$k], $loopC[$j]] = [$loopC[$j], $loopC[$k]];
    }
    $loops = 0;
    foreach ($loopC as $rid) {
        if ($loops >= 2) {
            break;
        }
        $r = $rooms[$rid];
        if ($r['doors'] >= $r['max']) {
            continue;
        }
        $far = [];
        for ($i = 0; $i < $N * $N; $i++) {
            if ($T[$i] === 'corr' && $RID[$i] < 0 && hypot($i % $N - $r['cx'], intdiv($i, $N) - $r['cz']) >= 14) {
                $far[] = $i;
            }
        }
        if ($far && $route($r, $far)) {
            $loops++;
        }
    }

    // ---- 6. 出入口の枠（ドア枠・半分埋まった扉・くぐる壁穴） ----
    foreach ($doors as $k => $owner) {
        [$a, $b] = array_map('intval', explode(':', $k));
        $other = $owner === $a ? $b : $a;
        $dir = $other === $owner - $N ? 'N' : ($other === $owner + $N ? 'S' : ($other === $owner - 1 ? 'W' : 'E'));
        if (isset($deco[$owner][$dir]) || $T[$owner] === 'shaft' || $T[$other] === 'shaft' || isset($entries[$owner])) {
            continue;
        }
        $r = $rnd(100);
        $kind = $r < 58 ? 'frame' : ($r < 66 ? 'half' : ($r < 72 ? 'crawl' : null));
        if ($RID[$owner] === $entry['id'] || $RID[$other] === $entry['id']) {
            $kind = 'frame';   // 開始部屋の出入口は普通のドア枠
        }
        if ($kind !== null) {
            $deco[$owner][$dir] = $kind;
        }
    }

    // ---- 7. 開始部屋の置き物・案内テープ ----
    $spots[$idx($ox, $oz)] = 'steel_door';
    foreach ([-2, 2] as $sx) {
        for ($z = 1; $z <= 4; $z++) {
            $spots[$idx($ox + $sx, $oz + $z)] = 'shelf';
        }
    }
    $spots[$idx($ox - 1, $oz + 2)] = 'boxes';
    $spots[$idx($ox + 1, $oz + 3)] = 'boxes';
    $spots[$idx($ox - 1, $oz + 4)] = 'boxes';
    $spots[$idx($ox + 1, $oz + 1)] = 'pallet';
    $spots[$idx($ox, $oz - 4)] = 'arcade';
    $spots[$idx($ox + 3, $oz - 1)] = 'vending';
    $spots[$idx($ox + 3, $oz - 5)] = 'outlet';
    $spots[$idx($ox + 1, $oz - 4)] = 'door_free';
    foreach ($entry['cells'] as $c) {
        $tut[$c] = true;
    }
    // 開始部屋の中 → 出入口 → 角まで（2. で積んだ分）→ ロング廊下を 13 マス
    for ($q = 1; $q <= 13; $q++) {
        $x = $turnX + $ld * $q;
        if ($x === $endX) {
            break;
        }
        $tape[] = [$x, $tz, 'x', $ld];
    }
    foreach ($tape as $n => [$x, $z, $ax, $dd]) {
        $guide[$idx($x, $z)] = ['axis' => $ax, 'dir' => $dd, 'arrow' => $n % 3 === 1];
    }

    // ---- 8. 柱・仕切り壁（大きな部屋の中）・白いベッド ----
    $doorSide = [];
    foreach ($doors as $k => $owner) {
        foreach (explode(':', $k) as $c) {
            $doorSide[(int)$c] = true;
        }
    }
    $noPillar = $spots + $guide + $doorSide + $entries + $tut;
    if ($wingShaft) {
        $noPillar[$wingShaft['l']] = true;
    }
    $pillarOk = function (int $c) use (&$pillars, &$noPillar, $N): bool {
        if (isset($noPillar[$c])) {
            return false;
        }
        foreach ($pillars as $p => $_) {
            if (abs($p % $N - $c % $N) + abs(intdiv($p, $N) - intdiv($c, $N)) < 2) {
                return false;
            }
        }
        return true;
    };
    $mkPillar = fn(): array => [90 + $rnd(4) * 15, $rnd(81) - 40, $rnd(81) - 40];
    foreach ($rooms as $r) {
        [$x0, $z0, $x1, $z1] = $r['bbox'];
        $rw = $x1 - $x0 + 1;
        $rh = $z1 - $z0 + 1;
        $inner = array_values(array_filter($r['cells'], fn($c) => $c % $N > $x0 && $c % $N < $x1 && intdiv($c, $N) > $z0 && intdiv($c, $N) < $z1));
        for ($k = count($inner) - 1; $k > 0; $k--) {
            $j = $rnd($k + 1);
            [$inner[$k], $inner[$j]] = [$inner[$j], $inner[$k]];
        }
        if ($r['tag'] === 'wing' || $r['tag'] === 'entry') {
            continue;
        }
        if ($r['type'] === 'atrium') {
            $n = 0;
            foreach ($inner as $c) {
                if ($n < 3 && $pillarOk($c)) {
                    $pillars[$c] = $mkPillar();
                    $n++;
                }
            }
        } elseif ($r['tag'] === 'pillar_hall') {
            for ($zz = $z0 + 1; $zz < $z1; $zz += 2) {
                for ($xx = $x0 + 1; $xx < $x1; $xx += 2) {
                    $c = $idx($xx, $zz);
                    if ($frand() < 0.7 && !isset($noPillar[$c])) {
                        $pillars[$c] = $mkPillar();
                    }
                }
            }
        } elseif ($r['type'] === 'room' && count($r['cells']) >= 16) {
            $want = count($r['cells']) >= 24 ? 1 + $rnd(2) : $rnd(2);
            $n = 0;
            foreach ($inner as $c) {
                if ($n < $want && $pillarOk($c)) {
                    $pillars[$c] = $mkPillar();
                    $n++;
                }
            }
            // 途中で切れた仕切り壁（壁際から 3 枚まで）。部屋が分断されるなら付けない
            if ($rw >= 4 && $rh >= 4 && $frand() < 0.72) {
                $cand = [];
                if ($frand() < 0.5) {
                    $pz = $z0 + 1 + $rnd($rh - 2);
                    $start = $frand() < 0.5 ? $x0 : $x0 + 1;
                    for ($q = 0; $q < min(3, $rw - 2); $q++) {
                        $a = $idx($start + $q, $pz);
                        $cand[] = [$a, $a + $N];
                    }
                } else {
                    $px = $x0 + 1 + $rnd($rw - 2);
                    $start = $frand() < 0.5 ? $z0 : $z0 + 1;
                    for ($q = 0; $q < min(3, $rh - 2); $q++) {
                        $a = $idx($px, $start + $q);
                        $cand[] = [$a, $a + 1];
                    }
                }
                $cells = array_flip($r['cells']);
                $add = [];
                foreach ($cand as [$a, $b]) {
                    if (isset($cells[$a], $cells[$b]) && !isset($pillars[$a]) && !isset($pillars[$b]) && !isset($doorSide[$a]) && !isset($doorSide[$b])) {
                        $add[$key($a, $b)] = true;
                    }
                }
                if ($add) {
                    foreach ($add as $kk => $_) {
                        $part[$kk] = true;
                    }
                    // 部屋の中がつながったままか
                    $seen = [$r['cells'][0] => true];
                    $q = [$r['cells'][0]];
                    for ($h = 0; $h < count($q); $h++) {
                        foreach ($nbrs($q[$h]) as $j) {
                            if (isset($cells[$j]) && !isset($seen[$j]) && $open($q[$h], $j)) {
                                $seen[$j] = true;
                                $q[] = $j;
                            }
                        }
                    }
                    if (count($seen) !== count($cells)) {
                        foreach ($add as $kk => $_) {
                            unset($part[$kk]);
                        }
                    }
                }
            }
        }
    }
    if ($lows) {
        $r = $rooms[$lows[0]];
        foreach ($r['cells'] as $c) {
            $wallish = false;
            foreach ($nbrs($c) as $j) {
                if ($T[$j] === null) {
                    $wallish = true;
                }
            }
            if ($wallish && !isset($doorSide[$c]) && !isset($pillars[$c])) {
                $spots[$c] = 'bed';
                break;
            }
        }
    }
    // 無音の小部屋・行き止まり
    $silent = [];
    $dead = [];
    foreach ($rooms as $r) {
        if ($r['type'] === 'room' || $r['type'] === 'low') {
            if ($r['max'] === 1 && $r['tag'] !== 'entry') {
                $dead[$r['id']] = true;
            }
            if (count($r['cells']) <= 12 && $r['tag'] === '' && $rnd(100) < 12) {
                $silent[$r['id']] = true;
            }
        }
    }

    // ---- 9. 2 階（棟の矩形。階段室の 2 マスは床なし）。大きければ仕切りで 2 室（ドア枠 1 つ） ----
    $up = null;
    if ($wing && $wingShaft) {
        [$x0, $z0, $x1, $z1] = $wing['bbox'];
        $u = [];
        for ($z = $z0; $z <= $z1; $z++) {
            for ($x = $x0; $x <= $x1; $x++) {
                $c = $idx($x, $z);
                if ($c !== $wingShaft['b'] && $c !== $wingShaft['t']) {
                    $u[$c] = 0;
                }
            }
        }
        $uPart = [];
        $uDoor = null;
        $w = $x1 - $x0 + 1;
        $d = $z1 - $z0 + 1;
        if ($w * $d >= 24) {
            // 階段の無い側の列で縦に仕切る（踊り場と同じ側が 0 室、反対が 1 室）
            $sc = $wingShaft['b'] % $N;
            $cut = $sc === $x0 ? $x1 - 1 - $rnd(max(1, $w - 3)) : $x0 + 1 + $rnd(max(1, $w - 3));
            $cut = max($x0 + 1, min($x1 - 1, $cut));
            foreach ($u as $c => $_) {
                $u[$c] = ($sc === $x0 ? $c % $N > $cut : $c % $N < $cut) ? 1 : 0;
            }
            $dz = $z0 + 1 + $rnd(max(1, $d - 2));
            $a = $sc === $x0 ? $idx($cut, $dz) : $idx($cut - 1, $dz);
            $uDoor = $key($a, $a + 1);
        }
        $up = ['cells' => $u, 'door' => $uDoor, 'landing' => $wingShaft['l'], 'top' => $wingShaft['t']];
    }

    return [
        'seed' => $seed, 'ox' => $ox, 'oz' => $oz, 'N' => $N,
        'T' => $T, 'RID' => $RID, 'H' => $H, 'rooms' => $rooms, 'doors' => $doors, 'part' => $part, 'deco' => $deco,
        'spots' => $spots, 'pillars' => $pillars, 'guide' => $guide, 'tut' => $tut, 'stair' => $stair, 'entries' => $entries,
        'dead' => $dead, 'silent' => $silent, 'up' => $up, 'entry' => $entry['id'], 'wingShaft' => $wingShaft, 'exit' => $exitInfo,
        'tags' => [
            'atrium' => $atr['id'] ?? null, 'elv' => $elv['id'] ?? null, 'cab' => $cab, 'scale' => $scale['id'] ?? null,
            'hall' => $hall['id'] ?? null, 'wing' => $wing['id'] ?? null, 'lows' => $lows, 'mid' => $mid,
            'longLen' => $longLen, 'loops' => $loops, 'tape' => count($tape),
        ],
    ];
}

/** 辺 (a, b) が開いているか */
function lb_open(array $M, int $a, int $b): bool
{
    $T = $M['T'];
    if ($T[$a] === null || $T[$b] === null) {
        return false;
    }
    $k = $a < $b ? "$a:$b" : "$b:$a";
    if (isset($M['part'][$k])) {
        return false;
    }
    if (isset($M['doors'][$k])) {
        return true;
    }
    $ra = $M['RID'][$a];
    if ($ra >= 0 && $ra === $M['RID'][$b]) {
        return true;
    }
    return $T[$a] === 'corr' && $T[$b] === 'corr' && $ra < 0 && $M['RID'][$b] < 0;
}

/**
 * v5 の制約の検査：
 * reach（開始部屋から届かないセル数）・doors（出入口が 1〜2 口でない部屋。かご・階段室は除く）・
 * touch（隣り合う通行セルどうしが壁で隔てられている＝廊下の並走・横付け。部屋の中の仕切り壁と階段室の周りは除く）・
 * border（マップの外周 2 マスに掘ったセル）・side（同じ辺から 2 口の部屋）
 */
function lb_check(array $M): array
{
    $N = $M['N'];
    $T = $M['T'];
    $RID = $M['RID'];
    $start = $M['rooms'][$M['entry']]['cells'][0];
    $seen = [$start => true];
    $q = [$start];
    for ($h = 0; $h < count($q); $h++) {
        $c = $q[$h];
        foreach ([1, -1, $N, -$N] as $o) {
            $j = $c + $o;
            if ($j < 0 || $j >= $N * $N || (($o === 1 || $o === -1) && intdiv($j, $N) !== intdiv($c, $N))) {
                continue;
            }
            if (!isset($seen[$j]) && lb_open($M, $c, $j)) {
                $seen[$j] = true;
                $q[] = $j;
            }
        }
    }
    $walk = 0;
    $border = 0;
    $touch = 0;
    $gap = 0;
    for ($i = 0; $i < $N * $N; $i++) {
        if ($T[$i] === null) {
            continue;
        }
        $walk++;
        $x = $i % $N;
        $z = intdiv($i, $N);
        if ($x < 2 || $z < 2 || $x >= $N - 2 || $z >= $N - 2) {
            $border++;
        }
        foreach ([[1, 0], [0, 1]] as [$dx, $dz]) {
            $j = ($x + $dx) + ($z + $dz) * $N;
            if ($x + $dx >= $N || $z + $dz >= $N || $T[$j] === null) {
                continue;
            }
            if (lb_open($M, $i, $j)) {
                continue;
            }
            $k = $i < $j ? "$i:$j" : "$j:$i";
            if (isset($M['part'][$k])) {
                continue;
            }
            // 階段室・かごとその部屋の間の壁は設計どおり
            $ta = $T[$i];
            $tb = $T[$j];
            if ($ta === 'shaft' || $tb === 'shaft' || $ta === 'cab' || $tb === 'cab' || $ta === 'warehouse' || $tb === 'warehouse') {
                continue;
            }
            $touch++;
        }
    }
    // 並走：2×2 がすべて通行セルで、同じ部屋の中ではないもの（幅 2 の廊下・廊下の横付け）
    $par = 0;
    for ($z = 0; $z < $N - 1; $z++) {
        for ($x = 0; $x < $N - 1; $x++) {
            $q = [$x + $z * $N, $x + 1 + $z * $N, $x + ($z + 1) * $N, $x + 1 + ($z + 1) * $N];
            if ($T[$q[0]] === null || $T[$q[1]] === null || $T[$q[2]] === null || $T[$q[3]] === null) {
                continue;
            }
            $r0 = $RID[$q[0]];
            if ($r0 >= 0 && $RID[$q[1]] === $r0 && $RID[$q[2]] === $r0 && $RID[$q[3]] === $r0) {
                continue;
            }
            // 階段室・倉庫（内側の作り）は除く
            $shaft = false;
            foreach ($q as $c) {
                if (in_array($T[$c], ['shaft', 'warehouse'], true)) {
                    $shaft = true;
                }
            }
            if (!$shaft) {
                $par++;
            }
        }
    }
    $badDoors = [];
    $doorCount = [];
    foreach ($M['doors'] as $k => $owner) {
        [$a, $b] = array_map('intval', explode(':', $k));
        foreach ([$a, $b] as $c) {
            $rid = $RID[$c];
            $other = $c === $a ? $b : $a;
            if ($rid >= 0 && $RID[$other] !== $rid) {
                $doorCount[$rid][] = $c;
            }
        }
    }
    foreach ($M['rooms'] as $r) {
        if (in_array($r['type'], ['cab', 'shaft'], true)) {
            continue;
        }
        $cells = $doorCount[$r['id']] ?? [];
        // かごの扉は出入口に数えない
        $n = 0;
        foreach ($M['doors'] as $k => $owner) {
            [$a, $b] = array_map('intval', explode(':', $k));
            $ra = $RID[$a];
            $rb = $RID[$b];
            if (($ra === $r['id']) !== ($rb === $r['id'])) {
                $o = $ra === $r['id'] ? $b : $a;
                if ($T[$o] !== 'cab' && $T[$o] !== 'shaft') {
                    $n++;
                }
            }
        }
        if ($n < 1 || $n > 2) {
            $badDoors[] = [$r['id'], $r['tag'] ?: $r['type'], $n];
        }
    }
    return [
        'ok' => count($seen) === $walk && !$badDoors && $touch === 0 && $border === 0 && $par === 0,
        'walk' => $walk, 'par' => $par, 'reached' => count($seen), 'badDoors' => $badDoors, 'touch' => $touch, 'border' => $border,
        'rooms' => count($M['rooms']),
    ];
}

/** セル (gx, gz) のマップ上の番号（マップの外・躯体は -1） */
function lb_index(array $M, int $gx, int $gz): int
{
    $x = $gx + $M['ox'];
    $z = $gz + $M['oz'];
    if ($x < 0 || $z < 0 || $x >= $M['N'] || $z >= $M['N']) {
        return -1;
    }
    $i = $x + $z * $M['N'];
    return $M['T'][$i] === null ? -1 : $i;
}

/** 2 階のセルのデータ（棟の中だけ）。階段室は {kind: shaft} */
function lb_up_cell(array $M, int $i, int $gx, int $gz, int $h): ?array
{
    if (isset($M['stair'][$i])) {
        [$dir, $part] = $M['stair'][$i];
        return ['kind' => 'shaft', 'floorH' => FLOOR_H, 'cap' => (object)($part === 1 ? [$dir => true] : [])];
    }
    $U = $M['up'];
    if ($U === null || !isset($U['cells'][$i])) {
        return null;
    }
    $N = $M['N'];
    $room = $U['cells'][$i];
    $walls = [];
    $edges = [];
    foreach (['N' => -$N, 'S' => $N, 'W' => -1, 'E' => 1] as $dir => $o) {
        $j = $i + $o;
        $k = $i < $j ? "$i:$j" : "$j:$i";
        if ($i === $U['landing'] && $j === $U['top']) {
            $walls[$dir] = false;      // 踊り場 → 階段室の 2 段目
            continue;
        }
        if (!isset($U['cells'][$j])) {
            $walls[$dir] = true;
            continue;
        }
        if ($U['door'] === $k) {
            $walls[$dir] = false;
            if ($dir === 'E' || $dir === 'S') {
                $edges[$dir] = 'frame';
            }
            continue;
        }
        $walls[$dir] = $U['cells'][$j] !== $room;
    }
    $anyWall = in_array(true, $walls, true);
    $corner = ($walls['N'] || $walls['S']) && ($walls['W'] || $walls['E']);
    $r = $h % 100;
    $p = null;
    if ($i !== $U['landing']) {
        if ($anyWall) {
            $p = $corner && $r < 8 ? 'plant' : ($r < 18 ? 'sofa' : ($r < 26 ? 'cabinet' : ($r < 32 ? 'desk' : ($r < 46 ? 'painting' : ($r < 51 ? 'board' : null)))));
        } else {
            $p = $r < 8 ? 'chair' : ($r < 18 ? 'open_book' : null);
        }
    }
    $hk = $h >> 8;
    return [
        'kind'      => 'floor',
        'floorH'    => FLOOR_H,
        'gx'        => $gx,
        'gz'        => $gz,
        'area'      => 'lobby',
        'biome'     => 'lobby',
        'outdoor'   => false,
        'wallH'     => UP_H,
        'water'     => false,
        'zone'      => 'room',
        'fogTop'    => false,
        'noVisual'  => false,
        'isRoom'    => true,
        'pillar'    => null,
        'headers'   => [],
        'guide'     => null,
        'walls'     => $walls,
        'steps'     => (object)[],
        'edges'     => (object)$edges,
        'rail'      => (object)[],
        'silent'    => false,
        'props'     => $p === null ? [] : [$p],
        'interact'  => null,
        'lightBad'  => $hk % 13 === 0,
        'lightOff'  => false,
    ];
}
