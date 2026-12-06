// Расчёты с агентами (принципалами). Бэкенд: backend/routers/agents.py
'use strict';

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmt = n => n == null ? '' : Number(n).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = n => n == null || n === '' ? '<span class="muted">—</span>'
  : `<span class="${Number(n) < -0.004 ? 'neg' : ''}">${fmt(n)}</span>`;
const zero = n => Math.abs(Number(n) || 0) < 0.005;
const mz = n => zero(n) ? '<span class="muted">0,00</span>' : money(n);
const dt = s => s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : '';
const per = (a, b) => `${dt(a)} – ${dt(b)}`;
const MONTHS = ['', 'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь',
  'Октябрь', 'Ноябрь', 'Декабрь'];
const STATUS = { approved: 'утверждено', draft: 'черновик', new: 'новая' };
const parseNum = s => {
  const v = String(s == null ? '' : s).replace(/\s| /g, '').replace(',', '.');
  return v === '' ? 0 : Number(v);
};

let S = { state: null, agent: null, openWeek: null, me: null };

async function api(path, opts) {
  const r = await fetch('/api/agents' + path, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts));
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { showLogin(); throw new Error('Не авторизован'); }
  if (!r.ok) throw new Error(j.detail || ('Ошибка ' + r.status));
  return j;
}
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });

function toast(msg, err) {
  const t = $('toast');
  t.textContent = msg; t.className = 'toast on' + (err ? ' err' : '');
  clearTimeout(t._h); t._h = setTimeout(() => t.className = 'toast', err ? 5000 : 2500);
}
function showLogin() {
  $('main').innerHTML = `<h1>Нужен вход</h1><p class="sub">Войдите в дашборд кабинета и вернитесь на эту страницу.</p>
    <a class="btn pri" href="/">Перейти ко входу</a>`;
}
const canEdit = () => S.me && (S.me.role === 'owner' || S.me.role === 'director');

// ── Маршруты ────────────────────────────────────────────────────────────────
async function route() {
  const h = location.hash.replace(/^#/, '') || '/';
  const k = h.startsWith('/brands') ? 'brands' : h.startsWith('/control') ? 'control'
    : h.startsWith('/log') ? 'log' : 'home';
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.k === k));
  try {
    const m = h.match(/^\/agent\/(\d+)/);
    if (m) return await vAgent(+m[1]);
    if (k === 'brands') return await vBrands();
    if (k === 'control') return await vControl();
    if (k === 'log') return await vLog();
    return await vHome();
  } catch (e) {
    if (e.message !== 'Не авторизован') $('main').innerHTML = `<div class="note">${esc(e.message)}</div>`;
  }
}
window.addEventListener('hashchange', route);

async function boot() {
  try {
    const r = await fetch('/api/auth/me');
    if (!r.ok) return showLogin();
    S.me = await r.json();
  } catch (e) { return showLogin(); }
  route();
}

// ── Сводка по агентам ───────────────────────────────────────────────────────
async function vHome() {
  const st = S.state = await api('/state');
  $('cab').textContent = st.cabinet || '';
  const A = st.agents;
  const debt = A.reduce((s, a) => s + a.debt, 0);
  const pend = A.reduce((s, a) => s + a.pending_n, 0);
  const wb = st.wb || {};
  const lp = wb.last_period;
  let h = `<h1>Агенты</h1>
    <div class="sub">Недели отчётов WB по брендам каждого агента. Утвердите неделю — она попадёт в долг к выплате.</div>`;
  if (st.unassigned.length) {
    h += `<div class="note">Есть продажи брендов без агента: ${st.unassigned.map(u =>
      `<b>${esc(u.brand || '(без бренда)')}</b> ${fmt(u.goods)} ₽`).join(', ')}. <a href="#/brands">Распределить →</a></div>`;
  }
  if (wb.loading) h += `<div class="note info">Загружается отчёт WB… ${esc(wb.progress || '')}</div>`;
  if (wb.last_error) h += `<div class="note">Последняя загрузка WB с ошибкой: ${esc(wb.last_error)}</div>`;
  h += `<div class="figs">
      <div class="fig"><div class="l">Долг агентам (утверждённое − выплачено)</div><div class="v">${money(debt)} ₽</div></div>
      <div class="fig"><div class="l">Недель ждут утверждения</div><div class="v">${pend}</div></div>
      <div class="fig"><div class="l">Отчёт WB загружен по</div><div class="v">${lp ? dt(lp.to) : '—'}</div></div>
    </div>
    <div class="bar">
      <a class="btn" href="/api/agents/export/registry.xlsx">Скачать реестр (Excel)</a>
      <a class="btn" href="/api/agents/export/topay.xlsx">Реестр к оплате (Excel)</a>
      <span class="sp"></span>
      ${canEdit() ? `<button class="btn" onclick="refreshWb()">Загрузить новые недели WB</button>
      <label class="btn">Перенести реестр бухгалтерии…<input type="file" accept=".xlsx" hidden onchange="importRegistry(this)"></label>` : ''}
    </div>
    <table class="t"><thead><tr>
      <th>Агент</th><th>Бренды</th><th>Утверждено по</th>
      <th class="num">Начислено к выплате</th><th class="num">Выплачено</th><th class="num">Долг агенту</th>
      <th class="num">Ждут утверждения</th></tr></thead><tbody>`;
  for (const a of A) {
    h += `<tr class="click" onclick="location.hash='#/agent/${a.id}'">
      <td class="b">${esc(a.name)}${a.legal ? `<div class="muted small">${esc(a.legal)}</div>` : ''}</td>
      <td>${a.brands.map(b => esc(b || '(без бренда)')).join(', ') || '<span class="muted">—</span>'}</td>
      <td>${dt(a.last_approved) || '<span class="muted">—</span>'}</td>
      <td class="num">${mz(a.accrued)}</td><td class="num">${mz(a.paid)}</td>
      <td class="num b">${mz(a.debt)}</td>
      <td class="num">${a.pending_n ? `${a.pending_n} нед. · ${fmt(a.pending_sum)}` : '<span class="muted">—</span>'}</td></tr>`;
  }
  h += `<tr class="tot"><td colspan="3">Итого</td>
    <td class="num">${money(A.reduce((s, a) => s + a.accrued, 0))}</td>
    <td class="num">${money(A.reduce((s, a) => s + a.paid, 0))}</td>
    <td class="num">${money(debt)}</td><td></td></tr></tbody></table>`;
  if (st.own.length) h += `<p class="muted small">Собственные бренды кабинета (в расчёты не входят): ${st.own.map(esc).join(', ')}.</p>`;
  $('main').innerHTML = h;
}

async function refreshWb() {
  try { const r = await post('/refresh'); toast(r.detail || 'Запущено'); setTimeout(route, 1500); }
  catch (e) { toast(e.message, true); }
}

async function importRegistry(inp) {
  const f = inp.files[0]; if (!f) return;
  if (!confirm('Перенести утверждённые недели и выплаты из файла «' + f.name + '»?\n' +
    'Ранее перенесённое из реестра будет заменено. Ручные недели и платежи останутся.')) { inp.value = ''; return; }
  const fd = new FormData(); fd.append('file', f);
  try {
    const r = await fetch('/api/agents/import-registry', { method: 'POST', body: fd });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.detail || ('Ошибка ' + r.status));
    alert('Перенесено:\n' + j.report.map(x => `${x.sheet}: ${x.agent ? `${x.weeks} нед., ${x.payments} выплат` : x.note}`).join('\n'));
    route();
  } catch (e) { toast(e.message, true); }
  inp.value = '';
}

// ── Карточка агента ─────────────────────────────────────────────────────────
async function vAgent(id) {
  const a = S.agent = await api('/agent/' + id);
  const weeks = a.weeks.slice().reverse();
  const months = [...new Set(a.weeks.map(w => w.pfrom.slice(0, 7)))].reverse();
  let h = `<div class="small"><a href="#/">← Все агенты</a></div>
    <h1>${esc(a.name)}</h1>
    <div class="sub">${a.legal ? esc(a.legal) + ' · ' : ''}Бренды: ${a.brands.map(b => esc(b || '(без бренда)')).join(', ') || '—'}
      · Ставка ${(a.rate * 100).toLocaleString('ru-RU')}%
      ${canEdit() ? ` · <button class="btn link" onclick="editAgent()">изменить</button>` : ''}</div>
    <div id="agentForm"></div>
    <div class="figs">
      <div class="fig"><div class="l">Начислено к выплате (утв.)</div><div class="v">${money(a.accrued)}</div></div>
      <div class="fig"><div class="l">Выплачено</div><div class="v">${money(a.paid)}</div></div>
      <div class="fig"><div class="l">Долг агенту</div><div class="v b">${money(a.debt)}</div></div>
      <div class="fig"><div class="l">Вознаграждение агента (утв.)</div><div class="v">${money(a.fee_total)}</div></div>
    </div>
    <div class="bar">
      <select id="repMonth" style="width:auto">${months.map(m => `<option value="${m}">${MONTHS[+m.slice(5)]} ${m.slice(0, 4)}</option>`).join('')}</select>
      <button class="btn" onclick="location.href='/api/agents/export/report.xlsx?agent_id=${a.id}&month='+$('repMonth').value">Отчёт агента за месяц (Excel)</button>
    </div>
    <table class="t" id="weeks"><thead><tr>
      <th>Отчётный период</th><th class="num">К перечислению за товар</th><th class="num">ВБ продвижение</th>
      <th class="num">Транзит</th><th class="num">Прочие расходы</th><th class="num">Выплата до комиссии</th>
      <th class="num">Комиссия ${(a.rate * 100).toLocaleString('ru-RU')}%</th><th class="num">К выплате</th><th>Статус</th></tr></thead><tbody>`;
  let curM = '';
  for (const w of weeks) {
    const m = w.pfrom.slice(0, 7);
    if (m !== curM) { curM = m; h += `<tr class="month"><td colspan="9">${MONTHS[+m.slice(5)]} ${m.slice(0, 4)}</td></tr>`; }
    const key = w.pfrom + '_' + w.pto;
    const open = S.openWeek === key;
    h += `<tr class="click${open ? ' open' : ''}" onclick="toggleWeek('${key}')">
      <td>${per(w.pfrom, w.pto)}</td><td class="num">${mz(w.goods)}</td><td class="num">${mz(w.ads)}</td>
      <td class="num">${mz(w.transit)}</td><td class="num">${mz(w.other)}</td><td class="num">${money(w.base)}</td>
      <td class="num">${mz(w.fee)}</td><td class="num b">${money(w.payout)}</td>
      <td><span class="st ${w.status}">${STATUS[w.status]}</span>${w.source === 'registry' ? ' <span class="muted small">реестр</span>' : ''}</td></tr>`;
    if (open) h += `<tr><td class="det" colspan="9">${weekDetail(a, w)}</td></tr>`;
  }
  const appr = a.weeks.filter(w => w.status === 'approved');
  h += `<tr class="tot"><td>Итого утверждено</td><td class="num">${money(sum(appr, 'goods'))}</td>
    <td class="num">${money(sum(appr, 'ads'))}</td><td class="num">${money(sum(appr, 'transit'))}</td>
    <td class="num">${money(sum(appr, 'other'))}</td><td class="num">${money(sum(appr, 'base'))}</td>
    <td class="num">${money(sum(appr, 'fee'))}</td><td class="num">${money(sum(appr, 'payout'))}</td><td></td></tr>`;
  h += `</tbody></table>`;

  h += `<div class="cols2"><div><h2>Выплаты агенту</h2>`;
  if (canEdit()) {
    h += `<div class="form" style="margin-bottom:10px">
      <div><label>Дата</label><input type="date" id="pDate" value="${new Date().toISOString().slice(0, 10)}"></div>
      <div><label>Сумма, ₽</label><input class="num" id="pAmt" placeholder="0,00"></div>
      <div><label>№ платёжки</label><input id="pDoc"></div>
      <div><label>Примечание</label><input id="pNote"></div>
      <div><button class="btn pri" onclick="addPayment(${a.id})">Добавить выплату</button></div></div>`;
  }
  h += `<table class="t"><thead><tr><th>Дата</th><th class="num">Сумма</th><th>Платёжка</th><th>Примечание</th><th></th></tr></thead><tbody>`;
  for (const p of a.payments.slice().reverse()) {
    h += `<tr><td>${dt(p.pay_date)}</td><td class="num">${money(p.amount)}</td><td>${esc(p.doc)}</td>
      <td class="muted">${esc(p.note)}</td>
      <td>${canEdit() && p.source !== 'registry' ? `<button class="btn link" onclick="delPayment(${p.id})">удалить</button>` : ''}</td></tr>`;
  }
  if (!a.payments.length) h += `<tr><td colspan="5" class="muted">Выплат пока нет</td></tr>`;
  h += `<tr class="tot"><td>Итого</td><td class="num">${money(a.paid)}</td><td colspan="3"></td></tr></tbody></table></div>`;

  // реклама: удержано по неделям vs факт по артикулам
  const held = {};
  a.weeks.forEach(w => { const m = w.pfrom.slice(0, 7); held[m] = (held[m] || 0) + w.ads; });
  const fact = {}; (a.ads_fact || []).forEach(x => fact[x.month] = x.spend);
  const ms = [...new Set([...Object.keys(held), ...Object.keys(fact)])].sort().reverse();
  h += `<div><h2>Реклама: удержано и факт</h2>
    <p class="muted small" style="margin-top:-4px">Факт — расход кампаний по артикулам брендов агента (справочно, для сверки с пополнениями).</p>
    <table class="t"><thead><tr><th>Месяц</th><th class="num">Удержано по неделям</th><th class="num">Факт расход</th><th class="num">Разница</th></tr></thead><tbody>`;
  for (const m of ms) {
    const d = (fact[m] || 0) - (held[m] || 0);
    h += `<tr><td>${MONTHS[+m.slice(5)]} ${m.slice(0, 4)}</td><td class="num">${mz(held[m] || 0)}</td>
      <td class="num">${fact[m] == null ? '<span class="muted">—</span>' : mz(fact[m])}</td>
      <td class="num">${fact[m] == null ? '' : money(d)}</td></tr>`;
  }
  if (!ms.length) h += `<tr><td colspan="4" class="muted">Нет данных</td></tr>`;
  h += `</tbody></table></div></div>`;
  $('main').innerHTML = h;
}
const sum = (arr, k) => arr.reduce((s, x) => s + (Number(x[k]) || 0), 0);

function weekDetail(a, w) {
  const p = w.parts;
  const ro = !canEdit() || w.status === 'approved';
  let h = `<div class="cols2"><div>
    <table class="breakdown"><tbody>
      <tr><td>К перечислению за товар (WB, бренды агента)</td><td class="num">${w.wb_goods == null ? '—' : fmt(w.wb_goods)}</td></tr>
      ${w.qty != null ? `<tr><td class="muted">Продано, шт (нетто)</td><td class="num muted">${w.qty}</td></tr>` : ''}
      <tr><td colspan="2" class="muted small" style="padding-top:8px">Прочие расходы из отчёта WB:</td></tr>`;
  if (p) {
    h += `<tr><td>Логистика / доставка</td><td class="num">${fmt(p.logist)}</td></tr>
      <tr><td>Штрафы</td><td class="num">${fmt(p.penalty)}</td></tr>
      <tr><td>Платная приёмка</td><td class="num">${fmt(p.acceptance)}</td></tr>
      <tr><td>Баллы за отзывы</td><td class="num">${fmt(p.cashback)}</td></tr>
      <tr><td>Хранение</td><td class="num">${fmt(p.storage)}</td></tr>`;
  } else h += `<tr><td colspan="2" class="muted">нет данных WB за этот период</td></tr>`;
  h += `<tr><td>Корректировка бухгалтера</td><td class="num">${fmt(w.other_adj)}</td></tr>
      <tr><td class="b">Прочие расходы, итого</td><td class="num b">${fmt(w.other)}</td></tr>
      <tr><td class="muted small" style="padding-top:8px">Справочно: «возмещение издержек по перемещению»<br>(WB с кабинета не удерживает)</td>
        <td class="num muted small" style="padding-top:8px">${fmt(w.rebill)}</td></tr>
    </tbody></table></div><div>`;
  if (w.status === 'approved') {
    h += `<p><span class="st approved">Утверждено</span> ${esc(w.approved_by || '')} ${w.approved_at ? dt(w.approved_at.slice(0, 10)) : ''}</p>
      ${w.note ? `<p class="muted">${esc(w.note)}</p>` : ''}
      <p class="muted small">Цифры утверждённой недели зафиксированы и не пересчитываются.</p>
      ${canEdit() && w.source !== 'registry' ? `<button class="btn" onclick="reopenWeek('${w.pfrom}','${w.pto}')">Снять утверждение</button>` : ''}`;
  } else {
    h += `<div class="form" style="grid-template-columns:1fr 1fr">
      <div><label>ВБ продвижение (пополнение), ₽</label><input class="num" id="wAds" value="${zero(w.ads) ? '' : fmt(w.ads)}" ${ro ? 'readonly' : ''}></div>
      <div><label>Транзитные поставки, ₽</label><input class="num" id="wTr" value="${zero(w.transit) ? '' : fmt(w.transit)}" ${ro ? 'readonly' : ''}></div>
      <div><label>Корректировка прочих, ₽ (+/−)</label><input class="num" id="wAdj" value="${zero(w.other_adj) ? '' : fmt(w.other_adj)}" ${ro ? 'readonly' : ''}></div>
      <div><label>Примечание</label><input id="wNote" value="${esc(w.note)}" ${ro ? 'readonly' : ''}></div>
    </div>
    ${canEdit() ? `<div class="bar" style="margin-top:12px">
      <button class="btn" onclick="saveWeek('${w.pfrom}','${w.pto}')">Сохранить</button>
      <button class="btn pri" onclick="approveWeek('${w.pfrom}','${w.pto}')">Утвердить неделю</button></div>` : ''}
    <p class="muted small">Комиссия = (к перечислению − удержания) × ${(a.rate * 100).toLocaleString('ru-RU')}%, если результат больше нуля.</p>`;
  }
  return h + `</div></div>`;
}

function toggleWeek(key) {
  S.openWeek = S.openWeek === key ? null : key;
  vAgent(S.agent.id);
}

function weekBody(pfrom, pto) {
  return { agent_id: S.agent.id, pfrom, pto, ads: parseNum($('wAds').value), transit: parseNum($('wTr').value),
    other_adj: parseNum($('wAdj').value), note: $('wNote').value };
}
async function saveWeek(pfrom, pto) {
  try { await post('/week', weekBody(pfrom, pto)); toast('Сохранено'); vAgent(S.agent.id); }
  catch (e) { toast(e.message, true); }
}
async function approveWeek(pfrom, pto) {
  try {
    await post('/week', weekBody(pfrom, pto));
    await post('/week/approve', { agent_id: S.agent.id, pfrom, pto });
    toast('Неделя утверждена'); vAgent(S.agent.id);
  } catch (e) { toast(e.message, true); }
}
async function reopenWeek(pfrom, pto) {
  if (!confirm('Снять утверждение? Неделя снова станет черновиком и пересчитается по данным WB.')) return;
  try { await post('/week/reopen', { agent_id: S.agent.id, pfrom, pto }); vAgent(S.agent.id); }
  catch (e) { toast(e.message, true); }
}
async function addPayment(id) {
  const amount = parseNum($('pAmt').value);
  if (!amount) return toast('Укажите сумму', true);
  try {
    await post('/payment', { agent_id: id, pay_date: $('pDate').value, amount, doc: $('pDoc').value, note: $('pNote').value });
    toast('Выплата добавлена'); vAgent(id);
  } catch (e) { toast(e.message, true); }
}
async function delPayment(pid) {
  if (!confirm('Удалить выплату?')) return;
  try { await api('/payment/' + pid, { method: 'DELETE' }); vAgent(S.agent.id); }
  catch (e) { toast(e.message, true); }
}
function editAgent() {
  const a = S.agent;
  $('agentForm').innerHTML = `<div class="form" style="margin:6px 0 10px;max-width:820px">
    <div><label>Название</label><input id="aName" value="${esc(a.name)}"></div>
    <div><label>Юр. лицо / ИП</label><input id="aLegal" value="${esc(a.legal)}"></div>
    <div><label>Ставка, %</label><input class="num" id="aRate" value="${(a.rate * 100).toLocaleString('ru-RU')}"></div>
    <div><button class="btn pri" onclick="saveAgent(${a.id})">Сохранить</button></div></div>`;
}
async function saveAgent(id) {
  try {
    await post('/agent', { id, name: $('aName').value, legal: $('aLegal').value, rate: parseNum($('aRate').value) });
    toast('Сохранено'); id ? vAgent(id) : vBrands();
  } catch (e) { toast(e.message, true); }
}

// ── Бренды ──────────────────────────────────────────────────────────────────
async function vBrands() {
  const r = await api('/brands');
  const opts = (sel, own) => `<option value="">— не распределён —</option>
    <option value="own" ${own ? 'selected' : ''}>Собственный бренд кабинета</option>
    ${r.agents.map(a => `<option value="agent:${a.id}" ${sel === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}`;
  let h = `<h1>Бренды</h1>
    <div class="sub">Каждый бренд из отчёта WB закреплён за агентом или за кабинетом. Продажи бренда без агента в расчёты не попадают.</div>
    <table class="t"><thead><tr><th>Бренд в отчёте WB</th><th class="num">К перечислению за сезон</th><th class="num">Шт</th>
      <th>Продажи</th><th style="width:300px">Кому принадлежит</th></tr></thead><tbody>`;
  for (const b of r.brands) {
    h += `<tr${b.assigned ? '' : ' style="background:#fffaf0"'}><td class="b">${esc(b.brand || '(без бренда — напр. платная доставка)')}</td>
      <td class="num">${mz(b.goods)}</td><td class="num">${b.qty || ''}</td>
      <td class="muted small">${b.first ? per(b.first, b.last) : ''}</td>
      <td>${canEdit() ? `<select onchange="setBrand(${esc(JSON.stringify(b.brand))}, this.value)">${opts(b.agent_id, b.own)}</select>`
        : esc(b.own ? 'Собственный' : (r.agents.find(a => a.id === b.agent_id) || {}).name || '—')}</td></tr>`;
  }
  h += `</tbody></table>`;
  if (canEdit()) {
    h += `<h2>Новый агент</h2><div class="form" style="max-width:820px">
      <div><label>Название</label><input id="aName"></div>
      <div><label>Юр. лицо / ИП</label><input id="aLegal"></div>
      <div><label>Ставка, %</label><input class="num" id="aRate" value="7"></div>
      <div><button class="btn pri" onclick="saveAgent(0)">Добавить агента</button></div></div>`;
  }
  $('main').innerHTML = h;
}
async function setBrand(brand, owner) {
  try { await post('/brand', { brand, owner }); toast('Сохранено'); }
  catch (e) { toast(e.message, true); vBrands(); }
}

// ── Сверка с WB ─────────────────────────────────────────────────────────────
async function vControl() {
  const r = await api('/control');
  let h = `<h1>Сверка с WB</h1>
    <div class="sub">По каждой неделе: сколько WB перечислил кабинету и как это делится между агентами и собственными брендами.</div>
    <table class="t"><thead><tr><th>Период</th><th class="num">К перечислению за товар (все бренды)</th>
      <th class="num">Логистика, штрафы, приёмка, баллы</th><th class="num">Удержания WB (реклама, подписки)</th>
      <th class="num">Расчёт: к оплате</th><th class="num">WB перечислил</th><th class="num">Разница</th>
      <th class="num">Агенты</th><th class="num">Собственные</th><th class="num">Не распределено</th></tr></thead><tbody>`;
  for (const w of r.weeks.slice().reverse()) {
    h += `<tr><td>${per(w.pfrom, w.pto)}</td><td class="num">${mz(w.goods)}</td><td class="num">${mz(w.other)}</td>
      <td class="num">${mz(w.deduction)}</td><td class="num">${money(w.calc)}</td>
      <td class="num">${w.bank == null ? '<span class="muted">—</span>' : money(w.bank)}</td>
      <td class="num">${w.diff == null ? '' : (Math.abs(w.diff) < 1 ? '<span class="muted">0,00</span>' : money(w.diff))}</td>
      <td class="num">${mz(w.agents)}</td><td class="num">${mz(w.own)}</td><td class="num">${mz(w.unassigned)}</td></tr>`;
  }
  if (!r.weeks.length) h += `<tr><td colspan="10" class="muted">Отчёт WB ещё не загружен</td></tr>`;
  h += `</tbody></table><p class="muted small">Небольшая разница (сотни рублей) — комиссия программы лояльности, она не привязана к бренду.</p>`;
  $('main').innerHTML = h;
}

// ── Журнал ──────────────────────────────────────────────────────────────────
async function vLog() {
  const r = await api('/log');
  const names = { approve: 'Утверждение недели', reopen: 'Снятие утверждения', week: 'Правка недели',
    payment: 'Выплата', 'payment-delete': 'Удаление выплаты', brand: 'Бренд', agent: 'Агент',
    'import-registry': 'Перенос реестра' };
  let h = `<h1>Журнал действий</h1><div class="sub">Кто и когда менял расчёты. Последние 200 записей.</div>
    <table class="t"><thead><tr><th style="width:150px">Когда (UTC)</th><th style="width:120px">Кто</th><th style="width:180px">Действие</th><th>Подробности</th></tr></thead><tbody>`;
  for (const x of r.log) h += `<tr><td>${esc(x.at.replace('T', ' '))}</td><td>${esc(x.who)}</td>
    <td>${esc(names[x.action] || x.action)}</td><td class="muted small">${esc(x.detail)}</td></tr>`;
  if (!r.log.length) h += `<tr><td colspan="4" class="muted">Пока пусто</td></tr>`;
  $('main').innerHTML = h + `</tbody></table>`;
}

boot();
