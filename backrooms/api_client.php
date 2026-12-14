<?php
declare(strict_types=1);

require_once __DIR__ . '/config.php';

/**
 * 共通 cURL + ファイルキャッシュ JSON 取得関数
 */
function http_get_json_cached(string $url, int $ttl = 0, array $headers = []): ?array
{
    $cacheFile = CACHE_DIR . '/http_' . sha1($url) . '.json';
    if ($ttl > 0 && is_file($cacheFile) && filemtime($cacheFile) >= time() - $ttl) {
        $saved = json_decode((string)file_get_contents($cacheFile), true);
        if (is_array($saved)) {
            return $saved;
        }
    }

    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS      => 3,
        CURLOPT_CONNECTTIMEOUT => 2,
        CURLOPT_TIMEOUT        => API_TIMEOUT,
        CURLOPT_USERAGENT      => API_USER_AGENT,
        CURLOPT_HTTPHEADER     => $headers,
    ]);

    $body = curl_exec($ch);
    $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);

    if ($body === false || $status < 200 || $status >= 300) {
        return null;
    }

    $decoded = json_decode($body, true);
    if (!is_array($decoded)) {
        return null;
    }

    if ($ttl > 0) {
        if (!is_dir(CACHE_DIR)) {
            mkdir(CACHE_DIR, 0777, true);
        }
        file_put_contents($cacheFile, json_encode($decoded, JSON_UNESCAPED_UNICODE), LOCK_EX);
    }

    return $decoded;
}

/**
 * 生のバイト列を取得（画像・ZIP・テキスト用）。失敗は null。
 * $info に HTTP ステータス・Content-Type・リダイレクト先を返す（リダイレクトは自動では追わない）
 */
function http_get_raw(string $url, int $timeout, int $maxBytes, array $headers = [], ?array &$info = null): ?string
{
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_CONNECTTIMEOUT => 3,
        CURLOPT_TIMEOUT        => $timeout,
        CURLOPT_USERAGENT      => API_USER_AGENT,
        CURLOPT_HTTPHEADER     => $headers,
        CURLOPT_PROTOCOLS      => CURLPROTO_HTTPS,
        CURLOPT_MAXFILESIZE    => $maxBytes,
    ]);
    $body = curl_exec($ch);
    $info = [
        'status'   => (int)curl_getinfo($ch, CURLINFO_HTTP_CODE),
        'type'     => (string)curl_getinfo($ch, CURLINFO_CONTENT_TYPE),
        'location' => (string)curl_getinfo($ch, CURLINFO_REDIRECT_URL),
    ];
    if ($body === false || strlen($body) > $maxBytes) {
        return null;
    }
    return $body;
}

/** 一時ファイルに書いてから rename（同時アクセスで読みかけのファイルを返さない） */
function cache_put_atomic(string $file, string $data): void
{
    if (!is_dir(CACHE_DIR)) {
        @mkdir(CACHE_DIR, 0775, true);
    }
    $tmp = $file . '.' . getmypid() . '.' . mt_rand() . '.tmp';
    if (@file_put_contents($tmp, $data) !== false) {
        @rename($tmp, $file);
    }
}

/**
 * JSON API をキャッシュ付きで取得。TTL 切れなら取り直し、失敗したら古いキャッシュを返す。
 * 取り直しは 1 プロセスだけ（ロックを取れなかったプロセスは古いキャッシュをそのまま返す）
 */
function cached_json_stale(string $url, int $ttl, array $headers = []): ?array
{
    $file = CACHE_DIR . '/http_' . sha1($url) . '.json';
    $stale = null;
    if (is_file($file)) {
        $stale = json_decode((string)file_get_contents($file), true);
        if (is_array($stale) && filemtime($file) >= time() - $ttl) {
            return $stale;
        }
    }
    if (!is_dir(CACHE_DIR)) {
        @mkdir(CACHE_DIR, 0775, true);
    }
    $lock = @fopen($file . '.lock', 'c');
    if ($lock && !flock($lock, LOCK_EX | LOCK_NB)) {
        fclose($lock);
        return is_array($stale) ? $stale : null;
    }
    $body = http_get_raw($url, API_TIMEOUT + 2, 4 * 1024 * 1024, $headers, $info);
    $data = ($body !== null && $info['status'] >= 200 && $info['status'] < 300) ? json_decode($body, true) : null;
    if (is_array($data)) {
        cache_put_atomic($file, json_encode($data, JSON_UNESCAPED_UNICODE));
    } elseif (is_file($file)) {
        @touch($file, time() - $ttl + 600); // 失敗時は 10 分後まで再試行しない
    }
    if ($lock) {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
    return is_array($data) ? $data : (is_array($stale) ? $stale : null);
}

function http_get_json(string $url, array $headers = []): ?array
{
    return http_get_json_cached($url, 0, $headers);
}

function is_safe_https_url(string $url): bool
{
    return $url !== ''
        && filter_var($url, FILTER_VALIDATE_URL) !== false
        && str_starts_with($url, 'https://')
        && preg_match('/[\'"()\\\\\s]/', $url) === 0;
}

/**
 * 1. Backrooms Wiki (MediaWiki API)
 */
function fetch_backrooms_entry(): array
{
    $query = http_build_query([
        'action'       => 'query',
        'generator'    => 'random',
        'grnnamespace' => 0,
        'grnlimit'     => 1,
        'prop'         => 'extracts|pageimages',
        'exintro'      => 'true',
        'explaintext'  => 'true',
        'piprop'       => 'original',
        'format'       => 'json',
    ]);

    $data = http_get_json(BACKROOMS_API_URL . '?' . $query);
    $pages = $data['query']['pages'] ?? null;

    if (is_array($pages) && !empty($pages)) {
        $page = reset($pages);
        $title = trim((string)($page['title'] ?? ''));
        $extract = trim((string)($page['extract'] ?? ''));
        if ($title !== '' && $extract !== '') {
            if (mb_strlen($extract, 'UTF-8') > 360) {
                $extract = mb_substr($extract, 0, 360, 'UTF-8') . '...';
            }
            return [
                'ok'      => true,
                'source'  => 'Backrooms Wiki API',
                'title'   => $title,
                'extract' => $extract,
            ];
        }
    }

    return [
        'ok'      => false,
        'source'  => 'LOCAL ARCHIVE',
        'title'   => 'Level 0 - "The Lobby"',
        'extract' => '湿った古いカーペットの臭い、単調な黄色い壁紙、唸り続ける蛍光灯のノイズ。スーパーの地下扉が閉まった瞬間、元の世界への帰り道は消えていた。',
    ];
}

/**
 * 2. Open-Meteo（東京の現在の天気・風速・昼夜）→ 窓の外の空＆屋外バイオーム傾向
 */
function fetch_real_weather(): array
{
    $url = 'https://api.open-meteo.com/v1/forecast?latitude=35.6895&longitude=139.6917&current=temperature_2m,wind_speed_10m,weather_code,is_day&timezone=Asia%2FTokyo';
    $data = http_get_json_cached($url, 600);
    if (is_array($data) && isset($data['current'])) {
        $c = $data['current'];
        $code = (int)($c['weather_code'] ?? 3);
        $isDay = (int)($c['is_day'] ?? 1) === 1;
        $temp = (float)($c['temperature_2m'] ?? 15.0);
        $wind = (float)($c['wind_speed_10m'] ?? 5.0);

        $sky = 'cloudy';
        $label = '曇天';
        if ($code === 0) { $sky = 'clear'; $label = '快晴'; }
        elseif ($code >= 95) { $sky = 'storm'; $label = '雷雨'; }
        elseif ($code >= 51) { $sky = 'rain'; $label = '雨'; }
        elseif ($code >= 45) { $sky = 'fog'; $label = '濃霧'; }

        return [
            'ok'     => true,
            'source' => 'Open-Meteo API',
            'label'  => $label,
            'sky'    => $sky,
            'isDay'  => $isDay,
            'temp'   => $temp,
            'wind'   => $wind,
        ];
    }

    return [
        'ok'     => false,
        'source' => 'DEFAULT WEATHER',
        'label'  => '不穏な曇天',
        'sky'    => 'storm',
        'isDay'  => false,
        'temp'   => 12.0,
        'wind'   => 8.0,
    ];
}

/**
 * 3. USNO 月齢 API → 屋外夜空の月相
 */
function fetch_moon_phase(): array
{
    $url = 'https://aa.usno.navy.mil/api/moon/phases/date?date=' . rawurlencode(date('Y-m-d')) . '&nump=1';
    $data = http_get_json_cached($url, 3600);
    $phase = (string)($data['phasedata'][0]['phase'] ?? '');
    if ($phase !== '') {
        $map = [
            'Full Moon'     => ['ja' => '満月',     'icon' => '🌕'],
            'New Moon'      => ['ja' => '新月',     'icon' => '🌑'],
            'First Quarter' => ['ja' => '上弦の月', 'icon' => '🌓'],
            'Last Quarter'  => ['ja' => '下弦の月', 'icon' => '🌗'],
        ];
        $m = $map[$phase] ?? ['ja' => $phase, 'icon' => '🌙'];
        return ['ok' => true, 'source' => 'USNO Moon API', 'phase' => $m['ja'], 'icon' => $m['icon']];
    }
    return ['ok' => false, 'source' => 'DEFAULT MOON', 'phase' => '朧月', 'icon' => '🌔'];
}

/**
 * 4. NOAA 宇宙天気 API（地磁気 Kp 指数）→ 空間安定度・蛍光灯の明滅強度
 */
function fetch_geomagnetic_kp(): array
{
    $data = http_get_json_cached('https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json', 1800);
    if (is_array($data) && count($data) > 1) {
        $last = end($data);
        $kp = is_array($last) && isset($last[1]) ? (float)$last[1] : 2.0;
        $stability = max(15, min(98, (int)round(96 - $kp * 10)));
        return [
            'ok'        => true,
            'source'    => 'NOAA Space Weather API',
            'kp'        => round($kp, 1),
            'stability' => $stability,
        ];
    }
    return ['ok' => false, 'source' => 'DEFAULT KP', 'kp' => 2.3, 'stability' => 74];
}

/**
 * 5. Poly Haven API（認証不要）→ プール水面・タイルテクスチャ URL
 */
function fetch_polyhaven_water_texture(): array
{
    $candidates = ['swimming_pool_tiles', 'water_01', 'blue_floor_tiles_01'];
    foreach ($candidates as $id) {
        $data = http_get_json_cached('https://api.polyhaven.com/files/' . $id, 86400);
        $url = (string)($data['Diffuse']['1k']['jpg']['url']
            ?? $data['Diffuse']['1k']['png']['url']
            ?? '');
        if (is_safe_https_url($url)) {
            return ['ok' => true, 'source' => 'Poly Haven API', 'url' => $url];
        }
    }
    return ['ok' => false, 'source' => 'CSS Procedural Water', 'url' => ''];
}

/**
 * 6. Dog CEO API → 規制モード（デカくてかわいい犬）の実写画像
 */
function fetch_giant_dog_image(): array
{
    $data = http_get_json_cached('https://dog.ceo/api/breeds/image/random', 180);
    $url = (string)($data['message'] ?? '');
    if (($data['status'] ?? '') === 'success' && is_safe_https_url($url)) {
        return ['ok' => true, 'source' => 'Dog CEO API', 'url' => $url];
    }
    return ['ok' => false, 'source' => 'SVG Giant Dog', 'url' => ''];
}

/**
 * 7. メトロポリタン美術館 API → 壁に掛かる古い額縁の絵画
 */
function fetch_met_painting(): array
{
    // 名画オブジェクト ID の代表リストから 1 つ取得（高速＆確実）
    $ids = [436535, 437853, 436121, 436965, 438817, 436524];
    $id = $ids[array_rand($ids)];
    $data = http_get_json_cached('https://collectionapi.metmuseum.org/public/collection/v1/objects/' . $id, 86400);
    $url = (string)($data['primaryImageSmall'] ?? '');
    if (is_safe_https_url($url)) {
        return [
            'ok'     => true,
            'source' => 'Met Museum API',
            'title'  => (string)($data['title'] ?? 'Untitled'),
            'url'    => $url,
        ];
    }
    return ['ok' => false, 'source' => 'DEFAULT FRAME', 'title' => 'Unknown Corridor', 'url' => ''];
}

/**
 * 8. 国土地理院 標高 API（千葉・津田沼付近の現実標高を基準点とする）
 */
function fetch_base_elevation(): array
{
    $url = 'https://cyberjapandata2.gsi.go.jp/general/dem/scripts/getelevation.php?lon=140.0209&lat=35.6894&outtype=JSON';
    $data = http_get_json_cached($url, 86400);
    if (is_array($data) && isset($data['elevation']) && is_numeric($data['elevation'])) {
        return ['ok' => true, 'source' => '国土地理院 標高API', 'elevation' => round((float)$data['elevation'], 1)];
    }
    return ['ok' => false, 'source' => 'DEFAULT ELEVATION', 'elevation' => 14.2];
}

/**
 * 起動時にまとめて外部 API コンテキストを構築
 */
function load_world_context(): array
{
    $entry   = fetch_backrooms_entry();
    $weather = fetch_real_weather();
    $moon    = fetch_moon_phase();
    $geo     = fetch_geomagnetic_kp();
    $water   = fetch_polyhaven_water_texture();
    $dog     = fetch_giant_dog_image();
    $art     = fetch_met_painting();
    $elev    = fetch_base_elevation();

    return [
        'entry'     => $entry,
        'weather'   => $weather,
        'moon'      => $moon,
        'geo'       => $geo,
        'water'     => $water,
        'dog'       => $dog,
        'art'       => $art,
        'elevation' => $elev,
        'loadedAt'  => date('Y-m-d H:i:s'),
    ];
}
