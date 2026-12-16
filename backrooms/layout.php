<?php
declare(strict_types=1);

/**
 * 24×24 区画の非対称レイアウト生成（Level 0 と屋内エリア〔図書館・プール側・病院〕で共通）。
 *
 * 1. BSP で大小の部屋（葉）と幅 1 マスの細廊下に分ける（分け方・止め方・部屋の大きさの上限はエリアごとのパラメータ）。
 *    部屋の結合・境目の開け放し・途中切れの仕切り壁といった「壁の見えない広い空間」を作る処理は持たない
 * 2. 葉の種類と天井高をエリアごとに決める。小さな葉の一部は入口 1 つだけの行き止まりの小部屋
 * 3. 2 階建ての棟：区画の中の矩形（6〜16 マス四方）を 2 階建てにする。1 階の天井 3.4m の上に床スラブがあり、
 *    2 階（床 3.6m・天井高 3.0m）は 1 階とは別の BSP で部屋と廊下に分ける。吹き抜け・バルコニーは無い
 * 4. 1 階と 2 階は、壁で囲まれた階段室（階段セル 2 マス）でつなぐ。1 階の上り口から入り、上り切ると 2 階の踊り場のセルへ出る
 * 5. 部屋の境目にはすべて壁を立て、部屋の組ごとに 1〜2 か所だけ 1 マス幅の出入口（ドア枠・半分埋まったドア・低い壁穴・アーチ・素の通路）を開ける
 * 6. 最後に 1 階・2 階それぞれを BFS でたどり、届かないセルがあれば壁を 1 枚ずつ抜いて必ず全セルをつなぐ
 *
 * 添字 i = lx + lz * 24。1 階の壁は wE[i]（(lx,lz)|(lx+1,lz)）と wS[i]（(lx,lz)|(lx,lz+1)）。2 階は u['wE'] / u['wS']。
 */

const REG_R = 24;
const REG_PORTS = [5, 17];     // 区画の境目の固定の接続口（区画内の位置）
const FLOOR_H = 360;           // 2 階の床の高さ（cm）
const DECK_CEIL = 340;         // 2 階の下の 1 階の天井（床スラブ 20cm）
const UP_H = 300;              // 2 階の天井高（cm）
const SHAFT_H = FLOOR_H + UP_H; // 階段室の天井（2 階の天井と同じ高さ）
// 無限図書館の吹き抜け：3F〜8F の視覚の層（床の高さ LIB_LAYER_BASE + k × LIB_LAYER_STEP、k = 0..LIB_LAYERS-1）と最上部の天井
const LIB_LAYER_BASE = SHAFT_H + 30;   // 3F の床（2 階の天井 6.6m の上に床スラブ 30cm）
const LIB_LAYER_STEP = 330;
const LIB_LAYERS = 6;
const LIB_ATRIUM_TOP = LIB_LAYER_BASE + LIB_LAYER_STEP * (LIB_LAYERS - 1) + UP_H;

/**
 * 屋内共通 7 API（api_visuals.php）の画像・本を使う置き物。置いてよいのは Level 0・無限図書館・歪な病院の
 * 天井のある屋内だけ。プール＋地下貯水池（2 階も含む）・屋外エリア（駐車場・明るい家の通り／平野など）には一切置かない
 */
const VIS_PROPS = ['painting', 'board', 'desk_monitor', 'reception', 'open_book'];
const VIS_AREAS = ['lobby', 'library', 'hospital'];

function vis_props_allowed(string $area, bool $outdoor, bool $fogTop): bool
{
    return in_array($area, VIS_AREAS, true) && !$outdoor && !$fogTop;
}

/** 7 API の置き物を取り除く（置けない区画で使う） */
function vis_strip(array $props): array
{
    return array_values(array_diff($props, VIS_PROPS));
}

/** エリアごとの生成パラメータ（maxSide / maxArea：部屋の大きさの上限。これを超える葉は必ず分ける） */
function reg_params(string $area): array
{
    switch ($area) {
        case 'hospital':
            // 長い細廊下が多く、待合室は広め、病室・診察室は極端に狭い
            return ['corrL' => 6, 'corrP' => 46, 'dead' => 30, 'extra' => 18, 'maxSide' => 7, 'maxArea' => 36,
                    'roomy' => ['exam', 'ward', 'waiting']];
        case 'pool':
            return ['corrL' => 6, 'corrP' => 30, 'dead' => 14, 'extra' => 22, 'maxSide' => 6, 'maxArea' => 30,
                    'roomy' => ['pool_small', 'pool_big', 'locker']];
        case 'library':
            // 部屋は最大 3×4（CLAUDE.md の絶対禁止 3）。幅 1 マスの本棚の通路（aisle）だけは長いまま残す（longThin）
            return ['corrL' => 6, 'corrP' => 28, 'dead' => 18, 'extra' => 22, 'maxSide' => 4, 'maxArea' => 12,
                    'roomy' => ['stacks', 'reading'], 'longThin' => true];
        default: // lobby
            return ['corrL' => 6, 'corrP' => 32, 'dead' => 28, 'extra' => 20, 'maxSide' => 6, 'maxArea' => 30,
                    'roomy' => ['room', 'low']];
    }
}

/** 天井高（cm） */
function reg_type_h(string $area, string $t): int
{
    static $H = [
        'lobby'    => ['room' => 320, 'low' => 250, 'hall' => 330, 'atrium' => 1350, 'corr' => 300, 'warehouse' => 380,
                       'cab' => 260, 'stair' => 1350, 'scale' => 300],
        'hospital' => ['corr' => 290, 'exam' => 255, 'ward' => 265, 'waiting' => 330, 'hall' => 430, 'cab' => 260],
        'pool'     => ['arch_corr' => 320, 'pool_small' => 330, 'pool_big' => 380, 'pillar_hall' => 520, 'cab' => 260],
        'library'  => ['aisle' => 620, 'stacks' => 620, 'reading' => 620, 'scale' => 620, 'stair' => 1350, 'cab' => 260],
    ];
    if ($t === 'shaft') {
        return SHAFT_H;
    }
    return $H[$area][$t] ?? 320;
}

/** 1 階の葉の種類（エリアごと） */
function reg_leaf_type(string $area, callable $rnd, int $w, int $d): string
{
    $a = $w * $d;
    $thin = $w === 1 || $d === 1;
    switch ($area) {
        case 'hospital':
            if ($thin) {
                return 'corr';
            }
            if ($a >= 24) {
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
            if ($a >= 20 && $rnd(100) < 45) {
                return 'pillar_hall';
            }
            return $a >= 9 ? 'pool_big' : 'pool_small';
        case 'library':
            // 吹き抜け室（lib_atrium）は reg_build で 3×4 の葉から選ぶ。白い霧の階段の吹き抜け（stair）は作らない
            if ($thin) {
                return max($w, $d) >= 5 && $rnd(100) < 35 ? 'scale' : 'aisle';
            }
            return $a >= 9 && $rnd(100) < 45 ? 'reading' : 'stacks';
        default:
            if ($thin) {
                return max($w, $d) >= 5 && $rnd(100) < 35 ? 'scale' : 'corr';
            }
            if ($a >= 30) {
                return 'hall';
            }
            if ($a >= 9 && min($w, $d) >= 3 && $rnd(100) < 22) {
                return 'atrium';
            }
            if ($a >= 9 && min($w, $d) >= 3 && $rnd(100) < 8) {
                return 'stair';
            }
            return $a <= 8 && $rnd(100) < 55 ? 'low' : 'room';
    }
}

/** 2 階の葉の種類（天井高はすべて UP_H） */
function reg_up_type(string $area, callable $rnd, int $w, int $d): string
{
    $a = $w * $d;
    $thin = $w === 1 || $d === 1;
    switch ($area) {
        case 'hospital':
            if ($thin) {
                return 'corr';
            }
            if ($a <= 6) {
                return $rnd(100) < 55 ? 'ward' : 'exam';
            }
            return $a >= 20 ? 'waiting' : ($rnd(100) < 50 ? 'exam' : 'ward');
        case 'pool':
            if ($thin) {
                return 'arch_corr';
            }
            return $a <= 8 ? 'locker' : 'gallery';   // 更衣室・観覧席の廊下（2 階に水は無い）
        case 'library':
            if ($thin) {
                return 'aisle';
            }
            return $a >= 20 ? 'reading' : 'stacks';
        default:
            if ($thin) {
                return 'corr';
            }
            return $a <= 8 && $rnd(100) < 45 ? 'low' : 'room';
    }
}

/** BSP：矩形を部屋（葉）と幅 1 マスの細廊下に分ける */
function reg_bsp(callable $rnd, string $area, array $P, int $x0, int $z0, int $w0, int $d0): array
{
    $leaves = [];
    $stack = [[$x0, $z0, $w0, $d0]];
    while ($stack) {
        [$x, $z, $w, $d] = array_pop($stack);
        $a = $w * $d;
        $must = (max($w, $d) > $P['maxSide'] || $a > $P['maxArea']) && !(!empty($P['longThin']) && ($w === 1 || $d === 1));
        $stop = $w === 1 || $d === 1 || (max($w, $d) < 4 && !$must);
        if (!$stop && !$must) {
            switch ($area) {
                case 'hospital':
                    $stop = ($a <= 6 && $rnd(100) < 65) || ($a <= 12 && $rnd(100) < 30) || ($a >= 24 && $rnd(100) < 40);
                    break;
                case 'pool':
                    $stop = ($a <= 12 && $rnd(100) < 45) || ($a >= 16 && $rnd(100) < 35);
                    break;
                case 'library':
                    $stop = ($a <= 16 && $rnd(100) < 40) || ($a >= 20 && $rnd(100) < 35);
                    break;
                default:
                    $stop = ($a <= 12 && $rnd(100) < 50) || ($a <= 30 && $rnd(100) < 30);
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
    return $leaves;
}

/** 出入口の作り（null は素の通路） */
function reg_deco(string $area, callable $rnd, string $ta, string $tb, bool $upper): ?string
{
    $corrA = in_array($ta, ['corr', 'aisle', 'arch_corr', 'scale'], true);
    $corrB = in_array($tb, ['corr', 'aisle', 'arch_corr', 'scale'], true);
    $r = $rnd(100);
    switch ($area) {
        case 'pool':
            return 'arch';
        case 'hospital':
            return $corrA && $corrB ? null : 'frame';
        case 'library':
            return $corrA && $corrB ? null : ($r < 60 ? 'frame' : null);
        default:
            if ($corrA && $corrB) {
                return $r < 20 ? 'frame' : null;
            }
            if ($r < 58) {
                return 'frame';
            }
            if ($r < 66) {
                return 'half';
            }
            return !$upper && $r < 72 ? 'crawl' : null;
    }
}

/** 辺（セル i と隣のセル j の間）の [持ち主, E|S] */
function reg_edge(int $i, int $j): array
{
    $R = REG_R;
    if ($j === $i + 1) {
        return [$i, 'E'];
    }
    if ($j === $i - 1) {
        return [$j, 'E'];
    }
    return $j === $i + $R ? [$i, 'S'] : [$j, 'S'];
}

/**
 * 部屋の境目にすべて壁を立て、部屋の組ごとに 1〜2 か所だけ 1 マス幅の出入口を開ける。
 * leafOf が負のセルは床の無い場所（2 階の外・階段室）：その境目は壁のまま。$skip の部屋（階段室・かご）は呼び出し側で開ける
 */
function reg_walls(array $leafOf, array $type, array $dead, callable $rnd, string $area, array $P, bool $upper, array $skip = []): array
{
    $R = REG_R;
    $N = $R * $R;
    $wE = array_fill(0, $N, false);
    $wS = array_fill(0, $N, false);
    $pairs = [];
    for ($i = 0; $i < $N; $i++) {
        $lx = $i % $R;
        $lz = intdiv($i, $R);
        foreach ([['E', $lx < $R - 1, $i + 1], ['S', $lz < $R - 1, $i + $R]] as [$dir, $ok, $j]) {
            if (!$ok) {
                continue;
            }
            $a = $leafOf[$i];
            $b = $leafOf[$j];
            if ($a === $b) {
                continue;
            }
            if ($dir === 'E') {
                $wE[$i] = true;
            } else {
                $wS[$i] = true;
            }
            if ($a < 0 || $b < 0 || isset($skip[$a]) || isset($skip[$b])) {
                continue;
            }
            $pairs[min($a, $b) . '-' . max($a, $b)][] = [$i, $dir];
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
        } elseif ($rnd(100) < 15) {
            continue;       // 閉じたまま（必要なら BFS の段で開く）
        }
        $n = $isDead || count($list) < 3 ? 1 : 1 + ($rnd(100) < $P['extra'] ? 1 : 0);
        $opened = [];
        for ($k = 0; $k < $n; $k++) {
            [$i, $dir] = $list[$rnd(count($list))];
            foreach ($opened as $o) {
                if (abs($o - $i) === 1 || abs($o - $i) === $R || $o === $i) {
                    continue 2;   // 出入口どうしを隣り合わせない（2 マス幅の開口にしない）
                }
            }
            $opened[] = $i;
            if ($dir === 'E') {
                $wE[$i] = false;
            } else {
                $wS[$i] = false;
            }
            $kind = reg_deco($area, $rnd, $type[$a], $type[$b], $upper);
            if ($kind !== null) {
                $deco[$i][$dir] = $kind;
            }
        }
    }
    return [$wE, $wS, $deco];
}

/** 図書館の本棚の迷路：stacks の部屋の中の辺に本棚の壁（BFS で必ず抜け道ができる） */
function reg_stack_walls(array &$wE, array &$wS, array $leafOf, array $type, callable $rnd): void
{
    $R = REG_R;
    for ($i = 0; $i < $R * $R; $i++) {
        $id = $leafOf[$i];
        if ($id < 0 || ($type[$id] ?? '') !== 'stacks') {
            continue;
        }
        $lx = $i % $R;
        $lz = intdiv($i, $R);
        $r = $rnd(100);
        if ($r < 34 && $lx < $R - 1 && $leafOf[$i + 1] === $id) {
            $wE[$i] = true;
        } elseif ($r >= 50 && $r < 80 && $lz < $R - 1 && $leafOf[$i + $R] === $id) {
            $wS[$i] = true;
        }
    }
}

/**
 * BFS：$start から床のあるセル（$valid）をたどり、届かないセルがあれば壁を 1 枚ずつ抜いて必ず全セルをつなぐ。
 * locked の辺は動かさない。$onOpen(持ち主, E|S, i, j)：抜いた辺に出入口の作りを付ける
 */
function reg_bfs(array &$wE, array &$wS, array $valid, array $locked, callable $rnd, int $start, ?callable $onOpen = null): void
{
    $R = REG_R;
    $N = $R * $R;
    $seen = array_fill(0, $N, false);
    $seen[$start] = true;
    $queue = [$start];
    $expand = function () use (&$queue, &$seen, &$wE, &$wS, $valid, $R) {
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
                if (!$seen[$j] && !empty($valid[$j])) {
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
            foreach ([[$lx < $R - 1, $i + 1], [$lx > 0, $i - 1], [$lz < $R - 1, $i + $R], [$lz > 0, $i - $R]] as [$ok, $j]) {
                if (!$ok || $seen[$j] || empty($valid[$j])) {
                    continue;
                }
                [$o, $dir] = reg_edge($i, $j);
                if (!isset($locked["$o:$dir"])) {
                    $cands[] = [$o, $dir, $i, $j];
                }
            }
        }
        if (!$cands) {
            break;
        }
        [$o, $dir, $i, $j] = $cands[$rnd(count($cands))];
        if ($dir === 'E') {
            $wE[$o] = false;
        } else {
            $wS[$o] = false;
        }
        if ($onOpen) {
            $onOpen($o, $dir, $i, $j);
        }
        $seen[$j] = true;
        $queue[] = $j;
        $expand();
    }
}

/**
 * 区画のレイアウト。$reserved：手作りの部屋などで上書きする矩形 [[x, z, w, d], ...]（2 階建ての棟・かごはここを避ける）。
 * $cellOk(lx, lz)：2 階建ての棟を置いてよいセルか（プールの貯水池側を避ける等）。
 * $override(&$st)：1 階の BFS の前に手作りの部屋を上書きする（locked に入れた辺は BFS で動かさない）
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
    $inReserved = function (int $lx, int $lz) use ($reserved): bool {
        foreach ($reserved as [$x, $z, $w, $d]) {
            if ($lx >= $x && $lx < $x + $w && $lz >= $z && $lz < $z + $d) {
                return true;
            }
        }
        return false;
    };
    $D = ['N' => [0, -1], 'S' => [0, 1], 'W' => [-1, 0], 'E' => [1, 0]];

    // ---- 1. BSP と葉の種類・天井高 ----
    $leaves = reg_bsp($rnd, $area, $P, 0, 0, $R, $R);
    $leafOf = array_fill(0, $N, 0);
    $type = [];
    $hgt = [];
    $cellH = [];
    $silent = [];
    $dead = [];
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
        if ($w * $d <= 6 && in_array($t, $P['roomy'], true) && $rnd(100) < $P['dead']) {
            $dead[$id] = true;     // 入口 1 つだけの行き止まりの小部屋
        }
        for ($zz = $z; $zz < $z + $d; $zz++) {
            for ($xx = $x; $xx < $x + $w; $xx++) {
                $leafOf[$xx + $zz * $R] = $id;
            }
        }
    }

    // 階段室（上り口 e → 1 段目 b → 2 段目 t → 2 階の踊り場 l）。2 階建ての棟と図書館の吹き抜け室で使う
    $stair = [];
    $landings = [];
    $entries = [];
    $skip = [];

    // ---- 1b. 無限図書館の吹き抜け室（3×4 の葉）：外周 1 マスの 1F と、その上の手すり付き側廊 2F（壁で囲まれた階段室で上がる）。
    //          中央の 1×2 マスは吹き抜けで、頭上に 3F〜8F の本棚の層（視覚だけ。three_world.js が描く）が積み重なる ----
    $atriums = [];
    $atVoid = [];
    if ($area === 'library') {
        $cands = [];
        foreach ($leaves as $id => [$x, $z, $w, $d]) {
            if (!(($w === 3 && $d === 4) || ($w === 4 && $d === 3))) {
                continue;
            }
            $ok = true;
            for ($zz = $z - 1; $zz <= $z + $d && $ok; $zz++) {
                for ($xx = $x - 1; $xx <= $x + $w && $ok; $xx++) {
                    if ($inReserved($xx, $zz)) {
                        $ok = false;
                    }
                }
            }
            if ($ok) {
                $cands[] = $id;
            }
        }
        foreach ($cands as $k => $id) {
            if (count($atriums) >= 4 || ($k > 0 && $rnd(100) >= 55)) {
                continue;   // 区画に 1〜4 室（候補があれば最低 1 室）
            }
            [$x, $z, $w, $d] = $leaves[$id];
            if ($w === 3) {
                $col = $x + ($rnd(2) ? 0 : 2);
                $dir = $rnd(2) ? 'S' : 'N';
                $line = [[$col, $z], [$col, $z + 1], [$col, $z + 2], [$col, $z + 3]];
                $voids = [[$x + 1, $z + 1], [$x + 1, $z + 2]];
            } else {
                $row = $z + ($rnd(2) ? 0 : 2);
                $dir = $rnd(2) ? 'E' : 'W';
                $line = [[$x, $row], [$x + 1, $row], [$x + 2, $row], [$x + 3, $row]];
                $voids = [[$x + 1, $z + 1], [$x + 2, $z + 1]];
            }
            if ($dir === 'N' || $dir === 'W') {
                $line = array_reverse($line);
            }
            [$e, $b, $t, $l] = array_map(fn($p) => $p[0] + $p[1] * $R, $line);
            $type[$id] = 'lib_atrium';
            $hgt[$id] = DECK_CEIL;
            $sid = 3000 + count($landings);
            $type[$sid] = 'shaft';
            $hgt[$sid] = SHAFT_H;
            $skip[$sid] = true;
            foreach ([$b, $t] as $c) {
                $leafOf[$c] = $sid;
                unset($cellH[$c]);
            }
            $stair[$b] = [$dir, 0];
            $stair[$t] = [$dir, 1];
            $landings[] = [$l, $t];
            $entries[] = [$e, $b];
            $vi = [];
            foreach ($voids as [$vx, $vz]) {
                $i = $vx + $vz * $R;
                $cellH[$i] = LIB_ATRIUM_TOP;
                $atVoid[$i] = count($atriums);
                $vi[] = $i;
            }
            unset($dead[$id]);
            $atriums[] = ['x' => $x, 'z' => $z, 'w' => $w, 'd' => $d, 'voids' => $vi, 'shaft' => [$b, $t]];
        }
    }

    // ---- 2. 2 階建ての棟（矩形。外周 1 マスは手作りの部屋や貯水池側にかからない）。図書館は吹き抜け室の側廊だけが 2 階 ----
    $block = null;
    for ($try = 0; $area !== 'library' && $try < 110 && $block === null; $try++) {
        $span = max(3, 10 - intdiv($try, 10));
        $w = ($try >= 75 ? 6 : 7) + $rnd($span);   // 狭い区画では最後に 6 マス四方も試す
        $d = ($try >= 75 ? 6 : 7) + $rnd($span);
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
        if ($ok) {
            $block = ['x' => $x, 'z' => $z, 'w' => $w, 'd' => $d];
        }
    }
    $inB = fn(int $lx, int $lz): bool => $block !== null && $lx >= $block['x'] && $lx < $block['x'] + $block['w']
        && $lz >= $block['z'] && $lz < $block['z'] + $block['d'];
    $special = ['atrium', 'stair', 'scale', 'cab', 'warehouse'];
    $plain = ['lobby' => 'room', 'hospital' => 'waiting', 'pool' => 'pool_big', 'library' => 'stacks'][$area] ?? 'room';
    if ($block !== null) {
        // 棟の中の 1 階は別の部屋として分け（棟の外周は壁＋出入口）、天井を 3.4m 以下にする
        for ($i = 0; $i < $N; $i++) {
            if (!$inB($i % $R, intdiv($i, $R))) {
                continue;
            }
            $id = $leafOf[$i];
            $nid = $id + 1000;
            if (!isset($type[$nid])) {
                $t = in_array($type[$id], $special, true) ? $plain : $type[$id];
                $type[$nid] = $t;
                $hgt[$nid] = min(reg_type_h($area, $t), DECK_CEIL);
                if (isset($dead[$id])) {
                    $dead[$nid] = true;
                }
                if (isset($silent[$id])) {
                    $silent[$nid] = true;
                }
            }
            $leafOf[$i] = $nid;
            unset($cellH[$i]);
        }
    }

    // ---- 3. 階段室（2 マス）：上り口 e → 1 段目 b → 2 段目 t → 2 階の踊り場 l。棟が広ければ 2 か所 ----
    if ($block !== null) {
        $want = $block['w'] * $block['d'] >= 140 ? 2 : 1;
        $taken = [];
        for ($try = 0; $try < 80 && count($landings) < $want; $try++) {
            $dir = ['N', 'S', 'W', 'E'][$rnd(4)];
            [$dx, $dz] = $D[$dir];
            $sx = $block['x'] + $rnd($block['w']);
            $sz = $block['z'] + $rnd($block['d']);
            $cells = [];
            for ($k = -1; $k <= 2; $k++) {
                $cx = $sx + $dx * $k;
                $cz = $sz + $dz * $k;
                if (!$inB($cx, $cz) || isset($taken[$cx + $cz * $R])) {
                    continue 2;
                }
                $cells[] = $cx + $cz * $R;
            }
            [$e, $b, $t, $l] = $cells;
            $sid = 3000 + count($landings);
            $type[$sid] = 'shaft';
            $hgt[$sid] = SHAFT_H;
            $skip[$sid] = true;
            foreach ([$b, $t] as $c) {
                $leafOf[$c] = $sid;
                unset($cellH[$c]);
            }
            $stair[$b] = [$dir, 0];
            $stair[$t] = [$dir, 1];
            $landings[] = [$l, $t];
            $entries[] = [$e, $b];
            foreach ($cells as $c) {
                for ($oz = -1; $oz <= 1; $oz++) {
                    for ($ox = -1; $ox <= 1; $ox++) {
                        $taken[$c + $ox + $oz * $R] = true;
                    }
                }
            }
        }
    }

    // ---- 4. エレベーター（Level 0 のみ。区画に 1 基）：部屋の北端のセルを 1×1 のかごにし、真下のセルの北の壁に扉 ----
    $spots = [];
    $cabI = -1;
    if ($area === 'lobby') {
        $cands = [];
        for ($i = $R; $i < $N - $R; $i++) {
            $lx = $i % $R;
            $lz = intdiv($i, $R);
            $id = $leafOf[$i];
            if (!in_array($type[$id], ['room', 'low', 'hall'], true) || $id >= 1000 || $inB($lx, $lz) || $inB($lx, $lz + 1)
                || $inReserved($lx, $lz) || $inReserved($lx, $lz + 1) || $leafOf[$i + $R] !== $id || $leafOf[$i - $R] === $id) {
                continue;
            }
            $cands[] = $i;
        }
        if ($cands) {
            $cabI = $cands[$rnd(count($cands))];
            $cid = 4000;
            $type[$cid] = 'cab';
            $hgt[$cid] = reg_type_h($area, 'cab');
            $leafOf[$cabI] = $cid;
            $skip[$cid] = true;
            $spots[$cabI + $R] = 'elevator';
            unset($dead[$leafOf[$cabI + $R]]);
        }
    }

    // ---- 5. 1 階の壁と出入口 ----
    [$wE, $wS, $deco] = reg_walls($leafOf, $type, $dead, $rnd, $area, $P, false, $skip);
    $locked = [];
    $lockCell = function (int $i) use (&$locked, $R, $N): void {
        $lx = $i % $R;
        $lz = intdiv($i, $R);
        foreach ([[$lx < $R - 1, $i + 1], [$lx > 0, $i - 1], [$lz < $R - 1, $i + $R], [$lz > 0, $i - $R]] as [$ok, $j]) {
            if ($ok) {
                [$o, $dir] = reg_edge($i, $j);
                $locked["$o:$dir"] = true;
            }
        }
    };
    foreach ($entries as [$e, $b]) {
        [$o, $dir] = reg_edge($e, $b);
        if ($dir === 'E') {
            $wE[$o] = false;
        } else {
            $wS[$o] = false;
        }
        unset($deco[$o][$dir]);
    }
    foreach ($stair as $i => $_) {
        $lockCell($i);
    }
    if ($cabI >= 0) {
        $wS[$cabI] = false;
        $deco[$cabI]['S'] = 'elev';
        $lockCell($cabI);
    }
    if ($area === 'library') {
        reg_stack_walls($wE, $wS, $leafOf, $type, $rnd);
    }

    // ---- 6. 柱・案内ライン ----
    $pillars = [];
    $guide = [];
    $leafBox = [];
    $areaOf = [];
    for ($i = 0; $i < $N; $i++) {
        $id = $leafOf[$i];
        $lx = $i % $R;
        $lz = intdiv($i, $R);
        $b = $leafBox[$id] ?? [$lx, $lz, $lx, $lz];
        $leafBox[$id] = [min($b[0], $lx), min($b[1], $lz), max($b[2], $lx), max($b[3], $lz)];
        $areaOf[$id] = ($areaOf[$id] ?? 0) + 1;
    }
    $noPillar = $spots;
    foreach ($entries as [$e, $b]) {
        $noPillar[$e] = true;
    }
    foreach ($leafBox as $id => [$x0, $z0, $x1, $z1]) {
        $t = $type[$id];
        $a = $areaOf[$id];
        $w = $x1 - $x0 + 1;
        $d = $z1 - $z0 + 1;
        $pp = match (true) {
            $area === 'lobby' && $t === 'hall' => 14,
            $area === 'lobby' && $t === 'room' && $a >= 16 => 5,
            $area === 'pool' && $t === 'pillar_hall' => 22,
            $area === 'hospital' && $t === 'hall' => 6,
            default => 0,
        };
        for ($zz = $z0; $zz <= $z1 && $pp > 0; $zz++) {
            for ($xx = $x0; $xx <= $x1; $xx++) {
                $i = $xx + $zz * $R;
                if ($leafOf[$i] === $id && !isset($noPillar[$i]) && $rnd(100) < $pp) {
                    $pillars[$i] = [90 + $rnd(4) * 15, $rnd(81) - 40, $rnd(81) - 40];
                }
            }
        }
        if ($area === 'lobby' && $t === 'hall' && $w >= 5 && $rnd(100) < 30) {
            // 部屋の中央の行に、端から端まで案内ライン（ラインの上は柱なし）
            $gz = $z0 + intdiv($d, 2);
            for ($xx = $x0; $xx <= $x1; $xx++) {
                $gi = $xx + $gz * $R;
                if ($leafOf[$gi] === $id) {
                    $guide[$gi] = ['axis' => 'x', 'dir' => 1, 'arrow' => ($xx - $x0) % 3 === 1];
                    unset($pillars[$gi]);
                }
            }
        }
    }

    // ---- 7. 2 階：棟の矩形を別の BSP で部屋と廊下に分ける（階段室の 2 マスは床が無い） ----
    $u = null;
    if ($block !== null && $landings) {
        ['x' => $bx, 'z' => $bz, 'w' => $bw, 'd' => $bd] = $block;
        $leafOf2 = array_fill(0, $N, -1);
        $type2 = [];
        $dead2 = [];
        foreach (reg_bsp($rnd, $area, $P, $bx, $bz, $bw, $bd) as $id => [$x, $z, $w, $d]) {
            $type2[$id] = reg_up_type($area, $rnd, $w, $d);
            if ($w * $d <= 6 && $type2[$id] !== 'corr' && $type2[$id] !== 'aisle' && $type2[$id] !== 'arch_corr' && $rnd(100) < $P['dead']) {
                $dead2[$id] = true;
            }
            for ($zz = $z; $zz < $z + $d; $zz++) {
                for ($xx = $x; $xx < $x + $w; $xx++) {
                    $leafOf2[$xx + $zz * $R] = $id;
                }
            }
        }
        foreach ($stair as $i => $_) {
            $leafOf2[$i] = -1;
        }
        foreach ($landings as [$l, $t]) {
            unset($dead2[$leafOf2[$l]]);
        }
        [$uE, $uS, $deco2] = reg_walls($leafOf2, $type2, $dead2, $rnd, $area, $P, true);
        if ($area === 'library') {
            reg_stack_walls($uE, $uS, $leafOf2, $type2, $rnd);
        }
        $locked2 = [];
        foreach ($landings as [$l, $t]) {
            [$o, $dir] = reg_edge($l, $t);
            if ($dir === 'E') {
                $uE[$o] = false;
            } else {
                $uS[$o] = false;
            }
            unset($deco2[$o][$dir]);
            $locked2["$o:$dir"] = true;
        }
        $valid2 = array_map(fn($id) => $id >= 0, $leafOf2);
        reg_bfs($uE, $uS, $valid2, $locked2, $rnd, $landings[0][0],
            function (int $o, string $dir, int $i, int $j) use (&$deco2, $area, $rnd, $type2, $leafOf2): void {
                $k = reg_deco($area, $rnd, $type2[$leafOf2[$i]], $type2[$leafOf2[$j]], true);
                if ($k !== null) {
                    $deco2[$o][$dir] = $k;
                }
            });
        $first2 = [];
        foreach ($leafOf2 as $i => $id) {
            if ($id >= 0 && !isset($first2[$id])) {
                $first2[$id] = $i;
            }
        }
        $u = ['leafOf' => $leafOf2, 'type' => $type2, 'wE' => $uE, 'wS' => $uS, 'deco' => $deco2, 'dead' => $dead2,
              'first' => $first2, 'landing' => array_column($landings, 0)];
    } elseif ($atriums) {
        // 図書館の側廊 2F：吹き抜け室ごとに外周のマス（階段室の 2 マスを除く）が 1 つの葉 'gallery'。
        // 吹き抜けの側は壁なし（手すり。void で区別）、室の外・階段室の側は壁、踊り場と階段室の 2 段目の間だけ開ける
        $leafOf2 = array_fill(0, $N, -1);
        $type2 = [];
        $void2 = [];
        foreach ($atriums as $n => $A) {
            $type2[$n] = 'gallery';
            for ($zz = $A['z']; $zz < $A['z'] + $A['d']; $zz++) {
                for ($xx = $A['x']; $xx < $A['x'] + $A['w']; $xx++) {
                    $i = $xx + $zz * $R;
                    if (in_array($i, $A['voids'], true)) {
                        $void2[$i] = $n;
                    } elseif (!in_array($i, $A['shaft'], true)) {
                        $leafOf2[$i] = $n;
                    }
                }
            }
        }
        $open2 = fn(int $a, int $b): bool => $leafOf2[$a] >= 0
            ? ($leafOf2[$a] === $leafOf2[$b] || ($void2[$b] ?? -1) === $leafOf2[$a])
            : ($leafOf2[$b] >= 0 && ($void2[$a] ?? -1) === $leafOf2[$b]);
        $uE = array_fill(0, $N, true);
        $uS = array_fill(0, $N, true);
        for ($i = 0; $i < $N; $i++) {
            if ($i % $R < $R - 1) {
                $uE[$i] = !$open2($i, $i + 1);
            }
            if (intdiv($i, $R) < $R - 1) {
                $uS[$i] = !$open2($i, $i + $R);
            }
        }
        foreach ($landings as [$l, $t]) {
            [$o, $dir] = reg_edge($l, $t);
            if ($dir === 'E') {
                $uE[$o] = false;
            } else {
                $uS[$o] = false;
            }
        }
        $first2 = [];
        foreach ($leafOf2 as $i => $id) {
            if ($id >= 0 && !isset($first2[$id])) {
                $first2[$id] = $i;
            }
        }
        $u = ['leafOf' => $leafOf2, 'type' => $type2, 'wE' => $uE, 'wS' => $uS, 'deco' => [], 'dead' => [],
              'first' => $first2, 'landing' => array_column($landings, 0), 'void' => $void2];
    }

    $st2 = ['leafOf' => $leafOf, 'type' => $type, 'h' => $hgt, 'cellH' => $cellH, 'wE' => $wE, 'wS' => $wS, 'deco' => $deco,
            'pillars' => $pillars, 'guide' => $guide, 'spots' => $spots, 'silent' => $silent, 'tut' => [], 'locked' => $locked,
            'dead' => $dead, 'stair' => $stair, 'entries' => array_column($entries, 0), 'block' => $block, 'u' => $u, 'nextId' => 5000,
            'atriums' => $atriums, 'atVoid' => $atVoid];
    // ---- 8. 手作りの部屋の上書き ----
    if ($override) {
        $override($st2);
    }

    // ---- 9. 1 階を BFS でたどり、届かないセルがあれば壁を抜いて必ずつなぐ ----
    $types1 = $st2['type'];
    $leaf1 = $st2['leafOf'];
    $deco1 = &$st2['deco'];
    reg_bfs($st2['wE'], $st2['wS'], array_fill(0, $N, true), $st2['locked'], $rnd, REG_PORTS[0],
        function (int $o, string $dir, int $i, int $j) use (&$deco1, $area, $rnd, $types1, $leaf1): void {
            $k = reg_deco($area, $rnd, $types1[$leaf1[$i]], $types1[$leaf1[$j]], false);
            if ($k !== null) {
                $deco1[$o][$dir] = $k;
            }
        });
    unset($deco1);
    $first = [];
    foreach ($st2['leafOf'] as $i => $id) {
        if (!isset($first[$id])) {
            $first[$id] = $i;
        }
    }
    $st2['first'] = $first;
    return $st2;
}

/**
 * 区画の境目の辺が開いているか（エリア共通。vertical：x = line の縦線）。
 * 開くのは区画内の位置が 4 の倍数 + 1 の辺だけ（固定の接続口 5, 17 を含む）なので、開口が隣り合って広い口にならない
 */
function reg_boundary_open(int $seed, string $area, bool $vertical, int $line, int $pos, int $ox, int $oz): bool
{
    $local = pos_mod($pos + ($vertical ? $oz : $ox), REG_R);
    if (in_array($local, REG_PORTS, true)) {
        return true;
    }
    return $local % 4 === 1 && coord_hash($seed, $line * 2 + ($vertical ? 1 : 0) + 7919, $pos + 3571, 404 + strlen($area)) % 100 < 35;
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
 * 2 階のデータ（セルの JSON の up）。棟の外は null。
 * - 階段室のセル：{kind: 'shaft', floorH, cap}。cap：1 階の壁を 2 階の床の高さで止める辺（2 段目の、踊り場の側）
 * - 2 階の床のセル：1 階のセルと同じ形の完全なセルデータ（kind: 'floor'。壁・出入口・置き物・照明）。
 *   クライアントは同じ描画関数で作って 2 階の床の高さへ持ち上げる
 */
function reg_up_cell(array $L, int $i, int $lx, int $lz, string $area, int $gx, int $gz, int $h): ?array
{
    if (isset($L['stair'][$i])) {
        [$dir, $part] = $L['stair'][$i];
        return ['kind' => 'shaft', 'floorH' => FLOOR_H, 'cap' => (object)($part === 1 ? [$dir => true] : [])];
    }
    $U = $L['u'] ?? null;
    if ($U === null || $U['leafOf'][$i] < 0) {
        return null;
    }
    $R = REG_R;
    $id = $U['leafOf'][$i];
    $t = $U['type'][$id];
    $walls = [
        'N' => $lz === 0 || $U['wS'][$i - $R],
        'S' => $lz === $R - 1 || $U['wS'][$i],
        'W' => $lx === 0 || $U['wE'][$i - 1],
        'E' => $lx === $R - 1 || $U['wE'][$i],
    ];
    $edges = array_filter($U['deco'][$i] ?? [], fn($k, $d) => !$walls[$d], ARRAY_FILTER_USE_BOTH);
    $wallDirs = array_keys(array_filter($walls));
    $anyWall = (bool)$wallDirs;
    $corner = ($walls['N'] || $walls['S']) && ($walls['W'] || $walls['E']);
    $dead = isset($U['dead'][$id]);
    $first = ($U['first'][$id] ?? -1) === $i;
    $landing = in_array($i, $U['landing'], true);
    $r = $h % 100;
    $p = null;
    if (!$landing) {
        switch ($area) {
            case 'hospital':
                if ($t === 'corr') {
                    $p = $anyWall ? ($r < 16 ? 'painting' : ($r < 22 ? 'board' : ($r < 27 ? 'bench_long' : null))) : ($r < 10 ? 'open_book' : null);
                } elseif ($t === 'ward') {
                    $p = $anyWall ? ($r < 55 ? 'bed_med' : ($r < 75 ? 'iv_stand' : ($r < 82 ? 'cabinet' : null))) : ($r < 20 ? 'iv_stand' : null);
                } elseif ($t === 'exam') {
                    $p = $anyWall ? ($r < 28 ? 'bed_med' : ($r < 46 ? 'desk_monitor' : ($r < 60 ? 'cabinet' : ($r < 72 ? 'iv_stand' : ($r < 80 ? 'board' : null))))) : null;
                } elseif ($first && $anyWall) {
                    $p = 'reception';
                } else {
                    $p = !$anyWall ? ($r < 26 ? 'bench_long' : null)
                        : ($r < 12 ? 'board' : ($corner && $r < 22 ? 'plant' : ($r < 30 ? 'bench_long' : ($r < 44 ? 'painting' : null))));
                }
                break;
            case 'library':
                if ($t === 'gallery') {
                    // 吹き抜けを見下ろす側廊：外側の壁は本棚（3D の棚）。ところどころ額縁と開いたままの本
                    $p = $anyWall ? ($r < 14 ? 'painting' : ($r < 24 ? 'open_book' : null)) : null;
                } elseif ($t === 'aisle') {
                    $p = $anyWall ? ($r < 14 ? 'shelf_book' : ($r < 28 ? 'painting' : null)) : ($r < 12 ? 'open_book' : null);
                } elseif ($t === 'reading') {
                    $p = $anyWall ? ($r < 22 ? 'shelf_book' : ($r < 36 ? 'painting' : null)) : ($r < 22 ? 'reading_desk' : ($r < 36 ? 'open_book' : ($r < 42 ? 'chair' : null)));
                } else {
                    $p = $anyWall ? ($r < 30 ? 'shelf_book' : ($r < 44 ? 'painting' : null)) : ($r < 14 ? 'open_book' : ($r < 20 ? 'chair' : null));
                }
                break;
            case 'pool':
                // プール側の 2 階（更衣室・観覧席の廊下）。ビジュアル API の写真は置かない
                if ($t === 'locker') {
                    $p = $anyWall ? ($r < 40 ? 'cabinet' : ($r < 52 ? 'bench_long' : null)) : null;
                } elseif ($t === 'gallery') {
                    $p = !$anyWall ? ($r < 18 ? 'bench_long' : null) : ($corner && $r < 20 ? 'plant' : ($r < 30 ? 'chair' : ($r < 38 ? 'bench_long' : null)));
                } else {
                    $p = $anyWall && $r < 8 ? 'plant' : null;
                }
                break;
            default:
                if ($t === 'corr') {
                    $p = $anyWall ? ($r < 22 ? 'painting' : ($r < 26 ? 'cabinet' : null)) : ($r < 8 ? 'open_book' : null);
                } elseif ($dead) {
                    $p = $anyWall ? ($r < 40 ? 'painting' : ($r < 54 ? 'sofa' : ($r < 66 ? 'cabinet' : ($r < 76 ? 'plant' : ($r < 84 ? 'desk' : ($r < 92 ? 'board' : 'chair'))))))
                        : ($r < 12 ? 'chair' : ($r < 26 ? 'open_book' : null));
                } elseif ($anyWall) {
                    $p = $corner && $r < 8 ? 'plant' : ($r < 18 ? 'sofa' : ($r < 26 ? 'cabinet' : ($r < 32 ? 'desk' : ($r < 46 ? 'painting'
                        : ($t === 'low' && $r < 52 ? 'bed' : ($r < 57 ? 'board' : null))))));
                } else {
                    $p = $r < 8 ? 'chair' : ($r < 18 ? 'open_book' : null);
                }
        }
    }
    $noVisual = !vis_props_allowed($area, false, false);
    $props = $p === null ? [] : [$p];
    // 図書館の側廊：吹き抜けに面した辺（壁なし）に手すり
    $rail = [];
    if (isset($U['void'])) {
        foreach (['N' => -$R, 'S' => $R, 'W' => -1, 'E' => 1] as $dir => $off) {
            if (!$walls[$dir] && isset($U['void'][$i + $off])) {
                $rail[$dir] = true;
            }
        }
    }
    if ($noVisual) {
        $props = vis_strip($props);
    }
    $hk = $h >> 8;
    return [
        'kind'      => 'floor',
        'floorH'    => FLOOR_H,
        'gx'        => $gx,
        'gz'        => $gz,
        'area'      => $area,
        'biome'     => $area,
        'outdoor'   => false,
        'wallH'     => UP_H,
        'water'     => false,
        'zone'      => $t,
        'fogTop'    => false,
        'noVisual'  => $noVisual,
        'isRoom'    => !in_array($t, ['corr', 'aisle', 'arch_corr'], true),
        'pillar'    => null,
        'headers'   => [],
        'guide'     => null,
        'walls'     => $walls,
        'steps'     => (object)[],
        'edges'     => (object)$edges,
        'rail'      => (object)$rail,
        'silent'    => false,
        'props'     => $props,
        'interact'  => null,
        'lightBad'  => $hk % 13 === 0,
        'lightOff'  => $area === 'hospital' ? $hk % 9 === 0 : ($area === 'library' ? $hk % 5 === 0 : false),
    ];
}
