'use strict';
// Репрайсер WB + Ozon: целевая цена для покупателя → цены продавца на площадках → прибыль/шт → применить.
let _rp = null;            // {rows}
const _rpEdit = {};        // sku → {target, oz, ozMin, wb}

async function loadRepricer(refresh) {
  const wrap = document.getElementById('rpWrap');
  if (!_rp || refresh) wrap.innerHTML = '<div class="text-center text-secondary py-4"><span class="spinner-border me-2"></span>Считаем экономику по WB и Ozon…</div>';
  try {
    _rp = await fetchJSON('/api/repricer' + (refresh ? '?refresh=1' : ''), 180000);
    const f = _rp.fetched || {};
    document.getElementById('rpInfo').textContent = `затраты из юнитки · WB ${f.wb || '—'} · Ozon ${f.oz || '—'}`;
    rpRender();
  } catch (e) {
    wrap.innerHTML = `<div class="alert alert-danger">Ошибка: ${esc(e.message)}</div>`;
  }
}

function _rpTax() { const t = parseFloat(localStorage.getItem('unit_tax_profit_pct') || '0'); return isNaN(t) ? 0 : t; }

// прибыль на штуку при цене продавца p (та же модель, что в калькуляторе маржи)
function rpCalc(m, p) {
  if (!m || !p) return null;
  const adv = document.getElementById('rpAdv').checked;
  const drr = adv && m.price0 > 0 ? (m.advert || 0) / m.price0 * 100 : 0;
  const pct = ((m.comm_pct || 0) + (m.acq_pct || 0) + drr) / 100;
  const fixed = (m.logist || 0) + (m.storage || 0) + (m.other || 0) + (m.cogs || 0);
  const gross = p * (1 - pct) - fixed;
  const tax = _rpTax() > 0 ? Math.max(gross, 0) * _rpTax() / 100 : 0;
  const profit = gross - tax;
  return { profit, margin: p ? profit / p * 100 : 0, be: pct < 1 ? fixed / (1 - pct) : null, drr };
}

function _rpCur(r) {
  const e = _rpEdit[r.sku] || {};
  return {
    oz: r.oz ? (e.oz != null ? e.oz : r.oz.price) : null,
    ozMin: r.oz ? (e.ozMin != null ? e.ozMin : r.oz.min_price) : null,
    wb: r.wb ? (e.wb != null ? e.wb : r.wb.price) : null,
    target: e.target,
  };
}

function _rpProfitCell(m, p) {
  const c = rpCalc(m, p);
  if (!c) return '<span class="text-secondary">—</span>';
  const clr = c.profit >= 0 ? 'var(--pos)' : 'var(--neg)';
  const est = m.estimated ? `<div class="small text-warning" title="Продаж за окно юнитки нет: комиссия — тариф площадки, логистика и хранение — типовые по группе, реклама 0${m.cogs ? '' : ', себестоимость не задана'}">≈ по группе${m.cogs ? '' : ', без себеса'}</div>` : '';
  return `<b style="color:${clr}">${m.estimated ? '≈' : ''}${c.profit < 0 ? '−' : ''}${fmtRub(Math.abs(Math.round(c.profit)))}</b>
    <div class="small text-secondary">${Math.round(c.margin)}% · б/у ${c.be ? fmtRub(Math.round(c.be)) : '—'}</div>${est}`;
}

function rpRender() {
  const wrap = document.getElementById('rpWrap');
  if (!_rp) return;
  const q = (document.getElementById('rpQ').value || '').trim().toLowerCase();
  const rows = (_rp.rows || []).filter(r => !q || r.sku.toLowerCase().includes(q) || (r.name || '').toLowerCase().includes(q));
  const inp = (val, on, w, title) => `<input type="number" value="${val ?? ''}" ${on} title="${title || ''}"
      style="width:${w}px;text-align:right;background:rgba(56,189,248,.10);border:1px solid var(--border);border-radius:6px;color:var(--ink);padding:2px 6px">`;
  let h = `<div class="table-responsive" style="max-height:74vh"><table class="table table-sm align-middle mb-0 text-nowrap" style="font-size:.83rem">
  <thead><tr>
    <th rowspan="2" style="position:sticky;left:0;background:var(--t-sticky);z-index:2;min-width:220px">Товар</th>
    <th rowspan="2" class="text-end" title="Цена для покупателя, которую хотите видеть на обеих площадках. Нужные цены продавца пересчитаются по текущим скидкам площадок">Целевая цена<br>для покупателя</th>
    <th colspan="4" class="text-center" style="border-left:2px solid #3b82f6">Ozon</th>
    <th colspan="3" class="text-center" style="border-left:2px solid #c026d3">Wildberries</th>
    <th rowspan="2"></th></tr>
  <tr>
    <th class="text-end" style="border-left:2px solid #3b82f6" title="Цена продавца на Ozon. Зачёркнутая — ниже">Цена продавца</th>
    <th class="text-end" title="Сколько видит покупатель на Ozon (с соинвестом и баллами Ozon), по текущему соотношению">На сайте ≈</th>
    <th class="text-end" title="Ниже этой цены акции и стратегии Ozon не опустят">Ограничение</th>
    <th class="text-end">Прибыль/шт</th>
    <th class="text-end" style="border-left:2px solid #c026d3" title="Цена продавца после его скидки (до СПП)">Цена продавца</th>
    <th class="text-end" title="Сколько видит покупатель на WB после СПП, по последнему замеру">На сайте ≈</th>
    <th class="text-end">Прибыль/шт</th>
  </tr></thead><tbody>`;
  // группы как во всём дашборде: Фисты, Aloe, Спреи…
  const gmap = {};
  rows.forEach(r => { const g = articleGroup({ supplierArticle: r.sku, brand: r.brand }); (gmap[g] = gmap[g] || []).push(r); });
  const groups = GROUP_ORDER.filter(g => gmap[g]).concat(Object.keys(gmap).filter(g => !GROUP_ORDER.includes(g)));
  const ozUp = rows.filter(_rpOzUp);
  if (ozUp.length) h += `<tr><td colspan="10" class="small" style="padding:6px 12px;color:var(--neg);position:sticky;left:0">⚠ На Ozon покупатель видит цену выше вашей: ${ozUp.map(r => esc(r.sku)).join(', ')}. Ozon сам поднимает цену — следите за заказами по этим товарам.</td></tr>`;
  groups.forEach(g => {
  h += `<tr class="table-secondary"><td colspan="10" style="padding:6px 12px;position:sticky;left:0"><strong>${esc(g)}</strong> <span class="text-secondary small">(${gmap[g].length} арт.)</span></td></tr>`;
  gmap[g].forEach(r => {
    const c = _rpCur(r), e = _rpEdit[r.sku] || {};
    const s = esc(r.sku);
    const ozChanged = r.oz && ((e.oz != null && e.oz !== r.oz.price) || (e.ozMin != null && e.ozMin !== r.oz.min_price));
    const wbChanged = r.wb && e.wb != null && e.wb !== r.wb.price;
    h += `<tr data-rp="${s}">
      <td style="position:sticky;left:0;background:var(--t-sticky)"><code>${s}</code>${r.locked ? ' <span title="Зафиксирована сторожем цен — при применении фиксация обновится">🔒</span>' : ''}
        <div class="small text-secondary" style="max-width:210px;overflow:hidden;text-overflow:ellipsis">${esc(r.name || '')}</div></td>
      <td class="text-end">${inp(c.target, `oninput="rpSet('${s}','target',this.value)"`, 84, 'Введите — цены продавца пересчитаются')}</td>`;
    if (r.oz) {
      const site = r.oz.ratio && c.oz ? Math.round(c.oz * r.oz.ratio) : r.oz.site;
      h += `<td class="text-end" style="border-left:2px solid #3b82f6">${inp(c.oz, `oninput="rpSet('${s}','oz',this.value)"`, 80)}
          ${r.oz.old_price ? `<div class="small text-secondary"><s>${fmtRub(r.oz.old_price)}</s></div>` : ''}
          ${r.oz.seller_eff && r.oz.price && r.oz.seller_eff < r.oz.price - 1 ? `<div class="small" style="color:var(--neg)" title="Акция или стратегия Ozon сейчас продаёт ниже вашей цены">продаётся по ${fmtRub(r.oz.seller_eff)}</div>` : ''}</td>
        <td class="text-end" style="color:${_rpOzUp(r) ? 'var(--neg)' : 'var(--gold)'}">${site ? fmtRub(site) : '—'}${r.oz.ratio ? (_rpOzUp(r)
            ? `<div class="small fw-semibold" style="color:var(--neg)" title="Покупатель видит цену выше вашей: Ozon не доплачивает, а наценивает. Следите за заказами">Ozon дороже на ${Math.round((r.oz.ratio - 1) * 100)}%</div>`
            : `<div class="small text-secondary">${Math.round((1 - r.oz.ratio) * 100)}% скидка Ozon</div>`) : ''}</td>
        <td class="text-end">${inp(c.ozMin, `oninput="rpSet('${s}','ozMin',this.value)"`, 74, 'Минимальная цена: ниже акции и стратегии Ozon не опустят')}</td>
        <td class="text-end rp-ozp">${_rpProfitCell(r.oz, c.oz)}</td>`;
    } else h += `<td colspan="4" class="text-center text-secondary small" style="border-left:2px solid #3b82f6">нет продаж на Ozon</td>`;
    if (r.wb) {
      const site = r.wb.ratio && c.wb ? Math.round(c.wb * r.wb.ratio) : r.wb.site;
      h += `<td class="text-end" style="border-left:2px solid #c026d3">${inp(c.wb, `oninput="rpSet('${s}','wb',this.value)"`, 80)}
          ${r.wb.full ? `<div class="small text-secondary"><s>${fmtRub(r.wb.full)}</s> −${r.wb.discount || 0}%</div>` : ''}</td>
        <td class="text-end" style="color:var(--gold)">${site ? fmtRub(site) : '—'}${r.wb.ratio ? `<div class="small text-secondary">СПП ${Math.round((1 - r.wb.ratio) * 100)}%</div>` : ''}</td>
        <td class="text-end rp-wbp">${_rpProfitCell(r.wb, c.wb)}</td>`;
    } else h += `<td colspan="3" class="text-center text-secondary small" style="border-left:2px solid #c026d3">нет продаж на WB</td>`;
    h += `<td>${ozChanged || wbChanged ? `<button class="btn btn-sm btn-success" onclick="rpApply('${s}', this)">Применить${ozChanged && wbChanged ? ' обе' : ozChanged ? ' Ozon' : ' WB'}</button>
        <button class="btn btn-sm btn-link text-secondary" onclick="rpReset('${s}')">↺</button>` : ''}</td></tr>`;
  });
  });
  h += '</tbody></table></div><div class="text-secondary small mt-2">Прибыль/шт — после комиссии, эквайринга, логистики, хранения, штрафов, рекламы (если включено) и себестоимости; «б/у» — цена безубыточности. Налог берётся из калькулятора маржи. Цена «на сайте» — оценка по текущей скидке площадки: точную считает сама площадка.</div>';
  wrap.innerHTML = h;
}

function rpSet(sku, field, val) {
  const r = (_rp.rows || []).find(x => x.sku === sku);
  const e = _rpEdit[sku] = _rpEdit[sku] || {};
  const v = val === '' ? null : Math.round(parseFloat(val));
  e[field] = v;
  if (field === 'target' && v) {
    if (r.oz) e.oz = Math.round(v / (r.oz.ratio || 1));
    if (r.wb) e.wb = Math.round(v / (r.wb.ratio || 1));
  }
  if (r.oz && (field === 'target' || field === 'oz') && e.oz) {
    const curMin = e.ozMin != null ? e.ozMin : r.oz.min_price;
    if (!curMin || curMin > e.oz) e.ozMin = e.oz;   // ограничение не выше цены
  }
  // перерисовать только строку, чтобы не терять фокус в поле
  const focused = document.activeElement;
  const pos = focused && focused.selectionStart;
  const idx = focused ? [...document.querySelectorAll(`tr[data-rp="${CSS.escape(sku)}"] input`)].indexOf(focused) : -1;
  rpRender();
  if (idx >= 0) {
    const el = document.querySelectorAll(`tr[data-rp="${CSS.escape(sku)}"] input`)[idx];
    if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch (x) {} }
  }
}

function rpReset(sku) { delete _rpEdit[sku]; rpRender(); }

async function rpApply(sku, btn) {
  const r = (_rp.rows || []).find(x => x.sku === sku);
  const c = _rpCur(r), e = _rpEdit[sku] || {};
  const body = { sku };
  const lines = [];
  if (r.oz && ((e.oz != null && e.oz !== r.oz.price) || (e.ozMin != null && e.ozMin !== r.oz.min_price))) {
    body.oz = { price: c.oz, min_price: c.ozMin };
    const p = rpCalc(r.oz, c.oz);
    lines.push(`Ozon: ${r.oz.price} → ${c.oz} ₽ (ограничение ${c.ozMin} ₽), прибыль ≈ ${Math.round(p.profit)} ₽/шт`);
  }
  if (r.wb && e.wb != null && e.wb !== r.wb.price) {
    body.wb = { price: c.wb };
    const p = rpCalc(r.wb, c.wb);
    lines.push(`WB: ${r.wb.price} → ${c.wb} ₽ (после скидки продавца), прибыль ≈ ${Math.round(p.profit)} ₽/шт`);
  }
  if (!lines.length) return;
  if (!confirm(`${sku}\n\n${lines.join('\n')}\n\nПрименить на площадках?`)) return;
  btn.disabled = true; btn.textContent = '…';
  try {
    const res = await fetch('/api/repricer/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.detail || ('HTTP ' + res.status));
    if (body.oz) { r.oz.price = c.oz; r.oz.min_price = c.ozMin; }
    if (body.wb) { r.wb.price = c.wb; }
    delete _rpEdit[sku];
    rpRender();
    alert('Готово: ' + d.done.join('; ') + (d.errors && d.errors.length ? '\nОшибки: ' + d.errors.join('; ') : '') +
      '\n\nПлощадки обновляют цену на витрине до нескольких минут.');
  } catch (err) {
    btn.disabled = false; btn.textContent = 'Применить';
    alert('Не получилось: ' + err.message);
  }
}

// Цена для покупателя на Ozon выше цены продавца (отрицательный соинвест,
// возможен после отмены «баллов за скидки» с 01.12.2026). Цена на сайте —
// оценка по индексу цен, поэтому порог 2%.
function _rpOzUp(r) { return !!(r.oz && r.oz.ratio && r.oz.ratio > 1.02); }
