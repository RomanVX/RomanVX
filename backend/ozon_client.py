"""Async client for Ozon Seller API — stocks and FBO sales."""
import asyncio
import logging
import time
from datetime import datetime, timedelta

import httpx

from config import OZON_CLIENT_ID, OZON_API_KEY

_log = logging.getLogger(__name__)
_BASE = "https://api-seller.ozon.ru"

_CACHE_TTL = 3600        # 1 hour (sales)
_STOCKS_CACHE_TTL = 7200  # 2 hours (stocks — resilient to intermittent 500s)

_stocks_cache: dict[str, int] = {}
_stocks_ts: float = 0.0
_sales_cache: dict[str, float] = {}
_sales_ts: float = 0.0
_lock = asyncio.Lock()


def _headers() -> dict:
    return {
        "Client-Id": OZON_CLIENT_ID,
        "Api-Key": OZON_API_KEY,
        "Content-Type": "application/json",
    }


# Общий клиент с keep-alive (без него каждый запрос = новый TLS handshake)
_client: httpx.AsyncClient | None = None


def _http() -> httpx.AsyncClient:
    global _client
    if _client is None or _client.is_closed:
        _client = httpx.AsyncClient(timeout=60)
    return _client


async def _post(path: str, body: dict) -> dict:
    for attempt in range(4):
        r = await _http().post(f"{_BASE}{path}", headers=_headers(), json=body)
        _log.debug("OZON POST %s → %s", path, r.status_code)
        if r.status_code == 429:      # лимит запросов/сек — ждём и повторяем
            wait = 2 * (attempt + 1)
            _log.warning("OZON %s → 429, пауза %dс (попытка %d/4)",
                         path, wait, attempt + 1)
            await asyncio.sleep(wait)
            continue
        if not r.is_success:
            _log.error("OZON %s → %s %s", path, r.status_code, r.text[:300])
            r.raise_for_status()
        return r.json()
    r.raise_for_status()
    return {}


async def _get_all_skus() -> list[dict]:
    """Paginate /v4/product/info/attributes → list of {sku, offer_id}."""
    items: list[dict] = []
    last_id = ""
    while True:
        data = await _post("/v4/product/info/attributes", {
            "filter": {"visibility": "ALL"},
            "last_id": last_id,
            "limit": 1000,
        })
        result = data.get("result") or []
        if not result:
            break
        for r in result:
            items.append({"sku": str(r.get("sku", "")), "offer_id": r.get("offer_id", "")})
        last_id = data.get("last_id", "")
        if not last_id or len(result) < 1000:
            break
    _log.info("OZON: got %d SKUs", len(items))
    return items


async def _fetch_stocks_v1(skus_info: list[dict]) -> dict[str, int]:
    """POST /v1/analytics/stocks by SKU batches — original endpoint."""
    sku_list = [s["sku"] for s in skus_info if s["sku"]]
    sku_to_offer = {s["sku"]: s["offer_id"] for s in skus_info}
    result: dict[str, int] = {}
    bad: list = []

    async def _batch(batch: list) -> None:
        # Ozon иногда отвечает 500 {"code":2} на пачку из‑за одного «битого» SKU —
        # делим пачку пополам, пока не отсеем его; остальные остатки не теряем
        try:
            data = await _post("/v1/analytics/stocks", {"skus": batch})
        except httpx.HTTPStatusError as e:
            if e.response.status_code >= 500 and len(batch) > 1:
                mid = len(batch) // 2
                await _batch(batch[:mid])
                await _batch(batch[mid:])
                return
            bad.extend(batch)
            return
        for item in data.get("items") or []:
            offer_id = sku_to_offer.get(str(item.get("sku", "")))
            if offer_id:
                result[offer_id] = result.get(offer_id, 0) + (item.get("available_stock_count") or 0)
        await asyncio.sleep(0.3)

    for i in range(0, len(sku_list), 100):
        await _batch(sku_list[i:i + 100])
    if bad:
        _log.warning("OZON stocks v1: пропущено %d SKU (Ozon 500): %s", len(bad), bad[:10])
    _log.info("OZON stocks v1: %d articles", len(result))
    if not result and bad:
        raise RuntimeError("v1/analytics/stocks: все пачки упали")
    return result


async def _fetch_stocks_warehouses() -> dict[str, int]:
    """POST /v2/analytics/stock_on_warehouses — fallback endpoint."""
    result: dict[str, int] = {}
    offset = 0
    while True:
        data = await _post("/v2/analytics/stock_on_warehouses", {
            "limit": 1000,
            "offset": offset,
            "warehouse_type": "ALL",
        })
        rows = (data.get("result") or {}).get("rows") or []
        if not rows:
            break
        for row in rows:
            oid = row.get("offer_id") or row.get("item_code") or ""   # в v2 артикул — item_code
            if not oid:
                continue
            result[oid] = result.get(oid, 0) + (row.get("free_to_sell_amount") or 0)
        offset += len(rows)
        if len(rows) < 1000:
            break
    _log.info("OZON stocks warehouses: %d articles", len(result))
    return result


async def get_stocks() -> dict[str, int]:
    """Return {offer_id: stock} — cached 2 hours, v1 with retry → v2 fallback."""
    global _stocks_cache, _stocks_ts
    if not OZON_CLIENT_ID or not OZON_API_KEY:
        return {}
    if time.monotonic() - _stocks_ts < _STOCKS_CACHE_TTL and _stocks_cache:
        _log.info("OZON stocks: cache hit (%d articles)", len(_stocks_cache))
        return dict(_stocks_cache)
    async with _lock:
        if time.monotonic() - _stocks_ts < _STOCKS_CACHE_TTL and _stocks_cache:
            return dict(_stocks_cache)
        result: dict[str, int] = {}
        # Try v1 with up to 3 retries
        skus_info = await _get_all_skus()
        for attempt in range(3):
            try:
                result = await _fetch_stocks_v1(skus_info)
                break
            except Exception as e:
                _log.warning("OZON v1/analytics/stocks attempt %d failed: %s", attempt + 1, e)
                if attempt < 2:
                    await asyncio.sleep(3)
        # Fallback to v2 if v1 gave nothing
        if not result:
            try:
                result = await _fetch_stocks_warehouses()
            except Exception as e:
                _log.warning("OZON stock_on_warehouses fallback failed: %s", e)
        if result:
            _stocks_cache = result
            _stocks_ts = time.monotonic()
            _log.info("OZON stocks: %d articles (cached)", len(result))
        else:
            _log.warning("OZON stocks: all endpoints failed — using stale cache (%d)", len(_stocks_cache))
        return dict(_stocks_cache)


async def get_stocks_by_cluster() -> list[dict]:
    """Аналитика остатков Ozon по кластерам: /v1/analytics/stocks.

    Ozon сам считает ads (продажи/день), idc (дни покрытия), оборачиваемость
    и излишки — общие и по кластеру. Возвращаем сырые строки (SKU × кластер)."""
    if not OZON_CLIENT_ID or not OZON_API_KEY:
        return []
    skus_info = await _get_all_skus()
    sku_list = [s["sku"] for s in skus_info if s["sku"]]
    rows: list[dict] = []
    for i in range(0, len(sku_list), 100):
        batch = sku_list[i:i + 100]
        try:
            data = await _post("/v1/analytics/stocks", {"skus": batch})
        except Exception as e:
            _log.warning("OZON stocks-by-cluster batch failed: %s", e)
            continue
        rows.extend(data.get("items") or [])
    _log.info("OZON stocks-by-cluster: %d строк (SKU×кластер)", len(rows))
    return rows


def _price_amount(v) -> float:
    """v3 отдаёт price объектом {amount, currency}, v2 отдавал строку."""
    if isinstance(v, dict):
        v = v.get("amount")
    try:
        return float(v or 0)
    except (ValueError, TypeError):
        return 0.0


async def _fbo_postings_v3(since: str, to: str, limit: int = 100) -> list[dict]:
    # max limit у v3 — 100 (у v2 был 1000): value must be inside range (0, 100]
    postings: list[dict] = []
    cursor = ""
    while True:
        data = await _post("/v3/posting/fbo/list", {
            "cursor": cursor,
            "filter": {"since": since, "to": to},
            "limit": limit,
            "sort_dir": "ASC",
            "with": {"analytics_data": False, "financial_data": False, "legal_info": False},
        })
        batch = data.get("postings") or (data.get("result") or {}).get("postings") or []
        postings.extend(batch)
        cursor = data.get("cursor") or ""
        if not data.get("has_next") or not cursor or not batch:
            break
    return postings


async def _fbo_postings_v2(since: str, to: str) -> list[dict]:
    """Старый метод — работает до 01.08.2026, держим как фолбэк."""
    postings: list[dict] = []
    offset = 0
    while True:
        data = await _post("/v2/posting/fbo/list", {
            "dir": "ASC",
            "filter": {"since": since, "to": to, "status": ""},
            "limit": 1000,
            "offset": offset,
        })
        result = data.get("result") or []
        if not result:
            break
        postings.extend(result)
        offset += len(result)
        if len(result) < 1000:
            break
    return postings


async def _fbo_postings(since: str, to: str) -> list[dict]:
    """Все FBO-отправления за период: v3 (курсорная пагинация, limit ≤ 100),
    при ошибке — фолбэк на v2 (жив до 01.08.2026)."""
    try:
        return await _fbo_postings_v3(since, to)
    except Exception as e:
        _log.error("OZON v3/posting/fbo/list failed: %s — fallback v2", e)
    return await _fbo_postings_v2(since, to)


def _posting_rows(postings: list[dict], scheme: str = "FBO") -> list[dict]:
    rows: list[dict] = []
    for posting in postings:
        # FBO: created_at; FBS (v4): in_process_at — момент заказа
        order_date = (posting.get("created_at") or posting.get("in_process_at") or "")[:10]
        # в v3 нет delivered_at; fact_delivery_date есть в живых ответах
        delivered_date = ((posting.get("fact_delivery_date") or posting.get("delivered_at")
                           or posting.get("delivering_date") or "")[:10]
                          or order_date)
        status = posting.get("status", "")
        for prod in posting.get("products") or []:
            oid = prod.get("offer_id", "")
            qty = prod.get("quantity") or 0
            price = _price_amount(prod.get("price"))
            if oid and qty:
                rows.append({
                    "date": order_date,
                    "delivered_date": delivered_date,
                    "offer_id": oid, "qty": qty,
                    "revenue": price * qty, "status": status, "scheme": scheme,
                })
    return rows


async def get_sales_detail(date_from: str, date_to: str) -> list[dict]:
    """Return [{date, offer_id, qty, revenue, status}] for given range — no cache."""
    if not OZON_CLIENT_ID or not OZON_API_KEY:
        return []
    since = f"{date_from}T00:00:00.000Z"
    to    = f"{date_to}T23:59:59.000Z"
    rows: list[dict] = []
    try:
        rows = _posting_rows(await _fbo_postings(since, to), "FBO")
        # заказы со склада продавца (FBS/rFBS) — раньше в «Заказы» не попадали
        try:
            rows += _posting_rows(await fbs_postings_v4(since, to), "FBS")
        except Exception as e:
            _log.warning("OZON FBS postings %s–%s: %s", date_from, date_to, e)
    except Exception as e:
        _log.warning("OZON get_sales_detail error: %s", e)
    _log.info("OZON sales_detail: %d rows for %s–%s", len(rows), date_from, date_to)
    try:
        import sales_history
        sales_history.persist_detail_bg(rows, "Ozon")
    except Exception as e:
        _log.warning("sales_history persist (Ozon) failed: %s", e)
    return rows


async def get_accrual_types() -> list[dict]:
    """POST /v1/finance/accrual/types — справочник типов начислений."""
    if not OZON_CLIENT_ID or not OZON_API_KEY:
        return []
    data = await _post("/v1/finance/accrual/types", {})
    return data.get("accrual_types") or data.get("result") or []


async def get_accruals_day(date: str) -> list[dict]:
    """POST /v1/finance/accrual/by-day — начисления за день (пагинация last_id).

    Это источник кабинетной «Детализации начислений»: продажи, вознаграждение
    Ozon, доставка, FBO, продвижение, компенсации — построчно с типами.
    """
    if not OZON_CLIENT_ID or not OZON_API_KEY:
        return []
    out: list[dict] = []
    last_id = ""
    while True:
        data = await _post("/v1/finance/accrual/by-day", {"date": date, "last_id": last_id})
        batch = data.get("accruals") or data.get("result") or []
        out.extend(batch)
        new_last = data.get("last_id") or ""
        if not batch or not new_last or new_last == last_id:
            break
        last_id = new_last
    return out


async def get_realization_report(year: int, month: int) -> dict:
    """POST /v2/finance/realization — отчёт о реализации за месяц.

    Возвращает result: {header, rows[]} — продажи/возвраты по SKU с комиссиями.
    Отчёт за месяц доступен ~с 5-го числа следующего месяца.
    """
    if not OZON_CLIENT_ID or not OZON_API_KEY:
        return {}
    data = await _post("/v2/finance/realization", {"year": year, "month": month})
    return data.get("result") or {}


async def get_cash_flow(date_from: str, date_to: str) -> list[dict]:
    """POST /v1/finance/cash-flow-statement/list — движение ДС по полупериодам.

    cash_flows[]: orders_amount, returns_amount, commission_amount,
    item_delivery_and_return_amount (логистика), services_amount (услуги).
    """
    if not OZON_CLIENT_ID or not OZON_API_KEY:
        return []
    flows: list[dict] = []
    page = 1
    while True:
        data = await _post("/v1/finance/cash-flow-statement/list", {
            "date": {"from": f"{date_from}T00:00:00.000Z", "to": f"{date_to}T23:59:59.000Z"},
            "with_details": False,
            "page": page,
            "page_size": 10,
        })
        result = data.get("result") or {}
        batch = result.get("cash_flows") or []
        flows.extend(batch)
        if page >= int(data.get("page_count") or 1) or not batch:
            break
        page += 1
    return flows


async def get_sales_28d() -> dict[str, float]:
    """Return {offer_id: avg_daily_qty} — cached 1 hour."""
    global _sales_cache, _sales_ts
    if not OZON_CLIENT_ID or not OZON_API_KEY:
        return {}
    if time.monotonic() - _sales_ts < _CACHE_TTL and _sales_cache:
        _log.info("OZON sales: cache hit (%d articles)", len(_sales_cache))
        return dict(_sales_cache)
    async with _lock:
        if time.monotonic() - _sales_ts < _CACHE_TTL and _sales_cache:
            return dict(_sales_cache)
        try:
            dt_to   = datetime.utcnow()
            dt_from = dt_to - timedelta(days=28)
            since = dt_from.strftime("%Y-%m-%dT00:00:00.000Z")
            to    = dt_to.strftime("%Y-%m-%dT23:59:59.000Z")

            totals: dict[str, int] = {}
            for posting in await _fbo_postings(since, to):
                for prod in posting.get("products") or []:
                    oid = prod.get("offer_id", "")
                    qty = prod.get("quantity") or 0
                    if oid:
                        totals[oid] = totals.get(oid, 0) + qty

            _sales_cache = {k: round(v / 28, 2) for k, v in totals.items()}
            _sales_ts = time.monotonic()
            _log.info("OZON sales 28d: %d articles (cached)", len(_sales_cache))
            return dict(_sales_cache)
        except Exception as e:
            _log.warning("OZON get_sales_28d error: %s — returning stale cache (%d)", e, len(_sales_cache))
            return dict(_sales_cache)


# ══ Сертификаты и документы товаров ══════════════════════════════════════════

async def get_certificates(page_size: int = 200) -> list[dict]:
    """POST /v1/product/certificate/list — загруженные сертификаты продавца.

    Поля ответа у Ozon менялись — отдаём записи как есть (парсит вызывающий)."""
    if not OZON_CLIENT_ID or not OZON_API_KEY:
        return []
    out: list[dict] = []
    page = 1
    while True:
        try:
            data = await _post("/v1/product/certificate/list",
                               {"page": page, "page_size": page_size})
        except Exception as e:
            _log.warning("OZON certificate/list: %s", e)
            break
        res = data.get("result") or {}
        certs = res.get("certificates") or res.get("items") or []
        out.extend(certs)
        if len(certs) < page_size:
            break
        page += 1
    return out


async def get_certificate_products(cert_number: str, page_size: int = 200) -> list[dict]:
    """POST /v1/product/certificate/products/list — товары, привязанные к сертификату."""
    out: list[dict] = []
    page = 1
    while True:
        try:
            data = await _post("/v1/product/certificate/products/list",
                               {"certificate_number": cert_number,
                                "page": page, "page_size": page_size})
        except Exception as e:
            _log.warning("OZON certificate/products %s: %s", cert_number, e)
            break
        res = data.get("result") or {}
        items = res.get("items") or []
        out.extend(items)
        if len(items) < page_size:
            break
        page += 1
    return out


async def get_analytics_data(date_from: str, date_to: str,
                             metrics: list[str], limit: int = 500) -> list[dict]:
    """POST /v1/analytics/data — аналитика по SKU (часть метрик — Premium).

    Возвращает [{sku, name, metrics: {метрика: значение}}]."""
    if not OZON_CLIENT_ID or not OZON_API_KEY:
        return []
    out: list[dict] = []
    offset = 0
    while True:
        data = await _post("/v1/analytics/data", {
            "date_from": date_from, "date_to": date_to,
            "dimension": ["sku"], "metrics": metrics,
            "limit": limit, "offset": offset,
        })
        rows = (data.get("result") or {}).get("data") or []
        for r in rows:
            dim = (r.get("dimensions") or [{}])[0]
            vals = r.get("metrics") or []
            out.append({"sku": dim.get("id"), "name": dim.get("name") or "",
                        "metrics": dict(zip(metrics, vals))})
        if len(rows) < limit:
            break
        offset += limit
        await asyncio.sleep(1)
    return out


# ── Поисковые запросы (Seller API, полные данные — Premium/Premium Plus) ──────
def _ts(d: str, end: bool = False) -> str:
    """Ozon ждёт google.protobuf.Timestamp: «2026-07-06» → «2026-07-06T00:00:00Z»."""
    if "T" in d:
        return d
    return f"{d}T23:59:59Z" if end else f"{d}T00:00:00Z"
async def get_product_queries(date_from: str, date_to: str) -> list[dict]:
    """POST /v1/analytics/product-queries — сводка по СВОИМ товарам:
    сколько уникальных пользователей искали, GMV из поиска, конверсия.

    Данные считаются с лагом ~3 дня; глубже месяца — только по неделям."""
    if not OZON_CLIENT_ID or not OZON_API_KEY:
        return []
    skus = [str(p.get("sku")) for p in await _get_all_skus() if p.get("sku")]
    if not skus:
        return []
    out: list[dict] = []
    page = 0
    while True:
        data = await _post("/v1/analytics/product-queries", {
            "date_from": _ts(date_from), "date_to": _ts(date_to, end=True),
            "skus": skus[:1000], "page": page, "page_size": 100,
        })
        items = data.get("items") or (data.get("result") or {}).get("items") or []
        out.extend(items)
        page += 1
        pages = int(data.get("page_count") or 0)
        if not items or page >= max(pages, 1):
            break
        await asyncio.sleep(1)
    return out


async def get_query_details(date_from: str, date_to: str,
                            skus: list | None = None) -> list[dict]:
    """POST /v1/analytics/product-queries/details — ТЕКСТЫ запросов по своим
    товарам с частотой/кликами. Источник «радара трендов»."""
    if not OZON_CLIENT_ID or not OZON_API_KEY:
        return []
    body: dict = {"date_from": _ts(date_from), "date_to": _ts(date_to, end=True),
                  "page": 0, "page_size": 100, "limit_by_sku": 15}
    if skus is None:
        skus = [str(p.get("sku")) for p in await _get_all_skus() if p.get("sku")]
    if skus:
        body["skus"] = [str(s) for s in skus][:1000]
    out: list[dict] = []
    while True:
        data = await _post("/v1/analytics/product-queries/details", body)
        items = (data.get("queries") or data.get("items")
                 or (data.get("result") or {}).get("items") or [])
        out.extend(items)
        body["page"] += 1
        pages = int(data.get("page_count") or 0)
        if not items or body["page"] >= max(pages, 1):
            break
        await asyncio.sleep(1)
    return out


def _site_price(idx) -> int | None:
    """Цена для покупателя на Ozon. В v5 /product/info/prices её нет, но есть
    индексы цен: индекс = наша цена на сайте / минимальная цена сравнения,
    значит цена на сайте = индекс × минимальная цена (сверено с кабинетом:
    ST-12 0,98 × 459 = 450 ≈ 451 ₽ «Цена на сайте»)."""
    for k in ("self_marketplaces_index_data", "external_index_data", "ozon_index_data", "competitor_index_data"):
        d = (idx or {}).get(k) or {}
        try:
            v, m = float(d.get("price_index_value") or 0), float(d.get("min_price") or 0)
        except (TypeError, ValueError):
            continue
        if v > 0 and m > 0:
            return round(v * m)
    return None


async def get_prices() -> dict[str, dict]:
    """Текущие цены Ozon: {offer_id: {price, old_price, marketing_price}}.
    marketing_price — цена с учётом акций (ближе всего к «цене для покупателя»)."""
    if not OZON_CLIENT_ID or not OZON_API_KEY:
        return {}
    out: dict[str, dict] = {}
    cursor = ""
    for _ in range(10):
        body = {"filter": {"visibility": "ALL"}, "limit": 1000}
        if cursor:
            body["cursor"] = cursor
        try:
            data = await _post("/v5/product/info/prices", body)
        except Exception:
            data = await _post("/v4/product/info/prices",
                               {"filter": {"visibility": "ALL"}, "limit": 1000,
                                "cursor": cursor} if cursor else
                               {"filter": {"visibility": "ALL"}, "limit": 1000})
        items = data.get("items") or (data.get("result") or {}).get("items") or []
        for it in items:
            p = it.get("price") or {}
            def _n(v):
                try:
                    return round(float(str(v).replace(",", ".")))
                except (TypeError, ValueError):
                    return None
            ma = it.get("marketing_actions") or {}
            out[str(it.get("offer_id") or "").strip()] = {
                "price": _n(p.get("price")),
                "old_price": _n(p.get("old_price")),
                "marketing_price": _n(p.get("marketing_price")) or _site_price(it.get("price_indexes")),
                "marketing_seller_price": _n(p.get("marketing_seller_price")),
                "min_price": _n(p.get("min_price")),
                "auto_action": bool(p.get("auto_action_enabled")),
                # тариф комиссии Ozon (% от цены продавца) — для репрайсера:
                # с конца ноября 2026 начисления показывают удержание как
                # урезанную «продажу» + «баллы», и % из юнитки занижен
                "comm_fbo": (it.get("commissions") or {}).get("sales_percent_fbo"),
                "comm_fbs": (it.get("commissions") or {}).get("sales_percent_fbs"),
                "actions": [{"title": a.get("title"),
                             "to": (a.get("date_to") or "")[:10]}
                            for a in (ma.get("actions") or [])[:6]],
            }
        cursor = data.get("cursor") or ""
        if not cursor or not items:
            break
    _log.info("Ozon prices: %d товаров", len(out))
    return out


async def get_product_volumes() -> dict[str, dict]:
    """Габариты карточек → литраж штуки. По спеке docs/ozon_api/seller.json
    габариты отдаёт /v4/product/info/attributes (height/depth/width в мм,
    weight в г); v3/product/info/list их НЕ содержит."""
    if not OZON_CLIENT_ID or not OZON_API_KEY:
        return {}
    out: dict[str, dict] = {}
    last_id = ""
    while True:
        data = await _post("/v4/product/info/attributes", {
            "filter": {"visibility": "ALL"}, "last_id": last_id, "limit": 1000})
        result = data.get("result") or []
        if not result:
            break
        for r in result:
            def _n(v):
                try:
                    return float(v or 0)
                except (TypeError, ValueError):
                    return 0.0
            h, w, dep = _n(r.get("height")), _n(r.get("width")), _n(r.get("depth"))
            unit = (r.get("dimension_unit") or "mm").lower()
            k = {"mm": 1e-6, "cm": 1e-3, "in": 0.0163871}.get(unit, 1e-6)
            out[str(r.get("offer_id") or "").strip()] = {
                "height": h, "width": w, "depth": dep, "unit": unit,
                "litres": round(h * w * dep * k, 2),
                "weight_g": _n(r.get("weight")),
            }
        last_id = data.get("last_id", "")
        if not last_id or len(result) < 1000:
            break
    _log.info("Ozon volumes: %d товаров", len(out))
    return out


async def get_draft_timeslots(draft_id: int, cluster_ids: list[int],
                              days: int = 27) -> dict:
    """Доступные таймслоты черновика поставки (v2/draft/timeslot/info).
    supply_type=MULTI_CLUSTER, кластеры — macrolocal_cluster_id."""
    from datetime import date as _d, timedelta as _td
    body = {
        "draft_id": int(draft_id),
        "date_from": _d.today().isoformat(),
        "date_to": (_d.today() + _td(days=min(days, 27))).isoformat(),
        "supply_type": "MULTI_CLUSTER",
        "selected_cluster_warehouses": [
            {"macrolocal_cluster_id": int(c)} for c in cluster_ids[:20]],
    }
    return await _post("/v2/draft/timeslot/info", body)


def extract_timeslots(resp: dict) -> list[dict]:
    """Достаём все интервалы из ответа timeslot/info (структура вложенная,
    парсим устойчиво: ищем объекты с from/to)."""
    out = []

    def walk(o, ctx=""):
        if isinstance(o, dict):
            if "from" in o and "to" in o and isinstance(o.get("from"), str):
                out.append({"from": o["from"], "to": o["to"], "ctx": ctx})
                return
            for k, v in o.items():
                walk(v, f"{ctx}.{k}" if ctx else k)
        elif isinstance(o, list):
            for v in o:
                walk(v, ctx)
    walk(resp)
    return out


async def get_supply_orders() -> list[dict]:
    """Заявки на поставку (вкл. черновики DATA_FILLING): list → get."""
    if not OZON_CLIENT_ID or not OZON_API_KEY:
        return []
    states = ["DATA_FILLING", "READY_TO_SUPPLY", "ACCEPTED_AT_SUPPLY_WAREHOUSE",
              "IN_TRANSIT", "ACCEPTANCE_AT_STORAGE_WAREHOUSE"]
    ids: list = []
    last = ""
    for _page in range(10):              # до 1000 заявок; обычно одна страница
        data = await _post("/v3/supply-order/list",
                           {"filter": {"states": states}, "limit": 100,
                            "sort_by": "ORDER_CREATION", "sort_dir": "DESC",
                            "last_id": last})
        chunk = data.get("order_ids") or []
        ids.extend(chunk)
        last = data.get("last_id") or ""
        if len(chunk) < 100 or not last:
            break
    orders: list[dict] = []
    for i in range(0, len(ids), 50):      # get принимает до 50 id
        det = await _post("/v3/supply-order/get",
                          {"order_ids": [str(x) for x in ids[i:i + 50]]})
        orders.extend(det.get("orders") or [])
    return orders


async def get_order_timeslots(order_id: int) -> dict:
    """Доступные интервалы для существующей заявки."""
    return await _post("/v1/supply-order/timeslot/get",
                       {"supply_order_id": int(order_id)})


# ══ Грузоместа (короба) и этикетки заявок FBO ════════════════════════════════
# кластеры, которые Ozon убрал из справочника, но в старых заявках они остались
# (4040 «Уфа» заменён на 4087 «Уфа и Оренбург»)
_RETIRED_CLUSTERS = {4040: "Уфа"}


async def get_cluster_names() -> dict[int, str]:
    """macrolocal_cluster_id → название («Ярославль», «Санкт-Петербург и СЗО»)."""
    data = await _post("/v2/cluster/list", {})
    out: dict[int, str] = dict(_RETIRED_CLUSTERS)
    for r in data.get("result") or []:
        cid = r.get("macrolocal_cluster_id")
        name = ((r.get("data") or {}).get("macrolocal_cluster") or {}).get("name")
        if cid and name:
            out[int(cid)] = name
    return out


async def get_bundle_items(bundle_ids: list[str]) -> list[dict]:
    """Состав поставки/заявки по bundle_id (v1/supply-order/bundle, пагинация)."""
    items, last_id = [], ""
    while True:
        data = await _post("/v1/supply-order/bundle",
                           {"bundle_ids": bundle_ids, "limit": 100,
                            "last_id": last_id})
        chunk = data.get("items") or []
        items.extend(chunk)
        if not data.get("has_next") or not chunk:
            return items
        last_id = data.get("last_id") or ""


async def cargoes_create(supply_id: int, cargoes: list[dict],
                         delete_current: bool = True) -> dict:
    """Установка грузомест поставки (≤30 коробок за вызов) → operation_id."""
    return await _post("/v1/cargoes/create",
                       {"supply_id": int(supply_id),
                        "delete_current_version": bool(delete_current),
                        "cargoes": cargoes})


async def cargoes_create_info(operation_id: str) -> dict:
    """Статус установки грузомест: SUCCESS / IN_PROGRESS / FAILED + ошибки."""
    return await _post("/v2/cargoes/create/info", {"operation_id": operation_id})


async def cargoes_list(supply_ids: list[int]) -> dict:
    """Грузоместа по поставкам (v1/cargoes/get)."""
    return await _post("/v1/cargoes/get",
                       {"supply_ids": [str(s) for s in supply_ids]})


async def cargoes_label_create(supply_id: int,
                               cargo_ids: list[int] | None = None) -> dict:
    """Задание на генерацию этикеток грузомест поставки → operation_id."""
    body: dict = {"supply_id": int(supply_id)}
    if cargo_ids:
        body["cargoes"] = [{"cargo_id": int(c)} for c in cargo_ids]
    return await _post("/v1/cargoes-label/create", body)


async def cargoes_label_get(operation_id: str) -> dict:
    """Статус этикеток: SUCCESS → result.file_url (PDF)."""
    return await _post("/v1/cargoes-label/get", {"operation_id": operation_id})


async def download_label_file(url_or_guid: str) -> bytes:
    """Скачать PDF этикеток: по полному file_url либо по file_guid."""
    url = url_or_guid if url_or_guid.startswith("http") \
        else f"{_BASE}/v1/cargoes-label/file/{url_or_guid}"
    r = await _http().get(url, headers=_headers())
    r.raise_for_status()
    return r.content


async def get_actions() -> list[dict]:
    """Акции Ozon: список с датами, автодобавлением и числом наших товаров."""
    if not OZON_CLIENT_ID or not OZON_API_KEY:
        return []
    r = await _http().get(f"{_BASE}/v1/actions", headers=_headers())
    if not r.is_success:
        _log.warning("ozon actions %s: %s", r.status_code, r.text[:200])
        return []
    return (r.json() or {}).get("result") or []


# ── Отчёт по продажам маркированных товаров (КИЗы «Честный ЗНАК») ────────────

async def marked_sales_report(date_from: str, date_to: str,
                              wait_s: int = 240) -> bytes:
    """Создаёт отчёт /v1/report/marked-products-sales/create за период
    (YYYY-MM-DD), ждёт готовности через /v1/report/info и скачивает XLSX.
    В одном отчёте до 50 000 кодов — при превышении Ozon вернёт ошибку,
    тогда период надо сузить."""
    res = await _post("/v1/report/marked-products-sales/create",
                      {"date": {"from": date_from, "to": date_to}})
    code = (res.get("result") or {}).get("code")
    if not code:
        raise RuntimeError(f"Ozon не вернул код отчёта: {res}")
    deadline = asyncio.get_event_loop().time() + wait_s
    while True:
        info = (await _post("/v1/report/info", {"code": code})).get("result") or {}
        st = info.get("status")
        if st == "success" and info.get("file"):
            r = await _http().get(info["file"])
            r.raise_for_status()
            return r.content
        if st == "failed":
            raise RuntimeError(f"Ozon: ошибка отчёта {info.get('error') or ''}".strip())
        if asyncio.get_event_loop().time() > deadline:
            raise RuntimeError("Ozon: отчёт ещё формируется, повторите через минуту")
        await asyncio.sleep(5)


# ── Отправления FBS (v4) и коды маркировки по отправлениям ──────────────────

async def fbs_postings_v4(since: str, to: str, limit: int = 100) -> list[dict]:
    """Все FBS-отправления за период (ISO-даты), курсорная пагинация."""
    postings: list[dict] = []
    cursor = ""
    while True:
        data = await _post("/v4/posting/fbs/list", {
            "cursor": cursor, "limit": limit, "sort_dir": "asc",
            "filter": {"since": since, "to": to},
            "with": {"analytics_data": False, "barcodes": False,
                     "financial_data": False, "legal_info": False, "translit": False},
        })
        batch = data.get("postings") or (data.get("result") or {}).get("postings") or []
        postings.extend(batch)
        cursor = data.get("cursor") or (data.get("result") or {}).get("cursor") or ""
        has_next = data.get("has_next") if "has_next" in data else (data.get("result") or {}).get("has_next")
        if not has_next or not cursor or not batch:
            break
    return postings


async def posting_marks(posting_numbers: list[str], chunk: int = 50) -> dict:
    """/v1/posting/marks: коды «Честный ЗНАК» по отправлениям.
    Возвращает {issued: [...], non_issued: [...], invalid: [...]}."""
    out = {"issued": [], "non_issued": [], "invalid": []}
    for i in range(0, len(posting_numbers), chunk):
        part = posting_numbers[i:i + chunk]
        data = await _post("/v1/posting/marks", {"posting_numbers": part})
        res = data.get("result") or data
        out["issued"].extend(res.get("issued_exemplars") or [])
        out["non_issued"].extend(res.get("non_issued_exemplars") or [])
        out["invalid"].extend(res.get("invalid_postings") or [])
        await asyncio.sleep(0.2)
    return out


async def fbs_exemplars(posting_number: str) -> dict:
    """/v6/fbs/posting/product/exemplar/create-or-get: экземпляры и их
    коды маркировки по FBS-отправлению (то, что склад передал при сборке)."""
    data = await _post("/v6/fbs/posting/product/exemplar/create-or-get",
                       {"posting_number": posting_number})
    return data.get("result") or data


# ── Демо-кабинет (DEMO_CABINET=1): Ozon на выдуманных данных ─────────────────
try:
    from config import DEMO_CABINET as _DEMO
except Exception:
    _DEMO = False
if _DEMO:
    import random as _rnd

    def _demo_rows(date_from: str, date_to: str) -> list[dict]:
        import mock_data as md
        d = datetime.strptime(date_from, "%Y-%m-%d")
        end = datetime.strptime(date_to, "%Y-%m-%d")
        rows = []
        while d <= end:
            r = _rnd.Random(d.toordinal())
            for i, (nm, name, brand, cat) in enumerate(md.PRODUCTS):
                lam = max(0.2, 9 * (0.87 ** i))
                qty = max(0, int(r.gauss(lam * (1.2 if d.weekday() >= 5 else 1), lam * 0.4)))
                if qty:
                    ds = d.strftime("%Y-%m-%d")
                    price = round(md.PRICES[nm] * 0.95)
                    st = "cancelled" if r.random() < 0.06 else "delivered"
                    rows.append({"date": ds, "delivered_date": ds, "offer_id": f"{md.ART}{nm}",
                                 "qty": qty, "revenue": price * qty, "status": st})
            d += timedelta(days=1)
        return rows

    async def get_sales_detail(date_from: str, date_to: str) -> list[dict]:   # noqa: F811
        return _demo_rows(date_from, date_to)

    async def get_stocks() -> dict[str, int]:                                 # noqa: F811
        import mock_data as md
        r = _rnd.Random(99)
        return {f"{md.ART}{nm}": r.choice([0, r.randint(5, 60), r.randint(40, 300)]) for nm, *_ in md.PRODUCTS}

    async def get_sales_28d() -> dict[str, float]:                            # noqa: F811
        to = datetime.utcnow().date()
        rows = _demo_rows(str(to - timedelta(days=28)), str(to - timedelta(days=1)))
        out: dict[str, float] = {}
        for x in rows:
            out[x["offer_id"]] = out.get(x["offer_id"], 0) + x["qty"] / 28
        return {k: round(v, 2) for k, v in out.items()}
