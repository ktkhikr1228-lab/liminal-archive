<?php
declare(strict_types=1);

require_once __DIR__ . '/api_client.php';

/**
 * 壁の額縁絵画用の画像プロキシ（Met Museum の画像を同一オリジンで返す）。
 * WebGL のテクスチャはクロスオリジン画像を CORS なしで使えない（読み込みが失敗して無地になる）ため、
 * サーバー側で取得・キャッシュして返す。取得元は images.metmuseum.org のみに限定する。
 */
$url = (string)($_GET['u'] ?? '');
$host = (string)(parse_url($url, PHP_URL_HOST) ?? '');
if (!is_safe_https_url($url) || $host !== 'images.metmuseum.org') {
    http_response_code(400);
    exit;
}

$cacheFile = CACHE_DIR . '/art_' . sha1($url) . '.img';
$maxBytes = 4 * 1024 * 1024;

if (!is_file($cacheFile)) {
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_CONNECTTIMEOUT => 2,
        CURLOPT_TIMEOUT        => 6,
        CURLOPT_USERAGENT      => API_USER_AGENT,
    ]);
    $body = curl_exec($ch);
    $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $type = (string)curl_getinfo($ch, CURLINFO_CONTENT_TYPE);
    if ($body === false || $status !== 200 || strlen($body) > $maxBytes || !preg_match('#^image/(jpeg|png|webp)#', $type)) {
        http_response_code(502);
        exit;
    }
    if (!is_dir(CACHE_DIR)) {
        @mkdir(CACHE_DIR, 0775, true);
    }
    @file_put_contents($cacheFile, $body);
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
