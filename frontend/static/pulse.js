// ═══ Пульс и Отчёты (Дашборд 2.0) ════════════════════════════════════════════
// Пульс: 8 цифр недели к прошлой, вердикт, «Что горит» по ₽ под угрозой,
// график заказов 28 дней, кто вырос/упал. Бэкенд: /api/tools/pulse → pulse.py.
// Отчёты: Excel за неделю для клиента — /api/tools/report/week.

const PULSE = { mp: localStorage.getItem('rnp_mp') || 'all', principal: localStorage.getItem('rnp_principal') || '',
  data: null, showAll: false, chart: null, principals: null };

const _PULSE_KIND = {
  loss: ['bi-graph-down-arrow', 'bad'], drop: ['bi-arrow-down-right', 'bad'], oos: ['bi-box-seam', 'warn'],
  drr: ['bi-megaphone', 'warn'], conv: ['bi-funnel', 'warn'], rating: ['bi-star-half', 'warn'],
};

async function loadPulse(refresh) {
  const wrap = document.getElementById('pulseWrap');
  if (!wrap) return;
  if (PULSE.data && !refresh) { renderPulse(); return; }
  if (!PULSE.data) wrap.innerHTML = `<div class="rnp-empty"><span class="spinner-border spinner-border-sm"></span> Считаем неделю…</div>`;
  const tax = +(localStorage.getItem('rnp_tax') || 0) / 100;
  try {
    const d = await fetchJSON(`/api/tools/pulse?mp=${PULSE.mp}&tax=${tax}&principal=${encodeURIComponent(PULSE.principal)}`, 120000);
    if (d.error) throw new Error(d.error);
    if ((d.meta || {}).principals) PULSE.principals = d.meta.principals;
    PULSE.data = d; renderPulse();
  } catch (e) {
    wrap.innerHTML = `<div class="rnp-empty rnp-err">Не удалось посчитать: ${esc(String(e.message || e))}
      <button class="btn btn-sm btn-outline-secondary ms-2" onclick="loadPulse(true)">Повторить</button></div>`;
  }
}

function pulseMp(v) { PULSE.mp = v; localStorage.setItem('rnp_mp', v); PULSE.data = null; loadPulse(true); }
function pulsePrincipal(v) {
  PULSE.principal = v; localStorage.setItem('rnp_principal', v);
  if (typeof RNP !== 'undefined') { RNP.principal = v; RNP.items = []; RNP.data = null; }
  PULSE.data = null; loadPulse(true);
}
function _principalSel(cur, fn) {
  const ps = PULSE.principals;
  if (!ps || !ps.length) return '';
  return `<select class="rnp-sel" onchange="${fn}(this.value)"><option value="">Все принципалы</option>${ps.map(p =>
    `<option ${cur === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>`;
}

function _pulseVal(k, v) {
  if (v === null || v === undefined) return '—';
  if (k.u === '%') return (v * 100).toFixed(1).replace('.', ',') + '<small>%</small>';
  if (k.u === 'дн') return Math.round(v) + '<small> дн</small>';
  return _rnpFmt(v, 'rub') + (k.u === '₽' ? '<small> ₽</small>' : '<small> шт</small>');
}

function pulseOpenRnp(sku) {
  if (typeof RNP !== 'undefined') { RNP.q = sku; RNP.offset = 0; RNP.open.add(sku); RNP.items = []; }
  goNav('rnp', 'nsGoods');
  if (typeof loadRnp === 'function') loadRnp(true);
}

function renderPulse() {
  const wrap = document.getElementById('pulseWrap');
  const d = PULSE.data;
  if (!wrap || !d) return;
  const days = d.days || [];
  const f = x => x ? `${x.slice(8, 10)}.${x.slice(5, 7)}` : '';
  const hasOz = ((typeof _cab !== 'undefined' && _cab && _cab.marketplaces) || []).includes('OZON');
  const seg = hasOz ? `<div class="rnp-seg">${[['all', 'Все'], ['WB', 'WB'], ['Ozon', 'Ozon']].map(([v, l]) =>
    `<button class="${PULSE.mp === v ? 'on' : ''}" onclick="pulseMp('${v}')">${l}</button>`).join('')}</div>` : '';
  const tiles = d.kpis.map(k => {
    let dl = '';
    if (k.v !== null && k.p) {
      const ch = k.v / k.p - 1;
      if (Math.abs(ch) < 0.02) dl = '<span class="pl-dl n">≈ как неделей раньше</span>';
      else {
        const good = k.dir === 0 ? null : (ch > 0) === (k.dir > 0);
        dl = `<span class="pl-dl ${good === null ? 'n' : good ? 'g' : 'b'}">${ch > 0 ? '▲' : '▼'} ${Math.abs(ch * 100).toFixed(0)}%</span>
          <span class="pl-prev">было ${_pulseVal(k, k.p).replace(/<[^>]+>/g, '')}</span>`;
      }
    } else if (k.k === 'cover' && k.v === null) dl = '<span class="pl-prev">история остатков копится</span>';
    else if ((k.k === 'profit' || k.k === 'margin') && k.v === null) dl = '<span class="pl-prev">ждём юнит-экономику</span>';
    else if (k.k === 'drr' && k.v === null) dl = '<span class="pl-prev">реклама по дням собирается</span>';
    const cs = (d.meta || {}).cogs_share;
    if ((k.k === 'profit' || k.k === 'margin') && k.v !== null && cs !== undefined && cs < 90)
      dl += `<span class="pl-prev pl-warn" title="У остальных товаров прибыль посчитана до закупки — она завышена">себестоимость у ${cs}% выручки</span>`;
    const neg = (k.k === 'profit' || k.k === 'margin') && k.v !== null && k.v < 0;
    return `<div class="pl-tile"><div class="pl-l">${k.l}</div>
      <div class="pl-v ${neg ? 'bad' : ''}">${_pulseVal(k, k.v)}</div><div class="pl-d">${dl}</div></div>`;
  }).join('');
  const al = PULSE.showAll ? d.alerts : d.alerts.slice(0, 8);
  const alerts = al.length ? al.map(a => {
    const [ic, cls] = _PULSE_KIND[a.kind] || ['bi-exclamation-circle', 'warn'];
    return `<div class="pl-al" onclick="pulseOpenRnp('${esc(a.sku).replace(/'/g, "\\'")}')">
      <div class="pl-ic ${cls}"><i class="bi ${ic}"></i></div>
      ${a.nm ? `<img src="${wbPhotoUrl(a.nm)}" loading="lazy" onerror="this.remove()">` : ''}
      <div class="pl-at"><b>${esc(a.title)}</b> · ${esc(a.sku)}${a.principal && !PULSE.principal ? `<span class="pl-pr">${esc(a.principal)}</span>` : ''}<div>${esc(a.text)}</div><div class="pl-act"><i class="bi bi-arrow-return-right"></i> ${esc(a.act)}</div></div>
      <div class="pl-dmg">${_rnpFmt(a.dmg, 'rub')} ₽<span>под угрозой</span></div></div>`;
  }).join('') : '<div class="pl-ok"><i class="bi bi-check2-circle"></i> Ничего не горит — все артикулы в своей норме</div>';
  const more = d.alerts.length > 8 ? `<button class="rnp-more" onclick="PULSE.showAll=!PULSE.showAll;renderPulse()">${PULSE.showAll ? 'Свернуть' : 'Показать все · ' + d.alerts_total}</button>` : '';
  const mv = (rows, up) => rows.map(r => `<div class="pl-mv" onclick="pulseOpenRnp('${esc(r.sku).replace(/'/g, "\\'")}')">
    <span>${esc(r.sku)}</span><b class="${up ? 'g' : 'b'}">${r.delta > 0 ? '+' : '−'}${_rnpFmt(Math.abs(r.delta), 'rub')} ₽</b></div>`).join('') || '<div class="pl-prev">—</div>';
  wrap.innerHTML = `
    <div class="rnp-bar"><div class="rnp-title"><h5>Пульс</h5><span>неделя ${f(days[7])}–${f(days[13])} против ${f(days[0])}–${f(days[6])}</span></div>
      ${seg}${_principalSel(PULSE.principal, 'pulsePrincipal')}<button class="rnp-ico ms-auto" title="Обновить" onclick="loadPulse(true)"><i class="bi bi-arrow-clockwise"></i></button></div>
    ${d.verdict ? `<div class="pl-verdict"><i class="bi bi-lightning-charge"></i> ${esc(d.verdict)}</div>` : ''}
    <div class="pl-grid">${tiles}</div>
    ${_pulseSplit(d)}
    <div class="pl-cols">
      <div class="pl-card"><div class="pl-h">Что горит <span>${d.alerts_total ? `${d.alerts_total} сигналов · ${_rnpFmt(d.dmg_total, 'rub')} ₽ под угрозой за неделю` : ''}</span></div>${alerts}${more}</div>
      <div class="pl-side">
        <div class="pl-card"><div class="pl-h">Заказы за 4 недели <span>₽ в день</span></div><div style="height:180px"><canvas id="pulseChart"></canvas></div></div>
        <div class="pl-card"><div class="pl-h">Выросли за неделю</div>${mv(d.movers.up, true)}</div>
        <div class="pl-card"><div class="pl-h">Упали за неделю</div>${mv(d.movers.down, false)}</div>
      </div>
    </div>`;
  _pulseChart(d.chart);
}

function pulsePick(name) {
  if (PULSE.data && PULSE.data.split_by === 'principal') pulsePrincipal(name);
  else if (typeof setGlobalBrand === 'function') setGlobalBrand(name);
}

function _pulseSplit(d) {
  const rows = d.split || [];
  if (rows.length < 2) return '';
  const pr = d.split_by === 'principal';
  const pct = (a, b) => b ? `<span class="pl-dl ${a >= b ? 'g' : 'b'}">${a >= b ? '▲' : '▼'} ${Math.abs((a / b - 1) * 100).toFixed(0)}%</span>` : '';
  return `<div class="pl-card pl-split"><div class="pl-h">${pr ? 'По принципалам' : 'По брендам'} <span>неделя к прошлой · клик — открыть только его</span></div>
    <div class="rnp-scroll"><table class="rnp-t pl-tb"><thead><tr><th class="rnp-l">${pr ? 'Принципал' : 'Бренд'}</th><th>Заказы</th><th>к прошлой</th>
      <th>Прибыль ≈</th><th>Маржа ≈</th><th>ДРР</th><th>Горит</th></tr></thead><tbody>
    ${rows.map(r => `<tr onclick="pulsePick('${esc(r.name).replace(/'/g, "\\'")}')" style="cursor:pointer">
      <td class="rnp-l"><b style="color:var(--ink)">${esc(r.name)}</b>${r.count ? `<small>${r.count} арт.</small>` : ''}</td>
      <td>${_rnpFmt(r.cur, 'rub')} ₽</td><td>${pct(r.cur, r.prev)}</td>
      <td class="${r.profit !== null && r.profit < 0 ? 'pl-neg' : ''}">${r.profit === null ? '—' : _rnpFmt(r.profit, 'rub') + ' ₽'}</td>
      <td>${r.margin === null ? '—' : _rnpFmt(r.margin, 'pct')}</td><td>${r.drr === null ? '—' : _rnpFmt(r.drr, 'pct')}</td>
      <td>${r.alerts ? `<span class="pl-dl b">${r.alerts}</span> <small>${_rnpFmt(r.dmg, 'rub')} ₽</small>` : '<span class="pl-prev">—</span>'}</td></tr>`).join('')}
    </tbody></table></div></div>`;
}

function _pulseChart(c) {
  const el = document.getElementById('pulseChart');
  if (!el || !window.Chart || !c) return;
  if (PULSE.chart) PULSE.chart.destroy();
  const css = getComputedStyle(document.documentElement);
  const ink2 = css.getPropertyValue('--ink-2').trim() || '#aab2c8';
  const n = c.days.length;
  PULSE.chart = new Chart(el, {
    type: 'bar',
    data: { labels: c.days.map(x => `${x.slice(8, 10)}.${x.slice(5, 7)}`),
      datasets: [{ data: c.ord_r, borderRadius: 4, borderSkipped: 'bottom',
        backgroundColor: c.days.map((_, i) => i >= n - 7 ? (css.getPropertyValue('--brand').trim() || '#17a06a') : 'rgba(150,160,190,.35)') }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false },
      tooltip: { callbacks: { label: ctx => Math.round(ctx.parsed.y).toLocaleString('ru-RU') + ' ₽' } } },
      scales: { x: { ticks: { color: ink2, font: { size: 10 }, maxRotation: 0, autoSkip: true, maxTicksLimit: 8 }, grid: { display: false } },
        y: { ticks: { color: ink2, font: { size: 10 }, callback: v => v >= 1e6 ? (v / 1e6).toFixed(1) + 'м' : v >= 1e3 ? Math.round(v / 1e3) + 'к' : v },
          grid: { color: 'rgba(255,255,255,.05)' } } } },
  });
}

// ── Отчёты ──
async function loadReports() {
  const wrap = document.getElementById('reportsWrap');
  if (!wrap) return;
  if (!PULSE.principals) {
    try { const d = await fetchJSON('/api/tools/rnp?limit=1', 120000); PULSE.principals = (d.meta || {}).principals || []; } catch (e) { PULSE.principals = []; }
  }
  const d = new Date(); d.setDate(d.getDate() - 1);
  const d0 = new Date(d); d0.setDate(d.getDate() - 6);
  const f = x => x.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
  const brand = (typeof getGlobalBrand === 'function' && getGlobalBrand()) || '';
  wrap.innerHTML = `
    <div class="rnp-bar"><div class="rnp-title"><h5>Отчёты</h5><span>для клиента</span></div></div>
    <div class="rp-card">
      <div class="rp-ic"><i class="bi bi-file-earmark-spreadsheet"></i></div>
      <div class="rp-body"><b>Отчёт за неделю ${f(d0)}–${f(d)}</b>${brand ? ` · бренд ${esc(brand)}` : ''}
        <div>Итоги недели против прошлой и вывод одной фразой. Что горит: сигнал, что видим, что делаем, сколько ₽ под угрозой.
          По артикулам: заказы, прибыль ≈, маржа, ДРР, конверсия, остаток. Excel, можно сразу пересылать.</div></div>
      <button class="rp-btn" onclick="reportDownload(this, '')"><i class="bi bi-download"></i> Скачать отчёт</button>
    </div>
    ${(PULSE.principals || []).length ? `<div class="rp-list"><div class="pl-h">Отдельно по принципалам <span>каждому — только его товары</span></div>
      ${PULSE.principals.map(p => `<div class="rp-row"><span>${esc(p)}</span>
        <button class="rp-btn2" onclick="reportDownload(this, '${esc(p).replace(/'/g, "\\'")}')"><i class="bi bi-download"></i> Скачать</button></div>`).join('')}</div>` : ''}
    <div class="rnp-foot">Налог и площадка берутся из настроек РНП. Прибыль помечена ≈ — прогноз до финотчёта маркетплейса.</div>`;
}

async function reportDownload(btn, principal) {
  const tax = +(localStorage.getItem('rnp_tax') || 0) / 100;
  const mp = localStorage.getItem('rnp_mp') || 'all';
  const old = btn.innerHTML; btn.disabled = true;
  btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Собираем…';
  try {
    const sep = '&' + getParams();
    const r = await fetch(`${API}/api/tools/report/week?mp=${mp}&tax=${tax}&principal=${encodeURIComponent(principal || '')}${sep}`);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const blob = await r.blob();
    const cd = r.headers.get('content-disposition') || '';
    const m = cd.match(/filename\*=UTF-8''([^;]+)/);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = m ? decodeURIComponent(m[1]) : 'Отчёт.xlsx';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) { alert('Не удалось собрать отчёт: ' + (e.message || e)); }
  finally { btn.disabled = false; btn.innerHTML = old; }
}
