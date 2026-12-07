'use strict';
// Лендинг «Ночная сказка»: 18+, расчёт суммы, выбор города и ПВЗ, заказ → оплата.
const $ = id => document.getElementById(id);
const rub = n => n == null ? '—' : Math.round(n).toLocaleString('ru-RU') + ' ₽';
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let CFG = { price: null, max_qty: 5, available: true };
let S = { city: null, pvz: null, ship: null, pvzList: [] };

// ── 18+ ──────────────────────────────────────────────────────────────────────
function gateYes() { try { localStorage.setItem('adult', '1'); } catch (e) {} $('gate').hidden = true; }
try { if (localStorage.getItem('adult') !== '1') $('gate').hidden = false; } catch (e) { $('gate').hidden = false; }

// ── галерея ──────────────────────────────────────────────────────────────────
$('strip').innerHTML = [4, 5, 6, 7, 8, 9, 10, 11, 12].map(i =>
  `<img src="/static/img/${i}_m.webp" loading="lazy" alt="" width="225" height="300">`).join('');

// ── конфиг: цена, наличие ────────────────────────────────────────────────────
async function loadCfg() {
  try {
    CFG = Object.assign(CFG, await (await fetch('/api/config')).json());
  } catch (e) { /* страница всё равно покажется; заказ проверит сервер */ }
  $('priceTop').textContent = rub(CFG.price);
  if (CFG.seller) {
    $('sellerName').textContent = CFG.seller.name || '';
    $('sellerReq').textContent = CFG.seller.req || '';
    $('contacts').innerHTML = CFG.seller.contacts ? esc(CFG.seller.contacts) : '';
  }
  if (CFG.services) {          // Ozon скрыт, пока не подключён
    document.querySelectorAll('input[name=service]').forEach(r => {
      if (!CFG.services.includes(r.value)) r.closest('label').hidden = true;
    });
    const vis = [...document.querySelectorAll('input[name=service]')].find(r => !r.closest('label').hidden);
    if (vis) vis.checked = true;
  }
  if (!CFG.available) { $('soldout').hidden = false; $('payBtn').disabled = true; }
  recalc();
}

function qty(d) {
  const q = Math.min(CFG.max_qty || 5, Math.max(1, (+$('qty').value || 1) + d));
  $('qty').value = q;
  S.ship = null;           // вес изменился — доставку пересчитать
  quote();
}

function recalc() {
  const q = +$('qty').value || 1;
  const goods = CFG.price ? CFG.price * q : null;
  $('sumGoods').textContent = rub(goods);
  $('sumShip').textContent = S.ship ? rub(S.ship.cost) : '—';
  $('shipDays').textContent = S.ship && S.ship.days ? `(${S.ship.days})` : '';
  $('sumTotal').textContent = goods != null && S.ship ? rub(goods + S.ship.cost) : (goods != null ? rub(goods) + ' + доставка' : '—');
}

const service = () => (document.querySelector('input[name=service]:checked') || {}).value || 'cdek';
document.querySelectorAll('input[name=service]').forEach(r => r.addEventListener('change', () => {
  S.city = null; S.pvz = null; S.ship = null;
  $('city').value = ''; resetPvz('Сначала выберите город'); recalc();
}));

// ── город ────────────────────────────────────────────────────────────────────
let cityT = null, cityItems = [], cityIdx = -1;
$('city').addEventListener('input', () => {
  S.city = null; S.pvz = null; S.ship = null; resetPvz('Сначала выберите город'); recalc();
  clearTimeout(cityT);
  const q = $('city').value.trim();
  if (q.length < 2) { $('cityList').hidden = true; return; }
  cityT = setTimeout(() => findCity(q), 250);
});
$('city').addEventListener('keydown', e => {
  const L = $('cityList');
  if (L.hidden || !cityItems.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    cityIdx = (cityIdx + (e.key === 'ArrowDown' ? 1 : -1) + cityItems.length) % cityItems.length;
    [...L.children].forEach((el, i) => el.classList.toggle('on', i === cityIdx));
  } else if (e.key === 'Enter') { e.preventDefault(); pickCity(Math.max(cityIdx, 0)); }
});
document.addEventListener('click', e => { if (!e.target.closest('.city-box')) $('cityList').hidden = true; });

async function findCity(q) {
  try {
    const r = await (await fetch(`/api/cities?service=${service()}&q=${encodeURIComponent(q)}`)).json();
    cityItems = r.cities || []; cityIdx = -1;
    const L = $('cityList');
    L.innerHTML = cityItems.length ? cityItems.map((c, i) =>
      `<div onclick="pickCity(${i})">${esc(c.name)}<span class="muted small"> ${esc(c.region || '')}</span></div>`).join('')
      : '<div class="muted">Не нашли такой город</div>';
    L.hidden = false;
  } catch (e) { /* сеть — молча, пользователь допечатает */ }
}

async function pickCity(i) {
  const c = cityItems[i]; if (!c) return;
  S.city = c; $('city').value = c.name; $('cityList').hidden = true;
  resetPvz('Загружаем пункты выдачи…');
  try {
    const r = await (await fetch(`/api/pvz?service=${service()}&city=${encodeURIComponent(c.code)}`)).json();
    S.pvzList = r.points || [];
    if (!S.pvzList.length) { resetPvz('В этом городе нет пунктов выдачи'); return; }
    const sel = $('pvz');
    sel.innerHTML = '<option value="">Выберите пункт выдачи</option>' + S.pvzList.map((p, k) =>
      `<option value="${k}">${esc(p.address)}${p.type === 'POSTAMAT' ? ' (постамат)' : ''}</option>`).join('');
    sel.disabled = false;
  } catch (e) { resetPvz('Не удалось загрузить пункты, попробуйте ещё раз'); }
}

function resetPvz(text) {
  const sel = $('pvz');
  sel.innerHTML = `<option value="">${esc(text)}</option>`; sel.disabled = true; $('pvzInfo').textContent = '';
}

$('pvz').addEventListener('change', () => {
  const p = S.pvzList[+$('pvz').value];
  S.pvz = $('pvz').value === '' ? null : p;
  $('pvzInfo').textContent = p ? [p.work_time, p.note].filter(Boolean).join(' · ') : '';
  S.ship = null; recalc(); quote();
});

async function quote() {
  recalc();
  if (!S.city || !S.pvz) return;
  $('sumShip').textContent = '…';
  try {
    const r = await (await fetch(`/api/quote?service=${service()}&city=${encodeURIComponent(S.city.code)}` +
      `&pvz=${encodeURIComponent(S.pvz.code)}&qty=${+$('qty').value || 1}`)).json();
    if (r.error) throw new Error(r.error);
    S.ship = r;
  } catch (e) { S.ship = null; $('formErr').textContent = 'Не удалось рассчитать доставку: ' + e.message; }
  recalc();
}

// ── заказ ────────────────────────────────────────────────────────────────────
$('orderForm').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('formErr'); err.textContent = '';
  const phone = $('phone').value.replace(/[^\d+]/g, '');
  const checks = [
    [$('name').value.trim().length >= 3, 'Укажите имя и фамилию получателя'],
    [/^(\+7|8|7)\d{10}$/.test(phone), 'Проверьте телефон: нужен российский номер'],
    [/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test($('email').value.trim()), 'Проверьте e-mail — на него придёт чек'],
    [S.city && S.pvz, 'Выберите город и пункт выдачи'],
    [S.ship, 'Дождитесь расчёта доставки'],
    [$('agree').checked && $('adult').checked, 'Отметьте согласие с офертой и подтвердите возраст'],
  ];
  const bad = checks.find(c => !c[0]);
  if (bad) { err.textContent = bad[1]; return; }
  const btn = $('payBtn'); btn.disabled = true; btn.textContent = 'Создаём заказ…';
  try {
    const r = await fetch('/api/order', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        qty: +$('qty').value || 1, name: $('name').value.trim(), phone, email: $('email').value.trim(),
        service: service(), city_code: S.city.code, city_name: S.city.name, pvz_code: S.pvz.code,
        pvz_address: S.pvz.address, ship_quote: S.ship.token, website: $('website').value,
      }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) throw new Error(d.error || d.detail || ('Ошибка ' + r.status));
    location.href = d.payment_url;
  } catch (e2) {
    err.textContent = e2.message;
    btn.disabled = false; btn.textContent = 'Перейти к оплате';
  }
});

loadCfg();
