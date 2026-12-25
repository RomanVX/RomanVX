import asyncio
import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
import re
from fastapi.staticfiles import StaticFiles
from fastapi.responses import HTMLResponse
from fastapi.responses import FileResponse

from datetime import datetime, timedelta

from routers import dashboard, upload, advert, reviews, finance, tools, docs
import cache
import cost_store
import heavy
import ozon_client
import reviews_client
import ym_client

_log = logging.getLogger("weekly_prefetch")
_PREFETCH_INTERVAL = 1800  # 30 минут


async def _accumulate_sales():
    """Гарантированно складывает продажи за последние 30 дней в БД (write-through
    внутри fetch-функций). Не зависит от кешей дашборда."""
    dt_to   = datetime.utcnow()
    dt_from = dt_to - timedelta(days=30)
    df, dt = dt_from.strftime("%Y-%m-%d"), dt_to.strftime("%Y-%m-%d")
    # WB — persist_wb срабатывает write-through при каждом реальном обновлении
    # кеша (weekly_orders/stocks_table только что его загрузили), поэтому
    # принудительный invalidate() здесь означал бы двойную выкачку 90 дней.
    from config import IS_CLIENT_CABINET
    try:
        # кабинеты клиентов: история заказов WB пишется из воронки (sales_daily),
        # 90 дней сырых заказов/продаж ради накопления не держим (сотни МБ)
        if not IS_CLIENT_CABINET:
            await cache.get_raw_data(dt_from, dt_to)
    except Exception as exc:
        _log.warning("accumulate WB failed: %s", exc)
    # Ozon / YM — get_sales_detail сами вызывают persist_detail
    try:
        await ozon_client.get_sales_detail(df, dt)
    except Exception as exc:
        _log.warning("accumulate Ozon failed: %s", exc)
    try:
        await ym_client.get_sales_detail(df, dt)
    except Exception as exc:
        _log.warning("accumulate YM failed: %s", exc)


async def _prefetch_weekly():
    """Фоновая задача: обновляет кеши weekly_orders/stocks_table, отзывы и историю продаж."""
    await asyncio.sleep(5)  # дать серверу подняться
    while True:
        try:
            _log.info("Prefetching weekly_orders...")
            await dashboard.get_weekly_orders()
            _log.info("weekly_orders cache updated")
        except Exception as exc:
            _log.warning("weekly_orders prefetch failed: %s", exc)
        from config import IS_CLIENT_CABINET
        try:
            # кабинеты клиентов: склад/логистику не ведём — раздел скрыт,
            # тяжёлую сборку остатков в фоне не гоняем (память)
            if not IS_CLIENT_CABINET:
                _log.info("Prefetching stocks_table...")
                await dashboard.get_stocks_table()
                _log.info("stocks_table cache updated")
        except Exception as exc:
            _log.warning("stocks_table prefetch failed: %s", exc)
        try:
            _log.info("Refreshing reviews...")
            await heavy.guard(reviews_client.refresh_all(), "reviews")
            _log.info("reviews refreshed")
            # прогрев тяжёлых ответов «Отзывы» и «Продуктолог» — вкладки
            # открываются мгновенно, а не считают 90+ тыс. отзывов при открытии
            from routers import reviews as _rv, tools as _tl
            await _rv.warm()
            await _tl.get_productolog(refresh=False)
        except Exception as exc:
            _log.warning("reviews refresh failed: %s", exc)
        try:
            _log.info("Accumulating sales history...")
            await heavy.guard(_accumulate_sales(), "accumulate_sales")
            _log.info("sales history accumulated")
        except Exception as exc:
            _log.warning("sales accumulation failed: %s", exc)
        try:
            import agent_review as _agent
            await _agent.accumulate_prices()
        except Exception as exc:
            _log.warning("price accumulation failed: %s", exc)
        await asyncio.sleep(_PREFETCH_INTERVAL)


async def _warm_finance():
    """Прогрев финансов отдельным циклом со стартовой задержкой и паузами:
    на Render free одновременный старт всех сборок (WB детальный, Ozon по
    дням, YM отчёты) забивает CPU/память и роняет инстанс (502)."""
    # даём подняться основным кешам после деплоя; на общем сервере (multi.py)
    # кабинеты прогреваются по очереди — WARM_DELAY у каждого свой
    await asyncio.sleep(int(os.getenv("WARM_DELAY", "180") or 180))
    from routers import finance as _fin
    from config import CABINET_MARKETPLACES as _mps
    while True:
        for name, mp, fn in (("WB", "WB", _fin.get_wb_pnl),
                             ("Ozon", "OZON", _fin.get_ozon_pnl),
                             ("YM", "YM", _fin.get_ym_pnl)):
            if mp not in _mps:      # площадки нет в кабинете — не тратим время
                continue
            try:
                await fn(months=6, refresh=False)
                _log.info("finance warm: %s ok", name)
            except Exception as exc:
                _log.warning("finance warm %s failed: %s", name, exc)
            await asyncio.sleep(120)   # сборки стартуют по очереди, не разом
        if "OZON" in _mps:
            # «Ozon → Продвижение по товарам»: у крупного кабинета первая сборка
            # идёт минуты — запускаем фоном заранее, к открытию раздела готово
            try:
                from routers import promo_sku as _ps
                await _ps.promo_ozon(n=7, refresh=False)
            except Exception as exc:
                _log.warning("promo warm failed: %s", exc)
        await asyncio.sleep(_PREFETCH_INTERVAL)


async def _keep_awake():
    """Не даём Render free усыпить сервис (спит после 15 мин без входящих).

    Пингуем собственный внешний URL (запрос идёт через прокси Render и
    считается входящим) и второй кабинет. RENDER_EXTERNAL_URL Render
    подставляет сам. Окно активности — KEEP_AWAKE_HOURS по МСК
    (по умолчанию 7-24), ночью сервис спит и экономит бесплатные часы.
    Выключить: KEEP_AWAKE=0."""
    if os.getenv("KEEP_AWAKE", "1") != "1":
        return
    self_url = os.getenv("KEEP_AWAKE_URL") or os.getenv("RENDER_EXTERNAL_URL") or ""
    from config import OTHER_CABINET_URL
    urls = [u.rstrip("/") + "/api/health"
            for u in (self_url, OTHER_CABINET_URL or "") if u and u.startswith("http")]
    fetch_url = os.getenv("WB_FETCH_URL", "").strip()
    if fetch_url:
        urls.append(fetch_url.rstrip("/") + "/healthz")
    if not urls:
        return
    try:
        lo, hi = (int(x) for x in os.getenv("KEEP_AWAKE_HOURS", "7-24").split("-"))
    except ValueError:
        lo, hi = 7, 24
    import httpx
    klog = logging.getLogger("keep_awake")
    klog.info("keep-awake: %s, окно %d-%d МСК", urls, lo, hi)
    while True:
        msk_hour = (datetime.utcnow() + timedelta(hours=3)).hour
        if lo <= msk_hour < hi:
            for u in urls:
                try:
                    async with httpx.AsyncClient(timeout=25) as c:
                        await c.get(u)
                except Exception as exc:
                    klog.warning("keep-awake ping %s failed: %s", u, exc)
        await asyncio.sleep(600)   # пинг каждые 10 мин (< 15 мин до сна)


async def _competitors_daily():
    """Дашборд конкурентов: суточный срез выдачи WB через домашний агент.
    Окно 11-21 МСК (ПК включён), дедуп по дню через kv_cache."""
    import snapshot as _snap
    from routers import tools as _tools
    await asyncio.sleep(600)   # даём прогреться основным сборкам
    while True:
        now = datetime.utcnow() + timedelta(hours=3)
        today = now.strftime("%Y-%m-%d")
        if 11 <= now.hour < 21:
            last = await asyncio.to_thread(_snap.load, "competitors_last_day", "")
            if last != today:
                try:
                    res = await _tools.competitors_collect_daily()
                    if res.get("ok"):
                        await asyncio.to_thread(_snap.save, "competitors_last_day", today)
                except Exception as e:
                    logging.getLogger("competitors").warning("daily failed: %s", e)
        await asyncio.sleep(1800)


async def _slot_watcher():
    """Охота за таймслотами поставки Ozon: опрос каждые 7 минут, пока включена."""
    from routers import tools as _tools
    await asyncio.sleep(300)
    while True:
        try:
            await _tools.slot_watch_tick()
        except Exception as e:
            logging.getLogger("slot_watch").warning("tick: %s", e)
        await asyncio.sleep(420)


async def _report_interrupted():
    """Сессия агента, оборванная деплоем, оставляет статус «взялся за вопрос»
    навсегда. При старте честно закрываем такие висяки."""
    import snapshot as _snap
    import agent_review as _agent
    await asyncio.sleep(25)
    try:
        st = await asyncio.to_thread(_snap.load, "agent_inflight", None)
        if not st:
            return
        await asyncio.to_thread(_snap.save, "agent_inflight", None)
        await _agent.tg_edit(st.get("msg_id"),
                             "Сессия прервалась (перезапуск сервера). "
                             "Повтори вопрос — отвечу.",
                             chat_id=st.get("chat") or "")
    except Exception as e:
        logging.getLogger("agent").warning("interrupted report: %s", e)


async def _fbs_multi_loop():
    """Мультисклад FBS: синк виртуального остатка на привязанные склады WB
    каждые 15 минут (как FBS-хабы, но своими руками, ключи не уходят наружу)."""
    import wb_fbs
    await asyncio.sleep(600)
    log = logging.getLogger("fbs_multi")
    while True:
        mirror = False
        try:
            res = await wb_fbs.multi_sync()
            mirror = res.get("mode") == "mirror"
            if not res.get("skipped"):
                log.info("синк: заказов списано %s, склады: %s",
                         res.get("consumed_orders"), res.get("pushed"))
        except Exception as e:
            log.warning("синк: %s", str(e)[:150])
        # «зеркало» — чаще: чем короче лаг за МПФИТ, тем меньше окно, когда
        # на региональных складах висит уже проданная штука
        await asyncio.sleep(300 if mirror else 900)


async def _client_prices_loop():
    """Клиентские цены (СПП) своих карточек через домашний агент: раз в
    4 часа в окно 10-22 МСК (ПК владельца включён). Молча пропускает,
    если агент офлайн."""
    from routers import tools as _tools
    import snapshot as _snap
    await asyncio.sleep(900)
    log = logging.getLogger("client_prices")
    while True:
        now = datetime.utcnow() + timedelta(hours=3)
        if 10 <= now.hour < 22:
            stamp = now.strftime("%Y-%m-%d %H")
            last = await asyncio.to_thread(_snap.load, "client_prices_last", "")
            if not last or (now - datetime.strptime(last, "%Y-%m-%d %H")
                            ).total_seconds() >= 4 * 3600 - 60:
                try:
                    res = await _tools.refresh_client_prices()
                    if res.get("error"):
                        log.info("skip: %s", res["error"][:120])
                    else:
                        log.info("обновлено цен: %s", res.get("updated"))
                        await asyncio.to_thread(_snap.save,
                                                "client_prices_last", stamp)
                except Exception as e:
                    log.warning("loop: %s", str(e)[:150])
        await asyncio.sleep(1800)


async def _funnel_daily():
    """Воронка WB (nm-report): каждые 3 часа дособираем последние 7 дней в
    вечную таблицу wb_funnel и в sales_daily (WB_ORDERS — источник вкладки
    «Заказы», 1в1 с ЛК). Первый прогон — 92 дня, чтобы закрыть 8 недель
    недельной таблицы и месячный вид."""
    import config
    import wb_funnel
    if config.USE_MOCK:
        return
    await asyncio.sleep(420)
    log = logging.getLogger("wb_funnel")
    while True:
        try:
            import sales_history
            deep = not sales_history.funnel_fresh(24 * 14)
            days = 92 if deep else 7
            # сервис простаивал (переезд, сон) — окно от последнего покрытого дня,
            # иначе в «Заказах» остаётся дыра: 7-дневный прогон её не закроет
            try:
                from datetime import date as _d
                hi = str(sales_history._funnel_state().get("hi") or "")[:10]
                if hi and not deep:
                    gap = (_d.today() - _d.fromisoformat(hi)).days
                    days = max(7, min(92, gap + 7))
            except Exception:
                pass
            res = await wb_funnel.fetch(days)
            if res.get("error"):
                log.warning("funnel: %s", res["error"])
            else:
                log.info("funnel: %s", res)
        except Exception as e:
            log.warning("funnel: %s", str(e)[:200])
        await asyncio.sleep(3 * 3600)



async def _agent_is_quiet() -> bool:
    """Тихий режим (/quiet в TG): фоновые LLM-циклы и алерты выключены."""
    import snapshot as _snap
    try:
        return bool(await asyncio.to_thread(_snap.load, "agent_quiet", False))
    except Exception:
        return False


async def _agent_watch_loop():
    """Сторожа агента: раз в час проверяет и пишет сам, если что-то горит."""
    import agent_watch
    await asyncio.sleep(600)          # дать серверу прогреться после старта
    while True:
        try:
            try:      # история остатков: копится вечно, как продажи
                import sales_history as _sh
                await _sh.snapshot_stocks()
            except Exception as e:
                logging.getLogger("stocks_hist").warning("snapshot: %s", e)
            try:      # снимок кабинета держим свежим для агента
                import agent_digest
                await agent_digest.refresh()
            except Exception as e:
                logging.getLogger("agent_digest").warning("refresh: %s", e)
            if await _agent_is_quiet():
                await asyncio.sleep(3600)
                continue
            res = await agent_watch.tick()
            if res.get("sent"):
                logging.getLogger("agent_watch").info("отправлено тревог: %s",
                                                      res["sent"])
        except Exception as e:
            logging.getLogger("agent_watch").warning("tick: %s", e)
        await asyncio.sleep(3600)


async def _agent_weekly():
    """Агент-аналитик: разбор кабинета в Telegram по понедельникам в 9 МСК.

    Дедуп через kv_cache (agent_review_last) — рестарты/два инстанса не
    задваивают отправку."""
    import agent_review
    if not agent_review.configured():
        logging.getLogger("agent_review").info(
            "агент выключен (нет TG_BOT_TOKEN/TG_CHAT_ID)")
        return
    import snapshot as _snap
    while True:
        if await _agent_is_quiet():
            await asyncio.sleep(3600)
            continue
        now = datetime.utcnow() + timedelta(hours=3)
        if now.weekday() == 0 and now.hour == 9:
            wk = now.strftime("%G-W%V")
            last = await asyncio.to_thread(_snap.load, "agent_review_last", "")
            if last != wk:
                res = await agent_review.send_review("WB")
                logging.getLogger("agent_review").info("weekly review: %s", res)
                if res.get("ok"):
                    await asyncio.to_thread(_snap.save, "agent_review_last", wk)
        await asyncio.sleep(1200)


@asynccontextmanager
async def lifespan(app: FastAPI):
    cost_store.init()
    _auth.ensure_bootstrap()
    _wms.ensure_bootstrap()
    from config import READ_ONLY
    import catalog_auto
    catalog_auto.load_snapshot()
    import truestats
    try:
        truestats.load_costs()
    except Exception as e:
        logging.getLogger("main").warning("себестоимость TrueStats из БД: %s", str(e)[:150])
    # BG_TASKS=0 — аварийный режим для крупного кабинета на 512 МБ: никаких
    # фоновых прогревов (заказы 90 дн., отзывы, финотчёт). Данные грузятся
    # только при открытии раздела, сервер не падает по памяти в цикле.
    if os.getenv("BG_TASKS", "1").strip() in ("0", "false", "off", "no"):
        logging.getLogger("main").warning("BG_TASKS=0: фоновые задачи выключены")
        yield
        return
    asyncio.create_task(catalog_auto.loop())
    asyncio.create_task(truestats.costs_loop())   # себестоимость по месяцам
    task = asyncio.create_task(_prefetch_weekly())
    task2 = asyncio.create_task(_warm_finance())
    task3 = asyncio.create_task(_keep_awake())
    asyncio.create_task(_funnel_daily())
    import rnp as _rnp
    if _rnp.enabled():
        import stock_history as _stock_hist
        asyncio.create_task(_stock_hist.loop())   # снимок остатков по дням (РНП)
    from routers import agents as _agents_mod
    if _agents_mod.enabled():
        asyncio.create_task(_agents_mod.loop())     # недели WB для расчётов с агентами
    if READ_ONLY:
        # кабинет клиента: только чтение и аналитика. Ничего, что пишет в
        # кабинеты площадок (автоответы, мультисклад FBS, агент, слоты),
        # и ничего, что тратит ИИ или домашний агент, не запускаем.
        logging.getLogger("main").info("READ_ONLY: фоновые задачи записи выключены")
        yield
        for t in (task, task2, task3):
            t.cancel()
        return
    task4 = asyncio.create_task(_agent_weekly())
    import agent_review as _agent
    task5 = asyncio.create_task(_agent.bot_loop())
    task6 = asyncio.create_task(_competitors_daily())
    task_watch = asyncio.create_task(_agent_watch_loop())
    asyncio.create_task(_report_interrupted())
    asyncio.create_task(_client_prices_loop())
    asyncio.create_task(_fbs_multi_loop())
    from routers import cardsync as _cardsync
    asyncio.create_task(_cardsync.loop())   # WB → Ozon: автоперенос карточек (если включён)
    from routers import pricelock as _pricelock
    asyncio.create_task(_pricelock.loop())  # сторож зафиксированных цен (товары вне репрайсера)

    async def _auto_reviews_loop():
        """Автоответы на ВСЕ отзывы (1-5★): каждые 20 минут подтягиваем
        свежие отзывы и отвечаем. Пока есть бэклог — проход идёт подряд,
        без паузы, чтобы накопленные отзывы (Ozon) разошлись быстрее."""
        import reviews_client as _rc
        from routers import reviews as _rv
        await asyncio.sleep(240)
        log = logging.getLogger("auto_reviews")
        while True:
            try:
                await _rc.refresh_all(force=False)
                res = await _rv.auto_reply_pass(60)
                if res.get("published") or res.get("failed"):
                    log.info("проход: %s", res)
                # бэклог: если проход упёрся в лимит (опубликовал почти всё,
                # что взял) — идём следующим кругом через минуту, а не через 20
                if (res.get("published", 0) + res.get("skipped", 0)) >= 55:
                    await asyncio.sleep(60)
                    continue
            except Exception as e:
                log.warning("проход: %s", str(e)[:200])
                try:
                    _rv.auto_status["error"] = str(e)[:180]
                except Exception:
                    pass
            await asyncio.sleep(1200)
    asyncio.create_task(_auto_reviews_loop())

    async def _wms_storage_loop():
        from routers import wms as _w
        await asyncio.sleep(300)
        while True:
            try:
                res = await asyncio.to_thread(_w.storage_accrue)
                if res.get("snapshots"):
                    logging.getLogger("wms").info("хранение: %s", res)
            except Exception as e:
                logging.getLogger("wms").warning("хранение: %s", str(e)[:120])
            await asyncio.sleep(3600)
    asyncio.create_task(_wms_storage_loop())

    async def _sales_cleanup_once():
        await asyncio.sleep(120)
        try:
            import sales_history
            res = await asyncio.to_thread(sales_history.cleanup_digit_skus)
            logging.getLogger("sales_history").info("чистка дублей: %s", res)
        except Exception as e:
            logging.getLogger("sales_history").warning("чистка: %s", str(e)[:120])
    asyncio.create_task(_sales_cleanup_once())
    import gist_bridge
    asyncio.create_task(gist_bridge.loop())
    task10 = asyncio.create_task(_slot_watcher())
    yield
    for t in (task, task2, task3, task4, task5, task6, task10, task_watch):
        t.cancel()


app = FastAPI(title="WB Analytics Dashboard", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)
# JSON с отзывами/заказами весит сотни КБ — gzip ужимает в 5-10 раз
app.add_middleware(GZipMiddleware, minimum_size=1024)

app.include_router(dashboard.router)
app.include_router(upload.router)
app.include_router(advert.router)
app.include_router(reviews.router)
app.include_router(finance.router)
app.include_router(tools.router)
app.include_router(docs.router)
from routers import promo as _promo
app.include_router(_promo.router)
from routers import cardsync as _cardsync_r
app.include_router(_cardsync_r.router)
from routers import growth as _growth_r
app.include_router(_growth_r.router)
from routers import pricelock as _pricelock_r
app.include_router(_pricelock_r.router)
from routers import repricer as _repricer_r
app.include_router(_repricer_r.router)
from routers import market as _market_r
app.include_router(_market_r.router)
from routers import promo_sku as _promo_sku
app.include_router(_promo_sku.router)
from routers import feedback as _feedback_r
app.include_router(_feedback_r.router)
from routers import wms as _wms
app.include_router(_wms.router)
from routers import landing as _landing
app.include_router(_landing.router)
from routers import agents as _agents_r
app.include_router(_agents_r.router)
from routers import unit_extras as _unit_extras_r
app.include_router(_unit_extras_r.router)

import auth as _auth
app.include_router(_auth.router)
app.include_router(_auth.users_router)
import portal as _portal
app.include_router(_portal.router)


@app.middleware("http")
async def _auth_middleware(request, call_next):
    denied = _auth.check_request(request)
    if denied is not None:
        return denied
    ro = _read_only_block(request)
    if ro is not None:
        return ro
    if request.method == "GET" and request.url.path.startswith("/api/") and _cfg_demo():
        import demo_extra
        from fastapi.responses import JSONResponse
        data = demo_extra.route(request.url.path, dict(request.query_params))
        if data is not None:
            return JSONResponse(data)
    if request.method == "GET" and _cfg_fill():
        import demo_extra
        path = request.url.path
        if path in demo_extra.FILL_NOTE:
            return await _fill_response(request, call_next, path)
    return await call_next(request)


_BRAND_SKIP = ("/api/cabinet", "/api/auth/", "/api/health", "/api/keys/", "/api/multi",
               "/api/tools/rnp", "/api/tools/pulse", "/api/tools/report/")   # РНП фильтрует бренд сам и пересчитывает итог


@app.middleware("http")
async def _brand_middleware(request, call_next):
    """?brand=… — оставить в ответе только товары бренда (brand_filter.py)."""
    brand = (request.query_params.get("brand") or "").strip()
    path = request.url.path
    if (not brand or request.method != "GET" or not path.startswith("/api/")
            or path.startswith(_BRAND_SKIP)):
        return await call_next(request)
    from fastapi.responses import Response
    resp = await call_next(request)
    if "json" not in (resp.headers.get("content-type") or ""):
        return resp
    body = b"".join([chunk async for chunk in resp.body_iterator])
    raw = body
    if resp.headers.get("content-encoding", "").lower() == "gzip":
        import gzip as _gz
        try:
            raw = _gz.decompress(body)
        except Exception:
            raw = b""
    out = None
    if resp.status_code == 200 and raw:
        import brand_filter
        try:
            out = await asyncio.to_thread(brand_filter.filter_body, raw, brand)
        except Exception as e:
            logging.getLogger(__name__).warning("brand filter %s: %s", path, e)
    if out is None:
        return Response(body, status_code=resp.status_code, headers={
            k: v for k, v in resp.headers.items() if k.lower() != "content-length"})
    return Response(out, status_code=resp.status_code, media_type="application/json")


async def _fill_response(request, call_next, path):
    """DEMO_FILL: сначала реальный ответ; пустой — заменяем примером данных."""
    import json as _json
    import demo_extra
    from fastapi.responses import JSONResponse, Response
    resp = await call_next(request)
    body = b"".join([chunk async for chunk in resp.body_iterator])
    raw = body
    if resp.headers.get("content-encoding", "").lower() == "gzip":   # GZipMiddleware стоит внутри
        import gzip as _gz
        try:
            raw = _gz.decompress(body)
        except Exception:
            raw = b""
    try:
        data = _json.loads(raw) if resp.status_code == 200 else None
    except ValueError:
        data = None
    if data is not None and not demo_extra.fill_is_empty(path, data):
        # реальные данные — отдаём как есть (с исходными заголовками, вкл. gzip)
        return Response(body, status_code=resp.status_code, headers={
            k: v for k, v in resp.headers.items() if k.lower() != "content-length"})
    try:
        demo = demo_extra.fill_route(path, dict(request.query_params))
    except Exception as e:
        logging.getLogger(__name__).warning("demo fill %s: %s", path, e)
        demo = None
    if not demo:
        return Response(body, status_code=resp.status_code, headers={
            k: v for k, v in resp.headers.items() if k.lower() != "content-length"})
    demo = {**demo, "demo_fill": True, "demo_note": demo_extra.FILL_NOTE[path]}
    return JSONResponse(demo)


# ── Кабинет клиента: только чтение ──────────────────────────────────────────
# Запросы, которые меняют что-то в кабинетах площадок (ответы на отзывы,
# остатки FBS, поставки, документы Ozon, действия агента) или тратят ИИ /
# домашний агент, в режиме READ_ONLY не выполняются. Чтение и выгрузки — можно.
_RO_DENY = (
    "/api/reviews/approve", "/api/reviews/auto-pass", "/api/reviews/draft",
    "/api/reviews/analyze-style", "/api/reviews/decline", "/api/reviews/rules",
    "/api/tools/fbs/", "/api/tools/supply/", "/api/tools/ozon/certificate/",
    "/api/feedback/", "/api/tools/adv/sandbox", "/api/tools/agent", "/api/tools/competitors/",
    "/api/tools/niche", "/api/tools/visuals/", "/api/tools/dimensions/",
    "/api/wms/", "/api/cardsync/apply", "/api/cardsync/auto", "/api/growth/baseline", "/api/growth/journal", "/api/pricelock", "/api/market/job",  # mp/proxy сам пускает только чтение
)


# FEEDBACK_WRITE=1 — в кабинете «только чтение» разрешена работа с покупателями:
# ответы на отзывы/вопросы, решения по рекламациям (клиент сам ведёт обратную связь)
_FEEDBACK_PATHS = ("/api/reviews/", "/api/feedback/")


def _read_only_block(request):
    from config import READ_ONLY
    if not READ_ONLY or request.method in ("GET", "HEAD", "OPTIONS"):
        return None
    path = request.url.path
    if path.startswith(_FEEDBACK_PATHS) and (os.getenv("FEEDBACK_WRITE", "").strip() in ("1", "true", "yes") or _cfg_demo() or _cfg_fill()):
        return None
    if path.startswith(_RO_DENY):
        from fastapi.responses import JSONResponse
        return JSONResponse({"detail": "Кабинет в режиме «только чтение»: изменения "
                                       "в кабинетах площадок отсюда не выполняются."},
                            status_code=403)
    return None


@app.get("/api/health")
def get_health():
    """Диагностика: память процесса (Render free — 512 МБ) и размер тяжёлых кешей."""
    from routers import finance as _fin
    return {
        "ok": True,
        "rss_mb": heavy.rss_mb(),
        "wb_detail_rows": len(_fin._detail_cache.get("rows", [])),
    }


def _cfg_demo() -> bool:
    from config import DEMO_CABINET
    return DEMO_CABINET


def _cfg_fill() -> bool:
    from config import DEMO_FILL
    return DEMO_FILL


@app.get("/api/cabinet")
def get_cabinet():
    """Конфигурация кабинета: имя, площадки, группировки, ссылка на второй кабинет."""
    from config import (CABINET, CABINET_NAME, CABINET_MARKETPLACES,
                        OTHER_CABINET_URL, OTHER_CABINET_NAME)
    from config import USE_MOCK
    from config import READ_ONLY, UI_PROFILE, CABINET_MONO, OTHER_CABINET_MONO, IS_CLIENT_CABINET
    out = {"id": CABINET, "name": CABINET_NAME, "marketplaces": CABINET_MARKETPLACES,
           "demo": USE_MOCK and not IS_CLIENT_CABINET, "read_only": READ_ONLY, "profile": UI_PROFILE,
           "mono": CABINET_MONO or _mono(CABINET_NAME),
           # блок «Покупатели» виден всегда; отправка ответов из кабинета «только
           # чтение» — только с FEEDBACK_WRITE=1 (проверка на сервере)
           "feedback": True,
           # ИИ-черновики и отправка ответов: без ключа/без права записи кнопки
           # не показываются (иначе клик кончается ошибкой)
           "ai": bool(__import__("config").ANTHROPIC_API_KEY),
           "feedback_write": __import__("routers.feedback", fromlist=["write_allowed"]).write_allowed(),
           "demo_client": _cfg_demo(),
           "plan_only": __import__("config").PLAN_ONLY,
           "truestats": __import__("truestats").enabled(),
           "rnp": __import__("rnp").enabled()}
    import catalog_auto
    if catalog_auto.enabled():
        out["group_order"] = catalog_auto.group_order()
        import catalog as _c
        out["brand_order"] = list(_c.BRAND_ORDER)
        out["subgroups"] = []
        out["catalog"] = {k: catalog_auto.state[k] for k in ("items", "updated", "error")}
    if CABINET == "fk":
        import catalog_fk
        out["group_order"] = catalog_fk.GROUP_ORDER
        out["brand_order"] = catalog_fk.BRAND_ORDER
        out["subgroups"] = []
    if not out.get("brand_order"):
        import catalog as _c
        out["brand_order"] = [b for b in _c.BRAND_ORDER if b and b != "Прочее"]
    if OTHER_CABINET_URL:
        out["other"] = {"name": OTHER_CABINET_NAME, "url": OTHER_CABINET_URL,
                        "mono": OTHER_CABINET_MONO or _mono(OTHER_CABINET_NAME)}
    return out


@app.get("/api/group-tree")
def get_group_tree():
    """Дерево группировки отчётов (принципал → бренд → вид → модель) — только
    в кабинете с принципалами; в остальных пусто, фронт группирует как раньше."""
    from routers import agents
    if not agents.enabled():
        from config import UNIT_BY_CATEGORY
        if UNIT_BY_CATEGORY:
            import catalog_tree
            return catalog_tree.by_category()
        return {"paths": None}
    import catalog_tree
    return catalog_tree.build()


@app.get("/api/keys/check")
async def keys_check():
    """Проверка ключей кабинета (без раскрытия самих ключей): к каким разделам
    WB есть доступ, работают ли ключи Ozon Seller и Ozon Performance."""
    import httpx
    from config import WB_API_KEY, OZON_CLIENT_ID, OZON_API_KEY
    out: dict = {"wb": {}, "ozon": None, "ozon_perf": None}
    tok = (WB_API_KEY or "").strip()
    if not tok:
        out["wb"] = {"_": "ключ не задан (WB_API_KEY)"}
    elif tok.count(".") != 2:
        out["wb"] = {"_": f"это не похоже на токен WB: в токене должно быть 3 части через точку, "
                          f"а здесь {tok.count('.') + 1} (длина {len(tok)} симв.). Скопируйте токен заново целиком"}
    else:
        # какой именно токен загружен: открытая часть JWT (id, срок) — без подписи
        try:
            import base64 as _b64, json as _js
            from datetime import datetime as _dt
            _p = tok.split(".")[1]
            _c = _js.loads(_b64.urlsafe_b64decode(_p + "=" * (-len(_p) % 4)))
            out["wb_token"] = {"id": str(_c.get("id", ""))[:13] + "…",
                               "истекает": _dt.utcfromtimestamp(int(_c.get("exp", 0))).strftime("%d.%m.%Y"),
                               "окончание": "…" + tok[-4:]}
        except Exception:
            out["wb_token"] = {"_": "не удалось разобрать токен"}
        cats = {"Контент": "content-api", "Аналитика": "seller-analytics-api", "Цены и скидки": "discounts-prices-api",
                "Статистика": "statistics-api", "Продвижение": "advert-api", "Вопросы и отзывы": "feedbacks-api",
                "Финансы": "finance-api", "Маркетплейс": "marketplace-api"}
        async with httpx.AsyncClient(timeout=15) as cl:
            for name, host in cats.items():
                try:
                    r = await cl.get(f"https://{host}.wildberries.ru/ping", headers={"Authorization": tok})
                    out["wb"][name] = "есть доступ" if r.is_success else f"нет доступа ({r.status_code})"
                except Exception as e:
                    out["wb"][name] = "ошибка: " + str(e)[:80]
    if OZON_CLIENT_ID and OZON_API_KEY:
        try:
            import ozon_client
            await ozon_client._post("/v3/product/list", {"filter": {"visibility": "ALL"}, "last_id": "", "limit": 1})
            out["ozon"] = "работает"
        except Exception as e:
            out["ozon"] = "не работает: " + str(e)[:150]
    else:
        out["ozon"] = "ключи не заданы (OZON_CLIENT_ID / OZON_API_KEY)"
    try:
        import ozon_perf_client as _pc
        if _pc.CLIENT_ID and _pc.CLIENT_SECRET:
            await _pc._get_token()
            out["ozon_perf"] = "работает"
        else:
            out["ozon_perf"] = "ключи не заданы (OZON_PERF_CLIENT_ID / OZON_PERF_CLIENT_SECRET)"
    except Exception as e:
        out["ozon_perf"] = "не работает: " + str(e)[:150]
    import catalog_auto
    out["catalog"] = catalog_auto.state
    return out


def _mono(name: str) -> str:
    """Монограмма кабинета для карточки выбора: «Biomed Nutrition» → BN, «Аврора» → АВ."""
    words = [w for w in (name or "").replace("«", " ").replace("»", " ").split() if w[:1].isalnum()]
    if len(words) >= 2:
        return (words[0][0] + words[1][0]).upper()
    return (name or "?")[:2].upper()

FRONTEND_DIR = Path(__file__).parent.parent / "frontend"


def _client_index(name: str, mono: str = "", color: str = "", color2: str = "") -> str:
    """index.html кабинета клиента агентства: своя тема (класс client-ui), без
    логотипа и подписи Market Partners — вход и шапка с названием кабинета."""
    import html as _h
    t = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
    nm = _h.escape(name or "Кабинет")
    cls = "client-ui theme-custom" if color else "client-ui"
    t = t.replace('<html lang="ru" data-bs-theme="dark">', f'<html lang="ru" data-bs-theme="dark" class="{cls}">', 1)
    if color:
        ok = lambda c: re.fullmatch(r"#[0-9a-fA-F]{6}", c or "")
        c1 = color if ok(color) else "#4f46e5"
        c2 = color2 if ok(color2) else c1
        t = t.replace("</head>", f"<style>html.theme-custom{{--brand:{c1};--brand-2:{c2}}}</style>\n</head>", 1)
    t = t.replace("Market Partners — аналитика маркетплейсов", f"{nm} — аналитика продаж")
    t = t.replace('<link rel="stylesheet" href="style.css',
                  '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&display=swap" />\n  '
                  '<link rel="stylesheet" href="style.css', 1)
    t = re.sub(r'<img src="/api/tools/asset/logo" alt="Market Partners" class="mp-logo"[^>]*/>',
               f'<div class="cl-brand"><span class="cl-mark">{_h.escape(mono or _mono(name))}</span><span>{nm}</span></div>', t)
    t = re.sub(r'<img src="/api/tools/asset/logo" alt="Market Partners" style="[^"]*"[^>]*/>',
               f'<span class="cl-mark cl-mark-sm">{_h.escape(mono or _mono(name))}</span>', t)
    t = t.replace('<div class="mp-powered">Powered by<b>Market Partners</b></div>', '')
    t = t.replace('<link rel="icon" href="/api/tools/asset/logo" />', '')
    return t

if FRONTEND_DIR.exists():
    @app.get("/", include_in_schema=False)
    async def root():
        from config import IS_CLIENT_CABINET, CABINET_NAME, CABINET_MONO, THEME_COLOR, THEME_COLOR2
        if THEME_COLOR:
            return HTMLResponse(_client_index(CABINET_NAME, CABINET_MONO, THEME_COLOR, THEME_COLOR2),
                                headers={"Cache-Control": "no-cache, no-store, must-revalidate"})
        if not IS_CLIENT_CABINET:
            return FileResponse(
                str(FRONTEND_DIR / "index.html"),
                headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
            )
        return HTMLResponse(_client_index(CABINET_NAME, CABINET_MONO),
                            headers={"Cache-Control": "no-cache, no-store, must-revalidate"})

    @app.get("/development/orders", include_in_schema=False)
    async def development_orders(request: Request):
        from config import CABINET

        user = _auth._session_of(request)
        if CABINET != "biomed" or not user or user["role"] != "owner":
            raise HTTPException(status_code=403, detail="Раздел доступен владельцу кабинета Биомеда")
        return FileResponse(
            FRONTEND_DIR / "development" / "orders.html",
            headers={"Cache-Control": "no-store", "Content-Security-Policy": "frame-ancestors 'self'"},
        )

    @app.get("/agents", include_in_schema=False)
    async def agents_app():
        return FileResponse(str(FRONTEND_DIR / "agents.html"),
                            headers={"Cache-Control": "no-cache"})

    @app.get("/wms")
    async def wms_app():
        return FileResponse(str(FRONTEND_DIR / "wms.html"),
                            headers={"Cache-Control": "no-cache"})

    # публичный лендинг фулфилмента (marketpartners.ru): без авторизации,
    # статика frontend/landing/index.html
    @app.get("/fulfilment")
    async def landing_app():
        from fastapi.responses import RedirectResponse
        return RedirectResponse("/fulfilment/", status_code=307)

    @app.get("/landing/site.tar.gz")
    async def landing_bundle():
        """Весь сайт одним архивом — для обновления VPS:
        curl -sSL .../landing/site.tar.gz | tar -xz -C /var/www/marketpartners"""
        import io, tarfile
        from fastapi.responses import Response
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as tar:
            for path in sorted((FRONTEND_DIR / "landing").rglob("*")):
                if path.is_file() and path.name != "Caddyfile":
                    tar.add(str(path), arcname=str(path.relative_to(FRONTEND_DIR / "landing")))
        return Response(buf.getvalue(), media_type="application/gzip",
                        headers={"Content-Disposition": 'attachment; filename="site.tar.gz"'})

    app.mount("/fulfilment", StaticFiles(directory=str(FRONTEND_DIR / "landing"), html=True), name="landing")

    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="static")
