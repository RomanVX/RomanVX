"""Ежедневный снимок остатков: история, которой нет в API маркетплейсов.

WB и Ozon отдают только текущие остатки. Для РНП («остатки по дням», «хватит
на N дней», потери от OOS) раз в несколько часов кладём в stock_daily строку
«день × площадка × артикул»; повторный снимок того же дня перезаписывает его,
так что в истории остаётся последнее за день значение.
"""
import asyncio
import logging
from datetime import date as _date, datetime as _dt

import db

_log = logging.getLogger("stock_history")


def _init():
    db.execute("""
        CREATE TABLE IF NOT EXISTS stock_daily (
            day         TEXT,
            platform    TEXT,
            sku         TEXT,
            nm_id       BIGINT,
            qty         INTEGER,
            to_client   INTEGER,
            from_client INTEGER,
            updated_at  TEXT,
            PRIMARY KEY (day, platform, sku)
        )
    """)


def _save(day: str, platform: str, rows: dict) -> int:
    if not rows:
        return 0
    _init()
    now = _dt.now().isoformat(timespec="seconds")
    db.execute("DELETE FROM stock_daily WHERE day = ? AND platform = ?", (day, platform))
    db.executemany(
        "INSERT INTO stock_daily (day, platform, sku, nm_id, qty, to_client, from_client, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [(day, platform, sku, r.get("nm"), int(r.get("qty") or 0), int(r.get("to") or 0),
          int(r.get("from") or 0), now) for sku, r in rows.items()])
    return len(rows)


async def snapshot() -> dict:
    """Снять остатки WB и Ozon кабинета и записать за сегодня."""
    import config
    day = _date.today().isoformat()
    out = {}
    if getattr(config, "WB_API_KEY", ""):
        try:
            import wb_client
            agg: dict = {}
            for it in await wb_client.get_stocks():
                sku = str(it.get("supplierArticle") or it.get("nmId") or "").strip()
                if not sku:
                    continue
                a = agg.setdefault(sku, {"nm": it.get("nmId"), "qty": 0, "to": 0, "from": 0})
                a["qty"] += it.get("quantity") or 0
                a["to"] += it.get("inWayToClient") or 0
                a["from"] += it.get("inWayFromClient") or 0
            out["WB"] = await asyncio.to_thread(_save, day, "WB", agg)
        except Exception as e:
            _log.warning("WB stock snapshot: %s", str(e)[:200])
    try:
        import ozon_client
        if ozon_client.OZON_CLIENT_ID and ozon_client.OZON_API_KEY:
            st = await ozon_client.get_stocks()
            out["Ozon"] = await asyncio.to_thread(
                _save, day, "Ozon", {k: {"qty": v} for k, v in st.items() if k})
    except Exception as e:
        _log.warning("Ozon stock snapshot: %s", str(e)[:200])
    _log.info("stock snapshot %s: %s", day, out)
    return out


def history(skus: list[str] | None, d_from: str, d_to: str) -> dict:
    """{(platform, sku): {day: qty}} за период."""
    try:
        _init()
        rows = db.fetchall(
            "SELECT day, platform, sku, qty, to_client FROM stock_daily WHERE day >= ? AND day <= ?",
            (d_from, d_to))
    except Exception as e:
        _log.warning("stock history: %s", e)
        return {}
    want = set(skus) if skus else None
    res: dict = {}
    for day, pl, sku, qty, to in rows:
        if want is not None and sku not in want:
            continue
        res.setdefault((pl, sku), {})[day] = (qty or 0, to or 0)
    return res


async def loop():
    """Снимок через 10 мин после старта, дальше каждые 4 часа."""
    import config
    if config.USE_MOCK:
        return
    await asyncio.sleep(600)
    while True:
        try:
            await snapshot()
        except Exception as e:
            _log.warning("stock loop: %s", str(e)[:200])
        await asyncio.sleep(4 * 3600)
