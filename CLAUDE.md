# Market Partners — мультимаркетплейс-дашборд

Аналитика для селлеров WB / Ozon / Яндекс.Маркет. FastAPI + vanilla JS (без
сборки). Владелец — Роман (Biomed Nutrition + агентство Market Partners).

## Прод (Render, регион Virginia)

| Сервис | URL | Что это |
|---|---|---|
| wb-dashboard | https://wb-dashboard-6wxf.onrender.com | кабинет Biomed (Starter, 512 МБ) |
| fk-dashboard | https://fk-dashboard.onrender.com | кабинет «Фабрика красоты»/Миагра (free) |
| romanvx | https://romanvx.onrender.com | wb-fetch Docker-сервис |
| mp-postgres | Basic-256mb, $6/мес | ОДНА база на оба кабинета |

- Деплой: пуш в `main` → Render автодеплоит оба дашборда.
- Несколько кабинетов на одном сервере: `backend/multi.py` (старт `python multi.py`,
  env `MULTI_CABINETS=tl,avr`; второй кабинет — переменные с префиксом `AVR__`).
  Маршрутизатор по cookie `mp_cab` (переход `/cab/<id>`), упавший процесс
  перезапускается, `/multi/health` — состояние.
- **База**: Render Postgres, кабинеты разведены по схемам через env
  `DB_SCHEMA` = `biomed` / `fk` (см. `backend/db.py`, search_path).
  До 2026-07-15 жили на Neon — там кончилась квота data transfer
  (5 ГБ/мес), из-за этого переехали. Neon-проекты можно удалить после
  2026-08-01. Перенос: `scripts/migrate_db.py`.
- Память 512 МБ — ГЛАВНОЕ ограничение. Все решения ниже растут из него.

## Архитектура выживания на 512 МБ (не ломать!)

- `backend/heavy.py` — semaphore(1): тяжёлые сборки строго по одной
  (`heavy.guard`). rss_mb() — замер памяти, пишется в логи.
- `backend/snapshot.py` — снапшоты кешей в kv_cache (zlib):
  переживают рестарт/сон. `save_parts`/`save_rows` — потоковое сжатие
  кусками (НЕ собирать гигантские JSON-строки в памяти!). Дедуп по md5,
  ключи >256 КБ пишутся не чаще раза в 6 ч (экономия трафика БД).
- Детальный отчёт WB (~45 тыс. строк) качается страницами по 10 тыс.
  (`wb_client._REPORT_KEEP` — проекция полей + sys.intern), снапшотится
  в `wb_detail`, после рестарта поднимается из БД мгновенно.
- Реклама по nmId (`_build_adv_nm_bg` в finance.py) ждёт, пока
  `_detail_fetching` не отпустит память; хранится помесячно в БД.
- `advert_client.get_spend_by_month` — lock+кеш: параллельные сборки P&L
  не дублируют запросы (иначе 429 от лимитера WB).
- `main.py`: `_keep_awake` (самопинг 7–24 МСК), `_warm_finance` (прогрев
  по очереди со стартовой задержкой 180с), `_prefetch_weekly`.
  `/api/health` → rss_mb, wb_detail_rows.

## Данные и клиенты

- `wb_client.py` — statistics/analytics/content API WB. Также:
  `get_commission_tariffs()` (официальные тарифы комиссии; ВНИМАНИЕ:
  поле `paidStorageKgvp` = «Склад WB (FBW)», `kgvpSupplier` = DBS!),
  `get_card_subjects()` (nmID → категория).
- `wb_finance_client.py` — finance-api (лимит 1 req/мин, паузы до 60с).
- `ozon_client.py`, `ozon_perf_client.py` (реклама Ozon, OAuth
  client_credentials), `ym_client.py`.
- `ozon_boxes.py` — короба поставок Ozon FBO (Склад → «Ozon: поставки»):
  «Таблица на отгрузку (N).xlsx» (лист «отгрузка OZON») сама находит поставку
  по кластеру и точному составу; заливка `cargoes/create` (ключ = № короба,
  `v2/cargoes/create/info` даёт № → cargo_id, kv `supply_box_numbers`);
  этикетки `cargoes-label` → PyMuPDF: страницы по № короба + «КОРОБ N из M»
  (шрифт `backend/assets/fonts/DejaVuSans-Bold.ttf`). Повторная заливка
  меняет cargo_id — напечатанные этикетки становятся недействительны.
- `truestats.py` — TrueStats (api.truestats.ru, заголовок X-Api-Token, только
  чтение) → Аналитика «Где теряем деньги» (`/api/tools/losses?period=`):
  P&L по артикулам и размерам, разложение цены штуки, месяцы, категории.
  Включается env `TRUESTATS_TOKEN` + `TRUESTATS_ACCOUNTS` (у Краше 3946).
  Прибыль = продажи − (продажи − toTransfer) − логистика − себестоимость −
  реклама деньгами − налог − хранение − прочие − опер. расходы − штрафы −
  приёмка (реклама бонусами WB в прибыль не входит). Лимит 60/мин — кеш 1 ч.
  Параметр period, не days: fetchJSON сам дописывает глобальный days.
- `sales_history.py` — таблица sales_daily (дата × платформа × SKU):
  вечная история продаж (WB API отдаёт только 90 дней — НЕ терять БД).
- `cost_store.py` — себестоимости; `catalog.py`/`catalog_fk.py` — SKU-карты
  кабинетов, `articleGroup` — группировка по категориям.
- `reviews_client.py` — отзывы всех площадок, инкрементальная догрузка.
- ИИ: `claude-opus-4-8` (продуктолог, вердикты ниши, Vision-разбор
  визуалов через base64, советы по рекламе). Ключ ANTHROPIC_API_KEY.

## Анти-бот WB (выдача поиска)

Серверные/прокси IP забанены WB (403/429/498). Работает ТОЛЬКО браузер с
домашнего IP: `agent/wb_browser_agent.py` (Playwright) крутится на втором
ПК владельца (МГТС), опрашивает `/api/tools/niche/pending?token=...`
(WB_AGENT_TOKEN, env) и отдаёт результаты в `/niche/ingest`. Джем-подписка
даёт официальный search-report API, но только по СВОИМ товарам.
«Рынок по запросам» (`routers/market.py`, вкладка Wildberries → Рынок по
запросам): исследования из списка запросов собирает `agent/wb_market.py --agent`
на ПК владельца (токен тот же WB_AGENT_TOKEN, адрес biomed.marketpartners.ru):
подсказки WB, выдача 100–200 шт. (цена, отзывы, остаток, реклама), анализ
лидеров и активных компонентов (ACTIVES — регулярки по названию). Частоты
запросов WB публично не отдаёт.

## Фронтенд

`frontend/app.js` (один файл, ~4000 строк) + `index.html`. При каждом
изменении app.js — поднять `?v=` в index.html (cache-bust). Паттерн
вкладок: `loadX(refresh)` → `renderX()`; при building-ответе — setTimeout
повторного опроса. Группы артикулов: GROUP_ORDER + articleGroup().

## Калькулятор маржи (routers/tools.py: get_margin)

Самый насыщенный инструмент: затраты на штуку из юнитки, окна усреднения
(свежие статьи — 2 мес, хранение/штрафы — 4 мес, авторасширение при <10
продаж), комиссия из официальных тарифов по категории, редактируемые
цена/себес/ДРР, 3 колонки целевых марж, цена покупателя (после СПП),
прогноз месяца (модель Холта с затуханием по 12 нед sales_daily —
`_sales_forecast`), алерт при изменении тарифов WB (`_tariff_watch`),
экспорт в Excel (POST /margin/export, учитывает правки с фронта).

## Env-переменные (Render)

DATABASE_URL (+DB_SCHEMA!), WB_API_KEY (+WB_ADVERT_KEY), OZON_CLIENT_ID/API_KEY,
OZON_PERF_CLIENT_ID/SECRET, YM_API_KEY/YM_CAMPAIGN_ID/YM_BUSINESS_ID, ANTHROPIC_API_KEY,
WB_AGENT_MODE=1 + WB_AGENT_TOKEN, KEEP_AWAKE, SQLITE_PATH (локально).

## Документация WB API

`docs/wb_api/` — официальные OpenAPI-спеки всех разделов WB
(13 файлов + INDEX.md со списком методов). При любой работе с WB API
СНАЧАЛА смотреть метод/поля/лимиты там, потом писать код — WB часто
выключает старые методы (напр., POST /adv/v1/promotion/adverts умер
07.2026), а dev.wildberries.ru с сервера недоступен.
Owner-only прокси для живой проверки методов (бой и песочница):
POST /api/tools/adv/sandbox {path, method, params?, json?, sandbox: bool}.
`docs/ozon_api/seller.json` — полная спека Ozon Seller API (458 методов).
`docs/ozon_api/performance.txt` — документация Ozon Performance API (реклама),
текстом. «Оплата за заказ»: ставка ФИКСИРОВАННАЯ (get_cpo_min_bids) — 28% от цены,
12% если товар одновременно в CPC-кампании; v2/bids/set устарел и значение не меняет.
Бюджет CPC: PATCH /api/client/campaign/{id} {weeklyBudget в 1e-6 ₽}; товары в CPC:
POST /api/client/campaign/{id}/products {bids:[{sku,bid}]}.
ПРАВИЛО при написании любого вызова API: выгружать из спеки ПОЛНУЮ схему
запроса + блок `example` (не обрезая вывод!) — enum-значения и обязательные
поля брать только оттуда, никогда не дописывать «по смыслу».

## Фиксация цен вне репрайсера Ozon

Репрайсер Ozon ставит ОДНУ цену (для покупателя) сразу на Ozon и WB. Товары с
разными ценами на площадках сняты с репрайсера (с 10.11.2026: ST-03, ST-07,
BMN-0013/0028/0035/0036) и держатся сторожем `routers/pricelock.py`
(kv `price_lock`, проверка раз в 30 мин, при сдвиге — восстановление + запись
в журнал «Плана роста»). Ozon: price = min_price (акции ниже не опустят).
Цена для покупателя Ozon (с картой) в API нет (prices/details — только Premium
Pro); пересчёт цены продавца — по витрине composer-api (cardPrice/price).

## Известные грабли

- Юнитка/P&L WB готовы только когда `pnl.source == "detail"` — до этого
  эндпоинты отдают building-message, фронт поллит.
- WB формирует отчёт реализации раз в неделю; хвост месяца добирается
  оперативными продажами (`tail_days`).
- Числа Ozon Performance приходят строками с запятой (`_num`).
- Комиссия WB выросла 07.07.2026 (+6–9 пп почти по всем категориям).
- Пароли/токены светились в переписке — при работе не публиковать их в
  коммитах; дефолтные admin/admin в кабинетах надо менять.

## Хвосты (на 2026-07-16)

- Rotate password у mp-postgres + обновить DATABASE_URL обоих сервисов.
- Сменить admin/admin в обоих кабинетах.
- Удалить Neon-проекты после 01.08.2026.
- Ozon «Запросы»: группировка по товарам доделана, следить за жалобами.
- Отложено: черновики ответов на отзывы без текста (draft-batch их
  пропускает).
