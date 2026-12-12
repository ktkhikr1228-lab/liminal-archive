<?php
declare(strict_types=1);

require_once __DIR__ . '/engine.php';

/**
 * GP で買うカード。
 *
 * - card_apply()  : カードを使う（GP を払い、お守り・反射を処理して効果を出す）
 * - card_choose() : そのカードをどこに使うか、使うと得かを決める（CPU と測定用）
 *
 * まだターンの流れ（ショップ・手札）と画面には組み込んでいない。仕組みが決まったらつなぐ。
 * カオス系（chaos = true）は、相手のお守り・反射の対象になる。
 * rare: 出やすさの段階（1 よく出る / 2 ふつう / 3 たまに）。強さの測定（tools/card_stats.php）の結果で付けた。
 *
 * 手に入れ方：4 ターンごと（1・5・9・13・17 ターン目の開始時）に両者が 1 枚ずつ引く。タダ。
 * 使うときにカードの値段ぶんの GP を払う。手札は 3 枚まで、1 ターンに使えるのは 1 枚まで。
 * 引き方は dealBias（0〜1）で決まる。0 は完全ランダム、1 は指向性あり（レア度・劣勢優勢・盤の状況で重み付け）。
 */

const CARD_HAND_MAX   = 3;
const CARD_DEAL_EVERY = 4;
const CARD_RARE_WEIGHT = [1 => 3.0, 2 => 2.0, 3 => 1.0];

const CARDS = [
    // id               名前              値段  型          カオス 盤
    ['id' => 'investment', 'rare' => 1,    'name' => '投資',           'cost' => 2,  'type' => '経済',   'chaos' => false, 'board' => 'any',
     'desc' => '払った 2 GP が、3 ターン後に 5 GP になって戻る'],
    ['id' => 'lock_stone', 'rare' => 1,    'name' => 'ロックストーン', 'cost' => 3,  'type' => '守り',   'chaos' => false, 'board' => 'othello',
     'desc' => '次に置く石を、相手の 2 手のあいだ裏返されなくする'],
    ['id' => 'one_flip', 'rare' => 2,      'name' => 'ひとつ返し',     'cost' => 5,  'type' => '攻め',   'chaos' => true,  'board' => 'othello',
     'desc' => '自分の石の隣にある相手の石を 1 枚裏返す（角以外）'],
    ['id' => 'barrier', 'rare' => 3,       'name' => '結界',           'cost' => 7,  'type' => '守り',   'chaos' => false, 'board' => 'shogi',
     'desc' => '将棋の自分の駒 1 枚を、相手の次の手で取られなくする'],
    ['id' => 'reflect', 'rare' => 2,       'name' => '反射',           'cost' => 8,  'type' => 'やり返し', 'chaos' => false, 'board' => 'any',
     'desc' => '次に受けたカオス系カードを、使った相手に跳ね返す'],
    ['id' => 'cross_convert', 'rare' => 1, 'name' => 'クロスコンバート', 'cost' => 5, 'type' => '交換',  'chaos' => false, 'board' => 'any',
     'desc' => 'オセロの石 1 枚 → 将棋の持ち駒の金 1 枚'],
    ['id' => 'charm', 'rare' => 1,         'name' => 'お守り',         'cost' => 5,  'type' => 'やり返し', 'chaos' => false, 'board' => 'any',
     'desc' => '次に受けたカオス系カードを 1 回だけ無効にする'],
    ['id' => 'promote', 'rare' => 1,       'name' => '昇格',           'cost' => 4,  'type' => '攻め',   'chaos' => false, 'board' => 'shogi',
     'desc' => '将棋の自分の駒 1 枚をその場で成らせる'],
    ['id' => 'tornado', 'rare' => 2,       'name' => '竜巻',           'cost' => 6,  'type' => 'カオス', 'chaos' => true,  'board' => 'othello',
     'desc' => '選んだ 3×3 の範囲を、ランダムに並べ替える（白黒の数はそのまま）'],
    ['id' => 'thief', 'rare' => 2,         'name' => '持ち駒泥棒',     'cost' => 6,  'type' => 'カオス', 'chaos' => true,  'board' => 'shogi',
     'desc' => '相手の持ち駒をランダムに 1 枚奪う'],
    ['id' => 'big_exchange', 'rare' => 1,  'name' => '大交換',         'cost' => 7,  'type' => '交換',   'chaos' => false, 'board' => 'any',
     'desc' => 'オセロの石 2 枚 → 将棋の持ち駒の飛車か角（ランダム）1 枚'],
    ['id' => 'defect', 'rare' => 2,        'name' => '寝返り',         'cost' => 7,  'type' => 'カオス', 'chaos' => true,  'board' => 'othello',
     'desc' => '相手の石からランダムに 3 枚を自分の色に変える（角は除く）'],
    ['id' => 'morph', 'rare' => 1,         'name' => '変身',           'cost' => 7,  'type' => 'カオス', 'chaos' => true,  'board' => 'shogi',
     'desc' => '相手の駒 1 枚を、ランダムな格下の駒に変える（飛・角 → 金か歩、金 → 歩。王は除く）'],
    ['id' => 'rotate', 'rare' => 2,        'name' => '回転',           'cost' => 8,  'type' => 'カオス', 'chaos' => true,  'board' => 'othello',
     'desc' => '盤を 3×3 の 4 区画に分け、1 区画を 90° 回す'],
    ['id' => 'flip_bomb', 'rare' => 3,     'name' => '反転爆弾',       'cost' => 10,  'type' => 'カオス', 'chaos' => true,  'board' => 'othello',
     'desc' => '選んだマスと上下左右の 5 マスの石の色を全部ひっくり返す（自分の石も）'],
    ['id' => 'traitor', 'rare' => 1,       'name' => '裏切り',         'cost' => 8,  'type' => 'カオス', 'chaos' => true,  'board' => 'shogi',
     'desc' => '相手の歩を 1 枚、自分の駒にする（寝返った直後に取られない歩だけ）'],
    ['id' => 'iron_wall', 'rare' => 1,     'name' => '鉄壁',           'cost' => 7,  'type' => '守り',   'chaos' => false, 'board' => 'othello',
     'desc' => '次の手で置いた石と返した石を全部、相手の 3 手のあいだ守る'],
    ['id' => 'rift', 'rare' => 3,          'name' => '地割れ',         'cost' => 12,  'type' => 'カオス', 'chaos' => true,  'board' => 'othello',
     'desc' => '縦か横の 1 列の石を全部消す'],
    ['id' => 'row_shift', 'rare' => 2,     'name' => '列ずらし',       'cost' => 9,  'type' => 'カオス', 'chaos' => true,  'board' => 'shogi',
     'desc' => '将棋の横 1 列を左右に 1 マスずらす（端の駒は反対の端へ）'],
    ['id' => 'force_shift', 'rare' => 3,   'name' => '強制シフト',     'cost' => 12, 'type' => '盤操作', 'chaos' => false, 'board' => 'any',
     'desc' => '手番を使わずに、このターン操作する盤を切り替える'],
    ['id' => 'big_rotate', 'rare' => 1,    'name' => '大回転',         'cost' => 5, 'type' => 'カオス', 'chaos' => true,  'board' => 'othello',
     'desc' => '4 区画すべてを、それぞれ 90° 回す'],
    ['id' => 'chaos', 'rare' => 1,         'name' => '大混乱',         'cost' => 5, 'type' => 'カオス', 'chaos' => true,  'board' => 'shogi',
     'desc' => '相手の駒の位置を、相手の駒どうしでランダムに入れ替える（王も動く）'],
    ['id' => 'stall', 'rare' => 2,         'name' => '足止め',         'cost' => 12, 'type' => '盤操作', 'chaos' => true,  'board' => 'any',
     'desc' => 'このターン、相手は打てない'],
    ['id' => 'rewrite', 'rare' => 1,       'name' => '条件の書き換え', 'cost' => 10, 'type' => '切り札', 'chaos' => false, 'board' => 'any',
     'desc' => 'まだ誰も取っていない勝利条件を 1 つ、別の条件に引き直す'],
    ['id' => 'cataclysm', 'rare' => 3,     'name' => '天変地異',       'cost' => 15, 'type' => '切り札', 'chaos' => true,  'board' => 'othello',
     'desc' => 'オセロの石の色をすべて入れ替える（角は除く。1 試合 1 回、最終ターンは使えない）'],
];

/** 実際に払う値段（全体の倍率と、負けている側の値引きを反映。最低 1） */
function card_cost(array $s, string $who, string $id): int
{
    $cost = card_def($id)['cost'] * (float)($s['costScale'] ?? 1.0);
    $disc = (float)($s['discountBehind'] ?? 1.0);
    if ($disc < 1.0 && cards_overall_lead($s, $who) <= -3) {
        $cost *= $disc;
    }
    return max(1, (int)ceil($cost - 1e-9));
}

function card_def(string $id): ?array
{
    foreach (CARDS as $c) {
        if ($c['id'] === $id) {
            return $c;
        }
    }
    return null;
}

/* ---------------- 評価（CPU がカードの得を測るため） ---------------- */

function cards_is_corner(int $r, int $c): bool
{
    return ($r === 0 || $r === OTHELLO_SIZE - 1) && ($c === 0 || $c === OTHELLO_SIZE - 1);
}

/** オセロの形勢（$who から見て）: 石の差 + 角 4 点 */
function othello_eval(array $board, string $who): int
{
    $opp = othello_opponent($who);
    $n = count_othello_stones($board);
    $k = count_othello_corners($board);
    return ($n[$who] - $n[$opp]) + 4 * ($k[$who] - $k[$opp]);
}

/** 将棋の形勢（$who から見て）: 駒の価値の差。王手されていたら減点 */
function shogi_eval(array $shogi, string $who): float
{
    $opp = $who === 'player' ? 'cpu' : 'player';
    $v = ['king' => 0, 'rook' => 6, 'bishop' => 6, 'gold' => 4, 'pawn' => 2];
    $score = 0.0;
    foreach ($shogi['board'] as $row) {
        foreach ($row as $p) {
            if ($p === null) {
                continue;
            }
            $val = $v[$p['type']] + (!empty($p['promoted']) && $p['type'] !== 'gold' && $p['type'] !== 'king' ? 2 : 0);
            $score += $p['owner'] === $who ? $val : -$val;
        }
    }
    foreach ($shogi['hands'][$who] as $t) {
        $score += $v[$t] * 0.8;
    }
    foreach ($shogi['hands'][$opp] as $t) {
        $score -= $v[$t] * 0.8;
    }
    if ($shogi['kingCapturedBy'] === $who) {
        $score += 100;
    } elseif ($shogi['kingCapturedBy'] === $opp) {
        $score -= 100;
    }
    if (is_king_in_check($shogi['board'], $who)) {
        $score -= 8;
    }
    if (is_king_in_check($shogi['board'], $opp)) {
        $score += 4;
    }
    return $score;
}

/** $who がこのターンに操作する盤 */
function cards_board_of(array $s, string $who): string
{
    if ($who === 'player') {
        return $s['activePlayerBoard'];
    }
    return $s['activePlayerBoard'] === 'othello' ? 'shogi' : 'othello';
}

/** 相手の石のうち、色を変えられるもの（ロック中でないもの） */
function cards_flippable_stones(array $board, string $owner, bool $skipCorners): array
{
    $out = [];
    for ($r = 0; $r < OTHELLO_SIZE; $r++) {
        for ($c = 0; $c < OTHELLO_SIZE; $c++) {
            $cell = $board[$r][$c];
            if ($cell !== null && $cell['owner'] === $owner && ($cell['lockedTurns'] ?? 0) === 0
                && !($skipCorners && cards_is_corner($r, $c))) {
                $out[] = [$r, $c];
            }
        }
    }
    return $out;
}

function cards_rotate_quadrant(array $board, int $q): array
{
    $h = intdiv(OTHELLO_SIZE, 2);
    $r0 = intdiv($q, 2) * $h;
    $c0 = ($q % 2) * $h;
    $copy = $board;
    for ($i = 0; $i < $h; $i++) {
        for ($j = 0; $j < $h; $j++) {
            // 時計回り: 新[i][j] = 旧[h-1-j][i]
            $board[$r0 + $i][$c0 + $j] = $copy[$r0 + $h - 1 - $j][$c0 + $i];
        }
    }
    return $board;
}

/** 将棋の駒の、価値の高い順の一覧（$owner の盤上の駒） */
function cards_pieces(array $shogi, string $owner, ?callable $filter = null): array
{
    $out = [];
    for ($r = 0; $r < SHOGI_SIZE; $r++) {
        for ($c = 0; $c < SHOGI_SIZE; $c++) {
            $p = $shogi['board'][$r][$c];
            if ($p !== null && $p['owner'] === $owner && ($filter === null || $filter($p, $r, $c))) {
                $out[] = ['row' => $r, 'col' => $c, 'piece' => $p];
            }
        }
    }
    usort($out, fn($a, $b) => (SHOGI_PIECE_VALUES[$b['piece']['type']] <=> SHOGI_PIECE_VALUES[$a['piece']['type']]));
    return $out;
}

/** $owner の駒 (r,c) が、相手の次の手で取られるか */
function cards_piece_attacked(array $shogi, int $r, int $c, string $owner): bool
{
    $opp = $owner === 'player' ? 'cpu' : 'player';
    foreach (get_all_valid_shogi_actions($shogi, $opp) as $a) {
        if ($a['kind'] === 'move' && $a['to']['row'] === $r && $a['to']['col'] === $c) {
            return true;
        }
    }
    return false;
}

/** 相手がこのターンに打つ最善手の「うまみ」（足止めの判断用） */
function cards_opponent_threat(array $s, string $who): int
{
    $opp = $who === 'player' ? 'cpu' : 'player';
    if (cards_board_of($s, $opp) === 'othello') {
        $mv = choose_cpu_othello_move($s['othelloBoard'], $opp);
        if ($mv === null) {
            return 0;
        }
        $f = count(get_flippable_positions($s['othelloBoard'], $mv['row'], $mv['col'], $opp));
        return $f + (cards_is_corner($mv['row'], $mv['col']) ? 6 : 0);
    }
    $a = choose_cpu_shogi_action($s['shogi'], $opp);
    if ($a === null) {
        return 0;
    }
    $res = apply_shogi_action($s['shogi'], $a, $opp);
    if ($res === null || $res['capturedPiece'] === null) {
        return 0;
    }
    return $res['capturedPiece'] === 'king' ? 50 : SHOGI_PIECE_VALUES[$res['capturedPiece']];
}

/* ---------------- どこに使うか・使うと得か ---------------- */

/**
 * $who がカード $id をどこに使うかを返す。使えない・得にならないなら null。
 * $requireBenefit = false なら、得かどうかは問わず使える対象を返す（反射で跳ね返すとき用）。
 * GP が足りるかはここでは見ない（card_apply が見る）。
 */
function card_choose(array $s, string $who, string $id, bool $requireBenefit = true): ?array
{
    $opp = $who === 'player' ? 'cpu' : 'player';
    $board = $s['othelloBoard'];
    $fx = $s['cardFx'];

    switch ($id) {
        case 'investment':
            foreach ($fx['investments'] as $inv) {
                if ($inv['who'] === $who) {
                    return null;
                }
            }
            return $s['turn'] + 3 <= $s['maxTurns'] ? [] : null;

        case 'lock_stone':
        case 'iron_wall':
            if (cards_board_of($s, $who) !== 'othello' || !empty($fx['lockNext'][$who]) || !empty($fx['ironWall'][$who])
                || ($who === 'player' && $s['pendingLockStone'])) {
                return null;
            }
            $mv = choose_cpu_othello_move($board, $who);
            if ($mv === null) {
                return null;
            }
            $f = count(get_flippable_positions($board, $mv['row'], $mv['col'], $who));
            $need = $id === 'iron_wall' ? 4 : 3;
            return (!$requireBenefit || $f >= $need || cards_is_corner($mv['row'], $mv['col'])) ? [] : null;

        case 'one_flip':
            $best = null;
            $bestGain = 0;
            foreach (cards_flippable_stones($board, $opp, true) as [$r, $c]) {
                $adj = false;
                foreach (OTHELLO_DIRS as [$dr, $dc]) {
                    $y = $r + $dr;
                    $x = $c + $dc;
                    if (othello_is_inside($y, $x) && $board[$y][$x] !== null && $board[$y][$x]['owner'] === $who) {
                        $adj = true;
                        break;
                    }
                }
                if (!$adj) {
                    continue;
                }
                $b = $board;
                $b[$r][$c] = ['owner' => $who, 'lockedTurns' => 0];
                // 角を相手に渡さないか（隣に相手が角を取れる形）までは見ない。単純に形勢の差
                $gain = othello_eval($b, $who) - othello_eval($board, $who);
                $isEdge = $r === 0 || $c === 0 || $r === OTHELLO_SIZE - 1 || $c === OTHELLO_SIZE - 1;
                $gain += $isEdge ? 1 : 0;
                if ($gain > $bestGain) {
                    $bestGain = $gain;
                    $best = ['row' => $r, 'col' => $c];
                }
            }
            return $best;

        case 'barrier':
            foreach (cards_pieces($s['shogi'], $who, fn($p) => empty($p['shield'])) as $p) {
                if (cards_piece_attacked($s['shogi'], $p['row'], $p['col'], $who)) {
                    if (!$requireBenefit || $p['piece']['type'] !== 'pawn' || $p['piece']['type'] === 'king') {
                        return ['row' => $p['row'], 'col' => $p['col']];
                    }
                }
            }
            return null;

        case 'reflect':
        case 'charm':
            return (empty($fx['reflect'][$who]) && empty($fx['charm'][$who])) ? [] : null;

        case 'cross_convert':
            if (in_array('gold', $s['shogi']['hands'][$who], true) || count_othello_stones($board)[$who] < 4) {
                return null;
            }
            return pick_stones_to_sacrifice($board, $who, 1) ? [] : null;

        case 'big_exchange':
            if (count_othello_stones($board)[$who] < 6
                || in_array('rook', $s['shogi']['hands'][$who], true) || in_array('bishop', $s['shogi']['hands'][$who], true)) {
                return null;
            }
            return pick_stones_to_sacrifice($board, $who, 2) ? [] : null;

        case 'promote':
            $c = cards_pieces($s['shogi'], $who, fn($p) => empty($p['promoted']) && in_array($p['type'], ['rook', 'bishop', 'pawn'], true));
            if (!$c) {
                return null;
            }
            if ($requireBenefit && $c[0]['piece']['type'] === 'pawn') {
                return null;   // 歩を金にするだけなら 6 GP は高い
            }
            return ['row' => $c[0]['row'], 'col' => $c[0]['col']];

        case 'tornado':
            $best = null;
            $bestScore = $requireBenefit ? 1 : PHP_INT_MIN;
            for ($r = 0; $r <= OTHELLO_SIZE - 3; $r++) {
                for ($c = 0; $c <= OTHELLO_SIZE - 3; $c++) {
                    $score = 0;
                    for ($i = 0; $i < 3; $i++) {
                        for ($j = 0; $j < 3; $j++) {
                            $cell = $board[$r + $i][$c + $j];
                            if ($cell === null) {
                                continue;
                            }
                            $w = cards_is_corner($r + $i, $c + $j) ? 5 : 1;
                            $score += $cell['owner'] === $opp ? $w : -$w;
                        }
                    }
                    if ($score > $bestScore) {
                        $bestScore = $score;
                        $best = ['row' => $r, 'col' => $c];
                    }
                }
            }
            return $best;

        case 'defect':
            return count(cards_flippable_stones($board, $opp, true)) >= ($requireBenefit ? 3 : 1) ? [] : null;

        case 'rotate':
        case 'big_rotate':
            $base = othello_eval($board, $who);
            if ($id === 'big_rotate') {
                $b = $board;
                for ($q = 0; $q < 4; $q++) {
                    $b = cards_rotate_quadrant($b, $q);
                }
                // 回した後に、自分が次に打てる手の多さも少し見る
                $gain = othello_eval($b, $who) - $base
                    + 0.3 * (count(get_valid_othello_moves($b, $who)) - count(get_valid_othello_moves($b, $opp)));
                return (!$requireBenefit || $gain >= 2) ? [] : null;
            }
            $best = null;
            $bestGain = $requireBenefit ? 1.9 : -INF;
            for ($q = 0; $q < 4; $q++) {
                $b = cards_rotate_quadrant($board, $q);
                $gain = othello_eval($b, $who) - $base
                    + 0.3 * (count(get_valid_othello_moves($b, $who)) - count(get_valid_othello_moves($b, $opp)));
                if ($gain > $bestGain) {
                    $bestGain = $gain;
                    $best = ['quadrant' => $q];
                }
            }
            return $best;

        case 'flip_bomb':
            $best = null;
            $bestGain = $requireBenefit ? 1 : PHP_INT_MIN;
            for ($r = 1; $r < OTHELLO_SIZE - 1; $r++) {
                for ($c = 1; $c < OTHELLO_SIZE - 1; $c++) {
                    $b = card_effect_flip_bomb($board, $r, $c);
                    $gain = othello_eval($b, $who) - othello_eval($board, $who);
                    if ($gain > $bestGain) {
                        $bestGain = $gain;
                        $best = ['row' => $r, 'col' => $c];
                    }
                }
            }
            return $best;

        case 'rift':
            $best = null;
            $bestGain = $requireBenefit ? 1 : PHP_INT_MIN;
            for ($i = 0; $i < OTHELLO_SIZE; $i++) {
                foreach (['row', 'col'] as $axis) {
                    $b = card_effect_rift($board, $axis, $i);
                    $gain = othello_eval($b, $who) - othello_eval($board, $who);
                    if ($gain > $bestGain) {
                        $bestGain = $gain;
                        $best = ['axis' => $axis, 'index' => $i];
                    }
                }
            }
            return $best;

        case 'cataclysm':
            if (!empty($fx['cataclysm'][$who]) || $s['turn'] >= $s['maxTurns']) {
                return null;
            }
            if (!$requireBenefit) {
                return [];
            }
            // 終盤（残り 3 ターン以内）で、オセロの形勢が 4 以上負けているとき
            return ($s['turn'] >= $s['maxTurns'] - 3 && othello_eval($board, $who) <= -4) ? [] : null;

        case 'thief':
            return !empty($s['shogi']['hands'][$opp]) ? [] : null;

        case 'morph':
            $c = cards_pieces($s['shogi'], $opp, fn($p) => $p['type'] !== 'king' && empty($p['shield'])
                && ($p['type'] !== 'pawn' || !empty($p['promoted'])));
            if (!$c) {
                return $requireBenefit ? null : (($p = cards_pieces($s['shogi'], $opp, fn($p) => $p['type'] !== 'king')) ? ['row' => $p[0]['row'], 'col' => $p[0]['col']] : null);
            }
            return ['row' => $c[0]['row'], 'col' => $c[0]['col']];

        case 'traitor':
            $c = cards_pieces($s['shogi'], $opp, fn($p) => $p['type'] === 'pawn' && empty($p['shield']));
            // 寝返らせた直後に相手に取られない歩だけ（取られる歩を寝返らせると、相手にタダで駒を渡すことになる）
            foreach ($c as $p) {
                $after = $s['shogi'];
                $after['board'][$p['row']][$p['col']]['owner'] = $who;
                if (!cards_piece_attacked($after, $p['row'], $p['col'], $who)) {
                    return ['row' => $p['row'], 'col' => $p['col']];
                }
            }
            return (!$requireBenefit && $c) ? ['row' => $c[0]['row'], 'col' => $c[0]['col']] : null;

        case 'row_shift':
            $best = null;
            $base = shogi_eval($s['shogi'], $who);
            $bestGain = $requireBenefit ? 2 : -INF;
            for ($r = 0; $r < SHOGI_SIZE; $r++) {
                foreach ([-1, 1] as $dir) {
                    $sh = card_effect_row_shift($s['shogi'], $r, $dir);
                    // ずらした後、自分が次に取れる駒と、相手に取られる駒を見る
                    $gain = shogi_eval($sh, $who) - $base
                        + cards_best_capture($sh, $who) * 0.5 - cards_best_capture($sh, $opp) * 0.5;
                    if ($gain > $bestGain) {
                        $bestGain = $gain;
                        $best = ['row' => $r, 'dir' => $dir];
                    }
                }
            }
            return $best;

        case 'force_shift':
            if ($who !== 'player' || $s['shiftedThisTurn']) {
                return null;   // CPU は強制シフトを使わない
            }
            $here = cards_my_move_value($s, $who, $s['activePlayerBoard']);
            $there = cards_my_move_value($s, $who, $s['activePlayerBoard'] === 'othello' ? 'shogi' : 'othello');
            return (!$requireBenefit || $there >= $here + 4) ? [] : null;

        case 'chaos':
            $n = count(cards_pieces($s['shogi'], $opp, fn($p) => empty($p['shield'])));
            if ($n < 3) {
                return null;
            }
            // 自分の駒の損得で負けているときに荒らす
            return (!$requireBenefit || shogi_eval($s['shogi'], $who) <= 0) ? [] : null;

        case 'stall':
            return (!$requireBenefit || cards_opponent_threat($s, $who) >= 5) ? [] : null;

        case 'rewrite':
            $pool = array_column(get_victory_pool(), 'id');
            $present = array_column($s['conditions'], 'id');
            if (count(array_diff($pool, $present)) === 0) {
                return null;
            }
            foreach ($s['conditions'] as $i => $c) {
                if ($c['claimedBy'] !== null) {
                    continue;
                }
                $now = evaluate_single_condition($c['id'], $s);
                // 相手が今リードしている条件か、ほぼ誰も取らない「王将討伐」を引き直す
                if (!$requireBenefit || $now === $opp || $c['id'] === 'shogi_king') {
                    return ['index' => $i];
                }
            }
            return null;
    }
    return null;
}

/** そのターン、盤 $board で打てる最善手のうまみ（強制シフトの判断用） */
function cards_my_move_value(array $s, string $who, string $board): int
{
    if ($board === 'othello') {
        $m = choose_cpu_othello_move($s['othelloBoard'], $who);
        if ($m === null) {
            return 0;
        }
        $f = count(get_flippable_positions($s['othelloBoard'], $m['row'], $m['col'], $who));
        return intdiv($f, 2) + ($f >= 4 ? 2 : 0) + (cards_is_corner($m['row'], $m['col']) ? 7 : 0);
    }
    $a = choose_cpu_shogi_action($s['shogi'], $who);
    if ($a === null) {
        return 0;
    }
    $r = apply_shogi_action($s['shogi'], $a, $who);
    if ($r === null) {
        return 0;
    }
    return ($r['capturedPiece'] === 'king' ? 50 : (GP_RULES['capture'][$r['capturedPiece']] ?? 0) * 2) + ($r['promoted'] ? 2 : 0);
}

/** $who が次の手で取れる一番高い駒の価値 */
function cards_best_capture(array $shogi, string $who): int
{
    $best = 0;
    foreach (get_all_valid_shogi_actions($shogi, $who) as $a) {
        if ($a['kind'] !== 'move') {
            continue;
        }
        $t = $shogi['board'][$a['to']['row']][$a['to']['col']];
        if ($t !== null && $t['owner'] !== $who) {
            $best = max($best, $t['type'] === 'king' ? 30 : SHOGI_PIECE_VALUES[$t['type']]);
        }
    }
    return $best;
}

/* ---------------- 効果 ---------------- */

function card_effect_flip_bomb(array $board, int $r, int $c): array
{
    // 十字（中心と上下左右）の 5 マス
    foreach ([[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]] as [$i, $j]) {
        $cell = $board[$r + $i][$c + $j] ?? null;
        if ($cell !== null && ($cell['lockedTurns'] ?? 0) === 0) {
            $board[$r + $i][$c + $j]['owner'] = othello_opponent($cell['owner']);
        }
    }
    return $board;
}

function card_effect_rift(array $board, string $axis, int $i): array
{
    for ($k = 0; $k < OTHELLO_SIZE; $k++) {
        if ($axis === 'row') {
            $board[$i][$k] = null;
        } else {
            $board[$k][$i] = null;
        }
    }
    return $board;
}

function card_effect_row_shift(array $shogi, int $r, int $dir): array
{
    $row = $shogi['board'][$r];
    $new = [];
    for ($c = 0; $c < SHOGI_SIZE; $c++) {
        $new[($c + $dir + SHOGI_SIZE) % SHOGI_SIZE] = $row[$c];
    }
    ksort($new);
    $shogi['board'][$r] = array_values($new);
    return $shogi;
}

/** 効果だけを出す（GP や お守り・反射は見ない）。対象が不正なら null */
function card_effect(array $s, string $who, string $id, array $t): ?array
{
    $opp = $who === 'player' ? 'cpu' : 'player';
    switch ($id) {
        case 'investment':
            $s['cardFx']['investments'][] = ['who' => $who, 'due' => $s['turn'] + 3, 'amount' => 5];
            return $s;

        case 'lock_stone':
            $s['cardFx']['lockNext'][$who] = true;   // 相手の 2 手（lockedTurns 4）。エンジン側で付ける
            return $s;

        case 'iron_wall':
            $s['cardFx']['ironWall'][$who] = true;
            return $s;

        case 'one_flip':
            $cell = $s['othelloBoard'][$t['row']][$t['col']] ?? null;
            if ($cell === null || $cell['owner'] !== $opp || cards_is_corner($t['row'], $t['col']) || ($cell['lockedTurns'] ?? 0) > 0) {
                return null;
            }
            $s['othelloBoard'][$t['row']][$t['col']]['owner'] = $who;
            return $s;

        case 'barrier':
            $p = $s['shogi']['board'][$t['row']][$t['col']] ?? null;
            if ($p === null || $p['owner'] !== $who) {
                return null;
            }
            $s['shogi']['board'][$t['row']][$t['col']]['shield'] = 2;
            return $s;

        case 'reflect':
            $s['cardFx']['reflect'][$who] = 1;
            return $s;

        case 'charm':
            $s['cardFx']['charm'][$who] = 1;
            return $s;

        case 'cross_convert':
        case 'big_exchange':
            $need = $id === 'cross_convert' ? 1 : 2;
            $stones = pick_stones_to_sacrifice($s['othelloBoard'], $who, $need);
            if ($stones === null) {
                return null;
            }
            foreach ($stones as $st) {
                $s['othelloBoard'][$st['row']][$st['col']] = null;
            }
            $s['shogi']['hands'][$who][] = $id === 'cross_convert' ? 'gold' : (mt_rand(0, 1) === 0 ? 'rook' : 'bishop');
            return $s;

        case 'promote':
            $p = $s['shogi']['board'][$t['row']][$t['col']] ?? null;
            if ($p === null || $p['owner'] !== $who || !empty($p['promoted']) || !in_array($p['type'], ['rook', 'bishop', 'pawn'], true)) {
                return null;
            }
            $s['shogi']['board'][$t['row']][$t['col']]['promoted'] = true;
            return $s;

        case 'tornado':
            $cells = [];
            for ($i = 0; $i < 3; $i++) {
                for ($j = 0; $j < 3; $j++) {
                    $cells[] = $s['othelloBoard'][$t['row'] + $i][$t['col'] + $j] ?? null;
                }
            }
            shuffle($cells);
            $k = 0;
            for ($i = 0; $i < 3; $i++) {
                for ($j = 0; $j < 3; $j++) {
                    $s['othelloBoard'][$t['row'] + $i][$t['col'] + $j] = $cells[$k++];
                }
            }
            return $s;

        case 'defect':
            $list = cards_flippable_stones($s['othelloBoard'], $opp, true);
            if (!$list) {
                return null;
            }
            shuffle($list);
            foreach (array_slice($list, 0, 3) as [$r, $c]) {
                $s['othelloBoard'][$r][$c]['owner'] = $who;
            }
            return $s;

        case 'rotate':
            $s['othelloBoard'] = cards_rotate_quadrant($s['othelloBoard'], (int)$t['quadrant']);
            return $s;

        case 'big_rotate':
            for ($q = 0; $q < 4; $q++) {
                $s['othelloBoard'] = cards_rotate_quadrant($s['othelloBoard'], $q);
            }
            return $s;

        case 'flip_bomb':
            $s['othelloBoard'] = card_effect_flip_bomb($s['othelloBoard'], (int)$t['row'], (int)$t['col']);
            return $s;

        case 'rift':
            $s['othelloBoard'] = card_effect_rift($s['othelloBoard'], $t['axis'], (int)$t['index']);
            return $s;

        case 'cataclysm':
            for ($r = 0; $r < OTHELLO_SIZE; $r++) {
                for ($c = 0; $c < OTHELLO_SIZE; $c++) {
                    if ($s['othelloBoard'][$r][$c] !== null && ($s['othelloBoard'][$r][$c]['lockedTurns'] ?? 0) === 0 && !cards_is_corner($r, $c)) {
                        $s['othelloBoard'][$r][$c]['owner'] = othello_opponent($s['othelloBoard'][$r][$c]['owner']);
                    }
                }
            }
            $s['cardFx']['cataclysm'][$who] = true;
            return $s;

        case 'thief':
            if (empty($s['shogi']['hands'][$opp])) {
                return null;
            }
            $i = array_rand($s['shogi']['hands'][$opp]);
            $s['shogi']['hands'][$who][] = $s['shogi']['hands'][$opp][$i];
            array_splice($s['shogi']['hands'][$opp], $i, 1);
            return $s;

        case 'morph':
            $p = $s['shogi']['board'][$t['row']][$t['col']] ?? null;
            if ($p === null || $p['owner'] !== $opp || $p['type'] === 'king' || !empty($p['shield'])) {
                return null;
            }
            // 必ず格下にする：飛・角 → 金か歩、金 → 歩、成り駒 → 成る前の駒か歩
            if (!empty($p['promoted'])) {
                $types = [$p['type'], 'pawn'];
            } elseif ($p['type'] === 'rook' || $p['type'] === 'bishop') {
                $types = ['gold', 'pawn'];
            } elseif ($p['type'] === 'gold') {
                $types = ['pawn'];
            } else {
                return null;   // 成っていない歩はこれ以上下がらない
            }
            $s['shogi']['board'][$t['row']][$t['col']] = ['type' => $types[array_rand($types)], 'owner' => $opp, 'promoted' => false];
            return $s;

        case 'traitor':
            $p = $s['shogi']['board'][$t['row']][$t['col']] ?? null;
            if ($p === null || $p['owner'] !== $opp || $p['type'] !== 'pawn' || !empty($p['shield'])) {
                return null;
            }
            $s['shogi']['board'][$t['row']][$t['col']]['owner'] = $who;
            return $s;

        case 'row_shift':
            $s['shogi'] = card_effect_row_shift($s['shogi'], (int)$t['row'], (int)$t['dir']);
            return $s;

        case 'force_shift':
            if ($who !== 'player' || $s['shiftedThisTurn']) {
                return null;
            }
            $s['shiftedThisTurn'] = true;
            $s['activePlayerBoard'] = $s['activePlayerBoard'] === 'othello' ? 'shogi' : 'othello';
            return $s;

        case 'chaos':
            $pos = [];
            $pieces = [];
            for ($r = 0; $r < SHOGI_SIZE; $r++) {
                for ($c = 0; $c < SHOGI_SIZE; $c++) {
                    $p = $s['shogi']['board'][$r][$c];
                    if ($p !== null && $p['owner'] === $opp && empty($p['shield'])) {
                        $pos[] = [$r, $c];
                        $pieces[] = $p;
                    }
                }
            }
            if (count($pieces) < 2) {
                return null;
            }
            shuffle($pieces);
            foreach ($pos as $k => [$r, $c]) {
                $s['shogi']['board'][$r][$c] = $pieces[$k];
            }
            return $s;

        case 'stall':
            $s['cardFx']['stalled'][$opp] = true;
            return $s;

        case 'rewrite':
            $i = (int)$t['index'];
            if (!isset($s['conditions'][$i]) || $s['conditions'][$i]['claimedBy'] !== null) {
                return null;
            }
            $present = array_column($s['conditions'], 'id');
            $cands = array_values(array_diff(array_column(get_victory_pool(), 'id'), $present));
            if (!$cands) {
                return null;
            }
            $new = pick_victory_conditions_by_ids([$cands[array_rand($cands)]]);
            $s['conditions'][$i] = $new[0];
            return $s;
    }
    return null;
}

/**
 * カードを使う。GP が足りない・対象が不正なら null。
 * 相手がお守りを持っていればカオス系は無効、反射を持っていれば跳ね返る（使った側に効く）。
 */
function card_apply(array $s, string $who, string $id, ?array $target = null): ?array
{
    $def = card_def($id);
    if ($def === null || $s['status'] !== 'playing') {
        return null;
    }
    $cost = card_cost($s, $who, $id);
    if ($s['gp'][$who] < $cost) {
        return null;
    }
    $target = $target ?? card_choose($s, $who, $id, false);
    if ($target === null) {
        return null;
    }
    $opp = $who === 'player' ? 'cpu' : 'player';
    $whoName = $who === 'player' ? 'あなた' : 'CPU';

    $s['gp'][$who] -= $cost;
    $s['cardsUsed'][$who][] = $id;
    if (isset($s['skillsUsed'][$who])) {
        $s['skillsUsed'][$who]++;
    }

    if ($def['chaos'] && !empty($s['cardFx']['charm'][$opp])) {
        $s['cardFx']['charm'][$opp] = 0;
        append_log($s, "{$whoName}の「{$def['name']}」は、お守りで防がれた！");
        return $s;
    }
    if ($def['chaos'] && !empty($s['cardFx']['reflect'][$opp])) {
        $s['cardFx']['reflect'][$opp] = 0;
        $back = card_choose($s, $opp, $id, false);
        $res = ($back === null ? null : card_effect($s, $opp, $id, $back)) ?? $s;
        append_log($res, "{$whoName}の「{$def['name']}」は、反射で跳ね返された！");
        return $res;
    }

    $res = card_effect($s, $who, $id, $target);
    if ($res === null) {
        return null;
    }
    append_log($res, "{$whoName}が「{$def['name']}」を使った！");
    return $res;
}

/* ---------------- 配る・手札・使う ---------------- */

/** $who から見た全体の形勢（オセロ + 将棋 + 取った勝利条件） */
function cards_overall_lead(array $s, string $who): float
{
    $opp = $who === 'player' ? 'cpu' : 'player';
    $claimed = 0;
    foreach ($s['conditions'] as $c) {
        if ($c['claimedBy'] === $who) {
            $claimed++;
        } elseif ($c['claimedBy'] === $opp) {
            $claimed--;
        }
    }
    return othello_eval($s['othelloBoard'], $who) + 0.5 * shogi_eval($s['shogi'], $who) + 10 * $claimed;
}

/** 指向性ありのときの重み（dealBias = 1 のときの値）。完全ランダムなら全部 1 */
function card_directed_weight(array $s, string $who, array $card): float
{
    $w = CARD_RARE_WEIGHT[$card['rare']] ?? 1.0;
    $lead = cards_overall_lead($s, $who);
    if ($lead <= -3) {                       // 負けている：逆転できるカードが出やすい
        if ($card['chaos'] || $card['type'] === '切り札') {
            // comebackBoost なら、強いカオス系もレア度を無視して出やすくする
            $w = !empty($s['comebackBoost']) ? CARD_RARE_WEIGHT[1] * 2.0 : $w * 2.0;
        }
        if ($card['type'] === 'やり返し') {
            $w *= 1.5;
        }
        if ($card['type'] === '守り') {
            $w *= 0.6;
        }
    } elseif ($lead >= 3) {                  // 勝っている：守りが出やすく、荒らすカードは出にくい
        if ($card['type'] === '守り' || $card['type'] === 'やり返し') {
            $w *= 2.0;
        }
        if ($card['chaos']) {
            $w *= 0.6;
        }
    }
    // 盤の状況：相手に角を取られそう／自分の駒が狙われている
    $opp = $who === 'player' ? 'cpu' : 'player';
    if ($card['board'] === 'othello') {
        foreach (get_valid_othello_moves($s['othelloBoard'], $opp) as $m) {
            if (cards_is_corner($m['row'], $m['col'])) {
                $w *= 1.3;
                break;
            }
        }
    }
    if ($card['id'] === 'barrier' || $card['id'] === 'charm') {
        foreach (cards_pieces($s['shogi'], $who, fn($p) => $p['type'] !== 'pawn') as $p) {
            if (cards_piece_attacked($s['shogi'], $p['row'], $p['col'], $who)) {
                $w *= 1.5;
                break;
            }
        }
    }
    return $w;
}

/** 1 枚引く。$bias = 0 で完全ランダム、1 で指向性あり、間はその中間 */
function card_draw(array $s, string $who, float $bias): string
{
    $weights = [];
    foreach (CARDS as $c) {
        $weights[$c['id']] = $bias <= 0 ? 1.0 : pow(card_directed_weight($s, $who, $c), $bias);
    }
    $sum = array_sum($weights);
    $x = mt_rand() / mt_getrandmax() * $sum;
    foreach ($weights as $id => $w) {
        $x -= $w;
        if ($x <= 0) {
            return $id;
        }
    }
    return array_key_last($weights);
}

/** 手札が 3 枚を超えたら、出やすい（＝弱めの）カード、同じなら安いカードから捨てる */
function card_trim_hand(array $hand): array
{
    if (count($hand) <= CARD_HAND_MAX) {
        return $hand;
    }
    usort($hand, function ($a, $b) {
        $da = card_def($a);
        $db = card_def($b);
        return [$db['rare'], $db['cost']] <=> [$da['rare'], $da['cost']];
    });
    return array_slice($hand, 0, CARD_HAND_MAX);
}

/** 両者に 1 枚ずつ配る（ターン開始時に呼ぶ） */
function cards_deal_both(array $s): array
{
    $bias = (float)($s['dealBias'] ?? 0.0);
    foreach (['player', 'cpu'] as $who) {
        $id = card_draw($s, $who, $bias);
        $s['cardHand'][$who][] = $id;
        $s['cardsDrawn'][$who][] = $id;
        $s['cardHand'][$who] = card_trim_hand($s['cardHand'][$who]);
    }
    return $s;
}

/** 手札から、使うと得なカードを 1 枚使う（CPU と測定用）。使わなければそのまま */
function cards_use_one(array $s, string $who): array
{
    $hand = $s['cardHand'][$who] ?? [];
    // 高いカードから試す（強い手を優先）
    usort($hand, fn($a, $b) => card_def($b)['cost'] <=> card_def($a)['cost']);
    foreach ($hand as $id) {
        if ($s['gp'][$who] < card_cost($s, $who, $id)) {
            continue;
        }
        $t = card_choose($s, $who, $id, true);
        if ($t === null) {
            continue;
        }
        $next = card_apply($s, $who, $id, $t);
        if ($next === null) {
            continue;
        }
        $i = array_search($id, $next['cardHand'][$who], true);
        array_splice($next['cardHand'][$who], (int)$i, 1);
        return $next;
    }
    return $s;
}

/** エンジンから呼ばれる：CPU のカード（プレイヤーが打った後、CPU が打つ前） */
function cards_cpu_turn(array $s): array
{
    if (empty($s['cardsEnabled'])) {
        return $s;
    }
    for ($i = 0; $i < (int)($s['cardsPerTurn'] ?? 1); $i++) {
        $s = cards_use_one($s, 'cpu');
    }
    return $s;
}

/** エンジンから呼ばれる：ターン開始時に配る */
function cards_on_turn_start(array $s): array
{
    if (empty($s['cardsEnabled'])) {
        return $s;
    }
    if (($s['turn'] - 1) % (int)($s['dealEvery'] ?? CARD_DEAL_EVERY) === 0) {
        $s = cards_deal_both($s);
    }
    return $s;
}
