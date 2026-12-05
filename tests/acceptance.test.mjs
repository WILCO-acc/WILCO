// Spec Section 12: the 14 acceptance tests. Run with:  node tests/acceptance.test.mjs
// No libraries needed. Each test prints PASS or FAIL.
import { cardCaps, entryUniNote } from '../js/uni.js';
import { monthTotals, rowsInMonth } from '../js/totals.js';
import { validatePayload, ValidationError } from '../js/store.js';

let nextId = 1;
// Make a row in spec Section 3 shape. Amounts written in dollars here for readability.
function row(o) {
  return { id: nextId++, kind: 'expense', category: 'Food', description: 't', date: '2026-12-05',
           created_at: 0, card: null, channel: null, shared: null, own_share_cents: null,
           ...o, amount_cents: Math.round(o.amount * 100),
           own_share_cents: o.share == null ? null : Math.round(o.share * 100) };
}
const PP = 'uob-preferred-platinum', LS = 'uob-ladys-solitaire', MC = 'mobile-contactless', SO = 'selected-online';

const results = [];
function test(n, name, fn) {
  const fails = [];
  const eq = (label, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) fails.push(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };
  try { fn(eq); } catch (e) { fails.push('crashed: ' + e.message); }
  results.push({ n, name, ok: fails.length === 0 });
  console.log(`${fails.length ? 'FAIL' : 'PASS'}  #${n} ${name}`);
  fails.forEach(f => console.log('      ' + f));
}

test(1, 'Preferred contactless S$6', eq => {
  const r = row({ card: PP, channel: MC, amount: 6 });
  const ch = cardCaps([r]).preferred.channels[0];
  eq('blocks', ch.blocks, 1); eq('counted', ch.countedCents, 500); eq('part-block', ch.partBlockCents, 100);
  eq('base', ch.baseUni, 1); eq('bonus', ch.bonusUni, 9); eq('total', ch.totalUni, 10); eq('cap', ch.cap, 1080);
  eq('note', entryUniNote(r), '1 × S$5 blocks counted ($5.00) · $1.00 in the part-block earns nothing · 10 UNI$ before the monthly cap');
});

test(2, 'Preferred contactless S$3 + S$4 (per transaction)', eq => {
  const rs = [row({ card: PP, channel: MC, amount: 3 }), row({ card: PP, channel: MC, amount: 4 })];
  const ch = cardCaps(rs).preferred.channels[0];
  eq('spend', ch.spendCents, 700); eq('blocks', ch.blocks, 0); eq('total UNI$', ch.totalUni, 0);
  eq('note', entryUniNote(rs[0]), 'Under S$5 — earns no UNI$');
});

test(3, "Lady's Food S$3 + S$3 (pooled bonus)", eq => {
  const rs = [row({ card: LS, amount: 3 }), row({ card: LS, amount: 3 })];
  const food = cardCaps(rs).ladys.categories.find(c => c.category === 'Food');
  eq('category total', food.spendCents, 600); eq('bonus', food.bonusUni, 9);
  eq('base', food.baseUni, 0); eq('total', food.totalUni, 9);
});

test(4, "Lady's Food S$12", eq => {
  const food = cardCaps([row({ card: LS, amount: 12 })]).ladys.categories[0];
  eq('bonus', food.bonusUni, 18); eq('base', food.baseUni, 2); eq('total', food.totalUni, 20);
});

test(5, 'Shared Preferred S$100, my share S$25', eq => {
  const rs = [row({ card: PP, channel: MC, amount: 100, shared: 1, share: 25 })];
  const t = monthTotals(rs);
  eq('Out', t.outCents, 2500); eq('balance', t.balanceCents, -2500);
  eq('Where it went', t.breakdown, [{ category: 'Food', cents: 2500, percent: 100 }]);
  eq('owed back', t.shared.owedBackCents, 7500);
  const ch = cardCaps(rs).preferred.channels[0];
  eq('blocks', ch.blocks, 20); eq('base', ch.baseUni, 20); eq('bonus', ch.bonusUni, 180); eq('total', ch.totalUni, 200);
});

test(6, 'Shared S$80, share left blank', eq => {
  const t = monthTotals([row({ amount: 80, shared: 1 })]);
  eq('Out', t.outCents, 8000); eq('unsplit count', t.shared.unsplitCount, 1);
});

// Tests 7 and 12 are about saving, so they use the real "server" check in store.js.
function trySave(p) {
  try { return { ok: true, row: validatePayload(p) }; }
  catch (e) { if (e instanceof ValidationError) return { ok: false, errors: e.errors }; throw e; }
}
const base = { description: 't', date: '2026-12-05' };
test(7, 'Share S$120 on S$100 rejected', eq => {
  const r = trySave({ ...base, kind: 'expense', category: 'Food', amount: 100, shared: true, ownShare: 120 });
  eq('ok', r.ok, false); eq('message', r.errors && r.errors.ownShare, 'Your share can’t be more than the total amount.');
});

test(8, 'In S$3,000, Out S$2,400 -> +$600 surplus', eq => {
  const rs = [row({ kind: 'income', category: 'Salary', amount: 3000 }), row({ amount: 2400 }),
              row({ amount: 999, date: '2026-11-10' })];   // older month must not leak in
  const t = monthTotals(rowsInMonth(rs, '2026-12'));
  eq('balance', t.balanceCents, 60000); eq('state', t.state, 'surplus');
});

test(9, 'Preferred with no channel -> unclassified', eq => {
  const r = row({ card: PP, channel: null, amount: 23 });
  const p = cardCaps([r]).preferred;
  eq('unclassified blocks', p.unclassified.blocks, 4);
  eq('channel bonuses', p.channels.map(c => c.bonusUni), [0, 0]); eq('card bonus', p.bonusUni, 0);
  eq('note', entryUniNote(r), '4 × S$5 blocks once classified — pick a channel to count its UNI$');
});

test(10, "Lady's Transport S$20 -> base only", eq => {
  const l = cardCaps([row({ card: LS, category: 'Transport', amount: 20 })]).ladys;
  eq('footnote base', l.otherFootnote.baseUni, 4); eq('bonus', l.bonusUni, 0);
  eq('Food/Shopping bonus', l.categories.map(c => c.bonusUni), [0, 0]);
});

test(11, 'Preferred Selected online over the cap', eq => {
  const rs = [];
  for (let i = 0; i < 25; i++) rs.push(row({ card: PP, channel: SO, amount: 50 }));  // 250 blocks -> 2,250 uncapped
  rs.push(row({ card: PP, channel: MC, amount: 10 }));
  const [mc, so] = cardCaps(rs).preferred.channels;
  eq('SO bonus', so.bonusUni, 1080); eq('SO bar', so.barPercent, 100); eq('SO cap reached', so.capReached, true);
  eq('MC bonus', mc.bonusUni, 18); eq('MC cap reached', mc.capReached, false);
});

test(12, 'Income strips card/channel/shared/share', eq => {
  const r = trySave({ ...base, kind: 'income', category: 'Salary', amount: 3000, card: PP, channel: MC, shared: true, ownShare: 10 });
  eq('ok', r.ok, true);
  eq('stripped', [r.row.card, r.row.channel, r.row.shared, r.row.own_share_cents], [null, null, null, null]);
  const saved = { ...r.row, id: 99 };
  eq('no note', entryUniNote(saved), null);
  eq('no cap effect', cardCaps([saved]).empty, true);
});

test(13, 'Month scoping (5 Dec vs 28 Nov)', eq => {
  const rs = [row({ card: LS, amount: 10, date: '2026-12-05' }), row({ card: LS, amount: 7, date: '2026-11-28' })];
  const dec = rowsInMonth(rs, '2026-12'), nov = rowsInMonth(rs, '2026-11');
  eq('Dec list', dec.map(r => r.date), ['2026-12-05']); eq('Nov list', nov.map(r => r.date), ['2026-11-28']);
  eq('Dec Out', monthTotals(dec).outCents, 1000); eq('Dec caps spend', cardCaps(dec).ladys.spendCents, 1000);
  eq('Nov Out', monthTotals(nov).outCents, 700);
});

test(14, 'PRVI S$100 -> spend only', eq => {
  const r = row({ card: 'uob-prvi', amount: 100 });
  const c = cardCaps([r]);
  eq('PRVI block', c.prvi, { card: 'uob-prvi', spendCents: 10000 }); eq('no note', entryUniNote(r), null);
});

// Quick reconciliation from Section 12, on a mixed month.
test('R', 'Reconciliation: breakdown sums to Out, In - Out = balance', eq => {
  const t = monthTotals([row({ kind: 'income', amount: 500 }), row({ amount: 100, shared: 1, share: 30 }),
                         row({ amount: 80, shared: 1 }), row({ category: 'Bills', amount: 12.34 })]);
  eq('sum', t.breakdown.reduce((s, b) => s + b.cents, 0), t.outCents); eq('balance', t.inCents - t.outCents, t.balanceCents);
});

test('N', "Lady's 'more to next block' hint", eq => {
  const cat = rs => cardCaps(rs).ladys.categories[0];
  eq('S$12 -> S$3 more', cat([row({ card: LS, amount: 12 })]).toNextBlockCents, 300);
  eq('S$15 exact -> S$5 more', cat([row({ card: LS, amount: 15 })]).toNextBlockCents, 500);
  eq('cap reached -> hidden', cat([row({ card: LS, amount: 800 })]).toNextBlockCents, 0);
});

const passed = results.filter(r => r.ok).length;
console.log(`\n${passed} / ${results.length} passed`);
process.exitCode = passed === results.length ? 0 : 1;
