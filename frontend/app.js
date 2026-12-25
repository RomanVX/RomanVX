// кабинет клиента агентства (класс client-ui ставит сервер): своя палитра без зелёного
const _CLIENT_UI = document.documentElement.classList.contains('client-ui');
// своя тема (theme-custom): графики в фирменных цветах кабинета (--brand, --brand-2)
const _TH = (() => { if (!document.documentElement.classList.contains('theme-custom')) return null;
  const cs = getComputedStyle(document.documentElement);
  const b = cs.getPropertyValue('--brand').trim(), b2 = cs.getPropertyValue('--brand-2').trim() || b;
  return b ? { '#059669': b, '#22c55e': b2, '#16a34a': b, '#4ade80': b2 } : null; })();
const _G = c => _TH ? (_TH[c] || c) : _CLIENT_UI ? ({ '#059669': '#6366f1', '#22c55e': '#06b6d4', '#16a34a': '#2563eb', '#4ade80': '#60a5fa' }[c] || c) : c;
'use strict';

// ── Тема (тёмная/светлая) ─────────────────────────────────────────────────────
// Атрибут data-theme ставится ещё в <head> (до отрисовки), здесь только читаем.
// Canvas-графики не понимают CSS-переменные, поэтому для Chart.js — сырые hex,
// подобранные под активную тему. Переключение перерисовывает страницу целиком.
const _THEME = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
const CHART_C = _THEME === 'light'
  ? { tick: '#5b6472', tick2: '#8a93a5', grid: '#e2e5ee', legend: '#3d4454', gridSoft: 'rgba(20,25,45,.08)', pos: _G('#16a34a') }
  : { tick: '#94a3b8', tick2: '#64748b', grid: '#1e2235', legend: '#cbd5e1', gridSoft: 'rgba(255,255,255,.06)', pos: _G('#4ade80') };

function toggleTheme() {
  const next = _THEME === 'light' ? 'dark' : 'light';
  localStorage.setItem('mp_theme', next);
  if (currentTab === 'development') {
    sessionStorage.setItem('mp_nav', JSON.stringify(_navSnapshot()));
  }
  location.reload();   // графики на canvas требуют полной перерисовки с новой палитрой
}

function _initThemeBtn() {
  const btn = document.getElementById('themeBtn');
  if (btn) btn.innerHTML = _THEME === 'light' ? '<i class="bi bi-moon-stars"></i>' : '<i class="bi bi-sun"></i>';
  if (window.Chart) Chart.defaults.color = CHART_C.tick;
}
document.addEventListener('DOMContentLoaded', _initThemeBtn);

const API = '';
let charts = {};
let sortState = {};
const dirty = { salesan: true, stocks: true, reviews: true, finance: true, unit: true, repricer: true, tools: true, toolsoz: true, docs: true, fbs: true, dims: true, promo: true, cardsync: true, growth: true, market: true, feedback: true, rnp: true, pulse: true, reports: true };
let _advertData = [];
let currentTab = 'finance';
let prodAllData = [];

// ── Группировка по брендам + спец-разбивки (фисты / спреи для минета) ──────────
// Дефолты — кабинет Biomed; для других кабинетов переопределяется из /api/cabinet
let BRAND_ORDER = ['Джага', 'Satisfucktion', 'Aloe'];
let SUBGROUPS = [
  { name: 'Фисты',             skus: ['BMN-0013', 'BMN-0028', 'BMN-0035', 'BMN-0036', 'ST-07', 'ST-14'] },
  { name: 'Спреи для минета',  skus: ['BMN-0115', 'BMN-0116', 'BMN-0110'] },
];
let GROUP_ORDER = ['Фисты', 'Aloe', 'Спреи для минета', 'Satisfucktion', 'Джага', 'Прочее'];

// ── Кабинет (мультикабинетность: один деплой = один кабинет) ──────────────────
let _cab = null;   // {id, name, marketplaces, group_order?, other?}

async function loadCabinetInfo() {
  try {
    _cab = await (await fetch('/api/cabinet')).json();
  } catch (e) { return; }
  if (_cab.group_order) GROUP_ORDER = _cab.group_order;
  { const rp = document.getElementById('navRepricer'); if (rp) rp.hidden = _cab.id !== 'biomed'; }   // репрайсер — только Biomed
  if (_me) applyRole();
  if (_cab.brand_order) BRAND_ORDER = _cab.brand_order;
  if (_cab.subgroups) SUBGROUPS = _cab.subgroups;
  // имя кабинета в шапке и на карточке выбора
  const brand = document.getElementById('cabBrandName');
  if (brand) brand.textContent = `${_cab.name} — аналитика`;
  const acc = document.getElementById('accCabName');
  if (acc) acc.innerHTML = `${esc(_cab.name)} <i class="bi bi-chevron-down small"></i>`;
  const cabName = document.getElementById('cabCurrentName');
  if (cabName) cabName.textContent = _cab.name;
  // монограмма текущего кабинета (зелёный квадрат в стиле темы)
  const mono = document.querySelector('#cabBiomed .cab-mono');
  if (mono) mono.textContent = _cab.mono || (_cab.id === 'fk' ? 'ФК' : 'BN');
  // карточка второго кабинета
  const grid = document.querySelector('.mp-cab-grid');
  if (grid && _cab.other && _cab.other.url && !document.getElementById('cabOther')) {
    const div = document.createElement('div');
    div.id = 'cabOther';
    div.className = 'mp-cab-card';
    div.onclick = () => { window.location.href = _cab.other.url.replace(/\/+$/, '') + '/?enter=1'; };
    div.innerHTML = `<div class="cab-mono">${esc(_cab.other.mono || (_cab.id === 'fk' ? 'BN' : 'ФК'))}</div><span>${esc(_cab.other.name)}</span>`;
    grid.appendChild(div);
  }
  applyProfile();
  applyMarketplaces();
  applyNewMenu();
  try { initGlobalBrand(); } catch (e) { console.warn('brand', e); }
  // скрываем площадки, которых нет в кабинете (ЯМ у Фабрики красоты)
  const mps = _cab.marketplaces || [];
  if (!mps.includes('YM')) {
    ['ordMpYM', 'finMpYM', 'unitMpYM'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });
  }
  if (!mps.includes('OZON')) {
    ['ordMpOZON', 'finMpOZON', 'unitMpOZON'].forEach(id => { const el = document.getElementById(id); if (el) el.style.display = 'none'; });
  }
  if (mps.length <= 1) {
    ['ordMpTOTAL', 'finMpTOTAL'].forEach(id => { const el = document.getElementById(id); if (el) el.style.display = 'none'; });
  }
  // отзывы: ИИ-генерация/анализ стиля/автоответ — только при подключённом ИИ,
  // публикация — только с правом записи
  if (!_cab.ai) {
    ['analyzeStyleBtn', 'genBatchBtn', 'batchPlatform', 'autoPassBtn'].forEach(id => {
      const el = document.getElementById(id);
      if (el) { el.disabled = true; el.title = _AI_OFF_TIP; el.style.cursor = 'not-allowed'; el.style.pointerEvents = 'auto'; }
    });
    const st = document.getElementById('autoRevStatus');
    if (st && !st.textContent) st.textContent = '🤖 ИИ-ответы на отзывы подключаются — генерация черновиков и автоответы станут активны после подключения ключа ИИ.';
  }
  // кабинет без WB (ключ ещё не подключён) — прячем WB и открываем Ozon
  if (!mps.includes('WB') && mps.includes('OZON')) {
    ['ordMpWB', 'finMpWB', 'unitMpWB'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });
    _ordersMp = 'OZON'; _financeMp = 'OZON'; _unitMp = 'OZON';
    try { _marginMp = 'OZON'; } catch (e) {}
    [['ordMp', 'OZON'], ['finMp', 'OZON'], ['unitMp', 'OZON']].forEach(([p, m]) => {
      ['WB', 'OZON', 'YM', 'TOTAL'].forEach(k => {
        const el = document.getElementById(p + k);
        if (el) el.classList.toggle('active', k === m);
      });
    });
  }
}
let _cabPromise = null;
document.addEventListener('DOMContentLoaded', () => { _cabPromise = loadCabinetInfo(); });

// экран выбора кабинета — только когда есть из чего выбирать; на своём домене
// клиента (tl./aurora.marketpartners.ru) кабинет один — сразу внутрь
async function showCabinetPick() {
  try { if (_cabPromise) await _cabPromise; } catch (e) {}
  if (_cab && !(_cab.other && _cab.other.url)) { enterCabinet(); return; }
  showOverlay('cabinet');
}

// Выпадающие меню не должны уезжать за край экрана: меню аккаунта
// выровнено вправо, но если шапка перенеслась и кнопка оказалась слева —
// раскрываем его вправо от кнопки.
document.addEventListener('mouseover', e => {
  const item = e.target.closest && e.target.closest('.mp-menu-item');
  if (!item) return;
  const drop = item.querySelector('.mp-menu-drop');
  if (!drop) return;
  drop.style.left = ''; drop.style.right = '';
  requestAnimationFrame(() => {
    const r = drop.getBoundingClientRect();
    if (r.left < 4) { drop.style.left = '0'; drop.style.right = 'auto'; }
    else if (r.right > window.innerWidth - 4) { drop.style.left = 'auto'; drop.style.right = '0'; }
  });
});

// Меню под площадки кабинета (для любого профиля): без Ozon — прячем раздел
// Ozon и Ozon-пункты в «Складе»; склад FBS в Чехове — только у Biomed и ФК.
function applyMarketplaces() {
  if (!_cab) return;
  const mps = _cab.marketplaces || [];
  const hide = el => { if (el) el.style.display = 'none'; };
  if (!mps.includes('OZON')) {
    hide(document.getElementById('navOzon'));
    document.querySelectorAll('#mainMenu a').forEach(el => {
      if ((el.getAttribute('onclick') || '').includes("goNavTool('toolsoz'")) hide(el);
    });
  }
  if (_cab.rnp) {
    // РНП включён (ТЛ, Аврора): первым пунктом «Аналитики», заголовок ведёт в РНП
    const nr = document.getElementById('navRnp'); if (nr) nr.hidden = false;
    const at = document.querySelector('#navAnalytics .mp-menu-title');
    if (at) at.setAttribute('onclick', "goNav('rnp','navAnalytics')");
  }
  if (_cab.truestats) {
    // TrueStats подключён: «Где теряем деньги» — первым пунктом «Аналитики»
    ['navLosses', 'toolLosses'].forEach(id => { const el = document.getElementById(id); if (el) { el.hidden = false; el.style.display = ''; } });
    const at = document.querySelector('#navAnalytics .mp-menu-title');
    if (at) at.setAttribute('onclick', "goNavTool('tools','losses','navAnalytics')");
  }
  if (_cab.plan_only) {
    // «Склад» — одна вкладка: планирование поставок; операционку не показываем
    document.querySelectorAll('#navWarehouse .mp-menu-drop a').forEach(el => { if (el.id !== 'navWbplan') hide(el); });
    const wt = document.querySelector('#navWarehouse .mp-menu-title');
    if (wt) wt.setAttribute('onclick', "goNavTool('tools','wbplan','navWarehouse')");
    hide(document.getElementById('navOps'));
    ['toolClusters', 'toolWhstocks', 'toolGeo'].forEach(id => hide(document.getElementById(id)));
  }
  if (!mps.includes('OZON')) {
    // отзывы: вставка пачкой из Ozon и выбор площадки Ozon
    hide(document.getElementById('pasteFold'));
    document.querySelectorAll('option[value="ozon"], option[value="Ozon"], option[value="OZON"]').forEach(o => o.remove());
  }
  if (!['biomed', 'fk'].includes(_cab.id)) {
    document.querySelectorAll('#mainMenu a').forEach(el => {
      if ((el.getAttribute('onclick') || '').includes("goNav('fbs'")) hide(el);
    });
  }
  document.querySelectorAll('#mainMenu .mp-drop-sep').forEach(sep => {
    let n = sep.nextElementSibling, vis = false;
    while (n && !n.classList.contains('mp-drop-sep')) { if (n.style.display !== 'none') vis = true; n = n.nextElementSibling; }
    if (!vis) sep.style.display = 'none';
  });
}

// Дашборд 2.0: меню по задачам (Пульс · Деньги · Товары · Продвижение · Запасы ·
// Покупатели · Отчёты) — пока для кабинетов с РНП (ТЛ, Аврора). Пункты старого
// меню переносятся как есть (с их скрытием по профилю/площадкам), меняется
// только раздел, к которому они относятся.
const NEW_MENU = [
  { id: 'nsPulse', t: 'Пульс', open: "goNav('pulse','nsPulse')", m: ["'pulse'", "goNav('salesan'"] },
  { id: 'nsMoney', t: 'Деньги', m: ["'losses'", "goNav('finance'", "goNav('unit'", "'margin'", "'newprod'"] },
  { id: 'nsGoods', t: 'Товары', m: ["goNav('rnp'", "'wbfunnel'", "'toolsoz','funnel'", "goNav('market'", "'competitors'", "'visuals'", "'nichecalc'", "goNav('growth'", "goNav('cardsync'"] },
  { id: 'nsPromo', t: 'Продвижение', m: ["'adv'", "'toolsoz','ads'", "'ozpromo'", "'phrases'", "'niche'", "goNav('promo'", "goNav('repricer'"] },
  { id: 'nsStock', t: 'Запасы', m: ["'wbplan'", "goNav('stocks'", "goNav('fbs'", "'clusters'", "'whstocks'", "'geo'", "'slots'", "supply/export"] },
  { id: 'nsBuyers', t: 'Покупатели', m: ["goNav('reviews'", "goFb(", "'prod'"] },
  { id: 'nsReports', t: 'Отчёты', m: ["goNav('reports'"] },
];
const MENU_LABELS = { "'wbfunnel'": 'Воронка WB', "'toolsoz','funnel'": 'Воронка Ozon', "'adv'": 'Реклама WB',
  "'toolsoz','ads'": 'Реклама Ozon (Performance)', "'phrases'": 'Запросы Ozon', "goNav('salesan'": 'Заказы по дням и неделям' };

function applyNewMenu() {
  if (!_cab || !_cab.rnp || document.getElementById('nsPulse')) return;
  const menu = document.getElementById('mainMenu');
  if (!menu) return;
  const links = [...menu.querySelectorAll('.mp-menu-drop a')];
  const seen = new Set();
  const secs = NEW_MENU.map(sec => {
    const item = document.createElement('div');
    item.className = 'mp-menu-item'; item.id = sec.id;
    item.innerHTML = `<button type="button" class="mp-menu-title">${sec.t}</button><div class="mp-menu-drop"></div>`;
    return { sec, item, drop: item.querySelector('.mp-menu-drop') };
  });
  // новые пункты, которых не было в старом меню
  const extra = [
    ['nsPulse', "goNav('pulse','nsPulse')", '<b>Пульс: главное сегодня</b>'],
    ['nsReports', "goNav('reports','nsReports')", '<b>Отчёт клиенту — скачать</b>'],
  ];
  for (const [sid, oc, html] of extra) {
    const a = document.createElement('a'); a.href = '#'; a.innerHTML = html;
    a.setAttribute('onclick', oc + ';return false');
    secs.find(x => x.sec.id === sid).drop.appendChild(a);
    seen.add(oc);
  }
  for (const a of links) {
    const oc = a.getAttribute('onclick') || a.getAttribute('href') || '';
    const key = oc.replace(/'nav[A-Za-z]+'/, '').replace(/\s+/g, '');
    if (seen.has(key) || a.style.display === 'none' || a.hidden) continue;
    const target = secs.find(x => x.sec.m.some(p => oc.includes(p)));
    if (!target) continue;           // служебное (документы, габариты, правила ИИ) — в меню аккаунта
    seen.add(key);
    if (a.getAttribute('onclick')) a.setAttribute('onclick', a.getAttribute('onclick').replace(/'nav[A-Za-z]+'/, `'${target.sec.id}'`));
    const lbl = Object.keys(MENU_LABELS).find(p => oc.includes(p));
    if (lbl) a.innerHTML = MENU_LABELS[lbl];
    if (oc.includes("goNav('rnp'")) a.innerHTML = '<b>РНП — рука на пульсе</b>';
    target.drop.appendChild(a);
  }
  // РНП — первым в «Товарах»
  const goods = secs.find(x => x.sec.id === 'nsGoods').drop;
  const rnpA = [...goods.children].find(a => (a.getAttribute('onclick') || '').includes("'rnp'"));
  if (rnpA) goods.prepend(rnpA);
  // служебные пункты → меню аккаунта
  const acc = document.querySelector('.mp-acc .mp-menu-drop');
  const sep = acc && acc.querySelector('.mp-drop-sep');
  for (const a of links) {
    const oc = a.getAttribute('onclick') || '';
    if (a.parentNode && a.closest('#mainMenu') && !a.closest('[id^="ns"]') &&
        (oc.includes("goNav('docs'") || oc.includes("goNav('dims'") || oc.includes("goFb('r'")) && a.style.display !== 'none' && acc) {
      acc.insertBefore(a, sep);
    }
  }
  // старые разделы убираем, новые ставим; пустые разделы не показываем
  [...menu.children].forEach(ch => { if (ch.id !== 'navDevelopment') ch.remove(); });
  for (const { sec, item, drop } of secs) {
    if (!drop.children.length) continue;
    const first = drop.querySelector('a');
    item.querySelector('.mp-menu-title').setAttribute('onclick', sec.open ||
      (first.getAttribute('onclick') || '').replace(/;\s*return false\s*$/, ''));
    menu.insertBefore(item, document.getElementById('navDevelopment'));
  }
  markNav('nsPulse');
}

// Кабинет клиента агентства (profile = analytics): только аналитические
// разделы, без склада Чехов/FBS, ИИ-инструментов, агента и операционки.
// Изменения в кабинетах площадок сервер в этом режиме и так не выполняет.
function applyProfile() {
  if (!_cab || _cab.profile !== 'analytics') return;
  // заголовок «Wildberries» вёл в Продуктолог (ИИ) — ведём в воронку
  const wbTitle = document.querySelector('#navWB .mp-menu-title');
  if (wbTitle) wbTitle.setAttribute('onclick', "goNavTool('tools','wbfunnel','navWB')");
  const HIDE = ["goNav('fbs'", "'slots'", "'prod'", "'niche'", "'nichecalc'", "'visuals'", "'competitors'", "goNav('cardsync'", "goNav('growth'", "goNav('market'"];
  document.querySelectorAll('#mainMenu a, #mainMenu button').forEach(el => {
    const oc = el.getAttribute('onclick') || '';
    if (_cab.feedback && el.closest('#navFeedback')) return;   // блок «Покупатели» клиенту открыт
    if (HIDE.some(h => oc.includes(h))) el.style.display = 'none';
  });
  const hideItem = id => { const el = document.getElementById(id); if (el) el.style.display = 'none'; };
  if (!_cab.feedback) hideItem('navFeedback');
  hideItem('navOps');
  hideItem('ozSlots');
  // склад/логистику у клиентов агентства не ведём — раздел «Склад» и складские инструменты скрыты
  ['navWarehouse', 'toolClusters', 'toolWhstocks', 'toolGeo', 'ozClusters'].forEach(hideItem);
  const mps = _cab.marketplaces || [];
  if (!mps.includes('OZON')) hideItem('navOzon');
  if (!mps.includes('WB')) {
    hideItem('navWB');
    // WB-инструменты в «Складе» (кластеры, склады, география) — тоже прочь;
    // калькулятор маржи общий, его оставляем
    document.querySelectorAll('#mainMenu a').forEach(el => {
      const oc = el.getAttribute('onclick') || '';
      if (oc.includes("goNavTool('tools',") && !oc.includes("'margin'") && !oc.includes("'newprod'")) el.style.display = 'none';
    });
  }
  // ИИ-кнопки (тратят наш Anthropic API) в кабинете клиента не показываем
  document.querySelectorAll('.mp-ai-link').forEach(el => { el.style.display = 'none'; });
  // разделители, после которых не осталось видимых пунктов, тоже прячем
  document.querySelectorAll('#mainMenu .mp-drop-sep').forEach(sep => {
    let n = sep.nextElementSibling, vis = false;
    while (n && !n.classList.contains('mp-drop-sep')) { if (n.style.display !== 'none') vis = true; n = n.nextElementSibling; }
    if (!vis) sep.style.display = 'none';
  });
}

// Фильтр по артикулу: «174205-91, 20468» — несколько через запятую; ищет
// подстроку в артикуле, nmId/SKU и названии (без учёта регистра)
function _artTerms(q) {
  return String(q || '').toLowerCase().split(/[,;\n]+/).map(t => t.trim()).filter(Boolean);
}
function _artMatch(terms, ...fields) {
  if (!terms.length) return true;
  const hay = fields.map(f => f == null ? '' : String(f)).join(' ').toLowerCase();
  return terms.some(t => hay.includes(t));
}

function articleGroup(r) {
  const sku = r.supplierArticle || r.sku || '';
  for (const sg of SUBGROUPS) if (sg.skus.includes(sku)) return sg.name;
  return BRAND_ORDER.includes(r.brand) ? r.brand : 'Прочее';
}

// ── Дерево группировки (кабинет с принципалами — Технолюкс) ───────────────────
// принципал → бренд → вид товара → модель → артикулы. Пути приходят с сервера
// (/api/group-tree, catalog_tree.py); пустой уровень пропускается. В остальных
// кабинетах TREE пустой и отчёты группируют как раньше (articleGroup).
let TREE = null;               // {paths: {SKU: [принципал, бренд, вид, модель]}, order: [...]}
const _treeOpen = {};          // id узла → раскрыт ли (переопределение умолчания)
const _treeLvl = {};           // id узла → уровень (0 принципал … 3 модель)

async function loadGroupTree() {
  try {
    const d = await (await fetch('/api/group-tree')).json();
    TREE = d && d.paths ? d : null;
  } catch (e) { TREE = null; }
}

// TREE.only — дерево только для одного отчёта («unit»: Краше, категории в юнитке)
function treeOn(where) { return !!TREE && (!TREE.only || TREE.only === where); }

function _treePath(sku, brand) {
  const p = TREE.paths[String(sku || '').toUpperCase()];
  if (p) return p;
  if (TREE.other) return [TREE.other, '', '', ''];
  const b = String(brand || '').trim();
  return [(TREE.brands || {})[b.toLowerCase()] || 'Без принципала', b || 'Без бренда', '', ''];
}

function _treeId(path) {
  let h = 5381;
  for (let i = 0; i < path.length; i++) h = ((h * 33) ^ path.charCodeAt(i)) >>> 0;
  return 't' + h.toString(36);
}

// по умолчанию раскрыты принципалы, бренды и виды; модели свёрнуты
function _treeIsOpen(id) { return id in _treeOpen ? _treeOpen[id] : (_treeLvl[id] ?? 0) < 3; }

// Вставляет атрибуты дерева в каждую <tr> фрагмента; отступ и стрелка — в
// первую ячейку. Свои onclick/скрытие строки группы из отчёта убираются.
function _treeDeco(html, d) {
  let first = true;
  html = html.replace(/<tr\b([^>]*)>/g, (m, attrs) => {
    // скрытие снимаем только с первой строки: подстроки (фразы и т.п.) раскрывает сам отчёт
    if (first) attrs = attrs.replace(/display\s*:\s*none;?/g, '');
    const head = d.head && first;
    if (head) attrs = attrs.replace(/\s(onclick|onkeydown|tabindex|role|aria-expanded)="[^"]*"/g, '');
    let add = ` data-tanc="${d.anc.join(' ')}"` + (d.hidden ? ' hidden' : '');
    if (head) {
      const cls = `tree-h tree-l${d.lvl}`;
      if (/\sclass="/.test(attrs)) attrs = attrs.replace(/\sclass="/, ` class="${cls} `);
      else add += ` class="${cls}"`;
      add += ` data-tid="${d.id}" tabindex="0" role="button" aria-expanded="${d.open}"`
           + ` onclick="treeToggle('${d.id}',this)"`
           + ` onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();treeToggle('${d.id}',this)}"`;
    }
    first = false;
    return `<tr${attrs}${add}>`;
  });
  const pad = `<span class="tree-ind" style="display:inline-block;width:${d.depth * 16}px"></span>`
    + (d.head ? `<span class="tree-arr">${d.open ? '▼' : '▶'}</span>` : '');
  return html.replace(/<td\b[^>]*>/, m => m + pad);
}

// Тело таблицы деревом. items — строки отчёта в нужном порядке (порядок
// моделей/артикулов внутри узла — по первому появлению); o.sku(r), o.brand(r);
// o.group(label, rows, node) → <tr> группы с итогами по rows; o.item(r) → <tr> артикула.
function treeRows(items, o) {
  const root = { ch: [], map: {} };
  items.forEach(r => {
    const path = _treePath(o.sku(r), o.brand ? o.brand(r) : '');
    let n = root, key = '';
    path.forEach((lab, lvl) => {
      if (!lab) return;
      key += '\u0001' + lvl + lab;
      let k = n.map[lab];
      if (!k) {
        k = n.map[lab] = { lab, lvl, id: _treeId(key), ch: [], map: {}, all: [] };
        _treeLvl[k.id] = lvl;
        n.ch.push({ node: k });
      }
      k.all.push(r);
      n = k;
    });
    n.ch.push({ item: r });
  });
  const ord = (list, order) => list.sort((a, b) => {
    const ia = order.indexOf(a.node.lab), ib = order.indexOf(b.node.lab);
    return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
  });
  let html = '';
  const walk = (n, anc, depth, vis) => {
    let ch = n.ch;
    if (ch.length && ch[0].node && ch[0].node.lvl === 0) ch = ord(ch.slice(), TREE.order || []);
    else if (ch.length && ch[0].node && ch[0].node.lvl === 1) ch = ord(ch.slice(), BRAND_ORDER);
    ch.forEach(c => {
      if (c.item) { html += _treeDeco(o.item(c.item), { anc, depth, hidden: !vis }); return; }
      const k = c.node, open = _treeIsOpen(k.id);
      html += _treeDeco(o.group(k.lab, k.all, k), { head: true, id: k.id, lvl: k.lvl, anc, depth, open, hidden: !vis });
      walk(k, anc.concat(k.id), depth + 1, vis && open);
    });
  };
  walk(root, [], 0, true);
  return html;
}

function treeToggle(id, el) {
  _treeOpen[id] = !_treeIsOpen(id);
  el.setAttribute('aria-expanded', _treeOpen[id]);
  const arr = el.querySelector('.tree-arr');
  if (arr) arr.textContent = _treeOpen[id] ? '▼' : '▶';
  const box = el.closest('tbody') || el.closest('table');
  box.querySelectorAll(`tr[data-tanc~="${id}"]`).forEach(tr => {
    tr.hidden = !tr.dataset.tanc.split(' ').every(_treeIsOpen);
  });
}

// Среднее продаж/день по платформам (для сортировки в остатках)
function avgPerDay(r) {
  const vals = [r.wb_per_day, r.oz_per_day, r.ym_per_day].map(v => +v || 0);
  return (vals[0] + vals[1] + vals[2]) / 3;
}

// ── Auth ──────────────────────────────────────────────────────────────────────

let _me = null;   // {login, role} — текущий пользователь (серверная сессия)

function canOpenDevelopment() {
  return _cab?.id === 'biomed' && _me?.role === 'owner';
}

function applyRole() {
  if (!_me) return;
  // менеджеру скрываем пункт Финансы (юнитка остаётся)
  const fin = document.getElementById('navFinance');
  if (fin) fin.style.display = _me.role === 'manager' ? 'none' : '';
  // владельцу — кнопка управления доступами
  const btn = document.getElementById('usersBtn');
  if (btn) btn.style.display = _me.role === 'owner' ? '' : 'none';
  document.getElementById('navDevelopment').hidden = !canOpenDevelopment();
}

function showOverlay(name) {
  document.getElementById('loginOverlay').style.display   = name === 'login'   ? 'flex' : 'none';
  document.getElementById('cabinetOverlay').style.display = name === 'cabinet' ? 'flex' : 'none';
  const showApp = name === 'app';
  document.getElementById('mainNav').style.display     = showApp ? 'flex'  : 'none';
  document.getElementById('mainContent').style.display = showApp ? 'block' : 'none';
}

async function doLogin() {
  const u = document.getElementById('loginUser').value.trim();
  const p = document.getElementById('loginPass').value;
  const err = document.getElementById('loginError');
  err.textContent = '';
  try {
    const r = await fetch('/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: u, password: p }),
    });
    if (!r.ok) {
      const fallback = r.status >= 500 ? 'Сервер временно недоступен — попробуйте через минуту'
                                       : 'Неверный логин или пароль';
      err.textContent = (await r.json().catch(() => ({}))).detail || fallback;
      return;
    }
    _me = await r.json();
    applyRole();
    showCabinetPick();
  } catch (e) {
    err.textContent = 'Сервер недоступен: ' + e.message;
  }
}

async function doLogout() {
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  _me = null;
  localStorage.removeItem('mp_cabinet');
  location.reload();
}

function enterCabinet() {
  localStorage.setItem('mp_cabinet', 'biomed');
  showOverlay('app');
  initDashboard();
}

function changeCabinet() {
  localStorage.removeItem('mp_cabinet');
  showOverlay('cabinet');
}

// ── Date helpers ──────────────────────────────────────────────────────────────

function toISO(d) { return d.toISOString().slice(0, 10); }

function initDates(daysBack = 30) {
  const to = new Date();
  const from = new Date(to);
  from.setDate(from.getDate() - daysBack);
  document.getElementById('dateTo').value   = toISO(to);
  document.getElementById('dateFrom').value = toISO(from);
}

function getDateParams() {
  const fromEl = document.getElementById('dateFrom');
  const toEl   = document.getElementById('dateTo');
  const from = fromEl && fromEl.value;
  const to   = toEl && toEl.value;
  return from && to ? `date_from=${from}&date_to=${to}` : `days=30`;
}

// ── Общий фильтр по бренду: все разделы показывают только товары бренда ──────
function _gbKey() { return 'mp_brand_' + ((_cab && _cab.id) || ''); }
function getGlobalBrand() { try { return localStorage.getItem(_gbKey()) || ''; } catch (e) { return ''; } }
function setGlobalBrand(b) {
  try { b ? localStorage.setItem(_gbKey(), b) : localStorage.removeItem(_gbKey()); } catch (e) {}
  // перезагрузка нужна (все кеши разделов — под старый бренд), но открыть надо
  // тот же раздел/инструмент, а не «Заказы»
  try { sessionStorage.setItem('mp_nav', JSON.stringify(_navSnapshot())); } catch (e) {}
  location.reload();
}
function _navSnapshot() {
  const act = document.querySelector('#mainMenu .mp-menu-item.active');
  return { tab: currentTab, tool: _toolActive, oztool: _ozTool, fb: _fbTab,
           nav: act ? act.id : null, ordMp: _ordersMp, ordMode: _ordersMode };
}
function _navRestore(s) {
  if (s.tab === 'development') {
    goNav('development', 'navDevelopment');
    return;
  }
  if (s.tab === 'tools' && s.tool) {
    dirty.tools = false; switchTab('tools', null); _toolActive = null; setTool(s.tool);
  } else if (s.tab === 'toolsoz' && s.oztool) {
    dirty.toolsoz = false; switchTab('toolsoz', null); _ozTool = null; setOzTool(s.oztool);
  } else if (s.tab === 'feedback') {
    dirty.feedback = false; switchTab('feedback', null); setFb(s.fb || 'q', true);
  } else {
    if (s.tab === 'salesan' && s.ordMp && s.ordMp !== _ordersMp) {
      _ordersMp = s.ordMp;
      ['WB', 'OZON', 'YM', 'TOTAL'].forEach(m => document.getElementById('ordMp' + m)?.classList.toggle('active', m === s.ordMp));
    }
    switchTab(s.tab, s.tab === 'salesan' ? document.querySelector('#mainTabs .nav-link') : null);
    if (s.tab === 'salesan' && s.ordMode && s.ordMode !== _ordersMode) setOrdersMode(s.ordMode);
  }
  if (s.nav) markNav(s.nav);
}
function initGlobalBrand() {
  const sel = document.getElementById('globalBrand');
  const brands = (_cab && (_cab.brand_order || _cab.group_order)) || [];
  if (!sel || !brands.length) return;
  const cur = getGlobalBrand();
  brands.filter(b => b && b !== 'Прочее').forEach(b => { const o = document.createElement('option'); o.value = b; o.textContent = b; sel.appendChild(o); });
  if (cur && !brands.includes(cur)) { const o = document.createElement('option'); o.value = cur; o.textContent = cur; sel.appendChild(o); }
  sel.value = cur;
  sel.style.display = '';
  if (cur) { sel.classList.add('border-primary', 'fw-semibold'); try { _finBrand = cur; } catch (e) {} }
}

function getParams() {
  let p = getDateParams();
  const bEl = document.getElementById('brandFilter');
  const cEl = document.getElementById('catFilter');
  const gb = getGlobalBrand();
  if (gb) p += `&brand=${encodeURIComponent(gb)}`;
  else if (bEl && bEl.value) p += `&brand=${encodeURIComponent(bEl.value)}`;
  if (cEl && cEl.value) p += `&category=${encodeURIComponent(cEl.value)}`;
  return p;
}

// ── Fetch ─────────────────────────────────────────────────────────────────────

async function fetchJSON(path, timeoutMs = 60000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let r;
  try {
    const sep = path.includes('?') ? '&' : '?';
    r = await fetch(`${API}${path}${sep}${getParams()}`, { signal: ctrl.signal });
  } catch (e) {
    clearTimeout(timer);
    if (e.name === 'AbortError') throw new Error('Таймаут запроса (' + Math.round(timeoutMs/1000) + 'с)');
    throw e;
  }
  clearTimeout(timer);
  if (r.status === 401) { showOverlay('login'); throw new Error('Не авторизован'); }
  if (!r.ok) {
    let detail = `${r.status}`;
    try { const body = await r.json(); detail = body.detail || detail; } catch {}
    throw new Error(detail);
  }
  const _d = await r.json();
  if (_d && _d.demo_fill) _demoMark(_d.demo_note);
  return _d;
}

function fmt(n, dec = 0) {
  if (n == null) return '—';
  return Number(n).toLocaleString('ru-RU', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}
function fmtRub(n) { return fmt(n) + ' ₽'; }
function skuName(r) {
  const art = r.supplierArticle || r.nmId;
  return r.subject && r.subject !== art ? `${art} <span class="text-secondary small">${r.subject}</span>` : String(art);
}

// ── Tab switching ─────────────────────────────────────────────────────────────

// Навигация верхнего меню: раздел → вкладка (+ инструмент внутри вкладки)
function markNav(id) {
  document.querySelectorAll('#mainMenu .mp-menu-item').forEach(el =>
    el.classList.toggle('active', el.id === id));
}

function goNav(tab, navId) {
  if (switchTab(tab, null) === false) return;
  if (navId) markNav(navId);
}

function goNavTool(tab, tool, navId) {
  switchTab(tab, null);
  (tab === 'tools' ? setTool : setOzTool)(tool);
  if (navId) markNav(navId);
}

// «Пример данных»: раздел без реальных данных показывает демо (DEMO_FILL)
function _demoMark(note) {
  let el = document.getElementById('demoFillBar');
  if (!el) {
    el = document.createElement('div');
    el.id = 'demoFillBar';
    el.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:1050;max-width:min(760px,94vw);' +
      'background:#fef3c7;color:#78350f;border:1px solid #f59e0b;border-radius:10px;padding:8px 14px;font-size:13px;box-shadow:0 6px 20px rgba(0,0,0,.18)';
    document.body.appendChild(el);
  }
  el.innerHTML = '<b>Пример данных.</b> ' + esc((note || '').replace(/^Пример данных:\s*/, '')) +
    ' <a href="#" style="color:#78350f;margin-left:8px" onclick="this.parentNode.style.display=\'none\';return false">скрыть</a>';
  el.style.display = 'block';
}
function _demoHide() { const el = document.getElementById('demoFillBar'); if (el) el.style.display = 'none'; }

function switchTab(name, linkEl) {
  if (name === 'development' && !canOpenDevelopment()) return false;
  _demoHide();
  document.querySelectorAll('#mainTabs .nav-link').forEach(a => a.classList.remove('active'));
  if (linkEl) linkEl.classList.add('active');
  ['salesan', 'stocks', 'reviews', 'finance', 'unit', 'repricer', 'tools', 'toolsoz', 'docs', 'fbs', 'dims', 'promo', 'cardsync', 'growth', 'market', 'feedback', 'development', 'rnp', 'pulse', 'reports'].forEach(t => {
    const el = document.getElementById('pane-' + t);
    if (el) el.style.display = t === name ? 'block' : 'none';
  });
  currentTab = name;
  const development = name === 'development';
  document.getElementById('mainNav').classList.toggle('development-nav', development);
  document.getElementById('globalBrand').hidden = development;
  document.getElementById('changeCabBtn').classList.toggle('d-none', development);
  document.getElementById('developmentCabinets').hidden = !development;
  if (development) {
    const frame = document.getElementById('developmentOrders');
    if (!frame.hasAttribute('src')) {
      const params = new URLSearchParams({ brand: getGlobalBrand() });
      frame.src = '/development/orders?' + params;
    }
  }
  if (dirty[name]) {
    dirty[name] = false;
    ({ salesan: loadSalesAnalytics, stocks: loadStocks,
       reviews: loadReviews, finance: loadFinance, tools: loadTools, toolsoz: loadOzTool, docs: loadDocs,
       unit: loadUnitEconomics, repricer: () => loadRepricer(), fbs: loadFbs, dims: loadDims, promo: loadPromo, cardsync: loadCardSync, growth: loadGrowth, market: loadMarket, feedback: loadFb, rnp: () => loadRnp(), pulse: () => loadPulse(), reports: () => loadReports() })[name]();
  }
}

function markAllDirty() {
  Object.keys(dirty).forEach(k => dirty[k] = true);
}

function loadAll() {
  document.getElementById('lastUpdated').textContent = 'Загрузка…';
  markAllDirty();
  switchTab(currentTab);
}

// ── Filters ───────────────────────────────────────────────────────────────────

async function loadFilters() {
  try {
    const d = await fetchJSON('/api/dashboard/filters');
    const bSel = document.getElementById('brandFilter');
    const cSel = document.getElementById('catFilter');
    const bVal = bSel.value, cVal = cSel.value;
    bSel.innerHTML = '<option value="">Все бренды</option>' +
      d.brands.map(b => `<option${b === bVal ? ' selected' : ''}>${b}</option>`).join('');
    cSel.innerHTML = '<option value="">Все категории</option>' +
      d.categories.map(c => `<option${c === cVal ? ' selected' : ''}>${c}</option>`).join('');
  } catch (e) { console.warn('filters', e); }
}


function renderCards(cards) {
  const grid = document.getElementById('cardsGrid');
  grid.innerHTML = cards.map(c => {
    const up = c.delta >= 0;
    const colorCls = c.invert ? (up ? 'down' : 'up') : (up ? 'up' : 'down');
    const arrow = up ? '↑' : '↓';
    const valStr  = c.unit === '%' ? fmt(c.value, 1)  + '%' : fmtRub(c.value);
    const prevStr = c.unit === '%' ? fmt(c.prev, 1)   + '%' : fmtRub(c.prev);
    const dAbs = Math.abs(c.delta);
    const deltaStr = c.unit === '%' ? fmt(dAbs, 1) + '%' : fmtRub(dAbs);
    return `<div class="col-6 col-md-4 col-xl-3">
      <div class="metric-card">
        <div class="mc-head">${c.icon} ${c.title}</div>
        <div class="mc-val">${valStr}</div>
        <div class="d-flex justify-content-between align-items-end mt-1 gap-1">
          <span class="mc-prev">${prevStr}</span>
          <span class="mc-delta ${colorCls}">${arrow} ${deltaStr}&nbsp;(${fmt(Math.abs(c.delta_pct), 1)}%)</span>
        </div>
        ${c.secondary ? `<div class="mc-sub">${c.secondary}</div>` : ''}
      </div>
    </div>`;
  }).join('');
}

function renderStructure(rows) {
  const ctx = document.getElementById('structureChart').getContext('2d');
  if (charts.structure) charts.structure.destroy();
  charts.structure = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: rows.map(r => r.label),
      datasets: [{ data: rows.map(r => Math.abs(r.value)), backgroundColor: rows.map(r => r.color), borderRadius: 4 }],
    },
    options: {
      indexAxis: 'y', responsive: true,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: ctx => ' ' + fmtRub(ctx.raw) } },
      },
      scales: {
        x: { ticks: { color: CHART_C.tick2, callback: v => fmt(v) }, grid: { color: CHART_C.grid } },
        y: { ticks: { color: CHART_C.tick, font: { size: 11 } } },
      },
    },
  });
}

function renderTop5(items) {
  const el = document.getElementById('top5List');
  if (!items || !items.length) { el.innerHTML = '<p class="text-secondary text-center py-3">Нет данных</p>'; return; }
  const max = items[0].total_revenue || 1;
  el.innerHTML = items.map((r, i) => {
    const pct  = Math.round(r.total_revenue / max * 100);
    const art  = r.supplierArticle || r.nmId;
    const name = (r.subject || String(art)).slice(0, 24);
    return `<div class="mb-3">
      <div class="d-flex justify-content-between mb-1">
        <span style="font-size:12px;color:var(--val-soft)">${i + 1}. ${name}</span>
        <span style="font-size:12px;color:var(--gold);white-space:nowrap">${fmtRub(r.total_revenue)}</span>
      </div>
      <div class="progress" style="height:4px">
        <div class="progress-bar" style="width:${pct}%;background:#c9a84c"></div>
      </div>
    </div>`;
  }).join('');
}

// ── Sales chart ───────────────────────────────────────────────────────────────

async function loadSalesChart() {
  try {
    const data = await fetchJSON('/api/dashboard/sales-dynamics');
    const ctx = document.getElementById('salesChart').getContext('2d');
    if (charts.sales) charts.sales.destroy();
    charts.sales = new Chart(ctx, {
      data: {
        labels: data.map(r => r.date),
        datasets: [
          {
            type: 'bar', label: 'Выручка ₽', data: data.map(r => r.revenue),
            backgroundColor: 'rgba(201,168,76,0.45)', borderColor: 'rgba(201,168,76,0.9)',
            borderWidth: 1, yAxisID: 'y',
          },
          {
            type: 'line', label: 'Заказы', data: data.map(r => r.orders_count),
            borderColor: '#38bdf8', backgroundColor: 'rgba(56,189,248,0.1)',
            pointRadius: 2, tension: 0.4, yAxisID: 'y1',
          },
          {
            type: 'line', label: 'Продажи, шт', data: data.map(r => r.sales_count),
            borderColor: CHART_C.pos, backgroundColor: 'rgba(74,222,128,0.1)',
            pointRadius: 2, tension: 0.4, borderDash: [4, 3], yAxisID: 'y1',
          },
        ],
      },
      options: {
        responsive: true,
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { labels: { color: CHART_C.tick } } },
        scales: {
          x:  { ticks: { color: CHART_C.tick2, maxRotation: 45 }, grid: { color: CHART_C.grid } },
          y:  { position: 'left',  ticks: { color: CHART_C.tick, callback: v => fmt(v) + ' ₽' }, grid: { color: CHART_C.grid } },
          y1: { position: 'right', ticks: { color: '#38bdf8' }, grid: { drawOnChartArea: false } },
        },
      },
    });
  } catch (e) { console.error('salesChart', e); }
}

// ── Products ──────────────────────────────────────────────────────────────────

async function loadProducts() {
  const tbody = document.getElementById('prodBody');
  tbody.innerHTML = '<tr><td colspan="15" class="text-center text-secondary py-4"><span class="spinner-border spinner-border-sm"></span></td></tr>';
  try {
    prodAllData = await fetchJSON('/api/dashboard/products');
    renderProdTable(prodAllData);
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="15" class="text-danger text-center py-3">Ошибка: ${e.message}</td></tr>`;
  }
}

function abcBadge(v) {
  const cls = { A: 'badge-abc-A', B: 'badge-abc-B', C: 'badge-abc-C' }[v] || '';
  return `<span class="badge ${cls}">${v}</span>`;
}

function prodRowFn(r) {
  const mc = r.margin < 0 ? 'text-danger' : r.margin > 20 ? 'text-success' : '';
  const rc = r.roi < 0 ? 'text-danger' : r.roi > 50 ? 'text-success' : '';
  const bc = r.buyout < 40 ? 'text-danger' : r.buyout > 70 ? 'text-success' : '';
  return `
    <td>${r.supplierArticle || r.nmId}</td>
    <td class="text-truncate" style="max-width:180px" title="${r.subject || ''}">${r.subject || '—'}</td>
    <td>${fmtRub(r.realization)}</td>
    <td>${fmtRub(r.sales_after_spp)}</td>
    <td>${fmtRub(r.for_pay)}</td>
    <td>${fmtRub(r.profit)}</td>
    <td class="${mc}">${fmt(r.margin, 1)}%</td>
    <td class="${rc}">${fmt(r.roi, 1)}%</td>
    <td>${fmt(r.drr, 1)}%</td>
    <td class="${bc}">${fmt(r.buyout, 1)}%</td>
    <td>${fmt(r.orders)}</td>
    <td>${fmt(r.sold)}</td>
    <td>${fmt(r.returns)}</td>
    <td>${abcBadge(r.abc_rev)}</td>
    <td>${abcBadge(r.abc_profit)}</td>`;
}

function renderProdTable(data) {
  const tbody = document.getElementById('prodBody');
  tbody._data  = data;
  tbody._rowFn = prodRowFn;
  tbody.innerHTML = data.length
    ? data.map(r => `<tr>${prodRowFn(r)}</tr>`).join('')
    : '<tr><td colspan="15" class="text-secondary text-center py-3">Нет данных</td></tr>';
  initSortable(document.getElementById('prodTable'));
}

// ── Stocks table ─────────────────────────────────────────────────────────────

let _stocksData = [];
let _stocksSortCol = 'days_to_oos';
let _stocksSortAsc = true;

async function loadRecommendations(forceRefresh = false) {
  const modal = new bootstrap.Modal(document.getElementById('recoModal'));
  const body = document.getElementById('recoModalBody');
  const ts = document.getElementById('recoGeneratedAt');
  body.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border"></span><p class="mt-2 small">Анализирую данные...</p></div>';
  ts.textContent = '';
  modal.show();
  try {
    const url = '/api/dashboard/supply-recommendations' + (forceRefresh ? '?refresh=1' : '');
    if (forceRefresh) await fetchJSON('/api/dashboard/supply-recommendations/invalidate', {method:'POST'}).catch(()=>{});
    const data = await fetchJSON(url);
    // Простое markdown → HTML: **bold**, заголовки, переносы
    const html = (data.text || '')
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
      .replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>')
      .replace(/^#{1,3} (.+)$/gm,'<strong style="font-size:15px">$1</strong>')
      .replace(/\n/g,'<br>');
    body.innerHTML = html;
    ts.textContent = data.generated_at ? `Сформировано: ${data.generated_at}` : '';
  } catch (e) {
    body.innerHTML = `<div class="text-danger">Ошибка: ${e.message}</div>`;
  }
}

async function loadStocks() {
  const wrap = document.getElementById('stocksTableWrap');
  wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border"></span></div>';
  try {
    _stocksData = await fetchJSON('/api/dashboard/stocks_table');
    renderStocksTable();
  } catch (e) {
    wrap.innerHTML = `<div class="text-danger text-center py-3">Ошибка: ${e.message}</div>`;
  }
}

function exportStocksExcel() {
  // сервер отдаёт готовый .xlsx с Content-Disposition: attachment
  window.location.href = `${API}/api/dashboard/stocks_export`;
}

function _stocksSort(col) {
  if (_stocksSortCol === col) {
    _stocksSortAsc = !_stocksSortAsc;
  } else {
    _stocksSortCol = col;
    _stocksSortAsc = (col === 'days_to_oos' || col === 'supplierArticle' || col === 'subject');
  }
  renderStocksTable();
}

function renderStocksTable() {
  const wrap = document.getElementById('stocksTableWrap');
  if (!_stocksData.length) {
    wrap.innerHTML = '<div class="text-secondary text-center py-4">Нет данных</div>';
    return;
  }

  const STATUS_ORD  = { red: 0, yellow: 1, green: 2 };
  const STATUS_ICON = { red: '🔴', yellow: '🟡', green: '🟢' };
  const STATUS_CLS  = { red: 'text-danger fw-bold', yellow: 'text-warning', green: 'text-success' };

  const col = _stocksSortCol;
  const asc = _stocksSortAsc;

  const sorted = [..._stocksData].sort((a, b) => {
    if (col === 'status') {
      const d = STATUS_ORD[a.status] - STATUS_ORD[b.status];
      return asc ? d : -d;
    }
    const av = a[col] ?? '', bv = b[col] ?? '';
    const d = typeof av === 'number' ? av - bv : String(av).localeCompare(String(bv), 'ru');
    return asc ? d : -d;
  });

  // Group by brand — preserve BRAND_ORDER, unknown → "Прочее"
  // Within each group: sort by wb_per_day desc, fallback oz_per_day desc
  const groupMap = {};
  sorted.forEach(r => {
    const g = articleGroup(r);
    (groupMap[g] = groupMap[g] || []).push(r);
  });
  Object.values(groupMap).forEach(rows => {
    rows.sort((a, b) => avgPerDay(b) - avgPerDay(a));
  });
  const orderedGroups = GROUP_ORDER
    .filter(g => groupMap[g])
    .map(g => [g, groupMap[g]]);

  function thSort(c, label, tip) {
    const active = _stocksSortCol === c;
    const arrow  = active ? (_stocksSortAsc ? ' ↑' : ' ↓') : '';
    const t      = tip ? ` title="${tip}"` : '';
    const aria   = active ? (_stocksSortAsc ? 'ascending' : 'descending') : 'none';
    return `<th style="cursor:pointer;white-space:nowrap"${t} tabindex="0" role="button" aria-sort="${aria}"
      onclick="_stocksSort('${c}')"
      onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();_stocksSort('${c}')}">${label}${arrow}</th>`;
  }

  function cell(qty, perDay, days) {
    const st  = days <= 20 ? 'red' : days <= 45 ? 'yellow' : 'green';
    const oos = days >= 999
      ? '<span class="text-secondary">∞</span>'
      : `<span class="${STATUS_CLS[st]}">${days}</span>`;
    const q = qty > 0
      ? `<span style="color:var(--val);font-weight:600">${fmt(qty)}</span>`
      : '<span class="text-secondary">—</span>';
    const v = perDay > 0
      ? `<span style="color:var(--val);font-weight:600">${fmt(perDay, 1)}</span>`
      : '<span class="text-secondary">—</span>';
    return `<td class="text-end" style="border-left:2px solid var(--sep)">${q}</td><td class="text-end">${v}</td><td class="text-end">${oos}</td>`;
  }

  const header = `<thead class="sticky-top">
    <tr style="background:var(--t-row)">
      ${thSort('supplierArticle','Артикул')}
      ${thSort('name','Название')}
      ${thSort('brand','Бренд')}
      <th class="text-center" colspan="3" style="background:var(--mp-wb);color:white;border-left:2px solid var(--sep)">WB</th>
      <th class="text-center" colspan="3" style="background:var(--mp-ozon);color:white;border-left:2px solid var(--sep)">OZON</th>
      <th class="text-center" colspan="3" style="background:var(--mp-ym);color:white;border-left:2px solid var(--sep)">YM</th>
    </tr>
    <tr class="small" style="background:var(--surface-2);color:var(--muted)">
      <th></th><th></th><th></th>
      <th class="text-end" style="border-left:2px solid var(--sep)" title="Остаток WB (quantity)">Ост</th>
      <th class="text-end" title="Продаж/день WB">Пр/д</th>
      <th class="text-end" title="Дней до OOS">Дней</th>
      <th class="text-end" style="border-left:2px solid var(--sep)" title="Остаток Ozon">Ост</th>
      <th class="text-end" title="Продаж/день Ozon">Пр/д</th>
      <th class="text-end" title="Дней до OOS">Дней</th>
      <th class="text-end" style="border-left:2px solid var(--sep)" title="Остаток YM">Ост</th>
      <th class="text-end" title="Продаж/день YM">Пр/д</th>
      <th class="text-end" title="Дней до OOS">Дней</th>
    </tr>
  </thead>`;

  const itemRow = r => `<tr style="font-size:14px">
      <td><code style="color:var(--val-soft)">${r.supplierArticle}</code></td>
      <td style="color:var(--val)">${r.name}</td>
      <td class="text-secondary small">${r.brand}</td>
      ${cell(r.wb_qty, r.wb_per_day, r.wb_days)}
      ${cell(r.oz_qty, r.oz_per_day, r.oz_days)}
      ${cell(r.ym_qty, r.ym_per_day, r.ym_days)}
    </tr>`;
  if (treeOn()) {
    // итог узла: остатки и продажи/день суммой, дни — от суммы
    const sumCell = (rows, mp) => {
      const q = rows.reduce((a, r) => a + (+r[mp + '_qty'] || 0), 0);
      const v = rows.reduce((a, r) => a + (+r[mp + '_per_day'] || 0), 0);
      return cell(q, v, v > 0 ? Math.round(q / v) : 999);
    };
    const body = treeRows(sorted.slice().sort((a, b) => avgPerDay(b) - avgPerDay(a)), {
      sku: r => r.supplierArticle, brand: r => r.brand, item: itemRow,
      group: (lab, rows) => `<tr class="table-secondary"><td colspan="3"><strong>${esc(lab)}</strong>
        <span class="text-secondary small">(${rows.length} арт.)</span></td>
        ${sumCell(rows, 'wb')}${sumCell(rows, 'oz')}${sumCell(rows, 'ym')}</tr>`,
    });
    wrap.innerHTML = `<div class="table-responsive"><table class="table table-sm table-hover align-middle mb-0">
      ${header}<tbody>${body}</tbody></table></div>`;
    return;
  }

  const bodyRows = orderedGroups.map(([grp, rows]) => {
    const grpRow = `<tr class="table-secondary">
      <td colspan="12"><strong>${grp}</strong> <span class="text-secondary small">(${rows.length} арт.)</span></td>
    </tr>`;
    const itemRows = rows.map(itemRow).join('');
    return grpRow + itemRows;
  }).join('');

  wrap.innerHTML = `<div class="table-responsive">
    <table class="table table-sm table-hover align-middle mb-0">
      ${header}
      <tbody>${bodyRows}</tbody>
    </table>
  </div>`;
}

// ── Supplies ──────────────────────────────────────────────────────────────────

async function loadSupplies() {
  const tbody = document.getElementById('supBody');
  tbody.innerHTML = '<tr><td colspan="9" class="text-center text-secondary py-4"><span class="spinner-border spinner-border-sm"></span></td></tr>';
  try {
    const data = await fetchJSON('/api/dashboard/supplies');
    renderSupTable(data);
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="9" class="text-danger text-center py-3">Ошибка: ${e.message}</td></tr>`;
  }
}

function prioBadge(p) {
  return {
    urgent:  '<span class="prio-urgent">🔴 срочно</span>',
    planned: '<span class="prio-planned">🟡 плановый</span>',
    ok:      '<span class="prio-ok">🟢 ок</span>',
  }[p] || p;
}

function supRowFn(r) {
  const need = v => v > 0 ? `<span class="need-badge">${fmt(v)}</span>` : `<span class="text-secondary">0</span>`;
  const covCls = r.coverage_days < 14 ? 'coverage-low' : r.coverage_days < 30 ? 'coverage-med' : 'coverage-ok';
  const cov    = r.coverage_days >= 999 ? '∞' : fmt(r.coverage_days, 1);
  return `
    <td>${r.supplierArticle || r.nmId}</td>
    <td class="text-truncate" style="max-width:200px" title="${r.subject}">${r.subject}</td>
    <td>${fmt(r.stock_qty)}</td>
    <td>${fmt(r.avg_daily_sales, 2)}</td>
    <td class="${covCls}">${cov}</td>
    <td>${need(r.need_30d)}</td>
    <td>${need(r.need_60d)}</td>
    <td>${need(r.need_90d)}</td>
    <td>${prioBadge(r.priority)}</td>`;
}

function renderSupTable(data) {
  const tbody = document.getElementById('supBody');
  tbody._data  = data;
  tbody._rowFn = supRowFn;
  tbody.innerHTML = data.length
    ? data.map(r => `<tr>${supRowFn(r)}</tr>`).join('')
    : '<tr><td colspan="9" class="text-secondary text-center py-3">Нет данных</td></tr>';
  initSortable(document.getElementById('supTable'));
}

// ── Unit economics ────────────────────────────────────────────────────────────

async function loadUnitEc() {
  const tbody = document.getElementById('unitecBody');
  tbody.innerHTML = '<tr><td colspan="16" class="text-center text-secondary py-4"><span class="spinner-border spinner-border-sm"></span></td></tr>';
  try {
    const d = await fetchJSON('/api/dashboard/unit-economics');
    const costBadge = document.getElementById('unitecCostBadge');
    const srcBadge  = document.getElementById('unitecSourceBadge');
    costBadge.textContent = d.costs_loaded
      ? `✓ себестоимость из файла (${d.costs_loaded} арт.)`
      : 'себестоимость не загружена';
    if (d.source === 'report') {
      srcBadge.textContent = 'данные из финотчёта WB';
      srcBadge.style.display = '';
    } else {
      srcBadge.style.display = 'none';
    }
    renderUnitecTable(d.rows);
    loadMonthlyPivot();
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="16" class="text-danger text-center py-3">Ошибка: ${e.message}</td></tr>`;
  }
}

function unitecRowFn(r) {
  // supports both real report rows and estimated rows
  const profit  = r.profit  ?? r.profit_per  ?? 0;
  const margin  = r.margin  ?? 0;
  const roi     = r.roi     ?? 0;
  const pc = profit < 0 ? 'text-danger fw-bold' : profit > 0 ? 'text-success fw-bold' : 'fw-bold';
  const mc = margin < 0 ? 'text-danger' : margin > 20 ? 'text-success' : '';
  const rc = roi < 0 ? 'text-danger' : roi > 50 ? 'text-success' : '';

  // cost source icon
  let costCell;
  if (r.cost_source === 'file') {
    costCell = `${fmtRub(r.cost_per_unit)} <i class="bi bi-file-earmark-check text-success" title="Из файла"></i>`;
  } else if (r.cost_source === 'missing') {
    costCell = `<span class="text-danger">— нет</span>`;
  } else {
    costCell = `${fmtRub(r.cost_per_unit)} <i class="bi bi-calculator text-secondary" title="Оценочно"></i>`;
  }

  const name = r.name || r.subject || '—';
  const qty  = r.sale_qty ?? r.sold ?? 0;
  const buyRub = r.buy_rub ?? 0;

  if (r.buy_rub !== undefined) {
    // Real report row
    return `
      <td>${r.supplierArticle}</td>
      <td class="text-truncate" style="max-width:200px" title="${name}">${name}</td>
      <td>${fmt(qty)}<small class="text-secondary"> (-${fmt(r.return_qty??0)})</small></td>
      <td>${fmtRub(buyRub)}</td>
      <td>${costCell}</td>
      <td>${fmtRub(r.cost_total)}</td>
      <td>${fmtRub(r.logistics)}</td>
      <td>${fmtRub(r.commission)}</td>
      <td>${fmtRub(r.acquiring)}</td>
      <td>${fmtRub(r.storage)}</td>
      <td>${r.penalty ? fmtRub(r.penalty) : '—'}</td>
      <td>${r.deduction ? fmtRub(r.deduction) : '—'}</td>
      <td>${fmtRub(r.tax)}</td>
      <td class="${pc}">${fmtRub(profit)}</td>
      <td class="${mc}">${fmt(margin, 1)}%</td>
      <td class="${rc}">${r.cost_total ? fmt(roi, 1) + '%' : '—'}</td>`;
  } else {
    // Estimated (fallback) row
    return `
      <td>${r.supplierArticle || r.nmId}</td>
      <td class="text-truncate" style="max-width:200px" title="${r.subject||''}">${r.subject||'—'}</td>
      <td>${fmt(r.sold)}</td>
      <td>${fmtRub(r.avg_price)}</td>
      <td>${costCell}</td>
      <td>—</td>
      <td>${fmtRub(r.logistics_per)}</td>
      <td>${fmtRub(r.commission_per)}</td>
      <td>—</td>
      <td>${fmtRub(r.storage_per)}</td>
      <td>—</td>
      <td>—</td>
      <td>${fmtRub(r.tax_per)}</td>
      <td class="${pc}">${fmtRub(r.profit_per)}</td>
      <td class="${mc}">${fmt(margin, 1)}%</td>
      <td class="${rc}">${fmt(roi, 1)}%</td>`;
  }
}

function renderUnitecTable(data) {
  const tbody = document.getElementById('unitecBody');
  tbody._data  = data;
  tbody._rowFn = unitecRowFn;
  tbody.innerHTML = data.length
    ? data.map(r => `<tr>${unitecRowFn(r)}</tr>`).join('')
    : '<tr><td colspan="16" class="text-secondary text-center py-3">Нет данных</td></tr>';
  initSortable(document.getElementById('unitecTable'));
}

async function loadMonthlyPivot() {
  const tbody = document.getElementById('pivotBody');
  if (!tbody) return;
  try {
    const d = await fetchJSON('/api/dashboard/monthly-pivot');
    renderMonthlyPivot(d.rows);
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="14" class="text-danger text-center py-3">Ошибка свода: ${e.message}</td></tr>`;
  }
}

function pivotRowFn(r) {
  const pc = r.profit < 0 ? 'text-danger fw-bold' : 'text-success fw-bold';
  const mc = r.margin < 0 ? 'text-danger' : r.margin > 20 ? 'text-success' : '';
  return `
    <td class="fw-semibold">${r.label}</td>
    <td>${fmt(r.sale_qty)}</td>
    <td class="text-secondary">${fmt(r.return_qty)}</td>
    <td>${fmtRub(r.buy_rub)}</td>
    <td class="text-secondary">${fmtRub(r.logistics)}</td>
    <td class="text-secondary">${fmtRub(r.commission)}</td>
    <td class="text-secondary">${fmtRub(r.acquiring)}</td>
    <td class="text-secondary">${fmtRub(r.storage)}</td>
    <td class="text-secondary">${r.penalty ? fmtRub(r.penalty) : '—'}</td>
    <td class="text-secondary">${r.deduction ? fmtRub(r.deduction) : '—'}</td>
    <td>${fmtRub(r.for_pay)}</td>
    <td class="text-secondary">${fmtRub(r.tax)}</td>
    <td class="${pc}">${fmtRub(r.profit)}</td>
    <td class="${mc}">${fmt(r.margin, 1)}%</td>`;
}

function renderMonthlyPivot(data) {
  const tbody = document.getElementById('pivotBody');
  if (!tbody) return;
  tbody._data  = data;
  tbody._rowFn = pivotRowFn;
  if (!data.length) {
    tbody.innerHTML = '<tr><td colspan="14" class="text-secondary text-center py-3">Нет данных за период</td></tr>';
    return;
  }
  // Add totals row
  const totals = data.reduce((t, r) => {
    ['sale_qty','return_qty','buy_rub','logistics','commission','acquiring',
     'storage','penalty','deduction','for_pay','tax','profit'].forEach(k => t[k] = (t[k]||0) + (r[k]||0));
    return t;
  }, {});
  totals.label = 'ИТОГО';
  totals.margin = totals.buy_rub ? Math.round(totals.profit / totals.buy_rub * 1000) / 10 : 0;

  tbody.innerHTML = data.map(r => `<tr>${pivotRowFn(r)}</tr>`).join('') +
    `<tr class="table-active fw-bold">${pivotRowFn(totals)}</tr>`;
  initSortable(document.getElementById('pivotTable'));
}

// ── Cost file upload ──────────────────────────────────────────────────────────

async function uploadCosts(input) {
  const file = input.files[0];
  if (!file) return;
  const status = document.getElementById('costStatus');
  status.textContent = 'Загрузка…';
  status.style.color = CHART_C.tick;
  const fd = new FormData();
  fd.append('file', file);
  try {
    const r = await fetch('/api/upload/costs', { method: 'POST', body: fd });
    if (!r.ok) {
      const err = await r.json();
      throw new Error(err.detail || r.status);
    }
    const d = await r.json();
    status.textContent = `✓ Загружено ${d.loaded} артикулов`;
    status.style.color = 'var(--pos)';
    // mark unit-ec dirty so it reloads with new costs
    dirty.unitec = true;
    if (currentTab === 'unitec') { dirty.unitec = false; loadUnitEc(); }
  } catch (e) {
    status.textContent = `Ошибка: ${e.message}`;
    status.style.color = 'var(--neg)';
  }
  input.value = '';
}

// ── Продвижение (Advert) ──────────────────────────────────────────────────────

async function loadAdvert() {
  document.getElementById('advertCards').innerHTML =
    '<div class="col-12 text-center text-secondary py-4"><span class="spinner-border"></span></div>';
  document.getElementById('advertBody').innerHTML =
    '<tr><td colspan="13" class="text-center text-secondary py-4"><span class="spinner-border spinner-border-sm"></span></td></tr>';
  try {
    const d = await fetchJSON('/api/advert/campaigns');
    if (d.mock) {
      const hint = d.hint || 'Задайте WB_ADVERT_KEY в переменных окружения Render';
      document.getElementById('advertCards').innerHTML =
        `<div class="col-12 py-3">
          <div class="alert alert-warning mb-0">
            <i class="bi bi-key-fill me-2"></i><strong>Нет ключа для Advert API.</strong><br>
            Для доступа к рекламным кампаниям нужен отдельный токен WB.<br>
            Добавьте переменную <code>WB_ADVERT_KEY</code> в Render → Environment Variables.<br>
            <small class="text-muted">Получить токен: WB личный кабинет → Настройки → Доступ к API → Реклама</small>
          </div>
        </div>`;
      document.getElementById('advertBody').innerHTML =
        '<tr><td colspan="13" class="text-secondary text-center py-3">—</td></tr>';
      return;
    }
    _advertData = d.campaigns || [];
    renderAdvertSummary(_advertData);
    renderAdvertTable(_advertData);
  } catch (e) {
    document.getElementById('advertCards').innerHTML =
      `<div class="col-12 text-danger text-center py-3">Ошибка загрузки: ${e.message}</div>`;
    document.getElementById('advertBody').innerHTML =
      `<tr><td colspan="13" class="text-danger text-center py-3">—</td></tr>`;
  }
}

function renderAdvertSummary(data) {
  const active  = data.filter(c => c.status_code === 7);
  const totViews  = data.reduce((s, c) => s + c.views,  0);
  const totClicks = data.reduce((s, c) => s + c.clicks, 0);
  const totSpend  = data.reduce((s, c) => s + c.spend,  0);
  const totOrders = data.reduce((s, c) => s + c.orders, 0);
  const totRev    = data.reduce((s, c) => s + c.revenue,0);
  const avgCtr    = totViews  ? totClicks / totViews  * 100 : 0;
  const avgCpc    = totClicks ? totSpend  / totClicks        : 0;
  const avgCpo    = totOrders ? totSpend  / totOrders        : 0;
  const avgDrr    = totRev    ? totSpend  / totRev    * 100  : 0;

  const cards = [
    { icon: '📢', title: 'Активных кампаний', value: active.length,  unit: 'шт', prev: data.length,  prevLabel: 'всего' },
    { icon: '👁', title: 'Показы',             value: totViews,       unit: 'шт' },
    { icon: '🖱', title: 'Клики',              value: totClicks,      unit: 'шт' },
    { icon: '📊', title: 'CTR',                value: avgCtr,         unit: '%',  dec: 2 },
    { icon: '💰', title: 'Расход',             value: totSpend,       unit: '₽' },
    { icon: '🛒', title: 'Заказы с рекламы',   value: totOrders,      unit: 'шт' },
    { icon: '📦', title: 'Выручка с рекламы',  value: totRev,         unit: '₽' },
    { icon: '🎯', title: 'ДРР',                value: avgDrr,         unit: '%',  dec: 1 },
    { icon: '💳', title: 'CPC (ср.)',           value: avgCpc,         unit: '₽',  dec: 2 },
    { icon: '📬', title: 'CPO (ср.)',           value: avgCpo,         unit: '₽',  dec: 0 },
  ];

  document.getElementById('advertCards').innerHTML = cards.map(c => {
    const val = c.unit === '₽' ? fmtRub(c.value)
              : c.unit === '%'  ? fmt(c.value, c.dec ?? 1) + '%'
              : fmt(c.value);
    const sub = c.prevLabel ? `<div class="mc-sub">${fmt(c.prev)} ${c.prevLabel}</div>` : '';
    return `<div class="col-6 col-md-4 col-xl-2">
      <div class="metric-card">
        <div class="mc-head">${c.icon} ${c.title}</div>
        <div class="mc-val">${val}</div>
        ${sub}
      </div>
    </div>`;
  }).join('');
}

function advertStatusBadge(status, code) {
  const cls = code === 7 ? 'success' : code === 8 ? 'warning' : code === 9 ? 'secondary' : 'info';
  return `<span class="badge bg-${cls}">${status}</span>`;
}

function advertTypeBadge(type) {
  const cls = type === 'Автокампания' ? 'primary' : type.includes('Поиск') ? 'info' : 'secondary';
  return `<span class="badge bg-${cls} text-dark">${type}</span>`;
}

function advertRowFn(r) {
  const drrCls = r.drr > 20 ? 'text-danger' : r.drr > 10 ? 'text-warning' : r.drr > 0 ? 'text-success' : '';
  return `
    <td class="text-truncate" style="max-width:200px" title="${r.name}">${r.name}</td>
    <td>${advertTypeBadge(r.type)}</td>
    <td>${advertStatusBadge(r.status, r.status_code)}</td>
    <td>${fmt(r.views)}</td>
    <td>${fmt(r.clicks)}</td>
    <td>${fmt(r.ctr, 2)}%</td>
    <td>${fmtRub(r.cpc)}</td>
    <td class="fw-bold">${fmtRub(r.spend)}</td>
    <td>${fmt(r.orders)}</td>
    <td>${fmtRub(r.revenue)}</td>
    <td>${fmt(r.cr, 2)}%</td>
    <td>${r.cpo ? fmtRub(r.cpo) : '—'}</td>
    <td class="${drrCls}">${r.drr ? fmt(r.drr, 1) + '%' : '—'}</td>`;
}

function renderAdvertTable(data) {
  const tbody = document.getElementById('advertBody');
  tbody._data  = data;
  tbody._rowFn = advertRowFn;
  tbody.innerHTML = data.length
    ? data.map(r => `<tr>${advertRowFn(r)}</tr>`).join('')
    : '<tr><td colspan="13" class="text-secondary text-center py-3">Нет рекламных кампаний</td></tr>';
  initSortable(document.getElementById('advertTable'));
}

function filterAdvertTable() {
  const status = document.getElementById('advertStatusFilter').value;
  const type   = document.getElementById('advertTypeFilter').value;
  const q      = document.getElementById('advertSearch').value.trim().toLowerCase();
  const filtered = _advertData.filter(c =>
    (!status || c.status === status) &&
    (!type   || c.type === type) &&
    (!q      || c.name.toLowerCase().includes(q))
  );
  renderAdvertTable(filtered);
}

// ── Table helpers ─────────────────────────────────────────────────────────────

function initSortable(tableEl) {
  if (!tableEl) return;
  tableEl.querySelectorAll('thead th[data-col]').forEach(th => {
    th.style.cursor = 'pointer';
    th.addEventListener('click', () => {
      const col = th.dataset.col;
      const tbody = tableEl.querySelector('tbody');
      if (!tbody || !tbody._data) return;
      const key = tbody.id + col;
      const asc = sortState[key] === false;
      sortState[key] = asc;
      const sorted = [...tbody._data].sort((a, b) => {
        const va = a[col], vb = b[col];
        if (typeof va === 'number') return asc ? va - vb : vb - va;
        return asc ? String(va).localeCompare(String(vb), 'ru') : String(vb).localeCompare(String(va), 'ru');
      });
      tbody._data = sorted;
      tbody.innerHTML = sorted.map(r => `<tr>${tbody._rowFn(r)}</tr>`).join('');
    });
  });
}

// ── Sales Analytics ───────────────────────────────────────────────────────────

let _wsData = null;
// ── Заказы по неделям с разбивкой по SKU ─────────────────────────────────────

let _ordersData = null;
let _ordersMp = 'WB';
let _ordersCompact = false;   // true → показываем только текущую и прошлую неделю

const _MP_COLORS = { WB: '#c026d3', OZON: '#3b82f6', YM: '#b45309', TOTAL: _G('#059669') };
const _MP_LABEL  = { WB: 'WB (Wildberries)', OZON: 'Ozon', YM: 'Яндекс Маркет', TOTAL: 'Все площадки' };

async function loadSalesAnalytics() {
  await loadOrders();
}

function setOrdersMp(mp) {
  _ordersMp = mp;
  ['WB','OZON','YM','TOTAL'].forEach(m => {
    const el = document.getElementById('ordMp' + m);
    if (el) el.classList.toggle('active', m === mp);
  });
  renderOrdersTable();
}

// ── Режим Заказов: День / Неделя / Месяц — одна и та же таблица ─────────────
let _ordersMode = 'week';
let _ordersDataBy = { days: null, month: null };   // данные orders_matrix

function setOrdersMode(mode) {
  _ordersMode = mode;
  [['ordModeDays', 'days'], ['ordModeWeek', 'week'], ['ordModeMonth', 'month']]
    .forEach(([id, m]) => document.getElementById(id)?.classList.toggle('active', m === mode));
  const week = document.getElementById('ordersWeekCard');
  const month = document.getElementById('ordersMonthlyWrap');
  const days = document.getElementById('ordersDailyWrap');
  if (week) week.style.display = '';
  if (month) month.style.display = 'none';
  if (days) days.style.display = 'none';
  if (mode === 'week' || _ordersDataBy[mode]) renderOrdersTable();
  else loadOrdersMatrix(mode);
}

async function loadOrdersMatrix(mode, refresh) {
  const tbl = document.getElementById('ordersTable');
  if ((!_ordersDataBy[mode] || refresh) && tbl)
    tbl.innerHTML = '<tr><td class="text-center text-secondary py-4"><span class="spinner-border spinner-border-sm"></span> Загрузка…</td></tr>';
  try {
    const period = mode === 'days' ? 'day' : 'month';
    _ordersDataBy[mode] = await fetchJSON('/api/dashboard/orders_matrix?period=' + period, 60000);
  } catch (e) {
    if (tbl) tbl.innerHTML = `<tr><td class="text-danger py-3">Ошибка: ${esc(e.message)}</td></tr>`;
    return;
  }
  if (_ordersMode === mode) renderOrdersTable();
}

let _dailyData = null;

async function loadOrdersDaily(refresh) {
  const wrap = document.getElementById('ordersDailyWrap');
  if (!wrap) return;
  if (!_dailyData || refresh) {
    wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border"></span></div>';
    const from = new Date(Date.now() - 30 * 86400e3).toISOString().slice(0, 10);
    try {
      _dailyData = await fetchJSON(`/api/dashboard/sales_history?date_from=${from}`, 60000);
    } catch (e) {
      wrap.innerHTML = `<div class="alert alert-danger">Ошибка: ${esc(e.message)}</div>`;
      return;
    }
  }
  renderOrdersDaily();
}

function renderOrdersDaily() {
  const wrap = document.getElementById('ordersDailyWrap');
  if (!wrap || !_dailyData) return;
  const daily = (_dailyData.daily || []).slice(-30).reverse();   // свежие сверху
  const MPs = [['wb', 'WB', '#c026d3'], ['ozon', 'Ozon', '#3b82f6'], ['ym', 'ЯМ', '#b45309']];
  let html = `<div class="card border-0 bg-card"><div class="card-body p-0"><div class="table-responsive" style="max-height:70vh">
    <table class="table table-sm align-middle mb-0 text-nowrap" style="font-size:.85rem"><thead><tr>
    <th>Дата</th>` +
    MPs.map(([, l, c]) => `<th class="text-end" colspan="2" style="color:${c}">${l}</th>`).join('') +
    `<th class="text-end" colspan="2">Итого</th></tr>
    <tr><th></th>` + Array(4).fill('<th class="text-end text-secondary" style="font-size:.72rem">₽</th><th class="text-end text-secondary" style="font-size:.72rem">шт</th>').join('') +
    `</tr></thead><tbody>`;
  const DOW = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
  // итог за период — строкой в стиле недельной таблицы
  const tot = { rub: 0, qty: 0 };
  const mpTot = {};
  daily.forEach(d => MPs.forEach(([k]) => {
    const r = d[k] || 0, q = d[k + '_qty'] || 0;
    (mpTot[k] = mpTot[k] || { r: 0, q: 0 }).r += r; mpTot[k].q += q;
    tot.rub += r; tot.qty += q;
  }));
  html += `<tr style="background:var(--t-mp-row);font-weight:700">
    <td>Итого ${daily.length} дн.</td>` +
    MPs.map(([k]) => `<td class="text-end">${fmtRub((mpTot[k] || {}).r || 0)}</td>` +
                     `<td class="text-end text-secondary">${(mpTot[k] || {}).q || 0}</td>`).join('') +
    `<td class="text-end">${fmtRub(tot.rub)}</td><td class="text-end">${tot.qty}</td></tr>`;
  daily.forEach(d => {
    const dt = new Date(d.date + 'T00:00:00');
    let trub = 0, tqty = 0;
    let cells = '';
    MPs.forEach(([k]) => {
      const r = d[k] || 0, q = d[k + '_qty'] || 0;
      trub += r; tqty += q;
      cells += `<td class="text-end">${r ? fmtRub(r) : '<span class="text-muted">—</span>'}</td>` +
               `<td class="text-end text-secondary">${q || ''}</td>`;
    });
    const wknd = dt.getDay() === 0 || dt.getDay() === 6;
    html += `<tr${wknd ? ' style="background:var(--brand-soft)"' : ''}>
      <td>${d.date.slice(8, 10)}.${d.date.slice(5, 7)} <span class="text-secondary small">${DOW[dt.getDay()]}</span></td>
      ${cells}<td class="text-end fw-semibold">${fmtRub(trub)}</td><td class="text-end fw-semibold">${tqty}</td></tr>`;
  });
  html += '</tbody></table></div></div></div>';
  wrap.innerHTML = html;
}

async function reloadOrders() {
  await fetch(`${API}/api/dashboard/weekly_orders/invalidate`, { method: 'POST' }).catch(() => {});
  _ordersData = null;
  _ordersDataBy = { days: null, month: null };
  if (_ordersMode === 'week') await loadOrders();
  else { loadOrders(); await loadOrdersMatrix(_ordersMode, true); }
}

async function loadOrders() {
  const tbl = document.getElementById('ordersTable');
  if (tbl) tbl.innerHTML =
    '<tr><td class="text-center text-secondary py-4"><span class="spinner-border spinner-border-sm"></span> Загрузка…</td></tr>';
  try {
    _ordersData = await fetchJSON('/api/dashboard/weekly_orders');
    renderOrdersTable();
  } catch (e) {
    if (tbl) tbl.innerHTML = `<tr><td class="text-danger py-3">Ошибка: ${e.message}</td></tr>`;
  }
}

let _monthlyData = null;

async function loadOrdersMonthly() {
  const wrap = document.getElementById('ordersMonthlyWrap');
  if (!wrap) return;
  renderOrdersMonthly();
}

function renderOrdersMonthly() {
  const wrap = document.getElementById('ordersMonthlyWrap');
  if (!wrap || !_ordersData) return;

  // Считаем месяцы из уже загруженных weekly_orders — без доп. запроса
  // weeks приходят как "27 мая – 2 июн", берём начальную дату из заголовков
  const weeks = _ordersData.weeks || [];
  if (!weeks.length) return;

  // Парсим метки недель в месяц (берём первые 3 символа названия месяца из конца)
  // Формат из бэкенда: "27 мая – 2 июн"  или  "30 июн – 6 июл"
  function weekToMonthKey(label) {
    // Формат бэкенда: "27.05 - 02.06"
    // берём правую часть (конец недели), извлекаем месяц
    const parts = label.split('-');
    const end = (parts[parts.length - 1] || parts[0]).trim();
    // ожидаем "DD.MM"
    const m = end.match(/(\d{2})\.(\d{2})/);
    if (!m) return null;
    const month = parseInt(m[2], 10);  // 1-12
    const now = new Date();
    let year = now.getFullYear();
    // если месяц конца недели впереди текущего — это прошлый год
    if (month > now.getMonth() + 1) year--;
    return `${year}-${String(month).padStart(2,'0')}`;
  }

  const MPs = [
    { key: 'WB',   label: 'WB',   color: '#c026d3' },
    { key: 'OZON', label: 'Ozon', color: '#3b82f6' },
    { key: 'YM',   label: 'ЯМ',   color: '#b45309' },
  ];

  // Собираем по месяцам
  const monthKeys = [];
  const monthMap = {};   // monthKey → index
  weeks.forEach((w, wi) => {
    const mk = weekToMonthKey(w);
    if (!mk) return;
    if (!(mk in monthMap)) { monthMap[mk] = monthKeys.length; monthKeys.push(mk); }
  });
  if (!monthKeys.length) return;

  const nm = monthKeys.length;
  const data = {};
  MPs.forEach(({ key }) => {
    data[key] = { rub: Array(nm).fill(0), qty: Array(nm).fill(0),
                  cancel_rub: Array(nm).fill(0) };
    const block = _ordersData[key];
    if (!block) return;
    (block.skus || []).forEach(s => {
      weeks.forEach((w, wi) => {
        const mk = weekToMonthKey(w);
        if (mk === null || !(mk in monthMap)) return;
        const mi = monthMap[mk];
        data[key].rub[mi]        += s.rub[wi] || 0;
        data[key].qty[mi]        += s.qty[wi] || 0;
        if (s.cancel_rub) data[key].cancel_rub[mi] += s.cancel_rub[wi] || 0;
      });
    });
  });

  // Итого
  data['total'] = { rub: Array(nm).fill(0), qty: Array(nm).fill(0), cancel_rub: Array(nm).fill(0) };
  MPs.forEach(({ key }) => {
    data[key].rub.forEach((v,i) => { data['total'].rub[i] += v; });
    data[key].cancel_rub.forEach((v,i) => { data['total'].cancel_rub[i] += v; });
  });

  const RU_MONTH_NAMES = ['Янв','Фев','Мар','Апр','Май','Июн','Июл','Авг','Сен','Окт','Ноя','Дек'];
  const monthLabels = monthKeys.map(mk => {
    const [y, m] = mk.split('-');
    return RU_MONTH_NAMES[parseInt(m)-1] + ' ' + y.slice(2);
  });

  const allMPs = [...MPs, { key: 'total', label: 'Итого', color: _G('#059669') }];

  let html = `<div class="card border-0 bg-card mt-2">
    <div class="card-header bg-transparent border-0 py-2 d-flex align-items-center gap-2">
      <span class="fw-semibold small">📅 По месяцам</span>
    </div>
    <div class="card-body p-0"><div class="table-responsive">
    <table class="table table-sm align-middle mb-0 text-nowrap" style="font-size:0.8rem">
    <thead><tr>
      <th style="min-width:80px;position:sticky;left:0;background:var(--t-sticky)">Площадка</th>`;
  monthLabels.forEach(m => { html += `<th class="text-end" style="${_WEEK_SEP}">${m}</th>`; });
  html += `</tr></thead><tbody>`;

  allMPs.forEach(({ key, label, color }) => {
    const d = data[key];
    if (!d) return;
    const isTotal = key === 'total';
    const bg = isTotal ? 'background:var(--chip-bg);color:var(--chip-ink);' : '';
    const stickyBg = isTotal ? 'var(--chip-bg)' : 'var(--t-sticky)';
    html += `<tr>`;
    html += `<td class="fw-semibold" style="${bg}position:sticky;left:0;background:${stickyBg}">` +
            `<span style="color:${color}">${label}</span></td>`;
    d.rub.forEach((v, i) => {
      const pct = v > 0 ? Math.round((v - d.cancel_rub[i]) / v * 100) : null;
      const buyoutHtml = pct !== null && pct < 100
        ? `<div style="font-size:0.6rem;color:var(--pos-strong);line-height:1.1">✓${pct}%</div>` : '';
      html += `<td class="text-end" style="${_WEEK_SEP}${bg}">${v ? fmtRub(v) : '<span class="text-muted">—</span>'}${buyoutHtml}</td>`;
    });
    html += `</tr>`;
  });

  html += `</tbody></table></div></div></div>`;
  wrap.innerHTML = html;
}

async function loadSalesAnalysis(refresh = false) {
  const modal = new bootstrap.Modal(document.getElementById('salesAnalysisModal'));
  const body = document.getElementById('salesAnalysisBody');
  const at = document.getElementById('salesAnalysisAt');
  body.innerHTML = '<div class="text-center py-4"><span class="spinner-border"></span></div>';
  modal.show();
  try {
    const url = '/api/dashboard/sales_analysis' + (refresh ? '?refresh=true' : '');
    const d = await fetchJSON(url);
    body.textContent = d.text;
    if (at) at.textContent = d.generated_at || '';
  } catch (e) {
    body.innerHTML = `<div class="text-danger">Ошибка: ${e.message}</div>`;
  }
}

// стрелка динамики week-over-week (как в остатках): ▲ рост / ▼ падение
// индекс колонки текущего (незаконченного) периода — по ней динамику не красим:
// 3 дня недели против 7 дней прошлой дают ложное «▼50%»
let _ordPartialIdx = -1;
function _ordCalcPartial(weeks) {
  _ordPartialIdx = -1;
  const n = (weeks || []).length;
  if (!n) return;
  const last = String(weeks[n - 1] || '');
  if (_ordersMode !== 'week') { _ordPartialIdx = n - 1; return; }
  const m = last.match(/(\d{1,2})\.(\d{1,2})\s*$/);
  if (!m) return;
  const now = new Date();
  const end = new Date(now.getFullYear(), +m[2] - 1, +m[1], 23, 59, 59);
  if (end - now > 30 * 864e5) end.setFullYear(end.getFullYear() - 1);
  if (end >= now) _ordPartialIdx = n - 1;
}
function _dynArrow(cur, prev, i) {
  if (i !== undefined && i === _ordPartialIdx)
    return `<span class="text-secondary" style="font-size:0.66rem;margin-left:3px" title="Период ещё не закончился — сравнивать с полным прошлым рано">· идёт</span>`;
  if (!prev || !cur) return '';
  const diff = cur - prev;
  if (Math.abs(diff) < 0.005 * Math.max(cur, prev)) return '';  // <0.5% — без стрелки
  const pct = Math.round(Math.abs(diff) / prev * 100);
  if (diff > 0) return `<span style="color:var(--pos);font-size:0.68rem;margin-left:3px">▲${pct}%</span>`;
  return `<span style="color:var(--neg);font-size:0.68rem;margin-left:3px">▼${pct}%</span>`;
}

const _WEEK_SEP = 'border-left:2px solid var(--sep-strong);';   // вертикальная линия между неделями

// ячейка ₽ с динамикой относительно предыдущей недели
function _rubCell(arr, i, cls, extra = '') {
  const v = arr[i];
  const st = `white-space:nowrap;${extra}`;
  if (!v) return `<td class="text-end ${cls}" style="${st}"><span class="text-muted">—</span></td>`;
  const prev = i > 0 ? arr[i - 1] : 0;
  return `<td class="text-end ${cls}" style="${st}">${fmtRub(v)}${_dynArrow(v, prev, i)}</td>`;
}

function _qtyCell(v, cls, extra = '') {
  return `<td class="text-end ${cls}" style="${extra}">${v ? fmt(v) : '<span class="text-muted">—</span>'}</td>`;
}

// индексы недель для показа: все, либо только прошлая+текущая
function _visWeeks(n) {
  if (_ordersCompact) return [n - 2, n - 1].filter(i => i >= 0);
  return Array.from({ length: n }, (_, i) => i);
}

function toggleFinMonth(grpId) {
  const rows = document.querySelectorAll(`.fin-week-${grpId}`);
  const arr  = document.getElementById('arr-' + grpId);
  const expanded = arr && arr.textContent === '▼';
  rows.forEach(r => { r.style.display = expanded ? 'none' : ''; });
  if (arr) arr.textContent = expanded ? '▶' : '▼';
}

function toggleGrpRows(grpId) {
  const rows = document.querySelectorAll(`[data-grp="${grpId}"]`);
  const arr  = document.getElementById('arr-' + grpId);
  const expanded = arr && arr.textContent === '▼';
  rows.forEach(r => { r.style.display = expanded ? 'none' : ''; });
  if (arr) {
    arr.textContent = expanded ? '▶' : '▼';
    arr.closest('tr')?.setAttribute('aria-expanded', String(!expanded));
  }
}

function toggleOrdersCompact() {
  _ordersCompact = !_ordersCompact;
  const b = document.getElementById('ordCompactBtn');
  if (b) b.innerHTML = _ordersCompact
    ? '<i class="bi bi-arrows-angle-expand"></i> Все недели'
    : '<i class="bi bi-arrows-angle-contract"></i> Текущая + прошлая';
  renderOrdersTable();
}

// цвета групп для бубликов (совпадают с GROUP_ORDER)
const _GROUP_COLORS = {
  // Biomed
  'Фисты':            '#ef4444',
  'Aloe':             _G('#22c55e'),
  'Спреи для минета': '#f59e0b',
  'Satisfucktion':    '#ec4899',
  'Джага':            '#8b5cf6',
  // Фабрика красоты
  'Крема':            '#0ea5e9',
  'Сыворотки':        '#a855f7',
  'Прочее':           CHART_C.tick2,
};
// запасная палитра для любых незнакомых групп (в любом кабинете) —
// стабильный цвет по имени, чтобы не сваливались все в серый
const _GROUP_PALETTE = ['#0ea5e9', '#a855f7', '#f59e0b', _G('#22c55e'), '#ec4899',
                        '#8b5cf6', '#ef4444', '#14b8a6', '#eab308', '#6366f1'];
function _groupColor(g) {
  if (_GROUP_COLORS[g]) return _GROUP_COLORS[g];
  if (g === 'Прочее' || !g) return CHART_C.tick2;
  let h = 0;
  for (let i = 0; i < g.length; i++) h = (h * 31 + g.charCodeAt(i)) >>> 0;
  return _GROUP_PALETTE[h % _GROUP_PALETTE.length];
}

// разбивка выбранной площадки по группам (как в остатках)
function _ordersGrouped() {
  const d = _ordersMode === 'week' ? _ordersData : _ordersDataBy[_ordersMode];
  if (!d) return null;
  const mp = _ordersMp;
  const weeks = d.weeks;
  const n = weeks.length;

  let block;
  if (mp === 'TOTAL') {
    // Объединяем SKU из всех трёх площадок по внутреннему артикулу
    const merged = {};
    ['WB','OZON','YM'].forEach(m => {
      (d[m]?.skus || []).forEach(s => {
        if (!merged[s.sku]) {
          merged[s.sku] = { ...s, rub: [...s.rub], qty: [...s.qty],
            cancel_rub: s.cancel_rub ? [...s.cancel_rub] : Array(n).fill(0),
            cancel_qty: s.cancel_qty ? [...s.cancel_qty] : Array(n).fill(0) };
        } else {
          s.rub.forEach((v,i) => { merged[s.sku].rub[i] += v; });
          s.qty.forEach((v,i) => { merged[s.sku].qty[i] += v; });
          if (s.cancel_rub) s.cancel_rub.forEach((v,i) => { merged[s.sku].cancel_rub[i] += v; });
          if (s.cancel_qty) s.cancel_qty.forEach((v,i) => { merged[s.sku].cancel_qty[i] += v; });
        }
      });
    });
    const mergedSkus = Object.values(merged);
    const totRub = Array(n).fill(0), totQty = Array(n).fill(0);
    mergedSkus.forEach(s => { s.rub.forEach((v,i) => totRub[i]+=v); s.qty.forEach((v,i) => totQty[i]+=v); });
    block = { skus: mergedSkus, total_rub: totRub, total_qty: totQty };
  } else {
    block = d[mp];
    if (!block) return null;
  }

  const skus = (block.skus || []).filter(s => s.rub.some(v => v) || s.qty.some(v => v));
  const groupMap = {};
  skus.forEach(s => {
    const g = articleGroup(s);
    (groupMap[g] = groupMap[g] || []).push(s);
  });
  Object.values(groupMap).forEach(rows =>
    rows.sort((a, b) => b.rub.reduce((x,y)=>x+y,0) - a.rub.reduce((x,y)=>x+y,0)));
  const orderedGroups = GROUP_ORDER.filter(g => groupMap[g]).map(g => [g, groupMap[g]]);

  return { mp, block, weeks, n, col: _MP_COLORS[mp], skus, orderedGroups };
}

function _ordersTableHTML() {
  const g = _ordersGrouped();
  if (!g) return '';
  const { mp, block, weeks, n, col, skus, orderedGroups } = g;
  const vis = _visWeeks(n);

  // thead: Артикул/Название | week1 ₽/шт | week2 ₽/шт | ...
  let thead = '<thead class="sticky-top"><tr>'
    + '<th rowspan="2" style="min-width:200px;vertical-align:bottom">Артикул / Название</th>';
  _ordCalcPartial(weeks);
  vis.forEach(i => {
    thead += `<th class="text-end" colspan="2" style="white-space:nowrap;${_WEEK_SEP}">${weeks[i]}${i === _ordPartialIdx ? ' <span class="text-secondary fw-normal" title="Период ещё идёт">· идёт</span>' : ''}</th>`;
  });
  thead += '</tr><tr>';
  vis.forEach(() => {
    thead += `<th class="text-end text-secondary" style="font-size:0.72rem;min-width:78px;${_WEEK_SEP}">₽</th>`
           + '<th class="text-end text-secondary" style="font-size:0.72rem;min-width:38px">шт</th>';
  });
  thead += '</tr></thead>';

  const totalRub = block.total_rub;
  const totalQty = block.total_qty;

  let tbody = '<tbody>';

  // итоговая строка площадки
  tbody += `<tr data-row="mp" style="background:var(--t-mp-row)">`;
  tbody += `<td class="fw-bold" style="color:${col}">${_MP_LABEL[mp]}</td>`;
  vis.forEach(i => {
    tbody += _rubCell(totalRub, i, 'fw-semibold', _WEEK_SEP);
    tbody += _qtyCell(totalQty[i], 'fw-semibold');
  });
  tbody += '</tr>';

  const grpHtml = (grp, grpSkus, grpId, tree) => {
    let tbody = '';
    // промежуточный итог по группе (включая отмены)
    const bRub       = Array(n).fill(0);
    const bQty       = Array(n).fill(0);
    const bCancelRub = Array(n).fill(0);
    // отмены показываем только там, где они реально трекаются
    // (недельный WB); в День/Месяц данных об отменах нет
    const hasCancel = _ordersMode === 'week' && grpSkus.some(s => s.cancel_rub);
    grpSkus.forEach(s => {
      s.rub.forEach((v, i) => { bRub[i] += v; });
      s.qty.forEach((v, i) => { bQty[i] += v; });
      if (s.cancel_rub) s.cancel_rub.forEach((v, i) => { bCancelRub[i] += v; });
    });

    const GRP_BG = 'background:var(--chip-bg);color:var(--chip-ink);';

    // Строка-заголовок группы со стрелкой сворачивания
    tbody += `<tr data-row="grp" style="border-top:2px solid var(--sep-strong);cursor:pointer" tabindex="0" role="button" aria-expanded="false"
      onclick="toggleGrpRows('${grpId}')"
      onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();toggleGrpRows('${grpId}')}">`;
    tbody += `<td class="fw-semibold ps-2" style="${GRP_BG}padding:6px 8px">`
           + (tree ? '' : `<span id="arr-${grpId}" style="display:inline-block;width:14px;font-size:0.8rem;color:var(--muted)">▶</span>`
           + `<span class="me-1" style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${_groupColor(grp)}"></span>`)
           + `<strong>${esc(grp)}</strong> <span class="small" style="color:var(--muted)">(${grpSkus.length} арт.)</span></td>`;

    // Ячейки по неделям: сумма = все заказы (как «Заказали» воронки WB),
    // под ней — доля отменённых из них (по дате заказа)
    vis.forEach(i => {
      const v    = bRub[i];
      const prev = i > 0 ? bRub[i - 1] : 0;
      const pct  = hasCancel && v > 0 && bCancelRub[i] > 0
        ? Math.round(bCancelRub[i] / v * 100) : null;
      const dynHtml   = v ? _dynArrow(v, prev, i) : '';
      const buyoutHtml = pct !== null
        ? `<div class="buyout-pill" title="«Отменили и вернули» за эту неделю по дате события — как в воронке ЛК WB">↩ ${pct}% отмен</div>`
        : '';
      const cellVal = v
        ? `${fmtRub(v)}${dynHtml}${buyoutHtml}`
        : `<span class="text-muted">—</span>`;
      tbody += `<td class="text-end small fw-semibold" style="${_WEEK_SEP + GRP_BG}white-space:nowrap;padding:4px 6px">${cellVal}</td>`;
      tbody += _qtyCell(bQty[i], 'small fw-semibold', GRP_BG);
    });
    tbody += '</tr>';
    return tbody;
  };
  const skuHtml = (s, grpId) => {
      let tbody = '';
      tbody += `<tr data-row="sku" data-grp="${grpId}" style="display:none;background:var(--t-sku-row)">`;
      tbody += `<td class="ps-4 small" style="max-width:260px;overflow:hidden;text-overflow:ellipsis" title="${esc(s.name || s.sku)}">`
             + `<span class="badge me-1" style="background:${col}22;color:${col};font-size:10px">${s.sku}</span>`
             + `<span class="text-muted">${s.name || s.sku}</span></td>`;
      vis.forEach(i => {
        tbody += _rubCell(s.rub, i, 'small', _WEEK_SEP);
        tbody += _qtyCell(s.qty[i], 'small');
      });
      tbody += '</tr>';
      return tbody;
  };

  if (treeOn()) {
    const sum = s => s.rub.reduce((x, y) => x + y, 0);
    tbody += treeRows(skus.slice().sort((a, b) => sum(b) - sum(a)), {
      sku: s => s.sku, brand: s => s.brand,
      group: (lab, rows) => grpHtml(lab, rows, '', true),
      item: s => skuHtml(s, ''),
    });
  } else {
    orderedGroups.forEach(([grp, grpSkus], gi) => {
      const grpId = `grp-${mp}-${gi}`;
      tbody += grpHtml(grp, grpSkus, grpId, false);
      grpSkus.forEach(s => { tbody += skuHtml(s, grpId); });
    });
  }

  // ── tfoot: бублики доли групп по неделям + % справа ──────────────────────
  let tfoot = '';
  if (orderedGroups.length) {
    const labels = orderedGroups.map(([grp]) => grp);
    const colors = labels.map(_groupColor);
    // legend в первой ячейке (залипает слева)
    const legendHTML = labels.map((l, i) =>
      `<div style="white-space:nowrap;font-size:0.74rem;color:var(--val-soft);margin-bottom:3px">`
      + `<span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${colors[i]};margin-right:5px"></span>${l}</div>`
    ).join('');
    tfoot = `<tfoot><tr>`
      + `<td style="position:sticky;left:0;background:var(--t-legend);padding:10px 8px;vertical-align:middle">${legendHTML}</td>`;
    vis.forEach(i => {
      // доли групп этой недели
      const sums = orderedGroups.map(([, sk]) => sk.reduce((a, s) => a + (s.rub[i] || 0), 0));
      const tot = sums.reduce((a, b) => a + b, 0);
      const pctItems = labels.map((l, gi) => ({ l, gi, p: tot ? Math.round(sums[gi] / tot * 100) : 0 }))
        .filter(x => x.p > 0)
        .sort((a, b) => b.p - a.p);
      const pctHTML = pctItems.map(({ gi, p }) =>
        `<div style="white-space:nowrap;font-size:0.72rem;color:var(--ink-2);line-height:1.35">`
        + `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${colors[gi]};margin-right:4px"></span>${p}%</div>`
      ).join('');
      tfoot += `<td colspan="2" style="background:var(--t-legend);padding:6px 4px;${_WEEK_SEP}">`
             + `<div style="display:flex;align-items:center;justify-content:center;gap:6px">`
             + `<canvas id="ordDonutW${i}" width="96" height="96"></canvas>`
             + `<div>${pctHTML}</div></div></td>`;
    });
    tfoot += `</tr></tfoot>`;
  }

  return thead + tbody + tfoot;
}

function renderOrdersTable() {
  const tbl = document.getElementById('ordersTable');
  if (tbl) tbl.innerHTML = _ordersTableHTML();
  _renderTfootDonuts();
  try { renderOrdersSummary(); } catch (e) { console.warn('orders summary', e); }
}

// ── Сводка над матрицей: что с заказами прямо сейчас (KPI, дни, бренды, лидеры) ──
function _ordBlockFrom(d, mp) {
  if (!d) return null;
  const n = (d.weeks || []).length;
  if (mp !== 'TOTAL') {
    const b = d[mp];
    return b ? { skus: b.skus || [], total_rub: b.total_rub || Array(n).fill(0), total_qty: b.total_qty || Array(n).fill(0), n } : null;
  }
  const merged = {}, tr = Array(n).fill(0), tq = Array(n).fill(0);
  ['WB', 'OZON', 'YM'].forEach(m => (d[m]?.skus || []).forEach(s => {
    const t = merged[s.sku] || (merged[s.sku] = { sku: s.sku, name: s.name, brand: s.brand, group: s.group,
      rub: Array(n).fill(0), qty: Array(n).fill(0), cancel_rub: Array(n).fill(0) });
    (s.rub || []).forEach((v, i) => { t.rub[i] += v; tr[i] += v; });
    (s.qty || []).forEach((v, i) => { t.qty[i] += v; tq[i] += v; });
    (s.cancel_rub || []).forEach((v, i) => { t.cancel_rub[i] += v; });
  }));
  return { skus: Object.values(merged), total_rub: tr, total_qty: tq, n };
}
function _pctDelta(cur, prev) {
  if (!prev || cur == null) return '';
  const p = Math.round((cur - prev) / Math.abs(prev) * 100);
  if (!p) return '<span class="mc-delta">0%</span>';
  return `<span class="mc-delta ${p > 0 ? 'up' : 'down'}">${p > 0 ? '▲' : '▼'}${Math.abs(p)}%</span>`;
}
function _weekPartial(weeks) {
  const n = (weeks || []).length; if (!n) return false;
  const m = String(weeks[n - 1]).match(/(\d{1,2})\.(\d{1,2})\s*$/);
  if (!m) return true;
  const now = new Date();
  const end = new Date(now.getFullYear(), +m[2] - 1, +m[1], 23, 59, 59);
  if (end - now > 30 * 864e5) end.setFullYear(end.getFullYear() - 1);
  return end >= now;
}
let _ordDaysLoading = false;
function renderOrdersSummary() {
  const box = document.getElementById('ordersSummary');
  if (!box) return;
  const mp = _ordersMp;
  const w = _ordBlockFrom(_ordersData, mp);
  if (!w || !w.n) { box.innerHTML = ''; return; }
  const dd = _ordersDataBy.days;
  if (!dd && !_ordDaysLoading) {
    _ordDaysLoading = true;
    fetchJSON('/api/dashboard/orders_matrix?period=day', 60000)
      .then(d => { _ordersDataBy.days = d; })
      .catch(() => {})
      .finally(() => { _ordDaysLoading = false; if (_ordersDataBy.days) renderOrdersSummary(); });
  }
  const dblk = _ordBlockFrom(dd, mp);
  const lbl = mp === 'TOTAL' ? 'все площадки' : ({ WB: 'Wildberries', OZON: 'Ozon', YM: 'Яндекс Маркет' }[mp] || mp);
  const card = (head, val, sub) => `<div class="col-6 col-lg-3"><div class="metric-card"><div class="mc-head">${head}</div>
      <div class="mc-val">${val}</div><div class="mc-sub" style="font-size:11px">${sub || ''}</div></div></div>`;
  const cards = [];

  // по дням: вчера и текущая неделя к тем же дням прошлой
  if (dblk && dblk.n >= 9) {
    const n = dblk.n, R = dblk.total_rub, Q = dblk.total_qty, L = dd.weeks;
    const y = n - 2;
    cards.push(card(`Вчера, ${esc(String(L[y]))}`, fmtRub(R[y]),
      `${fmt(Q[y])} шт · к ${esc(String(L[y - 7] || ''))}: ${_pctDelta(R[y], R[y - 7])}`));
    let mon = -1;
    for (let i = n - 1; i >= 0; i--) { if (/пн/i.test(String(L[i]))) { mon = i; break; } }
    if (mon >= 0 && mon <= n - 2 && mon - 7 >= 0) {
      let cr = 0, cq = 0, pr = 0;
      for (let i = mon; i <= n - 2; i++) { cr += R[i]; cq += Q[i]; pr += R[i - 7] || 0; }
      const days = n - 1 - mon;
      cards.push(card(`Эта неделя, ${days} дн.`, fmtRub(cr),
        `${fmt(cq)} шт · к тем же дням прошлой: ${_pctDelta(cr, pr)}`));
    } else if (mon === n - 1) {
      cards.push(card('Эта неделя', fmtRub(R[n - 1]), 'неделя началась сегодня, день ещё идёт'));
    }
  } else if (_ordDaysLoading) {
    cards.push(card('Вчера', '<span class="spinner-border spinner-border-sm text-secondary"></span>', ''));
  }

  // по неделям: прошлая полная неделя к позапрошлой + отмены
  const wk = _ordersData.weeks || [];
  const Lw = _weekPartial(wk) ? w.n - 2 : w.n - 1;
  const Pw = Lw - 1;
  if (Lw >= 0) {
    const r = w.total_rub[Lw], q = w.total_qty[Lw];
    const avg = q ? r / q : 0, avgP = w.total_qty[Pw] ? w.total_rub[Pw] / w.total_qty[Pw] : 0;
    cards.push(card(`Прошлая неделя, ${esc(String(wk[Lw]))}`, fmtRub(r),
      `${fmt(q)} шт · ${_pctDelta(r, w.total_rub[Pw])} · ср. чек ${fmtRub(Math.round(avg))} ${_pctDelta(avg, avgP)}`));
    const cancel = i => w.skus.reduce((a, s) => a + ((s.cancel_rub || [])[i] || 0), 0);
    const cL = cancel(Lw), cP = Pw >= 0 ? cancel(Pw) : 0;
    if (cL > 0 && r) {
      const pc = cL / r * 100, pp = (Pw >= 0 && w.total_rub[Pw]) ? cP / w.total_rub[Pw] * 100 : null;
      const dpp = pp != null ? Math.round(pc - pp) : null;
      cards.push(card('Отменили и вернули, прошлая неделя', `${Math.round(pc)}%`,
        `${fmtRub(Math.round(cL))}` + (dpp != null && dpp !== 0
          ? ` · <span class="mc-delta ${dpp > 0 ? 'down' : 'up'}">${dpp > 0 ? '▲' : '▼'}${Math.abs(dpp)} п.п.</span>` : '')
        + ' <span title="Сумма отмен и возвратов за неделю по дате события к сумме заказов недели">ⓘ</span>'));
    }
  }

  // бренды и лидеры: прошлая полная неделя против позапрошлой
  const groups = {};
  w.skus.forEach(s => {
    const g = treeOn() ? _treePath(s.sku, s.brand)[0] : articleGroup(s);
    const t = groups[g] || (groups[g] = { r: 0, p: 0, c: 0 });
    t.r += s.rub[Lw] || 0; t.p += (Pw >= 0 ? s.rub[Pw] : 0) || 0; t.c += ((s.cancel_rub || [])[Lw] || 0);
  });
  const totL = w.total_rub[Lw] || 0;
  const gRows = Object.entries(groups).filter(([, t]) => t.r || t.p).sort((a, b) => b[1].r - a[1].r);
  const brandTbl = gRows.length > 1 ? `<div class="card border-0 bg-card h-100"><div class="card-body p-2">
      <div class="fw-semibold small mb-1">${treeOn() ? 'Принципалы' : 'Бренды'} за прошлую неделю</div>
      <div class="table-responsive"><table class="table table-sm mb-0 ord-sum-tbl"><thead><tr>
        <th>${treeOn() ? 'Принципал' : 'Бренд'}</th><th class="text-end">₽</th><th class="text-end">к пред.</th><th class="text-end">доля</th>${gRows.some(([, t]) => t.c) ? '<th class="text-end">отмены</th>' : ''}
      </tr></thead><tbody>${gRows.slice(0, 12).map(([g, t]) => `<tr>
        <td><span class="me-1" style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${_groupColor(g)}"></span>${esc(g)}</td>
        <td class="text-end">${_fmtShort(t.r)}</td><td class="text-end">${_pctDelta(t.r, t.p)}</td>
        <td class="text-end">${totL ? Math.round(t.r / totL * 100) : 0}%</td>${gRows.some(([, x]) => x.c) ? `<td class="text-end">${t.r && t.c ? Math.round(t.c / t.r * 100) + '%' : '—'}</td>` : ''}
      </tr>`).join('')}</tbody></table></div></div></div>` : '';
  const movers = w.skus.map(s => ({ s, cur: s.rub[Lw] || 0, prev: (Pw >= 0 ? s.rub[Pw] : 0) || 0 }))
    .map(x => ({ ...x, d: x.cur - x.prev })).filter(x => x.d);
  const up = movers.filter(x => x.d > 0).sort((a, b) => b.d - a.d).slice(0, 5);
  const down = movers.filter(x => x.d < 0).sort((a, b) => a.d - b.d).slice(0, 5);
  const mvList = (arr, title, cls) => `<div class="fw-semibold small mb-1 ${cls}">${title}</div>` + (arr.length ? arr.map(x => `
      <div class="ord-mover d-flex align-items-baseline gap-2 py-1 border-bottom small" style="border-color:var(--border)!important">
        <span class="text-truncate" style="min-width:0;flex:1" title="${esc(x.s.name || '')}"><b>${esc(x.s.sku)}</b> <span class="text-secondary">${esc(x.s.name || '')}</span></span>
        <span class="text-nowrap">${_fmtShort(x.cur)}</span>
        <span class="text-nowrap mc-delta ${x.d > 0 ? 'up' : 'down'}" style="min-width:64px;text-align:right">${x.d > 0 ? '+' : '−'}${_fmtShort(Math.abs(x.d))}</span>
      </div>`).join('') : '<div class="small text-secondary">—</div>');
  const moversCard = movers.length ? `<div class="card border-0 bg-card h-100"><div class="card-body p-2">
      <div class="small text-secondary mb-1">Артикулы: прошлая неделя против позапрошлой, ₽</div>
      <div class="row g-3"><div class="col-12 col-md-6">${mvList(up, '▲ Рост', 'text-success')}</div>
      <div class="col-12 col-md-6">${mvList(down, '▼ Падение', 'text-danger')}</div></div></div></div>` : '';

  box.innerHTML = `
    <div class="small text-secondary mb-2">Сводка: ${esc(lbl)}${getGlobalBrand() ? ' · бренд ' + esc(getGlobalBrand()) : ''}</div>
    <div class="row g-2 mb-2">${cards.join('')}</div>
    <div class="card border-0 bg-card mb-2"><div class="card-body p-2">
      <div class="d-flex align-items-baseline gap-2 mb-1"><span class="fw-semibold small">Заказы по дням, ₽</span>
        <span class="small text-secondary">последние 14 дней · сегодняшний день ещё идёт (светлый)</span></div>
      <div style="position:relative;height:190px"><canvas id="ordDaysChart"></canvas></div>
    </div></div>
    <div class="row g-2 mb-3">
      ${brandTbl ? `<div class="col-12 col-lg-5">${brandTbl}</div>` : ''}
      ${moversCard ? `<div class="col-12 ${brandTbl ? 'col-lg-7' : ''}">${moversCard}</div>` : ''}
    </div>`;
  // анимация — только при первом показе / смене площадки или бренда; фоновые
  // перерисовки с теми же настройками не дёргают экран
  const animKey = mp + '|' + (getGlobalBrand() || '');
  const animCards = _ordAnim.cards !== animKey;
  const animChart = !!dd && _ordAnim.chart !== animKey;
  _ordAnim.cards = animKey;
  if (dd) _ordAnim.chart = animKey;
  if (animCards) _ordAnimateSummary(box);
  _renderOrdDaysChart(dd, mp, animChart);
}

// ── Анимация сводки: карточки и строки всплывают по очереди, суммы «набегают» ──
const _ordAnim = { cards: null, chart: null };
const _reducedMotion = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
function _ordAnimateSummary(box) {
  if (_reducedMotion()) return;
  const items = box.querySelectorAll('.metric-card, .ord-sum-tbl tbody tr, .ord-mover');
  items.forEach((el, i) => {
    el.style.setProperty('--d', `${Math.min(i, 24) * 45}ms`);
    el.classList.remove('anim-in'); void el.offsetWidth; el.classList.add('anim-in');
  });
  box.querySelectorAll('.metric-card .mc-val').forEach(_countUp);
}
// «6 144 669 ₽» / «47%»: число растёт от нуля, формат и суффикс сохраняются
function _countUp(el) {
  const m = el.textContent.match(/^(\D*?)(\d[\d\s\u00a0\u202f]*\d|\d)(\D*)$/);
  if (!m || el.children.length) return;
  const target = parseInt(m[2].replace(/\D/g, ''), 10);
  if (!target) return;
  const sep = (m[2].match(/[\s\u00a0\u202f]/) || [''])[0];
  const show = v => m[1] + String(v).replace(/\B(?=(\d{3})+(?!\d))/g, sep) + m[3];
  const t0 = performance.now(), dur = 900;
  const step = now => {
    const k = Math.min(1, (now - t0) / dur);
    el.textContent = show(Math.round(target * (1 - Math.pow(1 - k, 3))));
    if (k < 1 && el.isConnected) requestAnimationFrame(step);
  };
  el.textContent = show(0);
  requestAnimationFrame(step);
}
function _renderOrdDaysChart(dd, mp, animate = false) {
  const cv = document.getElementById('ordDaysChart');
  if (charts.ordDays) { try { charts.ordDays.destroy(); } catch (e) {} charts.ordDays = null; }
  if (!cv || !dd) return;
  const labels = (dd.weeks || []).map(String);
  const n = labels.length;
  const mps = mp === 'TOTAL' ? ['WB', 'OZON', 'YM'].filter(m => dd[m] && (dd[m].total_rub || []).some(v => v)) : [mp];
  const datasets = mps.map(m => {
    const c = _MP_COLORS[m] || '#6366f1';
    return { label: { WB: 'WB', OZON: 'Ozon', YM: 'ЯМ' }[m] || m, data: (dd[m]?.total_rub || Array(n).fill(0)),
             backgroundColor: labels.map((_, i) => i === n - 1 ? c + '55' : c), borderRadius: 4, stack: 's' };
  });
  charts.ordDays = new Chart(cv.getContext('2d'), {
    type: 'bar', data: { labels, datasets },
    options: { responsive: true, maintainAspectRatio: false,
      // столбики вырастают снизу по очереди слева направо
      animation: animate && !_reducedMotion() ? {
        duration: 700, easing: 'easeOutQuart',
        delay: c => (c.type === 'data' && c.mode === 'default') ? c.dataIndex * 55 + c.datasetIndex * 20 : 0,
      } : false,
      plugins: { legend: { display: mps.length > 1, position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } },
                 tooltip: { callbacks: { label: c => `${c.dataset.label}: ${fmtRub(c.raw)}` } } },
      scales: { x: { stacked: true, grid: { display: false }, ticks: { font: { size: 10 }, maxRotation: 0, autoSkip: true } },
                y: { stacked: true, ticks: { font: { size: 10 }, callback: v => _fmtShort(v) }, grid: { color: 'rgba(127,127,127,.12)' } } } },
  });
}

// рендерит Chart.js бублики в canvas-ы внутри tfoot (уже вставленного в DOM)
function _renderTfootDonuts() {
  (charts.ordersDonuts || []).forEach(c => { try { c.destroy(); } catch (e) {} });
  charts.ordersDonuts = [];

  const g = _ordersGrouped();
  if (!g || !g.orderedGroups.length) return;
  const { n, orderedGroups } = g;

  const labels = orderedGroups.map(([grp]) => grp);
  const colors = labels.map(_groupColor);

  _visWeeks(n).forEach(i => {
    const canvas = document.getElementById('ordDonutW' + i);
    if (!canvas) return;
    const dataArr = orderedGroups.map(([, sk]) => sk.reduce((a, s) => a + (s.rub[i] || 0), 0));
    const sum = dataArr.reduce((a, b) => a + b, 0);
    const c = new Chart(canvas.getContext('2d'), {
      type: 'doughnut',
      data: { labels, datasets: [{ data: dataArr, backgroundColor: colors, borderWidth: 0 }] },
      options: {
        responsive: false, cutout: '60%',
        plugins: {
          legend: { display: false },
          tooltip: {
            enabled: false,
            external({ chart, tooltip }) {
              let el = document.getElementById('ordDonutTooltip');
              if (!el) {
                el = document.createElement('div');
                el.id = 'ordDonutTooltip';
                el.style.cssText = 'position:fixed;background:var(--surface-3);color:var(--val-soft);border:1px solid var(--sep-strong);border-radius:6px;padding:6px 10px;font-size:0.78rem;pointer-events:none;z-index:9999;white-space:nowrap;transition:opacity .1s';
                document.body.appendChild(el);
              }
              if (tooltip.opacity === 0) { el.style.opacity = '0'; return; }
              const item = tooltip.dataPoints?.[0];
              if (!item) return;
              const pct = sum ? Math.round(item.raw / sum * 100) : 0;
              el.innerHTML = `<span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${item.dataset.backgroundColor[item.dataIndex]};margin-right:5px"></span>`
                + `<b>${item.label}</b>: ${fmtRub(item.raw)} (${pct}%)`;
              const pos = chart.canvas.getBoundingClientRect();
              el.style.left = (pos.left + tooltip.caretX + 12) + 'px';
              el.style.top  = (pos.top  + tooltip.caretY - 10) + 'px';
              el.style.opacity = '1';
            },
          },
        },
      },
    });
    charts.ordersDonuts.push(c);
  });
}

function _fmtShort(v) {
  if (Math.abs(v) >= 1e6) return (v / 1e6).toFixed(1).replace('.0', '') + ' млн';
  if (Math.abs(v) >= 1e3) return Math.round(v / 1e3) + ' тыс';
  return Math.round(v).toString();
}

// ── Накопленная история продаж ────────────────────────────────────────────────

async function loadHistory() {
  const meta = document.getElementById('histMeta');
  meta.textContent = 'Загрузка…';
  try {
    const from = document.getElementById('histFrom').value;
    const to   = document.getElementById('histTo').value;
    const qs = new URLSearchParams();
    if (from) qs.set('date_from', from);
    if (to)   qs.set('date_to', to);
    const d = await fetchJSON('/api/dashboard/sales_history?' + qs.toString());
    renderHistory(d);
  } catch (e) {
    console.error('history', e);
    meta.textContent = 'Ошибка загрузки';
  }
}

const _PLAT_COLORS = { wb: '#c026d3', ozon: '#3b82f6', ym: '#b45309' };
const _PLAT_NAMES  = { wb: 'WB', ozon: 'Ozon', ym: 'YM' };

function renderHistory(d) {
  const meta = document.getElementById('histMeta');
  if (d.stored_from) {
    meta.textContent = `накоплено ${d.days_stored} дн. (${d.stored_from} — ${d.stored_to})`;
  } else {
    meta.textContent = 'данных пока нет — накопление началось, зайдите позже';
  }

  // Карточки итогов по площадкам
  const order = ['wb', 'ozon', 'ym'];
  const bp = {};
  Object.entries(d.by_platform || {}).forEach(([k, v]) => { bp[k.toLowerCase()] = v; });
  let totalRub = 0, totalQty = 0;
  const cards = order.filter(k => bp[k]).map(k => {
    const v = bp[k]; totalRub += v.revenue; totalQty += v.qty;
    return `<div class="col-6 col-md-3"><div class="card h-100"><div class="card-body">
      <div class="small text-muted">${_PLAT_NAMES[k]}</div>
      <div class="h5 mb-0" style="color:${_PLAT_COLORS[k]}">${fmtRub(v.revenue)}</div>
      <div class="small text-muted">${fmt(v.qty)} шт.</div>
    </div></div></div>`;
  });
  cards.push(`<div class="col-6 col-md-3"><div class="card h-100 border-success"><div class="card-body">
    <div class="small text-muted">Всего</div>
    <div class="h5 mb-0 text-success">${fmtRub(totalRub)}</div>
    <div class="small text-muted">${fmt(totalQty)} шт.</div>
  </div></div></div>`);
  document.getElementById('histCards').innerHTML = cards.join('');

  // График выручки по дням (stacked по площадкам)
  const daily = d.daily || [];
  const labels = daily.map(r => r.date);
  const datasets = order.map(k => ({
    label: _PLAT_NAMES[k],
    data: daily.map(r => r[k] || 0),
    backgroundColor: _PLAT_COLORS[k],
    borderRadius: 3,
    stack: 'rev',
  }));
  const ctx = document.getElementById('histChart').getContext('2d');
  if (charts.history) charts.history.destroy();
  charts.history = new Chart(ctx, {
    type: 'bar',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: CHART_C.legend, usePointStyle: true, pointStyle: 'rectRounded' } },
        tooltip: { callbacks: { label: c => `${c.dataset.label}: ${fmtRub(c.raw)}` } },
        datalabels: false,
      },
      scales: {
        x: { stacked: true, ticks: { color: CHART_C.tick, maxRotation: 90, font: { size: 10 } }, grid: { display: false } },
        y: { stacked: true, ticks: { color: CHART_C.tick, callback: v => _fmtShort(v) }, grid: { color: CHART_C.gridSoft }, beginAtZero: true },
      },
    },
  });
}


// ── Финансы / P&L ────────────────────────────────────────────────────────────

let _financeData = { WB: null, OZON: null, YM: null, TOTAL: null };
let _financeMp = 'WB';
let _wbPnlPolling = false;
let _finCompact = window.innerWidth < 768;   // на телефоне — последние 2 месяца, иначе таблица не влезает

function toggleFinCompact() {
  _finCompact = !_finCompact;
  const btn = document.getElementById('finCompactBtn');
  if (btn) btn.classList.toggle('active', _finCompact);
  renderFinanceTable();
}

function setFinanceMp(mp) {
  _financeMp = mp;
  ['WB','OZON','YM','TOTAL'].forEach(m => {
    const el = document.getElementById('finMp' + m);
    if (el) el.classList.toggle('active', m === mp);
  });
  renderFinanceTable();
}

async function wbDetailRefetch() {
  if (!confirm('Перекачать детальный отчёт WB за 6 месяцев? Займёт 5–10 минут, P&L WB на это время покажет недельные цифры.')) return;
  try {
    const r = await fetch(`${API}/api/finance/wb/detail/refetch?months=6`, { method: 'POST' });
    const d = await r.json();
    alert(d.status === 'already_fetching'
      ? 'Перекачка уже идёт — подожди, потом нажми «Обновить».'
      : `Запущено: ${d.date_from} → ${d.date_to}. Через 5–10 минут нажми «Обновить» на вкладке Финансы.`);
  } catch (e) { alert('Ошибка: ' + e.message); }
}

async function loadFinance() {
  const wrap = document.getElementById('financeTableWrap');
  if (wrap) wrap.innerHTML = '<div class="text-center text-secondary py-5"><span class="spinner-border me-2"></span>Загрузка P&L… (может занять до 2 мин)</div>';
  const _mps = (_cab && _cab.marketplaces) || ['WB', 'OZON', 'YM'];
  await loadFinanceMp(_mps.includes('WB') ? 'WB' : _mps[0] || 'WB');
  renderFinanceTable();
  // остальные площадки кабинета подтягиваем в фоне, чтобы переключение было мгновенным
  if (_mps.includes('OZON')) loadFinanceMp('OZON');
  if (_mps.includes('YM')) loadFinanceMp('YM');
}

async function reloadFinance() {
  _financeData = { WB: null, OZON: null, YM: null, TOTAL: null };
  Object.keys(_finUnit).forEach(k => delete _finUnit[k]);
  await fetch('/api/finance/wb/reports/invalidate', { method: 'POST' }).catch(() => {});
  await loadFinance();
}

const _FIN_URLS = {
  WB:   '/api/finance/wb/pnl',
  OZON: '/api/finance/ozon/pnl',
  YM:   '/api/finance/ym/pnl',
};

let _manualCosts = null;   // {items: [{id, mk, label, amount}]}

// ── P&L по бренду: из юнит-экономики (сумма по товарам бренда) ──────────────
let _finBrand = '';
const _finUnit = {};
function _finBrandFill() {
  const sel = document.getElementById('finBrand');
  if (sel && getGlobalBrand()) { sel.style.display = 'none'; _finBrand = getGlobalBrand(); return; }
  if (!sel || sel.options.length > 1) return;
  if (treeOn()) { _finTreeOptions(sel); return; }
  const groups = (typeof GROUP_ORDER !== 'undefined' && GROUP_ORDER.length ? GROUP_ORDER : (_cab && _cab.group_order) || []);
  groups.forEach(g => { const o = document.createElement('option'); o.value = g; o.textContent = g; sel.appendChild(o); });
}
// ── Сверка P&L с официальными отчётами площадок ─────────────────────────────
const _finRecon = {};
async function loadFinRecon(mp) {
  const el = document.getElementById('finRecon');
  if (!el) return;
  try {
    const d = _finRecon[mp] || (_finRecon[mp] = await fetchJSON(`/api/finance/${mp.toLowerCase()}/reconcile`, 180000));
    if (_financeMp !== mp) return;
    if (d.message) { el.textContent = d.message; return; }
    if (mp === 'WB') {
      const ws = d.weeks || [], bad = ws.filter(w => !w.ok);
      const head = bad.length ? `<span class="text-warning">⚠ Расхождения с отчётами WB: ${bad.length} из ${ws.length} недель</span>`
                              : `<span class="text-success">✓ Сходится с недельными отчётами реализации WB: ${ws.length} из ${ws.length} недель</span>`;
      const names = { forPay: 'К перечислению', deliveryService: 'Логистика', paidStorage: 'Хранение', paidAcceptance: 'Приёмка', penalty: 'Штрафы', deduction: 'Удержания' };
      const rows = ws.map(w => `<tr class="${w.ok ? '' : 'table-warning'}"><td>${esc(w.from)} — ${esc(w.to)}</td>${Object.keys(names).map(k => { const c = w.cols[k]; return `<td class="text-end">${fmtRub(c.ours)}<div class="${c.ok ? 'text-secondary' : 'text-danger'}">WB ${fmtRub(c.wb)}</div></td>`; }).join('')}</tr>`).join('');
      el.innerHTML = `<details><summary>${head}</summary><div class="table-responsive mt-2"><table class="table table-sm small"><thead><tr><th>Неделя отчёта</th>${Object.values(names).map(n => `<th class="text-end">${n}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div><div>${esc(d.note || '')}</div></details>`;
    } else {
      const ms = (d.months || []).filter(m => m.rows), bad = ms.filter(m => !m.ok);
      const head = bad.length ? `<span class="text-warning">⚠ Расхождения с отчётом о реализации Ozon: ${bad.length} из ${ms.length} мес.</span>`
                              : `<span class="text-success">✓ Сходится с отчётом о реализации Ozon: ${ms.length} из ${ms.length} закрытых месяцев</span>`;
      const rows = ms.map(m => m.rows.map((r, i) => `<tr class="${r.ok ? '' : 'table-warning'}"><td>${i ? '' : esc(m.month)}</td><td>${esc(r.label)}</td><td class="text-end">${fmtRub(r.ours)}</td><td class="text-end">${fmtRub(r.ozon)}</td><td class="text-end">${r.diff ? fmtRub(r.diff) : '—'}</td></tr>`).join('')).join('');
      el.innerHTML = `<details><summary>${head}</summary><div class="table-responsive mt-2"><table class="table table-sm small"><thead><tr><th>Месяц</th><th>Статья</th><th class="text-end">Дашборд</th><th class="text-end">Отчёт Ozon</th><th class="text-end">Разница</th></tr></thead><tbody>${rows}</tbody></table></div><div>${esc(d.note || '')}</div></details>`;
    }
  } catch (e) { el.textContent = 'Сверка недоступна: ' + e.message; }
}

// Технолюкс: фильтр как в заказах — принципал (все его бренды) или отдельный бренд.
// Значения: «OWN» — все свои бренды (всё, что не принципалов), «ALLP» — все
// принципалы, «P:имя» — один принципал, «B:бренд» — один бренд.
const _NO_PRINC = 'Без принципала';
function _finOwnName() { return (_cab && _cab.name) || 'Свои бренды'; }
function _finIsOwn(princ) { return princ === _finOwnName() || princ === 'Свои бренды' || princ === _NO_PRINC; }
function _finTreeOptions(sel) {
  const by = {};   // принципал (свои и «без принципала» — вместе) → набор брендов
  Object.values(TREE.paths || {}).forEach(p => {
    const k = _finIsOwn(p[0]) ? 'OWN' : p[0];
    (by[k] = by[k] || new Set()).add(p[1]);
  });
  const princ = (TREE.order || []).filter(n => by[n]).concat(Object.keys(by).filter(n => n !== 'OWN' && !(TREE.order || []).includes(n)));
  const opt = (v, t) => `<option value="${esc(v)}">${esc(t)}</option>`;
  const brands = (k, label) => by[k] ? `<optgroup label="${esc(label)}">`
    + [...by[k]].sort((x, y) => x.localeCompare(y, 'ru')).map(b => opt('B:' + b, b)).join('') + '</optgroup>' : '';
  let html = '<option value="">Все бренды</option><optgroup label="Итоги">'
    + (by.OWN ? opt('OWN', 'Свои бренды — всего') : '')
    + (princ.length ? opt('ALLP', 'Все принципалы — всего') : '') + '</optgroup>';
  if (princ.length) html += '<optgroup label="Принципалы">' + princ.map(n => opt('P:' + n, n)).join('') + '</optgroup>';
  html += brands('OWN', 'Свои бренды');
  princ.forEach(n => { if (by[n].size > 1 || [...by[n]][0] !== n) html += brands(n, n); });
  sel.innerHTML = html;
  sel.value = _finBrand;
}
function _finMatch(sku, brand, f) {
  if (!treeOn() || !/^(OWN$|ALLP$|[PB]:)/.test(f)) return articleGroup({ sku, brand }) === f;
  const p = _treePath(sku, brand);
  if (f === 'OWN') return _finIsOwn(p[0]);
  if (f === 'ALLP') return !_finIsOwn(p[0]);
  if (f.startsWith('P:')) return p[0] === f.slice(2);
  return String(p[1]).toLowerCase() === f.slice(2).toLowerCase();
}
function _finLabel(f) {
  if (f === 'OWN') return 'свои бренды';
  if (f === 'ALLP') return 'все принципалы';
  return /^[PB]:/.test(f) ? f.slice(2) : f;
}
function setFinBrand(b) { _finBrand = b; renderFinanceTable(); }
function _finKey(mp) { return _finBrand && mp !== 'YM' ? mp + '@' + _finBrand : mp; }
function _brandPnl(unit, f) {
  const brand = _finLabel(f);
  const months = unit.months || [];
  const sum = {};   // mk → col → value
  let n = 0;
  (unit.skus || []).forEach(s => {
    if (!_finMatch(s.sku, s.brand, f)) return;
    n++;
    Object.entries(s.months || {}).forEach(([mk, c]) => {
      const t = sum[mk] = sum[mk] || {};
      Object.entries(c).forEach(([k, v]) => { if (typeof v === 'number' && k !== 'margin') t[k] = (t[k] || 0) + v; });
    });
  });
  const vals = f => Object.fromEntries(months.map(m => [m.key, Math.round(f(sum[m.key] || {}))]));
  const g = (c, k) => c[k] || 0;
  const rows = [
    { key: 'retailAmount', label: `📦 Выручка — ${brand} (${n} арт.)`, style: 'header', formula: 'direct', values: vals(c => g(c, 'revenue')) },
    { key: 'commission', label: '  − Комиссия и эквайринг', style: 'cost', formula: 'direct', values: vals(c => -(g(c, 'commission') + g(c, 'acquiring'))) },
    { key: 'deliveryService', label: '  − Логистика', style: 'cost', formula: 'direct', values: vals(c => -g(c, 'delivery')) },
    { key: 'paidStorage', label: '  − Хранение', style: 'cost', formula: 'direct', values: vals(c => -g(c, 'storage')) },
    { key: 'paidAcceptance', label: '  − Приёмка', style: 'cost', formula: 'direct', values: vals(c => -g(c, 'acceptance')) },
    { key: 'penalty', label: '  − Штрафы', style: 'cost', formula: 'direct', values: vals(c => -g(c, 'penalty')) },
    { key: 'deductions', label: '  − Прочие удержания', style: 'cost', formula: 'direct', values: vals(c => -g(c, 'deductions')) },
    { key: 'advert', label: '  − Продвижение', style: 'cost', formula: 'direct', values: vals(c => -g(c, 'advert')) },
    { key: 'bankPayment', label: '💳 К перечислению', style: 'subtotal', formula: 'direct', values: vals(c => g(c, 'payout')) },
    { key: 'cogs', label: '  − Себестоимость', style: 'cost', formula: 'direct', values: vals(c => -g(c, 'cogs')) },
    { key: 'gross', label: '✅ Валовая прибыль', style: 'total', formula: 'direct', values: vals(c => g(c, 'gross')) },
    { key: 'gross_pct', label: 'Маржа %', style: 'pct', formula: 'gross_pct', values: vals(c => g(c, 'revenue') ? g(c, 'gross') / g(c, 'revenue') * 100 : 0) },
  ];
  return { months, rows, source: 'detail', brand_note: `P&L бренда «${brand}» собран из юнит-экономики ${n} артикулов: затраты без привязки к товару распределены по доле выручки.` };
}
async function _loadBrandPnl(key) {
  const [mp, brand] = [key.split('@')[0], key.slice(key.indexOf('@') + 1)];
  if (mp === 'TOTAL') {
    const mps = ((_cab && _cab.marketplaces) || ['WB', 'OZON']).filter(m => m !== 'YM');
    await Promise.all(mps.map(m => loadFinanceMp(m + '@' + brand)));
    const parts = mps.map(m => _financeData[m + '@' + brand]).filter(d => d && d.rows);
    if (!parts.length) return { rows: [], months: [], message: '⏳ Юнит-экономика площадок ещё собирается — P&L бренда появится через минуту' };
    const mlab = {}; parts.forEach(d => d.months.forEach(m => { mlab[m.key] = m.label; }));
    const months = Object.keys(mlab).sort().map(k => ({ key: k, label: mlab[k] }));
    const rows = parts[0].rows.map(r => ({ ...r, label: r.key === 'retailAmount' ? `📦 Выручка — ${_finLabel(brand)} (все площадки)` : r.label,
      values: Object.fromEntries(months.map(m => [m.key, parts.reduce((a, d) => a + ((d.rows.find(x => x.key === r.key) || {}).values || {})[m.key] || 0, 0)])) }));
    const rev = rows.find(r => r.key === 'retailAmount').values, gr = rows.find(r => r.key === 'gross').values;
    rows.find(r => r.key === 'gross_pct').values = Object.fromEntries(months.map(m => [m.key, rev[m.key] ? Math.round(gr[m.key] / rev[m.key] * 100) : 0]));
    return { months, rows, source: 'detail', brand_note: parts[0].brand_note.replace(/ \d+ артикулов/, ' товаров') };
  }
  if (!_finUnit[mp]) {
    const u = await fetchJSON(`/api/finance/${mp.toLowerCase()}/unit`, 120000);
    if (u.message || !(u.skus || []).length) return { rows: [], months: [], message: u.message || '⏳ Юнит-экономика ещё собирается — P&L бренда появится автоматически' };
    _finUnit[mp] = u;
  }
  return _brandPnl(_finUnit[mp], brand);
}

async function loadFinanceMp(mp) {
  if (_financeData[mp]) return;
  if (mp.includes('@')) {
    try { _financeData[mp] = await _loadBrandPnl(mp); } catch (e) { _financeData[mp] = { rows: [], months: [], error: e.message }; }
    return;
  }
  try {
    if (mp === 'TOTAL') {
      const mps = (_cab && _cab.marketplaces) || ['WB', 'OZON', 'YM'];
      const jobs = mps.map(m => loadFinanceMp(m));
      if (!_manualCosts) jobs.push(fetchJSON('/api/finance/manual_costs').then(d => { _manualCosts = d; }));
      await Promise.all(jobs);
      _financeData.TOTAL = buildFinanceTotal();
    } else {
      _financeData[mp] = await fetchJSON(_FIN_URLS[mp], 120000);
    }
  } catch (e) {
    _financeData[mp] = { rows: [], months: [], error: e.message };
  }
}

// Тотал: выручка и затраты в разрезе площадок + ручные статьи + фин. итог
function buildFinanceTotal() {
  const cabMps = (_cab && _cab.marketplaces) || ['WB', 'OZON', 'YM'];
  const PLATS = [['WB', 'WB'], ['OZON', 'Ozon'], ['YM', 'ЯМ']].filter(([k]) => cabMps.includes(k));
  const loaded = PLATS.map(([k, label]) => [k, label, _financeData[k]])
    .filter(([, , d]) => d && (d.months || []).length && d.source !== 'weekly'); // WB только с точными данными
  if (!loaded.length) return { rows: [], months: [], message: '⏳ Точные данные площадок ещё собираются — Тотал появится через минуту' };

  const monthLabels = {};
  loaded.forEach(([, , d]) => d.months.forEach(m => { monthLabels[m.key] = m.label; }));
  const monthKeys = Object.keys(monthLabels).sort().reverse();

  const rowVals = (d, key) => {
    const row = (d.rows || []).find(r => r.key === key);
    return row && row.values ? row.values : {};
  };
  const sumAll = key => {
    const vals = {};
    monthKeys.forEach(mk => {
      vals[mk] = loaded.reduce((a, [, , d]) => a + (rowVals(d, key)[mk] || 0), 0);
    });
    return vals;
  };

  const revenue = sumAll('retailAmount');
  const payout  = sumAll('bankPayment');
  const cogs    = sumAll('cogs');    // уже отрицательные
  const gross   = sumAll('gross');

  const rows = [
    { key: 'retailAmount', label: '📦 Выручка (все площадки)', style: 'header', formula: 'direct', values: revenue },
  ];
  // выручка в разрезе площадок — справочно
  loaded.forEach(([k, label, d]) => {
    const rv = rowVals(d, 'retailAmount');
    rows.push({ key: 'rev_' + k, label: `      ↳ ${label}`, style: 'note', formula: 'info',
                values: Object.fromEntries(monthKeys.map(mk => [mk, rv[mk] || 0])) });
  });
  // затраты каждой площадки = к перечислению − выручка (отрицательное)
  loaded.forEach(([k, label, d]) => {
    const rv = rowVals(d, 'retailAmount'), po = rowVals(d, 'bankPayment');
    rows.push({ key: 'cost_' + k, label: `  − Затраты ${label}`, style: 'cost', formula: 'direct',
                values: Object.fromEntries(monthKeys.map(mk => [mk, (po[mk] || 0) - (rv[mk] || 0)])) });
  });
  rows.push({ key: 'bankPayment', label: '💳 К перечислению', style: 'subtotal', formula: 'direct', values: payout });
  rows.push({ key: 'cogs', label: '  − Себестоимость', style: 'cost', formula: 'direct', values: cogs });
  rows.push({ key: 'gross', label: '✅ Валовая прибыль', style: 'total', formula: 'direct', values: gross });
  const pct = {};
  monthKeys.forEach(mk => { pct[mk] = revenue[mk] ? Math.round(gross[mk] / revenue[mk] * 100) : 0; });
  rows.push({ key: 'gross_pct', label: '   Маржа %', style: 'pct', formula: 'gross_pct', values: pct });

  // ручные статьи затрат (сгруппированы по названию):
  // once — на конкретный месяц, monthly — каждый месяц периода mk_from..mk_to
  const items = (_manualCosts && _manualCosts.items) || [];
  const amtFor = (it, mk) => {
    if ((it.kind || 'once') === 'monthly')
      return it.mk_from && mk >= it.mk_from && (!it.mk_to || mk <= it.mk_to) ? it.amount : 0;
    return it.mk === mk ? it.amount : 0;
  };
  const byLabel = {};
  items.forEach(it => {
    monthKeys.forEach(mk => {
      const a = amtFor(it, mk);
      if (a) (byLabel[it.label] = byLabel[it.label] || {})[mk] =
        (byLabel[it.label][mk] || 0) + a;
    });
  });
  const manualSum = {};
  monthKeys.forEach(mk => { manualSum[mk] = 0; });
  Object.entries(byLabel).forEach(([label, vals]) => {
    rows.push({ key: 'man_' + label, label: `  − ${label}`, style: 'cost', formula: 'direct',
                values: Object.fromEntries(monthKeys.map(mk => [mk, -(vals[mk] || 0)])) });
    monthKeys.forEach(mk => { manualSum[mk] += vals[mk] || 0; });
  });
  const net = {};
  monthKeys.forEach(mk => { net[mk] = (gross[mk] || 0) - manualSum[mk]; });
  rows.push({ key: 'net', label: '🏁 Финансовый итог месяца', style: 'total', formula: 'direct', values: net });
  const netPct = {};
  monthKeys.forEach(mk => { netPct[mk] = revenue[mk] ? Math.round(net[mk] / revenue[mk] * 100) : 0; });
  rows.push({ key: 'net_pct', label: '   Итоговая маржа %', style: 'pct', formula: 'gross_pct', values: netPct });

  return {
    months: monthKeys.map(mk => ({ key: mk, label: monthLabels[mk] })),
    rows,
    fetched_at: loaded[0][2].fetched_at || '',
  };
}

// ── Ручные статьи затрат (Тотал) ──────────────────────────────────────────────

async function addManualCost() {
  const label = (document.getElementById('manCostLabel')?.value || '').trim();
  const amount = parseFloat(document.getElementById('manCostAmount')?.value || '0');
  const kind = document.getElementById('manCostKind')?.value || 'monthly';
  if (!label) { alert('Укажи название статьи'); return; }
  if (!amount) { alert('Укажи сумму'); return; }
  const body = { label, amount, kind };
  if (kind === 'monthly') {
    body.mk_from = document.getElementById('manCostFrom')?.value || '';
    body.mk_to = document.getElementById('manCostTo')?.value || '';
  } else {
    body.mk = document.getElementById('manCostMk')?.value || '';
  }
  const r = await fetch('/api/finance/manual_costs', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    let msg = '';
    try { msg = (await r.json()).detail || ''; } catch (e) { /* not json */ }
    alert(msg || (r.status >= 502
      ? 'Сервер перезапускается (деплой) — подожди минуту и попробуй ещё раз'
      : `Не сохранилось (HTTP ${r.status})`));
    return;
  }
  _manualCosts = null;
  _financeData.TOTAL = null;
  renderFinanceTable();
}

async function editManualCost(id, cur) {
  const v = prompt('Новая сумма, ₽:', cur);
  if (v === null) return;
  const amount = parseFloat(String(v).replace(/\s/g, '').replace(',', '.'));
  if (!amount) return;
  await fetch(`/api/finance/manual_costs/${id}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount }),
  });
  _manualCosts = null;
  _financeData.TOTAL = null;
  renderFinanceTable();
}

async function delManualCost(id) {
  await fetch(`/api/finance/manual_costs/${id}`, { method: 'DELETE' });
  _manualCosts = null;
  _financeData.TOTAL = null;
  renderFinanceTable();
}

// ── График выплат (Тотал) ────────────────────────────────────────────────────

let _payoutsData = null;

async function loadPayouts(force) {
  const box = document.getElementById('payoutsBody');
  if (!box) return;
  if (_payoutsData && !force) { renderPayouts(); return; }
  box.innerHTML = '<div class="text-center text-secondary py-3"><span class="spinner-border spinner-border-sm me-2"></span>Загружаем балансы…</div>';
  try {
    _payoutsData = await fetchJSON('/api/finance/payouts' + (force ? '?refresh=true' : ''), 60000);
    renderPayouts();
  } catch (e) {
    box.innerHTML = `<div class="text-danger small">Ошибка: ${e.message}</div>`;
  }
}

function renderPayouts() {
  const box = document.getElementById('payoutsBody');
  if (!box || !_payoutsData) return;
  const d = _payoutsData;
  let html = `<div class="d-flex flex-column gap-2">`;
  (d.items || []).forEach(it => {
    html += `<div class="d-flex align-items-start gap-2 flex-wrap" style="border-bottom:1px solid var(--border);padding-bottom:8px">
      <span class="mp-selector-dot mt-1" style="background:${it.color}"></span>
      <span class="fw-semibold" style="min-width:52px;color:var(--ink)">${it.mp}</span>
      <div class="d-flex gap-4 flex-wrap">
        ${it.balance != null ? `<span><span class="text-secondary small">Баланс кабинета:</span> <b style="color:var(--val)">${fmtRub(it.balance)}</b></span>` : ''}
        ${it.for_withdraw != null && it.for_withdraw !== it.balance ? `<span><span class="text-secondary small">К выводу:</span> <b style="color:var(--pos)">${fmtRub(it.for_withdraw)}</b></span>` : ''}
        <span><span class="text-secondary small">Ожидается к поступлению:</span> <b style="color:var(--pos)">~${fmtRub(it.upcoming || 0)}</b></span>
      </div>
      <div class="text-secondary small w-100" style="margin-left:24px">${it.note || ''}</div>
    </div>`;
  });
  html += `<div class="d-flex gap-4 flex-wrap pt-1">
    <span class="fw-semibold" style="color:var(--ink)">Итого ожидается: <span style="color:var(--pos)">~${fmtRub(d.total_upcoming || 0)}</span></span>
    ${d.total_balance ? `<span class="text-secondary">балансы (где доступны): ${fmtRub(d.total_balance)}</span>` : ''}
    <button class="btn btn-sm btn-outline-secondary py-0 ms-auto" onclick="loadPayouts(true)">↻ Обновить</button>
  </div>
  <div class="text-secondary small text-end">${d.fetched_at || ''}</div></div>`;
  box.innerHTML = html;
}

function payoutsPanel() {
  return `
  <details class="rev-fold mt-3" ontoggle="if(this.open)loadPayouts()">
    <summary>💸 График выплат — балансы кабинетов и предстоящие поступления</summary>
    <div class="card bg-card mt-2 p-3" id="payoutsBody"></div>
  </details>`;
}

// ── Сравнение площадок (Тотал): затраты в % от выручки ───────────────────────

const _CMP_CATS = [
  ['Комиссия и эквайринг',   [/комисси/i, /вознаграждени/i, /эквайринг/i, /приём и перевод/i]],
  ['Логистика и доставка',   [/логистик/i, /доставк/i]],
  ['Хранение и FBO',         [/хранени/i, /fbo/i, /приёмк/i]],
  ['Реклама и продвижение',  [/продвижени/i, /реклам/i, /буст/i, /лояльн/i]],
  ['Удержания и прочее',     [/./]],   // всё остальное
];

function mpComparePanel() {
  const cabMps = (_cab && _cab.marketplaces) || ['WB', 'OZON', 'YM'];
  const PLATS = [['WB', 'WB', '#c026d3'], ['OZON', 'Ozon', '#3b82f6'], ['YM', 'ЯМ', '#b45309']]
    .filter(([k]) => cabMps.includes(k));
  const cols = [];
  for (const [k, label, color] of PLATS) {
    const d = _financeData[k];
    if (!d || !(d.months || []).length || d.source === 'weekly') continue;
    const sum = key => (d.rows || []).filter(r => r.key === key)
      .reduce((a, r) => a + Object.values(r.values || {}).reduce((x, y) => x + (y || 0), 0), 0);
    const revenue = sum('retailAmount');
    if (revenue <= 0) continue;
    const payout = sum('bankPayment');
    const cogs = Math.abs(sum('cogs'));
    const gross = sum('gross');
    // затратные строки → категории
    const SKIP = new Set(['retailAmount', 'bankPayment', 'cogs', 'gross', 'gross_pct', 'subsidies']);
    const cats = {};
    (d.rows || []).forEach(r => {
      if (SKIP.has(r.key) || r.style === 'note' || r.style === 'pct') return;
      const total = Object.values(r.values || {}).reduce((a, v) => a + (v || 0), 0);
      if (total >= 0) return;   // берём только затраты
      const cat = _CMP_CATS.find(([, pats]) => pats.some(p => p.test(r.label || '')));
      const name = cat ? cat[0] : 'Удержания и прочее';
      cats[name] = (cats[name] || 0) + Math.abs(total);
    });
    cols.push({ k, label, color, revenue, payout, cogs, gross, cats });
  }
  if (cols.length < 2) return '';

  const pct = (v, rev) => rev > 0 ? v / rev * 100 : 0;
  const fmtPct = v => (Math.round(v * 10) / 10).toLocaleString('ru-RU') + '%';
  const cell = (v, best, worst, invert) => {
    // для затрат меньше = лучше; для маржи (invert) больше = лучше
    const isBest = invert ? v === best : v === best;
    const isWorst = invert ? v === worst : v === worst;
    const clr = isBest ? 'var(--pos)' : isWorst ? 'var(--neg)' : 'var(--ink)';
    return `<td class="text-end" style="padding:5px 14px"><span style="color:${clr};font-weight:${isBest || isWorst ? 700 : 500}">${fmtPct(v)}</span></td>`;
  };

  let html = `<div class="table-responsive"><table class="table table-sm mb-0" style="font-size:0.85rem">
    <thead><tr><th style="min-width:230px">Статья (% от выручки площадки)</th>`;
  cols.forEach(c => { html += `<th class="text-end" style="color:${c.color};min-width:100px">${c.label}</th>`; });
  html += `</tr></thead><tbody>`;

  _CMP_CATS.forEach(([name]) => {
    const vals = cols.map(c => pct(c.cats[name] || 0, c.revenue));
    if (!vals.some(v => v > 0.05)) return;
    const best = Math.min(...vals), worst = Math.max(...vals);
    html += `<tr><td style="color:var(--ink-2);padding:5px 12px">− ${name}</td>` +
      vals.map(v => cell(v, best, worst)).join('') + `</tr>`;
  });

  // итоги
  const totCost = cols.map(c => pct(c.revenue - c.payout, c.revenue));
  html += `<tr style="background:var(--fin-subtotal);font-weight:600"><td style="padding:6px 12px;color:var(--val)">Все затраты площадки</td>` +
    totCost.map(v => cell(v, Math.min(...totCost), Math.max(...totCost))).join('') + `</tr>`;
  const cogsP = cols.map(c => pct(c.cogs, c.revenue));
  html += `<tr><td style="color:var(--ink-2);padding:5px 12px">− Себестоимость</td>` +
    cogsP.map(v => `<td class="text-end" style="padding:5px 14px;color:var(--ink)">${fmtPct(v)}</td>`).join('') + `</tr>`;
  const grossP = cols.map(c => pct(c.gross, c.revenue));
  html += `<tr style="background:var(--fin-total);font-weight:700"><td style="padding:6px 12px;color:var(--val)">Остаётся (валовая маржа)</td>` +
    grossP.map(v => cell(v, Math.max(...grossP), Math.min(...grossP), true)).join('') + `</tr>`;
  // абсолюты для контекста
  html += `<tr><td style="color:var(--muted);padding:5px 12px;font-size:0.78rem">Выручка за период, ₽</td>` +
    cols.map(c => `<td class="text-end" style="padding:5px 14px;color:var(--dim);font-size:0.78rem">${fmtRub(Math.round(c.revenue))}</td>`).join('') + `</tr>`;
  html += `<tr><td style="color:var(--muted);padding:5px 12px;font-size:0.78rem">Валовая прибыль, ₽</td>` +
    cols.map(c => `<td class="text-end" style="padding:5px 14px;color:var(--dim);font-size:0.78rem">${fmtRub(Math.round(c.gross))}</td>`).join('') + `</tr>`;
  html += `</tbody></table></div>
  <div class="text-secondary small mt-2">За загруженный период (последние месяцы). Зелёное — лучшая площадка по статье, красное — худшая. Маржа считается от выручки площадки, поэтому напрямую показывает, где рубль выручки приносит больше.</div>`;

  return `
  <details class="rev-fold mt-3">
    <summary>⚖️ Сравнение площадок — где зарабатываем, а где теряем</summary>
    <div class="card bg-card mt-2 p-3">${html}</div>
  </details>`;
}

function manualCostsPanel(months) {
  const sortedM = [...months].sort((a, b) => a.key.localeCompare(b.key));
  const lastKey = sortedM.length ? sortedM[sortedM.length - 1].key : '';
  const mLabel = mk => (sortedM.find(m => m.key === mk) || {}).label || mk || '';
  const opts = sel => sortedM.map(m =>
    `<option value="${m.key}"${m.key === sel ? ' selected' : ''}>${m.label}</option>`).join('');
  const items = ((_manualCosts && _manualCosts.items) || [])
    .slice().sort((a, b) =>
      ((a.kind === 'monthly' ? 0 : 1) - (b.kind === 'monthly' ? 0 : 1))
      || String(b.mk_from || b.mk || '').localeCompare(String(a.mk_from || a.mk || ''))
      || a.label.localeCompare(b.label));
  let list = '';
  if (items.length) {
    list = `<div class="mt-2 d-flex flex-column gap-1">` + items.map(it => {
      const monthly = (it.kind || 'once') === 'monthly';
      const period = monthly
        ? `ежемес. с ${mLabel(it.mk_from || it.mk)}${it.mk_to ? ` по ${mLabel(it.mk_to)}` : ''}`
        : mLabel(it.mk);
      return `
      <div class="d-flex align-items-center gap-2 small">
        <span class="text-secondary" style="min-width:170px">${period}</span>
        <span style="min-width:220px">${esc(it.label)}</span>
        <span style="color:var(--neg)">−${fmtRub(it.amount)}${monthly ? '/мес' : ''}</span>
        <button class="btn btn-sm btn-outline-secondary py-0 px-1" style="font-size:.7rem;line-height:1.2"
                onclick="editManualCost(${it.id}, ${it.amount})" title="Изменить сумму">✎</button>
        <button class="btn btn-sm btn-outline-danger py-0 px-1" style="font-size:.7rem;line-height:1.2"
                onclick="delManualCost(${it.id})" title="Удалить">✕</button>
      </div>`;
    }).join('') + `</div>`;
  }
  const selCls = 'form-select form-select-sm bg-dark text-white border-secondary';
  return `
  <details class="rev-fold mt-3">
    <summary>➕ Ручные статьи затрат <span class="text-secondary small fw-normal">(аренда, зарплаты и т.д. — вычитаются из валовой в «Финансовый итог месяца»)</span></summary>
    <div class="card bg-card mt-2 p-3">
    <div class="d-flex gap-2 flex-wrap align-items-center">
      <select id="manCostKind" class="${selCls}" style="width:135px"
              onchange="document.getElementById('manCostMonthly').style.display=this.value==='monthly'?'inline-flex':'none';document.getElementById('manCostOnce').style.display=this.value==='once'?'inline-flex':'none'">
        <option value="monthly">Ежемесячно</option>
        <option value="once">Разово</option>
      </select>
      <input id="manCostLabel" class="form-control form-control-sm bg-dark text-white border-secondary" style="width:240px" placeholder="Название (напр. ЗП)">
      <input id="manCostAmount" type="number" min="0" step="100" class="form-control form-control-sm bg-dark text-white border-secondary" style="width:130px" placeholder="Сумма ₽">
      <span id="manCostMonthly" style="display:inline-flex;gap:6px;align-items:center">
        <span class="text-secondary small">с</span>
        <select id="manCostFrom" class="${selCls}" style="width:120px">${opts(lastKey)}</select>
        <span class="text-secondary small">по</span>
        <select id="manCostTo" class="${selCls}" style="width:125px"><option value="" selected>бессрочно</option>${opts('')}</select>
      </span>
      <span id="manCostOnce" style="display:none;gap:6px;align-items:center">
        <span class="text-secondary small">месяц</span>
        <select id="manCostMk" class="${selCls}" style="width:120px">${opts(lastKey)}</select>
      </span>
      <button class="btn btn-sm btn-outline-success" onclick="addManualCost()">Добавить</button>
    </div>
    <div class="text-secondary small mt-2">Ежемесячная статья попадает во все месяцы периода автоматически — в том числе в будущие. Разовая — только в выбранный месяц.</div>
    ${list}
    </div>
  </details>`;
}

function renderFinanceTable() {
  const wrap = document.getElementById('financeTableWrap');
  if (!wrap) return;
  _finBrandFill();

  const mp = _finKey(_financeMp);
  if (!_financeData[mp]) {
    wrap.innerHTML = '<div class="text-center text-secondary py-5"><span class="spinner-border me-2"></span>Загрузка P&L…</div>';
    loadFinanceMp(mp).then(() => renderFinanceTable());
    return;
  }

  const d = _financeData[mp];
  if (d.message) {
    wrap.innerHTML = `<div class="alert alert-info mt-3">${d.message}</div>`;
    if (d.message.includes('⏳')) {
      // отчёт собирается на бэке — перепроверяем через 20с
      setTimeout(() => {
        _financeData[mp] = null;
        _financeData.TOTAL = null;
        if (_financeMp === mp) renderFinanceTable(); else loadFinanceMp(mp);
      }, 20000);
    }
    return;
  }
  if (d.error)   { wrap.innerHTML = `<div class="alert alert-danger mt-3">Не удалось загрузить P&L: ${esc(d.error)}<br><span class="small">Нажми «Обновить» или повтори через минуту.</span></div>`; return; }

  // WB: пока точный (детальный) отчёт не собран — не показываем приблизительные
  // недельные цифры вовсе: либо правильные данные, либо экран загрузки
  if (mp === 'WB' && d.source === 'weekly') {
    if (d.detail_error) {
      wrap.innerHTML = `<div class="alert alert-danger mt-3">⚠ Не удалось загрузить детальный отчёт WB: ${d.detail_error}<br>
        <span class="small text-secondary">Повторная попытка выполняется автоматически.</span></div>`;
    } else {
      wrap.innerHTML = `<div class="text-center text-secondary py-5">
        <div class="spinner-border mb-3" style="color:#c026d3"></div>
        <div class="fw-semibold text-white mb-1">Собираем точный отчёт WB</div>
        <div class="small">Загружаем детализацию по датам операций (обычно 1-2 минуты).<br>
        Страница обновится автоматически.</div></div>`;
    }
    if (!_wbPnlPolling) {
      _wbPnlPolling = true;
      setTimeout(() => {
        _wbPnlPolling = false;
        _financeData.WB = null;
        _financeData.TOTAL = null;
        if (_financeMp === 'WB') renderFinanceTable(); else loadFinanceMp('WB');
      }, 20000);
    }
    return;
  }

  const rows = d.rows || [];
  // Хронология слева направо (как в заказах): старые месяцы слева, свежие справа
  let months = [...(d.months || [])].sort((a, b) => a.key.localeCompare(b.key));
  if (_finCompact && months.length > 2) months = months.slice(-2);
  if (!months.length) { wrap.innerHTML = '<div class="text-secondary text-center py-4">Данных нет</div>'; return; }

  const MP_COLOR = { WB: '#c026d3', OZON: '#3b82f6', YM: '#b45309', TOTAL: _G('#059669') };
  const col = MP_COLOR[mp] || '#c026d3';
  const SEP = 'border-left:2px solid var(--sep);';

  // Стили строк — читаемо, как в заказах: белые жирные цифры на ключевых строках
  const ROW_STYLE = {
    header:   `background:var(--fin-header)`,
    cost:     `background:var(--fin-cost)`,
    note:     `background:transparent;font-style:italic`,
    subtotal: `background:var(--fin-subtotal);border-top:2px solid var(--sep-strong)`,
    total:    `background:var(--fin-total);border-top:2px solid var(--pos-strong)`,
    pct:      `background:var(--fin-pct);font-style:italic`,
    normal:   `background:var(--t-row)`,
  };

  function fmtCell(key, val, style) {
    if (key === 'gross_pct' || style === 'pct') {
      const clr = val >= 20 ? 'var(--pos)' : val >= 10 ? 'var(--warn-c)' : 'var(--neg)';
      return `<span style="color:${clr};font-weight:700">${val}%</span>`;
    }
    if (val === 0) return `<span class="text-muted small">—</span>`;
    if (key === 'advert_bonus') {
      return `<span style="color:var(--pos-soft)">${fmtRub(Math.abs(val))}</span>`;
    }
    if (key === 'advert_balance') {
      return `<span style="color:var(--dim)">${fmtRub(Math.abs(val))}</span>`;
    }
    // ключевые строки — белым жирным, затраты — светлым с красным минусом
    const emphasized = style === 'header' || style === 'subtotal' || style === 'total';
    if (emphasized) {
      const c = key === 'gross' || key === 'bankPayment' ? 'var(--pos)' : 'var(--val)';
      return `<span style="color:${c};font-weight:700">${val < 0 ? '−' : ''}${fmtRub(Math.abs(val))}</span>`;
    }
    if (val < 0) {
      return `<span style="color:var(--ink)"><span style="color:var(--neg)">−</span>${fmtRub(Math.abs(val))}</span>`;
    }
    return `<span style="color:var(--ink)">${fmtRub(val)}</span>`;
  }

  // Итоговая колонка — по видимым месяцам
  function rowTotal(row) {
    if (row.formula === 'gross_pct') return null; // % не суммируется
    return months.reduce((a, m) => a + (row.values[m.key] || 0), 0);
  }

  let html = `<div class="table-responsive"><table class="table table-sm align-middle mb-0 text-nowrap" style="font-size:0.85rem">`;

  // thead
  html += `<thead><tr>
    <th style="min-width:230px;position:sticky;left:0;background:var(--t-sticky);z-index:2">Статья</th>`;
  months.forEach(m => {
    html += `<th class="text-end" style="${SEP}min-width:112px">${m.label}</th>`;
  });
  html += `<th class="text-end" style="${SEP}min-width:124px;color:${col}">Итого</th>`;
  html += `</tr></thead><tbody>`;

  rows.forEach(row => {
    const st = ROW_STYLE[row.style] || ROW_STYLE.normal;
    const stickyBg = (row.style === 'total') ? 'var(--fin-total)'
                   : (row.style === 'subtotal') ? 'var(--fin-subtotal)'
                   : (row.style === 'header') ? 'var(--fin-header)' : 'var(--t-sticky)';
    const labelStyle = (row.style === 'note') ? 'color:var(--pos-soft);font-size:0.78rem' :
                       (row.style === 'cost') ? 'color:var(--ink-2)' : 'color:var(--val);font-weight:600';
    html += `<tr style="${st}">`;
    html += `<td style="position:sticky;left:0;background:${stickyBg};padding:6px 12px;${labelStyle}">${row.label}</td>`;
    months.forEach(m => {
      const v = row.values[m.key] ?? 0;
      html += `<td class="text-end" style="${SEP}padding:5px 12px">${fmtCell(row.key, v, row.style)}</td>`;
    });
    // итоговая колонка
    const tot = rowTotal(row);
    if (tot !== null) {
      html += `<td class="text-end" style="${SEP}padding:5px 12px;background:rgba(201,168,76,.04)">${fmtCell(row.key, tot, row.style === 'cost' ? 'cost' : row.style)}</td>`;
    } else {
      // маржа итого считается от суммарных значений
      const gross = rows.find(r => r.key === (row.key === 'net_pct' ? 'net' : 'gross'));
      const retail = rows.find(r => r.key === 'retailAmount');
      const gTot = gross ? rowTotal(gross) : 0;
      const rTot = retail ? rowTotal(retail) : 0;
      const pct = rTot > 0 ? Math.round(gTot / rTot * 100) : 0;
      const clr = pct >= 20 ? 'var(--pos)' : pct >= 10 ? 'var(--warn-c)' : 'var(--neg)';
      html += `<td class="text-end fw-bold" style="${SEP}padding:5px 12px"><span style="color:${clr}">${pct}%</span></td>`;
    }
    html += `</tr>`;
  });

  html += `</tbody></table></div>`;
  // предупреждаем только если себестоимости реально нет в цифрах:
  // флаг cogs_loaded может отсутствовать в сводных/восстановленных данных
  const cogsRow = rows.find(r => r.key === 'cogs');
  const cogsEmpty = !cogsRow || !Object.values(cogsRow.values || {}).some(v => Math.abs(v) > 0);
  if (!d.cogs_loaded && cogsEmpty) {
    html += `<div class="text-warning small mt-2">⚠ Себестоимость не загружена — строка COGS показывает 0. Загрузите справочник через раздел загрузки.</div>`;
  }
  if (mp === 'WB' && d.detail_upto) {
    const tail = d.tail_days
      ? ` Продажи после этой даты (${d.tail_days} дн.) добавлены из оперативных данных — комиссия и логистика по ним уточнятся после формирования недельного отчёта WB.`
      : '';
    html += `<div class="text-secondary small mt-2">Отчёт реализации WB сформирован по ${d.detail_upto}.${tail}</div>`;
  }
  if (d.fetched_at) html += `<div class="text-secondary text-end small mt-1">Обновлено: ${d.fetched_at}</div>`;
  if (d.brand_note) html += `<div class="small text-secondary mt-2">${esc(d.brand_note)}</div>`;
  if ((mp === 'WB' || mp === 'OZON') && !d.brand_note) {
    html += `<div id="finRecon" class="mt-3 small text-secondary">Сверка с отчётами площадки…</div>`;
    setTimeout(() => loadFinRecon(mp), 50);
  }
  if (mp === 'TOTAL') html += manualCostsPanel(d.months || []) + payoutsPanel() + mpComparePanel();
  wrap.innerHTML = html;
}

// ── Юнит-экономика WB ─────────────────────────────────────────────────────────

let _unitData = null;
let _unitMetric = 'gross';
let _unitMp = 'WB';                            // WB | OZON
const _unitDataByMp = {};                      // кэш ответов по площадке
// доп. колонки юнитки: остатки, дни до OOS, статус рекламы Ozon
const _unitExtras = {};                        // mp → ответ /api/finance/unit_extras
const _unitExtrasLoading = {};
async function _unitLoadExtras(mp) {
  if (mp === 'YM' || _unitExtrasLoading[mp]) return;
  const have = _unitExtras[mp];
  if (have && Date.now() - (have._at || 0) < (have.building ? 25000 : 10 * 60 * 1000)) return;
  _unitExtrasLoading[mp] = true;
  try {
    const d = await fetchJSON(`/api/finance/unit_extras?mp=${mp === 'OZON' ? 'OZON' : 'WB'}`, 60000);
    d._at = Date.now();
    _unitExtras[mp] = d;
    if (d.building) setTimeout(() => { if (_unitExtras[mp]) _unitExtras[mp]._at = 0; _unitLoadExtras(mp); }, 30000);
    if (currentTab === 'unit' && _unitMp === mp && _unitMode === 'month') renderUnitTable();
  } catch (e) { /* доп. колонки не критичны */ }
  finally { _unitExtrasLoading[mp] = false; }
}
function _unitExtraOf(r, kind) {
  const ex = _unitExtras[_unitMp];
  const m = ex && ex[kind];
  if (!m || !r || !r.sku) return null;
  return m[String(r.sku).toUpperCase()] || null;
}

function setUnitMp(mp) {
  if (_unitMp === mp) return;
  _unitMp = mp;
  _unitMonth = null;
  _unitData = _unitDataByMp[mp] || null;
  ['WB', 'OZON', 'YM'].forEach(k => {
    const el = document.getElementById('unitMp' + k);
    if (el) el.classList.toggle('active', k === mp);
  });
  loadUnitEconomics();
}
let _unitMode = 'month';                       // month — как в Excel; dyn — динамика
let _unitMonth = null;                         // выбранный месяц, 'ALL' или 'RANGE'
let _unitFrom = null, _unitTo = null;          // границы диапазона (режим 'RANGE')

function _unitSelMonths(months) {
  if (_unitMonth === 'ALL' || _unitMonth === 'RANGE_DAYS') return months;
  if (_unitMonth === 'RANGE') {
    const keys = months.map(m => m.key);
    const f = _unitFrom || keys[0], t = _unitTo || keys[keys.length - 1];
    const [lo, hi] = f <= t ? [f, t] : [t, f];
    return months.filter(m => m.key >= lo && m.key <= hi);
  }
  return months.filter(m => m.key === _unitMonth);
}

function setUnitRange(which, val) {
  if (which === 'from') _unitFrom = val; else _unitTo = val;
  _unitMonth = 'RANGE';
  renderUnitTable();
}

// ── дневной диапазон: отдельная выборка с бэка (WB) ─────────────────────────
let _unitDaysData = null;
async function loadUnitDays() {
  const f = document.getElementById('unitDayFrom')?.value;
  const t = document.getElementById('unitDayTo')?.value;
  if (!f || !t) { alert('Выбери обе даты'); return; }
  const wrap = document.getElementById('unitTableWrap');
  wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border"></span></div>';
  try {
    const d = await (await fetch(`/api/finance/wb/unit_days?date_from=${f}&date_to=${t}`)).json();
    if (d.error || d.message) { wrap.innerHTML = `<div class="alert alert-warning">${esc(d.error || d.message)}</div>`; return; }
    _unitDaysData = d;
    _unitData = d;
    _unitMonth = 'RANGE_DAYS';
    renderUnitTable();
  } catch (e) { wrap.innerHTML = `<div class="alert alert-warning">${esc(e.message)}</div>`; }
}

function unitDaysBack() {
  _unitDaysData = null;
  _unitMonth = null;
  _unitData = _unitDataByMp[_unitMp] || null;
  if (_unitData) renderUnitTable(); else loadUnitEconomics();
}
let _unitTax = parseFloat(localStorage.getItem('unit_tax_profit_pct') || '0');
const _unitExpanded = new Set();

function setUnitTax(v) {
  _unitTax = Math.max(0, parseFloat(v) || 0);
  localStorage.setItem('unit_tax_profit_pct', String(_unitTax));
  renderUnitTable();
}

function toggleUnitMode() {
  _unitMode = _unitMode === 'month' ? 'dyn' : 'month';
  const btn = document.getElementById('unitModeBtn');
  if (btn) btn.textContent = _unitMode === 'month' ? '📈 Динамика по месяцам' : '📋 Помесячная таблица';
  renderUnitTable();
}

function setUnitMonth(mk) {
  _unitMonth = mk;
  renderUnitTable();
}

const UNIT_METRICS = [
  ['gross',   'Валовая прибыль'],
  ['margin',  'Маржа %'],
  ['revenue', 'Выручка'],
  ['qty',     'Штуки'],
  ['advert',  'Продвижение'],
  ['cogs',    'Себестоимость'],
];

// строки развёрнутого P&L артикула
const UNIT_PNL_ROWS = [
  ['revenue',    'Выручка (до СПП)',        'var(--val)'],
  ['commission', '− Комиссия и эквайринг',  'var(--neg)'],
  ['delivery',   '− Логистика',             'var(--neg)'],
  ['storage',    '− Хранение',              'var(--neg)'],
  ['penalty',    '− Штрафы',                'var(--warn-c)'],
  ['deductions', '− Удержания (распр.)',    'var(--warn-c)'],
  ['advert',     '− Продвижение (распр.)',  '#c084fc'],
  ['payout',     'К перечислению',          'var(--pos)'],
  ['cogs',       '− Себестоимость',         'var(--neg)'],
  ['gross',      'Валовая прибыль',         'var(--pos)'],
  ['margin',     'Маржа %',                 'var(--pos)'],
  ['qty',        'Штук',                    'var(--ink-2)'],
];

async function loadUnitEconomics() {
  const wrap = document.getElementById('unitTableWrap');
  if (_unitData) { renderUnitTable(); return; }
  if (wrap) wrap.innerHTML = '<div class="text-center text-secondary py-5"><span class="spinner-border me-2"></span>Собираем юнит-экономику…</div>';
  const mp = _unitMp;
  try {
    const url = { OZON: '/api/finance/ozon/unit', YM: '/api/finance/ym/unit' }[mp] || '/api/finance/wb/unit';
    const d = await fetchJSON(url, 120000);
    if (mp !== _unitMp) return;   // пока грузили — переключили площадку
    if (d.message) {
      if (wrap) wrap.innerHTML = `<div class="alert alert-info mt-3">${d.message}</div>`;
      setTimeout(() => { if (currentTab === 'unit' && mp === _unitMp) loadUnitEconomics(); }, 20000);
      return;
    }
    _unitData = _unitDataByMp[mp] = d;
    renderUnitTable();
  } catch (e) {
    if (wrap) wrap.innerHTML = `<div class="alert alert-danger mt-3">Ошибка: ${e.message}</div>`;
  }
}

// фильтр по артикулу: товары + итоги, пересчитанные по найденным товарам
let _unitQ = '', _unitQTimer = null;
function setUnitQ(v) {
  _unitQ = v;
  clearTimeout(_unitQTimer);
  _unitQTimer = setTimeout(renderUnitTable, 250);
}
function _unitView() {
  const all = _unitData.skus || [];
  const terms = _artTerms(_unitQ);
  if (!terms.length) return { skus: all, totals: _unitData.totals || {}, total: all.length };
  const skus = all.filter(r => _artMatch(terms, r.sku, r.nmId, r.name));
  const totals = {};
  skus.forEach(r => Object.entries(r.months || {}).forEach(([mk, c]) => {
    const t = totals[mk] = totals[mk] || {};
    Object.keys(c).forEach(k => {
      if (k === 'fbs' && c.fbs) {
        t.fbs = t.fbs || {};
        Object.keys(c.fbs).forEach(f => { t.fbs[f] = (t.fbs[f] || 0) + (c.fbs[f] || 0); });
      } else if (typeof c[k] === 'number' && k !== 'margin') t[k] = (t[k] || 0) + c[k];
    });
  }));
  Object.values(totals).forEach(t => { if (t.revenue) t.margin = Math.round((t.gross || 0) / t.revenue * 100); });
  return { skus, totals, total: all.length };
}

function setUnitMetric(m) {
  _unitMetric = m;
  renderUnitTable();
}

function toggleUnitSku(sku) {
  if (_unitExpanded.has(sku)) _unitExpanded.delete(sku); else _unitExpanded.add(sku);
  renderUnitTable();
}

function _unitFmt(key, v) {
  if (v == null) return '<span class="text-muted small">—</span>';
  if (key === 'margin') {
    const clr = v >= 20 ? 'var(--pos)' : v >= 10 ? 'var(--warn-c)' : 'var(--neg)';
    return `<span style="color:${clr};font-weight:600">${v}%</span>`;
  }
  if (key === 'qty') return `<span style="color:var(--ink)">${fmt(v)}</span>`;
  if (v === 0) return '<span class="text-muted small">—</span>';
  const isCost = ['commission','delivery','storage','acceptance','penalty','advert','deductions','cogs'].includes(key);
  if (isCost) return `<span style="color:var(--ink)"><span style="color:var(--neg)">−</span>${fmtRub(Math.abs(v))}</span>`;
  const clr = (key === 'gross' || key === 'payout') ? (v >= 0 ? 'var(--pos)' : 'var(--neg)') : 'var(--val)';
  return `<span style="color:${clr};font-weight:600">${v < 0 ? '−' : ''}${fmtRub(Math.abs(v))}</span>`;
}

function _momBadge(key, cur, prev) {
  if (prev == null || cur == null) return '';
  if (key === 'margin') {
    const d = cur - prev;
    if (!d) return '';
    const up = d > 0;
    return ` <span class="small" style="color:${up ? 'var(--pos)' : 'var(--neg)'}">${up ? '▲' : '▼'}${Math.abs(d)}пп</span>`;
  }
  if (!prev) return '';
  const pct = Math.round((cur - prev) / Math.abs(prev) * 100);
  if (!pct) return '';
  // для затрат рост — плохо (красный)
  const isCost = ['advert','cogs','commission','delivery','deductions'].includes(key);
  const up = pct > 0;
  const good = isCost ? !up : up;
  return ` <span class="small" style="color:${good ? 'var(--pos)' : 'var(--neg)'}">${up ? '▲' : '▼'}${Math.abs(pct)}%</span>`;
}

function renderUnitTable() {
  const wrap = document.getElementById('unitTableWrap');
  if (!wrap || !_unitData) return;

  const taxInput = document.getElementById('unitTaxPct');
  if (taxInput && taxInput.value === '' && _unitTax > 0) taxInput.value = _unitTax;

  // пилюли месяцев (для режима «месяц»)
  const mBox = document.getElementById('unitMonthBtns');
  if (mBox) {
    const months = _unitData.months || [];
    if (!_unitMonth) {
      // по умолчанию — прошлый (полный) месяц, а не текущий незавершённый
      const now = new Date();
      const prevKey = `${now.getFullYear() - (now.getMonth() === 0 ? 1 : 0)}-${String(now.getMonth() === 0 ? 12 : now.getMonth()).padStart(2, '0')}`;
      _unitMonth = months.find(m => m.key === prevKey) ? prevKey
                 : (months.length ? months[months.length - 1].key : 'ALL');
    }
    if (_unitMode === 'month' || _unitMode === 'perunit') {
      const rangeSel = (which, cur) => `<select class="form-select form-select-sm d-inline-block" style="width:auto;padding:2px 24px 2px 8px"
                 onchange="setUnitRange('${which}', this.value)">` +
        months.map(m => `<option value="${m.key}" ${cur === m.key ? 'selected' : ''}>${m.label}</option>`).join('') + '</select>';
      mBox.innerHTML = months.map(m =>
        `<button class="btn btn-sm btn-outline-info ${_unitMonth === m.key ? 'active' : ''}"
                 onclick="setUnitMonth('${m.key}')">${m.label}</button>`).join('') +
        `<button class="btn btn-sm btn-outline-info ${_unitMonth === 'ALL' ? 'active' : ''}"
                 onclick="setUnitMonth('ALL')">Σ Период</button>` +
        `<span class="ms-2 ${_unitMonth === 'RANGE' ? '' : 'text-secondary'}" style="white-space:nowrap">от ` +
        rangeSel('from', _unitFrom || (months[0] || {}).key) + ' до ' +
        rangeSel('to', _unitTo || (months[months.length - 1] || {}).key) + '</span>' +
        (_unitMp === 'WB' ? `<span class="ms-3" style="white-space:nowrap">дни: <input type="date" id="unitDayFrom" class="form-control form-control-sm d-inline-block" style="width:auto;padding:2px 6px">
          – <input type="date" id="unitDayTo" class="form-control form-control-sm d-inline-block" style="width:auto;padding:2px 6px">
          <button class="btn btn-sm btn-outline-info" onclick="loadUnitDays()">Показать</button>` +
          (_unitMonth === 'RANGE_DAYS' ? ' <button class="btn btn-sm btn-outline-secondary" onclick="unitDaysBack()">↩ к месяцам</button>' : '') + '</span>' : '');
    } else {
      mBox.innerHTML = '';
    }
  }

  const qInfo = document.getElementById('unitQInfo');
  if (qInfo) {
    const v = _artTerms(_unitQ).length ? _unitView() : null;
    qInfo.textContent = v ? `найдено ${v.skus.length} из ${v.total}` : '';
  }

  if (_unitMode === 'month') { renderUnitMonth(); return; }
  renderUnitDynamics();
}

// ── Режим «На единицу»: цена покупателя (редактируемая) → прибыль на штуку ─────
let _perUnitBase = {};          // sku → фикс. затраты на единицу
let _perUnitPrice = {};         // sku → изменённая цена (ручная правка)

function renderUnitPerUnit() {
  const wrap = document.getElementById('unitTableWrap');
  const months = _unitData.months || [];
  const selMonths = _unitSelMonths(months);
  const skus = _unitView().skus;
  _perUnitBase = {};

  const rows = [];
  skus.forEach(r => {
    const c = _unitCellSum(r.months, selMonths);
    const qty = c.qty || 0;
    if (qty <= 0 || !c.revenue) return;
    const per = k => (c[k] || 0) / qty;               // средняя величина на штуку
    const price0 = Math.round(per('revenue'));         // цена до СПП = выручка/шт
    const commPct = c.revenue ? (c.commission || 0) / c.revenue : 0;  // доля комиссии
    const base = {
      sku: r.sku, nmId: r.nmId, name: r.name, brand: r.brand,
      price0,
      commPct,                                         // комиссия масштабируется с ценой
      acqPct: c.revenue ? (c.acquiring || 0) / c.revenue : 0,
      logist: per('delivery'), storage: per('storage'),
      advert: Math.max(0, per('advert') - per('advert_bonus')),   // за вычетом компенсации баллами
      other: per('deductions') + per('penalty') + per('acceptance'),
      cogs: r.unitCost || per('cogs'),
    };
    _perUnitBase[r.sku] = base;
    rows.push(base);
  });

  // группировка как везде
  const groupMap = {};
  rows.forEach(b => {
    const g = articleGroup({ supplierArticle: b.sku, brand: b.brand });
    (groupMap[g] = groupMap[g] || []).push(b);
  });
  const orderedGroups = GROUP_ORDER.filter(g => groupMap[g]).map(g => [g, groupMap[g]]);

  const COLS = ['Артикул', 'Название', 'Цена, ₽ (правьте)', 'Комиссия', 'Логистика',
                'Хранение', 'Продвиж.', 'Эквайринг', 'Проч.', 'Себес.',
                _unitTax > 0 ? `Налог ${_unitTax}%` : 'Налог', 'Прибыль/ед', 'Маржа %'];
  let html = `<div class="text-secondary small mb-2">Цена — средняя за период (до СПП). Правьте её, чтобы проверить: продаём в плюс или минус. Комиссия и эквайринг пересчитываются от цены (%), остальные затраты фиксированы на штуку.</div>`;
  html += `<div class="table-responsive"><table class="table table-sm align-middle mb-0 text-nowrap" style="font-size:0.83rem"><thead><tr>`
    + COLS.map((l, i) => `<th class="${i > 1 ? 'text-end' : ''}" style="${i > 2 ? 'border-left:1px solid var(--sep);' : ''}">${l}</th>`).join('')
    + `</tr></thead><tbody>`;

  const puGroup = (gname, list) => `<tr style="background:var(--surface-3);font-weight:600"><td colspan="${COLS.length}" style="padding:6px 10px;color:var(--val)">${esc(gname)} <span class="text-secondary small">(${list.length} арт.)</span></td></tr>`;
  const puItem = b => {
      let html = '';
      const price = _perUnitPrice[b.sku] != null ? _perUnitPrice[b.sku] : b.price0;
      html += `<tr style="background:var(--t-row)" data-sku="${esc(b.sku)}">
        <td style="padding:5px 10px"><code style="color:var(--val-soft)">${esc(b.sku)}</code></td>
        <td style="padding:5px 10px;max-width:300px;overflow:hidden;text-overflow:ellipsis"><span class="text-secondary small">${esc(b.name || '')}</span></td>
        <td class="text-end" style="padding:3px 6px;border-left:1px solid var(--sep)">
          <input type="number" value="${price}" oninput="recalcPerUnit('${esc(b.sku)}', this.value)"
                 style="width:82px;text-align:right;background:rgba(201,168,76,.08);border:1px solid var(--border);border-radius:6px;color:var(--ink);padding:2px 6px"></td>
        <td class="text-end pu-comm" style="padding:5px 10px;border-left:1px solid var(--sep)"></td>
        <td class="text-end" style="padding:5px 10px"><span style="color:var(--neg)">−</span>${fmtRub(Math.round(b.logist))}</td>
        <td class="text-end" style="padding:5px 10px"><span style="color:var(--neg)">−</span>${fmtRub(Math.round(b.storage))}</td>
        <td class="text-end" style="padding:5px 10px"><span style="color:var(--neg)">−</span>${fmtRub(Math.round(b.advert))}</td>
        <td class="text-end pu-acq" style="padding:5px 10px"></td>
        <td class="text-end" style="padding:5px 10px"><span style="color:var(--neg)">−</span>${fmtRub(Math.round(b.other))}</td>
        <td class="text-end" style="padding:5px 10px;background:rgba(201,168,76,.05)">${b.cogs ? '<span style="color:var(--neg)">−</span>' + fmtRub(Math.round(b.cogs)) : '—'}</td>
        <td class="text-end pu-tax" style="padding:5px 10px"></td>
        <td class="text-end pu-profit" style="padding:5px 10px;border-left:1px solid var(--sep)"></td>
        <td class="text-end pu-margin" style="padding:5px 10px"></td>
      </tr>`;
      return html;
  };
  if (treeOn('unit')) {
    html += treeRows(rows.slice().sort((a, b) => b.price0 - a.price0),
      { sku: b => b.sku, brand: b => b.brand, group: puGroup, item: puItem });
  } else {
    orderedGroups.forEach(([gname, list]) => {
      list.sort((a, b) => b.price0 - a.price0);
      html += puGroup(gname, list);
      list.forEach(b => { html += puItem(b); });
    });
  }
  html += `</tbody></table></div>`;
  wrap.innerHTML = html;
  // первичный расчёт всех строк
  Object.keys(_perUnitBase).forEach(sku => recalcPerUnit(sku,
    _perUnitPrice[sku] != null ? _perUnitPrice[sku] : _perUnitBase[sku].price0, true));
}

function recalcPerUnit(sku, priceVal, silent) {
  const b = _perUnitBase[sku];
  if (!b) return;
  const price = Math.max(0, parseFloat(priceVal) || 0);
  if (!silent) _perUnitPrice[sku] = price;
  const comm = price * b.commPct;
  const acq = price * b.acqPct;
  const grossBeforeTax = price - comm - acq - b.logist - b.storage - b.advert - b.other - b.cogs;
  const tax = _unitTax > 0 ? Math.max(grossBeforeTax, 0) * _unitTax / 100 : 0;
  const profit = grossBeforeTax - tax;
  const margin = price > 0 ? Math.round(profit / price * 100) : 0;
  const row = document.querySelector(`tr[data-sku="${CSS.escape(sku)}"]`);
  if (!row) return;
  row.querySelector('.pu-comm').innerHTML = `<span style="color:var(--neg)">−</span>${fmtRub(Math.round(comm))}`;
  row.querySelector('.pu-acq').innerHTML = acq ? `<span style="color:var(--neg)">−</span>${fmtRub(Math.round(acq))}` : '<span class="text-muted small">—</span>';
  row.querySelector('.pu-tax').innerHTML = tax ? `<span style="color:var(--neg)">−</span>${fmtRub(Math.round(tax))}` : '<span class="text-muted small">—</span>';
  const pclr = profit >= 0 ? 'var(--pos)' : 'var(--neg)';
  row.querySelector('.pu-profit').innerHTML = `<span style="color:${pclr};font-weight:700">${profit < 0 ? '−' : ''}${fmtRub(Math.abs(Math.round(profit)))}</span>`;
  const mclr = margin >= 20 ? 'var(--pos)' : margin >= 0 ? 'var(--warn-c)' : 'var(--neg)';
  row.querySelector('.pu-margin').innerHTML = `<span style="color:${mclr};font-weight:700">${margin}%</span>`;
  row.style.background = profit < 0 ? 'rgba(248,113,113,.07)' : 'var(--t-row)';
}

// ── Режим «месяц»: формат управленческой таблицы (как Excel владельца) ────────

function _unitCellSum(cells, months) {
  // суммирует ячейки выбранных месяцев в один объект
  const out = {};
  months.forEach(m => {
    const c = cells[m.key];
    if (!c) return;
    Object.keys(c).forEach(k => {
      if (k === 'fbs' && c.fbs) {           // разрез по схеме FBS — вложенный
        out.fbs = out.fbs || {};
        Object.keys(c.fbs).forEach(f => { out.fbs[f] = (out.fbs[f] || 0) + c.fbs[f]; });
        return;
      }
      if (typeof c[k] === 'number') out[k] = (out[k] || 0) + c[k];
    });
  });
  if (out.revenue) out.margin = Math.round((out.gross || 0) / out.revenue * 100);
  return out;
}

function renderUnitMonth() {
  const wrap = document.getElementById('unitTableWrap');
  const months = _unitData.months || [];
  const selMonths = _unitSelMonths(months);
  const _uv = _unitView();
  const skus = _uv.skus;
  const totalsCell = _unitCellSum(_uv.totals, selMonths);

  const isOz = _unitMp === 'OZON';
  const isYm = _unitMp === 'YM';
  const COLS = [
    ['nm',         isOz ? 'SKU Ozon' : isYm ? 'SKU' : 'Артикул WB'],
    ['name',       'Название'],
    ['unitCost',   'Себес. ед.'],
    ...(isYm ? [] : [['stock', 'Остаток FBO+FBS'], ['oos', 'Дней до OOS']]),
    ['qty',        'Шт'],
    ['revenue',    'Выкупы, ₽'],
    ['cogs',       'Себес., ₽'],
    ['delivery',   isYm ? 'Доставка' : 'Логистика FBO+FBS'],
    ['storage',    isOz ? 'Услуги FBO' : 'Хранение'],
    ['commission', isOz ? 'Комиссия Ozon' : isYm ? 'Комиссия ЯМ' : 'Комиссия WB'],
    ['acquiring',  'Эквайринг'],
    ['advert',     'Продвижение'],
    ['drr',        'ДРР %'],
    ...(isOz ? [['ads', 'Реклама Ozon']] : []),
    ['other',      'Удерж./проч.'],
    ['tax',        _unitTax > 0 ? `Налог ${_unitTax}% с приб.` : 'Налог (—)'],
    ['profit',     'Прибыль/убыток'],
    ['roi',        'ROI %'],
  ];

  function derive(c) {
    if (!c || !Object.keys(c).length) return null;
    const other = (c.deductions || 0) + (c.penalty || 0) + (c.acceptance || 0);
    // налог — с прибыли (доходы-расходы), только с положительной
    const tax = _unitTax > 0 ? Math.max(c.gross || 0, 0) * _unitTax / 100 : 0;
    const profit = (c.gross || 0) - tax;
    const roi = (c.cogs || 0) > 0 ? Math.round(profit / c.cogs * 100) : null;
    return { ...c, other, tax, profit, roi };
  }

  function cell(key, d, r) {
    if (key === 'nm')   return `<td style="padding:5px 10px"><code style="color:var(--dim)">${r?.nmId || '—'}</code></td>`;
    if (key === 'name') return `<td style="padding:5px 10px;max-width:340px;overflow:hidden;text-overflow:ellipsis">
        <code style="color:var(--val-soft)">${r?.sku || ''}</code> <span class="text-secondary small">${r?.name || ''}</span></td>`;
    if (key === 'unitCost') {
      // закупка менялась по месяцам — показываем среднюю за выбранный период
      const v = _unitData.cost_by_month && d && d.qty > 0 && d.cogs > 0 ? Math.round(d.cogs / d.qty) : r?.unitCost;
      return `<td class="text-end" style="padding:5px 10px;background:rgba(201,168,76,.05)">${v ? fmtRub(v) : '—'}</td>`;
    }
    if (key === 'stock') {
      if (!r) {
        const v = d && d.__stock;
        return `<td class="text-end" style="padding:5px 10px">${v ? fmt(v) : '<span class="text-muted small">—</span>'}</td>`;
      }
      const x = _unitExtraOf(r, 'stocks');
      if (!x) return `<td class="text-end" style="padding:5px 10px"><span class="text-muted small" title="${_unitExtras[_unitMp] ? 'Нет остатка на складах (или артикул не найден в остатках)' : 'Загружаем остатки…'}">${_unitExtras[_unitMp] ? '—' : '…'}</span></td>`;
      return `<td class="text-end" style="padding:5px 10px" title="FBO ${fmt(x.fbo || 0)} · FBS ${fmt(x.fbs || 0)}">${fmt(x.total || 0)}
        <div class="small text-secondary" style="line-height:1">${fmt(x.fbo || 0)} / ${fmt(x.fbs || 0)}</div></td>`;
    }
    if (key === 'oos') {
      if (!r) return `<td></td>`;
      const x = _unitExtraOf(r, 'stocks');
      const vd = (_unitExtras[_unitMp] || {}).vel_days || 14;
      if (!x || !x.per_day) {
        const t = x && x.total ? 'нет заказов' : '—';
        return `<td class="text-end" style="padding:5px 10px"><span class="text-muted small">${t}</span></td>`;
      }
      const dd = x.days ?? 0;
      const clr = dd <= 14 ? 'var(--neg)' : dd <= 30 ? 'var(--warn-c)' : 'var(--pos)';
      return `<td class="text-end" style="padding:5px 10px" title="Заказов в день: ${x.per_day} (среднее за ${vd} дн.)"><span style="color:${clr};font-weight:600">${dd > 365 ? '365+' : fmt(dd)}</span></td>`;
    }
    if (key === 'ads') {
      if (!r) return `<td></td>`;
      const ex = _unitExtras.OZON;
      if (!ex) return `<td class="small text-muted" style="padding:5px 10px">…</td>`;
      if (!ex.ads) return `<td class="small text-muted" style="padding:5px 10px" title="${esc((ex.warnings || []).join('; '))}">нет данных</td>`;
      const a = _unitExtraOf(r, 'ads');
      const st = a ? a.status : 'red';
      const dot = { green: '#22c55e', yellow: '#eab308', red: '#ef4444' }[st];
      const label = { green: 'идёт', yellow: 'на стопе', red: 'нет' }[st];
      const camps = a ? a.campaigns : [];
      const first = camps[0];
      const tip = camps.map(c => `${c.title} — ${c.state} (${c.type})`).join('\n') || 'Товар не участвует ни в одной кампании';
      return `<td style="padding:5px 10px;max-width:220px;overflow:hidden;text-overflow:ellipsis" title="${esc(tip)}">
        <span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${dot};margin-right:5px"></span><span class="small">${label}</span>
        ${first ? `<div class="small text-secondary" style="overflow:hidden;text-overflow:ellipsis">${esc(first.title)}${camps.length > 1 ? ` +${camps.length - 1}` : ''}</div>` : ''}</td>`;
    }
    if (key === 'drr') {
      if (!d) return `<td class="text-end" style="padding:5px 10px"><span class="text-muted small">—</span></td>`;
      const adv = Math.abs(d.advert || 0), rev = d.revenue || 0;
      if (!adv) return `<td class="text-end" style="padding:5px 10px"><span class="text-muted small">—</span></td>`;
      if (rev <= 0) return `<td class="text-end" style="padding:5px 10px" title="Реклама без выкупов в периоде"><span style="color:var(--neg);font-weight:600">∞</span></td>`;
      const v = adv / rev * 100;
      const clr = v > 20 ? 'var(--neg)' : v > 10 ? 'var(--warn-c)' : 'var(--ink)';
      return `<td class="text-end" style="padding:5px 10px"><span style="color:${clr};font-weight:600">${v.toFixed(1)}%</span></td>`;
    }
    if (!d) return `<td class="text-end" style="padding:5px 10px"><span class="text-muted small">—</span></td>`;
    const v = d[key];
    if (key === 'qty') return `<td class="text-end" style="padding:5px 10px;color:var(--ink)">${fmt(v || 0)}</td>`;
    if (key === 'roi') {
      if (v == null) return `<td class="text-end" style="padding:5px 10px"><span class="text-muted small">—</span></td>`;
      const clr = v >= 250 ? 'var(--pos-bright)' : v >= 150 ? 'var(--pos)' : v >= 80 ? 'var(--warn-c)' : 'var(--neg)';
      const bg = v >= 150 ? 'rgba(34,197,94,.12)' : v >= 80 ? 'rgba(251,191,36,.08)' : 'rgba(248,113,113,.10)';
      return `<td class="text-end" style="padding:5px 10px;background:${bg}"><span style="color:${clr};font-weight:700">${fmt(v)}%</span></td>`;
    }
    if (key === 'profit') {
      const clr = v >= 0 ? 'var(--pos)' : 'var(--neg)';
      return `<td class="text-end" style="padding:5px 10px"><span style="color:${clr};font-weight:700">${v < 0 ? '−' : ''}${fmtRub(Math.abs(Math.round(v)))}</span></td>`;
    }
    if (key === 'revenue') return `<td class="text-end" style="padding:5px 10px"><span style="color:var(--val);font-weight:600">${fmtRub(Math.round(v || 0))}</span></td>`;
    // компенсация баллами — плюс (WB вернул на продвижение), зелёным
    if (key === 'advert_bonus') {
      if (!v) return `<td class="text-end" style="padding:5px 10px"><span class="text-muted small">—</span></td>`;
      return `<td class="text-end" style="padding:5px 10px"><span style="color:var(--pos)">+${fmtRub(Math.abs(Math.round(v)))}</span></td>`;
    }
    // затратные колонки
    if (!v) return `<td class="text-end" style="padding:5px 10px"><span class="text-muted small">—</span></td>`;
    return `<td class="text-end" style="padding:5px 10px;color:var(--ink)"><span style="color:var(--neg)">−</span>${fmtRub(Math.abs(Math.round(v)))}</td>`;
  }

  // группировка как в заказах/остатках
  const groupMap = {};
  skus.forEach(r => {
    const c = derive(_unitCellSum(r.months, selMonths));
    if (!c || (!c.revenue && !c.qty && !c.advert)) return;
    const g = articleGroup({ supplierArticle: r.sku, brand: r.brand });
    (groupMap[g] = groupMap[g] || []).push({ r, c });
  });
  Object.values(groupMap).forEach(list => list.sort((a, b) => (b.c.revenue || 0) - (a.c.revenue || 0)));
  const orderedGroups = GROUP_ORDER.filter(g => groupMap[g]).map(g => [g, groupMap[g]]);

  _unitLoadExtras(_unitMp);
  let html = `<div class="table-responsive"><table class="table table-sm align-middle mb-0 text-nowrap" style="font-size:0.83rem">`;
  html += `<thead><tr>` + COLS.map(([k, label], i) =>
    `<th class="${i > 1 ? 'text-end' : ''}" style="${i > 2 ? 'border-left:1px solid var(--sep);' : ''}min-width:${k === 'name' ? '280' : k === 'nm' ? '110' : '96'}px">${label}</th>`).join('') + `</tr></thead><tbody>`;

  // ИТОГО (сходится со вкладкой Финансы)
  const T = derive(totalsCell);
  const _stockOf = r => (_unitExtraOf(r, 'stocks') || {}).total || 0;
  if (T) T.__stock = Object.values(groupMap).flat().reduce((s, x) => s + _stockOf(x.r), 0);
  html += `<tr style="background:var(--fin-total);border-bottom:2px solid var(--pos-strong);font-weight:700">
    <td style="padding:6px 10px;color:var(--val)" colspan="2">ИТОГО ${isOz ? 'Ozon' : isYm ? 'ЯМ' : 'WB'}</td>
    <td></td>${COLS.slice(3).map(([k]) => cell(k, T, null)).join('')}</tr>`;

  const umGroup = (gname, list) => {
    const G = derive(list.reduce((acc, { c }) => {
      Object.keys(c).forEach(k => { if (typeof c[k] === 'number') acc[k] = (acc[k] || 0) + c[k]; });
      return acc;
    }, {}));
    if (G) { G.roi = G.cogs > 0 ? Math.round(G.profit / G.cogs * 100) : null; G.__stock = list.reduce((s, x) => s + _stockOf(x.r), 0); }
    return `<tr style="background:var(--surface-3);font-weight:600">
      <td colspan="3" style="padding:6px 10px;color:var(--val)">${esc(gname)} <span class="text-secondary small">(${list.length} арт.)</span></td>
      ${COLS.slice(3).map(([k]) => cell(k, G, null)).join('')}</tr>`;
  };
  // чего нет ни в одной категории: ИТОГО минус сумма товаров (хранение и штрафы
  // WB выставляет на кабинет; реклама в ИТОГО — по дате удержания, у товаров —
  // по дате показов, поэтому остаток бывает и с плюсом)
  const umRest = () => {
    const shown = Object.values(groupMap).flat();
    const rest = k => (T[k] || 0) - shown.reduce((a, x) => a + (x.c[k] || 0), 0);
    if (Math.abs(rest('profit')) < 100) return '';
    const tip = 'Хранение и штрафы WB выставляет на кабинет целиком. Реклама в ИТОГО — по дате удержания денег, а у товаров — по дате показов; разница между ними стоит здесь (может быть и с плюсом).';
    const tds = COLS.slice(3).map(([k]) => {
      const isCost = ['cogs', 'delivery', 'storage', 'commission', 'acquiring', 'advert', 'other', 'tax'].includes(k);
      const v = isCost ? -rest(k) : k === 'profit' ? rest(k) : 0;
      if (Math.abs(v) < 10) return '<td class="text-end" style="padding:5px 10px"><span class="text-muted small">—</span></td>';
      return `<td class="text-end" style="padding:5px 10px"><span style="color:${v < 0 ? 'var(--neg)' : 'var(--pos)'}">${v < 0 ? '−' : '+'}</span>${fmtRub(Math.abs(Math.round(v)))}</td>`;
    }).join('');
    return `<tr class="um-rest" style="background:var(--surface-3);font-weight:600" title="${esc(tip)}">
      <td colspan="3" style="padding:6px 10px;color:var(--val)">Расходы без привязки к товару <span class="text-secondary small">(хранение, штрафы, сдвиг рекламы)</span></td>${tds}</tr>`;
  };
  const umItem = ({ r, c }) => {
      let html = '';
      html += `<tr style="background:var(--t-row)">${COLS.map(([k]) => cell(k, c, r)).join('')}</tr>`;
      if (c.fbs && c.fbs.qty) {
        const f = c.fbs;
        const fbo = { qty: (c.qty || 0) - f.qty, rev: (c.revenue || 0) - f.revenue };
        html += `<tr style="background:var(--t-sku-row)">
          <td></td><td colspan="${COLS.length - 1}" class="small" style="padding:2px 10px;color:var(--ink-2)">
          ↳ <b>FBS</b>: ${fmt(f.qty)} шт · выкупы ${fmtRub(f.revenue)} · комиссия −${fmtRub(Math.abs(f.commission || 0))} · логистика −${fmtRub(Math.abs(f.delivery || 0))}
          <span class="text-secondary">· FBO: ${fmt(Math.max(fbo.qty, 0))} шт / ${fmtRub(Math.max(fbo.rev, 0))} · хранение и реклама общие на карточку</span></td></tr>`;
      }
      return html;
  };
  if (treeOn('unit')) {
    html += treeRows(Object.values(groupMap).flat().sort((a, b) => (b.c.revenue || 0) - (a.c.revenue || 0)),
      { sku: x => x.r.sku, brand: x => x.r.brand, group: umGroup, item: umItem });
    if (TREE.only === 'unit' && T && !_unitQ) html += umRest();
  } else {
    orderedGroups.forEach(([gname, list]) => {
      html += umGroup(gname, list);
      list.forEach(x => { html += umItem(x); });
    });
  }

  html += `</tbody></table></div>`;
  const preciseMks = _unitData.advert_precise_months || [];
  const advNote = isYm
    ? 'Все статьи — из «Отчёта по стоимости услуг» YM (построчно по SKU); услуги без SKU (буст показов, поставки) — по доле выручки'
    : isOz
    ? ((_unitMonth !== 'ALL' && preciseMks.includes(_unitMonth))
        ? 'Продвижение — фактический расход кампаний на товар (Ozon Performance: за клик + за заказ), итог месяца = начисления; прочие статьи без привязки к товару — по доле выручки'
        : 'Продвижение — по доле выручки' + (_unitData.advert_building ? ' (фактический расход по товарам собирается из Ozon Performance в фоне)' : '') + '; прочие статьи — из детализации начислений Ozon')
    : ((_unitMonth !== 'ALL' && preciseMks.includes(_unitMonth))
        ? 'Продвижение — точная раскладка по артикулам из статистики кампаний WB (fullstats)'
        : 'Продвижение — по доле выручки' + (_unitData.advert_building ? ' (точная раскладка по кампаниям собирается в фоне, ~5-10 мин)' : ''));
  if ((_unitData.months_pending || []).length) {
    html += `<div class="text-info small mt-2">⏳ ${isOz ? `Месяцы ${_unitData.months_pending.join(', ')} появятся по мере сборки SKU-разреза начислений Ozon` : `В месяцах ${_unitData.months_pending.join(', ')} реклама пока распределена по доле выручки (предварительно); точная раскладка по кампаниям WB собирается в фоне`}. Страница обновится сама.</div>`;
    if (!window._unitPendingTimer) {
      window._unitPendingTimer = setTimeout(() => {
        window._unitPendingTimer = null;
        _unitData = null;
        delete _unitDataByMp[_unitMp];
        if (currentTab === 'unit') loadUnitEconomics();
      }, 30000);
    }
  }
  const ex = _unitExtras[_unitMp];
  if (!isYm) html += `<div class="text-secondary small mt-2">Остаток — сейчас, свободный (FBO / FBS под цифрой); дни до OOS = остаток / заказы в день за ${(ex && ex.vel_days) || 14} дн.` +
    (isOz ? ' Реклама Ozon: 🟢 товар в работающей кампании, 🟡 только в остановленных/выключенных, 🔴 ни в одной; наведите — все кампании.' : '') +
    (ex && ex.built_at ? ` Обновлено ${new Date(ex.built_at).toLocaleString('ru-RU')}.` : ' Загружаем…') +
    (ex && (ex.warnings || []).length ? ` <span class="text-warning">${esc(ex.warnings.join('; '))}</span>` : '') + `</div>`;
  const taxNote = _unitTax > 0 ? `налог — ${_unitTax}% с прибыли (доходы−расходы)` : 'налог не задан (введите % сверху)';
  html += `<div class="text-secondary small mt-2">${advNote}; ${(isOz || isYm) ? '' : 'удержания — по доле выручки; '}${taxNote}; ROI = прибыль / себестоимость.` +
          (_unitData.cost_by_month ? ` Себестоимость с фулфилментом — из TrueStats, своя за каждый месяц${_unitData.cost_updated ? ` (обновлено ${esc(_unitData.cost_updated)})` : ''}.` : '') +
          (_unitData.detail_upto ? ` Отчёт реализации — по ${_unitData.detail_upto}.` : '') + `</div>`;
  wrap.innerHTML = html;
}

// ── Режим «динамика»: SKU × месяцы по выбранной метрике ───────────────────────

function renderUnitDynamics() {
  const wrap = document.getElementById('unitTableWrap');
  // кнопки метрик — инлайн над таблицей
  let metricBtns = `<div class="d-flex gap-1 flex-wrap mb-2">` + UNIT_METRICS.map(([k, label]) =>
    `<button class="btn btn-sm btn-outline-info ${k === _unitMetric ? 'active' : ''}" onclick="setUnitMetric('${k}')">${label}</button>`).join('') + `</div>`;

  const months = _unitData.months || [];
  const _uv = _unitView();
  const skus = _uv.skus;
  const totals = _uv.totals;
  const SEP = 'border-left:2px solid var(--sep);';

  let html = `<div class="table-responsive"><table class="table table-sm align-middle mb-0 text-nowrap" style="font-size:0.85rem">`;
  html += `<thead><tr>
    <th style="min-width:250px;position:sticky;left:0;background:var(--t-sticky);z-index:2">Артикул</th>`;
  months.forEach(m => { html += `<th class="text-end" style="${SEP}min-width:120px">${m.label}</th>`; });
  html += `<th class="text-end" style="${SEP}min-width:124px;color:#c026d3">Итого</th></tr></thead><tbody>`;

  function metricTotal(cells, key) {
    if (key === 'margin') {
      const g = months.reduce((a, m) => a + (cells[m.key]?.gross || 0), 0);
      const r = months.reduce((a, m) => a + (cells[m.key]?.revenue || 0), 0);
      return r > 0 ? Math.round(g / r * 100) : null;
    }
    return months.reduce((a, m) => a + (cells[m.key]?.[key] || 0), 0);
  }

  function rowCells(cells, emphasize) {
    let out = '';
    months.forEach((m, i) => {
      const cur = cells[m.key]?.[_unitMetric];
      const prev = i > 0 ? cells[months[i - 1].key]?.[_unitMetric] : null;
      out += `<td class="text-end" style="${SEP}padding:5px 12px">${_unitFmt(_unitMetric, cur)}${_momBadge(_unitMetric, cur, prev)}</td>`;
    });
    const tot = metricTotal(cells, _unitMetric);
    out += `<td class="text-end" style="${SEP}padding:5px 12px;background:rgba(201,168,76,.04)">${_unitFmt(_unitMetric, tot)}</td>`;
    return out;
  }

  // ИТОГО (сходится со вкладкой Финансы)
  html += `<tr style="background:var(--fin-total);border-bottom:2px solid var(--pos-strong)">
    <td style="position:sticky;left:0;background:var(--fin-total);padding:6px 12px;color:var(--val);font-weight:700">ИТОГО ${_unitMp === 'OZON' ? 'Ozon' : _unitMp === 'YM' ? 'ЯМ' : 'WB'}</td>
    ${rowCells(totals, true)}</tr>`;

  skus.forEach(r => {
    const expanded = _unitExpanded.has(r.sku);
    html += `<tr style="background:var(--t-row);cursor:pointer" onclick="toggleUnitSku('${r.sku}')">
      <td style="position:sticky;left:0;background:var(--t-sticky);padding:6px 12px">
        <span style="color:var(--dim)">${expanded ? '▼' : '▶'}</span>
        <code style="color:var(--val-soft)">${r.sku}</code>
        <span class="text-secondary small">${r.name || ''}</span></td>
      ${rowCells(r.months)}</tr>`;
    if (expanded) {
      UNIT_PNL_ROWS.forEach(([key, label, clr]) => {
        html += `<tr style="background:var(--fin-cost);font-size:0.8rem">
          <td style="position:sticky;left:0;background:var(--t-detail);padding:3px 12px 3px 34px;color:${clr}">${label}</td>`;
        months.forEach(m => {
          html += `<td class="text-end" style="${SEP}padding:3px 12px">${_unitFmt(key, r.months[m.key]?.[key])}</td>`;
        });
        const tot = key === 'margin'
          ? (() => { const g = months.reduce((a, m) => a + (r.months[m.key]?.gross || 0), 0);
                     const rv = months.reduce((a, m) => a + (r.months[m.key]?.revenue || 0), 0);
                     return rv > 0 ? Math.round(g / rv * 100) : null; })()
          : months.reduce((a, m) => a + (r.months[m.key]?.[key] || 0), 0);
        html += `<td class="text-end" style="${SEP}padding:3px 12px">${_unitFmt(key, tot)}</td></tr>`;
      });
    }
  });

  html += `</tbody></table></div>`;
  if (_unitData.detail_upto) {
    html += `<div class="text-secondary small mt-2">Продвижение и удержания распределены по SKU пропорционально доле выручки месяца. Отчёт реализации — по ${_unitData.detail_upto}.</div>`;
  }
  wrap.innerHTML = metricBtns + html;
}

// ── Документы (сертификаты/декларации) ───────────────────────────────────────

let _docsData = null;

async function loadDocs(refresh) {
  const wrap = document.getElementById('docsWrap');
  if (!wrap) return;
  if (_docsData && !refresh) { renderDocs(); return; }
  wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Загружаем документы…</div>';
  try {
    [_docsData, _docsMatrix] = await Promise.all([
      fetchJSON('/api/docs/summary' + (refresh === true ? '?refresh=true' : ''), 120000),
      fetchJSON('/api/docs/matrix', 30000).catch(() => null),
    ]);
    renderDocs();
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger mt-3">Ошибка: ${e.message}</div>`;
  }
}
let _docsMatrix = null;

function _docsMatrixHtml() {
  const m = _docsMatrix;
  if (!m || !m.items || !m.items.length) return '';
  const s = m.summary || {};
  const ST = {
    ok:      ['🟢', 'действует'],
    soon:    ['🟡', 'истекает'],
    expired: ['🔴', 'истёк'],
    unknown: ['⚪', 'без срока'],
    none:    ['❌', 'нет документа'],
  };
  let html = `<div class="card bg-card p-3 mb-3">
    <div class="fw-semibold mb-2" style="color:var(--ink)">📋 Матрица покрытия по артикулам</div>
    <div class="d-flex gap-3 flex-wrap mb-2">
      <div class="metric-card"><div class="mc-head">Артикулов</div><div class="mc-val">${s.total}</div></div>
      <div class="metric-card"><div class="mc-head">❌ Без документа</div><div class="mc-val" style="color:${s.no_doc ? 'var(--neg)' : 'var(--pos)'}">${s.no_doc}</div></div>
      <div class="metric-card"><div class="mc-head">🔴 Истёкшие</div><div class="mc-val" style="color:${s.expired ? 'var(--neg)' : 'var(--pos)'}">${s.expired}</div></div>
      <div class="metric-card"><div class="mc-head">🟡 Истекают ≤60 дн</div><div class="mc-val" style="color:${s.soon ? 'var(--warn-c)' : 'var(--pos)'}">${s.soon}</div></div>
      <div class="metric-card"><div class="mc-head">🔵 Ozon не привязан</div><div class="mc-val" style="color:${s.ozon_unbound ? 'var(--warn-c)' : 'var(--pos)'}">${s.ozon_unbound}</div></div>
    </div>
    <div class="table-responsive" style="max-height:56vh"><table class="table table-sm align-middle mb-0 text-nowrap" style="font-size:.83rem">
    <thead><tr>
      <th style="position:sticky;left:0;background:var(--t-sticky);z-index:2">Артикул</th>
      <th title="Наш реестр (декларации/СГР) — общий для всех площадок">📄 Документ (реестр)</th>
      <th>Действует до</th>
      <th title="Привязка сертификата в личном кабинете Ozon (из API)">🔵 Ozon</th>
    </tr></thead><tbody>`;
  const groupMap = {};
  m.items.forEach(i => {
    const g = articleGroup({ supplierArticle: i.sku, brand: i.group });
    (groupMap[g] = groupMap[g] || []).push(i);
  });
  const groups = GROUP_ORDER.filter(g => groupMap[g]).concat(
    Object.keys(groupMap).filter(g => !GROUP_ORDER.includes(g)));
  const dGroup = (g, list) => {
    const bad = list.filter(i => ['none', 'expired'].includes(i.registry.status)).length;
    return `<tr class="table-secondary"><td colspan="4" style="padding:5px 12px"><strong>${esc(g)}</strong>
      ${bad ? `<span class="small" style="color:var(--neg)"> · проблем: ${bad}</span>` : ' <span class="small" style="color:var(--pos)">· ок</span>'}</td></tr>`;
  };
  const dItem = i => {
      let html = '';
      const r = i.registry;
      const [ic, lbl] = ST[r.status] || ST.none;
      const ozSt = i.on_ozon ? (ST[i.ozon] || ST.none) : null;
      html += `<tr ${['none', 'expired'].includes(r.status) ? 'style="background:rgba(248,113,113,.06)"' : ''}>
        <td style="position:sticky;left:0;background:var(--t-sticky);padding:4px 12px"><code style="color:var(--val-soft)">${esc(i.sku)}</code>
          <div class="small text-secondary" style="max-width:220px;overflow:hidden;text-overflow:ellipsis">${esc((i.name || '').slice(0, 45))}</div></td>
        <td>${ic} ${r.doc_type ? `${esc(r.doc_type)} <code class="small" style="color:var(--val-soft)">${esc(r.number || '')}</code>` : `<span style="color:var(--neg)">${lbl}</span>`}</td>
        <td class="small ${r.status === 'expired' ? 'text-danger' : r.status === 'soon' ? 'text-warning' : 'text-secondary'}">${esc(r.valid_to || '—')}</td>
        <td>${ozSt ? `${ozSt[0]} <span class="small text-secondary">${ozSt[1]}</span>` : '<span class="small" style="opacity:.35">не на Ozon</span>'}</td>
      </tr>`;
      return html;
  };
  if (treeOn()) {
    html += treeRows(m.items, { sku: i => i.sku, brand: i => i.group, group: dGroup, item: dItem });
  } else {
    [...new Set(groups)].forEach(g => {
      html += dGroup(g, groupMap[g]);
      groupMap[g].forEach(i => { html += dItem(i); });
    });
  }
  html += `</tbody></table></div>
    <div class="text-secondary small mt-2">Документ в реестре — общий (декларация ТР ТС 009/2011 покрывает все площадки). Колонка Ozon — факт привязки в ЛК Ozon из API. Для WB и ЯМ отдельной привязки не требуется — документ предъявляется по запросу.</div>
  </div>`;
  return html;
}

const _DOC_EXP = {
  expired: ['🔴 истёк',     'var(--neg)'],
  soon:    ['🟡 истекает',  'var(--warn-c)'],
  ok:      ['🟢 действует', 'var(--pos)'],
  unknown: ['— без срока',  'var(--muted)'],
};

function renderDocs() {
  const wrap = document.getElementById('docsWrap');
  if (!wrap || !_docsData) return;
  const d = _docsData;
  let html = '';

  // ── Матрица покрытия по артикулам ──
  html += _docsMatrixHtml();

  // ── Ozon из API ──
  const oz = d.ozon || {};
  html += `<div class="card bg-card p-3 mb-3">
    <div class="fw-semibold mb-2" style="color:var(--ink)">🔵 Ozon — сертификаты из API</div>`;
  if (oz.error) html += `<div class="alert alert-warning py-2 small">⚠ ${esc(oz.error)}</div>`;
  if ((oz.certs || []).length) {
    html += `<div class="table-responsive"><table class="table table-sm mb-2" style="font-size:.82rem"><thead><tr>
      <th>Документ</th><th>Тип</th><th>Статус Ozon</th><th>Действует до</th><th>Срок</th><th>Товары</th>
    </tr></thead><tbody>`;
    oz.certs.forEach(c => {
      const [lbl, clr] = _DOC_EXP[c.expiry] || _DOC_EXP.unknown;
      html += `<tr>
        <td><code style="color:var(--val-soft)">${esc(c.number)}</code> <span class="text-secondary small">${esc(c.name !== c.number ? c.name : '')}</span></td>
        <td class="small">${esc(String(c.type || ''))}</td>
        <td class="small">${esc(String(c.status || ''))}</td>
        <td>${esc(c.valid_to || '—')}</td>
        <td><span style="color:${clr}">${lbl}</span></td>
        <td class="small" style="max-width:340px">${(c.products || []).map(p => `<code style="color:var(--dim)">${esc(p)}</code>`).join(' ') || '<span class="text-secondary">нет привязок</span>'}</td>
      </tr>`;
    });
    html += `</tbody></table></div>`;
    if ((oz.uncovered || []).length) {
      html += `<div class="small" style="color:var(--warn-c)">⚠ Без действующего документа (${oz.uncovered.length} из ${oz.total_products}): ${oz.uncovered.map(a => `<code>${esc(a)}</code>`).join(' ')}</div>`;
    } else {
      html += `<div class="small" style="color:var(--pos)">✓ Все ${oz.total_products} товаров Ozon покрыты действующими документами</div>`;
    }
  } else if (!oz.error) {
    html += `<div class="text-secondary small">Ozon не вернул сертификаты — либо они не загружены в кабинет, либо у токена нет прав на раздел «Сертификаты».</div>`;
  }
  html += `</div>`;

  // ── Ручной реестр ──
  html += `<div class="card bg-card p-3">
    <div class="fw-semibold mb-2" style="color:var(--ink)">📄 Реестр документов (WB и общие) <span class="text-secondary small fw-normal">— заносится вручную, система следит за сроками и покрытием</span></div>
    <div class="d-flex gap-2 flex-wrap align-items-center mb-2">
      <select id="docType" class="form-select form-select-sm w-auto bg-dark text-white border-secondary">
        <option>Декларация</option><option>Сертификат</option><option>Отказное письмо</option><option>СГР</option><option>Другое</option>
      </select>
      <input id="docNumber" class="form-control form-control-sm bg-dark text-white border-secondary" style="width:220px" placeholder="Номер (ЕАЭС N RU Д-RU…)">
      <input id="docTitle" class="form-control form-control-sm bg-dark text-white border-secondary" style="width:200px" placeholder="Название (необязательно)">
      <input id="docValidTo" type="date" class="form-control form-control-sm bg-dark text-white border-secondary" style="width:150px">
      <input id="docSkus" class="form-control form-control-sm bg-dark text-white border-secondary" style="width:260px" placeholder="Артикулы через запятую">
      <button class="btn btn-sm btn-outline-success" onclick="addDoc()">Добавить</button>
    </div>
    <div id="docError" class="text-danger small mb-2"></div>`;

  if ((d.manual || []).length) {
    html += `<div class="table-responsive"><table class="table table-sm mb-2" style="font-size:.82rem"><thead><tr>
      <th>Тип</th><th>Номер / название</th><th>Действует до</th><th>Срок</th><th>Артикулы</th><th></th>
    </tr></thead><tbody>`;
    d.manual.forEach(m => {
      const [lbl, clr] = _DOC_EXP[m.expiry] || _DOC_EXP.unknown;
      html += `<tr>
        <td class="small">${esc(m.doc_type)}</td>
        <td><code style="color:var(--val-soft)">${esc(m.number || '')}</code> <span class="text-secondary small">${esc(m.title || '')}</span></td>
        <td>${esc(m.valid_to || '—')}</td>
        <td><span style="color:${clr}">${lbl}</span></td>
        <td class="small" style="max-width:380px">${(m.skus || []).map(s => `<code style="color:var(--dim)">${esc(s)}</code>`).join(' ') || '—'}</td>
        <td><button class="btn btn-sm btn-outline-danger py-0 px-1" style="font-size:.7rem" onclick="delDoc(${m.id})">✕</button></td>
      </tr>`;
    });
    html += `</tbody></table></div>`;
  } else {
    html += `<div class="text-secondary small mb-2">Документов пока нет — добавь первую декларацию выше.</div>`;
  }
  if ((d.manual_uncovered || []).length && (d.manual || []).length) {
    html += `<div class="small" style="color:var(--warn-c)">⚠ Артикулы без покрытия в реестре (${d.manual_uncovered.length} из ${d.catalog_total}): ${d.manual_uncovered.slice(0, 60).map(a => `<code>${esc(a)}</code>`).join(' ')}${d.manual_uncovered.length > 60 ? ' …' : ''}</div>`;
  }
  html += `</div>`;
  wrap.innerHTML = html;
}

async function addDoc() {
  const payload = {
    doc_type: document.getElementById('docType').value,
    number: document.getElementById('docNumber').value.trim(),
    title: document.getElementById('docTitle').value.trim(),
    valid_to: document.getElementById('docValidTo').value,
    skus: document.getElementById('docSkus').value.trim(),
  };
  const r = await fetch('/api/docs/manual', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  if (!r.ok) {
    document.getElementById('docError').textContent = (await r.json().catch(() => ({}))).detail || 'Ошибка';
    return;
  }
  _docsData = null;
  loadDocs();
}

async function delDoc(id) {
  if (!confirm('Удалить документ из реестра?')) return;
  await fetch(`/api/docs/manual/${id}`, { method: 'DELETE' });
  _docsData = null;
  loadDocs();
}

// ── Инструменты WB ────────────────────────────────────────────────────────────

let _toolActive = 'prod';   // prod | clusters

const _TOOL_HINTS = {
  prod: 'Анализ отзывов WB по каждому артикулу',
  clusters: 'Сток и продажи по федеральным округам складов WB, локализация и дозаказ',
  adv: 'Кампании, куда уходят деньги, ДРР, ключевые фразы и советы по оптимизации',
  niche: 'Спрос по вашим товарам из Джем: поисковые запросы, частотность, ваша позиция, заказы и точки роста',
  nichecalc: 'Выходить ли с товаром: конкуренты из выдачи WB, цены, спрос и вердикт (сбор через агент)',
  visuals: 'Заглавные фото топ-20 карточек конкурентов + разбор визуала через Claude',
  newprod: 'Новый товар: категория, цена, СПП, себестоимость и ДРР — сколько он заработает на штуке и за месяц. Логистика и хранение — по нашим похожим товарам',
  margin: 'Затраты на единицу из фактической юнитки: вводите цену/себестоимость — видите прибыль, маржу и точку безубыточности',
  competitors: 'Суточные срезы выдачи WB по вашим запросам: позиции, цены и демпинг конкурентов (сбор через домашний агент)',
  whstocks: 'Остатки WB по складам и сколько денег заморожено в стоке (по себестоимости)',
  geo: 'Откуда → куда едут заказы WB: склад отгрузки (FBO/FBS) × округ и регион покупателя',
  wbplan: 'Что и сколько везти на WB: остаток по размерам и странам, скорость заказов, на сколько дней хватит, спрос по округам',
  losses: 'Где теряем деньги: прибыль по артикулам и размерам из TrueStats — куда уходит цена штуки, выкуп, логистика, реклама',
  wbfunnel: 'Воронка WB по каждому артикулу: переходы в карточку → корзина → заказ → выкуп, конверсии и сравнение с прошлым периодом',
};

function setTool(t) {
  if (_toolActive === t) return;
  _demoHide();
  _toolActive = t;
  ['Prod', 'Clusters', 'Adv', 'Niche', 'Nichecalc', 'Visuals', 'Margin', 'Newprod', 'Competitors', 'Whstocks', 'Wbfunnel', 'Geo', 'Wbplan', 'Losses'].forEach(k => {
    document.getElementById('tool' + k)?.classList.toggle('active', k.toLowerCase() === t);
  });
  const hint = document.getElementById('toolHint');
  if (hint) hint.textContent = _TOOL_HINTS[t] || '';
  loadTools();
}

function reloadTool() {
  ({ prod: () => loadProductolog(true), clusters: () => loadClusters(true),
     adv: () => loadAdv(true), niche: () => loadDemand(true),
     nichecalc: () => renderNicheForm(), visuals: () => renderVisualsForm(),
     margin: () => loadMargin(true), newprod: () => loadNewprod(true), competitors: () => loadCompetitors(true),
     whstocks: () => loadWhStocks(true), geo: () => loadGeo(true),
     wbfunnel: () => loadWbFunnel(true), wbplan: () => loadWbPlan(true), losses: () => loadLosses(true) })[_toolActive]();
}
function loadTools() {
  ({ prod: loadProductolog, clusters: loadClusters, adv: loadAdv,
     niche: loadDemand, nichecalc: renderNicheForm,
     visuals: renderVisualsForm, margin: loadMargin, newprod: loadNewprod,
     competitors: loadCompetitors, whstocks: loadWhStocks,
     wbfunnel: loadWbFunnel, geo: loadGeo, wbplan: loadWbPlan, losses: loadLosses })[_toolActive]();
}

// ── Воронка WB (nm-report) ───────────────────────────────────────────────────
let _wbFunnel = null;

async function loadWbFunnel(refresh) {
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || _toolActive !== 'wbfunnel') return;
  if (_wbFunnel && !refresh) { renderWbFunnel(); return; }
  wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Загружаю воронку…</div>';
  try {
    _wbFunnel = await fetchJSON('/api/tools/wb_funnel?days=14' + (refresh ? '&refresh=1' : ''), 60000);
    renderWbFunnel();
    if (_wbFunnel.building) {
      setTimeout(() => { if (_toolActive === 'wbfunnel') { _wbFunnel = null; loadWbFunnel(); } }, 45000);
    }
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger mt-2">Ошибка: ${esc(e.message)}</div>`;
  }
}

function renderWbFunnel() {
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || !_wbFunnel) return;
  const d = _wbFunnel;
  if (d.message && !(d.items || []).length) {
    wrap.innerHTML = `<div class="alert alert-info mt-3">${esc(d.message)}</div>`;
    return;
  }
  const dyn = (cur, prev) => {
    if (prev == null || cur == null || !prev) return '';
    const p = Math.round((cur - prev) / prev * 100);
    if (!p) return '';
    return `<span class="small" style="color:${p > 0 ? 'var(--pos)' : 'var(--neg)'}">${p > 0 ? '▲' : '▼'}${Math.abs(p)}%</span>`;
  };
  const cr = (v, warn, bad) => v == null ? '—'
    : `<span style="color:${v < bad ? 'var(--neg)' : v < warn ? '#b45309' : 'var(--pos)'};font-weight:600">${v}%</span>`;
  let html = `<div class="small text-secondary mb-2 mt-2">Период: ${esc(d.period || '')} против предыдущих ${d.days} дней.
    Конверсии: <b>в корзину</b> из карточки (норма 8-12%), <b>в заказ</b> из корзины (норма 25-35%).
    ${d.building ? ' · <span class="text-info">⏳ идёт досбор свежих данных…</span>' : ''}</div>
  <div class="card bg-card"><div class="card-body p-0"><div class="table-responsive" style="max-height:72vh">
  <table class="table table-sm align-middle mb-0 text-nowrap" style="font-size:.85rem"><thead><tr>
    <th>Артикул</th><th class="text-end">Переходы в карточку</th><th class="text-end">Корзина</th>
    <th class="text-end">CR в корзину</th><th class="text-end">Заказы</th><th class="text-end">CR в заказ</th>
    <th class="text-end">Заказы, ₽</th><th class="text-end">Выкупы</th><th class="text-end">Отложили</th>
  </tr></thead><tbody>` +
    (d.items || []).map(it => `<tr>
      <td class="fw-semibold">${esc(it.sku)}${it.sku !== it.nm ? ` <span class="text-secondary small">${esc(it.nm)}</span>` : ''}</td>
      <td class="text-end">${fmt(it.opens)} ${dyn(it.opens, it.prev_opens)}</td>
      <td class="text-end">${fmt(it.carts)}</td>
      <td class="text-end">${cr(it.cr_cart, 8, 5)} ${it.prev_cr_cart != null ? `<span class="text-secondary small">(${it.prev_cr_cart})</span>` : ''}</td>
      <td class="text-end">${fmt(it.orders)} ${dyn(it.orders, it.prev_orders)}</td>
      <td class="text-end">${cr(it.cr_order, 25, 15)} ${it.prev_cr_order != null ? `<span class="text-secondary small">(${it.prev_cr_order})</span>` : ''}</td>
      <td class="text-end">${fmtRub(it.orders_rub)}</td>
      <td class="text-end text-secondary">${fmt(it.buyouts)}</td>
      <td class="text-end text-secondary">${it.wishlist || ''}</td>
    </tr>`).join('') + `</tbody></table></div></div></div>
  <div class="small text-secondary mt-2">История копится в нашей базе с первого сбора — со временем период сравнения не ограничен. Красный CR в корзину — проблема фото/цены в карточке; красный CR в заказ — проблема цены/доставки/отзывов.</div>`;
  wrap.innerHTML = html;
}

// ── Планирование поставок WB: артикул × размер ───────────────────────────────
let _wbPlan = null, _wbPlanDays = 30, _wbPlanFilter = 'all', _wbPlanQ = '';
// фильтры таблицы: числа — «от», days — «до N дней»; сортировка по клику на шапку
let _wbPF = {}, _wbPS = { k: 'need', dir: -1 }, _wbPBrand = '', _wbPSubj = '', _wbPOkrug = '';
function setWbPF(k, v) { _wbPF[k] = String(v).trim(); renderWbPlan(); }
function setWbPSort(k) { _wbPS = _wbPS.k === k ? { k, dir: -_wbPS.dir } : { k, dir: k === 'art' ? 1 : -1 }; renderWbPlan(); }
function resetWbPF() { _wbPF = {}; _wbPBrand = _wbPSubj = _wbPOkrug = ''; _wbPlanQ = ''; _wbPlanFilter = 'all'; renderWbPlan(); }
const _wbPlanOpen = new Set();
async function loadWbPlan(refresh) {
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || _toolActive !== 'wbplan') return;
  if (_wbPlan && !refresh && _wbPlan.target_days === _wbPlanDays) { renderWbPlan(); return; }
  wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Считаем план поставки…</div>';
  try {
    _wbPlan = await fetchJSON('/api/tools/wbplan?days=' + _wbPlanDays, 120000);
    renderWbPlan();
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger mt-2">Ошибка: ${esc(e.message)}</div>`;
  }
}
function setWbPlanDays(d) { _wbPlanDays = d; loadWbPlan(true); }
function setWbPlanFilter(f) { _wbPlanFilter = f; renderWbPlan(); }
function toggleWbPlan(art) { _wbPlanOpen.has(art) ? _wbPlanOpen.delete(art) : _wbPlanOpen.add(art); renderWbPlan(); }
function renderWbPlan() {
  if (_toolActive !== 'wbplan') return;
  const wrap = document.getElementById('toolsWrap');
  const d = _wbPlan;
  if (!wrap || !d) return;
  if (d.error) { wrap.innerHTML = `<div class="alert alert-warning">⚠ ${esc(d.error)}</div>`; return; }
  const t = d.totals || {};
  const abroad = Object.entries(t.abroad || {}).filter(([, v]) => v > 0);
  const abSum = abroad.reduce((s, [, v]) => s + v, 0);
  const dayCls = x => x.status === 'dead' ? 'text-secondary' : x.days < 14 ? 'text-danger fw-bold' : x.days < d.target_days ? 'text-warning fw-semibold' : 'text-success';
  const daysTxt = x => x.days >= 999 ? (x.stock ? 'нет продаж' : '—') : x.days + ' дн';
  const card = (h, v, sub) => `<div class="metric-card"><div class="mc-head">${h}</div><div class="mc-val">${v}</div>${sub ? `<div class="mc-sub small">${sub}</div>` : ''}</div>`;
  let html = `<div class="d-flex gap-2 flex-wrap mb-2 align-items-center">
    <span class="small text-secondary">Запас на</span>
    ${[14, 30, 45, 60].map(n => `<button class="btn btn-sm ${n === d.target_days ? 'btn-primary' : 'btn-outline-secondary'}" onclick="setWbPlanDays(${n})">${n} дн</button>`).join('')}
    <span class="ms-3 small text-secondary">Показать</span>
    ${[['all', 'все'], ['need', 'надо везти'], ['dead', 'без движения']].map(([k, l]) => `<button class="btn btn-sm ${k === _wbPlanFilter ? 'btn-primary' : 'btn-outline-secondary'}" onclick="setWbPlanFilter('${k}')">${l}</button>`).join('')}
    <input class="form-control form-control-sm ms-2" style="width:200px" placeholder="Артикул или название" value="${esc(_wbPlanQ)}" onchange="_wbPlanQ=this.value;renderWbPlan()">
    <a href="/api/tools/wbplan/export?days=${d.target_days}" class="btn btn-sm btn-outline-success ms-auto" download>⬇ Excel</a>
  </div>
  <div class="d-flex gap-3 flex-wrap mb-3">
    ${card('Остаток в России', fmt(t.rf) + ' шт', 'WB не раскрывает склады внутри РФ')}
    ${card('За рубежом', fmt(abSum) + ' шт', abroad.map(([k, v]) => `${esc(k)} ${fmt(v)}`).join(' · '))}
    ${card('В пути к клиентам', fmt(t.to_client) + ' шт', 'возвраты в пути: ' + fmt(t.from_client))}
    ${card('В поставках', fmt(t.in_supply) + ' шт', (d.supplies || []).length ? '' : 'активных поставок нет')}
    ${card('Заказы', fmt(t.o7) + ' / ' + fmt(t.o30), 'за 7 / 30 дней')}
    ${card(`Везти на ${d.target_days} дн`, `<span style="color:var(--gold)">${fmt(t.need)} шт</span>`, `дефицит у ${t.red} из ${t.skus} артикулов`)}
  </div>`;
  const ok = Object.entries(d.okrugs || {});
  const okSum = ok.reduce((s, [, v]) => s + v, 0) || 1;
  if (ok.length) {
    html += `<div class="card border-0 bg-card mb-3"><div class="card-body py-2">
      <div class="small fw-semibold mb-2">Где покупают — заказы за 30 дней по федеральным округам</div>
      <div class="d-flex flex-column gap-1">${ok.map(([k, v]) => `<div class="d-flex align-items-center gap-2 small">
        <span style="width:150px">${esc(k)}</span>
        <div style="flex:1;background:var(--surface-3,#eee);border-radius:4px;height:12px"><div style="width:${(v / ok[0][1] * 100).toFixed(1)}%;background:var(--gold);height:12px;border-radius:4px"></div></div>
        <span style="width:110px" class="text-end">${fmt(v)} · ${(v / okSum * 100).toFixed(0)}%</span></div>`).join('')}</div></div></div>`;
  }
  const q = _wbPlanQ.trim().toLowerCase();
  const abOf = x => Object.values(x.abroad || {}).reduce((s, v) => s + v, 0);
  const val = (x, k) => k === 'abroad' ? abOf(x) : k === 'art' ? x.art : k === 'days' ? (x.days >= 999 ? 99999 : x.days) : (x[k] || 0);
  let items = (d.items || []).filter(x => !q || x.art.toLowerCase().includes(q) || (x.name || '').toLowerCase().includes(q));
  if (_wbPlanFilter === 'need') items = items.filter(x => x.need > 0);
  if (_wbPlanFilter === 'dead') items = items.filter(x => x.dead_sizes > 0);
  if (_wbPBrand) items = items.filter(x => x.brand === _wbPBrand);
  if (_wbPSubj) items = items.filter(x => x.subject === _wbPSubj);
  if (_wbPOkrug) items = items.filter(x => (x.okrugs || {})[_wbPOkrug] > 0);
  Object.entries(_wbPF).forEach(([k, v]) => {
    if (v === '') return;
    if (k === 'art') { const t = v.toLowerCase(); items = items.filter(x => x.art.toLowerCase().includes(t) || (x.name || '').toLowerCase().includes(t)); return; }
    const n = parseFloat(v.replace(',', '.'));
    if (isNaN(n)) return;
    items = items.filter(x => k === 'days' ? val(x, 'days') <= n : val(x, k) >= n);
  });
  items = items.slice().sort((a, b) => {
    const A = _wbPOkrug && _wbPS.k === 'okrug' ? ((a.okrugs || {})[_wbPOkrug] || 0) : val(a, _wbPS.k);
    const B = _wbPOkrug && _wbPS.k === 'okrug' ? ((b.okrugs || {})[_wbPOkrug] || 0) : val(b, _wbPS.k);
    return (typeof A === 'string' ? A.localeCompare(B) : A - B) * _wbPS.dir;
  });
  const brands = [...new Set((d.items || []).map(x => x.brand).filter(Boolean))].sort();
  const subjs = [...new Set((d.items || []).map(x => x.subject).filter(Boolean))].sort();
  const sel = (cur, opts, all, fn) => `<select class="form-select form-select-sm" style="width:auto" onchange="${fn}=this.value;renderWbPlan()"><option value="">${all}</option>${opts.map(o => `<option ${o === cur ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
  const anyF = _wbPBrand || _wbPSubj || _wbPOkrug || Object.values(_wbPF).some(v => v !== '') || q || _wbPlanFilter !== 'all';
  html += `<div class="d-flex gap-2 flex-wrap mb-2 align-items-center">
    ${brands.length > 1 ? sel(_wbPBrand, brands, 'Все бренды', '_wbPBrand') : ''}
    ${subjs.length > 1 ? sel(_wbPSubj, subjs, 'Все типы товаров', '_wbPSubj') : ''}
    ${sel(_wbPOkrug, ok.map(([k]) => k), 'Все округа', '_wbPOkrug')}
    <span class="small text-secondary">Показано ${items.length} из ${(d.items || []).length} · везти ${fmt(items.reduce((s, x) => s + x.need, 0))} шт</span>
    ${anyF ? '<button class="btn btn-sm btn-outline-secondary" onclick="resetWbPF()">Сбросить фильтры</button>' : ''}
  </div>`;
  const TH = (k, lab, cls, title) => `<th class="${cls || 'text-end'}" style="cursor:pointer;user-select:none" title="${title || 'Сортировать'}" onclick="setWbPSort('${k}')">${lab}${_wbPS.k === k ? (_wbPS.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
  const FI = (k, ph, w) => `<th class="text-end p-1"><input class="form-control form-control-sm text-end" style="width:${w || 70}px;display:inline-block;padding:1px 6px" placeholder="${ph}" value="${esc(_wbPF[k] || '')}" onchange="setWbPF('${k}', this.value)"></th>`;
  html += `<div class="card border-0 bg-card"><div class="card-body p-0"><div class="table-responsive" style="max-height:70vh">
    <table class="table table-sm align-middle mb-0 text-nowrap" style="font-size:.84rem"><thead><tr>
    <th style="position:sticky;left:0;background:var(--t-sticky);z-index:2;cursor:pointer" onclick="setWbPSort('art')">Артикул / размер${_wbPS.k === 'art' ? (_wbPS.dir > 0 ? ' ▲' : ' ▼') : ''}</th>
    ${TH('rf', 'Остаток РФ')}${TH('abroad', 'За рубежом')}${TH('to_client', '→ клиенту', '', 'Едет к покупателям')}
    ${TH('in_supply', 'В поставках')}${TH('o7', 'Заказы 7 дн')}${TH('o30', 'Заказы 30 дн')}
    ${TH('spd', 'шт/день', '', '50% темпа недели + 50% темпа месяца')}${TH('days', 'Хватит')}
    ${TH('need', 'Везти')}${_wbPOkrug ? TH('okrug', 'Где покупают', 'text-start', 'Сортировать по заказам выбранного округа') : '<th>Где покупают</th>'}</tr>
    <tr><th class="p-1" style="position:sticky;left:0;background:var(--t-sticky);z-index:2"><input class="form-control form-control-sm" style="padding:1px 6px" placeholder="фильтр: артикул, название" value="${esc(_wbPF.art || '')}" onchange="setWbPF('art', this.value)"></th>
    ${FI('rf', 'от')}${FI('abroad', 'от')}${FI('to_client', 'от')}${FI('in_supply', 'от')}${FI('o7', 'от')}${FI('o30', 'от')}${FI('spd', 'от')}${FI('days', 'до, дн')}${FI('need', 'от')}<th></th></tr></thead><tbody>`;
  items.forEach(x => {
    const open = _wbPlanOpen.has(x.art);
    const st = x.need > 0 ? { days: x.days, status: x.days < 14 ? 'red' : 'yellow', stock: x.stock } : { days: x.days, status: x.days >= 999 && x.stock ? 'dead' : 'green', stock: x.stock };
    const okTop = Object.entries(x.okrugs || {}).slice(0, 3).map(([k, v]) => `${esc(k)} ${v}`).join(', ');
    html += `<tr style="cursor:pointer" onclick="toggleWbPlan('${esc(x.art).replace(/'/g, "\\'")}')">
      <td style="position:sticky;left:0;background:var(--t-sticky);padding:4px 12px">${open ? '▾' : '▸'} <code style="color:var(--val-soft)">${esc(x.art)}</code>
        <div class="small text-secondary" style="max-width:240px;overflow:hidden;text-overflow:ellipsis">${esc((x.name || '').slice(0, 45))}${x.red_sizes ? ` · <span class="text-danger">кончается размеров: ${x.red_sizes}</span>` : ''}</div></td>
      <td class="text-end fw-bold">${fmt(x.rf)}</td><td class="text-end">${fmt(Object.values(x.abroad || {}).reduce((s, v) => s + v, 0))}</td>
      <td class="text-end">${fmt(x.to_client)}</td><td class="text-end">${x.in_supply ? fmt(x.in_supply) : ''}</td>
      <td class="text-end">${fmt(x.o7)}</td><td class="text-end">${fmt(x.o30)}</td><td class="text-end">${fmt(x.spd, 1)}</td>
      <td class="text-end ${dayCls(st)}">${daysTxt(x)}</td>
      <td class="text-end fw-bold" style="color:var(--gold)">${x.need ? fmt(x.need) : ''}</td>
      <td class="small text-secondary">${okTop}</td></tr>`;
    if (open) (x.sizes || []).forEach(z => {
      html += `<tr class="small"><td style="position:sticky;left:0;background:var(--t-sticky);padding:3px 12px 3px 34px">размер <b>${esc(z.size)}</b></td>
        <td class="text-end">${fmt(z.rf)}</td><td class="text-end">${fmt(Object.values(z.abroad || {}).reduce((s, v) => s + v, 0))}</td>
        <td class="text-end">${fmt(z.to_client)}</td><td class="text-end">${z.in_supply ? fmt(z.in_supply) : ''}</td>
        <td class="text-end">${fmt(z.o7)}</td><td class="text-end">${fmt(z.o30)}</td><td class="text-end">${fmt(z.spd, 1)}</td>
        <td class="text-end ${dayCls(z)}">${daysTxt(z)}</td>
        <td class="text-end fw-bold" style="color:var(--gold)">${z.need ? fmt(z.need) : ''}</td><td></td></tr>`;
    });
  });
  html += `</tbody></table></div></div></div>
  <div class="small text-secondary mt-2">Обновлено ${esc(d.updated || '')}. ${esc(d.note || '')} «Везти» = скорость × ${d.target_days} дн − остаток − в поставках. Нажмите на артикул — раскроются размеры.</div>`;
  wrap.innerHTML = html;
}

// ── Где теряем деньги (TrueStats) ────────────────────────────────────────────
// P&L по артикулам и размерам из TrueStats: куда уходит выручка с проданной
// штуки, какие артикулы/размеры в минусе и почему (выкуп, логистика, реклама,
// себестоимость). Бэкенд: /api/tools/losses → truestats.py.
let _ls = null, _lsDays = 90, _lsFilter = 'all', _lsQ = '', _lsSort = { k: 'profit', dir: 1 };
const _lsOpen = new Set();
const _LS_COLORS = { commission: '#94a3b8', logistics: '#f97316', costOfSales: '#8b5cf6', advertisingExpense: '#0ea5e9',
  tax: '#eab308', storage: '#14b8a6', otherDeduction: '#a8a29e', expense: '#ec4899', fines: '#78716c', acceptanceSum: '#cbd5e1' };
const _LS_VERDICT = { loss: ['в минусе', 'danger'], thin: ['маржа < 5%', 'warning'], ok: ['в плюсе', 'success'],
  dead: ['без продаж', 'secondary'], none: ['—', 'secondary'] };

async function loadLosses(refresh) {
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || _toolActive !== 'losses') return;
  if (_ls && !refresh && _ls.days === _lsDays) { renderLosses(); return; }
  wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Загружаем данные из TrueStats…</div>';
  try {
    _ls = await fetchJSON('/api/tools/losses?period=' + _lsDays + (refresh ? '&refresh=1' : ''), 120000);
    renderLosses();
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger mt-2">Ошибка: ${esc(e.message)}</div>`;
  }
}
function setLsDays(d) { _lsDays = d; loadLosses(false); }
function setLsFilter(f) { _lsFilter = f; renderLosses(); }
function setLsSort(k) { _lsSort = _lsSort.k === k ? { k, dir: -_lsSort.dir } : { k, dir: k === 'art' ? 1 : (k === 'profit' || k === 'marginality' || k === 'unit_profit' || k === 'averageRedemption') ? 1 : -1 }; renderLosses(); }
function toggleLs(nm) { _lsOpen.has(nm) ? _lsOpen.delete(nm) : _lsOpen.add(nm); renderLosses(); }

// полоска «куда уходит цена одной штуки»
function _lsBar(pu, costs, h) {
  const price = pu.price || 0;
  if (price <= 0) return '';
  let segs = costs.map(c => ({ k: c.k, t: c.t, v: pu[c.k] || 0 })).filter(s => s.v > 0);
  const profit = pu.profit || 0;
  const total = Math.max(price, segs.reduce((s, x) => s + x.v, 0));
  let html = `<div style="display:flex;height:${h || 18}px;border-radius:4px;overflow:hidden;gap:2px;background:var(--surface-3,#eee)">`;
  segs.forEach(s => { html += `<div title="${esc(s.t)}: ${fmt(s.v)} ₽ (${(s.v / price * 100).toFixed(0)}% цены)" style="width:${(s.v / total * 100).toFixed(2)}%;background:${_LS_COLORS[s.k] || '#999'}"></div>`; });
  if (profit > 0) html += `<div title="Прибыль: ${fmt(profit)} ₽" style="width:${(profit / total * 100).toFixed(2)}%;background:#16a34a"></div>`;
  return html + '</div>';
}

function renderLosses() {
  if (_toolActive !== 'losses') return;
  const wrap = document.getElementById('toolsWrap');
  const d = _ls;
  if (!wrap || !d) return;
  if (d.enabled === false) { wrap.innerHTML = '<div class="alert alert-secondary">TrueStats не подключён к этому кабинету.</div>'; return; }
  if (d.error) { wrap.innerHTML = `<div class="alert alert-warning">⚠ ${esc(d.error)}</div>`; return; }
  const b = d.brand || {}, pu = b.per_unit || {}, costs = d.costs || [];
  const card = (h, v, sub) => `<div class="metric-card"><div class="mc-head">${h}</div><div class="mc-val">${v}</div>${sub ? `<div class="mc-sub small">${sub}</div>` : ''}</div>`;
  const red = v => v < 0 ? 'text-danger' : '';
  const d1 = (d.date_from || '').split('-').reverse().join('.'), d2 = (d.date_to || '').split('-').reverse().join('.');
  let html = `<div class="d-flex gap-2 flex-wrap mb-2 align-items-center">
    <span class="small text-secondary">Период</span>
    ${[30, 90, 180, 365].map(n => `<button class="btn btn-sm ${n === d.days ? 'btn-primary' : 'btn-outline-secondary'}" onclick="setLsDays(${n})">${n} дн</button>`).join('')}
    <span class="small text-secondary ms-2">${d1} – ${d2} · данные TrueStats, расчёт ${esc(d.built || '')}</span>
  </div>
  ${d.warning ? `<div class="alert alert-warning py-1 small">${esc(d.warning)}</div>` : ''}
  <div class="d-flex gap-3 flex-wrap mb-3">
    ${card('Продажи', fmtRub(b.sales), `${fmt(b.totalSales)} шт по ${fmt(pu.price)} ₽ (после СПП)`)}
    ${card('Прибыль', `<span class="${red(b.profit)}">${fmtRub(b.profit)}</span>`, `маржа ${fmt(b.marginality, 1)}% · ${fmt(pu.profit)} ₽ со штуки`)}
    ${card('Выкуп', fmt(b.averageRedemption, 1) + '%', `заказов ${fmt(b.ordersCount)} · продано ${fmt(b.salesCount)} · вернулось ${fmt(b.returnsCount)}`)}
    ${card('Логистика на штуку', fmtRub(pu.logistics), `${fmt((b.share || {}).logistics, 1)}% продаж — вместе с доставкой невыкупов`)}
    ${card('Убыточные артикулы', `<span class="text-danger">${d.n_loss}</span>`, `потеряли ${fmtRub(-d.lost)}, прибыльные заработали ${fmtRub(d.earned)}`)}
  </div>`;
  // водопад одной штуки
  html += `<div class="card border-0 bg-card mb-3"><div class="card-body py-2">
    <div class="small fw-semibold mb-2">Куда уходит цена одной проданной штуки — ${fmt(pu.price)} ₽</div>
    ${_lsBar(pu, costs, 22)}
    <div class="d-flex flex-wrap gap-3 mt-2 small">${costs.filter(c => (pu[c.k] || 0) > 0).map(c => `<span><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${_LS_COLORS[c.k]}"></span> ${esc(c.t)} <b>${fmt(pu[c.k])} ₽</b> <span class="text-secondary">${(pu[c.k] / pu.price * 100).toFixed(0)}%</span></span>`).join('')}
      <span><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#16a34a"></span> Прибыль <b class="${red(pu.profit)}">${fmt(pu.profit)} ₽</b></span></div>
    ${b.advertisingExpenseBonus > 0 ? `<div class="small text-secondary mt-1">Ещё ${fmtRub(b.advertisingExpenseBonus)} рекламы оплачено бонусами WB — в прибыль не входит, как и в TrueStats.</div>` : ''}
  </div></div>`;
  // по месяцам + по категориям
  const ms = d.months || [];
  html += `<div class="row g-3 mb-3"><div class="col-lg-7"><div class="card border-0 bg-card h-100"><div class="card-body py-2">
    <div class="small fw-semibold mb-2">По месяцам (весь кабинет)</div><div class="table-responsive">
    <table class="table table-sm mb-0 text-nowrap" style="font-size:.8rem"><thead><tr><th>Месяц</th><th class="text-end">Заказы</th><th class="text-end">Продано</th><th class="text-end">Продажи</th><th class="text-end">Прибыль</th><th class="text-end">Маржа</th><th class="text-end">Выкуп</th><th class="text-end">Логист./шт</th><th class="text-end">Логист. %</th></tr></thead><tbody>
    ${ms.slice().reverse().map(m => `<tr><td>${esc(m.month.split('-').reverse().join('.'))}${m.days < 28 ? ` <span class="text-secondary">(${m.days} дн)</span>` : ''}</td>
      <td class="text-end">${fmt(m.ordersCount)}</td><td class="text-end">${fmt(m.totalSales)}</td><td class="text-end">${fmt(m.sales / 1000)} т</td>
      <td class="text-end ${red(m.profit)}">${fmt(m.profit / 1000)} т</td><td class="text-end ${red(m.marginality)}">${fmt(m.marginality, 1)}%</td>
      <td class="text-end">${fmt(m.averageRedemption, 0)}%</td><td class="text-end">${fmt(m.averageLogisticsCost)} ₽</td><td class="text-end">${fmt(m.logistics_share, 0)}%</td></tr>`).join('')}
    </tbody></table></div></div></div></div>
    <div class="col-lg-5"><div class="card border-0 bg-card h-100"><div class="card-body py-2">
    <div class="small fw-semibold mb-2">По категориям за период</div>
    <table class="table table-sm mb-0" style="font-size:.8rem"><thead><tr><th>Категория</th><th class="text-end">Продажи</th><th class="text-end">Прибыль</th><th class="text-end">Маржа</th><th class="text-end">Выкуп</th><th class="text-end">Логист./шт</th></tr></thead><tbody>
    ${(d.subjects || []).filter(g => g.sales > 0 || g.profit).map(g => `<tr><td>${esc(g.subject)} <span class="text-secondary">${g.n}</span></td><td class="text-end">${fmt(g.sales / 1000)} т</td>
      <td class="text-end ${red(g.profit)}">${fmt(g.profit / 1000)} т</td><td class="text-end ${red(g.marginality)}">${fmt(g.marginality, 1)}%</td>
      <td class="text-end">${fmt(g.buyout, 0)}%</td><td class="text-end">${fmt(g.logistics_unit)} ₽</td></tr>`).join('')}
    </tbody></table></div></div></div></div>`;
  // таблица артикулов
  const q = _lsQ.trim().toLowerCase();
  let items = (d.items || []).filter(x => !q || x.art.toLowerCase().includes(q) || (x.title || '').toLowerCase().includes(q) || x.nm.includes(q));
  if (_lsFilter !== 'all') items = items.filter(x => _lsFilter === 'bad' ? (x.verdict === 'loss' || x.verdict === 'thin') : x.verdict === _lsFilter);
  const val = (x, k) => k === 'art' ? x.art : k === 'unit_profit' ? ((x.per_unit || {}).profit || 0) : k === 'unit_log' ? ((x.per_unit || {}).logistics || 0)
    : k === 'ads' ? ((x.share || {}).advertisingExpense || 0) : (x[k] || 0);
  items = items.slice().sort((a, b2) => { const A = val(a, _lsSort.k), B = val(b2, _lsSort.k); return (typeof A === 'string' ? A.localeCompare(B) : A - B) * _lsSort.dir; });
  const cnt = f => (d.items || []).filter(x => f === 'all' ? true : f === 'bad' ? (x.verdict === 'loss' || x.verdict === 'thin') : x.verdict === f).length;
  html += `<div class="d-flex gap-2 flex-wrap mb-2 align-items-center">
    <span class="small fw-semibold me-1">Артикулы</span>
    ${[['all', 'все'], ['loss', 'в минусе'], ['bad', 'минус + маржа < 5%'], ['dead', 'без продаж']].map(([k, l]) => `<button class="btn btn-sm ${k === _lsFilter ? 'btn-primary' : 'btn-outline-secondary'}" onclick="setLsFilter('${k}')">${l} <span class="opacity-75">${cnt(k)}</span></button>`).join('')}
    <input class="form-control form-control-sm ms-2" style="width:220px" placeholder="Артикул, название или nm" value="${esc(_lsQ)}" onchange="_lsQ=this.value;renderLosses()">
  </div>`;
  const TH = (k, lab, title) => `<th class="text-end" style="cursor:pointer;user-select:none" title="${title || 'Сортировать'}" onclick="setLsSort('${k}')">${lab}${_lsSort.k === k ? (_lsSort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
  const chips = fl => (fl || []).map(f => `<span class="badge rounded-pill text-bg-light border fw-normal me-1" style="font-size:.72rem">${esc(f.t)}</span>`).join('');
  const verdict = v => { const [t, c] = _LS_VERDICT[v] || _LS_VERDICT.none; return `<span class="badge text-bg-${c}" style="font-size:.7rem">${t}</span>`; };
  const cells = x => {
    const p = x.per_unit || {};
    return `<td class="text-end">${fmt(x.totalSales)}</td><td class="text-end">${fmt(x.sales / 1000)} т</td>
      <td class="text-end fw-bold ${red(x.profit)}">${fmt(x.profit / 1000, Math.abs(x.profit) < 10000 ? 1 : 0)} т</td>
      <td class="text-end ${red(x.marginality)}">${x.sales ? fmt(x.marginality, 1) + '%' : '—'}</td>
      <td class="text-end ${red(p.profit || 0)}">${x.totalSales > 0 ? fmt(p.profit) + ' ₽' : '—'}</td>
      <td class="text-end">${x.salesCount + x.returnsCount > 0 ? fmt(x.averageRedemption, 0) + '%' : '—'}</td>
      <td class="text-end">${x.totalSales > 0 ? fmt(p.logistics) + ' ₽' : '—'}</td>
      <td class="text-end">${x.sales ? fmt(x.advertisingExpense / x.sales * 100, 0) + '%' : '—'}</td>
      <td class="text-end">${fmt(x.stockBalance)}</td>`;
  };
  html += `<div class="card border-0 bg-card"><div class="card-body p-0"><div class="table-responsive" style="max-height:70vh">
    <table class="table table-sm align-middle mb-0 text-nowrap" style="font-size:.83rem"><thead><tr>
    <th style="position:sticky;left:0;background:var(--t-sticky);z-index:2;cursor:pointer" onclick="setLsSort('art')">Артикул / размер</th>
    <th>Итог</th>${TH('totalSales', 'Продано', 'Продажи минус возвраты, шт')}${TH('sales', 'Продажи', 'По цене после СПП')}${TH('profit', 'Прибыль')}${TH('marginality', 'Маржа')}
    ${TH('unit_profit', 'Прибыль/шт')}${TH('averageRedemption', 'Выкуп')}${TH('unit_log', 'Логист./шт', 'Вся логистика (и невыкупов) на одну проданную штуку')}
    ${TH('ads', 'Реклама', 'Реклама деньгами, % продаж')}${TH('stockBalance', 'Остаток')}<th style="min-width:260px">Почему</th></tr></thead><tbody>`;
  items.forEach(x => {
    const open = _lsOpen.has(x.nm);
    html += `<tr style="cursor:pointer" onclick="toggleLs('${x.nm}')">
      <td style="position:sticky;left:0;background:var(--t-sticky);padding:4px 10px"><div class="d-flex align-items-center gap-2">
        <span>${x.sizes && x.sizes.length ? (open ? '▾' : '▸') : '&nbsp;'}</span>
        ${x.photo ? `<img src="${esc(x.photo)}" loading="lazy" style="width:30px;height:40px;object-fit:cover;border-radius:3px">` : ''}
        <div><code style="color:var(--val-soft)">${esc(x.art)}</code><div class="small text-secondary" style="max-width:220px;overflow:hidden;text-overflow:ellipsis">${esc(x.subject)} · ${esc((x.title || '').slice(0, 40))}</div></div></div></td>
      <td>${verdict(x.verdict)}</td>${cells(x)}<td style="white-space:normal">${chips(x.flags)}</td></tr>`;
    if (open) {
      html += `<tr><td colspan="12" style="padding:4px 12px 8px 50px;background:var(--surface-2,transparent)"><div class="small text-secondary mb-1">Цена штуки ${fmt((x.per_unit || {}).price)} ₽ → ${costs.filter(c => ((x.per_unit || {})[c.k] || 0) > 0).map(c => `${esc(c.t.toLowerCase())} ${fmt(x.per_unit[c.k])}`).join(' · ')} → прибыль <b class="${red((x.per_unit || {}).profit)}">${fmt((x.per_unit || {}).profit)} ₽</b></div>
        <div style="max-width:620px">${_lsBar(x.per_unit || {}, costs, 12)}</div></td></tr>`;
      (x.sizes || []).forEach(z => {
        html += `<tr class="small"><td style="position:sticky;left:0;background:var(--t-sticky);padding:3px 10px 3px 50px">размер <b>${esc(z.size)}</b></td>
          <td>${verdict(z.verdict)}</td>${cells(z)}<td style="white-space:normal">${chips(z.flags)}</td></tr>`;
      });
    }
  });
  html += `</tbody></table></div></div></div>
  <div class="small text-secondary mt-2">Прибыль — как в TrueStats: продажи после СПП минус комиссия WB, логистика, себестоимость, реклама деньгами, налог, хранение, прочие удержания, операционные расходы.
  «Почему»: выкуп ниже среднего по бренду больше чем на 5 п.п., логистика или себестоимость заметно выше средней доли, реклама больше 15% продаж. У размеров сравнение — со своим артикулом.
  Нажмите на артикул — раскроются размеры и разложение цены одной штуки.</div>`;
  wrap.innerHTML = html;
}

// ── Остатки по складам + стоимость стока ──────────────────────────────────────
let _whData = null;
async function loadWhStocks(refresh) {
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || _toolActive !== 'whstocks') return;
  if (_whData && !refresh) { renderWhStocks(); return; }
  wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Считаем остатки по складам…</div>';
  try {
    _whData = await fetchJSON('/api/tools/whstocks', 60000);
    renderWhStocks();
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger mt-2">Ошибка: ${esc(e.message)}</div>`;
  }
}

function renderWhStocks() {
  if (_toolActive !== 'whstocks') return;
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || !_whData) return;
  const d = _whData;
  if (d.error) { wrap.innerHTML = `<div class="alert alert-warning">⚠ ${esc(d.error)}</div>`; return; }
  const items = d.items || [];
  if (!items.length) { wrap.innerHTML = '<div class="alert alert-info">Остатков нет или данные ещё грузятся</div>'; return; }
  const t = d.totals || {};
  const whAll = d.warehouses || [];
  const whTop = whAll.slice(0, 8);
  const otherQty = whAll.slice(8).reduce((s, w) => s + w.qty, 0);

  let html = `<div class="d-flex gap-3 flex-wrap mb-3 align-items-center">
    <div class="metric-card"><div class="mc-head">Остаток всего</div><div class="mc-val">${fmt(t.qty)} шт</div></div>
    <div class="metric-card"><div class="mc-head">💰 Заморожено в стоке (себес)</div><div class="mc-val" style="color:var(--gold)">${fmtRub(t.value)}</div></div>
    <div class="metric-card"><div class="mc-head">В пути к клиенту</div><div class="mc-val">${fmt(t.to_client)} шт</div></div>
    <div class="metric-card"><div class="mc-head">Стоимость с учётом в пути</div><div class="mc-val">${fmtRub(t.value_with_way)}</div></div>
    <div class="metric-card"><div class="mc-head">Складов</div><div class="mc-val">${whAll.length}</div></div>
    <a href="/api/tools/whstocks/export" class="btn btn-sm btn-outline-success ms-auto" download>⬇ Экспорт в Excel</a>
  </div>`;
  if (t.no_cost) html += `<div class="alert alert-warning py-2 small">⚠ У ${t.no_cost} артикулов не задана себестоимость — их сток посчитан как 0 ₽. Заполните себес в Документах.</div>`;

  html += `<div class="card border-0 bg-card"><div class="card-body p-0"><div class="table-responsive" style="max-height:72vh">
    <table class="table table-sm align-middle mb-0 text-nowrap" style="font-size:.84rem"><thead><tr>
    <th style="position:sticky;left:0;background:var(--t-sticky);z-index:2">Артикул</th>
    <th class="text-end">Себес ₽</th><th class="text-end">Остаток</th>
    <th class="text-end" title="Остаток × себестоимость">💰 Стоимость</th>
    <th class="text-end" title="Едет к клиентам (уже продано)">→клиенту</th>
    <th class="text-end" title="Возвраты в пути">←от клиента</th>` +
    whTop.map(w => `<th class="text-end" title="${esc(w.name)}">${esc(w.name.length > 12 ? w.name.slice(0, 11) + '…' : w.name)}</th>`).join('') +
    (otherQty ? '<th class="text-end">Прочие</th>' : '') + `</tr></thead><tbody>`;

  // группировка по категориям
  const groupMap = {};
  items.forEach(i => {
    const g = articleGroup({ supplierArticle: i.sku, brand: i.group });
    (groupMap[g] = groupMap[g] || []).push(i);
  });
  const cols = 6 + whTop.length + (otherQty ? 1 : 0);
  const whGroup = (g, list) => {
    const gQty = list.reduce((s, i) => s + i.qty, 0);
    const gVal = list.reduce((s, i) => s + i.value, 0);
    return `<tr class="table-secondary"><td colspan="${cols}" style="padding:5px 12px"><strong>${esc(g)}</strong>
      <span class="text-secondary small">· ${fmt(gQty)} шт · ${fmtRub(gVal)}</span></td></tr>`;
  };
  const whItem = i => {
      let html = '';
      const others = i.qty - whTop.reduce((s, w) => s + (i.warehouses[w.name] || 0), 0);
      html += `<tr>
        <td style="position:sticky;left:0;background:var(--t-sticky);padding:4px 12px"><code style="color:var(--val-soft)">${esc(i.sku)}</code>
          <div class="small text-secondary" style="max-width:180px;overflow:hidden;text-overflow:ellipsis">${esc((i.name || '').slice(0, 40))}</div></td>
        <td class="text-end ${i.cost ? '' : 'text-danger'}">${i.cost ? fmtRub(i.cost) : 'нет'}</td>
        <td class="text-end fw-bold">${fmt(i.qty)}</td>
        <td class="text-end" style="color:var(--gold);font-weight:600">${fmtRub(i.value)}</td>
        <td class="text-end text-secondary">${i.to_client || '—'}</td>
        <td class="text-end text-secondary">${i.from_client || '—'}</td>` +
        whTop.map(w => `<td class="text-end">${i.warehouses[w.name] ? fmt(i.warehouses[w.name]) : '<span style="opacity:.25">·</span>'}</td>`).join('') +
        (otherQty ? `<td class="text-end text-secondary">${others > 0 ? fmt(others) : '<span style="opacity:.25">·</span>'}</td>` : '') + `</tr>`;
      return html;
  };
  if (treeOn()) {
    html += treeRows(Object.values(groupMap).flat(), { sku: i => i.sku, brand: i => i.group, group: whGroup, item: whItem });
  } else {
    GROUP_ORDER.filter(g => groupMap[g]).forEach(g => {
      html += whGroup(g, groupMap[g]);
      groupMap[g].forEach(i => { html += whItem(i); });
    });
  }
  html += `</tbody></table></div></div></div>
  <div class="text-secondary small mt-2">Склады отсортированы по объёму, показан топ-8${otherQty ? ' (+«Прочие»)' : ''}. «💰 Заморожено» — деньги в товаре на складах WB по себестоимости. Обновлено: ${d.fetched_at}</div>`;
  wrap.innerHTML = html;
}

// ── География заказов WB: откуда (склад) → куда (регион покупателя) ─────────
let _geoData = null;
let _geoDays = 28;

async function loadGeo(refresh) {
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || _toolActive !== 'geo') return;
  if (_geoData && !refresh && _geoData.days === _geoDays) { renderGeo(); return; }
  wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Считаем маршруты заказов…</div>';
  try {
    const r = await fetch(`${API}/api/tools/geo?days=${_geoDays}${refresh ? '&refresh=true' : ''}`);
    _geoData = await r.json();
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-warning">Не загрузилось: ${esc(e.message)}</div>`;
    return;
  }
  renderGeo();
}

function setGeoDays(d) { _geoDays = d; _geoData = null; loadGeo(); }

const _OKRUG_SHORT = { 'Центральный': 'ЦФО', 'Северо-Западный': 'СЗФО',
  'Приволжский': 'ПФО', 'Южный': 'ЮФО', 'Северо-Кавказский': 'СКФО',
  'Уральский': 'УФО', 'Сибирский': 'СФО', 'Дальневосточный': 'ДФО',
  'Прочее': 'Проч.' };

function renderGeo() {
  const wrap = document.getElementById('toolsWrap');
  const d = _geoData;
  if (!wrap || !d) return;
  if (d.error) { wrap.innerHTML = `<div class="alert alert-warning">${esc(d.error)}</div>`; return; }
  const whs = d.warehouses || [];
  const okrugs = (d.okrugs || []).filter(o =>
    whs.some(w => (w.cells || {})[o]));
  const maxCell = Math.max(1, ...whs.flatMap(w => okrugs.map(o => (w.cells || {})[o] || 0)));
  const daysBtn = n => `<button class="btn btn-sm ${_geoDays === n ? 'btn-info' : 'btn-outline-secondary'} py-0" onclick="setGeoDays(${n})">${n} дн</button>`;
  const typeBadge = t => t === 'FBS'
    ? '<span class="badge bg-warning text-dark">FBS</span>'
    : '<span class="badge bg-info text-dark">FBO</span>';
  let html = `
  <div class="d-flex gap-2 align-items-center flex-wrap mb-2">
    <h5 class="mb-0">🗺 География заказов WB</h5>
    <div class="d-flex gap-1">${daysBtn(7)}${daysBtn(14)}${daysBtn(28)}${daysBtn(90)}</div>
    <a class="btn btn-sm btn-outline-success py-0" href="${API}/api/tools/geo/export?days=${_geoDays}"
      title="3 листа: маршруты по артикулам · артикул × склад · Владивосток vs FBS">⬇ Excel по артикулам</a>
    <span class="text-secondary small ms-auto">строки — склад отгрузки, колонки — округ покупателя · без отмен (${fmt(d.cancels_excluded)} отменённых исключено)</span>
  </div>
  <div class="row g-2 mb-3">
    <div class="col-md-4"><div class="card bg-card p-3">
      <div class="text-secondary small">Всего заказов за ${d.days} дн</div>
      <div class="fs-4 fw-bold">${fmt(d.total_qty)} шт · ${fmtRub(d.total_rub)}</div>
    </div></div>
    <div class="col-md-4"><div class="card bg-card p-3">
      <div class="text-secondary small">🔵 FBO — со складов WB</div>
      <div class="fs-4 fw-bold">${fmt(d.fbo.qty)} шт <span class="text-secondary fs-6">(${d.total_qty ? Math.round(d.fbo.qty / d.total_qty * 100) : 0}%)</span></div>
      <div class="text-secondary small">${fmtRub(d.fbo.rub)}</div>
    </div></div>
    <div class="col-md-4"><div class="card bg-card p-3">
      <div class="text-secondary small">🟡 FBS — с нашего склада</div>
      <div class="fs-4 fw-bold">${fmt(d.fbs.qty)} шт <span class="text-secondary fs-6">(${d.total_qty ? Math.round(d.fbs.qty / d.total_qty * 100) : 0}%)</span></div>
      <div class="text-secondary small">${fmtRub(d.fbs.rub)}</div>
    </div></div>
  </div>
  <div class="card bg-card mb-3"><div class="card-body p-0"><div class="table-responsive">
    <table class="table table-sm align-middle mb-0" style="font-size:.85rem"><thead><tr>
      <th style="position:sticky;left:0;background:var(--surface-2);z-index:2">Склад отгрузки</th>
      <th class="text-end">Шт</th><th class="text-end">Доля</th>` +
    okrugs.map(o => `<th class="text-end" title="${esc(o)} федеральный округ покупателя">${_OKRUG_SHORT[o] || o}</th>`).join('') +
    `</tr></thead><tbody>` +
    whs.map(w => `<tr>
      <td style="position:sticky;left:0;background:var(--surface-1);z-index:1;white-space:nowrap">
        ${typeBadge(w.type)} <b>${esc(w.name)}</b>
        <div class="text-secondary" style="font-size:.72rem">${(w.top_regions || []).slice(0, 3).map(([r, q]) => `${esc(r)} ${q}`).join(' · ')}</div>
      </td>
      <td class="text-end fw-semibold">${fmt(w.qty)}</td>
      <td class="text-end text-secondary">${w.share}%</td>` +
      okrugs.map(o => {
        const q = (w.cells || {})[o] || 0;
        if (!q) return '<td class="text-end"><span style="opacity:.2">·</span></td>';
        const heat = Math.min(0.55, 0.08 + q / maxCell * 0.5);
        return `<td class="text-end" style="background:rgba(34,211,238,${heat.toFixed(2)})" title="${esc(w.name)} → ${esc(o)}: ${q} шт"><b>${fmt(q)}</b></td>`;
      }).join('') + `</tr>`).join('') +
    `</tbody></table></div></div></div>
  <div class="row g-3">
    <div class="col-lg-6"><div class="card bg-card p-3">
      <h6>Куда едут заказы — топ регионов покупателей</h6>
      <table class="table table-sm mb-0" style="font-size:.85rem"><tbody>` +
      (d.top_regions || []).map(([r, q]) => `<tr>
        <td>${esc(r)}</td><td class="text-end fw-semibold">${fmt(q)}</td>
        <td class="text-end text-secondary" style="width:70px">${d.total_qty ? (q / d.total_qty * 100).toFixed(1) : 0}%</td>
      </tr>`).join('') +
      `</tbody></table>
    </div></div>
    <div class="col-lg-6"><div class="card bg-card p-3">
      <h6>Как читать</h6>
      <div class="small text-secondary">
        <p class="mb-2">Каждый заказ WB несёт склад отгрузки и регион покупателя — матрица показывает реальные маршруты: например, строка «Владивосток» — что уезжает с ДВ-склада и в какие округа, строка со значком FBS — что мы отправляем сами (Чехов/Москва).</p>
        <p class="mb-2">Ячейка на пересечении «своего» округа — локальные заказы (короткая логистика); всё остальное — межокружные перевозки WB, они дороже и дольше.</p>
        <p class="mb-0">Данные: WB statistics, окно 90 дней, обновление каждые 10 мин. Ozon и ЯМ пока без географии заказов — их API не отдают регион покупателя в нашем сборе (у Ozon доступен только склад отгрузки, добавим при необходимости).</p>
      </div>
    </div></div>
  </div>
  <div class="text-secondary small mt-2">Обновлено: ${esc(d.updated)} · период: последние ${d.days} дней</div>`;
  wrap.innerHTML = html;
}

// ── Охота за слотами + короба и этикетки поставок Ozon ──────────────────────
let _slotsData = null;
async function loadSlots(refresh) {
  const wrap = document.getElementById('toolsOzWrap');
  if (!wrap || _ozTool !== 'slots') return;
  if (!_slotsData || refresh)
    wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Загружаем поставки Ozon…</div>';
  try {
    const [list, watch] = await Promise.all([
      fetchJSON('/api/tools/supply/list', 120000).catch(e => ({ error: e.message })),
      fetchJSON('/api/tools/supply/watch', 15000).catch(() => null)]);
    _slotsData = { list, watch };
    renderSlots();
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger mt-2">Ошибка: ${esc(e.message)}</div>`;
  }
}

async function slotsWatch(body) {
  await fetch('/api/tools/supply/watch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  loadSlots(true);
}

function slotsWatchDraft() {
  const v = parseInt(document.getElementById('slotDraftId')?.value);
  if (v) slotsWatch({ draft_id: v });
}

// Таблицы на отгрузку → сверка с поставками → короба в Ozon → этикетки
let _boxUp = null, _boxApply = null, _boxSel = new Set(), _lblSel = new Set();
const _BOX_ST = {
  ok: ['bg-success', 'сходится — можно заливать'],
  already: ['bg-secondary', 'уже залито этим составом'],
  replace: ['bg-warning text-dark', 'в Ozon другие короба — заменятся'],
  diff: ['bg-danger', 'состав не сходится с заявкой'],
  duplicate: ['bg-secondary', 'дубль'],
  no_order: ['bg-danger', 'заявка не найдена'],
  error: ['bg-danger', 'не прочитался'],
};

async function boxUpload(input) {
  const fl = [...(input.files || [])];
  if (!fl.length) return;
  const fd = new FormData();
  fl.forEach(f => fd.append('files', f));
  _boxUp = { loading: true, n: fl.length };
  _boxApply = null;
  renderSlots();
  try {
    const r = await fetch('/api/tools/supply/boxes/upload', { method: 'POST', body: fd });
    const j = await r.json();
    _boxUp = r.ok && !j.error ? j : { error: j.detail || j.error || ('HTTP ' + r.status) };
    _boxSel = new Set((_boxUp.results || []).filter(x => x.status === 'ok' || x.status === 'replace').map(x => x.supply_id));
  } catch (e) {
    _boxUp = { error: e.message };
  }
  input.value = '';
  renderSlots();
  if (_boxUp && (_boxUp.results || []).some(x => x.status === 'already')) loadSlots();
}

function boxToggle(set, id, on) { on ? set.add(id) : set.delete(id); renderSlots(); }

async function boxApply() {
  const ids = [..._boxSel];
  if (!ids.length) return;
  const repl = (_boxUp.results || []).filter(x => ids.includes(x.supply_id) && x.status !== 'ok').length;
  if (!confirm(`Залить короба в Ozon: ${ids.length} поставок?` +
      (repl ? `\n\nВ ${repl} из них короба заменятся — старые этикетки этих поставок станут недействительны.` : ''))) return;
  _boxApply = { loading: true };
  renderSlots();
  try {
    const r = await fetch('/api/tools/supply/boxes/apply', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ supply_ids: ids }) });
    const j = await r.json();
    _boxApply = r.ok ? j : { error: j.detail || j.error || ('HTTP ' + r.status) };
    if (r.ok) { _boxSel.clear(); (j.results || []).forEach(x => x.status === 'SUCCESS' && _lblSel.add(x.supply_id)); }
  } catch (e) {
    _boxApply = { error: e.message };
  }
  renderSlots();
  loadSlots();
}

let _lblBusy = false;
async function boxLabels(ids) {
  // fetch + blob: видно, что идёт сборка, и видно ошибку (обычная ссылка молчала минуту)
  if (_lblBusy) return;
  const q = ids === 'all' ? 'all=1' : 'supply_ids=' + ids.join(',');
  const n = ids === 'all' ? 'все' : ids.length;
  const el = () => document.getElementById('lblHint');
  _lblBusy = true;
  document.querySelectorAll('.lbl-btn').forEach(b => b.disabled = true);
  const t0 = Date.now();
  const tick = setInterval(() => { const e = el(); if (e) e.innerHTML = `<span class="spinner-border spinner-border-sm"></span> Ozon готовит этикетки (${n} пост.) — ${Math.round((Date.now() - t0) / 1000)} с…`; }, 500);
  try {
    const r = await fetch('/api/tools/supply/labels?' + q);
    if (!r.ok) { let d = r.status; try { d = (await r.json()).detail || d; } catch {} throw new Error(d); }
    const blob = await r.blob();
    const cd = r.headers.get('content-disposition') || '';
    const m = cd.match(/filename\*=UTF-8''([^;]+)/);
    const name = m ? decodeURIComponent(m[1]) : (blob.type.includes('zip') ? 'ozon_labels.zip' : 'labels.pdf');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    clearInterval(tick);
    if (el()) el().textContent = `Готово: ${name}`;
  } catch (e) {
    clearInterval(tick);
    if (el()) el().innerHTML = `<span class="text-danger">Не получилось: ${esc(e.message)}</span>`;
  } finally {
    _lblBusy = false;
    document.querySelectorAll('.lbl-btn').forEach(b => b.disabled = false);
  }
}

function _boxUploadHtml() {
  if (!_boxUp) return '';
  if (_boxUp.loading) return `<div class="small text-secondary mt-2"><span class="spinner-border spinner-border-sm"></span> сверяю ${_boxUp.n} табл. с заявками Ozon (до минуты)…</div>`;
  if (_boxUp.error) return `<div class="small text-danger mt-2">Ошибка: ${esc(_boxUp.error)}</div>`;
  const rows = _boxUp.results || [];
  let h = `<div class="table-responsive mt-2"><table class="table table-sm align-middle mb-1" style="font-size:.82rem"><thead><tr>
    <th></th><th>Файл</th><th>Кластер в файле</th><th>Поставка</th><th>Коробов</th><th>Шт</th><th>Статус</th></tr></thead><tbody>` +
    rows.map(x => {
      const [cls, txt] = _BOX_ST[x.status] || ['bg-secondary', x.status];
      const can = ['ok', 'replace', 'diff'].includes(x.status);
      const det = x.status === 'diff'
        ? (x.diffs || []).map(d => `${d.offer_id}: файл ${d.in_file} / заявка ${d.in_order}`).concat((x.unknown || []).map(u => `${u}: нет в заявке`)).join('; ')
        : (x.note || '');
      return `<tr>
        <td>${can ? `<input type="checkbox" ${_boxSel.has(x.supply_id) ? 'checked' : ''} onchange="boxToggle(_boxSel, ${x.supply_id}, this.checked)">` : ''}</td>
        <td class="small">${esc(x.file || '')}</td><td>${esc(x.file_cluster || '')}</td>
        <td>${x.supply_id ? `<b>${esc(x.date || '')}</b> ${esc(x.cluster || '')}<div class="small text-secondary">${x.supply_id}</div>` : '—'}</td>
        <td>${x.boxes ?? ''}</td><td>${x.qty ?? ''}</td>
        <td><span class="badge ${cls}">${esc(txt)}</span>${det ? `<div class="small text-secondary text-wrap" style="max-width:420px">${esc(det)}</div>` : ''}
          ${(x.warnings || []).length ? `<div class="small text-warning text-wrap">${esc(x.warnings.join('; '))}</div>` : ''}</td></tr>`;
    }).join('') + `</tbody></table></div>`;
  h += `<div class="d-flex align-items-center gap-2"><button class="btn btn-sm btn-info" ${_boxSel.size && !(_boxApply && _boxApply.loading) ? '' : 'disabled'} onclick="boxApply()">Залить отмеченные в Ozon (${_boxSel.size})</button></div>`;
  if (_boxApply) {
    if (_boxApply.loading) h += ` <span class="small text-secondary ms-2"><span class="spinner-border spinner-border-sm"></span> заливаю…</span>`;
    else if (_boxApply.error) h += ` <span class="small text-danger ms-2">${esc(_boxApply.error)}</span>`;
    else h += `<div class="small mt-2">` + (_boxApply.results || []).map(r =>
      `<span class="badge ${r.status === 'SUCCESS' && !(r.rules_failed || []).length ? 'bg-success' : 'bg-danger'} me-1 mb-1">${r.supply_id}: ${
        r.status === 'SUCCESS' ? r.boxes + ' кор.' + ((r.rules_failed || []).length ? ' · Ozon: не выполнено ' + esc(r.rules_failed.join(', ')) : ' · все правила Ozon выполнены') : esc(r.note || r.status)}</span>`).join('') + `</div>`;
  }
  return h;
}

function renderSlots() {
  const wrap = document.getElementById('toolsOzWrap');
  if (!wrap || !_slotsData) return;
  const watches = (_slotsData.watch && _slotsData.watch.watches) || [];
  const L = _slotsData.list || {};
  const sup = L.supplies || [];
  const ST = { DATA_FILLING: 'заполнение', READY_TO_SUPPLY: 'готова к отгрузке',
               ACCEPTED_AT_SUPPLY_WAREHOUSE: 'принята на точке', IN_TRANSIT: 'в пути',
               ACCEPTANCE_AT_STORAGE_WAREHOUSE: 'приёмка на складе' };
  const withBoxes = sup.filter(s => s.boxes > 0);
  let html = `<div class="card bg-card p-3 mb-3">
    <div class="d-flex align-items-center gap-2 flex-wrap">
      <h6 class="mb-0">Короба: таблицы на отгрузку → Ozon</h6>
      <input type="file" accept=".xlsx" multiple class="form-control form-control-sm" style="width:300px" onchange="boxUpload(this)">
      <span class="small text-secondary">можно выбрать сразу несколько «Таблица на отгрузку (N).xlsx»</span>
    </div>
    <div class="small text-secondary mt-1">Каждая таблица (лист «отгрузка OZON») сама находит свою поставку по кластеру и составу. Сначала сверка, заливка — только по кнопке.</div>
    ${_boxUploadHtml()}
  </div>`;

  html += `<div class="card bg-card mb-3"><div class="card-body p-0">
    <div class="d-flex align-items-center gap-2 flex-wrap p-2">
      <h6 class="mb-0 ms-1">Поставки Ozon</h6>
      <button class="btn btn-sm btn-info lbl-btn" ${_lblSel.size ? '' : 'disabled'} onclick="boxLabels([..._lblSel])">Этикетки отмеченных (${_lblSel.size})</button>
      <button class="btn btn-sm btn-outline-info lbl-btn" ${withBoxes.some(s => ['DATA_FILLING', 'READY_TO_SUPPLY'].includes(s.state)) ? '' : 'disabled'} onclick="boxLabels('all')">Все этикетки архивом</button>
      <button class="btn btn-sm btn-outline-secondary" onclick="loadSlots(true)">Обновить</button>
      <span id="lblHint" class="small text-secondary"></span>
    </div>`;
  if (L.error) html += `<div class="alert alert-warning m-2">Поставки не загрузились: ${esc(L.error)}</div>`;
  else html += `<div class="table-responsive"><table class="table table-sm align-middle mb-0 text-nowrap" style="font-size:.85rem"><thead><tr>
      <th><input type="checkbox" title="все с коробами" ${withBoxes.length && withBoxes.every(s => _lblSel.has(s.supply_id)) ? 'checked' : ''}
        onchange="withBoxesToggle(this.checked)"></th>
      <th>Слот</th><th>Кластер</th><th>Поставка</th><th>Статус</th><th>Шт</th><th>Коробов</th><th>Этикетки</th></tr></thead><tbody>` +
      (sup.length ? sup.map(s => {
        const ts = s.timeslot && s.timeslot.from
          ? (iso => `${iso.slice(8, 10)}.${iso.slice(5, 7)} ${iso.slice(11, 16)}`)(new Date(Date.parse(s.timeslot.from) + 3 * 3600e3).toISOString()) : '';
        return `<tr>
          <td>${s.boxes ? `<input type="checkbox" ${_lblSel.has(s.supply_id) ? 'checked' : ''} onchange="boxToggle(_lblSel, ${s.supply_id}, this.checked)">` : ''}</td>
          <td>${ts ? `<b>${esc(ts)}</b>` : `<button class="btn btn-sm btn-outline-info py-0" onclick="slotsWatch({order_id:${s.order_id}})">Охота за слотом</button>`}</td>
          <td>${esc(s.cluster || '')}</td>
          <td>${s.supply_id}<div class="small text-secondary">${esc(s.dropoff || '')}</div></td>
          <td>${esc(ST[s.state] || s.state || '')}</td>
          <td>${s.units ?? ''}</td>
          <td>${s.boxes ? s.boxes + (s.numbered ? '' : ' <span class="small text-warning" title="номера коробов неизвестны: загрузите таблицу — на этикетках будет «Короб N»">без №</span>') : '<span class="text-secondary">—</span>'}</td>
          <td>${s.boxes ? `<a href="#" onclick="boxLabels([${s.supply_id}]);return false" title="архив: каждый короб — отдельный PDF">скачать</a>` : ''}</td></tr>`;
      }).join('') : '<tr><td colspan="8" class="text-secondary p-3">Поставок нет</td></tr>') +
      `</tbody></table></div>`;
  html += `</div></div>`;

  html += `<div class="card bg-card p-3 mb-3">
    <div class="d-flex align-items-center gap-2 flex-wrap">
      <h6 class="mb-0">Охота за слотами</h6>
      <input id="slotDraftId" type="number" class="form-control form-control-sm" style="width:170px" placeholder="№ черновика из ЛК">
      <button class="btn btn-sm btn-outline-info" onclick="slotsWatchDraft()">Добавить охоту</button>
      <span class="small text-secondary">параллельно до 6 целей; охоту по заявке — кнопкой в таблице поставок</span>
    </div>
    ${watches.length ? `<div class="mt-2">` + watches.map(w =>
      `<span class="badge bg-success me-2 mb-1">${w.mode === 'order' ? 'заявка' : 'черновик'} ${w.draft_id || w.order_id}
        · слотов замечено: ${(w.seen || []).length}
        <a href="#" class="text-white ms-1" onclick="slotsWatch({off:'${w.draft_id || w.order_id}'});return false" title="снять">✕</a></span>`).join('') + `</div>` : ''}
    <div class="small text-secondary mt-2">Проверка каждые 7 минут круглосуточно; новые слоты — сообщением в Telegram, бронируешь в ЛК.</div>
  </div>`;
  wrap.innerHTML = html;
}

function withBoxesToggle(on) {
  ((_slotsData && _slotsData.list && _slotsData.list.supplies) || []).forEach(s => {
    if (s.boxes) on ? _lblSel.add(s.supply_id) : _lblSel.delete(s.supply_id);
  });
  renderSlots();
}

// ── Конкуренты: суточные срезы выдачи WB ─────────────────────────────────────// ── Конкуренты: суточные срезы выдачи WB ─────────────────────────────────────
let _compData = null;
let _compQueries = null;
async function loadCompetitors(refresh) {
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || _toolActive !== 'competitors') return;
  if (_compData && !refresh) { renderCompetitors(); return; }
  wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Загружаем срез по конкурентам…</div>';
  try {
    [_compData, _compQueries] = await Promise.all([
      fetchJSON('/api/tools/competitors', 30000),
      fetchJSON('/api/tools/competitors/queries', 15000).catch(() => null),
    ]);
    renderCompetitors();
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger mt-2">Ошибка: ${esc(e.message)}</div>`;
  }
}

async function compSaveQueries(reset) {
  const ta = document.getElementById('compQueriesTa');
  const queries = reset ? [] : (ta ? ta.value.split('\n').map(s => s.trim()).filter(Boolean) : []);
  try {
    const r = await fetch('/api/tools/competitors/queries', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ queries })
    });
    _compQueries = await r.json();
    renderCompetitors();
  } catch (e) { alert('Не сохранилось: ' + e.message); }
}

async function compCollectNow(btn) {
  btn.disabled = true; btn.textContent = '⏳ Собираем через домашний агент (2-5 мин)…';
  try {
    const r = await fetch('/api/tools/competitors/collect', { method: 'POST' });
    const d = await r.json();
    btn.textContent = `Готово: ${d.ok || 0}/${d.queries || 0} запросов`;
    loadCompetitors(true);
  } catch (e) { btn.textContent = 'Ошибка — агент запущен?'; }
  setTimeout(() => { btn.disabled = false; btn.textContent = '🔄 Собрать сейчас'; }, 4000);
}

function _priceDelta(cur, prev) {
  if (cur == null || prev == null || prev === 0) return '';
  const d = Math.round((cur - prev) / prev * 100);
  if (!d) return '';
  const clr = d < 0 ? 'var(--neg)' : 'var(--pos)';
  return ` <span class="small" style="color:${clr}">${d > 0 ? '+' : ''}${d}%</span>`;
}

function renderCompetitors() {
  if (_toolActive !== 'competitors') return;
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || !_compData) return;
  const d = _compData;
  const qList = (_compQueries && _compQueries.queries) || [];
  const isCustom = _compQueries && _compQueries.custom;
  let html = `<div class="card bg-card p-3 mb-3">
    <div class="d-flex gap-2 align-items-center flex-wrap mb-2">
      <b>Поисковые фразы для мониторинга</b>
      <span class="badge ${isCustom ? 'bg-info' : 'bg-secondary'}">${isCustom ? 'свой список' : 'автоматически из названий SKU'}</span>
      <span class="text-secondary small">по одной на строку, до 20</span>
    </div>
    <textarea id="compQueriesTa" class="form-control form-control-sm" rows="5"
      style="font-family:monospace;font-size:.85rem">${esc(qList.join('\n'))}</textarea>
    <div class="d-flex gap-2 mt-2 flex-wrap">
      <button class="btn btn-sm btn-outline-info" onclick="compSaveQueries(false)">💾 Сохранить список</button>
      <button class="btn btn-sm btn-outline-secondary" onclick="compSaveQueries(true)">↺ Вернуть автосписок</button>
      <button class="btn btn-sm btn-outline-success" onclick="compCollectNow(this)">🔄 Собрать сейчас</button>
      <span class="text-secondary small align-self-center">Срез: <b>${esc(d.day || '—')}</b>${d.prev_day ? `, сравнение с ${esc(d.prev_day)}` : ''} · авто-сбор ежедневно через домашний агент</span>
    </div>
  </div>`;
  const qs = d.queries || [];
  if (!qs.length) {
    wrap.innerHTML = html + `<div class="alert alert-info">${esc(d.message || 'Данных ещё нет — нажмите «Собрать сейчас» (домашний агент должен работать)')}</div>`;
    return;
  }
  qs.forEach(qb => {
    const ourBest = qb.items.find(i => i.is_ours);
    html += `<div class="card bg-card mb-3"><div class="card-body p-0">
      <div class="d-flex align-items-center px-3 pt-3 pb-2 flex-wrap gap-2">
        <b>«${esc(qb.query)}»</b>
        ${ourBest ? `<span class="badge" style="background:var(--pos)">мы: №${ourBest.position}</span>` : '<span class="badge bg-secondary">нас нет в топ-30</span>'}
      </div>
      <div class="table-responsive" style="max-height:44vh"><table class="table table-sm align-middle mb-0" style="font-size:.85rem">
      <thead><tr><th>№</th><th>Бренд / товар</th><th class="text-end">Цена</th><th class="text-end">★</th><th class="text-end">Отзывы</th>
      <th class="text-end" title="Прирост отзывов со вчера">+отз/дн</th>
      <th class="text-end" title="Оценка: ~1 отзыв на 40 покупок. Точность ±50%, годится для сравнения конкурентов между собой">≈прод/дн</th></tr></thead><tbody>`;
    qb.items.forEach(i => {
      const ours = i.is_ours;
      const posMove = (i.position_prev && i.position_prev !== i.position)
        ? ` <span class="small" style="color:${i.position < i.position_prev ? 'var(--pos)' : 'var(--neg)'}">${i.position < i.position_prev ? '↑' : '↓'}${Math.abs(i.position - i.position_prev)}</span>` : '';
      html += `<tr style="${ours ? 'background:rgba(16,185,129,.10)' : ''}">
        <td>${i.position}${posMove}</td>
        <td>${ours ? '🟢 ' : ''}<b>${esc(i.brand || '')}</b> <span class="text-secondary">${esc((i.name || '').slice(0, 60))}</span></td>
        <td class="text-end">${i.price != null ? fmtRub(i.price) : '—'}${_priceDelta(i.price, i.price_prev)}</td>
        <td class="text-end">${i.rating || '—'}</td>
        <td class="text-end text-secondary">${fmt(i.feedbacks || 0)}</td>
        <td class="text-end">${i.fb_delta != null ? (i.fb_delta > 0 ? '+' + i.fb_delta : i.fb_delta) : '—'}</td>
        <td class="text-end" style="color:var(--val)">${i.sales_est != null ? '~' + fmt(i.sales_est) : '—'}</td></tr>`;
    });
    html += `</tbody></table></div></div></div>`;
  });
  html += `<div class="text-secondary small">🟢 — наши карточки. Красный % у цены — конкурент снизил цену со вчера (демпинг), стрелки у позиции — движение в выдаче. Спрашивайте агента в Telegram: «что по конкурентам у геля?»</div>`;
  wrap.innerHTML = html;
}

// ── Воронка Ozon (Premium) ────────────────────────────────────────────────────

// ── Инструменты Ozon: переключатель ──────────────────────────────────────────
let _ozTool = 'funnel';
const _OZ_HINTS = {
  funnel: 'Premium-аналитика Ozon: показы → карточка → корзина → заказ по каждому SKU, где теряем продажи',
  clusters: 'Остатки по кластерам Ozon: покрытие, скорость, что везти / остальное (Ozon сам считает продажи/день и покрытие)',
  ads: 'Реклама Ozon (Performance): расход, ДРР, ROAS, заказы и куда утекают деньги по каждой кампании',
  phrases: 'По каким поисковым запросам показываются и кликают ваши товары в рекламе Ozon',
  ozpromo: 'Для продвиженца: продажи и реклама по каждому товару с динамикой к прошлому периоду, ДРР, ROAS, цены, акции и маржа (в т.ч. по цене акции)',
  slots: 'Поставки Ozon: короба из таблиц на отгрузку → Ozon, этикетки коробов PDF/архивом, охота за таймслотами',
};
function setOzTool(t) {
  if (_ozTool === t) return;
  _demoHide();
  _ozTool = t;
  [['ozFunnel', 'funnel'], ['ozClusters', 'clusters'], ['ozPromo', 'ozpromo'], ['ozAds', 'ads'], ['ozPhrases', 'phrases'], ['ozSlots', 'slots']].forEach(([id, k]) =>
    document.getElementById(id)?.classList.toggle('active', k === t));
  const hint = document.getElementById('ozToolHint');
  if (hint) hint.textContent = _OZ_HINTS[t] || '';
  loadOzTool();
}
function loadOzTool() {
  ({ funnel: loadFunnel, clusters: loadOzClusters, ads: loadOzAds, phrases: loadOzPhrases, slots: loadSlots, ozpromo: loadOzPromo })[_ozTool]();
}
function reloadOzTool() {
  ({ funnel: () => loadFunnel(true), clusters: () => loadOzClusters(true),
     ads: () => loadOzAds(true), phrases: () => loadOzPhrases(true),
     slots: () => loadSlots(true), ozpromo: () => loadOzPromo(true) })[_ozTool]();
}

// ── Продвижение по товарам (Ozon): продажи, реклама, цены, акции, маржа ─────
let _ozPromo = null, _ozPromoDays = 7, _ozPromoQ = '', _ozPromoSort = 'rev', _ozPromoOpen = new Set(), _ozPromoTimer = null;
async function loadOzPromo(refresh) {
  const wrap = document.getElementById('toolsOzWrap');
  if (!wrap || _ozTool !== 'ozpromo') return;
  clearTimeout(_ozPromoTimer);
  if (_ozPromo && _ozPromo.days === _ozPromoDays && !refresh && !_ozPromo.building) { renderOzPromo(); return; }
  if (!_ozPromo || !_ozPromo.rows) wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Загружаем продажи, рекламу и акции Ozon…</div>';
  try {
    const d = await fetchJSON(`/api/promosku/ozon?n=${_ozPromoDays}` + (refresh ? '&refresh=true' : ''), 60000);
    _ozPromo = { ...d, days: d.days || _ozPromoDays };
    renderOzPromo();
    if (d.building) _ozPromoTimer = setTimeout(() => loadOzPromo(), 8000);
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger mt-3">Ошибка: ${esc(e.message)}</div>`;
  }
}
function ozPromoDays(n) { _ozPromoDays = n; _ozPromo = null; loadOzPromo(); }
function ozPromoSort(k) { _ozPromoSort = _ozPromoSort === k ? '-' + k : k; renderOzPromo(); }
function ozPromoSearch(v) {
  _ozPromoQ = v; renderOzPromo();
  const el = document.getElementById('ozPromoQ');
  if (el) { el.focus(); el.setSelectionRange(v.length, v.length); }
}
function ozPromoToggle(off) { _ozPromoOpen.has(off) ? _ozPromoOpen.delete(off) : _ozPromoOpen.add(off); renderOzPromo(); }
function _pDyn(v, invert) {
  if (v == null) return '';
  const good = invert ? v < 0 : v > 0;
  const c = v === 0 ? 'text-secondary' : (good ? 'text-success' : 'text-danger');
  return `<div class="small ${c}">${v > 0 ? '+' : ''}${v}%</div>`;
}
function _pMargin(m) {
  if (!m) return '<span class="text-secondary">—</span>';
  const c = m.rub < 0 ? 'text-danger' : (m.pct < 10 ? 'text-warning' : '');
  return `<span class="${c}">${fmtRub(m.rub)}</span><div class="small text-secondary">${m.pct}%</div>`;
}
function _pDate(s) { return s ? s.slice(8, 10) + '.' + s.slice(5, 7) : ''; }
function renderOzPromo() {
  if (_ozTool !== 'ozpromo') return;
  const wrap = document.getElementById('toolsOzWrap');
  const d = _ozPromo;
  if (!wrap || !d) return;
  const per = [7, 14, 28].map(n => `<button class="btn btn-sm ${n === _ozPromoDays ? 'btn-primary' : 'btn-outline-secondary'}" onclick="ozPromoDays(${n})">${n} дн</button>`).join('');
  let head = `<div class="d-flex flex-wrap gap-2 align-items-center mb-2">
    <div class="btn-group">${per}</div>
    <input id="ozPromoQ" class="form-control form-control-sm" style="max-width:240px" placeholder="Поиск: артикул или название" value="${esc(_ozPromoQ)}" oninput="ozPromoSearch(this.value)">
    <span class="small text-secondary ms-auto">${d.period ? `Период ${_pDate(d.period[0])}–${_pDate(d.period[1])} vs ${_pDate(d.prev[0])}–${_pDate(d.prev[1])}` : ''}${d.built ? ' · собрано ' + esc(d.built) : ''}</span>
  </div>`;
  if (d.building && !d.rows) head += `<div class="alert alert-info py-2 small"><span class="spinner-border spinner-border-sm me-2"></span>Собираем данные: ${esc(d.progress || '')}. Отчёты рекламы Ozon строятся несколько минут — страница обновится сама.</div>`;
  else if (d.building) head += `<div class="small text-secondary mb-2"><span class="spinner-border spinner-border-sm me-1" style="width:.7rem;height:.7rem"></span>Показаны данные${d.built ? ' от ' + esc(d.built) : ''}, свежие подтягиваются в фоне.</div>`;
  if (d.error) head += `<div class="alert alert-danger py-2 small">Ошибка сборки: ${esc(d.error)}</div>`;
  if ((d.warnings || []).length) head += `<div class="alert alert-warning py-2 small">Часть данных не загрузилась: ${esc(d.warnings.join('; '))}</div>`;
  if (!d.rows) { wrap.innerHTML = head; return; }
  const T = d.totals || {};
  const kpi = (t, v, dyn, inv) => `<div class="col"><div class="card p-2 h-100"><div class="small text-secondary">${t}</div><div class="fs-5 fw-semibold">${v}</div>${dyn != null ? _pDyn(dyn, inv) : ''}</div></div>`;
  const dy = (a, b) => b ? Math.round((a / b - 1) * 100) : null;
  head += `<div class="row row-cols-2 row-cols-md-5 g-2 mb-3">
    ${kpi('Заказано, шт', fmt(T.qty), dy(T.qty, T.qty_prev))}
    ${kpi('Выручка (заказы)', fmtRub(T.rev), dy(T.rev, T.rev_prev))}
    ${kpi('Расход на рекламу', fmtRub(T.ad), dy(T.ad, T.ad_prev), true)}
    ${kpi('ДРР общий', T.drr != null ? T.drr + '%' : '—', T.drr != null && T.drr_prev != null ? Math.round((T.drr - T.drr_prev) * 10) / 10 : null, true)}
    ${kpi('ROAS рекламы', T.roas != null ? T.roas : '—')}
  </div>`;
  if (!d.has_costs) head += `<div class="alert alert-warning py-2 small">Маржа не считается: в кабинете нет себестоимости товаров (или юнит-экономика Ozon ещё собирается).</div>`;
  const q = _ozPromoQ.trim().toLowerCase();
  let rows = d.rows.filter(r => !q || r.offer.toLowerCase().includes(q) || (r.name || '').toLowerCase().includes(q));
  const sk = _ozPromoSort.replace('-', ''), dir = _ozPromoSort.startsWith('-') ? 1 : -1;
  const val = r => sk === 'margin' ? (r.margin ? r.margin.rub : -1e9) : sk === 'margin_promo' ? (r.margin_promo ? r.margin_promo.rub : -1e9) : (r[sk] ?? -1e9);
  rows = rows.slice().sort((a, b) => dir * (val(a) - val(b)));
  const th = (k, t, cls = '') => `<th class="${cls}" style="cursor:pointer;white-space:nowrap" onclick="ozPromoSort('${k}')">${t}${sk === k ? (dir < 0 ? ' ▾' : ' ▴') : ''}</th>`;
  let html = `<div class="table-responsive"><style>.ozp td.text-end{white-space:nowrap}</style><table class="table table-sm table-hover align-middle small ozp">
    <thead><tr><th>Товар</th>${th('qty', 'Заказы, шт', 'text-end')}${th('rev', 'Выручка', 'text-end')}${th('ad', 'Реклама', 'text-end')}${th('drr', 'ДРР общий', 'text-end')}${th('roas', 'ROAS', 'text-end')}${th('price', 'Цена', 'text-end')}<th>Акция (ближайшая)</th>${th('promo_price', 'Цена в акции', 'text-end')}${th('promo_discount', 'Скидка', 'text-end')}${th('margin', 'Маржа/шт', 'text-end')}${th('margin_promo', 'Маржа в акции', 'text-end')}</tr></thead><tbody>`;
  for (const r of rows.slice(0, 500)) {
    const a = r.actions || [], open = _ozPromoOpen.has(r.offer);
    const near = a[0];
    const actCell = near ? `<a href="#" class="text-decoration-none" onclick="ozPromoToggle('${esc(r.offer)}');return false">${a.length > 1 ? (open ? '▾ ' : '▸ ') : ''}${esc(near.title)}</a>
      <div class="small text-secondary">${near.status} · ${_pDate(near.start)}–${_pDate(near.end)}${a.length > 1 ? ` · ещё ${r.actions_total - 1}` : ''}</div>` : '<span class="text-secondary">нет</span>';
    html += `<tr>
      <td style="max-width:280px"><div class="fw-semibold">${esc(r.offer)}</div><div class="text-secondary text-truncate" title="${esc(r.name)}">${esc(r.name)}</div></td>
      <td class="text-end">${fmt(r.qty)}${_pDyn(r.qty_dyn)}</td>
      <td class="text-end">${fmtRub(r.rev)}${_pDyn(r.rev_dyn)}</td>
      <td class="text-end" title="За клики: ${fmtRub(r.ad_cpc)} · Оплата за заказ: ${fmtRub(r.ad_cpo)} · Показы ${fmt(r.views)} · Клики ${fmt(r.clicks)} · Заказы с рекламы ${fmt(r.ad_orders)}">${r.ad ? fmtRub(r.ad) : '—'}${_pDyn(r.ad_dyn, true)}</td>
      <td class="text-end" title="ДРР общий = реклама ÷ вся выручка товара; ДРР рекламы = реклама ÷ выручка с рекламы">${r.ad ? (r.drr != null ? r.drr + '%' : '—') : '—'}${r.ad && r.drr_prev ? `<div class="small text-secondary">было ${r.drr_prev}%</div>` : ''}${r.ad && r.ad_rev ? `<div class="small text-secondary">рекл. ${Math.round(r.ad / r.ad_rev * 1000) / 10}%</div>` : ''}</td>
      <td class="text-end">${r.roas != null ? r.roas : '—'}</td>
      <td class="text-end">${r.price ? fmtRub(r.price) : '—'}${r.buyer_price && r.buyer_price !== r.price ? `<div class="small text-secondary" title="Цена с учётом акций Ozon">${fmtRub(r.buyer_price)}</div>` : ''}</td>
      <td style="max-width:260px">${actCell}</td>
      <td class="text-end">${r.promo_price ? fmtRub(r.promo_price) : '—'}</td>
      <td class="text-end">${r.promo_discount != null ? ((r.actions || [])[0] || {}).no_discount ? '<span class="text-secondary small">без скидки</span>' : r.promo_discount + '%' : '—'}</td>
      <td class="text-end">${_pMargin(r.margin)}</td>
      <td class="text-end">${_pMargin(r.margin_promo)}</td></tr>`;
    if (open && a.length > 1) {
      for (const x of a.slice(1)) {
        html += `<tr class="table-active"><td></td><td colspan="6"></td>
          <td><div>${esc(x.title)}</div><div class="small text-secondary">${x.status} · ${_pDate(x.start)}–${_pDate(x.end)}</div></td>
          <td class="text-end">${x.action_price ? fmtRub(x.action_price) : '—'}</td>
          <td class="text-end">${x.discount != null ? x.discount + '%' : '—'}</td>
          <td></td><td class="text-end">${_pMargin(x.margin)}</td></tr>`;
      }
    }
  }
  html += '</tbody></table></div>';
  if (rows.length > 500) html += `<div class="small text-secondary">Показаны первые 500 из ${rows.length} — уточните поиск.</div>`;
  html += `<div class="small text-secondary mt-2">Заказы и выручка — аналитика Ozon (заказано). Реклама = «за клики» + «оплата за заказ»; ДРР = реклама / выручка; ROAS = выручка с рекламы / расход. «Участвует» — цена товара в акции; «можно войти» — максимальная цена, при которой Ozon примет товар в акцию. Маржа — по юнит-экономике кабинета (комиссия, эквайринг, логистика, хранение, себестоимость) с рекламой на штуку.</div>`;
  if ((d.truncated || []).length) html += `<div class="small text-warning">Не все товары загружены по акциям: ${esc(d.truncated.join(', '))}</div>`;
  wrap.innerHTML = head + html;
}

let _ozClustersData = null;
async function loadOzClusters(refresh) {
  const wrap = document.getElementById('toolsOzWrap');
  if (!wrap || _ozTool !== 'clusters') return;
  if (_ozClustersData && !refresh) { renderOzClusters(); return; }
  wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Загружаем остатки Ozon по кластерам…</div>';
  try {
    _ozClustersData = await fetchJSON('/api/tools/ozon/clusters' + (refresh ? '?refresh=true' : ''), 120000);
    renderOzClusters();
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger mt-3">Ошибка: ${esc(e.message)}</div>`;
  }
}

function renderOzClusters() {
  if (_ozTool !== 'clusters') return;
  const wrap = document.getElementById('toolsOzWrap');
  if (!wrap || !_ozClustersData) return;
  const d = _ozClustersData;
  if (d.message) { wrap.innerHTML = `<div class="alert alert-info">${esc(d.message)}</div>`; return; }
  let html = `<div class="d-flex justify-content-end mb-2">
    <a href="/api/tools/ozon/clusters/export" class="btn btn-sm btn-outline-success" download>⬇ Экспорт в Excel</a></div>
    <div class="d-flex gap-3 flex-wrap mb-3">
    <div class="metric-card" style="min-width:160px"><div class="mc-head">⚠ Слабых кластеров</div>
      <div class="mc-val" style="color:${d.weak ? 'var(--warn-c)' : 'var(--pos)'}">${d.weak}</div>
      <div class="mc-sub">покрытие меньше 15 дней</div></div>
    <div class="metric-card" style="min-width:160px"><div class="mc-head">📦 Излишки (всего)</div>
      <div class="mc-val">${fmt(d.excess_total || 0)}</div><div class="mc-sub">шт сверх нужного (по оценке Ozon)</div></div>
  </div><div class="row g-3">`;
  (d.items || []).forEach(it => {
    const [label, clr] = _CL_STATUS[it.status] || _CL_STATUS.ok;
    html += `<div class="col-12 col-md-6 col-xl-4"><div class="metric-card h-100" style="border-left:3px solid ${clr}">
      <div class="d-flex justify-content-between align-items-start">
        <b style="color:var(--ink);font-size:15px">${esc(it.cluster)}</b>
        <span class="small" style="color:${clr}">${label}</span></div>
      <div class="small mb-2" style="color:${it.need ? 'var(--neg)' : 'var(--muted)'}">К заказу: ${it.need ? fmt(it.need) + ' шт' : 'не требуется'}</div>
      <div class="d-flex gap-4">
        <div><div style="font-size:20px;font-weight:700;color:var(--val)">${it.spd.toLocaleString('ru-RU')}</div><div class="text-secondary" style="font-size:11px">продаж/день</div></div>
        <div><div style="font-size:20px;font-weight:700;color:var(--val)">${fmt(it.stock)}</div><div class="text-secondary" style="font-size:11px">остаток, шт</div></div>
      </div>
      <div class="small mt-2" style="color:var(--ink-2)">Покрытие: <b style="color:${clr}">${it.coverage != null ? it.coverage + ' дн' : '—'}</b>${it.excess ? ` · <span class="text-secondary">излишки ${fmt(it.excess)} шт</span>` : ''}</div>
      ${(it.skus || []).length ? `
      <details class="mt-2">
        <summary class="small" style="cursor:pointer;color:var(--gold)">🚚 Что везти: ${it.skus.length} арт.</summary>
        <table class="table table-sm mb-0 mt-1" style="font-size:.74rem">
          <thead><tr><th>Артикул</th><th class="text-end">Прод/д</th><th class="text-end">Здесь</th><th class="text-end">Покр.</th><th class="text-end">Везти</th></tr></thead>
          <tbody>${it.skus.map(s => `<tr>
            <td><code style="color:var(--val-soft)">${esc(s.sku)}</code> <span class="text-secondary">${esc((s.name || '').slice(0, 20))}</span></td>
            <td class="text-end">${s.ads}</td><td class="text-end">${fmt(s.stock)}</td>
            <td class="text-end" style="color:${s.idc < 7 ? 'var(--neg)' : s.idc < 15 ? 'var(--warn-c)' : 'var(--ink)'}">${s.idc}</td>
            <td class="text-end"><b style="color:var(--pos)">${fmt(s.need)}</b></td></tr>`).join('')}</tbody>
        </table></details>` : ''}
      ${(it.other_skus || []).length ? `
      <details class="mt-1">
        <summary class="small" style="cursor:pointer;color:var(--dim)">📦 Остальное: ${it.other_skus.length} арт.</summary>
        <table class="table table-sm mb-0 mt-1" style="font-size:.74rem">
          <thead><tr><th>Артикул</th><th class="text-end">Прод/д</th><th class="text-end">Здесь</th><th class="text-end">Покр.</th><th class="text-end">Оборач.</th></tr></thead>
          <tbody>${it.other_skus.map(s => `<tr>
            <td><code style="color:var(--val-soft)">${esc(s.sku)}</code> <span class="text-secondary">${esc((s.name || '').slice(0, 20))}</span></td>
            <td class="text-end">${s.ads}</td><td class="text-end">${fmt(s.stock)}</td>
            <td class="text-end" style="color:var(--ink-2)">${s.idc}</td>
            <td class="text-end text-secondary">${esc(s.grade)}</td></tr>`).join('')}</tbody>
        </table></details>` : ''}
    </div></div>`;
  });
  html += `</div><div class="text-secondary small mt-3">Данные — из аналитики остатков Ozon (/v1/analytics/stocks): продажи/день (ads), покрытие (idc), оборачиваемость и излишки Ozon считает сам, по кластерам. Дозаказ — до ${d.target_days} дней покрытия. Обновлено: ${d.fetched_at}</div>`;
  wrap.innerHTML = html;
}

let _funnelData = null;

async function loadFunnel(refresh) {
  const wrap = document.getElementById('toolsOzWrap');
  if (!wrap || _ozTool !== 'funnel') return;
  if (_funnelData && !refresh) { renderFunnel(); return; }
  wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Загружаем аналитику Ozon…</div>';
  try {
    _funnelData = await fetchJSON('/api/tools/funnel' + (refresh ? '?refresh=true' : ''), 120000);
    if (_ozTool !== 'funnel') return;
    renderFunnel();
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger mt-3">Ошибка: ${e.message}</div>`;
  }
}

const _FUNNEL_BN = {
  visibility: ['🔴 Нет показов',    'var(--neg)'],
  ctr:        ['🟠 Не кликают',     'var(--warn-c)'],
  cart:       ['🟡 Не кладут в корзину', 'var(--warn-c)'],
  checkout:   ['🟣 Не выкупают',    '#c084fc'],
  ok:         ['🟢 Здоровая',       'var(--pos)'],
};

function renderFunnel() {
  const wrap = document.getElementById('toolsOzWrap');
  if (!wrap || !_funnelData) return;
  const d = _funnelData;
  if (d.error) { wrap.innerHTML = `<div class="alert alert-warning">⚠ ${esc(d.error)}</div>`; return; }
  if (!(d.items || []).length) { wrap.innerHTML = '<div class="alert alert-info">Ozon не вернул данных аналитики</div>'; return; }

  // группировка как везде
  const groupMap = {};
  d.items.forEach(it => {
    const g = articleGroup({ supplierArticle: it.sku, brand: it.group });
    (groupMap[g] = groupMap[g] || []).push(it);
  });
  const orderedGroups = GROUP_ORDER.filter(g => groupMap[g]).map(g => [g, groupMap[g]]);

  let html = `<div class="card border-0 bg-card"><div class="card-body p-0"><div class="table-responsive" style="max-height:75vh">
    <table class="table table-sm align-middle mb-0 text-nowrap"><thead><tr>
      <th style="min-width:200px;position:sticky;left:0;background:var(--t-sticky);z-index:2">Товар</th>
      <th class="text-end" title="Средняя позиция в категории (ниже — выше в выдаче)">Ср. поз.</th>
      <th class="text-end" title="Показы в поиске и каталоге">Показы</th>
      <th class="text-end" title="Открытия карточки">Карточка</th>
      <th class="text-end" title="CTR: карточка/показы">CTR</th>
      <th class="text-end" title="Добавления в корзину">Корзина</th>
      <th class="text-end" title="Корзина/карточка">В корз.%</th>
      <th class="text-end">Заказы</th>
      <th class="text-end" title="Заказы/корзина">Выкуп%</th>
      <th class="text-end">Выручка</th>
      <th style="min-width:260px">Узкое место</th>
    </tr></thead><tbody>`;
  const fnGroup = (gname, list) => {
    if (!treeOn()) return `<tr class="table-secondary"><td colspan="11" style="padding:6px 12px"><strong>${gname}</strong> <span class="text-secondary small">(${list.length} арт.)</span></td></tr>`;
    const S = k => list.reduce((a, it) => a + (+it[k] || 0), 0);
    const se = S('search'), pd = S('pdp'), tc = S('tocart'), or = S('orders');
    const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 + '%' : '—';
    return `<tr class="table-secondary"><td style="padding:6px 12px"><strong>${esc(gname)}</strong> <span class="text-secondary small">(${list.length} арт.)</span></td>
      <td></td><td class="text-end">${fmt(se)}</td><td class="text-end">${fmt(pd)}</td><td class="text-end">${pct(pd, se)}</td>
      <td class="text-end">${fmt(tc)}</td><td class="text-end">${pct(tc, pd)}</td><td class="text-end">${fmt(or)}</td>
      <td class="text-end">${pct(or, tc)}</td><td class="text-end">${fmtRub(S('revenue'))}</td><td></td></tr>`;
  };
  const fnItem = it => {
      let html = '';
      const [lbl, clr] = _FUNNEL_BN[it.bottleneck] || _FUNNEL_BN.ok;
      // мини-воронка: 4 сегмента с шириной по log
      const seg = (v, max) => Math.max(4, Math.round(Math.min(1, (v || 0) / (max || 1)) * 60));
      const mx = it.search || 1;
      html += `<tr style="background:var(--t-row)">
        <td style="position:sticky;left:0;background:var(--t-sticky);padding:6px 12px">
          <code style="color:var(--val-soft)">${esc(it.sku)}</code>
          <div class="small text-secondary" style="max-width:190px;overflow:hidden;text-overflow:ellipsis">${esc(it.name)}</div></td>
        <td class="text-end" style="color:${it.position ? (it.position <= 50 ? 'var(--pos)' : it.position <= 120 ? 'var(--warn-c)' : 'var(--neg)') : 'var(--muted)'}">${it.position || '—'}</td>
        <td class="text-end">${fmt(it.search)}</td>
        <td class="text-end">${fmt(it.pdp)}</td>
        <td class="text-end" style="color:${it.ctr != null && it.ctr < 2 ? 'var(--neg)' : 'var(--ink)'}">${it.ctr != null ? it.ctr + '%' : '—'}</td>
        <td class="text-end">${fmt(it.tocart)}</td>
        <td class="text-end" style="color:${it.cart_pct != null && it.cart_pct < 5 ? 'var(--neg)' : it.cart_pct > 100 ? 'var(--muted)' : 'var(--ink)'}">${it.cart_pct != null ? it.cart_pct + '%' : '—'}</td>
        <td class="text-end" style="color:var(--val);font-weight:600">${fmt(it.orders)}</td>
        <td class="text-end" style="color:${it.buy_pct > 100 ? 'var(--muted)' : 'var(--ink)'}">${it.buy_pct != null ? it.buy_pct + '%' : '—'}</td>
        <td class="text-end" style="color:var(--pos)">${fmtRub(it.revenue)}</td>
        <td class="small"><span style="color:${clr};font-weight:600">${lbl}</span> <span class="text-secondary">${esc(it.bottleneck_why)}</span></td>
      </tr>`;
      return html;
  };
  if (treeOn()) {
    html += treeRows(d.items, { sku: it => it.sku, brand: it => it.group, group: fnGroup, item: fnItem });
  } else {
    orderedGroups.forEach(([gname, list]) => {
      html += fnGroup(gname, list);
      list.forEach(it => { html += fnItem(it); });
    });
  }
  html += `</tbody></table></div></div></div>
  <div class="text-secondary small mt-2">Premium-аналитика Ozon за период <b>${d.period || d.days + ' дней'}</b> (полные дни, сегодня/вчера исключены — Ozon отдаёт с задержкой). «Показы» — только из поиска/каталога; карточку могут открыть и напрямую (реклама, ссылка, избранное), а заказ оформить без корзины («Купить сразу») — поэтому проценты в корзину/выкуп иногда выше 100%, это не ошибка, а не-строгая воронка. Товары с проблемной воронкой — сверху. Обновлено: ${d.fetched_at}</div>`;
  wrap.innerHTML = html;
}

// ── Реклама Ozon (Performance) v2 ─────────────────────────────────────────────
// Кампании с датами запуска, товары, бренды, динамика к прошлому периоду.
let _ozAdsData = null, _ozAdsDays = 28, _ozAdsBrand = '', _ozAdsOpen = new Set(), _ozAdsSort = 'spent';
async function loadOzAds(refresh) {
  const wrap = document.getElementById('toolsOzWrap');
  if (!wrap || _ozTool !== 'ads') return;
  if (_ozAdsData && _ozAdsData.days === _ozAdsDays && !refresh) { renderOzAds(); return; }
  if (!_ozAdsData || _ozAdsData.days !== _ozAdsDays) wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Загружаем рекламу Ozon…</div>';
  try {
    const d = await fetchJSON(`/api/tools/ozads2?period=${_ozAdsDays}` + (refresh ? '&refresh=true' : ''), 120000);
    if (d.building && !d.campaigns) {
      wrap.innerHTML = `<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>${esc(d.message || 'Собираю статистику…')}${d.error ? `<div class="text-danger small mt-2">${esc(d.error)}</div>` : ''}</div>`;
      setTimeout(() => { if (_ozTool === 'ads') loadOzAds(); }, 15000);
      return;
    }
    if (d.error && !d.campaigns) { wrap.innerHTML = `<div class="alert alert-warning mt-2">${esc(d.error)}</div>`; return; }
    _ozAdsData = d;
    renderOzAds();
    if (d.refreshing) setTimeout(() => { if (_ozTool === 'ads') loadOzAds(); }, 30000);
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger mt-2">Ошибка: ${esc(e.message)}</div>`;
  }
}
function setOzAdsDays(n) { _ozAdsDays = n; _ozAdsData = null; loadOzAds(); }
function setOzAdsBrand(b) { _ozAdsBrand = _ozAdsBrand === b ? '' : b; renderOzAds(); }
function toggleOzCamp(id) { _ozAdsOpen.has(id) ? _ozAdsOpen.delete(id) : _ozAdsOpen.add(id); renderOzAds(); }
function setOzAdsSort(k) { _ozAdsSort = k; renderOzAds(); }

function _ozDelta(cur, prev, invert) {
  if (prev == null || cur == null || !prev) return '';
  const p = Math.round((cur - prev) / Math.abs(prev) * 100);
  if (!p) return '<span class="text-secondary small">0%</span>';
  const good = invert ? p < 0 : p > 0;
  return `<span class="small" style="color:${good ? 'var(--pos)' : 'var(--neg)'}">${p > 0 ? '▲' : '▼'}${Math.abs(p)}%</span>`;
}
function _ozDrrDelta(cur, prev) {
  if (cur == null || prev == null) return '';
  const d = Math.round((cur - prev) * 10) / 10;
  if (!d) return '';
  return `<span class="small" style="color:${d < 0 ? 'var(--pos)' : 'var(--neg)'}">${d > 0 ? '+' : ''}${d} п.п.</span>`;
}
const _ozDate = s => s ? s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(2, 4) : '—';
const _ozPct = v => v == null ? '—' : `<b style="color:${_drrColor(v)}">${v}%</b>`;

function renderOzAds() {
  if (_ozTool !== 'ads') return;
  const wrap = document.getElementById('toolsOzWrap');
  if (!wrap || !_ozAdsData) return;
  const d = _ozAdsData, c = d.total.cur, p = d.total.prev;
  const days = [7, 14, 28, 60, 90].map(n => `<button class="btn btn-sm ${n === _ozAdsDays ? 'btn-success' : 'btn-outline-secondary'}" onclick="setOzAdsDays(${n})">${n} дн.</button>`).join('');
  const tile = (lab, val, sub) => `<div class="col-6 col-md-4 col-xl-2"><div class="p-3 h-100" style="background:var(--surface-2);border:1px solid var(--border);border-radius:12px">
    <div class="small text-secondary">${lab}</div><div style="font-size:1.35rem;font-weight:700">${val}</div><div class="small">${sub || ''}</div></div></div>`;
  const kpis = `<div class="row g-2 mb-3">
    ${tile('Расход на рекламу', fmtRub(c.spent), _ozDelta(c.spent, p.spent, true) + ` <span class="text-secondary">было ${fmtRub(p.spent)}</span>`)}
    ${tile('Выручка с рекламы', fmtRub(c.orders_money), _ozDelta(c.orders_money, p.orders_money) + ` <span class="text-secondary">было ${fmtRub(p.orders_money)}</span>`)}
    ${tile('ДРР рекламы', _ozPct(c.drr), _ozDrrDelta(c.drr, p.drr) + ` <span class="text-secondary">было ${p.drr == null ? '—' : p.drr + '%'}</span>`)}
    ${tile('Общий ДРР товаров', _ozPct(d.total.general_drr), '<span class="text-secondary">расход ÷ все продажи рекламируемых товаров</span>')}
    ${tile('Заказы с рекламы', fmt(c.orders), _ozDelta(c.orders, p.orders) + ` <span class="text-secondary">цена заказа ${fmtRub(c.cpo)}</span>`)}
    ${tile('CTR · цена клика', `${c.ctr}% · ${c.cpc} ₽`, `<span class="text-secondary">было ${p.ctr}% · ${p.cpc} ₽</span>`)}
  </div>`;

  // бренды
  const brands = d.brands || [];
  const brandRows = brands.map(b => `<tr style="cursor:pointer;${_ozAdsBrand === b.brand ? 'background:var(--brand-soft)' : ''}" onclick="setOzAdsBrand('${esc(b.brand).replace(/'/g, "\\'")}')">
    <td class="text-start"><b>${esc(b.brand)}</b> <span class="text-secondary small">${b.skus} тов.</span></td>
    <td>${fmtRub(b.spent)}</td><td>${b.share}%</td><td>${fmtRub(b.orders_money)}</td><td>${fmt(b.orders)}</td>
    <td>${_ozPct(b.drr)}</td><td>${_ozPct(b.general_drr)}</td><td>${b.ctr}%</td><td>${fmtRub(b.cpo)}</td></tr>`).join('');
  const brandTbl = brands.length ? `<div class="mb-3" style="background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:12px 14px">
    <div class="fw-bold mb-2">По брендам <span class="text-secondary small fw-normal">— нажмите на бренд, чтобы отфильтровать кампании и товары</span></div>
    <div class="table-responsive"><table class="table table-sm mb-0 align-middle" style="font-size:.85rem"><thead><tr class="text-secondary small">
    <th class="text-start">Бренд</th><th>Расход</th><th>Доля</th><th>Выручка с рекламы</th><th>Заказы</th><th>ДРР</th><th>Общий ДРР</th><th>CTR</th><th>Цена заказа</th></tr></thead>
    <tbody>${brandRows}</tbody></table></div></div>` : '';

  // кампании
  let camps = (d.campaigns || []).filter(x => !_ozAdsBrand || (x.brands || []).includes(_ozAdsBrand));
  const sk = _ozAdsSort;
  camps = [...camps].sort((a, b) => sk === 'drr' ? ((b.cur.drr ?? -1) - (a.cur.drr ?? -1))
    : sk === 'launch' ? ((b.from || b.created) > (a.from || a.created) ? 1 : -1)
    : sk === 'orders' ? (b.cur.orders - a.cur.orders) : (b.cur.spent - a.cur.spent));
  const stateCls = st => st === 'RUNNING' || st === 'ACTIVE' ? 'var(--pos)' : st === 'ARCHIVED' || st === 'FINISHED' ? 'var(--muted)' : 'var(--warn-c)';
  const campRows = camps.map(x => {
    const open = _ozAdsOpen.has(x.id);
    const budget = x.daily_budget ? `${fmtRub(x.daily_budget)}/день` : x.weekly_budget ? `${fmtRub(x.weekly_budget)}/нед` : '—';
    let row = `<tr style="cursor:pointer" onclick="toggleOzCamp('${x.id}')">
      <td class="text-start" style="max-width:320px"><span style="color:var(--gold)">${x.skus && x.skus.length ? (open ? '▾' : '▸') : ' '}</span> <b>${esc(x.title)}</b>
        <div class="small text-secondary">${esc(x.type)}${x.payment ? ' · ' + x.payment : ''}${(x.brands || []).length ? ' · ' + esc(x.brands.join(', ')) : ''}</div></td>
      <td><span style="color:${stateCls(x.state_code)}">●</span> ${esc(x.state)}</td>
      <td style="white-space:nowrap">${_ozDate(x.from || x.created)}${x.new_in_period ? ' <span class="badge" style="background:var(--gold-soft);color:var(--gold)">новая</span>' : ''}
        <div class="small text-secondary">${x.running_days != null ? x.running_days + ' дн.' : ''}${x.to ? ' · до ' + _ozDate(x.to) : ''}</div></td>
      <td>${budget}</td>
      <td>${fmtRub(x.cur.spent)}<div>${_ozDelta(x.cur.spent, x.prev.spent, true)}</div></td>
      <td>${fmtRub(x.cur.orders_money)}<div>${_ozDelta(x.cur.orders_money, x.prev.orders_money)}</div></td>
      <td>${fmt(x.cur.orders)}</td>
      <td>${_ozPct(x.cur.drr)}<div>${_ozDrrDelta(x.cur.drr, x.prev.drr)}</div></td>
      <td>${x.cur.ctr}%</td><td>${x.cur.cpc} ₽</td><td>${fmtRub(x.cur.cpo)}</td></tr>`;
    if (open && x.skus && x.skus.length) {
      row += x.skus.filter(r => !_ozAdsBrand || r.brand === _ozAdsBrand).map(r => `<tr style="background:var(--surface-2);font-size:.8rem">
        <td class="text-start ps-4" colspan="3"><span class="text-secondary">${esc(r.art)}</span> ${esc(r.title)} <span class="text-secondary">· ${esc(r.brand)}</span></td>
        <td class="text-secondary">ставка ${r.avg_bid} ₽</td><td>${fmtRub(r.spent)}</td><td>${fmtRub(r.orders_money)}</td><td>${fmt(r.orders)}</td>
        <td>${_ozPct(r.drr)}</td><td>${r.ctr}%</td><td>${r.cpc} ₽</td><td>${fmtRub(r.cpo)}</td></tr>`).join('');
    }
    return row;
  }).join('');
  const sortBtn = (k, lab) => `<button class="btn btn-sm ${_ozAdsSort === k ? 'btn-success' : 'btn-outline-secondary'}" onclick="setOzAdsSort('${k}')">${lab}</button>`;
  const campTbl = `<div class="mb-3" style="background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:12px 14px">
    <div class="d-flex flex-wrap gap-2 align-items-center mb-2"><div class="fw-bold me-2">Кампании${_ozAdsBrand ? ' · ' + esc(_ozAdsBrand) : ''}</div>
      <span class="small text-secondary">сортировка:</span>${sortBtn('spent', 'расход')}${sortBtn('drr', 'ДРР')}${sortBtn('orders', 'заказы')}${sortBtn('launch', 'дата запуска')}
      <span class="small text-secondary ms-auto">▸ — нажмите на кампанию, чтобы увидеть товары · стрелки — к прошлым ${d.days} дн.</span></div>
    <div class="table-responsive"><table class="table table-sm mb-0 align-middle" style="font-size:.85rem"><thead><tr class="text-secondary small">
      <th class="text-start">Кампания</th><th>Статус</th><th>Запуск</th><th>Бюджет</th><th>Расход</th><th>Выручка</th><th>Заказы</th><th>ДРР</th><th>CTR</th><th>Клик</th><th>Цена заказа</th></tr></thead>
      <tbody>${campRows || '<tr><td colspan="11" class="text-secondary">Нет кампаний с расходом за период</td></tr>'}</tbody></table></div></div>`;

  // товары
  const skus = (d.skus || []).filter(r => !_ozAdsBrand || r.brand === _ozAdsBrand).slice(0, 100);
  const skuTbl = `<div class="mb-3" style="background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:12px 14px">
    <div class="fw-bold mb-2">Товары в рекламе${_ozAdsBrand ? ' · ' + esc(_ozAdsBrand) : ''} <span class="text-secondary small fw-normal">топ-100 по расходу · общий ДРР — расход ÷ все продажи товара (реклама + органика)</span></div>
    <div class="table-responsive" style="max-height:520px"><table class="table table-sm mb-0 align-middle" style="font-size:.82rem"><thead style="position:sticky;top:0;background:var(--surface-2)"><tr class="text-secondary small">
      <th class="text-start">Товар</th><th>Бренд</th><th>Расход</th><th>Показы</th><th>Клики</th><th>В корзину</th><th>Заказы</th><th>Выручка</th><th>ДРР</th><th>Все продажи</th><th>Общий ДРР</th></tr></thead>
      <tbody>${skus.map(r => `<tr><td class="text-start" style="max-width:340px"><span class="text-secondary">${esc(r.art)}</span> ${esc(r.title)}</td><td>${esc(r.brand)}</td>
        <td>${fmtRub(r.spent)}</td><td>${fmt(r.views)}</td><td>${fmt(r.clicks)}</td><td>${fmt(r.to_cart)}</td><td>${fmt(r.orders)}</td><td>${fmtRub(r.orders_money)}</td>
        <td>${_ozPct(r.drr)}</td><td>${r.gmv ? fmtRub(r.gmv) : '—'}</td><td>${_ozPct(r.general_drr)}</td></tr>`).join('')}</tbody></table></div></div>`;

  const launches = (d.launches || []);
  wrap.innerHTML = `
    <div class="d-flex flex-wrap gap-2 align-items-center mb-3">${days}
      <span class="small text-secondary ms-2">${_ozDate(d.period[0])} — ${_ozDate(d.period[1])} · сравнение с ${_ozDate(d.prev_period[0])} — ${_ozDate(d.prev_period[1])}</span>
      <span class="small text-secondary ms-auto">обновлено ${esc(d.fetched_at || '')}${d.refreshing ? ' · обновляется…' : ''}</span></div>
    ${kpis}
    <div class="mb-3" style="background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:12px 14px">
      <div class="fw-bold mb-2">Расход и выручка с рекламы по дням <span class="text-secondary small fw-normal">${launches.length ? '· пунктир — запуск кампании' : ''}</span></div>
      <div style="height:260px"><canvas id="ozAdsChart"></canvas></div>
      ${launches.length ? `<div class="small text-secondary mt-2">Запуски за период: ${launches.map(l => `${_ozDate(l.date)} — ${esc(l.title)}`).join(' · ')}</div>` : ''}</div>
    ${brandTbl}${campTbl}${skuTbl}`;

  const ch = d.chart || [];
  const launchIdx = new Set(launches.map(l => ch.findIndex(x => x.date === l.date)).filter(i => i >= 0));
  const css = getComputedStyle(document.documentElement);
  if (charts.ozAds) charts.ozAds.destroy();
  charts.ozAds = new Chart(document.getElementById('ozAdsChart').getContext('2d'), {
    type: 'bar',
    data: { labels: ch.map(x => _ozDate(x.date).slice(0, 5)), datasets: [
      { label: 'Расход', data: ch.map(x => x.spent), backgroundColor: '#f59e0b', yAxisID: 'y' },
      { label: 'Выручка с рекламы', data: ch.map(x => x.orders_money), type: 'line', borderColor: _G('#22c55e'), backgroundColor: _G('#22c55e'), tension: .3, pointRadius: 0, yAxisID: 'y' },
      { label: 'ДРР, %', data: ch.map(x => x.orders_money ? Math.round(x.spent / x.orders_money * 1000) / 10 : null), type: 'line', borderColor: '#60a5fa', borderDash: [4, 4], pointRadius: 0, yAxisID: 'y2' }] },
    options: { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: { legend: { position: 'bottom', labels: { color: css.getPropertyValue('--ink-2') } } },
      scales: { x: { ticks: { color: css.getPropertyValue('--muted') }, grid: { display: false } },
        y: { beginAtZero: true, ticks: { color: css.getPropertyValue('--muted'), callback: v => fmt(v) } },
        y2: { position: 'right', beginAtZero: true, grid: { display: false }, ticks: { color: '#60a5fa', callback: v => v + '%' } } } },
    plugins: [{ id: 'launches', afterDraw(chart) {
      const { ctx, chartArea, scales } = chart;
      launchIdx.forEach(i => { const x = scales.x.getPixelForValue(i);
        ctx.save(); ctx.strokeStyle = '#c9a84c'; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(x, chartArea.top); ctx.lineTo(x, chartArea.bottom); ctx.stroke(); ctx.restore(); });
    } }],
  });
}

function _drrColor(drr) {
  if (drr == null) return 'var(--muted)';
  return drr <= 10 ? 'var(--pos)' : drr <= 20 ? 'var(--warn-c)' : 'var(--neg)';
}

function renderOzAdsLegacy() {
  if (_ozTool !== 'ads') return;
  const wrap = document.getElementById('toolsOzWrap');
  if (!wrap || !_ozAdsData) return;
  const d = _ozAdsData;
  if (d.error) { wrap.innerHTML = `<div class="alert alert-warning">⚠ ${esc(d.error)}</div>`; return; }
  const T = d.total || {};
  const items = d.items || [];
  if (!items.length) { wrap.innerHTML = '<div class="alert alert-info">Нет активных рекламных кампаний за период</div>'; return; }

  // карточки-итоги
  let html = `<div class="d-flex justify-content-end mb-2">
    <a href="/api/tools/ozads/export" class="btn btn-sm btn-outline-success" download>⬇ Экспорт в Excel</a></div>
    <div class="d-flex gap-3 flex-wrap mb-3">
    <div class="metric-card"><div class="mc-head">Расход</div><div class="mc-val">${fmtRub(Math.round(T.spent))}</div></div>
    <div class="metric-card"><div class="mc-head">Выручка с рекламы</div><div class="mc-val" style="color:var(--pos)">${fmtRub(Math.round(T.orders_money))}</div><div class="mc-sub">${fmt(T.orders)} заказов</div></div>
    <div class="metric-card"><div class="mc-head">ДРР</div><div class="mc-val" style="color:${_drrColor(T.drr)}">${T.drr != null ? T.drr + '%' : '—'}</div><div class="mc-sub">доля рекламы в выручке</div></div>
    <div class="metric-card"><div class="mc-head">ROAS</div><div class="mc-val">${T.roas != null ? '×' + T.roas : '—'}</div><div class="mc-sub">выручка / расход</div></div>
    <div class="metric-card"><div class="mc-head">Цена заказа</div><div class="mc-val">${fmtRub(T.cpo)}</div><div class="mc-sub">CTR ${T.ctr}%</div></div>
  </div>`;

  if (d.advice) {
    html += `<details class="rev-fold mb-3" open><summary>🧠 Куда утекают деньги (Claude)</summary>
      <div class="card bg-card mt-2 p-3 small" style="white-space:pre-wrap;line-height:1.6;color:var(--ink)">${esc(d.advice)}</div></details>`;
  }

  html += `<div class="card border-0 bg-card"><div class="card-body p-0"><div class="table-responsive" style="max-height:70vh">
    <table class="table table-sm align-middle mb-0 text-nowrap"><thead><tr>
      <th style="min-width:220px;position:sticky;left:0;background:var(--t-sticky);z-index:2">Кампания</th>
      <th class="text-end">Расход</th><th class="text-end">Заказы</th><th class="text-end">Выручка</th>
      <th class="text-end" title="Доля рекламных расходов">ДРР</th>
      <th class="text-end" title="Окупаемость: выручка/расход">ROAS</th>
      <th class="text-end" title="Цена заказа">Цена зак.</th>
      <th class="text-end">Показы</th><th class="text-end">Клики</th>
      <th class="text-end" title="Клики/показы">CTR</th>
      <th class="text-end" title="Заказы/клики">CR</th>
    </tr></thead><tbody>`;
  // ИТОГО
  html += `<tr style="background:var(--fin-total);font-weight:700">
    <td style="position:sticky;left:0;background:var(--fin-total);padding:6px 12px;color:var(--val)">ИТОГО (${items.length})</td>
    <td class="text-end">${fmtRub(Math.round(T.spent))}</td><td class="text-end">${fmt(T.orders)}</td>
    <td class="text-end" style="color:var(--pos)">${fmtRub(Math.round(T.orders_money))}</td>
    <td class="text-end" style="color:${_drrColor(T.drr)}">${T.drr != null ? T.drr + '%' : '—'}</td>
    <td class="text-end">${T.roas != null ? '×' + T.roas : '—'}</td>
    <td class="text-end">${fmtRub(T.cpo)}</td>
    <td class="text-end">${fmt(T.views)}</td><td class="text-end">${fmt(T.clicks)}</td>
    <td class="text-end">${T.ctr}%</td><td class="text-end">—</td></tr>`;
  items.forEach(i => {
    const noOrders = !i.orders && i.spent > 0;
    html += `<tr style="background:${noOrders ? 'rgba(248,113,113,.08)' : 'var(--t-row)'}">
      <td style="position:sticky;left:0;background:var(--t-sticky);padding:6px 12px">
        <span style="color:var(--ink)">${esc(i.title || i.id)}</span>
        <div class="text-secondary small">${esc(i.type)}${i.state ? ' · ' + esc(i.state.toLowerCase()) : ''}</div></td>
      <td class="text-end" style="color:var(--ink)">${fmtRub(Math.round(i.spent))}</td>
      <td class="text-end" style="color:var(--val);font-weight:600">${fmt(i.orders)}</td>
      <td class="text-end" style="color:var(--pos)">${fmtRub(Math.round(i.orders_money))}</td>
      <td class="text-end" style="color:${_drrColor(i.drr)};font-weight:600">${i.drr != null ? i.drr + '%' : (noOrders ? '∞' : '—')}</td>
      <td class="text-end">${i.roas != null ? '×' + i.roas : '—'}</td>
      <td class="text-end">${i.cpo ? fmtRub(i.cpo) : '—'}</td>
      <td class="text-end">${fmt(i.views)}</td><td class="text-end">${fmt(i.clicks)}</td>
      <td class="text-end" style="color:${i.ctr < 1 ? 'var(--neg)' : 'var(--ink)'}">${i.ctr}%</td>
      <td class="text-end">${i.cr}%</td></tr>`;
  });
  html += `</tbody></table></div></div></div>
  <div class="text-secondary small mt-2">Реклама Ozon (Performance API) за период <b>${d.period || d.days + ' дней'}</b> (полные дни). ДРР = расход / выручка с рекламы; красным — кампании без заказов (деньги в никуда) и ДРР >20%. Обновлено: ${d.fetched_at}</div>`;
  wrap.innerHTML = html;
}

// ── Запросы Ozon (Performance): по чему находят ───────────────────────────────
let _ozPhrData = null;
async function loadOzPhrases(refresh) {
  const wrap = document.getElementById('toolsOzWrap');
  if (!wrap || _ozTool !== 'phrases') return;
  if (_ozPhrData && !refresh) { renderOzPhrases(); return; }
  if (!_ozPhrData) wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Собираем поисковые запросы Ozon (отчёт генерируется ~минуту)…</div>';
  try {
    _ozPhrData = await fetchJSON('/api/tools/ozphrases' + (refresh ? '?refresh=true' : ''), 180000);
    renderOzPhrases();
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger mt-2">Ошибка: ${esc(e.message)}</div>`;
  }
}

function _phrCtrClr(ctr) { return ctr >= 5 ? 'var(--pos)' : ctr < 1 ? 'var(--neg)' : 'var(--ink)'; }
function toggleOzPhrRow(sku) {
  const rows = document.querySelectorAll(`tr[data-ozphr="${CSS.escape(sku)}"]`);
  if (!rows.length) return;
  const open = rows[0].style.display !== 'none';
  rows.forEach(r => { r.style.display = open ? 'none' : ''; });
  const car = document.getElementById('ozphrcar-' + sku);
  if (car) car.textContent = open ? '▸' : '▾';
}

function renderOzPhrases() {
  if (_ozTool !== 'phrases') return;
  const wrap = document.getElementById('toolsOzWrap');
  if (!wrap || !_ozPhrData) return;
  const d = _ozPhrData;
  if (d.error) { wrap.innerHTML = `<div class="alert alert-warning">⚠ ${esc(d.error)}</div>`; return; }
  const items = d.items || [];
  if (!items.length) { wrap.innerHTML = '<div class="alert alert-info">Нет данных по поисковым запросам (нужны активные SKU-кампании)</div>'; return; }

  // группировка товаров по категориям (Спреи, Aloe, Фисты...)
  const groupMap = {};
  items.filter(it => it && it.sku).forEach(it => {
    const g = articleGroup({ supplierArticle: it.art || it.sku, brand: it.group });
    (groupMap[g] = groupMap[g] || []).push(it);
  });
  const orderedGroups = GROUP_ORDER.filter(g => groupMap[g]).map(g => [g, groupMap[g]]);

  let html = `<div class="d-flex gap-3 flex-wrap mb-3 align-items-center">
    <div class="metric-card"><div class="mc-head">Товаров</div><div class="mc-val">${fmt(items.length)}</div></div>
    <div class="metric-card"><div class="mc-head">Показы</div><div class="mc-val">${fmt(d.total_views)}</div></div>
    <div class="metric-card"><div class="mc-head">Клики</div><div class="mc-val">${fmt(d.total_clicks)}</div></div>
    <div class="metric-card"><div class="mc-head">CTR</div><div class="mc-val">${d.total_views ? (d.total_clicks / d.total_views * 100).toFixed(1) : 0}%</div></div>
    <a href="/api/tools/ozphrases/export" class="btn btn-sm btn-outline-success ms-auto" download>⬇ Экспорт в Excel</a>
  </div>`;
  html += `<div class="card border-0 bg-card"><div class="card-body p-0"><div class="table-responsive" style="max-height:74vh">
    <table class="table table-sm align-middle mb-0"><thead><tr>
      <th style="min-width:280px;position:sticky;left:0;background:var(--t-sticky);z-index:2">Товар / запрос</th>
      <th class="text-end">Показы</th><th class="text-end">Клики</th>
      <th class="text-end" title="Клики/показы">CTR</th>
    </tr></thead><tbody>`;
  const phGroup = (gname, list) => {
    if (!treeOn()) return `<tr class="table-secondary"><td colspan="4" style="padding:6px 12px"><strong>${gname}</strong> <span class="text-secondary small">(${list.length} тов.)</span></td></tr>`;
    const v = list.reduce((a, it) => a + (+it.views || 0), 0), c = list.reduce((a, it) => a + (+it.clicks || 0), 0);
    return `<tr class="table-secondary"><td style="padding:6px 12px"><strong>${esc(gname)}</strong> <span class="text-secondary small">(${list.length} тов.)</span></td>
      <td class="text-end">${fmt(v)}</td><td class="text-end">${fmt(c)}</td><td class="text-end">${v ? Math.round(c / v * 1000) / 10 + '%' : '—'}</td></tr>`;
  };
  const phItem = it => {
      let html = '';
      // строка товара — кликабельная, раскрывает фразы
      html += `<tr style="background:var(--surface-3);cursor:pointer" onclick="toggleOzPhrRow('${esc(it.sku)}')">
        <td style="position:sticky;left:0;background:var(--surface-3);padding:6px 12px">
          <span id="ozphrcar-${esc(it.sku)}" style="color:var(--gold)">▸</span>
          ${it.art ? `<code style="color:var(--val-soft)">${esc(it.art)}</code> ` : ''}
          <span style="color:var(--ink)">${esc(String(it.name || it.sku || '').slice(0, 50))}</span>
          <span class="text-secondary small">· ${it.phrase_count} фраз</span></td>
        <td class="text-end" style="color:var(--ink)">${fmt(it.views)}</td>
        <td class="text-end" style="color:var(--val);font-weight:600">${fmt(it.clicks)}</td>
        <td class="text-end" style="color:${_phrCtrClr(it.ctr)}">${it.ctr}%</td></tr>`;
      // вложенные фразы (скрыты по умолчанию)
      (it.phrases || []).forEach(f => {
        html += `<tr data-ozphr="${esc(it.sku)}" class="ozphr-child" style="display:none;background:var(--t-row)">
          <td style="position:sticky;left:0;background:var(--t-sticky);padding:4px 12px 4px 34px;color:var(--ink-2)">${esc(f.phrase)}</td>
          <td class="text-end small">${fmt(f.views)}</td>
          <td class="text-end small" style="color:var(--val)">${fmt(f.clicks)}</td>
          <td class="text-end small" style="color:${_phrCtrClr(f.ctr)}">${f.ctr}%</td></tr>`;
      });
      return html;
  };
  if (treeOn()) {
    html += treeRows(Object.values(groupMap).flat(), { sku: it => it.art || it.sku, brand: it => it.group, group: phGroup, item: phItem });
  } else {
    orderedGroups.forEach(([gname, list]) => {
      html += phGroup(gname, list);
      list.forEach(it => { html += phItem(it); });
    });
  }
  html += `</tbody></table></div></div></div>
  <div class="text-secondary small mt-2">Поисковые запросы рекламы Ozon за <b>${d.period || d.days + ' дней'}</b>, сгруппированы по товарам и категориям. Клик по товару — раскрыть его фразы. Высокий CTR (зелёный) — целевой запрос, усилить ставку; низкий CTR при больших показах (красный) — нецелевой, в минус-слова. Обновлено: ${d.fetched_at}</div>`;
  wrap.innerHTML = html;
}

// ── Спрос WB (Джем): поисковые запросы по своим товарам ───────────────────────

let _demandData = null;
let _demandTimer = null;

async function loadDemand(refresh) {
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || _toolActive !== 'niche') return;
  if (_demandData && !refresh) { renderDemand(); return; }
  if (!_demandData) wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Загружаем спрос из Джем…</div>';
  try {
    _demandData = await fetchJSON('/api/tools/demand' + (refresh ? '?refresh=true' : ''), 60000);
    renderDemand();
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger mt-3">Ошибка: ${esc(e.message)}</div>`;
  }
}

function _dChip(cur, dyn, unit) {
  const d = dyn || 0;
  const arrow = d > 0 ? `<span style="color:var(--pos)">▲${fmt(Math.abs(d))}</span>`
              : d < 0 ? `<span style="color:var(--neg)">▼${fmt(Math.abs(d))}</span>` : '';
  return `<b>${fmt(cur)}${unit||''}</b> ${arrow}`;
}

function renderDemand() {
  if (_toolActive !== 'niche') return;
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || !_demandData) return;
  const d = _demandData;
  const items = d.items || [];
  if (!items.length) {
    wrap.innerHTML = `<div class="alert alert-info">${d.message || 'Данных по спросу пока нет.'}</div>`;
    if (d.building && !_demandTimer)
      _demandTimer = setTimeout(() => { _demandTimer = null; if (_toolActive === 'niche') loadDemand(true); }, 20000);
    return;
  }
  let html = '';
  if (d.building) html += `<div class="alert alert-info py-2 small">⏳ Обновляем спрос из Джем — страница обновится сама.</div>`;
  const opp = items.filter(i => i.opportunity).length;
  html += `<div class="d-flex flex-wrap gap-3 mb-2 align-items-center">
    <div class="text-secondary small">Период: ${esc(d.period||'')} · запросов: ${items.length}${opp?` · <span style="color:var(--warn-c)">точек роста: ${opp}</span>`:''}</div></div>`;
  html += `<div class="card border-0 bg-card"><div class="card-body p-0"><div class="table-responsive" style="max-height:78vh">
    <table class="table table-sm align-middle mb-0"><thead><tr>
      <th style="min-width:200px">Поисковый запрос</th>
      <th style="min-width:180px">Товар</th>
      <th class="text-end" style="min-width:110px">Частотность</th>
      <th class="text-end" style="min-width:100px">Ваша позиция</th>
      <th class="text-end" style="min-width:100px">Заказы</th>
      <th class="text-end" style="min-width:90px">→ корзина %</th>
    </tr></thead><tbody>`;
  items.forEach(it => {
    const posClr = it.position <= 10 ? 'var(--pos)' : it.position <= 30 ? 'var(--warn-c)' : 'var(--neg)';
    html += `<tr style="background:var(--t-row)${it.opportunity ? ';box-shadow:inset 3px 0 0 var(--warn-c)':''}">
      <td style="padding:8px 12px"><b>${esc(it.query)}</b>${it.opportunity?' <span title="высокий спрос, низкая позиция — точка роста">🌱</span>':''}</td>
      <td class="small"><code style="color:var(--val-soft)">${esc(it.sku||'')}</code> ${esc(it.name||'')}</td>
      <td class="text-end">${_dChip(it.freq, it.freq_dyn)}<div class="text-secondary" style="font-size:.7rem">нед: ${fmt(it.week_freq)}</div></td>
      <td class="text-end"><span style="color:${posClr};font-weight:700">${it.position}</span> ${it.pos_dyn?`<span class="text-secondary" style="font-size:.7rem">${it.pos_dyn>0?'▼':'▲'}${Math.abs(it.pos_dyn)}</span>`:''}</td>
      <td class="text-end">${_dChip(it.orders, it.orders_dyn)}</td>
      <td class="text-end">${it.open_to_cart||0}%</td>
    </tr>`;
  });
  html += `</tbody></table></div></div></div>
    <div class="text-secondary small mt-2">Данные из отчёта Джем «Поисковые запросы: ваши товары». 🌱 — точка роста: высокая частотность при низкой позиции (есть куда подниматься рекламой/SEO). Частотность — сколько раз искали запрос; позиция — ваше среднее место в выдаче (меньше = лучше).</div>`;
  wrap.innerHTML = html;
}

// ── Калькулятор ниши (устар., публичная выдача WB закрыта анти-ботом) ─────────

let _nicheResult = null;

async function renderNicheForm() {
  if (_toolActive !== 'nichecalc') return;
  const wrap = document.getElementById('toolsWrap');
  if (!wrap) return;
  let hist = [];
  try { hist = (await fetchJSON('/api/tools/niche/history')).items || []; } catch (e) {}
  wrap.innerHTML = `
  <div class="card bg-card p-3 mb-3">
    <div class="fw-semibold mb-2" style="color:var(--ink)">Оценка: выходить ли с товаром на WB</div>
    <div class="d-flex gap-2 flex-wrap align-items-center">
      <input id="nicheQuery" class="form-control form-control-sm bg-dark text-white border-secondary" style="width:340px" placeholder="Поисковый запрос (напр. крем для лица с цинком)"
             onkeydown="if(event.key==='Enter')runNiche()">
      <button id="nicheGo" class="btn btn-sm btn-outline-success" onclick="runNiche()">Проанализировать</button>
    </div>
    <details class="mt-2">
      <summary class="small" style="cursor:pointer;color:var(--muted)">Доп. параметры для юнит-прикидки (необязательно)</summary>
      <div class="d-flex gap-2 flex-wrap mt-2">
        <input id="nichePrice" type="number" class="form-control form-control-sm bg-dark text-white border-secondary" style="width:130px" placeholder="Ваша цена ₽">
        <input id="nicheCost" type="number" class="form-control form-control-sm bg-dark text-white border-secondary" style="width:130px" placeholder="Себес ₽">
        <input id="nicheLog" type="number" class="form-control form-control-sm bg-dark text-white border-secondary" style="width:130px" placeholder="Логистика ₽ (70)">
      </div>
    </details>
    <div class="text-secondary small mt-2">Данные — из публичной выдачи WB. Оценка продаж конкурентов появляется со второго замера (прирост отзывов).</div>
    ${hist.length ? `<div class="small mt-2"><span class="text-secondary">Раньше считали:</span> ${hist.map(h => `<a href="#" class="me-2" style="color:var(--gold)" onclick="openNiche('${esc(h.query)}');return false">${esc(h.query)}</a>`).join('')}</div>` : ''}
  </div>
  <div id="nicheOut">${_nicheResult ? '' : ''}</div>`;
  if (_nicheResult) renderNicheResult();
}

async function openNiche(q) {
  try {
    _nicheResult = await fetchJSON('/api/tools/niche/get?query=' + encodeURIComponent(q));
    renderNicheResult();
  } catch (e) {}
}

function _nicheSpin(text) {
  const out = document.getElementById('nicheOut');
  if (out) out.innerHTML = `<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>${esc(text)}</div>`;
}

async function runNiche(_retry) {
  const btn = document.getElementById('nicheGo');
  const q = document.getElementById('nicheQuery').value.trim();
  if (!q) return;
  btn.disabled = true;
  _nicheSpin('Запускаем анализ — WB отдаёт данные в несколько шагов с паузами, обычно 1-4 мин…');
  try {
    const r = await fetch('/api/tools/niche', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: q,
        price: parseFloat(document.getElementById('nichePrice').value) || 0,
        cost: parseFloat(document.getElementById('nicheCost').value) || 0,
        logistics: parseFloat(document.getElementById('nicheLog').value) || 0 }) });
    // 502/503 = сервер перезапускается (деплой/пробуждение) — подождём и повторим
    if ((r.status === 502 || r.status === 503) && (_retry || 0) < 6) {
      _nicheSpin(`сервер перезапускается — повторим через 20с (${(_retry || 0) + 1}/6)…`);
      setTimeout(() => runNiche((_retry || 0) + 1), 20000);
      return;
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.detail || r.status);
    if (j.building) { setTimeout(() => pollNiche(j.query || q), 6000); return; }
    _nicheResult = j;
    renderNicheResult();
    btn.disabled = false;
  } catch (e) {
    if (/Failed to fetch|NetworkError/i.test(e.message) && (_retry || 0) < 6) {
      _nicheSpin(`сервер недоступен — повторим через 20с (${(_retry || 0) + 1}/6)…`);
      setTimeout(() => runNiche((_retry || 0) + 1), 20000);
      return;
    }
    const out = document.getElementById('nicheOut');
    if (out) out.innerHTML = `<div class="alert alert-danger">Ошибка: ${esc(e.message)}</div>`;
    btn.disabled = false;
  }
}

let _nicheFails = 0;
let _nicheRestarts = 0;
async function pollNiche(q) {
  if (_toolActive !== 'nichecalc') return;   // ушли с вкладки — не дёргаем DOM
  const btn = document.getElementById('nicheGo');
  try {
    const st = await fetchJSON('/api/tools/niche/status');
    _nicheFails = 0;
    if ((!st.status || st.status === 'idle') && _nicheRestarts < 2) {
      // сервер перезапустился и потерял фоновую задачу — стартуем заново
      _nicheRestarts++;
      _nicheSpin(`сервер перезапускался — перезапускаем анализ (${_nicheRestarts}/2)…`);
      setTimeout(() => runNiche(), 3000);
      return;
    }
    if (st.status === 'running') {
      _nicheSpin((st.stage || 'анализируем…') + ' — страница обновится сама');
      setTimeout(() => pollNiche(q), 8000);
      return;
    }
    if (st.status === 'error') throw new Error(st.error || 'анализ не удался');
    _nicheResult = await fetchJSON('/api/tools/niche/get?query=' + encodeURIComponent(q));
    _nicheRestarts = 0;
    renderNicheResult();
  } catch (e) {
    // сервер на free-тарифе может на минуту зависнуть на тяжёлой фоновой
    // задаче — разовый таймаут не повод бросать опрос
    if (/Таймаут|Failed to fetch|NetworkError/i.test(e.message) && _nicheFails < 5) {
      _nicheFails++;
      _nicheSpin(`сервер занят (попытка опроса ${_nicheFails}/5) — ждём…`);
      setTimeout(() => pollNiche(q), 15000);
      return;
    }
    _nicheFails = 0;
    const out = document.getElementById('nicheOut');
    if (out) out.innerHTML = `<div class="alert alert-danger">Ошибка: ${esc(e.message)}</div>`;
  }
  if (btn) btn.disabled = false;
}

function renderNicheResult() {
  const out = document.getElementById('nicheOut');
  if (!out || !_nicheResult) return;
  const d = _nicheResult;
  let html = `<div class="d-flex justify-content-end mb-2">
    <a href="/api/tools/niche/export?query=${encodeURIComponent(d.query || '')}" class="btn btn-sm btn-outline-success" download>⬇ Экспорт в Excel</a></div>
    <div class="d-flex gap-3 flex-wrap mb-3">
    <div class="metric-card"><div class="mc-head">Товаров по запросу</div><div class="mc-val">${fmt(d.total)}</div></div>
    <div class="metric-card"><div class="mc-head">Цены (медиана)</div><div class="mc-val">${fmtRub(d.median_price)}</div><div class="mc-sub">${fmtRub(d.price_min)} – ${fmtRub(d.price_max)}</div></div>
    <div class="metric-card"><div class="mc-head">Отзывы топ-30</div><div class="mc-val">${fmt(d.feedbacks_top30)}</div><div class="mc-sub">ср. рейтинг ${d.avg_rating}★</div></div>
    <div class="metric-card"><div class="mc-head">Монополизация</div><div class="mc-val" style="color:${d.top3_brand_share > 60 ? 'var(--neg)' : d.top3_brand_share > 40 ? 'var(--warn-c)' : 'var(--pos)'}">${d.top3_brand_share}%</div><div class="mc-sub">доля топ-3 брендов</div></div>
    <div class="metric-card"><div class="mc-head">Шанс новичку</div><div class="mc-val" style="color:${d.newcomers_top30 >= 5 ? 'var(--pos)' : d.newcomers_top30 >= 2 ? 'var(--warn-c)' : 'var(--neg)'}">${d.newcomers_top30}</div><div class="mc-sub">карточек &lt;50 отзывов в топ-30</div></div>
  </div>`;
  if (d.unit) {
    const u = d.unit;
    html += `<div class="card bg-card p-3 mb-3"><div class="fw-semibold mb-1" style="color:var(--ink)">Юнит-прикидка</div>
      <div class="small" style="color:var(--ink-2)">Цена ${fmtRub(u.price)} − комиссия WB ${u.commission_pct}% (${fmtRub(u.commission)}) − логистика ${fmtRub(u.logistics)} − себес ${fmtRub(u.cost)} =
      <b style="color:${u.profit > 0 ? 'var(--pos)' : 'var(--neg)'}">${fmtRub(u.profit)} (${u.margin}%)</b> с единицы <span class="text-secondary">— без учёта рекламы, хранения и налога</span></div></div>`;
  }
  if (d.verdict) {
    html += `<details class="rev-fold mb-3" open><summary>🧠 Вердикт (Claude)</summary>
      <div class="card bg-card mt-2 p-3 small" style="white-space:pre-wrap;line-height:1.6;color:var(--ink)">${esc(d.verdict)}</div></details>`;
  }
  html += `<div class="card border-0 bg-card"><div class="card-body p-0"><div class="table-responsive" style="max-height:60vh">
    <table class="table table-sm align-middle mb-0"><thead><tr>
      <th></th><th>Товар</th><th class="text-end">Цена</th><th class="text-end">Рейтинг</th>
      <th class="text-end">Отзывы</th><th class="text-end">~Прод/мес</th>
    </tr></thead><tbody>`;
  (d.products || []).forEach((p, i) => {
    html += `<tr style="background:var(--t-row)">
      <td style="width:52px"><img src="${wbPhotoUrl(p.nm)}" loading="lazy" onerror="this.remove()" style="width:36px;height:48px;object-fit:cover;border-radius:6px"></td>
      <td><span class="text-secondary small">${i + 1}.</span> <span style="color:var(--ink)">${esc(p.name)}</span>
        <div class="text-secondary" style="font-size:.72rem">${esc(p.brand)} · <a href="https://www.wildberries.ru/catalog/${p.nm}/detail.aspx" target="_blank" style="color:var(--dim)">${p.nm}</a></div></td>
      <td class="text-end" style="color:var(--val);font-weight:600">${p.price ? fmtRub(p.price) : '—'}</td>
      <td class="text-end">${p.rating}★</td>
      <td class="text-end">${fmt(p.feedbacks)}</td>
      <td class="text-end">${p.sales_month_est != null ? '<b style=\'color:var(--pos)\'>' + fmt(p.sales_month_est) + '</b>' : '<span class="text-secondary small">со 2-го замера</span>'}</td>
    </tr>`;
  });
  html += `</tbody></table></div></div></div>
  <div class="text-secondary small mt-2">Топ-30 выдачи WB по популярности. ~Прод/мес — оценка по приросту отзывов между замерами (÷4% оставляющих отзыв); чтобы она появилась, повтори анализ этого запроса через 3+ дня. ${d.analyzed_at}</div>`;
  out.innerHTML = html;
}

// ── Визуалы топ-20 ────────────────────────────────────────────────────────────
let _visualsResult = null;
async function renderVisualsForm() {
  if (_toolActive !== 'visuals') return;
  const wrap = document.getElementById('toolsWrap');
  if (!wrap) return;
  let hist = [];
  try { hist = (await fetchJSON('/api/tools/niche/history')).items || []; } catch (e) {}
  wrap.innerHTML = `<div class="card bg-card p-3 mb-3">
    <div class="fw-semibold mb-2" style="color:var(--ink)">Анализ визуалов заглавных карточек топ-20</div>
    <div class="d-flex gap-2 flex-wrap align-items-center">
      <input id="visualsQuery" class="form-control form-control-sm" style="max-width:340px" placeholder="Поисковый запрос (как в калькуляторе ниши)"
             onkeydown="if(event.key==='Enter')runVisuals()">
      <button id="visualsGo" class="btn btn-sm btn-outline-danger" onclick="runVisuals()">Показать и разобрать</button>
    </div>
    <div class="text-secondary small mt-2">Берёт топ-20 из собранной ниши по этому запросу: показывает заглавные фото и разбирает визуал через Claude. ${hist.length ? 'Уже собраны: ' + hist.slice(0,6).map(h => `<a href="#" onclick="document.getElementById('visualsQuery').value='${esc(h.query)}';runVisuals();return false" style="color:var(--dim)">${esc(h.query)}</a>`).join(' · ') : 'Сначала соберите нишу в «Калькуляторе ниши».'}</div>
  </div><div id="visualsOut"></div>`;
  if (_visualsResult) renderVisualsResult();
}

async function runVisuals() {
  const q = document.getElementById('visualsQuery').value.trim();
  const out = document.getElementById('visualsOut');
  const btn = document.getElementById('visualsGo');
  if (!q || !out) return;
  btn.disabled = true;
  out.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Собираем фото и разбираем визуал через Claude (до минуты)…</div>';
  try {
    _visualsResult = await fetchJSON('/api/tools/visuals?query=' + encodeURIComponent(q) + '&refresh=true', 120000);
    renderVisualsResult();
  } catch (e) {
    out.innerHTML = `<div class="alert alert-danger">Ошибка: ${esc(e.message)}</div>`;
  }
  btn.disabled = false;
}

function renderVisualsResult() {
  const out = document.getElementById('visualsOut');
  if (!out || !_visualsResult) return;
  const d = _visualsResult;
  if (d.message) { out.innerHTML = `<div class="alert alert-info">${esc(d.message)}</div>`; return; }
  let html = '';
  if (d.analysis) {
    html += `<details class="rev-fold mb-3" open><summary>🎨 Разбор визуала (Claude)</summary>
      <div class="card bg-card mt-2 p-3 small" style="white-space:pre-wrap;line-height:1.6;color:var(--ink)">${esc(d.analysis)}</div></details>`;
    html += `<div class="card bg-card p-3 mb-3">
      <div class="fw-semibold mb-2" style="color:var(--ink)">✍ Написать промт для nano banana</div>
      <textarea id="visualsNotes" class="form-control form-control-sm mb-2" rows="2"
        placeholder="Ваши комментарии (необязательно): что на флаконе, объём, вкус, фишка, цвет бренда, что подчеркнуть…"></textarea>
      <button id="visualsPromptGo" class="btn btn-sm btn-outline-warning" onclick="genVisualsPrompt('${esc(d.query || '')}')">Сгенерировать промт</button>
      <div id="visualsPromptOut" class="mt-2"></div></div>`;
  }
  html += `<div class="d-flex flex-wrap gap-3">`;
  (d.items || []).forEach(it => {
    html += `<div style="width:150px">
      <a href="${it.wb_url}" target="_blank" rel="noopener">
        <img src="${it.photo}" loading="lazy" data-fallback="0"
             onerror="const f=+this.dataset.fallback; if(f<2){this.dataset.fallback=f+1; this.src=this.src.replace(/\\/[0-9]+\\.webp/, '/'+(f+2)+'.webp');} else {this.style.opacity=.2;}"
             style="width:150px;height:200px;object-fit:cover;border-radius:8px;border:1px solid var(--border)"></a>
      <div class="small mt-1" style="color:var(--ink)"><b>${it.position}.</b> ${esc(it.brand || '')}</div>
      <div class="text-secondary" style="font-size:.72rem;line-height:1.2">${esc((it.name || '').slice(0,44))}</div>
      <div class="small"><span style="color:var(--val);font-weight:600">${it.price ? fmtRub(it.price) : '—'}</span>
        <span class="text-secondary">· ${it.rating}★ · ${fmt(it.feedbacks)}</span></div>
    </div>`;
  });
  html += `</div><div class="text-secondary small mt-2">Заглавные фото топ-20 выдачи WB. ${d.analyzed_at || ''}</div>`;
  out.innerHTML = html;
}

async function genVisualsPrompt(query) {
  const notes = document.getElementById('visualsNotes')?.value.trim() || '';
  const out = document.getElementById('visualsPromptOut');
  const btn = document.getElementById('visualsPromptGo');
  if (!out) return;
  btn.disabled = true;
  out.innerHTML = '<div class="text-secondary small"><span class="spinner-border spinner-border-sm me-2"></span>Пишу промт по разбору топ-20…</div>';
  try {
    const r = await fetch('/api/tools/visuals/prompt', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, notes }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.detail || r.status);
    const txt = j.prompt || '';
    out.innerHTML = `<div class="card bg-card p-3 small" style="white-space:pre-wrap;line-height:1.6;color:var(--ink);position:relative">
      <button class="btn btn-sm btn-outline-secondary" style="position:absolute;top:8px;right:8px" onclick="navigator.clipboard.writeText(this.parentNode.dataset.txt);this.textContent='✓ Скопировано'">Копировать</button>
      ${esc(txt)}</div>`;
    out.querySelector('.card').dataset.txt = txt;
  } catch (e) {
    out.innerHTML = `<div class="alert alert-danger py-2 small">Ошибка: ${esc(e.message)}</div>`;
  }
  btn.disabled = false;
}

// ── Калькулятор маржи ─────────────────────────────────────────────────────────
let _marginData = null;
let _marginMp = 'WB';
let _marginPrice = {};      // sku → изменённая цена
let _marginCost = {};       // sku → изменённая себестоимость
let _marginDrr = {};        // sku → изменённый ДРР, %
let _marginTgts = JSON.parse(localStorage.getItem('margin_targets') || '[15,25,35]'); // 3 целевые маржи, %
let _marginTax = parseFloat(localStorage.getItem('unit_tax_profit_pct') || '0');
let _marginTarget = 25;     // целевая маржа %
let _marginAdvOn = true;    // учитывать продвижение

async function loadMargin(refresh) {
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || _toolActive !== 'margin') return;
  if (_marginData && !refresh) { renderMargin(); return; }
  wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Считаем затраты на единицу из юнитки…</div>';
  try {
    _marginData = await fetchJSON('/api/tools/margin?mp=' + _marginMp, 150000);
    renderMargin();
  } catch (e) {
    // холодный старт: сервер ещё собирает отчёты WB — повторяем сами
    wrap.innerHTML = `<div class="alert alert-info mt-2">⏳ Сервер собирает данные (после перезапуска это занимает несколько минут)…<div class="text-secondary small mt-1">Обновится автоматически</div></div>`;
    if (!window._marginTimer) {
      window._marginTimer = setTimeout(() => {
        window._marginTimer = null;
        if (_toolActive === 'margin') loadMargin(true);
      }, 20000);
    }
  }
}
function setMarginMp(mp) { if (mp === _marginMp) return; _marginMp = mp; _marginData = null; loadMargin(true); }
function setMarginTax(v) { _marginTax = Math.max(0, parseFloat(v) || 0); localStorage.setItem('unit_tax_profit_pct', String(_marginTax)); recalcAllMargin(); }
function setMarginTarget(v) { _marginTarget = Math.max(0, parseFloat(v) || 0); recalcAllMargin(); }
function setMarginTgtN(i, v) {
  _marginTgts[i] = Math.max(0, parseFloat(v) || 0);
  localStorage.setItem('margin_targets', JSON.stringify(_marginTgts));
  recalcAllMargin();
}
async function marginExport(btn) {
  const overrides = {};
  const keys = new Set([...Object.keys(_marginPrice), ...Object.keys(_marginCost), ...Object.keys(_marginDrr)]);
  keys.forEach(s => {
    overrides[s] = {};
    if (_marginPrice[s] != null) overrides[s].price = _marginPrice[s];
    if (_marginCost[s] != null) overrides[s].cogs = _marginCost[s];
    if (_marginDrr[s] != null) overrides[s].drr = _marginDrr[s];
  });
  const old = btn.textContent; btn.textContent = '⏳ Готовим…'; btn.disabled = true;
  try {
    const r = await fetch('/api/tools/margin/export', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mp: _marginMp, tax: _marginTax, adv_on: _marginAdvOn, targets: _marginTgts, overrides })
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const blob = await r.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'margin_' + _marginMp.toLowerCase() + '.xlsx';
    a.click();
    URL.revokeObjectURL(a.href);
  } catch (e) { alert('Ошибка экспорта: ' + e.message); }
  btn.textContent = old; btn.disabled = false;
}
function toggleMarginAdv(on) { _marginAdvOn = on; renderMargin(); }
function resetMargin() { _marginPrice = {}; _marginCost = {}; _marginDrr = {}; renderMargin(); }
function _mgBase(b) { return b.price_live != null ? b.price_live : b.price0; }
function _marginDrr0(b) { return b.price0 > 0 ? Math.round(b.advert / b.price0 * 1000) / 10 : 0; }

// ядро расчёта одной строки
function _marginCalc(b) {
  const price = _marginPrice[b.sku] != null ? _marginPrice[b.sku] : _mgBase(b);
  const cogs = _marginCost[b.sku] != null ? _marginCost[b.sku] : b.cogs;
  const drr = _marginAdvOn ? (_marginDrr[b.sku] != null ? _marginDrr[b.sku] : _marginDrr0(b)) : 0;
  const advert = price * drr / 100;
  const pctPart = (b.comm_pct + b.acq_pct + drr) / 100;     // масштабируется с ценой
  const fixed = b.logist + b.storage + b.other + cogs;      // не зависит от цены
  const comm = price * b.comm_pct / 100;
  const acq = price * b.acq_pct / 100;
  const grossBeforeTax = price - comm - acq - advert - fixed;
  // цена покупателя: фактическое соотношение после СПП, масштабируем с ценой
  const buyer = (b.buyer0 && b.price0 > 0) ? price * b.buyer0 / b.price0 : null;
  const tax = _marginTax > 0 ? Math.max(grossBeforeTax, 0) * _marginTax / 100 : 0;
  const profit = grossBeforeTax - tax;
  const margin = price > 0 ? profit / price * 100 : 0;
  const roi = cogs > 0 ? profit / cogs * 100 : null;
  // точка безубыточности: price*(1-pctPart) - fixed = 0  (при profit=0 налог=0)
  const denomBE = 1 - pctPart;
  const breakEven = denomBE > 0 ? fixed / denomBE : null;
  // цена для целевой маржи: price*(1-pctPart) - fixed = profit; profit=target%*price; с налогом
  const taxF = 1 - _marginTax / 100;
  const priceFor = (tPct) => {
    const denomTgt = denomBE - (taxF > 0 ? (tPct / 100) / taxF : Infinity);
    return denomTgt > 0.001 ? fixed / denomTgt : null;
  };
  const targetPrice = priceFor(_marginTarget);
  const tgtPrices = _marginTgts.map(priceFor);
  return { price, cogs, comm, acq, advert, drr, buyer, fixed, profit, margin, roi, breakEven, targetPrice, tgtPrices };
}

function recalcMarginRow(sku) {
  const b = (_marginData.items || []).find(x => x.sku === sku);
  if (!b) return;
  const row = document.querySelector(`tr[data-msku="${CSS.escape(sku)}"]`);
  if (!row) return;
  const c = _marginCalc(b);
  const set = (cls, html) => { const el = row.querySelector('.' + cls); if (el) el.innerHTML = html; };
  set('mg-comm', `<span style="color:var(--neg)">−</span>${fmtRub(Math.round(c.comm + c.acq))}
    <div class="small" style="color:var(--ink-3)">${b.comm_pct}%${b.comm_exact ? '' : '≈'}</div>`);
  set('mg-adv', c.advert > 0 ? `<span style="color:var(--neg)">−</span>${fmtRub(Math.round(c.advert))}` : '<span class="text-secondary">0 ₽</span>');
  // цена покупателя: живой замер с карточки (агент, с фактическим СПП)
  // в приоритете; при правке цены СПП применяется к новой цене
  if (b.spp_live != null) {
    const price = _marginPrice[sku] != null ? _marginPrice[sku] : _mgBase(b);
    // СПП пересчитываем от ТЕКУЩЕЙ цены продавца: замер витрины мог быть
    // сделан при другой цене, и зафиксированный % уже неактуален
    const sppNow = (b.buyer_live != null && price > 0)
      ? Math.round((1 - b.buyer_live / price) * 1000) / 10
      : b.spp_live;
    const stale = b.buyer_live != null && price > 0 && Math.abs(sppNow - b.spp_live) >= 3;
    const buyerLive = (b.buyer_live != null && (_marginPrice[sku] == null || _marginPrice[sku] === _mgBase(b)))
      ? b.buyer_live
      : Math.round(price * (1 - sppNow / 100));
    set('mg-buyer', `${fmtRub(buyerLive)}<div class="small" style="color:var(--ink-3)" title="живой замер с карточки WB, ${esc(b.buyer_at || '')}${stale ? ' — цена продавца менялась после замера, % пересчитан к текущей цене' : ''}">СПП ${sppNow}%${stale ? ' ⚠' : ''}</div>`);
  } else {
    const estPct = (b.buyer0 && b.price0 > 0) ? Math.round((1 - b.buyer0 / b.price0) * 1000) / 10 : null;
    set('mg-buyer', c.buyer != null
      ? `${fmtRub(Math.round(c.buyer))}<div class="small text-secondary" title="оценка: средний фактический СПП по продажам периода — живой замер с витрины ещё не снимался">≈СПП ${estPct != null ? estPct : '?'}%</div>`
      : '<span class="text-secondary">—</span>');
  }
  set('mg-costs', fmtRub(Math.round(c.comm + c.acq + c.advert + c.fixed)));
  const pclr = c.profit >= 0 ? 'var(--pos)' : 'var(--neg)';
  set('mg-profit', `<span style="color:${pclr};font-weight:700">${c.profit < 0 ? '−' : ''}${fmtRub(Math.abs(Math.round(c.profit)))}</span>`);
  const mclr = c.margin >= 20 ? 'var(--pos)' : c.margin >= 0 ? 'var(--warn-c)' : 'var(--neg)';
  set('mg-margin', `<span style="color:${mclr};font-weight:700">${Math.round(c.margin)}%</span>`);
  set('mg-roi', c.roi != null ? Math.round(c.roi) + '%' : '—');
  set('mg-be', c.breakEven != null ? fmtRub(Math.round(c.breakEven)) : '—');
  const bk = b.spp_live != null ? (1 - b.spp_live / 100)
    : (b.buyer0 && b.price0 > 0) ? b.buyer0 / b.price0 : null;
  c.tgtPrices.forEach((tp, i) => {
    set('mg-tgt' + i, tp != null
      ? `${fmtRub(Math.round(tp))}${bk ? `<div class="small" style="color:var(--gold)">клиент ${fmtRub(Math.round(tp * bk))}</div>` : ''}`
      : '<span class="text-secondary small">—</span>');
  });
  row.style.background = c.profit < 0 ? 'rgba(248,113,113,.07)' : 'var(--t-row)';

  // FBS-подстрока: та же цена/себес/ДРР, но комиссия kgvpMarketplace,
  // логистика по литражу × тариф Чехова, хранение 0
  if (b.fbs) {
    const frow = document.querySelector(`tr[data-mskufbs="${CSS.escape(sku)}"]`);
    const line = frow && frow.querySelector('.mg-fbsline');
    if (line) {
      const price = _marginPrice[sku] != null ? _marginPrice[sku] : _mgBase(b);
      const cogs = _marginCost[sku] != null ? _marginCost[sku] : b.cogs;
      const drr = _marginAdvOn ? (_marginDrr[sku] != null ? _marginDrr[sku] : _marginDrr0(b)) : 0;
      if (b.fbs.logist == null) {
        line.innerHTML = `комиссия ${b.fbs.comm_pct}% · <span class="text-warning">логистика неизвестна — заполни габариты карточки в ЛК</span>`;
      } else {
        const profit = price * (1 - (b.fbs.comm_pct + (b.acq_pct || 0) + drr) / 100)
          - (b.fbs.logist + cogs + (b.other || 0));
        const margin = price ? profit / price * 100 : 0;
        const delta = profit - c.profit;
        const pc = profit >= 0 ? 'var(--pos)' : 'var(--neg)';
        const dc = delta >= 0 ? 'var(--pos)' : 'var(--neg)';
        line.innerHTML = `комиссия ${b.fbs.comm_pct}% · логистика −${fmtRub(b.fbs.logist)} (${b.fbs.litres} л) · хранение 0
          → прибыль <b style="color:${pc}">${profit < 0 ? '−' : ''}${fmtRub(Math.abs(Math.round(profit)))}</b>/шт
          · маржа <b>${Math.round(margin)}%</b>
          · к FBO <b style="color:${dc}">${delta >= 0 ? '+' : '−'}${fmtRub(Math.abs(Math.round(delta)))}</b>`;
      }
    }
  }
}
function recalcAllMargin() {
  if (_toolActive !== 'margin' || !_marginData) return;
  (_marginData.items || []).forEach(b => recalcMarginRow(b.sku));
  updateMarginSummary();
}

// прогноз на месяц: объёмы последнего месяца × текущая экономика из таблицы
function updateMarginSummary() {
  const items = (_marginData && _marginData.items) || [];
  let rev = 0, profit = 0, loss = 0, revBase = 0, nModel = 0;
  const drags = [];
  items.forEach(b => {
    const c = _marginCalc(b);
    const q = b.qty_f != null ? b.qty_f : (b.qty_m || 0);   // модель, фолбэк — среднее
    if (b.qty_f != null) nModel++;
    rev += c.price * q;
    profit += c.profit * q;
    revBase += c.price * (b.qty_m || 0);
    if (c.profit < 0) { loss++; drags.push({ sku: b.sku, sum: c.profit * q }); }
  });
  drags.sort((a, b) => a.sum - b.sum);
  const set = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
  const dRev = revBase > 0 ? Math.round((rev / revBase - 1) * 100) : 0;
  const trendTag = dRev ? ` <span class="small" style="color:${dRev > 0 ? 'var(--pos)' : 'var(--neg)'}">${dRev > 0 ? '↑' : '↓'}${Math.abs(dRev)}%</span>` : '';
  set('mgSumRev', fmtRub(Math.round(rev)) + trendTag);
  const pclr = profit >= 0 ? 'var(--pos)' : 'var(--neg)';
  set('mgSumProfit', `<span style="color:${pclr}">${profit < 0 ? '−' : ''}${fmtRub(Math.abs(Math.round(profit)))}</span>`);
  const m = rev > 0 ? profit / rev * 100 : 0;
  set('mgSumMargin', `<span style="color:${m >= 20 ? 'var(--pos)' : m >= 0 ? 'var(--warn-c)' : 'var(--neg)'}">${Math.round(m)}%</span>`);
  set('mgSumLoss', loss ? `<span style="color:var(--neg)">${loss}</span>` : '<span style="color:var(--pos)">0</span>');
  const note = document.getElementById('mgSumNote');
  if (note) {
    let txt = nModel
      ? `модель Холта по 12 нед. истории (${nModel} арт.), стрелка — к текущему темпу`
      : 'по средним продажам за месяц (история ещё копится)';
    if (drags.length) {
      const top = drags.slice(0, 3).map(d => `${d.sku} −${fmt(Math.abs(Math.round(d.sum)))} ₽`).join(', ');
      txt += ` · тянут вниз: ${top}`;
    }
    note.textContent = txt;
  }
}

function renderMargin() {
  if (_toolActive !== 'margin') return;
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || !_marginData) return;
  const d = _marginData;
  if (d.error) { wrap.innerHTML = `<div class="alert alert-warning">⚠ ${esc(d.error)}</div>`; return; }
  const items = d.items || [];
  if (!items.length) {
    const msg = d.message || 'Нет данных юнитки для расчёта';
    const building = /собира|минут|готов/i.test(msg);
    wrap.innerHTML = `<div class="alert alert-info">${esc(msg)}${building ? '<div class="text-secondary small mt-1">Обновится автоматически…</div>' : ''}</div>`;
    if (building && !window._marginTimer) {
      window._marginTimer = setTimeout(() => {
        window._marginTimer = null;
        if (_toolActive === 'margin') loadMargin(true);
      }, 20000);
    }
    return;
  }

  // группировка по категориям
  const groupMap = {};
  items.forEach(b => {
    const g = articleGroup({ supplierArticle: b.sku, brand: b.group });
    (groupMap[g] = groupMap[g] || []).push(b);
  });
  const orderedGroups = GROUP_ORDER.filter(g => groupMap[g]).map(g => [g, groupMap[g]]);

  const mpBtn = (mp, lbl) => `<button class="btn btn-sm ${_marginMp === mp ? 'btn-info' : 'btn-outline-info'}" onclick="setMarginMp('${mp}')">${lbl}</button>`;
  let html = `<div class="d-flex gap-3 flex-wrap mb-3" title="Объёмы продаж за последний месяц × текущие цены и затраты из таблицы. Пересчитывается вживую при правке цен, себестоимости и ДРР">
    <div class="metric-card"><div class="mc-head">Прогноз выручки / мес</div><div class="mc-val" id="mgSumRev">—</div></div>
    <div class="metric-card"><div class="mc-head">Прогноз прибыли / мес</div><div class="mc-val" id="mgSumProfit">—</div></div>
    <div class="metric-card"><div class="mc-head">Маржа портфеля</div><div class="mc-val" id="mgSumMargin">—</div></div>
    <div class="metric-card"><div class="mc-head">Убыточных артикулов</div><div class="mc-val" id="mgSumLoss">—</div></div>
    <div class="align-self-end text-secondary small pb-1" id="mgSumNote"></div>
  </div>`;
  html += `<div class="card bg-card p-3 mb-3">
    <div class="d-flex gap-3 flex-wrap align-items-end">
      <div><div class="text-secondary small mb-1">Площадка</div><div class="btn-group">${mpBtn('WB', 'WB')}${mpBtn('OZON', 'Ozon')}${mpBtn('YM', 'ЯМ')}</div></div>
      <div><div class="text-secondary small mb-1">Налог с прибыли, %</div>
        <input type="number" value="${_marginTax || ''}" onchange="setMarginTax(this.value)" placeholder="0"
          style="width:90px" class="form-control form-control-sm"></div>
      <div><div class="text-secondary small mb-1">Продвижение</div>
        <div class="form-check form-switch"><input class="form-check-input" type="checkbox" ${_marginAdvOn ? 'checked' : ''} onchange="toggleMarginAdv(this.checked)"></div></div>
      <button class="btn btn-sm btn-outline-secondary" onclick="resetMargin()">↺ Сбросить правки</button>
      <button class="btn btn-sm btn-outline-success" onclick="marginExport(this)">⬇ Экспорт в Excel</button>
    </div>
    <div class="text-secondary small mt-2">Актуальные статьи (цена, комиссия, логистика, ДРР) — за <b>${esc(d.window_recent || 'посл. 2 мес')}</b>; редкие (хранение, штрафы) сглажены за <b>${esc(d.window_smooth || '4 мес')}</b>; если продаж мало (&lt;10 шт) — окно у артикула расширяется автоматически (подписано рядом с артикулом). <b>Правьте цену, себестоимость и ДРР</b> (голубые поля) — прибыль, маржа и безубыточность пересчитываются вживую. <b>Цена покупателя</b> — с учётом скидки WB (СПП).</div>
  </div>`;

  html += `<div class="card border-0 bg-card"><div class="card-body p-0"><div class="table-responsive" style="max-height:70vh">
    <table class="table table-sm align-middle mb-0 text-nowrap" style="font-size:.83rem"><thead><tr>
      <th style="min-width:230px;position:sticky;left:0;background:var(--t-sticky);z-index:2">Товар</th>
      <th class="text-end" title="Себестоимость — редактируется">Себес ₽</th>
      <th class="text-end" title="Комиссия WB + эквайринг (% от цены)">Комиссия</th>
      <th class="text-end">Логист.</th><th class="text-end">Хранен.</th>
      <th class="text-end" title="Доля рекламных расходов от цены — редактируется">ДРР %</th>
      <th class="text-end" title="Продвижение на штуку = цена × ДРР">Продв.</th>
      <th class="text-end" title="Цена — редактируется" style="background:linear-gradient(rgba(16,185,129,.10),rgba(16,185,129,.10)),var(--t-sticky)">Цена ₽</th>
      <th class="text-end" title="Сколько платит покупатель после скидки WB (СПП) — по фактическому соотношению за 6 мес">Цена покупателя</th>
      <th class="text-end">Затраты</th>
      <th class="text-end">Прибыль/ед</th><th class="text-end">Маржа</th><th class="text-end">ROI</th>
      <th class="text-end" title="Цена, при которой прибыль = 0">Безубыт.</th>
      ${_marginTgts.map((t, i) => `<th class="text-end" style="background:linear-gradient(rgba(251,191,36,.08),rgba(251,191,36,.08)),var(--t-sticky);min-width:96px" title="Цена (до СПП), дающая заданную маржу; ниже — что увидит клиент после СПП">Цена для
        <input type="number" step="1" value="${t}" onchange="setMarginTgtN(${i}, this.value)"
          style="width:52px;text-align:right;background:rgba(251,191,36,.14);border:1px solid var(--border);border-radius:6px;color:var(--ink);padding:1px 4px">%</th>`).join('')}
    </tr></thead><tbody>`;
  const mgGroup = (gname, list) => `<tr class="table-secondary"><td colspan="17" style="padding:6px 12px"><strong>${esc(gname)}</strong> <span class="text-secondary small">(${list.length} арт.)</span></td></tr>`;
  const mgItem = b => {
      let html = '';
      const price = _marginPrice[b.sku] != null ? _marginPrice[b.sku] : _mgBase(b);
      const cogs = _marginCost[b.sku] != null ? _marginCost[b.sku] : b.cogs;
      const drr = _marginDrr[b.sku] != null ? _marginDrr[b.sku] : _marginDrr0(b);
      const advDim = _marginAdvOn ? '' : 'opacity:.35';
      html += `<tr data-msku="${esc(b.sku)}" style="background:var(--t-row)">
        <td style="position:sticky;left:0;background:var(--t-sticky);padding:5px 12px">
          <code style="color:var(--val-soft)">${esc(b.sku)}</code>
          ${b.window ? `<span class="text-secondary small" title="Окно данных для цены/комиссии/логистики/ДРР (расширено, если продаж мало)"> · ${esc(b.window)}</span>` : ''}
          <span class="text-secondary small" title="Прогноз продаж на месяц (модель по истории)"> · ≈${Math.round(b.qty_f != null ? b.qty_f : (b.qty_m || 0))} шт/мес</span>
          <div class="small text-secondary" style="max-width:210px;overflow:hidden;text-overflow:ellipsis">${esc(b.name || '')}</div></td>
        <td class="text-end" style="padding:3px 6px"><input type="number" value="${cogs}" oninput="_marginCost['${esc(b.sku)}']=parseFloat(this.value)||0;recalcMarginRow('${esc(b.sku)}')"
          style="width:76px;text-align:right;background:rgba(56,189,248,.10);border:1px solid var(--border);border-radius:6px;color:var(--ink);padding:2px 6px"></td>
        <td class="text-end mg-comm" title="${b.subject ? `Тариф WB для «${esc(b.subject)}»: ${b.comm_pct}% + эквайринг ${b.acq_pct}%` : b.comm_exact ? `Комиссия WB ${b.comm_pct}% (из последней продажи) + эквайринг ${b.acq_pct}%` : `Средняя комиссия ${b.comm_pct}% + эквайринг ${b.acq_pct}%`}"></td>
        <td class="text-end"><span style="color:var(--neg)">−</span>${fmtRub(b.logist)}</td>
        <td class="text-end"><span style="color:var(--neg)">−</span>${fmtRub(b.storage)}</td>
        <td class="text-end" style="padding:3px 6px;${advDim}"><input type="number" step="0.1" value="${drr}" oninput="_marginDrr['${esc(b.sku)}']=parseFloat(this.value)||0;recalcMarginRow('${esc(b.sku)}')"
          style="width:62px;text-align:right;background:rgba(56,189,248,.10);border:1px solid var(--border);border-radius:6px;color:var(--ink);padding:2px 6px"></td>
        <td class="text-end mg-adv" style="${advDim}"></td>
        <td class="text-end" style="padding:3px 6px;background:rgba(16,185,129,.06)"><input type="number" value="${price}" title="${b.price_live != null ? 'Живая цена продавца из API цен WB (до СПП)' : 'Средняя цена по отчёту реализации за окно'}" oninput="_marginPrice['${esc(b.sku)}']=parseFloat(this.value)||0;recalcMarginRow('${esc(b.sku)}')"
          style="width:84px;text-align:right;background:rgba(16,185,129,.12);border:1px solid var(--pos);border-radius:6px;color:var(--ink);font-weight:600;padding:2px 6px"></td>
        <td class="text-end mg-buyer" style="color:var(--gold);font-weight:600"></td>
        <td class="text-end mg-costs" style="color:var(--ink-2)"></td>
        <td class="text-end mg-profit" style="border-left:1px solid var(--sep)"></td>
        <td class="text-end mg-margin"></td>
        <td class="text-end mg-roi text-secondary"></td>
        <td class="text-end mg-be text-secondary"></td>
        <td class="text-end mg-tgt0" style="background:rgba(251,191,36,.04)"></td>
        <td class="text-end mg-tgt1" style="background:rgba(251,191,36,.04)"></td>
        <td class="text-end mg-tgt2" style="background:rgba(251,191,36,.04)"></td>
      </tr>`;
      if (b.fbs) {
        html += `<tr data-mskufbs="${esc(b.sku)}" style="background:var(--t-sku-row)">
          <td style="position:sticky;left:0;background:var(--t-sticky);padding:2px 12px 4px 26px" class="small text-secondary">↳ FBS Чехов</td>
          <td colspan="16" class="small mg-fbsline" style="padding:2px 10px;color:var(--ink-2)"></td></tr>`;
      }
      return html;
  };
  if (treeOn()) {
    html += treeRows(Object.values(groupMap).flat().sort((a, b) => b.qty - a.qty),
      { sku: b => b.sku, brand: b => b.group, group: mgGroup, item: mgItem });
  } else {
    orderedGroups.forEach(([gname, list]) => {
      list.sort((a, b) => b.qty - a.qty);
      html += mgGroup(gname, list);
      list.forEach(b => { html += mgItem(b); });
    });
  }
  html += `</tbody></table></div></div></div>`;
  // сноска: действующая комиссия WB по категориям (официальный тариф)
  const bySubject = {};
  items.filter(b => b.comm_exact).forEach(b => {
    const key = b.subject || articleGroup({ supplierArticle: b.sku, brand: b.group });
    (bySubject[key] = bySubject[key] || new Set()).add(b.comm_pct);
  });
  const commBySubj = Object.entries(bySubject).map(([s, set]) => {
    const pcts = [...set].sort((a, b) => a - b);
    const val = pcts.length === 1 ? `${pcts[0]}%` : `${pcts[0]}–${pcts[pcts.length - 1]}%`;
    return `${esc(s)} <b style="color:var(--ink)">${val}</b>`;
  });
  if (commBySubj.length) {
    const hasTariff = items.some(b => b.subject);
    html += `<div class="text-secondary small mt-2">📌 Комиссия WB сейчас${hasTariff ? ' (официальный тариф по категориям, FBO)' : ' (из последних продаж)'}: ${commBySubj.join(' · ')} — сверх неё эквайринг ~${(items.reduce((s, b) => s + b.acq_pct, 0) / items.length).toFixed(1)}%.</div>`;
  }
  html += `<div class="text-secondary small mt-2">💡 <b>Безубыточность</b> — минимальная цена, ниже которой уходите в минус (при текущей себестоимости). <b>Цена для X% маржи</b> — по какой цене продавать, чтобы получить нужную маржу. Убыточные при текущей цене строки подсвечены красным. ${d.fetched_at}</div>`;
  wrap.innerHTML = html;
  recalcAllMargin();
}

// ── Контроль рекламы ──────────────────────────────────────────────────────────

let _advToolData = null;
let _advTimer = null;

async function loadAdv(refresh) {
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || _toolActive !== 'adv') return;
  if (_advToolData && !refresh) { renderAdvTool(); return; }
  if (!_advToolData) wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Загружаем рекламу…</div>';
  try {
    _advToolData = await fetchJSON('/api/tools/adv' + (refresh ? '?refresh=true' : ''), 60000);
    renderAdvTool();
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger mt-3">Ошибка: ${e.message}</div>`;
  }
}

const _ADV_VERDICT = {
  waste: ['🔴 Сливает бюджет', 'var(--neg)'],
  bad:   ['🔴 Убыточна',       'var(--neg)'],
  warn:  ['🟡 На грани',       'var(--warn-c)'],
  good:  ['🟢 Эффективна',     'var(--pos)'],
  idle:  ['◽ Без расхода',    'var(--muted)'],
};

function renderAdvTool() {
  if (_toolActive !== 'adv') return;
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || !_advToolData) return;
  const d = _advToolData;
  let html = '';
  if ((d.building || !d.error) && !d.campaigns?.length) {
    html += `<div class="alert alert-info py-2 small">⏳ Собираем статистику рекламы (${d.progress || 'старт'}) — страница обновится сама.</div>`;
  } else if (d.building) {
    html += `<div class="small text-secondary mb-2"><span class="spinner-border spinner-border-sm me-1" style="width:.7rem;height:.7rem"></span>Показаны данные от ${esc(d.built_at || '')}, свежая статистика подтягивается в фоне.</div>`;
    if (!_advTimer) _advTimer = setTimeout(() => { _advTimer = null; _advToolData = null; if (currentTab === 'tools' && _toolActive === 'adv') loadAdv(); }, 25000);
  }
  if (d.error) html += `<div class="alert alert-warning py-2 small">⚠ ${d.error}</div>`;
  if (!d.campaigns?.length) { wrap.innerHTML = html || '<div class="alert alert-info">Кампаний нет</div>'; return; }

  html += `<div class="d-flex gap-3 flex-wrap mb-3">
    <div class="metric-card" style="min-width:150px"><div class="mc-head">Расход за ${d.days} дн.</div>
      <div class="mc-val">${fmtRub(d.total_spend)}</div></div>
    <div class="metric-card" style="min-width:150px"><div class="mc-head">Заказы с рекламы</div>
      <div class="mc-val" style="color:var(--pos)">${fmtRub(d.total_revenue)}</div></div>
    <div class="metric-card" style="min-width:130px"><div class="mc-head">Средняя ДРР</div>
      <div class="mc-val" style="color:${d.total_drr > 20 ? 'var(--neg)' : d.total_drr > 12 ? 'var(--warn-c)' : 'var(--pos)'}">${d.total_drr != null ? d.total_drr + '%' : '—'}</div></div>
    <div class="metric-card" style="min-width:150px"><div class="mc-head">Впустую (без заказов)</div>
      <div class="mc-val" style="color:${d.waste ? 'var(--neg)' : 'var(--pos)'}">${fmtRub(d.waste)}</div></div>
  </div>`;

  if (d.advice && d.advice.text) {
    html += `<details class="rev-fold mb-3" open>
      <summary>🧠 Советы по оптимизации (Claude)</summary>
      <div class="card bg-card mt-2 p-3 small" style="white-space:pre-wrap;line-height:1.6;color:var(--ink)">${esc(d.advice.text)}</div>
    </details>`;
  }

  html += `<div class="card border-0 bg-card"><div class="card-body p-0"><div class="table-responsive" style="max-height:70vh">
    <table class="table table-sm align-middle mb-0 text-nowrap"><thead><tr>
      <th style="min-width:220px">Кампания</th><th>Статус</th>
      <th class="text-end">Расход</th><th class="text-end">Показы</th><th class="text-end">Клики</th>
      <th class="text-end">CTR</th><th class="text-end">CPC</th>
      <th class="text-end">Заказы</th><th class="text-end">Выручка</th>
      <th class="text-end">ДРР</th><th style="min-width:190px">Вердикт</th>
    </tr></thead><tbody>`;
  d.campaigns.forEach(c => {
    const [vLabel, vClr] = _ADV_VERDICT[c.verdict] || ['', 'var(--muted)'];
    const words = c.words || [];
    const hasWords = words.length > 0;
    const bids = c.bids || {};
    const bidStr = [bids.cpm != null ? `CPM ${bids.cpm}₽` : '',
                    bids.search != null ? `поиск ${bids.search}₽` : '',
                    bids.catalog != null ? `каталог ${bids.catalog}₽` : ''].filter(Boolean).join(' · ');
    const skuChips = (c.skus || []).slice(0, 6).map(s =>
      `<code style="color:var(--dim)">${esc(s.sku)}</code>${s.spend ? `<span class="text-secondary" style="font-size:.68rem">·${fmtRub(s.spend)}</span>` : ''}`).join(' ')
      + ((c.skus || []).length > 6 ? ` <span class="text-secondary small">+${c.skus.length - 6}</span>` : '');
    const modeClr = c.mode === 'Автоматическая' ? 'var(--warn-c)' : '#38bdf8';
    html += `<tr style="background:var(--t-row);${hasWords ? 'cursor:pointer' : ''}" ${hasWords ? `onclick="toggleAdvWords(${c.id})"` : ''}>
      <td style="padding:6px 10px">${hasWords ? `<span id="advArr${c.id}" style="color:var(--dim)">▶</span> ` : ''}<span style="color:var(--ink)">${esc(c.name)}</span>
        <span class="small" style="color:${modeClr}">· ${c.mode || ''}</span>
        <span class="text-secondary small">· ${c.type}${bidStr ? ' · ставка: ' + bidStr : ''}</span>
        ${skuChips ? `<div style="font-size:.72rem;margin-top:2px">${skuChips}</div>` : ''}</td>
      <td class="small">${c.status}</td>
      <td class="text-end" style="color:var(--val);font-weight:600">${fmtRub(Math.round(c.spend))}</td>
      <td class="text-end" style="color:var(--dim)">${fmt(c.views)}</td>
      <td class="text-end">${fmt(c.clicks)}</td>
      <td class="text-end">${c.ctr}%</td>
      <td class="text-end">${c.cpc != null ? c.cpc + ' ₽' : '—'}</td>
      <td class="text-end">${fmt(c.orders)}</td>
      <td class="text-end" style="color:var(--pos)">${fmtRub(c.revenue)}</td>
      <td class="text-end" style="font-weight:700;color:${c.drr == null ? 'var(--neg)' : c.drr > 20 ? 'var(--neg)' : c.drr > 12 ? 'var(--warn-c)' : 'var(--pos)'}">${c.drr != null ? c.drr + '%' : '∞'}</td>
      <td class="small"><span style="color:${vClr}">${vLabel}</span> <span class="text-secondary">${esc(c.verdict_why || '')}</span></td>
    </tr>`;
    if (hasWords) {
      html += `<tr id="advWords${c.id}" style="display:none;background:var(--fin-cost)"><td colspan="11" style="padding:8px 14px 12px 30px">
        <div class="small mb-1" style="color:var(--ink-2)">Ключевые фразы (топ по расходу; 🔥 — работает, 🗑 — кандидат в минус):</div>
        <div class="d-flex flex-wrap gap-1">${words.map(w => {
          const clr = w.flag === 'minus' ? 'rgba(248,113,113,.12);color:var(--neg);border:1px solid rgba(248,113,113,.3)'
                    : w.flag === 'hot' ? 'rgba(34,197,94,.13);color:var(--pos);border:1px solid rgba(34,197,94,.3)'
                    : 'var(--surface-3);color:var(--ink-2);border:1px solid var(--border)';
          const icon = w.flag === 'minus' ? '🗑 ' : w.flag === 'hot' ? '🔥 ' : '';
          const metr = w.cluster ? `${fmt(w.views)} показов` : `${fmt(w.views)}п · ${fmt(w.clicks)}к · CTR ${w.ctr}%${w.sum ? ' · ' + fmtRub(Math.round(w.sum)) : ''}`;
          return `<span style="background:${clr};border-radius:7px;padding:3px 9px;font-size:.74rem">${icon}${esc(w.phrase)} <span style="opacity:.7">(${metr})</span></span>`;
        }).join('')}</div></td></tr>`;
    }
  });
  html += `</tbody></table></div></div></div>
  <div class="text-secondary small mt-2">Статистика fullstats WB за ${d.days} дней. ДРР = расход / выручка с рекламы. Фразы показаны для кампаний с расходом. ${d.built_at ? 'Обновлено: ' + d.built_at + ' UTC' : ''}</div>`;
  wrap.innerHTML = html;
}

function toggleAdvWords(id) {
  const row = document.getElementById('advWords' + id);
  const arr = document.getElementById('advArr' + id);
  if (!row) return;
  const open = row.style.display !== 'none';
  row.style.display = open ? 'none' : '';
  if (arr) arr.textContent = open ? '▶' : '▼';
}

// ── Остатки по кластерам ──────────────────────────────────────────────────────

let _clustersData = null;

async function loadClusters(refresh) {
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || _toolActive !== 'clusters') return;
  if (_clustersData && !refresh) { renderClusters(); return; }
  wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Считаем кластеры…</div>';
  try {
    _clustersData = await fetchJSON('/api/tools/clusters' + (refresh ? '?refresh=true' : ''), 120000);
    renderClusters();
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger mt-3">Ошибка: ${e.message}</div>`;
  }
}

const _CL_STATUS = {
  urgent:   ['🔴 Срочно — требует пополнения', 'var(--neg)'],
  warn:     ['🟡 Скоро закончится',            'var(--warn-c)'],
  ok:       ['🟢 Всё хорошо',                  'var(--pos)'],
  over:     ['⚫ Перегруз',                    'var(--dim)'],
  no_sales: ['◽ Нет продаж',                  'var(--muted)'],
};

function renderClusters() {
  if (_toolActive !== 'clusters') return;
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || !_clustersData) return;
  const d = _clustersData;
  let html = `<div class="d-flex justify-content-end mb-2">
    <a href="/api/tools/clusters/export" class="btn btn-sm btn-outline-success" download>⬇ Экспорт в Excel</a></div>
    <div class="d-flex gap-3 flex-wrap mb-3">
    <div class="metric-card" style="min-width:160px"><div class="mc-head">📍 Локализация (всего)</div>
      <div class="mc-val">${d.localization_total != null ? d.localization_total + '%' : '—'}</div>
      <div class="mc-sub">доля продаж, отгруженных из округа покупателя</div></div>
    <div class="metric-card" style="min-width:160px"><div class="mc-head">⚠ Слабых кластеров</div>
      <div class="mc-val" style="color:${d.weak ? 'var(--warn-c)' : 'var(--pos)'}">${d.weak}</div>
      <div class="mc-sub">покрытие меньше 15 дней</div></div>
  </div><div class="row g-3">`;
  (d.items || []).forEach(it => {
    const [label, clr] = _CL_STATUS[it.status] || _CL_STATUS.ok;
    html += `<div class="col-12 col-md-6 col-xl-4"><div class="metric-card h-100" style="border-left:3px solid ${clr}">
      <div class="d-flex justify-content-between align-items-start">
        <b style="color:var(--ink);font-size:15px">${it.cluster}</b>
        <span class="small" style="color:${clr}">${label}</span>
      </div>
      <div class="small mb-2" style="color:${it.need ? 'var(--neg)' : 'var(--muted)'}">К заказу у поставщика: ${it.need ? fmt(it.need) + ' шт' : 'не требуется'}</div>
      <div class="d-flex gap-4">
        <div><div style="font-size:20px;font-weight:700;color:var(--val)">${it.spd.toLocaleString('ru-RU')}</div><div class="text-secondary" style="font-size:11px">продаж/день</div></div>
        <div><div style="font-size:20px;font-weight:700;color:var(--val)">${fmt(it.stock)}</div><div class="text-secondary" style="font-size:11px">остаток, шт</div></div>
      </div>
      <div class="small mt-2" style="color:var(--ink-2)">
        Покрытие: <b style="color:${clr}">${it.coverage != null ? it.coverage + ' дн' : '—'}</b>
        ${it.localization != null ? ` · Локализация: <b>${it.localization}%</b> <span class="text-secondary">(спрос ${fmt(it.demand)})</span>` : ''}
      </div>
      ${(it.skus || []).length ? `
      <details class="mt-2">
        <summary class="small" style="cursor:pointer;color:var(--gold)">🚚 Что везти: ${(it.skus || []).length} арт. (${fmt(it.need_by_demand || 0)} шт от спроса округа)</summary>
        <table class="table table-sm mb-0 mt-1" style="font-size:.74rem">
          <thead><tr><th>Артикул</th><th class="text-end">Спрос/д</th><th class="text-end">Здесь, шт</th><th class="text-end">Покр., дн</th><th class="text-end">Везти</th></tr></thead>
          <tbody>${it.skus.map(s => `<tr>
            <td><code style="color:var(--val-soft)">${esc(s.sku)}</code> <span class="text-secondary">${esc((s.name || '').slice(0, 22))}</span></td>
            <td class="text-end">${s.demand_spd}</td>
            <td class="text-end">${fmt(s.stock)}</td>
            <td class="text-end" style="color:${s.coverage < 7 ? 'var(--neg)' : s.coverage < 15 ? 'var(--warn-c)' : 'var(--ink)'}">${s.coverage}</td>
            <td class="text-end"><b style="color:var(--pos)">${fmt(s.need)}</b></td>
          </tr>`).join('')}</tbody>
        </table>
      </details>` : ''}
      ${(it.other_skus || []).length ? `
      <details class="mt-1">
        <summary class="small" style="cursor:pointer;color:var(--dim)">📦 Остальное: ${(it.other_skus || []).length} арт. (лежат / покрытие в норме)</summary>
        <table class="table table-sm mb-0 mt-1" style="font-size:.74rem">
          <thead><tr><th>Артикул</th><th class="text-end">Спрос/д</th><th class="text-end">Здесь, шт</th><th class="text-end">Покр., дн</th></tr></thead>
          <tbody>${it.other_skus.map(s => `<tr>
            <td><code style="color:var(--val-soft)">${esc(s.sku)}</code> <span class="text-secondary">${esc((s.name || '').slice(0, 22))}</span></td>
            <td class="text-end">${s.demand_spd}</td>
            <td class="text-end">${fmt(s.stock)}</td>
            <td class="text-end" style="color:var(--ink-2)">${s.coverage}</td>
          </tr>`).join('')}</tbody>
        </table>
      </details>` : ''}
    </div></div>`;
  });
  html += `</div><div class="text-secondary small mt-3">Продажи/день — среднее за ${d.days} дн. по складам округа (только выкупы). Покрытие = остаток / скорость. Дозаказ — до ${d.target_days} дней покрытия. Локализация — доля заказов покупателей округа, отгруженных со складов этого же округа (выше — дешевле логистика WB). «Что везти» считается от СПРОСА покупателей округа — показывает и те артикулы, что сейчас продаются с чужих складов. Обновлено: ${d.fetched_at}</div>`;
  wrap.innerHTML = html;
}

// ── Инструменты WB: Продуктолог ───────────────────────────────────────────────

let _prodData = null;
let _prodTimer = null;

function _prodSig(d) {
  return (d && d.items || []).map(i => i.sku + ':' + (i.analyzed ? 1 : 0) + ':' + i.count).join('|')
    + '|p' + (d && d.pending || 0) + '|b' + (d && d.building ? 1 : 0);
}

async function loadProductolog(refresh) {
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || _toolActive !== 'prod') return;
  const poll = refresh === 'poll';
  if (_prodData && !refresh) { renderProductolog(); return; }
  if (!_prodData) wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Загружаем анализ отзывов…</div>';
  try {
    const data = await fetchJSON('/api/tools/productolog' + (refresh && !poll ? '?refresh=true' : ''), 60000);
    if (poll && _prodData && _prodSig(data) === _prodSig(_prodData)) {
      // ничего не изменилось — не трогаем DOM, просто ждём дальше
      _prodData = data;
      if (!_prodTimer && (data.pending > 0 || data.building) && _toolActive === 'prod')
        _prodTimer = setTimeout(() => { _prodTimer = null; if (currentTab === 'tools' && _toolActive === 'prod') loadProductolog('poll'); }, 25000);
      return;
    }
    _prodData = data;
    renderProductolog();
  } catch (e) {
    if (!poll) wrap.innerHTML = `<div class="alert alert-danger mt-3">Ошибка: ${e.message}</div>`;
  }
}

function _prodChips(list, kind) {
  if (!list || !list.length) return '<span class="text-secondary small">—</span>';
  const style = kind === 'plus'
    ? 'background:rgba(34,197,94,.13);color:var(--pos);border:1px solid rgba(34,197,94,.3)'
    : 'background:rgba(248,113,113,.12);color:var(--neg);border:1px solid rgba(248,113,113,.3)';
  return list.map(p => `<span style="${style};border-radius:7px;padding:2px 8px;font-size:.76rem;display:inline-block;margin:2px 3px 2px 0;white-space:nowrap">${esc(p.tag)} · ${p.pct}%</span>`).join('');
}

let _prodQ = '', _prodQTimer = null;
function setProdQ(v) {
  _prodQ = v;
  clearTimeout(_prodQTimer);
  _prodQTimer = setTimeout(() => {
    renderProductolog();
    const el = document.getElementById('prodQ');      // таблица перерисована — вернуть курсор в поле
    if (el) { el.focus(); el.setSelectionRange(v.length, v.length); }
  }, 250);
}

function renderProductolog() {
  if (_toolActive !== 'prod') return;
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || !_prodData) return;
  const d = _prodData;
  const allItems = d.items || [];
  const terms = _artTerms(_prodQ);
  const items = allItems.filter(it => _artMatch(terms, it.sku, it.name));
  if (!allItems.length) {
    wrap.innerHTML = `<div class="alert alert-info">${d.error ? '⚠ ' + d.error : 'Отзывов WB пока мало для анализа — сводка появится, когда накопятся.'}</div>`;
    return;
  }
  let html = '';
  const expQ = new URLSearchParams({ q: _prodQ || '', brand: getGlobalBrand() || '' }).toString();
  html += `<div class="d-flex align-items-center gap-2 mb-2 flex-wrap">
    <input id="prodQ" type="search" class="form-control form-control-sm" style="max-width:320px"
           placeholder="Артикул или название, можно несколько через запятую"
           value="${esc(_prodQ)}" oninput="setProdQ(this.value)">
    <span class="text-secondary small">${terms.length ? `найдено ${items.length} из ${allItems.length}` : `${allItems.length} арт.`}</span>
    <a href="/api/tools/productolog/export?${expQ}" class="btn btn-sm btn-outline-success ms-auto" download>⬇ Экспорт в Excel</a></div>`;
  if ((d.pending > 0 || d.building) && !/ANTHROPIC|ключ/i.test(d.error || '')) {
    html += `<div class="alert alert-info py-2 small">⏳ Анализируем отзывы (${d.progress || `осталось ${d.pending} арт.`}) — по 4 товара сразу, страница обновится сама.</div>`;
    if (!_prodTimer) _prodTimer = setTimeout(() => { _prodTimer = null; if (currentTab === 'tools' && _toolActive === 'prod') loadProductolog('poll'); }, 15000);
  }
  if (d.error && !/ANTHROPIC/i.test(d.error)) {
    html += `<div class="alert alert-warning py-2 small">⚠ ${esc(d.error)}</div>`;
  }
  if (items.some(it => it.method === 'словарь тем')) {
    html += `<div class="small text-secondary mb-2">Темы найдены по словарю жалоб и похвал (размер, тепло, подошва, брак, пересорт, запах, упаковка и др.) — без внешнего ИИ. Процент — доля текстовых отзывов, где тема упомянута; минусы считаются по отзывам 1–3★ и однозначным жалобам в любых отзывах.</div>`;
  }
  html += `<div class="card border-0 bg-card"><div class="card-body p-0"><div class="table-responsive prod-wrap" style="max-height:78vh">
    <table class="table table-sm align-middle mb-0 prod-tbl"><thead><tr>
      <th style="min-width:190px;position:sticky;left:0;background:var(--t-sticky);z-index:2">Товар</th>
      <th class="text-center" style="min-width:120px">Отзывы</th>
      <th style="min-width:230px">Плюсы (%)</th>
      <th style="min-width:230px">Минусы (%)</th>
      <th style="min-width:280px">Рекомендации к изменению</th>
    </tr></thead><tbody>`;
  // классическая группировка (Фисты, Спреи и т.д.) — как в заказах/остатках
  const groupMap = {};
  items.forEach(it => {
    const g = articleGroup({ supplierArticle: it.sku, brand: it.group });
    (groupMap[g] = groupMap[g] || []).push(it);
  });
  const orderedGroups = GROUP_ORDER.filter(g => groupMap[g]).map(g => [g, groupMap[g]]);

  const rowHtml = it => {
    const bar = `<div class="d-flex" style="height:6px;border-radius:3px;overflow:hidden;width:100px;margin:4px auto 2px">
      <div style="width:${it.pos}%;background:var(--pos)"></div>
      <div style="width:${it.neu}%;background:var(--warn-c)"></div>
      <div style="width:${it.neg}%;background:var(--neg)"></div></div>`;
    const avgClr = it.avg >= 4.8 ? 'var(--pos)' : it.avg >= 4.5 ? 'var(--warn-c)' : 'var(--neg)';
    const row = `<tr style="background:var(--t-row)">
      <td style="position:sticky;left:0;background:var(--t-sticky);padding:8px 12px;vertical-align:top">
        ${it.wb_link
          ? `<a href="${it.wb_link}" target="_blank" rel="noopener" style="text-decoration:none"><code style="color:var(--val-soft)">${esc(it.sku)}</code> <span style="font-size:.7rem">🔗</span></a>`
          : `<code style="color:var(--val-soft)">${esc(it.sku)}</code>`}
        <div class="small" style="color:var(--ink)">${esc(it.name)}</div>
        <div class="text-secondary" style="font-size:.72rem">${esc(it.group || '')}</div></td>
      <td class="text-center" style="vertical-align:top;padding-top:10px">
        <b style="color:var(--val)">${fmt(it.count)}</b>${bar}
        <span style="color:${avgClr};font-weight:700">${it.avg.toFixed(2)}★</span>
        <div class="text-secondary" style="font-size:.7rem">🟢${it.pos}% · ⚪${it.neu}% · 🔴${it.neg}%</div></td>
      <td style="vertical-align:top;padding:8px">${it.analyzed ? _prodChips(it.pluses, 'plus')
        : it.analyzable ? '<span class="text-secondary small">⏳ анализируется…</span>'
        : `<span class="text-secondary small">мало текстовых отзывов (${it.text_reviews||0}) — только оценки</span>`}</td>
      <td style="vertical-align:top;padding:8px">${it.analyzed ? _prodChips(it.minuses, 'minus') : ''}</td>
      <td style="vertical-align:top;padding:8px" class="small">${it.analyzed
        ? `<span style="color:var(--ink-2)">🛠 ${esc(it.recommendation)}</span>`
        : ''}</td>
    </tr>`;
    return row;
  };
  if (!items.length) html += `<tr><td colspan="6" class="text-center text-secondary py-4">По запросу «${esc(_prodQ)}» артикулов нет</td></tr>`;
  const plGroup = (gname, list) => `<tr class="table-secondary"><td colspan="6" style="padding:6px 12px"><strong>${esc(gname)}</strong> <span class="text-secondary small">(${list.length} арт.)</span></td></tr>`;
  if (treeOn()) {
    html += treeRows(items, { sku: it => it.sku, brand: it => it.group, group: plGroup, item: rowHtml });
  } else {
    orderedGroups.forEach(([gname, list]) => {
      html += plGroup(gname, list);
      list.forEach(it => { html += rowHtml(it); });
    });
  }
  html += `</tbody></table></div></div></div>
  <div class="text-secondary small mt-2">Проблемные товары сверху (по доле негативных отзывов). Проценты в плюсах/минусах — доля отзывов, где тема упомянута. Анализ пересобирается автоматически, когда накапливаются новые отзывы.</div>`;
  // сохранить прокрутку — автообновление не должно сбрасывать чтение
  const prevTable = wrap.querySelector('.table-responsive');
  const tScroll = prevTable ? prevTable.scrollTop : 0;
  const wScroll = window.scrollY;
  wrap.innerHTML = html;
  const newTable = wrap.querySelector('.table-responsive');
  if (newTable && tScroll) newTable.scrollTop = tScroll;
  if (wScroll) window.scrollTo(0, wScroll);
}

// ── Init ──────────────────────────────────────────────────────────────────────

async function initDashboard() {
  await loadGroupTree();
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem('mp_nav') || 'null'); sessionStorage.removeItem('mp_nav'); } catch (e) {}
  let restored = false;
  if (saved && saved.tab && document.getElementById('pane-' + saved.tab) &&
      (saved.tab !== 'development' || canOpenDevelopment())) {
    try { _navRestore(saved); restored = true; } catch (e) { console.warn('nav restore', e); }
  }
  if (!restored) {
    // Дашборд 2.0 (новое меню): стартуем с Пульса, иначе — «Заказы»
    if (document.getElementById('nsPulse')) { switchTab('pulse', null); markNav('nsPulse'); }
    else switchTab('salesan', document.querySelector('#mainTabs .nav-link'));
  }
  setInterval(() => { markAllDirty(); switchTab(currentTab); }, 30 * 60 * 1000);

  // Preload all other tabs in background so switching feels instant
  // кабинет клиента: склад скрыт, отзывы тяжёлые — фоном грузим только финансы
  const bgTabs = [
    { name: 'stocks',  fn: loadStocks },
    { name: 'finance', fn: loadFinance },
    { name: 'reviews', fn: loadReviews },
  ].filter(t => !(_cab && _cab.profile === 'analytics' && (t.name === 'reviews' || t.name === 'stocks')));
  bgTabs.forEach(({ name, fn }, i) => {
    setTimeout(() => {
      if (dirty[name]) { dirty[name] = false; fn(); }
    }, (i + 1) * 2000); // stagger: 2s, 4s, 6s, 8s
  });
}

// ── Алерт об изменении комиссии WB ────────────────────────────────────────────
async function checkTariffAlert() {
  try {
    const a = await fetchJSON('/api/tools/tariff_alert', 15000);
    if (!a || !a.changes || !a.changes.length) return;
    if (localStorage.getItem('tariff_alert_seen') === a.date) return;
    const list = a.changes.map(c => {
      const up = c.new > c.old;
      return `${esc(c.subject)}: ${c.old}% → <b style="color:${up ? 'var(--neg)' : 'var(--pos)'}">${c.new}%</b>`;
    }).join(' · ');
    const div = document.createElement('div');
    div.className = 'alert alert-warning d-flex align-items-center gap-2 m-2 mb-0';
    div.style.cssText = 'position:sticky;top:0;z-index:1050';
    div.innerHTML = `<span>⚠️</span><div class="flex-grow-1"><b>WB изменил комиссию по вашим категориям</b> (${esc(a.date)}): ${list}.
      Проверьте цены в <a href="#" onclick="goNavTool('tools','margin','navWB');this.closest('.alert').remove();return false">Калькуляторе маржи</a>.</div>
      <button class="btn-close" onclick="localStorage.setItem('tariff_alert_seen','${esc(a.date)}');this.closest('.alert').remove()"></button>`;
    document.body.prepend(div);
  } catch (e) { /* не мешаем работе */ }
}

document.addEventListener('DOMContentLoaded', () => {
  ['loginUser', 'loginPass'].forEach(id =>
    document.getElementById(id).addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); })
  );

  // серверная сессия: спрашиваем /api/auth/me
  fetch('/api/auth/me').then(async r => {
    if (!r.ok) { showOverlay('login'); return; }
    _me = await r.json();
    applyRole();
    checkTariffAlert();
    // переход по карточке с другого кабинета (?enter=1) — сразу внутрь
    if (new URLSearchParams(location.search).has('enter')) {
      localStorage.setItem('mp_cabinet', 'auto');
      history.replaceState(null, '', location.pathname);
    }
    if (localStorage.getItem('mp_cabinet')) {
      if (sessionStorage.getItem('mp_nav')) await _cabPromise;
      showOverlay('app');
      initDashboard();
    } else {
      showCabinetPick();
    }
  }).catch(() => showOverlay('login'));
});

// ── Управление доступами (владелец) ──────────────────────────────────────────

async function openUsers() {
  const modal = new bootstrap.Modal(document.getElementById('usersModal'));
  modal.show();
  await renderUsers();
}

async function renderUsers() {
  const box = document.getElementById('usersList');
  if (!box) return;
  try {
    const d = await (await fetch('/api/users')).json();
    const ROLE_RU = { owner: 'Владелец', director: 'Директор', manager: 'Менеджер' };
    box.innerHTML = (d.users || []).map(u => `
      <div class="d-flex align-items-center gap-3 py-1" style="border-bottom:1px solid var(--border)">
        <b style="min-width:140px;color:var(--ink)">${esc(u.login)}</b>
        <span class="text-secondary small" style="min-width:90px">${ROLE_RU[u.role] || u.role}</span>
        ${u.login !== (_me && _me.login) ? `<button class="btn btn-sm btn-outline-danger py-0 ms-auto" onclick="deleteUser('${esc(u.login)}')">✕ Удалить</button>` : '<span class="text-secondary small ms-auto">это вы</span>'}
      </div>`).join('') || '<div class="text-secondary small">Пока никого</div>';
  } catch (e) {
    box.innerHTML = `<div class="text-danger small">${e.message}</div>`;
  }
}

async function addUser() {
  const login = document.getElementById('nuLogin').value.trim();
  const password = document.getElementById('nuPass').value;
  const role = document.getElementById('nuRole').value;
  const err = document.getElementById('nuError');
  err.textContent = '';
  const r = await fetch('/api/users', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login, password, role }),
  });
  if (!r.ok) { err.textContent = (await r.json().catch(() => ({}))).detail || 'Ошибка'; return; }
  document.getElementById('nuLogin').value = '';
  document.getElementById('nuPass').value = '';
  renderUsers();
}

async function deleteUser(login) {
  if (!confirm(`Удалить пользователя ${login}?`)) return;
  const r = await fetch(`/api/users/${encodeURIComponent(login)}`, { method: 'DELETE' });
  if (!r.ok) alert((await r.json().catch(() => ({}))).detail || 'Ошибка');
  renderUsers();
}


// === REVIEWS TAB (auto-fetch from WB / Ozon / YM APIs) ===
let _allReviews = [];
let _statsData = {};
let _dynData = {};
let _drafts = {};
let _reviewsSig = '';      // сигнатура данных — чтобы не перерисовывать без изменений
let _reviewsPolling = false;

function _reviewsSignature(data) {
  const s = data.stats || {};
  return `${(data.reviews || []).length}|${JSON.stringify(s)}|${Object.keys(data.drafts || {}).length}`;
}

async function _fetchReviewsData() {
  const gb = getGlobalBrand();
  const res = await fetch(`${API}/api/reviews/data?limit=5000` + (gb ? `&brand=${encodeURIComponent(gb)}` : ''));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const d = await res.json();
  if (d && d.demo_fill && currentTab === 'reviews') _demoMark(d.demo_note);
  return d;
}

function _applyReviewsData(data) {
  _allReviews = data.reviews || [];
  _statsData = data.stats || {};
  _dynData = data.dynamics || {};
  _drafts = data.drafts || {};
  renderRatingsTable(data.ratings || {});
  renderStats(_statsData);
  populateDynFilter(data.ratings || {});
  renderRatingDynamicsFiltered();
  renderReviewsFeed();
  populateRatingCalc((data.ratings || {}).articles || [], (data.ratings || {}).groups || []);
  const as = data.auto || {};
  const asEl = document.getElementById('autoRevStatus');
  if (asEl) {
    if (as.error) {
      asEl.innerHTML = `<span class="text-danger">Автоответы на все отзывы: ошибка — ${esc(as.error)}</span>`;
    } else if (as.last_run) {
      const r = as.result || {};
      asEl.innerHTML = esc(`Автоответы на все отзывы: последний прогон ${as.last_run} МСК · опубликовано ${r.published ?? 0}` +
        (r.generated ? ` · сгенерировано ${r.generated}` : '') +
        (r.gone ? ` · недоступны на площадке ${r.gone}` : '') +
        (r.skipped ? ` · без текста, ответ невозможен (Ozon): ${r.skipped}` : '') +
        (r.deferred ? ` · ждут публикации отзыва: ${r.deferred}` : '') +
        (r.failed ? ` · не удалось ${r.failed}` : '') + ' · проходы каждые 20 минут') +
        ((r.errors || []).length ? `<div class="text-warning">Ответы площадок: ${esc(r.errors.join(' | '))}</div>` : '');
    } else if (_cab && _cab.read_only) {
      asEl.textContent = 'Автоответы выключены: кабинет в режиме «только чтение» — ответы покупателям из дашборда не отправляются.';
    } else {
      asEl.textContent = 'Автоответы на все отзывы (1-5★) включены: первый прогон в течение ~20 минут после запуска сервера.';
    }
  }
}

async function runAutoPass() {
  const btn = document.getElementById('autoPassBtn');
  if (btn) { btn.disabled = true; btn.textContent = '⚡ Отвечаю…'; }
  try {
    await fetch(`${API}/api/reviews/auto-pass?limit=100`, { method: 'POST' });
    // проход идёт в фоне минуты — поллим статус и ленту
    for (let i = 0; i < 12; i++) {
      await new Promise(r => setTimeout(r, 15000));
      await loadReviews();
      const st = document.getElementById('autoRevStatus')?.textContent || '';
      if (st.includes('опубликовано')) break;
    }
  } catch (e) { alert('Ошибка: ' + e.message); }
  if (btn) { btn.disabled = false; btn.textContent = '⚡ Ответить на отзывы сейчас'; }
}

async function loadReviews() {
  const feedEl = document.getElementById('reviewsFeed');
  if (feedEl && !_allReviews.length) feedEl.innerHTML = '<p class="text-secondary">Загружаем отзывы...</p>';
  try {
    const data = await _fetchReviewsData();
    _reviewsSig = _reviewsSignature(data);
    _applyReviewsData(data);
  } catch (e) {
    console.error('loadReviews', e);
    if (feedEl) feedEl.innerHTML = `<p class="text-danger">Ошибка: ${e.message}</p>`;
  }
  // /data сам запускает фоновую синхронизацию на бэке (TTL 15 мин) —
  // поллим результат и перерисовываем, когда придут новые данные
  pollReviewsUpdates();
}

async function pollReviewsUpdates(times = 3, intervalMs = 25000) {
  // у крупного кабинета /data — тяжёлый запрос (тысячи отзывов): опрашиваем
  // редко и только пока открыта вкладка отзывов, иначе сервер занят и тормозят все разделы
  if (_reviewsPolling) return;
  _reviewsPolling = true;
  const note = document.getElementById('reviewsSyncNote');
  if (note) note.textContent = '⏳ синхронизация с площадками…';
  try {
    for (let i = 0; i < times; i++) {
      await new Promise(r => setTimeout(r, intervalMs));
      if (currentTab !== 'reviews') break;
      try {
        const data = await _fetchReviewsData();
        const sig = _reviewsSignature(data);
        if (sig !== _reviewsSig) {
          _reviewsSig = sig;
          _applyReviewsData(data);
        }
      } catch (e) { console.error('pollReviews', e); }
    }
  } finally {
    _reviewsPolling = false;
    if (note) note.textContent = '';
  }
}

async function forceRefreshReviews() {
  const btn = document.getElementById('refreshReviewsBtn');
  if (btn) btn.textContent = 'Обновляем...';
  try {
    // бэк запускает обновление в фоне и сразу отвечает; результат подхватит поллинг
    await fetch(`${API}/api/reviews/refresh?force=true`, { method: 'POST' });
    await pollReviewsUpdates();
  } catch (e) { console.error('refreshReviews', e); }
  if (btn) btn.textContent = '🔄 Обновить';
}

// ── Калькулятор рейтинга: сколько 5★ нужно до цели ───────────────────────────

let _ratingsArticles = [];
let _ratingsGroups = [];

function populateRatingCalc(articles, groups) {
  _ratingsArticles = articles || [];
  _ratingsGroups = groups || [];
  const sel = document.getElementById('calcSku');
  if (!sel) return;
  const cur = sel.value;
  let html = '<option value="">— выберите артикул или группу —</option>';
  if (_ratingsGroups.length) {
    html += '<optgroup label="Группы">' +
      _ratingsGroups.map(g => `<option value="grp:${g.group}">📦 ${g.group}</option>`).join('') +
      '</optgroup>';
  }
  html += '<optgroup label="Артикулы">' +
    _ratingsArticles.map(a => {
      const label = a.name && a.name !== a.sku ? `${a.sku} — ${a.name}` : a.sku;
      return `<option value="${a.sku}">${label}</option>`;
    }).join('') + '</optgroup>';
  sel.innerHTML = html;
  if (cur && [...sel.options].some(o => o.value === cur)) sel.value = cur;
  renderRatingCalc();
}

function renderRatingCalc() {
  const out = document.getElementById('ratingCalcOut');
  if (!out) return;
  const val  = (document.getElementById('calcSku')  || {}).value || '';
  const plat = (document.getElementById('calcPlatform') || {}).value || 'wb';
  let art, entityLabel;
  if (val.startsWith('grp:')) {
    const gname = val.slice(4);
    art = _ratingsGroups.find(g => g.group === gname);
    entityLabel = `группе «${gname}»`;
  } else {
    art = _ratingsArticles.find(a => a.sku === val);
    entityLabel = 'этому артикулу';
  }
  if (!art) {
    out.innerHTML = '<span class="text-secondary">Выберите артикул или группу, чтобы рассчитать</span>';
    return;
  }
  const n = art[plat + '_cnt'] || 0;
  const s = art[plat + '_sum'] || 0;
  const PLAT_NAME = { wb: 'WB', ozon: 'Ozon', ym: 'ЯМ' };
  if (!n) {
    out.innerHTML = `<span class="text-secondary">По ${entityLabel} нет оценок на ${PLAT_NAME[plat]}</span>`;
    return;
  }
  const cur = s / n;
  // Клиент видит рейтинг с одной цифрой после запятой: 4.551 показывается как 4.6.
  // Значит цель «4.8» достигнута уже при среднем ≥ 4.75 (порог округления).
  const shown = Math.round(cur * 10) / 10;

  const targets = [4.5, 4.6, 4.7, 4.8, 4.9];
  let rows = '';
  targets.forEach(t => {
    const threshold = t - 0.05;  // минимальное среднее, при котором показывается t
    let needHtml, afterHtml;
    if (cur >= threshold) {
      needHtml  = '<span class="text-success">✓ достигнуто</span>';
      afterHtml = `<span class="text-secondary">показывается ${shown.toFixed(1)}★</span>`;
    } else {
      const need = Math.ceil((threshold * n - s) / (5 - threshold));
      const after = (s + 5 * need) / (n + need);
      needHtml  = `<span class="fw-bold" style="color:var(--pos)">+${fmt(need)}</span> оценок 5★`;
      afterHtml = `<span class="text-secondary">среднее станет ${after.toFixed(3)} → покажет ${t.toFixed(1)}★</span>`;
    }
    rows += `<tr>
      <td class="fw-semibold">${t.toFixed(1)}★</td>
      <td>${needHtml}</td>
      <td>${afterHtml}</td>
    </tr>`;
  });

  // Влияние одной плохой оценки
  const drop1 = (s + 1) / (n + 1);
  const drop1Shown = Math.round(drop1 * 10) / 10;

  out.innerHTML = `
    <div class="mb-2">
      Текущий рейтинг на <b>${PLAT_NAME[plat]}</b>:
      <span class="fw-bold" style="color:var(--warn-c);font-size:1.1rem">${shown.toFixed(1)}★</span>
      <span class="text-secondary">(точное среднее ${cur.toFixed(3)}, ${fmt(n)} оценок)</span>
    </div>
    <div class="table-responsive">
      <table class="table table-sm table-dark align-middle mb-2" style="max-width:680px">
        <thead><tr class="text-secondary small">
          <th>Цель (на витрине)</th><th>Сколько нужно</th><th>Результат</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div class="text-secondary small">
      Расчёт учитывает округление витрины: например, для «4.8★» достаточно среднего 4.75.
      ⚠ Одна новая оценка 1★ уронит среднее до <b>${drop1.toFixed(3)}</b>
      (на витрине — ${drop1Shown.toFixed(1)}★).
      Площадки могут учитывать только недавние оценки, поэтому цифра в карточке может отличаться.
    </div>`;
}

async function analyzeStyle() {
  const btn = document.getElementById('analyzeStyleBtn');
  const out = document.getElementById('styleGuide');
  if (btn) { btn.disabled = true; btn.textContent = '🧠 Анализирую…'; }
  if (out) out.innerHTML = '<div class="text-secondary small">Изучаю наши прошлые ответы…</div>';
  try {
    const res = await fetch(`${API}/api/reviews/analyze-style?platform=WB&sample=300`, { method: 'POST' });
    const g = await res.json();
    renderStyleGuide(g);
  } catch (e) {
    if (out) out.innerHTML = `<div class="text-danger small">Ошибка: ${e.message}</div>`;
  }
  if (btn) { btn.disabled = false; btn.textContent = '🧠 Анализ стиля ответов'; }
}

function renderStyleGuide(g) {
  const out = document.getElementById('styleGuide');
  if (!out) return;
  if (g.error) {
    out.innerHTML = `<div class="alert alert-warning py-2 small mb-0">${g.error}</div>`;
    return;
  }
  const list = arr => (arr || []).map(x => `<li>${x}</li>`).join('');
  const m = g._meta || {};
  out.innerHTML = `
    <div class="card bg-card border-0">
      <div class="card-body">
        <div class="d-flex justify-content-between align-items-center mb-2">
          <h6 class="mb-0">Стиль наших ответов <span class="text-secondary small">(${m.platform || 'WB'}, проанализировано ${m.analyzed || 0})</span></h6>
        </div>
        <div class="row small g-3">
          <div class="col-md-6">
            <div><b>Тон:</b> ${g.tone || '—'}</div>
            <div><b>Длина:</b> ${g.avg_length || '—'}</div>
            <div><b>Обращение:</b> ${g.greeting || '—'}</div>
            <div><b>Подпись:</b> ${g.signature || '—'}</div>
            <div><b>Эмодзи:</b> ${g.emoji || '—'}</div>
            <div><b>Структура:</b> ${g.structure || '—'}</div>
          </div>
          <div class="col-md-6">
            ${g.by_rating ? `<div><b>На 5★:</b> ${g.by_rating['5'] || '—'}</div>
            <div><b>На негатив:</b> ${g.by_rating.low || '—'}</div>` : ''}
            ${g.common_phrases ? `<div class="mt-1"><b>Частые фразы:</b><ul class="mb-1">${list(g.common_phrases)}</ul></div>` : ''}
          </div>
          <div class="col-md-6">${g.dos ? `<b class="text-success">Делаем:</b><ul class="mb-0">${list(g.dos)}</ul>` : ''}</div>
          <div class="col-md-6">${g.donts ? `<b class="text-danger">Избегаем:</b><ul class="mb-0">${list(g.donts)}</ul>` : ''}</div>
        </div>
        ${g.system_prompt ? `<details class="mt-2"><summary class="small text-secondary" style="cursor:pointer">Готовый промпт для генерации ответов</summary>
          <pre class="small mt-2 p-2 bg-dark rounded" style="white-space:pre-wrap">${g.system_prompt}</pre></details>` : ''}
      </div>
    </div>`;
}

function renderStats(stats) {
  const el = document.getElementById('reviewsStats');
  if (!el) return;
  const parts = Object.entries(stats.by_platform || {})
    .map(([p, d]) => `${p}: <b>${d.count}</b> (★${d.avg})`).join(' · ');
  el.innerHTML = `Всего отзывов: <b>${stats.total || 0}</b>${parts ? ' · ' + parts : ''} · Последний: ${stats.last_review || '—'}`;
}

function renderRatingsTable(ratings) {
  const el = document.getElementById('ratingsTable');
  if (!el) return;
  const groups   = ratings.groups   || [];
  const articles = ratings.articles || [];
  if (!groups.length && !articles.length) {
    el.innerHTML = '<p class="text-secondary small">Нет данных. Нажмите «Обновить».</p>'; return;
  }
  const color = v => !v ? '' : v >= 4.8 ? 'text-success' : v >= 4.5 ? 'text-warning' : 'text-danger';
  const cell = (v, cnt) => v != null
    ? `<b class="${color(v)}">${v.toFixed(2)}</b> <span class="text-secondary small">(${cnt})</span>`
    : '<span class="text-secondary">—</span>';
  const hdr = `<thead><tr><th>Название</th>
    <th class="text-center">Ozon</th><th class="text-center">WB</th><th class="text-center">YM</th>
  </tr></thead>`;

  let html = '<h6 class="text-secondary small mb-1">По склейкам</h6>';
  html += `<div class="table-responsive mb-3"><table class="table table-dark table-sm table-hover mb-0">${hdr}<tbody>`;
  for (const r of groups) {
    html += `<tr><td class="fw-semibold">${r.group}</td>
      <td class="text-center">${cell(r.ozon, r.ozon_cnt)}</td>
      <td class="text-center">${cell(r.wb,   r.wb_cnt)}</td>
      <td class="text-center">${cell(r.ym,   r.ym_cnt)}</td>
    </tr>`;
  }
  html += '</tbody></table></div>';

  // Группировка по брендам + спец-разбивки, как в Остатках
  const groupMap = {};
  articles.forEach(r => {
    const g = articleGroup(r);
    (groupMap[g] = groupMap[g] || []).push(r);
  });
  Object.values(groupMap).forEach(rows => rows.sort((a, b) => a.sku.localeCompare(b.sku)));
  const orderedGroups = GROUP_ORDER.filter(g => groupMap[g]).map(g => [g, groupMap[g]]);

  html += '<h6 class="text-secondary small mb-1">По артикулам</h6>';
  html += `<div class="table-responsive"><table class="table table-dark table-sm table-hover mb-0">
    <thead><tr><th>Артикул</th><th>Название</th>
      <th class="text-center">Ozon</th><th class="text-center">WB</th><th class="text-center">YM</th>
    </tr></thead><tbody>`;
  const rtItem = r => `<tr>
        <td class="text-secondary small">${r.sku}</td>
        <td>${r.name || r.sku}</td>
        <td class="text-center">${cell(r.ozon, r.ozon_cnt)}</td>
        <td class="text-center">${cell(r.wb,   r.wb_cnt)}</td>
        <td class="text-center">${cell(r.ym,   r.ym_cnt)}</td>
      </tr>`;
  if (treeOn()) {
    // рейтинг узла — средний, взвешенный по числу оценок
    const avg = (rows, mp) => {
      let w = 0, sum = 0;
      rows.forEach(r => { const c = +r[mp + '_cnt'] || 0; if (r[mp] != null && c) { w += c; sum += r[mp] * c; } });
      return cell(w ? sum / w : null, w);
    };
    html += treeRows(articles.slice().sort((a, b) => a.sku.localeCompare(b.sku)), {
      sku: r => r.sku, brand: r => r.brand, item: rtItem,
      group: (lab, rows) => `<tr class="table-secondary"><td colspan="2"><strong>${esc(lab)}</strong> <span class="text-secondary small">(${rows.length} арт.)</span></td>
        <td class="text-center">${avg(rows, 'ozon')}</td><td class="text-center">${avg(rows, 'wb')}</td><td class="text-center">${avg(rows, 'ym')}</td></tr>`,
    });
  } else {
    for (const [grp, rows] of orderedGroups) {
      html += `<tr class="table-secondary"><td colspan="5"><strong>${grp}</strong> <span class="text-secondary small">(${rows.length} арт.)</span></td></tr>`;
      for (const r of rows) html += rtItem(r);
    }
  }
  html += '</tbody></table></div>';
  el.innerHTML = html;
}

function populateDynFilter(ratings) {
  const sel = document.getElementById('dynArtFilter');
  if (!sel) return;
  sel.innerHTML = '<option value="__all__">Все (по платформам)</option>';
  const articles = (ratings.articles || []).slice().sort((a, b) => a.sku.localeCompare(b.sku));
  const grouped = {};
  articles.forEach(r => {
    const g = treeOn() ? _treePath(r.sku, r.brand).slice(0, 2).join(' · ') : articleGroup(r);
    (grouped[g] = grouped[g] || []).push(r);
  });
  (treeOn() ? Object.keys(grouped) : GROUP_ORDER.filter(g => grouped[g])).forEach(g => {
    const og = document.createElement('optgroup');
    og.label = g;
    grouped[g].forEach(r => {
      const o = document.createElement('option');
      o.value = r.sku;
      o.textContent = `${r.sku} — ${r.name || r.sku}`;
      og.appendChild(o);
    });
    sel.appendChild(og);
  });
}

function renderRatingDynamicsFiltered() {
  const sel = document.getElementById('dynArtFilter');
  const chosen = sel ? sel.value : '__all__';
  if (chosen === '__all__') {
    renderRatingDynamics(_dynData.overview || []);
  } else {
    const artData = (_dynData.by_article || {})[chosen] || [];
    renderRatingDynamics(artData, chosen);
  }
}

function renderRatingDynamics(dyn, artLabel) {
  const cv = document.getElementById('ratingDynChart');
  if (!cv) return;
  if (charts.ratingDyn) charts.ratingDyn.destroy();
  if (!dyn.length) return;
  const dateKey = dyn[0].date !== undefined ? 'date' : 'month';
  const labels = dyn.map(d => d[dateKey] || d.month);
  const mk = (key, label, color) => ({
    label, borderColor: color, backgroundColor: color, tension: 0.3, spanGaps: true,
    pointRadius: 3,
    data: dyn.map(d => d[key] ?? null),
  });

  // Авто-зум шкалы: все рейтинги ~4.2–5.0, фиксированная 1–5 жмёт всё вверх
  const vals = [];
  dyn.forEach(d => ['ozon', 'wb', 'ym'].forEach(k => { if (d[k] != null) vals.push(d[k]); }));
  const dataMin = vals.length ? Math.min(...vals) : 1;
  const yMin = Math.max(1, Math.floor((dataMin - 0.1) * 4) / 4);  // вниз до 0.25
  charts.ratingDyn = new Chart(cv.getContext('2d'), {
    type: 'line',
    data: { labels, datasets: [
      mk('ozon', 'Ozon', '#6366f1'),
      mk('wb', 'WB', '#ef4444'),
      mk('ym', 'YM', '#b45309'),
    ] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: CHART_C.legend, usePointStyle: true } },
        title: artLabel ? { display: true, text: artLabel, color: CHART_C.tick, font: { size: 12 } } : { display: false },
      },
      scales: {
        x: { ticks: { color: CHART_C.tick }, grid: { display: false } },
        y: { min: yMin, max: 5, ticks: { color: CHART_C.tick, stepSize: 0.25 },
             grid: { color: CHART_C.gridSoft } },
      },
    },
  });
}

function renderReviewsFeed() {
  const el = document.getElementById('reviewsFeed');
  if (!el) return;
  const platform = document.getElementById('reviewsPlatform')?.value || 'all';
  const onlyText = document.getElementById('reviewsOnlyText')?.checked ?? true;
  buildArtDD();   // держим список артикулов в актуальном состоянии

  let filtered = platform === 'all' ? _allReviews : _allReviews.filter(r => r.platform === platform);
  if (onlyText) filtered = filtered.filter(r => r.text);
  if (_reviewsArtSel.size) filtered = filtered.filter(r => _reviewsArtSel.has(r.sku || ''));
  // вкладки Неотвеченные / Отвеченные: отвеченные не путаются под ногами
  const isAns = r => !!r.answer
    || ['approved', 'gone', 'auto', 'skip'].includes((_drafts[r.id] || {}).status);
  const nAns = filtered.filter(isAns).length;
  const tabAns = document.getElementById('revTabAns');
  if (tabAns) tabAns.textContent = `Отвеченные${nAns ? ` (${nAns})` : ''}`;
  const tabUn = document.getElementById('revTabUn');
  if (tabUn) tabUn.textContent = `Неотвеченные${filtered.length - nAns ? ` (${filtered.length - nAns})` : ''}`;
  if (_revTab === 'un') filtered = filtered.filter(r => !isAns(r));
  else if (_revTab === 'ans') filtered = filtered.filter(isAns);
  // сортировка по дате: по умолчанию новые сверху, «старые» — чтобы
  // разгребать хвост неотвеченных с самого начала
  if ((document.getElementById('reviewsSort')?.value || 'new') === 'old') {
    filtered = [...filtered].sort((a, b) =>
      String(a.date || '').localeCompare(String(b.date || '')));
  }
  window._reviewsFiltered = filtered;

  if (!filtered.length) {
    const platSel = document.getElementById('reviewsPlatform')?.value || '';
    const noOzon = /ozon/i.test(platSel) && !(_allReviews || []).some(r => r.platform === 'Ozon');
    el.innerHTML = `<p class="text-secondary mt-3">${noOzon
      ? 'Отзывы Ozon не подключены: Ozon отдаёт их по API только с подпиской «Управление отзывами» или Premium Pro.'
      : _revTab === 'un'
      ? 'Неотвеченных отзывов нет — всё разобрано 🎉' : 'Отзывов по выбранным фильтрам нет — сбрось фильтр площадки или артикулов.'}</p>`;
    return;
  }

  const stars = n => '<span class="text-warning">' + '★'.repeat(n) + '</span><span class="text-secondary">' + '☆'.repeat(5 - n) + '</span>';
  const badge = p => {
    const c = { Ozon: 'primary', WB: 'danger', YM: 'warning' };
    return `<span class="badge bg-${c[p] || 'secondary'}">${p}</span>`;
  };

  el.innerHTML = filtered.map(r => `
    <div class="card bg-dark border-secondary mb-2 p-3">
      <div class="d-flex justify-content-between align-items-start mb-1">
        <div class="d-flex align-items-center gap-2 flex-wrap">
          ${badge(r.platform)} ${stars(r.rating)}
          <span class="text-secondary small">${r.date}</span>
        </div>
        <div class="d-flex align-items-start gap-2 ms-2">
          <div class="text-end">
            <div class="small">${esc(r.name || r.sku)}</div>
            ${r.group ? `<div class="text-secondary" style="font-size:0.75rem">${esc(r.group)}</div>` : ''}
          </div>
          ${r.nm ? `<img src="${wbPhotoUrl(r.nm)}" loading="lazy" onerror="this.remove()"
               style="width:40px;height:52px;object-fit:cover;border-radius:8px;border:1px solid var(--border-2);flex-shrink:0" />` : ''}
        </div>
      </div>
      ${r.text ? `<div class="mt-1">${esc(r.text)}</div>` : '<div class="text-secondary small fst-italic">без текста</div>'}
      ${replyBlock(r)}
    </div>
  `).join('');
}


// ── Мультиселект артикулов в отзывах (по группам) ─────────────────────────────
let _reviewsArtSel = new Set();   // выбранные sku (пусто = все)
let _artDDBuilt = '';             // подпись списка, чтобы не перерисовывать зря

function buildArtDD() {
  const menu = document.getElementById('reviewsArtMenu');
  if (!menu) return;
  // уникальные артикулы из отзывов, сгруппированные
  const byGroup = {};
  const seen = new Set();
  (_allReviews || []).forEach(r => {
    const sku = r.sku || '';
    if (!sku || seen.has(sku)) return;
    seen.add(sku);
    const g = treeOn() ? _treePath(sku, r.brand).slice(0, 2).join(' · ') : articleGroup({ supplierArticle: sku, brand: r.brand });
    (byGroup[g] = byGroup[g] || []).push({ sku, name: r.name || '' });
  });
  const sig = Object.keys(byGroup).sort().join('|') + ':' + seen.size;
  if (sig === _artDDBuilt) { updateArtBtn(); return; }   // список не изменился
  _artDDBuilt = sig;

  const ordered = (treeOn() ? Object.keys(byGroup).sort((a, b) => {
      const ia = (TREE.order || []).indexOf(a.split(' · ')[0]), ib = (TREE.order || []).indexOf(b.split(' · ')[0]);
      return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib) || a.localeCompare(b);
    }) : GROUP_ORDER.filter(g => byGroup[g])).map(g => [g, byGroup[g]]);
  let html = `<div class="d-flex gap-2 mb-2">
      <button class="btn btn-sm btn-outline-light py-0 flex-fill" onclick="artDDAll(true)">Все</button>
      <button class="btn btn-sm btn-outline-secondary py-0 flex-fill" onclick="artDDAll(false)">Снять</button>
    </div>`;
  ordered.forEach(([g, list]) => {
    list.sort((a, b) => a.sku.localeCompare(b.sku));
    html += `<div class="fw-semibold small mt-2 mb-1" style="color:var(--val)">
      <a href="#" onclick="artDDGroup('${esc(g)}');return false" style="color:var(--val);text-decoration:none">${esc(g)}</a>
      <span class="text-secondary">(${list.length})</span></div>`;
    list.forEach(it => {
      const ck = _reviewsArtSel.has(it.sku) ? 'checked' : '';
      html += `<label class="d-block small" style="cursor:pointer;color:var(--ink)">
        <input type="checkbox" class="form-check-input me-1 art-ck" data-group="${esc(g)}" value="${esc(it.sku)}" ${ck}
               onchange="artDDToggle(this)">
        <code style="color:var(--val-soft)">${esc(it.sku)}</code>
        <span class="text-secondary">${esc((it.name || '').slice(0, 34))}</span></label>`;
    });
  });
  menu.innerHTML = html;
  updateArtBtn();
}

function updateArtBtn() {
  const btn = document.getElementById('reviewsArtBtn');
  if (btn) btn.textContent = _reviewsArtSel.size ? `Артикулы: ${_reviewsArtSel.size}` : 'Все артикулы';
}

function toggleArtDD(e) {
  e.stopPropagation();
  document.getElementById('reviewsArtMenu')?.classList.toggle('show');
}
document.addEventListener('click', e => {
  const dd = document.getElementById('reviewsArtDD');
  if (dd && !dd.contains(e.target)) document.getElementById('reviewsArtMenu')?.classList.remove('show');
});

function artDDToggle(cb) {
  if (cb.checked) _reviewsArtSel.add(cb.value); else _reviewsArtSel.delete(cb.value);
  updateArtBtn();
  renderReviewsFeed();
}
function artDDGroup(g) {
  // выбрать/снять всю группу
  const cks = [...document.querySelectorAll(`.art-ck[data-group="${CSS.escape(g)}"]`)];
  const allOn = cks.every(c => c.checked);
  cks.forEach(c => { c.checked = !allOn; if (!allOn) _reviewsArtSel.add(c.value); else _reviewsArtSel.delete(c.value); });
  updateArtBtn();
  renderReviewsFeed();
}
function artDDAll(on) {
  _reviewsArtSel.clear();
  if (on) document.querySelectorAll('.art-ck').forEach(c => { c.checked = true; _reviewsArtSel.add(c.value); });
  else document.querySelectorAll('.art-ck').forEach(c => { c.checked = false; });
  updateArtBtn();
  renderReviewsFeed();
}

function exportReviews() {
  const platform = document.getElementById('reviewsPlatform')?.value || 'all';
  const onlyText = document.getElementById('reviewsOnlyText')?.checked ? '1' : '0';
  const skus = encodeURIComponent([..._reviewsArtSel].join(','));
  window.open(`${API}/api/reviews/export?platform=${platform}&only_text=${onlyText}&skus=${skus}&${getParams()}`, '_blank');
}

// главное фото товара WB по nmId (раскладка по basket-хостам)
function wbPhotoUrl(nm) {
  nm = parseInt(nm, 10);
  if (!nm) return '';
  const vol = Math.floor(nm / 1e5), part = Math.floor(nm / 1e3);
  const R = [143,287,431,719,1007,1061,1115,1169,1313,1601,1655,1919,2045,2189,2405,2621,2837,3053,3269,3485,3701,3917,4133,4349,4565,4877,5189,5501,5813,6125,6437];
  let b = R.length + 1;
  for (let i = 0; i < R.length; i++) if (vol <= R[i]) { b = i + 1; break; }
  return `https://basket-${String(b).padStart(2,'0')}.wbbasket.ru/vol${vol}/part${part}/${nm}/images/c246x328/1.webp`;
}

const ANSWERED_MARK = '✓ Отвечено на платформе';

// вкладка ленты отзывов: un — неотвеченные (по умолчанию), ans, all
let _revTab = 'un';

function setRevTab(v) {
  _revTab = v;
  [['revTabUn', 'un'], ['revTabAns', 'ans'], ['revTabAll', 'all']]
    .forEach(([id, k]) => document.getElementById(id)?.classList.toggle('active', k === v));
  renderReviewsFeed();
}

function replyBlock(r) {
  // Уже ответили на платформе
  if (r.answer === ANSWERED_MARK) {
    return `<div class="mt-2 ps-2 border-start border-success">
      <div class="text-success small">✓ Ответ уже оставлен на платформе</div>
    </div>`;
  }
  if (r.answer) {
    return `<div class="mt-2 ps-2 border-start border-success">
      <div class="text-success small mb-1">✓ Наш ответ</div>
      <div class="small text-secondary">${esc(r.answer)}</div>
    </div>`;
  }
  const d = _drafts[r.id];
  if (!d) {
    return `<div class="mt-2">
      <button class="btn btn-sm btn-outline-info py-0" onclick="genDraft('${r.id}')"${_offAttr(_fbAI(), _AI_OFF_TIP)}>✨ Сгенерировать ответ</button>
    </div>`;
  }
  if (d.status === 'approved') {
    return `<div class="mt-2 ps-2 border-start border-success">
      <div class="text-success small mb-1">✓ Одобрено и опубликовано</div>
      <div class="small text-secondary">${esc(d.draft)}</div>
    </div>`;
  }
  if (d.status === 'declined') {
    return `<div class="mt-2">
      <span class="text-danger small">✕ Отклонено.</span>
      <button class="btn btn-sm btn-outline-info py-0 ms-2" onclick="genDraft('${r.id}')">↻ Сгенерировать заново</button>
    </div>`;
  }
  if (d.status === 'gone') {
    return `<div class="mt-2 ps-2 border-start border-secondary">
      <div class="text-secondary small">🚫 Отзыв скрыт или удалён площадкой — ответить нельзя</div>
    </div>`;
  }
  // pending — редактируемый черновик
  const ta = `draft_${cssId(r.id)}`;
  const platIcon = { WB: '🟣', Ozon: '🔵', YM: '🟡' }[r.platform] || '📤';
  return `<div class="mt-2 ps-2 border-start border-info">
    <div class="text-info small mb-1">🤖 Черновик ответа (можно отредактировать)</div>
    <textarea id="${ta}" class="form-control form-control-sm bg-dark text-white border-secondary mb-2"
              rows="3" oninput="autoGrow(this)">${esc(d.draft)}</textarea>
    <div class="d-flex gap-2">
      <button class="btn btn-sm btn-success py-0" onclick="approveDraft('${r.id}')">✓ Одобрить ${platIcon}</button>
      <button class="btn btn-sm btn-outline-danger py-0" onclick="declineDraft('${r.id}')">✕ Отклонить</button>
      <button class="btn btn-sm btn-outline-secondary py-0" onclick="genDraft('${r.id}')">↻ Сгенерировать заново</button>
    </div>
  </div>`;
}

function cssId(id) { return id.replace(/[^a-zA-Z0-9_-]/g, '_'); }

function autoGrow(el) {
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
}

function esc(s) {
  return (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function genDraft(id) {
  _drafts[id] = { draft: 'Генерирую…', status: 'pending' };
  renderReviewsFeed();
  try {
    const res = await fetch(`${API}/api/reviews/draft?id=${encodeURIComponent(id)}`, { method: 'POST' });
    const d = await res.json();
    if (d.error) { delete _drafts[id]; alert(d.error); }
    else _drafts[id] = { draft: d.draft, status: d.status };
  } catch (e) { delete _drafts[id]; alert('Ошибка: ' + e.message); }
  renderReviewsFeed();
}

async function approveDraft(id) {
  const ta = document.getElementById('draft_' + cssId(id));
  const text = ta ? ta.value.trim() : (_drafts[id] && _drafts[id].draft) || '';
  if (!text) { alert('Текст ответа пустой'); return; }
  try {
    const res = await fetch(`${API}/api/reviews/approve?id=${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const d = await res.json();
    if (d.gone) { _drafts[id].status = 'gone'; renderReviewsFeed(); alert(d.error); return; }
    if (d.error) { alert('Не опубликовано: ' + d.error); return; }
    _drafts[id].draft = text;
    _drafts[id].status = 'approved';
  } catch (e) { alert('Ошибка: ' + e.message); }
  renderReviewsFeed();
}

async function declineDraft(id) {
  try {
    await fetch(`${API}/api/reviews/decline?id=${encodeURIComponent(id)}`, { method: 'POST' });
    _drafts[id].status = 'declined';
  } catch (e) { alert('Ошибка: ' + e.message); }
  renderReviewsFeed();
}

// ── Правила стиля ИИ-ответов на отзывы ───────────────────────────────────────
function _renderReplyRules(rules) {
  const box = document.getElementById('replyRulesList');
  if (!box) return;
  if (!(rules || []).length) {
    box.innerHTML = '<span class="text-secondary">Правил пока нет. Увидел плохой оборот в черновике — добавь правило, и все следующие ответы будут его учитывать.</span>';
    return;
  }
  box.innerHTML = rules.map(r => `
    <div class="d-flex align-items-start gap-2 mb-1">
      <span class="text-secondary" style="min-width:74px">${esc(r.added || '')}</span>
      <span style="flex:1;color:var(--ink)">${esc(r.rule)}</span>
      <button class="btn btn-sm btn-outline-danger py-0 px-1" style="font-size:.7rem;line-height:1.2"
              onclick="delReplyRule(${r.id})" title="Удалить">✕</button>
    </div>`).join('');
}

async function loadReplyRules() {
  try {
    const d = await fetchJSON('/api/reviews/rules');
    _renderReplyRules(d.rules);
  } catch (e) {
    const box = document.getElementById('replyRulesList');
    if (box) box.innerHTML = `<span class="text-danger">Ошибка: ${esc(e.message)}</span>`;
  }
}

async function addReplyRule() {
  const inp = document.getElementById('replyRuleInput');
  const text = (inp?.value || '').trim();
  if (!text) return;
  const r = await fetch('/api/reviews/rules', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
  const d = await r.json();
  if (d.error) { alert(d.error); return; }
  if (inp) inp.value = '';
  _renderReplyRules(d.rules);
}

async function delReplyRule(id) {
  const r = await fetch(`/api/reviews/rules/${id}`, { method: 'DELETE' });
  _renderReplyRules((await r.json()).rules);
}

// ── Отзывы Ozon вставкой пачкой (без подписки на API отзывов) ───────────────
let _pasteItems = [];
async function pasteReviews() {
  const ta = document.getElementById('pasteText');
  const st = document.getElementById('pasteStatus');
  const btn = document.getElementById('pasteBtn');
  const text = (ta?.value || '').trim();
  if (!text) { st.textContent = 'Сначала вставьте текст страницы отзывов'; return; }
  btn.disabled = true;
  st.textContent = '⏳ Разбираю отзывы…';
  document.getElementById('pasteResult').innerHTML = '';
  try {
    const r = await fetch('/api/reviews/paste', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, platform: 'Ozon' }) });
    const d = await r.json();
    if (d.error) throw new Error(d.error);
    for (let i = 0; i < 150; i++) {          // до ~5 минут
      await new Promise(res => setTimeout(res, 2000));
      const j = await (await fetch('/api/reviews/paste/' + d.job)).json();
      if (j.error && j.status !== 'drafting') throw new Error(j.error);
      if (j.status === 'parsing') continue;
      st.textContent = j.status === 'done' ? `Готово: ${j.total} ответов`
        : `⏳ Пишу ответы: ${j.done} из ${j.total}`;
      _renderPaste(j.items);
      if (j.status === 'done') break;
    }
  } catch (e) {
    st.textContent = 'Ошибка: ' + e.message;
  } finally {
    btn.disabled = false;
  }
}

function _renderPaste(items) {
  _pasteItems = items || [];
  const el = document.getElementById('pasteResult');
  if (!_pasteItems.length) { el.innerHTML = '<span class="text-secondary small">Отзывов в тексте не нашлось.</span>'; return; }
  const withText = _pasteItems.filter(it => it.text);
  const skipped = _pasteItems.length - withText.length;
  el.innerHTML = withText.map(it => {
    const i = _pasteItems.indexOf(it);
    const stars = it.rating ? '★'.repeat(it.rating) : '';
    const neg = it.rating && it.rating <= 3;
    return `<div class="border rounded p-2 mb-2 ${neg ? 'border-warning' : 'border-secondary'}">
      <div class="small"><b>${esc(it.product || '—')}</b> <span class="${neg ? 'text-warning' : 'text-secondary'}">${stars}</span>
        <span class="text-secondary">${esc(it.author)} ${esc(it.date)}</span></div>
      <div class="small text-secondary mb-1" style="white-space:pre-wrap">${esc(it.text)}</div>
      ${it.draft ? `<div class="small p-2 rounded" style="background:rgba(255,255,255,.05);white-space:pre-wrap">${esc(it.draft)}</div>
        <button class="btn btn-sm btn-outline-info py-0 mt-1" onclick="copyPaste(${i}, this)">📋 Копировать ответ</button>`
        : it.error ? `<div class="small text-danger">${esc(it.error)}</div>` : '<div class="small text-secondary">⏳ пишу ответ…</div>'}
    </div>`;
  }).join('') + (skipped ? `<div class="small text-secondary">Без текста пропущено: ${skipped}</div>` : '');
}

async function copyPaste(i, btn) {
  const t = (_pasteItems[i] || {}).draft || '';
  try { await navigator.clipboard.writeText(t); }
  catch (e) {
    const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta);
    ta.select(); document.execCommand('copy'); ta.remove();
  }
  btn.textContent = '✓ Скопировано';
  btn.classList.replace('btn-outline-info', 'btn-success');
}

async function genBatch() {
  const btn = document.getElementById('genBatchBtn');
  const platform = document.getElementById('batchPlatform')?.value || 'all';
  if (btn) { btn.disabled = true; btn.textContent = '✨ Генерирую…'; }
  try {
    const res = await fetch(`${API}/api/reviews/draft-batch?platform=${platform}&limit=20`, { method: 'POST' });
    const d = await res.json();
    await loadReviews();
    alert(`Сгенерировано черновиков: ${d.generated || 0} из ${d.requested || 0} отзывов`);
  } catch (e) { alert('Ошибка: ' + e.message); }
  if (btn) { btn.disabled = false; btn.textContent = '✨ Сгенерировать ответы'; }
}


// ── FBS: склад продавца WB ───────────────────────────────────────────────────
let _fbsData = null;

async function loadFbs(refresh) {
  const wrap = document.getElementById('fbsWrap');
  if (!wrap) return;
  if (_fbsData && !refresh) { renderFbs(); return; }
  wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Опрашиваю WB Marketplace…</div>';
  try {
    _fbsData = await fetchJSON('/api/tools/fbs/overview', 90000);
    renderFbs();
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger">Ошибка: ${esc(e.message)}
      <button class="btn btn-sm btn-outline-secondary py-0 ms-2" onclick="loadFbs(true)">Повторить</button></div>`;
  }
}

function renderFbs() {
  const wrap = document.getElementById('fbsWrap');
  if (!wrap || !_fbsData) return;
  const d = _fbsData;
  const ordErr = (d.orders || {}).error;
  const stkErr = (d.stocks || {}).error;
  const stocks = (d.stocks || {}).stocks || {};
  const news = (d.orders || {}).new || [];
  const recent = (d.orders || {}).recent || [];

  // остатки: карточки кабинета с бэка, сгруппированные как в Остатках
  const cat = {};
  (d.catalog || []).forEach(c => { cat[c.sku] = c; });
  Object.keys(stocks).forEach(s => { if (!cat[s]) cat[s] = { sku: s }; });
  const byGroup = {};
  Object.values(cat).forEach(c => {
    const g = articleGroup({ supplierArticle: c.sku, brand: c.brand || '' });
    (byGroup[g] = byGroup[g] || []).push(c);
  });
  const groupsOrdered = [...GROUP_ORDER.filter(g => byGroup[g]),
    ...Object.keys(byGroup).filter(g => !GROUP_ORDER.includes(g))];
  const skuList = Object.keys(cat);

  let html = '';
  if (ordErr || stkErr) {
    html += `<div class="alert alert-warning">${esc(ordErr || stkErr)}
      <div class="small mt-1">Если ошибка 401/403 — у токена WB нет категории «Маркетплейс»: перевыпусти ключ в ЛК с этой категорией и обнови env.</div></div>`;
  }
  html += `<div class="card bg-card p-3 mb-3">
    <div class="d-flex align-items-center gap-2 mb-2">
      <span class="fw-semibold">🆕 Новые сборочные задания</span>
      <span class="mp-badge" style="display:${news.length ? 'inline-block' : 'none'};position:static">${news.length}</span>
      ${news.length ? `<a class="btn btn-sm btn-outline-info py-0 ms-2" href="/api/tools/fbs/stickers?ids=${news.map(o => o.id).join(',')}">⬇ Стикеры PDF</a>` : ''}
    </div>` +
    (news.length ? `<div class="table-responsive"><table class="table table-sm mb-0" style="font-size:.85rem"><thead><tr>
      <th>Задание</th><th>Создано</th><th>Артикул</th><th class="text-end">Цена, ₽</th><th>Регион</th></tr></thead><tbody>` +
      news.map(o => `<tr><td class="fw-semibold">${o.id}</td><td>${esc(o.created)}</td>
        <td>${esc(String(o.sku))}</td><td class="text-end">${fmt(o.price)}</td><td class="text-secondary small">${esc(o.address || '')}</td></tr>`).join('')
      + '</tbody></table></div>'
      : '<div class="text-secondary small">Новых заданий нет — как только придёт заказ на FBS, он появится здесь (и сторож напишет в Telegram).</div>')
    + '</div>';

  html += `<div class="card bg-card p-3 mb-3">
    <details id="fbsStockFold" ${localStorage.getItem('fbs_stock_open') === '0' ? '' : 'open'} ontoggle="localStorage.setItem('fbs_stock_open', this.open ? '1' : '0')">
    <summary class="fw-semibold mb-2" style="cursor:pointer;list-style-position:outside">📦 Остатки на складе продавца (Чехов, #${d.warehouse_id || '—'}) <span class="text-secondary small fw-normal">— клик, чтобы свернуть/развернуть</span></summary>
    <div class="mb-2 d-flex gap-2 flex-wrap">
      <span class="btn-group">
        <a class="btn btn-sm btn-success py-0" href="/api/tools/fbs/stocks/export?format=mpfit&code=sku"
          title="Код товара = артикул продавца">⬇ Приёмка МПФИТ: код = артикул</a>
        <a class="btn btn-sm btn-outline-success py-0" href="/api/tools/fbs/stocks/export?format=mpfit&code=barcode"
          title="Код товара = штрихкод">код = штрихкод</a>
        <a class="btn btn-sm btn-outline-success py-0" href="/api/tools/fbs/stocks/export?format=mpfit&code=nm"
          title="Код товара = nmID WB">код = nmID</a>
      </span>
      <a class="btn btn-sm btn-outline-success py-0" href="/api/tools/fbs/stocks/export"
        title="Артикул, штрихкод, название, кол-во — для сверки с физическим пересчётом">⬇ Excel остатков (полный)</a>
    </div>
    <div class="small text-secondary mb-2 fbs-manual-only">Впиши количество и нажми «Отправить» — остатки уйдут на WB по официальному API.
      Подсвечены артикулы, у которых на складах WB осталось ≤20 шт — их FBS спасает в первую очередь.</div>
    <div id="fbsMirrorNote" class="alert alert-info py-2 small mb-2" style="display:none">Режим «зеркало»: мастер остатков — <b>МПФИТ</b>. Остатки меняем только там; здесь — просмотр и сверка, поля ввода отключены.</div>
    <div class="table-responsive" style="max-height:55vh"><table class="table table-sm align-middle mb-0" style="font-size:.85rem"><thead><tr>
      <th>Артикул</th><th>Название</th><th class="text-secondary">nmID</th>
      <th class="text-end">FBS сейчас</th><th style="width:120px">Новое кол-во</th></tr></thead><tbody>` +
    groupsOrdered.map(g => {
      const rows = byGroup[g].slice().sort((a, b) => a.sku.localeCompare(b.sku));
      return `<tr style="background:var(--chip-bg)"><td colspan="5" class="fw-semibold" style="color:var(--chip-ink)">
          <span class="me-1" style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${_groupColor(g)}"></span>
          ${esc(g)} <span class="small" style="color:var(--muted)">(${rows.length} арт.)</span></td></tr>` +
        rows.map(c => {
          const s = c.sku;
          const low = (_fbsLow || new Set()).has(s);
          return `<tr${low ? ' style="background:rgba(248,113,113,.08)"' : ''}>
            <td class="fw-semibold">${esc(s)}${low ? ' <span title="на складах WB ≤20 шт">🔥</span>' : ''}</td>
            <td class="text-secondary small">${esc(c.name || '')}</td>
            <td class="text-secondary small">${c.nm || ''}</td>
            <td class="text-end">${stocks[s] != null ? fmt(stocks[s]) : '<span class="text-secondary">—</span>'}</td>
            <td><input type="number" min="0" class="form-control form-control-sm fbs-qty" data-sku="${esc(s)}"
                       placeholder="${stocks[s] != null ? stocks[s] : 0}" style="width:110px"></td></tr>`;
        }).join('');
    }).join('') + `</tbody></table></div>
    ${skuList.length ? '' : '<div class="alert alert-warning mb-0">Карточки кабинета не загрузились — нажми ↻; если повторится, у токена WB нет категории «Контент».</div>'}
    <div class="mt-2 d-flex gap-2 align-items-center fbs-manual-only">
      <button class="btn btn-sm btn-success" onclick="fbsSendStocks()">Отправить остатки на WB</button>
      <label class="btn btn-sm btn-outline-success mb-0">Загрузить из Excel
        <input type="file" accept=".xlsx" style="display:none" onchange="fbsImportStocks(this)"></label>
      <span class="text-secondary small">отправляются только заполненные строки · Excel: колонки «Артикул» и «Кол-во»</span>
    </div></details></div>`;

  html += `<div class="card bg-card p-3 mb-3" id="fbsMultiCard">
    <div class="fw-semibold mb-1">Мультисклад — общий остаток на несколько складов WB</div>
    <div class="text-secondary small mb-2">«Зеркало»: МПФИТ ведёт остаток основного склада, дашборд копирует его на региональные виртуальные склады каждые 5 минут и сверяет. «Вручную»: виртуальный сток из полей выше, синк каждые 15 минут, заказ с любого склада списывает штуку у всех. Страховочный запас закрывает лаг между списанием и синком.</div>
    <div id="fbsMultiBody" class="text-secondary small">Загружаю настройки…</div>
  </div>`;
  setTimeout(loadFbsMulti, 50);

  if (recent.length) {
    const ST = { new: 'новое', confirm: 'на сборке', complete: 'в доставке', cancel: 'отменено' };
    html += `<div class="card bg-card p-3"><div class="fw-semibold mb-2">Задания за 14 дней (${recent.length})</div>
      <div class="table-responsive" style="max-height:40vh"><table class="table table-sm mb-0" style="font-size:.83rem"><thead><tr>
      <th>Задание</th><th>Создано</th><th>Артикул</th><th class="text-end">Цена</th><th>Статус</th><th>Статус WB</th></tr></thead><tbody>` +
      recent.map(o => `<tr><td>${o.id}</td><td>${esc(o.created)}</td><td>${esc(String(o.sku))}</td>
        <td class="text-end">${fmt(o.price)}</td><td>${esc(ST[o.status] || o.status)}</td>
        <td class="text-secondary small">${esc(o.wb_status || '')}</td></tr>`).join('') +
      '</tbody></table></div></div>';
  }
  wrap.innerHTML = html;
}

// артикулы с критичным FBW-остатком (из выгрузки 03.08) — подсветка приоритета
const _fbsLow = new Set(['AL-02', 'AL-06', 'BMN-0070', 'AL-05', 'BMN-0113',
  'BMN-0004', 'BMN-0002', 'BMN-0008', 'BMN-0114', 'BMN-0111', 'BMN-0006',
  'BMN-0055', 'ST-01']);

async function fbsSendStocks() {
  const items = [...document.querySelectorAll('.fbs-qty')]
    .filter(i => i.value !== '')
    .map(i => ({ sku: i.dataset.sku, qty: parseInt(i.value, 10) || 0 }));
  if (!items.length) { alert('Заполни количество хотя бы по одному артикулу'); return; }
  if (!confirm(`Отправить остатки на WB по ${items.length} артикулам?`)) return;
  try {
    const r = await fetch('/api/tools/fbs/stocks', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }) });
    const j = await r.json();
    if (j.error) { alert('Не вышло: ' + j.error); return; }
    alert(`Обновлено ${j.updated} артикулов${(j.unknown || []).length ? ', не найдены в карточках: ' + j.unknown.join(', ') : ''}`);
    loadFbs(true);
  } catch (e) { alert('Ошибка: ' + e.message); }
}


// ── Габариты товаров (все площадки) ─────────────────────────────────────────
let _dimsData = null;
async function loadDims(refresh) {
  const wrap = document.getElementById('dimsWrap');
  if (refresh) wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border"></span><div class="small mt-2">Собираю карточки с WB, Ozon и ЯМ…</div></div>';
  try {
    _dimsData = await (await fetch('/api/tools/dimensions' + (refresh ? '?refresh=1' : ''))).json();
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-warning">Не загрузилось: ${esc(e.message)}</div>`;
    return;
  }
  renderDims();
}

function _dimCell(p) {
  if (!p) return '<td class="text-center text-secondary">—</td>';
  const dims = (p.l && p.w && p.h) ? `${p.l}×${p.w}×${p.h}` : '?';
  const wt = p.weight_g ? ` · ${p.weight_g >= 1000 ? (p.weight_g / 1000).toFixed(1) + ' кг' : p.weight_g + ' г'}` : '';
  return `<td class="text-center"><div>${dims} см</div><div class="small text-secondary">${p.litres != null ? p.litres + ' л' : ''}${wt}</div></td>`;
}

async function editDimActual(sku) {
  const i = ((_dimsData || {}).items || []).find(x => x.sku === sku) || {};
  const cur = i.actual ? `${i.actual.l}x${i.actual.w}x${i.actual.h} ${i.actual.weight_g || ''}`.trim() : '';
  const raw = prompt(`Факт для ${sku}: Д×Ш×В в см и вес в граммах\nформат: 7x17.5x7 156`, cur);
  if (raw == null) return;
  const m = raw.trim().match(/^([\d.,]+)\s*[x×х]\s*([\d.,]+)\s*[x×х]\s*([\d.,]+)(?:\s+([\d.,]+))?$/i);
  if (!m) { alert('Не понял формат. Пример: 7x17.5x7 156'); return; }
  const n = v => parseFloat(String(v).replace(',', '.'));
  const body = { sku, l: n(m[1]), w: n(m[2]), h: n(m[3]) };
  if (m[4]) body.weight_g = n(m[4]);
  try {
    await fetch('/api/tools/dimensions/actual', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    loadDims();
  } catch (e) { alert('Не сохранилось: ' + e.message); }
}

function renderDims() {
  const wrap = document.getElementById('dimsWrap');
  const d = _dimsData || {};
  const items = d.items || [];
  if (d.error) { wrap.innerHTML = `<div class="alert alert-warning">${esc(d.error)}</div>`; return; }
  if (!items.length) { wrap.innerHTML = '<div class="alert alert-secondary">Карточек с габаритами не нашлось</div>'; return; }
  const bad = items.filter(i => i.mismatch);
  let html = '';
  if (bad.length) {
    html += `<div class="alert alert-warning py-2 small mb-3"><b>Расхождение литража ≥15% у ${bad.length} SKU</b> — где литраж завышен, там переплата за логистику при каждой продаже. Проверь карточки: ${bad.slice(0, 8).map(i => `<code>${esc(i.sku)}</code>`).join(', ')}${bad.length > 8 ? '…' : ''}</div>`;
  }
  html += `<div class="text-secondary small mb-2">Карточек: WB ${((d.counts||{}).wb)||0} · Ozon ${((d.counts||{}).ozon)||0} · ЯМ ${((d.counts||{}).ym)||0}. Литраж считает тариф логистики — чем меньше честный объём, тем дешевле каждая продажа.</div>`;
  html += `<div class="card border-0 bg-card"><div class="card-body p-0"><div class="table-responsive" style="max-height:75vh">
    <table class="table table-sm align-middle mb-0 text-nowrap" style="font-size:.85rem"><thead><tr>
      <th style="min-width:220px">Товар</th>
      <th class="text-center">WB (Д×Ш×В)</th>
      <th class="text-center">Ozon</th>
      <th class="text-center">ЯМ</th>
      <th class="text-center" style="background:linear-gradient(rgba(16,185,129,.08),rgba(16,185,129,.08)),var(--t-sticky)" title="Фактический замер (рулетка+весы)">Факт (замер)</th>
      <th class="text-center" title="Наибольшее отклонение площадки от факта (или разброс между площадками, если замера нет)">Расхожд.</th>
    </tr></thead><tbody>`;
  const groups = {};
  items.forEach(i => {
    const g = articleGroup({ supplierArticle: i.sku, brand: i.group || '' });
    (groups[g] = groups[g] || []).push(i);
  });
  const order = GROUP_ORDER.filter(g => groups[g]).concat(Object.keys(groups).filter(g => !GROUP_ORDER.includes(g)));
  const dmGroup = (gname, list) => `<tr class="table-secondary"><td colspan="6" style="padding:6px 12px"><strong>${esc(gname)}</strong> <span class="text-secondary small">(${list.length} арт.)</span></td></tr>`;
  const dmItem = i => {
      let html = '';
      html += `<tr style="background:var(--t-row)">
        <td style="padding:5px 12px"><code style="color:var(--val-soft)">${esc(i.sku)}</code>
          <div class="small text-secondary" style="max-width:260px;overflow:hidden;text-overflow:ellipsis">${esc(i.name || '')}</div></td>
        ${_dimCell(i.wb)}${_dimCell(i.ozon)}${_dimCell(i.ym)}
        <td class="text-center" style="background:rgba(16,185,129,.05);cursor:pointer" title="Клик — поправить замер" onclick="editDimActual('${esc(i.sku)}')">${i.actual ? `<div>${i.actual.l}×${i.actual.w}×${i.actual.h} см</div><div class="small text-secondary">${i.actual.litres != null ? i.actual.litres + ' л' : ''}${i.actual.weight_g ? ' · ' + (i.actual.weight_g >= 1000 ? (i.actual.weight_g/1000).toFixed(1) + ' кг' : i.actual.weight_g + ' г') : ''}</div>` : '<span class="text-secondary">— <i class="bi bi-pencil small"></i></span>'}</td>
        <td class="text-center">${i.spread_pct != null ? `<span class="${i.mismatch ? 'text-danger fw-bold' : 'text-secondary'}" title="${i.vs_actual ? 'отклонение от факта' : 'разброс между площадками'}">${i.spread_pct}%</span>` : '<span class="text-secondary">—</span>'}</td>
      </tr>`;
      return html;
  };
  if (treeOn()) {
    html += treeRows(items, { sku: i => i.sku, brand: i => i.group, group: dmGroup, item: dmItem });
  } else {
    order.forEach(gname => {
      html += dmGroup(gname, groups[gname]);
      groups[gname].forEach(i => { html += dmItem(i); });
    });
  }
  html += '</tbody></table></div></div></div>';
  wrap.innerHTML = html;
}


// ── Мультисклад FBS ──────────────────────────────────────────────────────────
let _fbsMulti = null;
async function loadFbsMulti() {
  const el = document.getElementById('fbsMultiBody');
  if (!el) return;
  try {
    _fbsMulti = await (await fetch('/api/tools/fbs/multi')).json();
  } catch (e) { el.innerHTML = 'Не загрузилось: ' + esc(e.message); return; }
  const cfg = _fbsMulti.cfg || {};
  const whs = _fbsMulti.warehouses || [];
  const stockN = Object.keys(cfg.stock || {}).length;
  const mirror = cfg.mode === 'mirror';
  el.innerHTML = `
    <div class="mb-2">
      <b>Источник остатков:</b>
      <label class="ms-2 me-3"><input type="radio" name="fmMode" value="mirror" ${mirror ? 'checked' : ''} onchange="fbsMultiModeUi()"> Зеркало основного склада <span class="text-secondary">(остатки ведёт МПФИТ)</span></label>
      <label><input type="radio" name="fmMode" value="manual" ${!mirror ? 'checked' : ''} onchange="fbsMultiModeUi()"> Вручную <span class="text-secondary">(виртуальный сток из полей)</span></label>
    </div>
    <div id="fmSourceRow" class="mb-2" style="display:${mirror ? 'block' : 'none'}">
      Склад-источник: <select id="fmSource" class="form-select form-select-sm d-inline-block w-auto bg-dark text-white border-secondary">
        <option value="0">— выбери —</option>
        ${whs.map(w => `<option value="${w.id}" ${cfg.source_wid === w.id ? 'selected' : ''}>${esc(w.name || '')} #${w.id}</option>`).join('')}
      </select>
      <span class="text-secondary small ms-2">в него пишет только МПФИТ; мы читаем и копируем на остальные привязанные склады каждые 5 минут</span>
    </div>
    <div class="d-flex flex-wrap gap-3 align-items-center mb-2">
      <label class="form-check form-switch mb-0"><input class="form-check-input" type="checkbox" id="fmEnabled" ${cfg.enabled ? 'checked' : ''}>
        <span class="form-check-label">Синк включён</span></label>
      <span>Страховочный запас <input type="number" id="fmSafety" value="${cfg.safety != null ? cfg.safety : 2}" min="0" style="width:60px" class="form-control form-control-sm d-inline-block"> шт</span>
      <span title="0 = выключено">Обнулять, если на складах WB ≥ <input type="number" id="fmZero" value="${cfg.zero_if_fbo || 0}" min="0" style="width:60px" class="form-control form-control-sm d-inline-block"> шт</span>
    </div>
    <div class="mb-2"><b>Склады WB (привязка):</b><br>${whs.length ? whs.map(w =>
      `<label class="me-3"><input type="checkbox" class="fm-wh" value="${w.id}" ${(cfg.linked || []).includes(w.id) ? 'checked' : ''}> ${esc(w.name || '')} <span class="text-secondary">#${w.id}</span></label>`).join('')
      : '<span class="text-warning">склады не загрузились — проверь токен (категория «Маркетплейс»)</span>'}</div>
    <div class="mb-2">${mirror ? 'Остаток источника' : 'Виртуальный сток'}: <b>${stockN ? stockN + ' SKU' : 'не задан'}</b>${cfg.last_sync ? ` · последний синк ${esc(cfg.last_sync)}` : ''}</div>
    <div class="d-flex gap-2 flex-wrap">
      <button class="btn btn-sm btn-outline-success" id="fmTakeBtn" style="display:${mirror ? 'none' : 'inline-block'}" onclick="fbsMultiSaveStock()">Взять сток из полей остатков ↑</button>
      <button class="btn btn-sm btn-primary" onclick="fbsMultiSave()">Сохранить настройки</button>
      <button class="btn btn-sm btn-outline-primary" onclick="fbsMultiSyncNow()">Синхронизировать сейчас</button>
      <button class="btn btn-sm btn-outline-info" onclick="fbsMultiCheck()">🔍 Сверить остатки по складам</button>
    </div>
    <div id="fbsMultiCheck" class="mt-2"></div>`;
  fbsManualUi(!mirror);
}

// в режиме «зеркало» ручные правки остатков на дашборде запрещены —
// мастер остатков МПФИТ, иначе правка перезапишется и запутает склад
function fbsManualUi(manual) {
  // d-none с !important — иначе bootstrap .d-flex перебивает inline display:none
  document.querySelectorAll('.fbs-manual-only').forEach(x => { x.classList.toggle('d-none', !manual); });
  document.querySelectorAll('.fbs-qty').forEach(i => { i.disabled = !manual; });
  const note = document.getElementById('fbsMirrorNote');
  if (note) note.style.display = manual ? 'none' : 'block';
}

function fbsMultiModeUi() {
  const mirror = document.querySelector('input[name=fmMode]:checked')?.value === 'mirror';
  const src = document.getElementById('fmSourceRow');
  if (src) src.style.display = mirror ? 'block' : 'none';
  const take = document.getElementById('fmTakeBtn');
  if (take) take.style.display = mirror ? 'none' : 'inline-block';
  fbsManualUi(!mirror);
}

function _fbsMultiCollect() {
  return {
    enabled: document.getElementById('fmEnabled')?.checked || false,
    safety: parseInt(document.getElementById('fmSafety')?.value, 10) || 0,
    zero_if_fbo: parseInt(document.getElementById('fmZero')?.value, 10) || 0,
    mode: document.querySelector('input[name=fmMode]:checked')?.value || 'manual',
    source_wid: parseInt(document.getElementById('fmSource')?.value, 10) || 0,
    linked: [...document.querySelectorAll('.fm-wh:checked')].map(i => parseInt(i.value, 10)),
  };
}

async function fbsMultiCheck() {
  const el = document.getElementById('fbsMultiCheck');
  if (!el) return;
  el.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Читаю остатки со всех складов…';
  let d;
  try { d = await (await fetch('/api/tools/fbs/multi/check')).json(); }
  catch (e) { el.innerHTML = `<span class="text-danger">${esc(e.message)}</span>`; return; }
  if (d.error) { el.innerHTML = `<span class="text-danger">${esc(d.error)}</span>`; return; }
  const whs = (_fbsMulti && _fbsMulti.warehouses) || [];
  const name = id => { const w = whs.find(x => String(x.id) === String(id)); return w ? esc(w.name || '') : ''; };
  const isSrc = id => d.mode === 'mirror' && String(id) === String(d.source_wid);
  el.innerHTML = `
    <div class="mb-1">${d.mismatches
      ? `<span class="badge bg-danger">расхождений: ${d.mismatches}</span>`
      : '<span class="badge bg-success">все склады совпадают</span>'}
      <span class="text-secondary small ms-2">ожидаемое = источник − страховочный запас (${d.safety}) · проверено ${esc(d.checked_at)}</span>
      ${Object.keys(d.errors || {}).length ? `<div class="text-warning small">Не прочитались: ${esc(Object.entries(d.errors).map(([k, v]) => `#${k}: ${v}`).join('; '))}</div>` : ''}
    </div>
    <div class="table-responsive" style="max-height:45vh"><table class="table table-sm mb-0" style="font-size:.83rem"><thead><tr>
      <th>Артикул</th><th class="text-end">Ожидаемое</th>` +
      d.warehouses.map(w => `<th class="text-end">${name(w)}<br><span class="text-secondary fw-normal">#${w}${isSrc(w) ? ' · источник' : ''}</span></th>`).join('') +
    `</tr></thead><tbody>` +
    (d.rows || []).map(r => `<tr${r.ok ? '' : ' style="background:rgba(248,113,113,.10)"'}>
      <td class="fw-semibold">${esc(r.sku)}${r.ok ? '' : ' ⚠'}</td>
      <td class="text-end">${r.expected}</td>` +
      d.warehouses.map(w => { const c = (r.cells || {})[w] || {};
        return `<td class="text-end ${c.ok ? '' : 'text-danger fw-bold'}">${c.qty == null ? '—' : c.qty}</td>`; }).join('') +
      `</tr>`).join('') +
    `</tbody></table></div>`;
}

async function fbsMultiSave(extra) {
  const body = Object.assign(_fbsMultiCollect(), extra || {});
  try {
    await fetch('/api/tools/fbs/multi', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    loadFbsMulti();
  } catch (e) { alert('Не сохранилось: ' + e.message); }
}

async function fbsMultiSaveStock() {
  const stock = {};
  [...document.querySelectorAll('.fbs-qty')].filter(i => i.value !== '')
    .forEach(i => { stock[i.dataset.sku] = parseInt(i.value, 10) || 0; });
  if (!Object.keys(stock).length) { alert('Заполни количество в таблице остатков выше'); return; }
  if (!confirm(`Записать виртуальный сток по ${Object.keys(stock).length} SKU?`)) return;
  await fbsMultiSave({ stock });
}

async function fbsMultiSyncNow() {
  const el = document.getElementById('fbsMultiBody');
  try {
    // сначала сохраняем текущее состояние тумблера/галочек — чтобы не было
    // «выключен или не настроен» при верном виде на экране
    await fetch('/api/tools/fbs/multi', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(_fbsMultiCollect()) });
    const r = await (await fetch('/api/tools/fbs/multi/sync', { method: 'POST' })).json();
    if (r.error || r.skipped) { alert(r.error || r.skipped); return; }
    alert(`Синк (${r.mode === 'mirror' ? 'зеркало, источник ' + r.source_skus + ' SKU' : 'вручную, заказов списано ' + r.consumed_orders}), склады: ${JSON.stringify(r.pushed)}${(r.zeroed_by_fbo || []).length ? ', обнулены по FBO: ' + r.zeroed_by_fbo.join(', ') : ''}`);
    loadFbsMulti();
  } catch (e) { alert('Ошибка: ' + e.message); }
}


async function fbsImportStocks(inp) {
  const f = inp.files && inp.files[0];
  if (!f) return;
  inp.value = '';
  if (!confirm(`Загрузить остатки из «${f.name}»? Они заменят виртуальный сток и уйдут на WB.`)) return;
  const fd = new FormData();
  fd.append('file', f);
  try {
    const r = await (await fetch('/api/tools/fbs/stocks/import', { method: 'POST', body: fd })).json();
    if (r.error) { alert('Не вышло: ' + r.error); return; }
    alert(`Загружено ${r.loaded} SKU.` +
      ((r.unknown || []).length ? `\nНет в карточках WB (пропущены): ${r.unknown.join(', ')}` : '') +
      (r.pushed && r.pushed.pushed ? `\nСинк по складам: ${JSON.stringify(r.pushed.pushed)}` : ''));
    loadFbs(true);
  } catch (e) { alert('Ошибка: ' + e.message); }
}


// ── Календарь акций Ozon / WB с рекомендациями ──────────────────────────────
let _promo = null, _promoOpen = null, _promoItems = null, _promoRec = '', _promoBrand = '';
const _PROMO_REC = { yes: ['Участвовать', 'var(--pos)'], clear: ['Распродать залежи', '#60a5fa'],
                     maybe: ['Можно', 'var(--warn-c)'], no: ['Не участвовать', 'var(--neg)'] };
const _pd = s => s ? s.slice(8, 10) + '.' + s.slice(5, 7) : '—';

async function loadPromo(refresh) {
  const wrap = document.getElementById('promoWrap');
  if (!wrap) return;
  try {
    const d = await fetchJSON('/api/promo/calendar' + (refresh ? '?refresh=true' : ''), 60000);
    if (!d.actions) {
      wrap.innerHTML = `<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>${esc(d.progress || 'Собираю акции площадок…')}${d.error ? `<div class="text-danger small mt-2">${esc(d.error)}</div>` : ''}</div>`;
      setTimeout(() => { if (currentTab === 'promo') loadPromo(); }, 8000);
      return;
    }
    _promo = d;
    renderPromo();
    if (d.building) setTimeout(() => { if (currentTab === 'promo') loadPromo(); }, 10000);
  } catch (e) { wrap.innerHTML = `<div class="alert alert-danger">Ошибка: ${esc(e.message)}</div>`; }
}

function _promoDrrCell(promo, ad) {
  if (promo == null) return '<span class="text-secondary">—</span>';
  const cheaper = ad != null && promo <= ad;
  return `<b style="color:${ad == null ? 'var(--ink)' : cheaper ? 'var(--pos)' : 'var(--neg)'}">${promo}%</b>` +
    (ad != null ? ` <span class="text-secondary">/ ${ad}%</span>` : ' <span class="text-secondary small">/ нет рекламы</span>');
}

function renderPromo() {
  const wrap = document.getElementById('promoWrap');
  const d = _promo; if (!wrap || !d) return;
  document.getElementById('promoInfo').textContent = `обновлено ${d.built}${d.building ? ' · обновляется: ' + (d.progress || '') : ''}`;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const t0 = new Date(today.getTime() - 7 * 864e5), t1 = new Date(today.getTime() + 45 * 864e5), span = t1 - t0;
  const pos = s => { const t = new Date(s + 'T00:00:00'); return Math.max(0, Math.min(100, (t - t0) / span * 100)); };
  const acts = d.actions.filter(a => a.end && new Date(a.end + 'T23:59:59') >= today);
  const status = a => { const s = new Date(a.start + 'T00:00:00'); const days = Math.round((s - today) / 864e5);
    return days > 0 ? `<span style="color:var(--warn-c)">через ${days} дн.</span>` : '<span style="color:var(--pos)">идёт</span>'; };
  // шкала: недели
  const ticks = []; for (let t = new Date(t0); t <= t1; t = new Date(t.getTime() + 7 * 864e5)) ticks.push(t);
  const scale = `<div style="position:relative;height:18px;margin-left:34%;font-size:.7rem" class="text-secondary">${ticks.map(t => `<span style="position:absolute;left:${(t - t0) / span * 100}%">${String(t.getDate()).padStart(2, '0')}.${String(t.getMonth() + 1).padStart(2, '0')}</span>`).join('')}
    <span style="position:absolute;left:${(today - t0) / span * 100}%;top:14px;height:${acts.length * 34 + 6}px;border-left:2px solid var(--brand);opacity:.6"></span></div>`;
  const rows = acts.map(a => {
    const l = pos(a.start), r = pos(a.end), col = a.mp === 'OZON' ? '#3b82f6' : '#c026d3';
    const c = a.counts || {};
    const chips = Object.entries(_PROMO_REC).filter(([k]) => c[k]).map(([k, [lab, color]]) => `<span class="small" style="color:${color}">● ${c[k]}</span>`).join(' ');
    return `<div class="d-flex align-items-center" style="height:34px;cursor:pointer;border-bottom:1px solid var(--border)" onclick="openPromo('${a.mp}','${a.id}')">
      <div style="width:34%;padding-right:8px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:.82rem">
        <b style="color:${col}">${a.mp === 'OZON' ? 'Ozon' : 'WB'}</b> ${esc(a.title)}</div>
      <div style="position:relative;flex:1;height:18px">
        <div title="${esc(a.title)} ${_pd(a.start)}–${_pd(a.end)}" style="position:absolute;left:${l}%;width:${Math.max(r - l, 1)}%;height:100%;background:${col};opacity:${_promoOpen && _promoOpen.id === a.id ? 1 : .55};border-radius:5px"></div>
        <span class="small" style="position:absolute;left:${Math.min(l + 1, 70)}%;top:0;color:#fff;font-size:.7rem;white-space:nowrap">${_pd(a.start)}–${_pd(a.end)} ${chips}</span></div></div>`;
  }).join('');
  const cards = acts.map(a => {
    const c = a.counts || {};
    const recs = Object.entries(_PROMO_REC).map(([k, [lab, color]]) => `<span class="badge me-1" style="background:transparent;border:1px solid ${color};color:${color}">${lab}: ${c[k] || 0}</span>`).join('');
    return `<tr style="cursor:pointer" onclick="openPromo('${a.mp}','${a.id}')"><td class="text-start"><b>${esc(a.title)}</b><div class="small text-secondary">${a.mp === 'OZON' ? 'Ozon' : 'WB'} · ${esc(a.type)}</div></td>
      <td style="white-space:nowrap">${_pd(a.start)} — ${_pd(a.end)}<div class="small">${status(a)}</div></td>
      <td class="small">${(a.auto_add_dates || []).length ? `<span style="color:var(--warn-c)">автодобавление ${esc(a.auto_add_dates.map(x => _pd(x.slice(0, 10)) + ' ' + x.slice(11, 16)).join(', '))}</span>` : '—'}</td>
      <td>${fmt(a.participating)} / ${fmt(a.candidates)}</td>
      <td style="white-space:nowrap">${_promoDrrCell(a.promo_drr, a.ad_drr_same)}</td><td class="text-start">${recs}</td></tr>`;
  }).join('');
  const autoWarn = d.ozon_auto_add_on ? `<div class="alert alert-warning py-2 small">На Ozon у <b>${fmt(d.ozon_auto_add_on)}</b> товаров включено <b>автодобавление в акции</b>: Ozon сам добавляет их в акции в даты автодобавления (колонка ниже). Если товар не должен идти со скидкой — уберите его из акции до этой даты или отключите автодобавление в карточке товара.</div>` : '';
  wrap.innerHTML = `${(d.errors || []).length ? `<div class="alert alert-warning py-2 small">${esc(d.errors.join('; '))}</div>` : ''}${autoWarn}
    <div class="mb-3" style="background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:12px 14px">
      <div class="fw-bold mb-2">Ближайшие 6 недель <span class="text-secondary small fw-normal">— нажмите на акцию, чтобы увидеть товары и рекомендации</span></div>
      ${acts.length ? `<div class="promo-gantt-scroll"><div class="promo-gantt">${scale + rows}</div></div>` : '<div class="text-secondary">Активных и будущих акций нет</div>'}</div>
    <div class="mb-3" style="background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:12px 14px">
      <div class="table-responsive"><table class="table table-sm mb-0 align-middle" style="font-size:.85rem"><thead><tr class="text-secondary small">
      <th class="text-start">Акция</th><th>Даты</th><th>Дедлайн</th><th>Участвуют / можно</th><th title="Скидка для входа в акцию как рекламный расход: скидка ÷ исходная цена. Рядом — ДРР рекламы этих же товаров">ДРР акции / рекламы</th><th class="text-start">Рекомендации по товарам</th></tr></thead><tbody>${cards}</tbody></table></div>
      <div class="small text-secondary mt-2">ДРР акции — скидка для входа в акцию, посчитанная как рекламный расход: скидка в ₽ ÷ исходная цена (средневзвешенно по продажам товаров с остатком). Рядом — ДРР рекламы Ozon по этим же товарам за 28 дней${d.ozon_ads && d.ozon_ads.drr != null ? `; по всему кабинету — ${d.ozon_ads.drr}%` : ''}. Зелёный — акция дешевле рекламы.</div></div>
    <div id="promoDetail"></div>`;
  if (_promoOpen) renderPromoDetail();
}

async function openPromo(mp, id) {
  _promoOpen = { mp, id }; _promoItems = null; _promoRec = ''; _promoBrand = '';
  renderPromo();
  const box = document.getElementById('promoDetail');
  box.innerHTML = '<div class="text-center text-secondary py-3"><span class="spinner-border me-2"></span>Загружаю товары…</div>';
  try { _promoItems = await fetchJSON(`/api/promo/action?mp=${mp}&id=${id}`, 60000); renderPromoDetail(); box.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  catch (e) { box.innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`; }
}
function setPromoRec(k) { _promoRec = _promoRec === k ? '' : k; renderPromoDetail(); }
function setPromoBrand(b) { _promoBrand = b; renderPromoDetail(); }

function renderPromoDetail() {
  const box = document.getElementById('promoDetail');
  const a = _promoItems; if (!box || !a || !a.items) return;
  const brands = [...new Set(a.items.map(i => i.brand).filter(Boolean))].sort();
  let items = a.items.filter(i => (!_promoRec || i.rec === _promoRec) && (!_promoBrand || i.brand === _promoBrand));
  const order = { yes: 0, clear: 1, maybe: 2, no: 3 };
  items = items.sort((x, y) => (order[x.rec] - order[y.rec]) || ((y.stock || 0) - (x.stock || 0))).slice(0, 500);
  const recBtns = Object.entries(_PROMO_REC).map(([k, [lab, color]]) => {
    const n = a.items.filter(i => i.rec === k && (!_promoBrand || i.brand === _promoBrand)).length;
    return `<button class="btn btn-sm" style="border:1px solid ${color};color:${_promoRec === k ? '#fff' : color};background:${_promoRec === k ? color : 'transparent'}" onclick="setPromoRec('${k}')">${lab} · ${n}</button>`;
  }).join('');
  const brandSel = brands.length > 1 ? `<select class="form-select form-select-sm" style="width:auto" onchange="setPromoBrand(this.value)"><option value="">Все бренды</option>${brands.map(b => `<option ${b === _promoBrand ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select>` : '';
  const pill = i => { const [lab, color] = _PROMO_REC[i.rec]; return `<b style="color:${color}">${lab}</b><div class="small text-secondary">${esc(i.why)}</div>`; };
  box.innerHTML = `<div style="background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:12px 14px">
    <div class="d-flex flex-wrap gap-2 align-items-center mb-2"><div class="fw-bold me-2">${a.mp === 'OZON' ? 'Ozon' : 'WB'} · ${esc(a.title)} <span class="text-secondary fw-normal small">${_pd(a.start)} — ${_pd(a.end)}</span></div>
      ${recBtns}${brandSel}
      <a class="btn btn-sm btn-success ms-auto" href="${API}/api/promo/export.xlsx?mp=${a.mp}&id=${a.id}"><i class="bi bi-file-earmark-excel"></i> Excel для клиента</a></div>
    ${a.note ? `<div class="alert alert-info py-2 small">${esc(a.note)}</div>` : ''}
    ${a.promo_drr != null ? `<div class="d-flex flex-wrap gap-3 mb-2 p-2" style="border:1px solid var(--border);border-radius:10px">
      <div><div class="small text-secondary">ДРР акции</div><div style="font-size:1.25rem;font-weight:700">${_promoDrrCell(a.promo_drr, a.ad_drr_same)}</div></div>
      <div><div class="small text-secondary">с учётом комиссии</div><div style="font-size:1.25rem;font-weight:700">${a.promo_drr_net != null ? a.promo_drr_net + '%' : '—'}</div></div>
      <div><div class="small text-secondary">ДРР рекламы этих товаров</div><div style="font-size:1.25rem;font-weight:700">${a.ad_drr_same != null ? a.ad_drr_same + '%' : '—'}</div></div>
      <div><div class="small text-secondary">ДРР рекламы кабинета</div><div style="font-size:1.25rem;font-weight:700">${a.ads_total && a.ads_total.drr != null ? a.ads_total.drr + '%' : '—'}</div></div>
      <div><div class="small text-secondary">Скидка обойдётся в день</div><div style="font-size:1.25rem;font-weight:700">${a.promo_cost_day != null ? fmtRub(a.promo_cost_day) : '—'}</div><div class="small text-secondary">при нынешнем темпе продаж</div></div>
      <div class="small text-secondary" style="max-width:420px">Скидка для входа в акцию считается как рекламный расход: скидка в ₽ ÷ исходная цена. Например, цена 1000 ₽, скидка 100 ₽ → ДРР 10%. С учётом комиссии — дешевле: с меньшей цены Ozon берёт меньше комиссии.</div></div>` : ''}
    ${a.description ? `<div class="small text-secondary mb-2" style="max-width:1100px">${esc(a.description)}</div>` : ''}
    ${(a.advantages || []).length ? `<div class="small mb-2">Что даёт: ${esc(a.advantages.join(' · '))}</div>` : ''}
    <div class="table-responsive" style="max-height:640px"><table class="table table-sm mb-0 align-middle" style="font-size:.82rem"><thead style="position:sticky;top:0;background:var(--surface-2)"><tr class="text-secondary small">
      <th class="text-start">Товар</th><th class="text-start">Рекомендация</th><th>Цена</th><th>В акции</th><th>Скидка</th><th>Остаток</th><th>Продаж/день</th><th>Запас, дн.</th><th>Себест.</th><th>К выплате</th><th>Прибыль/шт</th><th>Маржа</th><th>Скидка, ₽</th><th>ДРР акции</th><th>ДРР рекламы</th><th>Уже участвует</th></tr></thead>
      <tbody>${items.map(i => `<tr><td class="text-start" style="max-width:320px"><span class="text-secondary">${esc(i.art)}</span> ${esc(i.name)}<div class="small text-secondary">${esc(i.brand)}${i.auto_add ? ' · <span style="color:var(--warn-c)">автодобавление вкл.</span>' : ''}</div></td>
        <td class="text-start" style="max-width:260px">${pill(i)}</td><td>${fmtRub(i.price)}</td><td>${i.action_price ? fmtRub(i.action_price) : '—'}</td>
        <td>${i.discount != null ? i.discount + '%' : '—'}</td><td>${fmt(i.stock)}</td><td>${i.per_day ?? 0}</td><td>${i.stock_days == null ? '—' : i.stock_days >= 999 ? '∞' : i.stock_days}</td>
        <td>${i.cost ? fmtRub(i.cost) : '—'}</td><td>${i.payout != null ? fmtRub(i.payout) : '—'}</td>
        <td>${i.profit != null ? `<b style="color:${i.profit < 0 ? 'var(--neg)' : 'var(--pos)'}">${fmtRub(i.profit)}</b>` : '—'}</td><td>${i.margin != null ? i.margin + '%' : '—'}</td>
        <td>${i.discount_rub != null ? fmtRub(i.discount_rub) : '—'}</td>
        <td>${_promoDrrCell(i.promo_drr, i.ad_drr).split(' <span')[0]}${i.promo_drr_net != null ? `<div class="small text-secondary">с комис. ${i.promo_drr_net}%</div>` : ''}</td>
        <td>${i.ad_drr != null ? i.ad_drr + '%' : '<span class="text-secondary small">нет рекламы</span>'}${i.vs_ad && i.ad_drr != null ? `<div class="small" style="color:${i.vs_ad.startsWith('дешевле') ? 'var(--pos)' : 'var(--neg)'}">${esc(i.vs_ad)}</div>` : ''}</td>
        <td>${i.in_action ? '✓' : ''}</td></tr>`).join('') || '<tr><td colspan="16" class="text-secondary">Нет товаров по фильтру</td></tr>'}</tbody></table></div>
    <div class="small text-secondary mt-2">Себестоимость — из загруженной в дашборд или из карточки Ozon (поле «себестоимость»). Без неё прибыль и маржа не считаются, рекомендация строится по остатку, скорости продаж и глубине скидки. «К выплате» — цена в акции минус комиссия Ozon FBO, логистика и эквайринг.</div></div>`;
}


// ══ Карточки WB → Ozon: фото и описание ════════════════════════════════════
let _cs = null, _csSel = new Set(), _csOnlyDiff = true, _csOpen = null, _csBusy = false;

async function loadCardSync(refresh) {
  const wrap = document.getElementById('csWrap');
  if (!wrap) return;
  try {
    const d = await fetchJSON('/api/cardsync/compare' + (refresh ? '?refresh=true' : ''), 90000);
    if (!d.rows) {
      wrap.innerHTML = `<div class="text-center text-secondary py-4"><span class="spinner-border spinner-border-sm"></span> Собираю и сравниваю карточки: ${d.progress || ''}${d.error ? '<br><span class="text-danger">' + d.error + '</span>' : ''}</div>`;
      setTimeout(() => { if (currentTab === 'cardsync') loadCardSync(); }, 5000);
      return;
    }
    _cs = d;
    renderCardSync();
    if (d.building) setTimeout(() => { if (currentTab === 'cardsync') loadCardSync(); }, 8000);
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger">Ошибка: ${e.message}</div>`;
  }
}

function _csRowDiff(r) { return r.photos.status !== 'same' || !r.desc_same; }

function _csStrip(urls, marks, color) {
  return urls.map((u, i) => `<img src="${u}" loading="lazy" referrerpolicy="no-referrer" style="width:30px;height:40px;object-fit:cover;border-radius:3px;margin:1px;border:2px solid ${marks && marks[i] ? color : 'transparent'}" title="фото ${i + 1}">`).join('');
}

function renderCardSync() {
  const d = _cs, wrap = document.getElementById('csWrap');
  if (!d || !wrap) return;
  const rows = d.rows || [];
  const nPh = rows.filter(r => r.photos.status !== 'same').length;
  const nDs = rows.filter(r => !r.desc_same).length;
  document.getElementById('csInfo').textContent = `сравнено ${d.built}${d.building ? ' · обновляю…' : ''}`;
  const auto = d.auto || {};
  const shown = rows.filter(r => !_csOnlyDiff || _csRowDiff(r));
  const phBadge = p => p.status === 'same' ? '<span class="badge bg-success">совпадают</span>'
    : p.status === 'order' ? '<span class="badge bg-warning text-dark">другой порядок</span>'
    : `<span class="badge bg-danger">на Ozon нет ${p.missing}${p.extra ? ', лишних ' + p.extra : ''}</span>`;
  let h = `<div class="d-flex flex-wrap gap-3 align-items-center mb-3">
    <span>Пар карточек: <b>${rows.length}</b></span>
    <span>фото отличаются: <b class="${nPh ? 'text-danger' : ''}">${nPh}</b></span>
    <span>описание отличается: <b class="${nDs ? 'text-danger' : ''}">${nDs}</b></span>
    <label class="form-check-label small"><input type="checkbox" class="form-check-input me-1" ${_csOnlyDiff ? 'checked' : ''} onchange="_csOnlyDiff=this.checked;renderCardSync()">только с отличиями</label>
    <div class="form-check form-switch ms-auto mb-0" title="Раз в 6 часов: изменения карточек WB переносятся на Ozon. При включении текущее состояние WB считается исходным.">
      <input class="form-check-input" type="checkbox" id="csAuto" ${auto.on ? 'checked' : ''} onchange="csSetAuto(this.checked)">
      <label class="form-check-label small" for="csAuto">Автосинхронизация${auto.on ? ' с ' + auto.since : ''}</label>
    </div></div>
  <div class="d-flex flex-wrap gap-2 mb-2">
    <button class="btn btn-sm btn-outline-secondary" onclick="csSelect('diff')">Выбрать все с отличиями</button>
    <button class="btn btn-sm btn-outline-secondary" onclick="csSelect('none')">Снять выбор</button>
    <span class="small text-secondary align-self-center">выбрано: <b id="csSelN">${_csSel.size}</b></span>
    <button class="btn btn-sm btn-primary ms-auto" onclick="csApply(['photos'])" ${_csBusy ? 'disabled' : ''}>Перенести фото</button>
    <button class="btn btn-sm btn-primary" onclick="csApply(['desc'])" ${_csBusy ? 'disabled' : ''}>Перенести описание</button>
    <button class="btn btn-sm btn-success" onclick="csApply(['photos','desc'])" ${_csBusy ? 'disabled' : ''}>Фото и описание</button>
  </div>
  <div id="csResult"></div>
  <div class="table-responsive"><table class="table table-sm align-middle">
  <thead><tr><th></th><th>Артикул</th><th>Фото WB <span class="text-secondary small">(красная рамка — нет на Ozon)</span><br>Фото Ozon <span class="text-secondary small">(серая — нет на WB)</span></th><th>Фото</th><th>Описание</th><th>Перенос</th></tr></thead><tbody>`;
  for (const r of shown) {
    const p = r.photos;
    const wbMiss = (p.match || []).map(m => m == null);
    const used = new Set((p.match || []).filter(m => m != null));
    const ozExtra = r.oz_photos.map((_, j) => !used.has(j));
    const last = r.last ? `${r.last.at}<br><span class="text-secondary small">${r.last.what || ''}</span>` : '<span class="text-secondary">—</span>';
    h += `<tr>
      <td><input type="checkbox" class="form-check-input" ${_csSel.has(r.art) ? 'checked' : ''} onchange="csToggle('${r.art}',this.checked)"></td>
      <td><b>${r.art}</b><div class="small text-secondary" style="max-width:220px">${r.name_oz || r.title_wb}</div></td>
      <td><div>${_csStrip(r.wb_photos, wbMiss, '#dc2626')}</div><div>${_csStrip(r.oz_photos, ozExtra, '#9ca3af')}</div></td>
      <td>${phBadge(p)}<div class="small text-secondary">WB ${r.wb_photos.length} · Ozon ${r.oz_photos.length}</div></td>
      <td>${r.desc_same ? '<span class="badge bg-success">совпадает</span>' : `<span class="badge bg-danger">отличается</span> <a href="#" class="small" onclick="_csOpen=_csOpen==='${r.art}'?null:'${r.art}';renderCardSync();return false">сравнить</a>`}</td>
      <td class="small">${last}</td></tr>`;
    if (_csOpen === r.art) {
      const esc = t => (t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
      h += `<tr><td></td><td colspan="5"><div class="row g-2">
        <div class="col-md-6"><div class="small fw-bold">WB (${(r.desc_wb || '').length} симв.)</div><div class="small border rounded p-2" style="white-space:pre-wrap;max-height:260px;overflow:auto">${esc(r.desc_wb)}</div></div>
        <div class="col-md-6"><div class="small fw-bold">Ozon (${(r.desc_oz || '').length} симв.)</div><div class="small border rounded p-2" style="white-space:pre-wrap;max-height:260px;overflow:auto">${esc(r.desc_oz)}</div></div>
      </div></td></tr>`;
    }
  }
  h += '</tbody></table></div>';
  if ((d.only_wb || []).length || (d.only_oz || []).length)
    h += `<div class="small text-secondary">Нет пары (не переносятся): только на WB — ${(d.only_wb || []).join(', ') || '—'}; только на Ozon — ${(d.only_oz || []).join(', ') || '—'}.</div>`;
  wrap.innerHTML = h;
}

function csToggle(art, on) { on ? _csSel.add(art) : _csSel.delete(art); const n = document.getElementById('csSelN'); if (n) n.textContent = _csSel.size; }
function csSelect(mode) {
  _csSel = new Set(mode === 'diff' ? (_cs.rows || []).filter(_csRowDiff).map(r => r.art) : []);
  renderCardSync();
}

async function _csPost(path, body) {
  const r = await fetch(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {}
  if (!r.ok) throw new Error(j.detail || r.status);
  return j;
}

async function csApply(what) {
  if (!_csSel.size) { alert('Выберите товары галочками'); return; }
  const arts = [..._csSel];
  const txt = (what.includes('photos') ? 'Фото на Ozon будут ЗАМЕНЕНЫ фото с WB (все, в том же порядке). ' : '')
    + (what.includes('desc') ? 'Описание на Ozon будет заменено описанием с WB. ' : '');
  if (!confirm(`${txt}\nТоваров: ${arts.length} (${arts.slice(0, 8).join(', ')}${arts.length > 8 ? '…' : ''}).\nOzon может отправить карточки на короткую проверку. Продолжить?`)) return;
  _csBusy = true; renderCardSync();
  const box = () => document.getElementById('csResult');
  box().innerHTML = '<div class="alert alert-info py-2 small"><span class="spinner-border spinner-border-sm"></span> Отправляю в Ozon…</div>';
  try {
    await _csPost('/api/cardsync/apply', { arts, what });
    let d = null;
    for (let i = 0; i < 400; i++) {            // фото идут пачками, до ~30 мин
      await new Promise(r => setTimeout(r, 4000));
      const j = await fetchJSON('/api/cardsync/job', 30000);
      if (j.running) { box().innerHTML = `<div class="alert alert-info py-2 small"><span class="spinner-border spinner-border-sm"></span> ${j.progress || 'идёт перенос…'} <span class="text-secondary">(можно уйти со страницы — перенос продолжится)</span></div>`; continue; }
      if (j.error) throw new Error(j.error);
      d = j; break;
    }
    if (!d || !d.results) throw new Error('перенос ещё идёт — обновите страницу позже');
    const tids = [...new Set(d.results.flatMap(x => x.tasks || []))];
    box().innerHTML = `<div class="alert alert-success py-2 small"><b>Отправлено в Ozon.</b> Ozon обрабатывает задачи 1–5 минут, фото публикует до 15–30 минут — потом нажмите «Сравнить заново».` +
      (tids.length ? ` <button class="btn btn-sm btn-outline-success ms-2" onclick="csTasks('${tids.join(',')}')">Проверить статус в Ozon</button>` : '') + '<br>' +
      d.results.map(x => `${x.art}: ${x.photos ? 'фото — ' + x.photos : ''}${x.photos && x.desc ? '; ' : ''}${x.desc ? 'описание — ' + x.desc : ''}`).join('<br>') +
      '<div id="csTaskBox" class="mt-2"></div></div>';
    _csSel = new Set();
  } catch (e) {
    box().innerHTML = `<div class="alert alert-danger py-2 small">Ошибка: ${e.message}</div>`;
  }
  _csBusy = false;
  const keep = box().innerHTML; renderCardSync(); box().innerHTML = keep;
}

async function csSetAuto(on) {
  if (on && !confirm('Включить автосинхронизацию?\nТекущие карточки WB считаются исходными — на Ozon будут переноситься только их будущие изменения (фото и описание), проверка раз в 6 часов. Уже существующие отличия перенесите кнопками.')) { renderCardSync(); return; }
  try { const st = await _csPost('/api/cardsync/auto', { on }); _cs.auto = st; } catch (e) { alert('Ошибка: ' + e.message); }
  renderCardSync();
}

async function csTasks(ids) {
  const el = document.getElementById('csTaskBox');
  if (!el) return;
  el.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Спрашиваю Ozon…';
  try {
    const d = await fetchJSON('/api/cardsync/tasks?ids=' + ids, 60000);
    const items = d.items || [];
    const bad = items.filter(i => i.status !== 'imported' || (i.errors || []).some(e => e.level === 'error'));
    const warn = items.filter(i => i.status === 'imported' && (i.errors || []).length && !bad.includes(i));
    const line = i => `<b>${i.offer_id}</b> — ${i.status}${(i.errors || []).map(e => `<br><span class="${e.level === 'error' ? 'text-danger' : 'text-secondary'}">• ${e.attr ? e.attr + ': ' : ''}${e.text}</span>`).join('')}`;
    el.innerHTML = `<div>Принято без замечаний: <b>${items.length - bad.length - warn.length}</b> из ${items.length}${items.length ? '' : ' (задачи ещё обрабатываются — проверьте через минуту)'}</div>` +
      (bad.length ? `<div class="mt-1 text-danger fw-bold">Ошибки модерации:</div>${bad.map(line).join('<br>')}` : '') +
      (warn.length ? `<div class="mt-1 fw-bold">Предупреждения:</div>${warn.map(line).join('<br>')}` : '');
  } catch (e) { el.innerHTML = `<span class="text-danger">Ошибка: ${e.message}</span>`; }
}


// ══ План роста Ozon: точка старта → цели → факт ══════════════════════════════
let _gr = null, _grGroup = '';

async function loadGrowth(refresh) {
  const wrap = document.getElementById('grWrap');
  if (!wrap) return;
  try {
    const d = await fetchJSON('/api/growth/state' + (refresh ? '?refresh=true' : ''), 90000);
    if (!d.series) {
      wrap.innerHTML = `<div class="text-center text-secondary py-4"><span class="spinner-border spinner-border-sm"></span> Собираю факт: ${d.progress || ''}${d.error ? '<br><span class="text-danger">' + d.error + '</span>' : ''}</div>`;
      setTimeout(() => { if (currentTab === 'growth') loadGrowth(); }, 6000);
      return;
    }
    _gr = d; renderGrowth();
    if (d.building) setTimeout(() => { if (currentTab === 'growth') loadGrowth(); }, 10000);
    else { clearTimeout(window._grTimer); window._grTimer = setTimeout(() => { if (currentTab === 'growth') loadGrowth(); }, 15 * 60e3); }
  } catch (e) { wrap.innerHTML = `<div class="alert alert-danger">Ошибка: ${e.message}</div>`; }
}

// статус метрики: up — больше лучше, down — меньше лучше
function _grStatus(now, start, target, good) {
  if (now == null) return { cls: '', txt: 'нет данных', p: 0 };
  const better = (a, b) => good === 'up' ? a >= b : a <= b;
  const span = target - start;
  let p = span ? (now - start) / span : (better(now, target) ? 1 : 0);
  p = Math.max(0, Math.min(1, p));
  if (better(now, target)) return { cls: 'gr-ok', txt: 'в цели', p: 1 };
  if (start != null && better(now, start)) return { cls: 'gr-mid', txt: 'движемся', p };
  return { cls: 'gr-bad', txt: 'хуже старта', p: 0 };
}

function _grGoal(title, now, start, target, unit, good, extra) {
  const f = v => v == null ? '—' : (unit === '₽' ? fmt(v) + ' ₽' : v + '%');
  const st = _grStatus(now, start, target, good);
  const col = st.cls === 'gr-ok' ? 'var(--pos)' : st.cls === 'gr-mid' ? 'var(--warn-c)' : 'var(--neg)';
  return `<div class="gr-goal">
    <div class="t"><span>${title}</span><span class="gr-pill ${st.cls}">${st.txt}</span></div>
    <div class="v ${st.cls}">${f(now)}${extra ? ` <small>${extra}</small>` : ''}</div>
    <div class="gr-bar"><i style="width:${Math.round(st.p * 100)}%;background:${col}"></i></div>
    <div class="s"><span>старт ${f(start)}</span><span>цель <b>${f(target)}</b></span></div></div>`;
}

const _grOpen = new Set();
// «10.2026» → «октябрь» / «октября» (gen) / «октябрю» (dat) / «октябре» (loc)
function _grMonth(lbl, form) {
  const m = +String(lbl || '').slice(0, 2);
  const N = { nom: ['январь','февраль','март','апрель','май','июнь','июль','август','сентябрь','октябрь','ноябрь','декабрь'],
    gen: ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'],
    dat: ['январю','февралю','марту','апрелю','маю','июню','июлю','августу','сентябрю','октябрю','ноябрю','декабрю'],
    loc: ['январе','феврале','марте','апреле','мае','июне','июле','августе','сентябре','октябре','ноябре','декабре'] };
  return m ? N[form || 'nom'][m - 1] : 'прошлый месяц';
}
function _grToggle(g) { _grOpen.has(g) ? _grOpen.delete(g) : _grOpen.add(g); renderGrowth(); }

function renderGrowth() {
  const d = _gr, wrap = document.getElementById('grWrap');
  if (!d || !wrap) return;
  const b = d.base, k = b.kpi, t = b.targets;
  const n = d.kpi_now || { ...(d.current_week || {}), plan: (d.current_week || {}).plan };
  const dd = s => s ? s.slice(8, 10) + '.' + s.slice(5, 7) : '';
  const totalDays = Math.round((new Date(b.horizon_end) - new Date(b.start)) / 864e5) + 1;
  document.getElementById('grInfo').textContent = `данные ${d.built}${d.building ? ' · обновляю…' : ''}`;
  const wkStart = n.revenue_base || Math.round(k.revenue_month / 30 * 7);
  const wkFinal = Math.round(wkStart * t.revenue_x);
  const pctCls = (v, lim, inv) => v == null ? '' : (inv ? v <= lim : v >= lim) ? 'gr-ok' : 'gr-bad';
  const pct = (v, lim, inv) => v == null ? '<span class="text-secondary">—</span>' : `<span class="${pctCls(v, lim, inv)}">${v}%</span>`;
  const dlt = (a, b0) => { if (!b0) return ''; const x = Math.round((a / b0 - 1) * 100); return `<span class="gr-d ${x >= 0 ? 'gr-ok' : 'gr-bad'}">${x > 0 ? '+' : ''}${x}%</span>`; };

  let h = `<div class="gr-head">
    <span>Старт <b>${dd(b.start)}</b> → финиш <b>${dd(b.horizon_end)}</b>${n.days_since_start ? ` · день <b>${n.days_since_start}</b> из ${totalDays}` : ''}</span>
    <span>Цель: оборот ×${t.revenue_x}, к выводу ≥${t.payout}%, маржа ≥${t.margin}%</span>
    <span>После старта: <b>${dd(n.from)}–${dd(n.to)}</b> (${n.partial ? 'сегодня, неполный день' : n.days + ' полн. дн.'}) · база — <b>${_grMonth((d.mom || {}).prev_month_label)}</b></span></div>`;

  // 0. Внутри дня: накопительно к текущему часу против вчера и обычного дня до старта
  const iz = d.intraday, dl = d.daily || [];
  if (iz) {
    const [qt, qy, qb] = iz.to_hour.orders, [rt, ry, rb] = iz.to_hour.revenue;
    const vs = (a, b2, lbl, rub) => `<div class="s"><span>${lbl}</span><span>${rub ? fmt(Math.round(b2)) + ' ₽' : Math.round(b2 * 10) / 10}${dlt(a, b2)}</span></div>`;
    const planDay = iz.plan_day, pp = planDay ? Math.round(rt / planDay * 100) : null;
    const mm = d.mom || {}, pv = mm.prev || {}, af = mm.after || {};
    const bl = 'обычный день ' + _grMonth(mm.prev_month_label, 'gen');
    h += `<div class="gr-sec">Сегодня, ${dd(iz.today)} · данные на ${iz.now} МСК</div>
    <div class="gr-goals">
      <div class="gr-goal"><div class="t"><span>Заказы с начала дня</span></div><div class="v">${Math.round(qt)} <small>шт</small></div>
        ${vs(qt, qy, 'вчера к этому часу')}${vs(qt, qb, bl + ' к этому часу')}</div>
      <div class="gr-goal"><div class="t"><span>Выручка с начала дня</span></div><div class="v">${fmt(Math.round(rt))} <small>₽</small></div>
        ${vs(rt, ry, 'вчера к этому часу', 1)}${vs(rt, rb, bl + ' к этому часу', 1)}</div>
      <div class="gr-goal"><div class="t"><span>План дня</span>${pp != null ? `<span class="gr-pill ${pp >= 100 ? 'gr-ok' : 'gr-mid'}">${pp}%</span>` : ''}</div>
        <div class="v">${planDay ? fmt(planDay) + ' <small>₽</small>' : '—'}</div>
        <div class="gr-bar"><i style="width:${Math.min(100, pp || 0)}%;background:${(pp || 0) >= 100 ? 'var(--pos)' : 'var(--warn-c)'}"></i></div>
        <div class="s"><span>средний день ${_grMonth(mm.prev_month_label, 'gen')}</span><span>${fmt(pv.revenue_day || 0)} ₽</span></div></div>
      <div class="gr-goal"><div class="t"><span>После старта ${dd(b.start)} · ${af.partial ? 'неполный день' : af.days + ' полн. дн.'}</span></div>
        <div class="v">${af.orders_day ?? '—'} <small>заказов/день</small></div>
        <div class="s"><span>${_grMonth(mm.prev_month_label)}, в день</span><span>${pv.orders_day ?? '—'}${dlt(af.orders_day, pv.orders_day)}</span></div>
        <div class="s"><span>выручка/день</span><span>${fmt(af.revenue_day || 0)} ₽${dlt(af.revenue_day, pv.revenue_day)}</span></div>
        <div class="s"><span>ДРР ${_grMonth(mm.prev_month_label)} → после</span><span>${pv.drr ?? '—'}% → ${af.drr ?? '—'}%</span></div></div>
    </div>
    <div class="gr-charts mt-2">
      <div class="gr-card"><h6>Выручка по часам, накопительно</h6><div class="note">сегодня — сплошная, вчера — пунктир, обычный день ${_grMonth(mm.prev_month_label, 'gen')} — серая (медиана по дням)</div><div style="height:220px"><canvas id="grChartDay"></canvas></div></div>
      <div class="gr-card" style="padding:4px 6px"><table class="gr-tbl"><thead><tr><th>Группа</th><th>Сегодня</th><th>Вчера</th><th>${_grMonth(mm.prev_month_label)}</th><th>К ${_grMonth(mm.prev_month_label, 'dat')}</th></tr></thead><tbody>` +
      iz.groups.map(g => `<tr><td>${g.group}<div class="sub">в ${_grMonth(mm.prev_month_label, 'loc')} за весь день ~${g.base_full_day}</div></td><td><b>${g.today}</b></td><td>${g.yesterday}</td><td>${g.base}</td><td>${g.base ? dlt(g.today, g.base) : ''}</td></tr>`).join('') +
      `</tbody></table><div class="note" style="padding:4px 8px">заказы, шт — с начала дня до ${iz.now}</div></div>
    </div>`;
  }

  // 1. Месяц к месяцу
  const mm2 = d.mom;
  if (mm2) {
    const P = mm2.prev, R = mm2.pre, A = mm2.after, M = mm2.mtd, mn = _grMonth(mm2.prev_month_label);
    const cell = (v, suf, cls) => v == null ? '<td class="text-secondary">—</td>' : `<td${cls ? ` class="${cls}"` : ''}>${typeof v === 'number' && suf === '₽' ? fmt(v) + ' ₽' : v + (suf || '')}</td>`;
    const row = (lbl, key, suf, good, tgt) => {
      const a = A[key], p0 = P[key];
      const better = a == null || p0 == null ? '' : (good === 'down' ? a <= p0 : a >= p0) ? 'gr-ok' : 'gr-bad';
      const dv = a == null || p0 == null ? '' : suf === '%' ? `<span class="gr-d ${better}">${a - p0 > 0 ? '+' : ''}${Math.round((a - p0) * 10) / 10} п.п.</span>` : dlt(a, p0);
      return `<tr><td>${lbl}</td>${cell(p0, suf)}${R ? cell(R[key], suf) : ''}<td><b>${a == null ? '—' : suf === '₽' ? fmt(a) + ' ₽' : a + (suf || '')}</b></td><td>${dv}</td>${cell(tgt, suf)}</tr>`; };
    h += `<div class="gr-sec">Месяц к месяцу</div>
    <div class="gr-charts"><div class="gr-card" style="padding:4px 6px"><table class="gr-tbl"><thead><tr><th></th><th>${mn}<br><span class="sub">весь месяц</span></th>${R ? `<th>${dd(R.from)}–${dd(R.to)}<br><span class="sub">до правок</span></th>` : ''}<th>После старта<br><span class="sub">${dd(A.from)}–${dd(A.to)}${A.partial ? ', неполный' : ''}</span></th><th>К ${_grMonth(mm2.prev_month_label, 'dat')}</th><th>Цель</th></tr></thead><tbody>
      ${row('Заказов в день', 'orders_day', '', 'up', null)}
      ${row('Выручка в день', 'revenue_day', '₽', 'up', n.plan)}
      ${row('ДРР', 'drr', '%', 'down', t.drr)}
      ${row('К выводу', 'payout', '%', 'up', t.payout)}
      ${row('Маржа', 'margin', '%', 'up', t.margin)}
      ${row('Локализация', 'local', '%', 'up', t.local)}
    </tbody></table>
    <div class="note" style="padding:6px 8px">Выручка за ${mn}: <b>${fmt(P.revenue)} ₽</b>. Ноябрь: с 1-го по вчера <b>${fmt((M || {}).revenue || 0)} ₽</b>, прогноз месяца при темпе после старта — <b>${fmt(mm2.forecast_month)} ₽</b>${dlt(mm2.forecast_month, P.revenue)}. Цель ×${t.revenue_x} к финишу — ${fmt(P.revenue * t.revenue_x)} ₽ в месяц.</div></div>
    <div class="gr-card" style="padding:4px 6px"><table class="gr-tbl"><thead><tr><th>Заказов в день</th><th>${mn}</th>${R ? '<th>до правок</th>' : ''}<th>После старта</th><th>К ${_grMonth(mm2.prev_month_label, 'dat')}</th></tr></thead><tbody>` +
      mm2.groups.map(g => `<tr><td>${g.group}</td><td>${g.prev}</td>${R ? `<td>${g.pre ?? '—'}</td>` : ''}<td><b>${g.after}</b></td><td>${dlt(g.after, g.prev)}</td></tr>`).join('') +
    `</tbody></table></div></div>`;
  }

  // 2. Что требует внимания
  const al = d.rows.filter(r => r.flags.length);
  h += `<div class="gr-sec">Требует внимания</div>` + (al.length
    ? `<div class="gr-alerts">${al.map(r => `<div><b>${r.art}</b> <span class="text-secondary">${esc(r.name || '')}</span> — ${r.flags.join('; ')}</div>`).join('')}</div>`
    : `<div class="gr-alerts ok">Всё в норме: просадок заказов, цен ниже минимальной и низкого «к выводу» нет.</div>`);

  // 3. Дни с даты старта
  const dl2 = d.daily || [];
  h += `<div class="gr-sec">По дням с ${dd(b.start)}</div><div class="gr-card" style="padding:4px 6px"><div class="table-responsive"><table class="gr-tbl">
    <thead><tr><th>День</th><th>Заказы</th><th>Выручка</th><th>План дня</th><th>% плана</th><th>Реклама</th><th>ДРР</th><th>К выводу</th><th>Маржа</th></tr></thead><tbody>` +
    dl2.map((x, i) => { const pp2 = x.plan ? Math.round(x.revenue / x.plan * 100) : null;
      return `<tr><td>${dd(x.date)} <span class="sub">день ${i + 1}${x.partial ? ', идёт' : ''}</span></td><td>${x.orders}</td><td>${fmt(x.revenue)} ₽</td><td>${x.plan ? fmt(x.plan) + ' ₽' : '—'}</td>
        <td>${pp2 == null ? '—' : `<span class="${pp2 >= 100 ? 'gr-ok' : x.partial ? '' : 'gr-bad'}">${pp2}%</span>`}</td><td>${fmt(x.ad)} ₽</td><td>${pct(x.drr, t.drr, true)}</td><td>${pct(x.payout, t.payout)}</td><td>${pct(x.margin, t.margin)}</td></tr>`; }).join('') +
    `</tbody></table></div></div>`;

  // 4. Группы → товары
  h += `<div class="gr-sec">Группы товаров <span class="text-secondary" style="text-transform:none;letter-spacing:0;font-weight:400">— нажмите на группу, чтобы раскрыть товары</span></div>
  <div class="gr-card" style="padding:4px 6px"><div class="table-responsive"><table class="gr-tbl">
    <thead><tr><th>Группа / товар</th><th>Заказов в день<br>${_grMonth((d.mom || {}).prev_month_label)} → после старта</th><th>Выручка после старта</th><th>Реклама после старта</th><th>ДРР</th><th>К выводу</th><th>Маржа</th></tr></thead><tbody>`;
  for (const g of d.groups) {
    const open = _grOpen.has(g.group);
    h += `<tr class="g${open ? ' open' : ''}" onclick="_grToggle('${g.group}')">
      <td><span class="caret">▸</span>${g.group}${g.flags ? ` <span class="gr-chip bad">${g.flags} ⚠</span>` : ''}</td>
      <td>${g.orders_day_base} → <b>${g.orders_day_now}</b>${dlt(g.orders_day_now, g.orders_day_base)}</td>
      <td>${fmt(g.revenue_7d)} ₽</td><td>${g.ad_7d != null ? fmt(g.ad_7d) + ' ₽' : '—'}</td>
      <td>${pct(g.drr, t.drr, true)}</td><td>${pct(g.payout, t.payout)}</td><td>${pct(g.margin, t.margin)}</td></tr>`;
    if (!open) continue;
    for (const r of d.rows.filter(x => x.group === g.group)) {
      const drr = r.revenue_7d ? Math.round(r.ad_7d / r.revenue_7d * 1000) / 10 : null;
      const acts = r.actions || [];
      const info = [
        r.price_now ? `цена ${fmt(r.price_now)} ₽${r.price_base && r.price_base !== r.price_now ? ` (было ${fmt(r.price_base)})` : ''}` : '',
        r.marketing_price && r.marketing_price !== r.price_now ? `в акции ${fmt(r.marketing_price)} ₽` : '',
        r.bid != null ? `за заказ ${r.bid}%${r.bid_on === false ? ' (выкл)' : ''}` : 'за заказ — нет',
        r.pos_now != null || r.pos_base != null ? `позиция ${r.pos_base ?? '—'} → ${r.pos_now ?? '—'}` : '',
      ].filter(Boolean).join(' · ');
      h += `<tr class="sku"><td><b>${r.art}</b> ${esc(r.name || '')}
          <div class="sub">${info}</div>
          <div>${acts.length ? `<span class="gr-chip" title="${esc(acts.join('\n')).replace(/"/g, '&quot;')}">акции: ${acts.length}</span>` : ''}${r.auto_action ? '<span class="gr-chip">автоакции</span>' : ''}${r.flags.map(f => `<span class="gr-chip bad">${f}</span>`).join('')}</div></td>
        <td>${r.orders_day_base} → <b>${r.orders_day_now}</b>${dlt(r.orders_day_now, r.orders_day_base)}</td>
        <td>${fmt(r.revenue_7d)} ₽</td><td>${r.ad_7d ? fmt(r.ad_7d) + ' ₽' : '—'}</td>
        <td title="только «оплата за заказ»; клики учтены в строке группы">${pct(drr, t.drr, true)}</td>
        <td>${pct(r.payout, t.payout)}</td><td>${pct(r.margin, t.margin)}</td></tr>`;
    }
  }
  h += `</tbody></table></div></div>`;

  // 5. Кампании (свернуто)
  const camps = d.campaigns.slice().sort((a, b2) => (b2.spent_7d || 0) - (a.spent_7d || 0));
  const camSp = camps.reduce((s, c) => s + (c.spent_7d || 0), 0);
  h += `<details class="gr-more"><summary>Рекламные кампании · ${camps.length} шт. · ${fmt(camSp)} ₽ после старта</summary>
    <div class="gr-card mt-2" style="padding:4px 6px"><div class="table-responsive"><table class="gr-tbl">
    <thead><tr><th>Кампания</th><th>Статус</th><th>Бюджет в неделю</th><th>Расход после старта</th><th>Заказы</th><th>ДРР</th></tr></thead><tbody>` +
    camps.map(c => { const on = /RUNNING|ACTIVE/.test(c.state || '');
      return `<tr><td>${esc(c.title)}<div class="sub">${c.group || ''} · ${c.id}</div></td>
      <td><span class="gr-chip${on ? '' : ' bad'}">${on ? 'идёт' : (c.state || '').replace('CAMPAIGN_STATE_', '').toLowerCase()}</span></td>
      <td>${c.weekly_budget ? fmt(c.weekly_budget) + ' ₽' : '—'}</td><td>${fmt(c.spent_7d)} ₽</td><td>${c.orders_7d}</td><td>${pct(c.drr_7d, t.drr, true)}</td></tr>`; }).join('') +
    `</tbody></table></div></div></details>`;

  // 6. Журнал (свернуто)
  const jr = (d.journal || []).slice().reverse();
  h += `<details class="gr-more mb-4"><summary>Журнал действий · ${jr.length} записей</summary><div class="gr-jr">` +
    jr.map(j => `<div><span class="dt">${j.date}</span>${j.group ? `<span class="gr-chip">${j.group}</span>` : ''}${esc(j.text)}</div>`).join('') + '</div></details>';
  if (d.ads_error) h = `<div class="alert alert-danger py-2 mb-3"><b>Реклама не загрузилась</b> — ДРР, «к выводу» и маржа сейчас без учёта рекламы и завышены. ${esc(d.ads_error)}. Обновите страницу через пару минут.</div>` + h;
  wrap.innerHTML = h;
  // графики строим, только когда блок видим: на скрытом (ширина 0) Chart.js
  // запоминает нулевой размер и рисует столбцы кучкой у левого края
  if (!wrap.offsetWidth) { clearTimeout(window._grRetry); window._grRetry = setTimeout(() => { if (wrap.offsetWidth) _grCharts(d, iz); else renderGrowth(); }, 500); return; }
  _grCharts(d, iz);
}

function _grCharts(d, iz) {
  const b = d.base, t = b.targets;
  const dd = s => s ? s.slice(8, 10) + '.' + s.slice(5, 7) : '';

  // графики
  // по дням (если бэкенд старый — по неделям)
  const daily = (d.daily || []).slice(-35);
  const useD = daily.length > 0;
  const s = useD ? daily.map(x => ({ ...x, week: x.date, is_start: x.date === b.start, days: x.partial ? 0 : 7 })) : d.series;
  const startIdx = useD ? s.findIndex(x => x.after_start) : s.findIndex(x => x.is_start);
  if (useD) {                               // % — скользящие 7 дней, взвешенно по выручке
    s.forEach((x, i) => { const w = s.slice(Math.max(0, i - 6), i + 1).filter(y => !y.partial); const rv = w.reduce((a, y) => a + y.revenue, 0);
      const wsum = k2 => w.reduce((a, y) => a + (y[k2] || 0) * y.revenue / 100, 0);
      x.payout7 = rv ? Math.round(wsum('payout') / rv * 1000) / 10 : null; x.margin7 = rv ? Math.round(wsum('margin') / rv * 1000) / 10 : null;
      x.drr7 = rv ? Math.round(w.reduce((a, y) => a + y.ad, 0) / rv * 1000) / 10 : null; });
  }
  const lbl = s.map(x => dd(x.week) + (x.is_start ? ' ▶' : '') + (useD ? '' : (x.days < 7 ? ' *' : '')));
  const C = { pos: CHART_C.pos, neg: '#f87171', blue: '#38bdf8', vio: '#a78bfa', gold: 'rgba(201,168,76,.75)', pre: 'rgba(148,163,184,.35)' };
  const barCol = s.map((x, i) => i < startIdx ? C.pre : x.days < 7 ? 'rgba(201,168,76,.35)' : x.plan && x.revenue >= x.plan ? 'rgba(74,222,128,.7)' : C.gold);
  const base = { responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
    plugins: { legend: { position: 'bottom', labels: { color: CHART_C.legend, boxWidth: 12, usePointStyle: true } } } };
  if (charts.growth) { charts.growth.destroy(); charts.growth = null; }
  if (charts.growth2) { charts.growth2.destroy(); charts.growth2 = null; }
  if (document.getElementById('grChart')) {
  if (charts.growth) charts.growth.destroy();
  charts.growth = new Chart(document.getElementById('grChart'), {
    data: { labels: lbl, datasets: [
      { type: 'bar', label: 'Факт', data: s.map(x => x.revenue), backgroundColor: barCol, borderRadius: 4, order: 2 },
      { type: 'line', label: 'План', data: s.map(x => x.plan), borderColor: CHART_C.pos, backgroundColor: CHART_C.pos, borderDash: [6, 4], pointRadius: 3, borderWidth: 2, order: 1 },
    ] },
    options: { ...base, plugins: { ...base.plugins, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${c.raw == null ? '—' : fmt(c.raw) + ' ₽'}` } } },
      scales: { x: { ticks: { color: CHART_C.tick2 }, grid: { display: false } },
        y: { ticks: { color: CHART_C.tick, callback: v => v >= 1e6 ? (v / 1e6).toFixed(1) + ' млн' : Math.round(v / 1e3) + ' тыс' }, grid: { color: CHART_C.grid } } } },
  });
  if (charts.growth2) charts.growth2.destroy();
  const tgt = (v, col) => ({ type: 'line', label: '', data: s.map(() => v), borderColor: col, borderDash: [3, 4], borderWidth: 1, pointRadius: 0, pointHitRadius: 0 });
  charts.growth2 = new Chart(document.getElementById('grChart2'), {
    type: 'line',
    data: { labels: lbl, datasets: [
      { label: 'К выводу', data: s.map(x => useD ? x.payout7 : x.payout), borderColor: C.blue, backgroundColor: C.blue, pointRadius: 2, borderWidth: 2 },
      { label: 'Маржа', data: s.map(x => useD ? x.margin7 : x.margin), borderColor: C.vio, backgroundColor: C.vio, pointRadius: 2, borderWidth: 2 },
      { label: 'ДРР', data: s.map(x => useD ? x.drr7 : x.drr), borderColor: C.neg, backgroundColor: C.neg, pointRadius: 2, borderWidth: 2 },
      tgt(t.payout, C.blue), tgt(t.margin, C.vio), tgt(t.drr, C.neg),
    ] },
    options: { ...base, plugins: { legend: { ...base.plugins.legend, labels: { ...base.plugins.legend.labels, filter: i => !!i.text } },
        tooltip: { filter: i => !!i.dataset.label, callbacks: { label: c => `${c.dataset.label}: ${c.raw == null ? '—' : c.raw + '%'}` } } },
      scales: { x: { ticks: { color: CHART_C.tick2 }, grid: { display: false } },
        y: { ticks: { color: CHART_C.tick, callback: v => v + '%' }, grid: { color: CHART_C.grid } } } },
  });
  }
  // внутри дня
  if (charts.growthDay) charts.growthDay.destroy();
  if (iz && document.getElementById('grChartDay')) {
    const hrs = [...Array(24).keys()].map(x => String(x).padStart(2, '0') + ':00');
    charts.growthDay = new Chart(document.getElementById('grChartDay'), {
      type: 'line',
      data: { labels: hrs, datasets: [
        { label: 'Сегодня', data: iz.revenue.today.map((v, i) => i <= iz.hour ? v : null), borderColor: CHART_C.pos, backgroundColor: CHART_C.pos, borderWidth: 2.5, pointRadius: 0 },
        { label: 'Вчера', data: iz.revenue.yesterday, borderColor: C.blue, borderDash: [5, 4], borderWidth: 1.5, pointRadius: 0 },
        { label: 'Обычный день ' + _grMonth((d.mom || {}).prev_month_label, 'gen'), data: iz.revenue.base, borderColor: 'rgba(148,163,184,.8)', borderWidth: 1.5, pointRadius: 0 },
        ...(iz.plan_day ? [{ label: 'План дня', data: hrs.map(() => iz.plan_day), borderColor: CHART_C.pos, borderDash: [2, 4], borderWidth: 1, pointRadius: 0 }] : []),
      ] },
      options: { ...base, plugins: { ...base.plugins, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${c.raw == null ? '—' : fmt(c.raw) + ' ₽'}` } } },
        scales: { x: { ticks: { color: CHART_C.tick2, maxTicksLimit: 8 }, grid: { display: false } },
          y: { ticks: { color: CHART_C.tick, callback: v => Math.round(v / 1e3) + ' тыс' }, grid: { color: CHART_C.grid } } } },
    });
  }
}

// ── Рынок WB по запросам: исследования, которые собирает бот на ПК владельца ──
// (agent/wb_market.py --agent). Сводка по запросам, лидеры, активные компоненты.
let _mk = { jobs: [], cur: null, rep: null, q: null };

async function loadMarket() {
  const wrap = document.getElementById('mkWrap');
  try {
    const d = await fetchJSON('/api/market/jobs');
    _mk.jobs = d.jobs || [];
    const info = document.getElementById('mkInfo');
    info.innerHTML = d.agent_online
      ? '<span class="text-success">● бот на связи</span>'
      : `<span class="text-danger">● бот не на связи${d.agent_seen_sec != null ? ' (был ' + Math.round(d.agent_seen_sec / 60) + ' мин назад)' : ''}</span>`;
    if (!_mk.cur && _mk.jobs.length) _mk.cur = _mk.jobs[0].id;
    if (_mk.cur) _mk.rep = await fetchJSON('/api/market/job/' + _mk.cur);
    renderMarket();
    const j = _mk.jobs.find(x => x.id === _mk.cur);
    clearTimeout(window._mkTimer);
    if (j && j.status !== 'done') window._mkTimer = setTimeout(() => { if (currentTab === 'market') loadMarket(); }, 20000);
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`;
  }
}

async function mkPost(path, body, method = 'POST') {
  const r = await fetch(API + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.detail || r.status);
  return d;
}

async function mkCreate(preset) {
  try {
    let body;
    if (preset) body = { preset };
    else {
      const qs = document.getElementById('mkQueries').value.split('\n').map(s => s.trim()).filter(Boolean);
      body = { title: document.getElementById('mkTitle').value.trim(), queries: qs,
               expand: +document.getElementById('mkExpand').value, pages: +document.getElementById('mkPages').value };
    }
    const d = await mkPost('/api/market/job', body);
    _mk.cur = d.id; _mk.q = null;
    loadMarket();
  } catch (e) { alert('Не создалось: ' + e.message); }
}

async function mkRerun() {
  if (!confirm('Собрать все запросы заново? Повторный замер через 3+ дня даст оценку продаж по приросту отзывов.')) return;
  await mkPost(`/api/market/job/${_mk.cur}/rerun`); loadMarket();
}

async function mkDelete() {
  if (!confirm('Удалить исследование?')) return;
  await mkPost(`/api/market/job/${_mk.cur}`, null, 'DELETE'); _mk.cur = null; _mk.rep = null; loadMarket();
}

function mkPick(id) { _mk.cur = id; _mk.q = null; loadMarket(); }
function mkOpenQ(q) { _mk.q = _mk.q === q ? null : q; renderMarket(); }

function renderMarket() {
  const wrap = document.getElementById('mkWrap');
  const jobs = _mk.jobs, rep = _mk.rep;
  const opts = jobs.map(j => `<option value="${j.id}" ${j.id === _mk.cur ? 'selected' : ''}>${esc(j.title)} — ${j.done}/${j.total}${j.status === 'done' ? ' ✓' : ''} (${esc(j.created)})</option>`).join('');
  let h = `<div class="card mb-3"><div class="card-body py-2">
    <div class="d-flex flex-wrap gap-2 align-items-center">
      ${jobs.length ? `<select class="form-select form-select-sm" style="max-width:520px" onchange="mkPick(this.value)">${opts}</select>
        <button class="btn btn-sm btn-outline-secondary" onclick="mkRerun()">Пересобрать</button>
        <button class="btn btn-sm btn-outline-danger" onclick="mkDelete()">Удалить</button>` : '<span class="text-secondary">Исследований ещё нет.</span>'}
      <button class="btn btn-sm btn-primary ms-auto" onclick="mkCreate('hair')">Готовое: волосы — перхоть и выпадение</button>
      <button class="btn btn-sm btn-outline-primary" data-bs-toggle="collapse" data-bs-target="#mkNew">Своё исследование</button>
    </div>
    <div class="collapse mt-2" id="mkNew"><div class="row g-2">
      <div class="col-md-4"><input id="mkTitle" class="form-control form-control-sm" placeholder="Название (например: Сыворотки для лица)">
        <div class="d-flex gap-2 mt-2 small align-items-center">Подсказок WB на запрос
          <select id="mkExpand" class="form-select form-select-sm" style="width:70px"><option>0</option><option>2</option><option selected>3</option><option>5</option></select>
          Глубина <select id="mkPages" class="form-select form-select-sm" style="width:110px"><option value="1">100 шт.</option><option value="2">200 шт.</option></select></div>
        <button class="btn btn-sm btn-primary mt-2" onclick="mkCreate()">Запустить сбор</button></div>
      <div class="col-md-8"><textarea id="mkQueries" class="form-control form-control-sm" rows="5" placeholder="По одному запросу в строке"></textarea></div>
    </div></div>
  </div></div>`;
  if (!rep) { wrap.innerHTML = h; return; }
  const qs = rep.queries || [];
  const done = qs.filter(q => q.total != null || q.n);
  const job = rep.job || {};
  const pend = qs.length - qs.filter(q => q.status === 'done' || q.status === 'error').length;
  if (pend) h += `<div class="alert alert-info py-2 small">Собрано ${qs.length - pend} из ${qs.length} запросов. Бот берёт задания сам, страница обновляется каждые 20 секунд.${job.expand ? ' Подсказки WB добавляются в исследование по ходу сбора.' : ''}</div>`;

  // активные компоненты
  const ing = rep.ingredients || [];
  if (ing.length && rep.pool_cards) {
    const maxFb = Math.max(...ing.map(x => x.feedbacks), 1);
    h += `<div class="card mb-3"><div class="card-body">
      <h6 class="mb-1">Активные компоненты: что качает</h6>
      <div class="text-secondary small mb-2">По топ-100 категорийных запросов (${rep.category.map(esc).join(', ')}): ${fmt(rep.pool_cards)} уникальных карточек. Компонент ищется в названии товара. Отзывы ≈ накопленные продажи: доля отзывов показывает, сколько рынка забрали товары с этим компонентом.</div>
      <div class="table-responsive"><table class="table table-sm align-middle mb-0"><thead><tr class="small text-secondary">
        <th>Компонент</th><th class="text-end">Карточек в топе</th><th style="min-width:160px">Доля отзывов</th><th class="text-end">Отзывов</th>
        <th class="text-end">Цена, медиана</th><th class="text-end">Лучшее место</th><th>Лидер</th><th>Своя выдача (найдено товаров)</th><th class="text-end">В подсказках</th></tr></thead><tbody>`;
    ing.forEach(x => {
      const w = Math.round(x.feedbacks / maxFb * 100);
      h += `<tr><td><b>${esc(x.title)}</b></td><td class="text-end">${fmt(x.cards)}</td>
        <td><div class="d-flex align-items-center gap-2"><div class="progress flex-grow-1" style="height:8px"><div class="progress-bar" style="width:${w}%"></div></div><span class="small">${x.share}%</span></div></td>
        <td class="text-end">${fmt(x.feedbacks)}</td><td class="text-end">${x.price_med ? fmtRub(x.price_med) : '—'}</td>
        <td class="text-end">${x.best_pos || '—'}</td><td class="small">${esc(x.leader || '—')}</td>
        <td class="small">${(x.queries || []).map(q => `${esc(q.query)}: <b>${fmt(q.total)}</b>`).join('<br>') || '—'}</td>
        <td class="text-end">${x.in_hints || '—'}</td></tr>`;
    });
    h += `</tbody></table></div></div></div>`;
  }

  // запросы
  h += `<div class="card mb-3"><div class="card-body"><h6 class="mb-1">Запросы</h6>
    <div class="text-secondary small mb-2">Нажмите на запрос — лидеры и топ-20 товаров. «Продажи/мес» появятся после повторного замера через 3+ дня (по приросту отзывов).</div>
    <div class="table-responsive"><table class="table table-sm table-hover align-middle mb-0"><thead><tr class="small text-secondary">
    <th>Запрос</th><th class="text-end">Найдено товаров</th><th class="text-end">Цена, медиана</th><th class="text-end">25–75%</th>
    <th class="text-end">Отзывы топ-30</th><th class="text-end">Рейтинг топ-30</th><th class="text-end">Остаток топ-30</th><th class="text-end">Реклама в топ-30</th>
    <th class="text-end">Продажи/мес топ-100</th><th>Лидер (доля отзывов)</th></tr></thead><tbody>`;
  const sorted = [...qs].sort((a, b) => (b.fb_top30 || -1) - (a.fb_top30 || -1));
  sorted.forEach(q => {
    const L = (q.leaders || [])[0];
    const tag = q.src === 'hint' ? ` <span class="badge text-bg-light" title="подсказка WB к «${esc(q.parent)}»">подсказка</span>` : '';
    if (q.total == null && !q.n) {
      h += `<tr class="text-secondary"><td>${esc(q.query)}${tag}</td><td colspan="9" class="small">${q.status === 'error' ? 'ошибка: ' + esc(q.error || '') : 'в очереди у бота…'}</td></tr>`;
      return;
    }
    h += `<tr style="cursor:pointer" onclick="mkOpenQ(${esc(JSON.stringify(q.query)).replace(/"/g, '&quot;')})"><td><b>${esc(q.query)}</b>${tag}</td>
      <td class="text-end">${fmt(q.total)}</td><td class="text-end">${q.price_med ? fmtRub(q.price_med) : '—'}</td>
      <td class="text-end small">${q.price_p25 ? fmt(q.price_p25) + '–' + fmt(q.price_p75) : '—'}</td>
      <td class="text-end">${fmt(q.fb_top30)}</td><td class="text-end">${q.rating30 || '—'}</td>
      <td class="text-end">${q.stock30 != null ? fmt(q.stock30) : '—'}</td><td class="text-end">${q.ads30 != null ? q.ads30 + '%' : '—'}</td>
      <td class="text-end">${q.sales_est100 ? fmt(q.sales_est100) : '—'}</td>
      <td class="small">${L ? esc(L.brand) + ' (' + L.share + '%)' : '—'}</td></tr>`;
    if (_mk.q === q.query) {
      const acts = (q.actives || []).length ? `<div class="small mb-2">Компоненты в названиях топ-100: ${q.actives.map(esc).join(', ')}</div>` : '';
      h += `<tr><td colspan="10" class="bg-body-tertiary"><div class="row g-3 p-2">
        <div class="col-lg-4"><div class="fw-semibold small mb-1">Лидеры-бренды (топ-100)</div>
          <table class="table table-sm small mb-0"><thead><tr class="text-secondary"><th>Бренд</th><th class="text-end">Карточек</th><th class="text-end">Отзывов</th><th class="text-end">Доля</th><th class="text-end">Лучшее место</th></tr></thead><tbody>
          ${(q.leaders || []).map(b => `<tr><td>${esc(b.brand)}</td><td class="text-end">${b.cards}</td><td class="text-end">${fmt(b.feedbacks)}</td><td class="text-end">${b.share}%</td><td class="text-end">${b.best}</td></tr>`).join('')}
          </tbody></table></div>
        <div class="col-lg-8">${acts}<div class="fw-semibold small mb-1">Топ-20 выдачи</div>
          <table class="table table-sm small mb-0"><thead><tr class="text-secondary"><th>#</th><th>Товар</th><th>Бренд</th><th class="text-end">Цена</th><th class="text-end">Рейтинг</th><th class="text-end">Отзывы</th><th class="text-end">Остаток</th><th class="text-end">Продажи/мес</th></tr></thead><tbody>
          ${(q.top || []).map(r => `<tr><td>${r.pos}${r.ad ? ' <span class="badge text-bg-warning">рекл</span>' : ''}</td>
            <td><a href="https://www.wildberries.ru/catalog/${r.nm}/detail.aspx" target="_blank" rel="noopener">${esc((r.name || '').slice(0, 70))}</a></td>
            <td>${esc(r.brand || '')}</td><td class="text-end">${r.price ? fmt(r.price) : '—'}</td><td class="text-end">${r.rating || '—'}</td>
            <td class="text-end">${fmt(r.feedbacks)}</td><td class="text-end">${r.stock != null ? fmt(r.stock) : '—'}</td><td class="text-end">${r.sales_est != null ? fmt(r.sales_est) : '—'}</td></tr>`).join('')}
          </tbody></table></div></div></td></tr>`;
    }
  });
  h += `</tbody></table></div></div></div>`;

  // подсказки
  const hints = rep.hints || [];
  if (hints.length) {
    const by = {};
    hints.forEach(x => (by[x.query] = by[x.query] || []).push(x.hint));
    h += `<div class="card mb-3"><div class="card-body"><h6 class="mb-1">Подсказки WB: что ищут рядом</h6>
      <div class="text-secondary small mb-2">Подсказки в строке поиска WB отсортированы по популярности: выше в списке — чаще ищут.</div><div class="row g-2">`;
    Object.entries(by).forEach(([q, hs]) => {
      h += `<div class="col-md-6 col-xl-4"><div class="small fw-semibold">${esc(q)}</div><ol class="small mb-0 ps-3">${hs.map(x => `<li>${esc(x)}</li>`).join('')}</ol></div>`;
    });
    h += `</div></div></div>`;
  }
  wrap.innerHTML = h;
}

// ── Калькулятор новинки: «что будет, если выведем товар», FBO и FBS рядом ────
// Вводятся категория, цена, СПП, себестоимость и ДРР. Комиссия — официальный
// тариф категории WB (склад WB / FBS), логистика и хранение FBO — с нашего
// товара-аналога или средние по категории (фактическая юнитка), логистика FBS —
// по литражу и тарифу склада, плюс сборка/упаковка на нашем складе.
let _np = null;
const _NP_KEY = 'np_state_v2';
const _npDefaults = () => ({ mp: 'WB', cat: null, analog: '', price: 1000, spp: 30, cogs: 250, drr: 10,
  acq: 1.5, other: 3, tax: 0, plan: 300, litres: 0.2,
  fbo: { comm: 0, logist: 120, storage: 5 }, fbs: { comm: 0, logist: 90, storage: 0, pack: 25 } });

async function loadNewprod(refresh) {
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || _toolActive !== 'newprod') return;
  if (!_np) {
    let st = _npDefaults();
    try { const sv = JSON.parse(localStorage.getItem(_NP_KEY) || '{}'); st = { ...st, ...sv, fbo: { ...st.fbo, ...(sv.fbo || {}) }, fbs: { ...st.fbs, ...(sv.fbs || {}) } }; } catch (e) {}
    _np = { st, analogs: null, subjects: {}, cats: [], ft: { base: 89.7, per: 27.3 } };
  }
  if (!_np.analogs || refresh) {
    wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Загружаю затраты наших товаров…</div>';
    try {
      const d = await fetchJSON('/api/tools/newprod/analogs?mp=' + _np.st.mp, 150000);
      _np.analogs = d.items || []; _np.subjects = d.subjects || {}; _np.window = d.window; _np.err = '';
      if (d.fbs_tariff) _np.ft = { base: +d.fbs_tariff.base || 89.7, per: +(d.fbs_tariff.per ?? d.fbs_tariff.liter) || 27.3 };
    } catch (e) { _np.analogs = []; _np.err = e.message; }
  }
  renderNewprod();
}

function npSave() { try { localStorage.setItem(_NP_KEY, JSON.stringify(_np.st)); } catch (e) {} }
function npSetMp(mp) { if (_np.st.mp === mp) return; _np.st.mp = mp; _np.st.analog = ''; _np.analogs = null; npSave(); loadNewprod(); }
const npFbsLogist = l => Math.round(_np.ft.base + Math.max(0, (+l || 0) - 1) * _np.ft.per);

let _npCatTimer = null;
function npCatSearch(q) {
  clearTimeout(_npCatTimer);
  _npCatTimer = setTimeout(async () => {
    try {
      const d = await fetchJSON('/api/tools/newprod/categories?limit=25&q=' + encodeURIComponent(q || ''));
      _np.cats = d.items || [];
      const box = document.getElementById('npCatList');
      if (box) box.innerHTML = _np.cats.map((c, i) => `<button type="button" class="list-group-item list-group-item-action py-1 small" onclick="npPickCat(${i})">
        <b>${esc(c.name)}</b> <span class="text-secondary">· ${esc(c.parent)}</span>
        <span class="float-end">FBO ${c.fbo ?? '—'}% · FBS ${c.fbs ?? '—'}%</span></button>`).join('')
        || '<div class="small text-secondary p-2">Ничего не нашлось</div>';
    } catch (e) {}
  }, 250);
}

function npPickCat(i) {
  const c = _np.cats[i]; if (!c) return;
  const st = _np.st;
  st.cat = c;
  if (c.fbo != null) st.fbo.comm = c.fbo;
  if (c.fbs != null) st.fbs.comm = c.fbs;
  const sub = _np.subjects[c.name];             // наши товары этой категории → их средние затраты
  if (sub) npApplyCosts(sub, 'cat:' + c.name);
  npSave(); renderNewprod();
}

function npApplyCosts(src, key) {
  const st = _np.st, r1 = v => Math.round(v * 10) / 10;
  if (src.acq_pct != null) st.acq = r1(src.acq_pct);
  if (src.other != null) st.other = r1(src.other);
  if (src.logist != null) st.fbo.logist = r1(src.logist);
  if (src.storage != null) st.fbo.storage = r1(src.storage);
  if (src.fbs && src.fbs.litres) { st.litres = src.fbs.litres; }
  st.fbs.logist = src.fbs && src.fbs.logist ? src.fbs.logist : npFbsLogist(st.litres);
  st.analog = key;
}

function npPickAnalog(key) {
  const st = _np.st;
  if (!key) { st.analog = ''; npSave(); renderNewprod(); return; }
  if (key.startsWith('cat:')) {
    const sub = _np.subjects[key.slice(4)]; if (sub) npApplyCosts(sub, key);
  } else {
    const a = (_np.analogs || []).find(x => x.sku === key); if (!a) return;
    npApplyCosts(a, key);
    if (st.mp !== 'WB' || !st.cat) {            // Ozon или категория не выбрана — комиссия как у аналога
      if (a.comm_pct != null) st.fbo.comm = a.comm_pct;
      st.fbs.comm = (a.fbs && a.fbs.comm_pct != null) ? a.fbs.comm_pct : (a.comm_pct ?? st.fbs.comm);
    }
  }
  npSave(); renderNewprod();
}

function npInput(k, v) {
  const st = _np.st; let x = parseFloat(String(v).replace(',', '.')); if (isNaN(x)) x = 0;
  const [a, b] = k.split('.');
  if (b) st[a][b] = x; else st[a] = x;
  if (k === 'buyer') st.price = Math.round(x / Math.max(0.01, 1 - st.spp / 100));
  if (k === 'litres') { st.fbs.logist = npFbsLogist(x); const el = document.getElementById('np_fbs.logist'); if (el) el.value = st.fbs.logist; }
  npSave(); npRecalc();
}

function npCalc(st, sc, price, drr) {
  const s = st[sc]; price = price ?? st.price; drr = drr ?? st.drr;
  const comm = price * s.comm / 100, acq = price * st.acq / 100, ad = price * drr / 100;
  const fixed = s.logist + s.storage + (s.pack || 0) + st.other + st.cogs;
  const pre = price - comm - acq - ad - fixed;
  const tax = pre > 0 ? pre * st.tax / 100 : 0;
  const profit = pre - tax;
  return { price, comm, acq, ad, fixed, tax, profit, margin: price ? profit / price * 100 : 0,
           roi: st.cogs ? profit / st.cogs * 100 : null };
}

function npPriceFor(st, sc, m) {   // цена продавца для маржи m% (после налога)
  const s = st[sc], k = (s.comm + st.acq + st.drr) / 100, t = st.tax / 100;
  const fixed = s.logist + s.storage + (s.pack || 0) + st.other + st.cogs;
  const den = (1 - k) * (1 - t) - m / 100;
  return den > 0 ? fixed * (1 - t) / den : null;
}

function npRecalc() {
  const st = _np.st, el = id => document.getElementById(id);
  const buyerOf = p => p * (1 - st.spp / 100);
  if (el('npBuyer') && document.activeElement !== el('npBuyer')) el('npBuyer').value = Math.round(buyerOf(st.price));
  if (el('np_price') && document.activeElement !== el('np_price')) el('np_price').value = Math.round(st.price);
  const col = v => v >= 0 ? 'var(--pos)' : 'var(--neg)';
  const SC = [['fbo', st.mp === 'WB' ? 'FBO — склад WB' : 'FBO — склад Ozon'], ['fbs', 'FBS — наш склад']];
  const R = Object.fromEntries(SC.map(([k]) => [k, npCalc(st, k)]));
  const best = R.fbo.profit >= R.fbs.profit ? 'fbo' : 'fbs';
  const card = (k, lbl) => {
    const r = R[k], month = r.profit * st.plan;
    return `<div class="col-md-6"><div class="border rounded p-2 h-100 ${best === k ? 'border-success' : ''}">
      <div class="d-flex justify-content-between"><b>${lbl}</b>${best === k && R.fbo.profit !== R.fbs.profit ? '<span class="badge text-bg-success">выгоднее</span>' : ''}</div>
      <div class="d-flex gap-3 mt-1 flex-wrap">
        <div><div class="small text-secondary">Прибыль/шт</div><div class="fs-4 fw-semibold" style="color:${col(r.profit)}">${fmt(r.profit)} ₽</div></div>
        <div><div class="small text-secondary">Маржа</div><div class="fs-4 fw-semibold" style="color:${col(r.margin)}">${fmt(r.margin, 1)}%</div></div>
        <div><div class="small text-secondary">За месяц, ${fmt(st.plan)} шт</div><div class="fs-4 fw-semibold" style="color:${col(month)}">${fmt(month)} ₽</div></div>
      </div>
      <div class="small text-secondary">ROI ${r.roi == null ? '—' : fmt(r.roi) + '%'} · реклама ${fmt(r.ad * st.plan)} ₽/мес</div></div></div>`;
  };
  const line = (lbl, f) => `<tr><td>${lbl}</td>${SC.map(([k]) => { const v = f(k); return `<td class="text-end">${v ? '−' + fmt(Math.abs(v)) + ' ₽' : '—'}</td>`; }).join('')}</tr>`;
  const refRow = (lbl, m) => `<tr><td>${lbl}</td>${SC.map(([k]) => { const p = npPriceFor(st, k, m); return `<td class="text-end">${p ? fmt(p) + ' ₽<div class="text-secondary" style="font-size:.75em">покупателю ' + fmt(buyerOf(p)) + ' ₽</div>' : 'недостижимо'}</td>`; }).join('')}</tr>`;
  const maxDrr = k => { const s = st[k]; return st.price ? (st.price * (1 - (s.comm + st.acq) / 100) - (s.logist + s.storage + (s.pack || 0) + st.other + st.cogs)) / st.price * 100 : 0; };
  const view = st.view === 'fbs' ? 'fbs' : 'fbo';
  el('npOut').innerHTML = `
    <div class="row g-2 mb-3">${SC.map(([k, l]) => card(k, l)).join('')}</div>
    <div class="row g-3">
      <div class="col-xl-6"><div class="fw-semibold small mb-1">Из чего складывается (на 1 шт)</div>
        <table class="table table-sm small mb-3"><thead><tr class="text-secondary"><th></th><th class="text-end">FBO</th><th class="text-end">FBS</th></tr></thead><tbody>
          <tr><td>Цена продавца <span class="text-secondary">· покупателю ${fmt(buyerOf(st.price))} ₽</span></td><td class="text-end fw-semibold">${fmt(st.price)} ₽</td><td class="text-end fw-semibold">${fmt(st.price)} ₽</td></tr>
          ${line(`Комиссия <span class="text-secondary">${st.fbo.comm}% / ${st.fbs.comm}%</span>`, k => R[k].comm)}
          ${line(`Эквайринг <span class="text-secondary">${st.acq}%</span>`, k => R[k].acq)}
          ${line('Логистика', k => st[k].logist)}
          ${line('Хранение и приёмка', k => st[k].storage)}
          ${line('Сборка и упаковка', k => st[k].pack || 0)}
          ${line('Штрафы и удержания', () => st.other)}
          ${line(`Реклама <span class="text-secondary">ДРР ${st.drr}%</span>`, k => R[k].ad)}
          ${line('Себестоимость', () => st.cogs)}
          ${st.tax ? line(`Налог <span class="text-secondary">${st.tax}% с прибыли</span>`, k => R[k].tax) : ''}
          <tr class="fw-semibold"><td>Прибыль</td>${SC.map(([k]) => `<td class="text-end" style="color:${col(R[k].profit)}">${fmt(R[k].profit)} ₽</td>`).join('')}</tr>
        </tbody></table>
        <div class="fw-semibold small mb-1">Ориентиры по цене продавца</div>
        <table class="table table-sm small mb-0"><thead><tr class="text-secondary"><th></th><th class="text-end">FBO</th><th class="text-end">FBS</th></tr></thead><tbody>
          ${refRow(`Цена в ноль (ДРР ${st.drr}%)`, 0)}${refRow('Цена для маржи 20%', 20)}${refRow('Цена для маржи 30%', 30)}
          <tr><td>Максимальный ДРР в ноль</td>${SC.map(([k]) => `<td class="text-end" style="color:${col(maxDrr(k))}">${fmt(maxDrr(k), 1)}%</td>`).join('')}</tr>
        </tbody></table></div>
      <div class="col-xl-6"><div class="d-flex align-items-center gap-2 mb-1"><span class="fw-semibold small">Прибыль/шт: ДРР × цена</span>
        <div class="btn-group btn-group-sm ms-auto">${SC.map(([k]) => `<button class="btn ${view === k ? 'btn-secondary' : 'btn-outline-secondary'}" onclick="_np.st.view='${k}';npSave();npRecalc()">${k.toUpperCase()}</button>`).join('')}</div></div>
        <table class="table table-sm small text-end mb-0"><thead><tr class="text-secondary"><th class="text-start">ДРР</th>
          ${[-15, -10, 0, 10, 15].map(d => `<th>${d ? (d > 0 ? '+' : '') + d + '%' : 'ваша цена'}<div class="fw-normal">${fmt(st.price * (1 + d / 100))} ₽</div></th>`).join('')}</tr></thead><tbody>
          ${[0, 5, 10, 15, 20, 25].map(dr => `<tr${dr === st.drr ? ' class="table-active"' : ''}><td class="text-start">${dr}%</td>${[-15, -10, 0, 10, 15].map(d => {
            const x = npCalc(st, view, st.price * (1 + d / 100), dr);
            return `<td style="color:${col(x.profit)}">${fmt(x.profit)} ₽<div class="text-secondary" style="font-size:.75em">${fmt(x.margin, 0)}%</div></td>`; }).join('')}</tr>`).join('')}
        </tbody></table></div>
    </div>`;
}

function renderNewprod() {
  const wrap = document.getElementById('toolsWrap');
  if (!wrap || _toolActive !== 'newprod') return;
  const st = _np.st, A = _np.analogs || [];
  const val = k => { const [a, b] = k.split('.'); return b ? st[a][b] : st[a]; };
  const num = (k, lbl, suf, hint = '', step = 'any') => `<div class="col-6"><label class="form-label small mb-0">${lbl}</label>
    <div class="input-group input-group-sm"><input id="np_${k}" type="number" step="${step}" class="form-control" value="${val(k) ?? ''}" oninput="npInput('${k}', this.value)"><span class="input-group-text">${suf}</span></div>
    ${hint ? `<div class="text-secondary" style="font-size:.72rem">${hint}</div>` : ''}</div>`;
  const pair = (k, lbl, suf) => `<tr><td class="small">${lbl}</td>${['fbo', 'fbs'].map(sc => `<td><div class="input-group input-group-sm"><input id="np_${sc}.${k}" type="number" step="any" class="form-control" value="${st[sc][k] ?? 0}" oninput="npInput('${sc}.${k}', this.value)"><span class="input-group-text">${suf}</span></div></td>`).join('')}</tr>`;
  const subjOpts = Object.entries(_np.subjects).map(([n, s]) => `<option value="cat:${esc(n)}" ${st.analog === 'cat:' + n ? 'selected' : ''}>Среднее по «${esc(n)}» (${s.n} арт.)</option>`).join('');
  const anOpts = A.map(a => `<option value="${esc(a.sku)}" ${st.analog === a.sku ? 'selected' : ''}>${esc(a.sku)} · ${esc((a.name || '').slice(0, 30))}${a.subject ? ' · ' + esc(a.subject) : ''}</option>`).join('');
  const an = A.find(a => a.sku === st.analog);
  const sub = st.analog.startsWith('cat:') ? _np.subjects[st.analog.slice(4)] : null;
  const ref = an || sub;
  const refHint = ref ? `У аналога по факту${_np.window ? ' (' + esc(_np.window) + ')' : ''}: ДРР ${ref.drr_pct ?? '—'}%, СПП ${ref.spp_live ?? '—'}%${an ? `, цена ${fmt(an.price0)} ₽, себес ${fmt(an.cogs)} ₽` : ''}` : '';
  const cat = st.cat;
  wrap.innerHTML = `<div class="row g-3 mt-1">
    <div class="col-lg-4"><div class="card"><div class="card-body">
      <div class="btn-group btn-group-sm mb-2">${['WB', 'OZON'].map(m => `<button class="btn ${st.mp === m ? 'btn-primary' : 'btn-outline-primary'}" onclick="npSetMp('${m}')">${m === 'WB' ? 'WB' : 'Ozon'}</button>`).join('')}</div>
      ${st.mp === 'WB' ? `<label class="form-label small mb-0">Категория WB</label>
        <input class="form-control form-control-sm" placeholder="Начните вводить: лубриканты, сыворотки…" value="${esc(cat ? cat.name : '')}" oninput="npCatSearch(this.value)" onfocus="npCatSearch(this.value)">
        <div id="npCatList" class="list-group mt-1" style="max-height:220px;overflow:auto"></div>
        ${cat ? `<div class="small text-secondary mt-1">${esc(cat.parent)} · комиссия FBO ${cat.fbo}% · FBS ${cat.fbs}%</div>` : ''}` :
        `<div class="small text-secondary">Ozon: комиссии FBO/FBS берутся с выбранного аналога, их можно поправить вручную.</div>`}
      <label class="form-label small mb-0 mt-2">Аналог для логистики и хранения</label>
      <select class="form-select form-select-sm" onchange="npPickAnalog(this.value)"><option value="">— ввести вручную —</option>
        ${subjOpts ? `<optgroup label="Средние по категории">${subjOpts}</optgroup>` : ''}<optgroup label="Наши товары">${anOpts}</optgroup></select>
      ${refHint ? `<div class="text-secondary mt-1" style="font-size:.75rem">${refHint}</div>` : ''}
      ${_np.err ? `<div class="small text-danger">Затраты товаров не загрузились: ${esc(_np.err)}</div>` : ''}
      <hr class="my-2">
      <div class="row g-2">
        ${num('price', 'Цена продавца', '₽', 'после скидки продавца, до СПП', '1')}
        <div class="col-6"><label class="form-label small mb-0">Цена покупателя</label>
          <div class="input-group input-group-sm"><input id="npBuyer" type="number" step="1" class="form-control" value="${Math.round(st.price * (1 - st.spp / 100))}" oninput="npInput('buyer', this.value)"><span class="input-group-text">₽</span></div>
          <div class="text-secondary" style="font-size:.72rem">что видит покупатель</div></div>
        ${num('spp', st.mp === 'WB' ? 'СПП' : 'Скидка Ozon', '%')}
        ${num('cogs', 'Себестоимость', '₽')}
        ${num('drr', 'ДРР', '%', 'реклама к цене продавца')}
        ${num('plan', 'План продаж', 'шт/мес', '', '1')}
        ${num('acq', 'Эквайринг', '%')}
        ${num('other', 'Штрафы, удержания', '₽/шт')}
        ${num('tax', 'Налог с прибыли', '%')}
        ${num('litres', 'Объём упаковки', 'л', 'для логистики FBS')}
      </div>
      <table class="table table-sm align-middle mt-2 mb-0"><thead><tr class="small text-secondary"><th></th><th>FBO</th><th>FBS</th></tr></thead><tbody>
        ${pair('comm', 'Комиссия', '%')}${pair('logist', 'Логистика', '₽')}${pair('storage', 'Хранение', '₽')}${pair('pack', 'Сборка, упаковка', '₽')}
      </tbody></table>
      <div class="text-secondary" style="font-size:.72rem">Логистика FBO — фактическая у аналога (с возвратами). FBS — по тарифу склада: ${fmt(_np.ft.base, 1)} ₽ за первый литр + ${fmt(_np.ft.per, 1)} ₽ за каждый следующий.</div>
      <button class="btn btn-sm btn-link px-0 mt-1" onclick="_np.st = _npDefaults(); npSave(); renderNewprod()">Сбросить</button>
    </div></div></div>
    <div class="col-lg-8"><div class="card"><div class="card-body" id="npOut"></div></div>
      <div class="small text-secondary mt-2">Это оценка до запуска: комиссия WB — официальный тариф категории, остальные затраты — фактические по нашим похожим товарам. Реальная логистика зависит от габаритов, склада и процента выкупа.</div></div>
  </div>`;
  npRecalc();
}


// ── Покупатели: вопросы (WB, Ozon), рекламации WB, правила для ИИ ───────────
let _fbTab = 'q', _fbQ = null, _fbC = null, _fbRules = null, _fbBusy = {};
const _FB_HINTS = {
  q: 'Вопросы покупателей WB и Ozon: ИИ пишет черновик по правилам команды, вы правите и отправляете',
  c: 'Заявки на возврат WB за 14 дней: ИИ смотрит фото и комментарий и советует, решение принимаете вы',
  r: 'Правила, которые ИИ обязан соблюдать в ответах на вопросы и в советах по рекламациям',
};
const _fbAI = () => !!(_cab && _cab.ai);
const _AI_OFF_TIP = 'ИИ подключается — кнопка заработает после подключения ключа ИИ';
const _W_OFF_TIP = 'Отправка ответов включается вместе с ИИ (сейчас кабинет в режиме просмотра)';
// атрибуты для кнопки, которая пока не работает: видна, но неактивна, с пояснением
const _offAttr = (on, tip) => on ? '' : ` disabled title="${tip}" style="pointer-events:auto;cursor:not-allowed"`;
function _aiBanner() {
  if (_fbAI()) return '';
  return `<div class="alert alert-info py-2 small mb-2">🤖 <b>ИИ-ответы подключаются.</b> Черновики ответов на вопросы и отзывы по правилам команды, автоответы, анализ стиля и советы по рекламациям станут активны после подключения ключа ИИ.</div>`;
}
const _fbW = () => !_cab || _cab.feedback_write !== false;
function _fbHint(t) {
  return _FB_HINTS[t] || '';
  return ({ q: 'Вопросы покупателей WB и Ozon без ответа — с товаром и ссылкой на карточку',
            c: 'Заявки на возврат WB за 14 дней: комментарий и фото покупателя, архив решений',
            r: '' })[t] || '';
}
async function _fbPost(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  let d = {};
  try { d = await r.json(); } catch (e) {}
  if (!r.ok) throw new Error(d.detail || ('HTTP ' + r.status));
  if (d.error) throw new Error(d.error);
  return d;
}
function goFb(t) { switchTab('feedback', null); markNav('navFeedback'); setFb(t, true); }
function setFb(t, force) {
  if (_fbTab === t && !force) return;
  _demoHide();
  _fbTab = t;
  [['fbQ', 'q'], ['fbC', 'c'], ['fbR', 'r']].forEach(([id, k]) => document.getElementById(id)?.classList.toggle('active', k === t));
  const h = document.getElementById('fbHint'); if (h) h.textContent = _fbHint(t);
  loadFb();
}
async function loadFb(refresh) {
  const wrap = document.getElementById('fbWrap');
  if (!wrap) return;
  const h = document.getElementById('fbHint'); if (h && !h.textContent) h.textContent = _FB_HINTS[_fbTab];
  const t = _fbTab;
  const spin = msg => { wrap.innerHTML = `<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>${msg}</div>`; };
  try {
    if (t === 'q') {
      if (!_fbQ || refresh) { spin('Загружаем вопросы WB и Ozon…'); _fbQ = await fetchJSON('/api/feedback/questions' + (refresh ? '?refresh=true' : ''), 90000); }
      if (_fbTab === 'q') renderFbQ();
    } else if (t === 'c') {
      if (!_fbC || refresh) { spin('Загружаем заявки на возврат WB…'); _fbC = await fetchJSON('/api/feedback/claims' + (refresh ? '?refresh=true' : ''), 90000); }
      if (_fbTab === 'c') renderFbC();
    } else {
      _fbRules = await fetchJSON('/api/feedback/rules');
      renderFbR();
    }
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger mt-3">Ошибка: ${esc(e.message)}</div>`;
  }
}
function _fbErrs(list) { return (list || []).map(e => `<div class="alert alert-warning py-2 small">${esc(e)}</div>`).join(''); }

function renderFbQ() {
  const wrap = document.getElementById('fbWrap'); const d = _fbQ;
  if (!wrap || !d) return;
  let html = _fbErrs(d.errors);
  const qs = d.new || [];
  html += `<div class="d-flex align-items-center gap-2 mb-2"><b>Без ответа: ${qs.length}</b>
    <span class="small text-secondary">WB ${qs.filter(q => q.mp === 'WB').length} · Ozon ${qs.filter(q => q.mp === 'Ozon').length}${d.fetched ? ' · обновлено ' + esc(d.fetched) : ''}</span>
    ${qs.length ? `<button class="btn btn-sm btn-outline-primary ms-auto" onclick="fbDraftAll()"${_offAttr(_fbAI(), _AI_OFF_TIP)}>Черновики ИИ для всех без черновика</button>` : ''}</div>`;
  html += _aiBanner();
  if (!qs.length) html += '<div class="text-secondary py-3">Новых вопросов нет 🎉</div>';
  qs.forEach((q, i) => {
    html += `<div class="card mb-2"><div class="card-body py-2">
      <div class="d-flex flex-wrap gap-2 small text-secondary mb-1">
        <span class="badge ${q.mp === 'WB' ? 'bg-primary' : 'bg-info text-dark'}">${q.mp}</span>
        <span>${esc(q.date)}</span><span>·</span><span class="fw-semibold text-body">${esc(q.art || String(q.sku || ''))}</span>
        <span class="text-truncate" style="max-width:420px">${esc(q.name || '')}</span>
        ${q.warned ? '<span class="badge bg-warning text-dark">подозрительное</span>' : ''}
        ${q.link ? `<a href="${esc(q.link)}" target="_blank" rel="noopener">открыть</a>` : ''}
      </div>
      <div class="mb-2">${esc(q.text)}</div>
      <textarea id="fbqa${i}" class="form-control form-control-sm mb-2" rows="3" placeholder="${_fbAI() ? 'Ответ покупателю…' : 'Здесь появится черновик ответа ИИ'}">${esc(q.draft || '')}</textarea>
      <div class="d-flex gap-2 flex-wrap">
        <button class="btn btn-sm btn-outline-secondary" onclick="fbDraft(${i})" ${_fbBusy['q' + i] ? 'disabled' : ''}${_offAttr(_fbAI(), _AI_OFF_TIP)}>${_fbBusy['q' + i] ? '<span class="spinner-border spinner-border-sm"></span> Пишу…' : (q.draft ? '↻ Переписать ИИ' : '✎ Черновик ИИ')}</button>
        <button class="btn btn-sm btn-primary" onclick="fbSend(${i})"${_offAttr(_fbW(), _W_OFF_TIP)}>Отправить ответ</button>
        ${q.mp === 'WB' ? `<button class="btn btn-sm btn-outline-danger ms-auto" onclick="fbSend(${i}, true)" title="Вопрос скроется с сайта; WB требует указать причину в поле ответа"${_offAttr(_fbW(), _W_OFF_TIP)}>Отклонить вопрос</button>` : ''}
      </div></div></div>`;
  });
  if ((d.answered || []).length) {
    html += `<details class="mt-3"><summary class="text-secondary">Последние отвеченные WB (${d.answered.length}) — на них ИИ учится стилю</summary>`;
    d.answered.slice(0, 50).forEach(q => {
      html += `<div class="border-bottom py-2 small"><div class="text-secondary">${esc(q.date)} · ${esc(q.art || String(q.sku))}</div><div>❓ ${esc(q.text)}</div><div class="text-secondary">↳ ${esc(q.answer)}</div></div>`;
    });
    html += '</details>';
  }
  wrap.innerHTML = html;
}
function _fbKeepEdits() {
  (_fbQ?.new || []).forEach((q, i) => { const el = document.getElementById('fbqa' + i); if (el) q.draft = el.value; });
}
async function fbDraft(i) {
  _fbKeepEdits();
  const q = _fbQ.new[i]; _fbBusy['q' + i] = true; renderFbQ();
  try { const d = await _fbPost('/api/feedback/questions/draft', q); q.draft = d.draft; }
  catch (e) { alert('Черновик: ' + e.message); }
  _fbBusy['q' + i] = false; if (_fbTab === 'q') renderFbQ();
}
async function fbDraftAll() {
  _fbKeepEdits();
  const idx = _fbQ.new.map((q, i) => q.draft ? -1 : i).filter(i => i >= 0).slice(0, 20);
  for (const i of idx) { await fbDraft(i); }
}
async function fbSend(i, reject) {
  _fbKeepEdits();
  const q = _fbQ.new[i];
  const text = (q.draft || '').trim();
  if (text.length < 2) { alert(reject ? 'Напишите причину отклонения в поле ответа' : 'Ответ пустой'); return; }
  if (!confirm((reject ? 'Отклонить вопрос' : 'Отправить ответ') + ` на ${q.mp}?\n\n${text}`)) return;
  try {
    await _fbPost('/api/feedback/questions/answer', { mp: q.mp, id: q.id, sku: q.sku, text, reject: !!reject });
    _fbQ.new.splice(i, 1); renderFbQ();
  } catch (e) { alert('Не отправилось: ' + e.message); }
}

function renderFbC() {
  const wrap = document.getElementById('fbWrap'); const d = _fbC;
  if (!wrap || !d) return;
  let html = _fbErrs(d.errors) + _aiBanner();
  const op = d.open || [];
  html += `<div class="d-flex align-items-center gap-2 mb-2"><b>На рассмотрении: ${op.length}</b><span class="small text-secondary">${d.fetched ? 'обновлено ' + esc(d.fetched) : ''}</span></div>`;
  if (!op.length) html += '<div class="text-secondary py-3">Открытых заявок нет</div>';
  op.forEach((c, i) => {
    const a = c.advice;
    const vcol = a ? ({ approve: 'success', reject: 'danger', clarify: 'warning' }[a.verdict] || 'secondary') : '';
    const vtxt = a ? ({ approve: 'Согласовать', reject: 'Отказать', clarify: 'Запросить фото/уточнить' }[a.verdict] || a.verdict) : '';
    html += `<div class="card mb-2"><div class="card-body py-2">
      <div class="d-flex flex-wrap gap-2 small text-secondary mb-1">
        <span>${esc(c.date)}</span><span>·</span><span class="fw-semibold text-body">${esc(c.art || String(c.nm))}</span>
        <span class="text-truncate" style="max-width:380px">${esc(c.name)}</span><span>·</span><span>${c.currency && c.currency !== '₽' ? `${fmt(c.price || 0)} ${esc(c.currency)}` : fmtRub(c.price || 0)}</span>
        <span>· заказ ${esc(c.order_date)}${c.delivery_date ? ', доставлен ' + esc(c.delivery_date) : ''}</span><span>· ${esc(c.source)}</span>
      </div>
      <div class="mb-2">${esc(c.comment || '(без комментария)')}</div>
      ${c.origin_info ? `<div class="small text-warning mb-2">${esc(c.origin_info)}</div>` : ''}
      <div class="d-flex flex-wrap gap-2 mb-2">${(c.photos || []).map(p => `<a href="${esc(p)}" target="_blank" rel="noopener"><img src="${esc(p)}" style="height:90px;border-radius:6px;object-fit:cover" loading="lazy"></a>`).join('')}
        ${(c.videos || []).map(v => `<a href="${esc(v)}" target="_blank" rel="noopener" class="btn btn-sm btn-outline-secondary align-self-center">▶ видео</a>`).join('')}</div>
      ${a ? `<div class="alert alert-${vcol} py-2 small mb-2"><b>ИИ советует: ${esc(vtxt)}</b>${a.action ? ' — ' + esc((c.actions.find(x => x.code === a.action) || {}).title || a.action) : ''} <span class="text-secondary">(уверенность: ${esc(a.confidence || '—')}, ${esc(a.at || '')})</span><div class="mt-1">${esc(a.reason || '')}</div>${a.note ? `<div class="text-danger">${esc(a.note)}</div>` : ''}</div>` : ''}
      <div class="d-flex gap-2 flex-wrap align-items-start">
        <button class="btn btn-sm btn-outline-secondary" onclick="fbAdvise(${i})" ${_fbBusy['c' + i] ? 'disabled' : ''}${_offAttr(_fbAI(), _AI_OFF_TIP)}>${_fbBusy['c' + i] ? '<span class="spinner-border spinner-border-sm"></span> Анализирую…' : (a ? '↻ Спросить ИИ ещё раз' : '🔍 Совет ИИ')}</button>
        ${(c.actions || []).length ? `<select id="fbca${i}" class="form-select form-select-sm" style="max-width:360px"><option value="" ${a && a.action ? '' : 'selected'}>— выберите решение —</option>${c.actions.map(x => `<option value="${x.code}" ${a && a.action === x.code ? 'selected' : ''}>${esc(x.title)}</option>`).join('')}</select>
        <textarea id="fbcc${i}" class="form-control form-control-sm" rows="2" style="max-width:420px" placeholder="Комментарий покупателю (для «отклонить со своим комментарием»)">${esc((a && a.comment) || '')}</textarea>
        <button class="btn btn-sm btn-primary" onclick="fbClaimSend(${i})"${_offAttr(_fbW(), _W_OFF_TIP)}>Отправить решение</button>` : '<span class="small text-secondary">WB не даёт действий по этой заявке</span>'}
      </div></div></div>`;
  });
  if ((d.archive || []).length) {
    html += `<details class="mt-3"><summary class="text-secondary">Архив (${d.archive.length})</summary><div class="table-responsive"><table class="table table-sm small"><thead><tr><th>Дата</th><th>Товар</th><th>Комментарий</th><th>Решение</th><th>Статус товара</th></tr></thead><tbody>`;
    d.archive.forEach(c => { html += `<tr><td>${esc(c.date)}</td><td>${esc(c.art || String(c.nm))}</td><td>${esc(c.comment)}</td><td>${esc(String(c.status))}</td><td>${esc(String(c.status_ex))}</td></tr>`; });
    html += '</tbody></table></div></details>';
  }
  wrap.innerHTML = html;
}
async function fbAdvise(i) {
  const c = _fbC.open[i]; _fbBusy['c' + i] = true; renderFbC();
  try { c.advice = await _fbPost('/api/feedback/claims/advise', { claim: c }); }
  catch (e) { alert('Совет ИИ: ' + e.message); }
  _fbBusy['c' + i] = false; if (_fbTab === 'c') renderFbC();
}
async function fbClaimSend(i) {
  const c = _fbC.open[i];
  const action = document.getElementById('fbca' + i)?.value;
  if (!action) { alert('Выберите решение по заявке'); return; }
  const comment = (document.getElementById('fbcc' + i)?.value || '').trim();
  const title = (c.actions.find(x => x.code === action) || {}).title || action;
  if (!confirm(`Отправить решение по заявке в WB?\n\n${title}${comment && ['rejectcustom', 'approvecc1'].includes(action) ? '\n\n' + comment : ''}`)) return;
  try {
    await _fbPost('/api/feedback/claims/answer', { id: c.id, action, comment });
    _fbC.open.splice(i, 1); renderFbC();
  } catch (e) { alert('Не отправилось: ' + e.message); }
}

function renderFbR() {
  const wrap = document.getElementById('fbWrap'); const r = _fbRules || {};
  const box = (k, t, ph) => `<div class="col-md-6"><div class="card h-100"><div class="card-body">
    <h6>${t}</h6><div class="small text-secondary mb-2">По одному правилу в строке. ИИ обязан их соблюдать.</div>
    <textarea id="fbr_${k}" class="form-control form-control-sm mb-2" rows="10" placeholder="${ph}">${esc((r[k] || []).join('\n'))}</textarea>
    <button class="btn btn-sm btn-primary" onclick="fbSaveRules('${k}')">Сохранить</button> <span id="fbr_${k}_ok" class="small text-success"></span></div></div></div>`;
  wrap.innerHTML = `<div class="row g-3">
    ${box('questions', 'Ответы на вопросы', 'Например: Всегда обращаться на «Вы»\nПро совместимость отвечать только по данным карточки')}
    ${box('claims', 'Рекламации', 'Например: Товары дешевле 500 ₽ с понятной претензией — возврат без возврата товара\nБез фото — всегда просить фото')}
  </div>
  <div class="small text-secondary mt-3">Правила автоответов на отзывы — во вкладке «Отзывы и автоответы».</div>`;
}
async function fbSaveRules(k) {
  const rules = (document.getElementById('fbr_' + k)?.value || '').split('\n').map(s => s.trim()).filter(Boolean);
  try { _fbRules = await _fbPost('/api/feedback/rules', { kind: k, rules }); const ok = document.getElementById('fbr_' + k + '_ok'); if (ok) ok.textContent = 'Сохранено'; }
  catch (e) { alert('Не сохранилось: ' + e.message); }
}

// кнопка «Последние 2 месяца» в Финансах — сразу в правильном состоянии (на телефоне включена)
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('finCompactBtn')?.classList.toggle('active', _finCompact);
});
