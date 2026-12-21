"""РНП — «рука на пульсе»: метрики артикула по дням (WB + Ozon).

Источник — накопленные в БД таблицы, API маркетплейсов здесь не дёргаем:
  sales_daily   WB_ORDERS / Ozon — заказы шт и ₽ (Ozon — по дате заказа)
  wb_funnel     переходы, корзины, заказы и выкупы WB по дням
  adv_nm_daily  реклама WB по дням × nmId (расход, показы, клики, заказы РК)
  price_history цена продавца WB по дням
  rating_snapshots рейтинг и число отзывов WB по дням
  stock_daily   снимок остатков (копится с 21.12.2026)
Прогноз прибыли — по юнит-экономике артикула из финотчётов (последние
2 месяца с продажами): комиссия %, логистика и хранение на проданную
штуку, себестоимость из справочника, выкуп — по когорте заказов WB
15–50 дней назад. Пока нет финотчёта за день — это оценка (≈).
"""
import asyncio
import logging
import time as _time
from array import array
from datetime import date as _date, timedelta

import catalog as cat
import cost_store
import db

_log = logging.getLogger("rnp")


def enabled() -> bool:
    """РНП включён по кабинетам: по умолчанию ТЛ и Аврора, иначе env RNP=1|0."""
    import os
    import config
    v = (os.getenv("RNP") or "").strip()
    if v:
        return v == "1"
    return config.CABINET in ("tl", "avr")

BASE = 14                 # дней истории до периода — база для подсветки аномалий
_cache: dict = {}         # key → (ts, data)
_TTL = 20 * 60
_lock = asyncio.Lock()

# метрики, которые складываются по дням и между площадками
ADD = ("ord_q", "ord_r", "opens", "carts", "fun_ord", "ads", "ads_views",
       "ads_clicks", "ads_orders", "stock", "to_client", "profit", "sold_r", "sold_q",
       "cost_cogs", "cost_log", "cost_comm", "cost_stor", "cost_tax", "nocost_r")


def _q(sql, params=()):
    try:
        return db.fetchall(sql, params)
    except Exception as e:
        _log.info("rnp query skipped: %s", str(e)[:120])
        return []


def _days(d0: _date, d1: _date) -> list[str]:
    out, d = [], d0
    while d <= d1:
        out.append(d.isoformat())
        d += timedelta(days=1)
    return out


async def _unit(mp: str) -> dict:
    """{SKU_UPPER: {comm, other, log, stor}} из юнитки (последние 2 месяца с qty)."""
    try:
        from routers import finance as fin
        fn = fin.get_wb_unit if mp == "WB" else fin.get_ozon_unit
        res = await asyncio.wait_for(fn(months=3, refresh=False), timeout=25)
    except Exception as e:
        _log.info("rnp unit %s unavailable: %s", mp, str(e)[:120])
        return {}
    out = {}
    for s in (res or {}).get("skus") or []:
        ms = [m for _, m in sorted((s.get("months") or {}).items(), reverse=True)
              if (m.get("qty") or 0) > 0][:2]
        qty = sum(m.get("qty") or 0 for m in ms)
        rev = sum(m.get("revenue") or 0 for m in ms)
        if qty <= 0 or rev <= 0:
            continue
        g = lambda k: sum(m.get(k) or 0 for m in ms)
        # доля продаж, которая остаётся продавцу после всех удержаний площадки
        # (комиссия, логистика, хранение, штрафы, прочее), до рекламы и закупки —
        # так прогноз сходится с юниткой, как бы она ни раскладывала статьи
        keep = (g("payout") + g("advert")) / rev
        out[str(s.get("sku") or "").upper()] = {
            "qty": qty, "mks": [mk for mk, m in (s.get("months") or {}).items() if m in ms],
            "keep": max(0.0, min(1.0, keep)),
        }
    return out


def _load(d0: str, d1: str):
    """Все сырые ряды за окно одним заходом (в потоке)."""
    sales = _q("SELECT sale_date, platform, sku, qty, revenue FROM sales_daily "
               "WHERE platform IN ('WB_ORDERS','Ozon') AND sale_date >= ? AND sale_date <= ?", (d0, d1))
    fun = _q("SELECT dt, nm, sku, opens, carts, orders_cnt FROM wb_funnel WHERE dt >= ? AND dt <= ?", (d0, d1))
    bo0 = (_date.fromisoformat(d1) - timedelta(days=50)).isoformat()
    bo1 = (_date.fromisoformat(d1) - timedelta(days=15)).isoformat()
    bo = _q("SELECT sku, SUM(orders_cnt), SUM(buyouts), SUM(cancels) FROM wb_funnel "
            "WHERE dt >= ? AND dt <= ? GROUP BY sku", (bo0, bo1))
    ads = _q("SELECT d, nm_id, spend, views, clicks, orders FROM adv_nm_daily WHERE d >= ? AND d <= ?", (d0, d1))
    price = _q("SELECT day, sku, discounted FROM price_history WHERE day >= ? AND day <= ?", (d0, d1))
    rat = _q("SELECT snapshot_date, sku, rating, count FROM rating_snapshots "
             "WHERE platform = 'WB' AND snapshot_date >= ? AND snapshot_date <= ?", (d0, d1))
    st = _q("SELECT day, platform, sku, qty, to_client, nm_id FROM stock_daily WHERE day >= ? AND day <= ?", (d0, d1))
    return sales, fun, bo, ads, price, rat, st


async def build(days: int = 14, mp: str = "all", tax: float = 0.0) -> dict:
    days = max(7, min(int(days or 14), 60))
    mp = mp if mp in ("WB", "Ozon") else "all"
    key = (days, mp, round(tax, 4))
    hit = _cache.get(key)
    if hit and _time.monotonic() - hit[0] < _TTL:
        return hit[1]
    async with _lock:
        hit = _cache.get(key)
        if hit and _time.monotonic() - hit[0] < _TTL:
            return hit[1]
        data = await _build(days, mp, tax)
        _cache[key] = (_time.monotonic(), data)
        return data


async def _build(days: int, mp: str, tax: float) -> dict:
    today = _date.today()
    d_end = today - timedelta(days=1)   # сегодня неполный день — ложные «провалы»
    d_show = today - timedelta(days=days - 1)
    d_beg = d_show - timedelta(days=BASE)
    cols = _days(d_beg, d_end)
    idx = {d: i for i, d in enumerate(cols)}
    n = len(cols)

    sales, fun, bo_rows, ads, price, rat, st = await asyncio.to_thread(
        _load, d_beg.isoformat(), d_end.isoformat())
    unit_wb = await _unit("WB") if mp in ("all", "WB") else {}
    unit_oz = await _unit("Ozon") if mp in ("all", "Ozon") else {}
    costs = cost_store.get_costs()

    # выкуп WB по когорте; средний по кабинету — для артикулов без истории
    bo: dict = {}
    t_o = t_b = 0
    for sku, o, b, c in bo_rows:
        o, b = o or 0, b or 0
        t_o += o; t_b += b
        if o >= 5:
            bo[str(sku).upper()] = b / o
    bo_avg = (t_b / t_o) if t_o > 50 else None

    # Ozon: заказы по месяцам для оценки выкупа
    oz_m: dict = {}
    if unit_oz:
        rows = await asyncio.to_thread(_q,
            "SELECT substr(sale_date,1,7), sku, SUM(qty) FROM sales_daily WHERE platform = 'Ozon' "
            "AND sale_date >= ? GROUP BY 1, 2", ((today - timedelta(days=100)).isoformat(),))
        for mk, sku, q in rows:
            oz_m[(str(sku).upper(), mk)] = q or 0
    so = sq_ = 0
    for su, u in unit_oz.items():
        oq = sum(oz_m.get((su, mk), 0) for mk in u["mks"])
        if oq:
            so += oq; sq_ += min(u["qty"], oq)
    oz_bo_avg = (sq_ / so) if so > 50 else None

    items: dict = {}

    def it(sku: str, nm=None):
        k = str(sku or "").strip()
        if not k:
            return None
        r = items.get(k)
        if r is None:
            r = items[k] = {"sku": k, "nm": None, "mps": set(),
                            "s": {m: {"WB": [0.0] * n, "Ozon": [0.0] * n} for m in ADD},
                            "price": [None] * n, "rating": [None] * n, "reviews": [None] * n,
                            "stock_seen": [False] * n}
        if nm and not r["nm"]:
            r["nm"] = int(nm)
        return r

    want = lambda pl: mp == "all" or mp == pl

    for d, pl, sku, q, rev in sales:
        p = "WB" if pl == "WB_ORDERS" else "Ozon"
        if not want(p) or d not in idx:
            continue
        r = it(sku)
        if r is None:
            continue
        r["mps"].add(p)
        r["s"]["ord_q"][p][idx[d]] += q or 0
        r["s"]["ord_r"][p][idx[d]] += rev or 0
    if want("WB"):
        for d, nm, sku, op, ca, oc in fun:
            if d not in idx:
                continue
            r = it(sku or cat.resolve_wb(nm), nm)
            if r is None:
                continue
            i = idx[d]
            r["s"]["opens"]["WB"][i] += op or 0
            r["s"]["carts"]["WB"][i] += ca or 0
            r["s"]["fun_ord"]["WB"][i] += oc or 0
        for d, nm, sp, v, c, o in ads:
            if d not in idx:
                continue
            r = it(cat.resolve_wb(nm), nm)
            if r is None:
                continue
            i = idx[d]
            r["s"]["ads"]["WB"][i] += sp or 0
            r["s"]["ads_views"]["WB"][i] += v or 0
            r["s"]["ads_clicks"]["WB"][i] += c or 0
            r["s"]["ads_orders"]["WB"][i] += o or 0
        for d, sku, disc in price:
            r = items.get(str(sku))
            if r is not None and d in idx and disc:
                r["price"][idx[d]] = float(disc)
        for d, sku, rt, cnt in rat:
            r = items.get(str(sku))
            if r is not None and d in idx:
                r["rating"][idx[d]] = rt
                r["reviews"][idx[d]] = cnt
    stock_days = set()
    for d, pl, sku, q, to, nm in st:
        if not want(pl) or d not in idx:
            continue
        r = it(sku, nm if pl == "WB" else None)
        if r is None:
            continue
        i = idx[d]
        stock_days.add(d)
        r["s"]["stock"][pl][i] += q or 0
        r["s"]["to_client"][pl][i] += to or 0
        r["stock_seen"][i] = True

    # прогноз прибыли по дням
    for r in items.values():
        su = r["sku"].upper()
        cogs = costs.get(r["sku"])
        r["cogs"] = cogs
        for p, unit in (("WB", unit_wb), ("Ozon", unit_oz)):
            u = unit.get(su)
            if p == "WB":
                b = bo.get(su, bo_avg)
            else:
                # Ozon: продано по финотчёту / заказано за те же месяцы
                b = None
                if u:
                    oq = sum(oz_m.get((su, mk), 0) for mk in u["mks"])
                    if oq >= 5:
                        b = min(1.0, u["qty"] / oq)
                    else:
                        b = oz_bo_avg
            r.setdefault("bo", {})[p] = b
            r.setdefault("unit", {})[p] = u
            if b is None or u is None:
                continue
            S = r["s"]
            for i in range(n):
                q, rev = S["ord_q"][p][i], S["ord_r"][p][i]
                ad = S["ads"][p][i]
                if not q and not ad:
                    continue
                sq, sr = q * b, rev * b
                c_comm = sr * (1 - u["keep"])      # все удержания площадки
                c_log = c_stor = 0.0
                c_tax = sr * tax
                c_cogs = sq * cogs if cogs else 0.0
                S["sold_q"][p][i] += sq
                S["sold_r"][p][i] += sr
                S["cost_comm"][p][i] += c_comm
                S["cost_log"][p][i] += c_log
                S["cost_stor"][p][i] += c_stor
                S["cost_tax"][p][i] += c_tax
                S["cost_cogs"][p][i] += c_cogs
                if not cogs:
                    S["nocost_r"][p][i] += sr
                S["profit"][p][i] += sr - c_comm - c_log - c_stor - c_tax - c_cogs - ad

    keep = ("ord_q", "ord_r", "opens", "carts", "fun_ord", "ads", "ads_views", "ads_clicks",
            "stock", "to_client", "profit", "sold_q", "sold_r")
    out_items = []
    tot = {m: [0.0] * n for m in ADD}
    for r in items.values():
        ser = {m: [r["s"][m]["WB"][i] + r["s"][m]["Ozon"][i] for i in range(n)] for m in ADD}
        if not any(ser["ord_q"]) and not any(ser["stock"]) and not any(ser["ads"]):
            continue
        for m in ADD:
            t = tot[m]
            for i, v in enumerate(ser[m]):
                t[i] += v
        for i in range(n):
            if not r["stock_seen"][i]:
                ser["stock"][i] = None
                ser["to_client"][i] = None
        sums = {m: sum(ser[m][BASE:]) for m in ADD if m not in ("stock", "to_client")}
        packed = {m: _pack(ser[m]) for m in keep}
        packed["price"] = _pack(r["price"])
        packed["rating"] = _pack(r["rating"])
        packed["reviews"] = _pack(r["reviews"])
        lk = cat.lookup(r["sku"])
        out_items.append({
            "sku": r["sku"], "nm": r["nm"], "name": lk.get("name") or r["sku"],
            "brand": (lk.get("brand") or "") if lk.get("brand") != "Прочее" else "",
            "mps": sorted(r["mps"]), "cogs": r["cogs"],
            "bo": {p: (round(b, 3) if b is not None else None) for p, b in r["bo"].items()},
            "rev": round(sums["ord_r"]), "profit_sum": round(sums["profit"]),
            "ads_sum": round(sums["ads"]), "sums": {k: round(v, 2) for k, v in sums.items()},
            "series": packed,
        })
    out_items.sort(key=lambda x: -x["rev"])
    for i in range(n):
        if cols[i] not in stock_days:
            tot["stock"][i] = None
            tot["to_client"][i] = None
    with_cost = sum(x["rev"] for x in out_items if x["cogs"])
    all_rev = sum(x["rev"] for x in out_items) or 1
    tot_sums = {m: round(sum(tot[m][BASE:]), 2) for m in ADD if m not in ("stock", "to_client")}
    res = {
        "days": cols, "show_from": BASE, "period": days, "mp": mp, "tax": tax,
        "built": _date.today().isoformat(),
        "meta": {
            "cogs_share": round(with_cost / all_rev * 100),
            "stock_days": len(stock_days),
            "ads_daily": bool(ads),
            "unit_wb": bool(unit_wb), "unit_ozon": bool(unit_oz),
            "bo_avg": round(bo_avg, 3) if bo_avg else None,
            "oz_bo_avg": round(oz_bo_avg, 3) if oz_bo_avg else None,
        },
        "total": {"sku": "__total__", "name": "Итого по кабинету", "sums": tot_sums,
                  "rev": round(tot_sums["ord_r"]), "profit_sum": round(tot_sums["profit"]),
                  "series": {k: _pack(v) for k, v in tot.items()}},
        "items": out_items,
        "brands": _brands(out_items, n),
        "principals": [],
    }
    pm = principals_map()
    if pm:
        bmap, order = pm
        for it in out_items:
            it["principal"] = principal_of(it, bmap)
            it["brand"] = it["brand"] or brand_of(it)
        res["principals"] = _brands(out_items, n, key=lambda x: x["principal"])
        rank = {name: i for i, name in enumerate(order + [NO_PRINCIPAL])}
        res["principals"].sort(key=lambda a: (rank.get(a["sku"], 99), -a["rev"]))
        res["meta"]["principals"] = [a["sku"] for a in res["principals"]]
    return res


_NAN = float("nan")


def _pack(vals) -> array:
    return array("f", [_NAN if v is None else v for v in vals])


def unpack(it: dict) -> dict:
    """Копия элемента с обычными списками (None вместо NaN) — для JSON."""
    ser = {k: [None if v != v else round(v, 2) for v in arr] for k, arr in it["series"].items()}
    return {**it, "series": ser}


def brand_of(it: dict) -> str:
    if it.get("brand"):
        return it["brand"]
    try:
        import brand_filter
        return brand_filter._brand_of({"sku": it["sku"], "nm": it.get("nm")}) or ""
    except Exception:
        return ""


OWN = "Свои бренды"
NO_PRINCIPAL = "Без принципала"


def principals_map() -> tuple[dict, list] | None:
    """бренд (нижний регистр) → принципал; порядок. None — у кабинета нет принципалов."""
    try:
        from routers import agents
        if not agents.enabled():
            return None
        import catalog_tree
        bmap, order = catalog_tree._principals()
        from config import CABINET_NAME
        own_name = CABINET_NAME or OWN
        bmap = {b: (OWN if v == own_name else v) for b, v in bmap.items()}
        order = [OWN if v == own_name else v for v in order]
        return bmap, order
    except Exception as e:
        _log.info("principals: %s", e)
        return None


def principal_of(it: dict, pm: dict) -> str:
    b = brand_of(it).strip().lower()
    return pm.get(b) or NO_PRINCIPAL


def filter_items(items: list, brand: str = "", principal: str = "") -> list:
    if brand:
        bl = brand.lower()
        items = [x for x in items if brand_of(x).lower() == bl]
    if principal:
        items = [x for x in items if x.get("principal") == principal]
    return items


def aggregate(items: list, n: int, name: str) -> dict:
    """Итог по набору элементов (для фильтра бренда в шапке)."""
    if not items:
        return {"sku": "__total__", "name": name, "sums": {}, "rev": 0, "profit_sum": 0,
                "series": {}}
    a = _brands([{**it, "brand": name} for it in items], n)[0]
    a["sku"] = "__total__"
    return a


TREE_LEVELS = ["Принципал", "Бренд", "Вид товара", "Модель"]


def _tree_paths(items: list) -> None:
    """Путь в дереве группировки, как в остальных отчётах (catalog_tree):
    принципал → бренд → вид товара → модель; пустые уровни пропущены.
    Пишется в it["tpath"] — список (подпись, уровень)."""
    if items and all("tpath" in it for it in items):
        return
    try:
        import catalog_tree
        paths = catalog_tree.build().get("paths") or {}
    except Exception as e:
        _log.info("rnp tree: %s", e)
        paths = {}
    for it in items:
        p = paths.get(str(it["sku"]).upper())
        rest = [(p[1], 1), (p[2], 2), (p[3], 3)] if p else [(brand_of(it) or "Без бренда", 1)]
        it["tpath"] = [(it.get("principal") or NO_PRINCIPAL, 0)] + [(x, l) for x, l in rest if x]


def tree_children(items: list, n: int, prefix: list) -> tuple[list, list, list]:
    """Дети узла prefix (список подписей). Цепочка из единственного узла
    проходится насквозь. → (фактический путь, узлы-агрегаты, артикулы)."""
    _tree_paths(items)
    prefix = list(prefix)
    L = len(prefix)
    sel = [it for it in items if [x for x, _ in it["tpath"][:L]] == prefix]
    while True:
        leaves = [it for it in sel if len(it["tpath"]) <= L]
        groups: dict = {}
        for it in sel:
            if len(it["tpath"]) > L:
                groups.setdefault(it["tpath"][L], []).append(it)
        if len(groups) == 1 and not leaves and len(sel) > 1:
            prefix.append(next(iter(groups))[0])
            L += 1
            continue
        break
    nodes = []
    for (lab, lvl), its in groups.items():
        if len(its) == 1 and lvl == 3:          # модель из одного артикула — сразу артикул
            leaves.append(its[0])
            continue
        a = _brands(its, n, key=lambda x, lab=lab: lab)[0]
        path = prefix + [lab]
        a.update(kind="node", sku="\u203a".join(path), name=lab, path=path,
                 level=TREE_LEVELS[lvl], lvl=lvl)
        nodes.append(a)
    return prefix, nodes, leaves


def _brands(items: list, n: int, key=None) -> list:
    agg: dict = {}
    for it in items:
        b = (key(it) if key else brand_of(it)) or "Без бренда"
        a = agg.get(b)
        if a is None:
            a = agg[b] = {"sku": b, "name": b, "brand": b, "nm": it["nm"], "mps": set(),
                          "cogs": None, "bo": {}, "rev": 0, "profit_sum": 0, "ads_sum": 0,
                          "count": 0, "sums": {}, "acc": {}}
        a["rev"] += it["rev"]; a["profit_sum"] += it["profit_sum"]; a["ads_sum"] += it["ads_sum"]
        a["count"] += 1; a["mps"].update(it["mps"])
        for k, v in it["sums"].items():
            a["sums"][k] = a["sums"].get(k, 0) + v
        for k, arr in it["series"].items():
            if k in ("price", "rating", "reviews"):
                continue
            t = a["acc"].setdefault(k, [None] * n)
            for i, v in enumerate(arr):
                if v == v:
                    t[i] = (t[i] or 0) + v
    out = []
    for a in agg.values():
        a["series"] = {k: _pack(v) for k, v in a.pop("acc").items()}
        a["mps"] = sorted(a["mps"])
        out.append(a)
    out.sort(key=lambda x: -x["rev"])
    return out
