"""Службы доставки для лендинга: СДЭК (API v2) и Ozon (подключается после
договора). Единый интерфейс: cities(q) → [{code,name,region}],
points(city_code) → [{code,address,type,work_time,note}],
quote(city_code, pvz_code, qty) → {cost, days}.

Отправляем со склада в Чехове: сдаём посылки в офис СДЭК (тариф «склад-склад»
136, на постамат — 368 «склад-постамат»). Тестовый контур СДЭК
(api.edu.cdek.ru) работает с публичными тестовыми ключами — для разработки.
"""
import logging
import os
import time

import httpx

_log = logging.getLogger("skazka.delivery")


def _env(k, d=""):
    return (os.getenv(k) or d).strip()


# вес и габариты одной посылки на N наборов: косметичка ещё в разработке —
# цифры задаются переменными и уточняются по образцу
PACK_WEIGHT_G = int(_env("PACK_WEIGHT_G", "450"))         # один набор в упаковке
PACK_L, PACK_W, PACK_H = (int(x) for x in _env("PACK_DIMS", "22x16x8").split("x"))


def package(qty: int) -> dict:
    qty = max(1, int(qty))
    return {"weight": PACK_WEIGHT_G * qty, "length": PACK_L, "width": PACK_W,
            "height": PACK_H * qty}


# ── СДЭК ─────────────────────────────────────────────────────────────────────

class Cdek:
    name = "cdek"

    def __init__(self):
        self.test = _env("CDEK_TEST", "1") == "1"
        self.base = "https://api.edu.cdek.ru/v2" if self.test else "https://api.cdek.ru/v2"
        # публичные тестовые ключи СДЭК — только для api.edu.cdek.ru
        self.cid = _env("CDEK_CLIENT_ID", "wqGwiQx0gg8mLtiEKsUinjVSICCjtTEP" if self.test else "")
        self.secret = _env("CDEK_CLIENT_SECRET", "RmAmgvSgSl1yirlz9QupbzOJVqhCxcP5" if self.test else "")
        self.from_city = int(_env("CDEK_FROM_CITY", "412"))      # Чехов
        self.tariff_pvz = int(_env("CDEK_TARIFF_PVZ", "136"))
        self.tariff_postamat = int(_env("CDEK_TARIFF_POSTAMAT", "368"))
        self._tok, self._tok_exp = "", 0.0
        self._cache: dict = {}

    @property
    def configured(self) -> bool:
        return bool(self.cid and self.secret)

    async def _token(self, c: httpx.AsyncClient) -> str:
        if self._tok and time.time() < self._tok_exp - 60:
            return self._tok
        r = await c.post(f"{self.base}/oauth/token", data={
            "grant_type": "client_credentials", "client_id": self.cid, "client_secret": self.secret})
        r.raise_for_status()
        j = r.json()
        self._tok, self._tok_exp = j["access_token"], time.time() + int(j.get("expires_in", 3600))
        return self._tok

    async def req(self, method: str, path: str, **kw):
        async with httpx.AsyncClient(timeout=20) as c:
            h = {"Authorization": "Bearer " + await self._token(c)}
            r = await c.request(method, self.base + path, headers=h, **kw)
            if r.status_code == 401:            # токен протух раньше срока
                self._tok = ""
                h = {"Authorization": "Bearer " + await self._token(c)}
                r = await c.request(method, self.base + path, headers=h, **kw)
            return r

    def _cached(self, key, ttl):
        v = self._cache.get(key)
        return v[1] if v and time.time() - v[0] < ttl else None

    async def cities(self, q: str) -> list:
        key = ("c", q.lower())
        if (v := self._cached(key, 86400)) is not None:
            return v
        r = await self.req("GET", "/location/suggest/cities", params={"name": q, "country_code": "RU"})
        r.raise_for_status()
        out = []
        for x in r.json()[:12]:
            parts = [p.strip() for p in (x.get("full_name") or "").split(",")]
            out.append({"code": str(x["code"]), "name": parts[0] if parts else "",
                        "region": ", ".join(parts[1:-1][-1:])})
        self._cache[key] = (time.time(), out)
        return out

    async def points(self, city_code: str) -> list:
        key = ("p", city_code)
        if (v := self._cached(key, 6 * 3600)) is not None:
            return v
        r = await self.req("GET", "/deliverypoints", params={"city_code": int(city_code), "type": "ALL"})
        r.raise_for_status()
        out = []
        for p in r.json():
            if not p.get("is_handout", True):
                continue
            loc = p.get("location") or {}
            out.append({"code": p["code"], "address": loc.get("address") or loc.get("address_full") or "",
                        "type": p.get("type") or "PVZ", "work_time": p.get("work_time") or "",
                        "note": (p.get("address_comment") or "")[:160]})
        out.sort(key=lambda x: x["address"])
        self._cache[key] = (time.time(), out)
        return out

    async def quote(self, city_code: str, pvz_code: str, qty: int) -> dict:
        pts = {p["code"]: p for p in await self.points(city_code)}
        p = pts.get(pvz_code)
        if not p:
            raise ValueError("пункт выдачи не найден")
        tariff = self.tariff_postamat if p["type"] == "POSTAMAT" else self.tariff_pvz
        r = await self.req("POST", "/calculator/tariff", json={
            "tariff_code": tariff, "from_location": {"code": self.from_city},
            "to_location": {"code": int(city_code)}, "packages": [package(qty)]})
        j = r.json()
        if r.status_code != 200 or "total_sum" not in j:
            msg = "; ".join(e.get("message", "") for e in j.get("errors", [])) or r.text[:200]
            raise ValueError(f"СДЭК: {msg}")
        lo, hi = j.get("period_min"), j.get("period_max")
        days = f"{lo}–{hi} дн." if lo != hi else f"{hi} дн."
        return {"cost": float(j["total_sum"]), "days": days, "tariff": tariff}


# ── Ozon ─────────────────────────────────────────────────────────────────────

class OzonDelivery:
    """Заготовка: подключается после договора Ozon на доставку для внешних
    продавцов и получения ключей API. До этого вариант Ozon на сайте скрыт."""
    name = "ozon"

    @property
    def configured(self) -> bool:
        return bool(_env("OZON_DELIVERY_KEY"))

    async def cities(self, q):
        raise ValueError("доставка Ozon ещё не подключена")

    async def points(self, city_code):
        raise ValueError("доставка Ozon ещё не подключена")

    async def quote(self, city_code, pvz_code, qty):
        raise ValueError("доставка Ozon ещё не подключена")


SERVICES = {"cdek": Cdek(), "ozon": OzonDelivery()}


def get(name: str):
    s = SERVICES.get(name)
    if not s or not s.configured:
        raise ValueError("служба доставки недоступна")
    return s


def available() -> list:
    return [k for k, s in SERVICES.items() if s.configured]


# ── создание отправлений и этикеток (для интерфейса сборки) ──────────────────

async def cdek_create(o: dict) -> str:
    """Создаёт заказ в СДЭК (тип «интернет-магазин», оплачен на сайте —
    наложенного платежа нет). Возвращает uuid заказа СДЭК."""
    c = SERVICES["cdek"]
    ship_point = _env("CDEK_SHIPMENT_POINT", "CHKHV1" if c.test else "")
    if not ship_point:
        raise ValueError("не задан CDEK_SHIPMENT_POINT — пункт СДЭК, куда сдаём посылки")
    pkg = package(o["qty"])
    unit_w = PACK_WEIGHT_G
    body = {
        "type": 1, "number": o["num"], "tariff_code": o.get("tariff") or c.tariff_pvz,
        "shipment_point": ship_point, "delivery_point": o["pvz_code"],
        "recipient": {"name": o["name"], "phones": [{"number": o["phone"]}], "email": o["email"]},
        "packages": [dict(pkg, number="1", items=[{
            "name": "Косметическое средство", "ware_key": "NST-11", "amount": o["qty"],
            "payment": {"value": 0}, "cost": float(o["price"]), "weight": unit_w}])],
    }
    r = await c.req("POST", "/orders", json=body)
    j = r.json()
    if r.status_code not in (200, 202) or not (j.get("entity") or {}).get("uuid"):
        raise ValueError("СДЭК: " + "; ".join(e.get("message", "") for req in j.get("requests", [])
                                               for e in req.get("errors", []) or []) or r.text[:300])
    return j["entity"]["uuid"]


async def cdek_track(uuid: str) -> str:
    """Номер отправления СДЭК (трек) появляется через несколько секунд после создания."""
    r = await SERVICES["cdek"].req("GET", f"/orders/{uuid}")
    j = r.json()
    ent = j.get("entity") or {}
    for req in j.get("requests", []):
        if req.get("state") == "INVALID":
            raise ValueError("СДЭК отклонил заказ: " + "; ".join(e.get("message", "") for e in req.get("errors", [])))
    return ent.get("cdek_number") or ""


async def cdek_labels(uuids: list) -> bytes:
    """PDF со штрихкод-этикетками (А6) на пачку заказов."""
    import asyncio
    c = SERVICES["cdek"]
    r = await c.req("POST", "/print/barcodes", json={
        "orders": [{"order_uuid": u} for u in uuids], "copy_count": 1, "format": "A6"})
    puid = (r.json().get("entity") or {}).get("uuid")
    if not puid:
        raise ValueError("СДЭК: не удалось заказать этикетки: " + r.text[:300])
    for _ in range(30):
        await asyncio.sleep(1)
        j = (await c.req("GET", f"/print/barcodes/{puid}")).json()
        ent = j.get("entity") or {}
        st = [s.get("code") for s in ent.get("statuses", [])]
        if ent.get("url") and "READY" in st:
            pdf = await c.req("GET", f"/print/barcodes/{puid}.pdf")
            return pdf.content
        if "INVALID" in st or "REMOVED" in st:
            raise ValueError("СДЭК: этикетки не сформированы")
    raise ValueError("СДЭК: этикетки не готовы за 30 секунд, попробуйте ещё раз")
