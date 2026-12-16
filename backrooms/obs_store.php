<?php
declare(strict_types=1);

require_once __DIR__ . '/config.php';

/**
 * 観測記録（api_log.php）の保存先。Cloud Run はコンテナのファイルがインスタンスごとの一時領域なので、
 * 環境変数で永続化先が指定されていればそちらへ保存し、未設定・通信できないときはローカルの JSON ファイル（OBS_FILE）へ。
 *
 *   OBS_FIRESTORE_PROJECT（＋任意 OBS_FIRESTORE_COLLECTION、既定 observations）
 *       … Firestore（ネイティブモード、(default) データベース）。記録 1 件 = ドキュメント 1 つ（ID = テスターの id）
 *   OBS_GCS_BUCKET（＋任意 OBS_GCS_OBJECT、既定 observations.json）
 *       … Cloud Storage のオブジェクト 1 つに全件の JSON。世代番号の一致（ifGenerationMatch）で同時書き込みを防ぐ
 *   どちらも無い … ローカルの JSON ファイル（排他ロック）
 *
 * 認証は Cloud Run のメタデータサーバーのサービスアカウントのアクセストークン（ローカルの試験では OBS_ACCESS_TOKEN でも渡せる）。
 * 取れないときは 60 秒間ローカルへ切り替え（毎回待たせない）。保存する中身は数値・決まった値だけで、自由入力の文字列は無い。
 */
const OBS_GCP_META = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';

function obs_store_kind(): string
{
    if ((string)getenv('OBS_FIRESTORE_PROJECT') !== '') {
        return 'firestore';
    }
    if ((string)getenv('OBS_GCS_BUCKET') !== '') {
        return 'gcs';
    }
    return 'file';
}

/** HTTP（https。メタデータサーバーだけ http）。$status・$hdr（小文字の名前 → 値）を返す */
function obs_http(string $method, string $url, array $headers, ?string $body, int $timeout, ?int &$status = null, ?array &$hdr = null): ?string
{
    $meta = str_starts_with($url, 'http://metadata.google.internal/');
    if (!$meta && !str_starts_with($url, 'https://')) {
        return null;
    }
    $hdr = [];
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_CUSTOMREQUEST  => $method,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_CONNECTTIMEOUT => $meta ? 1 : 3,
        CURLOPT_TIMEOUT        => $timeout,
        CURLOPT_USERAGENT      => API_USER_AGENT,
        CURLOPT_HTTPHEADER     => $headers,
        CURLOPT_PROTOCOLS      => $meta ? CURLPROTO_HTTP : CURLPROTO_HTTPS,
        CURLOPT_HEADERFUNCTION => function ($ch, string $line) use (&$hdr): int {
            $p = strpos($line, ':');
            if ($p !== false) {
                $hdr[strtolower(trim(substr($line, 0, $p)))] = trim(substr($line, $p + 1));
            }
            return strlen($line);
        },
    ]);
    if ($body !== null) {
        curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
    }
    $res = curl_exec($ch);
    $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    return $res === false ? null : (string)$res;
}

/** アクセストークン（期限の 60 秒前まで使い回す）。取れなければ null */
function obs_gcp_token(): ?string
{
    $env = (string)getenv('OBS_ACCESS_TOKEN');
    if ($env !== '') {
        return $env;
    }
    $file = CACHE_DIR . '/gcp_token.json';
    $c = is_file($file) ? json_decode((string)file_get_contents($file), true) : null;
    if (is_array($c)) {
        if (($c['fail'] ?? 0) > time()) {
            return null;
        }
        if (($c['exp'] ?? 0) > time() + 60 && is_string($c['token'] ?? null)) {
            return $c['token'];
        }
    }
    $res = obs_http('GET', OBS_GCP_META, ['Metadata-Flavor: Google'], null, 3, $st);
    $d = $res !== null && $st === 200 ? json_decode($res, true) : null;
    if (!is_array($d) || !is_string($d['access_token'] ?? null)) {
        cache_put_atomic_obs($file, json_encode(['fail' => time() + 60]));
        return null;
    }
    cache_put_atomic_obs($file, json_encode(['token' => $d['access_token'], 'exp' => time() + (int)($d['expires_in'] ?? 300)]));
    return $d['access_token'];
}

function cache_put_atomic_obs(string $file, string $data): void
{
    if (!is_dir(dirname($file))) {
        @mkdir(dirname($file), 0775, true);
    }
    $tmp = $file . '.' . getmypid() . '.' . mt_rand() . '.tmp';
    if (@file_put_contents($tmp, $data) !== false) {
        @rename($tmp, $file);
    }
}

// ---- ローカルの JSON ファイル ----
function obs_file_load(): array
{
    if (!is_file(OBS_FILE)) {
        return [];
    }
    $d = json_decode((string)file_get_contents(OBS_FILE), true);
    return is_array($d) ? $d : [];
}

/** $make(?array $prev, int $maxNo): array で 1 件を作って保存（排他ロック）。保存した記録を返す */
function obs_file_save(string $id, callable $make, int $max): ?array
{
    if (!is_dir(CACHE_DIR)) {
        @mkdir(CACHE_DIR, 0775, true);
    }
    $fp = @fopen(OBS_FILE, 'c+');
    if (!$fp || !flock($fp, LOCK_EX)) {
        return null;
    }
    $data = json_decode((string)stream_get_contents($fp), true);
    $data = is_array($data) ? $data : [];
    $data[$id] = $make($data[$id] ?? null, obs_max_no($data));
    $data = obs_trim($data, $max);
    ftruncate($fp, 0);
    rewind($fp);
    fwrite($fp, json_encode($data, JSON_UNESCAPED_UNICODE));
    fflush($fp);
    flock($fp, LOCK_UN);
    fclose($fp);
    return $data[$id] ?? null;
}

function obs_max_no(array $data): int
{
    $m = 0;
    foreach ($data as $e) {
        $m = max($m, (int)($e['no'] ?? 0));
    }
    return $m;
}

function obs_trim(array $data, int $max): array
{
    if (count($data) > $max) {
        uasort($data, fn($a, $b) => ($b['updated'] ?? 0) <=> ($a['updated'] ?? 0));
        $data = array_slice($data, 0, $max, true);
    }
    return $data;
}

// ---- Cloud Storage（オブジェクト 1 つに全件） ----
function obs_gcs_get(string $token, ?string &$gen): ?array
{
    $url = sprintf('https://storage.googleapis.com/storage/v1/b/%s/o/%s?alt=media',
        rawurlencode((string)getenv('OBS_GCS_BUCKET')), rawurlencode((string)(getenv('OBS_GCS_OBJECT') ?: 'observations.json')));
    $res = obs_http('GET', $url, ['Authorization: Bearer ' . $token], null, 5, $st, $hdr);
    if ($st === 404) {
        $gen = '0';
        return [];
    }
    if ($res === null || $st !== 200) {
        return null;
    }
    $gen = (string)($hdr['x-goog-generation'] ?? '');
    $d = json_decode($res, true);
    return is_array($d) && $gen !== '' ? $d : null;
}

function obs_gcs_save(string $token, string $id, callable $make, int $max): ?array
{
    for ($try = 0; $try < 3; $try++) {
        $data = obs_gcs_get($token, $gen);
        if ($data === null) {
            return null;
        }
        $data[$id] = $make($data[$id] ?? null, obs_max_no($data));
        $data = obs_trim($data, $max);
        $url = sprintf('https://storage.googleapis.com/upload/storage/v1/b/%s/o?uploadType=media&name=%s&ifGenerationMatch=%s',
            rawurlencode((string)getenv('OBS_GCS_BUCKET')), rawurlencode((string)(getenv('OBS_GCS_OBJECT') ?: 'observations.json')), $gen);
        obs_http('POST', $url, ['Authorization: Bearer ' . $token, 'Content-Type: application/json'],
            json_encode($data, JSON_UNESCAPED_UNICODE), 6, $st);
        if ($st === 200) {
            return $data[$id];
        }
        if ($st !== 412) {
            return null;   // 412 = 他のリクエストが先に書いた。読み直してやり直す
        }
    }
    return null;
}

// ---- Firestore（記録 1 件 = ドキュメント 1 つ） ----
function obs_fs_base(): string
{
    return sprintf('https://firestore.googleapis.com/v1/projects/%s/databases/(default)/documents',
        rawurlencode((string)getenv('OBS_FIRESTORE_PROJECT')));
}

function obs_fs_coll(): string
{
    $c = (string)(getenv('OBS_FIRESTORE_COLLECTION') ?: 'observations');
    return preg_match('/^[A-Za-z0-9_-]{1,64}$/', $c) ? $c : 'observations';
}

/** 記録（数値・文字列・文字列の配列だけ）⇔ Firestore のフィールド */
function obs_fs_encode(array $e): array
{
    $f = [];
    foreach ($e as $k => $v) {
        if (is_int($v)) {
            $f[$k] = ['integerValue' => (string)$v];
        } elseif (is_array($v)) {
            $f[$k] = ['arrayValue' => ['values' => array_map(fn($x) => ['stringValue' => (string)$x], array_values($v))]];
        } else {
            $f[$k] = ['stringValue' => (string)$v];
        }
    }
    return $f;
}

function obs_fs_decode(array $fields): array
{
    $e = [];
    foreach ($fields as $k => $v) {
        if (isset($v['integerValue'])) {
            $e[$k] = (int)$v['integerValue'];
        } elseif (isset($v['arrayValue'])) {
            $e[$k] = array_map(fn($x) => (string)($x['stringValue'] ?? ''), (array)($v['arrayValue']['values'] ?? []));
        } else {
            $e[$k] = (string)($v['stringValue'] ?? '');
        }
    }
    return $e;
}

function obs_fs_query(string $token, string $field, int $limit): ?array
{
    $q = ['structuredQuery' => ['from' => [['collectionId' => obs_fs_coll()]],
        'orderBy' => [['field' => ['fieldPath' => $field], 'direction' => 'DESCENDING']], 'limit' => $limit]];
    $res = obs_http('POST', obs_fs_base() . ':runQuery', ['Authorization: Bearer ' . $token, 'Content-Type: application/json'],
        json_encode($q), 6, $st);
    $rows = $res !== null && $st === 200 ? json_decode($res, true) : null;
    if (!is_array($rows)) {
        return null;
    }
    $out = [];
    foreach ($rows as $r) {
        if (isset($r['document']['fields'])) {
            $e = obs_fs_decode($r['document']['fields']);
            $out[(string)($e['id'] ?? '')] = $e;
        }
    }
    return $out;
}

function obs_fs_save(string $token, string $id, callable $make): ?array
{
    $url = obs_fs_base() . '/' . obs_fs_coll() . '/' . rawurlencode($id);
    $res = obs_http('GET', $url, ['Authorization: Bearer ' . $token], null, 5, $st);
    if ($st !== 200 && $st !== 404) {
        return null;
    }
    $prev = $st === 200 ? obs_fs_decode((array)(json_decode((string)$res, true)['fields'] ?? [])) : null;
    $maxNo = 0;
    if ($prev === null) {
        $top = obs_fs_query($token, 'no', 1);
        if ($top === null) {
            return null;
        }
        $maxNo = obs_max_no($top);
    }
    $e = $make($prev, $maxNo);
    obs_http('PATCH', $url, ['Authorization: Bearer ' . $token, 'Content-Type: application/json'],
        json_encode(['fields' => obs_fs_encode($e)], JSON_UNESCAPED_UNICODE), 6, $st);
    return $st === 200 ? $e : null;
}

// ---- 共通の入口 ----
/** 1 件を保存。戻り値 [記録, 実際に使った保存先] */
function obs_store_save(string $id, callable $make, int $max): array
{
    $kind = obs_store_kind();
    if ($kind !== 'file' && ($token = obs_gcp_token()) !== null) {
        $e = $kind === 'firestore' ? obs_fs_save($token, $id, $make) : obs_gcs_save($token, $id, $make, $max);
        if ($e !== null) {
            return [$e, $kind];
        }
    }
    return [obs_file_save($id, $make, $max), 'file'];
}

/** 全件（Firestore は更新の新しい順に最大 60 件）。戻り値 [id → 記録, 実際に使った保存先] */
function obs_store_load(): array
{
    $kind = obs_store_kind();
    if ($kind !== 'file' && ($token = obs_gcp_token()) !== null) {
        $d = $kind === 'firestore' ? obs_fs_query($token, 'updated', 60) : obs_gcs_get($token, $gen);
        if ($d !== null) {
            return [$d, $kind];
        }
    }
    return [obs_file_load(), 'file'];
}
