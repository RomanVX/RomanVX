"""Пульс: утренний экран кабинета — 8 цифр недели, вердикт и «Требует внимания».

Считается поверх РНП (rnp.build), отдельных запросов к API нет.
Неделя = последние 7 полных дней против 7 дней до них.
«Требует внимания» — сигналы по артикулам, отсортированные по деньгам, которые можно сохранить
(₽ за неделю), чтобы первым было то, что стоит дороже всего.
"""
import math

import rnp

DRR_GOAL = 0.15          # цель ДРР от заказов, пока общая для кабинета


def _s(arr, a, b):
    return sum(v for v in arr[a:b] if v == v and v is not None)


def _med(xs):
    xs = sorted(x for x in xs if x == x and x is not None)
    return xs[len(xs) // 2] if xs else None


def _kpis(S, n):
    a, b, c = n - 14, n - 7, n
    def pair(k):
        return _s(S[k], b, c), _s(S[k], a, b)
    o_r, o_r0 = pair("ord_r"); o_q, o_q0 = pair("ord_q")
    pr, pr0 = pair("profit"); sr, sr0 = pair("sold_r")
    ad, ad0 = pair("ads"); op, op0 = pair("opens"); ca, ca0 = pair("carts")
    div = lambda x, y: (x / y) if y else None
    st = [v for v in S["stock"][b:c] if v == v and v is not None]
    stock = st[-1] if st else None
    per_day = o_q / 7 if o_q else 0
    return [
        {"k": "profit", "l": "Прибыль ≈", "u": "₽", "v": pr if sr else None, "p": pr0 if sr0 else None, "dir": 1, "est": True},
        {"k": "ord_r", "l": "Заказы", "u": "₽", "v": o_r, "p": o_r0, "dir": 1},
        {"k": "ord_q", "l": "Заказы", "u": "шт", "v": o_q, "p": o_q0, "dir": 1},
        {"k": "margin", "l": "Маржа ≈", "u": "%", "v": div(pr, sr), "p": div(pr0, sr0), "dir": 1, "est": True},
        {"k": "drr", "l": "ДРР", "u": "%", "v": div(ad, o_r) if ad or ad0 else None, "p": div(ad0, o_r0) if ad or ad0 else None, "dir": -1},
        {"k": "cr", "l": "Конверсия в корзину", "u": "%", "v": div(ca, op), "p": div(ca0, op0), "dir": 1},
        {"k": "avgp", "l": "Средний чек", "u": "₽", "v": div(o_r, o_q), "p": div(o_r0, o_q0), "dir": 0},
        {"k": "cover", "l": "Запас", "u": "дн", "v": (stock / per_day) if stock is not None and per_day else None, "p": None, "dir": 0},
    ]


def _alerts(items, n, meta, total=None):
    out = []
    b = n - 7
    # общий фон кабинета: выходные и сезон не должны превращать каждый артикул в «провал»
    f = 1.0
    if total is not None:
        T = total["series"]["ord_r"]
        tm = _med([T[i] for i in range(n - 17, n - 3)])
        if tm:
            f = max(0.2, (_s(T, n - 3, n) / 3) / tm)
    for it in items:
        S = it["series"]
        name = it["sku"]
        base = {"sku": it["sku"], "nm": it.get("nm"), "name": it.get("name") or name,
                "brand": it.get("brand") or "", "principal": it.get("principal") or ""}
        o_r7 = _s(S["ord_r"], b, n)
        o_q7 = _s(S["ord_q"], b, n)
        sold7 = _s(S["sold_r"], b, n)
        pr7 = _s(S["profit"], b, n)
        ad7 = _s(S["ads"], b, n)
        # 1. артикул в минусе
        if sold7 and pr7 < -500:
            out.append({**base, "kind": "loss", "dmg": -pr7, "title": "В минусе",
                        "text": f"прогноз прибыли {round(pr7):,} ₽ за 7 дней".replace(",", " "),
                        "act": "Проверить цену, рекламу и логистику в РНП"})
        # 2. провал заказов: 3 последних дня против медианы 14 дней до них
        daily = [S["ord_r"][i] for i in range(n)]
        med = _med(daily[n - 17:n - 3])
        last3 = _s(daily, n - 3, n) / 3
        med_q = _med(S["ord_q"][n - 17:n - 3]) or 0
        if med and med_q >= 3 and last3 < med * f * 0.6:
            drop = 1 - last3 / med
            fon = f" (кабинет {'−' if f < 1 else '+'}{abs(round((1 - f) * 100))}%)" if abs(1 - f) >= 0.05 else ""
            out.append({**base, "kind": "drop", "dmg": (med * f - last3) * 7, "title": "Просели заказы",
                        "text": f"−{round(drop * 100)}% к обычному уровню за 3 дня{fon}",
                        "act": "Остатки по размерам, позиции, цена конкурентов"})
        # 3. кончается товар
        st = [v for v in S["stock"][b:n] if v == v and v is not None]
        if st and o_q7 > 0:
            cover = st[-1] / (o_q7 / 7)
            if cover < 7:
                out.append({**base, "kind": "oos", "dmg": (o_r7 / 7) * (14 - cover), "title": "Кончается товар",
                            "text": f"остатка на {cover:.0f} дн. при {o_q7 / 7:.1f} шт/день",
                            "act": "Запланировать поставку"})
        # 4. ДРР выше цели
        if ad7 >= 1000 and o_r7 and ad7 / o_r7 > DRR_GOAL:
            over = ad7 - DRR_GOAL * o_r7
            out.append({**base, "kind": "drr", "dmg": over, "title": "Дорогая реклама",
                        "text": f"ДРР {ad7 / o_r7 * 100:.0f}% при цели {DRR_GOAL * 100:.0f}% — {round(ad7):,} ₽ за неделю".replace(",", " "),
                        "act": "Снизить ставки или остановить слабые кампании"})
        # 5. упала конверсия в корзину
        op7, op_p = _s(S["opens"], b, n), _s(S["opens"], b - 7, b)
        ca7, ca_p = _s(S["carts"], b, n), _s(S["carts"], b - 7, b)
        if op7 >= 300 and op_p >= 300 and ca_p:
            c1, c0 = ca7 / op7, ca_p / op_p
            if c1 < c0 * 0.7 and o_q7:
                lost_carts = (c0 - c1) * op7
                ord_per_cart = o_q7 / ca7 if ca7 else 0.3
                out.append({**base, "kind": "conv", "dmg": lost_carts * ord_per_cart * (o_r7 / o_q7),
                            "title": "Упала конверсия",
                            "text": f"в корзину {c1 * 100:.1f}% против {c0 * 100:.1f}% неделей раньше".replace(".", ","),
                            "act": "Фото, цена, отзывы, наличие размеров"})
        # 6. рейтинг
        rt = [v for v in (S.get("rating") or []) if v == v and v is not None]
        if len(rt) >= 7 and rt[-7] - rt[-1] >= 0.05:
            out.append({**base, "kind": "rating", "dmg": o_r7 * 0.05, "title": "Падает рейтинг",
                        "text": f"{rt[-7]:.2f} → {rt[-1]:.2f} за неделю",
                        "act": "Разобрать свежие негативные отзывы"})
    out.sort(key=lambda x: -x["dmg"])
    for a in out:
        a["dmg"] = round(a["dmg"])
    return out


def _movers(items, n):
    rows = []
    for it in items:
        S = it["series"]
        cur, prev = _s(S["ord_r"], n - 7, n), _s(S["ord_r"], n - 14, n - 7)
        if max(cur, prev) < 5000:
            continue
        rows.append({"sku": it["sku"], "nm": it.get("nm"), "cur": round(cur), "prev": round(prev),
                     "delta": round(cur - prev)})
    rows.sort(key=lambda x: x["delta"])
    return {"down": rows[:5], "up": list(reversed(rows[-5:]))}


def _split(groups: list, alerts: list, n: int, key: str) -> list:
    """Разбивка недели по принципалам (или брендам): заказы, прибыль, сигналы."""
    out = []
    for g in groups:
        S = g["series"]
        cur, prev = _s(S["ord_r"], n - 7, n), _s(S["ord_r"], n - 14, n - 7)
        pr, sr = _s(S["profit"], n - 7, n), _s(S["sold_r"], n - 7, n)
        ads = _s(S["ads"], n - 7, n)
        al = [a for a in alerts if a.get(key) == g["sku"]]
        if cur <= 0 and prev <= 0:
            continue
        out.append({"name": g["sku"], "count": g.get("count"), "cur": round(cur), "prev": round(prev),
                    "profit": round(pr) if sr else None, "margin": round(pr / sr, 4) if sr else None,
                    "drr": round(ads / cur, 4) if cur and ads else None,
                    "alerts": len(al), "dmg": sum(a["dmg"] for a in al)})
    return out


async def build(mp: str = "all", tax: float = 0.0, brand: str = "", principal: str = "") -> dict:
    data = await rnp.build(14, mp, tax)
    n = len(data["days"])
    items = data["items"]
    total = data["total"]
    if brand or principal:
        items = rnp.filter_items(items, brand, principal)
        total = rnp.aggregate(items, n, brand or principal)
    S = {k: list(v) for k, v in total["series"].items()}
    kp = _kpis(S, n)
    al = _alerts(items, n, data["meta"], total)
    o = kp[1]
    ch = (o["v"] / o["p"] - 1) if o["p"] else None
    verdict = ""
    if ch is not None:
        verdict = (f"Заказы за неделю {'выше' if ch >= 0 else 'ниже'} прошлой на {abs(ch) * 100:.0f}%"
                   if abs(ch) >= 0.03 else "Заказы на уровне прошлой недели")
        if kp[0]["v"] is not None:
            verdict += ", прогноз прибыли " + f"{round(kp[0]['v'] / 1000):,}".replace(",", " ") + " тыс ₽"
        verdict += "."
    if al:
        top = al[0]
        verdict += f" Главное сейчас: {top['title'].lower()} — {top['sku']} ({top['text']})."
    split, split_by = [], ""
    if data.get("principals") and not principal:
        split_by = "principal"
        split = _split(rnp._brands(items, n, key=lambda x: x.get("principal") or rnp.NO_PRINCIPAL), al, n, "principal")
    else:
        split_by = "brand"
        split = _split(rnp._brands(items, n), al, n, "brand")
    split.sort(key=lambda x: -x["cur"])
    return {
        "split": split[:40], "split_by": split_by, "principal": principal,
        "days": data["days"][n - 14:], "meta": data["meta"], "kpis": kp, "verdict": verdict,
        "alerts": al[:30], "alerts_total": len(al),
        "dmg_total": sum(a["dmg"] for a in al),
        "chart": {"ord_r": [round(v) for v in S["ord_r"][n - 28 if n >= 28 else 0:]],
                  "profit": [round(v) if v == v else None for v in S["profit"][n - 28 if n >= 28 else 0:]],
                  "days": data["days"][n - 28 if n >= 28 else 0:]},
        "movers": _movers(items, n),
    }
