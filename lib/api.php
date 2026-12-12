<?php
/**
 * 外部APIを叩く共通関数。
 *
 * 成功も失敗も同じ形の配列で返す（＝失敗も「結果の1つ」として画面に出せる）:
 *   [
 *     'ok'     => bool,        // true なら成功
 *     'data'   => mixed,       // 成功時: JSONをデコードした配列（json=false なら文字列）
 *     'error'  => ?string,     // 失敗時の種類: not_found / rate_limit / server / timeout / network / bad_response / client
 *     'status' => int,         // HTTPステータス（通信できなかったら 0）
 *     'ms'     => int,         // かかった時間
 *     'cached' => bool,        // キャッシュから出したか
 *     'url'    => string,
 *   ]
 *
 * オプション:
 *   'ttl'      => キャッシュ秒数。既定 0（キャッシュしない）。ランダム系APIを
 *                 うっかりキャッシュすると毎回同じネタになるので、使う側が明示する。
 *   'timeout'  => このAPIだけタイムアウト秒数を変える
 *   'check'    => fn($data): true|string  中身の確認。true なら成功、文字列ならその種類で失敗。
 *                 （REST Countries のように「200 なのに中身がエラー」を割るため）
 *   'json'     => false にするとデコードせず文字列で返す
 *   'simulate' => 'not_found' 等を渡すと通信せずにその失敗を返す（演出の確認用）
 *   'https_only' => true なら https 以外へは接続もリダイレクトもしない（地下の PubChem で使う）
 *   'max_bytes'  => 応答がこの大きさを超えたら受け取らない（Content-Length がある応答だけに効く）
 */

require_once __DIR__ . '/../config.php';

function api_get(string $url, array $opt = []): array
{
    $ttl     = $opt['ttl'] ?? 0;
    $isJson  = $opt['json'] ?? true;
    $result  = ['ok' => false, 'data' => null, 'error' => null, 'status' => 0, 'ms' => 0, 'cached' => false, 'url' => $url];

    if (!empty($opt['simulate'])) {
        $result['error'] = $opt['simulate'];
        return $result;
    }

    // 1) キャッシュにあればそれを返す
    if ($ttl > 0) {
        $hit = api_cache_read($url, $ttl);
        if ($hit !== null) {
            return array_merge($result, ['ok' => true, 'data' => $hit['data'], 'status' => $hit['status'], 'cached' => true]);
        }
    }

    // 2) 通信
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS      => 3,
        CURLOPT_CONNECTTIMEOUT => API_CONNECT_TIMEOUT,
        CURLOPT_TIMEOUT        => $opt['timeout'] ?? API_TIMEOUT,
        CURLOPT_USERAGENT      => API_USER_AGENT,
    ]);
    if (!empty($opt['https_only'])) {
        curl_setopt($ch, CURLOPT_PROTOCOLS, CURLPROTO_HTTPS);
        curl_setopt($ch, CURLOPT_REDIR_PROTOCOLS, CURLPROTO_HTTPS);
    }
    if (!empty($opt['max_bytes'])) {
        curl_setopt($ch, CURLOPT_MAXFILESIZE, (int)$opt['max_bytes']);
    }
    $body  = curl_exec($ch);
    $errno = curl_errno($ch);
    $result['status'] = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $result['ms']     = (int)round(curl_getinfo($ch, CURLINFO_TOTAL_TIME) * 1000);

    // 3) 失敗の種類を決める（ここで決めた種類を、画面での失敗の見せ方に使う）
    if ($errno === CURLE_OPERATION_TIMEDOUT) {
        $result['error'] = 'timeout';
        return $result;
    }
    if ($body === false) {
        $result['error'] = 'network';
        return $result;
    }
    $status = $result['status'];
    if ($status === 404)  { $result['error'] = 'not_found';  return $result; }
    if ($status === 429)  { $result['error'] = 'rate_limit'; return $result; }
    if ($status >= 500)   { $result['error'] = 'server';     return $result; }
    if ($status >= 400)   { $result['error'] = 'client';     return $result; }

    // 4) 中身を確認する（HTTP 200 でも中身がエラーのことがある）
    $data = $body;
    if ($isJson) {
        $data = json_decode($body, true);
        if (!is_array($data)) {
            $result['error'] = 'bad_response';
            return $result;
        }
    }
    if (isset($opt['check'])) {
        $verdict = $opt['check']($data);
        if ($verdict !== true) {
            $result['error'] = is_string($verdict) ? $verdict : 'bad_response';
            return $result;
        }
    }

    // 5) 成功。成功したものだけキャッシュする（失敗を覚えると割れっぱなしになる）
    if ($ttl > 0) {
        api_cache_write($url, $status, $data);
    }
    return array_merge($result, ['ok' => true, 'data' => $data]);
}

// ---- キャッシュ（cache/ にURLごとのファイルを置くだけ） ----

function api_cache_path(string $url): string
{
    return CACHE_DIR . '/' . sha1($url) . '.json';
}

function api_cache_read(string $url, int $ttl): ?array
{
    $path = api_cache_path($url);
    if (!is_file($path) || filemtime($path) < time() - $ttl) {
        return null;
    }
    $saved = json_decode((string)file_get_contents($path), true);
    return is_array($saved) ? $saved : null;
}

function api_cache_write(string $url, int $status, mixed $data): void
{
    if (!is_dir(CACHE_DIR)) {
        mkdir(CACHE_DIR, 0777, true);
    }
    $json = json_encode(['url' => $url, 'status' => $status, 'data' => $data], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    // LOCK_EX: 大勢が同時に書いてもファイルが壊れないように
    file_put_contents(api_cache_path($url), $json, LOCK_EX);
}
