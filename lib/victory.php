<?php
declare(strict_types=1);

require_once __DIR__ . '/othello.php';

/**
 * 勝利条件（6種類から3つ選択し、過半数で勝敗決定）。
 * board-shift の lib/game/victory.ts を忠実に移植。
 */

function get_victory_pool(): array
{
    return [
        [
            'id'          => 'othello_count',
            'title'       => 'オセロ制圧',
            'description' => '規定ターン終了時にオセロの石が多い',
            'category'    => 'othello',
            'timing'      => 'endgame',
        ],
        [
            'id'          => 'othello_corners',
            'title'       => '四隅の覇者',
            'description' => '終了時にオセロの角をより多く確保している',
            'category'    => 'othello',
            'timing'      => 'endgame',
        ],
        [
            'id'          => 'othello_combo',
            'title'       => '一撃4枚返し',
            'description' => 'オセロで1度に4枚以上ひっくり返す（先取）',
            'category'    => 'othello',
            'timing'      => 'instant',
        ],
        [
            'id'          => 'shogi_king',
            'title'       => '王将討伐',
            'description' => 'ミニ将棋で相手の王を取る（先取）',
            'category'    => 'shogi',
            'timing'      => 'instant',
        ],
        [
            'id'          => 'shogi_captures',
            'title'       => '駒狩りマスター',
            'description' => 'ミニ将棋で相手の駒を累計3枚獲得する（先取）',
            'category'    => 'shogi',
            'timing'      => 'instant',
        ],
        [
            'id'          => 'hybrid_gp',
            'title'       => 'GP長者',
            'description' => '規定ターン終了時に累計獲得GPが相手より多い',
            'category'    => 'hybrid',
            'timing'      => 'endgame',
        ],
    ];
}

function pick_victory_conditions_by_ids(array $ids): array
{
    $poolById = [];
    foreach (get_victory_pool() as $item) {
        $poolById[$item['id']] = $item;
    }
    $selected = [];
    foreach ($ids as $id) {
        if (isset($poolById[$id])) {
            $c = $poolById[$id];
            $c['claimedBy'] = null;
            $selected[] = $c;
        }
    }
    return $selected;
}

function pick_random_victory_conditions(int $count = 3, ?int $seed = null): array
{
    $pool = get_victory_pool();
    if ($seed !== null) {
        // 決定論的シャッフル（外部APIシード用）
        $n = count($pool);
        $s = abs($seed);
        for ($i = $n - 1; $i > 0; $i--) {
            $s = ($s * 1103515245 + 12345) & 0x7fffffff;
            $j = $s % ($i + 1);
            $tmp = $pool[$i];
            $pool[$i] = $pool[$j];
            $pool[$j] = $tmp;
        }
    } else {
        shuffle($pool);
    }

    $picked = array_slice($pool, 0, $count);
    foreach ($picked as &$c) {
        $c['claimedBy'] = null;
    }
    unset($c);
    return $picked;
}

function evaluate_single_condition(string $id, array $state): ?string
{
    switch ($id) {
        case 'othello_count':
            $counts = count_othello_stones($state['othelloBoard']);
            if ($counts['player'] > $counts['cpu']) return 'player';
            if ($counts['cpu'] > $counts['player']) return 'cpu';
            return null;

        case 'othello_corners':
            $corners = count_othello_corners($state['othelloBoard']);
            if ($corners['player'] > $corners['cpu']) return 'player';
            if ($corners['cpu'] > $corners['player']) return 'cpu';
            return null;

        case 'othello_combo':
            if ($state['maxOthelloFlipInOneMove']['player'] >= 4) return 'player';
            if ($state['maxOthelloFlipInOneMove']['cpu'] >= 4) return 'cpu';
            return null;

        case 'shogi_king':
            return $state['shogi']['kingCapturedBy'];

        case 'shogi_captures':
            if ($state['shogi']['capturedCount']['player'] >= 3) return 'player';
            if ($state['shogi']['capturedCount']['cpu'] >= 3) return 'cpu';
            return null;

        case 'hybrid_gp':
            if ($state['totalGpEarned']['player'] > $state['totalGpEarned']['cpu']) return 'player';
            if ($state['totalGpEarned']['cpu'] > $state['totalGpEarned']['player']) return 'cpu';
            return null;

        default:
            return null;
    }
}

function evaluate_victory_conditions(array $state, bool $isGameEnd): array
{
    $newlyClaimedByPlayer = 0;
    $newlyClaimedByCpu = 0;
    $updatedConditions = [];

    foreach ($state['conditions'] as $active) {
        if ($active['claimedBy'] !== null) {
            $updatedConditions[] = $active;
            continue;
        }

        if ($active['timing'] === 'instant' || $isGameEnd) {
            $result = evaluate_single_condition($active['id'], $state);
            if ($result === 'player') {
                $newlyClaimedByPlayer++;
            } elseif ($result === 'cpu') {
                $newlyClaimedByCpu++;
            }
            $active['claimedBy'] = $result;
        }
        $updatedConditions[] = $active;
    }

    $playerWins = 0;
    $cpuWins = 0;
    foreach ($updatedConditions as $c) {
        if ($c['claimedBy'] === 'player') $playerWins++;
        if ($c['claimedBy'] === 'cpu') $cpuWins++;
    }
    $majority = intdiv(count($updatedConditions), 2) + 1;

    $winner = null;
    $tiebreak = null;
    if ($playerWins >= $majority) {
        $winner = 'player';
    } elseif ($cpuWins >= $majority) {
        $winner = 'cpu';
    } elseif ($isGameEnd) {
        if ($playerWins > $cpuWins) {
            $winner = 'player';
        } elseif ($cpuWins > $playerWins) {
            $winner = 'cpu';
        } else {
            // 取った条件の数が同じなら、オセロの石の数 → 累計 GP の順で決める。
            // 石を先にするのは、GP長者を引いた試合で GP が二重に効かないようにするため
            $stones = count_othello_stones($state['othelloBoard']);
            $gp = $state['totalGpEarned'];
            if ($stones['player'] !== $stones['cpu']) {
                $winner = $stones['player'] > $stones['cpu'] ? 'player' : 'cpu';
                $tiebreak = 'stones';
            } elseif ($gp['player'] !== $gp['cpu']) {
                $winner = $gp['player'] > $gp['cpu'] ? 'player' : 'cpu';
                $tiebreak = 'gp';
            } else {
                $winner = 'draw';
            }
        }
    }

    return [
        'conditions'           => $updatedConditions,
        'newlyClaimedByPlayer' => $newlyClaimedByPlayer,
        'newlyClaimedByCpu'    => $newlyClaimedByCpu,
        'winner'               => $winner,
        'tiebreak'             => $tiebreak,   // 'stones' / 'gp' / null（決着の付け方。画面の説明用）
    ];
}
