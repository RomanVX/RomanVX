"""Клиент Ozon Performance API (реклама) — отдельный сервис со своей
OAuth-авторизацией (client_id/client_secret → Bearer token).

ENV: OZON_PERF_CLIENT_ID, OZON_PERF_CLIENT_SECRET.
Хост: https://api-performance.ozon.ru
"""
import logging
import os
import time

import httpx

_log = logging.getLogger(__name__)
BASE = "https://api-performance.ozon.ru"

CLIENT_ID = os.getenv("OZON_PERF_CLIENT_ID", "").strip()
CLIENT_SECRET = os.getenv("OZON_PERF_CLIENT_SECRET", "").strip()
if os.getenv("DEMO_CABINET", "").strip().lower() in ("1", "true", "yes", "on"):
    CLIENT_ID = CLIENT_SECRET = ""     # демо-кабинет: настоящих запросов нет

_token: str = ""
_token_exp: float = 0.0


def configured() -> bool:
    return bool(CLIENT_ID and CLIENT_SECRET)


async def _get_token() -> str:
    """Bearer-токен Performance API (кэш до истечения)."""
    global _token, _token_exp
    if _token and time.monotonic() < _token_exp - 60:
        return _token
    async with httpx.AsyncClient(timeout=30) as c:
        r = await c.post(f"{BASE}/api/client/token", json={
            "client_id": CLIENT_ID,
            "client_secret": CLIENT_SECRET,
            "grant_type": "client_credentials",
        })
        r.raise_for_status()
        data = r.json()
    _token = data.get("access_token") or ""
    _token_exp = time.monotonic() + int(data.get("expires_in") or 1800)
    _log.info("Ozon Performance: токен получен (живёт %ss)", data.get("expires_in"))
    return _token


async def _headers() -> dict:
    return {"Authorization": f"Bearer {await _get_token()}",
            "Content-Type": "application/json"}


async def api_get(path: str, params: dict | None = None) -> tuple[int, object]:
    """GET к Performance API. Возвращает (status, json|text)."""
    async with httpx.AsyncClient(timeout=60) as c:
        r = await c.get(f"{BASE}{path}", headers=await _headers(), params=params or {})
        try:
            return r.status_code, r.json()
        except Exception:
            return r.status_code, r.text[:2000]


async def api_post(path: str, body: dict) -> tuple[int, object]:
    """POST к Performance API. Возвращает (status, json|text)."""
    async with httpx.AsyncClient(timeout=60) as c:
        r = await c.post(f"{BASE}{path}", headers=await _headers(), json=body)
        try:
            return r.status_code, r.json()
        except Exception:
            return r.status_code, r.text[:2000]


async def get_campaigns() -> list[dict]:
    """Список рекламных кампаний."""
    st, data = await api_get("/api/client/campaign")
    if st != 200 or not isinstance(data, dict):
        _log.warning("Ozon Perf campaigns: HTTP %s %s", st, str(data)[:200])
        return []
    return data.get("list") or data.get("campaigns") or []


def _num(v) -> float:
    """'1 197,85' / '63' → float (Ozon отдаёт числа строками с запятой)."""
    if v is None:
        return 0.0
    s = str(v).replace("\xa0", "").replace(" ", "").replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return 0.0


async def get_phrases(campaign_ids: list[str], date_from: str, date_to: str) -> list[dict]:
    async with _lock():
        return await _get_phrases(campaign_ids, date_from, date_to)


async def _get_phrases(campaign_ids: list[str], date_from: str, date_to: str) -> list[dict]:
    """Отчёт по поисковым фразам (async): заказать → дождаться → скачать ZIP
    из CSV по каждой кампании → распарсить. Только SKU/search-promo кампании.

    Возвращает [{campaign_id, phrase, views, clicks, spent, orders, orders_money}]."""
    import asyncio
    import io
    import zipfile
    import csv as _csv

    st, data = await _generate("/api/client/statistics/phrases", {
        "campaigns": [str(c) for c in campaign_ids],
        "dateFrom": date_from, "dateTo": date_to})
    if st != 200 or not isinstance(data, dict) or not data.get("UUID"):
        _log.warning("Ozon phrases request: HTTP %s %s", st, str(data)[:200])
        return []
    uuid = data["UUID"]

    # ждём готовности отчёта
    for _ in range(40):
        await asyncio.sleep(3)
        s2, meta = await api_get(f"/api/client/statistics/{uuid}")
        state = meta.get("state") if isinstance(meta, dict) else None
        if state == "OK":
            break
        if state == "ERROR":
            _log.warning("Ozon phrases report ERROR: %s", str(meta)[:200])
            return []

    # скачиваем архив
    async with httpx.AsyncClient(timeout=120) as c:
        r = await c.get(f"{BASE}/api/client/statistics/report",
                        headers=await _headers(), params={"UUID": uuid})
    if r.status_code != 200 or not r.content:
        _log.warning("Ozon phrases report download: HTTP %s", r.status_code)
        return []

    out = []
    try:
        zf = zipfile.ZipFile(io.BytesIO(r.content))
    except zipfile.BadZipFile:
        _log.warning("Ozon phrases: не ZIP (%s)", r.content[:80])
        return []
    # CSV Ozon: 1-я строка — заголовок кампании; 2-я — колонки
    # «SKU; Название товара; Поисковый запрос; Показы; Клики; CTR (%)»
    for name in zf.namelist():
        cid = name.split("_")[0]
        raw = zf.read(name).decode("utf-8-sig", errors="replace")
        reader = _csv.reader(io.StringIO(raw), delimiter=";")
        header = None
        for row in reader:
            if not row or len(row) < 4:
                continue
            low = [c.strip().lower() for c in row]
            if header is None:
                if any("поисков" in c or "запрос" in c for c in low):
                    header = low
                continue
            rec = dict(zip(header, row))
            def g(*keys):
                for k in keys:
                    for h, v in rec.items():
                        if k in h:
                            return v
                return ""
            phrase = g("поисков", "запрос")
            if not phrase or phrase.lower().startswith("итого"):
                continue
            out.append({
                "campaign_id": cid,
                "sku": g("sku", "артикул"),
                "product": g("название"),
                "phrase": phrase,
                "views": int(_num(g("показ"))),
                "clicks": int(_num(g("клик"))),
                "ctr": _num(g("ctr")),
            })
    _log.info("Ozon phrases: %d фраз из %d файлов", len(out), len(zf.namelist()))
    return out


_DAILY_MAX_DAYS = 60   # Ozon: «max statistics period: 62 days» — режем с запасом


async def get_daily(date_from: str, date_to: str, *, strict: bool = False) -> list[dict]:
    """Ежедневная статистика по кампаниям: показы, клики, расход, заказы,
    выручка (включая «оплату за заказ»). Ozon отдаёт максимум 62 дня за запрос,
    поэтому длинный период запрашиваем кусками и склеиваем."""
    from datetime import date as _d, timedelta as _td
    d0, d1 = _d.fromisoformat(date_from[:10]), _d.fromisoformat(date_to[:10])
    out = []
    while d0 <= d1:
        e = min(d1, d0 + _td(days=_DAILY_MAX_DAYS - 1))
        st, data = await api_get("/api/client/statistics/daily/json",
                                 {"dateFrom": d0.isoformat(), "dateTo": e.isoformat()})
        if st != 200 or not isinstance(data, dict):
            _log.warning("Ozon Perf daily %s..%s: HTTP %s %s", d0, e, st, str(data)[:200])
            if strict:
                raise RuntimeError(f"Ozon Performance daily HTTP {st}")
            return []          # частичные данные хуже пустых: занизят расход
        for r in data.get("rows") or []:
            out.append({
                "id": str(r.get("id") or ""),
                "title": r.get("title") or "",
                "date": (r.get("date") or "")[:10],
                "views": int(_num(r.get("views"))),
                "clicks": int(_num(r.get("clicks"))),
                "spent": _num(r.get("moneySpent")),
                "orders": int(_num(r.get("orders"))),
                "orders_money": _num(r.get("ordersMoney")),
            })
        d0 = e + _td(days=1)
    return out


# ── Отчёты по товарам (для разбора рекламы по брендам/SKU) ──────────────────
# Проверено на живом API (11.2026):
#  • POST /api/client/statistics/json {campaigns ≤10, dateFrom, dateTo, groupBy}
#    → UUID; GET /api/client/statistics/{UUID} → state OK; GET
#    /api/client/statistics/report?UUID= → {campId: {title, report: {rows, totals}}}.
#    Строки: sku, title, price, views, clicks, ctr, toCart, avgBid, moneySpent,
#    orders, ordersMoney, models, modelsMoney, drr, general_drr, product_gmv.
#    Только кампании «за клики» (SKU); для SEARCH_PROMO — отказ.
#  • POST /api/client/statistic/orders/generate {from, to} → UUID → CSV
#    «Отчёт по заказам» (оплата за заказ): дата, SKU, Артикул, кол-во,
#    стоимость продажи, ставка, расход.

# Ozon держит максимум 1 активный отчёт на аккаунт («Превышен лимит активных
# запросов (максимум 1)», HTTP 429). Все отчёты идут через одну очередь, а на 429
# ждём и повторяем: параллельные экраны дашборда иначе выбивают друг друга.
_report_lock = None


def _lock():
    import asyncio
    global _report_lock
    if _report_lock is None:
        _report_lock = asyncio.Lock()
    return _report_lock


async def _generate(path: str, body: dict, tries: int = 8) -> tuple[int, object]:
    import asyncio
    st, data = 0, None
    for i in range(tries):
        st, data = await api_post(path, body)
        # 429 «активных запросов» — ждём очередь; «дневной лимит» — до завтра, не долбим
        if st != 429 or "дневн" in str(data):
            break
        await asyncio.sleep(15)
    return st, data


async def _wait_report(uuid: str, tries: int = 45) -> bool:
    import asyncio
    for _ in range(tries):
        await asyncio.sleep(4)
        st, meta = await api_get(f"/api/client/statistics/{uuid}")
        state = meta.get("state") if isinstance(meta, dict) else None
        if state == "OK":
            return True
        if state == "ERROR":
            _log.warning("Ozon Perf report %s ERROR: %s", uuid, str(meta)[:200])
            return False
    return False


async def sku_stats(campaign_ids: list[str], date_from: str, date_to: str) -> dict[str, list[dict]]:
    """Статистика по товарам внутри кампаний «за клики». {campaign_id: [rows]}."""
    out: dict[str, list[dict]] = {}
    ids = [str(c) for c in campaign_ids]
    for i in range(0, len(ids), 10):
        batch = ids[i:i + 10]
        async with _lock():
            st, data = await _generate("/api/client/statistics/json", {
                "campaigns": batch, "dateFrom": date_from, "dateTo": date_to, "groupBy": "NO_GROUP_BY"})
            uuid = data.get("UUID") if isinstance(data, dict) else None
            if st != 200 or not uuid:
                _log.warning("Ozon Perf sku stats: HTTP %s %s", st, str(data)[:200])
                continue
            if not await _wait_report(uuid):
                continue
            st, rep = await api_get("/api/client/statistics/report", {"UUID": uuid})
        if st != 200 or not isinstance(rep, dict):
            continue
        for cid, v in rep.items():
            rows = ((v or {}).get("report") or {}).get("rows") or []
            out[str(cid)] = [{
                "sku": str(r.get("sku") or ""), "title": r.get("title") or "",
                "price": _num(r.get("price")), "views": int(_num(r.get("views"))),
                "clicks": int(_num(r.get("clicks"))), "to_cart": int(_num(r.get("toCart"))),
                "avg_bid": _num(r.get("avgBid")), "spent": _num(r.get("moneySpent")),
                "orders": int(_num(r.get("orders"))), "orders_money": _num(r.get("ordersMoney")),
                "models": int(_num(r.get("models"))), "models_money": _num(r.get("modelsMoney")),
                "gmv": _num(r.get("product_gmv")),
            } for r in rows if r.get("sku")]
    return out


async def orders_report(date_from: str, date_to: str) -> list[dict]:
    """Заказы «оплата за заказ» (Продвижение в поиске) по товарам за период."""
    import csv as _csv
    import io
    async with _lock():
        st, data = await _generate("/api/client/statistic/orders/generate", {
            "from": f"{date_from}T00:00:00Z", "to": f"{date_to}T23:59:59Z"})
        uuid = data.get("UUID") if isinstance(data, dict) else None
        if st != 200 or not uuid or not await _wait_report(uuid):
            _log.warning("Ozon Perf orders report: HTTP %s %s", st, str(data)[:200])
            return []
        async with httpx.AsyncClient(timeout=120) as c:
            r = await c.get(f"{BASE}/api/client/statistics/report", headers=await _headers(),
                            params={"UUID": uuid})
    if r.status_code != 200:
        return []
    text = r.content.decode("utf-8-sig", errors="replace")
    out, header = [], None
    for row in _csv.reader(io.StringIO(text), delimiter=";"):
        low = [c.strip().lower() for c in row]
        if header is None:
            if "sku" in low and any("расход" in c for c in low):
                header = low
            continue
        if len(row) < len(header) or not row[0].strip() or row[0].lower().startswith("итог"):
            continue
        rec = dict(zip(header, row))
        def g(*keys):
            for k in keys:
                for h, v in rec.items():
                    if k in h:
                        return v
            return ""
        d = g("дата")
        sku = (g("sku продвигаемого") or g("sku")).strip()
        if not sku.isdigit():              # строка «Всего/Итого» и прочие служебные
            continue
        out.append({
            "date": "-".join(reversed(d.split("."))) if "." in d else d,
            "sku": g("sku продвигаемого") or g("sku"), "art": g("артикул"),
            "title": g("название"), "qty": int(_num(g("количество")) or 1),
            "revenue": _num(g("стоимость продажи")), "spent": _num(g("расход")),
        })
    return out
