<?php
declare(strict_types=1);

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/layout.php';
require_once __DIR__ . '/areas.php';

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
const VIEW_RADIUS_CELLS = 10;   // 21×21 セル（約 34m 四方）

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
 * 区画（24×24）ごとに BSP で大小の部屋・幅 1 マスの細廊下・広間（hall）・白フォグ吹き抜け（atrium）へ分割する。
 * 部屋と廊下はすべて壁で囲み、部屋どうしは 1 マス幅の出入口（ドア枠・半分埋まったドア・低い壁穴・素の通路）だけでつなぐ。
 * 入口 1 つだけの行き止まりの小部屋（家具や額縁だけ）と、2 階建ての棟（1 階の上に別の間取りの 2 階。壁で囲まれた階段室でつながる）、
 * エレベーター（区画に 1 基）も入る。広間と大きな部屋には不規則な位置の太い角柱。生成の本体は layout.php（エリア共通）。
 * 区画の境目は共有の関数（l0_boundary_open）で決めるので、両側の区画で食い違わない。境目には固定の接続口（5, 17）と
 * 4 マスおきの位置にだけランダムな開口がある。最後に区画内を BFS でたどり、届かないセルがあれば壁を 1 枚ずつ抜いて必ず全セルをつなぐ。
 * 天井高：標準 3.2m・低天井 2.5m・広間 3.3m・吹き抜け 13.5m（上部は白い霧）・2 階建ての棟の 1 階 3.4m 以下。
 * 開始区画 (0,0) は、地下倉庫と鉄扉の直後の部屋（照明のスイッチ）だけを手作りで上書きする。シードはプレイごとにランダム。
 */
const L0_R = 24;
const L0_OX = 12;          // セル (0,0) が区画 (0,0) の lx=12 になるようにずらす
const L0_OZ = 19;          // セル (0,0) が lz=19（地下倉庫の北端）
const L0_PORTS = [5, 17];  // 区画の境目の固定の接続口（区画内の位置）
// 地下倉庫は真上にスーパー 1F のバックヤード（床 3.6m）があるので天井 3.4m。shaft は 1F へ上がる階段室
const L0_TYPE_H = ['room' => 320, 'low' => 250, 'hall' => 330, 'atrium' => 1350, 'corr' => 300, 'warehouse' => 340,
    'cab' => 260, 'stair' => 1350, 'scale' => 300, 'shaft' => SHAFT_H];
// 天井の無い（白い霧に溶ける）区画。ビジュアル API の額縁などは置かない
const FOG_TOP_H = 1000;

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
    // 4 マスおきの位置だけ（開口が隣り合って広い口にならない）
    return $local % 4 === 1 && coord_hash($seed, $line * 2 + ($vertical ? 1 : 0) + 7919, $pos + 3571, 404) % 100 < 35;
}

/**
 * 区画 (rx, rz) のレイアウト（メモ化）。生成は layout.php の reg_build（エリア共通の BSP＋2 階建ての棟＋BFS）。
 * 添字 i = lx + lz * 24
 * - leafOf[i]：部屋の番号 / type[id]・h[id]：部屋の種類と天井高（cm）
 * - wE[i]：(lx,lz)|(lx+1,lz) の壁、wS[i]：(lx,lz)|(lx,lz+1) の壁
 * - deco[i][dir]：辺の作り（frame ドア枠 / half 縦半分が壁に埋まったドア / crawl くぐれる低い壁穴 / steel 鉄扉）。持ち主のセルだけが持つ
 * - pillars[i]・guide[i]・spots[i]（固定の置き物）・silent[id]（無音の部屋）・dead[id]（行き止まりの小部屋）
 * - stair[i]・entries・u（2 階の leafOf / type / wE / wS / deco）：2 階建ての棟と階段室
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
    $start = $rx === 0 && $rz === 0;
    // 開始区画は手作りの部屋（地下倉庫とスイッチのある部屋：lx 9..15, lz 15..23）を避けて 2 階建ての棟・かごを置く
    $reserved = $start ? [[9, 15, 7, 9]] : [];
    $override = $start ? function (array &$S): void { l0_start_override($S); } : null;
    return $memo[$key] = reg_build($seed, 'lobby', $rx, $rz, $reserved, null, $override);
}

/**
 * 開始区画：地下倉庫と、鉄扉をくぐった直後の部屋（照明のスイッチ・自立する扉・自販機）だけを手作りで上書きする。
 * それより先はプレイごとのランダムなシードで生成される
 */
function l0_start_override(array &$S): void
{
    $R = L0_R;
    $rooms = [
        ['warehouse', 10, 19, 5, 5],  // 地下倉庫（セル -2..2, 0..4）
        ['shaft', 12, 21, 1, 2],      // スーパー 1F から地下倉庫へ下りる階段（セル (0,2)〜(0,3)。南へ上る）
        ['room', 9, 15, 7, 4],        // 鉄扉の先の部屋（照明のスイッチ・自立ドア）
    ];
    $base = $S['nextId'];
    $cells = [];
    foreach ($rooms as $k => [$t, $x, $z, $w, $d]) {
        $id = $base + $k;
        $S['type'][$id] = $t;
        $S['h'][$id] = L0_TYPE_H[$t];
        for ($zz = $z; $zz < $z + $d; $zz++) {
            for ($xx = $x; $xx < $x + $w; $xx++) {
                $i = $xx + $zz * $R;
                $S['leafOf'][$i] = $id;
                $cells[] = $i;
            }
        }
    }
    foreach ($cells as $i) {
        unset($S['pillars'][$i], $S['guide'][$i], $S['deco'][$i], $S['cellH'][$i], $S['spots'][$i]);
        $lx = $i % $R;
        $lz = intdiv($i, $R);
        // この部屋に触れる 4 辺：部屋が違えば壁、同じなら開ける。BFS の段では動かさない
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
    $open = function (int $lx, int $lz, string $dir, ?string $kind = null) use (&$S, $R) {
        $i = $lx + $lz * $R;
        if ($dir === 'E') {
            $S['wE'][$i] = false;
        } else {
            $S['wS'][$i] = false;
        }
        if ($kind) {
            $S['deco'][$i][$dir] = $kind;
        }
    };
    $open(12, 20, 'S');                 // 階段の下り口（地下倉庫のセル (0,1) へ出る）
    $S['stair'][12 + 21 * $R] = ['S', 0];
    $S['stair'][12 + 22 * $R] = ['S', 1];
    $S['entries'][] = 12 + 20 * $R;
    $open(12, 18, 'S');                 // 鉄扉（倉庫側のセル (12,19) が北向きの鉄扉として持つ）
    $S['deco'][12 + 19 * $R]['N'] = 'steel';
    $open(12, 14, 'S', 'frame');        // 北の廊下・部屋へ：ドア枠
    $open(8, 16, 'E', 'frame');         // 西へ
    $open(15, 17, 'E');                 // 東へ
    for ($lz = 15; $lz <= 18; $lz++) {
        $S['guide'][12 + $lz * $R] = ['axis' => 'z', 'dir' => -1, 'arrow' => (18 - $lz) % 3 === 1];
    }
    foreach ($cells as $i) {
        $S['tut'][$i] = true;
    }
    $S['spots'] = [
        12 + 16 * $R => 'door_free',      // 壁なしで自立する扉（案内テープの上）
        14 + 18 * $R => 'vending',
        10 + 17 * $R => 'arcade',
        14 + 15 * $R => 'outlet',
        10 + 20 * $R => 'shelf', 10 + 21 * $R => 'shelf', 10 + 22 * $R => 'shelf', 10 + 23 * $R => 'shelf',
        14 + 20 * $R => 'shelf', 14 + 21 * $R => 'shelf', 14 + 22 * $R => 'shelf', 14 + 23 * $R => 'shelf',
        11 + 21 * $R => 'boxes', 13 + 22 * $R => 'boxes', 11 + 23 * $R => 'boxes', 13 + 20 * $R => 'pallet',
        12 + 19 * $R => 'steel_door',
    ] + $S['spots'];
}

/**
 * 地下倉庫の真上のスーパー 1F バックヤード（セル -2..2, 0..4 の上、床 3.6m）。導入ムービーの開始地点。
 * 階段室 (0,2)〜(0,3) の上は床が無く、踊り場 (0,4) の北の辺だけが階段へ開いている。周りは壁で、Level 0 とはつながらない
 */
function l0_store_cell(int $gx, int $gz, int $h): array
{
    $shaft = fn(int $x, int $z): bool => $x === 0 && ($z === 2 || $z === 3);
    $in = fn(int $x, int $z): bool => l0_is_warehouse($x, $z) && !$shaft($x, $z);
    $D = ['N' => [0, -1], 'S' => [0, 1], 'W' => [-1, 0], 'E' => [1, 0]];
    $walls = [];
    foreach ($D as $dir => [$dx, $dz]) {
        $walls[$dir] = !$in($gx + $dx, $gz + $dz) && !($gx === 0 && $gz === 4 && $dir === 'N');
    }
    // 棚（壁際）・段ボール・パレット。踊り場とその両脇は空ける
    $props = [];
    if (abs($gx) === 2) {
        $props[] = 'shelf';
    } elseif ($gx !== 0 && $gz <= 1) {
        $props[] = ($gx + $gz) % 2 === 0 ? 'boxes' : 'pallet';
    } elseif ($gx === 0 && $gz === 0) {
        $props[] = 'boxes';
    }
    return [
        'kind'      => 'floor',
        'floorH'    => FLOOR_H,
        'gx'        => $gx,
        'gz'        => $gz,
        'area'      => 'lobby',
        'biome'     => 'warehouse',
        'outdoor'   => false,
        'wallH'     => UP_H,
        'water'     => false,
        'zone'      => 'store',
        'fogTop'    => false,
        'noVisual'  => true,
        'isRoom'    => true,
        'pillar'    => null,
        'headers'   => [],
        'guide'     => null,
        'walls'     => $walls,
        'steps'     => (object)[],
        'edges'     => (object)[],
        'silent'    => false,
        'props'     => $props,
        'interact'  => null,
        'lightBad'  => $gx === -1 && $gz === 2,
        'lightOff'  => $gx === 1 && $gz === 0,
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
    return reg_wall($L, $i, $lx, $lz, $gx, $gz, $dir, fn(bool $v, int $line, int $pos): bool => l0_boundary_open($seed, $v, $line, $pos));
}

/** セルの部屋の種類と天井高 */
function l0_kind(int $seed, int $gx, int $gz): array
{
    [$L, $i] = l0_locate($seed, $gx, $gz);
    $id = $L['leafOf'][$i];
    return [$L['type'][$id], $L['cellH'][$i] ?? $L['h'][$id], $id];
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
    $up = reg_up_cell($L, $i, $lx, $lz, 'lobby', $gx, $gz, $h2);
    if ($up === null && $t === 'warehouse' && l0_is_warehouse($gx, $gz)) {
        $up = l0_store_cell($gx, $gz, $h2);   // 真上のスーパー 1F バックヤード
    }
    $stairInfo = $L['stair'][$i] ?? null;
    $entry = in_array($i, $L['entries'] ?? [], true);
    $dead = isset($L['dead'][$id]);

    // 階段の吹き抜けは部屋の中央のセルに階段を置く
    $stairCenter = false;
    if ($t === 'stair') {
        $stairCenter = l0_leaf_center($L, $id) === $i;
    }
    if ($spot !== null) {
        $props[] = $spot;
    } elseif ($t === 'cab') {
        $props[] = 'cab_panel';
    } elseif ($stairInfo !== null || $entry) {
        // 2 階へ上がる階段室（2 セル分）と、その上り口のセル。置き物なし
    } elseif ($dead) {
        // 行き止まりの小部屋：奥に家具や額縁だけ
        $r = $h % 100;
        if ($anyWall) {
            $props[] = $r < 40 ? 'painting' : ($r < 54 ? 'sofa' : ($r < 66 ? 'cabinet' : ($r < 76 ? 'plant' : ($r < 84 ? 'desk' : ($r < 92 ? 'board' : 'chair')))));
        } elseif ($r < 12) {
            $props[] = 'chair';
        } elseif ($r < 30) {
            $props[] = 'open_book';           // 床に開いたまま落ちている本
        }
    } elseif ($stairCenter) {
        $props[] = 'stairwell';
    } elseif ($t === 'warehouse' || $t === 'stair') {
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
        if ($t === 'corr' || $t === 'scale') {
            if ($anyWall && $r < 140 && $wh < FOG_TOP_H) {
                $props[] = 'painting';
            } elseif ($r >= 140 && $r < 190 && $wh < FOG_TOP_H && !$tutCell && $guide === null) {
                $props[] = 'open_book';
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
            } elseif ($r >= 270 && $r < 400) {
                $props[] = 'painting';
            } elseif ($r >= 400 && $r < 416 && !$tutCell) {
                $props[] = 'vending';
                $interact = $vend;
            } elseif ($r >= 416 && $r < 436 && !$tutCell) {
                $props[] = 'door_fake';       // 開けると 15cm 奥が壁 / 1 畳の観葉植物部屋
            } elseif ($r >= 436 && $r < 452) {
                $props[] = 'furn_sunk';       // 壁や床にめり込んだ家具
            } elseif ($r >= 452 && $r < 462) {
                $props[] = 'window_ruin';
            } elseif ($r >= 462 && $r < 492 && $wh < FOG_TOP_H) {
                $props[] = 'board';           // 掲示板（ビジュアル API の写真が 1 枚貼ってある）
            } elseif ($r >= 492 && $r < 540 && $wh < FOG_TOP_H && !$tutCell) {
                $props[] = 'open_book';       // 壁際の床に開いたまま落ちている本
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
            } elseif ($r >= 86 && $r < 92 && $wh < FOG_TOP_H) {
                $props[] = 'floor_hole';      // 床の穴：落ちると別の階で目を覚ます
            } elseif ($r >= 92 && $r < 140 && $wh < FOG_TOP_H) {
                $props[] = 'open_book';       // 部屋の真ん中に開いたまま落ちている本
            }
        }
    }
    // 壁の小さな異変（置き物の壁と別の壁に）：覗くだけの高い壁穴・下半分が床に沈んだ扉・目線の高さのコンセント
    if (!in_array($t, ['warehouse', 'atrium', 'cab', 'stair', 'shaft'], true) && $spot === null && count($wallDirs) >= 1) {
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
        $interact = ['kind' => 'elevator', 'label' => '[E] ▲ ボタンを押す', 'cab' => [$gx, $gz - 1]];
    } elseif ($kindOf === 'cab_panel') {
        $interact = ['kind' => 'elevator_in', 'label' => '[E] ▲ ボタンを押す'];
    } elseif ($kindOf === 'steel_door') {
        $interact = ['kind' => 'steel_door', 'label' => '[E] 重い鉄扉を開ける'];
    } elseif ($kindOf === 'open_book' && $interact === null) {
        $interact = ['kind' => 'book', 'label' => '[E] 床の本を拾って読む'];
    }

    $warehouse = $t === 'warehouse' || ($t === 'shaft' && l0_is_warehouse($gx, $gz));
    $fogTop = $wh >= FOG_TOP_H;
    $noVisual = $warehouse || $t === 'cab' || !vis_props_allowed('lobby', false, $fogTop);
    if ($noVisual) {
        if ($kindOf === 'open_book') {
            $interact = null;
        }
        $props = vis_strip($props);   // 7 API の画像・本を使う置き物は置かない
    }
    return [
        'gx'        => $gx,
        'gz'        => $gz,
        'area'      => 'lobby',
        'biome'     => $warehouse ? 'warehouse' : ($t === 'cab' ? 'cab' : 'lobby'),
        'biomeName' => $warehouse ? '閉店後のスーパー / 地下倉庫' : 'Level 0 / ロビー',
        'outdoor'   => false,
        'wallH'     => $wh,
        'water'     => false,
        'isRareHybrid' => false,
        'isRoom'    => $t !== 'corr' && $t !== 'scale',
        'isDoorway' => false,
        'zone'      => $fogTop && $t !== 'atrium' ? ($t === 'stair' ? 'stair' : 'scale_high') : $t,
        'fogTop'    => $fogTop,
        // 7 API の画像・本を置かない：天井の無い区画・地下倉庫
        'noVisual'  => $noVisual,
        // 2 階（棟の中だけ）：階段室は {kind: shaft}、それ以外は 2 階のセルの完全なデータ（kind: floor）
        'up'        => $up,
        'stair'     => $stairInfo === null ? null : ['dir' => $stairInfo[0], 'part' => $stairInfo[1]],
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
        'lightBad'  => !$warehouse && $t !== 'cab' && ($h % 13 === 0),
    ];
}

/** 部屋（葉）の中央のセルの番号 */
function l0_leaf_center(array $L, int $id): int
{
    $minX = $minZ = PHP_INT_MAX;
    $maxX = $maxZ = -1;
    foreach ($L['leafOf'] as $j => $lid) {
        if ($lid !== $id) {
            continue;
        }
        $minX = min($minX, $j % L0_R);
        $maxX = max($maxX, $j % L0_R);
        $minZ = min($minZ, intdiv($j, L0_R));
        $maxZ = max($maxZ, intdiv($j, L0_R));
    }
    return intdiv($minX + $maxX, 2) + intdiv($minZ + $maxZ, 2) * L0_R;
}

/**
 * 1 マス分の完全なセルデータ（壁・辺の構造・オブジェクト・インタラクト）。
 * $area：'lobby'（Level 0。固定のスタート）か、遷移先のエリア（areas.php）
 */
function generate_world_cell(int $seed, int $gx, int $gz, bool $isRealDay = true, string $area = 'lobby'): ?array
{
    if ($area === 'lobby') {
        return l0_generate_cell($seed, $gx, $gz);
    }
    return area_generate_cell($seed, $area, $gx, $gz);
}

/**
 * 中心 (cx, cz) から半径 $radius のチャンク（(2r+1)×(2r+1)）を生成
 */
function generate_world_window(int $seed, int $cx, int $cz, int $radius = 4, bool $isRealDay = true, string $area = 'lobby'): array
{
    $cells = [];
    for ($dz = -$radius; $dz <= $radius; $dz++) {
        for ($dx = -$radius; $dx <= $radius; $dx++) {
            $cell = generate_world_cell($seed, $cx + $dx, $cz + $dz, $isRealDay, $area);
            if ($cell !== null) {
                $cells[] = $cell;
            }
        }
    }
    return $cells;
}
