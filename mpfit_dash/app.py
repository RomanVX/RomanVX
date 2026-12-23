"""Аналитический дашборд МПФИТ (фулфилмент Market Partners).

Отдельный лёгкий сервис Render: свой процесс и память, общая база
mp-postgres со своей схемой (DB_SCHEMA=mpfit). Пул соединений берём из
backend/db.py — тот же проверенный код, что у кабинетов Biomed/ФК.

Env: DATABASE_URL, DB_SCHEMA=mpfit, MPFIT_TOKEN (когда выдадут),
DASH_USER / DASH_PASSWORD (вход в дашборд, Basic Auth).
"""
import asyncio
import httpx
import base64
import logging
import os
import secrets
import sys
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))
import portal  # noqa: E402
import db  # noqa: E402  (backend/db.py: пул Postgres + схема)

import mpfit_client  # noqa: E402
import report  # noqa: E402
import store  # noqa: E402
import clients_mp  # noqa: E402
import sync  # noqa: E402
import tg_relay  # noqa: E402

logging.basicConfig(level=logging.INFO)
_log = logging.getLogger("mpfit_dash")
HERE = Path(__file__).resolve().parent
app = FastAPI(title="MPFIT Analytics")
app.mount("/static", StaticFiles(directory=str(HERE / "static")), name="static")

_PUBLIC = ("/health", "/api/auth/portal/exchange")


@app.post("/api/auth/portal/exchange")
async def portal_exchange(request: Request):
    return await portal.exchange(request, "mpfit")
# «Упаковка КИЗ» открыта без пароля (рабочее место упаковщика); финансы и
# остальной дашборд — по-прежнему под Basic Auth
_PUBLIC_PREFIX = ("/kiz", "/api/kiz/", "/static/kiz-parse.js", "/static/bwip-js-min.js")


def _basic_ok(request: Request) -> bool:
    user = (os.environ.get("DASH_USER") or "admin").strip()
    pwd = (os.environ.get("DASH_PASSWORD") or "").strip()
    auth = request.headers.get("authorization", "")
    if not pwd or not auth.lower().startswith("basic "):
        return False
    try:
        u, _, p = base64.b64decode(auth[6:]).decode().partition(":")
        return secrets.compare_digest(u, user) and secrets.compare_digest(p, pwd)
    except Exception:
        return False


# PIN «Упаковки КИЗ»: хеш в kv (ставится из закрытого дашборда) или env KIZ_PIN.
# Защита от перебора: 10 неверных PIN с одного IP — блок на 15 минут.
_pin_fail: dict = {}


def _pin_hash(pin: str) -> str:
    import hashlib
    return hashlib.sha256(("mpfit-kiz:" + pin).encode()).hexdigest()


def _kiz_pin_state(request: Request) -> str:
    """ok | none (PIN не задан) | need | locked"""
    import time
    env_pin = (os.environ.get("KIZ_PIN") or "").strip()
    stored = env_pin and _pin_hash(env_pin) or store.kv_get("kiz_pin_hash")
    if not stored:
        return "none"
    ip = (request.headers.get("x-forwarded-for") or (request.client.host if request.client else "")).split(",")[0].strip()
    fails, until = _pin_fail.get(ip, (0, 0))
    if until > time.time():
        return "locked"
    pin = request.cookies.get("kiz_pin") or request.headers.get("x-kiz-pin") or ""
    if pin and secrets.compare_digest(_pin_hash(pin), stored):
        _pin_fail.pop(ip, None)
        return "ok"
    if pin:
        fails += 1
        _pin_fail[ip] = (0, time.time() + 900) if fails >= 10 else (fails, 0)
    return "need"


@app.middleware("http")
async def basic_auth(request: Request, call_next):
    """Финансы внутри — без пароля не пускаем. Пока DASH_PASSWORD не задан,
    сервис закрыт целиком (кроме /health для проверок Render).
    «Упаковка КИЗ»: страница открыта, её API — по PIN (или паролю дашборда)."""
    path = request.url.path
    if path.startswith("/tg/"):                   # релей бота «Ночной сказки»: своя проверка по токену бота
        return await tg_relay.handle(request)
    if path in _PUBLIC or path.startswith(_PUBLIC_PREFIX):
        # PIN для «Упаковки КИЗ» отключён по просьбе владельца (11.11.2026): страница и её API
        # открыты всем, у кого есть адрес. Вернуть проверку — раскомментировать блок ниже.
        # if path.startswith("/api/kiz/") and not _basic_ok(request):
        #     st = await asyncio.to_thread(_kiz_pin_state, request)
        #     if st == "locked":
        #         return JSONResponse({"error": "pin_locked", "message": "Слишком много неверных PIN. Подождите 15 минут."}, status_code=429)
        #     if st == "need":
        #         return JSONResponse({"error": "pin", "message": "Нужен PIN"}, status_code=401)
        return await call_next(request)
    request.state.portal_user = await asyncio.to_thread(portal.dashboard_user, request, "mpfit")
    if request.state.portal_user:
        return await call_next(request)
    if not (os.environ.get("DASH_PASSWORD") or "").strip():
        return Response("Задайте DASH_PASSWORD в настройках Render", status_code=503)
    if not _basic_ok(request):
        return Response(status_code=401, headers={"WWW-Authenticate": 'Basic realm="MPFIT"'})
    return await call_next(request)


_bg: set = set()


@app.on_event("startup")
async def _startup():
    await asyncio.to_thread(store.init)
    await asyncio.to_thread(clients_mp.init)
    t = asyncio.create_task(sync.loop())
    _bg.add(t)
    t2 = asyncio.create_task(clients_mp.loop())
    _bg.add(t2)


def _user(request: Request) -> str:
    if portal_user := getattr(request.state, "portal_user", None):
        return portal_user["login"]
    auth = request.headers.get("authorization", "")
    try:
        return base64.b64decode(auth[6:]).decode().partition(":")[0]
    except Exception:
        return ""


@app.get("/health")
async def health():
    return {"ok": True}


@app.get("/api/status")
async def status():
    """Состояние среды: база, схема, токен МПФИТ и живая проверка API."""
    out: dict = {"db": None, "schema": db.DB_SCHEMA or "public",
                 "mpfit_token": bool(mpfit_client.token()), "mpfit": None}
    try:
        await asyncio.to_thread(
            db.execute, "CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)")
        out["db"] = "postgres" if db.IS_PG else "sqlite"
    except Exception as e:
        out["db"] = f"ошибка: {str(e)[:200]}"
    if out["mpfit_token"]:
        try:
            out["mpfit"] = await mpfit_client.ping()
        except Exception as e:
            out["mpfit"] = {"ok": False, "error": str(e)[:300]}
    out["sync"] = {k: v for k, v in sync.state.items()}
    return JSONResponse(out)


async def _t(fn, *a):
    return await asyncio.to_thread(fn, *a)


@app.get("/api/summary")
async def api_summary():
    return {**await _t(report.summary), "sync": sync.state}


@app.get("/api/daily")
async def api_daily(days: int = 60):
    return await _t(report.daily, max(7, min(days, 365)))


@app.get("/api/speed")
async def api_speed(days: int = 30):
    return await _t(report.speed, max(7, min(days, 365)))


@app.get("/api/services")
async def api_services():
    return await _t(report.services)


@app.get("/api/clients")
async def api_clients():
    return await _t(report.clients)


@app.get("/api/finance")
async def api_finance(months: int = 6, ahead: int = 0):
    return await _t(report.finance, max(1, min(months, 24)), max(0, min(ahead, 6)))


@app.get("/api/planfact")
async def api_planfact():
    return await _t(report.plan_fact)


@app.get("/api/plan")
async def api_plan():
    return await _t(store.plan_get)


@app.post("/api/plan")
async def api_plan_set(payload: dict):
    month = str(payload.get("month") or "")[:7]
    for metric in ("orders", "revenue", "expenses", "profit"):
        if metric in payload:
            await _t(store.plan_set, month, metric, payload[metric])
    return {"ok": True}


@app.get("/api/ledger")
async def api_ledger():
    return {"rows": await _t(store.ledger_list), "kinds": store.KINDS, "categories": store.CATEGORIES}


def _check_entry(e: dict):
    from datetime import date
    date.fromisoformat(str(e.get("date"))[:10])
    if e.get("kind") not in store.KINDS:
        raise ValueError("kind")
    if float(e.get("amount")) <= 0:
        raise ValueError("amount")


@app.post("/api/ledger")
async def api_ledger_add(payload: dict, request: Request):
    try:
        _check_entry(payload)
    except Exception:
        return JSONResponse({"error": "проверьте дату, тип и сумму"}, status_code=400)
    return {"id": await _t(store.ledger_add, payload, _user(request))}


@app.put("/api/ledger/{entry_id}")
async def api_ledger_put(entry_id: str, payload: dict):
    try:
        _check_entry(payload)
    except Exception:
        return JSONResponse({"error": "проверьте дату, тип и сумму"}, status_code=400)
    await _t(store.ledger_update, entry_id, payload)
    return {"ok": True}


@app.delete("/api/ledger/{entry_id}")
async def api_ledger_del(entry_id: str):
    await _t(store.ledger_delete, entry_id)
    return {"ok": True}


@app.get("/api/invoices")
async def api_invoices():
    return await _t(report.invoices)


@app.post("/api/invoices/{number}/paid")
async def api_invoice_paid(number: str, payload: dict, request: Request):
    """Отметить оплату счёта: пишем «Оплата от клиента» в журнал со ссылкой на
    счёт. В МПФИТ ничего не меняем — только в своём учёте."""
    inv = {i["number"]: i for i in await _t(report.invoices)}
    i = inv.get(number)
    if not i:
        return JSONResponse({"error": "счёт не найден"}, status_code=404)
    amount = float(payload.get("amount") or i["debt"])
    if amount <= 0:
        return JSONResponse({"error": "по счёту нет долга"}, status_code=400)
    e = {"date": str(payload.get("date") or "")[:10], "kind": "client_payment", "category": "Прочее",
         "amount": amount, "method": payload.get("method") or "rs",
         "note": f"Оплата счёта МПФИТ {number} ({i['company']})", "invoice": number}
    try:
        _check_entry(e)
    except Exception:
        return JSONResponse({"error": "проверьте дату и сумму"}, status_code=400)
    return {"id": await _t(store.ledger_add, e, _user(request))}


@app.get("/api/recurring")
async def api_recurring():
    return await _t(store.recurring_list)


@app.post("/api/recurring")
async def api_recurring_save(payload: dict):
    from datetime import date
    try:
        date.fromisoformat(str(payload.get("start_date")))
        if payload.get("end_date"):
            date.fromisoformat(str(payload["end_date"]))
        assert float(payload.get("amount")) > 0 and payload.get("name")
    except Exception:
        return JSONResponse({"error": "название, сумма и дата начала обязательны"}, status_code=400)
    return {"id": await _t(store.recurring_save, payload)}


@app.delete("/api/recurring/{rid}")
async def api_recurring_del(rid: str):
    await _t(store.recurring_delete, rid)
    return {"ok": True}


@app.get("/api/staff")
async def api_staff(month: str = ""):
    from datetime import datetime, timedelta
    mk = month[:7] or (datetime.utcnow() + timedelta(hours=3)).strftime("%Y-%m")
    return await _t(report.staff_month, mk)


@app.post("/api/staff")
async def api_staff_save(payload: dict):
    if not str(payload.get("name") or "").strip():
        return JSONResponse({"error": "имя"}, status_code=400)
    return {"id": await _t(store.staff_save, payload)}


@app.post("/api/shifts")
async def api_shift(payload: dict):
    from datetime import date
    d = date.fromisoformat(str(payload.get("date"))[:10]).isoformat()
    await _t(store.shift_set, d, str(payload.get("staff_id")), bool(payload.get("on")))
    return {"ok": True}


@app.post("/api/bank/import")
async def api_bank_import(request: Request):
    """Тело — xlsx-выписка Альфы (как скачана из банка)."""
    import bank
    data = await request.body()
    try:
        return await _t(bank.import_statement, data)
    except Exception as e:
        return JSONResponse({"error": "выписка не прочиталась: " + str(e)[:150]}, status_code=400)


@app.get("/api/bank")
async def api_bank():
    return {"tx": await _t(store.bank_list), "meta": store.kv_get("bank_meta")}


@app.post("/api/arrivals/create")
async def api_arrival_create(payload: dict):
    """Создать заявку на приёмку в МПФИТ (запись в боевую систему!).
    {date: ISO, items: [{product_id, quantity}], confirm: true}. Повтор того же
    набора товаров блокируется, чтобы не создать дубль (force: true — обойти)."""
    import hashlib
    import json as _json
    if payload.get("confirm") is not True:
        return JSONResponse({"error": "нужно confirm: true"}, status_code=400)
    items = [{"product_id": int(i["product_id"]), "quantity": int(i["quantity"])}
             for i in payload.get("items") or [] if int(i.get("quantity") or 0) > 0]
    if not items or not payload.get("date"):
        return JSONResponse({"error": "date и items обязательны"}, status_code=400)
    key = "arrival_" + hashlib.md5(_json.dumps(sorted(items, key=lambda x: x["product_id"])).encode()).hexdigest()[:12]
    if store.kv_get(key) and not payload.get("force"):
        return JSONResponse({"error": "такая заявка уже создана", "arrival": store.kv_get(key)}, status_code=409)
    try:
        res = await mpfit_client.call("POST", "/v1/arrivals/create", {"date": payload["date"], "items": items})
    except Exception as e:
        return JSONResponse({"error": str(e)[:400]}, status_code=502)
    store.kv_set(key, res.get("arrival") or res)
    return res


@app.post("/api/sync")
async def api_sync():
    t = asyncio.create_task(sync.run_once())
    _bg.add(t)
    t.add_done_callback(_bg.discard)
    return {"scheduled": True}


def _stock_snapshot(date: str | None) -> dict:
    dates = [r[0] for r in db.fetchall(
        "SELECT DISTINCT snap_date FROM m_stock_snap ORDER BY snap_date DESC")]
    day = date if date in dates else (dates[0] if dates else None)
    if not day:
        return {"date": None, "dates": [], "companies": []}
    names = dict(db.fetchall("SELECT id, name FROM m_companies"))
    by: dict = {}
    taken = ""
    for cid, art, name, bc, free, booked, ts in db.fetchall(
            "SELECT company_id, article, name, barcodes, free, booked, taken_at "
            "FROM m_stock_snap WHERE snap_date = ? ORDER BY article", (day,)):
        by.setdefault(cid, []).append({"article": art, "name": name, "barcodes": bc,
                                       "free": free, "booked": booked})
        taken = max(taken, ts or "")
    comps = [{"id": cid, "name": names.get(cid, str(cid)), "items": items,
              "units": sum(i["free"] + i["booked"] for i in items)}
             for cid, items in sorted(by.items(), key=lambda kv: names.get(kv[0], ""))]
    return {"date": day, "taken_at": taken, "dates": dates, "companies": comps}


@app.get("/api/stocks/snapshot")
async def api_stock_snapshot(date: str | None = None):
    """Последний снимок остатков за день (или за ?date=YYYY-MM-DD)."""
    return await _t(_stock_snapshot, date)


@app.post("/api/stocks/snapshot/refresh")
async def api_stock_snapshot_refresh():
    await sync.sync_stock_snapshot(force=True)
    return await _t(_stock_snapshot, None)


@app.get("/api/stocks/snapshot.xlsx")
async def api_stock_snapshot_xlsx(date: str | None = None):
    """Снимок остатков в Excel: лист на контрагента."""
    import io
    from openpyxl import Workbook
    from openpyxl.styles import Font
    snap = await _t(_stock_snapshot, date)
    wb = Workbook()
    ws = wb.active
    ws.title = "Сводка"
    ws.append([f"Остатки ФФ на {snap['date'] or '—'} (снимок {snap.get('taken_at') or '—'} МСК)"])
    ws["A1"].font = Font(bold=True)
    for c in snap["companies"]:
        ws.append([c["name"], len(c["items"]), c["units"]])
    for c in snap["companies"]:
        sh = wb.create_sheet(c["name"][:31].replace("/", "-"))
        sh.append(["Артикул", "Наименование", "Штрихкод", "Свободно", "В брони", "Всего"])
        for cell in sh[1]:
            cell.font = Font(bold=True)
        for i in c["items"]:
            sh.append([i["article"], i["name"], i["barcodes"], i["free"], i["booked"],
                       i["free"] + i["booked"]])
        for col, w in zip("ABCDEF", (28, 60, 18, 10, 10, 10)):
            sh.column_dimensions[col].width = w
    buf = io.BytesIO()
    wb.save(buf)
    from urllib.parse import quote
    return Response(buf.getvalue(),
                    media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition":
                             f"attachment; filename*=UTF-8''{quote('Остатки_' + (snap['date'] or '') + '.xlsx')}"})


# ── Клиенты ФФ: продажи из их кабинетов WB/Ozon (по их API-ключам) ─────────
# Под паролем дашборда (Basic Auth). Ключи хранятся зашифрованными, наружу
# не отдаются никогда — в списке только клиент, площадка и статус сбора.

@app.get("/api/mpkeys")
async def mpkeys_list():
    return {"keys": await _t(clients_mp.keys_list), "state": clients_mp.state}


@app.post("/api/mpkeys")
async def mpkeys_add(payload: dict):
    try:
        i = await _t(clients_mp.key_add, str(payload.get("client") or ""), str(payload.get("mp") or ""),
                     str(payload.get("secret") or ""), str(payload.get("client_id") or ""))
    except ValueError as e:
        return JSONResponse({"error": str(e)}, status_code=400)
    t = asyncio.create_task(clients_mp.collect_all(only_id=i))
    _bg.add(t)
    t.add_done_callback(_bg.discard)
    return {"ok": True, "id": i}


@app.delete("/api/mpkeys/{key_id}")
async def mpkeys_delete(key_id: str):
    await _t(clients_mp.key_delete, key_id)
    return {"ok": True}


@app.get("/api/mpkeys/{key_id}/wbdiag")
async def mpkeys_wbdiag(key_id: str, q: str):
    """Почему на WB нет остатка: карточка, склады продавца, остатки FBS/FBO, цена.
    Только чтение из кабинета клиента."""
    return await clients_mp.wb_stock_diag(key_id, q)


@app.get("/api/mpkeys/{key_id}/stock_recon")
async def mpkeys_stock_recon(key_id: str, company_id: int = 0, xlsx: int = 0):
    """Сверка остатков МПФИТ ↔ склады продавца клиента в WB (только чтение)."""
    res = await clients_mp.wb_stock_recon(key_id, company_id or None)
    if not xlsx or res.get("error"):
        return res
    from io import BytesIO
    from urllib.parse import quote
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill
    wb = Workbook(); ws = wb.active; ws.title = "Сверка остатков"
    ws.append([f"Сверка остатков: {res['client']} — МПФИТ против WB, {res['at']}"])
    ws["A1"].font = Font(bold=True, size=12)
    ws.append([f"Наши склады продавца в WB (сумма сравнивается с МПФИТ): {', '.join(res['our_warehouses']) or 'не найдены'}"])
    ws.append([])
    hdr = ["Артикул", "Наименование", "Баркод", "nmID WB", "Остаток МПФИТ (свободно)",
           "Остаток WB на наших складах (сумма)", "Разница WB − МПФИТ", "Раскладка по складам WB", "Чужие склады продавца", "Статус"]
    ws.append(hdr)
    for c in ws[4]:
        c.font = Font(bold=True, color="FFFFFF"); c.fill = PatternFill("solid", fgColor="1F3864")
    bad = PatternFill("solid", fgColor="F8CBAD"); warn = PatternFill("solid", fgColor="FFE699")
    for r in res["rows"]:
        ws.append([r["article"], r["name"], r["barcode"], r["nm"], r["mpfit_free"], r["wb_ours"], r["diff"],
                   ", ".join(f"{k}: {v}" for k, v in (r.get("wb_split") or {}).items()),
                   ", ".join(f"{k}: {v}" for k, v in (r["wb_other"] or {}).items()), r["status"]])
        fill = bad if r["status"] in ("нет карточки WB с таким баркодом", "остаток в WB не загружен") \
            else warn if r["status"] == "расходится" else None
        if fill:
            for c in ws[ws.max_row]:
                c.fill = fill
    for col, w in zip("ABCDEFGHIJ", (12, 46, 16, 12, 12, 12, 12, 60, 20, 30)):
        ws.column_dimensions[col].width = w
    ws.freeze_panes = "A5"
    buf = BytesIO(); wb.save(buf)
    name = f"Сверка_остатков_{res['client'][:30]}.xlsx"
    return Response(buf.getvalue(),
                    media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"})


@app.post("/api/mpsales/refresh")
async def mpsales_refresh():
    if clients_mp.state["running"]:
        return {"ok": True, "running": True}
    t = asyncio.create_task(clients_mp.collect_all())
    _bg.add(t)
    t.add_done_callback(_bg.discard)
    return {"ok": True, "started": True}


@app.get("/api/mpsales")
async def mpsales(client: str = "", days: int = 30):
    """days=0 — с начала работы с клиентом (дата старта — POST /api/mpsales/start)."""
    cl = await _t(clients_mp.clients)
    if not client and cl:
        client = cl[0]
    days = 0 if days <= 0 else max(7, min(days, 90))
    rep = await _t(clients_mp.report, client, days) if client else None
    return {"clients": cl, "report": rep, "state": clients_mp.state}


@app.post("/api/mpsales/start")
async def mpsales_start(payload: dict):
    try:
        await _t(clients_mp.set_start, str(payload.get("client") or ""), str(payload.get("start") or ""))
    except ValueError:
        return JSONResponse({"error": "дата в формате ГГГГ-ММ-ДД"}, status_code=400)
    return {"ok": True}


@app.post("/api/mpsales/warehouse")
async def mpsales_wh(payload: dict):
    await _t(clients_mp.set_ours, str(payload.get("warehouse") or ""), bool(payload.get("ours")))
    return {"ok": True}


# ── Упаковка КИЗ: скан КИЗ + штрихкода → этикетка (DataMatrix, ШК, срок годности)

def _kiz_author(request: Request, payload: dict) -> str:
    return (_user(request) or str(payload.get("author") or "")).strip()[:40]


@app.get("/kiz")
async def kiz_page():
    return FileResponse(HERE / "static" / "kiz.html", headers={"Cache-Control": "no-cache"})


@app.get("/api/kiz/ping")
async def kiz_ping():
    """Сюда пускает только с верным PIN (проверка в middleware)."""
    return {"ok": True}


@app.post("/api/kiz-admin/pin")
async def kiz_set_pin(payload: dict):
    """Задать PIN «Упаковки КИЗ» (только под паролем дашборда). 4–8 цифр."""
    import re
    pin = str(payload.get("pin") or "").strip()
    if not re.fullmatch(r"\d{4,8}", pin):
        return JSONResponse({"error": "PIN — от 4 до 8 цифр"}, status_code=400)
    await _t(store.kv_set, "kiz_pin_hash", _pin_hash(pin))
    return {"ok": True}


async def _kiz_live_product(barcode: str) -> dict | None:
    response = await mpfit_client.call("POST", "/v1/products/stocks",
                                       {"limit": 2, "last_id": 0, "filter": {"barcode": barcode}})
    result = response["result"]
    rows = result["data"]
    if len(rows) != 1 or result.get("total", len(rows)) != 1:
        return None
    stock = rows[0]
    if not any((row.get("free") or 0) > 0 or (row.get("booked") or 0) > 0
               for row in stock.get("stocks") or []):
        return None
    product_id = stock["product_id"]
    company_id = stock["company_id"]
    catalog = await mpfit_client.call("POST", "/v1/products/list",
                                     {"limit": 1, "last_id": 0,
                                      "filter": {"ids": [product_id], "company_id": company_id}})
    products = catalog["result"]["data"]
    if not products or products[0]["id"] != product_id or not products[0].get("name"):
        return None
    product = products[0]
    codes = {barcode, *(product.get("barcodes") or [])}
    for external in (product.get("external_barcodes") or {}).values():
        codes.update(external or [])
    return {"product_id": product_id, "article": product.get("article") or stock.get("article"),
            "name": product["name"], "company": "", "barcodes": sorted(codes),
            "source": "МПФИТ"}


@app.get("/api/kiz/lookup")
async def kiz_lookup(gtin: str = "", barcode: str = "", kiz: str = ""):
    gtin, barcode = gtin.strip(), barcode.strip()
    if not gtin and barcode.isascii() and barcode.isdigit() and len(barcode) in (13, 14):
        gtin = barcode.zfill(14)
    # С КИЗ карточку определяет GTIN, чтобы неправильный ШК не прошёл сверку.
    prod = await _t(store.kiz_product, "" if kiz and gtin else barcode, gtin)
    exp = await _t(store.kiz_expiry_get, gtin) if gtin else None
    if not prod and exp and exp.get("product"):
        g = exp["gtin"]
        prod = {"product_id": None, "article": exp.get("article") or "", "source": "поставка",
                "name": exp["product"].split(" · партия ")[0], "company": "",
                "barcodes": [g, g[1:]] if g.startswith("0") else [g]}
    live_code = gtin.removeprefix("0") if kiz and gtin else barcode
    if not prod and 0 < len(live_code) <= 40 and mpfit_client.token():
        try:
            prod = await asyncio.wait_for(_kiz_live_product(live_code), timeout=3)
        except (TimeoutError, RuntimeError, ValueError, KeyError, httpx.HTTPError):
            pass
    printed = await _t(store.kiz_printed, kiz) if kiz else None
    return {"product": prod, "expiry": exp, "printed": printed}


@app.post("/api/kiz/expiry")
async def kiz_expiry_set(request: Request, payload: dict):
    gtin, expiry = str(payload.get("gtin") or ""), str(payload.get("expiry") or "")
    import re
    if not re.fullmatch(r"\d{14}", gtin) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", expiry):
        return JSONResponse({"error": "нужны gtin (14 цифр) и expiry (ГГГГ-ММ-ДД)"}, status_code=400)
    await _t(store.kiz_expiry_set, gtin, expiry, str(payload.get("product") or ""), _kiz_author(request, payload))
    return {"ok": True}


def _parse_expiry_xlsx(data: bytes) -> tuple[list[dict], list[str]]:
    """Файл поставки/список сроков: ищем на листах строку-заголовок с колонкой
    штрихкода (ЕАН / EAN / GTIN / ШК) и срока («Срок годности» / «Годен до»).
    Наименование и партия — если есть. Повтор GTIN с разными сроками → берём
    более ранний (безопаснее) и сообщаем."""
    import io
    import re
    from datetime import date, datetime
    from openpyxl import load_workbook
    wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)

    def col(hdr, *keys):
        for i, h in enumerate(hdr):
            h = str(h or "").strip().lower()
            if any(k in h for k in keys):
                return i
        return None

    def to_date(v):
        if isinstance(v, (datetime, date)):
            return v.strftime("%Y-%m-%d")
        v = str(v or "").strip()
        m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", v)
        if m:
            return "-".join(m.groups())
        m = re.match(r"^(\d{1,2})[./](\d{1,2})[./](\d{2,4})$", v)
        if m:
            d, mo, y = m.groups()
            y = ("20" + y) if len(y) == 2 else y
            return f"{y}-{int(mo):02d}-{int(d):02d}"
        return None

    found: dict[str, dict] = {}
    notes: list[str] = []
    for ws in wb.worksheets:
        rows = ws.iter_rows(values_only=True)
        hdr = None
        for _ in range(15):                     # заголовок — в первых строках
            r = next(rows, None)
            if r is None:
                break
            if col(r, "еан", "ean", "gtin", "штрихкод", "шк") is not None and col(r, "срок год", "годен") is not None:
                hdr = r
                break
        if not hdr:
            continue
        ci, ce = col(hdr, "еан", "ean", "gtin", "штрихкод", "шк"), col(hdr, "срок год", "годен")
        cn, cb = col(hdr, "наименован", "товар", "назван"), col(hdr, "парти", "batch", "lot")
        ca = col(hdr, "артикул", "article", "sku")
        cq = col(hdr, "units", "кол-во", "количеств", "qty", "к отбору")
        for r in rows:
            if not r or ci >= len(r) or ce >= len(r):
                continue
            g = re.sub(r"\D", "", str(r[ci] or ""))
            e = to_date(r[ce])
            if not g or not e or len(g) > 14:
                continue
            g = g.zfill(14)                     # EAN-13 → GTIN-14 как в КИЗ
            name = str(r[cn] or "").strip() if cn is not None and cn < len(r) else ""
            batch = str(r[cb] or "").strip() if cb is not None and cb < len(r) else ""
            art = str(r[ca] or "").strip() if ca is not None and ca < len(r) else ""
            try:
                qty = int(float(r[cq] or 0)) if cq is not None and cq < len(r) else 0
            except (TypeError, ValueError):
                qty = 0
            prev = found.get(g)
            qty += (prev or {}).get("qty", 0)          # строки по коробам — складываем
            if prev and prev["expiry"] != e:
                notes.append(f"{name or g}: в файле два срока {prev['expiry']} и {e} — взят ранний")
                if e > prev["expiry"]:
                    continue
            found[g] = {"gtin": g, "expiry": e, "product": name[:200], "article": art[:60], "batch": batch[:60], "qty": qty}
    return list(found.values()), notes


@app.post("/api/kiz/expiry/import")
async def kiz_expiry_import(request: Request):
    """Тело — xlsx (файл поставки со сроками). Сохраняет срок по каждому GTIN."""
    data = await request.body()
    try:
        rows, notes = await _t(_parse_expiry_xlsx, data)
    except Exception as e:
        return JSONResponse({"error": "файл не прочитался: " + str(e)[:150]}, status_code=400)
    if not rows:
        return JSONResponse({"error": "не нашёл колонки штрихкода (ЕАН/GTIN) и срока годности"}, status_code=400)
    res = await _t(store.kiz_expiry_bulk, rows, _kiz_author(request, {"author": request.query_params.get("author")}))
    qp = request.query_params
    supply = (qp.get("name") or "").strip()[:80] or "поставка"
    n_plan = await _t(store.kiz_supply_save, supply, rows, (qp.get("since") or "").strip()[:19])
    return {**res, "total": len(rows), "notes": notes[:20], "supply": supply, "plan_lines": n_plan}


async def _kiz_article_product(article: str) -> dict:
    rows = await _t(db.fetchall,
                    "SELECT product_id, company_id, name, barcodes FROM m_stock_snap "
                    "WHERE article = ? AND snap_date = (SELECT MAX(snap_date) FROM m_stock_snap WHERE article = ?)",
                    (article, article))
    if not rows and await _t(store.kv_get, "arrivals_synced_at"):
        rows = await _t(db.fetchall,
                        "SELECT DISTINCT product_id, company_id, name, '' FROM m_arrival_items "
                        "WHERE article = ? AND product_id IS NOT NULL AND name IS NOT NULL", (article,))
    if not rows:
        raise ValueError("Артикул не найден в синхронизированных данных МПФИТ")
    ids = {(r[0], r[1]) for r in rows}
    if len(ids) != 1:
        raise ValueError("В МПФИТ несколько товаров с этим артикулом")
    pid, cid, name, barcodes = rows[0]
    codes = {x.strip() for x in (barcodes or "").split(",")}
    if mpfit_client.token() and (not any(codes) or not name):
        try:
            data = await asyncio.wait_for(mpfit_client.call(
                "POST", "/v1/products/list",
                {"limit": 1, "last_id": 0, "filter": {"ids": [pid], "company_id": cid}}), timeout=3)
            for item in data["result"]["data"]:
                if item["id"] == pid:
                    name = item.get("name") or name
                    codes.update(item.get("barcodes") or [])
        except (TimeoutError, RuntimeError, ValueError, KeyError, httpx.HTTPError):
            pass
    if not name:
        raise ValueError("В МПФИТ нет названия для этого артикула")
    gtins = sorted({c.zfill(14) for c in codes if c.isascii() and c.isdigit() and len(c) in (13, 14)})
    return {"article": article, "name": name, "gtins": gtins}


@app.get("/api/kiz/supply/product")
async def kiz_supply_product(article: str):
    article = article.strip()
    if not 0 < len(article) <= 200:
        return JSONResponse({"error": "Введите артикул"}, status_code=400)
    try:
        return await _kiz_article_product(article)
    except ValueError as e:
        return JSONResponse({"error": str(e)}, status_code=400)


@app.post("/api/kiz/supply/manual")
async def kiz_supply_manual(request: Request, payload: dict):
    from datetime import date
    from uuid import UUID
    try:
        request_id = UUID(str(payload.get("request_id"))).hex
        entries = payload.get("rows")
        if entries is None:
            entries = [payload]
        if not isinstance(entries, list) or not 1 <= len(entries) <= 50:
            raise ValueError("Добавьте от 1 до 50 позиций")
        rows = []
        seen = set()
        for index, entry in enumerate(entries, 1):
            if not isinstance(entry, dict):
                raise ValueError(f"Строка {index}: проверьте данные")
            article = str(entry.get("article") or "").strip()
            gtin = str(entry.get("gtin") or "").strip()
            qty = entry.get("qty")
            try:
                expiry = date.fromisoformat(str(entry.get("expiry") or "")).isoformat()
            except ValueError:
                raise ValueError(f"Строка {index}: укажите дату годности") from None
            if (not 0 < len(article) <= 200 or type(qty) is not int or not 0 < qty <= 2147483647
                    or not gtin.isascii() or not gtin.isdigit() or len(gtin) not in (13, 14)):
                raise ValueError(f"Строка {index}: проверьте артикул, количество и штрихкод")
            gtin = gtin.zfill(14)
            if gtin in seen:
                raise ValueError(f"Строка {index}: этот штрихкод уже добавлен в партию")
            seen.add(gtin)
            rows.append({"article": article, "gtin": gtin, "expiry": expiry, "qty": qty})
        for index, row in enumerate(rows, 1):
            try:
                product = await _kiz_article_product(row["article"])
                if product["gtins"] and row["gtin"] not in product["gtins"]:
                    raise ValueError("Штрихкод не найден в карточке этого товара МПФИТ")
                row["name"] = product["name"]
            except ValueError as e:
                raise ValueError(f"Строка {index}: {e}") from None
    except ValueError as e:
        return JSONResponse({"error": str(e)}, status_code=400)
    supply = await _t(store.kiz_manual_supply_save, request_id, rows, _kiz_author(request, payload))
    return {"ok": True, "supply": supply}


@app.get("/api/kiz/supply/stats")
async def kiz_supply_stats(supply: str = ""):
    return await _t(store.kiz_supply_stats, supply)


@app.get("/api/kiz/expiry/list")
async def kiz_expiry_list():
    return {"rows": await _t(store.kiz_expiry_list)}


# ── ТСД → станция печати. ТСД (Android-терминал со сканером) открывает /kiz в
# режиме «сканер»: сканы собираются там же, готовая этикетка уходит заданием на
# станцию — компьютер с термопринтером, где /kiz открыт в режиме «станция» и
# раз в ~1,5 с забирает задания. Очередь в памяти процесса (один воркер):
# задания живут минуты, при рестарте недопечатанное ТСД покажет как «не дошло».
_KIZ_JOBS: dict[str, dict] = {}            # id → {station, ts, state, author, status}
_KIZ_STATIONS: dict[str, float] = {}       # станция → время последнего опроса


def _kiz_station(name: str) -> str:
    return (name or "").strip()[:40] or "Упаковка"


def _kiz_jobs_gc():
    import time
    now = time.time()
    for k in [k for k, j in _KIZ_JOBS.items() if now - j["ts"] > 3600]:
        _KIZ_JOBS.pop(k, None)


@app.post("/api/kiz/job")
async def kiz_job_add(request: Request, payload: dict):
    import time
    import uuid as _uuid
    state = payload.get("state") or {}
    if not (state.get("kiz") or {}).get("canon") or not state.get("bc") or not state.get("expiry"):
        return JSONResponse({"error": "нужны КИЗ, штрихкод и срок годности"}, status_code=400)
    _kiz_jobs_gc()
    jid = _uuid.uuid4().hex[:12]
    _KIZ_JOBS[jid] = {"id": jid, "station": _kiz_station(payload.get("station")), "ts": time.time(),
                      "state": state, "author": _kiz_author(request, payload), "status": "new",
                      "copies": max(1, min(5, int(payload.get("copies") or 1)))}
    return {"id": jid}


@app.get("/api/kiz/job/{jid}")
async def kiz_job_status(jid: str):
    j = _KIZ_JOBS.get(jid)
    return {"status": j["status"] if j else "lost", "error": (j or {}).get("error", "")}


@app.get("/api/kiz/jobs")
async def kiz_jobs_take(station: str = "", wait: int = 0):
    """Опрос станции: отдаёт новые задания и помечает их взятыми. wait — долгий
    опрос (до 25 с): ответ приходит сразу, как появится задание. Ответ сети
    браузер не притормаживает в фоновой вкладке, в отличие от таймеров."""
    import time
    st = _kiz_station(station)
    deadline = time.time() + max(0, min(25, wait))
    while True:
        _KIZ_STATIONS[st] = time.time()
        out = []
        for j in sorted(_KIZ_JOBS.values(), key=lambda x: x["ts"]):
            if j["station"] == st and j["status"] == "new":
                j["status"] = "taken"
                out.append({k: j[k] for k in ("id", "state", "author", "copies")})
        if out or time.time() >= deadline:
            return {"jobs": out}
        await asyncio.sleep(0.4)


@app.post("/api/kiz/job/{jid}/done")
async def kiz_job_done(jid: str, payload: dict):
    j = _KIZ_JOBS.get(jid)
    if j:
        j["status"] = "error" if payload.get("error") else "printed"
        j["error"] = str(payload.get("error") or "")[:200]
    return {"ok": True}


@app.get("/api/kiz/stations")
async def kiz_stations():
    import time
    now = time.time()
    return {"stations": [{"name": k, "online": now - v < 40, "seen_sec": round(now - v)}
                         for k, v in sorted(_KIZ_STATIONS.items(), key=lambda x: -x[1]) if now - v < 86400]}


@app.post("/api/kiz/log")
async def kiz_log_add(request: Request, payload: dict):
    if not payload.get("kiz") and not (payload.get("nokiz") and payload.get("barcode")):
        return JSONResponse({"error": "нет КИЗ"}, status_code=400)
    if payload.get("nokiz"):
        payload = {**payload, "kiz": ""}      # этикетка без маркировки: только штрихкод и срок
    return await _t(store.kiz_log_add, payload, _kiz_author(request, payload))


@app.get("/api/kiz/log")
async def kiz_log(d0: str | None = None, d1: str | None = None):
    from datetime import datetime, timedelta
    today = (datetime.utcnow() + timedelta(hours=3)).strftime("%Y-%m-%d")
    return {"rows": await _t(store.kiz_log_list, d0 or today, d1 or today)}


@app.get("/api/kiz/log.xlsx")
async def kiz_log_xlsx(d0: str, d1: str):
    import io
    from urllib.parse import quote
    from openpyxl import Workbook
    from openpyxl.styles import Font
    rows = await _t(store.kiz_log_list, d0, d1)
    wb = Workbook()
    ws = wb.active
    ws.title = "Упаковка КИЗ"
    head = ["Время (МСК)", "Контрагент", "Артикул", "Наименование", "Штрихкод", "GTIN",
            "Серийный номер", "Годен до", "Откуда срок", "Сотрудник", "КИЗ"]
    ws.append(head)
    for c in ws[1]:
        c.font = Font(bold=True)
    for r in reversed(rows):
        ws.append([r["ts"], r["company"], r["article"], r["name"], r["barcode"], r["gtin"],
                   r["serial"], r["expiry"], r["expiry_src"], r["author"],
                   (r["kiz"] or "").replace("\x1d", "<GS>")])
    for col, w in zip("ABCDEFGHIJK", (20, 22, 16, 44, 15, 16, 16, 12, 16, 12, 60)):
        ws.column_dimensions[col].width = w
    buf = io.BytesIO()
    wb.save(buf)
    return Response(buf.getvalue(),
                    media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition":
                             f"attachment; filename*=UTF-8''{quote(f'Упаковка_КИЗ_{d0}_{d1}.xlsx')}"})


# Разрешены только методы чтения из спеки (list/GET). Создание заказов,
# приёмок, пополнение баланса и правка оплаты сюда не пропускаются.
_READ_POST = {"/v1/services/list", "/v1/products/list", "/v1/products/stocks",
              "/v1/arrivals/list", "/v1/orders/list", "/v1/orders/types/list",
              "/v1/companies/list", "/v1/products/categories/list",
              "/v1/invoices/list", "/v1/analytics/storage/list", "/v1/cim-codes"}


@app.post("/api/probe")
async def probe(payload: dict):
    """Прокси на чтение к API МПФИТ для разработки: {path, body} или
    {path} для GET /v1/orders/{id} и /v1/arrivals/{id}."""
    import re
    path = str(payload.get("path") or "")
    if re.fullmatch(r"/v1/(orders|arrivals)/\d+", path):
        return await mpfit_client.call("GET", path)
    if path not in _READ_POST:
        return JSONResponse({"error": "метод не разрешён (только чтение)"}, status_code=400)
    return await mpfit_client.call("POST", path, payload.get("body") or {"limit": 10, "last_id": 0})


@app.get("/")
async def index():
    return FileResponse(HERE / "static" / "index.html",
                        headers={"Cache-Control": "no-cache"})
