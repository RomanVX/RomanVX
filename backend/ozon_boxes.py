"""Короба (грузоместа) поставок Ozon FBO: таблица на отгрузку → заявка → Ozon → этикетки.

Схема с 12.2026: на каждый кластер — своя заявка с одной поставкой, и своя
«Таблица на отгрузку (N).xlsx» (лист «отгрузка OZON»: артикул, штрихкод,
кластер, шт, № короба, срок годности). Таблица привязывается к заявке по
кластеру и ТОЧНОМУ совпадению состава (артикул × шт) с заявкой.

kv (snapshot):
  supply_box_plan     {supply_id: {file, cluster, boxes:[{no, items:[…]}], at}}
  supply_box_numbers  {supply_id: {cargo_id: № короба}} — для подписи этикеток
"""
import asyncio
import io
import logging
import os
import re
from datetime import datetime

import ozon_client

_log = logging.getLogger(__name__)
_FONT = os.path.join(os.path.dirname(__file__), "assets", "fonts", "DejaVuSans-Bold.ttf")
OPEN_STATES = ("DATA_FILLING", "READY_TO_SUPPLY")

# ── артикулы ────────────────────────────────────────────────────────────────
_LOOK = str.maketrans("АВЕКМНОРСТХаеорсух", "ABEKMHOPCTXaeopcyx")


def _offer_key(s) -> str:
    """Для сравнения артикулов: латиница вместо похожей кириллицы, верхний регистр."""
    return str(s or "").strip().translate(_LOOK).upper().replace(" ", "")


def resolve_offer(raw: str, barcode: str, bundle: list[dict]) -> dict | None:
    """Строка таблицы → позиция заявки. Сначала артикул (штрихкоды в таблицах
    бывают перепутаны), потом S-07 → ST-07, в конце штрихкод."""
    k = _offer_key(raw)
    by_offer = {_offer_key(i.get("offer_id")): i for i in bundle}
    if k in by_offer:
        return by_offer[k]
    m = re.fullmatch(r"S-?(\d+)", k)
    if m and f"ST-{m.group(1)}" in by_offer:
        return by_offer[f"ST-{m.group(1)}"]
    bc = str(barcode or "").strip()
    if bc:
        for i in bundle:
            if str(i.get("barcode") or "") == bc:
                return i
    return None


# ── разбор таблицы ──────────────────────────────────────────────────────────
def _exp(v) -> str | None:
    if hasattr(v, "strftime"):
        return v.strftime("%Y-%m-%dT00:00:00Z")
    m = re.search(r"(\d{1,2})[.,/](\d{1,2})[.,/](\d{4})", str(v or ""))
    if m:
        d, mo, y = (int(x) for x in m.groups())
        try:
            return datetime(y, mo, d).strftime("%Y-%m-%dT00:00:00Z")
        except ValueError:
            return None
    return None


def parse_table(raw: bytes) -> dict:
    """XLSX → {cluster: [{offer, barcode, qty, box, exp}]} + предупреждения."""
    import openpyxl
    wb = openpyxl.load_workbook(io.BytesIO(raw), data_only=True, read_only=True)
    ws = None
    for name in wb.sheetnames:
        hdr = [str(c or "").strip().lower()
               for c in next(wb[name].iter_rows(max_row=1, values_only=True), [])]
        if any("короб" in h for h in hdr) and any("кластер" in h for h in hdr) \
                and any("ozon" in h or "озон" in h for h in hdr):
            ws = wb[name]
            break
    if ws is None:
        raise ValueError("нет листа с колонками «Кластер» и «Коробов OZON» (лист «отгрузка OZON»)")
    rows = ws.iter_rows(values_only=True)
    hdr = [str(c or "").strip().lower() for c in next(rows)]

    def col(*words, exclude=()):
        for j, h in enumerate(hdr):
            if any(w in h for w in words) and not any(x in h for x in exclude):
                return j
        return -1

    c_art, c_bar = col("артикул"), col("штрихкод")
    c_cl = col("кластер", exclude=("новый",))
    c_qty, c_box, c_exp = col("шт", exclude=("штрихкод",)), col("короб"), col("срок")
    if -1 in (c_art, c_cl, c_qty, c_box):
        raise ValueError(f"не хватает колонок (артикул / кластер / шт / короб): {hdr}")
    out: dict[str, list] = {}
    warn: list[str] = []
    for n, r in enumerate(rows, start=2):
        g = lambda j: r[j] if 0 <= j < len(r) else None  # noqa: E731
        art = str(g(c_art) or "").strip()
        if not art or g(c_qty) in (None, ""):
            continue
        try:
            qty = int(float(str(g(c_qty)).strip()))
            box = int(float(str(g(c_box)).strip()))
        except (TypeError, ValueError):
            warn.append(f"строка {n}: не понял шт/короб у {art}")
            continue
        if qty <= 0:
            continue
        cl = str(g(c_cl) or "").strip() or "?"
        out.setdefault(cl, []).append({"offer": art, "barcode": str(g(c_bar) or "").strip(),
                                       "qty": qty, "box": box, "exp": _exp(g(c_exp))})
    wb.close()
    return {"clusters": out, "warnings": warn}


# ── заявки ──────────────────────────────────────────────────────────────────
_bundle_cache: dict[str, tuple[float, list]] = {}


async def bundle(bundle_id: str, ttl: float = 600) -> list[dict]:
    import time
    hit = _bundle_cache.get(bundle_id)
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    items = await ozon_client.get_bundle_items([bundle_id]) if bundle_id else []
    if len(_bundle_cache) > 300:
        _bundle_cache.clear()
    _bundle_cache[bundle_id] = (time.time(), items)
    return items


def _ts(o: dict) -> dict:
    return (o.get("timeslot") or {}).get("timeslot") or {}


def _msk_date(iso: str) -> str:
    """'2026-12-24T08:00:00Z' → '24.12' по Москве."""
    try:
        from datetime import timedelta
        d = datetime.fromisoformat(iso.replace("Z", "+00:00")) + timedelta(hours=3)
        return d.strftime("%d.%m")
    except Exception:
        return ""


async def supplies(states=OPEN_STATES + ("ACCEPTED_AT_SUPPLY_WAREHOUSE", "IN_TRANSIT",
                                         "ACCEPTANCE_AT_STORAGE_WAREHOUSE"),
                   with_units: bool = True) -> list[dict]:
    """Плоский список поставок (заявка × поставка) с кластером, коробами и шт."""
    orders = await ozon_client.get_supply_orders()
    names = await ozon_client.get_cluster_names()
    out = []
    for o in orders:
        if o.get("state") not in states:
            continue
        ts = _ts(o)
        for s in o.get("supplies") or []:
            cid = int(s.get("macrolocal_cluster_id") or 0)
            out.append({"order_id": o.get("order_id"),
                        "number": str(o.get("order_number") or ""),
                        "state": o.get("state"),
                        "supply_id": s.get("supply_id"),
                        "supply_state": s.get("state"),
                        "bundle_id": s.get("bundle_id"),
                        "cluster": names.get(cid, f"кластер {cid}"),
                        "dropoff": (o.get("drop_off_warehouse") or o.get("dropoff_warehouse") or {}).get("name"),
                        "timeslot": ts, "date": _msk_date(ts.get("from") or ""),
                        "deadline": o.get("data_filling_deadline"),
                        "marking": bool((s.get("supply_tags") or {}).get("is_marking_required"))})
    ids = [x["supply_id"] for x in out if x["supply_id"]]
    boxes: dict[str, list] = {}
    for i in range(0, len(ids), 100):
        try:
            d = await ozon_client.cargoes_list(ids[i:i + 100])
        except Exception as e:
            _log.warning("cargoes/get: %s", str(e)[:200])
            continue
        for sp in d.get("supply") or []:
            boxes[str(sp.get("supply_id"))] = sp.get("cargoes") or []
    import snapshot as _snap
    nums = await asyncio.to_thread(_snap.load, "supply_box_numbers", None) or {}
    for x in out:
        cs = boxes.get(str(x["supply_id"])) or []
        x["boxes"] = len(cs)
        known = nums.get(str(x["supply_id"])) or {}
        x["numbered"] = bool(cs) and all(str(c.get("cargo_id")) in known for c in cs)
        if with_units:
            try:
                x["units"] = sum(int(i.get("quantity") or 0) for i in await bundle(x["bundle_id"]))
            except Exception:
                x["units"] = None
    out.sort(key=lambda x: (x["timeslot"].get("from") or "9", x["cluster"]))
    return out


# ── сопоставление таблицы и заявки ──────────────────────────────────────────
def _norm_cl(s) -> list[str]:
    s = re.sub(r"[^а-яёa-z ]", " ", str(s or "").lower().replace("-", " "))
    alias = {"питер": "санкт петербург", "спб": "санкт петербург", "мск": "москва",
             "екб": "екатеринбург"}
    s = " ".join(s.split())
    return alias.get(s, s).split()


def cluster_match(file_name: str, api_name: str) -> bool:
    f, a = _norm_cl(file_name), _norm_cl(api_name)
    return bool(f and a) and all(any(x.startswith(t) or t.startswith(x) for x in a) for t in f)


def _content(rows: list[dict], items: list[dict]) -> tuple[dict, list]:
    """Строки таблицы → {offer_id заявки: шт} и список неопознанных строк."""
    q: dict[str, int] = {}
    unknown = []
    for r in rows:
        it = resolve_offer(r["offer"], r["barcode"], items)
        if it is None:
            unknown.append(r["offer"])
            continue
        q[it["offer_id"]] = q.get(it["offer_id"], 0) + r["qty"]
    return q, unknown


def _diff(file_q: dict, order_q: dict) -> list[dict]:
    return [{"offer_id": k, "in_file": file_q.get(k, 0), "in_order": order_q.get(k, 0)}
            for k in sorted(set(file_q) | set(order_q)) if file_q.get(k, 0) != order_q.get(k, 0)]


def build_boxes(rows: list[dict], items: list[dict]) -> list[dict]:
    """Короба для cargoes/create: артикул и штрихкод берём из заявки."""
    boxes: dict[int, list] = {}
    for r in rows:
        it = resolve_offer(r["offer"], r["barcode"], items)
        if it is None:
            continue
        lst = boxes.setdefault(r["box"], [])
        same = next((x for x in lst if x["offer_id"] == it["offer_id"]
                     and x.get("expires_at") == r["exp"]), None)
        if same:
            same["quantity"] += r["qty"]
            continue
        x = {"offer_id": it["offer_id"], "barcode": str(it.get("barcode") or ""),
             "quantity": r["qty"], "quant": int(it.get("quant") or 1)}
        if r["exp"]:
            x["expires_at"] = r["exp"]
        lst.append(x)
    return [{"no": n, "items": boxes[n]} for n in sorted(boxes)]


async def _cargo_contents(supply_id) -> dict:
    """Грузоместа поставки: {cargo_id: {offer_id: шт}}."""
    d = await ozon_client.cargoes_list([supply_id])
    out = {}
    for sp in d.get("supply") or []:
        for c in sp.get("cargoes") or []:
            items = await bundle(c.get("bundle_id"), ttl=0) if c.get("bundle_id") else []
            q: dict[str, int] = {}
            for i in items:
                q[i["offer_id"]] = q.get(i["offer_id"], 0) + int(i.get("quantity") or 0)
            out[str(c.get("cargo_id"))] = q
    return out


def _match_numbers(boxes: list[dict], cargo_q: dict) -> dict | None:
    """Короба таблицы ↔ уже созданные грузоместа по содержимому → {cargo_id: №}."""
    if len(boxes) != len(cargo_q):
        return None
    free = dict(cargo_q)
    out = {}
    for b in boxes:
        q: dict[str, int] = {}
        for i in b["items"]:
            q[i["offer_id"]] = q.get(i["offer_id"], 0) + i["quantity"]
        cid = next((c for c, cq in free.items() if cq == q), None)
        if cid is None:
            return None
        out[cid] = b["no"]
        free.pop(cid)
    return out


async def match_files(files: list[tuple[str, bytes]]) -> dict:
    """Таблицы → к какой поставке относится каждая, сходится ли состав,
    залиты ли уже короба. План сохраняется для apply()."""
    import snapshot as _snap
    sups = [s for s in await supplies(states=OPEN_STATES, with_units=False)]
    for s in sups:
        s["items"] = await bundle(s["bundle_id"])
        s["q"] = {}
        for i in s["items"]:
            s["q"][i["offer_id"]] = s["q"].get(i["offer_id"], 0) + int(i.get("quantity") or 0)
    plan = await asyncio.to_thread(_snap.load, "supply_box_plan", None) or {}
    nums = await asyncio.to_thread(_snap.load, "supply_box_numbers", None) or {}
    results, taken = [], {}
    for fname, raw in files:
        try:
            parsed = parse_table(raw)
        except Exception as e:
            results.append({"file": fname, "status": "error", "note": str(e)[:300]})
            continue
        for cl, rows in parsed["clusters"].items():
            res = {"file": fname, "file_cluster": cl, "warnings": parsed["warnings"][:5],
                   "qty": sum(r["qty"] for r in rows), "boxes": len({r["box"] for r in rows})}
            cands = [s for s in sups if cluster_match(cl, s["cluster"])] or sups
            exact, best = [], None
            for s in cands:
                fq, unknown = _content(rows, s["items"])
                d = _diff(fq, s["q"])
                if not d and not unknown:
                    exact.append(s)
                score = len(d) + len(unknown)
                if best is None or score < best[0]:
                    best = (score, s, d, unknown)
            if exact:
                s = next((x for x in exact if x["supply_id"] not in taken), exact[0])
            elif best and best[0] <= 6 and cluster_match(cl, best[1]["cluster"]):
                s = best[1]
                res.update(status="diff", diffs=best[2][:15], unknown=best[3][:10])
            else:
                res.update(status="no_order",
                           note="нет открытой заявки с таким кластером и составом")
                results.append(res)
                continue
            res.update(supply_id=s["supply_id"], order_id=s["order_id"], number=s["number"],
                       cluster=s["cluster"], date=s["date"])
            if s["supply_id"] in taken:
                res.update(status="duplicate", note=f"та же поставка, что в «{taken[s['supply_id']]}»")
                results.append(res)
                continue
            taken[s["supply_id"]] = fname
            boxes = build_boxes(rows, s["items"])
            plan[str(s["supply_id"])] = {"file": fname, "cluster": cl, "boxes": boxes,
                                         "at": datetime.utcnow().isoformat()}
            if res.get("status") != "diff":
                res["status"] = "ok"
                try:
                    have = await _cargo_contents(s["supply_id"])
                except Exception:
                    have = {}
                if have:
                    m = _match_numbers(boxes, have)
                    if m:
                        nums[str(s["supply_id"])] = m
                        res["status"] = "already"   # уже залито этим составом
                    else:
                        res["status"] = "replace"   # в Ozon другие короба
                        res["note"] = f"в Ozon уже {len(have)} кор. другого состава — заменятся"
            results.append(res)
    await asyncio.to_thread(_snap.save, "supply_box_plan", plan)
    await asyncio.to_thread(_snap.save, "supply_box_numbers", nums)
    return {"results": results}


async def apply(supply_id: int) -> dict:
    """Залить короба из сохранённого плана (старые грузоместа заменяются)."""
    import snapshot as _snap
    plan = (await asyncio.to_thread(_snap.load, "supply_box_plan", None) or {}).get(str(supply_id))
    if not plan:
        return {"supply_id": supply_id, "status": "FAILED", "note": "сначала загрузите таблицу"}
    cargoes = [{"key": str(b["no"]), "value": {"type": "BOX", "items": b["items"]}}
               for b in plan["boxes"]]
    if len(cargoes) > 30:
        return {"supply_id": supply_id, "status": "FAILED",
                "note": f"{len(cargoes)} коробов — больше 30 за раз Ozon не принимает"}
    resp = await ozon_client.cargoes_create(supply_id, cargoes, delete_current=True)
    op = resp.get("operation_id") or ""
    status, info = "UNKNOWN", {}
    for _ in range(25):
        if not op:
            break
        await asyncio.sleep(2)
        try:
            info = await ozon_client.cargoes_create_info(op)
        except Exception:
            continue
        status = info.get("status") or "UNKNOWN"
        if status in ("SUCCESS", "FAILED"):
            break
    out = {"supply_id": supply_id, "status": status, "boxes": len(cargoes)}
    if status == "SUCCESS":
        pairs = {str((c.get("value") or {}).get("cargo_id")): int(c["key"])
                 for c in (info.get("result") or {}).get("cargoes") or []
                 if c.get("key") and (c.get("value") or {}).get("cargo_id")}
        nums = await asyncio.to_thread(_snap.load, "supply_box_numbers", None) or {}
        nums[str(supply_id)] = pairs
        await asyncio.to_thread(_snap.save, "supply_box_numbers", nums)
        try:
            r = await ozon_client._post("/v1/cargoes/rules/get", {"supply_ids": [int(supply_id)]})
            cl = (r.get("supply_check_lists") or [{}])[0]
            bad = [k for k, v in cl.items() if isinstance(v, dict) and v.get("is_applicable")
                   and v.get("is_required", True) and not v.get("satisfied")
                   and k != "edit_deadline_expire_rule"]
            out["rules_failed"] = bad
        except Exception as e:
            out["rules_error"] = str(e)[:200]
    else:
        err = (info or {}).get("errors") or resp.get("errors")
        out["note"] = str(err or "Ozon не подтвердил заливку")[:400]
    return out


# ── этикетки ────────────────────────────────────────────────────────────────
async def label_pdf(supply_id) -> bytes:
    """Исходный PDF этикеток поставки от Ozon (по странице на короб)."""
    import httpx
    resp = None
    for attempt in range(6):
        try:
            resp = await ozon_client.cargoes_label_create(supply_id)
            break
        except httpx.HTTPStatusError as e:
            # лимит Ozon «в секунду» на этом методе строже общего ретрая
            if e.response.status_code != 429 or attempt == 5:
                raise
            await asyncio.sleep(5 * (attempt + 1))
    op = (resp or {}).get("operation_id")
    if not op:
        raise RuntimeError(str((resp or {}).get("errors") or resp)[:300])
    for _ in range(30):
        await asyncio.sleep(2)
        st = await ozon_client.cargoes_label_get(op)
        if st.get("status") == "SUCCESS":
            res = st.get("result") or {}
            return await ozon_client.download_label_file(res.get("file_url") or res.get("file_guid"))
        if st.get("status") == "FAILED":
            raise RuntimeError(str(st.get("errors") or "FAILED")[:300])
    raise RuntimeError("этикетки не готовы за минуту")


def stamp(pdf: bytes, numbers: dict, caption: str) -> bytes:
    """Страницы по порядку № коробов + «КОРОБ N из M» и кластер/дата в свободном
    поле слева внизу (текст повёрнут, как на этикетке Ozon)."""
    import pymupdf
    src = pymupdf.open(stream=pdf, filetype="pdf")
    order = []
    for i, p in enumerate(src):
        text = p.get_text().replace(" ", "")
        n = next((int(no) for cid, no in numbers.items() if str(cid) in text), None)
        order.append((n if n is not None else 10 ** 6 + i, i, n))
    order.sort()
    total = len(order)
    out = pymupdf.open()
    for _, i, n in order:
        out.insert_pdf(src, from_page=i, to_page=i)
        p = out[-1]
        r = p.rect
        box = pymupdf.Rect(2, r.height * 0.66, 29, r.height - 3)
        head = f"КОРОБ {n} из {total}" if n is not None else ""
        # insert_textbox молча ничего не пишет, если текст не влез: уменьшаем
        # шрифт, в крайнем случае — без подписи кластера, но с № короба
        for txt, fs in [("\n".join(x for x in (head, caption) if x), 8.5),
                        ("\n".join(x for x in (head, caption) if x), 7),
                        ("\n".join(x for x in (head, caption) if x), 6),
                        (head or caption, 8.5), (head or caption, 6.5)]:
            if not txt:
                break
            if p.insert_textbox(box, txt, fontsize=fs, fontname="djb", fontfile=_FONT,
                                rotate=90, align=0) >= 0:
                break
    data = out.tobytes(garbage=3, deflate=True)
    out.close()
    src.close()
    return data


def short_cluster(name: str) -> str:
    """Для подписи на этикетке: «Москва, МО и Дальние регионы» → «Москва»,
    «Санкт-Петербург и СЗО» → «СПб и СЗО»."""
    s = str(name or "").strip()
    if s.lower().startswith("санкт-петербург"):
        return "СПб" + s[len("Санкт-Петербург"):]
    return s.split(",")[0].strip()


def label_cluster(pdf: bytes) -> str:
    """Название кластера с самой этикетки Ozon («кластер Уфа») или ''."""
    import pymupdf
    with pymupdf.open(stream=pdf, filetype="pdf") as d:
        m = re.search(r"^\s*кластер[ \t]+(\S.*)$", d[0].get_text() if len(d) else "", re.M)
    return m.group(1).strip() if m else ""


def split_pages(pdf: bytes) -> list[bytes]:
    """PDF → по одному PDF на страницу (страница = короб)."""
    import pymupdf
    src = pymupdf.open(stream=pdf, filetype="pdf")
    out = []
    for i in range(src.page_count):
        one = pymupdf.open()
        one.insert_pdf(src, from_page=i, to_page=i)
        out.append(one.tobytes(garbage=3, deflate=True))
        one.close()
    src.close()
    return out


async def labels(supply_ids: list[int]) -> list[tuple[str, list | str]]:
    """[(папка «23.12 Москва 314 шт», [(«Короб 1_Москва 23.12.pdf», PDF), …]
    или текст ошибки)] по поставкам. Страницы уже по порядку № коробов."""
    import snapshot as _snap
    meta = {str(s["supply_id"]): s for s in await supplies()}
    nums = await asyncio.to_thread(_snap.load, "supply_box_numbers", None) or {}
    # по 3 поставки параллельно (последовательно 14 поставок — больше минуты,
    # прокси успевает оборвать запрос); старты разнесены — лимит Ozon «в секунду»
    sem = asyncio.Semaphore(3)

    async def one(k, sid):
        m = meta.get(str(sid)) or {}
        region, date = short_cluster(m.get("cluster", "")), m.get("date", "")
        units = m.get("units")
        folder = " ".join(x for x in (date, region, f"{units} шт" if units else "") if x) or str(sid)
        async with sem:
            await asyncio.sleep(0.7 * (k % 3))
            try:
                raw = await label_pdf(sid)
                name = region
                if not name or name.startswith("кластер "):
                    name = short_cluster(await asyncio.to_thread(label_cluster, raw)) or name
                known = nums.get(str(sid)) or {}
                cap = f"{name} {date}".strip()
                pdf = await asyncio.to_thread(stamp, raw, known, cap)
                pages = await asyncio.to_thread(split_pages, pdf)
                return (folder, [(f"Короб {i}_{name} {date}".strip() + ".pdf", pg)
                                 for i, pg in enumerate(pages, 1)])
            except Exception as e:
                return (folder, f"Поставка {sid}: {str(e)[:500]}")
    return list(await asyncio.gather(*(one(k, sid) for k, sid in enumerate(supply_ids))))
