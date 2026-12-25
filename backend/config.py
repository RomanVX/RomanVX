import os
import logging
from dotenv import load_dotenv


def ai_gate():
    """Экономия Anthropic API: все ИИ-вызовы, кроме ответов на отзывы
    (review_ai.py), проходят через этот гейт. Пока AI_ONLY_REVIEWS включён
    (по умолчанию), гейт бросает RuntimeError с понятным текстом — вызовы
    падают в свои обработчики ошибок и токены не тратятся.
    Вернуть ИИ-функции: AI_ONLY_REVIEWS=0 в env (Render)."""
    if AI_ONLY_REVIEWS:
        raise RuntimeError(AI_PAUSED_MSG)

load_dotenv()  # no-op on Render (env vars already set), safe to keep

WB_API_KEY: str    = os.getenv("WB_API_KEY", "").strip()
WB_ADVERT_KEY: str = os.getenv("WB_ADVERT_KEY", WB_API_KEY).strip()

OZON_CLIENT_ID: str = os.getenv("OZON_CLIENT_ID", "").strip()
OZON_API_KEY: str   = os.getenv("OZON_API_KEY", "").strip()

YM_API_KEY: str      = os.getenv("YM_API_KEY", "").strip()
YM_CAMPAIGN_ID: str  = os.getenv("YM_CAMPAIGN_ID", "").strip()
YM_BUSINESS_ID: str  = os.getenv("YM_BUSINESS_ID", "").strip()

ANTHROPIC_API_KEY: str = os.getenv("ANTHROPIC_API_KEY", "").strip()

# Режим экономии: работают только ответы на отзывы, остальные ИИ-функции
# (TG-бот, стратег, новости, AI-анализы, советы по рекламе) выключены.
# Отключить экономию: AI_ONLY_REVIEWS=0 в env.
AI_ONLY_REVIEWS: bool = os.getenv("AI_ONLY_REVIEWS", "1").strip().lower() \
    not in ("0", "false", "off")
AI_PAUSED_MSG = ("🔇 ИИ-функции приостановлены для экономии Anthropic API — "
                 "работают только ответы на отзывы. Вернуть: AI_ONLY_REVIEWS=0 "
                 "в переменных окружения Render.")

# ── Кабинет ─────────────────────────────────────────────────────────────────
# Один деплой = один кабинет; кабинет задаётся переменными окружения.
# biomed — Biomed Nutrition (WB+Ozon+YM), fk — Фабрика красоты/Миагра (WB+Ozon)
CABINET: str = os.getenv("CABINET", "biomed").strip().lower()
_CAB_DEFAULTS = {
    "biomed": {"name": "Biomed Nutrition", "marketplaces": ["WB", "OZON", "YM"]},
    "fk":     {"name": "Фабрика красоты",  "marketplaces": ["WB", "OZON"]},
    # клиенты агентства: только аналитика, в кабинетах ничего не меняем
    "tl":     {"name": "Технолюкс", "marketplaces": ["WB", "OZON"], "client": True, "mono": "ТЛ"},
    "avr":    {"name": "Аврора",    "marketplaces": ["WB"],         "client": True, "mono": "АВ"},
    # свой кабинет на полном функционале (отзывы, вопросы, остатки), только WB
    "krs":    {"name": "Краше",     "marketplaces": ["WB"],         "mono": "КР",
               "theme": ("#c2185b", "#f06292"), "plan_only": True, "unit_by_category": True},
}
CABINET_NAME: str = os.getenv("CABINET_NAME", "").strip() \
    or _CAB_DEFAULTS.get(CABINET, {}).get("name", CABINET)
CABINET_MARKETPLACES: list = _CAB_DEFAULTS.get(CABINET, {}).get("marketplaces", ["WB", "OZON", "YM"])
if not YM_API_KEY and "YM" in CABINET_MARKETPLACES:
    CABINET_MARKETPLACES = [m for m in CABINET_MARKETPLACES if m != "YM"]
# Кабинет клиента агентства: только чтение (никаких изменений цен, рекламы,
# карточек, ответов на отзывы, остатков) и аналитический набор разделов.
# Можно задать явно: READ_ONLY=1/0 в env.
IS_CLIENT_CABINET: bool = bool(_CAB_DEFAULTS.get(CABINET, {}).get("client"))
READ_ONLY: bool = os.getenv("READ_ONLY", "1" if IS_CLIENT_CABINET else "0").strip().lower() \
    in ("1", "true", "on", "yes")
CABINET_MONO: str = os.getenv("CABINET_MONO", "").strip() or _CAB_DEFAULTS.get(CABINET, {}).get("mono", "")
OTHER_CABINET_MONO: str = os.getenv("OTHER_CABINET_MONO", "").strip() \
    or {"tl": "АВ", "avr": "ТЛ"}.get(CABINET, "")
# Своя тема кабинета: оформление как у кабинетов клиентов (client-ui), но в
# фирменных цветах. THEME_COLOR — основной цвет, THEME_COLOR2 — второй акцент.
_THEME = _CAB_DEFAULTS.get(CABINET, {}).get("theme") or ("", "")
THEME_COLOR: str = os.getenv("THEME_COLOR", "").strip() or _THEME[0]
THEME_COLOR2: str = os.getenv("THEME_COLOR2", "").strip() or _THEME[1] or THEME_COLOR
# «Склад» — только планирование поставок WB (без FBS-склада, кластеров, Ozon)
PLAN_ONLY: bool = bool(_CAB_DEFAULTS.get(CABINET, {}).get("plan_only"))
# Юнитка по категориям товаров (шапки, топы…) вместо брендов: бренд один
UNIT_BY_CATEGORY: bool = bool(_CAB_DEFAULTS.get(CABINET, {}).get("unit_by_category"))
UI_PROFILE: str = os.getenv("UI_PROFILE", "analytics" if IS_CLIENT_CABINET else "full").strip().lower()
# DEMO_CABINET=1 — показательный кабинет клиента на выдуманных данных: ключи
# площадок и ИИ не используются (даже если заданы), все разделы наполнены
# демо-цифрами. Для показа клиенту, «как будет, когда подключим всё».
DEMO_CABINET: bool = os.getenv("DEMO_CABINET", "").strip().lower() in ("1", "true", "yes", "on")
# DEMO_FILL=1 — боевой кабинет, но инструменты без реальных данных (нет ключа,
# подписки и т.п.) показывают пример на настоящих товарах кабинета с пометкой
# «Пример данных». Ответы на демо-вопросы/отзывы никуда не отправляются.
DEMO_FILL: bool = os.getenv("DEMO_FILL", "").strip().lower() in ("1", "true", "yes", "on")
if DEMO_CABINET:
    WB_API_KEY = WB_ADVERT_KEY = ""
    OZON_CLIENT_ID = OZON_API_KEY = ""
    YM_API_KEY = ""
    CABINET_MARKETPLACES = [m for m in CABINET_MARKETPLACES if m != "YM"]
# у кабинета клиента площадка без ключа просто не показывается (без демо-данных)
if IS_CLIENT_CABINET and not DEMO_CABINET:
    if not WB_API_KEY:
        CABINET_MARKETPLACES = [m for m in CABINET_MARKETPLACES if m != "WB"]
    if not OZON_CLIENT_ID:
        CABINET_MARKETPLACES = [m for m in CABINET_MARKETPLACES if m != "OZON"]
# ссылка на второй кабинет (другой деплой) — для карточки на экране выбора
OTHER_CABINET_URL: str  = os.getenv("OTHER_CABINET_URL", "").strip()
OTHER_CABINET_NAME: str = os.getenv("OTHER_CABINET_NAME", "").strip() \
    or {"fk": "Biomed Nutrition", "tl": "Аврора", "avr": "Технолюкс"}.get(CABINET, "Фабрика красоты")

USE_MOCK: bool = not WB_API_KEY or WB_API_KEY == "your_wildberries_api_key_here"
USE_ADVERT_MOCK: bool = not WB_ADVERT_KEY or WB_ADVERT_KEY == "your_wildberries_api_key_here"

# Демо-кабинет (мок-режим) НЕ имеет права тратить деньги: ИИ-ключ принудительно
# обнуляется, даже если его по ошибке добавили в env — все ИИ-функции вернут
# «настройте ANTHROPIC_API_KEY» вместо реальных платных вызовов.
if USE_MOCK and ANTHROPIC_API_KEY:
    ANTHROPIC_API_KEY = ""
    logging.getLogger(__name__).warning(
        "Демо-режим: ANTHROPIC_API_KEY проигнорирован — траты ИИ отключены")

logging.basicConfig(level=logging.INFO)
_log = logging.getLogger(__name__)
_log.info("WB Analytics mode: %s", "MOCK" if USE_MOCK else f"LIVE (key …{WB_API_KEY[-6:]})")
_log.info("WB Advert mode: %s", "MOCK" if USE_ADVERT_MOCK else f"LIVE (key …{WB_ADVERT_KEY[-6:]})")
_log.info("Ozon: %s", "configured" if OZON_CLIENT_ID else "not configured")
_log.info("YM: %s", "configured" if YM_API_KEY else "not configured")

