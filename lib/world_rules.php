<?php
declare(strict_types=1);

require_once __DIR__ . '/api.php';
require_once __DIR__ . '/victory.php';

/**
 * 複数の外部 Web API（Open-Meteo / P2P地震情報 / USNO 月齢）を叩いて、
 * その試合の「時間モード」「勝利条件3つ」「初期GP・演出テーマ」を決定する。
 * いずれの API が失敗してもフォールバックで必ずゲームが成立する。
 */

function wmo_weather_label(int $code): string
{
    if ($code === 0) return '快晴';
    if ($code <= 3) return '晴れ・曇り';
    if ($code <= 48) return '霧';
    if ($code <= 67) return '雨';
    if ($code <= 77) return '雪';
    if ($code <= 82) return 'にわか雨';
    return '雷雨・荒天';
}

function quake_scale_label(int $scale): string
{
    return match ($scale) {
        10 => '震度1',
        20 => '震度2',
        30 => '震度3',
        40 => '震度4',
        45 => '震度5弱',
        50 => '震度5強',
        55 => '震度6弱',
        60 => '震度6強',
        70 => '震度7',
        default => '震度不明',
    };
}

function moon_phase_ja(string $phase): string
{
    return match ($phase) {
        'Full Moon'     => '満月',
        'New Moon'      => '新月',
        'First Quarter' => '上弦の月',
        'Last Quarter'  => '下弦の月',
        default         => $phase,
    };
}

function fetch_world_match_rules(?string $overrideTimeMode = null): array
{
    $sources = [];
    $anyFallback = false;

    // 1. Open-Meteo（東京の現在の天気・風速）→ 時間モード
    $weatherUrl = 'https://api.open-meteo.com/v1/forecast?latitude=35.6895&longitude=139.6917&current=temperature_2m,wind_speed_10m,weather_code&timezone=Asia%2FTokyo';
    $wRes = api_get($weatherUrl, ['ttl' => 300, 'timeout' => 4]);

    $timeMode = 'standard';
    if ($wRes['ok'] && isset($wRes['data']['current'])) {
        $cur = $wRes['data']['current'];
        $temp = (float)($cur['temperature_2m'] ?? 0);
        $wind = (float)($cur['wind_speed_10m'] ?? 0);
        $code = (int)($cur['weather_code'] ?? 3);
        $label = wmo_weather_label($code);

        if ($wind >= 15.0 || $code >= 51) {
            $timeMode = 'blitz';
            $effect = '荒天・強風 → Blitz (10秒) 戦';
        } elseif ($code <= 1 && $wind < 8.0) {
            $timeMode = 'tactical';
            $effect = '快晴・穏やか → Tactical (60秒) 戦';
        } else {
            $timeMode = 'standard';
            $effect = '標準コンディション → Standard (25秒) 戦';
        }

        $sources[] = [
            'api'      => 'Open-Meteo',
            'ok'       => true,
            'cached'   => $wRes['cached'],
            'ms'       => $wRes['ms'],
            'summary'  => sprintf('東京: %s / %.1f℃ / 風速 %.1f km/h', $label, $temp, $wind),
            'effect'   => $effect,
        ];
    } else {
        $anyFallback = true;
        $sources[] = [
            'api'      => 'Open-Meteo',
            'ok'       => false,
            'cached'   => false,
            'ms'       => $wRes['ms'],
            'summary'  => '取得失敗 (' . ($wRes['error'] ?? 'error') . ')',
            'effect'   => '既定ルール: Standard (25秒) 戦',
        ];
    }

    if ($overrideTimeMode !== null && in_array($overrideTimeMode, ['blitz', 'standard', 'tactical'], true)) {
        $timeMode = $overrideTimeMode;
    }

    // 2. P2P地震情報（直近の地震）→ 勝利条件3つの抽選シード
    $quakeUrl = 'https://api.p2pquake.net/v2/history?codes=551&limit=1';
    $qRes = api_get($quakeUrl, ['ttl' => 120, 'timeout' => 4]);

    if ($qRes['ok'] && isset($qRes['data'][0]['earthquake'])) {
        $eq = $qRes['data'][0]['earthquake'];
        $hypo = (string)($eq['hypocenter']['name'] ?? '不明');
        $scale = (int)($eq['maxScale'] ?? -1);
        $timeStr = (string)($eq['time'] ?? '');
        $seed = crc32($timeStr . '|' . $hypo . '|' . $scale);
        $conditions = pick_random_victory_conditions(3, $seed);

        $sources[] = [
            'api'      => 'P2P地震情報',
            'ok'       => true,
            'cached'   => $qRes['cached'],
            'ms'       => $qRes['ms'],
            'summary'  => sprintf('直近: %s（%s）', $hypo !== '' ? $hypo : '震源調査中', quake_scale_label($scale)),
            'effect'   => '地震データから今回の勝利条件3つを決定',
        ];
    } else {
        $anyFallback = true;
        $conditions = pick_victory_conditions_by_ids(['othello_count', 'shogi_king', 'hybrid_gp']);
        $sources[] = [
            'api'      => 'P2P地震情報',
            'ok'       => false,
            'cached'   => false,
            'ms'       => $qRes['ms'],
            'summary'  => '取得失敗 (' . ($qRes['error'] ?? 'error') . ')',
            'effect'   => '既定の勝利条件3つを適用',
        ];
    }

    // 3. USNO 月齢 API（直近の月相）→ 初期GPボーナスとテーマ
    $today = date('Y-m-d');
    $moonUrl = 'https://aa.usno.navy.mil/api/moon/phases/date?date=' . rawurlencode($today) . '&nump=1';
    $mRes = api_get($moonUrl, ['ttl' => 3600, 'timeout' => 4]);

    $initialGp = 3;
    $theme = 'normal';
    if ($mRes['ok'] && isset($mRes['data']['phasedata'][0]['phase'])) {
        $pData = $mRes['data']['phasedata'][0];
        $phase = (string)$pData['phase'];
        $phaseJa = moon_phase_ja($phase);
        if ($phase === 'Full Moon' || $phase === 'New Moon') {
            $initialGp = 4;
            $theme = $phase === 'Full Moon' ? 'fullmoon' : 'newmoon';
            $effect = "{$phaseJa}パワー → 両者 初期GP +1（4 GPスタート）";
        } else {
            $effect = "{$phaseJa} → 通常 初期GP（3 GPスタート）";
        }

        $sources[] = [
            'api'      => 'USNO 月齢',
            'ok'       => true,
            'cached'   => $mRes['cached'],
            'ms'       => $mRes['ms'],
            'summary'  => sprintf('次の月相: %s（%d/%d）', $phaseJa, (int)($pData['month'] ?? 0), (int)($pData['day'] ?? 0)),
            'effect'   => $effect,
        ];
    } else {
        $anyFallback = true;
        $sources[] = [
            'api'      => 'USNO 月齢',
            'ok'       => false,
            'cached'   => false,
            'ms'       => $mRes['ms'],
            'summary'  => '取得失敗 (' . ($mRes['error'] ?? 'error') . ')',
            'effect'   => '既定ルール: 初期GP 3',
        ];
    }

    return [
        'timeMode'   => $timeMode,
        'initialGp'  => $initialGp,
        'conditions' => $conditions,
        'worldMeta'  => [
            'generatedAt' => date('Y-m-d H:i:s'),
            'theme'       => $theme,
            'anyFallback' => $anyFallback,
            'sources'     => $sources,
        ],
    ];
}
