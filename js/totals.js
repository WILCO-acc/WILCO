// Personal money for one month: balance, In, Out, "Where it went", shared summary.
// Spec Sections 5 and 7. All cents.

// THE one rule for "how much of this was really my spending" (Section 7).
// Personal totals only. Never used in card / UNI$ maths.
export function effectiveAmount(row) {
  if (row.shared && row.own_share_cents != null) return row.own_share_cents;
  return row.amount_cents;
}

// month = 'YYYY-MM'. Scoped by the entry's date, not created_at.
export function rowsInMonth(rows, month) {
  return rows.filter(r => r.date.slice(0, 7) === month);
}

export function monthTotals(monthRows) {
  let inCents = 0, outCents = 0;
  const byCat = {};
  for (const r of monthRows) {
    if (r.kind === 'income') { inCents += r.amount_cents; continue; }
    const amt = effectiveAmount(r);
    outCents += amt;
    byCat[r.category] = (byCat[r.category] || 0) + amt;
  }
  const breakdown = Object.entries(byCat)
    .map(([category, cents]) => ({ category, cents,
      percent: outCents > 0 ? Math.round(cents * 100 / outCents) : 0 }))
    .sort((a, b) => b.cents - a.cents);

  const shared = monthRows.filter(r => r.kind === 'expense' && r.shared);
  const paid = shared.reduce((s, r) => s + r.amount_cents, 0);
  const own = shared.reduce((s, r) => s + effectiveAmount(r), 0);

  const balance = inCents - outCents;
  return {
    inCents, outCents, balanceCents: balance,
    state: balance > 0 ? 'surplus' : balance < 0 ? 'deficit' : 'break-even',
    breakdown,
    shared: shared.length === 0 ? null : {
      count: shared.length, paidCents: paid, ownCents: own,
      owedBackCents: paid - own,                         // display only, never added to In
      unsplitCount: shared.filter(r => r.own_share_cents == null).length,
    },
  };
}
