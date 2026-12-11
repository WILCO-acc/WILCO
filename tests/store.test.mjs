// Run with: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, memoryBackend, MSG, ValidationError, toCents } from '../js/store.js';

const fresh = () => createStore(memoryBackend(), { now: () => 1000 });
const exp = (over = {}) => ({ kind: 'expense', amount: 12.5, category: 'Food', description: 'Lunch', date: '2026-12-05', ...over });

test('add stores cents and returns an id; list is date DESC, id DESC', async () => {
  const s = fresh();
  const a = await s.addTransaction(exp({ date: '2026-11-28' }));
  const b = await s.addTransaction(exp());
  const c = await s.addTransaction(exp({ amount: '3.10' }));
  assert.deepEqual([a, b, c], [1, 2, 3]);
  const rows = await s.listTransactions();
  assert.deepEqual(rows.map((r) => r.id), [3, 2, 1]);
  assert.equal(rows[2].amount_cents, 1250);
  assert.equal(rows[0].amount_cents, 310);
  assert.equal(rows[0].created_at, 1000);
});

test('amount limits: > 0, ≤ 1,000,000, max 2 decimals', async () => {
  const s = fresh();
  for (const [amount, msg] of [[0, MSG.amountRequired], [-5, MSG.amountRequired], ['', MSG.amountRequired], ['abc', MSG.amountRequired],
    [1_000_000.01, MSG.amountTooBig], [1.234, MSG.amountDecimals]]) {
    await assert.rejects(s.addTransaction(exp({ amount })), (e) => e instanceof ValidationError && e.errors.amount === msg);
  }
  assert.equal(await s.addTransaction(exp({ amount: 1_000_000 })), 1);
  assert.equal(toCents(0.1 + 0.2), 30);
});

test('description, category, date checks', async () => {
  const s = fresh();
  await assert.rejects(s.addTransaction(exp({ description: '  ' })), (e) => e.errors.description === MSG.descriptionRequired);
  await assert.rejects(s.addTransaction(exp({ description: 'x'.repeat(121) })), (e) => e.errors.description === MSG.descriptionTooLong);
  await assert.rejects(s.addTransaction(exp({ category: '' })), (e) => e.errors.category === MSG.categoryRequired);
  await assert.rejects(s.addTransaction(exp({ category: 'x'.repeat(41) })), (e) => e.errors.category === MSG.categoryTooLong);
  for (const date of ['2026-02-30', '2026-13-01', '5/12/2026', '']) {
    await assert.rejects(s.addTransaction(exp({ date })), (e) => e.errors.date === MSG.dateInvalid);
  }
});

test('acceptance 7: share above total is rejected with the exact message', async () => {
  const s = fresh();
  await assert.rejects(s.addTransaction(exp({ amount: 100, shared: true, ownShare: 120 })),
    (e) => e.errors.ownShare === 'Your share can’t be more than the total amount.');
});

test('shared: share 0 allowed, blank share stays null, share dropped when not shared', async () => {
  const s = fresh();
  await s.addTransaction(exp({ amount: 100, shared: true, ownShare: 0 }));
  await s.addTransaction(exp({ amount: 80, shared: true, ownShare: '' }));
  await s.addTransaction(exp({ amount: 50, shared: false, ownShare: 10 }));
  const [c, b, a] = await s.listTransactions();
  assert.equal(a.own_share_cents, 0); assert.equal(a.shared, 1);
  assert.equal(b.own_share_cents, null); assert.equal(b.shared, 1);
  assert.equal(c.own_share_cents, null); assert.equal(c.shared, 0);
});

test('acceptance 12: income strips card, channel, shared, own share', async () => {
  const s = fresh();
  await s.addTransaction({ kind: 'income', amount: 3000, category: 'Salary', description: 'Nov salary', date: '2026-12-01',
    card: 'uob-ladys-solitaire', channel: 'mobile-contactless', shared: true, ownShare: 10 });
  const [r] = await s.listTransactions();
  assert.equal(r.amount_cents, 300000);
  assert.deepEqual([r.card, r.channel, r.shared, r.own_share_cents], [null, null, null, null]);
});

test('channel kept only on Preferred Platinum; bad ids rejected', async () => {
  const s = fresh();
  await s.addTransaction(exp({ card: 'uob-preferred-platinum', channel: 'selected-online' }));
  await s.addTransaction(exp({ card: 'uob-prvi', channel: 'selected-online' }));
  const [prvi, pref] = await s.listTransactions();
  assert.equal(pref.channel, 'selected-online');
  assert.equal(prvi.channel, null);
  await assert.rejects(s.addTransaction(exp({ card: 'dbs' })), (e) => e.errors.card === MSG.cardInvalid);
  await assert.rejects(s.addTransaction(exp({ card: 'uob-preferred-platinum', channel: 'x' })), (e) => e.errors.channel === MSG.channelInvalid);
});

test('update keeps id and created_at, validates; delete removes; ids never reused', async () => {
  let t = 1000;
  const s = createStore(memoryBackend(), { now: () => t++ });
  const id = await s.addTransaction(exp());
  await s.updateTransaction(id, exp({ amount: 7, description: 'Dinner' }));
  let [r] = await s.listTransactions();
  assert.deepEqual([r.id, r.amount_cents, r.description, r.created_at], [1, 700, 'Dinner', 1000]);
  await assert.rejects(s.updateTransaction(id, exp({ amount: 0 })), ValidationError);
  await assert.rejects(s.updateTransaction(99, exp()), /no longer exists/);
  await s.deleteTransaction(id);
  assert.equal((await s.listTransactions()).length, 0);
  assert.equal(await s.addTransaction(exp()), 2);
});

test('importRows keeps every field and id; rejects bad rows all-or-nothing', async () => {
  const s = fresh();
  const old = [
    { id: 5, kind: 'expense', amount_cents: 1299, category: 'Food', description: 'Kopi', date: '2026-11-26', created_at: 111, card: 'uob-preferred-platinum', channel: null, shared: null, own_share_cents: null },
    { id: 9, kind: 'expense', amount_cents: 10000, category: 'Fun', description: 'Dinner', date: '2026-12-05', created_at: 222, card: 'uob-ladys-solitaire', channel: null, shared: 1, own_share_cents: 2500 },
  ];
  assert.equal(await s.importRows(old), 2);
  assert.deepEqual(await s.listTransactions(), [old[1], old[0]]);
  assert.equal(await s.addTransaction(exp()), 10);
  await assert.rejects(s.importRows([{ ...old[0], id: 20 }, { ...old[0], id: 21, own_share_cents: 99999 }]), /nothing saved/);
  await assert.rejects(s.importRows([{ ...old[0] }]), /id already used/);
  assert.equal((await s.listTransactions()).length, 3);
});

test('exportLedger / restoreLedger round trip, all-or-nothing', async () => {
  const a = createStore(memoryBackend());
  await a.addTransaction(exp({ description: 'Kopi’s' }));
  await a.addTransaction(exp({ category: 'Housing' }));
  const saved = await a.exportLedger();
  const b = createStore(memoryBackend());
  await b.addTransaction(exp({ description: 'will be replaced' }));
  assert.equal(await b.restoreLedger(saved), 2);
  assert.deepEqual(await b.listTransactions(), await a.listTransactions());
  const id = await b.addTransaction(exp());
  assert.equal(id, 3); // ids carry on after the restored ones
  await assert.rejects(b.restoreLedger({ rows: [{ ...saved.rows[0], amount_cents: -1 }] }), /nothing changed/);
  assert.equal((await b.listTransactions()).length, 3);
});
