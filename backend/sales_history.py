"""Накопление продаж по дням в Postgres/SQLite — история за пределами окон API.

API маркетплейсов отдают ограниченную историю (WB ~90 дней). Здесь мы
складываем агрегаты «день × площадка × артикул» (qty + выручка) с дедупликацией
по первичному ключу, поэтому повторные загрузки одного периода не дублируют
данные, а обновляют их до самых полных значений.
"""
import asyncio
import logging
from datetime import date as _date

import catalog as cat
import db

_log = logging.getLogger(__name__)

# Фоновые задачи записи в БД — держим ссылки, чтобы их не собрал GC.
_bg_tasks: set = set()


def _schedule(coro):
    """Запустить корутину в фоне (fire-and-forget), не блокируя event loop."""
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return  # нет активного loop — пропускаем (например, при импорте)
    t = loop.create_task(coro)
    _bg_tasks.add(t)
    t.add_done_callback(_bg_tasks.discard)


def persist_wb_bg(sales: list[dict]):
    """Неблокирующая запись WB: синхронный I/O к Neon уходит в отдельный поток."""
    _schedule(asyncio.to_thread(persist_wb, sales))


def persist_detail_bg(rows: list[dict], platform: str):
    """Неблокирующая запись Ozon/YM: I/O уходит в отдельный поток."""
    _schedule(asyncio.to_thread(persist_detail, rows, platform))


def _init():
    db.execute("""
        CREATE TABLE IF NOT EXISTS sales_daily (
            sale_date   TEXT,
            platform    TEXT,
            sku         TEXT,
            qty         INTEGER,
            revenue     REAL,
            updated_at  TEXT,
            PRIMARY KEY (sale_date, platform, sku)
        )
    """)

try:
    _init()
except Exception as _e:
    _log.error("sales_history _init failed (БД недоступна?): %s", _e)


def _upsert(agg: dict, platform: str, replace_range: bool = False):
    """agg: {(sale_date, sku): [qty, revenue]} → upsert одним запросом.
    replace_range=True: перед вставкой удалить ВСЕ строки платформы в диапазоне
    дат agg — иначе строки со старыми ключами (nmId до выучивания артикула)
    остаются и задваивают историю."""
    if not agg:
        return
    today = _date.today().isoformat()
    rows = [(d, platform, sku, int(q), float(rev), today)
            for (d, sku), (q, rev) in agg.items()]
    ins = ("INSERT INTO sales_daily (sale_date, platform, sku, qty, revenue, updated_at) "
           "VALUES (?,?,?,?,?,?) ON CONFLICT(sale_date, platform, sku) DO UPDATE SET "
           "qty=excluded.qty, revenue=excluded.revenue, updated_at=excluded.updated_at"
           if db.IS_PG else "INSERT OR REPLACE INTO sales_daily VALUES (?,?,?,?,?,?)")
    steps = []
    if replace_range:
        dates = [d for (d, _sku) in agg.keys()]
        steps.append(("DELETE FROM sales_daily WHERE platform=? AND sale_date>=? AND sale_date<=?",
                      (platform, min(dates), max(dates))))
    steps.append((ins, rows, True))
    db.transaction(steps)      # удаление окна и запись — атомарно
    _log.info("sales_daily: upserted %d rows for %s", len(rows), platform)


# ─── WRITE-THROUGH (вызывается при каждой загрузке данных) ──────────────────────

def persist_wb(sales: list[dict]):
    """WB statistics/supplier/sales: каждая запись = 1 шт, выручка priceWithDisc."""
    try:
        agg: dict = {}
        for s in sales or []:
            if s.get("isCancel"):
                continue
            d = (s.get("date") or "")[:10]
            if not d:
                continue
            raw = s.get("nmId") or s.get("supplierArticle") or ""
            sku = cat.resolve_wb(raw) if raw else ""
            rev = float(s.get("priceWithDisc") or s.get("finishedPrice") or 0)
            a = agg.setdefault((d, sku), [0, 0.0])
            a[0] += 1
            a[1] += rev
        _upsert(agg, "WB", replace_range=True)
    except Exception as e:
        _log.warning("persist_wb failed: %s", e)


def _funnel_state() -> dict:
    try:
        import snapshot
        return snapshot.load("wb_funnel_state", None) or {}
    except Exception:
        return {}


def funnel_fresh(max_age_h: int = 26) -> bool:
    """True, если воронка ЛК недавно писала WB_ORDERS — тогда путь из
    statistics /orders не трогает закрытые ею дни (он занижает заказы:
    по спеке не отдаёт неподтверждённые оплаты — рассрочку и оплату
    при получении)."""
    import time
    return (time.time() - float(_funnel_state().get("ts") or 0)) < max_age_h * 3600


def persist_wb_funnel(rows: list[dict]):
    """Воронка ЛК (nm-report CSV) → sales_daily:
    WB_ORDERS — «Заказали» по дате заказа (1в1 с воронкой);
    WB_CANCELS — «Отменили и вернули» по дате события.
    Диапазон отчёта замещается целиком, включая обнулившиеся дни."""
    try:
        agg_o: dict = {}
        agg_c: dict = {}
        dts: set = set()

        def _num(r, k):
            try:
                return float(str(r.get(k) or 0).replace(",", ".").replace("\xa0", ""))
            except ValueError:
                return 0.0
        for r in rows or []:
            d = str(r.get("dt") or r.get("date") or "")[:10]
            nm = str(r.get("nmID") or r.get("nmId") or "").strip()
            if not d or not nm:
                continue
            dts.add(d)
            sku = cat.resolve_wb(nm)
            oq, orub = _num(r, "ordersCount"), _num(r, "ordersSumRub")
            cq, crub = _num(r, "cancelCount"), _num(r, "cancelSumRub")
            if oq or orub:
                a = agg_o.setdefault((d, sku), [0, 0.0])
                a[0] += int(oq); a[1] += orub
            if cq or crub:
                a = agg_c.setdefault((d, sku), [0, 0.0])
                a[0] += int(cq); a[1] += crub
        if not dts:
            return
        lo, hi = min(dts), max(dts)
        # удаление окна и запись — одной транзакцией: если процесс оборвётся
        # посередине (деплой), история не останется с дырой
        today = _date.today().isoformat()
        ins = ("INSERT INTO sales_daily (sale_date, platform, sku, qty, revenue, updated_at) "
               "VALUES (?,?,?,?,?,?) ON CONFLICT(sale_date, platform, sku) DO UPDATE SET "
               "qty=excluded.qty, revenue=excluded.revenue, updated_at=excluded.updated_at"
               if db.IS_PG else "INSERT OR REPLACE INTO sales_daily VALUES (?,?,?,?,?,?)")
        steps = []
        for plat, agg in (("WB_ORDERS", agg_o), ("WB_CANCELS", agg_c)):
            steps.append(("DELETE FROM sales_daily WHERE platform=? AND sale_date>=? AND sale_date<=?",
                          (plat, lo, hi)))
            steps.append((ins, [(d, plat, sku, int(q), float(rev), today)
                                for (d, sku), (q, rev) in agg.items()], True))
        db.transaction(steps)
        import time
        import snapshot
        snapshot.save("wb_funnel_state", {"ts": time.time(), "lo": lo, "hi": hi})
        _log.info("funnel → sales_daily: %s..%s, %d дней-sku заказов, %d отмен",
                  lo, hi, len(agg_o), len(agg_c))
    except Exception as e:
        _log.warning("persist_wb_funnel failed: %s", e)


def persist_wb_orders(orders: list[dict]):
    """WB заказы → platform WB_ORDERS: как «Заказали» в воронке ЛК —
    ВСЕ заказы по дате заказа, включая отменённые позже (иначе история
    «тает» задним числом и не бьётся с воронкой). Поток WB (продажи)
    не трогаем — на нём живут прогнозы и юнитка.

    Разделение с воронкой: закрытые ею дни (до её hi включительно) не
    трогаем — там данные полнее; дни после hi (обычно сегодня) пишем
    отсюда как оперативку, завтра их перепишет воронка."""
    cut = ""
    if funnel_fresh():
        cut = str(_funnel_state().get("hi") or "")
        if not cut:
            return
    try:
        agg: dict = {}
        for o in orders or []:
            d = (o.get("date") or "")[:10]
            if cut and d <= cut:
                continue
            if not d:
                continue
            raw = o.get("nmId") or o.get("supplierArticle") or ""
            sku = cat.resolve_wb(raw) if raw else ""
            rev = float(o.get("priceWithDisc") or o.get("totalPrice") or 0)
            a = agg.setdefault((d, sku), [0, 0.0])
            a[0] += 1
            a[1] += rev
        _upsert(agg, "WB_ORDERS", replace_range=True)
    except Exception as e:
        _log.warning("persist_wb_orders failed: %s", e)


def persist_wb_orders_bg(orders: list[dict]):
    _schedule(asyncio.to_thread(persist_wb_orders, orders))


def persist_detail(rows: list[dict], platform: str):
    """Ozon/YM детальные строки: [{date, offer_id/shop_sku/sku, qty, revenue}]."""
    try:
        resolve = {"Ozon": cat.resolve_ozon, "YM": cat.resolve_ym}.get(platform, lambda x: x)
        agg: dict = {}
        for r in rows or []:
            d = (r.get("date") or "")[:10]
            if not d:
                continue
            raw = r.get("offer_id") or r.get("shop_sku") or r.get("sku") or ""
            sku = resolve(raw) if raw else ""
            a = agg.setdefault((d, sku), [0, 0.0])
            a[0] += int(r.get("qty") or 0)
            a[1] += float(r.get("revenue") or 0)
        _upsert(agg, platform)
    except Exception as e:
        _log.warning("persist_detail(%s) failed: %s", platform, e)


# ─── READ ──────────────────────────────────────────────────────────────────────

def get_history(date_from=None, date_to=None, platform=None) -> list[dict]:
    where, params = ["1=1"], []
    if date_from:
        where.append("sale_date >= ?"); params.append(date_from)
    if date_to:
        where.append("sale_date <= ?"); params.append(date_to)
    if platform and platform != "all":
        where.append("platform = ?"); params.append(platform)
    rows = db.fetchall(
        "SELECT sale_date, platform, sku, qty, revenue FROM sales_daily "
        f"WHERE {' AND '.join(where)} ORDER BY sale_date",
        tuple(params),
    )
    return [{"date": r[0], "platform": r[1], "sku": r[2],
             "qty": r[3], "revenue": float(r[4] or 0)} for r in rows]


def get_summary(date_from=None, date_to=None) -> dict:
    """Накопленная история: итоги по площадкам и по дням.

    Агрегируем в SQL — тянуть все строки sale_date × platform × sku из Neon
    и складывать в Python на порядок медленнее из-за объёма передачи.
    """
    where, params = ["1=1"], []
    if date_from:
        where.append("sale_date >= ?"); params.append(date_from)
    if date_to:
        where.append("sale_date <= ?"); params.append(date_to)
    cond = " AND ".join(where)

    plat_rows = db.fetchall(
        f"SELECT platform, SUM(qty), SUM(revenue) FROM sales_daily WHERE {cond} GROUP BY platform",
        tuple(params),
    )
    by_platform = {r[0]: {"qty": int(r[1] or 0), "revenue": round(float(r[2] or 0), 2)}
                   for r in plat_rows}

    day_rows = db.fetchall(
        f"SELECT sale_date, platform, SUM(revenue), SUM(qty) FROM sales_daily "
        f"WHERE {cond} GROUP BY sale_date, platform ORDER BY sale_date",
        tuple(params),
    )
    by_day: dict = {}
    for d, platform, rev, qty in day_rows:
        row = by_day.setdefault(d, {"date": d})
        row[platform.lower()] = round(float(rev or 0), 2)
        row[platform.lower() + "_qty"] = int(qty or 0)

    bounds = db.fetchone("SELECT MIN(sale_date), MAX(sale_date) FROM sales_daily") or (None, None)
    return {
        "by_platform": by_platform,
        "daily": sorted(by_day.values(), key=lambda x: x["date"]),
        "stored_from": bounds[0],
        "stored_to": bounds[1],
        "days_stored": len(by_day),
    }


# ── История остатков: без неё нельзя отличить «упало из-за цены» от «аута» ──
def _init_stocks() -> None:
    db.execute("""CREATE TABLE IF NOT EXISTS stocks_daily (
        day TEXT, platform TEXT, sku TEXT, qty INTEGER,
        PRIMARY KEY (day, platform, sku))""")


async def snapshot_stocks() -> dict:
    """Суточный срез остатков по площадкам — копится вечно, как продажи."""
    from datetime import date
    _init_stocks()
    day = date.today().isoformat()
    rows = []
    try:
        from routers import dashboard as _dash
        for r in await _dash.get_stocks_table() or []:
            sku = str(r.get("sku") or "").strip()
            if not sku:
                continue
            for pf, key in (("WB", "wb_qty"), ("OZON", "oz_qty"), ("YM", "ym_qty")):
                q = r.get(key)
                if q is None:
                    continue
                rows.append((day, pf, sku, int(q or 0)))
    except Exception as e:
        _log.warning("stocks snapshot: %s", e)
        return {"saved": 0, "error": str(e)[:200]}
    for chunk in rows:
        db.execute(
            "INSERT INTO stocks_daily (day, platform, sku, qty) VALUES (?,?,?,?) "
            "ON CONFLICT (day, platform, sku) DO UPDATE SET qty = excluded.qty",
            chunk)
    return {"saved": len(rows), "day": day}


def stock_days(sku: str = "", days: int = 90) -> list[dict]:
    """История остатков: когда товар стоял в нуле."""
    from datetime import date, timedelta
    _init_stocks()
    since = (date.today() - timedelta(days=days)).isoformat()
    where, params = ["day >= ?"], [since]
    if sku:
        where.append("sku = ?"); params.append(sku)
    rows = db.fetchall(
        "SELECT day, platform, sku, qty FROM stocks_daily WHERE "
        + " AND ".join(where) + " ORDER BY day", tuple(params))
    return [dict(zip(["day", "platform", "sku", "qty"], r)) for r in rows]

def cleanup_digit_skus() -> dict:
    """Разовая чистка дублей: строки с ключом-nmId (цифры), для которых
    каталог теперь знает артикул. Если строка с артикулом за тот же день уже
    есть — цифровая строка является дублем и удаляется; иначе — переименовывается."""
    import catalog as cat
    rows = db.fetchall("SELECT sale_date, platform, sku, qty, revenue FROM sales_daily "
                    "WHERE sku ~ '^[0-9]+$'" if db.IS_PG else
                    "SELECT sale_date, platform, sku, qty, revenue FROM sales_daily "
                    "WHERE sku GLOB '[0-9]*' AND NOT sku GLOB '*[^0-9]*'")
    deleted = renamed = 0
    for r in rows:
        d, plat, sku = r[0], r[1], r[2]
        resolved = cat.resolve_wb(sku)
        if not resolved or str(resolved).isdigit():
            continue
        dup = db.fetchone("SELECT 1 FROM sales_daily WHERE sale_date=? "
                           "AND platform=? AND sku=?", (d, plat, resolved))
        if dup:
            db.execute("DELETE FROM sales_daily WHERE sale_date=? AND platform=? "
                       "AND sku=?", (d, plat, sku))
            deleted += 1
        else:
            db.execute("UPDATE sales_daily SET sku=? WHERE sale_date=? "
                       "AND platform=? AND sku=?", (resolved, d, plat, sku))
            renamed += 1
    _log.info("sales_daily cleanup: удалено дублей %d, переименовано %d",
              deleted, renamed)
    return {"deleted_duplicates": deleted, "renamed": renamed}
