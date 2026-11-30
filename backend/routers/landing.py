"""Заявки с публичного лендинга фулфилмента (marketpartners.ru) → Telegram.

Публичный endpoint (без cookie-сессии, префикс в auth._PUBLIC_PREFIXES).
Защита: honeypot-поле, лимит по IP, обрезка длин. Сообщение уходит в чат
LEADS_TG_CHAT_ID (если задан) либо в основной TG_CHAT_ID бота.
"""
import html
import logging
import os
import time

from fastapi import APIRouter, Request

router = APIRouter(prefix="/api/landing", tags=["landing"])
_log = logging.getLogger("landing")

_RATE: dict[str, list[float]] = {}      # ip → timestamps
_RATE_N, _RATE_WINDOW = 5, 600           # 5 заявок / 10 минут с одного IP

TOPICS = {"calc": "Расчёт тарифа", "consult": "Консультация", "tour": "Экскурсия по складу",
          "move": "Переезд", "fix": "Зафиксировать расчёт", "fbo": "Расчёт FBO"}


ADD_ONS = {
    "barcode": "Маркировка товара (Штрихкод)",
    "kiz": "Маркировка товара (КИЗ)",
    "packaging": "Упаковка товара (бабл-плёнка + курьер-пакет)",
    "twice_daily": "Отгрузка 2 раза в день",
}


def _clip(v, n: int) -> str:
    return str(v or "").strip()[:n]


@router.post("/lead")
async def landing_lead(payload: dict, request: Request):
    if _clip(payload.get("website"), 10):          # honeypot: боты заполняют всё
        return {"ok": True}
    ip = (request.headers.get("x-forwarded-for") or
          (request.client.host if request.client else "")).split(",")[0].strip()
    now = time.time()
    hits = [t for t in _RATE.get(ip, []) if now - t < _RATE_WINDOW]
    if len(hits) >= _RATE_N:
        return {"ok": False, "error": "Слишком много заявок, попробуйте позже"}
    name = _clip(payload.get("name"), 80)
    contact = _clip(payload.get("contact"), 120)
    if not contact:
        return {"ok": False, "error": "Укажите телефон или Telegram"}
    hits.append(now)
    _RATE[ip] = hits
    topic = TOPICS.get(_clip(payload.get("topic"), 20), _clip(payload.get("topic"), 40) or "—")
    form = _clip(payload.get("form"), 20)
    calc = payload.get("calc") if isinstance(payload.get("calc"), dict) else {}
    lines = [f"📩 <b>Заявка с сайта</b> · {html.escape(topic)}",
             f"👤 {html.escape(name) or '—'}",
             f"📞 {html.escape(contact)}"]
    fbo = payload.get("fbo")
    if isinstance(fbo, dict):
        total = fbo.get("total")
        lines.append("🧮 Операции FBO: " + html.escape(_clip(total if total != 0 else "0", 20)) + " ₽")
        if fbo.get("units") is not None:
            lines.append(html.escape(
                f"Поставка: {_clip(fbo.get('units'), 16)} ед. · "
                f"{_clip(fbo.get('transportBoxes'), 16)} трансп. кор. · "
                f"{_clip(fbo.get('transportPallets'), 16)} пал. на отгрузку"
            ))
        items = fbo.get("items")
        if isinstance(items, list):
            for item in items[:18]:
                if isinstance(item, dict):
                    lines.append(html.escape(
                        f"• {_clip(item.get('name'), 70)} · {_clip(item.get('quantity'), 30)}"
                        f" · {_clip(item.get('cost') if item.get('cost') != 0 else '0', 20)} ₽"
                    ))
        quotes = fbo.get("quotes")
        if isinstance(quotes, list) and quotes:
            labels = [_clip(label, 70) for label in quotes[:3]]
            lines.append("По запросу: " + html.escape(", ".join(labels)))
    elif calc:
        lines.append("🧮 Калькулятор: " + html.escape(
            f"{_clip(calc.get('orders'), 12)} заказов/день · вес {_clip(calc.get('weight'), 20)}"
            f"{' · хрупкий' if calc.get('fragile') else ''} · ставка {_clip(calc.get('rate'), 12)} ₽"
            f" · ≈ {_clip(calc.get('month'), 20)} ₽/мес"))
        category = _clip(calc.get("category"), 80)
        if category:
            lines.append("Категория товара: " + html.escape(category))
        chosen = calc.get("addons")
        if isinstance(chosen, list):
            labels = [label for key, label in ADD_ONS.items() if key in chosen]
            if labels:
                lines.append("Дополнительные услуги: " + html.escape(", ".join(labels)))
    lines.append(f"🕒 {time.strftime('%d.%m.%Y %H:%M', time.gmtime(now + 3 * 3600))} МСК"
                 f" · {html.escape(form or 'форма')}")
    text = "\n".join(lines)
    try:
        import agent_review
        chat = os.getenv("LEADS_TG_CHAT_ID", "").strip() or ""
        ok = await agent_review.tg_send(text, chat_id=chat)
    except Exception as e:
        _log.warning("lead → tg: %s", e)
        ok = False
    _log.info("lead %s: %s / %s (tg=%s)", ip, name, contact, ok)
    if not ok:
        return {"ok": False, "error": "Не удалось отправить, напишите нам в Telegram"}
    return {"ok": True}
