"""Article catalog: names, brands, groups + WB/Ozon/YM ID → internal article mapping."""

# ─── ID → INTERNAL ARTICLE ───────────────────────────────────────────────────
# wb_id (nmId as str) → article
WB_ID_TO_ART: dict[str, str] = {
    "566351548": "AL-01",
    "566395659": "AL-02",
    "566412004": "AL-03",
    "566446031": "AL-04",
    "554734405": "AL-05",
    "566452615": "AL-06",
    "566457199": "AL-07",
    "243269748": "BMN-0002",
    "320006270": "BMN-0004",
    "320006271": "BMN-0006",
    "243269751": "BMN-0008",
    "243269745": "BMN-0013",
    "243269746": "BMN-0028",
    "243269743": "BMN-0035",
    "243269755": "BMN-0036",
    "320029558": "BMN-0058",
    "243280313": "BMN-0069",
    "243280312": "BMN-0070",
    "320006275": "BMN-0106",
    "320006276": "BMN-0109",
    "320006274": "BMN-0110",
    "304476545": "BMN-0111",
    "243276730": "BMN-0112",
    "243276729": "BMN-0113",
    "304476544": "BMN-0114",
    "320006277": "BMN-0115",
    "320006269": "BMN-0116",
    "438924700": "ST-01",
    "438952353": "ST-02",
    "438958894": "ST-03",
    "438937810": "ST-04",
    "438944459": "ST-05",
    "438964592": "ST-06",
    "438969508": "ST-07",
    "1503595696": "ST-14",
    "2294272134": "ST-08",
    "2294272135": "ST-09",
    "2294272136": "ST-10",
}

# ozon_sku (product id as str) → article
OZON_ID_TO_ART: dict[str, str] = {
    "3169680379":  "AL-01",
    "3169699328":  "AL-02",
    "3169703140":  "AL-03",
    "3169707074":  "AL-04",
    "3169716564":  "AL-05",
    "3169710914":  "AL-06",
    "3169703459":  "AL-07",
    "1624630670":  "BMN-0002",
    "1848830255":  "BMN-0004",
    "1848831667":  "BMN-0006",
    "1624624952":  "BMN-0008",
    "1624630769":  "BMN-0013",
    "1624630926":  "BMN-0028",
    "1624621026":  "BMN-0035",
    "1624619390":  "BMN-0036",
    "1848847275":  "BMN-0058",
    "1793182454":  "BMN-0117",
    "1793188145":  "BMN-0120",
    "1793182475":  "BMN-0118",
    "1793182500":  "BMN-0121",
    "1793181743":  "BMN-0119",
    "1624690737":  "BMN-0069",
    "1624689108":  "BMN-0070",
    "1848830327":  "BMN-0106",
    "1848829826":  "BMN-0109",
    "1848829843":  "BMN-0110",
    "1793181724":  "BMN-0111",
    "1624712987":  "BMN-0112",
    "1624670212":  "BMN-0113",
    "1793191393":  "BMN-0114",
    "1848830411":  "BMN-0115",
    "1848831568":  "BMN-0116",
    "2288246098":  "ST-01",
    "2288246125":  "ST-02",
    "2288246256":  "ST-03",
    "2288246179":  "ST-04",
    "2288246198":  "ST-05",
    "2288246035":  "ST-06",
    "2288262060":  "ST-07",
    "5733437516":  "ST-14",
    "6398905648":  "ST-08",
    "6398908449":  "ST-09",
    "6398907987":  "ST-10",
}

# ym_sku (offer_id as str) → article
YM_ID_TO_ART: dict[str, str] = {
    "5150820276":   "AL-01",
    "5150825041":   "AL-02",
    "5150785305":   "AL-03",
    "5150793551":   "AL-04",
    "5151089527":   "AL-05",
    "5150809495":   "AL-06",
    "5150796957":   "AL-07",
    "5151111803":   "BMN-0002",
    "100616820450": "BMN-0004",
    "5151111806":   "BMN-0006",
    "5151111804":   "BMN-0008",
    "5489624297":   "BMN-0013",
    "5150752395":   "BMN-0028",
    "5150796985":   "BMN-0035",
    "5150796983":   "BMN-0036",
    "5151096002":   "BMN-0058",
    "5151090038":   "BMN-0117",
    "5151090032":   "BMN-0120",
    "5151090037":   "BMN-0118",
    "5151090031":   "BMN-0121",
    "5151090039":   "BMN-0119",
    "5151100414":   "BMN-0069",
    "5151100415":   "BMN-0070",
    "5151111805":   "BMN-0106",
    "5151111807":   "BMN-0109",
    "5150797363":   "BMN-0110",
    "5151090036":   "BMN-0111",
    "5151090035":   "BMN-0112",
    "5151090034":   "BMN-0113",
    "5151090033":   "BMN-0114",
    "5150757940":   "BMN-0115",
    "5150841969":   "BMN-0116",
    "5150778682":   "ST-01",
    "5150778683":   "ST-02",
    "5150781387":   "ST-03",
    "5150778771":   "ST-04",
    "5150793394":   "ST-05",
    "5150781386":   "ST-06",
    "5150837458":   "ST-07",
}

# ─── ARTICLE CATALOG ─────────────────────────────────────────────────────────
CATALOG: dict[str, dict[str, str]] = {
    "AL-01": {"name": "Очищающий гель",               "brand": "Aloe",          "group": "Cклейка крема AL"},
    "AL-02": {"name": "Гидрофильное масло",            "brand": "Aloe",          "group": "Cклейка крема AL"},
    "AL-03": {"name": "Мицеллярная вода",              "brand": "Aloe",          "group": "Cклейка крема AL"},
    "AL-04": {"name": "Тонер для лица",                "brand": "Aloe",          "group": "Cклейка крема AL"},
    "AL-05": {"name": "Сыворотка",                     "brand": "Aloe",          "group": "Cклейка крема AL"},
    "AL-06": {"name": "Крем увлажняющий",              "brand": "Aloe",          "group": "Cклейка крема AL"},
    "AL-07": {"name": "Крем ночной",                   "brand": "Aloe",          "group": "Cклейка крема AL"},
    "BMN-0002": {"name": "Universal 200 мл",           "brand": "Джага",         "group": "Склейка лубрики джага"},
    "BMN-0004": {"name": "Safe sex 200 мл",            "brand": "Джага",         "group": "Склейка лубрики джага"},
    "BMN-0006": {"name": "Hot sex 200 мл",             "brand": "Джага",         "group": "Склейка лубрики джага"},
    "BMN-0008": {"name": "Anal 200 мл",                "brand": "Джага",         "group": "Склейка лубрики джага"},
    "BMN-0013": {"name": "SEX FIST 200 мл",            "brand": "Джага",         "group": "Склейка фисты"},
    "BMN-0028": {"name": "SEX FIST 500 мл",            "brand": "Джага",         "group": "Склейка фисты"},
    "BMN-0035": {"name": "FIST MINT 500 мл",           "brand": "Джага",         "group": "Склейка фисты"},
    "BMN-0036": {"name": "FIST MINT 200 мл",           "brand": "Джага",         "group": "Склейка фисты"},
    "BMN-0055": {"name": "Cool sex 200 мл",            "brand": "Джага",         "group": "Склейка лубрики джага"},
    "BMN-0058": {"name": "Очищающий спрей",            "brand": "Джага",         "group": ""},
    "BMN-0069": {"name": "Аромасвеча Искушение",       "brand": "Джага",         "group": "Склейка свечи"},
    "BMN-0070": {"name": "Аромасвеча Клубника",        "brand": "Джага",         "group": "Склейка свечи"},
    "BMN-0106": {"name": "Hybrid 200 мл",              "brand": "Джага",         "group": "Склейка лубрики джага"},
    "BMN-0109": {"name": "Разогревающий hybrid 200 мл","brand": "Джага",         "group": "Склейка лубрики джага"},
    "BMN-0110": {"name": "Спрей ваниль",               "brand": "Джага",         "group": "Склейка спреи"},
    "BMN-0111": {"name": "Масло Тайны востока",        "brand": "Джага",         "group": "Склейка масло"},
    "BMN-0112": {"name": "Масло Искушение",            "brand": "Джага",         "group": "Склейка масло"},
    "BMN-0113": {"name": "Масло Клубника со сливками", "brand": "Джага",         "group": "Склейка масло"},
    "BMN-0114": {"name": "Масло Янтарное утро",        "brand": "Джага",         "group": "Склейка масло"},
    "BMN-0115": {"name": "Спрей клубника",             "brand": "Джага",         "group": "Склейка спреи"},
    "BMN-0116": {"name": "Спрей бабл гам",             "brand": "Джага",         "group": "Склейка спреи"},
    "BMN-0117": {"name": "Масло Вишня",                "brand": "Джага",         "group": "Склейка масло"},
    "BMN-0118": {"name": "Масло Баунти",               "brand": "Джага",         "group": "Склейка масло"},
    "BMN-0119": {"name": "Масло Энергетик",            "brand": "Джага",         "group": "Склейка масло"},
    "BMN-0120": {"name": "Масло Абсент",               "brand": "Джага",         "group": "Склейка масло"},
    "BMN-0121": {"name": "Масло Японское вино",        "brand": "Джага",         "group": "Склейка масло"},
    "ST-01": {"name": "pH4 с лактобактериями",         "brand": "Satisfucktion", "group": "Склейка лубрики ST"},
    "ST-02": {"name": "С перцем фиолетовый",           "brand": "Satisfucktion", "group": "Склейка лубрики ST"},
    "ST-03": {"name": "Анал синий",                    "brand": "Satisfucktion", "group": "Склейка лубрики ST"},
    "ST-04": {"name": "Табак-ваниль зеленый",          "brand": "Satisfucktion", "group": "Склейка лубрики ST"},
    "ST-05": {"name": "С гиалуроновой кислотой",       "brand": "Satisfucktion", "group": "Склейка лубрики ST"},
    "ST-06": {"name": "С маслом кокоса оранжевый",     "brand": "Satisfucktion", "group": "Склейка лубрики ST"},
    "ST-07": {"name": "Для фистинга",                  "brand": "Satisfucktion", "group": "Склейка лубрики ST"},
    "ST-14": {"name": "Для фистинга 200 мл",           "brand": "Satisfucktion", "group": "Склейка лубрики ST"},
    "ST-08": {"name": "Спрей 15 мл клубника",          "brand": "Satisfucktion", "group": "Склейка спреи"},
    "ST-09": {"name": "Спрей 15 мл ваниль-карамель",   "brand": "Satisfucktion", "group": "Склейка спреи"},
    "ST-10": {"name": "Спрей 15 мл бабл гам",          "brand": "Satisfucktion", "group": "Склейка спреи"},
    "ST-11": {"name": "Juicy Fruit 300 мл",            "brand": "Satisfucktion", "group": "Склейка Juicy Fruit"},
    "ST-12": {"name": "Juicy Fruit 300 мл вишня",      "brand": "Satisfucktion", "group": "Склейка Juicy Fruit"},
    "ST-13": {"name": "Juicy Fruit 300 мл",            "brand": "Satisfucktion", "group": "Склейка Juicy Fruit"},
    "NST-11": {"name": "Набор «Ночная сказка»",        "brand": "Satisfucktion", "group": ""},
    "NA-01": {"name": "Набор уходовой косметики ALOE", "brand": "Aloe",          "group": "Наборы AL"},
    "NA-02": {"name": "Набор уходовой косметики ALOE", "brand": "Aloe",          "group": "Наборы AL"},
}

BRAND_ORDER = ["Джага", "Satisfucktion", "Aloe"]

# YM may use different offer_ids for the same product — legacy aliases
SKU_ALIASES: dict[str, str] = {
    "ALOE-02":       "AL-03",
    "AL-03,ALOE-02": "AL-03",
}


# ── Кабинет «Фабрика красоты»: подменяем каталог целиком ────────────────────
from config import CABINET as _CABINET
if _CABINET == "fk":
    import catalog_fk as _fk
    WB_ID_TO_ART = _fk.WB_ID_TO_ART
    OZON_ID_TO_ART = _fk.OZON_ID_TO_ART
    YM_ID_TO_ART = {}
    CATALOG = _fk.CATALOG
    BRAND_ORDER = _fk.BRAND_ORDER
    SKU_ALIASES = {}
elif _CABINET != "biomed":
    # новые кабинеты (Технолюкс, Аврора…): каталог собирается из карточек
    # площадок — catalog_auto.py; до первой загрузки — пустой
    WB_ID_TO_ART = {}
    OZON_ID_TO_ART = {}
    YM_ID_TO_ART = {}
    CATALOG = {}
    BRAND_ORDER = []
    SKU_ALIASES = {}


def _norm(s) -> str:
    """Normalize an id/article: strip surrounding whitespace."""
    return str(s).strip()


# ── Самообучение связок nmId → артикул ──────────────────────────────────────
# Новый API остатков WB отдаёт только nmId; связку с артикулом продавца
# выучиваем из заказов/продаж (там есть оба поля) и храним в БД.
_LEARNED_WB: dict[str, str] = {}
_learned_loaded = False


def _load_learned():
    global _learned_loaded
    if _learned_loaded:
        return
    _learned_loaded = True
    try:
        import db
        db.execute("CREATE TABLE IF NOT EXISTS sku_map "
                   "(mp TEXT, ext_id TEXT, art TEXT, PRIMARY KEY (mp, ext_id))")
        for mp, ext, art in db.fetchall("SELECT mp, ext_id, art FROM sku_map"):
            if mp == "wb":
                _LEARNED_WB[str(ext)] = art
    except Exception:
        pass


def learn_wb(rows) -> None:
    """Выучивает nmId→артикул из строк заказов/продаж WB (nmId + supplierArticle)."""
    _load_learned()
    new: dict[str, str] = {}
    for r in rows or []:
        nm = _norm(r.get("nmId") or "")
        art = _norm(r.get("supplierArticle") or "")
        if not nm or not art or art.isdigit() or nm in WB_ID_TO_ART:
            continue
        c = canon(art)
        if _LEARNED_WB.get(nm) != c:
            new[nm] = c
    if not new:
        return
    _LEARNED_WB.update(new)
    try:
        import db
        db.executemany(
            "INSERT INTO sku_map (mp, ext_id, art) VALUES ('wb', ?, ?) "
            "ON CONFLICT (mp, ext_id) DO UPDATE SET art = excluded.art",
            list(new.items()))
    except Exception:
        pass


def resolve_wb(nm_id) -> str:
    """WB nmId (int or str) → internal article."""
    s = _norm(nm_id)
    hit = WB_ID_TO_ART.get(s)
    if hit:
        return hit
    _load_learned()
    return _LEARNED_WB.get(s) or SKU_ALIASES.get(s, s)


def resolve_ozon(sku) -> str:
    """Ozon product id/sku → internal article."""
    s = _norm(sku)
    return OZON_ID_TO_ART.get(s, SKU_ALIASES.get(s, s))


def resolve_ym(offer_id) -> str:
    """YM offer_id → internal article."""
    s = _norm(offer_id)
    return YM_ID_TO_ART.get(s, SKU_ALIASES.get(s, s))


# индекс без учёта регистра: WB отдаёт артикулы продавца в нижнем регистре
# («нкр-01», «al-01») — без этого товары проваливаются в «Прочее»
_CATALOG_UP = {k.upper(): v for k, v in CATALOG.items()}
_ALIASES_UP = {k.upper(): v for k, v in SKU_ALIASES.items()}


def canon(article) -> str:
    """Каноничный артикул (регистр как в каталоге)."""
    a = _norm(article)
    a = SKU_ALIASES.get(a, _ALIASES_UP.get(a.upper(), a))
    if a in CATALOG:
        return a
    up = a.upper()
    for k in CATALOG:
        if k.upper() == up:
            return k
    return a


# растёт при каждой заливке каталога (catalog_auto._apply) — кеши, где
# зашиты бренд/название/ссылка, сверяют её и пересчитываются
CATALOG_VER = 0


def lookup(article: str) -> dict[str, str]:
    """Return {name, brand, group} from CATALOG or fallback (без учёта регистра)."""
    a = _norm(article)
    a = SKU_ALIASES.get(a, _ALIASES_UP.get(a.upper(), a))
    hit = CATALOG.get(a) or _CATALOG_UP.get(a.upper())
    return hit if hit else {"name": a, "brand": "Прочее", "group": ""}
