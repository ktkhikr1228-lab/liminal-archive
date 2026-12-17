<?php
declare(strict_types=1);

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/layout.php';
require_once __DIR__ . '/areas.php';
require_once __DIR__ . '/lobby_map.php';

/**
 * 無限チャンク（∞ × ∞）の「部屋＋廊下」3D ワールド生成エンジン（PHP サーバー側）。
 *
 * 構造：
 * - 6×6 マスを 1 つのマクロ区画（1 バイオーム）とする
 * - 各区画の中央 3×3（lx=1..3, lz=1..3）は「広い部屋（Room）」
 * - lx=2, lz=2 のラインは隣接区画へ繋がる「幅 1 マスの廊下（Corridor）」
 * - 部屋と廊下の境目には垂れ壁・アーチ（doorway）を配置
 * - Level 0（ロビー）は 48×48 セルの有限マップ（lobby_map.php。docs/stage_map_v5 の Solid-First ＋重み付き A*）。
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
 * ==== Level 0（ロビー）：48×48 セルの有限マップ（lobby_map.php） ====
 * 掘っていないセルは躯体（null）。部屋は 1〜2 口の出入口（ドア枠・半分埋まったドア・低い壁穴・素の通路）と幅 1 マスの廊下でつながる。
 * 天井高：標準 3.2m・低天井 2.5m・広間 3.3m・吹き抜け 13.5m・スケール崩壊廊下 1.9〜14m・2 階建ての棟の 1 階 3.4m 以下。
 * セル (0,0) は地下倉庫の北端（鉄扉）、(0,-1) は開始部屋（照明のスイッチ）。シードはプレイごとにランダム。
 * L0_R は他エリア（areas.php）の 24×24 区画の部屋の中央を求める l0_leaf_center が使う
 */
const L0_R = 24;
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

/** セル (gx, gz) のマップと番号：[map, i]（躯体・マップの外は i = -1） */
function l0_locate(int $seed, int $gx, int $gz): array
{
    $M = lb_map($seed);
    return [$M, lb_index($M, $gx, $gz)];
}

/** セル (gx, gz) の dir 側に壁があるか（隣が躯体・別の部屋で出入口なし・仕切り壁なら壁） */
function l0_wall(int $seed, int $gx, int $gz, string $dir): bool
{
    [$M, $i] = l0_locate($seed, $gx, $gz);
    if ($i < 0) {
        return true;
    }
    [$dx, $dz] = ['N' => [0, -1], 'S' => [0, 1], 'W' => [-1, 0], 'E' => [1, 0]][$dir];
    $j = lb_index($M, $gx + $dx, $gz + $dz);
    return $j < 0 || !lb_open($M, $i, $j);
}

/** セルの部屋の種類・天井高（cm）・部屋の番号。躯体は ['solid', 0, -1] */
function l0_kind(int $seed, int $gx, int $gz): array
{
    [$M, $i] = l0_locate($seed, $gx, $gz);
    if ($i < 0) {
        return ['solid', 0, -1];
    }
    $t = $M['T'][$i];
    $rid = $M['RID'][$i];
    $h = $M['H'][$i] ?? L0_TYPE_H[$t];
    // 2 階建ての棟の 1 階：2 階の床スラブの下（3.4m 以下）
    if ($rid >= 0 && $rid === ($M['tags']['wing'] ?? -2)) {
        $h = min($h, DECK_CEIL);
    }
    return [$t, $h, $rid];
}

/** Level 0 の 1 セル分のデータ */
function l0_generate_cell(int $seed, int $gx, int $gz): ?array
{
    [$L, $i] = l0_locate($seed, $gx, $gz);
    if ($i < 0) {
        return null;   // 躯体（掘っていないセル）
    }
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
    $up = lb_up_cell($L, $i, $gx, $gz, $h2);
    if ($up === null && $t === 'warehouse' && l0_is_warehouse($gx, $gz)) {
        $up = l0_store_cell($gx, $gz, $h2);   // 真上のスーパー 1F バックヤード
    }
    $stairInfo = $L['stair'][$i] ?? null;
    $entry = isset($L['entries'][$i]);
    $dead = isset($L['dead'][$id]);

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
    } elseif ($t === 'warehouse' || $tutCell) {
        // 倉庫と開始部屋は固定の置き物だけ（壁のスイッチの周りを空けておく）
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
    if (!in_array($t, ['warehouse', 'atrium', 'cab', 'shaft'], true) && !$tutCell && $spot === null && count($wallDirs) >= 1) {
        $dir = $wallDirs[count($wallDirs) - 1];
        $r2 = $h2 % 1000;
        [$pdx, $pdz] = ['N' => [0, -1], 'S' => [0, 1], 'W' => [-1, 0], 'E' => [1, 0]][$dir];
        if ($r2 < 15 && lb_index($L, $gx + $pdx, $gz + $pdz) >= 0) {
            $edges[$dir] = 'peek';            // 覗き穴は向こうに部屋・廊下がある壁だけ（躯体を覗かせない）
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
    // 吹き抜け・スケール崩壊廊下の高い所は、白い霧ではなく天井のある高い空間（v5 の白フォグは採用しない）。
    // 7 API の画像・本は従来どおり天井 10m 以上の区画には置かない
    $tall = $wh >= FOG_TOP_H;
    $noVisual = $warehouse || $t === 'cab' || !vis_props_allowed('lobby', false, $tall);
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
        'zone'      => $tall && $t === 'scale' ? 'scale_high' : $t,
        'fogTop'    => false,
        // 7 API の画像・本を置かない：天井 10m 以上の区画・地下倉庫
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
        // 開始部屋の出入口（シードで東・西・北）：導入ムービーの視線と、スイッチ前に覗く融合体の位置に使う
        'startExit' => $gx === 0 && $gz === -1 ? ($L['exit'] ?? null) : null,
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
