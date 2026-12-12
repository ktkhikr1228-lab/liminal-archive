<?php
declare(strict_types=1);

/**
 * ミニ将棋（5x5）のルールと CPU。
 * board-shift の lib/game/shogi.ts を移植し、二歩（同じ列に未成の歩を打つ禁止）を追加。
 */

const SHOGI_SIZE = 5;

const SHOGI_PIECE_LABELS = [
    'king'   => ['base' => '王', 'promoted' => '王'],
    'rook'   => ['base' => '飛', 'promoted' => '龍'],
    'bishop' => ['base' => '角', 'promoted' => '馬'],
    'gold'   => ['base' => '金', 'promoted' => '金'],
    'pawn'   => ['base' => '歩', 'promoted' => 'と'],
];

const SHOGI_PIECE_VALUES = [
    'king'   => 100,
    'rook'   => 6,
    'bishop' => 6,
    'gold'   => 4,
    'pawn'   => 2,
];

function shogi_is_inside(int $row, int $col): bool
{
    return $row >= 0 && $row < SHOGI_SIZE && $col >= 0 && $col < SHOGI_SIZE;
}

function create_initial_shogi_state(): array
{
    $board = array_fill(0, SHOGI_SIZE, array_fill(0, SHOGI_SIZE, null));

    $cpuBack = ['rook', 'gold', 'king', 'gold', 'bishop'];
    foreach ($cpuBack as $col => $type) {
        $board[0][$col] = ['type' => $type, 'owner' => 'cpu', 'promoted' => false];
    }
    for ($col = 1; $col <= 3; $col++) {
        $board[1][$col] = ['type' => 'pawn', 'owner' => 'cpu', 'promoted' => false];
    }

    $playerBack = ['bishop', 'gold', 'king', 'gold', 'rook'];
    foreach ($playerBack as $col => $type) {
        $board[SHOGI_SIZE - 1][$col] = ['type' => $type, 'owner' => 'player', 'promoted' => false];
    }
    for ($col = 1; $col <= 3; $col++) {
        $board[SHOGI_SIZE - 2][$col] = ['type' => 'pawn', 'owner' => 'player', 'promoted' => false];
    }

    return [
        'board'          => $board,
        'hands'          => ['player' => [], 'cpu' => []],
        'capturedCount'  => ['player' => 0, 'cpu' => 0],
        'kingCapturedBy' => null,
    ];
}

function get_piece_moves(array $board, array $from, array $piece): array
{
    $forward = $piece['owner'] === 'player' ? -1 : 1;
    $targets = [];

    $addStep = function (int $dr, int $dc) use ($board, $from, $piece, &$targets): void {
        $r = $from['row'] + $dr;
        $c = $from['col'] + $dc;
        if (!shogi_is_inside($r, $c)) {
            return;
        }
        $dest = $board[$r][$c];
        // 結界（shield）が残っている相手の駒は取れない
        if ($dest === null || ($dest['owner'] !== $piece['owner'] && empty($dest['shield']))) {
            $targets[] = ['row' => $r, 'col' => $c];
        }
    };

    $addSlide = function (int $dr, int $dc) use ($board, $from, $piece, &$targets): void {
        $r = $from['row'] + $dr;
        $c = $from['col'] + $dc;
        while (shogi_is_inside($r, $c)) {
            $dest = $board[$r][$c];
            if ($dest === null) {
                $targets[] = ['row' => $r, 'col' => $c];
            } else {
                if ($dest['owner'] !== $piece['owner'] && empty($dest['shield'])) {
                    $targets[] = ['row' => $r, 'col' => $c];
                }
                break;
            }
            $r += $dr;
            $c += $dc;
        }
    };

    $addGoldSteps = function () use ($addStep, $forward): void {
        $addStep($forward, -1);
        $addStep($forward, 0);
        $addStep($forward, 1);
        $addStep(0, -1);
        $addStep(0, 1);
        $addStep(-$forward, 0);
    };

    $type = $piece['type'];
    $promoted = !empty($piece['promoted']);

    if ($type === 'king') {
        for ($dr = -1; $dr <= 1; $dr++) {
            for ($dc = -1; $dc <= 1; $dc++) {
                if ($dr !== 0 || $dc !== 0) {
                    $addStep($dr, $dc);
                }
            }
        }
    } elseif ($type === 'gold') {
        $addGoldSteps();
    } elseif ($type === 'pawn') {
        if ($promoted) {
            $addGoldSteps();
        } else {
            $addStep($forward, 0);
        }
    } elseif ($type === 'rook') {
        $addSlide(-1, 0);
        $addSlide(1, 0);
        $addSlide(0, -1);
        $addSlide(0, 1);
        if ($promoted) {
            $addStep(-1, -1);
            $addStep(-1, 1);
            $addStep(1, -1);
            $addStep(1, 1);
        }
    } elseif ($type === 'bishop') {
        $addSlide(-1, -1);
        $addSlide(-1, 1);
        $addSlide(1, -1);
        $addSlide(1, 1);
        if ($promoted) {
            $addStep(-1, 0);
            $addStep(1, 0);
            $addStep(0, -1);
            $addStep(0, 1);
        }
    }

    return $targets;
}

/**
 * 持ち駒を打てるマス一覧（歩の最奥段禁止 + 二歩禁止）
 */
function get_valid_drop_positions(array $board, string $pieceType, string $owner): array
{
    $positions = [];
    $lastRow = $owner === 'player' ? 0 : SHOGI_SIZE - 1;

    // 二歩チェック用：自分の未成の歩がある列を調べる
    $pawnCols = [];
    if ($pieceType === 'pawn') {
        for ($r = 0; $r < SHOGI_SIZE; $r++) {
            for ($c = 0; $c < SHOGI_SIZE; $c++) {
                $p = $board[$r][$c];
                if ($p !== null && $p['owner'] === $owner && $p['type'] === 'pawn' && empty($p['promoted'])) {
                    $pawnCols[$c] = true;
                }
            }
        }
    }

    for ($row = 0; $row < SHOGI_SIZE; $row++) {
        if ($pieceType === 'pawn' && $row === $lastRow) {
            continue;
        }
        for ($col = 0; $col < SHOGI_SIZE; $col++) {
            if ($pieceType === 'pawn' && isset($pawnCols[$col])) {
                continue;
            }
            if ($board[$row][$col] === null) {
                $positions[] = ['row' => $row, 'col' => $col];
            }
        }
    }

    return $positions;
}

function get_all_valid_shogi_actions(array $state, string $player): array
{
    $actions = [];

    for ($row = 0; $row < SHOGI_SIZE; $row++) {
        for ($col = 0; $col < SHOGI_SIZE; $col++) {
            $piece = $state['board'][$row][$col];
            if ($piece !== null && $piece['owner'] === $player) {
                $moves = get_piece_moves($state['board'], ['row' => $row, 'col' => $col], $piece);
                foreach ($moves as $to) {
                    $actions[] = [
                        'kind' => 'move',
                        'from' => ['row' => $row, 'col' => $col],
                        'to'   => $to,
                    ];
                }
            }
        }
    }

    $uniqueHandTypes = array_values(array_unique($state['hands'][$player]));
    foreach ($uniqueHandTypes as $pieceType) {
        $drops = get_valid_drop_positions($state['board'], $pieceType, $player);
        foreach ($drops as $to) {
            $actions[] = [
                'kind'      => 'drop',
                'pieceType' => $pieceType,
                'to'        => $to,
            ];
        }
    }

    return $actions;
}

/** 結界の残りターンを 1 つ減らす（ターン終了時） */
function tick_shogi_shields(array $shogi): array
{
    for ($r = 0; $r < SHOGI_SIZE; $r++) {
        for ($c = 0; $c < SHOGI_SIZE; $c++) {
            if (!empty($shogi['board'][$r][$c]['shield'])) {
                $shogi['board'][$r][$c]['shield']--;
            }
        }
    }
    return $shogi;
}

function is_king_in_check(array $board, string $defender): bool
{
    $kingPos = null;
    for ($r = 0; $r < SHOGI_SIZE; $r++) {
        for ($c = 0; $c < SHOGI_SIZE; $c++) {
            $p = $board[$r][$c];
            if ($p !== null && $p['owner'] === $defender && $p['type'] === 'king') {
                $kingPos = ['row' => $r, 'col' => $c];
                break 2;
            }
        }
    }
    if ($kingPos === null) {
        return false;
    }

    $attacker = $defender === 'player' ? 'cpu' : 'player';
    for ($r = 0; $r < SHOGI_SIZE; $r++) {
        for ($c = 0; $c < SHOGI_SIZE; $c++) {
            $p = $board[$r][$c];
            if ($p !== null && $p['owner'] === $attacker) {
                $moves = get_piece_moves($board, ['row' => $r, 'col' => $c], $p);
                foreach ($moves as $m) {
                    if ($m['row'] === $kingPos['row'] && $m['col'] === $kingPos['col']) {
                        return true;
                    }
                }
            }
        }
    }
    return false;
}

function apply_shogi_action(array $state, array $action, string $player): ?array
{
    $next = $state;
    $capturedPiece = null;
    $promoted = false;
    $kind = $action['kind'] ?? '';

    if ($kind === 'move') {
        $from = $action['from'] ?? null;
        $to   = $action['to'] ?? null;
        if (!is_array($from) || !is_array($to)) {
            return null;
        }
        $fr = (int)$from['row'];
        $fc = (int)$from['col'];
        $tr = (int)$to['row'];
        $tc = (int)$to['col'];
        if (!shogi_is_inside($fr, $fc) || !shogi_is_inside($tr, $tc)) {
            return null;
        }

        $piece = $next['board'][$fr][$fc];
        if ($piece === null || $piece['owner'] !== $player) {
            return null;
        }

        $legalTargets = get_piece_moves($next['board'], ['row' => $fr, 'col' => $fc], $piece);
        $isLegal = false;
        foreach ($legalTargets as $t) {
            if ($t['row'] === $tr && $t['col'] === $tc) {
                $isLegal = true;
                break;
            }
        }
        if (!$isLegal) {
            return null;
        }

        $target = $next['board'][$tr][$tc];
        if ($target !== null && $target['owner'] !== $player) {
            $capturedPiece = $target['type'];
            $next['capturedCount'][$player] += 1;
            if ($target['type'] === 'king') {
                $next['kingCapturedBy'] = $player;
            } else {
                $next['hands'][$player][] = $target['type'];
            }
        }

        $promotionRow = $player === 'player' ? 0 : SHOGI_SIZE - 1;
        $canPromote = empty($piece['promoted'])
            && $piece['type'] !== 'king'
            && $piece['type'] !== 'gold'
            && ($tr === $promotionRow || $fr === $promotionRow);

        if ($canPromote) {
            $promoted = true;
        }

        $next['board'][$fr][$fc] = null;
        $next['board'][$tr][$tc] = [
            'type'     => $piece['type'],
            'owner'    => $piece['owner'],
            'promoted' => !empty($piece['promoted']) || $canPromote,
            'shield'   => (int)($piece['shield'] ?? 0),
        ];
    } elseif ($kind === 'drop') {
        $pieceType = (string)($action['pieceType'] ?? '');
        $to = $action['to'] ?? null;
        if (!is_array($to) || !isset(SHOGI_PIECE_LABELS[$pieceType])) {
            return null;
        }
        $tr = (int)$to['row'];
        $tc = (int)$to['col'];
        if (!shogi_is_inside($tr, $tc)) {
            return null;
        }

        $handIdx = array_search($pieceType, $next['hands'][$player], true);
        if ($handIdx === false) {
            return null;
        }

        $validDrops = get_valid_drop_positions($next['board'], $pieceType, $player);
        $isLegal = false;
        foreach ($validDrops as $t) {
            if ($t['row'] === $tr && $t['col'] === $tc) {
                $isLegal = true;
                break;
            }
        }
        if (!$isLegal) {
            return null;
        }

        array_splice($next['hands'][$player], (int)$handIdx, 1);
        $next['board'][$tr][$tc] = [
            'type'     => $pieceType,
            'owner'    => $player,
            'promoted' => false,
        ];
    } else {
        return null;
    }

    $opponent = $player === 'player' ? 'cpu' : 'player';
    $gaveCheck = $next['kingCapturedBy'] === null && is_king_in_check($next['board'], $opponent);

    return [
        'state'         => $next,
        'capturedPiece' => $capturedPiece,
        'promoted'      => $promoted,
        'gaveCheck'     => $gaveCheck,
    ];
}

function choose_cpu_shogi_action(array $state, string $player = 'cpu'): ?array
{
    $actions = get_all_valid_shogi_actions($state, $player);
    if (empty($actions)) {
        return null;
    }

    $bestAction = $actions[0];
    $bestScore = -INF;
    $forwardSign = $player === 'cpu' ? 1 : -1;

    foreach ($actions as $action) {
        $res = apply_shogi_action($state, $action, $player);
        if ($res === null) {
            continue;
        }

        $score = mt_rand(0, 2000) / 1000.0;
        if ($res['capturedPiece'] !== null) {
            $score += SHOGI_PIECE_VALUES[$res['capturedPiece']] * 10;
        }
        if ($res['promoted']) {
            $score += 8;
        }
        if ($res['gaveCheck']) {
            $score += 6;
        }
        if ($action['kind'] === 'move') {
            $score += ($action['to']['row'] - $action['from']['row']) * $forwardSign * 1.5;
        }

        // 1 手先読み：相手の返しの手で、王が取られる／動かした駒が取り返されるなら減点
        $opponent = $player === 'cpu' ? 'player' : 'cpu';
        $to = $action['to'];
        $moved = $res['state']['board'][$to['row']][$to['col']];
        foreach (get_all_valid_shogi_actions($res['state'], $opponent) as $reply) {
            if ($reply['kind'] !== 'move') {
                continue;
            }
            $target = $res['state']['board'][$reply['to']['row']][$reply['to']['col']];
            if ($target === null) {
                continue;
            }
            if ($target['type'] === 'king') {
                $score -= 1000;
                break;
            }
            if ($reply['to'] == $to && $moved !== null) {
                $score -= SHOGI_PIECE_VALUES[$moved['type']] * 8;
            }
        }

        if ($score > $bestScore) {
            $bestScore = $score;
            $bestAction = $action;
        }
    }

    return $bestAction;
}
