<?php
declare(strict_types=1);

require_once __DIR__ . '/api_client.php';

header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-store');

/**
 * 無限図書館の本棚から本を開いたときに呼ばれる自作 API。
 * Wikipedia 日本語ランダム記事を取得し、現在 DEPTH が深いほど後半が文字化けする。
 */
$depth = max(0, (int)($_GET['depth'] ?? 0));

function corrupt_book_tail(string $text, int $depth): string
{
    if ($depth < 18) {
        return $text;
    }
    $chars = preg_split('//u', $text, -1, PREG_SPLIT_NO_EMPTY);
    if (!is_array($chars)) {
        return $text;
    }
    $total = count($chars);
    $startIdx = (int)floor($total * max(0.25, 0.78 - ($depth / 180.0)));
    $rate = min(0.65, ($depth - 15) / 110.0);
    $pool = ['█', '▓', '▒', '░', '縺', '縲', '繝', '繧', '?', '#'];

    $out = '';
    foreach ($chars as $i => $ch) {
        if ($i >= $startIdx && $ch !== "\n" && $ch !== ' ' && (mt_rand(0, 100) / 100.0) < $rate) {
            $out .= $pool[array_rand($pool)];
        } else {
            $out .= $ch;
        }
    }
    return $out;
}

$wiki = http_get_json('https://ja.wikipedia.org/api/rest_v1/page/random/summary');
$source = 'Wikipedia JP API';
if (is_array($wiki) && !empty($wiki['extract'])) {
    $title = trim((string)($wiki['title'] ?? '無題の書物'));
    $body  = trim((string)$wiki['extract']);
} else {
    $source = 'ARCHIVE BOOK (FALLBACK)';
    $books = [
        ['title' => '地下空間観測記録 第4巻', 'body' => 'スーパーの地下扉をくぐった後、腕時計の秒針が時折逆回転することに気づいた。北へ 40m 進むと白いタイルのプールに出るが、水面の下には底が見えない階段が続いている。'],
        ['title' => '閉店後のモール巡回日誌', 'body' => 'シャッターはすべて下りているはずなのに、2 階の奥からゲームの待機音だけが響いている。誰かがさっきまで遊んでいたように画面が温かい。'],
        ['title' => '窓の外に関する注意書き', 'body' => '窓から向かいの廃墟を覗くときは、建物と建物のあいだの下のほうを見てはいけない。片足を引きずる音が聞こえたら、懐中電灯を消して角を曲がること。'],
    ];
    $pick = $books[array_rand($books)];
    $title = $pick['title'];
    $body  = $pick['body'];
}

$corruptedBody = corrupt_book_tail($body, $depth);

echo json_encode([
    'ok'     => true,
    'source' => $source,
    'title'  => $title,
    'body'   => $corruptedBody,
    'depth'  => $depth,
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
