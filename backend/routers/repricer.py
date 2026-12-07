"""Репрайсер: одна строка на товар, как «Стратегия по цене на сайте» Ozon,
плюс прибыль на штуку на каждой площадке при выбранной цене.

Цены покупателя площадки считают сами (Ozon — с соинвестом/баллами, WB — с
СПП), мы управляем только ценой продавца. Поэтому от целевой цены для
покупателя считаем нужную цену продавца по текущему соотношению «цена на
сайте / цена продавца» и уже от неё — прибыль.

Затраты на штуку (комиссия %, эквайринг %, логистика, хранение, штрафы,
реклама, себестоимость) — из калькулятора маржи (фактическая юнитка).

Важно: «Стратегия по цене на сайте» в кабинете Ozon сама двигает цены на
Ozon и WB (через ключ WB). Для товаров, которыми управляем здесь, её
переключатель в кабинете Ozon нужно выключить, иначе она перепишет цену.
"""
import asyncio
import logging

from fastapi import APIRouter, HTTPException, Request

_log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/repricer", tags=["repricer"])

PARAMS = ("comm_pct", "acq_pct", "logist", "storage", "other", "advert", "price0", "cogs", "qty_m", "qty_f")


# Репрайсер меняет цены в кабинетах площадок — только там, где это наше
# решение. Технолюкс и Аврора — только чтение, у них раздел выключен.
REPRICER_CABINETS = {"biomed"}


def enabled() -> bool:
    from config import CABINET
    return CABINET in REPRICER_CABINETS


def _owner(request: Request):
    if not enabled():
        raise HTTPException(404, "Репрайсер в этом кабинете выключен")
    import auth as _auth
    if (_auth._session_of(request) or {}).get("role") != "owner":
        raise HTTPException(403, "Только для владельца")


def _ratio(buyer, seller):
    try:
        return round(float(buyer) / float(seller), 4) if buyer and seller else None
    except (TypeError, ValueError, ZeroDivisionError):
        return None


@router.get("")
async def get_repricer(request: Request, refresh: bool = False):
    _owner(request)
    from routers import tools, pricelock
    import wb_client

    wb_m, oz_m, wb_live = await asyncio.gather(
        tools.get_margin(mp="WB", refresh=refresh),
        tools.get_margin(mp="OZON", refresh=refresh),
        wb_client.get_current_prices(),
        return_exceptions=True)
    wb_items = {str(i["sku"]).upper(): i for i in (wb_m.get("items") if isinstance(wb_m, dict) else []) or []}
    oz_items = {str(i["sku"]).upper(): i for i in (oz_m.get("items") if isinstance(oz_m, dict) else []) or []}
    wb_live = {k.upper(): v for k, v in (wb_live if isinstance(wb_live, dict) else {}).items()}
    locked = {str(i.get("art") or "").upper()
              for i in ((await asyncio.to_thread(pricelock._kv, {})).get("items") or [])}

    rows = []
    for sku in sorted(set(wb_items) | set(oz_items)):
        w, o = wb_items.get(sku), oz_items.get(sku)
        row = {"sku": sku, "name": (w or o or {}).get("name", ""), "locked": sku in locked,
               "brand": (w or {}).get("group") or (o or {}).get("group") or ""}
        if o:
            oz = o.get("oz") or {}
            row["oz"] = {**{k: o.get(k) for k in PARAMS},
                         "price": o.get("price_live") or o.get("price0"),
                         "old_price": oz.get("old_price"), "min_price": oz.get("min_price"),
                         "site": oz.get("marketing_price"),
                         "seller_eff": oz.get("seller_eff"),
                         "ratio": _ratio(oz.get("marketing_price"), o.get("price_live"))}
        if w:
            lv = wb_live.get(sku) or {}
            seller = lv.get("discounted") or w.get("price_live") or w.get("price0")
            site = w.get("buyer_live")
            ratio = _ratio(site, seller)
            if ratio is None and w.get("spp_live") is not None:
                ratio = round(1 - w["spp_live"] / 100, 4)
            if ratio is None and w.get("buyer0") and w.get("price0"):
                ratio = _ratio(w["buyer0"], w["price0"])
            row["wb"] = {**{k: w.get(k) for k in PARAMS},
                         "nm": lv.get("nmID") or w.get("nmId"),
                         "price": seller,                       # цена продавца после его скидки
                         "full": lv.get("price"), "discount": lv.get("discount"),
                         "site": round(seller * ratio) if ratio and seller else site,
                         "ratio": ratio}
        rows.append(row)
    await _add_without_sales(rows, wb_items, oz_items, wb_live, locked)
    rows.sort(key=lambda r: -((r.get("oz") or {}).get("qty_m") or 0) - ((r.get("wb") or {}).get("qty_m") or 0))
    return {"rows": rows,
            "fetched": {"wb": (wb_m or {}).get("fetched_at") if isinstance(wb_m, dict) else None,
                        "oz": (oz_m or {}).get("fetched_at") if isinstance(oz_m, dict) else None}}


def _median(vals):
    v = sorted(x for x in vals if x is not None)
    return v[len(v) // 2] if v else None


def _typical(items: dict, sku: str) -> dict:
    """Типовые затраты на штуку для товара без продаж: медиана по товарам той
    же склейки (группы каталога), иначе того же бренда, иначе всех."""
    import catalog as _cat
    me = _cat.lookup(sku)
    pools = [[i for k, i in items.items() if me.get("group") and _cat.lookup(k).get("group") == me["group"]],
             [i for k, i in items.items() if _cat.lookup(k).get("brand") == me.get("brand")],
             list(items.values())]
    pool = next((p for p in pools if p), [])
    return {k: _median([i.get(k) for i in pool]) for k in ("comm_pct", "acq_pct", "logist", "storage", "other")}


async def _add_without_sales(rows, wb_items, oz_items, wb_live, locked):
    """Товары каталога без продаж в окне юнитки — с живыми ценами и типовыми
    затратами по группе (реклама 0), чтобы ими тоже можно было управлять."""
    import catalog as _cat
    import cost_store
    from routers import tools
    oz_live = await tools._oz_live_prices()
    costs = {k.upper(): v for k, v in cost_store.get_costs().items()}
    by_sku = {r["sku"]: r for r in rows}
    for sku in sorted(k.upper() for k in _cat.CATALOG):
        lp, lw = oz_live.get(sku), wb_live.get(sku)
        need_oz = lp and lp.get("price") and sku not in oz_items
        need_wb = lw and lw.get("discounted") and sku not in wb_items
        if not need_oz and not need_wb:
            continue
        row = by_sku.get(sku)
        if not row:
            row = {"sku": sku, "name": _cat.lookup(sku).get("name", ""), "locked": sku in locked,
                   "brand": _cat.lookup(sku).get("brand", "")}
            rows.append(row)
            by_sku[sku] = row
        cogs = costs.get(sku, 0)
        if need_oz:
            t = _typical(oz_items, sku)
            comm = max([c for c in (lp.get("comm_fbo"), lp.get("comm_fbs")) if c is not None] or [t["comm_pct"] or 0])
            row["oz"] = {**t, "comm_pct": float(comm), "advert": 0, "price0": lp["price"], "cogs": cogs,
                         "qty_m": 0, "qty_f": None, "estimated": True,
                         "price": lp["price"], "old_price": lp.get("old_price"), "min_price": lp.get("min_price"),
                         "site": lp.get("marketing_price"), "seller_eff": lp.get("marketing_seller_price"),
                         "ratio": _ratio(lp.get("marketing_price"), lp["price"])}
        if need_wb:
            t = _typical(wb_items, sku)
            ratios = [i.get("spp_live") for i in wb_items.values() if i.get("spp_live") is not None]
            spp = _median(ratios)
            ratio = round(1 - spp / 100, 4) if spp is not None else None
            row["wb"] = {**t, "advert": 0, "price0": lw["discounted"], "cogs": cogs, "qty_m": 0, "qty_f": None,
                         "estimated": True, "nm": lw.get("nmID"), "price": lw["discounted"],
                         "full": lw.get("price"), "discount": lw.get("discount"),
                         "site": round(lw["discounted"] * ratio) if ratio else None, "ratio": ratio}


@router.post("/apply")
async def apply_price(request: Request, payload: dict):
    """{sku, oz: {price, min_price?}, wb: {price}} — wb.price это цена продавца
    после его скидки (до СПП); скидка продавца сохраняется текущей."""
    _owner(request)
    from routers import pricelock
    import ozon_client as oz
    import wb_client

    sku = str(payload.get("sku") or "").strip()
    if not sku:
        raise HTTPException(400, "Нет артикула")
    done, errors = [], []

    o = payload.get("oz") or {}
    if o.get("price"):
        price = int(round(float(o["price"])))
        min_price = int(round(float(o.get("min_price") or price)))
        if price < 50 or min_price > price:
            raise HTTPException(400, "Ozon: проверьте цену и ограничение")
        cur = (await oz._post("/v5/product/info/prices",
                              {"filter": {"offer_id": [sku], "visibility": "ALL"}, "limit": 1})).get("items") or []
        if not cur:
            errors.append("Ozon: товар не найден")
        else:
            old = int(round(float((cur[0].get("price") or {}).get("old_price") or 0)))
            if old and old <= price:
                old = 0
            r = await oz._post("/v1/product/import/prices", {"prices": [{
                "offer_id": sku, "price": str(price), "min_price": str(min_price),
                "old_price": str(old), "currency_code": "RUB",
                "auto_add_to_ozon_actions_list_enabled": "DISABLED"}]})
            res = (r.get("result") or [{}])[0]
            if res.get("updated"):
                done.append(f"Ozon {price} ₽ (мин. {min_price})")
            else:
                errors.append("Ozon: " + "; ".join(e.get("message", "") for e in res.get("errors") or []) or str(r)[:200])

    w = payload.get("wb") or {}
    if w.get("price"):
        target = int(round(float(w["price"])))
        live = {k.upper(): v for k, v in (await wb_client.get_current_prices()).items()}.get(sku.upper())
        if not live or not live.get("nmID"):
            errors.append("WB: товар не найден")
        else:
            disc = int(live.get("discount") or 0)
            full = int(round(target / (1 - disc / 100))) if disc < 100 else target
            resp = await wb_client._http().post(f"{wb_client.PRICES_BASE}/api/v2/upload/task",
                                                headers=wb_client._headers(),
                                                json={"data": [{"nmID": live["nmID"], "price": full, "discount": disc}]})
            if resp.is_success:
                done.append(f"WB {target} ₽ (до скидки {full} ₽, скидка {disc}%)")
                w["full"], w["disc"], w["nm"] = full, disc, live["nmID"]
            else:
                errors.append(f"WB: {resp.status_code} {resp.text[:200]}")

    # сторож цен: если товар зафиксирован — обновить фиксацию, иначе вернёт старую цену
    if done:
        try:
            import snapshot
            lock = await asyncio.to_thread(pricelock._kv, {})
            changed = False
            for it in lock.get("items") or []:
                if str(it.get("art") or "").upper() != sku.upper():
                    continue
                if o.get("price") and not any(e.startswith("Ozon") for e in errors):
                    it["oz_price"] = int(round(float(o["price"])))
                if w.get("full"):
                    it.update(wb_price=w["full"], wb_discount=w["disc"], wb_target=int(round(float(w["price"]))))
                changed = True
            if changed:
                await asyncio.to_thread(snapshot.save, pricelock._KEY, {**lock, "updated": pricelock._now()})
        except Exception as e:
            _log.warning("repricer pricelock sync: %s", e)
        login = (getattr(request.state, "user", None) or {}).get("login", "")
        await pricelock._journal(f"Репрайсер ({login}): {sku} — " + "; ".join(done), group=sku)
    if errors and not done:
        raise HTTPException(502, "; ".join(errors))
    return {"ok": True, "done": done, "errors": errors}
