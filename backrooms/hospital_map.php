<?php
declare(strict_types=1);

/**
 * 歪な病院（hospital）：固定の建築骨格を持つ有限マップ。東西の翼は x = 1.7m（セル gx = 0 の中心）を軸に完全な鏡面対称
 * （セル gx ⇔ -gx、x[cm] ⇔ 340 - x）。東の翼と中央を定義し、西の翼は鏡に映して作る。
 *
 * 1F：中央のロビー（エレベーターのかご (0,-1) の南）→ 東西の待合室（赤 LED 000 の暗い受付・ベンチ・翼のエレベーター）→
 *     診察室・病室、双子のアトリウム（3×4・天窓 25.2m）、80 床の過密ベッドホール（中央で両翼の病棟が融合した 7×5・天井 10.8m）
 * 2F：アトリウムの L 字の回廊（東側の階段で 1F から上がる）
 * 3F：回廊の西の壁のくぼみ（ニッチ）を 90° 重力で登った先の踊り場 L3（床 7.2m）。L3 の西の壁は「扉の上を歩く廊下」の床（90°）。
 *     廊下の南側は床が抜けた縦穴（落ちたら別エリア）。壁の 6 枚の扉のうち 1 枚が正解（ホールへ抜けるトンネル）、2〜3 枚が落とし穴、残りは浅い物入れ。
 *     トンネルの中で重力が 180° に回り、ホールの天井（10.8m）へ。天井の溝（幅 1.8m）は Space で跳び越える。南の壁を伝って床へ戻れる
 *
 * 当たり判定・描画・重力の切り替えは、セルごとに分けた箱のリスト（cm）で渡す：
 *   hbox（回転重力中の当たり判定）・hr（描画する箱と物）・hz（重力の切り替えゾーン）・hw（落下ワープのゾーン）・hd（扉）
 */
const HOSP_CS = 340;
const HOSP_F3 = 720;          // 3F の床
const HOSP_TOP3 = 1080;       // 3F の天井＝扉の廊下の天井＝ベッドホールの天井
const HOSP_ATR_TOP = 2520;    // アトリウムの天窓
const HOSP_LAYER_BASE = 1080; // 4F の床（以降 360 ごとに 5F・6F・7F）
const HOSP_LAYER_STEP = 360;
const HOSP_LAYERS = 4;
const HOSP_GALLERY_CEIL = 340;
// ニッチ（2F の回廊の西の壁のくぼみ。ここを 90° 重力で登る）
const HOSP_NICHE = [1840, 360, 2120, 2040, 720, 2300];
// 扉の廊下（東の翼。面 x = 1700、廊下は gz 7..9）
const HOSP_DFACE = 1700;
const HOSP_DOOR_W = 124;
const HOSP_DOOR_Y0 = 760;
const HOSP_DOOR_Y1 = 970;

function hosp_rng(int $seed): Closure
{
    $s = (coord_hash($seed, 4441, 59, 313) | 1) & 0xffffffff;
    return function (int $n) use (&$s): int {
        $s ^= ($s << 13) & 0xffffffff;
        $s ^= $s >> 17;
        $s ^= ($s << 5) & 0xffffffff;
        $s &= 0xffffffff;
        return $n > 0 ? $s % $n : 0;
    };
}

/** 鏡像：x[cm]・箱・向き */
function hosp_mx(float $x): float
{
    return HOSP_CS - $x;
}
function hosp_mbox(array $b): array
{
    return [hosp_mx($b[3]), $b[1], $b[2], hosp_mx($b[0]), $b[4], $b[5]];
}
const HOSP_MDIR = ['E' => 'W', 'W' => 'E', 'N' => 'N', 'S' => 'S'];

/** roll（z 軸まわり）→ yaw（y 軸まわり）で回した物の、原点まわりの頂点の範囲 */
function hosp_rot_extent(float $w, float $d, float $h, float $ry, float $roll): array
{
    $cy = cos($ry); $sy = sin($ry); $cr = cos($roll); $sr = sin($roll);
    $lo = [INF, INF, INF];
    $hi = [-INF, -INF, -INF];
    foreach ([-$w / 2, $w / 2] as $x) {
        foreach ([0, $h] as $y) {
            foreach ([-$d / 2, $d / 2] as $z) {
                // Ry
                $x1 = $x * $cy + $z * $sy;
                $z1 = -$x * $sy + $z * $cy;
                // Rz
                $x2 = $x1 * $cr - $y * $sr;
                $y2 = $x1 * $sr + $y * $cr;
                foreach ([$x2, $y2, $z1] as $k => $v) {
                    $lo[$k] = min($lo[$k], $v);
                    $hi[$k] = max($hi[$k], $v);
                }
            }
        }
    }
    return [$lo, $hi];
}

// 物の大きさ（cm）：幅・奥行き・高さ（three_world.js の FD と同じ）
const HOSP_DIM = [
    'bed' => [100, 200, 60], 'desk' => [120, 70, 72], 'chair' => [44, 50, 82], 'cabinet' => [90, 45, 180],
    'plant' => [55, 55, 120], 'bench' => [210, 50, 82], 'iv' => [50, 50, 190], 'sofa' => [190, 85, 85],
];

function hosp_map(int $seed): array
{
    static $memo = [];
    if (isset($memo[$seed])) {
        return $memo[$seed];
    }
    if (count($memo) > 8) {
        $memo = [];
    }
    return $memo[$seed] = hosp_build($seed);
}

function hosp_build(int $seed): array
{
    $rnd = hosp_rng($seed);
    $frand = fn(): float => $rnd(1000000) / 1000000;
    $M = ['cells' => [], 'open' => [], 'up' => [], 'stair' => [], 'rooms' => [], 'doors' => [],
        'box' => [], 'render' => [], 'zones' => [], 'warps' => [], 'grav' => [], 'frames' => 0, 'beds' => ['floor' => 0, 'ceil' => 0]];

    // ---- 部屋（東の翼と中央。東の翼は鏡に映して西にも作る） ----
    // [名前, x, z, w, d, 天井高, 種類, 鏡に映すか]
    $rooms = [
        ['lobby', -1, 0, 3, 3, 360, 'lobby', false],
        ['corrC', 0, 3, 1, 2, 300, 'corr', false],
        ['hall', -3, 5, 7, 5, HOSP_TOP3, 'hall', false],
        ['corrL', 2, 1, 1, 1, 300, 'corr', true],
        ['wait', 3, 0, 4, 4, 360, 'waiting', true],
        ['exam', 7, 0, 2, 2, 340, 'exam', true],
        ['ward', 7, 2, 2, 2, 340, 'ward', true],
        ['corrA', 6, 4, 1, 1, 300, 'corr', true],
        ['atr', 6, 5, 3, 4, HOSP_ATR_TOP, 'atrium', true],
        ['corrH', 4, 5, 2, 1, 300, 'corr', true],
    ];
    $addRoom = function (string $name, int $x, int $z, int $w, int $d, int $h, string $kind, string $side) use (&$M): void {
        $id = count($M['rooms']);
        $M['rooms'][] = ['name' => $name, 'x' => $x, 'z' => $z, 'w' => $w, 'd' => $d, 'h' => $h, 'kind' => $kind, 'side' => $side];
        for ($zz = $z; $zz < $z + $d; $zz++) {
            for ($xx = $x; $xx < $x + $w; $xx++) {
                $M['cells']["$xx,$zz"] = ['room' => $id, 'kind' => $kind, 'h' => $h, 'hv' => false];
                if ($xx > $x) {
                    $M['open']["$xx,$zz"]['W'] = true;
                    $M['open'][($xx - 1) . ",$zz"]['E'] = true;
                }
                if ($zz > $z) {
                    $M['open']["$xx,$zz"]['N'] = true;
                    $M['open']["$xx," . ($zz - 1)]['S'] = true;
                }
            }
        }
    };
    foreach ($rooms as [$name, $x, $z, $w, $d, $h, $kind, $mir]) {
        $addRoom($name, $x, $z, $w, $d, $h, $kind, $mir ? 'E' : 'C');
        if ($mir) {
            $addRoom($name, -($x + $w - 1), $z, $w, $d, $h, $kind, 'W');
        }
    }
    // 出入口（幅 1 マス）
    $door = function (int $x, int $z, string $dir) use (&$M): void {
        [$dx, $dz, $o] = ['E' => [1, 0, 'W'], 'W' => [-1, 0, 'E'], 'S' => [0, 1, 'N'], 'N' => [0, -1, 'S']][$dir];
        $M['open']["$x,$z"][$dir] = true;
        $M['open'][($x + $dx) . ',' . ($z + $dz)][$o] = true;
        $M['doors']["$x,$z"] = true;
        $M['doors'][($x + $dx) . ',' . ($z + $dz)] = true;
    };
    $door(0, 2, 'S');
    $door(0, 4, 'S');
    $M['open']['0,0']['N'] = true;   // エレベーターのかご (0,-1)（扉はかごの側が描く）
    foreach ([[1, 1, 'E'], [2, 1, 'E'], [6, 0, 'E'], [6, 2, 'E'], [6, 3, 'S'], [6, 4, 'S'], [6, 5, 'W'], [4, 5, 'W']] as [$x, $z, $dir]) {
        $door($x, $z, $dir);
        $door(-$x, $z, HOSP_MDIR[$dir]);
    }
    // アトリウム：回廊の下（1 列目・西の列）は天井 3.4m、吹き抜け・階段は天窓まで
    foreach ([1, -1] as $sg) {
        for ($r = 0; $r < 4; $r++) {
            for ($col = 0; $col < 3; $col++) {
                $key = ($sg * (6 + $col)) . ',' . (5 + $r);
                $M['cells'][$key]['h'] = ($r === 0 || $col === 0) ? HOSP_GALLERY_CEIL : HOSP_ATR_TOP;
            }
        }
        // 階段（東端の列、北へ上る）と 2F の回廊
        $M['stair'][($sg * 8) . ',7'] = ['N', 0];
        $M['stair'][($sg * 8) . ',6'] = ['N', 1];
    }
    // 3F の構造だけがあるマス（1F・2F には入れない。描画と当たり判定は hbox / hr）
    foreach ([[5, 6], [4, 6], [4, 7], [4, 8], [4, 9], [5, 7], [5, 8], [5, 9]] as [$x, $z]) {
        foreach ([$x, -$x] as $xx) {
            $M['cells']["$xx,$z"] = ['room' => -1, 'kind' => 'void', 'h' => HOSP_TOP3, 'hv' => true];
        }
    }

    // ---- プレイごとのランダム要素 ----
    // 部屋単位のオブジェクト重力（左右の翼で鏡に映した向き：東 90° ⇔ 西 270°）。ロビー（中央）は 0° か 180°
    $M['grav']['lobby'] = $rnd(3) === 0 ? 180 : 0;
    foreach (['exam', 'ward'] as $nm) {
        $M['grav'][$nm] = [0, 90, 180, 270][$rnd(4)];
    }
    // 扉の廊下の 6 枚：正解 1 枚、落とし穴 2〜3 枚、残りは浅い物入れ（左右の翼で同じ並び）
    $kinds = array_fill(0, 6, 'closet');
    $exit = $rnd(6);
    $kinds[$exit] = 'exit';
    $rest = array_values(array_diff(range(0, 5), [$exit]));
    for ($i = count($rest) - 1; $i > 0; $i--) {
        $j = $rnd($i + 1);
        [$rest[$i], $rest[$j]] = [$rest[$j], $rest[$i]];
    }
    foreach (array_slice($rest, 0, 2 + $rnd(2)) as $t) {
        $kinds[$t] = 'trap';
    }
    $M['doorKinds'] = $kinds;

    // ---- 描画・当たり判定の箱（東の翼で作って鏡に映す） ----
    $E = ['box' => [], 'render' => [], 'zones' => [], 'warps' => [], 'hd' => []];
    $C = ['box' => [], 'render' => [], 'zones' => [], 'warps' => [], 'hd' => []];   // 中央（自分で対になる物を置く）
    $solid = function (array &$S, array $b, ?string $mat, bool $col = true, array $extra = []) {
        if ($mat !== null) {
            $S['render'][] = ['t' => 'box', 'm' => $mat, 'b' => $b] + $extra;
        }
        if ($col) {
            $S['box'][] = ['b' => $b] + $extra;
        }
    };
    [$nx0, $ny0, $nz0, $nx1, $ny1, $nz1] = HOSP_NICHE;
    $F3 = HOSP_F3;
    $T3 = HOSP_TOP3;
    $DF = HOSP_DFACE;
    // ニッチ（くぼみ）：奥の壁 x = 1840、床 = 2F の床（360）。上は L3 の床の穴
    $solid($E, [1700, 0, 2040, $nx0, $F3, 2380], 'wall');                     // くぼみの奥の壁の塊（上面が L3 の床）
    $solid($E, [$nx0, 0, 2040, $nx1 - 8, $F3, $nz0], 'wall');                  // くぼみの北の塊
    $solid($E, [$nx0, 0, $nz1, $nx1 - 8, $F3, 2380], 'wall');                  // くぼみの南の塊
    $solid($E, [$nx0, 300, $nz0, $nx1, $ny0, $nz1], 'floor');                  // くぼみの床
    $E['render'][] = ['t' => 'box', 'm' => 'floor', 'b' => [$nx0, $ny0, $nz0, $nx0 + 1, $F3, $nz1]];   // 奥の壁に貼った床材（登る面の目印）
    $E['render'][] = ['t' => 'box', 'm' => 'floor', 'b' => [1700, $F3, 2040, $nx0, $F3 + 1, 2380]];
    $E['render'][] = ['t' => 'box', 'm' => 'floor', 'b' => [$nx0, $F3, 2040, $nx1 - 8, $F3 + 1, $nz0]];
    $E['render'][] = ['t' => 'box', 'm' => 'floor', 'b' => [$nx0, $F3, $nz1, $nx1 - 8, $F3 + 1, 2380]];
    // L3（3F の踊り場）：北の壁・アトリウム側の壁・天井・南の手すり
    $solid($E, [1700, $F3, 2040, 2040, $T3, 2052], 'wall');
    $solid($E, [2028, $F3, 2040, 2040, $T3, 2380], 'wall');
    $solid($E, [1700, $T3, 2040, 2040, $T3 + 40, 2380], 'ceil');
    $solid($E, [1700, $F3 + 96, 2374, 2040, $F3 + 104, 2386], 'rail');
    foreach ([1720, 1870, 2020] as $px) {
        $solid($E, [$px - 3, $F3, 2377, $px + 3, $F3 + 100, 2383], 'rail');
    }
    $E['render'][] = ['t' => 'light', 'p' => [1870, $T3 - 4, 2210], 'k' => 0.55, 'panel' => [110, 45]];
    // 扉の廊下の床（= 面 x = 1700、y 720..1080）：扉の穴を空けて組む。扉の板は閉じている間だけ当たる
    $doorZ = [];
    for ($k = 0; $k < 3; $k++) {
        $z0 = (7 + $k) * HOSP_CS;
        $doorZ[] = $z0 + 88;
        $doorZ[] = $z0 + 252;
    }
    $solid($E, [$DF - 20, $F3, 2040, $DF, $T3, 2380], 'wall');                  // L3 の西の壁（ここへ歩いて行くと 90°）
    $solid($E, [$DF - 20, $F3, 2380, $DF, HOSP_DOOR_Y0, 3400], 'wall');
    $solid($E, [$DF - 20, HOSP_DOOR_Y1, 2380, $DF, $T3, 3400], 'wall');
    $zs = 2380;
    foreach ($doorZ as $zc) {
        $solid($E, [$DF - 20, HOSP_DOOR_Y0, $zs, $DF, HOSP_DOOR_Y1, $zc - HOSP_DOOR_W / 2], 'wall');
        $zs = $zc + HOSP_DOOR_W / 2;
    }
    $solid($E, [$DF - 20, HOSP_DOOR_Y0, $zs, $DF, HOSP_DOOR_Y1, 3400], 'wall');
    $solid($E, [$DF, $T3, 2380, 2040, $T3 + 40, 3400], 'ceil');                 // 廊下の天井（90° では右の壁）
    $solid($E, [$DF, $F3 - 40, 3380, 2040, $T3, 3400], 'wall');                 // 南の突き当たり
    $solid($E, [2020, -640, 2380, 2040, $T3, 3400], 'wall');                    // 東（アトリウムの壁の裏）：90° では天井
    foreach ([2550, 2890, 3230] as $lz) {
        $E['render'][] = ['t' => 'light', 'p' => [1870, $T3 - 4, $lz], 'k' => 0.4, 'panel' => [45, 110], 'bad' => $lz === 2890];
    }
    // 縦穴（廊下の床が抜けた下。落ちたら別エリア）
    $solid($E, [1360, -640, 2380, 2020, -600, 3380], 'black');
    $solid($E, [1360, -600, 2370, 2020, $F3, 2380], 'pit');
    $solid($E, [1360, -600, 3380, 2020, $F3, 3400], 'pit');
    $solid($E, [1360, -600, 2380, 1380, $F3 - 20, 3380], 'pit');                // 西（ホールの東の壁の裏）
    $solid($E, [1380, $F3 - 20, 2380, $DF - 20, $F3 + 20, 3380], 'wall');       // 物入れ・トンネルの下の塊（縦穴の天井）
    $E['warps'][] = [1360, -650, 2380, 2040, $F3 - 30, 3400];
    // 扉の裏：物入れ（深さ 40cm）・落とし穴（真っ暗）・正解のトンネル（ホールの東の壁へ抜ける）
    foreach ($doorZ as $i => $zc) {
        $kind = $kinds[$i];
        $za = $zc - HOSP_DOOR_W / 2;
        $zb = $zc + HOSP_DOOR_W / 2;
        $y0 = HOSP_DOOR_Y0;
        $y1 = HOSP_DOOR_Y1;
        $back = $kind === 'closet' ? $DF - 60 : ($kind === 'trap' ? $DF - 300 : 1360);
        $mat = $kind === 'trap' ? 'black' : ($kind === 'exit' ? 'wall' : 'dim');
        $solid($E, [$back, $y0 - 20, $za - 20, $DF - 20, $y0, $zb + 20], $mat);
        $solid($E, [$back, $y1, $za - 20, $DF - 20, $y1 + 20, $zb + 20], $mat);
        $solid($E, [$back, $y0, $za - 20, $DF - 20, $y1, $za], $mat);
        $solid($E, [$back, $y0, $zb, $DF - 20, $y1, $zb + 20], $mat);
        if ($kind !== 'exit') {
            $solid($E, [$back - 20, $y0 - 20, $za - 20, $back, $y1 + 20, $zb + 20], $mat);
        }
        if ($kind === 'trap') {
            $E['warps'][] = [$back - 30, $y0 - 10, $za - 10, $DF - 38, $y1 + 10, $zb + 10];
        }
        if ($kind === 'exit') {
            // トンネルの中で重力が 180°（天井が床）に回る
            $E['zones'][] = ['b' => [1385, $y0 - 10, $za - 10, 1560, $y1 + 10, $zb + 10], 'from' => [1, 0, 0], 'up' => [0, -1, 0]];
            $E['render'][] = ['t' => 'light', 'p' => [1450, $y1 - 4, $zc], 'k' => 0.25, 'panel' => [40, 40]];
            $E['exitZ'] = $zc;
        }
        $E['hd'][] = ['i' => $i, 'kind' => $kind, 'p' => [$DF - 10, ($y0 + $y1) / 2, $zc], 'n' => [1, 0, 0], 'w' => HOSP_DOOR_W, 'h' => $y1 - $y0];
        $E['box'][] = ['b' => [$DF - 14, $y0, $za, $DF - 6, $y1, $zb], 'door' => $i];
    }
    // ホールの天井（10.8m）：東の帯（着地）・溝（幅 1.8m、落ちたら別エリア）・ベッドの天井
    $solid($E, [1020, $T3, 1700, 1352, $T3 + 40, 3400], 'ceil');
    $solid($E, [840, $T3 + 600, 1700, 1020, $T3 + 640, 3400], 'black');
    $solid($E, [820, $T3, 1700, 840, $T3 + 600, 3400], 'dark');
    $solid($E, [1020, $T3 + 40, 1700, 1040, $T3 + 600, 3400], 'dark');
    $E['warps'][] = [840, $T3 + 260, 1700, 1020, $T3 + 640, 3400];
    foreach ([2040, 2720] as $lz) {
        $E['render'][] = ['t' => 'light', 'p' => [1190, $T3 - 4, $lz], 'k' => 0.7, 'panel' => [45, 120]];
    }
    // 重力の切り替え（from：今の目標の上方向、up：新しい上方向、move：その向きへ歩いているときだけ）
    $E['zones'][] = ['b' => [2040, 350, $nz0 + 30, 2104, 440, $nz1 - 30], 'from' => [0, 1, 0], 'up' => [1, 0, 0], 'move' => [-1, 0, 0], 'snapZ' => ($nz0 + $nz1) / 2];
    $E['zones'][] = ['b' => [$nx0 - 5, 350, $nz0, $nx0 + 60, 445, $nz1], 'from' => [1, 0, 0], 'up' => [0, 1, 0], 'move' => [0, -1, 0]];
    $E['zones'][] = ['b' => [2035, 350, 1700, 2110, 445, 3060], 'from' => [1, 0, 0], 'up' => [0, 1, 0], 'move' => [0, -1, 0]];
    $E['zones'][] = ['b' => [2035, 740, 1700, 2400, 2600, 3060], 'from' => [1, 0, 0], 'up' => [0, 1, 0]];   // アトリウムの壁を登りすぎたら落とす
    $E['zones'][] = ['b' => [$DF + 75, $F3 - 15, $nz0 - 20, $nx0 - 6, $F3 + 180, $nz1 + 20], 'from' => [1, 0, 0], 'up' => [0, 1, 0]];   // D の面（x = DF）とは重ねない
    $E['zones'][] = ['b' => [$nx0 + 5, 520, $nz0, $nx1 - 10, $F3 - 8, $nz1], 'from' => [0, 1, 0], 'up' => [1, 0, 0]];
    $E['zones'][] = ['b' => [$DF, $F3 - 5, 2050, $DF + 70, $F3 + 100, 2370], 'from' => [0, 1, 0], 'up' => [1, 0, 0], 'move' => [-1, 0, 0]];
    $E['zones'][] = ['b' => [$DF - 5, $F3 - 5, 2050, $DF + 60, $F3 + 70, 2370], 'from' => [1, 0, 0], 'up' => [0, 1, 0], 'move' => [0, -1, 0]];

    // ---- 中央：ベッドホール（床 40 床＋天井 40 床）・ホールの天井の中央部分・南の壁の重力 ----
    $solid($C, [-500, $T3, 1700, 840, $T3 + 40, 3400], 'ceil');
    $C['zones'][] = ['b' => [-1020, 860, 3330, 1360, $T3 + 5, 3400], 'from' => [0, -1, 0], 'up' => [0, 0, -1], 'move' => [0, 0, 1]];
    $C['zones'][] = ['b' => [-1020, -5, 3325, 1360, 85, 3400], 'from' => [0, 0, -1], 'up' => [0, 1, 0], 'move' => [0, -1, 0]];
    $beds = hosp_beds($rnd, $frand);
    foreach ($beds as [$x, $z, $ry, $ceil]) {
        $y = $ceil ? $T3 : 0;
        $roll = $ceil ? M_PI : 0.0;
        $C['render'][] = ['t' => 'obj', 'k' => 'bed', 'p' => [$x, $y, $z], 'ry' => $ry, 'roll' => $roll];
        [$lo, $hi] = hosp_rot_extent(100, 200, 60, $ry, $roll);
        $C['box'][] = ['b' => [$x + $lo[0], $y + $lo[1], $z + $lo[2], $x + $hi[0], $y + $hi[1], $z + $hi[2]], 'prop' => true];
        $M['beds'][$ceil ? 'ceil' : 'floor']++;
    }
    // 天井の照明（ベッドの列の間）と、床の高さの補助灯
    foreach ([-90, 430] as $lx) {
        foreach ([2000, 2550, 3100] as $lz) {
            $C['render'][] = ['t' => 'light', 'p' => [$lx, $T3 - 4, $lz], 'k' => 1.25, 'panel' => [45, 140]];
            $C['render'][] = ['t' => 'light', 'p' => [hosp_mx($lx), $T3 - 4, $lz], 'k' => 1.25, 'panel' => [45, 140]];
        }
    }

    // ---- 部屋の中身（額縁・受付・ベンチ・エレベーター・家具） ----
    hosp_furnish($M, $E, $C, $rnd, $frand);

    // ---- 東の翼を鏡に映して西へ ----
    $W = ['box' => [], 'render' => [], 'zones' => [], 'warps' => [], 'hd' => []];
    foreach ($E['box'] as $b) {
        $W['box'][] = ['b' => hosp_mbox($b['b'])] + $b;
    }
    foreach ($E['render'] as $it) {
        $W['render'][] = hosp_mitem($it);
    }
    foreach ($E['zones'] as $zn) {
        $m = $zn;
        $m['b'] = hosp_mbox($zn['b']);
        $m['from'] = [-$zn['from'][0], $zn['from'][1], $zn['from'][2]];
        $m['up'] = [-$zn['up'][0], $zn['up'][1], $zn['up'][2]];
        if (isset($zn['move'])) {
            $m['move'] = [-$zn['move'][0], $zn['move'][1], $zn['move'][2]];
        }
        $W['zones'][] = $m;
    }
    foreach ($E['warps'] as $w) {
        $W['warps'][] = hosp_mbox($w);
    }
    foreach ($E['hd'] as $d) {
        $W['hd'][] = ['i' => $d['i'] + 6, 'p' => [hosp_mx($d['p'][0]), $d['p'][1], $d['p'][2]], 'n' => [-1, 0, 0]] + $d;
    }
    // 西の翼の扉の番号は 6..11
    foreach ($W['box'] as &$b) {
        if (isset($b['door'])) {
            $b['door'] += 6;
        }
    }
    unset($b);

    // ---- セルへ配る（箱はセルの境目で切り分け、物は中心のセルへ） ----
    $M['orphans'] = 0;
    foreach ([$E, $W, $C] as $S) {
        foreach ($S['box'] as $b) {
            foreach (hosp_split($b['b']) as [$key, $piece]) {
                if (!isset($M['cells'][$key])) {
                    $M['orphans']++;
                    $M['orphanList'][] = $key;
                    continue;
                }
                $M['box'][$key][] = ['b' => $piece] + $b;
            }
        }
        foreach ($S['render'] as $it) {
            if ($it['t'] === 'box') {
                foreach (hosp_split($it['b']) as [$key, $piece]) {
                    if (!isset($M['cells'][$key])) {
                        $M['orphans']++;
                        $M['orphanList'][] = $key . ' r';
                    $M['orphanList'][] = $key;
                        continue;
                    }
                    $M['render'][$key][] = ['b' => $piece] + $it;
                }
                continue;
            }
            $key = hosp_pcell($it['p']);
            if (!isset($M['cells'][$key])) {
                $M['orphans']++;
                $M['orphanList'][] = $key . ' ' . json_encode($it);
                continue;
            }
            $M['render'][$key][] = $it;
        }
        foreach ($S['zones'] as $zn) {
            foreach (hosp_cells_of($zn['b']) as $key) {
                if (isset($M['cells'][$key])) {
                    $M['zones'][$key][] = $zn;
                }
            }
        }
        foreach ($S['warps'] as $w) {
            foreach (hosp_cells_of($w) as $key) {
                if (isset($M['cells'][$key])) {
                    $M['warps'][$key][] = $w;
                }
            }
        }
        foreach ($S['hd'] as $d) {
            $key = hosp_pcell($d['p']);
            $M['hd'][$key][] = $d;
        }
    }
    $M['exitZ'] = $E['exitZ'];
    // 検査用の数：7 API の額縁・受付のモニター、部屋のベッド
    $count = fn(array $L, string $k): int => count(array_filter($L, fn($it) => ($it['k'] ?? '') === $k));
    $M['frames'] = 2 * ($count($E['render'], 'frame') + $count($E['render'], 'reception')) + $count($C['render'], 'frame');
    $M['roomBeds'] = 2 * $count($E['render'], 'bed') + $count($C['render'], 'bed') - $M['beds']['floor'] - $M['beds']['ceil'];
    return $M;
}

/** 描画する物の鏡像 */
function hosp_mitem(array $it): array
{
    $m = $it;
    if ($it['t'] === 'box') {
        $m['b'] = hosp_mbox($it['b']);
        return $m;
    }
    $m['p'] = [hosp_mx($it['p'][0]), $it['p'][1], $it['p'][2]];
    foreach (['ry', 'roll', 'tilt'] as $k) {
        if (isset($it[$k])) {
            $m[$k] = -$it[$k];
        }
    }
    return $m;
}

/** 点のセル。境目ちょうどの点は鏡の軸（x = 170）から遠い側のセルにする（鏡の対が同じ規則で配られる） */
function hosp_pcell(array $p): string
{
    $x = (float)$p[0];
    $gx = $x > HOSP_CS / 2 ? floor_div_int((int)floor($x), HOSP_CS) : floor_div_int((int)ceil($x) - 1, HOSP_CS);
    return $gx . ',' . floor_div_int((int)floor((float)$p[2]), HOSP_CS);
}

/** 箱をセルの境目で切り分ける：[[key, piece], ...] */
function hosp_split(array $b): array
{
    $out = [];
    $gx0 = floor_div_int((int)floor($b[0]), HOSP_CS);
    $gx1 = floor_div_int((int)ceil($b[3]) - 1, HOSP_CS);
    $gz0 = floor_div_int((int)floor($b[2]), HOSP_CS);
    $gz1 = floor_div_int((int)ceil($b[5]) - 1, HOSP_CS);
    for ($gz = $gz0; $gz <= $gz1; $gz++) {
        for ($gx = $gx0; $gx <= $gx1; $gx++) {
            $p = [max($b[0], $gx * HOSP_CS), $b[1], max($b[2], $gz * HOSP_CS),
                min($b[3], ($gx + 1) * HOSP_CS), $b[4], min($b[5], ($gz + 1) * HOSP_CS)];
            if ($p[3] - $p[0] > 0.01 && $p[5] - $p[2] > 0.01) {
                $out[] = ["$gx,$gz", $p];
            }
        }
    }
    return $out;
}

function hosp_cells_of(array $b): array
{
    $out = [];
    for ($gz = floor_div_int((int)floor($b[2]), HOSP_CS); $gz <= floor_div_int((int)ceil($b[5]) - 1, HOSP_CS); $gz++) {
        for ($gx = floor_div_int((int)floor($b[0]), HOSP_CS); $gx <= floor_div_int((int)ceil($b[3]) - 1, HOSP_CS); $gx++) {
            $out[] = "$gx,$gz";
        }
    }
    return $out;
}

/**
 * 80 床の過密ベッドホール：床 40 床（8 列 × 5 行）・天井 40 床（5 列 × 8 行）。並び方はプレイごとに変わるが、つねに x = 1.7m で鏡面対称。
 * 返り値：[[x, z, ry, 天井か], ...]（cm）
 */
function hosp_beds(Closure $rnd, Closure $frand): array
{
    $out = [];
    $ax = 170.0;
    // 床：列ごとの広がり・行ごとの向き（縦／横／ハの字）・ずれ
    $rowMode = [];
    for ($r = 0; $r < 5; $r++) {
        $rowMode[] = [0, 0, 1, 2][$rnd(4)];
    }
    $spread = 0.94 + $frand() * 0.08;
    for ($r = 0; $r < 5; $r++) {
        $z = 2110 + $r * 285 + ($frand() - 0.5) * 30;
        for ($k = 0; $k < 4; $k++) {
            $off = (130 + 260 * $k) * $spread;
            $ry = match ($rowMode[$r]) { 0 => 0.0, 1 => M_PI / 2, default => ($k % 2 ? 0.22 : -0.22) };
            $ry += ($frand() - 0.5) * 0.12;
            $dz = ($frand() - 0.5) * 24;
            $out[] = [$ax + $off, $z + $dz, $ry, false];
            $out[] = [$ax - $off, $z + $dz, -$ry, false];
        }
    }
    // 天井：中央の列（鏡の軸の上）は 0° か 180° だけ
    $cs = 0.96 + $frand() * 0.06;
    for ($r = 0; $r < 8; $r++) {
        $z = 1830 + $r * 205;
        $flip = $rnd(2) ? M_PI : 0.0;
        $out[] = [$ax, $z, $flip, true];
        for ($k = 1; $k <= 2; $k++) {
            $off = 260 * $k * $cs;
            $ry = ($frand() - 0.5) * 0.08 + ($rnd(5) === 0 ? M_PI : 0.0);
            $out[] = [$ax + $off, $z, $ry, true];
            $out[] = [$ax - $off, $z, -$ry, true];
        }
    }
    return $out;
}

/**
 * 額縁（7 API）・受付・ベンチ・翼のエレベーター・診察室／病室の家具。
 * 家具は部屋のオブジェクト重力（0/90/180/270）で床・東の壁・天井・西の壁へ張り付く。額縁は壁に掛けたまま面内で回る
 */
function hosp_furnish(array &$M, array &$E, array &$C, Closure $rnd, Closure $frand): void
{
    $slot = fn(): int => $rnd(12);
    $tilt = fn(): float => ($frand() - 0.5) * 0.3;
    // 額縁：side は掛ける壁（N/S/E/W）、(x, z) は壁の面の上の位置、y は中心の高さ
    $frame = function (array &$S, string $side, float $x, float $z, float $y = 160, float $extraTilt = 0.0) use ($slot, $tilt): void {
        $ry = ['N' => 0.0, 'S' => M_PI, 'W' => M_PI / 2, 'E' => -M_PI / 2][$side];
        $S['render'][] = ['t' => 'proc', 'k' => 'frame', 'p' => [$x, $y, $z], 'ry' => $ry, 'tilt' => $tilt() + $extraTilt, 'slot' => $slot()];
    };
    // 中央の対（鏡の位置に同じ額縁）
    $framePair = function (string $side, float $x, float $z, float $y = 160) use ($slot, $tilt, &$C): void {
        $ry = ['N' => 0.0, 'S' => M_PI, 'W' => M_PI / 2, 'E' => -M_PI / 2][$side];
        $s = $slot();
        $t = $tilt();
        $C['render'][] = ['t' => 'proc', 'k' => 'frame', 'p' => [$x, $y, $z], 'ry' => $ry, 'tilt' => $t, 'slot' => $s];
        $C['render'][] = ['t' => 'proc', 'k' => 'frame', 'p' => [hosp_mx($x), $y, $z], 'ry' => -$ry, 'tilt' => -$t, 'slot' => $s];
    };
    // 部屋の重力で家具を置く。(x, z) は床に置いたときの位置
    $place = function (array &$S, string $kind, array $room, int $g, float $x, float $z, float $ry, bool $proc = false): void {
        [$X0, $X1, $H] = [$room[0], $room[1], $room[2]];
        [$w, $d, $h] = HOSP_DIM[$kind];
        $roll = [0 => 0.0, 90 => M_PI / 2, 180 => M_PI, 270 => -M_PI / 2][$g];
        [$lo, $hi] = hosp_rot_extent($w, $d, $h, $ry, $roll);
        if ($g === 0) {
            $p = [$x, 0.0, $z];
        } elseif ($g === 180) {
            $p = [$X0 + $X1 - $x, (float)$H, $z];
        } else {
            $ext = $hi[1] - $lo[1];
            $u = $g === 90 ? ($x - $X0) / ($X1 - $X0) : ($X1 - $x) / ($X1 - $X0);
            $yc = 20 + $ext / 2 + $u * max(0, $H - 40 - $ext);
            $p = [$g === 90 ? (float)$X1 - 8 : (float)$X0 + 8, $yc - ($lo[1] + $hi[1]) / 2, $z];
        }
        $S['render'][] = ['t' => $proc ? 'proc' : 'obj', 'k' => $kind, 'p' => $p, 'ry' => $ry, 'roll' => $roll];
        $S['box'][] = ['b' => [$p[0] + $lo[0], $p[1] + $lo[1], $p[2] + $lo[2], $p[0] + $hi[0], $p[1] + $hi[1], $p[2] + $hi[2]], 'prop' => true];
    };

    // 待合室（東：x 1020..2380, z 0..1360, 天井 3.6m）
    $E['render'][] = ['t' => 'proc', 'k' => 'reception', 'p' => [1700, 0, 0], 'ry' => 0.0, 'slot' => $slot()];
    $E['box'][] = ['b' => [1570, 0, 70, 1830, 112, 136], 'prop' => true];
    $E['render'][] = ['t' => 'proc', 'k' => 'elev', 'p' => [1190, 0, 0], 'ry' => 0.0];
    foreach ([[1530, 640], [1870, 640], [1530, 980], [1870, 980]] as [$bx, $bz]) {
        $place($E, 'bench', [1020, 2380, 360], 0, $bx, $bz, M_PI, true);
    }
    $place($E, 'plant', [1020, 2380, 360], 0, 2310, 1290, 0.0);
    $place($E, 'plant', [1020, 2380, 360], 0, 1090, 1290, 0.0);
    $frame($E, 'E', 2372, 510);
    $frame($E, 'E', 2372, 1190);
    $frame($E, 'W', 1028, 1110);
    $frame($E, 'S', 1360, 1352);
    $frame($E, 'N', 2200, 8, 175);
    // 廊下
    $frame($E, 'N', 850, 348);
    $frame($E, 'E', 2372, 1530, 150);
    $frame($E, 'N', 1530, 1708);
    $framePair('W', 8, 1200);     // 中央の廊下：西の壁と東の壁の対
    // アトリウム 1F（回廊の下の南の壁・東の壁）
    $frame($E, 'S', 2210, 3052);
    $frame($E, 'E', 3052, 2890, 180);
    // ホール（北の壁・南の壁。床の高さ）
    $framePair('N', -330, 1708, 200);
    $framePair('S', -530, 3392, 200);
    // ロビー（中央・x -340..680, z 0..1020）：ベンチと鉢植えの対、北の壁の額縁の対。重力 0° か 180°
    $g = $M['grav']['lobby'];
    $lobby = [-340, 680, 360];
    foreach ([[-130, 560, M_PI / 2], [-260, 930, 0.0]] as $k => [$x, $z, $ry]) {
        $kind = $k === 0 ? 'bench' : 'plant';
        $place($C, $kind, $lobby, $g, $x, $z, $ry, $kind === 'bench');
        $place($C, $kind, $lobby, $g, hosp_mx($x), $z, -$ry, $kind === 'bench');
    }
    $s = $slot();
    $t = $tilt() + ($g === 180 ? M_PI : 0.0);
    foreach ([-200, hosp_mx(-200)] as $k => $x) {
        $C['render'][] = ['t' => 'proc', 'k' => 'frame', 'p' => [$x, 170, 8], 'ry' => 0.0, 'tilt' => $k ? -$t : $t, 'slot' => $s];
    }
    // 診察室（東：x 2380..3060, z 0..680）・病室（z 680..1360）。出入口は西の壁の北半分なので、物は南半分（z ≥ 380）に置く
    foreach (['exam' => 0, 'ward' => 680] as $nm => $Z0) {
        $g = $M['grav'][$nm];
        $room = [2380, 3060, 340];
        $gt = deg2rad($g);
        if ($nm === 'exam') {
            $place($E, 'bed', $room, $g, 2860, $Z0 + 520, M_PI / 2);
            $place($E, 'desk', $room, $g, 2530, $Z0 + 600, M_PI);
            $place($E, 'chair', $room, $g, 2530, $Z0 + 480, 0.0);
            $place($E, 'iv', $room, $g, 2700, $Z0 + 430, 0.0, true);
            $place($E, 'cabinet', $room, $g, 3010, $Z0 + 600, -M_PI / 2);
            $frame($E, 'N', 2780, $Z0 + 8, 170, $gt);
            $frame($E, 'S', 2580, $Z0 + 672, 170, $gt);
        } else {
            $place($E, 'bed', $room, $g, 2530, $Z0 + 520, M_PI / 2);
            $place($E, 'bed', $room, $g, 2840, $Z0 + 520, M_PI / 2);
            $place($E, 'iv', $room, $g, 2690, $Z0 + 420, 0.0, true);
            $place($E, 'cabinet', $room, $g, 3010, $Z0 + 420, -M_PI / 2);
            $frame($E, 'S', 2880, $Z0 + 672, 170, $gt);
            $frame($E, 'N', 2900, $Z0 + 8, 170, $gt);
        }
    }
}

function hosp_map_cell(int $seed, int $gx, int $gz): ?array
{
    return hosp_map($seed)['cells']["$gx,$gz"] ?? null;
}

function hosp_wall(int $seed, int $gx, int $gz, string $dir): bool
{
    $M = hosp_map($seed);
    $a = $M['cells']["$gx,$gz"] ?? null;
    if ($a === null || $a['hv']) {
        return true;
    }
    return empty($M['open']["$gx,$gz"][$dir]);
}

function hosp_height(int $seed, int $gx, int $gz): int
{
    return hosp_map($seed)['cells']["$gx,$gz"]['h'] ?? 300;
}

/** 照明の不調・消灯・位置（鏡の対で同じ。東西の位置ずれは反転） */
function hosp_light(int $seed, int $gx, int $gz, string $kind): array
{
    $h = coord_hash($seed, abs($gx), $gz, 7171);
    $bad = $h % 7 === 0;
    $off = !$bad && intdiv($h, 7) % 11 === 0 && $kind !== 'waiting' && $kind !== 'lobby';
    $dx = ((intdiv($h, 101) % 61) / 30 - 1) * 0.35 * ($gx < 0 ? -1 : 1);
    $dz = ((intdiv($h, 6173) % 61) / 30 - 1) * 0.35;
    if ($gx === 0) {
        $dx = 0.0;
    }
    return ['bad' => $bad, 'off' => $off, 'lp' => ['dx' => $kind === 'corr' ? 0.0 : $dx, 'dz' => $dz, 'rot' => false, 'state' => 'on']];
}

function hosp_generate_cell(int $seed, int $gx, int $gz): ?array
{
    $M = hosp_map($seed);
    $key = "$gx,$gz";
    $c = $M['cells'][$key] ?? null;
    if ($c === null) {
        return null;
    }
    $D = ['N' => [0, -1], 'S' => [0, 1], 'W' => [-1, 0], 'E' => [1, 0]];
    $walls = [];
    foreach ($D as $dir => $_) {
        $walls[$dir] = $c['hv'] || empty($M['open'][$key][$dir]);
    }
    $wh = $c['h'];
    $room = $c['room'] >= 0 ? $M['rooms'][$c['room']] : null;
    $kind = $c['kind'];
    // 天井高の違う出入口：高い側が垂れ壁を下ろす（cm）
    $steps = [];
    foreach ($D as $dir => [$dx, $dz]) {
        if ($walls[$dir]) {
            continue;
        }
        $n = $M['cells'][($gx + $dx) . ',' . ($gz + $dz)] ?? null;
        if ($n === null || $n['room'] === $c['room']) {
            continue;
        }
        if ($n['h'] < $wh) {
            $steps[$dir] = $n['h'];
        }
    }
    $L = hosp_light($seed, $gx, $gz, $kind);
    $props = [];
    $interact = null;
    $up = null;
    $stair = null;
    $extra = [];
    $zone = $kind === 'corr' ? 'corridor' : $kind;
    if ($gx === 0 && $gz === 1) {
        $props[] = 'floor_plate';
    }
    if ($room !== null && $kind === 'atrium') {
        $sg = $room['side'] === 'W' ? -1 : 1;
        $col = $sg > 0 ? $gx - 6 : -6 - $gx;   // 0 = 西（内側）の列
        $row = $gz - 5;
        $st = $M['stair'][$key] ?? null;
        if ($st !== null) {
            $stair = ['dir' => $st[0], 'part' => $st[1]];
            $up = ['kind' => 'shaft', 'floorH' => FLOOR_H, 'cap' => (object)($st[1] === 1 ? ['N' => true] : [])];
        } elseif ($row === 0 || $col === 0) {
            // 2F の L 字の回廊：外周は壁、吹き抜け側は手すり
            $inner = $sg > 0 ? 'W' : 'E';
            $outer = $sg > 0 ? 'E' : 'W';
            $uw = ['N' => $row === 0, 'S' => $row === 3, $inner => $col === 0, $outer => $col === 2];
            $rail = [];
            if ($row === 0 && $col === 1) {
                $rail['S'] = true;
            }
            if ($col === 0 && $row > 0) {
                $rail[$outer] = true;
            }
            $upHoles = [];
            if ($col === 0 && $row === 1) {
                // ニッチ（くぼみ）：2F の床から 3F の床まで、幅 1.8m
                $upHoles[$inner] = [-0.9, 0.9, 0, (HOSP_F3 - FLOOR_H) / 100];
            }
            $up = [
                'kind' => 'floor', 'floorH' => FLOOR_H, 'gx' => $gx, 'gz' => $gz, 'area' => 'hospital', 'biome' => 'hospital',
                'outdoor' => false, 'wallH' => HOSP_ATR_TOP - FLOOR_H, 'water' => false, 'zone' => 'gallery', 'fogTop' => false,
                'noVisual' => true, 'isRoom' => true, 'pillar' => null, 'headers' => [], 'guide' => null, 'walls' => $uw,
                'steps' => (object)[], 'edges' => (object)[], 'rail' => (object)$rail, 'silent' => false,
                'props' => [], 'interact' => null, 'lightBad' => false, 'lightOff' => true, 'skyOpen' => true, 'holes' => (object)$upHoles,
            ];
        }
        if ($wh === HOSP_ATR_TOP) {
            $extra['skyOpen'] = true;
        }
        if ($col === 1 && $row === 2) {
            $extra['skylight'] = ['x' => min($room['x'], $room['x'] + $room['w'] - 1), 'z' => $room['z'], 'w' => 3, 'd' => 4,
                'base' => HOSP_LAYER_BASE, 'step' => HOSP_LAYER_STEP, 'levels' => HOSP_LAYERS, 'top' => HOSP_ATR_TOP, 'mirror' => $sg < 0];
        }
    }
    if ($kind === 'hall') {
        $extra['skyOpen'] = true;   // 天井は hr（帯・溝・中央）で描く
        // 東西の壁の高いところにトンネルの出口
        $ez = $M['exitZ'];
        if (intdiv((int)$ez, HOSP_CS) === $gz && ($gx === 3 || $gx === -3)) {
            $dir = $gx > 0 ? 'E' : 'W';
            $u = ($ez - ($gz * HOSP_CS + HOSP_CS / 2)) / 100;
            $extra['holes'] = (object)[$dir => [$u - HOSP_DOOR_W / 200, $u + HOSP_DOOR_W / 200, HOSP_DOOR_Y0 / 100, HOSP_DOOR_Y1 / 100]];
        }
    }
    if ($room !== null && $kind === 'waiting' && $gz === 0 && ($gx === 3 || $gx === -3)) {
        $interact = ['kind' => 'elev_wing', 'label' => '[E] ▲ ボタンを押す'];
    }
    // 消えている照明・不調な照明（鏡の対で同じ）
    $lightOff = $L['off'] || $c['hv'] || ($kind === 'atrium' && $wh === HOSP_ATR_TOP) || $kind === 'hall';
    if ($c['hv']) {
        $extra['hv'] = true;
    }
    $extra['hbox'] = $M['box'][$key] ?? [];
    $extra['hr'] = $M['render'][$key] ?? [];
    $extra['hz'] = $M['zones'][$key] ?? [];
    $extra['hw'] = $M['warps'][$key] ?? [];
    $extra['hd'] = $M['hd'][$key] ?? [];
    $extra['lp'] = $L['lp'];
    $extra['mirrorX'] = HOSP_CS / 2;
    return [
        'gx'        => $gx,
        'gz'        => $gz,
        'area'      => 'hospital',
        'biome'     => 'hospital',
        'biomeName' => AREA_INFO['hospital']['name'],
        'outdoor'   => false,
        'wallH'     => $wh,
        'water'     => false,
        'isRareHybrid' => false,
        'isRoom'    => $room !== null,
        'isDoorway' => false,
        'zone'      => $zone,
        'fogTop'    => false,
        // 7 API の額縁は hr の frame / reception で置く（ここでは props に入れない）
        'noVisual'  => false,
        'voidRect'  => null,
        'atrium'    => null,
        'inRoom'    => false,
        'level'     => 1,
        'depth'     => 0,
        'pillar'    => null,
        'headers'   => [],
        'guide'     => null,
        'walls'     => $walls,
        'steps'     => (object)$steps,
        'edges'     => (object)[],
        'silent'    => false,
        'props'     => $props,
        'interact'  => $interact,
        'house'     => null,
        'lightBad'  => $L['bad'] && !$c['hv'],
        'lightOff'  => $lightOff,
        'up'        => $up,
        'stair'     => $stair,
        'roomName'  => $room['name'] ?? 'void',
        'objGrav'   => $room !== null ? ($M['grav'][$room['name']] ?? 0) * ($room['side'] === 'W' ? -1 : 1) : 0,
    ] + $extra;
}
