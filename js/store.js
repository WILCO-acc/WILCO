// The tracker's data layer: where entries are kept, and the four actions
// from spec Section 11 (list, add, update, delete).
//
// Analogy: this file is the bank teller. The screen (app.js) hands it a slip;
// the teller checks the slip (validation) and only then writes it in the ledger
// (storage). The teller is "the server": it re-checks everything, even if the
// form already did, so bad data can never get into the ledger.
//
// Money is always kept as whole cents (integers), never as 12.34 decimals,
// so sums never drift (the same reason you'd use int, not float, in C).

import { CONFIG } from './config.js';

// ---------- errors ----------

export class ValidationError extends Error {
  // errors: { fieldName: 'message shown to the user' }
  constructor(errors) {
    super(Object.values(errors)[0] || 'Invalid entry');
    this.name = 'ValidationError';
    this.errors = errors;
  }
}

export class NotFoundError extends Error {
  constructor(id) {
    super('That entry no longer exists.');
    this.name = 'NotFoundError';
    this.id = id;
  }
}

export const MSG = Object.freeze({
  amountRequired: 'Enter an amount above $0.',
  amountTooBig: 'Amount can’t be more than $1,000,000.',
  amountDecimals: 'Use at most 2 decimal places.', // GUESS: spec doesn't say; we reject 1.234 rather than round it
  descriptionRequired: 'Say what it was.',
  descriptionTooLong: `Keep it to ${CONFIG.maxDescriptionLength} characters or fewer.`,
  categoryRequired: 'Pick a category.',
  categoryTooLong: `Category must be ${CONFIG.maxCategoryLength} characters or fewer.`,
  dateInvalid: 'Pick a valid date.',
  kindInvalid: 'Pick Spending or Income.',
  cardInvalid: 'Pick a card from the list.',
  channelInvalid: 'Pick a payment channel from the list.',
  shareNegative: 'Your share can’t be below $0.',
  shareTooBig: 'Your share can’t be more than the total amount.', // exact wording from spec
});

// ---------- small helpers ----------

// Turn a dollar amount (number like 12.5, or text like "12.50") into cents (1250).
// Returns null if it isn't a usable number; 'decimals' if it has more than 2 decimals.
export function toCents(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') {
    const s = value.trim().replace(/,/g, '');
    if (!/^\d+(\.\d+)?$|^\.\d+$/.test(s)) return null;
    const [whole, frac = ''] = s.split('.');
    if (frac.length > 2) return 'decimals';
    return Number(whole || '0') * 100 + Number((frac + '00').slice(0, 2));
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const cents = Math.round(value * 100);
  if (Math.abs(value * 100 - cents) > 1e-6) return 'decimals';
  return cents;
}

export function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const cardIds = CONFIG.cards.map((c) => c.id);
const channelIds = CONFIG.channels.map((c) => c.id);

// Newest first: date DESC, then id DESC (spec Section 3).
export function sortRows(rows) {
  return rows.slice().sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id));
}

// ---------- validation (spec Sections 4 and 11) ----------
// Takes the add/update payload and returns the clean stored fields,
// or throws ValidationError listing every problem found.
// The form calls this too, so the limits are identical on both sides.

export function validatePayload(p = {}) {
  const errors = {};

  const kind = p.kind;
  if (!CONFIG.kinds.includes(kind)) errors.kind = MSG.kindInvalid;

  const amountCents = toCents(p.amount);
  if (amountCents === 'decimals') errors.amount = MSG.amountDecimals;
  else if (amountCents === null || amountCents <= 0) errors.amount = MSG.amountRequired;
  else if (amountCents > CONFIG.maxAmountCents) errors.amount = MSG.amountTooBig;

  const description = typeof p.description === 'string' ? p.description.trim() : '';
  if (!description) errors.description = MSG.descriptionRequired;
  else if (description.length > CONFIG.maxDescriptionLength) errors.description = MSG.descriptionTooLong;

  // Contract (Section 11) only says 1-40 chars; the form offers the fixed lists.
  const category = typeof p.category === 'string' ? p.category.trim() : '';
  if (!category) errors.category = MSG.categoryRequired;
  else if (category.length > CONFIG.maxCategoryLength) errors.category = MSG.categoryTooLong;

  if (!isValidDate(p.date)) errors.date = MSG.dateInvalid;

  let card = null, channel = null, shared = null, ownShareCents = null;

  if (kind === 'expense') {
    card = p.card ?? null;
    if (card === '') card = null;
    if (card !== null && !cardIds.includes(card)) errors.card = MSG.cardInvalid;

    // Channel only means something on Preferred Platinum; ignored otherwise.
    if (card === CONFIG.channelCard) {
      channel = p.channel ?? null;
      if (channel === '') channel = null;
      if (channel !== null && !channelIds.includes(channel)) errors.channel = MSG.channelInvalid;
    }

    if (p.shared === true || p.shared === 1) shared = 1;
    else if (p.shared === false || p.shared === 0) shared = 0;

    // GUESS: an own share only makes sense on a shared entry, so it's dropped when not shared.
    if (shared === 1) {
      const s = toCents(p.ownShare);
      if (s === 'decimals') errors.ownShare = MSG.amountDecimals;
      else if (p.ownShare !== null && p.ownShare !== undefined && p.ownShare !== '' && s === null) errors.ownShare = MSG.shareNegative;
      else if (s !== null && s < 0) errors.ownShare = MSG.shareNegative;
      else if (s !== null && typeof amountCents === 'number' && s > amountCents) errors.ownShare = MSG.shareTooBig;
      else if (s !== null && s > CONFIG.maxAmountCents) errors.ownShare = MSG.shareTooBig;
      else ownShareCents = s;
    }
  }
  // Income: card, channel, shared and own share stay null whatever was sent (spec Section 3).

  if (Object.keys(errors).length) throw new ValidationError(errors);

  return {
    kind,
    amount_cents: amountCents,
    category,
    description,
    date: p.date,
    card,
    channel,
    shared,
    own_share_cents: ownShareCents,
  };
}

// Checks a row that is already in stored shape (used when moving old entries in).
// Unlike validatePayload it never changes anything: a bad row is rejected, not fixed,
// so migrated rows stay exactly as they were.
export function validateStoredRow(r) {
  const errs = [];
  if (!Number.isInteger(r.id) || r.id < 1) errs.push('id must be a whole number ≥ 1');
  if (!CONFIG.kinds.includes(r.kind)) errs.push('kind');
  if (!Number.isInteger(r.amount_cents) || r.amount_cents <= 0 || r.amount_cents > CONFIG.maxAmountCents) errs.push('amount_cents');
  if (typeof r.category !== 'string' || !r.category.length || r.category.length > CONFIG.maxCategoryLength) errs.push('category');
  if (typeof r.description !== 'string' || !r.description.length || r.description.length > CONFIG.maxDescriptionLength) errs.push('description');
  if (!isValidDate(r.date)) errs.push('date');
  if (!(r.created_at === null || Number.isInteger(r.created_at))) errs.push('created_at');
  if (!(r.card === null || cardIds.includes(r.card))) errs.push('card');
  if (!(r.channel === null || channelIds.includes(r.channel))) errs.push('channel');
  if (!(r.shared === null || r.shared === 0 || r.shared === 1)) errs.push('shared');
  if (!(r.own_share_cents === null || (Number.isInteger(r.own_share_cents) && r.own_share_cents >= 0 && r.own_share_cents <= r.amount_cents))) errs.push('own_share_cents');
  if (r.kind === 'income' && (r.card !== null || r.channel !== null || r.shared !== null || r.own_share_cents !== null)) errs.push('income must not carry card/channel/shared/own share');
  return errs;
}

const FIELDS = ['id', 'kind', 'amount_cents', 'category', 'description', 'date', 'created_at', 'card', 'channel', 'shared', 'own_share_cents'];

// ---------- storage backends ----------
// A backend only knows how to load and save the whole ledger: { nextId, rows }.
// Swapping the backend (browser storage today, maybe a server later) leaves the actions unchanged.

export function localStorageBackend(key = CONFIG.storageKey, storage = globalThis.localStorage) {
  if (!storage) throw new Error('Browser storage is not available');
  // Probe once so a blocked storage fails here, not mid-save.
  storage.setItem(key + ':probe', '1');
  storage.removeItem(key + ':probe');
  return {
    persistent: true,
    load() {
      const raw = storage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    },
    save(state) {
      storage.setItem(key, JSON.stringify(state));
    },
  };
}

export function memoryBackend(initial = null) {
  let saved = initial ? JSON.stringify(initial) : null;
  return {
    persistent: false,
    load: () => (saved ? JSON.parse(saved) : null),
    save: (state) => { saved = JSON.stringify(state); },
  };
}

// ---------- the four actions (spec Section 11) ----------

export function createStore(backend, { now = () => Date.now() } = {}) {
  const read = () => {
    const s = backend.load();
    return s && Array.isArray(s.rows) ? s : { nextId: 1, rows: [] };
  };
  const write = (s) => backend.save(s);

  return {
    persistent: backend.persistent,

    // True only before anything has ever been saved on this device (used for the one-time seed).
    neverUsed() {
      return backend.load() === null;
    },

    // All entries, newest first. The screen filters to the chosen month.
    async listTransactions() {
      return sortRows(read().rows);
    },

    // Returns the new entry's id. Ids count up and are never reused (like AUTOINCREMENT).
    async addTransaction(payload) {
      const clean = validatePayload(payload);
      const s = read();
      const id = Math.max(s.nextId || 1, ...s.rows.map((r) => r.id + 1));
      const row = { id, ...clean, created_at: now() };
      s.rows.push(row);
      s.nextId = id + 1;
      write(s);
      return id;
    },

    // Same payload and checks as add. Keeps the original id and created_at.
    async updateTransaction(id, payload) {
      const clean = validatePayload(payload);
      const s = read();
      const i = s.rows.findIndex((r) => r.id === id);
      if (i < 0) throw new NotFoundError(id);
      s.rows[i] = { id, ...clean, created_at: s.rows[i].created_at };
      write(s);
      return id;
    },

    async deleteTransaction(id) {
      const s = read();
      const i = s.rows.findIndex((r) => r.id === id);
      if (i < 0) throw new NotFoundError(id);
      s.rows.splice(i, 1);
      write(s);
      return true;
    },

    // The whole ledger, for backups.
    async exportLedger() {
      const s = read();
      return { nextId: s.nextId, rows: s.rows };
    },

    // Restore from a backup: REPLACES every entry on this device with the backup's.
    // All-or-nothing: if any row is bad, nothing changes.
    async restoreLedger({ rows, nextId }) {
      if (!Array.isArray(rows)) throw new Error('Restore needs a list of entries');
      const seen = new Set();
      const problems = [];
      const clean = rows.map((r, n) => {
        const row = {};
        for (const f of FIELDS) row[f] = r[f] === undefined ? null : r[f];
        const errs = validateStoredRow(row);
        if (seen.has(row.id)) errs.push('id used twice');
        seen.add(row.id);
        if (errs.length) problems.push(`row ${n + 1} (id ${r.id}): ${errs.join(', ')}`);
        return row;
      });
      if (problems.length) throw new Error('Restore refused, nothing changed:\n' + problems.join('\n'));
      write({ nextId: Math.max(Number.isInteger(nextId) ? nextId : 1, ...clean.map((r) => r.id + 1), 1), rows: clean });
      return clean.length;
    },

    // For moving existing entries in: every row and field kept exactly, ids included.
    // All-or-nothing: if any row is bad or clashes with an existing id, nothing is saved.
    async importRows(rows) {
      if (!Array.isArray(rows)) throw new Error('importRows needs an array of rows');
      const s = read();
      const taken = new Set(s.rows.map((r) => r.id));
      const problems = [];
      const clean = rows.map((r, n) => {
        const row = {};
        for (const f of FIELDS) row[f] = r[f] === undefined ? null : r[f];
        const errs = validateStoredRow(row);
        if (taken.has(row.id)) errs.push('id already used');
        taken.add(row.id);
        if (errs.length) problems.push(`row ${n + 1} (id ${r.id}): ${errs.join(', ')}`);
        return row;
      });
      if (problems.length) throw new Error('Import refused, nothing saved:\n' + problems.join('\n'));
      s.rows.push(...clean);
      s.nextId = Math.max(s.nextId || 1, ...s.rows.map((r) => r.id + 1));
      write(s);
      return clean.length;
    },
  };
}
