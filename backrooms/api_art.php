<?php
declare(strict_types=1);

require_once __DIR__ . '/api_client.php';

/**
 * 壁の額縁絵画用の画像 API。
 *
 * 1) ?list=1 … 額縁に掛ける実在の名画の一覧（JSON）。
 *    主ソース：Art Institute of Chicago API（キー不要・CC0 のパブリックドメイン作品。サーバーが固定のクエリで api.artic.edu を呼ぶ）。
 *    画像は IIIF（www.artic.edu/iiif/2/…）。ブラウザから CORS 付きで直接読み込む `src` と、このプロキシ経由の `alt` を返す。
 *    あわせて `met`：メトロポリタン美術館の作品（このプロキシ経由）。額縁ごとに AIC → Met の順で試すので、
 *    AIC の画像が読めない環境（CORS・ボット対策で拒否される等）でも、額縁ごとに違う実在の絵が掛かる。
 * 2) ?u=URL … 画像プロキシ（同一オリジン化）。WebGL のテクスチャはクロスオリジン画像を CORS なしで使えないため、
 *    サーバー側で取得・キャッシュして返す。任意 URL のプロキシ（SSRF）にならないよう、許可したホストと
 *    パスの形（正規表現）に完全一致する https の画像 URL だけを通す。
 */
const ART_ALLOWED = [
    // ホスト => パスの正規表現
    'images.metmuseum.org' => '#^/CRDImages/[A-Za-z0-9_./-]+\.(jpe?g|png|webp)$#i',
    'www.artic.edu'        => '#^/iiif/2/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/full/(600|843),/0/default\.jpg$#',
];
// api.artic.edu は一覧取得（下の固定 URL）にだけ使い、ユーザー指定の URL では呼ばない
const AIC_SEARCH_URL = 'https://api.artic.edu/api/v1/artworks/search?q=painting&query%5Bterm%5D%5Bis_public_domain%5D=true'
    . '&fields=id,title,artist_title,image_id,artwork_type_title&limit=40';
const AIC_IIIF = 'https://www.artic.edu/iiif/2/';
const MET_OBJECT_IDS = [436535, 437853, 436121, 436965, 438817, 436524];
// 追加の候補（v1 の search は 2026-10 に廃止。v1.1 はページング付き）
const MET_SEARCH_URL = 'https://collectionapi.metmuseum.org/public/collection/v1.1/search'
    . '?hasImages=true&isPublicDomain=true&medium=Paintings&q=landscape&limit=12&offset=0';

if (isset($_GET['list'])) {
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: public, max-age=3600');
    $items = [];
    $data = http_get_json_cached(AIC_SEARCH_URL, 86400, ['AIC-User-Agent: ' . API_USER_AGENT]);
    foreach (($data['data'] ?? []) as $a) {
        $id = (string)($a['image_id'] ?? '');
        if (($a['artwork_type_title'] ?? '') !== 'Painting' || !preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/', $id)) {
            continue;
        }
        $img = AIC_IIIF . $id . '/full/600,/0/default.jpg';
        $items[] = [
            'title'  => mb_substr((string)($a['title'] ?? 'Untitled'), 0, 120),
            'artist' => mb_substr((string)($a['artist_title'] ?? ''), 0, 80),
            'source' => 'Art Institute of Chicago',
            'src'    => $img,
            'alt'    => 'api_art.php?u=' . rawurlencode($img),
        ];
        if (count($items) >= 16) {
            break;
        }
    }
    // Met：固定の 6 作品＋検索の上位。未キャッシュの取得は合計 6 秒まで（残りは次回以降に少しずつキャッシュされる）
    $met = [];
    $ids = MET_OBJECT_IDS;
    $search = http_get_json_cached(MET_SEARCH_URL, 86400);
    foreach (array_slice((array)($search['objectIDs'] ?? []), 0, 12) as $oid) {
        if (is_int($oid) && !in_array($oid, $ids, true)) {
            $ids[] = $oid;
        }
    }
    $deadline = microtime(true) + 6.0;
    foreach ($ids as $oid) {
        if (microtime(true) > $deadline || count($met) >= 12) {
            break;
        }
        $m = http_get_json_cached('https://collectionapi.metmuseum.org/public/collection/v1/objects/' . (int)$oid, 86400);
        $img = (string)($m['primaryImageSmall'] ?? '');
        if (!is_safe_https_url($img) || !preg_match(ART_ALLOWED['images.metmuseum.org'], (string)parse_url($img, PHP_URL_PATH))
            || !str_starts_with($img, 'https://images.metmuseum.org/')) {
            continue;
        }
        $met[] = [
            'title'  => mb_substr((string)($m['title'] ?? 'Untitled'), 0, 120),
            'artist' => mb_substr((string)($m['artistDisplayName'] ?? ''), 0, 80),
            'source' => 'The Met',
            'src'    => 'api_art.php?u=' . rawurlencode($img),
        ];
    }
    echo json_encode(['ok' => count($items) + count($met) > 0, 'items' => $items, 'met' => $met], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

$url = (string)($_GET['u'] ?? '');
$parts = is_safe_https_url($url) ? parse_url($url) : false;
// 許可ホストのパス形に完全一致する https の画像だけ（ユーザー情報・ポート指定・クエリ・フラグメント付きは拒否。
// curl と parse_url の解釈差を突く URL を通さない）
$host = is_array($parts) ? (string)($parts['host'] ?? '') : '';
if (
    !is_array($parts)
    || ($parts['scheme'] ?? '') !== 'https'
    || !isset(ART_ALLOWED[$host])
    || isset($parts['user']) || isset($parts['pass']) || isset($parts['port'])
    || isset($parts['query']) || isset($parts['fragment'])
    || !preg_match(ART_ALLOWED[$host], (string)($parts['path'] ?? ''))
    || str_contains((string)$parts['path'], '..')
) {
    http_response_code(400);
    exit;
}

$cacheFile = CACHE_DIR . '/art_' . sha1($url) . '.img';
$failFile = CACHE_DIR . '/artfail_' . sha1($url);
$maxBytes = 4 * 1024 * 1024;

// 取得に失敗した URL は 1 時間すぐに 502 を返す（取得元に拒否される環境で毎回待たせない）
if (!is_file($cacheFile) && is_file($failFile) && filemtime($failFile) >= time() - 3600) {
    http_response_code(502);
    exit;
}
if (!is_file($cacheFile)) {
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_CONNECTTIMEOUT => 2,
        CURLOPT_TIMEOUT        => 6,
        CURLOPT_USERAGENT      => API_USER_AGENT,
        CURLOPT_PROTOCOLS      => CURLPROTO_HTTPS,
        CURLOPT_MAXFILESIZE    => $maxBytes,
    ]);
    $body = curl_exec($ch);
    $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $type = (string)curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
    if ($body === false || $status !== 200 || strlen($body) > $maxBytes || !preg_match('#^image/(jpeg|png|webp)#', $type)) {
        if (is_dir(CACHE_DIR) && count(glob(CACHE_DIR . '/artfail_*') ?: []) < 64) {
            @touch($failFile);
        }
        http_response_code(502);
        exit;
    }
    if (!is_dir(CACHE_DIR)) {
        @mkdir(CACHE_DIR, 0775, true);
    }
    // キャッシュは最大 48 枚まで（大量の別 URL でディスクを埋められないように）
    if (count(glob(CACHE_DIR . '/art_*.img') ?: []) < 48) {
        @file_put_contents($cacheFile, $body);
    }
} else {
    $body = (string)file_get_contents($cacheFile);
}

$info = getimagesizefromstring($body);
$mime = is_array($info) ? (string)$info['mime'] : '';
if (!in_array($mime, ['image/jpeg', 'image/png', 'image/webp'], true)) {
    http_response_code(502);
    exit;
}
header('Content-Type: ' . $mime);
header('Cache-Control: public, max-age=86400');
header('X-Content-Type-Options: nosniff');
echo $body;
