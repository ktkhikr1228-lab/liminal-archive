<?php
declare(strict_types=1);

/**
 * 24×24 区画の非対称レイアウト生成（Level 0 と屋内エリア〔図書館・プール／貯水池・病院〕で共通）。
 *
 * 1. BSP で大小の部屋（葉）と幅 1 マスの細廊下に分ける（分け方・止め方はエリアごとのパラメータ）
 * 2. 葉の種類と天井高をエリアごとに決める
 * 3. 隣り合う葉を一定確率で結合して L 字・凹字の不定形な部屋にする。元の境目には「途中までしかない仕切り壁」を残す
 * 4. 小さな葉の一部は入口 1 つだけの行き止まりの小部屋（家具や額縁だけが置かれる）
 * 5. 2 層ブロック：区画の中に、2 層吹き抜け（void）とそれを囲む 2 階の床（deck）を置き、
 *    吹き抜けの縁から 2 セル分の階段（stair）で 1 階と 2 階を行き来できるようにする。
 *    2 階には吹き抜けに面したバルコニー（手すり。ところどころ欠けている）と、その外側の小部屋・廊下を作る
 * 6. 部屋の境目に壁を立てて 1〜3 か所開ける（ときどき境目の半分ほどを大きく開け放す）
 * 7. 最後に 1 階・2 階それぞれを BFS でたどり、届かないセルがあれば壁を抜いて必ず全セルをつなぐ
 *
 * 添字 i = lx + lz * 24。壁は wE[i]（(lx,lz)|(lx+1,lz)）と wS[i]（(lx,lz)|(lx,lz+1)）。2 階の壁は uE / uS。
 */

const REG_R = 24;
const REG_PORTS = [5, 17];     // 区画の境目の固定の接続口（区画内の位置）
const FLOOR_H = 360;           // 2 階の床の高さ（cm）
const DECK_CEIL = 340;         // 2 階の下の 1 階の天井（床スラブ 20cm）
const UP_H = 300;              // 2 階の天井高（cm）
const VOID_H = FLOOR_H + UP_H; // 2 層吹き抜けの天井（cm）

/** エリアごとの生成パラメータ */
function reg_params(string $area): array
{
    switch ($area) {
        case 'hospital':
            // 長い細廊下が多く、待合室は広すぎ、病室・診察室は極端に狭い
            return ['corrL' => 6, 'corrP' => 46, 'merge' => 10, 'stub' => 40, 'dead' => 30, 'openRun' => 6, 'block' => 75,
                    'mergeable' => ['waiting', 'hall'], 'roomy' => ['exam', 'ward', 'waiting']];
        case 'pool':
            return ['corrL' => 7, 'corrP' => 24, 'merge' => 22, 'stub' => 60, 'dead' => 14, 'openRun' => 26, 'block' => 80,
                    'mergeable' => ['pool_big', 'pool_small', 'pillar_hall'], 'roomy' => ['pool_small', 'pool_big']];
        case 'library':
            return ['corrL' => 8, 'corrP' => 18, 'merge' => 20, 'stub' => 70, 'dead' => 18, 'openRun' => 14, 'block' => 100,
                    'mergeable' => ['stacks', 'reading'], 'roomy' => ['stacks']];
        default: // lobby
            return ['corrL' => 7, 'corrP' => 26, 'merge' => 18, 'stub' => 65, 'dead' => 28, 'openRun' => 22, 'block' => 75,
                    'mergeable' => ['room', 'low', 'hall'], 'roomy' => ['room', 'low']];
    }
}

/** 天井高（cm） */
function reg_type_h(string $area, string $t): int
{
    static $H = [
        'lobby'    => ['room' => 320, 'low' => 250, 'hall' => 330, 'atrium' => 1350, 'corr' => 300, 'warehouse' => 380,
                       'cab' => 260, 'stair' => 1350, 'scale' => 300, 'void' => VOID_H],
        'hospital' => ['corr' => 290, 'exam' => 255, 'ward' => 265, 'waiting' => 330, 'hall' => 430, 'void' => VOID_H, 'cab' => 260],
        'pool'     => ['arch_corr' => 320, 'pool_small' => 330, 'pool_big' => 380, 'pillar_hall' => 520, 'void' => VOID_H, 'cab' => 260],
        'library'  => ['aisle' => 620, 'stacks' => 620, 'reading' => 620, 'scale' => 620, 'stair' => 1350, 'void' => VOID_H, 'cab' => 260],
    ];
    return $H[$area][$t] ?? 320;
}

/** 葉の種類（エリアごと） */
function reg_leaf_type(string $area, callable $rnd, int $w, int $d): string
{
    $a = $w * $d;
    $thin = $w === 1 || $d === 1;
    switch ($area) {
        case 'hospital':
            if ($thin) {
                return 'corr';
            }
            if ($a >= 30) {
                return $rnd(100) < 45 ? 'hall' : 'waiting';    // 不自然に広い待合ホール
            }
            if ($a <= 6) {
                return $rnd(100) < 55 ? 'ward' : 'exam';        // 極端に狭い病室・診察室
            }
            $r = $rnd(100);
            return $r < 30 ? 'waiting' : ($r < 65 ? 'exam' : 'ward');
        case 'pool':
            if ($thin) {
                return 'arch_corr';
            }
            if ($a >= 24 && $rnd(100) < 45) {
                return 'pillar_hall';
            }
            return $a >= 9 ? 'pool_big' : 'pool_small';
        case 'library':
            if ($thin) {
                return max($w, $d) >= 5 && $rnd(100) < 35 ? 'scale' : 'aisle';
            }
            if ($a >= 9 && min($w, $d) >= 3 && $rnd(100) < 6) {
                return 'stair';
            }
            return $a >= 30 ? 'reading' : 'stacks';
        default:
            if ($thin) {
                return max($w, $d) >= 5 && $rnd(100) < 35 ? 'scale' : 'corr';
            }
            if ($a >= 32) {
                return 'hall';
            }
            if ($a >= 9 && min($w, $d) >= 3 && $rnd(100) < 24) {
                return 'atrium';
            }
            if ($a >= 9 && min($w, $d) >= 3 && $rnd(100) < 9) {
                return 'stair';
            }
            return $a <= 8 && $rnd(100) < 55 ? 'low' : 'room';
    }
}

/**
 * 区画のレイアウト。$reserved：手作りの導線などで上書きする矩形 [[x, z, w, d], ...]（2 層ブロックはここを避ける）。
 * $cellOk(lx, lz)：2 層ブロックを置いてよいセルか（プールの貯水池側を避ける等）。
 * $override(&$st)：BFS の前に手作りの部屋を上書きする（locked に入れた辺は BFS で動かさない）
 */
function reg_build(int $seed, string $area, int $rx, int $rz, array $reserved = [], ?callable $cellOk = null, ?callable $override = null): array
{
    $P = reg_params($area);
    $R = REG_R;
    $N = $R * $R;
    $st = region_hash($seed, $rx, $rz, 1 + strlen($area) * 31) | 1;
    $rnd = function (int $n) use (&$st): int {
        $st = ($st * 1103515245 + 12345) & 0x7fffffff;
        return ($st >> 7) % max(1, $n);
    };

    // ---- 1. BSP ----
    $leaves = [];
    $stack = [[0, 0, $R, $R]];
    while ($stack) {
        [$x, $z, $w, $d] = array_pop($stack);
        $a = $w * $d;
        $stop = $w === 1 || $d === 1 || max($w, $d) < 4;
        if (!$stop) {
            switch ($area) {
                case 'hospital':
                    $stop = ($a <= 6 && $rnd(100) < 65) || ($a <= 12 && $rnd(100) < 30)
                        || ($a >= 30 && $a <= 120 && min($w, $d) >= 5 && $rnd(100) < 22);
                    break;
                case 'pool':
                    $stop = ($a <= 12 && $rnd(100) < 45) || ($a >= 16 && $a <= 70 && min($w, $d) >= 4 && $rnd(100) < 28);
                    break;
                case 'library':
                    $stop = ($a <= 16 && $rnd(100) < 40) || ($a >= 30 && $a <= 100 && min($w, $d) >= 5 && $rnd(100) < 30);
                    break;
                default:
                    $stop = ($a <= 12 && $rnd(100) < 50) || ($a <= 30 && max($w, $d) <= 7 && $rnd(100) < 30)
                        || ($a >= 36 && $a <= 100 && min($w, $d) >= 5 && max($w, $d) <= 12 && $rnd(100) < 17);
            }
        }
        if ($stop) {
            $leaves[] = [$x, $z, $w, $d];
            continue;
        }
        $alongX = $w === $d ? $rnd(2) === 0 : $w > $d;
        $L = $alongX ? $w : $d;
        if ($L >= $P['corrL'] && $rnd(100) < $P['corrP']) {
            $p = 2 + $rnd($L - 4);
            $parts = [[0, $p], [$p, 1], [$p + 1, $L - $p - 1]];
        } else {
            $p = 2 + $rnd($L - 3);
            $parts = [[0, $p], [$p, $L - $p]];
        }
        foreach ($parts as [$o, $len]) {
            $stack[] = $alongX ? [$x + $o, $z, $len, $d] : [$x, $z + $o, $w, $len];
        }
    }

    // ---- 2. 葉の種類と天井高 ----
    $leafOf = array_fill(0, $N, 0);
    $type = [];
    $hgt = [];
    $cellH = [];
    $silent = [];
    foreach ($leaves as $id => [$x, $z, $w, $d]) {
        $t = reg_leaf_type($area, $rnd, $w, $d);
        $type[$id] = $t;
        $hgt[$id] = reg_type_h($area, $t);
        if ($area === 'lobby' && $t === 'corr' && $rnd(100) < 30) {
            $hgt[$id] = 250;
        }
        if ($t === 'scale') {
            // スケール崩壊廊下：一方の端の極低天井（1.9m）から、もう一方の端の超高天井（14m）へ指数的に変わる
            $L = max($w, $d);
            $flip = $rnd(2) === 1;
            for ($k = 0; $k < $L; $k++) {
                $kk = $flip ? $L - 1 - $k : $k;
                $ci = ($w >= $d) ? ($x + $k) + $z * $R : $x + ($z + $k) * $R;
                $cellH[$ci] = (int)round(190 * pow(1400 / 190, $kk / ($L - 1)));
            }
        }
        if ($area === 'lobby' && ($t === 'room' || $t === 'low') && $w * $d <= 9 && $rnd(100) < 7) {
            $silent[$id] = true;   // 足を踏み入れると蛍光灯の唸りが途絶える小部屋
        }
        for ($zz = $z; $zz < $z + $d; $zz++) {
            for ($xx = $x; $xx < $x + $w; $xx++) {
                $leafOf[$xx + $zz * $R] = $id;
            }
        }
    }
    $inReserved = function (int $lx, int $lz) use ($reserved): bool {
        foreach ($reserved as [$x, $z, $w, $d]) {
            if ($lx >= $x && $lx < $x + $w && $lz >= $z && $lz < $z + $d) {
                return true;
            }
        }
        return false;
    };

    // ---- 3. 隣り合う葉の結合（L 字・凹字）。元の境目は後で「途中までの仕切り壁」にする ----
    $orig = $leafOf;
    $parent = array_keys($leaves);
    $find = function (int $a) use (&$parent): int {
        while ($parent[$a] !== $a) {
            $parent[$a] = $parent[$parent[$a]];
            $a = $parent[$a];
        }
        return $a;
    };
    $adj = [];
    for ($i = 0; $i < $N; $i++) {
        $lx = $i % $R;
        $lz = intdiv($i, $R);
        foreach ([[$lx < $R - 1, $i + 1], [$lz < $R - 1, $i + $R]] as [$ok, $j]) {
            if ($ok && $leafOf[$i] !== $leafOf[$j]) {
                $a = min($leafOf[$i], $leafOf[$j]);
                $b = max($leafOf[$i], $leafOf[$j]);
                $adj["$a-$b"] = [$a, $b];
            }
        }
    }
    ksort($adj);
    $mergedPairs = [];
    foreach ($adj as [$a, $b]) {
        if (!in_array($type[$a], $P['mergeable'], true) || !in_array($type[$b], $P['mergeable'], true)) {
            continue;
        }
        if ($rnd(100) >= $P['merge']) {
            continue;
        }
        $ra = $find($a);
        $rb = $find($b);
        if ($ra === $rb) {
            continue;
        }
        $parent[$rb] = $ra;
        $mergedPairs[] = [$a, $b];
    }
    $area_of = [];
    for ($i = 0; $i < $N; $i++) {
        $leafOf[$i] = $find($leafOf[$i]);
        $area_of[$leafOf[$i]] = ($area_of[$leafOf[$i]] ?? 0) + 1;
    }
    if ($area === 'lobby') {
        foreach ($area_of as $id => $n) {
            if ($n >= 32 && in_array($type[$id], ['room', 'low'], true)) {
                $type[$id] = 'hall';
                $hgt[$id] = reg_type_h($area, 'hall');
            }
        }
    }

    // ---- 4. 行き止まりの小部屋 ----
    $dead = [];
    foreach ($area_of as $id => $n) {
        if ($n <= 6 && in_array($type[$id], $P['roomy'], true) && $rnd(100) < $P['dead']) {
            $dead[$id] = true;
        }
    }

    // ---- 5. 2 層ブロック（吹き抜け＋2 階の回廊・小部屋＋階段） ----
    $up = [];      // i => ['k' => deck|void|stair, 'l2' => 2 階の部屋番号]
    $stair = [];   // i => [dir, part]
    $rail = [];    // i => [dir => rail|gap|stair]
    $uE = array_fill(0, $N, false);
    $uS = array_fill(0, $N, false);
    $locked = [];
    $block = null;
    $vid = -1;
    $special = ['atrium', 'stair', 'scale', 'cab', 'warehouse'];
    if ($rnd(100) < $P['block']) {
        for ($try = 0; $try < 80 && $block === null; $try++) {
            $w = 6 + $rnd(6);
            $d = 6 + $rnd(6);
            $x = 1 + $rnd($R - $w - 1);
            $z = 1 + $rnd($R - $d - 1);
            $ok = true;
            for ($zz = $z - 1; $zz <= $z + $d && $ok; $zz++) {
                for ($xx = $x - 1; $xx <= $x + $w && $ok; $xx++) {
                    if ($inReserved($xx, $zz) || ($cellOk && !$cellOk($xx, $zz))) {
                        $ok = false;
                    }
                }
            }
            if (!$ok) {
                continue;
            }
            $rn = 1 + $rnd(3);
            $rs = 1 + $rnd(3);
            $rw = 1 + $rnd(3);
            $re = 1 + $rnd(3);
            while ($w - $rw - $re < 3) {
                $rw > $re ? $rw-- : $re--;
            }
            while ($d - $rn - $rs < 3) {
                $rn > $rs ? $rn-- : $rs--;
            }
            $block = ['x' => $x, 'z' => $z, 'w' => $w, 'd' => $d,
                      'vx' => $x + $rw, 'vz' => $z + $rn, 'vw' => $w - $rw - $re, 'vd' => $d - $rn - $rs];
        }
    }
    if ($block !== null) {
        ['x' => $bx, 'z' => $bz, 'w' => $bw, 'd' => $bd, 'vx' => $vx, 'vz' => $vz, 'vw' => $vw, 'vd' => $vd] = $block;
        $inV = fn(int $lx, int $lz): bool => $lx >= $vx && $lx < $vx + $vw && $lz >= $vz && $lz < $vz + $vd;
        $inB = fn(int $lx, int $lz): bool => $lx >= $bx && $lx < $bx + $bw && $lz >= $bz && $lz < $bz + $bd;
        // 2 階の下に入る特殊な部屋（吹き抜け・階段室・スケール崩壊）はふつうの部屋に戻す
        $plain = ['lobby' => 'room', 'hospital' => 'waiting', 'pool' => 'pool_big', 'library' => 'stacks'][$area] ?? 'room';
        for ($zz = $bz; $zz < $bz + $bd; $zz++) {
            for ($xx = $bx; $xx < $bx + $bw; $xx++) {
                $id = $leafOf[$xx + $zz * $R];
                if (in_array($type[$id], $special, true)) {
                    $type[$id] = $plain;
                    $hgt[$id] = reg_type_h($area, $plain);
                    foreach ($leafOf as $j => $lid) {
                        if ($lid === $id) {
                            unset($cellH[$j]);
                        }
                    }
                }
            }
        }
        $vid = count($leaves) + 100;
        $type[$vid] = 'void';
        $hgt[$vid] = VOID_H;
        // 2 階の部屋割り：吹き抜けに接する（斜めも含む）セルはバルコニー、その外側は辺ごとに 2〜4 セルずつの小部屋
        $l2 = [];
        $chunkLen = [];
        for ($zz = $bz; $zz < $bz + $bd; $zz++) {
            for ($xx = $bx; $xx < $bx + $bw; $xx++) {
                $i = $xx + $zz * $R;
                unset($cellH[$i]);
                if ($inV($xx, $zz)) {
                    $leafOf[$i] = $vid;
                    $up[$i] = ['k' => 'void'];
                    continue;
                }
                $cellH[$i] = DECK_CEIL;
                $bal = $xx >= $vx - 1 && $xx <= $vx + $vw && $zz >= $vz - 1 && $zz <= $vz + $vd;
                if ($bal) {
                    $l2[$i] = 'bal';
                } else {
                    // 帯：北（z < vz-1）・南・西・東。角は南北の帯に入れる
                    if ($zz < $vz - 1) {
                        $band = 'N';
                        $pos = $xx - $bx;
                    } elseif ($zz > $vz + $vd) {
                        $band = 'S';
                        $pos = $xx - $bx;
                    } elseif ($xx < $vx - 1) {
                        $band = 'W';
                        $pos = $zz - $bz;
                    } else {
                        $band = 'E';
                        $pos = $zz - $bz;
                    }
                    if (!isset($chunkLen[$band])) {
                        $cuts = [];
                        $p = 0;
                        while ($p < 12) {
                            $p += 2 + $rnd(3);
                            $cuts[] = $p;
                        }
                        $chunkLen[$band] = $cuts;
                    }
                    $k = 0;
                    while ($pos >= $chunkLen[$band][$k]) {
                        $k++;
                    }
                    $l2[$i] = "$band$k";
                }
                $up[$i] = ['k' => 'deck', 'l2' => $l2[$i]];
            }
        }
        // 階段：吹き抜けの縁から 2 セル。上り切った先がバルコニー（踊り場）
        $side = ['N', 'S', 'W', 'E'][$rnd(4)];
        if ($side === 'N' || $side === 'S') {
            $sx = $vx + $rnd($vw);
            $top = $side === 'N' ? $vz : $vz + $vd - 1;
            $bot = $side === 'N' ? $top + 1 : $top - 1;
            $land = $side === 'N' ? $top - 1 : $top + 1;
            $ti = $sx + $top * $R;
            $bi = $sx + $bot * $R;
            $li = $sx + $land * $R;
        } else {
            $sz = $vz + $rnd($vd);
            $top = $side === 'W' ? $vx : $vx + $vw - 1;
            $bot = $side === 'W' ? $top + 1 : $top - 1;
            $land = $side === 'W' ? $top - 1 : $top + 1;
            $ti = $top + $sz * $R;
            $bi = $bot + $sz * $R;
            $li = $land + $sz * $R;
        }
        $stair[$ti] = [$side, 1];
        $stair[$bi] = [$side, 0];
        $up[$ti]['k'] = 'stair';
        $up[$bi]['k'] = 'stair';
        $opp = ['N' => 'S', 'S' => 'N', 'W' => 'E', 'E' => 'W'][$side];
        // 手すり：バルコニーの、吹き抜けに面した辺。ところどころ欠けている（そこから落ちると 1 階に着地）
        $D = ['N' => [0, -1], 'S' => [0, 1], 'W' => [-1, 0], 'E' => [1, 0]];
        foreach ($up as $i => $u) {
            if ($u['k'] !== 'deck') {
                continue;
            }
            $lx = $i % $R;
            $lz = intdiv($i, $R);
            foreach ($D as $dir => [$dx, $dz]) {
                if ($inV($lx + $dx, $lz + $dz)) {
                    $rail[$i][$dir] = $rnd(100) < 9 ? 'gap' : 'rail';
                }
            }
        }
        $rail[$li][$opp] = 'stair';
        // 階段の上端と踊り場の 1 階側の辺は壁（階段がスラブにぶつかる）
        if ($side === 'N' || $side === 'S') {
            $wi = min($ti, $li);
            $locked["$wi:S"] = true;
        } else {
            $wi = min($ti, $li);
            $locked["$wi:E"] = true;
        }
        // 2 階の壁：違う部屋の境目に壁、組ごとに 1〜2 か所開ける
        $pairs2 = [];
        foreach ($up as $i => $u) {
            if ($u['k'] !== 'deck') {
                continue;
            }
            $lx = $i % $R;
            $lz = intdiv($i, $R);
            foreach ([['E', $i + 1, $lx + 1, $lz], ['S', $i + $R, $lx, $lz + 1]] as [$dir, $j, $jx, $jz]) {
                if (!$inB($jx, $jz) || ($up[$j]['k'] ?? '') !== 'deck') {
                    continue;
                }
                if ($l2[$i] !== $l2[$j]) {
                    if ($dir === 'E') {
                        $uE[$i] = true;
                    } else {
                        $uS[$i] = true;
                    }
                    $pk = strcmp($l2[$i], $l2[$j]) < 0 ? "{$l2[$i]}|{$l2[$j]}" : "{$l2[$j]}|{$l2[$i]}";
                    $pairs2[$pk][] = [$i, $dir];
                }
            }
        }
        ksort($pairs2);
        foreach ($pairs2 as $list) {
            $n = 1 + ($rnd(100) < 30 ? 1 : 0);
            for ($k = 0; $k < $n; $k++) {
                [$i, $dir] = $list[$rnd(count($list))];
                if ($dir === 'E') {
                    $uE[$i] = false;
                } else {
                    $uS[$i] = false;
                }
            }
        }
        // 2 階の BFS：踊り場から全ての 2 階のセルへ届くまで壁を抜く
        $seen2 = [$li => true];
        $q = [$li];
        $nb2 = function (int $i) use (&$uE, &$uS, &$up, $R): array {
            $lx = $i % $R;
            $out = [];
            foreach ([[1, 'E', $i], [-1, 'E', $i - 1], [$R, 'S', $i], [-$R, 'S', $i - $R]] as [$o, $dir, $w]) {
                $j = $i + $o;
                if (($o === 1 && $lx === $R - 1) || ($o === -1 && $lx === 0) || $j < 0 || $j >= $R * $R) {
                    continue;
                }
                if (($up[$j]['k'] ?? '') !== 'deck') {
                    continue;
                }
                $wall = $dir === 'E' ? $uE[$w] : $uS[$w];
                $out[] = [$j, $dir, $w, $wall];
            }
            return $out;
        };
        $deckN = 0;
        foreach ($up as $u) {
            $deckN += $u['k'] === 'deck' ? 1 : 0;
        }
        for ($guard = 0; $guard < 400; $guard++) {
            while ($q) {
                $i = array_pop($q);
                foreach ($nb2($i) as [$j, , , $wall]) {
                    if (!$wall && !isset($seen2[$j])) {
                        $seen2[$j] = true;
                        $q[] = $j;
                    }
                }
            }
            if (count($seen2) >= $deckN) {
                break;
            }
            $cands = [];
            foreach (array_keys($seen2) as $i) {
                foreach ($nb2($i) as [$j, $dir, $w, $wall]) {
                    if ($wall && !isset($seen2[$j])) {
                        $cands[] = [$j, $dir, $w];
                    }
                }
            }
            if (!$cands) {
                break;
            }
            [$j, $dir, $w] = $cands[$rnd(count($cands))];
            if ($dir === 'E') {
                $uE[$w] = false;
            } else {
                $uS[$w] = false;
            }
            $seen2[$j] = true;
            $q[] = $j;
        }
    }

    // ---- 6. 部屋の境目に壁。組ごとに 1〜3 か所を開ける ----
    $wE = array_fill(0, $N, false);
    $wS = array_fill(0, $N, false);
    $pairs = [];
    for ($i = 0; $i < $N; $i++) {
        $lx = $i % $R;
        $lz = intdiv($i, $R);
        if ($lx < $R - 1 && $leafOf[$i] !== $leafOf[$i + 1]) {
            $wE[$i] = true;
            $a = min($leafOf[$i], $leafOf[$i + 1]);
            $b = max($leafOf[$i], $leafOf[$i + 1]);
            $pairs["$a-$b"][] = [$i, 'E'];
        }
        if ($lz < $R - 1 && $leafOf[$i] !== $leafOf[$i + $R]) {
            $wS[$i] = true;
            $a = min($leafOf[$i], $leafOf[$i + $R]);
            $b = max($leafOf[$i], $leafOf[$i + $R]);
            $pairs["$a-$b"][] = [$i, 'S'];
        }
    }
    $deco = [];
    $deadOpen = [];
    foreach ($pairs as $pk => $list) {
        [$a, $b] = array_map('intval', explode('-', $pk));
        $isDead = isset($dead[$a]) || isset($dead[$b]);
        if ($isDead) {
            $did = isset($dead[$a]) ? $a : $b;
            if (isset($deadOpen[$did]) || (isset($dead[$a]) && isset($dead[$b]))) {
                continue;   // 行き止まり：入口は 1 つだけ
            }
            $deadOpen[$did] = true;
        } elseif ($rnd(100) < 18) {
            continue;       // 閉じたまま（必要なら BFS の段で開く）
        }
        $big = in_array($type[$a], ['hall', 'atrium', 'void', 'pillar_hall', 'reading'], true)
            || in_array($type[$b], ['hall', 'atrium', 'void', 'pillar_hall', 'reading'], true);
        $n = $isDead ? 1 : 1 + ($rnd(100) < 30 ? 1 : 0) + ($big ? 1 : 0);
        $roomy = in_array($type[$a], $P['roomy'], true) && in_array($type[$b], $P['roomy'], true);
        for ($k = 0; $k < $n; $k++) {
            [$i, $dir] = $list[$rnd(count($list))];
            if (isset($locked["$i:$dir"])) {
                continue;
            }
            if ($dir === 'E') {
                $wE[$i] = false;
            } else {
                $wS[$i] = false;
            }
            $r = $rnd(100);
            if ($area === 'pool') {
                $deco[$i][$dir] = 'arch';
            } elseif ($area === 'hospital') {
                if ($type[$a] !== 'corr' || $type[$b] !== 'corr') {
                    $deco[$i][$dir] = 'frame';
                }
            } elseif ($area === 'lobby') {
                if ($n === 1 && $roomy && $r < 45) {
                    $deco[$i][$dir] = 'frame';
                } elseif ($r >= 90 && $r < 95) {
                    $deco[$i][$dir] = 'half';
                } elseif ($r >= 95) {
                    $deco[$i][$dir] = 'crawl';
                }
            }
        }
        // ときどき境目の半分ほどを大きく開け放す（オープンな迷宮。残りは途中までの仕切り壁）
        if (!$isDead && count($list) >= 3 && $rnd(100) < $P['openRun']) {
            $len = intdiv(count($list) + 1, 2);
            $s0 = $rnd(count($list) - $len + 1);
            for ($k = $s0; $k < $s0 + $len; $k++) {
                [$i, $dir] = $list[$k];
                if (isset($locked["$i:$dir"])) {
                    continue;
                }
                if ($dir === 'E') {
                    $wE[$i] = false;
                } else {
                    $wS[$i] = false;
                }
                unset($deco[$i][$dir]);
            }
        }
    }

    // ---- 7. 結合した部屋の元の境目に「途中までしかない仕切り壁」、広間の L 字の仕切り・柱、図書館の本棚の迷路 ----
    $setWall = function (int $i, string $dir, bool $v) use (&$wE, &$wS, &$locked) {
        if (isset($locked["$i:$dir"])) {
            return;
        }
        if ($dir === 'E') {
            $wE[$i] = $v;
        } else {
            $wS[$i] = $v;
        }
    };
    foreach ($mergedPairs as [$a, $b]) {
        if ($rnd(100) >= $P['stub']) {
            continue;
        }
        $list = [];
        for ($i = 0; $i < $N; $i++) {
            $lx = $i % $R;
            $lz = intdiv($i, $R);
            if ($leafOf[$i] === $vid) {
                continue;
            }
            if ($lx < $R - 1 && (($orig[$i] === $a && $orig[$i + 1] === $b) || ($orig[$i] === $b && $orig[$i + 1] === $a))) {
                $list[] = [$i, 'E'];
            }
            if ($lz < $R - 1 && (($orig[$i] === $a && $orig[$i + $R] === $b) || ($orig[$i] === $b && $orig[$i + $R] === $a))) {
                $list[] = [$i, 'S'];
            }
        }
        if (count($list) < 2) {
            continue;
        }
        $len = 1 + $rnd(count($list) - 1);
        $fromEnd = $rnd(2) === 1;
        for ($k = 0; $k < $len; $k++) {
            [$i, $dir] = $list[$fromEnd ? count($list) - 1 - $k : $k];
            if ($leafOf[$i] === $leafOf[$dir === 'E' ? $i + 1 : $i + $R]) {
                $setWall($i, $dir, true);
            }
        }
    }
    $pillars = [];
    $guide = [];
    $leafBox = [];
    for ($i = 0; $i < $N; $i++) {
        $id = $leafOf[$i];
        $lx = $i % $R;
        $lz = intdiv($i, $R);
        $b = $leafBox[$id] ?? [$lx, $lz, $lx, $lz];
        $leafBox[$id] = [min($b[0], $lx), min($b[1], $lz), max($b[2], $lx), max($b[3], $lz)];
    }
    foreach ($leafBox as $id => [$x0, $z0, $x1, $z1]) {
        $t = $type[$id];
        $w = $x1 - $x0 + 1;
        $d = $z1 - $z0 + 1;
        $a = $area_of[$id] ?? $w * $d;
        $inLeaf = fn(int $xx, int $zz): bool => $xx >= 0 && $zz >= 0 && $xx < $R && $zz < $R && $leafOf[$xx + $zz * $R] === $id;
        if ($area === 'lobby' && $w >= 3 && $d >= 3 && ($t === 'hall' || ($t === 'room' && $a >= 16 && $rnd(100) < 35))) {
            $nL = $t === 'hall' ? 1 + $rnd(3) : 1;
            for ($k = 0; $k < $nL; $k++) {
                $cx = $x0 + 1 + $rnd($w - 2);
                $cz = $z0 + 1 + $rnd($d - 2);
                $sx = $rnd(2) ? 1 : -1;
                $sz = $rnd(2) ? 1 : -1;
                $la = 1 + $rnd(3);
                $lb = 1 + $rnd(3);
                for ($q = 0; $q < $la; $q++) {
                    $xx = $cx + $q * $sx;
                    if ($inLeaf($xx, $cz) && $inLeaf($xx, $cz + 1)) {
                        $setWall($xx + $cz * $R, 'S', true);
                    }
                }
                for ($q = 0; $q < $lb; $q++) {
                    $zz = $cz + $q * $sz;
                    if ($inLeaf($cx, $zz) && $inLeaf($cx + 1, $zz)) {
                        $setWall($cx + $zz * $R, 'E', true);
                    }
                }
            }
        }
        if ($area === 'library' && $t === 'stacks') {
            // 狭い本棚の迷路：セルの辺ごとに本棚の壁（BFS で必ず抜け道ができる）
            for ($zz = $z0; $zz <= $z1; $zz++) {
                for ($xx = $x0; $xx <= $x1; $xx++) {
                    if (!$inLeaf($xx, $zz)) {
                        continue;
                    }
                    $r = $rnd(100);
                    if ($r < 34 && $inLeaf($xx + 1, $zz)) {
                        $setWall($xx + $zz * $R, 'E', true);
                    } elseif ($r >= 50 && $r < 80 && $inLeaf($xx, $zz + 1)) {
                        $setWall($xx + $zz * $R, 'S', true);
                    }
                }
            }
        }
        $pp = match (true) {
            $area === 'lobby' && $t === 'hall' => 14,
            $area === 'lobby' && $t === 'room' && $a >= 16 => 5,
            $area === 'pool' && $t === 'pillar_hall' => 22,
            $area === 'hospital' && $t === 'hall' => 6,
            $t === 'void' => 6,
            default => 0,
        };
        if ($pp > 0) {
            for ($zz = $z0; $zz <= $z1; $zz++) {
                for ($xx = $x0; $xx <= $x1; $xx++) {
                    if ($inLeaf($xx, $zz) && !isset($stair[$xx + $zz * $R]) && $rnd(100) < $pp) {
                        $pillars[$xx + $zz * $R] = [90 + $rnd(4) * 15, $rnd(81) - 40, $rnd(81) - 40];
                    }
                }
            }
        }
        if ($area === 'lobby' && $t === 'hall' && $w >= 6 && $rnd(100) < 30) {
            // 部屋の中央の行に、端から端まで案内ライン（ラインの上は仕切り・柱なし）
            $gz = $z0 + intdiv($d, 2);
            for ($xx = $x0; $xx <= $x1; $xx++) {
                if (!$inLeaf($xx, $gz)) {
                    continue;
                }
                $gi = $xx + $gz * $R;
                $guide[$gi] = ['axis' => 'x', 'dir' => 1, 'arrow' => ($xx - $x0) % 3 === 1];
                unset($pillars[$gi]);
                if ($inLeaf($xx + 1, $gz)) {
                    $setWall($gi, 'E', false);
                }
            }
        }
    }
    // 階段のセルと、その手前（上り口）には柱を置かない
    foreach ($stair as $i => $_) {
        unset($pillars[$i], $guide[$i]);
    }

    $st2 = ['leafOf' => $leafOf, 'type' => $type, 'h' => $hgt, 'cellH' => $cellH, 'wE' => $wE, 'wS' => $wS, 'deco' => $deco,
            'pillars' => $pillars, 'guide' => $guide, 'spots' => [], 'silent' => $silent, 'tut' => [], 'locked' => $locked,
            'dead' => $dead, 'up' => $up, 'stair' => $stair, 'rail' => $rail, 'uE' => $uE, 'uS' => $uS, 'block' => $block,
            'nextId' => count($leaves) + 200];
    // ---- 8. 手作りの部屋の上書き ----
    if ($override) {
        $override($st2);
    }

    // ---- 9. 1 階を BFS でたどり、届かないセルがあれば壁を抜いて必ずつなぐ ----
    $wE = &$st2['wE'];
    $wS = &$st2['wS'];
    $locked = $st2['locked'];
    $seen = array_fill(0, $N, false);
    $start = REG_PORTS[0];
    $seen[$start] = true;
    $queue = [$start];
    $expand = function () use (&$queue, &$seen, &$wE, &$wS, $R) {
        while ($queue) {
            $i = array_pop($queue);
            $lx = $i % $R;
            $lz = intdiv($i, $R);
            $nb = [];
            if ($lx < $R - 1 && !$wE[$i]) $nb[] = $i + 1;
            if ($lx > 0 && !$wE[$i - 1]) $nb[] = $i - 1;
            if ($lz < $R - 1 && !$wS[$i]) $nb[] = $i + $R;
            if ($lz > 0 && !$wS[$i - $R]) $nb[] = $i - $R;
            foreach ($nb as $j) {
                if (!$seen[$j]) {
                    $seen[$j] = true;
                    $queue[] = $j;
                }
            }
        }
    };
    $expand();
    for ($guard = 0; $guard < $N; $guard++) {
        $cands = [];
        for ($i = 0; $i < $N; $i++) {
            if (!$seen[$i]) {
                continue;
            }
            $lx = $i % $R;
            $lz = intdiv($i, $R);
            if ($lx < $R - 1 && !$seen[$i + 1] && !isset($locked["$i:E"])) $cands[] = [$i, 'E', $i + 1];
            if ($lx > 0 && !$seen[$i - 1] && !isset($locked[($i - 1) . ':E'])) $cands[] = [$i - 1, 'E', $i - 1];
            if ($lz < $R - 1 && !$seen[$i + $R] && !isset($locked["$i:S"])) $cands[] = [$i, 'S', $i + $R];
            if ($lz > 0 && !$seen[$i - $R] && !isset($locked[($i - $R) . ':S'])) $cands[] = [$i - $R, 'S', $i - $R];
        }
        if (!$cands) {
            break;
        }
        [$o, $dir, $j] = $cands[$rnd(count($cands))];
        if ($dir === 'E') {
            $wE[$o] = false;
        } else {
            $wS[$o] = false;
        }
        $seen[$j] = true;
        $queue[] = $j;
        $expand();
    }
    unset($wE, $wS);
    $first = [];
    foreach ($st2['leafOf'] as $i => $id) {
        if (!isset($first[$id])) {
            $first[$id] = $i;
        }
    }
    $st2['first'] = $first;
    return $st2;
}

/** 区画の境目の辺が開いているか（エリア共通。vertical：x = line の縦線） */
function reg_boundary_open(int $seed, string $area, bool $vertical, int $line, int $pos, int $ox, int $oz): bool
{
    $local = pos_mod($pos + ($vertical ? $oz : $ox), REG_R);
    if (in_array($local, REG_PORTS, true)) {
        return true;
    }
    return coord_hash($seed, $line * 2 + ($vertical ? 1 : 0) + 7919, $pos + 3571, 404 + strlen($area)) % 100 < 28;
}

/** 区画の中で dir 側に壁があるか（境目は $boundary(vertical, line, pos) が開いているか） */
function reg_wall(array $L, int $i, int $lx, int $lz, int $gx, int $gz, string $dir, callable $boundary): bool
{
    $R = REG_R;
    switch ($dir) {
        case 'E': return $lx === $R - 1 ? !$boundary(true, $gx + 1, $gz) : $L['wE'][$i];
        case 'W': return $lx === 0 ? !$boundary(true, $gx, $gz) : $L['wE'][$i - 1];
        case 'S': return $lz === $R - 1 ? !$boundary(false, $gz + 1, $gx) : $L['wS'][$i];
        case 'N': return $lz === 0 ? !$boundary(false, $gz, $gx) : $L['wS'][$i - $R];
    }
    return true;
}

/**
 * 2 階のデータ（セルの JSON 用）。2 層ブロックの外は null。
 * deck：walls（2 階の壁）・rails（吹き抜け側の手すり rail / 欠け gap / 階段の上り口 stair）
 * void / stair：cap（1 階の壁・垂れ壁を 2 階の床の高さで止める辺。向こうが 2 階の床）
 */
function reg_up_cell(array $L, int $i, int $lx, int $lz): ?array
{
    $u = $L['up'][$i] ?? null;
    if ($u === null) {
        return null;
    }
    $R = REG_R;
    $D = ['N' => [0, -1], 'S' => [0, 1], 'W' => [-1, 0], 'E' => [1, 0]];
    $kindAt = function (int $x, int $z) use ($L, $R): string {
        if ($x < 0 || $z < 0 || $x >= $R || $z >= $R) {
            return '';
        }
        return $L['up'][$x + $z * $R]['k'] ?? '';
    };
    if ($u['k'] === 'deck') {
        $walls = [];
        foreach ($D as $dir => [$dx, $dz]) {
            $k = $kindAt($lx + $dx, $lz + $dz);
            if ($k === '') {
                $walls[$dir] = true;
            } elseif ($k !== 'deck') {
                $walls[$dir] = false;
            } else {
                $walls[$dir] = match ($dir) {
                    'E' => $L['uE'][$i], 'W' => $L['uE'][$i - 1], 'S' => $L['uS'][$i], 'N' => $L['uS'][$i - $R],
                };
            }
        }
        return ['kind' => 'deck', 'floorH' => FLOOR_H, 'h' => UP_H, 'walls' => $walls,
                'rails' => (object)($L['rail'][$i] ?? []), 'room' => $u['l2'] ?? ''];
    }
    $cap = [];
    foreach ($D as $dir => [$dx, $dz]) {
        if ($kindAt($lx + $dx, $lz + $dz) === 'deck') {
            $cap[$dir] = true;
        }
    }
    return ['kind' => $u['k'], 'floorH' => FLOOR_H, 'h' => UP_H, 'cap' => (object)$cap];
}

/** 2 階の置き物（家具だけ。ビジュアル API の写真は置かない） */
function reg_up_props(string $area, array $up, int $h): array
{
    if ($up['kind'] !== 'deck') {
        return [];
    }
    $r = $h % 100;
    $bal = ($up['room'] ?? '') === 'bal';
    $anyWall = (bool)array_filter($up['walls']);
    if ($bal) {
        if ($r < 7) {
            return ['chair'];
        }
        if ($r < 12 && $anyWall) {
            return ['plant'];
        }
        return [];
    }
    if (!$anyWall) {
        return $r < 8 ? ['chair'] : [];
    }
    $table = match ($area) {
        'library'  => [[40, 'shelf'], [52, 'desk'], [58, 'chair']],
        'hospital' => [[22, 'bed'], [34, 'cabinet'], [42, 'chair'], [48, 'plant']],
        'pool'     => [[10, 'chair'], [18, 'plant'], [24, 'cabinet']],
        default    => [[12, 'sofa'], [22, 'cabinet'], [30, 'desk'], [38, 'plant'], [44, 'bed'], [50, 'chair']],
    };
    foreach ($table as [$lim, $p]) {
        if ($r < $lim) {
            return [$p];
        }
    }
    return [];
}
