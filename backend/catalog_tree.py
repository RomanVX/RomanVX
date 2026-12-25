"""Дерево группировки отчётов для кабинета с принципалами (Технолюкс):

    принципал → бренд → вид товара → модель → артикулы

Принципал — по реестру брендов страницы «Принципалы» (ag_brands): бренд,
привязанный к принципалу, идёт под ним, «свой» бренд — под кабинетом.
Вид товара (предмет WB) — промежуточный уровень только у крупных брендов
с несколькими видами (Филипок: валенки, ботинки, сапоги…).
Модель — артикул без цвета и размерной сетки: 174258-10, 174258-21 и
174258-10-3337 → «174258»; 202-1/д/черный и 202-1/са/черный → «202-1».
Пустой уровень фронт пропускает (у бренда без многоартикульных моделей
уровня «модель» нет).
"""
import re

SUBJECT_MIN_ARTS = 20          # вид товара как уровень — у брендов от 20 артикулов
_NO_BRAND = ("", "прочее", "нет бренда")


def model_key(art: str) -> str:
    a = (art or "").strip().lower()
    base = re.split(r"[/\\ ]", a, maxsplit=1)[0] or a
    base = re.sub(r"\(\d+\)", "", base)                        # dm-1(120) → dm-1 (ширина)
    m = re.match(r"^(.+?)_(\d\d)$", base)                       # Ozon: 174513-13_37 — размер 37
    if m and 15 <= int(m.group(2)) <= 50:
        base = m.group(1)
    m = re.match(r"^([a-zа-яё]+)_", base)                       # butter_mob → butter
    if m:
        return m.group(1)
    m = re.match(r"^(.+?)-(\d\d)(\d\d)$", base)                  # …-3337: размеры 33–37
    if m and 15 <= int(m.group(2)) < int(m.group(3)) <= 50:
        base = m.group(1)
    m = re.match(r"^(\d{5,}[a-zа-яё]*)-\d{1,3}[a-zа-яё]?$", base)  # 174258-10 → 174258
    if m:
        return m.group(1)
    m = re.match(r"^(\w{8})\w{2}-[tт]$", base)                  # 1674004003-t → 16740040 (серия)
    if m:
        return m.group(1)
    return base


def _principals() -> tuple[dict, list]:
    """бренд (нижний регистр) → имя принципала; порядок принципалов."""
    from config import CABINET_NAME
    from routers import agents
    agents._init()
    own_name = CABINET_NAME or "Свои бренды"
    names = {a["id"]: a["name"] for a in agents._agents()}
    bmap, own = agents._brand_map()
    out = {b.strip().lower(): names.get(aid, "Принципал") for b, aid in bmap.items()}
    for b in own:
        out.setdefault(b.strip().lower(), own_name)
    order = [own_name] + [n for n in names.values() if n != own_name]
    return out, order


def _fill_subjects(items: list, names: dict) -> list:
    """У карточек Ozon вида товара нет — берём у артикула той же модели на WB,
    иначе по названию («Валенки из войлока…» → Валенки)."""
    by_model: dict = {}
    by_brand: dict = {}
    for art, _b, key, subj in items:
        if subj:
            c = by_model.setdefault((key, model_key(art)), {})
            c[subj] = c.get(subj, 0) + 1
            by_brand.setdefault(key, set()).add(subj)
    out = []
    for art, b, key, subj in items:
        if not subj:
            c = by_model.get((key, model_key(art)))
            if c:
                subj = max(c, key=c.get)
            else:
                name = names.get(art, "").lower()
                for cand in sorted(by_brand.get(key, ()), key=len, reverse=True):
                    low = cand.lower()
                    if low[:max(4, len(low) - 2)] in name:
                        subj = cand
                        break
        out.append((art, b, key, subj))
    return out


def build() -> dict:
    import catalog as _cat
    try:
        pmap, order = _principals()
    except Exception:
        pmap, order = {}, []
    items = []
    for art, v in _cat.CATALOG.items():
        brand = (v.get("brand") or "").strip()
        nob = brand.lower() in _NO_BRAND
        items.append((art, "Без бренда" if nob else brand, "" if nob else brand.lower(),
                      (v.get("subject") or "").strip()))
    items = _fill_subjects(items, {a: (v.get("name") or "") for a, v in _cat.CATALOG.items()})
    # бренды без учёта регистра (kuoma / KUOMA) — под самым частым написанием
    spell: dict = {}
    for _, b, key, _s in items:
        spell.setdefault(key, {}).setdefault(b, 0)
        spell[key][b] += 1
    spell = {k: max(v, key=v.get) for k, v in spell.items()}
    subjects: dict = {}
    models: dict = {}
    for art, _b, key, subj in items:
        subjects.setdefault(key, set()).add(subj)
        mk = (key, model_key(art))
        models[mk] = models.get(mk, 0) + 1
    count = {}
    for _, _b, key, _s in items:
        count[key] = count.get(key, 0) + 1
    # уровень «модель» — у бренда, где есть хоть одна модель из нескольких
    # артикулов; тогда строкой модели сворачиваются все артикулы бренда, даже
    # одиночные (иначе одни сворачиваются, другие нет). Бренд из одних
    # одиночных моделей (Бизон) — простым списком, без лишнего уровня.
    with_models = {key for (key, _m), n in models.items() if n >= 2}
    paths = {}
    for art, _b, key, subj in items:
        principal = pmap.get(key) or "Без принципала"
        use_subj = count[key] >= SUBJECT_MIN_ARTS and len(subjects[key] - {""}) >= 2
        paths[art.upper()] = [principal, spell[key],
                              (subj or "Прочее") if use_subj else "",
                              model_key(art) if key in with_models else ""]
    order.append("Без принципала")
    # принципал по бренду — фронту на случай артикула не из каталога
    return {"paths": paths, "order": order, "brands": pmap}


# одна и та же модель у WB лежит в разных предметах (Wool01: кофе — «Свитеры»,
# бежевый — «Джемперы»), поэтому показываем их одной категорией
_CATEGORY_MERGE = {"свитеры": "Свитеры и джемперы", "джемперы": "Свитеры и джемперы"}


def by_category() -> dict:
    """Кабинет с одним брендом: категория → артикулы, только для юнитки."""
    import catalog as _cat
    paths = {}
    for art, v in _cat.CATALOG.items():
        subj = (v.get("subject") or "").strip() or "Прочее"
        paths[art.upper()] = [_CATEGORY_MERGE.get(subj.lower(), subj), "", "", ""]
    return {"paths": paths or None, "order": [], "brands": {}, "only": "unit", "other": "Прочее"}
