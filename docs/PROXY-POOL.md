# Пул прокси (proxy-pool)

Автоматический самовосстанавливающийся пул бесплатных SOCKS5/SOCKS4/HTTP прокси для флота:
сбор из 61 публичного списка (socks5 + socks4 + http из `Patrick-9936/nulls-proxy-farm`,
`utils/ProxyConnect` поддерживает все три протокола; адреса с путём/кредами по умолчанию
отбрасываются), нормализация, дедупликация, параллельная проверка в два этапа и ротация
на стороне клиента.

```
tools/proxy-pool.js  →  lib/ProxyPool.js  →  lib/ProxySources.js  →  utils/ProxyConnect.js
        ↓                      ↓
.runtime/proxies.json   .runtime/proxy-bad.json  ←  lib/ProxyRotator.js  ←  lib/Client.js
```

## Что считается рабочим прокси

Каждый кандидат проходит два этапа:

1. **TCP** — прямое TCP-подключение к `host:port` прокси (`--tcp-timeout`, по умолчанию 2500 мс).
2. **Game-hello** — через прокси открывается туннель до `config.host:config.port`
   (`brawl.server.dnull.xyz:9339`), отправляется настоящий `ClientHello` (10100), который
   строит `Messaging/Messages/Client/ModernClientHelloMessage.js` с лицензией из
   `client-license.bin` (binary 70.877.23, keyVersion 60, protocolVersion 2). Прокси
   считается рабочим только если пришёл пакет `20100` (`ServerHello`) длиной ≥ 28 байт
   с первым int32 = 24. Таймаут этапа — `--game-timeout` (по умолчанию 7000 мс).

Перед циклом выполняется прямой health-check игрового сервера без прокси. Он
диагностический: облачные VPS (например, AWS) могут не пускать напрямую к
`brawl.server.dnull.xyz:9339`, хотя через прокси всё работает — тогда цикл продолжается,
а в лог пишется `direct hello failed (...); continuing via proxies`. Если прямой
health-check не прошёл и при этом ни один кандидат не прошёл даже TCP, старый пул
не перезаписывается (защита от сетевой аварии на боксе).

В пул попадают только прошедшие оба этапа в текущем цикле; мёртвые удаляются. Уже
лежавшие в пуле прокси проверяются первыми (`--previous-file`, отключается `--fresh`).
Пул пишется атомарно: `<output>` (JSON) и `<output>.txt` (по одному URL на строку).

## Формат `.runtime/proxies.json`

```json
{
  "version": 1,
  "checkedAt": "2026-12-21T19:10:29.000Z",
  "node": "ip-172-31-45-217",
  "verification": "TCP connect + ClientHello/ServerHello (20100) through proxy; no account login performed",
  "target": { "host": "brawl.server.dnull.xyz", "port": 9339, "appBinaryVersion": "70.877", "binary": "70.877.23" },
  "stats": {
    "cycle": 2, "durationMs": 51200, "sources": 57, "sourcesOk": 54,
    "rawEntries": 54500, "uniqueCandidates": 800,
    "tcpChecked": 800, "tcpAlive": 210, "gameChecked": 210, "gameValid": 4, "poolSize": 4,
    "previousPool": 0, "previousAlive": 0, "shard": null,
    "tcpReasons": { "tcp timeout": 514 }, "gameReasons": { "timeout": 94 },
    "sourceStats": [{ "name": "proxifly-socks5", "protocol": "socks5", "entries": 1500, "error": null }]
  },
  "proxies": [
    {
      "url": "http://182.253.151.19:3128",
      "protocol": "http", "host": "182.253.151.19", "port": 3128,
      "tcpMs": 141, "latencyMs": 1164, "tunnelMs": 612,
      "score": 62.35, "successes": 2, "failures": 0,
      "firstSeen": "2026-12-21T19:05:54.000Z", "lastSeen": "2026-12-21T19:10:29.000Z"
    }
  ]
}
```

`latencyMs` — полное время от начала подключения к прокси до получения `ServerHello`
через туннель; `tcpMs` — время прямого TCP-коннекта к прокси; `tunnelMs` — время
установки туннеля. Формат совместим с `Proxy.loadPool()` и `--proxy-pool-file`.

## Скоринг

Оценка `0…100`:

| Вес | Компонент | Формула |
|---|---|---|
| 70 | скорость | `70 / (1 + latencyMs / 1000)` — 0 мс = 70, 500 мс = 46.7, 2 с = 23.3 |
| 20 | надёжность | `20 * successes / (successes + failures)` — счётчики цикла жизни записи |
| 10 | свежесть | `10 * exp(-ageHours / 6)` — 1.0 сразу после успешной проверки |

Пул отсортирован по `score` по убыванию (тай-брейк — меньший `latencyMs`). При повторной
проверке `successes` растёт; при слиянии двух пулов побеждает запись с большим score.
Прокси, который не прошёл проверку в цикле, в новый пул не попадает.

## Команды

```sh
# один цикл: собрать, проверить, записать .runtime/proxies.json
node tools/proxy-pool.js once

# то же с явными параметрами (пример для VPS)
node --max-old-space-size=64 tools/proxy-pool.js once \
  --candidates 4000 --limit 1000 --concurrency 150 --game-concurrency 60 \
  --tcp-timeout 2500 --game-timeout 7000 --interval 900

# фоновый цикл каждые 15 минут (detached, pid + лог + статус в .runtime/)
node tools/proxy-pool.js start --interval 900
node tools/proxy-pool.js status --json
node tools/proxy-pool.js refresh      # SIGUSR2 — начать цикл вне очереди
node tools/proxy-pool.js stop

# foreground-цикл (для systemd/journald или tmux)
node tools/proxy-pool.js run --interval 900

# слить пулы с двух боксов в один
node tools/proxy-pool.js merge \
  --input .runtime/box2-proxies.json --input .runtime/box1-proxies.json \
  --output .runtime/proxies.json --max-age 3600
```

### Флаги

| Флаг | По умолчанию | Назначение |
|---|---|---|
| `--root DIR` | корень репозитория | где лежат `config.json`, `client-license.bin`, `.runtime/` |
| `--output FILE` | `.runtime/proxies.json` | файл пула (относительно `--root`) |
| `--previous-file FILE` | равен `--output` | старый пул, который перепроверяется первым |
| `--interval SEC` | `900` | пауза между циклами в `run`/`start` (30…86400) |
| `--concurrency N` | `150` | параллельных TCP-проверок (1…300) |
| `--game-concurrency N` | `60` | параллельных game-hello проверок (1…200) |
| `--tcp-timeout MS` | `2500` | таймаут TCP-этапа |
| `--game-timeout MS` | `7000` | таймаут ClientHello→ServerHello |
| `--candidates N` | `4000` | максимум уникальных кандидатов за цикл |
| `--limit N` | `1000` | максимум рабочих прокси в пуле |
| `--download-concurrency N` | `12` | параллельных скачиваний списков |
| `--per-source N` | `1500` | максимум записей с одного списка (память) |
| `--source-timeout MS` | `15000` | таймаут скачивания одного списка |
| `--budget-ms MS` | `360000` | бюджет проверки за цикл |
| `--shard I/T` | — | проверять только шард `I` из `T` (например `0/2`) |
| `--fresh` | выкл. | не перепроверять старый пул |
| `--sources FILE` | — | свой JSON-массив `[{name, protocol, url}]` |
| `--max-age SEC` | `3600` | `merge`: выкидывать записи старше SEC (0 — без фильтра) |
| `--input FILE` | — | `merge`: входной пул (можно повторять) |
| `--json` | — | одна JSON-строка в stdout (`once`, `merge`, `status`) |
| `--quiet` | — | без строк прогресса |

Логи цикла: `YYYY-MM-DDTHH:MM:SS.sssZ [cycle N] ...`, итоговая строка `run/start`:

```
2026-12-21T19:10:29.589Z cycle=2 sources=54/57 raw=54500 unique=800 tcp=210/800 game=4/210 pool=4 (51.1s)
```

Статус (.runtime/proxy-pool-status.json) содержит `lastCycle`, `lastError`,
`consecutiveErrors`, `lastSuccessAt`, `history` (последние 20 циклов: harvested/tcpAlive/
gameValid/poolSize) и жив ли pid.

## Ротация в клиенте

```sh
# пул из файла (--proxy-pool — алиас --proxy-pool-file)
node Program.js login --account accounts/bot-1.json --proxy-pool .runtime/proxies.json --once

# один прокси (URL, не только --proxy-file)
node Program.js login --account accounts/bot-1.json --proxy socks5://HOST:PORT --once

# через переменную окружения
NULLS_PROXY_POOL=.runtime/proxies.json node Program.js login --account accounts/bot-1.json --once

# флот: все боты берут прокси из одного пула
node tools/fleet.js start --count 3 --proxy-pool .runtime/proxies.json --proxy-retries 3
```

Поведение `lib/Client.js` в режиме пула (`--proxy-pool` / `--proxy-pool-file` /
`NULLS_PROXY_POOL` / `PROXY_POOL`):

- **Sticky per account**: `sha256(accountKey) % pool.length` даёт стабильную стартовую
  запись в отсортированном по score пуле. `accountKey` — `hi:lo` аккаунта, иначе имя
  файла аккаунта. Пока пул не изменился, бот переподключается через тот же прокси.
- **Ротация при сбое**: ошибка/закрытие/таймаут сокета до выхода в `online` помечает
  текущий прокси плохим (sidecar `.runtime/proxy-bad.json`: `until`, `failures`, `error`),
  и клиент через 250 мс пробует следующий здоровый прокси. Максимум `--proxy-retries`
  переключений на попытку (по умолчанию 3); после исчерпания включается обычный
  reconnect/ошибка. При успешном `Home` запись удаляется из bad-файла.
- Кулдаун плохого прокси: `NULLS_PROXY_BAD_MS` (по умолчанию 300000 мс), растёт с числом
  сбоев до 30 минут. Если здоровых нет — берётся прокси вне кулдауна, кроме уже
  испробованных в этой попытке.
- `--proxy-file proxy.json` и фиксированный `--proxy URL` имеют приоритет над пулом.
- Для боя по UDP (`--battle-transport udp`) из пула берутся только `socks5://` записи
  (UDP ASSOCIATE); HTTP-прокси годятся только для TCP-входа.
- Пустой/отсутствующий пул: вызывается `onProxyPoolEmpty`, ошибка `PROXY_FAILED`
  («Нет проверенных прокси»), как и раньше.

Переменные окружения:

| Переменная | Действие |
|---|---|
| `NULLS_PROXY_POOL` / `PROXY_POOL` | путь к файлу пула, если не задан `--proxy-pool`/`--proxy-pool-file` |
| `NULLS_PROXY_RETRIES` | сколько раз переключать прокси при сбое (по умолчанию 3) |
| `NULLS_PROXY_BAD_MS` | базовый кулдаун плохого прокси, мс (по умолчанию 300000) |

## Развёртывание на VPS (два бокса)

Пул крутится на двух боксах независимо, пулы сливаются в один `.runtime/proxies.json`.
Для проверки не нужна копия всего клиента: `tools/proxy-pool.js` тянет только
`lib/ProxyPool.js`, `lib/ProxySources.js`, `utils/ProxyConnect.js`, `utils/NullsLicense.js`,
`lib/Errors.js`, `Messaging/Messages/Client/ModernClientHelloMessage.js`,
`DataStream/ByteStream.js`, `config.json` и `client-license.bin` — примерно 140 КБ.

| Бокс | Адрес | Роль | Ресурсы |
|---|---|---|---|
| box2 | `admin@32.237.97.243` | цикл + merge-таймер, канонический `proxies.json` | RAM ~91 МБ free → `--max-old-space-size=48`, `--concurrency 80 --game-concurrency 25 --candidates 3000 --limit 500` |
| box1 | `admin@52.64.236.166` | цикл; на диск кладётся только ~140 КБ скриптов + JSON-пул, логи в journald | RAM свободна → `--max-old-space-size=64`, `--concurrency 180 --game-concurrency 60 --candidates 4000 --limit 1000` |

Раскладка (одинаковая на обоих):

```
/home/admin/proxy-pool/
  config.json
  client-license.bin
  tools/proxy-pool.js
  lib/{ProxyPool,ProxySources,ProxyRotator,Errors}.js
  utils/{ProxyConnect,NullsLicense}.js
  Messaging/Messages/Client/ModernClientHelloMessage.js
  DataStream/ByteStream.js
  .runtime/                 # создаётся сама (pid, log, status, пулы)
```

Заливка с машины, где лежит репозиторий (tar поверх ssh, ничего лишнего):

```sh
for host in 32.237.97.243 52.64.236.166; do
  tar -C client -czf - \
    config.json client-license.bin tools/proxy-pool.js \
    lib/ProxyPool.js lib/ProxySources.js lib/ProxyRotator.js lib/Errors.js \
    utils/ProxyConnect.js utils/NullsLicense.js \
    Messaging/Messages/Client/ModernClientHelloMessage.js DataStream/ByteStream.js \
  | ssh -i ~/.ssh/koch67.pem admin@$host \
      'mkdir -p /home/admin/proxy-pool && tar -xzf - -C /home/admin/proxy-pool'
done
```

Node на обоих боксах — `/usr/bin/node` (v20.19.2).

### systemd (основной вариант)

`/etc/systemd/system/nulls-proxy-pool.service` на box1:

```ini
[Unit]
Description=Nulls proxy pool (harvest + game-hello validation)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=admin
WorkingDirectory=/home/admin/proxy-pool
ExecStart=/usr/bin/node --max-old-space-size=64 /home/admin/proxy-pool/tools/proxy-pool.js run \
  --root /home/admin/proxy-pool --interval 900 \
  --candidates 4000 --limit 1000 --concurrency 180 --game-concurrency 60 \
  --tcp-timeout 2500 --game-timeout 7000 --download-concurrency 8
Restart=always
RestartSec=20
# Логи идут в journald (ограничен systemd-journald), файловый лог не растёт.
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
```

На box2 — тот же юнит, но с запасом по памяти и своим локальным файлом пула
(канонический `proxies.json` пишет merge-таймер):

```ini
[Unit]
Description=Nulls proxy pool box2 (local shard)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=admin
WorkingDirectory=/home/admin/proxy-pool
ExecStart=/usr/bin/node --max-old-space-size=48 /home/admin/proxy-pool/tools/proxy-pool.js run \
  --root /home/admin/proxy-pool --interval 900 --output .runtime/box2-proxies.json \
  --candidates 3000 --limit 500 --concurrency 80 --game-concurrency 25 \
  --tcp-timeout 2500 --game-timeout 7000 --download-concurrency 6 --per-source 1200
Restart=always
RestartSec=20
# oom_score_adj чтобы не задеть чужие процессы при нехватке RAM
OOMScoreAdjust=300
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
```

Включение на каждом боксе:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now nulls-proxy-pool
systemctl status nulls-proxy-pool --no-pager
journalctl -u nulls-proxy-pool -n 30 --no-pager
node /home/admin/proxy-pool/tools/proxy-pool.js status --root /home/admin/proxy-pool --json
```

### Слияние пулов двух боксов (box2)

На box2 создаётся ключ и добавляется в `authorized_keys` на box1, чтобы box2 мог читать
`/home/admin/proxy-pool/.runtime/proxies.json` с box1:

```sh
# на box2
ssh-keygen -t ed25519 -N '' -f /home/admin/.ssh/id_proxy_merge
cat /home/admin/.ssh/id_proxy_merge.pub
# на box1
echo '<pub>' >> /home/admin/.ssh/authorized_keys
# на box2 проверить
ssh -i /home/admin/.ssh/id_proxy_merge admin@52.64.236.166 \
  'cat /home/admin/proxy-pool/.runtime/proxies.json | head -c 200'
```

Скрипт `/home/admin/proxy-pool/sync-merge.sh` (лог ограничен 200 КБ):

```sh
#!/bin/sh
set -u
DIR=/home/admin/proxy-pool
RT="$DIR/.runtime"
mkdir -p "$RT"
TMP="$RT/box1-proxies.json.tmp"
if ssh -i /home/admin/.ssh/id_proxy_merge \
      -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new \
      admin@52.64.236.166 'cat /home/admin/proxy-pool/.runtime/proxies.json' > "$TMP" 2>>"$RT/merge.log"; then
  mv "$TMP" "$RT/box1-proxies.json"
else
  rm -f "$TMP"
  echo "$(date -u +%FT%TZ) box1 fetch failed, merging with cached file" >> "$RT/merge.log"
fi
/usr/bin/node --max-old-space-size=48 "$DIR/tools/proxy-pool.js" merge \
  --root "$DIR" \
  --input .runtime/box2-proxies.json --input .runtime/box1-proxies.json \
  --output .runtime/proxies.json --max-age 3600 >> "$RT/merge.log" 2>&1
# cap log
if [ -f "$RT/merge.log" ] && [ "$(wc -c < "$RT/merge.log")" -gt 204800 ]; then
  tail -n 200 "$RT/merge.log" > "$RT/merge.log.tmp" && mv "$RT/merge.log.tmp" "$RT/merge.log"
fi
```

`/etc/systemd/system/nulls-proxy-merge.service` + `.timer` (каждые 5 минут):

```ini
# nulls-proxy-merge.service
[Unit]
Description=Merge proxy pools from box1 and box2
After=network-online.target

[Service]
Type=oneshot
User=admin
ExecStart=/home/admin/proxy-pool/sync-merge.sh
```

```ini
# nulls-proxy-merge.timer
[Unit]
Description=Merge proxy pools every 5 minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=5min
AccuracySec=30s
Persistent=true

[Install]
WantedBy=timers.target
```

```sh
sudo chmod +x /home/admin/proxy-pool/sync-merge.sh
sudo systemctl daemon-reload
sudo systemctl enable --now nulls-proxy-merge.timer
systemctl list-timers nulls-proxy-merge.timer --no-pager
tail -n 5 /home/admin/proxy-pool/.runtime/merge.log
```

Итоговые файлы:

| Бокс | Файл | Что внутри |
|---|---|---|
| box1 | `/home/admin/proxy-pool/.runtime/proxies.json` | собственный пул box1 (game-valid этого бокса) |
| box2 | `/home/admin/proxy-pool/.runtime/box2-proxies.json` | собственный пул box2 |
| box2 | `/home/admin/proxy-pool/.runtime/proxies.json` | **слитый канонический пул** box2 + box1 (старше `--max-age` отброшено, дубли по url, побеждает больший score) |

Забрать канонический пул на телефон/клиент:

```sh
scp -i ~/.ssh/koch67.pem admin@32.237.97.243:/home/admin/proxy-pool/.runtime/proxies.json \
  .runtime/proxies.json
```

### Альтернативы: tmux / screen / cron

Без systemd (или для отладки):

```sh
# tmux
tmux new-session -d -s proxy-pool \
  'cd /home/admin/proxy-pool && /usr/bin/node --max-old-space-size=64 tools/proxy-pool.js run --interval 900 2>&1 | tee -a .runtime/proxy-pool.log'
tmux attach -t proxy-pool

# screen (есть на обоих боксах)
screen -dmS proxy-pool sh -c 'cd /home/admin/proxy-pool && /usr/bin/node --max-old-space-size=64 tools/proxy-pool.js run --interval 900 >> .runtime/proxy-pool.log 2>&1'

# detached-режим самого тула (pid-файл + ротация .runtime/proxy-pool.log)
node tools/proxy-pool.js start --root /home/admin/proxy-pool --interval 900
node tools/proxy-pool.js status --root /home/admin/proxy-pool --json
node tools/proxy-pool.js stop --root /home/admin/proxy-pool

# cron (box1; лог ротируется самим start)
*/15 * * * * /usr/bin/node /home/admin/proxy-pool/tools/proxy-pool.js once --root /home/admin/proxy-pool --quiet >> /home/admin/proxy-pool/.runtime/cron.log 2>&1
```

На box1 при файловом логе держите его маленьким: `start` ротирует
`.runtime/proxy-pool.log` на 1 МБ (2 архива), либо используйте journald (systemd) —
файловый лог тогда вообще не пишется. Скрипты и пул занимают < 300 КБ.

### Разделение проверки по шардам (опция)

Если нужно делить кандидатов между боксами, а не проверять каждый боксом целиком:
`--shard 0/2` на box1 и `--shard 1/2` на box2 (URL распределяются по FNV-1a хешу;
уже проверенные записи своего пула остаются в своём шарде). В этом режиме объединение
`merge` всё равно даёт полный пул из двух половин.

## Проверка вручную

```sh
# 1. Пул и статус
node tools/proxy-pool.js once --candidates 800 --limit 200 --concurrency 150 --game-concurrency 50
node -e 'const d=require("./.runtime/proxies.json"); console.log(d.stats.gameValid, d.proxies.slice(0,5).map(p=>[p.url,p.latencyMs,p.score]))'

# 2. Реальный вход через прокси из пула
cp accounts/deepseek6.json .runtime/proxy-login-test.json
node Program.js login --account .runtime/proxy-login-test.json \
  --proxy "$(node -e 'const d=require("./.runtime/proxies.json"); process.stdout.write(d.proxies[0].url)')" \
  --once --json

# 3. Вход через пул (sticky + ротация)
node Program.js login --account .runtime/proxy-login-test.json \
  --proxy-pool .runtime/proxies.json --once --json
```

Проверка через прокси не выполняет вход в аккаунт — только `ClientHello/ServerHello`.
`battle-transport udp` требует socks5-прокси из пула; HTTP-прокси работают для TCP-входа.
