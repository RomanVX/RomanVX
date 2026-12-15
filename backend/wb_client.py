"""Async client for Wildberries Statistics API."""
import asyncio
import json
import logging
from datetime import datetime, timedelta

import httpx

from config import WB_API_KEY, USE_MOCK
import mock_data

_log = logging.getLogger(__name__)

STATS_BASE    = "https://statistics-api.wildberries.ru/api/v1"
REPORT_BASE   = "https://statistics-api.wildberries.ru"
ANALYTICS_BASE = "https://seller-analytics-api.wildberries.ru"
CONTENT_BASE  = "https://content-api.wildberries.ru"

# Актуальные пути nm-report (WB периодически меняет версии)
_NM_REPORT_PATHS = [
    "/api/v2/nm-report/detail",
    "/api/v1/nm-report/detail",
]


def _headers() -> dict:
    return {"Authorization": WB_API_KEY}


# Общий клиент с keep-alive: новый AsyncClient на каждый запрос платит
# ~100-300мс за TCP+TLS handshake, переиспользуемый — нет.
_client: httpx.AsyncClient | None = None


def _http() -> httpx.AsyncClient:
    global _client
    if _client is None or _client.is_closed:
        _client = httpx.AsyncClient(timeout=60)
    return _client


async def _get(url: str, params: dict) -> list[dict]:
    resp = await _http().get(url, headers=_headers(), params=params)
    if not resp.is_success:
        _log.error("WB API %s → %s %s", url, resp.status_code, resp.text[:300])
        resp.raise_for_status()
    return resp.json()


async def analytics_post(path: str, body: dict) -> tuple[int, dict | str]:
    """POST на seller-analytics-api (Джем-методы). Возвращает (status, json|text)
    без raise — для пробника и штатных вызовов с мягкой обработкой."""
    resp = await _http().post(ANALYTICS_BASE + path, headers=_headers(), json=body)
    try:
        return resp.status_code, resp.json()
    except ValueError:
        return resp.status_code, resp.text[:600]


COMMON_BASE = "https://common-api.wildberries.ru"
PRICES_BASE = "https://discounts-prices-api.wildberries.ru"


async def get_current_prices() -> dict[str, dict]:
    """Текущие цены кабинета (официальный API цен и скидок):
    {vendorCode: {nmID, price, discounted, discount}} — discounted это цена
    продавца ПОСЛЕ его скидки (до СПП), именно её видно в кабинете."""
    if USE_MOCK:
        return {f"PL-{nm}": {"nmID": nm, "price": p,
                             "discounted": round(p * 0.78), "discount": 22}
                for nm, p in mock_data.PRICES.items()}
    out: dict[str, dict] = {}
    offset = 0
    for _ in range(20):
        resp = await _http().get(
            f"{PRICES_BASE}/api/v2/list/goods/filter",
            headers=_headers(), params={"limit": 1000, "offset": offset})
        if not resp.is_success:
            _log.warning("WB prices → %s %s", resp.status_code, resp.text[:200])
            break
        goods = ((resp.json() or {}).get("data") or {}).get("listGoods") or []
        for g in goods:
            sizes = g.get("sizes") or []
            price = (sizes[0].get("price") if sizes else None) or 0
            disc = (sizes[0].get("discountedPrice") if sizes else None) or 0
            out[str(g.get("vendorCode") or "").strip()] = {
                "nmID": g.get("nmID"), "price": price,
                "discounted": round(disc), "discount": g.get("discount")}
        if len(goods) < 1000:
            break
        offset += 1000
    _log.info("WB prices: %d карточек", len(out))
    return out


async def get_commission_tariffs() -> dict[int, dict]:
    """Официальные тарифы комиссии WB по категориям (subjectID → проценты).

    GET /api/v1/tariffs/commission: kgvpSupplier — FBO (склад WB),
    kgvpMarketplace — FBS, kgvpSupplierExpress и др."""
    if USE_MOCK:
        return {}
    resp = await _http().get(f"{COMMON_BASE}/api/v1/tariffs/commission",
                             headers=_headers(), params={"locale": "ru"})
    if not resp.is_success:
        _log.warning("WB tariffs/commission → %s %s", resp.status_code, resp.text[:200])
        return {}
    out = {}
    for r in (resp.json() or {}).get("report") or []:
        sid = r.get("subjectID")
        if sid is not None:
            out[int(sid)] = {
                "subjectName": r.get("subjectName") or "",
                "parentName": r.get("parentName") or "",
                # имена полей WB обманчивы: paidStorageKgvp = «Склад WB (FBW)»,
                # kgvpMarketplace = FBS, kgvpSupplier = «Витрина DBS/Курьер»
                "fbo": r.get("paidStorageKgvp"),
                "fbs": r.get("kgvpMarketplace"),
            }
    _log.info("WB tariffs/commission: %d категорий", len(out))
    return out


async def get_card_subjects() -> dict[int, dict]:
    """Категория каждой карточки кабинета: nmID → {subjectID, subjectName}.

    POST /content/v2/get/cards/list с курсорной пагинацией."""
    if USE_MOCK:
        return {}
    out: dict[int, dict] = {}
    cursor = {"limit": 100}
    for _ in range(50):  # защита от бесконечного цикла
        body = {"settings": {"cursor": cursor, "filter": {"withPhoto": -1}}}
        resp = await _http().post(f"{CONTENT_BASE}/content/v2/get/cards/list",
                                  headers=_headers(), json=body)
        if not resp.is_success:
            _log.warning("WB cards/list → %s %s", resp.status_code, resp.text[:200])
            break
        data = resp.json() or {}
        cards = data.get("cards") or []
        for c in cards:
            nm = c.get("nmID")
            if nm:
                out[int(nm)] = {"subjectID": c.get("subjectID"),
                                "subjectName": c.get("subjectName") or ""}
        cur = data.get("cursor") or {}
        total = cur.get("total") or 0
        if total < cursor.get("limit", 100) or not cards:
            break
        cursor = {"limit": 100, "updatedAt": cur.get("updatedAt"), "nmID": cur.get("nmID")}
    _log.info("WB cards/list: %d карточек", len(out))
    return out


async def get_paid_storage(date_from: str, date_to: str) -> list[dict]:
    """Отчёт платного хранения (ретроспектива остатков по складам и дням).

    Async-задача: создать → дождаться done → скачать. Поля строк: date,
    warehouse, nmId, vendorCode, barcodesCount (шт на хранении), warehousePrice.
    Лимит 1 req/мин на создание."""
    if USE_MOCK:
        return []
    r = await _http().get(
        f"{ANALYTICS_BASE}/api/v1/paid_storage",
        headers=_headers(), params={"dateFrom": date_from, "dateTo": date_to})
    if not r.is_success:
        _log.warning("paid_storage create → %s %s", r.status_code, r.text[:200])
        return []
    task_id = ((r.json() or {}).get("data") or {}).get("taskId")
    if not task_id:
        return []
    for _ in range(30):
        await asyncio.sleep(5)
        st = await _http().get(
            f"{ANALYTICS_BASE}/api/v1/paid_storage/tasks/{task_id}/status",
            headers=_headers())
        if st.is_success and ((st.json() or {}).get("data") or {}).get("status") == "done":
            break
    dl = await _http().get(
        f"{ANALYTICS_BASE}/api/v1/paid_storage/tasks/{task_id}/download",
        headers=_headers())
    if not dl.is_success:
        _log.warning("paid_storage download → %s %s", dl.status_code, dl.text[:200])
        return []
    rows = dl.json() or []
    _log.info("paid_storage: %d строк за %s..%s", len(rows), date_from, date_to)
    return rows


_ROW_DROP = ("sticker", "gNumber", "srid", "incomeID", "cancelDate", "isSupply",
             "isRealization", "countryName")


def _slim_rows(rows: list[dict]) -> None:
    """Заказы/продажи WB за 90 дней у крупного кабинета — сотни тысяч строк:
    выкидываем неиспользуемые уникальные поля, повторяющиеся строки интернируем
    (склад, регион, артикул, бренд…) — иначе 512 МБ не хватает."""
    import sys as _sys
    for r in rows:
        for k in _ROW_DROP:
            r.pop(k, None)
        for k, v in r.items():
            if isinstance(v, str) and len(v) < 64:
                r[k] = _sys.intern(v)


def _learn_sku_map(rows: list[dict]) -> list[dict]:
    """Выучиваем связки nmId→артикул (нужны для остатков, где артикула нет)."""
    try:
        _slim_rows(rows)
    except Exception as e:
        _log.debug("slim rows failed: %s", e)
    try:
        import catalog as _cat
        _cat.learn_wb(rows)
    except Exception as e:
        _log.debug("learn_wb failed: %s", e)
    return rows


async def get_sales(date_from: datetime, date_to: datetime) -> list[dict]:
    if USE_MOCK:
        return mock_data.generate_sales(date_from, date_to)
    rows = await _get(
        f"{STATS_BASE}/supplier/sales",
        {"dateFrom": date_from.strftime("%Y-%m-%dT00:00:00"), "flag": 0},
    )
    return await asyncio.to_thread(_learn_sku_map, rows)


async def get_orders(date_from: datetime, date_to: datetime) -> list[dict]:
    if USE_MOCK:
        return mock_data.generate_orders(date_from, date_to)
    rows = await _get(
        f"{STATS_BASE}/supplier/orders",
        {"dateFrom": date_from.strftime("%Y-%m-%dT00:00:00"), "flag": 0},
    )
    return await asyncio.to_thread(_learn_sku_map, rows)


async def _learn_from_cards() -> None:
    """Список карточек товаров (Content API) → связки nmID→vendorCode.

    Работает для всех товаров, включая те, что без продаж — в отличие от
    доучивания из заказов."""
    import catalog as _cat
    url = f"{CONTENT_BASE}/content/v2/get/cards/list"
    cursor: dict = {"limit": 100}
    learned: list[dict] = []
    for _ in range(50):   # до 5000 карточек
        body = {"settings": {"cursor": cursor, "filter": {"withPhoto": -1}}}
        resp = await _http().post(url, headers=_headers(), json=body)
        if resp.status_code == 429:
            await asyncio.sleep(21)
            continue
        if not resp.is_success:
            _log.warning("WB cards list → %s %s", resp.status_code, resp.text[:200])
            return
        data = resp.json()
        cards = data.get("cards") or []
        for c in cards:
            if c.get("nmID") and c.get("vendorCode"):
                learned.append({"nmId": c["nmID"], "supplierArticle": c["vendorCode"]})
        cur = data.get("cursor") or {}
        if len(cards) < cursor["limit"] or not cur.get("nmID"):
            break
        cursor = {"limit": 100, "updatedAt": cur.get("updatedAt"), "nmID": cur.get("nmID")}
    if learned:
        await asyncio.to_thread(_cat.learn_wb, learned)
        _log.info("WB cards: выучено %d связок nmID→артикул", len(learned))



# Сгоревшие склады WB (пожары 07-08.2026): WB ещё показывает там остатки,
# но товара физически нет.
_BURNED_WH = ("краснодар", "невинномысск", "шушары", "новосаратовка",
              "электросталь", "котовск", "пенза", "новосемейкино", "тула")


def _is_burned_wh(warehouse_name: str) -> bool:
    w = str(warehouse_name or "").lower()
    return bool(w) and any(b in w for b in _BURNED_WH)


async def get_stocks() -> list[dict]:
    """Остатки на складах WB.

    Старый GET statistics-api /api/v1/supplier/stocks отключён 23.06.2026.
    Новый: POST seller-analytics-api /api/analytics/v1/stocks-report/wb-warehouses
    (лимит 3 req/мин, до 250 тыс. строк, пагинация limit/offset).
    Ответ не содержит артикула продавца — резолвим nmId через каталог,
    и приводим строки к формату старого API (supplierArticle/quantity/...).
    """
    if USE_MOCK:
        return mock_data.generate_stocks()

    import catalog as _cat

    url = f"{ANALYTICS_BASE}/api/analytics/v1/stocks-report/wb-warehouses"
    items: list[dict] = []
    offset = 0
    LIMIT = 250_000
    while True:
        resp = await _http().post(url, headers=_headers(),
                                  json={"limit": LIMIT, "offset": offset})
        if resp.status_code == 429:
            _log.warning("WB stocks-report 429 — ждём 21с")
            await asyncio.sleep(21)
            continue
        if not resp.is_success:
            _log.error("WB stocks-report → %s %s", resp.status_code, resp.text[:300])
            resp.raise_for_status()
        batch = (resp.json().get("data") or {}).get("items") or []
        items.extend(batch)
        if len(batch) < LIMIT:
            break
        offset += LIMIT
        await asyncio.sleep(21)  # rate limit 3 req/мин

    # сгоревшие склады: WB ещё показывает этот товар в остатках, но его
    # физически нет — выкидываем, чтобы дни запаса и поставки были честными
    # ТОЛЬКО точные имена, без городских синонимов: «спб» скрыл бы и живую
    # Уткину Заводь. «СПБ Шушары» ловится по слову «шушары».
    try:
        before = len(items)
        items = [it for it in items
                 if not _is_burned_wh(it.get("warehouseName", ""))]
        if before != len(items):
            _log.info("WB stocks: скрыто %d строк сгоревших складов",
                      before - len(items))
    except Exception as _e:
        _log.warning("burned filter: %s", _e)

    # если часть nmId не резолвится в артикул (новые товары) — доучиваем
    # связки из карточек товаров (Content API: nmID + vendorCode для ВСЕХ
    # товаров, даже без продаж), затем из заказов за 30 дней
    def _unresolved() -> bool:
        return any(it.get("nmId") and str(_cat.resolve_wb(it["nmId"])).isdigit()
                   for it in items)
    if _unresolved():
        try:
            await _learn_from_cards()
        except Exception as e:
            _log.warning("WB stocks: доучивание nmId из карточек не удалось: %s", e)
    if _unresolved():
        try:
            await get_orders(datetime.now() - timedelta(days=30), datetime.now())
        except Exception as e:
            _log.warning("WB stocks: доучивание nmId из заказов не удалось: %s", e)

    rows = []
    for it in items:
        nm = it.get("nmId")
        art = _cat.resolve_wb(nm) if nm else ""
        qty = it.get("quantity") or 0
        rows.append({
            "supplierArticle":  art,
            "nmId":             nm,
            "warehouseName":    it.get("warehouseName", ""),
            "quantity":         qty,
            "quantityFull":     qty,
            "inWayToClient":    it.get("inWayToClient") or 0,
            "inWayFromClient":  it.get("inWayFromClient") or 0,
            "chrtId":           it.get("chrtId"),
            "regionName":       it.get("regionName", ""),
        })
    _log.info("WB stocks-report: %d строк (%d складских позиций)", len(rows), len(items))
    return rows


_funnel_lock = asyncio.Lock()  # одна загрузка воронки одновременно (prefetch vs прямой запрос)


async def _funnel_pages(date_from: str, date_to: str, *, past=None, strict=False):
    """Yield Sales Funnel product pages, using the existing 429 retry policy."""
    FUNNEL_URL = f"{ANALYTICS_BASE}/api/analytics/v3/sales-funnel/products"
    body_base = {
        "selectedPeriod": {"start": date_from, "end": date_to},
        "nmIds": [], "brandNames": [], "subjectIds": [], "tagIds": [],
        "skipDeletedNm": False,
        "orderBy": {"field": "orderSum", "mode": "desc"},
        "limit": 1000,
    }
    if past:
        body_base["pastPeriod"] = {"start": past[0], "end": past[1]}
    offset = 0
    while True:
        # запрос одной страницы с retry на 429
        resp = None
        for attempt in range(4):
            resp = await _http().post(FUNNEL_URL, headers=_headers(), json={**body_base, "offset": offset})
            if resp.status_code == 429:
                _log.warning("WB funnel %s–%s → 429, retry %d/3 через 21с", date_from, date_to, attempt + 1)
                await asyncio.sleep(21)
                continue
            break
        if resp is None or not resp.is_success:
            code = resp.status_code if resp is not None else "—"
            _log.error("WB funnel %s–%s → %s %s", date_from, date_to, code,
                       resp.text[:300] if resp is not None else "")
            if strict:
                raise RuntimeError(f"WB Sales Funnel HTTP {code}")
            return
        data   = resp.json().get("data") or {}
        prods  = data.get("products") or []
        yield prods
        if len(prods) < 1000:
            break
        offset += 1000


async def get_funnel_comparison(current, previous, include_product):
    """Sales Funnel totals for two periods in a single paginated report."""
    if USE_MOCK:
        return {}, {}
    totals = {"selected": {}, "past": {}}
    fields = {"orderSum": "revenue", "orderCount": "units", "openCount": "card_opens"}
    async with _funnel_lock:
        async for products in _funnel_pages(*current, past=previous, strict=True):
            for product in products:
                if not include_product(product.get("product") or {}):
                    continue
                statistics = product.get("statistic") or {}
                for period, dates in (("selected", current), ("past", previous)):
                    values = statistics.get(period) or {}
                    bounds = values.get("period") or {}
                    if bounds and (bounds.get("start"), bounds.get("end")) != dates:
                        continue
                    for source, target in fields.items():
                        if values.get(source) is not None:
                            totals[period][target] = totals[period].get(target, 0) + values[source]
    return totals["selected"], totals["past"]


async def _nm_report_week_single(date_from: str, date_to: str) -> dict:
    orders_rub = orders_qty = buyouts_rub = buyouts_qty = 0
    async for prods in _funnel_pages(date_from, date_to):
        for p in prods:
            stat = p.get("statistic") or {}
            sp   = stat.get("selected") or {}
            orders_rub  += float(sp.get("orderSum",   0) or 0)
            orders_qty  += int(sp.get("orderCount",   0) or 0)
            buyouts_rub += float(sp.get("buyoutSum",  0) or 0)
            buyouts_qty += int(sp.get("buyoutCount",  0) or 0)
    return {"orders_rub": orders_rub, "buyouts_rub": buyouts_rub,
            "orders_qty": orders_qty,  "buyouts_qty": buyouts_qty}


async def get_nm_report_weeks(week_ranges: list[tuple[str, str]]) -> list[dict]:
    """Воронка продаж для списка недель с соблюдением лимита WB (3 запроса/мин).

    Лимит — token bucket: burst 3, пополнение ~1 токен / 20 сек.
    Поэтому первые 3 запроса идут сразу, далее по одному с паузой 21 сек.
    Возвращает точные цифры кабинета WB: «Заказали на сумму / Выкупили на сумму».
    """
    if USE_MOCK:
        return [{"orders_rub": 0, "buyouts_rub": 0, "orders_qty": 0, "buyouts_qty": 0}] * len(week_ranges)

    async with _funnel_lock:
        results: list[dict] = []
        for i, (s, e) in enumerate(week_ranges):
            if i >= 3:                       # после burst-окна — пауза перед каждым запросом
                await asyncio.sleep(21)
            results.append(await _nm_report_week_single(s, e))
        return results
    return results


# Поля детального отчёта, которые реально читаются дальше (finance/analytics).
# Сырые записи несут 60+ полей (kiz, стикеры, названия офисов, ИНН...) —
# на 100k строк это сотни МБ и OOM на Render free. Оставляем только нужное.
# reportDetailByPeriod v5 WB выключил (404 с 05.2026) — отчёт теперь в
# finance-api: POST /api/finance/v1/sales-reports/detailed (docs/wb_api/finances.yaml).
# Поля там в camelCase — переводим в старые имена, чтобы P&L/юнитка не менялись.
_FIN_FIELDS = {
    "rrdId": "rrd_id", "nmId": "nm_id", "vendorCode": "sa_name", "brandName": "brand_name",
    "subjectName": "subject_name", "techSize": "ts_name", "docTypeName": "doc_type_name",
    "sellerOperName": "supplier_oper_name", "bonusTypeName": "bonus_type_name",
    "country": "site_country", "orderDt": "order_dt", "saleDt": "sale_dt", "rrDate": "rr_dt",
    "quantity": "quantity", "retailPrice": "retail_price", "retailAmount": "retail_amount",
    "retailPriceWithDisc": "retail_price_withdisc_rub", "salePercent": "sale_percent",
    "commissionPercent": "commission_percent", "spp": "ppvz_spp_prc",
    "ppvzSalesCommission": "ppvz_sales_commission", "forPay": "ppvz_for_pay",
    "vw": "ppvz_vw", "vwNds": "ppvz_vw_nds", "ppvzReward": "ppvz_reward",
    "acquiringFee": "acquiring_fee", "deliveryService": "delivery_rub",
    "deliveryAmount": "delivery_amount", "returnAmount": "return_amount",
    "paidStorage": "storage_fee", "paidAcceptance": "acceptance", "penalty": "penalty",
    "deduction": "deduction", "additionalPayment": "additional_payment",
    "officeName": "office_name",
}

# текстовые поля; остальные finance-api отдаёт строками «116.28» — переводим в числа
_FIN_TEXT = {"vendorCode", "brandName", "subjectName", "techSize", "docTypeName",
             "sellerOperName", "bonusTypeName", "country", "orderDt", "saleDt", "rrDate",
             "officeName"}

_REPORT_PAGE = 20_000  # меньше страница → меньше пиковая память при парсинге


async def get_report_detail(date_from: datetime, date_to: datetime) -> list[dict]:
    """Детальный отчёт реализации (finance-api), пагинация по rrdId до 204.

    Returns the full financial report: per-item commission, logistics,
    storage, deductions, penalties, acquiring, for_pay etc.
    Запрашиваем только нужные поля и интернируем строки — иначе полугодовой
    отчёт не влезает в память инстанса.
    """
    if USE_MOCK:
        return mock_data.generate_report_detail(date_from, date_to)
    import wb_finance_client as wfc

    url = f"{wfc.FINANCE_BASE}/api/finance/v1/sales-reports/detailed"
    all_records: list[dict] = []
    rrdid = 0
    df_str = date_from.strftime("%Y-%m-%d")
    dt_str = date_to.strftime("%Y-%m-%d")

    while True:
        resp = await wfc._finance_post(url, {
            "dateFrom": df_str, "dateTo": dt_str, "limit": _REPORT_PAGE, "rrdId": rrdid,
            "period": "weekly", "fields": list(_FIN_FIELDS)}, timeout=120)
        if resp.status_code == 204:
            break
        if not resp.is_success:
            _log.error("sales-reports/detailed → %s %s", resp.status_code, resp.text[:300])
            resp.raise_for_status()
        # парсинг в потоке: на 0.1 CPU Render free разбор 20k строк держит
        # event loop десятки секунд и все запросы получают таймауты
        data = await asyncio.to_thread(json.loads, resp.text)
        if not isinstance(data, list) or not data:
            break
        got = len(data)
        rrdid = data[-1].get("rrdId") or 0

        def _slim(d):
            import sys as _sys
            out = []
            for r in d:
                row = {}
                for k, old in _FIN_FIELDS.items():
                    v = r.get(k)
                    if v is None:
                        continue
                    if k not in _FIN_TEXT:
                        try:
                            f = float(v)
                            v = int(f) if f.is_integer() and k in ("rrdId", "nmId", "quantity",
                                                                    "deliveryAmount", "returnAmount") else f
                        except (TypeError, ValueError):
                            pass
                    elif isinstance(v, str):
                        # бренды/артикулы/даты/типы повторяются в тысячах строк —
                        # интернирование хранит каждую строку в памяти один раз
                        v = _sys.intern(v)
                    row[old] = v
                out.append(row)
            return out

        all_records.extend(await asyncio.to_thread(_slim, data))
        del data  # сырые записи больше не нужны
        import gc
        gc.collect()  # сразу вернуть память сырой страницы (на 512 МБ критично)
        try:
            import heavy
            _log.info("sales-reports/detailed: got %d records (total %d, rss %.0f MB)",
                      got, len(all_records), heavy.rss_mb())
        except Exception:
            _log.info("sales-reports/detailed: got %d records (total %d)", got, len(all_records))
        if got < _REPORT_PAGE or not rrdid:
            break
        # пауза между страницами — в _finance_post (лимит 1 запрос/мин)

    return all_records


async def get_promotions(days_ahead: int = 30) -> list[dict]:
    """Календарь акций WB (dp-calendar-api): идущие и предстоящие акции."""
    if USE_MOCK:
        return []
    from datetime import timezone
    now = datetime.now(timezone.utc)
    params = {
        "startDateTime": now.strftime("%Y-%m-%dT00:00:00Z"),
        "endDateTime": (now + timedelta(days=days_ahead)).strftime("%Y-%m-%dT23:59:59Z"),
        "allPromo": "false",     # только акции, куда WB зовёт наши товары
        "limit": 50, "offset": 0,
    }
    r = await _http().get(
        "https://dp-calendar-api.wildberries.ru/api/v1/calendar/promotions",
        headers=_headers(), params=params)
    if not r.is_success:
        _log.warning("WB promotions → %s %s", r.status_code, r.text[:200])
        return []
    promos = ((r.json() or {}).get("data") or {}).get("promotions") or []
    if not promos:
        return []
    ids = ",".join(str(p.get("id")) for p in promos[:50] if p.get("id"))
    r2 = await _http().get(
        "https://dp-calendar-api.wildberries.ru/api/v1/calendar/promotions/details",
        headers=_headers(), params={"promotionIDs": ids})
    if r2.is_success:
        det = ((r2.json() or {}).get("data") or {}).get("promotions") or []
        return det
    return promos


async def get_promo_nomenclatures(promo_id: int, in_action: bool = True,
                                  limit: int = 100) -> list[dict]:
    """Номенклатуры акции WB: кто из наших УЖЕ в акции (in_action=True)
    или подходит как кандидат (False). Поля прокидываем как есть."""
    if USE_MOCK:
        return []
    r = await _http().get(
        "https://dp-calendar-api.wildberries.ru/api/v1/calendar/promotions/nomenclatures",
        headers=_headers(),
        params={"promotionID": promo_id, "inAction": str(in_action).lower(),
                "limit": limit, "offset": 0})
    if not r.is_success:
        _log.warning("WB promo nomenclatures %s → %s %s",
                     promo_id, r.status_code, r.text[:150])
        return []
    return ((r.json() or {}).get("data") or {}).get("nomenclatures") or []


async def get_box_tariffs() -> list[dict]:
    """Тарифы коробов по складам (FBW и FBS/Marketplace): база + литр.
    Числа приходят строками с запятой."""
    if USE_MOCK:
        return []
    from datetime import date as _d
    resp = await _http().get(f"{COMMON_BASE}/api/v1/tariffs/box",
                             headers=_headers(),
                             params={"date": _d.today().isoformat()})
    if not resp.is_success:
        _log.warning("WB tariffs/box → %s %s", resp.status_code, resp.text[:150])
        return []
    data = ((resp.json() or {}).get("response") or {}).get("data") or {}
    return data.get("warehouseList") or []
