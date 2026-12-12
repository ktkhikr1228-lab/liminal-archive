<?php
declare(strict_types=1);

require_once __DIR__ . '/othello.php';
require_once __DIR__ . '/shogi.php';
require_once __DIR__ . '/victory.php';

/**
 * BOARD SHIFT ゲームエンジン本体。
 * board-shift の lib/game/engine.ts を PHP へ忠実に移植。
 */

// 1 試合 3〜5 分（1 ターン約 12 秒）を狙って 20 ターン。オセロは 1 人 10 手になる
const MAX_TURNS = 20;

/**
 * GP の点数表。プレイヤーと CPU で同じものを使う。
 * 両者の GP に差が出るのは、盤の状況（劣勢補償・反撃補償や、取った・返した結果）によるときだけにする。
 * 狙い：1 試合で片側 30〜40 GP ほど稼ぎ、スキルを 3〜4 回使える程度。
 * 調整したら tools/balance.php で勝率とスキル回数を確かめる。
 */
const GP_RULES = [
    'flip_div'    => 2,   // オセロで返した枚数 ÷ 2（切り捨て）
    'combo'       => 2,   // 一度に combo_min 枚以上返した
    'combo_min'   => 4,
    'corner'      => 3,   // 角に置いた
    'capture'     => ['pawn' => 1, 'gold' => 2, 'rook' => 2, 'bishop' => 2, 'king' => 3],
    'promote'     => 2,   // 成った
    'check'       => 1,   // 王手をかけた
    'quick'       => 0,   // 残り時間 50% 以上で打った。CPU は即答で必ずもらえて差になるので 0（両者なし）
    'pass'        => 1,   // 置ける所がなくパスした
    'behind'      => 1,   // 手番の開始時、オセロの石が behind_diff 枚以上負けている
    'behind_diff' => 4,
    'revenge'     => 1,   // 前のターンに駒を取られた／王手をかけられた
    'condition'   => 5,   // 勝利条件を 1 つ取った
];

const TIME_PRESETS = [
    'blitz'    => ['label' => 'Blitz (10s)',    'seconds' => 10],
    'standard' => ['label' => 'Standard (25s)', 'seconds' => 25],
    'tactical' => ['label' => 'Tactical (60s)', 'seconds' => 60],
];

const GP_SKILLS = [
    [
        'id'          => 'lock_stone',
        'name'        => 'ロックストーン',
        'cost'        => 5,
        'description' => '次に置くオセロ石を1ターン裏返されない状態にする',
    ],
    [
        'id'          => 'force_shift',
        'name'        => '強制シフト',
        'cost'        => 5,
        'description' => '手番を消費せず今すぐ操作盤面を切り替える（1ターン1回）',
    ],
    [
        'id'          => 'cross_convert',
        'name'        => 'クロスコンバート',
        'cost'        => 8,
        'description' => 'オセロの自石1枚を犠牲にし、将棋の持ち駒に「歩」を1枚生成',
    ],
];

function create_initial_game_state(array $options = []): array
{
    $state = create_initial_game_state_raw($options);
    if (!empty($state['cardsEnabled']) && function_exists('cards_on_turn_start')) {
        $state = cards_on_turn_start($state);
    }
    return $state;
}

function create_initial_game_state_raw(array $options = []): array
{
    $timeMode = $options['timeMode'] ?? 'standard';
    if (!isset(TIME_PRESETS[$timeMode])) {
        $timeMode = 'standard';
    }
    $initialGp = (int)($options['initialGp'] ?? 3);
    $conditions = $options['conditions'] ?? pick_random_victory_conditions(3);
    $worldMeta = $options['worldMeta'] ?? null;
    // プレイヤーが最初に操作する盤。'random' なら試合ごとに決める。
    // オセロは最後の 1 手を打つ側が有利なので、試合ごとに入れ替わるようにする（どちらが最後かは開始の盤で決まる）
    $startBoard = $options['startBoard'] ?? 'othello';
    if ($startBoard === 'random') {
        $startBoard = mt_rand(0, 1) === 0 ? 'othello' : 'shogi';
    }
    if (!in_array($startBoard, ['othello', 'shogi'], true)) {
        $startBoard = 'othello';
    }

    return [
        'turn'                    => 1,
        'maxTurns'                => MAX_TURNS,
        'timeMode'                => $timeMode,
        'turnDuration'            => TIME_PRESETS[$timeMode]['seconds'],
        'turnStartedAt'           => microtime(true),
        'startBoard'              => $startBoard,
        'activePlayerBoard'       => $startBoard,
        'othelloBoard'            => create_initial_othello_board(),
        'shogi'                   => create_initial_shogi_state(),
        'gp'                      => ['player' => $initialGp, 'cpu' => $initialGp],
        'totalGpEarned'           => ['player' => $initialGp, 'cpu' => $initialGp],
        'maxOthelloFlipInOneMove' => ['player' => 0, 'cpu' => 0],
        'pendingLockStone'        => false,
        'shiftedThisTurn'         => false,
        'lastTurnVictim'          => [
            'playerLostPiece'  => false,
            'playerWasChecked' => false,
            'cpuLostPiece'     => false,
            'cpuWasChecked'    => false,
        ],
        'skillsUsed'              => ['player' => 0, 'cpu' => 0],
        'cpuSkills'               => (bool)($options['cpuSkills'] ?? true),
        // カード（lib/cards.php）の効果で、後のターンまで残るもの
        'cardFx'                  => [
            'lockNext'    => ['player' => false, 'cpu' => false],  // 次のオセロ石をロック
            'ironWall'    => ['player' => false, 'cpu' => false],  // 次のオセロの手で、置いた石と返した石を守る
            'stalled'     => ['player' => false, 'cpu' => false],  // このターンは打てない（足止め）
            'charm'       => ['player' => 0, 'cpu' => 0],          // お守り：次のカオス系カードを無効化
            'reflect'     => ['player' => 0, 'cpu' => 0],          // 反射：次のカオス系カードを跳ね返す
            'cataclysm'   => ['player' => false, 'cpu' => false],  // 天変地異は 1 試合 1 回
            'investments' => [],                                   // 投資: [['who' => .., 'due' => ターン, 'amount' => GP], ...]
        ],
        'cardsUsed'               => ['player' => [], 'cpu' => []],
        // カードの手に入れ方（lib/cards.php を読み込んだときだけ動く）
        'cardsEnabled'            => (bool)($options['cards'] ?? function_exists('cards_on_turn_start')),
        'dealBias'                => (float)($options['dealBias'] ?? 0.0),   // 0 完全ランダム（標準）〜 1 指向性あり。測定で差が出なかったので分かりやすい完全ランダム
        'comebackBoost'           => (bool)($options['comebackBoost'] ?? false),  // 負けている側に強いカオス系を出やすくする
        'dealEvery'               => (int)($options['dealEvery'] ?? 4),      // 何ターンごとに配るか
        'cardsPerTurn'            => (int)($options['cardsPerTurn'] ?? 1),   // 1 ターンに使える枚数
        'discountBehind'          => (float)($options['discountBehind'] ?? 1.0),  // 負けている側のカードの値段の倍率（0.7 なら 3 割引き）
        'costScale'               => (float)($options['costScale'] ?? 1.0),       // 全カードの値段の倍率
        'behindGp'                => (int)($options['behindGp'] ?? GP_RULES['behind']),  // 劣勢補償の GP
        'cardHand'                => ['player' => [], 'cpu' => []],
        'cardsDrawn'              => ['player' => [], 'cpu' => []],   // false で CPU はスキルを使わない（バランス確認や難易度用）
        'lastOthelloMove'         => null,
        'lastOthelloFlipped'      => [],
        'conditions'              => $conditions,
        'worldMeta'               => $worldMeta,
        'winner'                  => null,
        'status'                  => 'playing',
        'logs'                    => [$startBoard === 'othello'
            ? 'ゲーム開始！奇数ターンはオセロ、偶数ターンはミニ将棋を操作します。'
            : 'ゲーム開始！奇数ターンはミニ将棋、偶数ターンはオセロを操作します。'],
    ];
}

function add_gp(array &$state, string $who, int $amount): void
{
    if ($amount <= 0) {
        return;
    }
    $state['gp'][$who] += $amount;
    $state['totalGpEarned'][$who] += $amount;
}

function append_log(array &$state, string $message): void
{
    array_unshift($state['logs'], $message);
    $state['logs'] = array_slice($state['logs'], 0, 12);
}

function find_gp_skill(string $skillId): ?array
{
    foreach (GP_SKILLS as $skill) {
        if ($skill['id'] === $skillId) {
            return $skill;
        }
    }
    return null;
}

/**
 * クロスコンバートで消す自分の石を選ぶ（角は残す）。足りなければ null。
 * 2 枚消すと盤の形が崩れてパスが激増したので 1 枚にしている
 */
function pick_stones_to_sacrifice(array $board, string $who, int $need = 1): ?array
{
    $stones = [];
    for ($r = 0; $r < OTHELLO_SIZE; $r++) {
        for ($c = 0; $c < OTHELLO_SIZE; $c++) {
            $cell = $board[$r][$c];
            $isCorner = ($r === 0 || $r === OTHELLO_SIZE - 1) && ($c === 0 || $c === OTHELLO_SIZE - 1);
            if ($cell !== null && $cell['owner'] === $who && !$isCorner) {
                $stones[] = ['row' => $r, 'col' => $c];
            }
        }
    }
    return count($stones) >= $need ? array_slice($stones, 0, $need) : null;
}

function use_gp_skill(array $state, string $skillId): array
{
    if ($state['status'] !== 'playing') {
        return $state;
    }
    $skill = find_gp_skill($skillId);
    if ($skill === null || $state['gp']['player'] < $skill['cost']) {
        return $state;
    }

    $next = $state;

    if ($skillId === 'lock_stone') {
        if ($next['pendingLockStone'] || $next['activePlayerBoard'] !== 'othello') {
            return $state;
        }
        $next['gp']['player'] -= $skill['cost'];
        $next['pendingLockStone'] = true;
        $next['skillsUsed']['player'] = ($next['skillsUsed']['player'] ?? 0) + 1;
        append_log($next, '【スキル】ロックストーン待機：次のオセロ石は1ターン裏返されません。');
        return $next;
    }

    if ($skillId === 'force_shift') {
        if ($next['shiftedThisTurn']) {
            return $state;
        }
        $next['gp']['player'] -= $skill['cost'];
        $next['shiftedThisTurn'] = true;
        $next['activePlayerBoard'] = $next['activePlayerBoard'] === 'othello' ? 'shogi' : 'othello';
        $boardName = $next['activePlayerBoard'] === 'othello' ? 'オセロ' : 'ミニ将棋';
        $next['skillsUsed']['player'] = ($next['skillsUsed']['player'] ?? 0) + 1;
        append_log($next, "【スキル】強制シフト発動！今すぐ {$boardName} へ切り替えました。");
        return $next;
    }

    if ($skillId === 'cross_convert') {
        $targets = pick_stones_to_sacrifice($next['othelloBoard'], 'player');
        if ($targets === null) {
            return $state;
        }

        $next['gp']['player'] -= $skill['cost'];
        foreach ($targets as $t) {
            $next['othelloBoard'][$t['row']][$t['col']] = null;
        }
        $next['shogi']['hands']['player'][] = 'pawn';
        $next['skillsUsed']['player'] = ($next['skillsUsed']['player'] ?? 0) + 1;
        append_log($next, '【スキル】クロスコンバート！オセロ石1枚を将棋の持ち駒「歩」に変換。');
        return $next;
    }

    return $state;
}

/** オセロの着手で入る GP: [合計, 内訳の文字列の配列] */
function gp_for_othello_move(array $res): array
{
    $gp = 0;
    $why = [];
    $flip = intdiv($res['flippedCount'], GP_RULES['flip_div']);
    if ($flip > 0) {
        $gp += $flip;
        $why[] = "反転+{$flip}";
    }
    if ($res['flippedCount'] >= GP_RULES['combo_min']) {
        $gp += GP_RULES['combo'];
        $why[] = 'コンボ+' . GP_RULES['combo'];
    }
    if ($res['isCorner']) {
        $gp += GP_RULES['corner'];
        $why[] = '角+' . GP_RULES['corner'];
    }
    return [$gp, $why];
}

/** 将棋の着手で入る GP: [合計, 内訳の文字列の配列] */
function gp_for_shogi_action(array $res): array
{
    $gp = 0;
    $why = [];
    if ($res['capturedPiece'] !== null) {
        $v = GP_RULES['capture'][$res['capturedPiece']] ?? 1;
        $gp += $v;
        $why[] = "捕獲+{$v}";
    }
    if ($res['promoted']) {
        $gp += GP_RULES['promote'];
        $why[] = '成り+' . GP_RULES['promote'];
    }
    if ($res['gaveCheck']) {
        $gp += GP_RULES['check'];
        $why[] = '王手+' . GP_RULES['check'];
    }
    return [$gp, $why];
}

/** 手番の開始時の補償（劣勢・反撃）。プレイヤーにも CPU にも同じく入る */
function gp_compensation(array $state, string $who): array
{
    $gp = 0;
    $why = [];
    $n = count_othello_stones($state['othelloBoard']);
    if ($n[othello_opponent($who)] - $n[$who] >= GP_RULES['behind_diff']) {
        $b = (int)($state['behindGp'] ?? GP_RULES['behind']);
        $gp += $b;
        $why[] = '劣勢補償+' . $b;
    }
    $v = $state['lastTurnVictim'] ?? [];
    if (!empty($v[$who . 'LostPiece']) || !empty($v[$who . 'WasChecked'])) {
        $gp += GP_RULES['revenge'];
        $why[] = '反撃補償+' . GP_RULES['revenge'];
    }
    return [$gp, $why];
}

/**
 * CPU のスキル判断（強制シフトは使わない）。
 * - ロックストーン：オセロで角を取る手か、3 枚以上返す手を打つとき
 * - クロスコンバート：将棋の番で、作った歩を実際に打てるとき（二歩で打てない歩は作らない）
 * $budget はターン開始時の CPU の GP。プレイヤーと同じく、そのターンに稼ぐ前の GP で判断させる。
 * 戻り値: [新しい state, オセロの着手に付けるロックのターン数]
 */
function cpu_use_skills(array $state, string $cpuBoard, ?array $plannedOthelloMove, int $budget): array
{
    $lockTurns = 0;
    if (empty($state['cpuSkills'])) {
        return [$state, 0];
    }
    $lock  = find_gp_skill('lock_stone');
    $cross = find_gp_skill('cross_convert');

    if ($cpuBoard === 'othello' && $plannedOthelloMove !== null && $budget >= $lock['cost']) {
        $r = $plannedOthelloMove['row'];
        $c = $plannedOthelloMove['col'];
        $isCorner = ($r === 0 || $r === OTHELLO_SIZE - 1) && ($c === 0 || $c === OTHELLO_SIZE - 1);
        $flips = count(get_flippable_positions($state['othelloBoard'], $r, $c, 'cpu'));
        if ($isCorner || $flips >= 3) {
            $state['gp']['cpu'] -= $lock['cost'];
            $budget -= $lock['cost'];
            $state['skillsUsed']['cpu'] = ($state['skillsUsed']['cpu'] ?? 0) + 1;
            $lockTurns = 2;
            append_log($state, '【CPUスキル】ロックストーン：CPU の石が 1 ターン裏返されません。');
        }
    }

    if ($cpuBoard === 'shogi' && $budget >= $cross['cost']
        && !in_array('pawn', $state['shogi']['hands']['cpu'], true)
        && !empty(get_valid_drop_positions($state['shogi']['board'], 'pawn', 'cpu'))) {
        $targets = pick_stones_to_sacrifice($state['othelloBoard'], 'cpu');
        $cpuStones = count_othello_stones($state['othelloBoard'])['cpu'];
        if ($targets !== null && $cpuStones >= 4) {   // 石が少ないときは払わない
            $state['gp']['cpu'] -= $cross['cost'];
            $state['skillsUsed']['cpu'] = ($state['skillsUsed']['cpu'] ?? 0) + 1;
            foreach ($targets as $t) {
                $state['othelloBoard'][$t['row']][$t['col']] = null;
            }
            $state['shogi']['hands']['cpu'][] = 'pawn';
            append_log($state, '【CPUスキル】クロスコンバート：CPU がオセロ石 1 枚を「歩」に変換。');
        }
    }

    return [$state, $lockTurns];
}

/**
 * 1ターンを進行させる（プレイヤー着手 → CPU同時着手 → 勝利条件判定 → シフト）。
 * GP はプレイヤーと CPU で同じ点数表（GP_RULES）を使う。
 * 不正な手の場合は元の $state をそのまま返す（呼び出し側は turn の変化等で判定可能）。
 */
function resolve_turn(array $state, array $playerMove, float $remainingTimeRatio, bool $isTimeout = false): array
{
    if ($state['status'] !== 'playing') {
        return $state;
    }
    if (($playerMove['board'] ?? '') !== $state['activePlayerBoard']) {
        return $state;
    }

    $next = $state;
    $next['lastTurnVictim'] = [
        'playerLostPiece' => false, 'playerWasChecked' => false,
        'cpuLostPiece'    => false, 'cpuWasChecked'    => false,
    ];
    $next['lastOthelloMove'] = null;
    $next['lastOthelloFlipped'] = [];

    $playerWhy = [];
    $cpuGp = 0;

    // 0. 投資の払い戻し（カード）
    $fx = $next['cardFx'] ?? null;
    if ($fx !== null && !empty($fx['investments'])) {
        $keep = [];
        foreach ($fx['investments'] as $inv) {
            if ($next['turn'] >= $inv['due']) {
                add_gp($next, $inv['who'], $inv['amount']);
                append_log($next, ($inv['who'] === 'player' ? 'あなた' : 'CPU') . "の投資が戻った：+{$inv['amount']} GP");
            } else {
                $keep[] = $inv;
            }
        }
        $next['cardFx']['investments'] = $keep;
    }
    $playerStalled = !empty($next['cardFx']['stalled']['player']);
    $cpuStalled    = !empty($next['cardFx']['stalled']['cpu']);
    if (isset($next['cardFx'])) {
        $next['cardFx']['stalled'] = ['player' => false, 'cpu' => false];
    }

    // 1. 手番の開始時の補償（両者）
    [$g, $why] = gp_compensation($state, 'player');
    add_gp($next, 'player', $g);
    array_push($playerWhy, ...$why);
    [$g] = gp_compensation($state, 'cpu');
    add_gp($next, 'cpu', $g);
    $cpuGp += $g;

    // 2. プレイヤーの着手処理（足止めされていたら打てない）
    if ($playerStalled) {
        append_log($next, 'あなたは足止めされて、このターン打てなかった。');
    } elseif ($playerMove['board'] === 'othello') {
        $pos = $playerMove['pos'] ?? null;
        if ($pos !== null) {
            $lockTurns = $next['pendingLockStone'] ? 2 : 0;
            if (!empty($next['cardFx']['lockNext']['player'])) {
                $lockTurns = 4;   // カードのロックストーン：相手の 2 手ぶん
            }
            $flipLock = 0;
            if (!empty($next['cardFx']['ironWall']['player'])) {
                $lockTurns = 6;   // 相手のオセロの手 3 回ぶん
                $flipLock = 6;
            }
            $res = apply_othello_move($next['othelloBoard'], $pos, 'player', $lockTurns, $flipLock);
            if ($res === null) {
                return $state;
            }
            $next['othelloBoard'] = $res['board'];
            $next['lastOthelloMove'] = $res['placedAt'];
            $next['lastOthelloFlipped'] = $res['flipped'];
            $next['pendingLockStone'] = false;
            if (isset($next['cardFx'])) {
                $next['cardFx']['lockNext']['player'] = false;
                $next['cardFx']['ironWall']['player'] = false;
            }
            $next['maxOthelloFlipInOneMove']['player'] = max(
                $next['maxOthelloFlipInOneMove']['player'],
                $res['flippedCount']
            );
            if (!$isTimeout) {
                [$g, $why] = gp_for_othello_move($res);
                add_gp($next, 'player', $g);
                array_push($playerWhy, ...$why);
            }
        } else {
            // パスは合法手が無いときのみ許可（時間切れ時はそのまま許可）
            if (!$isTimeout && !empty(get_valid_othello_moves($next['othelloBoard'], 'player'))) {
                return $state;
            }
            add_gp($next, 'player', GP_RULES['pass']);
            $playerWhy[] = 'パス補償+' . GP_RULES['pass'];
        }
    } else {
        $action = $playerMove['action'] ?? null;
        if ($action !== null) {
            $res = apply_shogi_action($next['shogi'], $action, 'player');
            if ($res === null) {
                return $state;
            }
            $next['shogi'] = $res['state'];
            if ($res['capturedPiece'] !== null) {
                $next['lastTurnVictim']['cpuLostPiece'] = true;
            }
            if ($res['gaveCheck']) {
                $next['lastTurnVictim']['cpuWasChecked'] = true;
            }
            if (!$isTimeout) {
                [$g, $why] = gp_for_shogi_action($res);
                add_gp($next, 'player', $g);
                array_push($playerWhy, ...$why);
            }
        } else {
            if (!$isTimeout && !empty(get_all_valid_shogi_actions($next['shogi'], 'player'))) {
                return $state;
            }
        }
    }

    // クイックボーナス（残り時間50%以上）。今は GP_RULES['quick'] = 0 で入らない。
    // CPU は即答なので、入れるなら CPU にも同じ条件で入れること（差が状況以外で開くため）
    if (GP_RULES['quick'] > 0 && !$isTimeout && $remainingTimeRatio >= 0.5) {
        add_gp($next, 'player', GP_RULES['quick']);
        $playerWhy[] = 'クイック+' . GP_RULES['quick'];
        add_gp($next, 'cpu', GP_RULES['quick']);
        $cpuGp += GP_RULES['quick'];
    }

    // 3. CPU の同時着手（プレイヤーとは逆の盤面を操作）。打つ前に CPU はカードを 1 枚使える
    if (!empty($next['cardsEnabled']) && function_exists('cards_cpu_turn') && !$cpuStalled) {
        $next = cards_cpu_turn($next);
    }
    $cpuBoard = $next['activePlayerBoard'] === 'othello' ? 'shogi' : 'othello';
    if ($cpuStalled) {
        append_log($next, 'CPU は足止めされて、このターン打てなかった。');
    } elseif ($cpuBoard === 'othello') {
        $cpuPos = choose_cpu_othello_move($next['othelloBoard'], 'cpu');
        [$next, $cpuLock] = cpu_use_skills($next, 'othello', $cpuPos, $state['gp']['cpu']);
        $cpuFlipLock = 0;
        if (!empty($next['cardFx']['lockNext']['cpu'])) {
            $cpuLock = max($cpuLock, 4);
        }
        if (!empty($next['cardFx']['ironWall']['cpu'])) {
            $cpuLock = 6;
            $cpuFlipLock = 6;
        }
        if ($cpuPos !== null) {
            if (isset($next['cardFx'])) {
                $next['cardFx']['lockNext']['cpu'] = false;
                $next['cardFx']['ironWall']['cpu'] = false;
            }
            $res = apply_othello_move($next['othelloBoard'], $cpuPos, 'cpu', $cpuLock, $cpuFlipLock);
            if ($res !== null) {
                $next['othelloBoard'] = $res['board'];
                $next['lastOthelloMove'] = $res['placedAt'];
                $next['lastOthelloFlipped'] = $res['flipped'];
                $next['maxOthelloFlipInOneMove']['cpu'] = max(
                    $next['maxOthelloFlipInOneMove']['cpu'],
                    $res['flippedCount']
                );
                [$g] = gp_for_othello_move($res);
                add_gp($next, 'cpu', $g);
                $cpuGp += $g;
            }
        } else {
            add_gp($next, 'cpu', GP_RULES['pass']);
            $cpuGp += GP_RULES['pass'];
        }
    } else {
        [$next] = cpu_use_skills($next, 'shogi', null, $state['gp']['cpu']);
        $cpuAction = choose_cpu_shogi_action($next['shogi'], 'cpu');
        if ($cpuAction !== null) {
            $res = apply_shogi_action($next['shogi'], $cpuAction, 'cpu');
            if ($res !== null) {
                $next['shogi'] = $res['state'];
                if ($res['capturedPiece'] !== null) {
                    $next['lastTurnVictim']['playerLostPiece'] = true;
                }
                if ($res['gaveCheck']) {
                    $next['lastTurnVictim']['playerWasChecked'] = true;
                }
                [$g] = gp_for_shogi_action($res);
                add_gp($next, 'cpu', $g);
                $cpuGp += $g;
            }
        }
    }

    // 4. ターン終了処理（ロック経過・勝利条件判定）
    $next['othelloBoard'] = tick_othello_locks($next['othelloBoard']);
    $next['shogi'] = tick_shogi_shields($next['shogi']);
    $isFinalTurn = $next['turn'] >= $next['maxTurns'];
    $evalResult = evaluate_victory_conditions($next, $isFinalTurn);
    $next['conditions'] = $evalResult['conditions'];

    if ($evalResult['newlyClaimedByPlayer'] > 0) {
        $bonus = $evalResult['newlyClaimedByPlayer'] * GP_RULES['condition'];
        add_gp($next, 'player', $bonus);
        $playerWhy[] = '条件達成+' . $bonus;
    }
    if ($evalResult['newlyClaimedByCpu'] > 0) {
        $bonus = $evalResult['newlyClaimedByCpu'] * GP_RULES['condition'];
        add_gp($next, 'cpu', $bonus);
        $cpuGp += $bonus;
    }

    $gpSummary = !empty($playerWhy) ? ' [' . implode(' / ', $playerWhy) . ']' : '';
    $timeoutTag = $isTimeout ? '(時間切れ自動)' : '';
    append_log($next, "Turn {$next['turn']}{$timeoutTag} 完了{$gpSummary} / CPU +{$cpuGp} GP");

    if ($evalResult['winner'] !== null) {
        $next['winner'] = $evalResult['winner'];
        $next['status'] = 'finished';
        if ($evalResult['winner'] === 'player') {
            append_log($next, '🏆 あなたの勝利！');
        } elseif ($evalResult['winner'] === 'cpu') {
            append_log($next, '💀 CPUの勝利...');
        } else {
            append_log($next, '🤝 引き分け！');
        }
        if (($evalResult['tiebreak'] ?? null) !== null) {
            $how = $evalResult['tiebreak'] === 'stones' ? 'オセロの石の数' : '累計GP';
            append_log($next, "取った勝利条件の数が同じだったので、{$how}で決着。");
        }
        $next['tiebreak'] = $evalResult['tiebreak'] ?? null;
        return $next;
    }

    // 5. 次ターンへシフト
    $next['turn'] += 1;
    $next['shiftedThisTurn'] = false;
    $start = $next['startBoard'] ?? 'othello';
    $other = $start === 'othello' ? 'shogi' : 'othello';
    $next['activePlayerBoard'] = ($next['turn'] % 2 === 1) ? $start : $other;
    $next['turnStartedAt'] = microtime(true);
    if (!empty($next['cardsEnabled']) && function_exists('cards_on_turn_start')) {
        $next = cards_on_turn_start($next);
    }

    return $next;
}

function perform_timeout_auto_move(array $state): array
{
    if ($state['status'] !== 'playing') {
        return $state;
    }
    if ($state['activePlayerBoard'] === 'othello') {
        $moves = get_valid_othello_moves($state['othelloBoard'], 'player');
        $randomPos = !empty($moves) ? $moves[array_rand($moves)] : null;
        return resolve_turn($state, ['board' => 'othello', 'pos' => $randomPos], 0.0, true);
    } else {
        $actions = get_all_valid_shogi_actions($state['shogi'], 'player');
        $randomAction = !empty($actions) ? $actions[array_rand($actions)] : null;
        return resolve_turn($state, ['board' => 'shogi', 'action' => $randomAction], 0.0, true);
    }
}

/**
 * サーバー時刻に基づく残り秒数と時間切れ判定
 */
function get_remaining_seconds(array $state, ?float $now = null): float
{
    if ($state['status'] !== 'playing') {
        return 0.0;
    }
    $now = $now ?? microtime(true);
    $elapsed = $now - (float)($state['turnStartedAt'] ?? $now);
    return max(0.0, (float)$state['turnDuration'] - $elapsed);
}
