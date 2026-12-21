// ═══ РНП — рука на пульсе ═══════════════════════════════════════════════════
// Блок на артикул (или бренд): строки-метрики в группах, колонки — Итого,
// динамика и дни. Подсвечиваются только аномалии: отклонение от медианы
// 14 предыдущих дней (±15% мягко, ±30% сильно), цвет — по смыслу метрики.
// Бэкенд: /api/tools/rnp → backend/rnp.py (данные из накопленных таблиц БД).

const RNP = {
  period: +(localStorage.getItem('rnp_period') || 14),
  mp: localStorage.getItem('rnp_mp') || 'all',
  group: localStorage.getItem('rnp_group') || 'tree', sort: 'rev', q: '', offset: 0, limit: 30,
  tax: +(localStorage.getItem('rnp_tax') || 0),
  newestFirst: localStorage.getItem('rnp_order2') === 'desc',   // по умолчанию даты слева направо
  principal: localStorage.getItem('rnp_principal') || '',
  open: new Set(['__total__']), data: null, items: [], loading: false,
  tOpen: new Set(), kids: {},   // дерево групп: раскрытые узлы и их дети (по id узла)
};
// режим, который реально отдаёт сервер: поиск и кабинеты без принципалов — плоский список
const _rnpGroup = () => RNP.group === 'tree' && (RNP.q || (RNP.data && !(RNP.data.meta || {}).principals)) ? 'sku' : RNP.group;
const _rnpIsAgg = it => it.kind === 'node' || ['brand', 'principal'].includes(_rnpGroup());

// dir: +1 рост — хорошо, -1 рост — плохо, 0 — нейтрально
const RNP_ROWS = [
  { g: 'Деньги', rows: [
    { k: 'profit', l: 'Прогноз. прибыль', u: '₽', dir: 1, f: 'rub', agg: 'sum', est: 1 },
    { k: 'margin', l: 'Прогноз. маржа', u: '%', dir: 1, f: 'pct', agg: 'ratio', num: 'profit', den: 'sold_r', est: 1 },
    { k: 'profit_u', l: 'Прибыль на 1 шт', u: '₽', dir: 1, f: 'rub', agg: 'ratio1', num: 'profit', den: 'sold_q', est: 1 },
  ]},
  { g: 'Спрос', rows: [
    { k: 'ord_q', l: 'Заказы', u: 'шт', dir: 1, f: 'int', agg: 'sum' },
    { k: 'ord_r', l: 'Заказы', u: '₽', dir: 1, f: 'rub', agg: 'sum' },
    { k: 'opens', l: 'Переходы в карточку', u: 'WB', dir: 1, f: 'int', agg: 'sum' },
    { k: 'carts', l: 'Добавления в корзину', u: 'WB', dir: 1, f: 'int', agg: 'sum' },
    { k: 'cr_cart', l: 'Конверсия в корзину', u: '%', dir: 1, f: 'pct', agg: 'ratio', num: 'carts', den: 'opens' },
    { k: 'cr_ord', l: 'Конверсия в заказ', u: '%', dir: 1, f: 'pct', agg: 'ratio', num: 'fun_ord', den: 'carts' },
  ]},
  { g: 'Цена', rows: [
    { k: 'avgp', l: 'Средняя цена заказа', u: '₽', dir: 0, f: 'rub', agg: 'ratio1', num: 'ord_r', den: 'ord_q', hint: 'Сколько в среднем платит покупатель: заказы ₽ / шт (после СПП)' },
    { k: 'price', l: 'Цена продавца', u: 'WB', dir: 0, f: 'rub', agg: 'avg' },
  ]},
  { g: 'Реклама', rows: [
    { k: 'ads', l: 'Расход на рекламу', u: '₽', dir: -1, f: 'rub', agg: 'sum' },
    { k: 'drr', l: 'ДРР от заказов', u: '%', dir: -1, f: 'pct', agg: 'ratio', num: 'ads', den: 'ord_r' },
    { k: 'ads_clicks', l: 'Клики по рекламе', u: 'WB', dir: 1, f: 'int', agg: 'sum' },
    { k: 'ads_orders', l: 'Заказы с рекламы', u: 'WB', dir: 1, f: 'int', agg: 'sum' },
  ]},
  { g: 'Запасы', rows: [
    { k: 'stock', l: 'Остаток на складах МП', u: 'шт', dir: 0, f: 'int', agg: 'last' },
    { k: 'to_client', l: 'В пути к клиенту', u: 'шт', dir: 0, f: 'int', agg: 'last' },
    { k: 'cover', l: 'Хватит на', u: 'дн', dir: 0, f: 'int', agg: 'last', hint: 'Остаток / средние заказы в день за 7 дней' },
  ]},
  { g: 'Репутация', rows: [
    { k: 'rating', l: 'Рейтинг', u: '★', dir: 1, f: 'r2', agg: 'last' },
    { k: 'rev_new', l: 'Новые отзывы', u: 'шт', dir: 0, f: 'int', agg: 'sum' },
    { k: 'reviews', l: 'Отзывов всего', u: 'шт', dir: 0, f: 'int', agg: 'last' },
  ]},
];

function _rnpFmt(v, f, full) {
  if (v === null || v === undefined || !isFinite(v)) return '<span class="rnp-na">—</span>';
  if (f === 'pct') return (v * 100).toFixed(Math.abs(v) < 0.1 ? 1 : 0).replace('.', ',') + '%';
  if (f === 'r2') return v.toFixed(2).replace('.', ',');
  const a = Math.abs(v), s = v < 0 ? '−' : '';
  if (!full && a >= 1e6) return s + (a / 1e6).toFixed(a >= 1e7 ? 1 : 2).replace('.', ',') + '<small> млн</small>';
  if (!full && a >= 1e4) return s + (a / 1e3).toFixed(a >= 1e5 ? 0 : 1).replace('.', ',') + '<small> тыс</small>';
  return s + Math.round(a).toLocaleString('ru-RU');
}

// ряд метрики по дням (полная длина: база + период)
function _rnpSeries(S, r) {
  const n = (S.ord_q || []).length;
  const v = i => (S[r.k] || [])[i];
  if (r.k === 'rev_new') {
    const rv = S.reviews || [];
    return Array.from({ length: n }, (_, i) => (i && rv[i] !== null && rv[i - 1] !== null && rv[i] !== undefined) ? Math.max(0, rv[i] - rv[i - 1]) : null);
  }
  if (r.k === 'cover') {
    return Array.from({ length: n }, (_, i) => {
      const st = S.stock ? S.stock[i] : null;
      if (st === null || st === undefined) return null;
      let s = 0, c = 0;
      for (let j = Math.max(0, i - 6); j <= i; j++) { s += S.ord_q[j] || 0; c++; }
      const per = s / c;
      return per > 0 ? st / per : (st > 0 ? 999 : 0);
    });
  }
  if (r.num) return Array.from({ length: n }, (_, i) => {
    const d = S[r.den] ? S[r.den][i] : 0, x = S[r.num] ? S[r.num][i] : 0;
    return d ? x / d : null;
  });
  return Array.from({ length: n }, (_, i) => { const x = v(i); return x === undefined ? null : x; });
}

function _rnpTotal(S, r, ser, from) {
  const part = ser.slice(from);
  const sum = k => (S[k] || []).slice(from).reduce((a, b) => a + (b || 0), 0);
  if (r.agg === 'sum') return part.reduce((a, b) => a + (b || 0), 0);
  if (r.agg === 'ratio' || r.agg === 'ratio1') { const d = sum(r.den); return d ? sum(r.num) / d : null; }
  if (r.agg === 'avg') { const xs = part.filter(x => x !== null); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; }
  for (let i = part.length - 1; i >= 0; i--) if (part[i] !== null) return part[i];
  return null;
}

// подсветка аномалии: сравнение с медианой 14 предыдущих дней
function _rnpCls(r, ser, i) {
  if (!r.dir || ser[i] === null) return '';
  const base = ser.slice(Math.max(0, i - 14), i).filter(x => x !== null).sort((a, b) => a - b);
  if (base.length < 5) return '';
  const med = base[Math.floor(base.length / 2)];
  const small = r.f === 'pct' ? Math.abs(med) < 0.005 : Math.abs(med) < (r.f === 'int' ? 5 : 500);
  if (small || !med) return '';
  const dev = (ser[i] - med) / Math.abs(med);
  const a = Math.abs(dev);
  if (a < 0.15) return '';
  const good = (dev > 0) === (r.dir > 0);
  return (good ? 'rnp-up' : 'rnp-dn') + (a >= 0.3 ? '2' : '1');
}

function _rnpSpark(vals, w = 76, h = 22) {
  const xs = vals.map(v => (v === null || !isFinite(v)) ? null : v);
  const ok = xs.filter(v => v !== null);
  if (ok.length < 2) return '';
  const mn = Math.min(...ok), mx = Math.max(...ok), sp = mx - mn || 1;
  let d = '', last = null;
  xs.forEach((v, i) => {
    if (v === null) return;
    const x = (i / (xs.length - 1)) * (w - 4) + 2, y = h - 3 - ((v - mn) / sp) * (h - 6);
    d += (d ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
    last = [x, y];
  });
  return `<svg class="rnp-spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><path d="${d}"/>` +
    (last ? `<circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2.2"/>` : '') + '</svg>';
}

function _rnpDelta(cur, prev, dir) {
  if (!prev || cur === null || prev === null) return '';
  const d = (cur - prev) / Math.abs(prev);
  if (!isFinite(d) || Math.abs(d) < 0.02) return '<span class="rnp-dl rnp-dl0">≈</span>';
  const good = dir === 0 ? null : (d > 0) === (dir > 0);
  const cls = good === null ? 'rnp-dl0' : good ? 'rnp-dlg' : 'rnp-dlb';
  return `<span class="rnp-dl ${cls}">${d > 0 ? '▲' : '▼'} ${Math.abs(d * 100).toFixed(0)}%</span>`;
}

const _rnpDayFmt = d => { const [y, m, dd] = d.split('-'); return `${dd}.${m}`; };
const _RNP_WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

async function loadRnp(refresh) {
  const wrap = document.getElementById('rnpWrap');
  if (!wrap) return;
  if (!refresh && RNP.data && RNP.items.length) { renderRnp(); return; }
  RNP.loading = true;
  if (!RNP.items.length) wrap.innerHTML = `<div class="rnp-empty"><span class="spinner-border spinner-border-sm"></span>
    Собираем РНП из накопленных данных: заказы, воронка, реклама, остатки… Первый раз — до 30 секунд.</div>`;
  try {
    const d = await fetchJSON('/api/tools/rnp?' + _rnpQS({ offset: RNP.offset, limit: RNP.limit, path: '[]' }), 120000);
    if (d.error) throw new Error(d.error);
    if (!RNP.offset) { RNP.kids = {}; RNP.tOpen = new Set(); }
    RNP.data = d;
    RNP.items = RNP.offset ? RNP.items.concat(d.items) : d.items;
    renderRnp();
  } catch (e) {
    wrap.innerHTML = `<div class="rnp-empty rnp-err">Не удалось собрать РНП: ${esc(String(e.message || e))}
      <button class="btn btn-sm btn-outline-secondary ms-2" onclick="loadRnp(true)">Повторить</button></div>`;
  } finally { RNP.loading = false; }
}

function _rnpQS(extra) {
  return new URLSearchParams({ period: RNP.period, mp: RNP.mp, group: RNP.group, sort: RNP.sort,
    q: RNP.q, tax: RNP.tax / 100, principal: RNP.principal, ...extra });
}

// узел дерева: раскрыть/свернуть подгруппы (дети грузятся по запросу)
async function rnpNode(id, more) {
  const it = _rnpFind(id);
  if (!it) return;
  if (!more && RNP.tOpen.has(id)) { RNP.tOpen.delete(id); renderRnp(); return; }
  RNP.tOpen.add(id);
  const k = RNP.kids[id];
  if (k && !more) { renderRnp(); return; }
  if (!k) { RNP.kids[id] = { items: [], count: 0, loading: true }; renderRnp(); }
  const cur = RNP.kids[id];
  cur.loading = true;
  try {
    const d = await fetchJSON('/api/tools/rnp?' + _rnpQS({ path: JSON.stringify(it.path), offset: cur.items.length, limit: 60 }), 120000);
    if (d.error) throw new Error(d.error);
    cur.items = cur.items.concat(d.items); cur.count = d.count; cur.err = '';
  } catch (e) { cur.err = String(e.message || e); }
  cur.loading = false;
  renderRnp();
}
function _rnpFind(id) {
  const walk = list => { for (const x of list) { if (x.sku === id) return x; const k = RNP.kids[x.sku]; const r = k && walk(k.items); if (r) return r; } return null; };
  return walk(RNP.items);
}
function _rnpTree(list, d, depth) {
  return list.map(it => {
    let h = _rnpBlock(it, d, false, depth);
    if (it.kind !== 'node' || !RNP.tOpen.has(it.sku)) return h;
    const k = RNP.kids[it.sku] || { items: [], count: 0, loading: true };
    h += _rnpTree(k.items, d, depth + 1);
    const pad = `style="margin-left:${(depth + 1) * 22}px"`;
    if (k.loading) h += `<div class="rnp-tmore" ${pad}><span class="spinner-border spinner-border-sm"></span> загружаем…</div>`;
    else if (k.err) h += `<div class="rnp-tmore rnp-err" ${pad}>${esc(k.err)}</div>`;
    else if (k.items.length < k.count) h += `<button class="rnp-tmore" ${pad} data-id="${esc(it.sku)}" onclick="rnpNode(this.dataset.id, true)">Показать ещё · ${k.count - k.items.length}</button>`;
    return h;
  }).join('');
}

function rnpSet(k, v) {
  RNP[k] = v; RNP.offset = 0;
  if (['period', 'mp', 'tax', 'principal', 'group'].includes(k)) localStorage.setItem('rnp_' + k, v);
  loadRnp(true);
}
function rnpOrder() { RNP.newestFirst = !RNP.newestFirst; localStorage.setItem('rnp_order2', RNP.newestFirst ? 'desc' : 'asc'); renderRnp(); }
// хронология слева направо: прокручиваем таблицы к последнему дню
function _rnpScrollEnd() {
  if (RNP.newestFirst) return;
  document.querySelectorAll('#rnpWrap .rnp-scroll').forEach(el => { if (!el.dataset.s) { el.scrollLeft = el.scrollWidth; el.dataset.s = 1; } });
}
function rnpToggle(id) { RNP.open.has(id) ? RNP.open.delete(id) : RNP.open.add(id); renderRnp(); }
function rnpMore() { RNP.offset = RNP.items.length; loadRnp(true); }
let _rnpQT;
function rnpSearch(v) { clearTimeout(_rnpQT); _rnpQT = setTimeout(() => rnpSet('q', v.trim()), 350); }

function _rnpSeg(k, opts) {
  return `<div class="rnp-seg">${opts.map(([v, l]) =>
    `<button class="${String(RNP[k]) === String(v) ? 'on' : ''}" onclick="rnpSet('${k}', ${typeof v === 'number' ? v : `'${v}'`})">${l}</button>`).join('')}</div>`;
}

function renderRnp() {
  const wrap = document.getElementById('rnpWrap');
  const d = RNP.data;
  if (!wrap || !d) return;
  const m = d.meta || {};
  const mps = (typeof _cab !== 'undefined' && _cab && _cab.marketplaces) || [];
  const hasOz = mps.includes('OZON');
  const chips = [];
  chips.push(m.cogs_share >= 90 ? `<span class="rnp-chip ok">Себестоимость у ${m.cogs_share}% выручки</span>`
    : `<span class="rnp-chip warn" title="Без себестоимости прибыль считается до закупки">Себестоимость у ${m.cogs_share}% выручки — прибыль у остальных без закупки</span>`);
  if (!m.unit_wb && !m.unit_ozon) chips.push('<span class="rnp-chip warn">Юнит-экономика ещё собирается — прогноз прибыли появится позже</span>');
  chips.push(m.ads_daily ? '<span class="rnp-chip ok">Реклама WB по дням</span>' : '<span class="rnp-chip">Реклама по дням собирается</span>');
  chips.push(m.stock_days ? `<span class="rnp-chip">Остатки копятся: ${m.stock_days} дн.</span>` : '<span class="rnp-chip">История остатков начнётся с сегодняшнего снимка</span>');
  if (m.bo_avg) chips.push(`<span class="rnp-chip" title="Выкуп по заказам 15–50 дней назад">Выкуп WB ${Math.round(m.bo_avg * 100)}%</span>`);
  if (m.oz_bo_avg) chips.push(`<span class="rnp-chip">Выкуп Ozon ${Math.round(m.oz_bo_avg * 100)}%</span>`);
  if (!RNP.tax) chips.push(`<span class="rnp-chip warn">Налог не учтён</span>`);

  const head = `<div class="rnp-bar">
    <div class="rnp-title"><h5>РНП</h5><span>рука на пульсе</span></div>
    ${hasOz ? _rnpSeg('mp', [['all', 'Все'], ['WB', 'WB'], ['Ozon', 'Ozon']]) : ''}
    ${_rnpSeg('period', [[7, '7 дн'], [14, '14 дн'], [30, '30 дн']])}
    ${_rnpSeg('group', (m.principals ? [['tree', 'Группы']] : []).concat([['sku', 'Артикулы'], ['brand', 'Бренды']]).concat(m.principals ? [['principal', 'Принципалы']] : []))}
    ${m.principals ? `<select class="rnp-sel" onchange="rnpSet('principal', this.value)" title="Принципал или свои бренды">
      <option value="">Все принципалы</option>${m.principals.map(p => `<option ${RNP.principal === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>` : ''}
    <select class="rnp-sel" onchange="rnpSet('sort', this.value)">
      ${[['rev', 'Сначала крупные'], ['profit', 'Сначала убыточные'], ['-profit', 'Сначала прибыльные'], ['ads', 'Больше рекламы']]
        .map(([v, l]) => `<option value="${v}" ${RNP.sort === v ? 'selected' : ''}>${l}</option>`).join('')}
    </select>
    <input class="rnp-search" placeholder="Артикул, название, nmId…" value="${esc(RNP.q)}" oninput="rnpSearch(this.value)">
    <label class="rnp-tax" title="Ставка налога от выручки (УСН 6%, НДС и т. п.) — для прогноза прибыли">Налог
      <input type="number" min="0" max="50" step="0.5" value="${RNP.tax}" onchange="rnpSet('tax', +this.value || 0)">%</label>
    <button class="rnp-ico" title="Порядок дат" onclick="rnpOrder()"><i class="bi bi-arrow-left-right"></i></button>
    <button class="rnp-ico" title="Обновить" onclick="loadRnp(true)"><i class="bi bi-arrow-clockwise"></i></button>
  </div>
  <div class="rnp-chips">${chips.join('')}<span class="rnp-legend"><i class="rnp-up2"></i>лучше обычного <i class="rnp-dn2"></i>хуже обычного <span class="rnp-est">≈</span> прогноз до финотчёта</span></div>`;

  const g = _rnpGroup();
  const blocks = [_rnpBlock(d.total, d, true)].concat(g === 'tree' ? [_rnpTree(RNP.items, d, 0)] : RNP.items.map(it => _rnpBlock(it, d, false)));
  const more = RNP.items.length < d.count
    ? `<button class="rnp-more" onclick="rnpMore()">Показать ещё · ${d.count - RNP.items.length}</button>` : '';
  wrap.innerHTML = head + blocks.join('') + more +
    `<div class="rnp-foot">${g === 'tree' ? 'Групп верхнего уровня: ' + d.count + '. Группировка как в остальных отчётах: принципал → бренд → вид товара → модель → артикулы.' : (g === 'brand' ? 'Брендов' : g === 'principal' ? 'Групп' : 'Артикулов') + ': ' + d.count + '.'} Данные: заказы и воронка WB, заказы Ozon, реклама WB, цены и рейтинг — из накопленной истории кабинета, обновление каждые 3 часа.</div>`;
  _rnpScrollEnd();
}

function _rnpBlock(it, d, isTotal, depth = 0) {
  const id = it.sku;
  const agg = !isTotal && _rnpIsAgg(it), node = it.kind === 'node';
  const S = it.series || {};
  const from = d.show_from, days = d.days, n = days.length, P = n - from;
  const open = RNP.open.has(id);
  const ser = k => _rnpSeries(S, RNP_ROWS.flatMap(g => g.rows).find(r => r.k === k));
  const sumR = (a, f, t) => a.slice(f, t).reduce((x, y) => x + (y || 0), 0);
  const ordR = S.ord_r || [], prof = S.profit || [];
  const cur = sumR(ordR, from, n), prev = P <= from ? sumR(ordR, from - P, from) : null;
  const pCur = sumR(prof, from, n), pPrev = P <= from ? sumR(prof, from - P, from) : null;
  const soldR = sumR(S.sold_r || [], from, n);
  const ads = sumR(S.ads || [], from, n);
  const cov = ser('cover'), lastCov = cov.slice(from).filter(x => x !== null).pop();
  const covTxt = lastCov === undefined ? '—' : lastCov >= 999 ? '∞' : Math.round(lastCov) + ' дн';
  const covCls = lastCov === undefined ? '' : lastCov < 7 ? 'bad' : lastCov < 14 ? 'warn' : '';
  const photo = it.nm && !isTotal && !(node && it.lvl === 0) && _rnpGroup() !== 'principal' ? `<img src="${wbPhotoUrl(it.nm)}" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'rnp-ph'}))">`
    : `<div class="rnp-ph">${isTotal ? '<i class="bi bi-grid-3x3-gap"></i>' : ''}</div>`;
  const mpb = (it.mps || []).map(p => `<span class="rnp-mp rnp-mp-${p.toLowerCase()}">${p}</span>`).join('');
  const sub = isTotal ? (RNP.principal ? esc(RNP.principal) : 'все товары кабинета') : agg ? `${it.count || ''} ${_rnpArts(it.count)}` :
    [it.name !== it.sku ? esc(it.name) : '', it.nm ? 'nm ' + it.nm : '', it.brand ? esc(it.brand) : '', it.principal && it.principal !== it.brand ? esc(it.principal) : ''].filter(Boolean).join(' · ');
  const nocost = !isTotal && !agg && !it.cogs;
  const kpi = (l, v, extra = '', cls = '') => `<div class="rnp-k ${cls}"><span>${l}</span><b>${v}</b>${extra}</div>`;
  const kOpen = node && RNP.tOpen.has(id);
  const header = `<div class="rnp-bh" onclick="${node ? 'rnpNode' : 'rnpToggle'}(this.parentNode.dataset.id)">
    ${depth ? `<span class="rnp-ind" style="width:${depth * 22}px"></span>` : ''}<i class="bi bi-chevron-${(node ? kOpen : open) ? 'down' : 'right'} rnp-chev"></i>${photo}
    <div class="rnp-name"><b>${esc(isTotal || node ? it.name : it.sku)}</b>${node ? `<span class="rnp-lvl">${esc(it.level || '')}</span>` : ''}${mpb}<div>${sub}</div></div>
    <div class="rnp-kpis">
      ${kpi('Заказы', _rnpFmt(cur, 'rub') + ' ₽', _rnpDelta(cur, prev, 1))}
      ${kpi(nocost ? 'До закупки ≈' : 'Прибыль ≈', soldR ? _rnpFmt(pCur, 'rub') + ' ₽' : '—', soldR ? _rnpDelta(pCur, pPrev, 1) : '', (soldR && pCur < 0 ? 'bad' : '') + (nocost ? ' dim' : ''))}
      ${kpi(nocost ? 'Маржа до закупки' : 'Маржа ≈', soldR ? _rnpFmt(pCur / soldR, 'pct') : '—', '', (soldR && pCur / soldR < 0 ? 'bad' : '') + (nocost ? ' dim' : ''))}
      ${kpi('ДРР', cur && (d.meta || {}).ads_daily ? _rnpFmt(ads / cur, 'pct') : '—')}
      ${kpi('Запас', covTxt, '', covCls)}
      <div class="rnp-k rnp-k-sp">${_rnpSpark(ordR.slice(from))}</div>
      ${node ? `<button class="rnp-days ${open ? 'on' : ''}" title="Таблица по дням для всей группы" onclick="event.stopPropagation();rnpToggle(this.closest('.rnp-block').dataset.id)"><i class="bi bi-table"></i> По дням</button>` : _rnpGroup() === 'tree' && !isTotal ? '<span class="rnp-days rnp-days-ph"><i class="bi bi-table"></i> По дням</span>' : ''}
    </div></div>`;
  const cls = 'rnp-block' + (node ? ' rnp-node rnp-node' + it.lvl : '') + (depth ? ' rnp-sub' : '');
  const attrs = `class="${cls}${open ? ' open' : ''}" data-id="${esc(id)}"`;
  if (!open) return `<div ${attrs}>${header}</div>`;

  const order = [...Array(P).keys()].map(i => from + i);
  if (RNP.newestFirst) order.reverse();
  const th = order.map(i => {
    const dt = new Date(days[i] + 'T12:00:00');
    const we = dt.getDay() === 0 || dt.getDay() === 6;
    return `<th class="${we ? 'we' : ''}">${_rnpDayFmt(days[i])}<small>${_RNP_WD[dt.getDay()]}</small></th>`;
  }).join('');
  let body = '';
  for (const g of RNP_ROWS) {
    const rows = g.rows.filter(r => {
      if (r.k === 'price') {
        // цена продавца нужна, только если отличается от средней цены заказа
        if (isTotal || agg) return false;
        const a = _rnpSeries(S, { k: 'avgp', num: 'ord_r', den: 'ord_q' }), p = S.price || [];
        return p.some((x, i) => x !== null && a[i] && Math.abs(x - a[i]) / a[i] > 0.01);
      }
      if (['rating', 'reviews', 'rev_new'].includes(r.k)) return !isTotal && !agg && (S.reviews || S.rating || []).some(x => x !== null);
      if (['opens', 'carts', 'cr_cart', 'cr_ord', 'ads_clicks', 'ads_orders'].includes(r.k)) return RNP.mp !== 'Ozon';
      return true;
    });
    if (!rows.length) continue;
    const m = d.meta || {};
    const wait = g.g === 'Реклама' && !m.ads_daily && RNP.mp !== 'Ozon'
      ? 'расход по дням соберётся из статистики WB в течение 12 часов после обновления'
      : g.g === 'Запасы' && !m.stock_days ? 'история остатков копится с 21.12 — снимок каждые 4 часа' : '';
    body += `<tr class="rnp-g"><td colspan="${3 + P}">${g.g}${wait ? `<span class="rnp-wait">${wait}</span>` : ''}</td></tr>`;
    if (wait) continue;
    for (const r of rows) {
      const s = _rnpSeries(S, r);
      const tot = _rnpTotal(S, r, s, from);
      const cells = order.map(i => `<td class="${_rnpCls(r, s, i)}">${_rnpFmt(s[i], r.f)}</td>`).join('');
      const neg = r.k === 'profit' || r.k === 'margin' || r.k === 'profit_u';
      body += `<tr${neg && tot !== null && tot < 0 ? ' class="rnp-neg"' : ''}>
        <td class="rnp-l"${r.hint ? ` title="${esc(r.hint)}"` : ''}>${r.l}<small>${r.u}</small>${r.est ? '<span class="rnp-est">≈</span>' : ''}</td>
        <td class="rnp-t">${_rnpFmt(tot, r.f, true)}</td>
        <td class="rnp-s">${_rnpSpark(s.slice(from), 64, 18)}</td>${cells}</tr>`;
    }
  }
  // затраты на штуку за период (из прогноза) — компактная строка
  const sm = it.sums || {};
  const sq = sm.sold_q || 0;
  const per = k => sq ? _rnpFmt((sm[k] || 0) / sq, 'rub', true) + ' ₽' : '—';
  const unit = sq ? `<div class="rnp-unit"><span>На 1 проданную шт ≈</span>
    <b>${_rnpFmt(sm.sold_r / sq, 'rub', true)} ₽</b> цена →
    удержания МП <b title="Комиссия, логистика, хранение, штрафы — по юнит-экономике артикула">${per('cost_comm')}</b> ·
    себестоимость <b>${sm.cost_cogs ? per('cost_cogs') : '—'}</b> · реклама <b>${per('ads')}</b>${RNP.tax ? ` · налог <b>${per('cost_tax')}</b>` : ''} →
    прибыль <b class="${(sm.profit || 0) < 0 ? 'bad' : ''}">${per('profit')}</b>
    ${it.bo ? `<span class="rnp-bo">выкуп ${Object.entries(it.bo).filter(([, v]) => v !== null && v !== undefined).map(([p, v]) => p + ' ' + Math.round(v * 100) + '%').join(' · ')}</span>` : ''}
    ${!isTotal && !agg && !it.cogs ? '<span class="rnp-chip warn">нет себестоимости</span>' : ''}</div>` : '';
  return `<div ${attrs}>${header}${unit}<div class="rnp-scroll"><table class="rnp-t">
    <thead><tr><th class="rnp-l">Метрика</th><th class="rnp-t">Итого</th><th class="rnp-s">Динамика</th>${th}</tr></thead>
    <tbody>${body}</tbody></table></div></div>`;
}

function _rnpArts(n) {
  const a = n % 10, b = n % 100;
  return a === 1 && b !== 11 ? 'артикул' : a >= 2 && a <= 4 && (b < 12 || b > 14) ? 'артикула' : 'артикулов';
}
