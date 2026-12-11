// Backup tests with a pretend GitHub (no internet needed). Run: node --test tests/backup.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { pushBackup, fetchRemote, textToB64, b64ToText, toBackup, fromBackup } from '../js/backup.js';

const S = { owner: 'me', repo: 'finance-tracker-backup', token: 't' };

function fakeGitHub({ repoExists = true, status } = {}) {
  let file = null; // { sha, content }
  const calls = [];
  const fetchFn = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body && JSON.parse(opts.body) });
    const reply = (code, json) => ({ ok: code < 300, status: code, json: async () => json, text: async () => JSON.stringify(json) });
    if (status) return reply(status, {});
    if (!url.includes('/contents/')) return reply(repoExists ? 200 : 404, {});
    if ((opts.method || 'GET') === 'GET') return file ? reply(200, { sha: file.sha, encoding: 'base64', content: file.content }) : reply(404, {});
    const body = JSON.parse(opts.body);
    if (file && body.sha !== file.sha) return reply(409, {});
    file = { sha: 'sha' + calls.length, content: body.content };
    return reply(file ? 200 : 201, {});
  };
  return { fetchFn, calls, get file() { return file; } };
}

test('base64 keeps curly quotes and accents', () => {
  const t = 'Lady’s café ✓';
  assert.equal(b64ToText(textToB64(t)), t);
});

test('first backup creates the file, the next one updates it', async () => {
  const g = fakeGitHub();
  const ledger = { nextId: 3, rows: [{ id: 1, description: 'Kopi’s' }, { id: 2, description: 'Rice' }] };
  await pushBackup(S, ledger, { fetchFn: g.fetchFn, now: 0 });
  assert.equal(g.calls.find((c) => c.method === 'PUT').body.sha, undefined);
  await pushBackup(S, { ...ledger, rows: ledger.rows.slice(0, 1) }, { fetchFn: g.fetchFn, now: 1 });
  const remote = await fetchRemote(S, g.fetchFn);
  assert.equal(remote.backup.rows.length, 1);
  assert.equal(remote.backup.rows[0].description, 'Kopi’s');
});

test('no backup yet -> null; missing repo or bad key -> clear message', async () => {
  assert.equal(await fetchRemote(S, fakeGitHub().fetchFn), null);
  await assert.rejects(fetchRemote(S, fakeGitHub({ repoExists: false }).fetchFn), /Repository not found/);
  await assert.rejects(fetchRemote(S, fakeGitHub({ status: 401 }).fetchFn), /didn’t accept the key/);
});

test('fromBackup refuses other files', () => {
  assert.throws(() => fromBackup({ hello: 1 }), /isn’t a Finance Tracker backup/);
  assert.equal(fromBackup(toBackup({ nextId: 1, rows: [] })).rows.length, 0);
});
