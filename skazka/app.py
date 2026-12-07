"""Лендинг «Ночная сказка» (NST-11): заказ → резерв остатка → оплата → сборка → отправка.

Отдельный сервис от дашборда: свой процесс, своя схема БД (DB_SCHEMA=skazka),
чтобы всплеск трафика от блогера не задел дашборд и наоборот.

Поток заказа:
  /api/quote  считает доставку и выдаёт подписанный токен с ценой (клиент не
              может подменить стоимость доставки);
  /api/order  проверяет токен, атомарно резервирует остаток и создаёт заказ
              status=new на 30 минут, отдаёт ссылку на оплату;
  оплата      провайдер подтверждает (webhook) → status=paid, резерв → продано;
  не оплатил  через 30 минут заказ expired, резерв возвращается.
"""
import asyncio
import hashlib
import hmac
import html
import json
import logging
import os
import re
import secrets
import time
from datetime import datetime, timedelta, timezone

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

import db
import delivery
import ops
import payments

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
_log = logging.getLogger("skazka")
HERE = os.path.dirname(os.path.abspath(__file__))


def _env(k, d=""):
    return (os.getenv(k) or d).strip()


PRICE = float(_env("SKAZKA_PRICE", "0") or 0)          # ₽ за набор; 0 = продажи закрыты
MAX_QTY = int(_env("SKAZKA_MAX_QTY", "5"))
INIT_STOCK = int(_env("SKAZKA_STOCK", "0") or 0)       # только при первом запуске
HOLD_MIN = int(_env("SKAZKA_HOLD_MIN", "30"))          # сколько держим резерв без оплаты
SECRET = _env("SKAZKA_SECRET") or secrets.token_hex(32)  # в проде задать: иначе токены сбросятся при рестарте
BASE_URL = _env("SKAZKA_BASE_URL", "http://localhost:8010").rstrip("/")
SELLER = {"name": _env("SELLER_NAME", "ООО «Биомед-Нутришн»"),
          "req": _env("SELLER_REQ", "ИНН —, ОГРН —"),
          "contacts": _env("SELLER_CONTACTS", "")}

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.include_router(ops.router)
app.mount("/static", StaticFiles(directory=os.path.join(HERE, "static")), name="static")


def now() -> datetime:
    return datetime.now(timezone.utc)


def iso(d: datetime) -> str:
    return d.strftime("%Y-%m-%dT%H:%M:%SZ")


# ── БД ───────────────────────────────────────────────────────────────────────

def init_db():
    if db.IS_PG and db.DB_SCHEMA:
        db.execute(f"CREATE SCHEMA IF NOT EXISTS {db.DB_SCHEMA}")
    serial = "SERIAL PRIMARY KEY" if db.IS_PG else "INTEGER PRIMARY KEY AUTOINCREMENT"
    db.execute(f"""CREATE TABLE IF NOT EXISTS orders (
        id {serial},
        num TEXT UNIQUE NOT NULL,
        access TEXT NOT NULL,
        status TEXT NOT NULL,              -- new / paid / packed / shipped / delivered / expired / cancelled
        qty INTEGER NOT NULL,
        price REAL NOT NULL,
        goods_sum REAL NOT NULL,
        ship_sum REAL NOT NULL,
        total REAL NOT NULL,
        name TEXT, phone TEXT, email TEXT,
        service TEXT, city_code TEXT, city_name TEXT, pvz_code TEXT, pvz_address TEXT, tariff INTEGER,
        pay_provider TEXT, pay_id TEXT,
        ship_id TEXT, track TEXT,
        ip TEXT,
        created_at TEXT NOT NULL, expires_at TEXT, paid_at TEXT, packed_at TEXT, shipped_at TEXT,
        packer TEXT, note TEXT)""")
    db.execute("CREATE INDEX IF NOT EXISTS orders_status ON orders(status)")
    db.execute("""CREATE TABLE IF NOT EXISTS stock (
        id INTEGER PRIMARY KEY, total INTEGER NOT NULL, reserved INTEGER NOT NULL DEFAULT 0,
        sold INTEGER NOT NULL DEFAULT 0)""")
    if not db.fetchone("SELECT 1 FROM stock WHERE id = 1"):
        db.execute("INSERT INTO stock (id, total, reserved, sold) VALUES (1, ?, 0, 0)", (INIT_STOCK,))
    db.execute(f"""CREATE TABLE IF NOT EXISTS events (
        id {serial}, order_num TEXT, at TEXT NOT NULL, kind TEXT NOT NULL, data TEXT)""")
    db.execute("CREATE INDEX IF NOT EXISTS events_order ON events(order_num)")


def event(num, kind, data=None):
    try:
        db.execute("INSERT INTO events (order_num, at, kind, data) VALUES (?, ?, ?, ?)",
                   (num, iso(now()), kind, json.dumps(data, ensure_ascii=False) if data is not None else None))
    except Exception as e:                     # журнал не должен ронять заказ
        _log.warning("event %s %s: %s", num, kind, e)


def free_stock() -> int:
    r = db.fetchone("SELECT total - reserved - sold FROM stock WHERE id = 1")
    return int(r[0]) if r else 0


def reserve(q: int) -> bool:
    """Атомарно: резерв проходит, только если хватает свободного остатка —
    два одновременных заказа на последнюю штуку не пройдут оба."""
    r = db.execute_returning(
        "UPDATE stock SET reserved = reserved + ? WHERE id = 1 AND total - reserved - sold >= ? RETURNING reserved",
        (q, q))
    return r is not None


def release(q: int):
    db.execute("UPDATE stock SET reserved = reserved - ? WHERE id = 1", (q,))


ORDER_COLS = ("num, access, status, qty, price, goods_sum, ship_sum, total, name, phone, email, service, "
              "city_name, pvz_code, pvz_address, track, created_at, expires_at, paid_at, shipped_at")


def get_order(num: str):
    r = db.fetchone(f"SELECT {ORDER_COLS} FROM orders WHERE num = ?", (num,))
    return dict(zip([c.strip() for c in ORDER_COLS.split(",")], r)) if r else None


def mark_paid(num: str, pay_id: str = "") -> bool:
    """Идемпотентно: повторный webhook ничего не сломает. Если заказ успел
    истечь, но деньги пришли — всё равно засчитываем (резерв берём заново,
    даже в минус: такие случаи разбираем вручную, деньги не теряем)."""
    r = db.execute_returning(
        "UPDATE orders SET status = 'paid', paid_at = ?, pay_id = COALESCE(NULLIF(?, ''), pay_id) "
        "WHERE num = ? AND status IN ('new', 'expired') RETURNING qty, expires_at, status", (iso(now()), pay_id, num))
    if not r:
        return False
    q = int(r[0])
    was_expired = db.fetchone("SELECT 1 FROM events WHERE order_num = ? AND kind = 'expired'", (num,))
    if was_expired:
        db.execute("UPDATE stock SET sold = sold + ? WHERE id = 1", (q,))
        event(num, "paid_after_expiry", {"qty": q})
    else:
        db.execute("UPDATE stock SET reserved = reserved - ?, sold = sold + ? WHERE id = 1", (q, q))
    event(num, "paid", {"pay_id": pay_id})
    return True


async def expiry_loop():
    while True:
        try:
            rows = db.fetchall("SELECT num FROM orders WHERE status = 'new' AND expires_at < ?", (iso(now()),))
            for (num,) in rows:
                r = db.execute_returning(
                    "UPDATE orders SET status = 'expired' WHERE num = ? AND status = 'new' RETURNING qty", (num,))
                if r:
                    release(int(r[0]))
                    event(num, "expired")
        except Exception as e:
            _log.warning("expiry_loop: %s", e)
        await asyncio.sleep(60)


@app.on_event("startup")
async def _startup():
    init_db()
    asyncio.create_task(expiry_loop())
    _log.info("skazka: price=%s free=%s services=%s pay=%s", PRICE, free_stock(),
              delivery.available(), payments.provider().name)


# ── защита от ботов: простой лимит по IP ─────────────────────────────────────

_hits: dict = {}


def rate_limit(req: Request, key: str, limit: int, per: int):
    ip = (req.headers.get("x-forwarded-for") or (req.client.host if req.client else "")).split(",")[0].strip()
    t = time.time()
    k = (key, ip)
    arr = [x for x in _hits.get(k, []) if t - x < per]
    if len(arr) >= limit:
        raise HTTPException(429, "Слишком много запросов, попробуйте через минуту")
    arr.append(t)
    _hits[k] = arr
    if len(_hits) > 50000:
        _hits.clear()
    return ip


# ── подпись расчёта доставки ─────────────────────────────────────────────────

def _sign(payload: str) -> str:
    return hmac.new(SECRET.encode(), payload.encode(), hashlib.sha256).hexdigest()[:32]


def make_token(service, city, pvz, qty, cost, tariff) -> str:
    exp = int(time.time()) + 3600
    p = f"{service}|{city}|{pvz}|{qty}|{cost:.2f}|{tariff}|{exp}"
    return p + "|" + _sign(p)


def check_token(tok: str, service, city, pvz, qty):
    try:
        *parts, sig = tok.split("|")
        p = "|".join(parts)
        s, c, v, q, cost, tariff, exp = parts
    except ValueError:
        raise HTTPException(400, "Пересчитайте доставку")
    if not hmac.compare_digest(sig, _sign(p)) or (s, c, v, int(q)) != (service, city, pvz, qty):
        raise HTTPException(400, "Пересчитайте доставку")
    if int(exp) < time.time():
        raise HTTPException(400, "Расчёт доставки устарел — выберите пункт ещё раз")
    return float(cost), int(tariff)


# ── API лендинга ─────────────────────────────────────────────────────────────

def err(msg, code=400):
    return JSONResponse({"error": msg}, status_code=code)


@app.get("/api/config")
def api_config():
    return {"price": PRICE or None, "max_qty": MAX_QTY, "available": bool(PRICE) and free_stock() > 0,
            "services": delivery.available(), "seller": SELLER}


@app.get("/api/cities")
async def api_cities(req: Request, service: str, q: str):
    rate_limit(req, "geo", 120, 60)
    q = q.strip()[:60]
    if len(q) < 2:
        return {"cities": []}
    try:
        return {"cities": await delivery.get(service).cities(q)}
    except Exception as e:
        _log.warning("cities %s %r: %s", service, q, e)
        return err("Поиск города временно недоступен", 502)


@app.get("/api/pvz")
async def api_pvz(req: Request, service: str, city: str):
    rate_limit(req, "geo", 120, 60)
    try:
        return {"points": await delivery.get(service).points(city)}
    except Exception as e:
        _log.warning("pvz %s %s: %s", service, city, e)
        return err("Не удалось загрузить пункты выдачи", 502)


@app.get("/api/quote")
async def api_quote(req: Request, service: str, city: str, pvz: str, qty: int = 1):
    rate_limit(req, "quote", 60, 60)
    qty = max(1, min(MAX_QTY, qty))
    try:
        r = await delivery.get(service).quote(city, pvz, qty)
    except ValueError as e:
        return err(str(e))
    except Exception as e:
        _log.warning("quote %s %s %s: %s", service, city, pvz, e)
        return err("Служба доставки не отвечает, попробуйте ещё раз", 502)
    return {"cost": r["cost"], "days": r["days"],
            "token": make_token(service, city, pvz, qty, r["cost"], r["tariff"])}


PHONE_RE = re.compile(r"^(?:\+7|8|7)(\d{10})$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


@app.post("/api/order")
async def api_order(req: Request):
    ip = rate_limit(req, "order", 6, 600)
    try:
        b = await req.json()
    except Exception:
        return err("Некорректный запрос")
    if b.get("website"):                       # honeypot: поле невидимо людям
        _log.info("honeypot hit from %s", ip)
        return err("Не удалось создать заказ")
    if not PRICE:
        return err("Продажи ещё не открыты")
    try:
        qty = int(b.get("qty") or 1)
    except (TypeError, ValueError):
        return err("Некорректное количество")
    if not 1 <= qty <= MAX_QTY:
        return err(f"Можно заказать от 1 до {MAX_QTY} наборов")
    name = str(b.get("name") or "").strip()[:80]
    m = PHONE_RE.match(re.sub(r"[^\d+]", "", str(b.get("phone") or "")))
    email = str(b.get("email") or "").strip()[:80]
    if len(name) < 3:
        return err("Укажите имя и фамилию получателя")
    if not m:
        return err("Проверьте телефон: нужен российский номер")
    if not EMAIL_RE.match(email):
        return err("Проверьте e-mail")
    phone = "+7" + m.group(1)
    service = str(b.get("service") or "")
    city, pvz = str(b.get("city_code") or ""), str(b.get("pvz_code") or "")
    try:
        delivery.get(service)
    except ValueError as e:
        return err(str(e))
    ship, tariff = check_token(str(b.get("ship_quote") or ""), service, city, pvz, qty)

    if not reserve(qty):
        left = free_stock()
        return err("Наборы закончились" if left <= 0 else f"Осталось только {left} шт. — уменьшите количество", 409)

    num = None
    goods = round(PRICE * qty, 2)
    total = round(goods + ship, 2)
    try:
        for _ in range(5):
            cand = "NS-" + str(secrets.randbelow(900000) + 100000)
            if not db.fetchone("SELECT 1 FROM orders WHERE num = ?", (cand,)):
                num = cand
                break
        access = secrets.token_urlsafe(12)
        t = now()
        db.execute(
            "INSERT INTO orders (num, access, status, qty, price, goods_sum, ship_sum, total, name, phone, email, "
            "service, city_code, city_name, pvz_code, pvz_address, tariff, pay_provider, ip, created_at, expires_at) "
            "VALUES (?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (num, access, qty, PRICE, goods, ship, total, name, phone, email, service, city,
             str(b.get("city_name") or "")[:80], pvz, str(b.get("pvz_address") or "")[:200], tariff,
             payments.provider().name, ip, iso(t), iso(t + timedelta(minutes=HOLD_MIN))))
        event(num, "created", {"qty": qty, "total": total})
        pay = await payments.provider().create(num=num, amount=total, email=email, phone=phone,
                                               items=_receipt_items(qty, ship),
                                               return_url=f"{BASE_URL}/order/{num}?k={access}")
        db.execute("UPDATE orders SET pay_id = ? WHERE num = ?", (pay["id"], num))
    except Exception as e:
        _log.exception("order create failed: %s", e)
        release(qty)
        if num:
            db.execute("UPDATE orders SET status = 'cancelled' WHERE num = ? AND status = 'new'", (num,))
            event(num, "create_failed", {"error": str(e)[:300]})
        return err("Не удалось создать платёж, попробуйте ещё раз", 502)
    return {"num": num, "payment_url": pay["url"]}


def _receipt_items(qty, ship):
    """Позиции чека 54-ФЗ: товар и доставка отдельными строками."""
    items = [{"name": "Набор лубрикантов «Ночная сказка» 2×100 мл", "qty": qty, "price": PRICE,
              "vat": _env("RECEIPT_VAT", "none"), "object": "commodity"}]
    if ship > 0:
        items.append({"name": "Доставка", "qty": 1, "price": ship, "vat": _env("RECEIPT_VAT", "none"),
                      "object": "service"})
    return items


# ── оплата ───────────────────────────────────────────────────────────────────

@app.post("/api/pay/webhook/{provider}")
async def pay_webhook(provider: str, req: Request):
    p = payments.provider()
    if provider != p.name:
        raise HTTPException(404)
    res = await p.webhook(req)               # проверка подписи — внутри провайдера
    if res and res.get("paid"):
        if mark_paid(res["num"], res.get("pay_id", "")):
            _log.info("paid %s", res["num"])
    return p.webhook_ok()


@app.get("/pay/test/{num}", response_class=HTMLResponse)
def pay_test_page(num: str, k: str):
    """Заглушка банка: в тестовом режиме вместо формы оплаты."""
    if payments.provider().name != "test":
        raise HTTPException(404)
    o = get_order(num)
    if not o or o["access"] != k:
        raise HTTPException(404)
    return _page("Тестовая оплата", f"""
      <h1>Тестовая оплата</h1>
      <p>Заказ {html.escape(num)} на <b>{o['total']:,.0f} ₽</b>.</p>
      <p class="muted">Это заглушка вместо платёжной формы банка. В бою здесь будет страница эквайринга.</p>
      <form method="post" action="/pay/test/{html.escape(num)}?k={html.escape(k)}">
        <button class="btn big" name="r" value="ok">Оплатить</button>
        <button class="btn ghost" name="r" value="fail">Отказ</button>
      </form>""")


@app.post("/pay/test/{num}")
async def pay_test_do(num: str, k: str, req: Request):
    if payments.provider().name != "test":
        raise HTTPException(404)
    o = get_order(num)
    if not o or o["access"] != k:
        raise HTTPException(404)
    form = (await req.body()).decode()
    if "r=ok" in form:
        mark_paid(num, "test-" + num)
    return RedirectResponse(f"/order/{num}?k={k}", status_code=303)


# ── страницы ─────────────────────────────────────────────────────────────────

STATUS_TEXT = {
    "new": ("Ждём оплату", "Заказ создан, но ещё не оплачен. Резерв держится {hold} минут."),
    "paid": ("Оплачен", "Спасибо! Соберём и отправим в течение 1–3 рабочих дней. Трек-номер придёт на e-mail."),
    "packed": ("Собран", "Заказ собран и ждёт передачи в службу доставки."),
    "shipped": ("Отправлен", "Посылка в пути."),
    "delivered": ("Доставлен", "Заказ в пункте выдачи или уже получен."),
    "expired": ("Время оплаты вышло", "Резерв снят. Если вы всё-таки оплатили — напишите нам, разберёмся."),
    "cancelled": ("Отменён", "Заказ отменён."),
}


def _page(title, body):
    return f"""<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>{html.escape(title)}</title><link rel="stylesheet" href="/static/site.css?v=1"></head>
<body><div class="status-page">{body}<p style="margin-top:40px"><a href="/">← на главную</a></p></div></body></html>"""


@app.get("/", include_in_schema=False)
def index():
    return FileResponse(os.path.join(HERE, "static", "index.html"))


@app.get("/order/{num}", response_class=HTMLResponse)
def order_page(num: str, k: str = ""):
    o = get_order(num)
    if not o or not k or not hmac.compare_digest(o["access"], k):
        raise HTTPException(404, "Заказ не найден")
    head, text = STATUS_TEXT.get(o["status"], (o["status"], ""))
    track = ""
    if o["track"]:
        link = f"https://www.cdek.ru/ru/tracking?order_id={html.escape(o['track'])}" if o["service"] == "cdek" else "#"
        track = f'<p>Трек-номер: <a href="{link}" target="_blank">{html.escape(o["track"])}</a></p>'
    again = ""
    if o["status"] == "new" and payments.provider().name == "test":
        again = f'<p><a class="btn" href="/pay/test/{html.escape(num)}?k={html.escape(k)}">Оплатить</a></p>'
    return _page(f"Заказ {num}", f"""
      <div class="kicker">Заказ {html.escape(num)}</div>
      <h1>{html.escape(head)}</h1>
      <p>{html.escape(text.format(hold=HOLD_MIN))}</p>
      {track}{again}
      <p class="muted">{o['qty']} × набор «Ночная сказка» · {o['total']:,.0f} ₽ ·
        {'СДЭК' if o['service'] == 'cdek' else 'Ozon'}: {html.escape(o['pvz_address'] or '')}</p>""")


def _legal(name):
    path = os.path.join(HERE, "legal", name + ".html")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            return f.read().replace("{{SELLER_NAME}}", html.escape(SELLER["name"])) \
                           .replace("{{SELLER_REQ}}", html.escape(SELLER["req"]))
    return "<p>Документ готовится.</p>"


@app.get("/oferta", response_class=HTMLResponse)
def oferta():
    return _page("Публичная оферта", _legal("oferta"))


@app.get("/privacy", response_class=HTMLResponse)
def privacy():
    return _page("Политика обработки персональных данных", _legal("privacy"))


@app.get("/healthz")
def healthz():
    return {"ok": True, "free": free_stock()}
