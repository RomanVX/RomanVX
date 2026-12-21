"""Недельный расчёт для 1С по принципалам (WB) — файл бухгалтерии Технолюкса 1 в 1.

Колонки — юрлица: свой кабинет, принципалы (по реестру брендов «Принципалы»),
НЕ РАСПРЕДЕЛЕНО. Строки — из еженедельного отчёта WB (основной отчёт и
«выкуп» — продажи за рубеж), реклама — списания по кампаниям (/adv/v1/upd),
разнесённые по юрлицу через бренды артикулов кампании.

Данные недели качаются один раз (finance-api: 1 запрос в минуту) и хранятся
в onec_week; разметка удержаний (WB Медиа, прочие) — onec_adj.
"""
import asyncio
import io
import json
import logging
from datetime import date, datetime, timedelta

import db

_log = logging.getLogger("onec")

FIELDS = ["rrdId", "reportId", "reportType", "nmId", "brandName", "docTypeName", "sellerOperName", "quantity",
          "retailPriceWithDisc", "retailAmount", "forPay", "ppvzReward", "acquiringFee", "vw", "vwNds",
          "deliveryService", "paidStorage", "paidAcceptance", "penalty", "cashbackAmount",
          "cashbackCommissionChange", "deduction", "additionalPayment", "rebillLogisticCost", "srid", "vendorCode"]
_PAGE = 10_000
LOG_OP = "Возмещение издержек по перемещению и операционной обработке товара"
METRICS = ("sales", "returns", "pr", "ah", "pvz", "acq", "vw", "dlv", "stor", "acc", "pen", "penret",
           "cb", "cbret", "loy", "ded", "addp")
NONE_KEY = "none"
_state: dict = {"loading": None, "error": "", "progress": ""}
_inited = False


def _init():
    global _inited
    if _inited:
        return
    db.execute("CREATE TABLE IF NOT EXISTS onec_week (pfrom TEXT, pto TEXT, data TEXT, ads TEXT, "
               "loaded_at TEXT, PRIMARY KEY (pfrom, pto))")
    db.execute("CREATE TABLE IF NOT EXISTS onec_adj (pfrom TEXT, pto TEXT, srid TEXT, kind TEXT, "
               "entity TEXT, PRIMARY KEY (pfrom, pto, srid))")
    # юрлицо своего кабинета для шапки файла (ключ own_legal)
    db.execute("CREATE TABLE IF NOT EXISTS onec_settings (key TEXT PRIMARY KEY, value TEXT)")
    _inited = True


def _f(v) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


# ── Отчёт WB ──────────────────────────────────────────────────────────────────

def _aggregate(rows: list, acc: dict) -> None:
    """Строки отчёта → суммы по (тип отчёта, бренд). Определения — лист «Откуда цифры»."""
    for r in rows:
        rt = str(r.get("reportType") or 1)
        brand = (r.get("brandName") or "").strip()
        a = acc["agg"].setdefault(rt, {}).setdefault(brand, {k: 0.0 for k in METRICS})
        acc["nrows"][brand] = acc["nrows"].get(brand, 0) + 1
        rid = r.get("reportId")
        if rid:
            acc["reports"][str(rid)] = rt
        doc, op = r.get("docTypeName") or "", r.get("sellerOperName") or ""
        ret = doc == "Возврат" or "сторно" in doc.lower()
        s = -1.0 if ret else 1.0
        if doc == "Продажа" and op == "Продажа":
            a["sales"] += _f(r.get("retailPriceWithDisc")) * _f(r.get("quantity"))
        if ret and op == "Возврат":
            a["returns"] += _f(r.get("retailPriceWithDisc")) * _f(r.get("quantity"))
        a["pr"] += s * _f(r.get("retailAmount"))
        # строки товаров для «Отчёта комитенту» 1С: артикул продавца × продажи/возвраты;
        # сумма — Пр (основной отчёт) или «К перечислению» (выкуп), количество — только из продаж/возвратов
        vc = (r.get("vendorCode") or "").strip()
        val = s * _f(r.get("retailAmount") if rt == "1" else r.get("forPay"))
        q = s * _f(r.get("quantity")) if op in ("Продажа", "Возврат") else 0.0
        if val or q:
            g = acc["goods"].setdefault(rt, {}).setdefault(brand, {}).setdefault(vc, [0.0, 0.0, 0.0, 0.0, []])
            i = 2 if ret else 0
            g[i] += q
            g[i + 1] += val
            nm = r.get("nmId")
            if nm and nm not in g[4]:
                g[4].append(nm)
        a["ah"] += s * _f(r.get("forPay"))
        a["pvz"] += s * _f(r.get("ppvzReward"))
        a["acq"] += s * _f(r.get("acquiringFee"))
        if op != LOG_OP:
            a["vw"] += s * (_f(r.get("vw")) + _f(r.get("vwNds")))
        a["dlv"] += _f(r.get("deliveryService"))
        a["stor"] += _f(r.get("paidStorage"))
        a["acc"] += _f(r.get("paidAcceptance"))
        p = _f(r.get("penalty"))
        a["pen"] += max(p, 0.0)
        a["penret"] += max(-p, 0.0)
        cb = _f(r.get("cashbackAmount"))
        a["cb"] += max(cb, 0.0)
        a["cbret"] += max(-cb, 0.0)
        a["loy"] += _f(r.get("cashbackCommissionChange"))
        a["addp"] += _f(r.get("additionalPayment"))
        acc["rebill"] += _f(r.get("rebillLogisticCost"))
        d = _f(r.get("deduction"))
        if d:
            # удержания приходят строками без бренда; каждая размечается отдельно
            acc["deductions"].append({"srid": str(r.get("srid") or r.get("rrdId")), "amount": round(d, 2),
                                      "brand": brand, "report": str(rid or "")})


async def fetch_week(pfrom: str, pto: str) -> dict:
    import wb_finance_client as wfc
    url = f"{wfc.FINANCE_BASE}/api/finance/v1/sales-reports/detailed"
    acc = {"agg": {}, "nrows": {}, "reports": {}, "deductions": [], "rebill": 0.0, "goods": {}}
    rrd, total = 0, 0
    while True:
        resp = await wfc._finance_post(url, {"dateFrom": pfrom, "dateTo": pto, "limit": _PAGE, "rrdId": rrd,
                                             "period": "weekly", "fields": FIELDS}, timeout=180)
        if resp.status_code == 204:
            break
        if not resp.is_success:
            raise RuntimeError(f"WB {resp.status_code}: {resp.text[:200]}")
        page = await asyncio.to_thread(json.loads, resp.text)
        del resp
        if not isinstance(page, list) or not page:
            break
        await asyncio.to_thread(_aggregate, page, acc)
        total += len(page)
        rrd = page[-1].get("rrdId") or 0
        _state["progress"] = f"{pfrom}…{pto}: {total} строк"
        if len(page) < _PAGE or not rrd:
            break
    acc["total_rows"] = total
    return acc


# ── Реклама по кампаниям ─────────────────────────────────────────────────────

def _nm_brands(pfrom: str, pto: str) -> dict:
    out = {int(nm): b for nm, b in db.fetchall("SELECT nm_id, brand FROM ag_wb_nm WHERE brand <> ''")}
    try:
        import catalog
        for nm, art in (catalog.WB_ID_TO_ART or {}).items():
            b = (catalog.CATALOG.get(art) or {}).get("brand")
            if b and int(nm) not in out:
                out[int(nm)] = b
    except Exception:
        pass
    return out


async def fetch_ads(pfrom: str, pto: str) -> dict:
    """Списания за рекламу (/adv/v1/upd) с запасом вокруг недели + бренды артикулов кампаний.
    Какие списания WB включил в «Удержание» недели, подбирается в compute() по сумме."""
    import advert_client as ac
    d0 = date.fromisoformat(pfrom) - timedelta(days=21)
    d1 = date.fromisoformat(pto) + timedelta(days=7)
    recs: list = []
    cur = d0
    while cur <= d1:
        end = min(cur + timedelta(days=30), d1)
        data = await ac._get("/adv/v1/upd", {"from": cur.isoformat(), "to": end.isoformat()})
        recs += data if isinstance(data, list) else []
        cur = end + timedelta(days=1)
        await asyncio.sleep(1)
    out, ids = [], set()
    for r in recs:
        aid = int(r.get("advertId") or 0)
        ids.add(aid)
        out.append({"a": aid, "n": str(r.get("updNum") or ""), "t": str(r.get("updTime") or "")[:19],
                    "s": round(_f(r.get("updSum")), 2), "p": str(r.get("paymentType") or ""),
                    "c": r.get("campName") or ""})
    ids.discard(0)
    meta = await ac.get_campaigns_meta(sorted(ids)) if ids else {}
    nmb = await asyncio.to_thread(_nm_brands, pfrom, pto)
    camps = {}
    for aid in ids:
        br: dict = {}
        for nm in (meta.get(aid) or {}).get("nms") or []:
            b = nmb.get(int(nm), "")
            br[b] = br.get(b, 0) + 1
        camps[str(aid)] = {"name": (meta.get(aid) or {}).get("name") or "", "brands": br}
    return {"records": out, "camps": camps, "loaded_at": datetime.utcnow().isoformat(timespec="seconds")}


def _ads_match(ads: dict, pfrom: str, targets: list) -> tuple[dict, dict]:
    """Реклама недели = УПД ВБ Продвижение, сумма которого равна строке «Удержание» отчёта
    (списания с баланса, сгруппированные по номеру УПД; период УПД — неделя по 16:54 воскресенья).
    → ({advertId: сумма}, описание УПД)."""
    import itertools
    recs = [r for r in ads.get("records") or [] if r.get("n")]
    if not recs:
        return {}, {}
    upd: dict = {}
    for r in recs:
        u = upd.setdefault(r["n"], {"sum": 0.0, "t0": "9", "t1": "0"})
        u["sum"] += r["s"]
        u["t0"] = min(u["t0"], r["t"])
        u["t1"] = max(u["t1"], r["t"])
    nums = sorted(upd, key=lambda n: upd[n]["t0"])
    for k in (1, 2, 3):
        for combo in itertools.combinations(nums, k):
            tot = round(sum(upd[n]["sum"] for n in combo), 2)
            for t in targets:
                if abs(tot - t) < 1.0:
                    by: dict = {}
                    for r in recs:
                        if r["n"] in combo:
                            by[str(r["a"])] = by.get(str(r["a"]), 0.0) + r["s"]
                    return by, {"upd": list(combo), "from": min(upd[n]["t0"] for n in combo)[:16],
                                "to": max(upd[n]["t1"] for n in combo)[:16], "sum": tot}
    return {}, {}


def _is_cash(pt: str) -> bool:
    """В отчёте WB «Удержанием» проходит то, что списано с баланса продаж."""
    return "баланс" in (pt or "").lower()


# ── Загрузка и хранение ──────────────────────────────────────────────────────

async def load(pfrom: str, pto: str) -> None:
    if _state["loading"]:
        raise RuntimeError("Уже загружается неделя " + _state["loading"])
    _state.update(loading=f"{pfrom}…{pto}", error="", progress="")
    try:
        await asyncio.to_thread(_init)
        import heavy
        data = await heavy.guard(fetch_week(pfrom, pto), name=f"onec {pfrom}")
        try:
            ads = await fetch_ads(pfrom, pto)
        except Exception as e:
            _log.warning("onec ads %s: %s", pfrom, e)
            ads = {"campaigns": [], "error": str(e)[:200]}

        def _save():
            db.execute("DELETE FROM onec_week WHERE pfrom = ? AND pto = ?", (pfrom, pto))
            db.execute("INSERT INTO onec_week (pfrom, pto, data, ads, loaded_at) VALUES (?,?,?,?,?)",
                       (pfrom, pto, json.dumps(data, ensure_ascii=False), json.dumps(ads, ensure_ascii=False),
                        datetime.utcnow().isoformat(timespec="seconds")))
        await asyncio.to_thread(_save)
    except Exception as e:
        _state["error"] = str(e)[:300]
        _log.warning("onec load %s: %s", pfrom, e)
    finally:
        _state.update(loading=None, progress="")


def _stored(pfrom: str, pto: str):
    _init()
    r = db.fetchone("SELECT data, ads, loaded_at FROM onec_week WHERE pfrom = ? AND pto = ?", (pfrom, pto))
    if not r:
        return None
    return json.loads(r[0]), json.loads(r[1] or "{}"), r[2]


def _adj(pfrom: str, pto: str) -> dict:
    _init()
    return {s: {"kind": k, "entity": e} for s, k, e in
            db.fetchall("SELECT srid, kind, entity FROM onec_adj WHERE pfrom = ? AND pto = ?", (pfrom, pto))}


def set_adj(pfrom: str, pto: str, srid: str, kind: str, entity: str) -> None:
    _init()
    db.execute("DELETE FROM onec_adj WHERE pfrom = ? AND pto = ? AND srid = ?", (pfrom, pto, srid))
    if kind:
        db.execute("INSERT INTO onec_adj (pfrom, pto, srid, kind, entity) VALUES (?,?,?,?,?)",
                   (pfrom, pto, srid, kind, entity or ""))


# ── Расчёт ───────────────────────────────────────────────────────────────────

def _entities():
    """[(ключ, юрлицо, ставка)], отображение бренд → ключ."""
    from routers import agents
    agents._init()
    bmap, own = agents._brand_map()
    ags = {a["id"]: a for a in agents._agents()}
    from config import CABINET_NAME
    _init()
    row = db.fetchone("SELECT value FROM onec_settings WHERE key = 'own_legal'")
    own_name = (row[0] if row else "") or CABINET_NAME or "Свой кабинет"
    ents = {"own": (own_name, None)}
    for aid, a in ags.items():
        legal = (a.get("legal") or "").strip() or a["name"]     # «Юрлицо» из раздела «Принципалы»
        ents[str(aid)] = (legal, a.get("rate"))
    low = {b.lower(): str(aid) for b, aid in bmap.items() if b}
    for b in own:
        low.setdefault(b.lower(), "own")
    low[""] = "own"          # строки без бренда (штрафы, удержания кабинета) — на свой кабинет

    def ent_of(brand: str) -> str:
        return low.get((brand or "").strip().lower(), NONE_KEY)
    reg: dict = {}
    for b, aid in bmap.items():
        if b:
            reg.setdefault(str(aid), []).append(b)
    ent_of.registry = reg
    return ents, ent_of


def _ads_days(ads: dict) -> dict:
    """Списания по дням и видам оплаты — для проверки, какие из них вошли в отчёт."""
    out: dict = {}
    for r in ads.get("records") or []:
        d = out.setdefault(r["t"][:10], {})
        d[r["p"]] = round(d.get(r["p"], 0.0) + r["s"], 2)
    return dict(sorted(out.items()))


def promo_ded_raw(ded_list: list) -> float:
    return sum(d["amount"] for d in ded_list if d["kind"] == "promo")


def compute(pfrom: str, pto: str) -> dict:
    st = _stored(pfrom, pto)
    if not st:
        raise LookupError("Неделя не загружена")
    data, ads, loaded_at = st
    ents, ent_of = _entities()
    adj = _adj(pfrom, pto)
    M = {}               # (тип отчёта, ключ юрлица) → метрики
    brands_rows: dict = {}
    for rt, by_brand in data["agg"].items():
        for brand, m in by_brand.items():
            k = ent_of(brand)
            t = M.setdefault((rt, k), {x: 0.0 for x in METRICS})
            for x in METRICS:
                if x != "ded":
                    t[x] += m.get(x, 0.0)
            if brand not in brands_rows.setdefault(k, {}):
                brands_rows[k][brand] = data["nrows"].get(brand, 0)
    # реклама по кампаниям → юрлица: окно списаний, равное строке «Удержание» отчёта
    targets = [d["amount"] for d in data.get("deductions") or [] if d["amount"] > 0
               and (adj.get(d["srid"]) or {}).get("kind") in (None, "promo")]
    by_camp, window = _ads_match(ads, pfrom, targets)
    promo_by: dict = {}
    mixed, unmapped = [], []
    promo_total = 0.0
    for aid, amt in by_camp.items():
        if not amt:
            continue
        promo_total += amt
        c = (ads.get("camps") or {}).get(aid) or {"name": "", "brands": {}}
        shares: dict = {}
        for b, n in (c.get("brands") or {}).items():
            k = ent_of(b) if b else NONE_KEY
            shares[k] = shares.get(k, 0) + n
        if not shares:
            shares = {NONE_KEY: 1}
            unmapped.append({"id": aid, "name": c.get("name") or ""})
        if len(shares) > 1:
            mixed.append({"id": aid, "name": c.get("name") or "", "sum": round(amt, 2), "shares": shares})
        tot = sum(shares.values())
        for k, n in shares.items():
            promo_by[k] = promo_by.get(k, 0.0) + amt * n / tot
    # удержания: строка, равная списаниям по кампаниям, — реклама WB Продвижение; остальные — по разметке
    ded_list = []
    hold_by, media_by = {}, {}
    promo_row_found = False
    for d in data.get("deductions") or []:
        a = adj.get(d["srid"]) or {}
        kind = a.get("kind")
        if not kind:
            if not promo_row_found and promo_total and abs(d["amount"] - promo_total) < 1.0:
                kind = "promo"
                promo_row_found = True
            else:
                kind = "hold"
        ent = a.get("entity") or ("own" if kind != "media" else "")
        if d["amount"] < 0:
            kind = "addp" if kind == "hold" else kind
        ded_list.append({**d, "kind": kind, "entity": ent, "auto": not a})
        if kind == "media" and ent:
            media_by[ent] = media_by.get(ent, 0.0) + d["amount"]
        elif kind == "hold":
            k = ent or "own"
            hold_by[k] = hold_by.get(k, 0.0) + d["amount"]
        elif kind == "addp":
            M.setdefault(("1", ent or "own"), {x: 0.0 for x in METRICS})["addp"] += -d["amount"]
    # реклама WB Продвижение по юрлицам — в сумме строки удержания отчёта
    if promo_total:
        scale = promo_ded_raw(ded_list) / promo_total
        promo_by = {k: v * scale for k, v in promo_by.items()}
    for k, v in hold_by.items():
        M.setdefault(("1", k), {x: 0.0 for x in METRICS})["ded"] += v
    promo_ded = sum(d["amount"] for d in ded_list if d["kind"] == "promo")
    keys = ["own"] + sorted([k for k in ents if k != "own"], key=lambda k: ents[k][0].lower())
    cols = []
    for k in keys + [NONE_KEY]:
        m1 = M.get(("1", k)); m2 = M.get(("2", k))
        promo = round(promo_by.get(k, 0.0), 2)
        media = round(media_by.get(k, 0.0), 2)
        has = any(abs(v) > 0.004 for m in (m1, m2) if m for v in m.values()) or promo or media
        if not has and k != "own":
            continue
        name = "НЕ РАСПРЕДЕЛЕНО" if k == NONE_KEY else ents[k][0]
        rate = None if k in ("own", NONE_KEY) else ents[k][1]
        br = [b for b, _ in sorted((brands_rows.get(k) or {}).items(), key=lambda x: -x[1]) if b]
        if not br:          # продаж за неделю нет — бренды из реестра
            br = getattr(ent_of, "registry", {}).get(k, [])
        cols.append({"key": k, "name": name, "rate": rate,
                     "brands": ", ".join(br),
                     "m": {x: round((m1 or {}).get(x, 0.0), 2) for x in METRICS},
                     "b": {x: round((m2 or {}).get(x, 0.0), 2) for x in ("sales", "returns", "ah")},
                     "promo": promo, "media": media})
    main_ids = sorted(r for r, t in data["reports"].items() if t == "1")
    return {"pfrom": pfrom, "pto": pto, "loaded_at": loaded_at, "reports": main_ids,
            "rebill": round(data.get("rebill", 0.0), 2), "cols": cols, "deductions": ded_list,
            "promo_total": round(promo_total, 2), "promo_ded": round(promo_ded, 2),
            "mixed": mixed, "unmapped": unmapped, "ads_window": window, "ads_days": _ads_days(ads),
            "ads_error": ads.get("error", ""), "entities": [{"key": k, "name": ents[k][0]} for k in keys]}


def col_totals(c: dict) -> dict:
    """Итоги юрлица: AH с выкупом, реклама, база, наше вознаграждение, к перечислению."""
    m = c["m"]
    ah_total = round(m["ah"] + c["b"]["ah"], 2)
    ads = round(c["promo"] + c["media"], 2)
    other = (m["dlv"] + m["stor"] + m["acc"] + m["pen"] - m["penret"] + m["cb"] - m["cbret"] + m["loy"]
             + m["ded"] - m["addp"])
    base = round(ah_total - other - ads, 2)
    fee = round(max(0.0, base) * c["rate"], 2) if c["rate"] else None
    payout = round(base - fee, 2) if fee is not None else None
    return {"ah_total": ah_total, "ads": ads, "base": base, "fee": fee, "payout": payout}


# ── Выгрузка для «Отчёта комитенту» 1С ────────────────────────────────────────

# строки вкладки «Вознаграждения и удержания WB»: (код, название, метрика или реклама, с НДС)
WB_LINES = [
    ("pvz", "Возмещение за выдачу и возврат товаров на ПВЗ", "pvz", False),
    ("acq", "Компенсация платёжных услуг / комиссия за интеграцию платёжных сервисов", "acq", False),
    ("vw", "Вознаграждение Вайлдберриз (ВВ) с НДС", "vw", True),
    ("dlv", "Услуги по доставке товара покупателю", "dlv", False),
    ("stor", "Хранение", "stor", False),
    ("acc", "Услуга по обработке товара", "acc", False),
    ("pen", "Штраф (за вычетом возвратов штрафов)", "pen-penret", False),
    ("cb", "Баллы за отзывы (за вычетом возврата баллов)", "cb-cbret", False),
    ("loy", "Стоимость участия в программе лояльности", "loy", True),
    ("ded", "Удержание", "ded", False),
    ("addp", "Доплаты и компенсации (+)", "addp", False),
    ("promo", "ВБ Продвижение (реклама по УПД)", "promo", True),
    ("media", "WB Медиа (реклама по УПД)", "media", True),
]
_KIND = {(1, 0): "sale", (1, 2): "return", (2, 0): "vykup", (2, 2): "vykup_return"}


def _vat_rate() -> float:
    _init()
    r = db.fetchone("SELECT value FROM onec_settings WHERE key = 'vat'")
    try:
        return float(r[0]) if r and r[0] else 22.0
    except ValueError:
        return 22.0


def _vat(x: float, rate: float) -> float:
    return round(x * rate / (100 + rate), 2)


def _spread(total: float, weights: list) -> list:
    """Распределить сумму по строкам пропорционально весам, копейки — на самую крупную строку."""
    w = sum(weights)
    if not weights or not w:
        return [0.0] * len(weights)
    out = [round(total * x / w, 2) for x in weights]
    i = max(range(len(weights)), key=lambda j: abs(weights[j]))
    out[i] = round(out[i] + round(total - sum(out), 2), 2)
    return out


def export(pfrom: str, pto: str) -> dict:
    """Неделя для загрузки в 1С: по каждому принципалу — товары по артикулам, удержания WB, вознаграждение."""
    res = compute(pfrom, pto)
    data = _stored(pfrom, pto)[0]
    if "goods" not in data:
        raise LookupError("Неделя загружена до появления строк товаров — нажмите «Обновить из WB»")
    ents, ent_of = _entities()
    from routers import agents
    inn = {str(a["id"]): a.get("inn") or "" for a in agents._agents()}
    vat = _vat_rate()
    goods: dict = {}         # ключ юрлица → (артикул, тип отчёта, возврат) → [кол-во, сумма, nm]
    for rt, by_brand in data["goods"].items():
        for brand, arts in by_brand.items():
            k = ent_of(brand)
            for vc, g in arts.items():
                for i in (0, 2):
                    if not g[i] and abs(g[i + 1]) < 0.005:
                        continue
                    t = goods.setdefault(k, {}).setdefault((vc, int(rt), i), [0.0, 0.0, []])
                    t[0] += g[i]
                    t[1] += g[i + 1]
                    t[2] += [n for n in g[4] if n not in t[2]]
    out, warnings = [], []
    for c in res["cols"]:
        if c["key"] == NONE_KEY:
            warnings.append("Есть бренды без принципала («НЕ РАСПРЕДЕЛЕНО») — разнесите их в реестре брендов")
            continue
        if c["key"] == "own":
            continue
        tot = col_totals(c)
        rows = sorted(goods.get(c["key"], {}).items(), key=lambda x: (x[0][1], x[0][0].lower(), x[0][2]))
        lines = [{"article": vc, "kind": _KIND[(rt, i)], "qty": round(v[0], 3), "sum": round(v[1], 2),
                  "nm": sorted(v[2])} for (vc, rt, i), v in rows]
        fee = tot["fee"] or 0.0
        wts = [ln["sum"] for ln in lines]
        for ln, f, fv in zip(lines, _spread(fee, wts), _spread(_vat(fee, vat), wts)):
            ln["fee"] = f
            ln["fee_vat"] = fv
        m = c["m"]
        wb = []
        for code, name, src, with_vat in WB_LINES:
            if src in ("promo", "media"):
                x = c[src]
            elif "-" in src:          # в 1С одной строкой, как в ТЛТЛ-000081: баллы 24 600 − 24 550 = 50
                a_, b_ = src.split("-")
                x = m[a_] - m[b_]
            else:
                x = m[src]
            if abs(x) < 0.005:
                continue
            wb.append({"code": code, "name": name, "sum": round(x, 2), "vat_rate": vat if with_vat else None,
                       "vat": _vat(x, vat) if with_vat else 0.0})
        w = []
        if not inn.get(c["key"]):
            w.append("Нет ИНН в карточке принципала — 1С не найдёт контрагента")
        if c["rate"] is None:
            w.append("Нет ставки вознаграждения")
        if [ln for ln in lines if not ln["article"]]:
            w.append("Есть строки без артикула продавца")
        out.append({"key": c["key"], "name": c["name"], "inn": inn.get(c["key"], ""), "brands": c["brands"],
                    "rate": c["rate"], "goods": lines, "goods_total": round(sum(ln["sum"] for ln in lines), 2),
                    "wb": wb, "fee": round(fee, 2), "fee_vat": _vat(fee, vat), "vat_rate": vat,
                    "base": tot["base"], "payout": tot["payout"], "warnings": w})
    return {"pfrom": pfrom, "pto": pto, "week": date.fromisoformat(pfrom).isocalendar()[1],
            "reports": res["reports"], "loaded_at": res["loaded_at"], "ads_window": res["ads_window"],
            "principals": out, "warnings": warnings}


# ── Файл ─────────────────────────────────────────────────────────────────────

LABELS = {5: 'Продажи и возвраты', 6: 'Продажи до СПП', 7: 'Возвраты до СПП', 8: 'Продажи минус возвраты до СПП', 9: 'Вайлдберриз реализовал Товар (Пр)', 10: 'AH: К перечислению Продавцу за реализованный Товар (контроль)', 11: 'AH выкупов: К перечислению Продавцу — продажи за рубеж (отчёт «выкуп», из API)', 12: 'Сумма AH: основной отчёт + выкупы', 13: 'Сумма AH минус вычеты, начисления и реклама по УПД', 14: 'Наше вознаграждение, %', 15: 'Наше вознаграждение, ₽', 16: 'К перечислению партнёру, ₽', 18: 'Комиссии', 19: 'Возмещение за выдачу и возврат товаров на ПВЗ', 20: 'Компенсация платёжных услуг/Комиссия за интеграцию платёжных сервисов', 21: 'Вознаграждение Вайлдберриз (ВВ) без НДС и НДС с ВВ', 22: 'Округления WB и начисления без Пр (в «К перечислению»)', 24: 'Вычеты и начисления после «К перечислению» (AH)', 25: 'Доставка', 26: 'Хранение', 27: 'Услуга по обработке Товара', 28: 'Штраф', 29: 'Возврат / корректировка штрафов (+)', 30: 'Баллы за отзывы', 31: 'Возврат баллов за отзывы (+)', 32: 'Баллы за отзывы за вычетом возврата баллов', 33: 'Стоимость участия в программе лояльности', 34: 'Удержание', 35: 'Доплаты и компенсации (+)', 37: 'Реклама по выставленным УПД', 38: 'Реклама по УПД, с НДС', 39: 'в т. ч. WB Медиа', 40: 'в т. ч. WB Продвижение', 41: 'ДРР / продажи минус возвраты до СПП', 42: 'Всего расходов WB', 43: 'Расходы / продажи до СПП', 44: 'К перечислению от WB', 45: 'WB: объявлено к оплате', 46: 'Разница с WB', 47: 'Сверка обязательства WB', 49: 'Сверка с таблицей партнёра: с выкупом (продажи за рубеж)', 50: 'Выкуп: продажи до СПП', 51: 'Выкуп: возвраты до СПП', 52: 'Выкуп: AH (к перечислению)', 53: 'Продажи до СПП с выкупом — как у партнёра', 54: 'Возвраты до СПП с выкупом — как у партнёра', 55: 'Итог AH с выкупом — как у партнёра', 56: 'К перечислению от WB с выкупом — как у партнёра'}

OTKUDA = [
    ('Строка', 'Как считается (колонки еженедельного отчёта WB)'),
    ('Продажи до СПП', '«Цена розничная с учетом согласованной скидки» строк «Продажа» (не возврат)'),
    ('Возвраты до СПП', '«Цена розничная с учетом согласованной скидки» строк «Продажа»/«Возврат» с «Тип документа» или обоснованием «Возврат»'),
    ('Продажи минус возвраты до СПП', 'Продажи до СПП − Возвраты до СПП'),
    ('Вайлдберриз реализовал Товар (Пр)', '«Вайлдберриз реализовал Товар (Пр)», все строки; возврат и сторно — с минусом'),
    ('AH: К перечислению Продавцу за реализованный Товар (контроль)', '«К перечислению Продавцу за реализованный Товар» (колонка AH в Excel WB), все строки; возврат и сторно — с минусом. Контроль: равна итогу колонки AH отчёта WB и строке Пр − ПВЗ − платёжные услуги − ВВ и НДС + округления'),
    ('AH выкупов: К перечислению Продавцу — продажи за рубеж (отчёт «выкуп», из API)', '«К перечислению Продавцу за реализованный Товар» отчёта «выкуп» той же недели (продажи за рубеж; строки из API WB) — строка AH формы партнёра по выкупу. Выкуп за неделю не загружен — 0'),
    ('Сумма AH: основной отчёт + выкупы', 'AH основного отчёта + AH выкупов'),
    ('Сумма AH минус вычеты, начисления и реклама по УПД', 'Сумма AH − Доставка − Хранение − Услуга по обработке Товара − Штраф + Возврат / корректировка штрафов − Баллы за отзывы за вычетом возврата − Лояльность − Удержание + Доплаты и компенсации − Реклама по УПД (WB Медиа + WB Продвижение, строка из блока рекламы). Равна «К перечислению от WB» + AH выкупов'),
    ('Наше вознаграждение, %', 'справочник «Вознаграждение» в разделе «Принципалы»: процент контрагента, действующий на первый день недели отчёта (условия меняются только с понедельника). Жёлтая клетка — процента в справочнике нет, можно вписать в файл'),
    ('Наше вознаграждение, ₽', 'Сумма AH минус вычеты, начисления и реклама по УПД × Наше вознаграждение, %; если сумма отрицательная — 0'),
    ('К перечислению партнёру, ₽', 'Сумма AH минус вычеты, начисления и реклама по УПД − Наше вознаграждение, ₽'),
    ('Возмещение за выдачу и возврат товаров на ПВЗ', '«Возмещение за выдачу и возврат товаров на ПВЗ», все строки'),
    ('Компенсация платёжных услуг/Комиссия за интеграцию платёжных сервисов', '«Компенсация платёжных услуг/Комиссия за интеграцию платёжных сервисов», все строки (в т. ч. «Корректировка эквайринга»)'),
    ('Вознаграждение Вайлдберриз (ВВ) без НДС и НДС с ВВ', '«Вознаграждение Вайлдберриз (ВВ), без НДС» + «НДС с Вознаграждения Вайлдберриз», кроме строк логистики: там WB повторяет логистику с минусом, к перечислению 0'),
    ('Округления WB и начисления без Пр (в «К перечислению»)', '«К перечислению Продавцу за реализованный Товар» − (Пр − ПВЗ − платёжные услуги − ВВ и НДС): копейки округления WB и начисления без «Пр»'),
    ('Доставка', '«Услуги по доставке товара покупателю»'),
    ('Хранение', '«Хранение»'),
    ('Услуга по обработке Товара', '«Услуга по обработке Товара»'),
    ('Штраф', '«Общая сумма штрафов»: начисления'),
    ('Возврат / корректировка штрафов (+)', '«Общая сумма штрафов»: возвраты и корректировки (с минусом в отчёте)'),
    ('Баллы за отзывы', '«Сумма баллов, удержанных по программе лояльности» (акция «Баллы за отзывы»): удержания'),
    ('Возврат баллов за отзывы (+)', '«Сумма баллов, удержанных по программе лояльности»: возвраты баллов'),
    ('Баллы за отзывы за вычетом возврата баллов', 'Баллы за отзывы − Возврат баллов за отзывы; справочная строка, исходные две строки остаются как есть'),
    ('Стоимость участия в программе лояльности', '«Стоимость участия в программе лояльности»'),
    ('Удержание', '«Удержания», кроме рекламы: подписка «Джем», отзывы, прочие'),
    ('Доплаты и компенсации (+)', '«Удержания» с минусом — доплаты WB'),
    ('Реклама по УПД, с НДС', '«Удержания» по документам «WB Медиа» и «ВБ Продвижение» — доля юрлица по кампаниям (как в «Сводном для главбуха»). Вычитается в «К перечислению от WB» и в «Сумме AH минус вычеты, начисления и реклама по УПД»'),
    ('в т. ч. WB Медиа', 'часть «Рекламы по УПД»: «Удержания» по документам «WB Медиа» — доля юрлица по кампаниям из выгрузки «ВБ Медиа» (та же цифра, что «в т. ч. WB Медиа» в «Сводном для главбуха»). Справочная строка: в формулы не входит'),
    ('в т. ч. WB Продвижение', 'часть «Рекламы по УПД»: «Удержания» по документам «WB Продвижение» — доля юрлица по кампаниям (выгрузка «ВБ Продвижение» или списания из API). Справочная строка: в формулы не входит; с «WB Медиа» в сумме даёт «Рекламу по УПД»'),
    ('ДРР / продажи минус возвраты до СПП', 'Реклама / (Продажи − Возвраты до СПП)'),
    ('Всего расходов WB', 'Продажи минус возвраты до СПП − К перечислению от WB'),
    ('К перечислению от WB', 'Пр − комиссии + округления − доставка − хранение − обработка − штраф + возврат штрафов − баллы + возврат баллов − лояльность − удержание + доплаты − реклама; = «К перечислению» отчёта WB минус вычеты после него'),
    ('WB: объявлено к оплате', 'вводится вручную: «Итого к оплате» еженедельного отчёта WB (все отчёты кабинета за неделю)'),
    ('Разница с WB', 'К перечислению от WB − объявлено к оплате'),
    (None, None),
    ('Юрлица', 'по реестру брендов раздела «Принципалы» дашборда'),
    ('Возврат и сторно', 'строки, где «Обоснование для оплаты» или «Тип документа» = «Возврат», — с минусом'),
    ('Отличие от формы партнёра', 'вместо «Уже учтено в AH» (комиссия, эквайринг, AH продаж и возвратов) — «Пр» и три строки комиссий прямо из отчёта WB; «К перечислению от WB» та же: «К перечислению» минус вычеты после него'),
]


_VAL = {6: "sales", 7: "returns", 9: "pr", 10: "ah", 19: "pvz", 20: "acq", 21: "vw", 25: "dlv", 26: "stor",
        27: "acc", 28: "pen", 29: "penret", 30: "cb", 31: "cbret", 33: "loy", 34: "ded", 35: "addp"}
_SECTIONS = (5, 18, 24, 37, 49)
_BOLD_ROWS = (9, 12, 42, 44, 53, 54, 55, 56)
_MONEY_ROWS = set(range(6, 14)) | {15, 16} | set(range(19, 23)) | set(range(25, 36)) | {38, 39, 40, 42, 44} \
    | set(range(50, 57))
_PCT_ROWS = (41, 43)


def _money(x: float) -> str:
    s = f"{abs(x):,.2f}".replace(",", " ").replace(".", ",")
    return ("-" if x < 0 else "") + s


def _num_lit(x: float) -> str:
    s = f"{x:.2f}".rstrip("0").rstrip(".")
    return s if s not in ("", "-0") else "0"


def _sheet(ws, res: dict) -> None:
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter as L
    grey = Font(italic=True, color="FF8A8A8E")
    bold = Font(bold=True)
    head_fill = PatternFill("solid", fgColor="FFF4E6DF")
    none_fill = PatternFill("solid", fgColor="FFF8D7DA")
    sec_fill = PatternFill("solid", fgColor="FFEDEDED")
    yellow = PatternFill("solid", fgColor="FFFFF2CC")
    wrap_top = Alignment(wrap_text=True, vertical="top")
    cols = res["cols"]
    n = len(cols)
    last = L(2 + n)
    d1, d2 = date.fromisoformat(res["pfrom"]), date.fromisoformat(res["pto"])
    own = cols[0]["name"] if cols else ""
    week = d1.isocalendar()[1]
    ws["A1"] = f"{own}. Неделя {week}: {res['pfrom']}—{res['pto']}"
    ws["A1"].font = Font(bold=True, size=13)
    ws["B1"] = f"{d1:%d.%m}–{d2:%d.%m.%Y}"
    ws["C1"] = "отчёты WB " + ", ".join("№" + r for r in res["reports"])
    ws["C1"].font = grey
    ws["A2"], ws["B2"] = "Показатель, ₽", "Весь кабинет"
    ws["A3"] = "Бренды"
    ws["A3"].font = grey
    for i, c in enumerate(cols):
        col = L(3 + i)
        ws[f"{col}2"] = c["name"]
        ws[f"{col}3"] = c["brands"] or None
        ws[f"{col}3"].font = grey
        ws[f"{col}3"].alignment = wrap_top
    for col in range(1, 3 + n):
        cell = ws.cell(row=2, column=col)
        cell.font = bold
        cell.alignment = wrap_top
        cell.fill = none_fill if col > 2 and cols[col - 3]["key"] == NONE_KEY else head_fill
    for r, lab in LABELS.items():
        ws[f"A{r}"] = lab
    for r in _SECTIONS:
        for col in range(1, 3 + n):
            ws.cell(row=r, column=col).fill = sec_fill
        ws[f"A{r}"].font = bold
    ws["A22"].font = Font(italic=True)
    for i, c in enumerate(cols):
        C = L(3 + i)
        m, b = c["m"], c["b"]
        for r, k in _VAL.items():
            ws[f"{C}{r}"] = m[k]
        rnd = round(m["ah"] - (m["pr"] - m["pvz"] - m["acq"] - m["vw"]), 2)
        ws[f"{C}22"] = rnd
        ws[f"{C}8"] = f"={C}6-{C}7"
        ws[f"{C}11"] = b["ah"]
        ws[f"{C}12"] = f"={C}10+{C}11"
        ws[f"{C}13"] = f"=ROUND({C}12-{C}25-{C}26-{C}27-{C}28+{C}29-{C}32-{C}33-{C}34+{C}35-{C}38,2)"
        principal = c["key"] not in ("own", NONE_KEY)
        if principal:
            ws[f"{C}14"] = c["rate"] if c["rate"] else None
            ws[f"{C}14"].number_format = "0.00%"
            if not c["rate"]:
                ws[f"{C}14"].fill = yellow
            ws[f"{C}15"] = f'=IF({C}14="","",ROUND(MAX(0,{C}13)*{C}14,2))'
            ws[f"{C}16"] = f'=IF({C}14="","",ROUND({C}13-{C}15,2))'
            ws[f"{C}15"].number_format = ws[f"{C}16"].number_format = "#,##0.00"
        ws[f"{C}32"] = f"={C}30-{C}31"
        ws[f"{C}38"] = round(c["promo"] + c["media"], 2)
        ws[f"{C}39"] = c["media"]
        ws[f"{C}40"] = c["promo"]
        ws[f"{C}41"] = f'=IF({C}8=0,"н/п",{C}38/{C}8)'
        ws[f"{C}42"] = f"=ROUND({C}8-{C}44,2)"
        ws[f"{C}43"] = f'=IF({C}6=0,"н/п",{C}42/{C}6)'
        ws[f"{C}44"] = (f"=ROUND({C}9-{C}19-{C}20-{C}21+{C}22-SUM({C}25:{C}28)+{C}29-{C}30+{C}31-{C}33-{C}34"
                        f"+{C}35-{C}38,2)")
        ws[f"{C}50"], ws[f"{C}51"], ws[f"{C}52"] = b["sales"], b["returns"], b["ah"]
        ws[f"{C}53"] = f"=ROUND({C}6+{_num_lit(b['sales'])},2)"
        ws[f"{C}54"] = f"=ROUND({C}7+{_num_lit(b['returns'])},2)"
        ws[f"{C}55"] = f"=ROUND({C}10+{_num_lit(b['ah'])},2)"
        ws[f"{C}56"] = f"=ROUND({C}44+{_num_lit(b['ah'])},2)"
    rng = lambda r: f"=SUM(C{r}:{last}{r})"
    for r in sorted(_MONEY_ROWS | {32, 33, 34, 35} - {14}):
        if r in (14,):
            continue
        ws[f"B{r}"] = rng(r)
    ws["B41"] = '=IF(B8=0,"н/п",B38/B8)'
    ws["B43"] = '=IF(B6=0,"н/п",B42/B6)'
    ws["B45"] = None
    ws["B45"].fill = yellow
    ws["B46"] = '=IF(ISBLANK(B45),"",ROUND(B44-B45,2))'
    ws["B47"] = '=IF(B46="","впишите «Итого к оплате» из отчёта WB",IF(B46=0,"Сошлось","Не сошлось"))'
    for r in range(6, 57):
        for col in range(2, 3 + n):
            cell = ws.cell(row=r, column=col)
            if r in _MONEY_ROWS or (col == 2 and r in (45, 46, 47)) or r in (32, 33, 34, 35):
                cell.number_format = "#,##0.00"
            if r in _PCT_ROWS:
                cell.number_format = "0.00%"
            if col == 2 and (r in _MONEY_ROWS or r in _PCT_ROWS or r in (45, 46, 47) or r in (32, 33, 34, 35)):
                cell.font = bold
        if r in _BOLD_ROWS:
            for col in range(1, 3 + n):
                ws.cell(row=r, column=col).font = bold
    # примечания
    tot_ah = sum(c["m"]["ah"] for c in cols)
    tot_bah = sum(c["b"]["ah"] for c in cols)
    notes = [
        f"Источник: еженедельные отчёты WB {', '.join('№' + r for r in res['reports'])} ({own}), "
        f"неделя {d1:%d.%m}–{d2:%d.%m.%Y}.",
        "Расчёт выше — только основной отчёт WB. Выкуп (продажи за рубеж: отдельный отчёт WB, строки из API) в "
        "него не входит; у партнёра он внутри недели, поэтому сверять с его таблицей — по блоку «Сверка с "
        f"таблицей партнёра»: итог AH {_money(tot_ah)} + {_money(tot_bah)} = {_money(tot_ah + tot_bah)} ₽.",
        "Исключение — расчёт с партнёром в первом блоке: «AH выкупов», «Сумма AH», «Сумма AH минус вычеты, "
        "начисления и реклама», «Наше вознаграждение» и «К перечислению партнёру» считаются с выкупом.",
        f"Наше вознаграждение, % — из справочника «Вознаграждение» на {d1:%d.%m.%Y} (первый день недели отчёта: "
        "условия меняются только с понедельника). Вознаграждение и «К перечислению партнёру» считаются от «Суммы "
        "AH минус вычеты, начисления и реклама по УПД»: реклама WB Медиа и WB Продвижение (блок ниже) из неё уже "
        "вычтена. Если эта сумма отрицательная, вознаграждение — 0.",
        "Пр − комиссии + округления = «К перечислению Продавцу за реализованный Товар» отчёта WB: "
        f"{_money(tot_ah)} ₽",
        f"Логистика «{LOG_OP}» {_money(res['rebill'])} ₽ к перечислению не меняет: WB повторяет её с минусом в "
        "ВВ и НДС, в строку «ВВ и НДС» она не входит.",
    ]
    nc = next((c for c in cols if c["key"] == NONE_KEY), None)
    if nc:
        m = nc["m"]
        k44 = (m["pr"] - m["pvz"] - m["acq"] - m["vw"] + round(m["ah"] - (m["pr"] - m["pvz"] - m["acq"] - m["vw"]), 2)
               - m["dlv"] - m["stor"] - m["acc"] - m["pen"] + m["penret"] - m["cb"] + m["cbret"] - m["loy"]
               - m["ded"] + m["addp"] - nc["promo"] - nc["media"])
        notes.append(f"НЕ РАСПРЕДЕЛЕНО: к перечислению от WB {_money(k44)} ₽, в т. ч. реклама "
                     f"{_money(nc['promo'] + nc['media'])} ₽ — привяжите бренд, артикул или кампанию в разделе "
                     "«Принципалы» и скачайте заново.")
    notes.append("Жёлтые клетки — ввод: «Итого к оплате» из отчёта WB и процент вознаграждения, если его нет в "
                 "справочнике.")
    for i, t in enumerate(notes):
        ws[f"A{58 + i}"] = t
        ws[f"A{58 + i}"].font = grey
    ws.column_dimensions["A"].width = 62
    ws.column_dimensions["B"].width = 18
    ws.row_dimensions[1].height = 17.25
    ws.row_dimensions[2].height = 30
    ws.row_dimensions[3].height = 30
    ws.freeze_panes = "B4"


def build_xlsx(res: dict) -> tuple[bytes, str]:
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill
    wb = Workbook()
    ws = wb.active
    ws.title = "Расчёт по неделям 1С"
    _sheet(ws, res)
    _sheet(wb.create_sheet("Расчёт по неделям"), res)
    src = wb.create_sheet("Откуда цифры")
    for a, b in OTKUDA:
        src.append([a, b])
    for c in ("A1", "B1"):
        src[c].font = Font(bold=True)
        src[c].fill = PatternFill("solid", fgColor="FFF4E6DF")
    src.column_dimensions["A"].width = 62
    src.column_dimensions["B"].width = 120
    buf = io.BytesIO()
    wb.save(buf)
    d1, d2 = date.fromisoformat(res["pfrom"]), date.fromisoformat(res["pto"])
    own = (res["cols"][0]["name"] if res["cols"] else "").replace("ООО ", "").strip("«»")
    fname = (f"{d1.isocalendar()[1]}_{own} — {', '.join('№' + r for r in res['reports'])} — "
             f"{d1:%d.%m}–{d2:%d.%m.%Y}.xlsx")
    return buf.getvalue(), fname
