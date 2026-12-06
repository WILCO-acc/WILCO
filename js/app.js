// The screen: month switcher, balance, entries list and the add / edit form.
// It never writes storage itself; it asks store.js (the "teller") to do it.

import { CONFIG, cardById, channelById } from './config.js';
import { createStore, localStorageBackend, memoryBackend, validatePayload, ValidationError, toCents } from './store.js';
import { rowsInMonth, monthTotals, effectiveAmount } from './totals.js';
import { entryUniNote, cardCaps } from './uni.js';

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = new Intl.NumberFormat(CONFIG.locale, { style: 'currency', currency: CONFIG.currency });
const money = (cents) => fmt.format(cents / 100);
const pad = (n) => String(n).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const parseDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const monthLabel = (ym) => parseDay(ym + '-01').toLocaleDateString(CONFIG.locale, { month: 'long', year: 'numeric' });
const dayLabel = (s) => parseDay(s).toLocaleDateString(CONFIG.locale, { weekday: 'short', day: 'numeric', month: 'short' });
const shiftMonth = (ym, by) => { const d = parseDay(ym + '-01'); d.setMonth(d.getMonth() + by); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };

// ---------- state ----------
let store;
let rows = [];               // all entries, newest first
let month = todayStr().slice(0, 7);
let sharedOnly = false;
let confirmingDelete = null; // id of the row showing "Delete this entry?"
let editing = null;          // null = adding; otherwise the row being edited
let loadState = 'loading';   // 'loading' | 'ready' | 'error'

// Pick where to keep data: the browser's storage, or memory if the browser blocks it.
try {
  store = createStore(localStorageBackend());
} catch {
  store = createStore(memoryBackend());
  $('#notice').hidden = false;
}

// First open on a device: load the existing entries from the old tracker, once.
// After that the ledger exists, so this never runs again (even if every entry is deleted).
async function seedOnce() {
  if (!store.neverUsed()) return;
  try {
    const res = await fetch('data/seed-entries.json', { cache: 'no-store' });
    if (res.ok) await store.importRows(await res.json());
  } catch (e) {
    console.error('Seeding skipped:', e);
  }
}

async function refresh() {
  try {
    rows = await store.listTransactions();
    loadState = 'ready';
  } catch (e) {
    console.error(e);
    loadState = 'error';
  }
  render();
}

// ---------- rendering ----------

function render() {
  $('#month-label').textContent = monthLabel(month);
  const monthRows = rowsInMonth(rows, month);
  renderBalance(monthRows);
  renderBreakdown(monthRows);
  renderCaps(monthRows);
  renderEntries(monthRows);
}

function renderBalance(monthRows) {
  const el = $('#balance');
  if (loadState === 'loading') { el.innerHTML = '<p class="muted">Loading your entries…</p>'; return; }
  if (loadState === 'error') { el.innerHTML = '<p class="err">Couldn’t load your entries. Pull to retry, or reopen the page.</p>'; return; }
  const t = monthTotals(monthRows);
  const sign = t.balanceCents > 0 ? '+' : '';
  const caption = !rows.length ? 'Nothing logged yet — add your first entry below'
    : !monthRows.length ? `Nothing logged in ${monthLabel(month)} yet`
    : t.state === 'surplus' ? `you brought in ${money(t.balanceCents)} more than you spent`
    : t.state === 'deficit' ? `you spent ${money(-t.balanceCents)} more than you brought in`
    : 'in and out matched';
  el.innerHTML = `
    <p class="label">Monthly balance</p>
    <p class="headline ${t.state}">${sign}${money(t.balanceCents)}</p>
    <p class="caption">${esc(caption)}</p>
    <div class="tiles">
      <div class="tile"><span>In</span><strong>${money(t.inCents)}</strong></div>
      <div class="tile"><span>Out</span><strong>${money(t.outCents)}</strong></div>
    </div>
    ${t.shared ? `<p class="shared-line">${sharedSummary(t.shared)}</p>` : ''}`;
}

function sharedSummary(s) {
  return `Shared: paid ${money(s.paidCents)} for groups · your share ${money(s.ownCents)} · ${money(s.owedBackCents)} owed back`
    + (s.unsplitCount ? ` · ${s.unsplitCount} without a share yet` : '');
}

// Breakdown pie (user asked for a pie instead of bars, and the name "Breakdown").
// Each category keeps its own colour whatever its size, so colours never jump around between months.
function catColor(category) {
  const i = CONFIG.categories.expense.indexOf(category);
  return i >= 0 ? `var(--c${i + 1})` : 'var(--muted)';
}

function pieSvg(parts, total) {
  const R = 96, C = 100;
  if (parts.length === 1) {
    return `<circle cx="${C}" cy="${C}" r="${R}" fill="${catColor(parts[0].category)}" data-cat="${esc(parts[0].category)}"><title>${esc(parts[0].category)}: ${money(parts[0].cents)} (100%)</title></circle>`;
  }
  let a0 = -Math.PI / 2; // start at 12 o'clock, go clockwise
  return parts.map((b) => {
    const a1 = a0 + (b.cents / total) * Math.PI * 2;
    const x0 = C + R * Math.cos(a0), y0 = C + R * Math.sin(a0);
    const x1 = C + R * Math.cos(a1), y1 = C + R * Math.sin(a1);
    const large = a1 - a0 > Math.PI ? 1 : 0;
    a0 = a1;
    return `<path d="M${C},${C} L${x0.toFixed(2)},${y0.toFixed(2)} A${R},${R} 0 ${large} 1 ${x1.toFixed(2)},${y1.toFixed(2)} Z" fill="${catColor(b.category)}" data-cat="${esc(b.category)}"><title>${esc(b.category)}: ${money(b.cents)} (${b.percent}%)</title></path>`;
  }).join('');
}

function renderBreakdown(monthRows) {
  const el = $('#breakdown');
  const t = monthTotals(monthRows);
  el.hidden = loadState !== 'ready' || !t.breakdown.length;
  if (el.hidden) return;
  const parts = t.breakdown.filter((b) => b.cents > 0);
  el.innerHTML = `<h2>Breakdown</h2>
    <div class="pie-wrap">
      ${parts.length ? `<svg class="pie" viewBox="0 0 200 200" role="img" aria-label="Spending by category, ${esc(monthLabel(month))}">${pieSvg(parts, t.outCents)}</svg>` : ''}
      <ul class="legend">${t.breakdown.map((b) => `
        <li data-cat="${esc(b.category)}"><i style="background:${catColor(b.category)}"></i>
          <span class="lg-name">${esc(b.category)}</span>
          <span class="lg-amt">${money(b.cents)}</span><span class="lg-pct">${b.percent}%</span></li>`).join('')}
      </ul>
    </div>`;
}

// Tap or hover a slice or a legend row: highlight that category in both.
function highlightCat(cat) {
  for (const n of document.querySelectorAll('#breakdown [data-cat]')) {
    n.classList.toggle('dim', cat !== null && n.dataset.cat !== cat);
  }
}
$('#breakdown').addEventListener('pointerover', (e) => { const n = e.target.closest('[data-cat]'); highlightCat(n ? n.dataset.cat : null); });
$('#breakdown').addEventListener('pointerleave', () => highlightCat(null));


// ---------- Card caps — in UNI$ (spec Sections 8 to 10) ----------
const uni = (n) => n.toLocaleString(CONFIG.locale);
const infoBtn = (id, label) => `<button type="button" class="info" aria-expanded="false" data-info="${id}" aria-label="${esc(label)}">i</button>`;
const bar = (pct, reached) => `<div class="bar ${reached ? 'full' : ''}"><i style="width:${pct}%"></i></div>${reached ? '<p class="warn">Bonus cap reached</p>' : ''}`;
const chLabel = (id) => channelById(id)?.label || id;

const INFO = {
  caps: 'Caps are on Bonus UNI$, not on dollars spent. UNI$ are earned per full S$5 block: S$6 earns on S$5 only, the extra S$1 earns nothing. Each block earns UNI$1 base + UNI$9 bonus. The two cards round differently: Lady’s Solitaire pools each bonus category’s month total before cutting into blocks; Preferred Platinum cuts each transaction on its own.',
  ladys: 'UOB Lady’s Solitaire: UNI$10 per S$5 block (UNI$1 base + UNI$9 bonus) in your two picked categories, here Food (Dining) and Shopping (Fashion). Bonus capped at 1,350 Bonus UNI$ per category, 2,700 per month. Bonus is pooled per category per month; base is per entry. Other categories earn base only. Figures from UOB terms effective 1 Aug 2025, checked 26 Nov 2026.',
  preferred: 'UOB Preferred Platinum Visa: UNI$10 per S$5 block (UNI$1 base + UNI$9 bonus) on mobile contactless and selected online spend, each capped at 1,080 Bonus UNI$ per month (2,160 total). Blocks are counted per transaction. Other / physical card taps earn base only. SimplyGo: UOB pools the month’s SimplyGo fares as mobile contactless, so log them as one monthly entry. Figures from UOB terms effective 1 Oct 2025, checked 26 Nov 2026.',
  prvi: 'UOB PRVI Miles: 1.4 miles per S$1 local, 2.4 overseas, 3 in MYR / IDR / THB / VND, up to 8 on Agoda / Expedia. No minimum spend, no cap on miles. Each purchase earns on its full amount, rounded down to a whole UNI$ (no S$5 blocks); this tracker shows spend only.',
};
const infoPanel = (id) => `<p class="info-panel" id="info-${id}" hidden>${esc(INFO[id])} <a href="https://www.uob.com.sg/personal/cards/index.page" target="_blank" rel="noopener">UOB cards</a></p>`;

function capHeader(c, name, id) {
  return `<div class="card-head"><h3>${esc(name)} ${infoBtn(id, 'About ' + name)}</h3>
    <p class="big">${uni(c.bonusUni)} <small>/ ${uni(c.cap)} Bonus UNI$</small></p></div>
    ${infoPanel(id)}
    <p class="meta">Spent ${money(c.spendCents)} · ${uni(c.totalUni)} UNI$ earned · ${uni(c.roomUni)} bonus room left</p>
    ${bar(c.barPercent, c.capReached)}`;
}

function capLine(l, name, extra = '') {
  return `<div class="cap-line">
    <div class="cat-top"><span>${esc(name)}</span><span>${uni(l.bonusUni)} / ${uni(l.cap)}</span></div>
    ${bar(l.barPercent, l.capReached)}
    <p class="meta">Spent ${money(l.spendCents)} · ${money(l.countedCents)} in full S$5 blocks · ${uni(l.totalUni)} UNI$ · room ${uni(l.roomUni)} UNI$ (${money(l.roomCents)})${l.partBlockCents ? ` · ${money(l.partBlockCents)} in the part-block earns nothing` : ''}${extra}</p>
  </div>`;
}

function renderCaps(monthRows) {
  const el = $('#caps');
  el.hidden = loadState !== 'ready';
  if (el.hidden) return;
  const c = cardCaps(monthRows);
  let html = `<h2>Card caps — in UNI$ ${infoBtn('caps', 'How the UNI$ caps work')}</h2>${infoPanel('caps')}`;
  if (c.empty) {
    el.innerHTML = html + `<p class="muted">No card spending logged in ${esc(monthLabel(month))} yet — pick a card when you add an entry and its cap will fill in here.</p>`;
    return;
  }
  const L = c.ladys, P = c.preferred;
  html += `<div class="card-block">${capHeader(L, 'UOB Lady’s Solitaire', 'ladys')}
    ${L.categories.map((x) => capLine(x, x.category === 'Food' ? 'Food · Dining' : 'Shopping · Fashion',
      x.toNextBlockCents ? ` · ${money(x.toNextBlockCents)} more tips it into the next block` : '')).join('')}
    ${L.otherFootnote.spendCents ? `<p class="foot">Other categories: ${money(L.otherFootnote.spendCents)} · ${uni(L.otherFootnote.baseUni)} UNI$ base only</p>` : ''}
  </div>`;
  html += `<div class="card-block">${capHeader(P, 'UOB Preferred Platinum Visa', 'preferred')}
    ${P.channels.map((x) => capLine(x, chLabel(x.channel))).join('')}
    ${P.otherFootnote.spendCents ? `<p class="foot">Other / physical card tap: ${money(P.otherFootnote.spendCents)} · ${uni(P.otherFootnote.baseUni)} UNI$ base only</p>` : ''}
    ${P.unclassified.count ? `<p class="foot flag">Unclassified: ${P.unclassified.count} ${P.unclassified.count === 1 ? 'entry' : 'entries'}, ${money(P.unclassified.spendCents)}, ${P.unclassified.blocks} × S$5 blocks. Edit ${P.unclassified.count === 1 ? 'it' : 'them'} and pick a channel to count the UNI$.</p>` : ''}
  </div>`;
  html += `<div class="card-block"><div class="card-head"><h3>UOB PRVI Miles ${infoBtn('prvi', 'About PRVI Miles')}</h3>
    <p class="big">${money(c.prvi.spendCents)} <small>spent</small></p></div>${infoPanel('prvi')}</div>`;
  el.innerHTML = html;
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-info]');
  if (!b) return;
  const p = document.getElementById('info-' + b.dataset.info);
  p.hidden = !p.hidden;
  b.setAttribute('aria-expanded', String(!p.hidden));
});

function renderEntries(monthRows) {
  const el = $('#entries');
  if (loadState !== 'ready') { el.innerHTML = ''; return; }
  const sharedRows = monthRows.filter((r) => r.kind === 'expense' && r.shared);
  if (!sharedRows.length) sharedOnly = false;
  const list = sharedOnly ? sharedRows : monthRows;

  let html = `<div class="entries-head">
      <h2>${sharedOnly ? 'Shared expenses' : 'Entries'}</h2>
      ${sharedRows.length ? `<button type="button" class="toggle" id="shared-toggle" aria-pressed="${sharedOnly}">Shared only <b>${sharedRows.length}</b></button>` : ''}
    </div>`;
  if (sharedOnly) {
    const s = monthTotals(sharedRows).shared;
    html += `<p class="shared-line">${s.count} shared · ${sharedSummary(s).replace('Shared: ', '')}. Card UNI$ still counts the full amount paid.</p>`;
  }
  if (!list.length) html += `<p class="muted">Nothing logged in ${esc(monthLabel(month))} yet</p>`;

  let lastDate = null;
  for (const r of list) {
    if (r.date !== lastDate) {
      if (lastDate) html += '</ul>';
      html += `<h3 class="day">${esc(dayLabel(r.date))}</h3><ul class="rows">`;
      lastDate = r.date;
    }
    html += rowHtml(r, monthRows);
  }
  if (lastDate) html += '</ul>';
  el.innerHTML = html;
}

function rowHtml(r, monthRows) {
  const isExp = r.kind === 'expense';
  const card = isExp ? cardById(r.card) : null;
  const channel = card && r.card === CONFIG.channelCard ? channelById(r.channel) : null;
  const chips = [`<span class="chip">${esc(r.category)}</span>`];
  if (card) chips.push(`<span class="chip">${esc(card.chip)}</span>`);
  if (channel) chips.push(`<span class="chip">${esc(channel.chip)}</span>`);
  if (isExp && r.shared) chips.push('<span class="chip shared">Shared</span>');

  const notes = [];
  if (isExp && r.shared) {
    notes.push(r.own_share_cents == null
      ? '<span class="flag">Shared — add your share to count only your part</span>'
      : `Your share ${money(r.own_share_cents)} · ${money(r.amount_cents - r.own_share_cents)} owed back to you`);
  }
  const uni = entryUniNote(r, monthRows);
  if (uni) notes.push(esc(uni));

  const confirm = confirmingDelete === r.id
    ? `<div class="confirm">Delete this entry? <button type="button" data-del-yes="${r.id}" class="danger">Delete</button><button type="button" data-del-no>Keep</button></div>`
    : '';

  return `<li class="row">
    <button type="button" class="row-main" data-edit="${r.id}">
      <span class="desc">${esc(r.description)}</span>
      <span class="chips">${chips.join('')}</span>
      ${notes.map((n) => `<span class="note">${n}</span>`).join('')}
    </button>
    <div class="row-side">
      <span class="amt ${isExp ? 'neg' : 'pos'}">${isExp ? '−' : '+'}${money(r.amount_cents)}</span>
      ${isExp && r.shared && r.own_share_cents != null ? `<span class="yours">yours ${money(r.own_share_cents)}</span>` : ''}
      <button type="button" class="x" aria-label="Delete ${esc(r.description)}" data-del="${r.id}">×</button>
    </div>
    ${confirm}
  </li>`;
}

// ---------- form ----------

const form = $('#entry-form');
const sheet = $('#sheet');

function fillSelect(sel, options, value) {
  sel.innerHTML = options.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  sel.value = value;
}

function setKind(kind, keepCategory) {
  form.kind.value = kind;
  for (const b of form.querySelectorAll('[data-kind]')) b.setAttribute('aria-pressed', String(b.dataset.kind === kind));
  const list = CONFIG.categories[kind].slice();
  let cat = keepCategory ?? form.category.value;
  // An old entry may carry a category outside today's list: keep it selectable rather than lose it.
  if (keepCategory && !list.includes(keepCategory)) list.push(keepCategory);
  if (!list.includes(cat)) cat = CONFIG.defaultCategory[kind];
  fillSelect(form.category, list.map((c) => [c, c]), cat);
  form.description.placeholder = kind === 'income' ? 'e.g. November salary' : 'e.g. Lunch at hawker centre';
  syncForm();
}

function syncForm() {
  const isExp = form.kind.value === 'expense';
  $('#expense-only').hidden = !isExp;
  $('#channel-wrap').hidden = !(isExp && form.card.value === CONFIG.channelCard);
  $('#share-wrap').hidden = !(isExp && form.shared.checked);
  const showInfo = isExp && ['uob-ladys-solitaire', 'uob-preferred-platinum'].includes(form.card.value);
  $('#uni-info-btn').hidden = !showInfo;
  if (!showInfo) $('#uni-info').hidden = true;
  $('#uni-info-ladys').hidden = form.card.value !== 'uob-ladys-solitaire';
  $('#uni-info-pref').hidden = form.card.value !== 'uob-preferred-platinum';

  // Live line while "shared" is ticked (spec Section 4).
  const live = $('#share-live');
  if (isExp && form.shared.checked) {
    const a = toCents(form.amount.value), s = toCents(form.ownShare.value);
    let txt = 'Only your share counts toward the monthly balance, Out and Breakdown. The card still earns UNI$ / miles on the full amount.';
    if (typeof a === 'number' && typeof s === 'number' && s <= a) txt += ` ${money(a - s)} owed back to you.`;
    live.textContent = txt;
  }
}

function showErrors(errors = {}) {
  for (const el of form.querySelectorAll('.field-err')) { el.textContent = ''; }
  for (const [field, msg] of Object.entries(errors)) {
    const el = form.querySelector(`[data-err="${field}"]`);
    if (el) el.textContent = msg;
  }
  const first = Object.keys(errors)[0];
  if (first && form[first] && form[first].focus) form[first].focus();
}

function openForm(row = null) {
  editing = row;
  form.reset();
  showErrors();
  fillSelect(form.card, [['', 'Not specified'], ...CONFIG.cards.map((c) => [c.id, c.label])], row?.card ?? '');
  fillSelect(form.channel, [...CONFIG.channels.map((c) => [c.id, c.label]), ['', 'Not specified']], row?.channel ?? '');
  const currentMonth = todayStr().slice(0, 7);
  form.date.value = row ? row.date : month === currentMonth ? todayStr() : month + '-01';
  form.amount.value = row ? (row.amount_cents / 100).toFixed(2) : '';
  form.description.value = row ? row.description : '';
  form.shared.checked = !!row?.shared;
  form.ownShare.value = row?.own_share_cents != null ? (row.own_share_cents / 100).toFixed(2) : '';
  $('#form-title').textContent = row ? 'Edit entry' : 'New entry';
  $('#submit').textContent = row ? 'Save changes' : 'Add entry';
  setKind(row ? row.kind : 'expense', row ? row.category : 'Food');
  sheet.hidden = false;
  $('#add-btn').hidden = true;
  form.amount.focus();
}

function closeForm() {
  sheet.hidden = true;
  $('#add-btn').hidden = false;
  editing = null;
}

function payloadFromForm() {
  const isExp = form.kind.value === 'expense';
  return {
    kind: form.kind.value,
    amount: form.amount.value,
    description: form.description.value,
    category: form.category.value,
    date: form.date.value,
    card: isExp ? form.card.value || null : null,
    channel: isExp && form.card.value === CONFIG.channelCard ? form.channel.value || null : null,
    shared: isExp ? form.shared.checked : null,
    ownShare: isExp && form.shared.checked ? form.ownShare.value : null,
  };
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = payloadFromForm();
  try {
    validatePayload(payload); // same check as the store, so errors show without waiting
  } catch (err) {
    if (err instanceof ValidationError) { showErrors(err.errors); return; }
    throw err;
  }
  const btn = $('#submit');
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Saving…';
  try {
    if (editing) await store.updateTransaction(editing.id, payload);
    else await store.addTransaction(payload);
    month = payload.date.slice(0, 7); // jump to the saved entry's month
    closeForm();
    await refresh();
  } catch (err) {
    if (err instanceof ValidationError) showErrors(err.errors);
    else showErrors({ form: err.message || 'Couldn’t save. Try again.' });
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
});

form.addEventListener('input', syncForm);
form.addEventListener('change', syncForm);
for (const b of form.querySelectorAll('[data-kind]')) b.addEventListener('click', () => setKind(b.dataset.kind));
$('#close-form').addEventListener('click', closeForm);
$('#uni-info-btn').addEventListener('click', () => {
  const p = $('#uni-info');
  p.hidden = !p.hidden;
  $('#uni-info-btn').setAttribute('aria-expanded', String(!p.hidden));
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) closeForm(); });

// ---------- list and month actions ----------

$('#add-btn').addEventListener('click', () => openForm());
$('#prev').addEventListener('click', () => { month = shiftMonth(month, -1); confirmingDelete = null; render(); });
$('#next').addEventListener('click', () => { month = shiftMonth(month, 1); confirmingDelete = null; render(); });

$('#entries').addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.id === 'shared-toggle') { sharedOnly = !sharedOnly; render(); return; }
  if (t.dataset.edit) { openForm(rows.find((r) => r.id === Number(t.dataset.edit))); return; }
  if (t.dataset.del) { confirmingDelete = Number(t.dataset.del); render(); return; }
  if ('delNo' in t.dataset) { confirmingDelete = null; render(); return; }
  if (t.dataset.delYes) {
    try { await store.deleteTransaction(Number(t.dataset.delYes)); } catch (err) { console.error(err); }
    confirmingDelete = null;
    await refresh();
  }
});

render();
seedOnce().then(refresh);

// Offline support when installed as an app (GitHub Pages). Skipped where not allowed, e.g. previews.
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
