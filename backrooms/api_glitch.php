<?php
declare(strict_types=1);

require_once __DIR__ . '/api_client.php';

header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-store');

/**
 * 文字列の一部を不気味に文字化けさせる（サーバー側処理）
 * - 伏せ字ブロック (█▓▒░)
 * - 置換文字 ()
 * - 化け文字風 (縺・縲・繝・繧・)
 * - 半角記号ノイズ
 */
function corrupt_text(string $text, float $rate = 0.35): string
{
    $chars = preg_split('//u', $text, -1, PREG_SPLIT_NO_EMPTY);
    if (!is_array($chars)) {
        return 'ERR://DATA_CORRUPTED';
    }

    $glitchPool = ['', '█', '▓', '▒', '░', '縺', '縲', '繝', '繧', 'ｿ', 'ﾒ', 'ﾑ', '?', '#', '¥', '¤', '§'];
    $out = '';

    foreach ($chars as $ch) {
        if ($ch === ' ' || $ch === "\n") {
            $out .= $ch;
            continue;
        }
        $roll = mt_rand(0, 100) / 100.0;
        if ($roll < $rate) {
            $out .= $glitchPool[array_rand($glitchPool)];
            // たまに文字が増えて崩れる
            if (mt_rand(0, 4) === 0) {
                $out .= $glitchPool[array_rand($glitchPool)];
            }
        } else {
            $out .= $ch;
        }
    }

    return $out;
}

// 1. Wikipedia 日本語ランダム記事 API から現実世界の記憶の断片を取得
$wiki = http_get_json('https://ja.wikipedia.org/api/rest_v1/page/random/summary');
$source = 'Wikipedia JP (Random Summary)';
$rawText = '';

if (is_array($wiki) && !empty($wiki['extract'])) {
    $title = trim((string)($wiki['title'] ?? ''));
    $extract = trim((string)$wiki['extract']);
    // 最初の1文または45文字程度を切り出す
    $snippet = mb_substr($extract, 0, 48, 'UTF-8');
    $rawText = ($title !== '' ? "【{$title}】" : '') . $snippet;
} else {
    $source = 'LOCAL SIGNAL (FALLBACK)';
    $fallbacks = [
        '後ろを振り返るな。蛍光灯の音が止まったら走れ。',
        'この廊下はさっきも通ったはずなのに、扉の位置が違う。',
        '壁の向こうから足音が聞こえる。誰かいるのか？',
        '出口の信号は嘘をついている。戻れ。',
        '記録日時が壊れている。ここに来てから何日経った？',
    ];
    $rawText = $fallbacks[array_rand($fallbacks)];
}

// 2. ランダムな強度（25%〜55%）で文字化けさせる
$rate = mt_rand(25, 55) / 100.0;
$corrupted = corrupt_text($rawText, $rate);

echo json_encode([
    'ok'        => true,
    'source'    => $source,
    'corrupted' => $corrupted,
    'rate'      => (int)round($rate * 100),
    'timestamp' => date('H:i:s'),
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
