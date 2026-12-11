// UNI$ maths for the three UOB cards (spec Sections 8, 9, 10).
// Pure functions: give them the rows for ONE month (spec Section 3 shape), get numbers back.
// Card maths always uses the FULL amount_cents (shared bills count in full).
// Lady's and Preferred are deliberately separate code: they round differently.
import { CONFIG } from './config.js';

const U = CONFIG.UNI;   // the UNI$ constants block (see config.js)
const blocksOf = cents => Math.floor(cents / U.BLOCK_CENTS);
const sum = (list, f) => list.reduce((s, x) => s + f(x), 0);
const cardRows = (rows, card) => rows.filter(r => r.kind === 'expense' && r.card === card);

// Room left in UNI$ -> dollars of full S$5 blocks needed to use it up.
// GUESS: rounded up to a whole block.
const roomCents = roomUni => Math.ceil(roomUni / U.BONUS_PER_BLOCK) * U.BLOCK_CENTS;

// ---------- Lady's Solitaire: bonus POOLED per category, base PER ENTRY ----------
export function ladysCaps(monthRows) {
  const mine = cardRows(monthRows, 'uob-ladys-solitaire');
  const B = U.BLOCK_CENTS;

  const categories = U.LADYS_BONUS_CATEGORIES.map(cat => {
    const list = mine.filter(r => r.category === cat);
    const spend = sum(list, r => r.amount_cents);
    const bonusBlocks = blocksOf(spend);                                   // pool first, then cut
    const bonusUni = Math.min(bonusBlocks * U.BONUS_PER_BLOCK, U.LADYS_CATEGORY_CAP);
    const baseUni = sum(list, r => blocksOf(r.amount_cents)) * U.BASE_PER_BLOCK; // each entry on its own
    const part = spend - bonusBlocks * B;
    const room = U.LADYS_CATEGORY_CAP - bonusUni;
    return {
      category: cat, spendCents: spend,
      countedCents: bonusBlocks * B,
      partBlockCents: part,                                  // earned no bonus (yet)
      // Spend needed to fill the next S$5 block. A full S$5 when exactly on a block edge;
      // 0 (hidden) once the category cap is reached, since more spend earns no bonus. (User's choice, 6 Dec 2026.)
      toNextBlockCents: bonusUni >= U.LADYS_CATEGORY_CAP ? 0 : B - part,
      baseUni, bonusUni, totalUni: baseUni + bonusUni,
      cap: U.LADYS_CATEGORY_CAP, roomUni: room, roomCents: roomCents(room),
      capReached: bonusUni >= U.LADYS_CATEGORY_CAP,
      barPercent: Math.min(100, bonusUni * 100 / U.LADYS_CATEGORY_CAP),
    };
  });

  const others = mine.filter(r => !U.LADYS_BONUS_CATEGORIES.includes(r.category));
  const otherFootnote = { spendCents: sum(others, r => r.amount_cents),
                          baseUni: sum(others, r => blocksOf(r.amount_cents)) * U.BASE_PER_BLOCK };

  const bonus = Math.min(sum(categories, c => c.bonusUni), U.LADYS_TOTAL_CAP);
  const base = sum(categories, c => c.baseUni) + otherFootnote.baseUni;
  return {
    card: 'uob-ladys-solitaire', spendCents: sum(mine, r => r.amount_cents),
    bonusUni: bonus, cap: U.LADYS_TOTAL_CAP, totalUni: base + bonus,
    roomUni: U.LADYS_TOTAL_CAP - bonus, capReached: bonus >= U.LADYS_TOTAL_CAP,
    barPercent: Math.min(100, bonus * 100 / U.LADYS_TOTAL_CAP),
    categories, otherFootnote,
  };
}

// ---------- Preferred Platinum: everything PER TRANSACTION, split by channel ----------
export function preferredCaps(monthRows) {
  const mine = cardRows(monthRows, 'uob-preferred-platinum');
  const B = U.BLOCK_CENTS;

  const channels = U.PREFERRED_BONUS_CHANNELS.map(ch => {
    const list = mine.filter(r => r.channel === ch);
    const spend = sum(list, r => r.amount_cents);
    const blocks = sum(list, r => blocksOf(r.amount_cents));              // cut each entry, then add
    const bonusUni = Math.min(blocks * U.BONUS_PER_BLOCK, U.PREFERRED_CHANNEL_CAP);
    const baseUni = blocks * U.BASE_PER_BLOCK;
    const room = U.PREFERRED_CHANNEL_CAP - bonusUni;
    return {
      channel: ch, spendCents: spend, blocks,
      countedCents: blocks * B, partBlockCents: spend - blocks * B,
      baseUni, bonusUni, totalUni: baseUni + bonusUni,
      cap: U.PREFERRED_CHANNEL_CAP, roomUni: room, roomCents: roomCents(room),
      capReached: bonusUni >= U.PREFERRED_CHANNEL_CAP,
      barPercent: Math.min(100, bonusUni * 100 / U.PREFERRED_CHANNEL_CAP),
    };
  });

  const other = mine.filter(r => r.channel === 'other');
  const otherFootnote = { spendCents: sum(other, r => r.amount_cents),
                          baseUni: sum(other, r => blocksOf(r.amount_cents)) * U.BASE_PER_BLOCK };

  // No channel picked: show the blocks, but count NO UNI$ until it's classified.
  const uncl = mine.filter(r => r.channel == null);
  const unclassified = { count: uncl.length, spendCents: sum(uncl, r => r.amount_cents),
                         blocks: sum(uncl, r => blocksOf(r.amount_cents)) };

  const bonus = Math.min(sum(channels, c => c.bonusUni), U.PREFERRED_TOTAL_CAP);
  const base = sum(channels, c => c.baseUni) + otherFootnote.baseUni;
  return {
    card: 'uob-preferred-platinum', spendCents: sum(mine, r => r.amount_cents),
    bonusUni: bonus, cap: U.PREFERRED_TOTAL_CAP, totalUni: base + bonus,
    roomUni: U.PREFERRED_TOTAL_CAP - bonus, capReached: bonus >= U.PREFERRED_TOTAL_CAP,
    barPercent: Math.min(100, bonus * 100 / U.PREFERRED_TOTAL_CAP),
    channels, otherFootnote, unclassified,
  };
}

// ---------- PRVI Miles: spend only. No bar, no UNI$, no miles. ----------
export function prviBlock(monthRows) {
  return { card: 'uob-prvi', spendCents: sum(cardRows(monthRows, 'uob-prvi'), r => r.amount_cents) };
}

// PRVI UNI$ ESTIMATE at the local rate (UNI$0.7 per S$1), rounded down per purchase.
// Estimate only: overseas / Agoda purchases earn more, and the tracker can't tell which they were.
export function prviEstimateUni(monthRows) {
  return sum(cardRows(monthRows, 'uob-prvi'), r => Math.floor(r.amount_cents * U.PRVI_LOCAL_UNI_PER_DOLLAR / 100 + 1e-9));
}

// Everything the "Card caps — in UNI$" section needs for one month.
export function cardCaps(monthRows) {
  const hasCardSpend = monthRows.some(r => r.kind === 'expense' &&
    ['uob-ladys-solitaire', 'uob-preferred-platinum', 'uob-prvi'].includes(r.card));
  return { empty: !hasCardSpend, ladys: ladysCaps(monthRows),
           preferred: preferredCaps(monthRows), prvi: prviBlock(monthRows) };
}

// ---------- Per-entry UNI$ note (spec Section 10 exact wording) ----------
const money = c => '$' + (c / 100).toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// monthRows is accepted to match the app.js hook; the note itself only needs the row.
export function entryUniNote(row, monthRows) {
  if (row.kind !== 'expense') return null;
  const N = blocksOf(row.amount_cents);
  if (row.card === 'uob-preferred-platinum') {
    if (row.channel == null) return `${N} × S$5 blocks once classified — pick a channel to count its UNI$`;
    if (row.channel === 'other') return `${N} × S$5 blocks · ${N * U.BASE_PER_BLOCK} UNI$ base`;
    if (N === 0) return 'Under S$5 — earns no UNI$';
    const Z = N * (U.BASE_PER_BLOCK + U.BONUS_PER_BLOCK);
    return `${N} × S$5 blocks counted (${money(N * U.BLOCK_CENTS)}) · ` +
           `${money(row.amount_cents - N * U.BLOCK_CENTS)} in the part-block earns nothing · ${Z} UNI$ before the monthly cap`;
  }
  if (row.card === 'uob-ladys-solitaire') {
    if (U.LADYS_BONUS_CATEGORIES.includes(row.category))
      return `Base ${N} × S$5 blocks · bonus pools into this month's ${row.category} total`;
    return `${N} × S$5 blocks · ${N * U.BASE_PER_BLOCK} UNI$ base`;
  }
  return null;   // PRVI, cash, another card
}
