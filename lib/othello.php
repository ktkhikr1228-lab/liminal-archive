<?php
declare(strict_types=1);

/**
 * オセロ（8x8）のルールと CPU。
 * board-shift の lib/game/othello.ts を PHP へ忠実に移植。
 *
 * セルの形式: null または ['owner' => 'player'|'cpu', 'lockedTurns' => int]
 */

const OTHELLO_SIZE = 6;   // 20 ターン（1 人 10 手）で盤が 6 割ほど埋まり、角の取り合いが起きる大きさ
const OTHELLO_DIRS = [
    [-1, -1], [-1, 0], [-1, 1],
    [0, -1],           [0, 1],
    [1, -1],  [1, 0],  [1, 1],
];

function othello_opponent(string $player): string
{
    return $player === 'player' ? 'cpu' : 'player';
}

function othello_is_inside(int $row, int $col): bool
{
    return $row >= 0 && $row < OTHELLO_SIZE && $col >= 0 && $col < OTHELLO_SIZE;
}

function create_initial_othello_board(): array
{
    $board = array_fill(0, OTHELLO_SIZE, array_fill(0, OTHELLO_SIZE, null));
    $mid = intdiv(OTHELLO_SIZE, 2);
    $board[$mid - 1][$mid - 1] = ['owner' => 'cpu',    'lockedTurns' => 0];
    $board[$mid][$mid]         = ['owner' => 'cpu',    'lockedTurns' => 0];
    $board[$mid - 1][$mid]     = ['owner' => 'player', 'lockedTurns' => 0];
    $board[$mid][$mid - 1]     = ['owner' => 'player', 'lockedTurns' => 0];
    return $board;
}

/**
 * (row, col) に player が置いたときに裏返る石の位置一覧 [['row' => r, 'col' => c], ...]
 */
function get_flippable_positions(array $board, int $row, int $col, string $player): array
{
    if (!othello_is_inside($row, $col) || $board[$row][$col] !== null) {
        return [];
    }

    $opponent = othello_opponent($player);
    $allFlips = [];

    foreach (OTHELLO_DIRS as [$dr, $dc]) {
        $lineFlips = [];
        $r = $row + $dr;
        $c = $col + $dc;

        while (othello_is_inside($r, $c)) {
            $cell = $board[$r][$c];
            if ($cell === null) {
                break;
            }
            if ($cell['owner'] === $opponent) {
                if (($cell['lockedTurns'] ?? 0) > 0) {
                    // ロック中の相手石は裏返せないため、この方向の挟み込みを中断
                    $lineFlips = [];
                    break;
                }
                $lineFlips[] = ['row' => $r, 'col' => $c];
                $r += $dr;
                $c += $dc;
            } elseif ($cell['owner'] === $player) {
                if (!empty($lineFlips)) {
                    array_push($allFlips, ...$lineFlips);
                }
                break;
            }
        }
    }

    return $allFlips;
}

function get_valid_othello_moves(array $board, string $player): array
{
    $moves = [];
    for ($row = 0; $row < OTHELLO_SIZE; $row++) {
        for ($col = 0; $col < OTHELLO_SIZE; $col++) {
            if (!empty(get_flippable_positions($board, $row, $col, $player))) {
                $moves[] = ['row' => $row, 'col' => $col];
            }
        }
    }
    return $moves;
}

/** $flipLock: 返した石にも付けるロックのターン数（カード「鉄壁」用。普段は 0） */
function apply_othello_move(array $board, array $pos, string $player, int $lockTurns = 0, int $flipLock = 0): ?array
{
    $row = (int)$pos['row'];
    $col = (int)$pos['col'];
    $flips = get_flippable_positions($board, $row, $col, $player);
    if (empty($flips)) {
        return null;
    }

    $nextBoard = $board; // PHP 配列は値コピー
    $nextBoard[$row][$col] = ['owner' => $player, 'lockedTurns' => $lockTurns];

    foreach ($flips as $flipPos) {
        $fr = $flipPos['row'];
        $fc = $flipPos['col'];
        if ($nextBoard[$fr][$fc] !== null) {
            $nextBoard[$fr][$fc] = ['owner' => $player, 'lockedTurns' => $flipLock];
        }
    }

    $isCorner = ($row === 0 || $row === OTHELLO_SIZE - 1)
        && ($col === 0 || $col === OTHELLO_SIZE - 1);

    return [
        'board'        => $nextBoard,
        'flippedCount' => count($flips),
        'flipped'      => $flips,
        'isCorner'     => $isCorner,
        'placedAt'     => ['row' => $row, 'col' => $col],
    ];
}

function tick_othello_locks(array $board): array
{
    for ($r = 0; $r < OTHELLO_SIZE; $r++) {
        for ($c = 0; $c < OTHELLO_SIZE; $c++) {
            if ($board[$r][$c] !== null && $board[$r][$c]['lockedTurns'] > 0) {
                $board[$r][$c]['lockedTurns'] = max(0, $board[$r][$c]['lockedTurns'] - 1);
            }
        }
    }
    return $board;
}

function count_othello_stones(array $board): array
{
    $counts = ['player' => 0, 'cpu' => 0];
    for ($r = 0; $r < OTHELLO_SIZE; $r++) {
        for ($c = 0; $c < OTHELLO_SIZE; $c++) {
            $cell = $board[$r][$c];
            if ($cell !== null) {
                $counts[$cell['owner']]++;
            }
        }
    }
    return $counts;
}

function count_othello_corners(array $board): array
{
    $corners = [
        [0, 0],
        [0, OTHELLO_SIZE - 1],
        [OTHELLO_SIZE - 1, 0],
        [OTHELLO_SIZE - 1, OTHELLO_SIZE - 1],
    ];
    $counts = ['player' => 0, 'cpu' => 0];
    foreach ($corners as [$r, $c]) {
        $cell = $board[$r][$c];
        if ($cell !== null) {
            $counts[$cell['owner']]++;
        }
    }
    return $counts;
}

function choose_cpu_othello_move(array $board, string $player = 'cpu'): ?array
{
    $validMoves = get_valid_othello_moves($board, $player);
    if (empty($validMoves)) {
        return null;
    }

    $bestMove = $validMoves[0];
    $bestScore = -INF;

    foreach ($validMoves as $move) {
        $r = $move['row'];
        $c = $move['col'];
        $flips = count(get_flippable_positions($board, $r, $c, $player));
        $isCorner = ($r === 0 || $r === OTHELLO_SIZE - 1) && ($c === 0 || $c === OTHELLO_SIZE - 1);
        $isEdge = $r === 0 || $r === OTHELLO_SIZE - 1 || $c === 0 || $c === OTHELLO_SIZE - 1;

        $score = $flips * 2 + ($isCorner ? 25 : 0) + ($isEdge ? 4 : 0) + (mt_rand(0, 2000) / 1000.0);
        if ($score > $bestScore) {
            $bestScore = $score;
            $bestMove = $move;
        }
    }

    return $bestMove;
}
