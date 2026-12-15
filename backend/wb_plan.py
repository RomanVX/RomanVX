"""Планирование поставок WB: что и сколько везти, по артикулам и размерам.

С 2026 г. WB не раскрывает в API склады внутри России — остаток РФ приходит
одной строкой «Склад WB РФ». Поэтому план строится по тому, что WB отдаёт:
  • остаток по размерам и странам (stocks-report/wb-warehouses: chrtId, regionName);
  • заказы за 7/30 дней по размерам (statistics /supplier/orders: techSize);
  • спрос по федеральным округам (oblastOkrugName заказов);
  • поставки в пути (supplies-api: статусы 2/3/4/6 со свежей плановой датой).

Скорость продаж = 50% темпа последней недели + 50% темпа месяца (быстро ловит
рост и не дёргается от одного дня). «Везти» = скорость × цель (дней) − остаток −
в поставках.
"""
import asyncio
import logging
import math
import time
from datetime import datetime, timedelta

_log = logging.getLogger(__name__)

_SIZES_KEY = "wb_sizes2"
_SIZES_TTL = 6 * 3600
_sizes: dict = {"ts": 0.0, "map": {}}          # chrtId → {nm, art, size}
_supplies: dict = {"ts": 0.0, "rows": [], "error": ""}
_SUP_TTL = 30 * 60


async def _size_map() -> dict:
    """chrtId → {nm, art, size} из карточек (все размеры, не только первый)."""
    import snapshot
    import wb_client
    now = time.time()
    if _sizes["map"] and now - _sizes["ts"] < _SIZES_TTL:
        return _sizes["map"]
    if not _sizes["map"]:
        snap = await asyncio.to_thread(snapshot.load, _SIZES_KEY, None)
        if snap and snap.get("map"):
            _sizes.update(map=snap["map"], ts=float(snap.get("ts") or 0))
            if now - _sizes["ts"] < _SIZES_TTL:
                return _sizes["map"]
    out: dict = {}
    cursor = {"limit": 100}
    try:
        for _ in range(100):
            body = {"settings": {"cursor": cursor, "filter": {"withPhoto": -1}}}
            r = await wb_client._http().post(f"{wb_client.CONTENT_BASE}/content/v2/get/cards/list",
                                             headers=wb_client._headers(), json=body)
            if r.status_code == 429:
                await asyncio.sleep(6)
                continue
            if not r.is_success:
                _log.warning("wb_plan cards → %s %s", r.status_code, r.text[:150])
                break
            data = r.json() or {}
            cards = data.get("cards") or []
            for c in cards:
                art = str(c.get("vendorCode") or "").strip()
                subj = str(c.get("subjectName") or "").strip()
                for s in c.get("sizes") or []:
                    ch = s.get("chrtID")
                    if ch:
                        out[str(ch)] = {"nm": c.get("nmID"), "art": art, "subj": subj,
                                        "size": str(s.get("techSize") or s.get("wbSize") or "").strip()}
            cur = data.get("cursor") or {}
            if (cur.get("total") or 0) < cursor.get("limit", 100) or not cards:
                break
            cursor = {"limit": 100, "updatedAt": cur.get("updatedAt"), "nmID": cur.get("nmID")}
    except Exception as e:
        _log.warning("wb_plan size map: %s", e)
    if out:
        _sizes.update(map=out, ts=now)
        await asyncio.to_thread(snapshot.save, _SIZES_KEY, {"ts": now, "map": out})
    return _sizes["map"]


async def _supplies_in_way() -> dict:
    """{(art, size): шт} в незакрытых поставках с плановой датой не старше 14 дней."""
    import wb_client
    now = time.time()
    if now - _supplies["ts"] < _SUP_TTL:
        return _supplies
    rows: list = []
    err = ""
    try:
        base = "https://supplies-api.wildberries.ru/api/v1"
        r = await wb_client._http().post(f"{base}/supplies", params={"limit": 1000},
                                         headers=wb_client._headers(),
                                         json={"statusIDs": [2, 3, 4, 6]})
        if not r.is_success:
            raise RuntimeError(f"supplies {r.status_code}: {r.text[:120]}")
        cutoff = (datetime.now() - timedelta(days=14)).strftime("%Y-%m-%d")
        live = [s for s in (r.json() or [])
                if (s.get("supplyDate") or s.get("factDate") or "")[:10] >= cutoff]
        for s in live[:40]:
            sid = s.get("supplyID") or s.get("preorderID")
            pre = not s.get("supplyID")
            g = await wb_client._http().get(f"{base}/supplies/{sid}/goods",
                                            params={"limit": 1000, "isPreorderID": str(pre).lower()},
                                            headers=wb_client._headers())
            if g.status_code == 429:
                await asyncio.sleep(10)
                continue
            if not g.is_success:
                continue
            for it in g.json() or []:
                q = int(it.get("quantity") or 0) - int(it.get("readyForSaleQuantity") or 0)
                if q > 0:
                    rows.append({"supply": sid, "status": s.get("statusID"),
                                 "date": (s.get("supplyDate") or "")[:10],
                                 "art": str(it.get("vendorCode") or ""), "nm": it.get("nmID"),
                                 "size": str(it.get("techSize") or ""), "qty": q})
            await asyncio.sleep(1.2)
    except Exception as e:
        err = str(e)[:200]
        _log.warning("wb_plan supplies: %s", e)
    _supplies.update(ts=now, rows=rows, error=err)
    return _supplies


def _okrug(name: str) -> str:
    n = (name or "").replace(" федеральный округ", "").strip()
    return n or "не указан"


async def build(target_days: int = 30) -> dict:
    import cache
    import catalog as _cat
    target_days = max(7, min(120, int(target_days or 30)))
    now = datetime.utcnow()
    _, orders, stocks = await cache.get_raw_data(now - timedelta(days=31), now)
    sizes = await _size_map()
    sup = await _supplies_in_way()

    items: dict = {}           # art → {..., sizes: {size: {...}}}
    subj_of = {v.get("art"): v.get("subj", "") for v in sizes.values() if v.get("art")}

    def cell(art, size):
        a = items.setdefault(art, {"art": art, "nm": None, "sizes": {}})
        return a, a["sizes"].setdefault(size or "—", {
            "size": size or "—", "rf": 0, "abroad": {}, "to_client": 0, "from_client": 0,
            "o7": 0, "o30": 0, "in_supply": 0})

    # остатки
    for s in stocks:
        ch = s.get("chrtId")
        info = sizes.get(str(ch)) if ch else None
        art = (info or {}).get("art") or str(s.get("supplierArticle") or "").strip()
        if not art:
            continue
        a, c = cell(art, (info or {}).get("size", ""))
        a["nm"] = a["nm"] or s.get("nmId")
        q = int(s.get("quantity") or 0)
        region = s.get("regionName") or ("Россия" if "РФ" in (s.get("warehouseName") or "") else "")
        if region in ("Россия", ""):
            c["rf"] += q
        else:
            c["abroad"][region] = c["abroad"].get(region, 0) + q
        c["to_client"] += int(s.get("inWayToClient") or 0)
        c["from_client"] += int(s.get("inWayFromClient") or 0)

    # заказы
    d7 = (now - timedelta(days=7)).strftime("%Y-%m-%d")
    d30 = (now - timedelta(days=30)).strftime("%Y-%m-%d")
    okr_total: dict = {}
    okr_art: dict = {}
    country: dict = {}
    for o in orders:
        if o.get("isCancel"):
            continue
        d = str(o.get("date") or "")[:10]
        if d < d30:
            continue
        art = str(o.get("supplierArticle") or "").strip()
        if not art:
            continue
        a, c = cell(art, str(o.get("techSize") or "").strip())
        a["nm"] = a["nm"] or o.get("nmId")
        c["o30"] += 1
        if d >= d7:
            c["o7"] += 1
        ok = _okrug(o.get("oblastOkrugName"))
        okr_total[ok] = okr_total.get(ok, 0) + 1
        oa = okr_art.setdefault(art, {})
        oa[ok] = oa.get(ok, 0) + 1

    # поставки в пути
    for r in sup["rows"]:
        a, c = cell(r["art"], r["size"])
        c["in_supply"] += r["qty"]

    def calc(c):
        spd = 0.5 * c["o7"] / 7 + 0.5 * c["o30"] / 30
        stock = c["rf"] + sum(c["abroad"].values())
        c["stock"] = stock
        c["spd"] = round(spd, 2)
        c["days"] = 999 if spd <= 0 else int(stock / spd)
        c["need"] = max(0, math.ceil(spd * target_days - stock - c["in_supply"])) if spd > 0 else 0
        c["status"] = ("dead" if spd <= 0 and stock > 0 else
                       "red" if c["days"] < 14 else "yellow" if c["days"] < target_days else "green")
        return c

    out = []
    for art, a in items.items():
        szs = [calc(c) for c in a["sizes"].values()]
        szs = [c for c in szs if c["stock"] or c["o30"] or c["in_supply"] or c["to_client"]]
        if not szs:
            continue
        szs.sort(key=lambda c: (_size_order(c["size"]), c["size"]))
        tot = {k: sum(c[k] for c in szs) for k in ("rf", "to_client", "from_client", "o7", "o30", "in_supply", "stock", "need")}
        ab: dict = {}
        for c in szs:
            for k, v in c["abroad"].items():
                ab[k] = ab.get(k, 0) + v
        tot["abroad"] = ab
        spd = 0.5 * tot["o7"] / 7 + 0.5 * tot["o30"] / 30
        tot["spd"] = round(spd, 2)
        tot["days"] = 999 if spd <= 0 else int(tot["stock"] / spd)
        info = _cat.lookup(art) or {}
        okr = okr_art.get(art, {})
        out.append({"art": art, "nm": a["nm"], "name": info.get("name", ""),
                    "brand": info.get("brand", ""), "subject": subj_of.get(art, ""), **tot,
                    "red_sizes": sum(1 for c in szs if c["status"] == "red"),
                    "dead_sizes": sum(1 for c in szs if c["status"] == "dead"),
                    "okrugs": dict(sorted(okr.items(), key=lambda kv: -kv[1])),
                    "sizes": szs})
    out.sort(key=lambda x: (-x["need"], x["days"]))
    for x in out:
        for k, v in x["abroad"].items():
            country[k] = country.get(k, 0) + v
    totals = {k: sum(x[k] for x in out) for k in ("rf", "to_client", "from_client", "o7", "o30", "in_supply", "need")}
    totals["abroad"] = dict(sorted(country.items(), key=lambda kv: -kv[1]))
    totals["skus"] = len(out)
    totals["red"] = sum(1 for x in out if x["red_sizes"])
    return {"target_days": target_days, "totals": totals,
            "okrugs": dict(sorted(okr_total.items(), key=lambda kv: -kv[1])),
            "supplies": sup["rows"], "supplies_error": sup["error"],
            "items": out, "updated": datetime.now().strftime("%d.%m %H:%M"),
            "note": "WB не раскрывает склады внутри России: остаток РФ — одной цифрой."}


_SIZE_RANK = {s: i for i, s in enumerate(
    ["XXS", "XS", "S", "M", "L", "XL", "XXL", "2XL", "3XL", "XXXL", "4XL", "5XL", "ONE SIZE", "0"])}


def _size_order(s: str) -> int:
    s = (s or "").upper().strip()
    if s in _SIZE_RANK:
        return _SIZE_RANK[s]
    try:
        return 100 + int(float(s.split("-")[0].replace(",", ".")))
    except Exception:
        return 500
