# Проверка клиента для Nulls Brawl v70.877

## Что обновлено

Официальный APK со страницы [Nulls Brawl download](https://nulls.gg/servers/nulls-brawl/download/) имеет package `daniillnull.nulls.brawlstars`, versionName `70.877`, размер 1 360 688 785 байт и SHA-256 `21878ec5f96184f5c1d5f8c0a5129f258075b554a62560548a402143709cd75f`. Проверки `aapt2 dump badging` и `unzip -t` прошли.

В `config.json` выставлены клиентская версия `70.0.877`, content version `70.877.23` и fingerprint, полученные от живого сервера. Из `libg.so` подтверждены `protocolVersion=2`, `keyVersion=60`; извлечённый SPK совпал с прежним. `client-license.bin` обновлён из APK, блок размером 597 байт. Копии прежнего v69 config и license лежат в `/workspace/re-tools/v70/backups/`.

## Проверка на живом сервере

До записи обновления штатная read-only команда `node tools/update.js --check --apk /workspace/nb_70.877.apk` вернула `status: update-available`; после записи повторная проверка вернула `status: up-to-date`. Обе завершились с `verification.serverHello: true`. Fingerprint probe сообщил `70.877.23`. Отдельная попытка live guest Login описана ниже.

## Сверка с PCAP

В мобильном захвате ClientHello содержит непрозрачное `helloExtra` длиной 701 байт, тело — 777 байт. Headless-клиент с новой лицензией формирует `helloExtra` 699 байт и тело 775 байт; этот вариант принят живым сервером. Причина двухбайтовой разницы не установлена, содержимое поля не декодировалось, padding ради совпадения не добавлялся.

## Live Login: результат

Для теста использовалось отдельное guest-state, созданное специально для этой проверки; данные аккаунта из PCAP не использовались. Живой сервер ответил `ServerHello`, после чего headless отправил Login v10 с encrypted body 354 байта и получил закрытие соединения без `LoginOk` или `OwnHomeData`. Локальное состояние не содержит серверного ID или pass token.

Обе стороны считают body отдельно от внешнего 7-byte frame header: PCAP parser читает 2-byte type, 3-byte length, 2-byte version, затем переходит на `7 + length`; headless sender записывает тот же header отдельно и логирует только `encrypted.length`. Значит, мобильные 332 и headless 354 байта — сопоставимые body lengths, не ошибка подсчёта header.

Проверка длины показала, что `NullsLicense.apply()` задаёт Login seed, кодируемый VInt в 5 байт вместо 1 байта для нулевого offline-default. Поэтому body `LoginMessage` после применения runtime config составляет 257 байт; текущий Native19 wrapper добавляет 97 байт, что даёт наблюдаемые 354 байта. Успешный мобильный PCAP содержит Login body 332 байта, но его payload не декодировался, а мобильный crypto overhead и field-for-field соответствие не установлены. Разницу нельзя безопасно приписать конкретному полю, layout или crypto.

## Реверс и тесты

Криптокод не менялся: имеющиеся данные подтверждают только структуру ServerHello с объявленной 24-байтовой session value и четырьмя завершающими байтами, но не алгоритм и не смысл хвоста. Полный reverse не заявляется: sweep-покрытие обеих библиотек неполное; Ghidra обработка `libg.so` сохранила частичный проект после лимита 600 секунд.

В последнем прогоне `npm test` выполнено 283 теста: 282 прошли, 1 пропущен, ошибок 0. `npm run check` и `npm run bundle:check` прошли; `node Nulls.js --self-test` тоже проходит. `npm run lint` завершился без ошибок, с 153 предупреждениями.
