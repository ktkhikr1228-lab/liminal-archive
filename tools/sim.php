<?php
declare(strict_types=1);

require_once __DIR__ . '/../lib/engine.php';

/**
 * CLI シミュレーション検証スクリプト。
 * 1. 二歩禁止の単体チェック
 * 2. 200局のフル対局（GPスキル・時間切れ自動着手を含む）で無限ループや不正盤面がないことを検証
 */

// 1) 二歩禁止チェック
$shogi = create_initial_shogi_state();
$shogi['hands']['player'][] = 'pawn';
$drops = get_valid_drop_positions($shogi['board'], 'pawn', 'player');
foreach ($drops as $d) {
    if ($d['row'] === 0) {
        fwrite(STDERR, "FAIL: 歩を最奥段(row=0)に打ててしまった\n");
        exit(1);
    }
    if (in_array($d['col'], [1, 2, 3], true)) {
        fwrite(STDERR, "FAIL: 二歩違反（col={$d['col']} に未成の歩があるのに打ててしまった）\n");
        exit(1);
    }
}
echo "[OK] 二歩禁止・最奥段禁止チェック通過（合法打ちマス数: " . count($drops) . "）\n";

// 2) 200局シミュレーション
$games = 200;
$stats = ['player' => 0, 'cpu' => 0, 'draw' => 0];
$skillsUsed = 0;

for ($g = 0; $g < $games; $g++) {
    $state = create_initial_game_state(['timeMode' => 'standard']);
    $guard = 0;

    while ($state['status'] === 'playing') {
        $guard++;
        if ($guard > 30) {
            fwrite(STDERR, "FAIL: 試合 #{$g} が 30 ループを超えても終了しない\n");
            exit(1);
        }

        // たまに GP スキルを使う
        if ($state['gp']['player'] >= 8 && mt_rand(0, 4) === 0) {
            $before = $state['gp']['player'];
            $state = use_gp_skill($state, 'cross_convert');
            if ($state['gp']['player'] < $before) $skillsUsed++;
        } elseif ($state['gp']['player'] >= 5 && mt_rand(0, 3) === 0) {
            $skill = mt_rand(0, 1) === 0 ? 'lock_stone' : 'force_shift';
            $before = $state['gp']['player'];
            $state = use_gp_skill($state, $skill);
            if ($state['gp']['player'] < $before) $skillsUsed++;
        }

        // 10% の確率で時間切れ自動着手をテスト
        if (mt_rand(0, 9) === 0) {
            $state = perform_timeout_auto_move($state);
        } elseif ($state['activePlayerBoard'] === 'othello') {
            $pos = choose_cpu_othello_move($state['othelloBoard'], 'player');
            $state = resolve_turn($state, ['board' => 'othello', 'pos' => $pos], 0.6, false);
        } else {
            $act = choose_cpu_shogi_action($state['shogi'], 'player');
            $state = resolve_turn($state, ['board' => 'shogi', 'action' => $act], 0.6, false);
        }

        // 盤面の整合性チェック
        if ($state['turn'] > MAX_TURNS) {
            fwrite(STDERR, "FAIL: ターン数が MAX_TURNS を超えた\n");
            exit(1);
        }
    }

    $w = $state['winner'];
    if (!isset($stats[$w])) {
        fwrite(STDERR, "FAIL: 不正な勝者: " . var_export($w, true) . "\n");
        exit(1);
    }
    $stats[$w]++;
}

echo "[OK] {$games}局シミュレーション完了！\n";
echo "     結果: player={$stats['player']} / cpu={$stats['cpu']} / draw={$stats['draw']} (スキル発動回数: {$skillsUsed})\n";
