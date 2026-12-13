<?php
declare(strict_types=1);

require_once __DIR__ . '/config.php';

/**
 * 無限チャンク（∞ × ∞）の「部屋＋廊下」3D ワールド生成エンジン（PHP サーバー側）。
 *
 * 構造：
 * - 6×6 マスを 1 つのマクロ区画（1 バイオーム）とする
 * - 各区画の中央 3×3（lx=1..3, lz=1..3）は「広い部屋（Room）」
 * - lx=2, lz=2 のラインは隣接区画へ繋がる「幅 1 マスの廊下（Corridor）」
 * - 部屋と廊下の境目には垂れ壁・アーチ（doorway）を配置
 * - Level 0（ロビー）は 24×24 セルの区画ごとの非対称な建築（l0_layout。下の「Level 0」の説明を参照）。
 *   開始地点は「スーパーの地下倉庫」で、鉄扉 1 枚だけで Level 0 につながる
 * - DEPTH は「階層」で決まる（Level 0 の間は 0。横に歩いても増えない）。
 *   距離で暗く・不安定になる演出はやめ、空間全体を一定の不気味さにする
 */

const WORLD_CELL_SIZE = 340;
// Three.js の描画半径（セル数）。app.js の VIEW_RADIUS と揃える
const VIEW_RADIUS_CELLS = 6;

const WORLD_BIOMES = [
    'lobby' => [
        'id'      => 'lobby',
        'name'    => '黄ばんだ廊下 / ロビー',
        'outdoor' => false,
        'wallH'   => 320,
        'water'   => false,
    ],
    'poolrooms' => [
        'id'      => 'poolrooms',
        'name'    => '無人プール (Poolrooms)',
        'outdoor' => false,
        'wallH'   => 340,
        'water'   => true,
    ],
    'suburbia' => [
        'id'      => 'suburbia',
        'name'    => '室内アトリウム × 民家の玄関',
        'outdoor' => false,
        'wallH'   => 400,
        'water'   => false,
    ],
    'mall' => [
        'id'      => 'mall',
        'name'    => '閉店後のショッピングモール',
        'outdoor' => false,
        'wallH'   => 360,
        'water'   => false,
    ],
    'library' => [
        'id'      => 'library',
        'name'    => '無限図書館 (Library)',
        'outdoor' => false,
        'wallH'   => 400,
        'water'   => false,
    ],
    'parking' => [
        'id'      => 'parking',
        'name'    => '【屋外】深夜の無人駐車場',
        'outdoor' => true,
        'wallH'   => 120,
        'water'   => false,
    ],
    'dreamcore' => [
        'id'      => 'dreamcore',
        'name'    => '【屋外】偽物の青空と芝生',
        'outdoor' => true,
        'wallH'   => 160,
        'water'   => false,
    ],
];

function coord_hash(int $seed, int $x, int $z, int $salt = 0): int
{
    $h = ($seed * 73856093) ^ ($x * 19349663) ^ ($z * 83492791) ^ ($salt * 2654435761);
    return abs($h) & 0x7fffffff;
}

function floor_div_int(int $a, int $b): int
{
    return (int)floor($a / $b);
}

function pos_mod(int $a, int $b): int
{
    return (($a % $b) + $b) % $b;
}

/**
 * マクロ区画 (rx, rz) のバイオームを決定
 *
 * 現在の初期階層（Level 0）はどの方向へ歩いても lobby のみ。
 * 他のバイオーム（WORLD_BIOMES の poolrooms 〜 dreamcore）は、後のステップで
 * エレベーターや床の穴から別階層（$level >= 1）へ遷移させるために残している。
 */
function get_region_biome_id(int $seed, int $rx, int $rz, bool $isRealDay = true, int $level = 0): string
{
    if ($level === 0) {
        return 'lobby';
    }

    // ---- 以下は Level 1 以降（未接続）：区画ごとにバイオームを混在させる ----
    // 現実が昼なら深夜の駐車場、現実が夜なら偽物の青空が出やすい（昼夜逆転）
    $keys = ['lobby', 'poolrooms', 'suburbia', 'mall', 'library', 'parking', 'dreamcore'];
    $keys[] = $isRealDay ? 'parking' : 'dreamcore';
    $h = coord_hash($seed, $rx, $rz, 11);
    return $keys[$h % count($keys)];
}

/**
 * 区画用のハッシュ。coord_hash は abs() のため (x, z) と (x, -z) が似た値になりやすいので、
 * 座標をずらしてから追加で攪拌する
 */
function region_hash(int $seed, int $rx, int $rz, int $salt): int
{
    $h = coord_hash($seed, $rx + 4099, $rz + 8209, $salt);
    $h = (($h ^ ($h >> 15)) * 1274126177) & 0x7fffffff;
    return $h ^ ($h >> 13);
}

/**
 * ==== Level 0（ロビー）：24×24 セルの非対称マクロ建築 ====
 * 区画（24×24）ごとに BSP で大小の部屋・幅 1 マスの細廊下・広間（hall）・白フォグ吹き抜け（atrium）へ分割し、
 * 部屋どうしの境目に壁を立てて 1〜3 か所の開口（ドア枠・半分埋まったドア・低い壁穴を含む）を空ける。
 * 広間と大きな部屋には L 字の途中切れ仕切り壁と、不規則な位置の太い角柱。
 * 区画の境目は共有の関数（l0_boundary_open）で決めるので、両側の区画で食い違わない。境目には固定の接続口（5, 17）と
 * ランダムな開口がある。最後に区画内を BFS でたどり、届かないセルがあれば壁を 1 枚ずつ抜いて必ず全セルをつなぐ。
 * 天井高：標準 3.2m・低天井 2.5m・広間 3.3m・吹き抜け 13.5m（上部は白い霧）。
 * 開始区画 (0,0) には手作りの導線（地下倉庫 → 鉄扉 → 自立ドアのある部屋 → 吹き抜け → 低い壁穴 → 低天井の部屋 → エレベーター）を上書きする。
 */
const L0_R = 24;
const L0_OX = 12;          // セル (0,0) が区画 (0,0) の lx=12 になるようにずらす
const L0_OZ = 19;          // セル (0,0) が lz=19（地下倉庫の北端）
const L0_PORTS = [5, 17];  // 区画の境目の固定の接続口（区画内の位置）
const L0_TYPE_H = ['room' => 320, 'low' => 250, 'hall' => 330, 'atrium' => 1350, 'corr' => 300, 'warehouse' => 380];

/** スタートの地下倉庫（Level 0 の手前。鉄扉 1 枚でだけつながる） */
function l0_is_warehouse(int $gx, int $gz): bool
{
    return $gx >= -2 && $gx <= 2 && $gz >= 0 && $gz <= 4;
}

/**
 * 区画の境目の辺が開いているか。vertical：x = line の縦線（(line-1,pos) と (line,pos) の間）、
 * それ以外：z = line の横線（(pos,line-1) と (pos,line) の間）
 */
function l0_boundary_open(int $seed, bool $vertical, int $line, int $pos): bool
{
    $touchWarehouse = $vertical
        ? (l0_is_warehouse($line - 1, $pos) || l0_is_warehouse($line, $pos))
        : (l0_is_warehouse($pos, $line - 1) || l0_is_warehouse($pos, $line));
    if ($touchWarehouse) {
        return false;
    }
    $local = pos_mod($pos + ($vertical ? L0_OZ : L0_OX), L0_R);
    if (in_array($local, L0_PORTS, true)) {
        return true;
    }
    return coord_hash($seed, $line * 2 + ($vertical ? 1 : 0) + 7919, $pos + 3571, 404) % 100 < 28;
}

/**
 * 区画 (rx, rz) のレイアウト（メモ化）。添字 i = lx + lz * 24
 * - leafOf[i]：部屋の番号 / type[id]・h[id]：部屋の種類と天井高（cm）
 * - wE[i]：(lx,lz)|(lx+1,lz) の壁、wS[i]：(lx,lz)|(lx,lz+1) の壁
 * - deco[i][dir]：辺の作り（frame ドア枠 / half 縦半分が壁に埋まったドア / crawl くぐれる低い壁穴 / steel 鉄扉）。持ち主のセルだけが持つ
 * - pillars[i]・guide[i]・spots[i]（固定の置き物）・silent[id]（無音の部屋）
 */
function l0_layout(int $seed, int $rx, int $rz): array
{
    static $memo = [];
    $key = "$seed:$rx:$rz";
    if (isset($memo[$key])) {
        return $memo[$key];
    }
    if (count($memo) > 128) {
        $memo = [];
    }
    $R = L0_R;
    $N = $R * $R;
    $st = region_hash($seed, $rx, $rz, 1) | 1;
    $rnd = function (int $n) use (&$st): int {
        $st = ($st * 1103515245 + 12345) & 0x7fffffff;
        return ($st >> 7) % max(1, $n);
    };

    // ---- 1. BSP で部屋に分ける（ときどき幅 1 マスの細廊下を挟む） ----
    $leaves = [];
    $stack = [[0, 0, $R, $R]];
    while ($stack) {
        [$x, $z, $w, $d] = array_pop($stack);
        $a = $w * $d;
        $stop = $w === 1 || $d === 1 || max($w, $d) < 4
            || ($a <= 12 && $rnd(100) < 50)
            || ($a <= 30 && max($w, $d) <= 7 && $rnd(100) < 30)
            || ($a >= 36 && $a <= 100 && min($w, $d) >= 5 && max($w, $d) <= 12 && $rnd(100) < 17);
        if ($stop) {
            $leaves[] = [$x, $z, $w, $d];
            continue;
        }
        $alongX = $w === $d ? $rnd(2) === 0 : $w > $d;
        $L = $alongX ? $w : $d;
        if ($L >= 7 && $rnd(100) < 26) {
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

    // ---- 2. 部屋の種類と天井高 ----
    $leafOf = array_fill(0, $N, 0);
    $type = [];
    $hgt = [];
    $silent = [];
    foreach ($leaves as $id => [$x, $z, $w, $d]) {
        $a = $w * $d;
        if ($w === 1 || $d === 1) {
            $t = 'corr';
        } elseif ($a >= 32) {
            $t = 'hall';
        } elseif ($a >= 9 && min($w, $d) >= 3 && $rnd(100) < 24) {
            $t = 'atrium';
        } elseif ($a <= 8 && $rnd(100) < 55) {
            $t = 'low';
        } else {
            $t = 'room';
        }
        $type[$id] = $t;
        $hgt[$id] = $t === 'corr' && $rnd(100) < 30 ? 250 : L0_TYPE_H[$t];
        if (($t === 'room' || $t === 'low') && $a <= 9 && $rnd(100) < 7) {
            $silent[$id] = true;   // 足を踏み入れると蛍光灯の唸りが途絶える小部屋
        }
        for ($zz = $z; $zz < $z + $d; $zz++) {
            for ($xx = $x; $xx < $x + $w; $xx++) {
                $leafOf[$xx + $zz * $R] = $id;
            }
        }
    }

    // ---- 3. 部屋の境目に壁。部屋の組ごとに 1〜3 か所を開ける ----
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
    foreach ($pairs as $pk => $list) {
        [$a, $b] = array_map('intval', explode('-', $pk));
        if ($rnd(100) < 18) {
            continue; // 閉じたまま（必要なら BFS の段で開く）
        }
        $big = $type[$a] === 'hall' || $type[$b] === 'hall' || $type[$a] === 'atrium' || $type[$b] === 'atrium';
        $n = 1 + ($rnd(100) < 30 ? 1 : 0) + ($big ? 1 : 0);
        $roomy = in_array($type[$a], ['room', 'low'], true) && in_array($type[$b], ['room', 'low'], true);
        for ($k = 0; $k < $n; $k++) {
            [$i, $dir] = $list[$rnd(count($list))];
            if ($dir === 'E') {
                $wE[$i] = false;
            } else {
                $wS[$i] = false;
            }
            $r = $rnd(100);
            if ($n === 1 && $roomy && $r < 45) {
                $deco[$i][$dir] = 'frame';
            } elseif ($r >= 90 && $r < 95) {
                $deco[$i][$dir] = 'half';
            } elseif ($r >= 95) {
                $deco[$i][$dir] = 'crawl';
            }
        }
    }

    // ---- 4. 広間・大きな部屋：L 字の途中切れ仕切り壁、不規則な太い角柱、ときどき床の案内ライン ----
    $pillars = [];
    $guide = [];
    foreach ($leaves as $id => [$x, $z, $w, $d]) {
        $t = $type[$id];
        $a = $w * $d;
        if ($w >= 3 && $d >= 3 && ($t === 'hall' || ($t === 'room' && $a >= 16 && $rnd(100) < 35))) {
            $nL = $t === 'hall' ? 1 + $rnd(3) : 1;
            for ($k = 0; $k < $nL; $k++) {
                $cx = $x + 1 + $rnd($w - 2);
                $cz = $z + 1 + $rnd($d - 2);
                $sx = $rnd(2) ? 1 : -1;
                $sz = $rnd(2) ? 1 : -1;
                $la = 1 + $rnd(3);
                $lb = 1 + $rnd(3);
                for ($q = 0; $q < $la; $q++) {           // 横の腕（(xx,cz) の南の辺）
                    $xx = $cx + $q * $sx;
                    if ($xx >= $x && $xx < $x + $w && $cz + 1 < $z + $d) {
                        $wS[$xx + $cz * $R] = true;
                    }
                }
                for ($q = 0; $q < $lb; $q++) {           // 縦の腕（(cx,zz) の東の辺）
                    $zz = $cz + $q * $sz;
                    if ($zz >= $z && $zz < $z + $d && $cx + 1 < $x + $w) {
                        $wE[$cx + $zz * $R] = true;
                    }
                }
            }
        }
        if ($t === 'hall' || ($t === 'room' && $a >= 16)) {
            $pp = $t === 'hall' ? 14 : 5;
            for ($zz = $z; $zz < $z + $d; $zz++) {
                for ($xx = $x; $xx < $x + $w; $xx++) {
                    if ($rnd(100) < $pp) {
                        $pillars[$xx + $zz * $R] = [90 + $rnd(4) * 15, $rnd(81) - 40, $rnd(81) - 40];
                    }
                }
            }
        }
        if ($t === 'hall' && $w >= 6 && $rnd(100) < 30) {
            // 部屋の中央の行に、端から端まで案内ライン（ラインの上は仕切り・柱なし）
            $gz = $z + intdiv($d, 2);
            for ($xx = $x; $xx < $x + $w; $xx++) {
                $gi = $xx + $gz * $R;
                $guide[$gi] = ['axis' => 'x', 'dir' => 1, 'arrow' => ($xx - $x) % 3 === 1];
                unset($pillars[$gi]);
                if ($xx < $x + $w - 1) {
                    $wE[$gi] = false;
                }
            }
        }
    }

    // ---- 5. 開始区画：手作りの導線を上書き ----
    $locked = [];
    $spots = [];
    $tut = [];   // 手作りの導線のセル（ランダムな置き物を減らす）
    if ($rx === 0 && $rz === 0) {
        $rooms = [
            ['warehouse', 10, 19, 5, 5],  // 地下倉庫（セル -2..2, 0..4）
            ['room', 9, 15, 7, 4],        // 鉄扉の先の部屋：自立ドア
            ['atrium', 9, 10, 7, 5],      // 白フォグの吹き抜け
            ['low', 9, 6, 7, 4],          // 低い壁穴をくぐった先の低天井の部屋
            ['room', 9, 3, 7, 3],         // エレベーターホール
        ];
        $base = count($leaves);
        $cells = [];
        foreach ($rooms as $k => [$t, $x, $z, $w, $d]) {
            $id = $base + $k;
            $type[$id] = $t;
            $hgt[$id] = L0_TYPE_H[$t];
            for ($zz = $z; $zz < $z + $d; $zz++) {
                for ($xx = $x; $xx < $x + $w; $xx++) {
                    $i = $xx + $zz * $R;
                    $leafOf[$i] = $id;
                    $cells[] = $i;
                }
            }
        }
        foreach ($cells as $i) {
            unset($pillars[$i], $guide[$i], $deco[$i]);
            $lx = $i % $R;
            $lz = intdiv($i, $R);
            // この部屋に触れる 4 辺：部屋が違えば壁、同じなら開ける。BFS の段では動かさない
            foreach ([[$i, 'E', $lx < $R - 1 ? $i + 1 : -1], [$i, 'S', $lz < $R - 1 ? $i + $R : -1],
                      [$i - 1, 'E', $lx > 0 ? $i - 1 : -1], [$i - $R, 'S', $lz > 0 ? $i - $R : -1]] as [$o, $dir, $j]) {
                if ($j < 0) {
                    continue;
                }
                $other = $o === $i ? $j : $o;
                $wall = $leafOf[$i] !== $leafOf[$other];
                if ($dir === 'E') {
                    $wE[$o] = $wall;
                } else {
                    $wS[$o] = $wall;
                }
                unset($deco[$o][$dir]);
                $locked["$o:$dir"] = true;
            }
        }
        $open = function (int $lx, int $lz, string $dir, ?string $kind = null) use (&$wE, &$wS, &$deco, $R) {
            $i = $lx + $lz * $R;
            if ($dir === 'E') {
                $wE[$i] = false;
            } else {
                $wS[$i] = false;
            }
            if ($kind) {
                $deco[$i][$dir] = $kind;
            }
        };
        $open(12, 18, 'S');                 // 鉄扉（倉庫側のセル (12,19) が北向きの鉄扉として持つ）
        $deco[12 + 19 * $R]['N'] = 'steel';
        $open(12, 14, 'S', 'frame');        // 部屋 → 吹き抜け：ドア枠
        $open(12, 9, 'S', 'crawl');         // 吹き抜け → 低天井：くぐれる低い壁穴
        $open(12, 5, 'S', 'frame');         // 低天井 → エレベーターホール
        foreach ([[8, 16], [15, 17], [8, 12], [15, 11], [8, 7], [15, 4]] as [$lx, $lz]) {
            $open($lx, $lz, 'E');           // 両脇の一般の空間へ
        }
        $open(10, 2, 'S');
        for ($lz = 4; $lz <= 18; $lz++) {
            $guide[12 + $lz * $R] = ['axis' => 'z', 'dir' => -1, 'arrow' => (18 - $lz) % 3 === 1];
        }
        foreach ($cells as $i) {
            $tut[$i] = true;
        }
        $spots = [
            12 + 16 * $R => 'door_free',      // ① 壁なしで自立する扉（案内テープの上）
            12 + 3 * $R => 'elevator',        // ④ エレベーター（北の壁）
            9 + 11 * $R => 'atrium_door',     // ② 吹き抜けの壁の高いところに横向きの扉
            15 + 13 * $R => 'atrium_furn',
            14 + 10 * $R => 'atrium_furn',
            14 + 18 * $R => 'vending',
            10 + 17 * $R => 'arcade',
            14 + 15 * $R => 'outlet',
            14 + 8 * $R => 'sofa',
            10 + 6 * $R => 'chair_scaled',
            15 + 9 * $R => 'plant',
            10 + 20 * $R => 'shelf', 10 + 21 * $R => 'shelf', 10 + 22 * $R => 'shelf', 10 + 23 * $R => 'shelf',
            14 + 20 * $R => 'shelf', 14 + 21 * $R => 'shelf', 14 + 22 * $R => 'shelf', 14 + 23 * $R => 'shelf',
            11 + 21 * $R => 'boxes', 13 + 22 * $R => 'boxes', 11 + 23 * $R => 'boxes', 13 + 20 * $R => 'pallet',
            12 + 19 * $R => 'steel_door',
        ];
    }

    // ---- 6. 区画内を BFS でたどり、届かないセルがあれば壁を抜いて必ずつなぐ ----
    $seen = array_fill(0, $N, false);
    $start = L0_PORTS[0];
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

    return $memo[$key] = [
        'leafOf' => $leafOf, 'type' => $type, 'h' => $hgt, 'wE' => $wE, 'wS' => $wS, 'deco' => $deco,
        'pillars' => $pillars, 'guide' => $guide, 'spots' => $spots, 'silent' => $silent, 'tut' => $tut,
    ];
}

/** セル (gx, gz) の区画とその中の位置：[layout, i, lx, lz] */
function l0_locate(int $seed, int $gx, int $gz): array
{
    $ox = $gx + L0_OX;
    $oz = $gz + L0_OZ;
    $lx = pos_mod($ox, L0_R);
    $lz = pos_mod($oz, L0_R);
    return [l0_layout($seed, floor_div_int($ox, L0_R), floor_div_int($oz, L0_R)), $lx + $lz * L0_R, $lx, $lz];
}

/** セル (gx, gz) の dir 側に壁があるか（区画の境目は共有の関数で決める） */
function l0_wall(int $seed, int $gx, int $gz, string $dir): bool
{
    [$L, $i, $lx, $lz] = l0_locate($seed, $gx, $gz);
    $R = L0_R;
    switch ($dir) {
        case 'E': return $lx === $R - 1 ? !l0_boundary_open($seed, true, $gx + 1, $gz) : $L['wE'][$i];
        case 'W': return $lx === 0 ? !l0_boundary_open($seed, true, $gx, $gz) : $L['wE'][$i - 1];
        case 'S': return $lz === $R - 1 ? !l0_boundary_open($seed, false, $gz + 1, $gx) : $L['wS'][$i];
        case 'N': return $lz === 0 ? !l0_boundary_open($seed, false, $gz, $gx) : $L['wS'][$i - $R];
    }
    return true;
}

/** セルの部屋の種類と天井高 */
function l0_kind(int $seed, int $gx, int $gz): array
{
    [$L, $i] = l0_locate($seed, $gx, $gz);
    $id = $L['leafOf'][$i];
    return [$L['type'][$id], $L['h'][$id], $id];
}

/** Level 0 の 1 セル分のデータ */
function l0_generate_cell(int $seed, int $gx, int $gz): array
{
    [$L, $i, $lx, $lz] = l0_locate($seed, $gx, $gz);
    [$t, $wh, $id] = l0_kind($seed, $gx, $gz);
    $D = ['N' => [0, -1], 'S' => [0, 1], 'W' => [-1, 0], 'E' => [1, 0]];
    $walls = [];
    $steps = [];
    foreach ($D as $dir => [$dx, $dz]) {
        $walls[$dir] = l0_wall($seed, $gx, $gz, $dir);
        if (!$walls[$dir]) {
            $nh = l0_kind($seed, $gx + $dx, $gz + $dz)[1];
            if ($nh < $wh) {
                $steps[$dir] = $nh;   // 隣が低い：開口の上に段差の垂れ壁
            }
        }
    }
    $edges = $L['deco'][$i] ?? [];
    $h = coord_hash($seed, $gx, $gz, 99);
    $h2 = coord_hash($seed, $gx, $gz, 98);
    $props = [];
    $interact = null;
    $wallDirs = array_keys(array_filter($walls));
    $anyWall = (bool)$wallDirs;
    $corner = (($walls['N'] || $walls['S']) && ($walls['W'] || $walls['E']));
    $spot = $L['spots'][$i] ?? null;
    $pillar = $L['pillars'][$i] ?? null;
    $guide = $L['guide'][$i] ?? null;
    $vend = ['kind' => 'vending', 'label' => '[E] 自販機のボタンを押す（全売切）'];
    $tutCell = isset($L['tut'][$i]);

    if ($spot !== null) {
        $props[] = $spot;
    } elseif ($t === 'warehouse') {
        // 倉庫は固定の置き物だけ
    } elseif ($pillar !== null) {
        $props[] = 'pillar';
    } elseif ($t === 'atrium') {
        if ($anyWall && $h % 100 < 9) {
            $props[] = 'atrium_door';     // 重力異常：12〜15m の壁に横向きの扉
        } elseif ($anyWall && $h % 100 < 18) {
            $props[] = 'atrium_furn';     // 壁を床に見立てて張り付いた家具
        } elseif (!$anyWall && $guide === null && $h % 100 < 6) {
            $props[] = 'chair';
        }
    } else {
        $r = $h % 1000;
        $inRoom = $t === 'room' || $t === 'low';
        if ($t === 'corr') {
            if ($anyWall && $r < 60) {
                $props[] = 'painting';
            }
        } elseif ($anyWall) {
            // 壁際：生活家具が中心（全体の 4 割弱。空きの多さもリミナルさのうち）
            if ($inRoom && $corner && $r < 60) {
                $props[] = 'plant';
            } elseif ($r >= 60 && $r < 120) {
                $props[] = 'sofa';
            } elseif ($r >= 120 && $r < 170) {
                $props[] = 'cabinet';
            } elseif ($t === 'low' && $r >= 170 && $r < 230) {
                $props[] = 'bed';
            } elseif ($r >= 230 && $r < 270) {
                $props[] = 'desk';
            } elseif ($r >= 270 && $r < 340) {
                $props[] = 'painting';
            } elseif ($r >= 340 && $r < 356 && !$tutCell) {
                $props[] = 'vending';
                $interact = $vend;
            } elseif ($r >= 356 && $r < 376 && !$tutCell) {
                $props[] = 'door_fake';       // 開けると 15cm 奥が壁 / 1 畳の観葉植物部屋
            } elseif ($r >= 376 && $r < 392) {
                $props[] = 'furn_sunk';       // 壁や床にめり込んだ家具
            } elseif ($r >= 392 && $r < 402) {
                $props[] = 'window_ruin';
            }
        } elseif ($guide === null && !$tutCell) {
            // 部屋の真ん中：異常配置
            if ($r < 30) {
                $props[] = 'chair';           // ポツンと 1 脚
            } elseif ($r < 40) {
                $props[] = 'furn_pile';       // 家具の山
            } elseif ($r < 50) {
                $props[] = 'furn_merge';      // 2 つの家具が同じ場所で融合
            } elseif ($r < 60) {
                $props[] = 'chair_scaled';    // サイズの狂った椅子
            } elseif ($r < 70) {
                $props[] = 'ceiling_furn';    // 天井に逆さまの家具
            } elseif ($r < 78) {
                $props[] = 'door_free';       // 壁なしで自立する扉
            } elseif ($t === 'hall' && $r < 84) {
                $term = GAME_TERMINALS[$h % count(GAME_TERMINALS)];
                $props[] = 'arcade';
                $interact = ['kind' => 'arcade', 'label' => '[E] ' . $term['name'] . ' を覗き込む', 'term' => $term];
            } elseif ($t === 'hall' && $r < 86) {
                $props[] = 'escape_gate';
                $interact = ['kind' => 'report', 'label' => '[E] 観測記録をまとめて脱出する（調査報告書）'];
            }
        }
    }
    // 壁の小さな異変（置き物の壁と別の壁に）：覗くだけの高い壁穴・下半分が床に沈んだ扉・目線の高さのコンセント
    if ($t !== 'warehouse' && $t !== 'atrium' && $spot === null && count($wallDirs) >= 1) {
        $dir = $wallDirs[count($wallDirs) - 1];
        $r2 = $h2 % 1000;
        if ($r2 < 15) {
            $edges[$dir] = 'peek';
        } elseif ($r2 < 27) {
            $edges[$dir] = 'sunk';
        } elseif ($r2 < 70) {
            $edges[$dir] = 'outlet';
        }
    }

    // インタラクト
    $kindOf = $props[0] ?? '';
    if ($kindOf === 'vending') {
        $interact = $vend;
    } elseif ($kindOf === 'arcade' && $interact === null) {
        $term = GAME_TERMINALS[0];
        $interact = ['kind' => 'arcade', 'label' => '[E] ' . $term['name'] . ' を覗き込む', 'term' => $term];
    } elseif ($kindOf === 'door_free') {
        $interact = ['kind' => 'door', 'label' => '[E] 扉を開ける'];
    } elseif ($kindOf === 'door_fake') {
        $interact = ['kind' => 'door_fake', 'label' => '[E] 扉を開ける', 'variant' => $h % 3 === 0 ? 'plant' : 'wall'];
    } elseif ($kindOf === 'elevator') {
        $interact = ['kind' => 'elevator', 'label' => '[E] ▲ ボタンを押す'];
    } elseif ($kindOf === 'steel_door') {
        $interact = ['kind' => 'steel_door', 'label' => '[E] 重い鉄扉を開ける'];
    }

    $warehouse = $t === 'warehouse';
    return [
        'gx'        => $gx,
        'gz'        => $gz,
        'biome'     => $warehouse ? 'warehouse' : 'lobby',
        'biomeName' => $warehouse ? '閉店後のスーパー / 地下倉庫' : WORLD_BIOMES['lobby']['name'],
        'outdoor'   => false,
        'wallH'     => $wh,
        'water'     => false,
        'isRareHybrid' => false,
        'isRoom'    => $t !== 'corr',
        'isDoorway' => false,
        'zone'      => $t,
        'inRoom'    => $t === 'room' || $t === 'low',
        'level'     => 0,
        'depth'     => 0,
        'pillar'    => $pillar,
        'headers'   => [],
        'guide'     => $guide,
        'walls'     => $walls,
        'steps'     => (object)$steps,
        'edges'     => (object)$edges,
        'silent'    => isset($L['silent'][$id]),
        'props'     => $props,
        'interact'  => $interact,
        'lightBad'  => !$warehouse && ($h % 13 === 0),
    ];
}

/**
 * セル (gx, gz) が歩行可能（床がある）かどうか
 */
function is_cell_walkable(int $seed, int $gx, int $gz): bool
{
    // スタート区画 (0,0) の中心 (0,0) は必ず部屋の中央 (lx=2, lz=2) になるようオフセット
    $ox = $gx + 2;
    $oz = $gz + 2;
    $lx = pos_mod($ox, 6);
    $lz = pos_mod($oz, 6);
    $rx = floor_div_int($ox, 6);
    $rz = floor_div_int($oz, 6);
    $bId = get_region_biome_id($seed, $rx, $rz);

    if ($bId === 'lobby') {
        return true; // Level 0 は全セルが床（区切りは壁で表す）
    }
    // 部屋（3×3: lx=1..3, lz=1..3）と十字の連絡通路
    if (($lx >= 1 && $lx <= 3 && $lz >= 1 && $lz <= 3) || $lx === 2 || $lz === 2) {
        return true;
    }
    // 屋外エリア（parking / dreamcore）は広く開けさせる
    if ($bId === 'parking' || $bId === 'dreamcore') {
        // ところどころに障害物ブロックを残すだけ
        return (coord_hash($seed, $gx, $gz, 33) % 7) !== 0;
    }
    return false;
}

/**
 * 1 マス分の完全なセルデータを生成（壁・ドア枠・オブジェクト・インタラクト）
 */
function generate_world_cell(int $seed, int $gx, int $gz, bool $isRealDay = true): ?array
{
    if (!is_cell_walkable($seed, $gx, $gz)) {
        return null;
    }

    $ox = $gx + 2;
    $oz = $gz + 2;
    $rx = floor_div_int($ox, 6);
    $rz = floor_div_int($oz, 6);
    $lx = pos_mod($ox, 6);
    $lz = pos_mod($oz, 6);

    $biomeId = get_region_biome_id($seed, $rx, $rz, $isRealDay);
    if ($biomeId === 'lobby') {
        return l0_generate_cell($seed, $gx, $gz);
    }
    $biome = WORLD_BIOMES[$biomeId];
    // DEPTH は階層で決まる（Level 0 は 0。横移動では増えない。Level 1 以降へ遷移したら 階層 × 100m などで増やす）
    $level = 0;
    $depth = $level * 100;

    // レア合体空間フラグ（最深部 dreamcore で駐車場の街灯が光る）
    $isRareHybrid = ($biomeId === 'dreamcore' && $depth >= 55 && (coord_hash($seed, $rx, $rz, 77) % 2 === 0));

    // （Level 0 は l0_generate_cell。ここは Level 1 以降の 6×6 区画のバイオーム用）
    $kind = 'standard';
    $inRoom = false;
    $isRoom = $lx >= 1 && $lx <= 3 && $lz >= 1 && $lz <= 3;
    $isDoorway = (!$isRoom)
        && (($lx === 2 && ($lz === 0 || $lz === 4)) || ($lz === 2 && ($lx === 0 || $lx === 4)));
    $pillar = null;
    $headers = [];
    $guide = null;

    // 4 方向の壁（隣接が通行不可、または仕切り壁）
    $walls = [
        'N' => !is_cell_walkable($seed, $gx, $gz - 1),
        'S' => !is_cell_walkable($seed, $gx, $gz + 1),
        'W' => !is_cell_walkable($seed, $gx - 1, $gz),
        'E' => !is_cell_walkable($seed, $gx + 1, $gz),
    ];

    $h = coord_hash($seed, $gx, $gz, 99);
    $props = [];
    $interact = null;

    {
        $anyWall = $walls['N'] || $walls['S'] || $walls['W'] || $walls['E'];
        if (false) {
        } elseif ($biomeId === 'poolrooms') {
            if ($isRoom && $lx === 2 && $lz === 2) {
                $props[] = ($h % 2 === 0) ? 'pool_float' : 'diving_board';
            } elseif (($walls['N'] || $walls['W']) && ($h % 4 === 0)) {
                $props[] = 'pool_ladder';
            } elseif ($isDoorway) {
                $props[] = 'pool_portal';
            }
        } elseif ($biomeId === 'suburbia') {
            if ($walls['N'] || $walls['E']) {
                $props[] = 'house_porch';
            }
            if ($isRoom && $lx === 2 && $lz === 2) {
                $props[] = 'balcony_rail';
            }
        } elseif ($biomeId === 'mall') {
            if ($walls['N'] || $walls['W']) {
                $props[] = 'shutter';
            }
            if ($isRoom && $lx === 2 && $lz === 2) {
                $term = GAME_TERMINALS[$h % count(GAME_TERMINALS)];
                $props[] = 'arcade';
                $interact = ['kind' => 'arcade', 'label' => '[E] ' . $term['name'] . ' を覗き込む', 'term' => $term];
            } elseif ($isRoom && ($h % 7 === 0)) {
                $props[] = 'vending';
                $interact = ['kind' => 'vending', 'label' => '[E] 自販機のボタンを押す（全売切）'];
            } elseif ($isRoom && ($h % 5 === 1)) {
                $props[] = 'bench';
            }
        } elseif ($biomeId === 'library') {
            if ($walls['N'] || $walls['W'] || $walls['E']) {
                $props[] = 'bookshelf';
                if ($h % 3 === 0) {
                    $interact = ['kind' => 'book', 'label' => '[E] 本棚から古い本を開いて読む'];
                }
            }
            if ($isRoom && $lx === 2 && $lz === 2) {
                $props[] = 'reading_desk';
                $interact = ['kind' => 'book', 'label' => '[E] 机の上の本を開いて読む'];
            }
        } elseif ($biomeId === 'parking') {
            if ($lx === 2 && $lz === 2) {
                $props[] = 'streetlamp';
            } elseif ($h % 6 === 0) {
                $props[] = 'cone';
            } elseif ($h % 11 === 0) {
                $props[] = 'full_sign';
            }
        } elseif ($biomeId === 'dreamcore') {
            if ($lx === 2 && $lz === 2) {
                $props[] = $isRareHybrid ? 'streetlamp' : 'white_doorframe';
            } elseif ($h % 8 === 0) {
                $props[] = 'floating_window';
            } elseif ($h % 9 === 1) {
                $props[] = 'bench';
            }
        }

        // （脱出ゲートは Level 0 のオープンフロアにまれに置く。距離による出現条件は廃止）
    }

    return [
        'gx'           => $gx,
        'gz'           => $gz,
        'biome'        => $biomeId,
        'biomeName'    => $isRareHybrid ? '【異常合体】青空 × 点灯した無人駐車場' : $biome['name'],
        'outdoor'      => $biome['outdoor'],
        'wallH'        => $biome['wallH'],
        'water'        => $biome['water'],
        'isRareHybrid' => $isRareHybrid,
        'isRoom'       => $isRoom,
        'isDoorway'    => $isDoorway,
        'zone'         => $kind,
        'inRoom'       => $inRoom,
        'level'        => $level,
        'pillar'       => $pillar,
        'headers'      => $headers,
        'guide'        => $guide,
        'depth'        => $depth,
        'walls'        => $walls,
        'props'        => $props,
        'interact'     => $interact,
        'lightBad'     => ($h % 13 === 0), // 不調な蛍光灯（距離では増やさない）
    ];
}

/**
 * 中心 (cx, cz) から半径 $radius のチャンク（(2r+1)×(2r+1)）を生成
 */
function generate_world_window(int $seed, int $cx, int $cz, int $radius = 4, bool $isRealDay = true): array
{
    $cells = [];
    for ($dz = -$radius; $dz <= $radius; $dz++) {
        for ($dx = -$radius; $dx <= $radius; $dx++) {
            $cell = generate_world_cell($seed, $cx + $dx, $cz + $dz, $isRealDay);
            if ($cell !== null) {
                $cells[] = $cell;
            }
        }
    }
    return $cells;
}
