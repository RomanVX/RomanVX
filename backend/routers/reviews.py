"""Reviews endpoints — auto-fetch from WB / Ozon / YM APIs."""
import asyncio
import os
import logging

from fastapi import APIRouter, BackgroundTasks, Body, Query

import reviews_client as rc
import review_ai

router = APIRouter(prefix="/api/reviews", tags=["reviews"])
_log = logging.getLogger(__name__)

_bg_tasks: set = set()  # ссылки на фоновые задачи, чтобы их не собрал GC
_data_cache: dict = {}


def _build_heavy(platform: str, limit: int) -> dict:
    return {"reviews":  rc.get_all_reviews(platform=platform, limit=limit),
            "ratings":  rc.get_rating_table(),
            "dynamics": rc.get_rating_dynamics(),
            "stats":    rc.get_stats()}


_heavy_building: set = set()


async def warm(platform: str = "all", limit: int = 5000) -> None:
    """Пересчёт тяжёлой части /data в фоне (после синхронизации отзывов и при
    старте сервера) — пользователь всегда получает готовый результат сразу."""
    import time as _t
    key = (platform, limit)
    if key in _heavy_building:
        return
    _heavy_building.add(key)
    try:
        ver = getattr(rc, "_data_version", 0)
        heavy = await asyncio.to_thread(_build_heavy, platform, limit)
        _data_cache[key] = (ver, _t.monotonic(), heavy)
        if key == ("all", 5000):
            # копия в БД: после перезапуска вкладка открывается сразу, а не ждёт
            # пересчёта по 90+ тыс. отзывов (до минуты на холодном сервере)
            import snapshot
            await asyncio.to_thread(snapshot.save, "reviews_data_cache", heavy)
    except Exception as e:
        _log.warning("reviews warm: %s", e)
    finally:
        _heavy_building.discard(key)


@router.get("/data")
async def get_reviews_data(
    background_tasks: BackgroundTasks,
    platform: str = Query("all"),
    limit: int = Query(5000),
):
    """Return reviews, ratings, dynamics, stats. Triggers a background refresh if stale.

    Тяжёлая часть (тысячи отзывов, рейтинги и динамика по всем артикулам — у
    крупного кабинета 15–25 с) отдаётся из кеша мгновенно; если отзывы с тех пор
    обновились — пересчитывается в фоне (stale-while-revalidate)."""
    background_tasks.add_task(rc.refresh_all)
    key = (platform, limit)
    hit = _data_cache.get(key)
    if hit is None and key == ("all", 5000):
        import snapshot
        snap = await asyncio.to_thread(snapshot.load, "reviews_data_cache", None)
        if snap:
            import time as _t
            hit = _data_cache[key] = (-1, _t.monotonic(), snap)   # -1 → пересчитать фоном
    if hit is None:
        await warm(platform, limit)          # самый первый запрос — ждём
        hit = _data_cache.get(key)
    elif hit[0] != getattr(rc, "_data_version", 0):
        t = asyncio.create_task(warm(platform, limit))
        _bg_tasks.add(t)
        t.add_done_callback(_bg_tasks.discard)
    heavy = hit[2] if hit else _build_heavy(platform, limit)
    return {**heavy, "drafts": rc.get_drafts(), "auto": auto_status}


@router.get("/rules")
async def get_reply_rules():
    """Правила стиля ИИ-ответов («так не пиши — пиши так»), редактируются с фронта."""
    return {"rules": await asyncio.to_thread(review_ai.get_rules)}


@router.post("/rules")
async def add_reply_rule(body: dict = Body(...)):
    text = str((body or {}).get("text") or "").strip()
    if not text:
        return {"error": "Пустое правило"}
    await asyncio.to_thread(review_ai.add_rule, text)
    return {"rules": await asyncio.to_thread(review_ai.get_rules)}


@router.delete("/rules/{rule_id}")
async def delete_reply_rule(rule_id: int):
    await asyncio.to_thread(review_ai.delete_rule, rule_id)
    return {"rules": await asyncio.to_thread(review_ai.get_rules)}


@router.get("/export")
async def export_reviews(
    platform: str = Query("all"),
    only_text: bool = Query(False),
    skus: str = Query(""),
    art: str = Query(""),
):
    """Выгрузка отзывов в Excel с теми же фильтрами, что на дашборде.

    skus — список выбранных артикулов через запятую (мультиселект);
    art — текстовый поиск (совместимость)."""
    import io
    import openpyxl
    from openpyxl.styles import Font, PatternFill, Alignment
    from openpyxl.utils import get_column_letter
    from fastapi.responses import StreamingResponse

    rows = rc.get_all_reviews(platform=platform, limit=100000)
    if only_text:
        rows = [r for r in rows if r.get("text")]
    sku_set = {s.strip() for s in skus.split(",") if s.strip()}
    if sku_set:
        rows = [r for r in rows if (r.get("sku") or "") in sku_set]
    elif art:
        q = art.strip().lower()
        rows = [r for r in rows
                if q in (r.get("sku") or "").lower()
                or q in (r.get("name") or "").lower()
                or q in str(r.get("nm") or "")]

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Отзывы"
    ws.append(["Площадка", "Артикул", "Название", "Группа", "Дата",
               "Рейтинг", "Текст отзыва", "Ответ"])
    for c in ws[1]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="4F46E5")
        c.alignment = Alignment(vertical="center", wrap_text=True)
    for r in rows:
        ws.append([
            r.get("platform", ""), r.get("sku", ""), r.get("name", ""),
            r.get("group", ""), r.get("date", ""), r.get("rating", ""),
            r.get("text", ""), r.get("answer", ""),
        ])
    for i, w in enumerate([10, 14, 34, 16, 12, 9, 70, 60], 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    for row in ws.iter_rows(min_row=2):
        row[6].alignment = Alignment(wrap_text=True, vertical="top")
        row[7].alignment = Alignment(wrap_text=True, vertical="top")
    ws.freeze_panes = "A2"

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="reviews.xlsx"'})


@router.post("/refresh")
async def force_refresh(force: bool = Query(True)):
    """Запускает обновление с площадок в фоне и сразу отвечает.

    Полная синхронизация (WB+Ozon+YM с пагинацией) занимает десятки секунд —
    Render обрывает запросы на ~30с, поэтому ждать её в запросе нельзя.
    Фронт поллит /data и подхватывает данные по мере готовности.
    """
    t = asyncio.create_task(rc.refresh_all(force=force))
    _bg_tasks.add(t)
    t.add_done_callback(_bg_tasks.discard)
    return {"ok": True, "scheduled": True, "stats": rc.get_stats()}


@router.get("/answer-stats")
async def answer_stats():
    """How many reviews already have our saved answer, per platform."""
    return rc.get_answer_stats()


@router.post("/analyze-style")
async def analyze_style(platform: str = Query("WB"), sample: int = Query(300)):
    """Analyze our past answers and return a reusable style guide."""
    return await review_ai.analyze_style(platform=platform, sample=sample)


@router.post("/draft")
async def make_draft(id: str = Query(...)):
    """Generate (or regenerate) an AI draft reply for one review."""
    if id.startswith("demo-"):
        import demo_extra
        await asyncio.sleep(1.2)
        return {"id": id, "draft": demo_extra.review_draft(id), "status": "pending"}
    review = rc.get_review(id)
    if not review:
        return {"error": "Отзыв не найден"}
    try:
        draft = await review_ai.generate_reply(review, platform=review["platform"])
    except Exception as e:      # ошибка API — понятным текстом, а не 500
        _log.warning("draft: %s", e)
        return {"error": f"Генерация не удалась: {str(e)[:200]}"}
    if not draft:
        return {"error": "Не удалось сгенерировать (проверьте ANTHROPIC_API_KEY)"}
    rc.save_draft(id, draft, status="pending")
    return {"id": id, "draft": draft, "status": "pending"}


@router.post("/draft-batch")
async def make_drafts(platform: str = Query("all"), limit: int = Query(20)):
    """Generate drafts for up to `limit` unanswered reviews without a draft."""
    platforms = ["WB", "Ozon", "YM"] if platform == "all" else [platform]
    todo = []
    for p in platforms:
        todo += rc.get_unanswered(platform=p, limit=limit)
    made = 0
    for review in todo[:limit]:
        try:
            draft = await review_ai.generate_reply(review, platform=review["platform"])
        except Exception as e:
            _log.warning("draft-batch: %s", e)
            break
        if draft:
            rc.save_draft(review["id"], draft, status="pending")
            made += 1
    return {"generated": made, "requested": len(todo[:limit])}


# ─── вставка пачкой: отзывы Ozon, скопированные из кабинета ──────────────────
# Render обрывает запросы ~30 с, а разбор + 20-50 черновиков идёт дольше,
# поэтому задача фоновая: POST запускает, GET по id отдаёт прогресс/результат.
_paste_jobs: dict = {}


async def _paste_job(job_id: str, raw: str, platform: str) -> None:
    job = _paste_jobs[job_id]
    try:
        items = await review_ai.parse_pasted_reviews(raw)
    except Exception as e:
        job.update(status="error", error=f"разбор: {str(e)[:200]}")
        return
    job["items"] = [dict(it, draft="", error="") for it in items]
    job["total"] = sum(1 for it in items if it["text"])
    job["status"] = "drafting"
    sem = asyncio.Semaphore(4)

    async def _one(it: dict):
        if not it["text"]:
            it["error"] = "без текста — ответ не нужен"
            return
        async with sem:
            try:
                it["draft"] = await review_ai.generate_reply(
                    {"name": it["product"], "rating": it["rating"] or "?", "text": it["text"]},
                    platform=platform)
            except Exception as e:
                it["error"] = str(e)[:200]
            job["done"] += 1
    await asyncio.gather(*[_one(it) for it in job["items"]])
    job["status"] = "done"


@router.post("/paste")
async def paste_reviews(body: dict = Body(...)):
    """Отзывы, вставленные текстом со страницы кабинета (Ozon без API):
    разобрать и написать черновики в стиле команды. Ничего не публикует."""
    import time
    import uuid
    raw = str(body.get("text") or "")
    platform = str(body.get("platform") or "Ozon")
    if platform not in ("Ozon", "WB", "YM"):
        platform = "Ozon"
    if not raw.strip():
        return {"error": "Пустой текст"}
    if len(raw) > review_ai.PASTE_MAX_CHARS:
        return {"error": "Слишком длинный текст — вставляйте не больше одной страницы отзывов за раз"}
    # старые задачи (старше часа) убираем, чтобы не копились в памяти
    now = time.time()
    for k in [k for k, v in _paste_jobs.items() if now - v["at"] > 3600]:
        _paste_jobs.pop(k, None)
    job_id = uuid.uuid4().hex[:12]
    _paste_jobs[job_id] = {"status": "parsing", "items": [], "total": 0, "done": 0,
                           "error": "", "at": now}
    t = asyncio.create_task(_paste_job(job_id, raw, platform))
    _bg_tasks.add(t)
    t.add_done_callback(_bg_tasks.discard)
    return {"job": job_id}


@router.get("/paste/{job_id}")
async def paste_status(job_id: str):
    job = _paste_jobs.get(job_id)
    if not job:
        return {"error": "Задача не найдена (сервер перезапускался?) — вставьте ещё раз"}
    return {k: job[k] for k in ("status", "items", "total", "done", "error")}


@router.post("/approve")
async def approve_draft(
    id: str = Query(...),
    publish: bool = Query(True),
    body: dict = Body(default=None),
):
    """Approve a draft (optionally edited). If publish and WB review — post to WB."""
    if id.startswith("demo-"):
        return {"id": id, "status": "approved", "published": False, "demo": True,
                "message": "Пример данных — ответ никуда не отправлен"}
    if publish:
        from routers.feedback import write_allowed, _RO_MSG
        if not write_allowed():
            return {"id": id, "status": "pending", "published": False, "error": _RO_MSG}
    d = rc.get_draft(id)
    if not d and not (body or {}).get("text"):
        return {"error": "Черновик не найден"}
    text = ((body or {}).get("text") or (d or {}).get("draft") or "").strip()
    if not text:
        return {"error": "Текст ответа пустой"}
    published, msg = False, ""
    if publish:
        published, msg = await rc.post_answer(id, text)
        if not published:
            low = (msg or "").lower()
            # отзыв скрыт/удалён площадкой (Ozon 404 GetReviewByUUID и т.п.) —
            # ответить на него нельзя никогда, убираем из очереди
            if "content not found" in low or "getreviewbyuuid" in low \
                    or "review not found" in low:
                rc.set_draft_status(id, "gone")
                return {"id": id, "status": "gone", "published": False,
                        "gone": True,
                        "error": "Отзыв уже скрыт или удалён площадкой — "
                                 "ответить на него нельзя. Убрал из очереди."}
            return {"id": id, "status": "pending", "published": False, "error": msg}
    rc.save_draft(id, text, status="approved")
    if published:
        rc._data_version += 1     # ответ опубликован — список отзывов пересчитается фоном
    return {"id": id, "status": "approved", "published": published, "message": msg}


@router.post("/decline")
async def decline_draft(id: str = Query(...)):
    """Mark a draft as declined."""
    if id.startswith("demo-"):
        return {"id": id, "status": "declined"}
    rc.set_draft_status(id, "declined")
    return {"id": id, "status": "declined"}


# ── Автоответы: отвечаем на ВСЕ отзывы (1-5★) ───────────────────────────────
# Негатив тоже отвечаем: промпт review_ai отдельно инструктирует, как писать
# на 1-2★ (извинение, разбор, предложение решить вопрос). Порог можно поднять
# через env AUTO_MIN_RATING, если понадобится вернуть ручную обработку негатива.

AUTO_MIN_RATING = int(os.getenv("AUTO_MIN_RATING", "1"))

# телеметрия автоответов — видна на фронте (когда прогонялся, что сделал)
auto_status: dict = {"last_run": "", "result": None, "error": ""}


def _is_gone(msg: str) -> bool:
    low = (msg or "").lower()
    return ("content not found" in low or "getreviewbyuuid" in low
            or "review not found" in low)


def _is_delayed(msg: str) -> bool:
    """Ozon: «cannot comment on publish delayed review» — отзыв ещё на
    модерации площадки. Черновик оставляем pending: опубликуется — ответим."""
    return "publish delayed" in (msg or "").lower()


def _is_empty_ban(msg: str) -> bool:
    """Ozon: «cannot comment on empty review» — на отзыв без текста ответить
    нельзя в принципе. Помечаем skip, чтобы не долбить API каждые 20 минут."""
    return "empty review" in (msg or "").lower()


async def auto_reply_pass(limit: int = 60) -> dict:
    """Один проход автоответов: сгенерировать и опубликовать ответы на
    неотвеченные отзывы с рейтингом >= AUTO_MIN_RATING (включая беститекстовые).
    По умолчанию порог 1★ — отвечаем на всё, включая негатив. Старые
    pending-черновики публикуются без повторной генерации."""
    from datetime import datetime, timedelta
    auto_status["last_run"] = (datetime.utcnow()
                               + timedelta(hours=3)).strftime("%H:%M")
    auto_status["error"] = ""
    published = generated = failed = gone = 0
    errors: list = []          # первые сообщения площадок — для диагностики

    def _note(rid, msg):
        if len(errors) < 3:
            errors.append(f"{rid}: {str(msg)[:140]}")
    skipped = deferred = 0
    oz_empty: list = []        # Ozon без текста — отметить «обработан»
    # 1) готовые черновики на позитив — просто публикуем
    for d in rc.get_pending_autoable(AUTO_MIN_RATING, limit):
        ok, msg = await rc.post_answer(d["id"], d["draft"])
        if ok:
            rc.save_draft(d["id"], d["draft"], status="auto")
            published += 1
        elif _is_gone(msg):
            rc.set_draft_status(d["id"], "gone")
            gone += 1
        elif _is_empty_ban(msg):
            rc.set_draft_status(d["id"], "skip")
            skipped += 1
            if d["id"].startswith("ozon_"):
                oz_empty.append(d["id"])
        elif _is_delayed(msg):
            deferred += 1          # отзыв на модерации — попробуем позже
        else:
            failed += 1
            _note(d["id"], msg)
            _log.warning("auto publish %s: %s", d["id"], msg)
    # 2) свежие без черновика — генерим и публикуем.
    # Площадки чередуем по кругу: иначе бэклог WB съедал весь лимит прохода,
    # и отзывы Ozon копились неделями, ни разу не дойдя до генерации.
    by_platform = {}
    for p in ("WB", "Ozon", "YM"):
        by_platform[p] = [r for r in rc.get_unanswered(platform=p, limit=limit)
                          if int(r.get("rating") or 0) >= AUTO_MIN_RATING]
    todo = []
    for i in range(max(len(v) for v in by_platform.values()) if by_platform else 0):
        for p in ("Ozon", "WB", "YM"):      # Ozon первым — там накопился бэклог
            if i < len(by_platform[p]):
                todo.append(by_platform[p][i])
    for review in todo[:max(limit - published, 0)]:
        # Ozon не принимает комментарии к отзывам без текста — не тратим
        # генерацию, помечаем «ответ не требуется»
        if review["platform"] == "Ozon" and not (review.get("text") or "").strip():
            rc.save_draft(review["id"], "", status="skip")
            skipped += 1
            oz_empty.append(review["id"])
            continue
        try:
            draft = await review_ai.generate_reply(
                review, platform=review["platform"])
        except Exception as e:
            msg = str(e)
            _log.warning("auto generate %s: %s", review["id"], msg[:200])
            auto_status["error"] = f"генерация: {msg[:180]}"
            low = msg.lower()
            # ключ/лимит/доступ — дальше нет смысла, прерываем проход;
            # ошибка по конкретному отзыву — пропускаем его и идём дальше
            if any(k in low for k in ("rate_limit", "429", "authentication",
                                      "api key", "permission", "credit",
                                      "overloaded", "529")):
                break
            failed += 1
            continue
        if not draft:
            failed += 1
            continue
        generated += 1
        ok, msg = await rc.post_answer(review["id"], draft)
        if ok:
            rc.save_draft(review["id"], draft, status="auto")
            published += 1
        elif _is_gone(msg):
            rc.save_draft(review["id"], draft, status="gone")
            gone += 1
        elif _is_empty_ban(msg):
            rc.save_draft(review["id"], draft, status="skip")
            skipped += 1
            if review["id"].startswith("ozon_"):
                oz_empty.append(review["id"])
        elif _is_delayed(msg):
            rc.save_draft(review["id"], draft, status="pending")
            deferred += 1
        else:
            # площадка не приняла — оставляем как pending-черновик человеку
            rc.save_draft(review["id"], draft, status="pending")
            failed += 1
            _note(review["id"], msg)
            _log.warning("auto publish %s: %s", review["id"], msg)
    if oz_empty:
        try:
            await rc.ozon_mark_processed(oz_empty)
        except Exception as e:
            _log.warning("ozon mark processed: %s", str(e)[:200])
    if published or failed or gone:
        _log.info("auto-reviews: published=%d generated=%d gone=%d failed=%d",
                  published, generated, gone, failed)
    res = {"published": published, "generated": generated, "gone": gone,
           "skipped": skipped, "deferred": deferred,
           "failed": failed, "errors": errors}
    auto_status["result"] = res
    return res


@router.post("/auto-pass")
async def run_auto_pass(limit: int = Query(60)):
    """Ручной запуск прохода автоответов в фоне (Render обрывает запросы
    ~30с, а проход с генерацией может идти минуты). Результат — в поле
    auto ответа /data (строка статуса на фронте)."""
    from routers.feedback import write_allowed, _RO_MSG
    if not write_allowed():
        return {"error": _RO_MSG}
    auto_status["error"] = ""
    auto_status["result"] = None
    t = asyncio.create_task(auto_reply_pass(min(int(limit or 60), 200)))
    _bg_tasks.add(t)
    t.add_done_callback(_bg_tasks.discard)
    return {"scheduled": True}
