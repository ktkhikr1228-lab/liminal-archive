<?php
declare(strict_types=1);

require_once __DIR__ . '/api_client.php';

/**
 * 屋内の額縁・掲示板・モニター・床の開いた本に使うビジュアル画像（7 種の API の共通プール）。すべて無料・API キー不要。
 *   1. Metropolitan Museum of Art Collection API（パブリックドメインの作品 → primaryImageSmall）
 *   2. Cleveland Museum of Art Open Access API（CC0 の作品 → images.web）
 *   3. GBIF Occurrence API（標本・博物画像。CC0 のメディアだけ。画像は GBIF の画像キャッシュ api.gbif.org から）
 *   4. 国土地理院 地図タイル（1974〜78 年の空中写真 gazo1）
 *   5. Open Library Covers API（書籍の表紙）
 *   6. NASA Image and Video Library（images-api.nasa.gov）
 *   7. Wikimedia Commons API（古写真・建築写真。Public domain / CC0 のものだけ）
 * 置き場所は Level 0・無限図書館・歪な病院の屋内だけ（プール＋地下貯水池・屋外エリアには置かない。layout.php の vis_props_allowed）。
 *
 * ?list=1 … プールの一覧（JSON）。各ソースの検索結果はサーバーにキャッシュ（6 時間）し、取り直しに失敗したら古いキャッシュを返す。
 *           取り直しは 1 プロセスだけ（同時アクセスで外部 API を叩きすぎない）。
 * ?u=URL  … 画像プロキシ（同一オリジン化して WebGL のテクスチャに使えるようにする）。許可したホストとパスの形に一致する
 *           https の画像だけ。リダイレクトも 1 段ずつ同じ許可リストで確かめる。画像はキャッシュする（正直な User-Agent で取得するだけ）。
 *
 * エラー時も HTTP は常に 200。画像が取れないときは JSON {"ok":false,"fallback":"mojibake"}（X-Vis-Fallback: mojibake）を返し、
 * ブラウザ側（three_world.js）はその枠に文字化け・走査線のグリッチ画面を描く。失敗した URL は 1 時間すぐフォールバックを返す。
 */
const VIS_ALLOWED = [
    'images.metmuseum.org'      => '#^/CRDImages/[a-z]{2,4}/web-large/[A-Za-z0-9_.,()%-]+\.(jpe?g|png)$#i',
    'cyberjapandata.gsi.go.jp'  => '#^/xyz/gazo1/1[0-7]/\d{1,6}/\d{1,6}\.jpg$#',
    'covers.openlibrary.org'    => '#^/b/id/\d{1,12}-[ML]\.jpg$#',
    'archive.org'               => '#^/download/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+\.zip/\d{1,12}-[ML]\.jpg$#',
    'openaccess-cdn.clevelandart.org' => '#^/[A-Za-z0-9.()_-]{1,40}/[A-Za-z0-9.()_-]{1,60}_web\.jpe?g$#i',
    'api.gbif.org'              => '#^/v1/image/cache/fit-in/500x/occurrence/\d{1,12}/media/[0-9a-f]{32}$#',
    'images-assets.nasa.gov'    => '#^/image/[A-Za-z0-9_.-]+/[A-Za-z0-9_.~-]+\.jpe?g$#',
    'upload.wikimedia.org'      => '#^/wikipedia/commons/(thumb/)?[0-9a-f]/[0-9a-f]{2}/[^?\#]+\.(jpe?g|png)(/\d{2,4}px-[^?\#/]+)?$#i',
    'thumb.wikimedia.org'       => '#^/wikipedia/commons/thumb/[0-9a-f]/[0-9a-f]{2}/[^?\#]+\.(jpe?g|png)$#i',
    'images.dog.ceo'            => '#^/breeds/[a-z0-9-]+/[A-Za-z0-9_.()%-]+\.(jpe?g|png)$#i',   // 規制モードの犬（Dog CEO API）
];
// クエリ付きを許すのは archive.org の表紙の取り出し口だけ
const VIS_ALLOWED_QUERY = [
    '#^ia\d{3,6}\.us\.archive\.org$#' => ['#^/view_archive\.php$#', '#^archive=/\d+/items/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+\.zip&file=\d{1,12}-[ML]\.jpg$#'],
];
const MET_API = 'https://collectionapi.metmuseum.org/public/collection/v1';
const VIS_TTL = 6 * 3600;

/** 画像が取れないときの応答（HTTP 200。ブラウザは文字化けのグリッチ画面に切り替える） */
function vis_fallback(): never
{
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Vis-Fallback: mojibake');
    echo '{"ok":false,"fallback":"mojibake"}';
    exit;
}

/**
 * メトロポリタン美術館：v1.1 の検索（v1 の search は 2026-10-01 に廃止）で ID を取り、作品ごとに primaryImageSmall を読む。
 * 作品の JSON は 30 日キャッシュ。1 回の一覧で新しく取りに行く作品は 6 件まで（初回でも待たせすぎない）
 */
function vis_met_items(string $q): array
{
    $search = cached_json_stale('https://collectionapi.metmuseum.org/public/collection/v1.1/search?' . http_build_query([
        'q' => $q, 'hasImages' => 'true', 'isPublicDomain' => 'true', 'limit' => 40, 'offset' => 0,
    ]), VIS_TTL);
    $ids = array_values(array_filter(array_map('intval', (array)($search['objectIDs'] ?? [])), fn($i) => $i > 0));
    $items = [];
    $fresh = 0;
    foreach (array_slice($ids, 0, 30) as $id) {
        $file = CACHE_DIR . '/http_' . sha1(MET_API . '/objects/' . $id) . '.json';
        if (!is_file($file)) {
            if ($fresh >= 6) {
                continue;
            }
            $fresh++;
        }
        $o = cached_json_stale(MET_API . '/objects/' . $id, 30 * 86400);
        $img = (string)($o['primaryImageSmall'] ?? '');
        if (empty($o['isPublicDomain']) || !vis_allowed($img)) {
            continue;
        }
        $items[] = ['src' => vis_proxy_url($img), 'title' => mb_substr((string)($o['title'] ?? ''), 0, 80), 'source' => 'The Metropolitan Museum of Art'];
        if (count($items) >= 16) {
            break;
        }
    }
    return $items;
}

/** クリーブランド美術館：CC0 で画像のある作品（web サイズの JPEG） */
function vis_cleveland_items(string $q): array
{
    $d = vis_json('https://openaccess-api.clevelandart.org/api/artworks/?' . http_build_query([
        'q' => $q, 'has_image' => 1, 'cc0' => 1, 'limit' => 30, 'fields' => 'id,title,images,share_license_status',
    ]), fn($d) => !empty($d['data']));
    $items = [];
    foreach ((array)($d['data'] ?? []) as $a) {
        $img = (string)($a['images']['web']['url'] ?? '');
        if (($a['share_license_status'] ?? '') !== 'CC0' || !vis_allowed($img)) {
            continue;
        }
        $items[] = ['src' => vis_proxy_url($img), 'title' => mb_substr((string)($a['title'] ?? ''), 0, 80), 'source' => 'The Cleveland Museum of Art'];
    }
    return $items;
}

/**
 * GBIF：画像付きの標本記録から、メディア自体のライセンスが CC0 / パブリックドメインの画像だけを取る。
 * 画像の置き場所は機関ごとにばらばらなので、GBIF の画像キャッシュ（occurrence キー＋識別子の MD5）経由で 1 ホストにまとめる
 */
function vis_gbif_items(string $q): array
{
    $d = vis_json('https://api.gbif.org/v1/occurrence/search?' . http_build_query([
        'q' => $q, 'mediaType' => 'StillImage', 'basisOfRecord' => 'PRESERVED_SPECIMEN', 'license' => 'CC0_1_0', 'limit' => 40,
    ]), fn($d) => !empty($d['results']));
    $items = [];
    foreach ((array)($d['results'] ?? []) as $r) {
        $key = (int)($r['key'] ?? 0);
        foreach ((array)($r['media'] ?? []) as $m) {
            $id = (string)($m['identifier'] ?? '');
            if ($key <= 0 || $id === '' || !str_starts_with((string)($m['format'] ?? ''), 'image/')
                || !preg_match('#publicdomain|cc0#i', (string)($m['license'] ?? ''))) {
                continue;
            }
            $img = sprintf('https://api.gbif.org/v1/image/cache/fit-in/500x/occurrence/%d/media/%s', $key, md5($id));
            if (vis_allowed($img)) {
                $items[] = ['src' => vis_proxy_url($img), 'title' => mb_substr((string)($r['scientificName'] ?? ''), 0, 80), 'source' => 'GBIF'];
            }
            break;   // 1 件の記録から 1 枚
        }
    }
    return $items;
}

/**
 * 検索 API の JSON（6 時間キャッシュ）。HTTP 200 でも本文がエラー（Commons の「検索が混雑中」など）や結果 0 件なら
 * キャッシュを捨てて null（エラーを 6 時間覚えてしまわない）
 */
function vis_json(string $url, callable $hasResults): ?array
{
    $d = cached_json_stale($url, VIS_TTL);
    if (!is_array($d) || isset($d['error']) || !$hasResults($d)) {
        @unlink(CACHE_DIR . '/http_' . sha1($url) . '.json');
        return null;
    }
    return $d;
}

function vis_proxy_url(string $u): string
{
    return 'api_visuals.php?u=' . rawurlencode($u);
}

/** URL が許可リストに完全一致するか（ユーザー情報・ポート・フラグメントは拒否） */
function vis_allowed(string $url): bool
{
    if (!is_safe_https_url($url)) {
        return false;
    }
    $p = parse_url($url);
    if (!is_array($p) || ($p['scheme'] ?? '') !== 'https' || isset($p['user']) || isset($p['pass']) || isset($p['port']) || isset($p['fragment'])) {
        return false;
    }
    $host = (string)($p['host'] ?? '');
    $path = (string)($p['path'] ?? '');
    if (str_contains($path, '..')) {
        return false;
    }
    if (isset($p['query'])) {
        foreach (VIS_ALLOWED_QUERY as $hostRe => [$pathRe, $queryRe]) {
            if (preg_match($hostRe, $host) && preg_match($pathRe, $path) && preg_match($queryRe, (string)$p['query'])) {
                return true;
            }
        }
        return false;
    }
    return isset(VIS_ALLOWED[$host]) && preg_match(VIS_ALLOWED[$host], $path) === 1;
}

// ---- 一覧 ----
if (isset($_GET['list'])) {
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: public, max-age=1800');
    // 検索語は固定の候補から日替わりで選ぶ（利用者の入力では外部 API を呼ばない）
    $day = (int)floor(time() / 86400);
    $pick = fn(array $a, int $salt) => $a[($day + $salt) % count($a)];
    $pools = [];

    // 1. メトロポリタン美術館
    $metItems = vis_met_items($pick(['interior', 'room', 'corridor', 'architecture', 'staircase', 'street', 'night'], 0));
    if ($metItems) {
        $pools['met'] = $metItems;
    }

    // 2. クリーブランド美術館
    // 1 つ目の検索語で取れなければ、翌日の語で 1 回だけやり直す
    $clQ = ['interior', 'room', 'corridor', 'architecture', 'staircase', 'window', 'night'];
    $clItems = vis_cleveland_items($pick($clQ, 4)) ?: vis_cleveland_items($pick($clQ, 5));
    if ($clItems) {
        $pools['cleveland'] = $clItems;
    }

    // 3. GBIF（標本・博物画像）
    // 検索語は CC0 の画像が多い分類群だけ（蘭・菌類などは CC BY の画像ばかりで 0 件になる）
    $gbQ = ['Lepidoptera', 'Aves', 'Pteridophyta', 'Coleoptera'];
    $gbItems = vis_gbif_items($pick($gbQ, 5));
    if (count($gbItems) < 6) {
        $gbItems = array_merge($gbItems, vis_gbif_items($pick($gbQ, 6)));
    }
    if ($gbItems) {
        $pools['gbif'] = $gbItems;
    }

    // 4. 国土地理院 1974〜78 年の空中写真（主な都市の駅前。タイルの座標はあらかじめ計算済み）
    foreach ([[58199, 25804, '東京・新宿'], [57434, 26024, '大阪・梅田'], [57686, 25920, '名古屋'], [58500, 24065, '札幌'],
              [56510, 26269, '福岡'], [57482, 25961, '京都'], [58414, 25218, '仙台'], [56881, 26092, '広島'],
              [58185, 25854, '横浜'], [57377, 26027, '神戸'], [58083, 25299, '新潟'], [57644, 25604, '金沢']] as [$x, $y, $name]) {
        $dx = ($day + $x) % 3 - 1;   // 日によって隣のタイルにずらす
        $img = sprintf('https://cyberjapandata.gsi.go.jp/xyz/gazo1/16/%d/%d.jpg', $x + $dx, $y);
        $pools['gsi'][] = ['src' => vis_proxy_url($img), 'title' => $name . '（1974〜78 年の空中写真）', 'source' => '国土地理院'];
    }

    // 5. Open Library Covers
    $olQ = $pick(['hotel', 'architecture', 'office', 'library', 'swimming', 'hospital', 'parking'], 1);
    $ol = vis_json('https://openlibrary.org/search.json?' . http_build_query([
        'q' => $olQ, 'fields' => 'title,author_name,cover_i', 'limit' => 30,
    ]), fn($d) => !empty($d['docs']));
    foreach (($ol['docs'] ?? []) as $d) {
        $cid = (int)($d['cover_i'] ?? 0);
        if ($cid <= 0) {
            continue;
        }
        $pools['openlibrary'][] = ['src' => vis_proxy_url("https://covers.openlibrary.org/b/id/{$cid}-M.jpg"),
            'title' => mb_substr((string)($d['title'] ?? ''), 0, 80), 'source' => 'Open Library'];
    }

    // 6. NASA Image and Video Library
    $nasaQ = $pick(['hallway', 'interior', 'laboratory', 'control room', 'corridor', 'hangar', 'clean room'], 2);
    $nasa = vis_json('https://images-api.nasa.gov/search?' . http_build_query([
        'q' => $nasaQ, 'media_type' => 'image', 'page_size' => 30,
    ]), fn($d) => !empty($d['collection']['items']));
    foreach (($nasa['collection']['items'] ?? []) as $it) {
        $href = (string)($it['links'][0]['href'] ?? '');
        if (!vis_allowed($href)) {
            continue;
        }
        $pools['nasa'][] = ['src' => vis_proxy_url($href), 'title' => mb_substr((string)($it['data'][0]['title'] ?? ''), 0, 80), 'source' => 'NASA'];
    }

    // 7. Wikimedia Commons（Public domain / CC0 のファイルだけ）
    // 米国議会図書館の HABS（歴史的建造物調査）の写真はパブリックドメイン。建物の内部写真が多い
    // Commons の検索は混み合うと HTTP 200 のままエラーを返す。そのときは翌日の語で 1 回だけやり直す
    $wmQs = ['Historic American Buildings Survey interior hallway', 'Historic American Buildings Survey interior lobby',
        'Historic American Buildings Survey interior room', 'Historic American Buildings Survey stair hall',
        'Historic American Buildings Survey interior corridor', 'LCCN interior empty room'];
    $wm = null;
    foreach ([3, 4] as $salt) {
        $wm = vis_json('https://commons.wikimedia.org/w/api.php?' . http_build_query([
            'action' => 'query', 'format' => 'json', 'generator' => 'search', 'gsrsearch' => $pick($wmQs, $salt), 'gsrnamespace' => 6, 'gsrlimit' => 30,
            'prop' => 'imageinfo', 'iiprop' => 'url|mime|extmetadata', 'iiurlwidth' => 640, 'iiextmetadatafilter' => 'LicenseShortName',
        ]), fn($d) => !empty($d['query']['pages']));
        if ($wm !== null) {
            break;
        }
    }
    foreach (($wm['query']['pages'] ?? []) as $pg) {
        $ii = $pg['imageinfo'][0] ?? [];
        $lic = (string)($ii['extmetadata']['LicenseShortName']['value'] ?? '');
        $url = preg_replace('/\?.*$/', '', (string)($ii['thumburl'] ?? ''));   // 計測用のクエリを外す
        if (!in_array((string)($ii['mime'] ?? ''), ['image/jpeg', 'image/png', 'image/tiff'], true) || !preg_match('/public domain|^pd|cc0/i', $lic) || !vis_allowed($url)) {
            continue;
        }
        $pools['commons'][] = ['src' => vis_proxy_url($url), 'title' => mb_substr(preg_replace('/^File:|\.\w+$/', '', (string)($pg['title'] ?? '')), 0, 80),
            'source' => 'Wikimedia Commons（' . mb_substr($lic, 0, 24) . '）'];
    }

    // ソースが偏らないよう、各ソースから順番に 1 枚ずつ取り出して混ぜる（ソース内はシャッフル）
    foreach ($pools as &$list) {
        shuffle($list);
    }
    unset($list);
    $items = [];
    for ($k = 0; $k < 12 && count($items) < 56; $k++) {
        foreach ($pools as $list) {
            if (isset($list[$k])) {
                $items[] = $list[$k];
            }
        }
    }
    echo json_encode(['ok' => count($items) > 0, 'items' => $items, 'counts' => array_map('count', $pools)],
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

// ---- 画像プロキシ ----
$url = (string)($_GET['u'] ?? '');
if (!vis_allowed($url)) {
    vis_fallback();
}
$cacheFile = CACHE_DIR . '/vis_' . sha1($url) . '.img';
$failFile = CACHE_DIR . '/visfail_' . sha1($url);
$maxBytes = 3 * 1024 * 1024;

if (!is_file($cacheFile) && is_file($failFile) && filemtime($failFile) >= time() - 3600) {
    vis_fallback();
}
if (is_file($cacheFile)) {
    $body = (string)file_get_contents($cacheFile);
} else {
    $body = null;
    $cur = $url;
    for ($hop = 0; $hop < 4; $hop++) {
        $b = http_get_raw($cur, 8, $maxBytes, [], $info);
        if ($b !== null && in_array($info['status'], [301, 302, 303, 307, 308], true) && vis_allowed($info['location'])) {
            $cur = $info['location'];
            continue;
        }
        if ($b !== null && $info['status'] === 200 && preg_match('#^image/(jpeg|png|webp)#', $info['type'])) {
            $body = $b;
        }
        break;
    }
    if ($body === null) {
        if (count(glob(CACHE_DIR . '/visfail_*') ?: []) < 200) {
            if (!is_dir(CACHE_DIR)) {
                @mkdir(CACHE_DIR, 0775, true);
            }
            @touch($failFile);
        }
        vis_fallback();
    }
    // 画像キャッシュは最大 160 枚（超えたら古いものから消す）
    $files = glob(CACHE_DIR . '/vis_*.img') ?: [];
    if (count($files) >= 160) {
        usort($files, fn($a, $b) => filemtime($a) <=> filemtime($b));
        foreach (array_slice($files, 0, 16) as $f) {
            @unlink($f);
        }
    }
    cache_put_atomic($cacheFile, $body);
}

$info = getimagesizefromstring($body);
$mime = is_array($info) ? (string)$info['mime'] : '';
if (!in_array($mime, ['image/jpeg', 'image/png', 'image/webp'], true)) {
    @unlink($cacheFile);
    vis_fallback();
}
header('Content-Type: ' . $mime);
header('Cache-Control: public, max-age=86400');
header('X-Content-Type-Options: nosniff');
echo $body;
