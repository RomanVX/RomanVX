// Расчёты с принципалами (в коде — agents). Бэкенд: backend/routers/agents.py
// Вид повторяет реестр бухгалтерии в Excel: лист на принципала, недели строками,
// итоги сверху, ввод прямо в ячейках.
'use strict';

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const zero = n => Math.abs(Number(n) || 0) < 0.005;
const fmt = n => Number(n).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// как в Excel: ноль — пустая ячейка, минус — красным
const cell = n => n == null || zero(n) ? '' : `<span class="${Number(n) < 0 ? 'neg' : ''}">${fmt(n)}</span>`;
const dt = s => s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : '';
const per = (a, b) => `${dt(a)}-${dt(b)}`;
const pct = r => (Math.round(r * 10000) / 100).toLocaleString('ru-RU') + '%';
const parseNum = s => {
  const v = String(s == null ? '' : s).replace(/[\s ]/g, '').replace(',', '.');
  return v === '' ? 0 : Number(v);
};
const sum = (arr, f) => arr.reduce((s, x) => s + (Number(f(x)) || 0), 0);

let S = { state: null, agent: null, me: null };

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

// ── Ярлыки листов (как вкладки Excel) ───────────────────────────────────────
function renderTabs(key) {
  const A = (S.state && S.state.agents) || [];
  const t = (k, href, label, cls) => `<a href="${href}" class="${cls || ''}${k === key ? ' on' : ''}">${label}</a>`;
  $('tabs').innerHTML = t('home', '#/', 'Свод') +
    A.map(a => t('a' + a.id, '#/agent/' + a.id, esc(a.name))).join('') +
    '<span class="sp"></span>' +
    t('brands', '#/brands', 'Бренды', 'aux') + t('control', '#/control', 'Сверка с WB', 'aux') +
    t('log', '#/log', 'Журнал', 'aux');
}

async function route() {
  const h = location.hash.replace(/^#/, '') || '/';
  try {
    if (!S.state) S.state = await api('/state');
    $('cab').textContent = S.state.cabinet || '';
    const m = h.match(/^\/agent\/(\d+)/);
    const key = m ? 'a' + m[1] : h.startsWith('/brands') ? 'brands' : h.startsWith('/control') ? 'control'
      : h.startsWith('/log') ? 'log' : 'home';
    renderTabs(key);
    if (m) return await vAgent(+m[1]);
    if (key === 'brands') return await vBrands();
    if (key === 'control') return await vControl();
    if (key === 'log') return await vLog();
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

// ── Свод ────────────────────────────────────────────────────────────────────
async function vHome() {
  const st = S.state = await api('/state');
  renderTabs('home');
  const A = st.agents;
  const wb = st.wb || {};
  let h = `<div class="head"><h1>Свод по принципалам</h1>
    <span class="muted">отчёт WB загружен по ${wb.last_period ? dt(wb.last_period.to) : '—'}</span></div>`;
  if (wb.loading) h += `<div class="note info">Загружается отчёт WB… ${esc(wb.progress || '')}</div>`;
  if (wb.last_error) h += `<div class="note">Загрузка WB с ошибкой: ${esc(wb.last_error)}</div>`;
  if (st.unassigned.length) {
    h += `<div class="note">Продажи брендов без принципала: ${st.unassigned.map(u =>
      `<b>${esc(u.brand || '(без бренда)')}</b> ${fmt(u.goods)}`).join(', ')}. <a href="#/brands">Распределить</a></div>`;
  }
  h += `<table class="x"><thead><tr><th>Принципал</th><th class="num">Сумма к выплате</th>
      <th class="num">Переведено средств</th><th class="num">Долг (нарастающим итогом)</th>
      <th>Утверждено по</th><th class="num">Не утверждено недель</th></tr></thead><tbody>`;
  for (const a of A) {
    h += `<tr><td><a href="#/agent/${a.id}">${esc(a.name)}</a></td>
      <td class="num">${cell(a.accrued)}</td><td class="num">${cell(a.paid)}</td>
      <td class="num b">${cell(a.debt)}</td><td>${dt(a.last_approved)}</td>
      <td class="num">${a.pending_n || ''}</td></tr>`;
  }
  h += `</tbody><tfoot><tr><td>Итого</td><td class="num">${cell(sum(A, a => a.accrued))}</td>
    <td class="num">${cell(sum(A, a => a.paid))}</td><td class="num">${cell(sum(A, a => a.debt))}</td>
    <td></td><td></td></tr></tfoot></table>
    <div class="bar" style="margin-top:16px">
      <a class="btn" href="/api/agents/export/registry.xlsx">Скачать реестр (Excel)</a>
      <a class="btn" href="/api/agents/export/topay.xlsx">К оплате (Excel)</a>
      <span class="sp"></span>
      ${canEdit() ? `<label class="btn">Загрузить реестр бухгалтерии…<input type="file" accept=".xlsx" hidden onchange="importRegistry(this)"></label>
      <button class="btn" onclick="refreshWb()">Обновить из WB</button>` : ''}
    </div>`;
  if (st.own.length) h += `<p class="muted small">Свои бренды кабинета (в расчёт не входят): ${st.own.map(esc).join(', ')}.</p>`;
  $('main').innerHTML = h;
}

async function refreshWb() {
  try { const r = await post('/refresh'); toast(r.detail || 'Запущено'); setTimeout(route, 1500); }
  catch (e) { toast(e.message, true); }
}

async function importRegistry(inp) {
  const f = inp.files[0]; if (!f) return;
  if (!confirm('Загрузить недели и выплаты из файла «' + f.name + '»?\n' +
    'Ранее загруженное из реестра заменится. Внесённое на сайте вручную останется.')) { inp.value = ''; return; }
  const fd = new FormData(); fd.append('file', f);
  try {
    const r = await fetch('/api/agents/import-registry', { method: 'POST', body: fd });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.detail || ('Ошибка ' + r.status));
    alert('Загружено:\n' + j.report.map(x => `${x.sheet}: ${x.agent ? `${x.weeks} нед., ${x.payments} выплат` : x.note}`).join('\n'));
    S.state = null; route();
  } catch (e) { toast(e.message, true); }
  inp.value = '';
}

// ── Лист принципала: те же колонки, что в реестре ───────────────────────────────
// Выплата относится к неделе, в которую попала её дата; если позже последней
// недели — к последней.
function paidByWeek(weeks, pays) {
  const out = weeks.map(() => []);
  if (!weeks.length) return out;
  for (const p of pays) {
    let i = weeks.findIndex(w => w.pfrom <= p.pay_date && p.pay_date <= w.pto);
    if (i < 0) for (let k = weeks.length - 1; k >= 0; k--) if (weeks[k].pfrom <= p.pay_date) { i = k; break; }
    if (i < 0) i = 0;
    out[i].push(p);
  }
  return out;
}

function breakdownTitle(w) {
  const p = w.parts;
  if (!p) return 'Нет данных WB за период';
  return `Прочие расходы из отчёта WB:\nлогистика ${fmt(p.logist)}\nштрафы ${fmt(p.penalty)}\n` +
    `платная приёмка ${fmt(p.acceptance)}\nбаллы за отзывы ${fmt(p.cashback)}\nхранение ${fmt(p.storage)}` +
    (zero(w.other_adj) ? '' : `\nкорректировка ${fmt(w.other_adj)}`);
}

async function vAgent(id) {
  const a = S.agent = await api('/agent/' + id);
  const W = a.weeks;
  const P = paidByWeek(W, a.payments);
  const ed = canEdit();
  const appr = W.filter(w => w.status === 'approved');
  let bal = 0;

  let h = `<div class="head"><h1>${esc(a.name)}</h1>
      <span class="muted">${a.legal ? esc(a.legal) + ' · ' : ''}бренды: ${a.brands.map(b => esc(b || 'без бренда')).join(', ') || '—'}
      · вознаграждение ${pct(a.rate)}</span>
      ${ed ? `<button class="btn link" onclick="editAgent()">изменить</button>` : ''}</div>
    <div id="agentForm"></div>
    <div class="scroll"><table class="x reg"><thead>
      <tr><th rowspan="2" class="per">Отчётный период</th>
        <th rowspan="2" class="num">К перечислению Продавцу за реализованный Товар</th>
        <th colspan="4" class="grp">Штрафы и удержания</th>
        <th rowspan="2" class="num">Выплата до удержания комиссии агента</th>
        <th rowspan="2" class="num">Сумма агентского вознаграждения ${pct(a.rate)}</th>
        <th rowspan="2" class="num">Сумма к выплате</th>
        <th rowspan="2" class="num">Переведено средств</th>
        <th rowspan="2" class="num">Сумма к перечислению нарастающим итогом</th>
        <th rowspan="2" class="st-h"></th></tr>
      <tr><th class="num">Всего</th><th class="num">ВБ продвижение</th><th class="num">Транзитные поставки</th>
        <th class="num">Прочие расходы</th></tr>
      <tr class="tot"><td>Итого</td>
        <td class="num">${cell(sum(appr, w => w.goods))}</td>
        <td class="num">${cell(sum(appr, w => w.deductions))}</td>
        <td class="num">${cell(sum(appr, w => w.ads))}</td>
        <td class="num">${cell(sum(appr, w => w.transit))}</td>
        <td class="num">${cell(sum(appr, w => w.other))}</td>
        <td class="num">${cell(sum(appr, w => w.base))}</td>
        <td class="num">${cell(sum(appr, w => w.fee))}</td>
        <td class="num">${cell(sum(appr, w => w.payout))}</td>
        <td class="num">${cell(a.paid)}</td>
        <td class="num">${cell(a.debt)}</td><td></td></tr>
    </thead><tbody>`;

  W.forEach((w, i) => {
    const ok = w.status === 'approved';
    const paid = sum(P[i], p => p.amount);
    if (ok) bal += w.payout;
    bal -= paid;
    const open = ed && !ok;
    const inp = (f, v) => `<input class="c" data-w="${i}" data-f="${f}" value="${zero(v) ? '' : fmt(v)}"
      onfocus="this.select()" onkeydown="if(event.key==='Enter')this.blur()" onchange="cellChange(this)">`;
    const payTitle = P[i].map(p => `${dt(p.pay_date)} — ${fmt(p.amount)}${p.doc ? ' п/п ' + p.doc : ''}`).join('\n');
    h += `<tr class="${ok ? '' : 'draft'}">
      <td class="per">${per(w.pfrom, w.pto)}</td>
      <td class="num">${cell(w.goods)}</td>
      <td class="num">${cell(w.deductions)}</td>
      <td class="num${open ? ' in' : ''}">${open ? inp('ads', w.ads) : cell(w.ads)}</td>
      <td class="num${open ? ' in' : ''}">${open ? inp('transit', w.transit) : cell(w.transit)}</td>
      <td class="num${open ? ' in' : ''}" title="${esc(breakdownTitle(w))}">${open ? inp('other', w.other) : cell(w.other)}</td>
      <td class="num">${cell(w.base)}</td>
      <td class="num">${cell(w.fee)}</td>
      <td class="num b">${cell(w.payout)}</td>
      <td class="num${ed ? ' in' : ''}" title="${esc(payTitle)}">${ed
        ? `<span class="pv" onclick="payCell(${i})">${cell(paid) || '<span class="ph">+</span>'}</span>` : cell(paid)}</td>
      <td class="num">${cell(bal)}</td>
      <td class="st-c">${ok ? `<span class="ok" title="Утверждено${w.approved_by ? ': ' + esc(w.approved_by) : ''}${
        w.source === 'registry' ? ' (из реестра)' : ''}">✓</span>${ed && w.source !== 'registry'
        ? ` <button class="btn link sm" onclick="reopenWeek(${i})" title="Снять утверждение">×</button>` : ''}`
        : ed ? `<button class="btn sm" onclick="approveWeek(${i})">Утвердить</button>` : '<span class="muted small">не утв.</span>'}</td>
    </tr>`;
  });
  if (!W.length) h += `<tr><td colspan="12" class="muted">Недель пока нет</td></tr>`;
  h += `</tbody></table></div>
    <p class="muted small">Серым — недели, ещё не утверждённые бухгалтерией: цифры из отчёта WB, в долг не входят.
    ${ed ? 'Реклама, транзит, прочие и переведённые суммы вводятся прямо в ячейках.' : ''}
    Наведите на «Прочие расходы», чтобы увидеть, из чего они сложились.</p>
    <div class="bar">
      <select id="repMonth" style="width:auto">${[...new Set(W.map(w => w.pfrom.slice(0, 7)))].reverse()
        .map(m => `<option value="${m}">${m.slice(5)}.${m.slice(0, 4)}</option>`).join('')}</select>
      <button class="btn" onclick="location.href='/api/agents/export/report.xlsx?agent_id=${a.id}&month='+$('repMonth').value">Отчёт агента принципалу за месяц (Excel)</button>
      <span class="sp"></span>
      <a class="btn" href="/api/agents/export/registry.xlsx">Скачать реестр (Excel)</a>
    </div>
    <div id="payBox"></div>`;

  // реклама — справочно, свёрнуто
  const held = {}; W.forEach(w => { const m = w.pfrom.slice(0, 7); held[m] = (held[m] || 0) + w.ads; });
  const fact = {}; (a.ads_fact || []).forEach(x => fact[x.month] = x.spend);
  const ms = [...new Set([...Object.keys(held), ...Object.keys(fact)])].sort();
  if (ms.length) {
    h += `<details class="more"><summary>Реклама: удержано у принципала и фактический расход WB по его артикулам</summary>
      <table class="x" style="width:auto;margin-top:8px"><thead><tr><th>Месяц</th><th class="num">Удержано</th>
      <th class="num">Факт расход</th><th class="num">Разница</th></tr></thead><tbody>${ms.map(m => `<tr>
      <td>${m.slice(5)}.${m.slice(0, 4)}</td><td class="num">${cell(held[m])}</td><td class="num">${cell(fact[m])}</td>
      <td class="num">${fact[m] == null ? '' : cell((fact[m] || 0) - (held[m] || 0))}</td></tr>`).join('')}</tbody></table></details>`;
  }
  $('main').innerHTML = h;
  stickyHead();
  const sc = document.querySelector('.scroll'); if (sc) sc.scrollTop = sc.scrollHeight;
}

// Шапка из трёх строк (заголовки, подзаголовки, итоги) закреплена при прокрутке:
// каждой строке — отступ сверху по высоте предыдущих.
function stickyHead() {
  const rows = document.querySelectorAll('.reg thead tr');
  let top = 0;
  rows.forEach(tr => {
    tr.querySelectorAll('th,td').forEach(c => { if (c.rowSpan < 2 || top === 0) c.style.top = top + 'px'; });
    top += tr.getBoundingClientRect().height;
  });
}
window.addEventListener('resize', stickyHead);

function weekBody(w, patch) {
  const b = { agent_id: S.agent.id, pfrom: w.pfrom, pto: w.pto, ads: w.ads, transit: w.transit,
    other_adj: w.other_adj, note: w.note };
  return Object.assign(b, patch);
}

async function cellChange(inp) {
  const w = S.agent.weeks[+inp.dataset.w];
  const v = parseNum(inp.value);
  if (!isFinite(v)) { toast('Не число: ' + inp.value, true); return; }
  // «Прочие» вводятся итоговой суммой; храним разницу с отчётом WB
  const patch = inp.dataset.f === 'other' ? { other_adj: Math.round((v - w.other_auto) * 100) / 100 }
    : { [inp.dataset.f]: v };
  try { await post('/week', weekBody(w, patch)); vAgent(S.agent.id); }
  catch (e) { toast(e.message, true); }
}

async function approveWeek(i) {
  const w = S.agent.weeks[i];
  if (!confirm(`Утвердить ${per(w.pfrom, w.pto)}: к выплате ${fmt(w.payout)}?`)) return;
  try {
    await post('/week', weekBody(w, {}));
    await post('/week/approve', { agent_id: S.agent.id, pfrom: w.pfrom, pto: w.pto });
    toast('Утверждено'); vAgent(S.agent.id);
  } catch (e) { toast(e.message, true); }
}
async function reopenWeek(i) {
  const w = S.agent.weeks[i];
  if (!confirm(`Снять утверждение ${per(w.pfrom, w.pto)}? Строка снова посчитается по отчёту WB.`)) return;
  try { await post('/week/reopen', { agent_id: S.agent.id, pfrom: w.pfrom, pto: w.pto }); vAgent(S.agent.id); }
  catch (e) { toast(e.message, true); }
}

// «Переведено средств»: список выплат недели + добавить
function payCell(i) {
  const a = S.agent, w = a.weeks[i];
  const pays = paidByWeek(a.weeks, a.payments)[i];
  const today = new Date().toISOString().slice(0, 10);
  const d = today >= w.pfrom ? today : w.pto;
  $('payBox').innerHTML = `<div class="pay">
    <div class="b" style="margin-bottom:6px">Переведено средств · ${per(w.pfrom, w.pto)}
      <button class="btn link" style="float:right" onclick="$('payBox').innerHTML=''">закрыть</button></div>
    <table class="x" style="width:auto"><tbody>${pays.map(p => `<tr><td>${dt(p.pay_date)}</td>
      <td class="num">${cell(p.amount)}</td><td>${esc(p.doc)}</td><td class="muted small">${esc(p.note)}</td>
      <td>${p.source !== 'registry' ? `<button class="btn link" onclick="delPayment(${p.id})">удалить</button>`
        : '<span class="muted small">из реестра</span>'}</td></tr>`).join('') ||
      '<tr><td class="muted">Выплат нет</td></tr>'}</tbody></table>
    <div class="form" style="margin-top:10px">
      <div><label>Дата платежа</label><input type="date" id="pDate" value="${d}"></div>
      <div><label>Сумма</label><input class="num" id="pAmt" placeholder="0,00"></div>
      <div><label>№ платёжки</label><input id="pDoc"></div>
      <div><button class="btn pri" onclick="addPayment()">Добавить</button></div></div></div>`;
  $('pAmt').focus();
  $('payBox').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
async function addPayment() {
  const amount = parseNum($('pAmt').value);
  if (!amount || !isFinite(amount)) return toast('Укажите сумму', true);
  try {
    await post('/payment', { agent_id: S.agent.id, pay_date: $('pDate').value, amount, doc: $('pDoc').value, note: '' });
    toast('Выплата добавлена'); vAgent(S.agent.id);
  } catch (e) { toast(e.message, true); }
}
async function delPayment(pid) {
  if (!confirm('Удалить выплату?')) return;
  try { await api('/payment/' + pid, { method: 'DELETE' }); vAgent(S.agent.id); }
  catch (e) { toast(e.message, true); }
}

function editAgent() {
  const a = S.agent;
  $('agentForm').innerHTML = `<div class="form" style="margin:6px 0 12px;max-width:820px">
    <div><label>Название</label><input id="aName" value="${esc(a.name)}"></div>
    <div><label>Юр. лицо / ИП</label><input id="aLegal" value="${esc(a.legal)}"></div>
    <div><label>ИНН (для 1С)</label><input id="aInn" inputmode="numeric" maxlength="12" value="${esc(a.inn || '')}"></div>
    <div><label>Вознаграждение, %</label><input class="num" id="aRate" value="${(Math.round(a.rate * 10000) / 100).toLocaleString('ru-RU')}"></div>
    <div><button class="btn pri" onclick="saveAgent(${a.id})">Сохранить</button></div></div>`;
}
async function saveAgent(id) {
  try {
    await post('/agent', { id, name: $('aName').value, legal: $('aLegal').value, inn: $('aInn').value, rate: parseNum($('aRate').value) });
    toast('Сохранено'); S.state = null; route();
  } catch (e) { toast(e.message, true); }
}

// ── Бренды ──────────────────────────────────────────────────────────────────
async function vBrands() {
  const r = await api('/brands');
  const opts = (sel, own) => `<option value="">— не распределён —</option>
    <option value="own" ${own ? 'selected' : ''}>Свой бренд кабинета</option>
    ${r.agents.map(a => `<option value="agent:${a.id}" ${sel === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}`;
  let h = `<div class="head"><h1>Бренды</h1><span class="muted">чей бренд — тому и продажи из отчёта WB</span></div>
    <table class="x" style="max-width:900px"><thead><tr><th>Бренд в отчёте WB</th><th class="num">К перечислению с 01.06</th>
      <th style="width:280px">Чей</th></tr></thead><tbody>`;
  for (const b of r.brands) {
    h += `<tr${b.assigned ? '' : ' class="warn"'}><td>${esc(b.brand || '(без бренда — напр. платная доставка)')}</td>
      <td class="num">${cell(b.goods)}</td>
      <td>${canEdit() ? `<select onchange="setBrand(${esc(JSON.stringify(b.brand))}, this.value)">${opts(b.agent_id, b.own)}</select>`
        : esc(b.own ? 'Свой' : (r.agents.find(a => a.id === b.agent_id) || {}).name || '—')}</td></tr>`;
  }
  h += `</tbody></table>`;
  if (canEdit()) {
    h += `<h2>Новый принципал</h2><div class="form" style="max-width:820px">
      <div><label>Название</label><input id="aName"></div>
      <div><label>Юр. лицо / ИП</label><input id="aLegal"></div>
      <div><label>Вознаграждение, %</label><input class="num" id="aRate" value="7"></div>
      <div><button class="btn pri" onclick="saveAgent(0)">Добавить принципала</button></div></div>`;
  }
  $('main').innerHTML = h;
}
async function setBrand(brand, owner) {
  try { await post('/brand', { brand, owner }); toast('Сохранено'); S.state = null; }
  catch (e) { toast(e.message, true); vBrands(); }
}

// ── Сверка с WB ─────────────────────────────────────────────────────────────
async function vControl() {
  const r = await api('/control');
  let h = `<div class="head"><h1>Сверка с WB</h1><span class="muted">сколько WB перечислил за неделю и как это делится</span></div>
    <div class="scroll"><table class="x"><thead><tr><th class="per">Период</th><th class="num">К перечислению за товар</th>
      <th class="num">Логистика, штрафы, приёмка, баллы, хранение</th><th class="num">Прочие удержания WB</th>
      <th class="num">Должно прийти</th><th class="num">WB перечислил</th><th class="num">Разница</th>
      <th class="num">из товара: принципалы</th><th class="num">свои бренды</th><th class="num">не распределено</th></tr></thead><tbody>`;
  for (const w of r.weeks) {
    h += `<tr><td class="per">${per(w.pfrom, w.pto)}</td><td class="num">${cell(w.goods)}</td><td class="num">${cell(w.other)}</td>
      <td class="num">${cell(w.deduction)}</td><td class="num">${cell(w.calc)}</td>
      <td class="num">${cell(w.bank)}</td>
      <td class="num">${w.diff == null || Math.abs(w.diff) < 1 ? '' : cell(w.diff)}</td>
      <td class="num">${cell(w.agents)}</td><td class="num">${cell(w.own)}</td><td class="num">${cell(w.unassigned)}</td></tr>`;
  }
  if (!r.weeks.length) h += `<tr><td colspan="10" class="muted">Отчёт WB ещё не загружен</td></tr>`;
  h += `</tbody></table></div><p class="muted small">Разница в сотни рублей — комиссия программы лояльности, она не привязана к бренду.</p>`;
  $('main').innerHTML = h;
  const sc = document.querySelector('.scroll'); if (sc) sc.scrollTop = sc.scrollHeight;
}

// ── Журнал ──────────────────────────────────────────────────────────────────
async function vLog() {
  const r = await api('/log');
  const names = { approve: 'Утверждение недели', reopen: 'Снятие утверждения', week: 'Правка недели',
    payment: 'Выплата', 'payment-delete': 'Удаление выплаты', brand: 'Бренд', agent: 'Принципал',
    'import-registry': 'Загрузка реестра' };
  let h = `<div class="head"><h1>Журнал</h1><span class="muted">кто и когда менял расчёты</span></div>
    <table class="x"><thead><tr><th style="width:150px">Когда (UTC)</th><th style="width:120px">Кто</th><th style="width:180px">Действие</th><th>Подробности</th></tr></thead><tbody>`;
  for (const x of r.log) h += `<tr><td>${esc(x.at.replace('T', ' '))}</td><td>${esc(x.who)}</td>
    <td>${esc(names[x.action] || x.action)}</td><td class="muted small">${esc(x.detail)}</td></tr>`;
  if (!r.log.length) h += `<tr><td colspan="4" class="muted">Пока пусто</td></tr>`;
  $('main').innerHTML = h + `</tbody></table>`;
}

boot();
