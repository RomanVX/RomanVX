"""Интерфейс сборки и отправки для фулфилмента: /ops.

Поток на складе:
  1. «К сборке» — оплаченные заказы; печать листа подбора на волну;
  2. сборщик вводит/сканирует номер заказа и сканирует штрихкоды вложений —
     система сверяет с составом набора (защита от пересорта: на WB уже
     прилетали «табак-ваниль» вместо кокоса) и только тогда даёт «Собран»;
  3. «Собраны» — пачкой создаём отправления в СДЭК и печатаем этикетки А6;
  4. после сдачи в пункт СДЭК — «Передано в СДЭК» (статус shipped,
     покупатель видит трек на странице заказа).

Доступ — по паролю OPS_TOKEN (задаётся в переменных сервиса).
"""
import csv
import hashlib
import hmac
import io
import json
import os
from collections import Counter

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response

import db
import delivery

router = APIRouter()
HERE = os.path.dirname(os.path.abspath(__file__))


def _env(k, d=""):
    return (os.getenv(k) or d).strip()


def _cookie_val():
    tok = _env("OPS_TOKEN")
    return hashlib.sha256(("skazka-ops|" + tok).encode()).hexdigest() if tok else ""


def auth(req: Request):
    want = _cookie_val()
    if not want or not hmac.compare_digest(req.cookies.get("ops", ""), want):
        raise HTTPException(401, "Нужен вход")


def expected_scans(qty: int) -> Counter:
    """Что сборщик должен отсканировать на заказ из qty наборов.
    PACK_BARCODES — штрихкоды вложений одного набора через запятую (гели
    по отдельности); если не заданы — штрихкод набора целиком."""
    codes = [c.strip() for c in _env("PACK_BARCODES").split(",") if c.strip()] or \
            [_env("SET_BARCODE", "4630119683106")]
    return Counter({c: qty for c in codes})


# ── вход ─────────────────────────────────────────────────────────────────────

@router.get("/ops/login", response_class=HTMLResponse)
def login_page(e: str = ""):
    msg = '<p class="err">Неверный пароль</p>' if e else ""
    return f"""<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><meta name="robots" content="noindex">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Сборка — вход</title>
<link rel="stylesheet" href="/static/ops.css?v=1"></head><body class="login">
<form method="post" action="/ops/login"><h1>Сборка «Ночная сказка»</h1>{msg}
<input type="password" name="p" placeholder="Пароль" autofocus><button>Войти</button></form></body></html>"""


@router.post("/ops/login")
async def login(req: Request):
    from urllib.parse import parse_qs
    p = (parse_qs((await req.body()).decode()).get("p") or [""])[0]
    tok = _env("OPS_TOKEN")
    if not tok or not hmac.compare_digest(p, tok):
        return RedirectResponse("/ops/login?e=1", status_code=303)
    r = RedirectResponse("/ops", status_code=303)
    r.set_cookie("ops", _cookie_val(), httponly=True, samesite="strict", max_age=14 * 86400,
                 secure=_env("SKAZKA_BASE_URL").startswith("https"))
    return r


@router.get("/ops", response_class=HTMLResponse)
def ops_page(req: Request):
    try:
        auth(req)
    except HTTPException:
        return RedirectResponse("/ops/login", status_code=303)
    with open(os.path.join(HERE, "static", "ops.html"), encoding="utf-8") as f:
        return f.read()


# ── данные ───────────────────────────────────────────────────────────────────

COLS = ("num, status, qty, name, phone, email, service, city_name, pvz_code, pvz_address, tariff, price, "
        "total, ship_id, track, paid_at, packed_at, shipped_at, packer, note")
KEYS = [c.strip() for c in COLS.split(",")]


def _orders(where: str, params=()) -> list:
    return [dict(zip(KEYS, r)) for r in db.fetchall(f"SELECT {COLS} FROM orders WHERE {where} ORDER BY paid_at, id", params)]


def _one(num: str) -> dict:
    r = _orders("num = ?", (num.strip().upper(),))
    if not r:
        raise HTTPException(404, f"Заказ {num} не найден")
    return r[0]


def _event(num, kind, data=None):
    from datetime import datetime, timezone
    db.execute("INSERT INTO events (order_num, at, kind, data) VALUES (?, ?, ?, ?)",
               (num, datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), kind,
                json.dumps(data, ensure_ascii=False) if data is not None else None))


def _now():
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


@router.get("/ops/api/summary")
def summary(req: Request):
    auth(req)
    st = dict(db.fetchall("SELECT status, COUNT(*) FROM orders GROUP BY status"))
    total, reserved, sold = db.fetchone("SELECT total, reserved, sold FROM stock WHERE id = 1")
    units = dict(db.fetchall("SELECT status, SUM(qty) FROM orders GROUP BY status"))
    return {"orders": st, "units": units, "stock": {"total": total, "reserved": reserved, "sold": sold,
                                                    "free": total - reserved - sold}}


@router.get("/ops/api/orders")
def orders(req: Request, status: str = "paid"):
    auth(req)
    if status not in ("paid", "packed", "shipped", "new", "expired", "cancelled", "delivered"):
        raise HTTPException(400)
    return {"orders": _orders("status = ?", (status,))}


@router.get("/ops/api/order/{num}")
def order(req: Request, num: str):
    auth(req)
    o = _one(num)
    o["expect"] = dict(expected_scans(o["qty"]))
    return o


@router.post("/ops/api/pack")
async def pack(req: Request):
    """Сверка отсканированного с составом. Лишнее или чужое — ошибка, а не
    предупреждение: ровно та ошибка, из-за которой были жалобы на WB."""
    auth(req)
    b = await req.json()
    o = _one(str(b.get("num") or ""))
    if o["status"] != "paid":
        raise HTTPException(409, f"Заказ в статусе «{o['status']}» — собирать нельзя")
    got = Counter(str(s).strip() for s in b.get("scans") or [] if str(s).strip())
    want = expected_scans(o["qty"])
    if got != want:
        extra = {k: v for k, v in (got - want).items()}
        miss = {k: v for k, v in (want - got).items()}
        raise HTTPException(422, json.dumps({"extra": extra, "missing": miss}, ensure_ascii=False))
    packer = str(b.get("packer") or "")[:40]
    db.execute("UPDATE orders SET status = 'packed', packed_at = ?, packer = ? WHERE num = ? AND status = 'paid'",
               (_now(), packer, o["num"]))
    _event(o["num"], "packed", {"packer": packer})
    return {"ok": True}


@router.post("/ops/api/unpack")
async def unpack(req: Request):
    auth(req)
    o = _one(str((await req.json()).get("num") or ""))
    if o["status"] != "packed" or o["ship_id"]:
        raise HTTPException(409, "Вернуть в сборку можно только собранный заказ без отправления СДЭК")
    db.execute("UPDATE orders SET status = 'paid', packed_at = NULL WHERE num = ?", (o["num"],))
    _event(o["num"], "unpacked")
    return {"ok": True}


@router.post("/ops/api/ship")
async def ship(req: Request):
    """Создать отправления СДЭК для собранных заказов (по одному, ошибки — по
    каждому заказу отдельно, чтобы одна битая анкета не стопорила волну)."""
    auth(req)
    nums = (await req.json()).get("nums") or []
    res = {}
    for n in nums[:200]:
        o = _one(n)
        try:
            if o["status"] != "packed":
                raise ValueError("не собран")
            if o["service"] != "cdek":
                raise ValueError("Ozon пока не подключён — отправить вручную")
            if not o["ship_id"]:
                uuid = await delivery.cdek_create(o)
                db.execute("UPDATE orders SET ship_id = ? WHERE num = ?", (uuid, o["num"]))
                _event(o["num"], "cdek_created", {"uuid": uuid})
                o["ship_id"] = uuid
            res[o["num"]] = {"ok": True}
        except Exception as e:
            res[o["num"]] = {"error": str(e)[:300]}
            _event(o["num"], "cdek_error", {"error": str(e)[:300]})
    return {"results": res}


@router.post("/ops/api/refresh_tracks")
async def refresh_tracks(req: Request):
    auth(req)
    res = {}
    for o in _orders("ship_id IS NOT NULL AND (track IS NULL OR track = '') AND service = 'cdek'"):
        try:
            t = await delivery.cdek_track(o["ship_id"])
            if t:
                db.execute("UPDATE orders SET track = ? WHERE num = ?", (t, o["num"]))
            res[o["num"]] = {"track": t}
        except Exception as e:
            res[o["num"]] = {"error": str(e)[:300]}
    return {"results": res}


@router.post("/ops/api/labels")
async def labels(req: Request):
    auth(req)
    nums = (await req.json()).get("nums") or []
    uuids = [o["ship_id"] for o in (_one(n) for n in nums[:100]) if o["ship_id"]]
    if not uuids:
        raise HTTPException(400, "Нет созданных отправлений СДЭК среди выбранных")
    try:
        pdf = await delivery.cdek_labels(uuids)
    except ValueError as e:
        raise HTTPException(502, str(e))
    return Response(pdf, media_type="application/pdf",
                    headers={"Content-Disposition": 'inline; filename="labels.pdf"'})


@router.post("/ops/api/handed")
async def handed(req: Request):
    """Посылки сданы в пункт СДЭК."""
    auth(req)
    nums = (await req.json()).get("nums") or []
    done = 0
    for n in nums[:500]:
        o = _one(n)
        if o["status"] == "packed" and (o["ship_id"] or o["service"] != "cdek"):
            db.execute("UPDATE orders SET status = 'shipped', shipped_at = ? WHERE num = ?", (_now(), o["num"]))
            _event(o["num"], "shipped")
            done += 1
    return {"done": done}


@router.post("/ops/api/stock")
async def set_stock(req: Request):
    """Задать, сколько наборов всего выделено под сайт (приход на склад)."""
    auth(req)
    total = int((await req.json()).get("total"))
    r = db.fetchone("SELECT reserved + sold FROM stock WHERE id = 1")
    if total < r[0]:
        raise HTTPException(400, f"Уже продано и в резерве {r[0]} — меньше нельзя")
    db.execute("UPDATE stock SET total = ? WHERE id = 1", (total,))
    _event(None, "stock_set", {"total": total})
    return {"ok": True}


@router.get("/ops/api/export.csv")
def export(req: Request, status: str = "paid"):
    auth(req)
    buf = io.StringIO()
    w = csv.writer(buf, delimiter=";")
    w.writerow(KEYS)
    for o in _orders("status = ?", (status,)):
        w.writerow([o[k] for k in KEYS])
    return Response("﻿" + buf.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="skazka-{status}.csv"'})
