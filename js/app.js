// The screen: month switcher, three bottom tabs (Miles, Transactions, Breakdown) and the add / edit form.
// It never writes storage itself; it asks store.js (the "teller") to do it.

import { CONFIG, cardById, channelById } from './config.js';
import { createStore, localStorageBackend, memoryBackend, validatePayload, ValidationError, toCents } from './store.js';
import { rowsInMonth, monthTotals, effectiveAmount } from './totals.js';
import { entryUniNote, cardCaps, prviEstimateUni } from './uni.js';
import * as BK from './backup.js';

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
let tab = 'tx';              // which bottom tab is showing: 'miles' | 'tx' | 'breakdown'
const openCats = new Set();  // Breakdown categories whose transaction list is unfolded

// Pick where to keep data: the browser's storage, or memory if the browser blocks it.
try {
  store = createStore(localStorageBackend());
} catch {
  store = createStore(memoryBackend());
  $('#notice').hidden = false;
}

// Entries are no longer bundled with the public app (privacy, 11 Dec 2026).
// A new phone starts empty; use Backup → Restore from GitHub to bring entries back.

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
  // Like flipping between pages of a binder: every page is drawn, only one is shown.
  for (const b of document.querySelectorAll('.tabbar [data-tab]')) {
    b.setAttribute('aria-selected', String(b.dataset.tab === tab));
    $('#page-' + b.dataset.tab).hidden = b.dataset.tab !== tab;
  }
  renderBalance(monthRows);
  renderBreakdown(monthRows);
  renderCaps(monthRows);
  renderHow();
  renderEntries(monthRows);
}

function showTab(name) {
  if (name === tab) return;
  tab = name;
  confirmingDelete = null;
  render();
  window.scrollTo(0, 0);
}
for (const b of document.querySelectorAll('.tabbar [data-tab]')) b.addEventListener('click', () => showTab(b.dataset.tab));

function renderBalance(monthRows) {
  const el = $('#balance');
  if (loadState === 'loading') { el.innerHTML = '<p class="muted">Loading your entries…</p>'; return; }
  if (loadState === 'error') { el.innerHTML = '<p class="err">Couldn’t load your entries. Pull to retry, or reopen the page.</p>'; return; }
  const t = monthTotals(monthRows);
  const sign = t.balanceCents > 0 ? '+' : '';
  const caption = !rows.length ? 'Nothing logged yet. Add an entry, or restore a backup (top right)'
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
    ${t.shared ? `<p class="shared-line">${sharedSummary(t.shared)}</p>` : ''}
    ${uniStrip(monthRows)}`;
}

// "UNI$ credited" line on the Transactions tab: what Lady's + Preferred earned this month.
function uniStrip(monthRows) {
  const c = cardCaps(monthRows);
  if (c.empty) return '';
  const L = c.ladys.totalUni, P = c.preferred.totalUni;
  const parts = [];
  if (c.ladys.spendCents) parts.push(`Lady’s ${uni(L)}`);
  if (c.preferred.spendCents) parts.push(`Preferred ${uni(P)}`);
  if (c.prvi.spendCents) parts.push(`PRVI ${money(c.prvi.spendCents)} spent`);
  return `<div class="uni-strip"><span>UNI$ credited this month</span><strong>${uni(L + P)} UNI$</strong>
    <small>${esc(parts.join(' · '))}${c.preferred.unclassified.count ? ' · some Preferred entries need a channel' : ''}</small></div>`;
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
  if (loadState !== 'ready') { el.innerHTML = '<p class="muted">Loading…</p>'; return; }
  const t = monthTotals(monthRows);
  if (!t.breakdown.length) {
    el.innerHTML = `<h2>Breakdown</h2><p class="muted">No spending logged in ${esc(monthLabel(month))} yet</p>`;
    return;
  }
  const parts = t.breakdown.filter((b) => b.cents > 0);
  const spends = monthRows.filter((r) => r.kind === 'expense');
  el.innerHTML = `<h2>Breakdown</h2>
    <p class="label">Spent in ${esc(monthLabel(month))}: <strong>${money(t.outCents)}</strong> (your share of shared bills)</p>
    ${parts.length ? `<svg class="pie" viewBox="0 0 200 200" role="img" aria-label="Spending by category, ${esc(monthLabel(month))}">${pieSvg(parts, t.outCents)}</svg>` : ''}
    <ul class="cat-list">${t.breakdown.map((b) => {
      const open = openCats.has(b.category);
      const list = spends.filter((r) => r.category === b.category);
      return `<li class="cat-item" data-cat="${esc(b.category)}">
        <button type="button" class="cat-btn" data-cat-toggle="${esc(b.category)}" aria-expanded="${open}">
          <i style="background:${catColor(b.category)}"></i>
          <span>${esc(b.category)} <small class="muted">· ${list.length}</small></span>
          <span class="lg-amt">${money(b.cents)}</span><span class="lg-pct muted">${b.percent}%</span>
          <span class="chev" aria-hidden="true">›</span>
        </button>
        ${open ? `<ul class="cat-tx">${list.map((r) => `<li><span>${esc(r.description)}<span class="when">${esc(dayLabel(r.date))}${r.shared ? (r.own_share_cents == null ? ' · shared, no share yet' : ` · shared, paid ${money(r.amount_cents)}`) : ''}</span></span>
          <strong>${money(effectiveAmount(r))}</strong></li>`).join('')}</ul>` : ''}
      </li>`;
    }).join('')}</ul>`;
}

// Tap a category: unfold / fold its list of transactions (like a drawer).
$('#breakdown').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cat-toggle]');
  if (b) { const c = b.dataset.catToggle; openCats.has(c) ? openCats.delete(c) : openCats.add(c); render(); return; }
  // Tap a pie slice: unfold that category too.
  const slice = e.target.closest('.pie [data-cat]');
  if (slice) { openCats.add(slice.dataset.cat); render(); }
});

// Hover a slice or a category row: highlight that category in both.
function highlightCat(cat) {
  for (const n of document.querySelectorAll('#breakdown [data-cat]')) {
    n.classList.toggle('dim', cat !== null && n.dataset.cat !== cat);
  }
}
$('#breakdown').addEventListener('pointerover', (e) => { if (e.pointerType !== 'mouse') return; const n = e.target.closest('[data-cat]'); highlightCat(n ? n.dataset.cat : null); });
$('#breakdown').addEventListener('pointerleave', () => highlightCat(null));


// ---------- Card caps — in UNI$ (spec Sections 8 to 10) ----------
const uni = (n) => n.toLocaleString(CONFIG.locale);
const chLabel = (id) => channelById(id)?.label || id;

const INFO = {
  caps: 'Caps are on Bonus UNI$, not on dollars spent. UNI$ are earned per full S$5 block: S$6 earns on S$5 only, the extra S$1 earns nothing. Each block earns UNI$1 base + UNI$9 bonus. UOB converts UNI$1 into 2 KrisFlyer miles. The two cards round differently: Lady’s Solitaire pools each bonus category’s month total before cutting into blocks; Preferred Platinum cuts each transaction on its own.',
  ladys: 'UOB Lady’s Solitaire: UNI$10 per S$5 block (UNI$1 base + UNI$9 bonus) in your two picked categories, here Food (Dining) and Shopping (Fashion). Bonus capped at 1,350 Bonus UNI$ per category, 2,700 per month. Bonus is pooled per category per month; base is per entry. Other categories earn base only. Figures from UOB terms effective 1 Aug 2025, checked 26 Nov 2026.',
  preferred: 'UOB Preferred Platinum Visa: UNI$10 per S$5 block (UNI$1 base + UNI$9 bonus) on mobile contactless and selected online spend, each capped at 1,080 Bonus UNI$ per month (2,160 total). Blocks are counted per transaction. Other / physical card taps earn base only. SimplyGo: UOB pools the month’s SimplyGo fares as mobile contactless, so log them as one monthly entry. Figures from UOB terms effective 1 Oct 2025, checked 26 Nov 2026.',
  prvi: 'UOB PRVI Miles: 1.4 miles per S$1 local, 2.4 overseas, 3 in MYR / IDR / THB / VND, up to 8 on Agoda / Expedia. No minimum spend, no cap on miles. Each purchase earns on its full amount, rounded down to a whole UNI$ (no S$5 blocks). The Miles tab estimates PRVI at the local rate (UNI$0.7 per S$1), so overseas or Agoda / Expedia spend will earn more than shown.',
};

const miles = (u) => u * CONFIG.UNI.MILES_PER_UNI;

// One ring per bonus cap: how full it is, and how many dollars you can still spend before it's full.
// Like a fuel gauge in reverse: it fills up as you spend.
function gauge(name, l, leftCents) {
  const pct = Math.min(100, l.bonusUni * 100 / l.cap);
  const R = 38, len = 2 * Math.PI * R;
  const state = l.capReached ? 'full' : pct >= 80 ? 'near' : '';
  return `<div class="gauge ${state}">
    <svg viewBox="0 0 100 100" role="img" aria-label="${esc(name)}: ${Math.round(pct)}% of bonus cap used">
      <circle class="trk" cx="50" cy="50" r="${R}"/>
      ${pct > 0 ? `<circle class="val" cx="50" cy="50" r="${R}" stroke-dasharray="${(len * pct / 100).toFixed(1)} ${len.toFixed(1)}"/>` : ''}
      <text x="50" y="56">${Math.round(pct)}%</text>
    </svg>
    <p class="g-name">${esc(name)}</p>
    <p class="g-left">${l.capReached ? 'Cap reached<small>extra spend earns base only</small>' : `${money(leftCents)}<small>left before the cap</small>`}</p>
    <p class="g-uni">${uni(l.bonusUni)} / ${uni(l.cap)} bonus UNI$</p>
  </div>`;
}

const details = (lines) => `<details><summary>Details</summary>${lines.filter(Boolean).map((t) => `<p>${t}</p>`).join('')}</details>`;

function renderCaps(monthRows) {
  const el = $('#caps'), cards = $('#cards');
  cards.hidden = true;
  if (loadState !== 'ready') { el.innerHTML = '<p class="muted">Loading…</p>'; return; }
  const c = cardCaps(monthRows);
  if (c.empty) {
    el.innerHTML = `<h2>Miles</h2><p class="muted">No card spending logged in ${esc(monthLabel(month))} yet — pick a card when you add an entry and your miles will show here.</p>`;
    return;
  }
  const L = c.ladys, P = c.preferred;
  const prviUni = prviEstimateUni(monthRows);
  const totalUni = L.totalUni + P.totalUni + prviUni;

  el.innerHTML = `<div class="m-hero">
      <p class="label">Miles earned in ${esc(monthLabel(month))}</p>
      <p class="num">≈ ${uni(miles(totalUni))} <small>miles</small></p>
      <p class="muted">${uni(totalUni)} UNI$ · UNI$1 = 2 KrisFlyer miles</p>
      <div class="m-split">
        <div><span>Lady’s</span><strong>${uni(miles(L.totalUni))}</strong></div>
        <div><span>Preferred</span><strong>${uni(miles(P.totalUni))}</strong></div>
        <div><span>PRVI</span><strong>${prviUni ? '≈ ' : ''}${uni(miles(prviUni))}</strong></div>
      </div>
    </div>`;

  // Lady's pools each category, so cents already sitting in a part-block count toward the room left.
  let html = `<section class="m-card"><header><h3>UOB Lady’s Solitaire</h3><small>${uni(L.bonusUni)} / ${uni(L.cap)} bonus UNI$ this month</small></header>
    <div class="gauges">${L.categories.map((x) => gauge(x.category === 'Food' ? 'Food · Dining' : 'Shopping · Fashion', x, Math.max(0, x.roomCents - x.partBlockCents))).join('')}</div>
    ${details([
      ...L.categories.map((x) => `<b>${esc(x.category)}:</b> spent ${money(x.spendCents)} · ${money(x.countedCents)} in full S$5 blocks · ${uni(x.totalUni)} UNI$${x.toNextBlockCents ? ` · ${money(x.toNextBlockCents)} more tips it into the next block` : ''}`),
      L.otherFootnote.spendCents ? `Other categories: ${money(L.otherFootnote.spendCents)} · ${uni(L.otherFootnote.baseUni)} UNI$ base only` : '',
    ])}
  </section>`;
  html += `<section class="m-card"><header><h3>UOB Preferred Platinum</h3><small>${uni(P.bonusUni)} / ${uni(P.cap)} bonus UNI$ this month</small></header>
    ${P.unclassified.count ? `<p class="foot flag">${P.unclassified.count} ${P.unclassified.count === 1 ? 'entry needs' : 'entries need'} a payment channel (${money(P.unclassified.spendCents)}). Edit ${P.unclassified.count === 1 ? 'it' : 'them'} on the Transactions tab to count the UNI$.</p>` : ''}
    <div class="gauges">${P.channels.map((x) => gauge(chLabel(x.channel), x, x.roomCents)).join('')}</div>
    ${details([
      'Each purchase counts in its own full S$5 blocks, so the amount left assumes purchases in multiples of S$5.',
      ...P.channels.map((x) => `<b>${esc(chLabel(x.channel))}:</b> spent ${money(x.spendCents)} · ${money(x.countedCents)} in full S$5 blocks · ${uni(x.totalUni)} UNI$${x.partBlockCents ? ` · ${money(x.partBlockCents)} in part-blocks earns nothing` : ''}`),
      P.otherFootnote.spendCents ? `Other / physical card tap: ${money(P.otherFootnote.spendCents)} · ${uni(P.otherFootnote.baseUni)} UNI$ base only` : '',
    ])}
  </section>`;
  html += `<section class="m-card"><header><h3>UOB PRVI Miles</h3><small>no cap</small></header>
    <div class="m-prvi"><div><strong>${money(c.prvi.spendCents)}</strong><small>spent</small></div>
    <div style="text-align:right"><strong>≈ ${uni(miles(prviUni))}</strong><small>miles at the local rate</small></div></div>
  </section>`;
  cards.innerHTML = html;
  cards.hidden = false;
}

// "How it works" on the Miles tab: all the explanations in one place, each folds open.
const HOW = [
  ['caps', 'How UNI$ and caps work'],
  ['ladys', 'UOB Lady’s Solitaire'],
  ['preferred', 'UOB Preferred Platinum Visa'],
  ['prvi', 'UOB PRVI Miles'],
];
function renderHow() {
  const el = $('#how');
  if (el.dataset.drawn) return; // fixed text: draw once so open/closed folds stay put
  el.dataset.drawn = '1';
  el.className = 'panel how';
  el.innerHTML = `<h2>How it works</h2>` + HOW.map(([id, title]) =>
    `<details><summary>${esc(title)}</summary><p>${esc(INFO[id])} <a href="https://www.uob.com.sg/personal/cards/index.page" target="_blank" rel="noopener">UOB cards</a></p></details>`).join('');
}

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
    scheduleBackup();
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
    try { await store.deleteTransaction(Number(t.dataset.delYes)); scheduleBackup(); } catch (err) { console.error(err); }
    confirmingDelete = null;
    await refresh();
  }
});

// ---------- backup (GitHub + file) ----------
// The phone is the wallet, the private GitHub repo is the safe. After every change the app
// quietly puts a fresh copy in the safe (a few seconds later), and once a day when it opens.
let bk = {};
try { bk = BK.loadSettings(); } catch { bk = {}; }
let bkTimer = null, bkBusy = false, bkAgain = false;
const bkSheet = $('#bk-sheet');

function bkSave() { try { BK.saveSettings(bk); } catch (e) { console.error(e); } }
function bkSay(text, isErr = false) { const m = $('#bk-msg'); m.textContent = text; m.className = isErr ? 'err' : ''; }
function ago(iso) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? `today ${d.toLocaleTimeString(CONFIG.locale, { hour: 'numeric', minute: '2-digit' })}`
    : d.toLocaleDateString(CONFIG.locale, { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString(CONFIG.locale, { hour: 'numeric', minute: '2-digit' });
}

function renderBackupChip() {
  const b = $('#bk-open');
  b.classList.remove('off', 'bad');
  if (!store.persistent) { b.hidden = true; return; }
  if (!BK.isConnected(bk)) { b.textContent = '☁ Turn on backup'; b.classList.add('off'); return; }
  if (bkBusy) { b.textContent = '☁ Backing up…'; return; }
  if (bk.needsChoice) { b.textContent = '⚠ Backup needs you'; b.classList.add('bad'); return; }
  if (bk.lastError) { b.textContent = '⚠ Backup problem'; b.classList.add('bad'); return; }
  b.textContent = bk.lastBackupAt ? `☁ Backed up ${ago(bk.lastBackupAt)}` : '☁ Backup on';
}

const SETUP_STEPS = `<details class="bk-steps"><summary>How to set this up (about 3 minutes)</summary><ol>
  <li><b>Make a private safe.</b> Open <a href="https://github.com/new?name=${BK.DEFAULT_REPO}&visibility=private" target="_blank" rel="noopener">github.com/new</a>. Name it <b>${BK.DEFAULT_REPO}</b>, choose <b>Private</b>, then tap <b>Create repository</b>.</li>
  <li><b>Make a key for that safe only.</b> Open <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">GitHub → new fine-grained token</a>. Name: “Finance Tracker phone”. Expiration: 1 year (custom date).</li>
  <li>Under <b>Repository access</b>, pick <b>Only select repositories</b> and choose <b>${BK.DEFAULT_REPO}</b>.</li>
  <li>Under <b>Permissions → Repository permissions</b>, set <b>Contents</b> to <b>Read and write</b>. Leave everything else as it is.</li>
  <li>Tap <b>Generate token</b>, copy it (starts with <code>github_pat_</code>), and paste it below.</li>
</ol></details>`;

function renderBackupSheet() {
  const el = $('#bk-body');
  if (!store.persistent) { el.innerHTML = '<p class="muted">This preview can’t save, so backup is off here. Use the app on your phone.</p>'; return; }
  if (!BK.isConnected(bk)) {
    el.innerHTML = `<p class="bk-small">Keeps a copy of every entry in a <b>private</b> GitHub repository that only you can open, so deleting the app never loses your data.</p>
      ${SETUP_STEPS}
      <label class="field"><span>Your GitHub username</span><input id="bk-owner" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(bk.owner || '')}" placeholder="e.g. WILCO-acc"></label>
      <label class="field"><span>Private repository name</span><input id="bk-repo" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(bk.repo || BK.DEFAULT_REPO)}"></label>
      <label class="field"><span>Key (token)</span><input id="bk-token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="github_pat_…"></label>
      <div class="bk-btns"><button type="button" class="primary" id="bk-connect">Connect and back up</button></div>`;
    return;
  }
  const state = bkBusy ? 'Backing up…'
    : bk.lastError ? `Last try failed: ${bk.lastError}`
    : bk.lastBackupAt ? `✓ Backed up ${ago(bk.lastBackupAt)} to ${bk.owner}/${bk.repo}` : `Connected to ${bk.owner}/${bk.repo}`;
  el.innerHTML = `${bk.needsChoice ? `<div class="bk-choice"><p><b>There’s already a backup on GitHub</b> (${bk.needsChoice.count} entries, saved ${esc(ago(bk.needsChoice.savedAt))}). This phone has ${rows.length}. Which one do you want to keep?</p>
      <div class="bk-btns"><button type="button" class="primary" id="bk-restore">Use the GitHub backup on this phone</button>
      <button type="button" id="bk-overwrite">Keep this phone’s entries (replace the backup)</button></div></div>` : ''}
    <p class="bk-state ${bk.lastError ? 'bad' : ''}">${esc(state)}</p>
    <p class="muted bk-small">Backs up a few seconds after every change, and once a day when the app opens. GitHub keeps every older copy too.</p>
    <div class="bk-btns">
      ${bk.needsChoice ? '' : '<button type="button" class="primary" id="bk-now">Back up now</button><button type="button" id="bk-restore">Restore from GitHub</button>'}
      <button type="button" id="bk-disconnect">Turn off backup on this phone</button>
    </div>`;
}

function openBackup() { bkSay(''); renderBackupSheet(); bkSheet.hidden = false; $('#add-btn').hidden = true; }
function closeBackup() { bkSheet.hidden = true; $('#add-btn').hidden = false; }

async function backupNow() {
  if (!BK.isConnected(bk) || !store.persistent || bk.needsChoice) return;
  if (bkBusy) { bkAgain = true; return; }
  bkBusy = true; renderBackupChip(); if (!bkSheet.hidden) renderBackupSheet();
  try {
    bk.lastBackupAt = await BK.pushBackup(bk, await store.exportLedger());
    bk.lastError = null;
  } catch (e) {
    console.error(e);
    bk.lastError = e.message || 'Backup failed. It will try again later.';
  }
  bkBusy = false; bkSave(); renderBackupChip(); if (!bkSheet.hidden) renderBackupSheet();
  if (bkAgain) { bkAgain = false; backupNow(); }
}
function scheduleBackup() { clearTimeout(bkTimer); bkTimer = setTimeout(() => { bkTimer = null; backupNow(); }, 3000); }
// Leaving the app (home button / switching apps): don't wait, back up now.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && bkTimer) { clearTimeout(bkTimer); bkTimer = null; backupNow(); }
});

async function replaceWith(backup, source) {
  const n = backup.rows.length;
  if (!confirm(`Replace the ${rows.length} entries on this phone with the ${n} entries from ${source}?`)) return false;
  await store.restoreLedger(backup);
  await refresh();
  bkSay(`Done: ${n} entries restored.`);
  return true;
}

async function connect() {
  const owner = $('#bk-owner').value.trim(), repo = $('#bk-repo').value.trim(), token = $('#bk-token').value.trim();
  if (!owner || !repo || !token) { bkSay('Fill in all three boxes first.', true); return; }
  const trial = { owner, repo, token };
  bkSay('Checking with GitHub…');
  try {
    const remote = await BK.fetchRemote(trial);
    bk = { ...trial, lastBackupAt: null, lastError: null,
           needsChoice: remote ? { count: remote.backup.rows.length, savedAt: remote.backup.savedAt } : null };
    bkSave();
    bkSay(remote ? 'Connected. Pick which entries to keep.' : 'Connected.');
    renderBackupSheet(); renderBackupChip();
    if (!remote) await backupNow();
  } catch (e) {
    bkSay(e.message || 'Couldn’t connect.', true);
  }
}

$('#bk-open').addEventListener('click', openBackup);
$('#bk-close').addEventListener('click', closeBackup);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !bkSheet.hidden) closeBackup(); });
bkSheet.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  try {
    if (t.id === 'bk-connect') await connect();
    if (t.id === 'bk-now') { bkSay(''); await backupNow(); }
    if (t.id === 'bk-overwrite') {
      if (!confirm(`Replace the GitHub backup (${bk.needsChoice.count} entries) with this phone’s ${rows.length} entries? GitHub still keeps the older copy in its history.`)) return;
      bk.needsChoice = null; bkSave(); await backupNow(); }
    if (t.id === 'bk-disconnect') {
      if (!confirm('Turn off backup on this phone? Your backups stay safe on GitHub.')) return;
      bk = { owner: bk.owner, repo: bk.repo }; bkSave(); renderBackupSheet(); renderBackupChip(); bkSay('Backup turned off on this phone.');
    }
    if (t.id === 'bk-restore') {
      bkSay('Fetching your backup…');
      const remote = await BK.fetchRemote(bk);
      if (!remote) { bkSay('There’s no backup on GitHub yet.', true); return; }
      if (await replaceWith(remote.backup, `the GitHub backup (${ago(remote.backup.savedAt)})`)) {
        bk.needsChoice = null; bk.lastBackupAt = remote.backup.savedAt; bk.lastError = null; bkSave();
      } else bkSay('');
      renderBackupSheet(); renderBackupChip();
    }
    if (t.id === 'bk-download') {
      const data = BK.toBackup(await store.exportLedger());
      const name = `finance-tracker-backup-${todayStr()}.json`;
      const file = new File([JSON.stringify(data, null, 1)], name, { type: 'application/json' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file] }); // iPhone: choose "Save to Files"
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(file); a.download = name; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      }
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return; // closed the share sheet
    console.error(err);
    bkSay(err.message || 'Something went wrong.', true);
  }
});
$('#bk-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const backup = BK.fromBackup(JSON.parse(await f.text()));
    if (await replaceWith(backup, `the file “${f.name}”`)) scheduleBackup();
  } catch (err) {
    bkSay(err instanceof SyntaxError ? 'That file isn’t a Finance Tracker backup.' : err.message, true);
  }
});
// Keep "Backed up 5 min ago" fresh.
setInterval(renderBackupChip, 60000);

render();
renderBackupChip();
refresh().then(() => {
  // Daily backup when the app opens.
  if (BK.isConnected(bk) && (!bk.lastBackupAt || Date.now() - new Date(bk.lastBackupAt).getTime() > BK.AUTO_EVERY_MS)) backupNow();
});

// Offline support when installed as an app (GitHub Pages). Skipped where not allowed, e.g. previews.
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
