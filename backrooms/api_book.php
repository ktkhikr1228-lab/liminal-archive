<?php
declare(strict_types=1);

require_once __DIR__ . '/api_client.php';

header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-store');

/**
 * 無限図書館の本：青空文庫からランダムに 1 冊選び、本文の 250〜400 字の断片を返す。
 *
 * 1) 目録：青空文庫の公開目録「作家別作品一覧拡充版（CSV・ZIP）」を初回だけ取得し、
 *    作品著作権フラグ・人物著作権フラグがともに「なし」（パブリックドメイン確定）で、テキスト版（ZIP）がある作品だけの
 *    軽量インデックス（cache/aozora_index.json）を作る。30 日ごとに作り直す。
 *    PHP の zip 拡張が無い環境（Cloud Run の php:8.2-apache）でも動くよう、ZIP は自前で読む（deflate を gzinflate）。
 * 2) 本文：aozorahack が公開している展開済みテキスト（https://aozorahack.org/aozorabunko_text/cards/...）を取得し、
 *    Shift_JIS（CP932）→ UTF-8 に変換。ヘッダ（記号の説明）・底本の情報・ルビ《…》・ルビの始まり｜・入力者注［＃…］を除く。
 * 3) 取得失敗・本文が極端に短いときだけ、別の作品で最大 2 回やり直す。だめなら HTTP 200 で文字化けした本（kind: mojibake）を返す。
 */
const AOZORA_LIST_URL = 'https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip';
const AOZORA_TEXT_BASE = 'https://aozorahack.org/aozorabunko_text/cards/';
const AOZORA_INDEX_FILE = CACHE_DIR . '/aozora_index.json';
const AOZORA_INDEX_TTL = 30 * 86400;

/** ZIP の中の最初の .csv を取り出す（中央ディレクトリを読む。対応は無圧縮と deflate のみ） */
function zip_first_csv(string $zip): ?string
{
    $eocd = strrpos($zip, "PK\x05\x06");
    if ($eocd === false || strlen($zip) < $eocd + 22) {
        return null;
    }
    $e = unpack('vdisk/vcdDisk/ventriesHere/ventries/VcdSize/VcdOffset', substr($zip, $eocd + 4, 16));
    $p = (int)$e['cdOffset'];
    for ($k = 0; $k < (int)$e['entries']; $k++) {
        if (substr($zip, $p, 4) !== "PK\x01\x02") {
            return null;
        }
        $h = unpack('vmade/vneed/vflags/vmethod/vtime/vdate/Vcrc/Vcsize/Vusize/vnlen/velen/vclen/vdisk/viattr/Veattr/Vlocal',
            substr($zip, $p + 4, 42));
        $name = substr($zip, $p + 46, (int)$h['nlen']);
        $p += 46 + (int)$h['nlen'] + (int)$h['elen'] + (int)$h['clen'];
        if (!str_ends_with(strtolower($name), '.csv')) {
            continue;
        }
        $lp = (int)$h['local'];
        if (substr($zip, $lp, 4) !== "PK\x03\x04") {
            return null;
        }
        $l = unpack('vnlen/velen', substr($zip, $lp + 26, 4));
        $data = substr($zip, $lp + 30 + (int)$l['nlen'] + (int)$l['elen'], (int)$h['csize']);
        if ((int)$h['method'] === 0) {
            return $data;
        }
        if ((int)$h['method'] === 8) {
            $out = @gzinflate($data);
            return $out === false ? null : $out;
        }
        return null;
    }
    return null;
}

/** 目録 CSV → [[カードの番号, テキストのファイル名, 作品名, 著者名, 作品 ID], ...] */
function aozora_build_index(): ?array
{
    $zip = http_get_raw(AOZORA_LIST_URL, 25, 12 * 1024 * 1024, [], $info);
    if ($zip === null || $info['status'] !== 200) {
        return null;
    }
    $csv = zip_first_csv($zip);
    unset($zip);
    if ($csv === null) {
        return null;
    }
    $fp = fopen('php://temp', 'w+');
    fwrite($fp, $csv);
    unset($csv);
    rewind($fp);
    $head = fgetcsv($fp, 0, ',', '"', '');
    if (!is_array($head)) {
        return null;
    }
    $head[0] = preg_replace('/^\xEF\xBB\xBF/', '', (string)$head[0]);
    $col = array_flip($head);
    foreach (['作品ID', '作品名', '作品著作権フラグ', '人物著作権フラグ', '姓', '名', 'テキストファイルURL'] as $need) {
        if (!isset($col[$need])) {
            return null;
        }
    }
    $index = [];
    $seen = [];
    while (($r = fgetcsv($fp, 0, ',', '"', '')) !== false) {
        if (count($r) < count($head)) {
            continue;
        }
        $id = (string)$r[$col['作品ID']];
        if (isset($seen[$id]) || $r[$col['作品著作権フラグ']] !== 'なし' || $r[$col['人物著作権フラグ']] !== 'なし') {
            continue;
        }
        if (!preg_match('#^https?://www\.aozora\.gr\.jp/cards/(\d{6})/files/([0-9A-Za-z_]+)\.zip$#', (string)$r[$col['テキストファイルURL']], $m)) {
            continue;
        }
        $seen[$id] = true;
        $index[] = [
            $m[1], $m[2],
            mb_substr((string)$r[$col['作品名']], 0, 60),
            mb_substr(trim($r[$col['姓']] . $r[$col['名']]), 0, 30),
            (int)$id,
        ];
    }
    fclose($fp);
    return count($index) > 100 ? $index : null;
}

/** インデックスを読む（無い・古いときは 1 プロセスだけが作り直す。作り直し中のプロセスは古いものを使う） */
function aozora_index(): ?array
{
    $old = null;
    if (is_file(AOZORA_INDEX_FILE)) {
        $old = json_decode((string)file_get_contents(AOZORA_INDEX_FILE), true);
        if (is_array($old) && filemtime(AOZORA_INDEX_FILE) >= time() - AOZORA_INDEX_TTL) {
            return $old;
        }
    }
    if (!is_dir(CACHE_DIR)) {
        @mkdir(CACHE_DIR, 0775, true);
    }
    $lock = @fopen(AOZORA_INDEX_FILE . '.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) {
        return is_array($old) ? $old : null;
    }
    @set_time_limit(60);
    $new = aozora_build_index();
    if ($new !== null) {
        cache_put_atomic(AOZORA_INDEX_FILE, json_encode($new, JSON_UNESCAPED_UNICODE));
    } elseif (is_file(AOZORA_INDEX_FILE)) {
        @touch(AOZORA_INDEX_FILE, time() - AOZORA_INDEX_TTL + 3600); // 失敗したら 1 時間後に再挑戦
    }
    flock($lock, LOCK_UN);
    fclose($lock);
    return $new ?? (is_array($old) ? $old : null);
}

/** 青空文庫の本文テキストを整える（ヘッダ・底本情報・ルビ・注記を除く） */
function aozora_clean(string $raw): string
{
    $t = str_replace(["\r\n", "\r"], "\n", $raw);
    // ヘッダ：「----」の区切り線 2 本に挟まれた記号の説明
    $parts = preg_split('/^-{20,}\s*$/m', $t);
    if (is_array($parts) && count($parts) >= 3) {
        $t = implode("\n", array_slice($parts, 2));
    }
    // 末尾の底本情報
    $cut = preg_split('/^底本：/mu', $t);
    $t = is_array($cut) ? $cut[0] : $t;
    $t = preg_replace('/《[^》]*》/u', '', $t);
    $t = preg_replace('/※?［＃[^］]*］/u', '', $t);
    $t = str_replace(['｜', '〔', '〕'], '', $t);
    $t = preg_replace('/[ \t　]+\n/u', "\n", $t);
    $t = preg_replace('/\n{3,}/u', "\n\n", $t);
    return trim((string)$t);
}

/** 本文から 250〜400 字の断片（なるべく段落の頭から、句点などで終わる） */
function aozora_fragment(string $body): ?string
{
    $len = mb_strlen($body);
    if ($len < 260) {
        return null;
    }
    // 冒頭（題名・著者の行）を避けて、段落の頭をランダムに選ぶ
    $starts = [];
    $off = 0;
    foreach (explode("\n", $body) as $line) {
        $l = mb_strlen($line);
        if ($l >= 8 && $off > 40 && $off < $len - 260) {
            $starts[] = $off;
        }
        $off += $l + 1;
    }
    $start = $starts ? $starts[mt_rand(0, count($starts) - 1)] : 0;
    $chunk = mb_substr($body, $start, 400);
    $end = 0;
    foreach (['。', '」', '！', '？'] as $p) {
        $pos = mb_strrpos($chunk, $p);
        if ($pos !== false && $pos + 1 >= 250) {
            $end = max($end, $pos + 1);
        }
    }
    $frag = $end > 0 ? mb_substr($chunk, 0, $end) : rtrim($chunk) . '……';
    $frag = trim((string)preg_replace('/\n{2,}/u', "\n", $frag));
    // 置換文字（U+FFFD）・制御文字・外字の記号が混じったものは使わない（文字化けを出さない）
    if (mb_strlen($frag) < 200 || preg_match('/\x{FFFD}|[\x00-\x08\x0B\x0C\x0E-\x1F]|※/u', $frag)) {
        return null;
    }
    return $frag;
}

function aozora_fetch_text(string $card, string $base): ?string
{
    $url = AOZORA_TEXT_BASE . $card . '/files/' . $base . '/' . $base . '.txt';
    $cacheFile = CACHE_DIR . '/aozora_' . sha1($url) . '.txt';
    if (is_file($cacheFile)) {
        return (string)file_get_contents($cacheFile);
    }
    $raw = http_get_raw($url, 6, 4 * 1024 * 1024, [], $info);
    if ($raw === null || $info['status'] !== 200 || strlen($raw) < 200) {
        return null;
    }
    // 青空文庫のテキストは Shift_JIS（CP932）。まれに UTF-8 のものはそのまま使う
    $isUtf8 = mb_check_encoding($raw, 'UTF-8') && !mb_check_encoding($raw, 'ASCII');
    $utf = $isUtf8 ? $raw : @mb_convert_encoding($raw, 'UTF-8', 'SJIS-win');
    if (!is_string($utf) || !mb_check_encoding($utf, 'UTF-8')) {
        return null;
    }
    $clean = aozora_clean($utf);
    // 本文のキャッシュは最大 64 冊（古いものから消す）
    $files = glob(CACHE_DIR . '/aozora_*.txt') ?: [];
    if (count($files) >= 64) {
        usort($files, fn($a, $b) => filemtime($a) <=> filemtime($b));
        foreach (array_slice($files, 0, 8) as $f) {
            @unlink($f);
        }
    }
    cache_put_atomic($cacheFile, $clean);
    return $clean;
}

$index = aozora_index();
if (is_array($index) && $index) {
    for ($try = 0; $try < 3; $try++) {   // 初回＋最大 2 回のやり直し
        $w = $index[mt_rand(0, count($index) - 1)];
        if (!is_array($w) || count($w) < 5) {
            continue;
        }
        [$card, $base, $title, $author, $id] = $w;
        $text = aozora_fetch_text((string)$card, (string)$base);
        $frag = $text !== null ? aozora_fragment($text) : null;
        if ($frag === null) {
            continue;
        }
        echo json_encode([
            'ok'     => true,
            'source' => '青空文庫',
            'kind'   => 'aozora',
            'title'  => (string)$title,
            'author' => (string)$author,
            'body'   => $frag,
            'card'   => sprintf('https://www.aozora.gr.jp/cards/%s/card%d.html', $card, (int)$id),
            'pool'   => count($index),
        ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        exit;
    }
}

// 手元の文章（青空文庫に届かないとき、文字化けさせて返す元）
$books = [
    ['title' => '地下空間観測記録 第4巻', 'author' => '機関 記録係', 'body' => "スーパーの地下扉をくぐった後、腕時計の秒針が時折逆回転することに気づいた。北へ四十メートル進むと白いタイルのプールに出るが、水面の下には底の見えない階段が続いている。\n階段を降りても、数えた段の数だけ同じ踊り場に戻される。手すりの傷の位置まで同じだった。私は三度目の踊り場で数えるのをやめ、壁に自分の名前を書いた。四度目の踊り場で、その名前は消えていた。代わりに、見覚えのない筆跡で、今日の日付だけが書かれていた。"],
    ['title' => '閉店後のモール巡回日誌', 'author' => '夜間警備員', 'body' => "シャッターはすべて下りているはずなのに、二階の奥からゲームの待機音だけが響いている。誰かがさっきまで遊んでいたように画面が温かい。\n巡回表の欄は、私が書いた覚えのない字で埋まっていた。午前二時、異常なし。午前三時、異常なし。午前四時の欄だけが空いていて、そこに鉛筆が一本、きちんと置かれていた。私はそれを使わずに詰所へ戻った。詰所の時計は、まだ午前一時五十九分を指していた。"],
    ['title' => '窓の外に関する注意書き', 'author' => '作者不詳', 'body' => "窓から向かいの建物を覗くときは、建物と建物のあいだの下のほうを見てはいけない。片足を引きずる音が聞こえたら、明かりから離れて角を曲がること。\n向かいの建物の窓は、こちらの窓と同じ数だけある。同じ位置に同じカーテンが掛かり、同じ鉢植えが置かれている。ただ一つ違うのは、向こうの部屋では、まだ誰かが起きているということだ。テレビの青い光が、カーテンの隙間から一晩じゅう漏れている。"],
];
// 青空文庫に届かないとき：HTTP 200 のまま、手元の文章を「UTF-8 を Shift_JIS として読んだ」文字化けにして返す（本の中身が化ける演出）
$pick = $books[array_rand($books)];
$garble = function (string $t, int $len): string {
    $g = mb_convert_encoding($t, 'UTF-8', 'SJIS-win');
    $g = preg_replace('/[\x00-\x09\x0B-\x1F\x7F]/u', '', (string)$g) ?? '';
    return mb_substr($g, 0, $len);
};
echo json_encode([
    'ok'       => false,
    'fallback' => 'mojibake',
    'source'   => '青空文庫（取得失敗）',
    'kind'     => 'mojibake',
    'title'    => $garble($pick['title'], 12),
    'author'   => $garble($pick['author'], 8),
    'body'     => $garble($pick['body'], 320),
    'card'     => '',
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
