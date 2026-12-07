"""Доп. колонки юнитки: остатки, дни до out-of-stock, статус рекламы Ozon.

GET /api/finance/unit_extras?mp=WB|OZON
  stocks: {АРТИКУЛ_UPPER: {fbo, fbs, total, per_day, days}}
    WB   — FBO: склады WB (stocks-report), FBS: склады продавца (marketplace API;
           склады, зеркалящие один сток (fbs_multi), считаются один раз — max).
    OZON — /v4/product/info/stocks: свободный остаток (present − reserved) FBO и FBS.
    Скорость — заказы за 14 полных дней (sales_daily: WB_ORDERS / Ozon),
    дни до OOS = остаток / заказов в день.
  ads (только OZON): {АРТИКУЛ_UPPER: {status: green|yellow|red, campaigns: [...]}}
    green — товар в работающей кампании (оплата за клик или продвижение в поиске
            с включённым товаром), yellow — только в остановленных/неактивных,
    red — ни в одной неархивной кампании.
Сборка в фоне, результат в kv `unit_extras_<MP>` (TTL 30 мин), до готовности
отдаётся прошлый снапшот. Только чтение маркетплейсов.
"""
import asyncio
import logging
import time as _time
from datetime import datetime, timedelta

from fastapi import APIRouter, Query

_log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/finance", tags=["finance"])

_TTL = 30 * 60
_VEL_DAYS = 14
_mem: dict = {}            # mp → (monotonic ts, data)
_building: set = set()
_bg: set = set()

_STATE_RU = {
    "CAMPAIGN_STATE_RUNNING": "работает",
    "CAMPAIGN_STATE_STOPPED": "остановлена",
    "CAMPAIGN_STATE_INACTIVE": "выключена",
    "CAMPAIGN_STATE_PLANNED": "запланирована",
    "CAMPAIGN_STATE_FINISHED": "завершена",
    "CAMPAIGN_STATE_MODERATION_DRAFT": "черновик",
    "CAMPAIGN_STATE_MODERATION_IN_PROGRESS": "на модерации",
    "CAMPAIGN_STATE_MODERATION_FAILED": "не прошла модерацию",
}


def _msk_today():
    return (datetime.utcnow() + timedelta(hours=3)).date()


def _keys(art) -> list[str]:
    """Ключи артикула для сопоставления с юниткой: как есть и каноничный (UPPER)."""
    import catalog as _cat
    a = str(art or "").strip()
    if not a:
        return []
    out = {a.upper()}
    try:
        out.add(str(_cat.canon(a)).upper())
    except Exception:
        pass
    return list(out)


def _velocity(platform: str) -> dict[str, float]:
    """Заказов в день за _VEL_DAYS полных дней по артикулу (UPPER-ключи)."""
    import db
    d1 = _msk_today() - timedelta(days=1)
    d0 = d1 - timedelta(days=_VEL_DAYS - 1)
    rows = db.fetchall("SELECT sku, SUM(qty) FROM sales_daily WHERE platform = ? "
                       "AND sale_date >= ? AND sale_date <= ? GROUP BY sku",
                       (platform, str(d0), str(d1)))
    out: dict[str, float] = {}
    for sku, q in rows:
        for k in _keys(sku):
            out[k] = out.get(k, 0.0) + float(q or 0) / _VEL_DAYS
    return out


def _put(stocks: dict, art, fbo: int = 0, fbs: int = 0) -> None:
    for k in _keys(art):
        s = stocks.setdefault(k, {"fbo": 0, "fbs": 0})
        s["fbo"] += fbo
        s["fbs"] += fbs


async def _wb_stocks() -> tuple[dict, list[str]]:
    import cache
    import wb_fbs
    warn: list[str] = []
    stocks: dict = {}
    now = datetime.utcnow()
    try:
        _, _, rows = await cache.get_raw_data(now - timedelta(days=28), now)
        for r in rows:
            art = r.get("supplierArticle") or r.get("nmId")
            q = int(r.get("quantity") or 0)
            if art and q:
                _put(stocks, art, fbo=q)
    except Exception as e:
        warn.append(f"остатки WB: {str(e)[:120]}")
    # FBS: склады продавца. Склады, на которые зеркалится один и тот же сток
    # (fbs_multi: источник + привязанные), — один физический остаток → max.
    try:
        whs = await wb_fbs.list_warehouses()
        cfg = wb_fbs._multi_load()
        mirrored = {int(x) for x in (cfg.get("linked") or []) if str(x).isdigit()}
        if cfg.get("source_wid"):
            mirrored.add(int(cfg["source_wid"]))
        if not cfg.get("enabled") and cfg.get("mode") != "mirror":
            mirrored = set()
        mir_max: dict[str, int] = {}
        for w in whs:
            wid = int(w.get("id") or 0)
            if not wid:
                continue
            res = await wb_fbs.get_stocks(wid)
            for art, q in ((res or {}).get("stocks") or {}).items():
                if not q:
                    continue
                if wid in mirrored:
                    mir_max[art] = max(mir_max.get(art, 0), int(q))
                else:
                    _put(stocks, art, fbs=int(q))
        for art, q in mir_max.items():
            _put(stocks, art, fbs=q)
    except Exception as e:
        warn.append(f"остатки FBS: {str(e)[:120]}")
    return stocks, warn


async def _oz_stocks() -> tuple[dict, list[str]]:
    import ozon_client as oz
    stocks: dict = {}
    cursor = ""
    try:
        for _ in range(50):
            body = {"filter": {"visibility": "ALL"}, "limit": 1000}
            if cursor:
                body["cursor"] = cursor
            data = await oz._post("/v4/product/info/stocks", body)
            items = data.get("items") or []
            for it in items:
                fbo = fbs = 0
                for x in it.get("stocks") or []:
                    free = max(int(x.get("present") or 0) - int(x.get("reserved") or 0), 0)
                    if (x.get("type") or "").lower() == "fbs":
                        fbs += free
                    else:
                        fbo += free
                if fbo or fbs:
                    _put(stocks, it.get("offer_id"), fbo=fbo, fbs=fbs)
            cursor = data.get("cursor") or ""
            if not cursor or not items:
                break
        return stocks, []
    except Exception as e:
        return stocks, [f"остатки Ozon: {str(e)[:120]}"]


async def _oz_ad_status() -> tuple[dict | None, list[str]]:
    """Артикул → статус рекламы и кампании (Ozon Performance)."""
    import ozon_client as oz
    import ozon_perf_client as pc
    if not pc.configured():
        return None, ["реклама Ozon: нет ключа Performance API"]
    warn: list[str] = []
    skus = await oz._get_all_skus()
    sku2off = {str(s["sku"]): s["offer_id"] for s in skus if s.get("sku")}
    by_art: dict[str, list[dict]] = {}

    def add(off, camp: dict):
        if not off:
            return
        by_art.setdefault(str(off).strip(), []).append(camp)

    camps = await pc.get_campaigns()
    for c in camps:
        typ, state = c.get("advObjectType"), c.get("state") or ""
        if state == "CAMPAIGN_STATE_ARCHIVED":
            continue
        cid = str(c.get("id") or "")
        if typ == "SKU":
            title = c.get("title") or f"Кампания {cid}"
            for page in range(1, 30):
                st, d = await pc.api_get(f"/api/client/campaign/{cid}/v2/products",
                                         {"page": page, "pageSize": 100})
                prods = (d or {}).get("products") if st == 200 and isinstance(d, dict) else None
                if prods is None:
                    warn.append(f"товары кампании {cid}: HTTP {st}")
                    break
                for p in prods:
                    add(sku2off.get(str(p.get("sku"))),
                        {"id": cid, "title": title, "type": "за клик",
                         "state": _STATE_RU.get(state, state.replace("CAMPAIGN_STATE_", "").lower()),
                         "on": state == "CAMPAIGN_STATE_RUNNING"})
                if len(prods) < 100:
                    break
                await asyncio.sleep(0.2)
        elif typ == "SEARCH_PROMO":
            title = c.get("title") or "Продвижение в поиске"
            for page in range(1, 50):
                st, d = await pc.api_post("/api/client/campaign/search_promo/v2/products",
                                          {"page": page, "pageSize": 100})
                prods = (d or {}).get("products") if st == 200 and isinstance(d, dict) else None
                if prods is None:
                    warn.append(f"продвижение в поиске: HTTP {st}")
                    break
                for p in prods:
                    on = bool(p.get("searchPromoStatus")) and state == "CAMPAIGN_STATE_RUNNING"
                    add(p.get("sourceSku") or sku2off.get(str(p.get("sku"))),
                        {"id": cid, "title": title, "type": "за заказ",
                         "state": "работает" if on else "товар выключен" if state == "CAMPAIGN_STATE_RUNNING"
                         else _STATE_RU.get(state, state), "on": on,
                         "bid": p.get("bid")})
                if len(prods) < 100:
                    break
                await asyncio.sleep(0.2)
    out: dict = {}
    for off, cl in by_art.items():
        cl.sort(key=lambda x: (not x["on"], x["title"]))
        rec = {"status": "green" if any(x["on"] for x in cl) else "yellow", "campaigns": cl}
        for k in _keys(off):
            out[k] = rec
    return out, warn


async def _build(mp: str) -> dict:
    warn: list[str] = []
    if mp == "OZON":
        (stocks, w1), (ads, w2) = await asyncio.gather(_oz_stocks(), _oz_ad_status())
        warn += w1 + w2
        vel = await asyncio.to_thread(_velocity, "Ozon")
    else:
        stocks, w1 = await _wb_stocks()
        warn += w1
        ads = None
        vel = await asyncio.to_thread(_velocity, "WB_ORDERS")
    for k in set(stocks) | set(vel):
        s = stocks.setdefault(k, {"fbo": 0, "fbs": 0})
        s["total"] = s["fbo"] + s["fbs"]
        pd = vel.get(k, 0.0)
        s["per_day"] = round(pd, 2)
        s["days"] = int(s["total"] / pd) if pd > 0 else None
    return {"mp": mp, "stocks": stocks, "ads": ads, "vel_days": _VEL_DAYS,
            "warnings": warn[:10], "built_at": datetime.utcnow().isoformat(timespec="seconds") + "Z"}


async def _build_bg(mp: str) -> None:
    import snapshot
    if mp in _building:
        return
    _building.add(mp)
    try:
        data = await _build(mp)
        _mem[mp] = (_time.monotonic(), data)
        await asyncio.to_thread(snapshot.save, f"unit_extras_{mp}", data)
    except Exception as e:
        _log.warning("unit_extras %s: %s", mp, e)
    finally:
        _building.discard(mp)


@router.get("/unit_extras")
async def unit_extras(mp: str = Query(default="WB"), refresh: bool = Query(default=False)):
    import snapshot
    mp = "OZON" if mp.upper() in ("OZON", "OZ") else "WB"
    ts, data = _mem.get(mp, (0.0, None))
    if data is None:
        data = await asyncio.to_thread(snapshot.load, f"unit_extras_{mp}", None)
        if data:
            _mem[mp] = (0.0, data)        # из БД — считаем устаревшим, обновим фоном
    stale = refresh or not data or _time.monotonic() - ts > _TTL
    if stale and mp not in _building:
        t = asyncio.create_task(_build_bg(mp))
        _bg.add(t)
        t.add_done_callback(_bg.discard)
    if not data:
        return {"mp": mp, "building": True, "stocks": {}, "ads": None}
    return {**data, "building": mp in _building}
