// Backups: a copy of every entry, kept in Clinton's PRIVATE GitHub repository (and as a file on demand).
// Analogy: the phone is your wallet, GitHub is the safe at home. Every backup is a new GitHub commit,
// so older copies are kept too (like dated photocopies in the safe).
import { CONFIG } from './config.js';

const KEY = CONFIG.storageKey + ':backup';   // settings live next to the entries, on this device only
const FILE = 'backup.json';
export const DEFAULT_REPO = 'finance-tracker-backup';
export const AUTO_EVERY_MS = 24 * 60 * 60 * 1000; // also back up once a day when the app opens

// ---------- settings (owner, repo, token, lastBackupAt, lastError) ----------
export function loadSettings(storage = globalThis.localStorage) {
  try { return JSON.parse(storage.getItem(KEY)) || {}; } catch { return {}; }
}
export function saveSettings(s, storage = globalThis.localStorage) {
  storage.setItem(KEY, JSON.stringify(s));
}
export const isConnected = (s) => !!(s.owner && s.repo && s.token);

// ---------- the file format ----------
export function toBackup(ledger, now = Date.now()) {
  return { app: 'finance-tracker', format: 1, saved_at: new Date(now).toISOString(),
           nextId: ledger.nextId, rows: ledger.rows };
}
export function fromBackup(data) {
  if (!data || data.app !== 'finance-tracker' || !Array.isArray(data.rows)) {
    throw new Error('This isn’t a Finance Tracker backup.');
  }
  return { nextId: data.nextId, rows: data.rows, savedAt: data.saved_at || null };
}

// Text <-> base64 that copes with ’ and other non-English characters.
export function textToB64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
export function b64ToText(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

// ---------- GitHub ----------
class BackupError extends Error {}
const netFetch = (...a) => globalThis.fetch(...a);

async function gh(s, method, body, accept = 'application/vnd.github+json', fetchFn = netFetch) {
  const url = `https://api.github.com/repos/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}/contents/${FILE}`;
  let res;
  try {
    res = await fetchFn(url, {
      method, cache: 'no-store',
      headers: { Authorization: `Bearer ${s.token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28',
                 ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new BackupError('No internet connection, so the backup will try again later.');
  }
  if (res.status === 401) throw new BackupError('GitHub didn’t accept the key. It may be mistyped or expired.');
  if (res.status === 403) throw new BackupError('The key can’t write to that repository. Check it has Contents: Read and write.');
  if (res.status === 404 && method !== 'GET') throw new BackupError('Repository not found. Check the username and repository name.');
  return res;
}

// Reads the backup on GitHub. Returns null when there isn't one yet.
export async function fetchRemote(s, fetchFn = netFetch) {
  const res = await gh(s, 'GET', null, undefined, fetchFn);
  if (res.status === 404) {
    // Either no backup yet, or the repo itself is missing / not shared with the key: tell them apart.
    const repo = await fetchFn(`https://api.github.com/repos/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}`,
      { headers: { Authorization: `Bearer ${s.token}` }, cache: 'no-store' });
    if (!repo.ok) throw new BackupError('Repository not found. Check the username, repository name, and that the key can see it.');
    return null;
  }
  if (!res.ok) throw new BackupError(`GitHub said “${res.status}”. Try again in a minute.`);
  const meta = await res.json();
  let text;
  if (meta.content && meta.encoding === 'base64') text = b64ToText(meta.content);
  else text = await (await gh(s, 'GET', null, 'application/vnd.github.raw+json', fetchFn)).text(); // files over 1 MB
  return { sha: meta.sha, backup: fromBackup(JSON.parse(text)) };
}

export async function pushBackup(s, ledger, { fetchFn = netFetch, now = Date.now() } = {}) {
  const remote = await fetchRemote(s, fetchFn);
  const data = toBackup(ledger, now);
  const res = await gh(s, 'PUT', {
    message: `Backup: ${ledger.rows.length} entries`,
    content: textToB64(JSON.stringify(data, null, 1)),
    ...(remote ? { sha: remote.sha } : {}),
  }, undefined, fetchFn);
  if (!res.ok) throw new BackupError(`Backup failed (GitHub said “${res.status}”). It will try again later.`);
  return data.saved_at;
}
