"""TrueStats (app.truestats.ru) — готовая аналитика кабинета: P&L с себестоимостью
и налогом, выкуп, логистика, реклама, остатки, история с 2024 года.

Подключение: TRUESTATS_TOKEN (Настройки → API / Интеграции, «Только чтение») и
TRUESTATS_ACCOUNTS — id магазинов через запятую (у Краше 3946). Без них модуль
выключен и раздел в меню не показывается. Только чтение: методов записи не зовём.

API: https://api.truestats.ru, заголовок X-Api-Token, спецификация —
https://api.truestats.ru/api/public/doc. Лимит 60 запросов/мин и 10 000/сутки
на весь кабинет TrueStats, поэтому ответы кешируем на час (и в БД — для
холодного старта Render).

«Где теряем деньги» (losses): прибыль TrueStats раскладывается так (проверено
на данных Краше до копейки):
  продажи (по цене после СПП) − комиссия WB = к перечислению
  к перечислению − логистика − хранение − штрафы − реклама − себестоимость
  − налог − приёмка − прочие удержания = прибыль без опер. расходов
  (реклама — только деньгами: оплаченная бонусами WB в прибыль не входит)
  − операционные расходы = прибыль
Штуки «на единицу» считаем от totalSales (продажи минус возвраты) — так же
TrueStats считает среднюю логистику на штуку.
"""
import asyncio
import logging
import os
import time as _time
from datetime import datetime, timedelta, timezone

import httpx

_log = logging.getLogger("truestats")

BASE = "https://api.truestats.ru"
MSK = timezone(timedelta(hours=3))
_TTL = 3600
_cache: dict = {}
_locks: dict = {}


def _token() -> str:
    return (os.getenv("TRUESTATS_TOKEN") or "").strip()


def accounts() -> list[int]:
    raw = os.getenv("TRUESTATS_ACCOUNTS") or ""
    return [int(x) for x in raw.replace(" ", "").split(",") if x.isdigit()]


def enabled() -> bool:
    return bool(_token() and accounts())


async def _post(path: str, body: dict, timeout: float = 90) -> dict:
    async with httpx.AsyncClient(timeout=timeout) as c:
        for attempt in range(3):
            r = await c.post(BASE + path, json=body,
                             headers={"X-Api-Token": _token(), "Accept": "application/json"})
            if r.status_code == 429 and attempt < 2:
                await asyncio.sleep(min(int(r.headers.get("Retry-After") or 5), 30))
                continue
            if r.status_code in (401, 403):
                raise RuntimeError("TrueStats: токен не подходит или нет доступа к разделу (код %d)" % r.status_code)
            r.raise_for_status()
            return r.json()
    raise RuntimeError("TrueStats: превышен лимит запросов, попробуйте через минуту")


# ── «Где теряем деньги» ──────────────────────────────────────────────────────

# статьи расходов в порядке «водопада»: ключ TrueStats → подпись
COSTS = [
    ("commission", "Комиссия WB"),
    ("logistics", "Логистика"),
    ("costOfSales", "Себестоимость"),
    ("advertisingExpense", "Реклама (деньгами)"),
    ("tax", "Налог"),
    ("storage", "Хранение"),
    ("otherDeduction", "Прочие удержания WB"),
    ("expense", "Операционные расходы"),
    ("fines", "Штрафы"),
    ("acceptanceSum", "Приёмка"),
]

_NUM_KEYS = ["sales", "toTransfer", "realisation", "profit", "ordersCount", "salesCount",
             "returnsCount", "totalSales", "refunds", "stockBalance", "capitalizationByCost",
             "averageRedemption", "averagePriceAfterSPP", "averagePriceBeforeSPP",
             "averageLogisticsCost", "averageProfitPerPiece", "marginality", "roi", "drrSum",
             "logisticsShare", "cost", "orders", "advertisingExpenseBonus", "advertisingExpenseSum"] + [k for k, _ in COSTS]


def _num(v) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def _row(src: dict) -> dict:
    r = {k: round(_num(src.get(k)), 2) for k in _NUM_KEYS}
    sales = r["sales"]
    # комиссия = продажи − к перечислению (так сходится прибыль TrueStats)
    r["commission"] = round(sales - r["toTransfer"], 2)
    units = r["totalSales"]
    r["per_unit"] = {k: round(r[k] / units, 1) for k, _ in COSTS} if units > 0 else {}
    r["per_unit"]["price"] = round(sales / units, 1) if units > 0 else 0
    r["per_unit"]["profit"] = round(r["profit"] / units, 1) if units > 0 else 0
    # доля статей в продажах (после СПП), %
    r["share"] = {k: round(r[k] / sales * 100, 1) for k, _ in COSTS} if sales > 0 else {}
    return r


def _flags(r: dict, brand: dict) -> list[dict]:
    """Почему артикул теряет деньги: отклонения от среднего по бренду.
    Пороги намеренно простые и видны в подсказке на экране."""
    out = []
    if r["totalSales"] <= 0:
        if r["stockBalance"] > 0:
            out.append({"k": "stock", "t": f"нет продаж, на складе {int(r['stockBalance'])} шт"})
        return out
    sh, bsh = r.get("share") or {}, brand.get("share") or {}
    red, bred = r["averageRedemption"], brand["averageRedemption"]
    if red and bred and red < bred - 5:
        out.append({"k": "buyout", "t": f"выкуп {red:.0f}% (по бренду {bred:.0f}%)"})
    if sh.get("logistics", 0) > bsh.get("logistics", 0) + 5:
        out.append({"k": "logistics", "t": f"логистика {sh['logistics']:.0f}% продаж (по бренду {bsh.get('logistics', 0):.0f}%)"})
    if sh.get("advertisingExpense", 0) > max(15, bsh.get("advertisingExpense", 0) + 5):
        out.append({"k": "ads", "t": f"реклама {sh['advertisingExpense']:.0f}% продаж"})
    if sh.get("costOfSales", 0) > bsh.get("costOfSales", 0) + 10:
        out.append({"k": "cost", "t": f"себестоимость {sh['costOfSales']:.0f}% продаж (по бренду {bsh.get('costOfSales', 0):.0f}%)"})
    if r["cost"] <= 0 and r["totalSales"] > 0:
        out.append({"k": "nocost", "t": "не внесена себестоимость — прибыль завышена"})
    return out


def _verdict(r: dict) -> str:
    if r["totalSales"] <= 0:
        return "dead" if r["stockBalance"] > 0 else "none"
    if r["profit"] < 0:
        return "loss"
    if r["marginality"] < 5:
        return "thin"
    return "ok"


async def _products(d1: str, d2: str) -> tuple[list, dict]:
    acc = accounts()
    items, page, stats = [], 1, {}
    while page <= 10:
        j = await _post("/reporting/main/products", {
            "dateFrom": d1, "dateTo": d2, "filters": {"accounts": acc}, "groupBy": "nm_id",
            "page": page, "limit": 200, "bySize": True,
            "orderBy": {"field": "realisation", "direction": "desc"}})
        items += j.get("byProduct") or []
        stats = j.get("stats") or stats
        pg = j.get("pagination") or {}
        if len(items) >= int(pg.get("total") or 0) or not j.get("byProduct"):
            break
        page += 1
    return items, stats


async def _sizes(d1: str, d2: str, nm_ids: list) -> dict:
    out = {}
    for i in range(0, len(nm_ids), 500):
        j = await _post("/reporting/main/products/sizes", {
            "dateFrom": d1, "dateTo": d2, "filters": {"accounts": accounts()},
            "nmIds": nm_ids[i:i + 500], "bySize": True})
        for it in j.get("items") or []:
            out[str(it.get("nmId"))] = it.get("sizes") or []
    return out


async def _months() -> list:
    # явный список месяцев: без него TrueStats берёт ровно год назад от вчера,
    # и первый месяц выходит неполным
    today = datetime.now(MSK).date()
    y, m = today.year, today.month
    months = []
    for _ in range(13):
        months.append(f"{y:04d}-{m:02d}-01")
        y, m = (y, m - 1) if m > 1 else (y - 1, 12)
    j = await _post("/reporting/aggregated-view/month", {"months": sorted(months), "filters": {"accounts": accounts()}})
    rows = sorted(j.get("result") or [], key=lambda r: r.get("month") or "")
    out = []
    for m in rows[-13:]:
        r = _row(m)
        out.append({"month": (m.get("month") or "")[:7], "days": m.get("daysCount"),
                    **{k: r[k] for k in ("ordersCount", "totalSales", "sales", "profit", "marginality",
                                         "averageRedemption", "averageLogisticsCost", "averagePriceAfterSPP",
                                         "drrSum", "logistics", "costOfSales", "advertisingExpense")},
                    "logistics_share": (r.get("share") or {}).get("logistics", 0)})
    return out


async def losses(days: int = 90, refresh: bool = False) -> dict:
    if not enabled():
        return {"enabled": False}
    days = days if days in (30, 90, 180, 365) else 90
    key = f"losses:{days}"
    hit = _cache.get(key)
    if hit and not refresh and _time.time() - hit[0] < _TTL:
        return hit[1]
    lock = _locks.setdefault(key, asyncio.Lock())
    async with lock:
        hit = _cache.get(key)
        if hit and not refresh and _time.time() - hit[0] < _TTL:
            return hit[1]
        d2 = (datetime.now(MSK) - timedelta(days=1)).date()
        d1 = d2 - timedelta(days=days - 1)
        items, stats = await _products(d1.isoformat(), d2.isoformat())
        nm_multi = [int(x["article"]) for x in items if (x.get("sizeRowsCount") or 0) > 1]
        sizes = await _sizes(d1.isoformat(), d2.isoformat(), nm_multi) if nm_multi else {}
        months = await _months()
        brand = _row(stats)
        rows = []
        for it in items:
            r = _row(it)
            r.update({"nm": str(it.get("article")), "art": it.get("vendorCode") or "",
                      "title": it.get("title") or it.get("name") or "",
                      "subject": it.get("category") or it.get("subjectName") or "",
                      "photo": (it.get("image") or "").replace("/images/big/", "/images/c246x328/"),
                      "abc": it.get("profitAbc") or "", "abc_rev": it.get("realisationAbc") or ""})
            r["flags"] = _flags(r, brand)
            r["verdict"] = _verdict(r)
            sz = []
            for s in sizes.get(r["nm"], []):
                sr = _row(s)
                sr["size"] = s.get("size") or s.get("techSize") or "—"
                sr["flags"] = _flags(sr, r)
                sr["verdict"] = _verdict(sr)
                sz.append(sr)
            r["sizes"] = sz
            rows.append(r)
        lost = sum(r["profit"] for r in rows if r["profit"] < 0)
        earned = sum(r["profit"] for r in rows if r["profit"] > 0)
        by_subj: dict = {}
        for r in rows:
            subj = r["subject"] if r["subject"] and r["subject"] not in ("-", "—") else "Без категории"
            g = by_subj.setdefault(subj, {"subject": subj, "n": 0, "sales": 0.0,
                                                         "profit": 0.0, "totalSales": 0.0, "logistics": 0.0,
                                                         "orders_cnt": 0.0, "sold_cnt": 0.0, "ret_cnt": 0.0})
            g["n"] += 1
            g["sales"] += r["sales"]
            g["profit"] += r["profit"]
            g["totalSales"] += r["totalSales"]
            g["logistics"] += r["logistics"]
            g["sold_cnt"] += r["salesCount"]
            g["ret_cnt"] += r["returnsCount"]
        for g in by_subj.values():
            g["marginality"] = round(g["profit"] / g["sales"] * 100, 1) if g["sales"] else 0
            g["logistics_unit"] = round(g["logistics"] / g["totalSales"]) if g["totalSales"] else 0
            fin = g["sold_cnt"] + g["ret_cnt"]
            g["buyout"] = round(g["sold_cnt"] / fin * 100, 1) if fin else 0
        out = {"enabled": True, "days": days, "date_from": d1.isoformat(), "date_to": d2.isoformat(),
               "built": datetime.now(MSK).strftime("%d.%m %H:%M"),
               "brand": brand, "costs": [{"k": k, "t": t} for k, t in COSTS],
               "lost": round(lost), "earned": round(earned),
               "n_loss": sum(1 for r in rows if r["verdict"] == "loss"),
               "subjects": sorted(by_subj.values(), key=lambda g: g["profit"]),
               "months": months, "items": rows}
        _cache[key] = (_time.time(), out)
        try:
            import snapshot
            snapshot.save("ts_" + key, out)
        except Exception as e:
            _log.warning("snapshot save: %s", e)
        return out


def cached(days: int):
    """Последний сохранённый расчёт (после рестарта Render) — пока считается свежий."""
    hit = _cache.get(f"losses:{days}")
    if hit:
        return hit[1]
    try:
        import snapshot
        return snapshot.load(f"ts_losses:{days}")
    except Exception:
        return None


# ── Себестоимость для юнит-экономики и P&L ───────────────────────────────────
_COST_KEY = "ts_month_costs"
_COST_MONTHS = 13
costs_state: dict = {"updated": None, "items": 0, "error": ""}


def load_costs() -> None:
    """При старте: помесячная себестоимость из прошлой загрузки (БД)."""
    if not enabled():
        return
    import cost_store
    import snapshot
    d = snapshot.load(_COST_KEY, None) or {}
    if d.get("months"):
        cost_store.set_month_costs(d["months"])
        costs_state.update(updated=d.get("updated"), items=cost_store.count())


def _month_starts(n: int) -> list:
    d = (datetime.now(MSK) - timedelta(days=1)).date().replace(day=1)
    out = []
    for _ in range(n):
        out.append(d)
        d = (d - timedelta(days=1)).replace(day=1)
    return out


async def sync_costs() -> dict:
    """Себестоимость с фулфилментом (₽/шт) из TrueStats: по каждому месяцу —
    средняя по проданным размерам, как в самом TrueStats; справочник
    cost_store — последняя известная цена товара."""
    import catalog as _cat
    import cost_store
    import snapshot
    yesterday = (datetime.now(MSK) - timedelta(days=1)).date()
    old = (await asyncio.to_thread(snapshot.load, _COST_KEY, None) or {}).get("months") or {}
    months, latest, arts = {}, {}, {}
    for i, d1 in enumerate(_month_starts(_COST_MONTHS)):       # от нового к старому
        mk = f"{d1:%Y-%m}"
        # закрытые месяцы старше двух уже не меняются — берём сохранённые
        if i > 2 and old.get(mk):
            months[mk] = old[mk]
        else:
            nxt = (d1 + timedelta(days=32)).replace(day=1)
            items, _ = await _products(d1.isoformat(), min(nxt - timedelta(days=1), yesterday).isoformat())
            per = {}
            for it in items:
                nm, cost = str(it.get("article") or ""), _num(it.get("cost"))
                if nm.isdigit() and nm != "0" and cost > 0:
                    per[nm] = round(cost, 2)
                    arts.setdefault(nm, (it.get("vendorCode") or "").strip())
            months[mk] = per
        for nm, c in months[mk].items():
            latest.setdefault(nm, c)
    if not latest:
        raise RuntimeError("TrueStats не вернул себестоимость ни по одному товару")
    costs, nmids = {}, {}
    for nm, c in latest.items():
        art = _cat.resolve_wb(nm)
        art = art if art and not str(art).isdigit() else arts.get(nm)
        if art:
            costs[art], nmids[art] = c, int(nm)
    changed = months != old or any(cost_store.get_costs().get(a) != c for a, c in costs.items())
    if changed and costs:
        await asyncio.to_thread(cost_store.set_costs, costs, {}, nmids)
        cost_store.set_month_costs(months)
        await asyncio.to_thread(snapshot.save, _COST_KEY,
                                {"months": months, "updated": datetime.now(MSK).strftime("%d.%m %H:%M")})
        from routers import finance
        finance._pnl_cache = {}          # P&L и юнитка пересоберутся с новой себестоимостью
    costs_state.update(updated=datetime.now(MSK).strftime("%d.%m %H:%M"), items=len(costs), error="")
    _log.info("себестоимость из TrueStats: %d товаров, %d мес., изменилась: %s", len(costs), len(months), changed)
    return costs_state


async def costs_loop() -> None:
    if not enabled():
        return
    await asyncio.sleep(45)              # каталог из карточек WB собирается первым
    while True:
        try:
            await sync_costs()
            pause = 12 * 3600
        except Exception as e:
            costs_state["error"] = str(e)[:200]
            _log.warning("себестоимость из TrueStats: %s", costs_state["error"])
            pause = 1800
        await asyncio.sleep(pause)
