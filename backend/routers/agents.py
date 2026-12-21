"""Агенты (принципалы): расчёты по агентской схеме кабинета.

Принципалы продают свои бренды через WB-кабинет кабинета (сейчас — Технолюкс).
Раз в неделю WB закрывает отчёт реализации; из него по брендам собирается
«К перечислению за товар» и удержания, бухгалтер вносит рекламу/транзит,
утверждает неделю, ведёт журнал выплат. Всё как в их Excel-реестре, только
цифры WB подставляются сами.

Формула недели (как в реестре бухгалтерии):
  удержания = ВБ продвижение + транзит + прочие
  прочие    = логистика/доставка + штрафы + платная приёмка + баллы за отзывы
              + хранение (по бренду из отчёта WB) + ручная корректировка
  база      = к перечислению − удержания
  комиссия  = база × ставка (если база > 0, иначе 0)
  к выплате = база − комиссия
«Возмещение издержек по перемещению/перевозке» показывается справочно: WB
его с кабинета не удерживает (сверено с фактическими поступлениями).

Утверждённая неделя хранит снимок цифр и больше не пересчитывается.
Долг принципалу = Σ к выплате по утверждённым неделям − Σ выплат.

Таблицы ag_* в схеме кабинета. Отчёт WB качается понедельно в фоне
(finance-api, лимит 1 запрос/мин — общий с P&L через wb_finance_client),
страницами по 10 тыс. строк с проекцией полей: в память не попадает больше
одной страницы, хранятся только агрегаты (бренд × неделя, артикул × неделя).
"""
import asyncio
import io
import logging
import os
import re
import threading
from datetime import date, datetime, timedelta

from fastapi import APIRouter, HTTPException, Request, UploadFile, File
from fastapi.responses import Response

import db

_log = logging.getLogger("agents")

router = APIRouter(prefix="/api/agents", tags=["agents"])

_ID = "id SERIAL PRIMARY KEY" if db.IS_PG else "id INTEGER PRIMARY KEY AUTOINCREMENT"
_LOCK = threading.Lock()
SEASON_FROM = os.getenv("AGENTS_FROM", "2026-06-01").strip()
NO_BRAND = ""          # строки отчёта без бренда (напр. «Услуга платная доставка»)

_state = {"loading": False, "last_run": None, "last_error": "", "progress": ""}


def enabled() -> bool:
    from config import CABINET
    return CABINET in _SEEDS or os.getenv("AGENTS_ENABLED", "").strip() in ("1", "true", "yes")


# ── Схема ────────────────────────────────────────────────────────────────────

_inited = False


def _init():
    global _inited
    if _inited:
        return
    db.execute(f"CREATE TABLE IF NOT EXISTS ag_agents ({_ID}, name TEXT, legal TEXT, "
               "rate REAL DEFAULT 0.07, sort INTEGER DEFAULT 0, active INTEGER DEFAULT 1)")
    try:
        db.execute("ALTER TABLE ag_agents ADD COLUMN inn TEXT")      # ИНН — поиск контрагента в 1С
    except Exception:
        pass
    db.execute("CREATE TABLE IF NOT EXISTS ag_brands (brand TEXT PRIMARY KEY, agent_id INTEGER, "
               "own INTEGER DEFAULT 0)")
    db.execute("CREATE TABLE IF NOT EXISTS ag_wb (pfrom TEXT, pto TEXT, brand TEXT, goods REAL, qty INTEGER, "
               "logist REAL, penalty REAL, acceptance REAL, cashback REAL, storage REAL, rebill REAL, "
               "deduction REAL, addpay REAL, PRIMARY KEY (pfrom, pto, brand))")
    db.execute("CREATE TABLE IF NOT EXISTS ag_wb_nm (pfrom TEXT, pto TEXT, nm_id BIGINT, brand TEXT, "
               "vendor TEXT, subject TEXT, title TEXT, qty INTEGER, goods REAL, PRIMARY KEY (pfrom, pto, nm_id))")
    db.execute("CREATE TABLE IF NOT EXISTS ag_periods (pfrom TEXT, pto TEXT, loaded_at TEXT, nrows INTEGER, "
               "bank REAL, PRIMARY KEY (pfrom, pto))")
    db.execute("CREATE TABLE IF NOT EXISTS ag_weeks (agent_id INTEGER, pfrom TEXT, pto TEXT, ads REAL DEFAULT 0, "
               "transit REAL DEFAULT 0, other_adj REAL DEFAULT 0, note TEXT DEFAULT '', status TEXT DEFAULT 'draft', "
               "goods REAL, other REAL, fee REAL, payout REAL, approved_by TEXT, approved_at TEXT, "
               "source TEXT DEFAULT 'wb', PRIMARY KEY (agent_id, pfrom, pto))")
    db.execute(f"CREATE TABLE IF NOT EXISTS ag_payments ({_ID}, agent_id INTEGER, pay_date TEXT, amount REAL, "
               "doc TEXT DEFAULT '', note TEXT DEFAULT '', source TEXT DEFAULT 'manual', created_by TEXT, "
               "created_at TEXT)")
    db.execute(f"CREATE TABLE IF NOT EXISTS ag_log ({_ID}, at TEXT, who TEXT, action TEXT, detail TEXT)")
    for t in ("ag_agents", "ag_payments", "ag_log"):
        db.ensure_serial(t)
    _seed()
    _inited = True


# Стартовая раскладка Технолюкса: сверена с реестром бухгалтерии (2026-12-06):
# «К перечислению» по бренду совпала до копейки во всех 54 агенто-неделях.
_SEED_AGENTS = [
    ("БИЗОН", ["Бизон"]),
    ("Агабубаев (Магма)", ["MAGMA"]),
    ("Косых (BestA)", ["Besta"]),
    ("Булгакова (JACULA)", ["JACULA"]),
    ("Вишневая (Gowawgo)", ["GOWAWGO"]),
    ("Ярица (Keller)", ["KELLER&HOME"]),
    ("Шорохов (Гранд Фемили)", ["Grand Family", NO_BRAND]),
    ("Баньщиков (Д5)", []),
]
_SEED_OWN = ["Филипок", "kuoma", "KUOMA", "Феечки", "TTLux", "runail professional",
             "Bebendorff", "FuturoHome", "Perfetto Sport"]

# Стартовая раскладка Авроры — по реестру бухгалтерии («Общий реестр по агентам
# РВБ по Авроре 2026»), бренды сопоставлены сверкой недельных сумм «к
# перечислению» с отчётом WB (2026-12-11). Ставка — из реестра.
_SEED_AGENTS_AVR = [
    ("Каллос Волга", ["Kallos Cosmetics"], 0.025),
    ("ИП Сергунцова", ["BOSCH", "deWalt", "DEWALT электроинструменты", "MN+", NO_BRAND], 0.025),
    ("ТД Снаб", ["Marcello Ultravioletto", "Marcello Аntifare", "Fabia Monti", "F.Monti Glasses",
                 "Bianco Ragazzo", "Rino Benzo"], 0.025),
    ("Ярославская трикотажная фабрика", ["ThermoTour"], 0.07),
    ("Пинкин (Иридис)", ["IRIDIS"], 0.07),
    ("Форсаж (РидлСтеп)", ["Ridlstep"], 0.07),
    ("Баньщиков (Палеси)", ["Palesi"], 0.07),
    ("Алиев Рашад (Grossa)", ["Grossa"], 0.07),
    ("Алиев Ширзад (Dollenta)", ["Dollenta"], 0.07),
    ("Шишманов (СтилПласт)", ["Stilplast", "StilPlast"], 0.06),
    ("Черноусов (Блек Маст)", ["Black Must"], 0.06),
    ("Минишуз (Фламинго)", ["Flamingo", "Qwest"], 0.06),
    ("Перспектива", [], 0.025),
    ("Минажетдинов (Сегал)", ["SEAGULL ONE"], 0.07),
    ("Абакаров (ДОФ)", ['ООО "ДОФ"'], 0.07),
    ("Минажетдинова Инесса (пакеты)", ["КРАФТИКИ"], 0.07),
    ("Касумов (ТотоРино)", ["Toto Rino"], 0.07),
]

# кабинет → (принципалы [(имя, бренды[, ставка])], свои бренды)
_SEEDS = {
    "tl": (_SEED_AGENTS, _SEED_OWN),
    "avr": (_SEED_AGENTS_AVR, ["AURORASTAR"]),
}


def _seed():
    from config import CABINET
    if CABINET not in _SEEDS:
        return
    if db.fetchone("SELECT COUNT(*) FROM ag_agents")[0]:
        return
    agents_seed, own_seed = _SEEDS[CABINET]
    for i, row in enumerate(agents_seed):
        name, brands = row[0], row[1]
        rate = row[2] if len(row) > 2 else 0.07
        aid = _insert_id("INSERT INTO ag_agents (name, legal, rate, sort, active) VALUES (?,?,?,?,1)",
                         (name, "", rate, i))
        for b in brands:
            db.execute("INSERT INTO ag_brands (brand, agent_id, own) VALUES (?,?,0)", (b, aid))
    for b in own_seed:
        db.execute("INSERT INTO ag_brands (brand, agent_id, own) VALUES (?,NULL,1)", (b,))
    _log.info("agents: стартовая раскладка кабинета %s записана", CABINET)


def _insert_id(sql: str, params: tuple) -> int:
    with db._conn() as con:
        cur = con.cursor()
        if db.IS_PG:
            cur.execute(db._tr(sql + " RETURNING id"), params)
            new_id = cur.fetchone()[0]
        else:
            cur.execute(sql, params)
            new_id = cur.lastrowid
        con.commit()
        return int(new_id)


def _who(request: Request) -> str:
    u = getattr(request.state, "user", None) or {}
    return u.get("login") or "?"


def _role(request: Request) -> str:
    u = getattr(request.state, "user", None) or {}
    return u.get("role") or ""


def _log_action(who: str, action: str, detail: str = ""):
    try:
        db.execute("INSERT INTO ag_log (at, who, action, detail) VALUES (?,?,?,?)",
                   (datetime.utcnow().isoformat(timespec="seconds"), who, action, detail[:500]))
    except Exception as e:
        _log.warning("ag_log: %s", e)


# ── Загрузка отчёта WB ──────────────────────────────────────────────────────

_FIELDS = ["rrdId", "dateFrom", "dateTo", "nmId", "brandName", "vendorCode", "subjectName", "title",
           "docTypeName", "sellerOperName", "quantity", "forPay", "deliveryService", "paidAcceptance",
           "penalty", "deduction", "cashbackAmount", "cashbackCommissionChange", "paidStorage", "additionalPayment",
           "rebillLogisticCost"]
_PAGE = 10_000      # страница отчёта: ~25 МБ в памяти на 512-МБ инстансе


def _num(v) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def _aggregate(rows: list, acc: dict, nm_acc: dict, seen: set) -> None:
    """Страница строк отчёта → суммы по (период, бренд) и (период, артикул)."""
    for r in rows:
        p = (str(r.get("dateFrom") or "")[:10], str(r.get("dateTo") or "")[:10])
        if not p[0]:
            continue
        seen.add(p)
        brand = (r.get("brandName") or "").strip()
        a = acc.get((p, brand))
        if a is None:
            a = acc[(p, brand)] = dict(goods=0.0, qty=0, logist=0.0, penalty=0.0, acceptance=0.0,
                                       cashback=0.0, storage=0.0, rebill=0.0, deduction=0.0, addpay=0.0)
        doc = r.get("docTypeName") or ""
        sign = -1 if doc == "Возврат" else 1
        if doc in ("Продажа", "Возврат"):
            fp = _num(r.get("forPay"))
            q = int(_num(r.get("quantity"))) if r.get("sellerOperName") in ("Продажа", "Возврат") else 0
            a["goods"] += sign * fp
            a["qty"] += sign * q
            nm = r.get("nmId")
            if nm and (fp or q):
                n = nm_acc.get((p, nm))
                if n is None:
                    n = nm_acc[(p, nm)] = dict(brand=brand, vendor=r.get("vendorCode") or "",
                                               subject=r.get("subjectName") or "",
                                               title=(r.get("title") or "")[:120], qty=0, goods=0.0)
                n["qty"] += sign * q
                n["goods"] += sign * fp
        a["logist"] += _num(r.get("deliveryService"))
        a["penalty"] += _num(r.get("penalty"))
        a["acceptance"] += _num(r.get("paidAcceptance"))
        # баллы за отзывы + стоимость участия в программе лояльности
        a["cashback"] += _num(r.get("cashbackAmount")) + _num(r.get("cashbackCommissionChange"))
        a["storage"] += _num(r.get("paidStorage"))
        a["rebill"] += _num(r.get("rebillLogisticCost"))
        a["deduction"] += _num(r.get("deduction"))
        a["addpay"] += _num(r.get("additionalPayment"))


async def _fetch_period(pfrom: str, pto: str) -> int:
    """Качает отчёт WB за неделю и сохраняет агрегаты. Возвращает число строк."""
    import json
    import wb_finance_client as wfc
    url = f"{wfc.FINANCE_BASE}/api/finance/v1/sales-reports/detailed"
    acc: dict = {}
    nm_acc: dict = {}
    seen: set = set()
    rrd, total = 0, 0
    while True:
        resp = await wfc._finance_post(url, {"dateFrom": pfrom, "dateTo": pto, "limit": _PAGE, "rrdId": rrd,
                                             "period": "weekly", "fields": _FIELDS}, timeout=180)
        if resp.status_code == 204:
            break
        if not resp.is_success:
            raise RuntimeError(f"WB {resp.status_code}: {resp.text[:200]}")
        page = await asyncio.to_thread(json.loads, resp.text)
        del resp
        if not isinstance(page, list) or not page:
            break
        await asyncio.to_thread(_aggregate, page, acc, nm_acc, seen)
        got = len(page)
        total += got
        rrd = page[-1].get("rrdId") or 0
        del page
        _state["progress"] = f"{pfrom}…{pto}: {total} строк"
        if got < _PAGE or not rrd:
            break
    await asyncio.to_thread(_save_period, acc, nm_acc, seen, total)
    return total


def _save_period(acc: dict, nm_acc: dict, seen: set, total: int) -> None:
    now = datetime.utcnow().isoformat(timespec="seconds")
    with _LOCK:
        for p in seen:
            db.execute("DELETE FROM ag_wb WHERE pfrom = ? AND pto = ?", p)
            db.execute("DELETE FROM ag_wb_nm WHERE pfrom = ? AND pto = ?", p)
        db.executemany(
            "INSERT INTO ag_wb (pfrom, pto, brand, goods, qty, logist, penalty, acceptance, cashback, storage, "
            "rebill, deduction, addpay) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            [(p[0], p[1], b, round(a["goods"], 2), a["qty"], round(a["logist"], 2), round(a["penalty"], 2),
              round(a["acceptance"], 2), round(a["cashback"], 2), round(a["storage"], 2), round(a["rebill"], 2),
              round(a["deduction"], 2), round(a["addpay"], 2)) for (p, b), a in acc.items()])
        db.executemany(
            "INSERT INTO ag_wb_nm (pfrom, pto, nm_id, brand, vendor, subject, title, qty, goods) "
            "VALUES (?,?,?,?,?,?,?,?,?)",
            [(p[0], p[1], int(nm), n["brand"], n["vendor"], n["subject"], n["title"], n["qty"],
              round(n["goods"], 2)) for (p, nm), n in nm_acc.items()])
        for p in seen:
            db.execute("DELETE FROM ag_periods WHERE pfrom = ? AND pto = ?", p)
            db.execute("INSERT INTO ag_periods (pfrom, pto, loaded_at, nrows, bank) VALUES (?,?,?,?,NULL)",
                       (p[0], p[1], now, total))


async def _report_list(dfrom: str, dto: str) -> list[dict]:
    import wb_finance_client as wfc
    return await wfc.get_sales_reports(dfrom, dto, period="weekly")


def _week_starts(dfrom: str, dto: str) -> list[tuple[str, str]]:
    d = date.fromisoformat(dfrom)
    d -= timedelta(days=d.weekday())
    end = date.fromisoformat(dto)
    out = []
    while d <= end:
        out.append((d.isoformat(), (d + timedelta(days=6)).isoformat()))
        d += timedelta(days=7)
    return out


async def load_wb(force_from: str = "") -> dict:
    """Догружает закрытые недели WB, которых ещё нет в ag_periods."""
    if _state["loading"]:
        return {"ok": False, "detail": "Загрузка уже идёт"}
    _state.update(loading=True, last_error="", progress="")
    loaded = []
    try:
        await asyncio.to_thread(_init)
        today = date.today()
        last_closed = today - timedelta(days=today.weekday() + 1)   # прошлое воскресенье
        start = force_from or SEASON_FROM
        reports = []
        try:
            reports = await _report_list(start, last_closed.isoformat())
        except Exception as e:
            _log.warning("agents: список отчётов WB: %s", e)
        bank: dict = {}
        for r in reports:
            p = (str(r.get("dateFrom"))[:10], str(r.get("dateTo"))[:10])
            bank[p] = bank.get(p, 0.0) + _num(r.get("bankPaymentSum", r.get("bankPayment")))
        have = {tuple(x) for x in await asyncio.to_thread(db.fetchall, "SELECT pfrom, pto FROM ag_periods")}
        for wf, wt in _week_starts(start, last_closed.isoformat()):
            covered = any(wf <= p[0] <= wt for p in have)
            if force_from and wf >= force_from:
                covered = False
            if covered:
                continue
            import heavy
            n = await heavy.guard(_fetch_period(wf, wt), name=f"agents {wf}")
            loaded.append({"from": wf, "to": wt, "rows": n})
            _log.info("agents: неделя %s…%s — %d строк", wf, wt, n)
        if bank:
            def _bank():
                for p, v in bank.items():
                    db.execute("UPDATE ag_periods SET bank = ? WHERE pfrom = ? AND pto = ?", (round(v, 2), p[0], p[1]))
            await asyncio.to_thread(_bank)
        return {"ok": True, "loaded": loaded}
    except Exception as e:
        _state["last_error"] = str(e)[:300]
        _log.warning("agents: загрузка WB: %s", e)
        return {"ok": False, "detail": str(e)[:300], "loaded": loaded}
    finally:
        _state.update(loading=False, last_run=datetime.utcnow().isoformat(timespec="seconds"), progress="")


async def loop():
    """Фон: через 10 мин после старта, потом раз в 6 часов (новая неделя WB
    появляется в понедельник-вторник)."""
    await asyncio.sleep(int(os.getenv("AGENTS_DELAY", "600")))
    while True:
        try:
            await load_wb()
        except Exception as e:
            _log.warning("agents loop: %s", e)
        await asyncio.sleep(6 * 3600)


# ── Расчёт ──────────────────────────────────────────────────────────────────

def _r2(x) -> float:
    return round(float(x or 0) + 0.0, 2)


def _brand_map() -> tuple[dict, set]:
    """brand → agent_id; множество «своих» брендов."""
    m, own = {}, set()
    for b, aid, o in db.fetchall("SELECT brand, agent_id, own FROM ag_brands"):
        if aid:
            m[b] = int(aid)
        elif o:
            own.add(b)
    return m, own


def _agents() -> list[dict]:
    rows = db.fetchall("SELECT id, name, legal, rate, sort, active, inn FROM ag_agents ORDER BY sort, id")
    return [{"id": r[0], "name": r[1], "legal": r[2] or "", "rate": float(r[3] if r[3] is not None else 0.07),
             "sort": r[4], "active": bool(r[5]), "inn": r[6] or ""} for r in rows]


def _wb_by_agent(bmap: dict) -> dict:
    """agent_id → {(pfrom,pto): суммы WB по брендам агента}."""
    out: dict = {}
    for row in db.fetchall("SELECT pfrom, pto, brand, goods, qty, logist, penalty, acceptance, cashback, "
                           "storage, rebill FROM ag_wb"):
        pfrom, pto, brand = row[0], row[1], row[2]
        aid = bmap.get(brand)
        if not aid:
            continue
        d = out.setdefault(aid, {}).setdefault((pfrom, pto), dict(goods=0.0, qty=0, logist=0.0, penalty=0.0,
                                                                     acceptance=0.0, cashback=0.0,
                                                                     storage=0.0, rebill=0.0))
        for k, v in zip(("goods", "qty", "logist", "penalty", "acceptance", "cashback", "storage", "rebill"),
                        row[3:]):
            d[k] += float(v or 0)
    return out


def _calc(goods, ads, transit, other, rate) -> tuple[float, float, float]:
    base = goods - ads - transit - other
    fee = round(base * rate, 2) if base > 0 else 0.0
    return round(base, 2), fee, round(base - fee, 2)


def _weeks_for(agent: dict, wb: dict, stored: dict) -> list[dict]:
    """Все недели агента: сохранённые (утв./черновики) + недели WB без записи.
    Неделя WB, покрытая диапазоном сохранённой (напр. 31.08–06.09 из реестра
    поверх 31.08–31.08 и 01.09–06.09 WB), отдельно не показывается."""
    rate = agent["rate"]
    weeks = []
    ranges = [(k[0], k[1]) for k in stored]
    for (pfrom, pto), s in stored.items():
        w = wb.get((pfrom, pto))
        if w is None:   # диапазон реестра поверх нескольких периодов WB
            parts = [v for (a, b), v in wb.items() if pfrom <= a and b <= pto]
            if parts:
                w = {k: sum(p[k] for p in parts) for k in parts[0]}
        auto_other = (w["logist"] + w["penalty"] + w["acceptance"] + w["cashback"] + w["storage"]) if w else 0.0
        if s["status"] == "approved":
            goods, other, fee, payout = s["goods"], s["other"], s["fee"], s["payout"]
            base = round(payout + fee, 2)
        else:
            goods = w["goods"] if w else 0.0
            other = auto_other + s["other_adj"]
            base, fee, payout = _calc(goods, s["ads"], s["transit"], other, rate)
        weeks.append(dict(pfrom=pfrom, pto=pto, status=s["status"], source=s["source"], goods=_r2(goods),
                          ads=_r2(s["ads"]), transit=_r2(s["transit"]), other=_r2(other),
                          other_auto=_r2(auto_other), other_adj=_r2(s["other_adj"]),
                          deductions=_r2(s["ads"] + s["transit"] + other), base=_r2(base), fee=_r2(fee),
                          payout=_r2(payout), note=s["note"], approved_by=s["approved_by"],
                          approved_at=s["approved_at"],
                          wb_goods=_r2(w["goods"]) if w else None, qty=int(w["qty"]) if w else None,
                          rebill=_r2(w["rebill"]) if w else 0.0,
                          parts=dict(logist=_r2(w["logist"]), penalty=_r2(w["penalty"]),
                                     acceptance=_r2(w["acceptance"]), cashback=_r2(w["cashback"]),
                                     storage=_r2(w["storage"])) if w else None))
    for (pfrom, pto), w in wb.items():
        if (pfrom, pto) in stored or any(a <= pfrom and pto <= b for a, b in ranges):
            continue
        if abs(w["goods"]) < 0.01 and not any(abs(w[k]) > 0.01 for k in ("logist", "penalty", "acceptance",
                                                                         "cashback", "storage")):
            continue
        other = w["logist"] + w["penalty"] + w["acceptance"] + w["cashback"] + w["storage"]
        base, fee, payout = _calc(w["goods"], 0.0, 0.0, other, rate)
        weeks.append(dict(pfrom=pfrom, pto=pto, status="new", source="wb", goods=_r2(w["goods"]), ads=0.0,
                          transit=0.0, other=_r2(other), other_auto=_r2(other), other_adj=0.0,
                          deductions=_r2(other), base=base, fee=fee, payout=payout, note="", approved_by=None,
                          approved_at=None, wb_goods=_r2(w["goods"]), qty=int(w["qty"]), rebill=_r2(w["rebill"]),
                          parts=dict(logist=_r2(w["logist"]), penalty=_r2(w["penalty"]),
                                     acceptance=_r2(w["acceptance"]), cashback=_r2(w["cashback"]),
                                     storage=_r2(w["storage"]))))
    weeks.sort(key=lambda x: (x["pfrom"], x["pto"]))
    return weeks


def _stored_weeks() -> dict:
    out: dict = {}
    for r in db.fetchall("SELECT agent_id, pfrom, pto, ads, transit, other_adj, note, status, goods, other, fee, "
                         "payout, approved_by, approved_at, source FROM ag_weeks"):
        out.setdefault(int(r[0]), {})[(r[1], r[2])] = dict(
            ads=float(r[3] or 0), transit=float(r[4] or 0), other_adj=float(r[5] or 0), note=r[6] or "",
            status=r[7] or "draft", goods=float(r[8] or 0), other=float(r[9] or 0), fee=float(r[10] or 0),
            payout=float(r[11] or 0), approved_by=r[12], approved_at=r[13], source=r[14] or "wb")
    return out


def _payments() -> dict:
    out: dict = {}
    for r in db.fetchall("SELECT id, agent_id, pay_date, amount, doc, note, source, created_by, created_at "
                         "FROM ag_payments ORDER BY pay_date, id"):
        out.setdefault(int(r[1]), []).append(dict(id=r[0], pay_date=r[2], amount=_r2(r[3]), doc=r[4] or "",
                                                  note=r[5] or "", source=r[6] or "manual", created_by=r[7],
                                                  created_at=r[8]))
    return out


def _build() -> dict:
    _init()
    agents = _agents()
    bmap, own = _brand_map()
    wb = _wb_by_agent(bmap)
    stored = _stored_weeks()
    pays = _payments()
    brands_of: dict = {}
    for b, aid in bmap.items():
        brands_of.setdefault(aid, []).append(b)
    for a in agents:
        a["brands"] = sorted(brands_of.get(a["id"], []), key=lambda x: (x == NO_BRAND, x.lower()))
        a["weeks"] = _weeks_for(a, wb.get(a["id"], {}), stored.get(a["id"], {}))
        a["payments"] = pays.get(a["id"], [])
        appr = [w for w in a["weeks"] if w["status"] == "approved"]
        pend = [w for w in a["weeks"] if w["status"] != "approved"]
        a["accrued"] = _r2(sum(w["payout"] for w in appr))
        a["paid"] = _r2(sum(p["amount"] for p in a["payments"]))
        a["debt"] = _r2(a["accrued"] - a["paid"])
        a["pending_n"] = len(pend)
        a["pending_sum"] = _r2(sum(w["payout"] for w in pend))
        a["last_approved"] = appr[-1]["pto"] if appr else None
        a["fee_total"] = _r2(sum(w["fee"] for w in appr))
    return {"agents": agents, "own": sorted(own)}


# ── API: чтение ─────────────────────────────────────────────────────────────

def _summary(a: dict) -> dict:
    return {k: a[k] for k in ("id", "name", "legal", "inn", "rate", "active", "brands", "accrued", "paid", "debt",
                              "pending_n", "pending_sum", "last_approved", "fee_total")}


@router.get("/state")
async def state():
    if not enabled():
        raise HTTPException(404, "Раздел не включён для этого кабинета")
    data = await asyncio.to_thread(_build)

    def _meta():
        p = db.fetchall("SELECT pfrom, pto, loaded_at, bank FROM ag_periods ORDER BY pfrom DESC LIMIT 1")
        unassigned = db.fetchall(
            "SELECT w.brand, SUM(w.goods) FROM ag_wb w LEFT JOIN ag_brands b ON b.brand = w.brand "
            "WHERE b.brand IS NULL GROUP BY w.brand HAVING ABS(SUM(w.goods)) > 0.01 ORDER BY 2 DESC")
        return p, unassigned
    p, unassigned = await asyncio.to_thread(_meta)
    from config import CABINET_NAME
    return {"cabinet": CABINET_NAME,
            "agents": [_summary(a) for a in data["agents"]],
            "own": data["own"],
            "unassigned": [{"brand": b, "goods": _r2(g)} for b, g in unassigned],
            "wb": {"last_period": ({"from": p[0][0], "to": p[0][1], "loaded_at": p[0][2]} if p else None),
                   **{k: _state[k] for k in ("loading", "last_run", "last_error", "progress")}}}


@router.get("/agent/{agent_id}")
async def agent(agent_id: int):
    data = await asyncio.to_thread(_build)
    a = next((x for x in data["agents"] if x["id"] == agent_id), None)
    if not a:
        raise HTTPException(404, "Принципал не найден")
    a["ads_fact"] = await asyncio.to_thread(_ads_fact, a["brands"])
    return a


def _ads_fact(brands: list) -> list:
    """Фактический расход рекламы по артикулам брендов агента, по месяцам
    (из помесячной таблицы рекламы дашборда) — для сверки с пополнениями."""
    if not brands:
        return []
    nms: set = set()
    try:
        import catalog as _cat
        for nm, art in _cat.WB_ID_TO_ART.items():
            if (_cat.CATALOG.get(art) or {}).get("brand") in brands:
                nms.add(int(nm))
    except Exception:
        pass
    ph = ",".join("?" * len(brands))
    for (nm,) in db.fetchall(f"SELECT DISTINCT nm_id FROM ag_wb_nm WHERE brand IN ({ph})", tuple(brands)):
        nms.add(int(nm))
    if not nms:
        return []
    try:
        rows = db.fetchall("SELECT mk, nm_id, spend FROM adv_nm_spend")
    except Exception:
        return []
    by: dict = {}
    for mk, nm, sp in rows:
        if int(nm) in nms:
            by[mk] = by.get(mk, 0.0) + float(sp or 0)
    return [{"month": k, "spend": _r2(v)} for k, v in sorted(by.items())]


@router.get("/brands")
async def brands():
    def _q():
        _init()
        rows = db.fetchall(
            "SELECT w.brand, SUM(w.goods), SUM(w.qty), MIN(w.pfrom), MAX(w.pto), b.agent_id, b.own "
            "FROM ag_wb w LEFT JOIN ag_brands b ON b.brand = w.brand GROUP BY w.brand, b.agent_id, b.own")
        seen = {r[0] for r in rows}
        extra = db.fetchall("SELECT brand, agent_id, own FROM ag_brands")
        out = [{"brand": r[0], "goods": _r2(r[1]), "qty": int(r[2] or 0), "first": r[3], "last": r[4],
                "agent_id": r[5], "own": bool(r[6]), "assigned": r[5] is not None or bool(r[6])} for r in rows]
        out += [{"brand": b, "goods": 0.0, "qty": 0, "first": None, "last": None, "agent_id": aid,
                 "own": bool(o), "assigned": True} for b, aid, o in extra if b not in seen]
        out.sort(key=lambda x: -abs(x["goods"]))
        return out
    return {"brands": await asyncio.to_thread(_q), "agents": [
        {"id": a["id"], "name": a["name"]} for a in await asyncio.to_thread(_agents)]}


@router.get("/control")
async def control():
    """Сверка по неделям: WB перечислил (bankPayment из списка отчётов)
    против суммы «к перечислению» всех брендов минус удержания."""
    def _q():
        _init()
        per = db.fetchall("SELECT pfrom, pto, bank FROM ag_periods ORDER BY pfrom")
        sums = {(r[0], r[1]): r[2:] for r in db.fetchall(
            "SELECT pfrom, pto, SUM(goods), SUM(logist+penalty+acceptance+cashback+storage), SUM(deduction), "
            "SUM(addpay) FROM ag_wb GROUP BY pfrom, pto")}
        bmap, own = _brand_map()
        ag = {}
        for pfrom, pto, brand, goods in db.fetchall("SELECT pfrom, pto, brand, goods FROM ag_wb"):
            k = "agents" if brand in bmap else ("own" if brand in own else "unassigned")
            ag.setdefault((pfrom, pto), {"agents": 0.0, "own": 0.0, "unassigned": 0.0})[k] += float(goods or 0)
        out = []
        for pfrom, pto, bank in per:
            s = sums.get((pfrom, pto))
            if not s:
                continue
            goods, other, ded, add = (float(x or 0) for x in s)
            calc = goods - other - ded + add
            g = ag.get((pfrom, pto), {})
            out.append(dict(pfrom=pfrom, pto=pto, goods=_r2(goods), other=_r2(other), deduction=_r2(ded),
                            calc=_r2(calc), bank=_r2(bank) if bank is not None else None,
                            diff=_r2(bank - calc) if bank is not None else None,
                            agents=_r2(g.get("agents")), own=_r2(g.get("own")),
                            unassigned=_r2(g.get("unassigned"))))
        return out
    return {"weeks": await asyncio.to_thread(_q)}


# ── API: изменения ──────────────────────────────────────────────────────────

def _need_editor(request: Request):
    if _role(request) not in ("owner", "director"):
        raise HTTPException(403, "Изменять расчёты может владелец или директор")


@router.post("/agent")
async def save_agent(payload: dict, request: Request):
    _need_editor(request)
    name = str(payload.get("name") or "").strip()
    if not name:
        raise HTTPException(400, "Нужно название принципала")
    try:
        rate = round(float(payload.get("rate", 7)) / 100.0, 6)
    except (TypeError, ValueError):
        raise HTTPException(400, "Ставка — число, в процентах")
    if not 0 <= rate < 1:
        raise HTTPException(400, "Ставка от 0 до 100%")
    legal = str(payload.get("legal") or "").strip()
    inn = "".join(ch for ch in str(payload.get("inn") or "") if ch.isdigit())
    if inn and len(inn) not in (10, 12):
        raise HTTPException(400, "ИНН — 10 цифр (организация) или 12 (ИП)")
    aid = payload.get("id")

    def _save():
        _init()
        if aid:
            db.execute("UPDATE ag_agents SET name = ?, legal = ?, rate = ?, inn = ? WHERE id = ?",
                       (name, legal, rate, inn, int(aid)))
            return int(aid)
        n = db.fetchone("SELECT COALESCE(MAX(sort), 0) + 1 FROM ag_agents")[0]
        return _insert_id("INSERT INTO ag_agents (name, legal, rate, sort, active, inn) VALUES (?,?,?,?,1,?)",
                          (name, legal, rate, n, inn))
    new_id = await asyncio.to_thread(_save)
    await asyncio.to_thread(_log_action, _who(request), "agent", f"{new_id} {name} {rate}")
    return {"ok": True, "id": new_id}


@router.post("/brand")
async def save_brand(payload: dict, request: Request):
    _need_editor(request)
    brand = str(payload.get("brand") if payload.get("brand") is not None else "").strip()
    owner = str(payload.get("owner") or "")      # "agent:<id>" | "own" | ""
    aid, own = None, 0
    if owner.startswith("agent:"):
        aid = int(owner.split(":", 1)[1])
    elif owner == "own":
        own = 1

    def _save():
        _init()
        db.execute("DELETE FROM ag_brands WHERE brand = ?", (brand,))
        if aid or own:
            db.execute("INSERT INTO ag_brands (brand, agent_id, own) VALUES (?,?,?)", (brand, aid, own))
    await asyncio.to_thread(_save)
    await asyncio.to_thread(_log_action, _who(request), "brand", f"{brand!r} → {owner or 'не распределён'}")
    return {"ok": True}


def _money(v, field: str) -> float:
    if v in (None, ""):
        return 0.0
    try:
        return round(float(str(v).replace(" ", "").replace(" ", "").replace(",", ".")), 2)
    except ValueError:
        raise HTTPException(400, f"{field}: нужно число")


def _check_date(s: str, field: str) -> str:
    try:
        return date.fromisoformat(str(s)[:10]).isoformat()
    except ValueError:
        raise HTTPException(400, f"{field}: дата в формате ГГГГ-ММ-ДД")


@router.post("/week")
async def save_week(payload: dict, request: Request):
    """Черновик недели: реклама, транзит, корректировка прочих, примечание."""
    _need_editor(request)
    aid = int(payload.get("agent_id") or 0)
    pfrom = _check_date(payload.get("pfrom"), "pfrom")
    pto = _check_date(payload.get("pto"), "pto")
    vals = (_money(payload.get("ads"), "ВБ продвижение"), _money(payload.get("transit"), "Транзит"),
            _money(payload.get("other_adj"), "Корректировка"), str(payload.get("note") or "")[:300])

    def _save():
        _init()
        with _LOCK:
            row = db.fetchone("SELECT status FROM ag_weeks WHERE agent_id = ? AND pfrom = ? AND pto = ?",
                              (aid, pfrom, pto))
            if row and row[0] == "approved":
                raise HTTPException(409, "Неделя утверждена — сначала снимите утверждение")
            if row:
                db.execute("UPDATE ag_weeks SET ads = ?, transit = ?, other_adj = ?, note = ? "
                           "WHERE agent_id = ? AND pfrom = ? AND pto = ?", (*vals, aid, pfrom, pto))
            else:
                db.execute("INSERT INTO ag_weeks (agent_id, pfrom, pto, ads, transit, other_adj, note, status, source) "
                           "VALUES (?,?,?,?,?,?,?,'draft','wb')", (aid, pfrom, pto, *vals))
    await asyncio.to_thread(_save)
    await asyncio.to_thread(_log_action, _who(request), "week", f"{aid} {pfrom}…{pto} {vals}")
    return {"ok": True}


@router.post("/week/approve")
async def approve_week(payload: dict, request: Request):
    _need_editor(request)
    aid = int(payload.get("agent_id") or 0)
    pfrom = _check_date(payload.get("pfrom"), "pfrom")
    pto = _check_date(payload.get("pto"), "pto")
    who = _who(request)

    def _do():
        data = _build()
        a = next((x for x in data["agents"] if x["id"] == aid), None)
        if not a:
            raise HTTPException(404, "Принципал не найден")
        w = next((x for x in a["weeks"] if x["pfrom"] == pfrom and x["pto"] == pto), None)
        if not w:
            raise HTTPException(404, "Неделя не найдена")
        if w["status"] == "approved":
            return w
        now = datetime.utcnow().isoformat(timespec="seconds")
        with _LOCK:
            if w["status"] == "new":
                db.execute("INSERT INTO ag_weeks (agent_id, pfrom, pto, ads, transit, other_adj, note, status, source) "
                           "VALUES (?,?,?,0,0,0,'','draft','wb')", (aid, pfrom, pto))
            db.execute("UPDATE ag_weeks SET status = 'approved', goods = ?, other = ?, fee = ?, payout = ?, "
                       "approved_by = ?, approved_at = ? WHERE agent_id = ? AND pfrom = ? AND pto = ?",
                       (w["goods"], w["other"], w["fee"], w["payout"], who, now, aid, pfrom, pto))
        return w
    w = await asyncio.to_thread(_do)
    await asyncio.to_thread(_log_action, who, "approve", f"{aid} {pfrom}…{pto} к выплате {w['payout']}")
    return {"ok": True}


@router.post("/week/reopen")
async def reopen_week(payload: dict, request: Request):
    _need_editor(request)
    aid = int(payload.get("agent_id") or 0)
    pfrom = _check_date(payload.get("pfrom"), "pfrom")
    pto = _check_date(payload.get("pto"), "pto")

    def _do():
        row = db.fetchone("SELECT source FROM ag_weeks WHERE agent_id = ? AND pfrom = ? AND pto = ?", (aid, pfrom, pto))
        if not row:
            raise HTTPException(404, "Неделя не найдена")
        if row[0] == "registry":
            raise HTTPException(409, "Неделя перенесена из реестра бухгалтерии — она не пересчитывается. "
                                     "Чтобы изменить, загрузите исправленный реестр.")
        db.execute("UPDATE ag_weeks SET status = 'draft', approved_by = NULL, approved_at = NULL "
                   "WHERE agent_id = ? AND pfrom = ? AND pto = ?", (aid, pfrom, pto))
    await asyncio.to_thread(_do)
    await asyncio.to_thread(_log_action, _who(request), "reopen", f"{aid} {pfrom}…{pto}")
    return {"ok": True}


@router.post("/payment")
async def add_payment(payload: dict, request: Request):
    _need_editor(request)
    aid = int(payload.get("agent_id") or 0)
    d = _check_date(payload.get("pay_date"), "Дата")
    amount = _money(payload.get("amount"), "Сумма")
    if not amount:
        raise HTTPException(400, "Сумма не может быть нулевой")
    who = _who(request)

    def _do():
        _init()
        if not db.fetchone("SELECT 1 FROM ag_agents WHERE id = ?", (aid,)):
            raise HTTPException(404, "Принципал не найден")
        return _insert_id("INSERT INTO ag_payments (agent_id, pay_date, amount, doc, note, source, created_by, "
                          "created_at) VALUES (?,?,?,?,?,'manual',?,?)",
                          (aid, d, amount, str(payload.get("doc") or "")[:100], str(payload.get("note") or "")[:300],
                           who, datetime.utcnow().isoformat(timespec="seconds")))
    pid = await asyncio.to_thread(_do)
    await asyncio.to_thread(_log_action, who, "payment", f"{aid} {d} {amount}")
    return {"ok": True, "id": pid}


@router.delete("/payment/{pid}")
async def delete_payment(pid: int, request: Request):
    _need_editor(request)
    row = await asyncio.to_thread(db.fetchone, "SELECT agent_id, pay_date, amount FROM ag_payments WHERE id = ?", (pid,))
    if not row:
        raise HTTPException(404, "Платёж не найден")
    await asyncio.to_thread(db.execute, "DELETE FROM ag_payments WHERE id = ?", (pid,))
    await asyncio.to_thread(_log_action, _who(request), "payment-delete", f"{row}")
    return {"ok": True}


@router.post("/refresh")
async def refresh(request: Request, payload: dict | None = None):
    _need_editor(request)
    if _state["loading"]:
        return {"ok": True, "detail": "Загрузка уже идёт"}
    force_from = ""
    if payload and payload.get("from"):
        force_from = _check_date(payload["from"], "from")
    asyncio.create_task(load_wb(force_from))
    return {"ok": True, "detail": "Загрузка запущена: WB отдаёт неделю примерно за минуту"}


@router.get("/log")
async def action_log():
    rows = await asyncio.to_thread(db.fetchall, "SELECT at, who, action, detail FROM ag_log ORDER BY id DESC LIMIT 200")
    return {"log": [{"at": r[0], "who": r[1], "action": r[2], "detail": r[3]} for r in rows]}


# ── Импорт реестра бухгалтерии (xlsx) ───────────────────────────────────────

_PERIOD_RE = re.compile(r"^\s*(\d\d)\.(\d\d)\.(\d{4})\s*-\s*(\d\d)\.(\d\d)\.(\d{4})\s*$")


def _parse_registry(data: bytes) -> dict:
    """Лист на агента: строки «ДД.ММ.ГГГГ-ДД.ММ.ГГГГ», колонки по заголовкам
    («К перечислению…», «ВБ продвижение», «транзитные», «Прочие расходы»,
    «Сумма агентского», «Сумма к выплате», «Переведено»)."""
    import openpyxl
    wb = openpyxl.load_workbook(io.BytesIO(data), data_only=True, read_only=True)
    wbf = openpyxl.load_workbook(io.BytesIO(data), data_only=False, read_only=True)
    out = {}
    for ws in wb.worksheets:
        grid = [list(r) for r in ws.iter_rows(min_row=1, max_row=60, values_only=True)]
        fgrid = [list(r) for r in wbf[ws.title].iter_rows(min_row=1, max_row=60, values_only=True)]
        if len(grid) < 4:
            continue
        hdr = {}
        for ri in (1, 2):
            for ci, v in enumerate(grid[ri] if ri < len(grid) else []):
                if isinstance(v, str):
                    hdr.setdefault(ci, v.strip())

        def find(*keys):
            for ci in sorted(hdr):
                if any(k.lower() in hdr[ci].lower() for k in keys):
                    return ci
        cols = dict(goods=find("К перечислению Продавцу", "Сумма перевода принципалу"), ads=find("ВБ продвижение"),
                    transit=find("транзитные"), other=find("Прочие расходы"), fee=find("Сумма агентского"),
                    payout=find("Сумма к выплате"), paid=find("Переведено"), rate=find("Комиссия"))
        if cols["goods"] is None or cols["payout"] is None:
            continue
        rows = []
        for ri, r in enumerate(grid[3:], 3):
            m = _PERIOD_RE.match(str(r[0] or ""))
            if not m:
                continue
            d1, m1, y1, d2, m2, y2 = m.groups()

            def g(k):
                ci = cols[k]
                v = r[ci] if ci is not None and ci < len(r) else None
                return float(v) if isinstance(v, (int, float)) else None
            row = dict(pfrom=f"{y1}-{m1}-{d1}", pto=f"{y2}-{m2}-{d2}", **{k: g(k) for k in cols})
            # итог «Переведено», поставленный в строку будущей недели (=K4, =SUM(K…)) — не платёж
            ci = cols["paid"]
            if ci is not None and ri < len(fgrid) and ci < len(fgrid[ri]):
                fv = fgrid[ri][ci]
                if isinstance(fv, str) and fv.startswith("="):
                    from openpyxl.utils import get_column_letter
                    L = get_column_letter(ci + 1)
                    if re.search(rf"(?<![A-Z]){L}[1-4](?!\d)", fv) or re.search(rf"SUM\(\s*{L}\d+\s*:", fv, re.I):
                        row["paid"] = None
            rows.append(row)
        out[ws.title] = rows
    return out


def _match_agent(sheet: str, agents: list) -> dict | None:
    s = sheet.lower().replace("-", " ")
    words = [w for w in re.split(r"\s+", s) if len(w) >= 2]
    for a in agents:
        n = a["name"].lower()
        if words and words[0] in n:
            return a
    for a in agents:
        n = a["name"].lower()
        if any(w in n for w in words if len(w) >= 4):
            return a
    return None


@router.post("/import-registry")
async def import_registry(request: Request, file: UploadFile = File(...)):
    """Переносит утверждённые недели и выплаты из Excel-реестра бухгалтерии.
    Повторная загрузка заменяет ранее перенесённое из реестра (ручные недели
    и платежи не трогает)."""
    _need_editor(request)
    data = await file.read()
    if len(data) > 15 * 1024 * 1024:
        raise HTTPException(413, "Файл больше 15 МБ")
    try:
        sheets = await asyncio.to_thread(_parse_registry, data)
    except Exception as e:
        raise HTTPException(400, f"Не удалось прочитать Excel: {str(e)[:150]}")
    who = _who(request)

    def _do():
        _init()
        agents = _agents()
        report = []
        now = datetime.utcnow().isoformat(timespec="seconds")
        with _LOCK:
            for sheet, rows in sheets.items():
                a = _match_agent(sheet, agents)
                weeks = [r for r in rows if r["goods"] is not None]
                if not a:
                    if weeks:
                        report.append({"sheet": sheet, "agent": None, "weeks": 0, "payments": 0,
                                       "note": "принципал не найден — создайте его и загрузите снова"})
                    continue
                db.execute("DELETE FROM ag_weeks WHERE agent_id = ? AND source = 'registry'", (a["id"],))
                db.execute("DELETE FROM ag_payments WHERE agent_id = ? AND source = 'registry'", (a["id"],))
                nw = npay = 0
                for r in weeks:
                    db.execute("DELETE FROM ag_weeks WHERE agent_id = ? AND pfrom = ? AND pto = ?",
                               (a["id"], r["pfrom"], r["pto"]))
                    ads, tr, oth = r["ads"] or 0.0, r["transit"] or 0.0, r["other"] or 0.0
                    fee = r["fee"] or 0.0
                    payout = r["payout"] if r["payout"] is not None else r["goods"] - ads - tr - oth - fee
                    db.execute("INSERT INTO ag_weeks (agent_id, pfrom, pto, ads, transit, other_adj, note, status, "
                               "goods, other, fee, payout, approved_by, approved_at, source) "
                               "VALUES (?,?,?,?,?,0,'из реестра','approved',?,?,?,?,?,?,'registry')",
                               (a["id"], r["pfrom"], r["pto"], round(ads, 2), round(tr, 2), round(r["goods"], 2),
                                round(oth, 2), round(fee, 2), round(payout, 2), who, now))
                    nw += 1
                for r in rows:
                    if r["paid"]:
                        db.execute("INSERT INTO ag_payments (agent_id, pay_date, amount, doc, note, source, "
                                   "created_by, created_at) VALUES (?,?,?,'',?,'registry',?,?)",
                                   (a["id"], r["pto"], round(r["paid"], 2),
                                    f"из реестра, строка {_ru_period(r['pfrom'], r['pto'])}", who, now))
                        npay += 1
                rate = next((r["rate"] for r in rows if r.get("rate") and 0 < r["rate"] < 1), None)
                if rate:
                    db.execute("UPDATE ag_agents SET rate = ? WHERE id = ?", (round(rate, 6), a["id"]))
                report.append({"sheet": sheet, "agent": a["name"], "weeks": nw, "payments": npay})
        return report
    report = await asyncio.to_thread(_do)
    await asyncio.to_thread(_log_action, who, "import-registry", str(report)[:500])
    return {"ok": True, "report": report}


# ── Выгрузки xlsx ───────────────────────────────────────────────────────────

def _ru_period(pfrom: str, pto: str) -> str:
    f = lambda s: f"{s[8:10]}.{s[5:7]}.{s[:4]}"
    return f"{f(pfrom)}-{f(pto)}"


def _xlsx_response(wb, name: str) -> Response:
    from urllib.parse import quote
    buf = io.BytesIO()
    wb.save(buf)
    return Response(buf.getvalue(),
                    media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"})


def _styles():
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    thin = Side(style="thin", color="BFBFBF")
    return dict(head=Font(bold=True), head_fill=PatternFill("solid", fgColor="F2F2F2"),
                wrap=Alignment(wrap_text=True, vertical="top"), border=Border(top=thin, bottom=thin, left=thin, right=thin),
                money="#,##0.00;[Red]-#,##0.00", bold=Font(bold=True), title=Font(bold=True, size=13),
                grey=Font(color="808080"))


def _sheet_title(name: str, used: set) -> str:
    t = re.sub(r"[\[\]\*\?/\\:]", " ", name)[:31].strip() or "Лист"
    base, i = t, 2
    while t in used:
        t = f"{base[:28]} {i}"
        i += 1
    used.add(t)
    return t


def _write_table(ws, row0: int, headers: list, rows: list, money_cols: set, widths: list, st: dict,
                 total: dict | None = None) -> int:
    for ci, h in enumerate(headers, 1):
        c = ws.cell(row=row0, column=ci, value=h)
        c.font, c.fill, c.alignment, c.border = st["head"], st["head_fill"], st["wrap"], st["border"]
    for ri, r in enumerate(rows, row0 + 1):
        for ci, v in enumerate(r, 1):
            c = ws.cell(row=ri, column=ci, value=v)
            c.border = st["border"]
            if ci - 1 in money_cols:
                c.number_format = st["money"]
    end = row0 + len(rows)
    if total is not None and rows:
        from openpyxl.utils import get_column_letter
        tr = end + 1
        ws.cell(row=tr, column=1, value=total.get("label", "Итого")).font = st["bold"]
        for ci in money_cols:
            if ci in total.get("skip", ()):
                continue
            L = get_column_letter(ci + 1)
            c = ws.cell(row=tr, column=ci + 1, value=f"=SUM({L}{row0 + 1}:{L}{end})")
            c.number_format, c.font = st["money"], st["bold"]
        end = tr
    for ci, w in enumerate(widths, 1):
        from openpyxl.utils import get_column_letter
        ws.column_dimensions[get_column_letter(ci)].width = w
    return end


_STATUS = {"approved": "утверждено", "draft": "черновик", "new": "новая"}


@router.get("/export/registry.xlsx")
async def export_registry():
    """Реестр в привычном бухгалтерии виде: лист на агента + «Выплаты» + «Сводка»."""
    data = await asyncio.to_thread(_build)

    def _make():
        from openpyxl import Workbook
        st = _styles()
        wb = Workbook()
        ws0 = wb.active
        ws0.title = "Сводка"
        ws0["A1"] = "Расчёты с принципалами"
        ws0["A1"].font = st["title"]
        ws0["A2"] = f"Сформировано {datetime.now().strftime('%d.%m.%Y %H:%M')}. Долг = к выплате по утверждённым неделям − выплачено."
        ws0["A2"].font = st["grey"]
        sm = [[a["name"], a["legal"], ", ".join(b or "(без бренда)" for b in a["brands"]), round(a["rate"] * 100, 4),
               _ru_date(a["last_approved"]), a["accrued"], a["paid"], a["debt"], a["pending_n"], a["pending_sum"]]
              for a in data["agents"]]
        _write_table(ws0, 4, ["Принципал", "Юр. лицо", "Бренды", "Ставка, %", "Утверждено по", "Начислено к выплате",
                              "Выплачено", "Долг принципалу", "Неутв. недель", "Неутв. к выплате"],
                     sm, {5, 6, 7, 9}, [26, 22, 30, 9, 13, 18, 16, 16, 10, 16], st,
                     total={"label": "Итого"})
        ws0.freeze_panes = "A5"
        used = {"Сводка"}
        hdr = ["Отчётный период", "К перечислению продавцу за реализованный товар", "Удержания — всего",
               "ВБ продвижение", "Транзитные поставки", "Прочие расходы (логистика, штрафы, приёмка, баллы)",
               "Выплата до удержания комиссии агента", "Ставка", "Сумма агентского вознаграждения",
               "Сумма к выплате", "Переведено средств", "Долг нарастающим итогом", "Статус", "Примечание"]
        for a in data["agents"]:
            ws = wb.create_sheet(_sheet_title(a["name"], used))
            ws["A1"] = a["name"] + (f" — {a['legal']}" if a["legal"] else "")
            ws["A1"].font = st["title"]
            ws["A2"] = "Бренды: " + (", ".join(b or "(без бренда)" for b in a["brands"]) or "—")
            ws["A2"].font = st["grey"]
            pays = a["payments"]
            rows, bal = [], 0.0
            for w in a["weeks"]:
                paid = sum(p["amount"] for p in pays if w["pfrom"] <= p["pay_date"] <= w["pto"])
                if w["status"] == "approved":
                    bal += w["payout"]
                bal -= paid
                rows.append([_ru_period(w["pfrom"], w["pto"]), w["goods"], w["deductions"], w["ads"], w["transit"],
                             w["other"], w["base"], a["rate"],
                             w["fee"], w["payout"], paid or None, round(bal, 2), _STATUS.get(w["status"], w["status"]),
                             w["note"]])
            outside = sum(p["amount"] for p in pays) - sum(r[10] or 0 for r in rows)
            end = _write_table(ws, 4, hdr, rows, {1, 2, 3, 4, 5, 6, 8, 9, 10, 11},
                               [24, 18, 15, 15, 13, 18, 18, 8, 16, 16, 16, 16, 12, 30], st,
                               total={"label": "Итого", "skip": {11}})
            for r in range(5, 5 + len(rows)):
                ws.cell(row=r, column=8).number_format = "0.0%"
            if abs(outside) > 0.005:
                ws.cell(row=end + 2, column=1,
                        value=f"Выплаты вне недель отчёта: {outside:,.2f} ₽ (см. лист «Выплаты»)".replace(",", " "))
            ws.freeze_panes = "B5"
        wp = wb.create_sheet(_sheet_title("Выплаты", used))
        prow = []
        names = {a["id"]: a["name"] for a in data["agents"]}
        for a in data["agents"]:
            for p in a["payments"]:
                prow.append([_ru_date(p["pay_date"]), names[a["id"]], p["amount"], p["doc"], p["note"],
                             "реестр" if p["source"] == "registry" else (p["created_by"] or "")])
        prow.sort(key=lambda r: (r[0][6:] + r[0][3:5] + r[0][:2], r[1]))
        _write_table(wp, 1, ["Дата", "Принципал", "Сумма", "Платёжка", "Примечание", "Внёс"], prow, {2},
                     [12, 26, 16, 14, 40, 14], st, total={"label": "Итого"})
        wp.freeze_panes = "A2"
        return wb
    wb = await asyncio.to_thread(_make)
    return _xlsx_response(wb, f"Реестр по принципалам {date.today().strftime('%d.%m.%Y')}.xlsx")


def _ru_date(s) -> str:
    return f"{s[8:10]}.{s[5:7]}.{s[:4]}" if s else ""


@router.get("/export/topay.xlsx")
async def export_topay():
    """Реестр к оплате: долг по утверждённым неделям, по каждому принципалу."""
    data = await asyncio.to_thread(_build)

    def _make():
        from openpyxl import Workbook
        st = _styles()
        wb = Workbook()
        ws = wb.active
        ws.title = "К оплате"
        ws["A1"] = f"Реестр к оплате принципалам на {date.today().strftime('%d.%m.%Y')}"
        ws["A1"].font = st["title"]
        ws["A2"] = "Только утверждённые недели. Неутверждённые — справочно, к оплате не включены."
        ws["A2"].font = st["grey"]
        rows = [[a["name"], a["legal"], _ru_date(a["last_approved"]), a["accrued"], a["paid"], a["debt"],
                 a["pending_sum"]] for a in data["agents"] if abs(a["debt"]) > 0.005 or a["pending_n"]]
        _write_table(ws, 4, ["Принципал", "Юр. лицо", "Утверждено по", "Начислено", "Выплачено", "К оплате сейчас",
                             "Справочно: неутверждённые недели"], rows, {3, 4, 5, 6},
                     [28, 26, 14, 18, 18, 18, 22], st, total={"label": "Итого"})
        ws.freeze_panes = "A5"
        return wb
    wb = await asyncio.to_thread(_make)
    return _xlsx_response(wb, f"К оплате принципалам {date.today().strftime('%d.%m.%Y')}.xlsx")


@router.get("/export/report.xlsx")
async def export_report(agent_id: int, month: str):
    """Отчёт агента за месяц: недели месяца + продажи по артикулам."""
    if not re.match(r"^\d{4}-\d\d$", month or ""):
        raise HTTPException(400, "month — ГГГГ-ММ")
    data = await asyncio.to_thread(_build)
    a = next((x for x in data["agents"] if x["id"] == agent_id), None)
    if not a:
        raise HTTPException(404, "Принципал не найден")
    weeks = [w for w in a["weeks"] if w["pto"][:7] == month or w["pfrom"][:7] == month]
    weeks = [w for w in weeks if w["pfrom"][:7] == month]

    def _nm():
        if not a["brands"]:
            return []
        ph = ",".join("?" * len(a["brands"]))
        return db.fetchall(
            f"SELECT vendor, nm_id, subject, title, brand, SUM(qty), SUM(goods) FROM ag_wb_nm "
            f"WHERE brand IN ({ph}) AND pfrom >= ? AND pfrom <= ? GROUP BY vendor, nm_id, subject, title, brand "
            f"ORDER BY 7 DESC", (*a["brands"], f"{month}-01", f"{month}-31"))
    nm_rows = await asyncio.to_thread(_nm)

    def _make():
        from openpyxl import Workbook
        st = _styles()
        wb = Workbook()
        ws = wb.active
        ws.title = "Отчёт агента"
        y, m = month.split("-")
        months = ["", "январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь",
                  "октябрь", "ноябрь", "декабрь"]
        ws["A1"] = f"Отчёт агента за {months[int(m)]} {y}"
        ws["A1"].font = st["title"]
        ws["A2"] = f"Принципал: {a['name']}" + (f" ({a['legal']})" if a["legal"] else "")
        ws["A3"] = f"Бренды: {', '.join(b or '(без бренда)' for b in a['brands'])}.  Ставка вознаграждения: {round(a['rate'] * 100, 4):g}%"
        ws["A3"].font = st["grey"]
        rows = [[_ru_period(w["pfrom"], w["pto"]), w["goods"], w["ads"], w["transit"], w["other"], w["base"], w["fee"],
                 w["payout"], _STATUS.get(w["status"], w["status"])] for w in weeks]
        end = _write_table(ws, 5, ["Неделя отчёта WB", "К перечислению за товар", "ВБ продвижение", "Транзит",
                                   "Прочие расходы", "Выплата до комиссии", "Вознаграждение агента", "К выплате",
                                   "Статус"], rows, {1, 2, 3, 4, 5, 6, 7},
                           [24, 18, 15, 12, 15, 18, 18, 16, 12], st, total={"label": "Итого за месяц"})
        paid = sum(p["amount"] for p in a["payments"] if p["pay_date"][:7] == month)
        ws.cell(row=end + 2, column=1, value="Выплачено в этом месяце")
        c = ws.cell(row=end + 2, column=8, value=paid)
        c.number_format = st["money"]
        ws.cell(row=end + 3, column=1, value="Долг принципалу на сегодня (все утверждённые недели − все выплаты)")
        c = ws.cell(row=end + 3, column=8, value=a["debt"])
        c.number_format, c.font = st["money"], st["bold"]
        ws.cell(row=end + 5, column=1, value="Агент ____________________        Принципал ____________________")
        ws2 = wb.create_sheet("Продажи по артикулам")
        r2 = [[v or "", int(nm), s or "", t or "", b or "(без бренда)", int(q or 0), float(g or 0)]
              for v, nm, s, t, b, q, g in nm_rows]
        _write_table(ws2, 1, ["Артикул продавца", "Артикул WB", "Предмет", "Наименование", "Бренд",
                              "Продано, шт (нетто)", "К перечислению"], r2, {6},
                     [24, 13, 20, 50, 14, 12, 16], st, total={"label": "Итого"})
        ws2.freeze_panes = "A2"
        return wb
    wb = await asyncio.to_thread(_make)
    return _xlsx_response(wb, f"Отчёт агента принципалу {a['name']} {month}.xlsx")


# ── Недельный расчёт для 1С (файл бухгалтерии) — onec_report.py ─────────────

@router.get("/onec/weeks")
async def onec_weeks():
    import onec_report as oc

    def _q():
        _init()
        oc._init()
        loaded = {(a, b): t for a, b, t in db.fetchall("SELECT pfrom, pto, loaded_at FROM onec_week")}
        rows = db.fetchall("SELECT pfrom, pto FROM ag_periods ORDER BY pfrom DESC")
        return [{"pfrom": a, "pto": b, "week": date.fromisoformat(a).isocalendar()[1],
                 "loaded_at": loaded.get((a, b))} for a, b in rows[:12]]
    return {"weeks": await asyncio.to_thread(_q), "loading": oc._state["loading"],
            "progress": oc._state["progress"], "error": oc._state["error"]}


@router.post("/onec/load")
async def onec_load(payload: dict):
    import onec_report as oc
    pfrom = _check_date(str(payload.get("pfrom") or ""), "pfrom")
    pto = _check_date(str(payload.get("pto") or ""), "pto")
    if oc._state["loading"]:
        raise HTTPException(409, "Уже загружается неделя " + oc._state["loading"])
    asyncio.create_task(oc.load(pfrom, pto))
    return {"ok": True}


@router.get("/onec/week")
async def onec_week(pfrom: str, pto: str):
    import onec_report as oc
    try:
        res = await asyncio.to_thread(oc.compute, _check_date(pfrom, "pfrom"), _check_date(pto, "pto"))
    except LookupError as e:
        raise HTTPException(404, str(e))
    for c in res["cols"]:
        c.update(oc.col_totals(c))
        c.pop("m"); c.pop("b")
    return res


@router.post("/onec/adj")
async def onec_adj(payload: dict, request: Request):
    import onec_report as oc
    _need_editor(request)
    pfrom = _check_date(str(payload.get("pfrom") or ""), "pfrom")
    pto = _check_date(str(payload.get("pto") or ""), "pto")
    kind = str(payload.get("kind") or "")
    if kind not in ("", "promo", "media", "hold"):
        raise HTTPException(400, "kind")
    await asyncio.to_thread(oc.set_adj, pfrom, pto, str(payload.get("srid") or "")[:80], kind,
                            str(payload.get("entity") or "")[:20])
    _log_action(_who(request), "onec_adj", f"{pfrom} {payload.get('srid')} {kind} {payload.get('entity')}")
    return {"ok": True}


@router.get("/onec/xlsx")
async def onec_xlsx(pfrom: str, pto: str):
    import onec_report as oc
    from urllib.parse import quote
    try:
        res = await asyncio.to_thread(oc.compute, _check_date(pfrom, "pfrom"), _check_date(pto, "pto"))
    except LookupError as e:
        raise HTTPException(404, str(e))
    body, fname = await asyncio.to_thread(oc.build_xlsx, res)
    return Response(body, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f"attachment; filename=\"onec.xlsx\"; filename*=UTF-8''{quote(fname)}"})


@router.get("/onec/export")
async def onec_export(pfrom: str, pto: str):
    """Неделя для обработки 1С «Отчёт комитенту»: принципалы, товары по артикулам, удержания WB, вознаграждение.
    Доступ — сессия дашборда или заголовок X-Onec-Token (только этот адрес)."""
    import onec_report as oc
    try:
        return await asyncio.to_thread(oc.export, _check_date(pfrom, "pfrom"), _check_date(pto, "pto"))
    except LookupError as e:
        raise HTTPException(404, str(e))


@router.get("/onec/ads_raw")
async def onec_ads_raw(pfrom: str, pto: str, request: Request):
    """Служебное: сырые списания по рекламе, сохранённые при загрузке недели (для сверки окна)."""
    import onec_report as oc
    _need_editor(request)
    st = await asyncio.to_thread(oc._stored, _check_date(pfrom, "pfrom"), _check_date(pto, "pto"))
    if not st:
        raise HTTPException(404, "Неделя не загружена")
    return {"records": st[1].get("records") or [], "camps": st[1].get("camps") or {}}
