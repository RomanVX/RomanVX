"""Ретранслятор Telegram Bot API для бота магазина «Ночная сказка».

Сервер магазина в РФ, api.telegram.org оттуда недоступен; бесплатный сервис
tg-relay на Render приостановлен по лимиту, поэтому релей живёт здесь.
/tg/<method> с заголовком X-Bot-Token → https://api.telegram.org/bot<token>/<method>.
Пропускает только бота ALLOWED_BOT_ID (числовой id — не секрет), остальное — 404.
Токен и тела запросов не логируются.
"""
import re

import httpx
from fastapi import Request
from fastapi.responses import Response

ALLOWED_BOT_ID = "9267734470"
TOKEN_RE = re.compile(r"^(\d+):[A-Za-z0-9_-]{30,}$")
METHOD_RE = re.compile(r"^/tg/([A-Za-z]{1,64})$")
MAX_BODY = 20 * 1024 * 1024

_client = httpx.AsyncClient(timeout=httpx.Timeout(90.0, connect=15.0), cookies=None)


async def handle(request: Request) -> Response:
    tok = request.headers.get("x-bot-token", "")
    t, m = TOKEN_RE.match(tok), METHOD_RE.match(request.url.path)
    n = int(request.headers.get("content-length") or 0)
    if request.method not in ("GET", "POST") or not t or t.group(1) != ALLOWED_BOT_ID or not m or n > MAX_BODY:
        return Response(status_code=404)
    body = await request.body()
    hdr = {}
    if request.headers.get("content-type"):
        hdr["Content-Type"] = request.headers["content-type"]
    try:
        r = await _client.request(request.method, f"https://api.telegram.org/bot{tok}/{m.group(1)}",
                                  content=body or None, headers=hdr)
        _client.cookies.clear()
        return Response(r.content, status_code=r.status_code,
                        media_type=r.headers.get("content-type", "application/json"))
    except Exception as e:
        print("tg relay upstream error:", m.group(1), type(e).__name__, flush=True)
        return Response(b'{"ok":false,"error_code":502,"description":"relay upstream error"}',
                        status_code=502, media_type="application/json")
