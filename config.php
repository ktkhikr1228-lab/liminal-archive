<?php
// 設定はここに集める。課題条件やデモ環境が変わったらここだけ直す。

const API_TIMEOUT         = 5;   // 1回の通信の最大秒数。超えたら失敗として扱う
const API_CONNECT_TIMEOUT = 3;   // 接続までの最大秒数
const API_USER_AGENT      = 'BoardShiftWorld/1.0 (https://github.com/ktkhikr1228-lab/WebAPI; university class project)';

const CACHE_DIR = __DIR__ . '/cache';

// 自分のサーバーの場所。自作APIを、外部APIと同じく HTTP 越しに呼ぶために使う。
const SELF_BASE_URL_CLI = 'http://localhost/muscle_sushi';

function self_base_url(): string
{
    if (!isset($_SERVER['SERVER_PORT'], $_SERVER['SCRIPT_NAME'])) {
        return SELF_BASE_URL_CLI;
    }
    $https = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
    $port  = (int)$_SERVER['SERVER_PORT'];
    $dir   = rtrim(str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'])), '/');
    return ($https ? 'https' : 'http') . '://127.0.0.1:' . $port . $dir;
}

const DEBUG = true; // 提出前に false にする
