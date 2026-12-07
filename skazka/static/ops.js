'use strict';
// Сборка: скан заказа → скан вложений → сверка → «Собран»; пачкой — СДЭК, этикетки, «передано».
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dt = s => s ? new Date(s).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
let ST = 'paid', ROWS = [], CUR = null, SCANS = [];

async function api(path, body) {
  const r = await fetch('/ops/api/' + path, body === undefined ? {} :
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (r.status === 401) { location.href = '/ops/login'; throw new Error('вход'); }
  if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.detail || ('Ошибка ' + r.status)); }
  return r.headers.get('content-type').includes('json') ? r.json() : r.blob();
}

try { $('packer').value = localStorage.getItem('packer') || ''; } catch (e) {}
$('packer').addEventListener('change', () => { try { localStorage.setItem('packer', $('packer').value); } catch (e) {} });

// ── сводка и список ──────────────────────────────────────────────────────────
async function loadSum() {
  const s = await api('summary');
  const o = s.orders, k = s.stock;
  $('sum').textContent = `к сборке ${o.paid || 0} · собрано ${o.packed || 0} · отправлено ${o.shipped || 0}` +
    ` · ждут оплату ${o.new || 0} | склад: всего ${k.total}, продано ${k.sold}, резерв ${k.reserved}, свободно ${k.free}`;
}

async function load() {
  ROWS = (await api('orders?status=' + ST)).orders;
  $('all').checked = false;
  $('rows').innerHTML = ROWS.map((o, i) => `<tr>
    <td><input type="checkbox" data-i="${i}"></td><td><b>${esc(o.num)}</b></td><td>${o.qty}</td>
    <td>${esc(o.name)}</td><td>${esc(o.phone)}</td>
    <td>${o.service === 'cdek' ? 'СДЭК' : 'Ozon'} · ${esc(o.city_name)}<br><span class="muted">${esc(o.pvz_code)} ${esc(o.pvz_address)}</span></td>
    <td>${esc(o.track || (o.ship_id ? 'создан…' : ''))}</td><td>${dt(o.paid_at)}</td><td>${esc(o.packer || '')}</td></tr>`).join('')
    || '<tr><td colspan="9" class="muted">Пусто</td></tr>';
  const A = {
    paid: `<button onclick="window.print()">Лист подбора (печать)</button>
           <a href="/ops/api/export.csv?status=paid"><button class="ghost">CSV</button></a>`,
    packed: `<button onclick="bulk('ship')">1. Создать отправления СДЭК</button>
             <button onclick="bulk('refresh_tracks')">2. Обновить треки</button>
             <button onclick="labels()">3. Этикетки (PDF)</button>
             <button onclick="bulk('handed')">4. Передано в СДЭК</button>
             <button class="ghost" onclick="unpack()">Вернуть в сборку</button>`,
    shipped: `<a href="/ops/api/export.csv?status=shipped"><button class="ghost">CSV</button></a>`,
  };
  $('actions').innerHTML = (A[ST] || '') + ` <span class="muted">выбрано: <b id="selN">0</b> (без выбора — все)</span>`;
  loadSum();
}

document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
  document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x === b));
  ST = b.dataset.st; $('msg').textContent = ''; load();
});
$('all').onchange = () => { document.querySelectorAll('#rows input').forEach(c => c.checked = $('all').checked); selN(); };
$('rows').addEventListener('change', selN);
function selN() { const n = $('selN'); if (n) n.textContent = picked(true).length; }
function picked(strict) {
  const s = [...document.querySelectorAll('#rows input:checked')].map(c => ROWS[+c.dataset.i].num);
  return s.length || strict ? s : ROWS.map(o => o.num);
}

async function bulk(what) {
  const nums = picked();
  if (!nums.length) return;
  if (what === 'handed' && !confirm(`Отметить ${nums.length} заказ(ов) переданными в СДЭК?`)) return;
  $('msg').textContent = 'Выполняется…';
  try {
    const r = await api(what, what === 'refresh_tracks' ? {} : { nums });
    if (r.results) {
      const bad = Object.entries(r.results).filter(([, v]) => v.error);
      $('msg').textContent = `Готово: ${Object.keys(r.results).length - bad.length}` +
        (bad.length ? `\nОшибки:\n` + bad.map(([n, v]) => `${n}: ${v.error}`).join('\n') : '');
    } else $('msg').textContent = 'Готово: ' + (r.done ?? '');
  } catch (e) { $('msg').textContent = e.message; }
  load();
}

async function labels() {
  $('msg').textContent = 'Формируем этикетки в СДЭК…';
  try {
    const blob = await api('labels', { nums: picked() });
    window.open(URL.createObjectURL(blob), '_blank');
    $('msg').textContent = '';
  } catch (e) { $('msg').textContent = e.message; }
}

async function unpack() {
  const nums = picked(true);
  if (nums.length !== 1) { $('msg').textContent = 'Выберите один заказ'; return; }
  try { await api('unpack', { num: nums[0] }); load(); } catch (e) { $('msg').textContent = e.message; }
}

// ── сборка по скану ──────────────────────────────────────────────────────────
$('orderIn').addEventListener('keydown', async e => {
  if (e.key !== 'Enter') return;
  const num = $('orderIn').value.trim();
  if (!num) return;
  resetPack(true);
  try {
    CUR = await api('order/' + encodeURIComponent(num));
    if (CUR.status !== 'paid') {
      $('orderInfo').innerHTML = `<span class="err">${esc(CUR.num)}: статус «${esc(CUR.status)}» — не собирать</span>`;
      CUR = null; return;
    }
    $('orderInfo').innerHTML = `<b>${esc(CUR.num)}</b> · ${CUR.qty} набор(а) · ${esc(CUR.name)} · ${esc(CUR.city_name)}`;
    $('expect').innerHTML = 'Нужно: ' + Object.entries(CUR.expect).map(([c, n]) => `<span>${esc(c)} × ${n}</span>`).join('');
    $('packBox').hidden = false; $('codeIn').focus();
  } catch (e2) { $('orderInfo').innerHTML = `<span class="err">${esc(e2.message)}</span>`; }
});

$('codeIn').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  const c = $('codeIn').value.trim(); $('codeIn').value = '';
  if (!c || !CUR) return;
  SCANS.push(c); renderScans();
});

function renderScans() {
  const need = Object.assign({}, CUR.expect), have = {};
  let ok = true;
  $('scanned').innerHTML = SCANS.map(c => {
    have[c] = (have[c] || 0) + 1;
    const good = need[c] && have[c] <= need[c];
    if (!good) ok = false;
    return `<span class="${good ? 'ok' : 'bad'}">${esc(c)}</span>`;
  }).join('');
  const complete = ok && Object.entries(need).every(([c, n]) => have[c] === n);
  $('packErr').textContent = ok ? '' : 'Лишний или чужой товар — проверьте вложение!';
  $('packBtn').disabled = !complete;
  if (complete) $('packBtn').focus();
}

$('packBtn').onclick = async () => {
  try {
    await api('pack', { num: CUR.num, scans: SCANS, packer: $('packer').value });
    $('orderInfo').innerHTML = `✓ ${esc(CUR.num)} собран`;
    resetPack(); $('orderIn').value = ''; $('orderIn').focus(); load();
  } catch (e) { $('packErr').textContent = e.message; }
};

function resetPack(keepInfo) {
  SCANS = []; $('scanned').innerHTML = ''; $('packErr').textContent = ''; $('packBtn').disabled = true;
  $('packBox').hidden = true; if (!keepInfo) CUR = null;
}

load();
