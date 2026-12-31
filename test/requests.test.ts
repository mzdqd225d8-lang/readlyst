import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Card, Kind, RequestStatus } from '../server/types.ts';

const root = mkdtempSync(join(tmpdir(), 'readlyst-'));
Object.assign(process.env, { DATA_DIR: join(root, 'data'), DOWNLOADS_DIR: join(root, 'downloads'), BOOK_DOCK_DIR: join(root, 'dock') });
for (const d of ['downloads/Undertow', 'dock']) mkdirSync(join(root, d), { recursive: true });
const { db } = await import('../server/db.ts');
const requests = await import('../server/requests.ts');
const { saveSettings } = await import('../server/settings.ts');
const { indexerRules, termsOf } = await import('../server/prowlarr.ts');
const { canMake } = await import('../server/m4b.ts');

// Stands in for BookOrbit and Prowlarr.
let library: object[] = [];
let releases: object[] = [];
let indexers: object[] = [{ id: 1, name: 'MyAnonaMouse', enable: true, protocol: 'torrent', privacy: 'private', implementation: 'MyAnonamouse', fields: [{ name: 'searchType', value: 0 }] }];
const server = createServer((req, res) => {
  req.resume();
  res.setHeader('content-type', 'application/json');
  const path = req.url!.split('?')[0]!;
  res.end(JSON.stringify(path.endsWith('/books/query') ? { items: library, total: library.length } : path.endsWith('/indexer') ? indexers : path.endsWith('/search') && req.method === 'GET' ? releases : {}));
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
after(() => { server.closeAllConnections(); server.close(); });
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
saveSettings({ bookorbit: { url, apiKey: 'k' }, prowlarr: { url, apiKey: 'k' } });

const card = (id: number, title: string): Card => ({ id, slug: String(id), title, subtitle: null, authors: ['Caleb Thorne'], cover: null, color: null, rating: null, ratingsCount: 0, readers: 0, releaseDate: null, year: 2020, compilation: false, series: null, hasEbook: true, hasAudio: true });
const add = (id: number, title: string, status: RequestStatus, kind: Kind = 'ebook', dockName: string | null = null) =>
  Number(db.prepare('INSERT INTO requests (hardcover_id, kind, status, card, dock_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1)').run(id, kind, status, JSON.stringify(card(id, title)), dockName).lastInsertRowid);
const state = (id: number) => requests.getRequest(id).status;
const release = (title: string, over: object = {}) => ({ guid: title, indexerId: 1, indexer: 'MyAnonaMouse', title, size: 2e6, protocol: 'torrent', seeders: 9, indexerFlags: [], ...over });

test('a book that left the dock without reaching BookOrbit can be searched for again', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const id = add(1, 'Undertow', 'docked', 'ebook', 'Caleb Thorne - Undertow.epub');
  await requests.tick();
  assert.equal(state(id), 'docked');
  // BookOrbit may still be busy importing it.
  t.mock.timers.tick(8 * 60e3); await requests.tick();
  assert.equal(state(id), 'docked');
  t.mock.timers.tick(3 * 60e3); await requests.tick();
  assert.equal(state(id), 'missing');
  releases = [release('Caleb Thorne - Undertow epub')];
  const again = await requests.searchAgain(id);
  assert.deepEqual([again.status, again.dockName, again.release], ['choose', null, null]);
});

test('a book that turns up in BookOrbit after all is completed', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const id = add(2, 'Night Bus to Verity', 'missing');
  await requests.tick();
  assert.equal(state(id), 'missing');
  library = [{ id: 5, title: 'Night Bus to Verity', authors: ['Caleb Thorne'], files: [{ format: 'epub' }] }];
  const { syncBookOrbit } = await import('../server/library.ts');
  await syncBookOrbit();
  await requests.tick();
  assert.equal(state(id), 'done');
});

test('a book BookOrbit files under another name can be marked as imported, and only then', () => {
  const id = add(3, 'Static Bloom', 'docked');
  assert.equal(requests.markImported(id).status, 'done');
  assert.throws(() => requests.markImported(id), /handed to BookOrbit/);
});

test('clearing what is completed leaves books with something still to come', () => {
  db.exec('DELETE FROM requests');
  const [finished, half, other] = [add(4, 'Saltmarsh', 'done'), add(5, 'Emberwood', 'done'), add(5, 'Emberwood', 'downloading', 'audiobook')];
  assert.equal(requests.clearCompleted(), 1);
  assert.deepEqual(requests.listRequests().map((r) => r.id).sort(), [half, other]);
  assert.throws(() => requests.getRequest(finished), /no longer exists/);
});

test('what a release costs is only said where ratio counts', () => {
  const mam = indexerRules(indexers[0]!);
  const open = indexerRules({ name: 'Open', protocol: 'torrent', privacy: 'public' });
  assert.deepEqual(termsOf({ title: 'A [ENG / EPUB] [VIP]', indexerFlags: [] }, mam), { terms: 'full', vip: true });
  assert.deepEqual(termsOf({ title: 'A', indexerFlags: ['freeleech'] }, mam), { terms: 'free' });
  assert.deepEqual(termsOf({ title: 'A', indexerFlags: ['freeleech'] }, open), {});
  assert.deepEqual(termsOf({ title: 'A', indexerFlags: [] }, undefined), {});
  assert.deepEqual(termsOf({ title: 'A', protocol: 'usenet' }, mam), {});
  assert.equal(indexerRules({ ...indexers[0], fields: [{ name: 'searchType', value: 3 }] }).hides, 'freeleech and VIP torrents');
  assert.equal(indexerRules({ name: 'X', fields: [{ name: 'freeleech', value: true }] }).hides, 'freeleech torrents');
  assert.equal(indexerRules({ name: 'X', fields: [{ name: 'useFreeleechWedge', value: true }] }).hides, null);
});

const settled = async (id: number, status: RequestStatus) => {
  for (let i = 0; i < 200 && state(id) !== status; i++) { await new Promise((r) => setTimeout(r, 50)); await requests.tick(); }
  assert.equal(state(id), status, requests.getRequest(id).detail ?? '');
  return requests.getRequest(id);
};

test('with freeleech only, one that costs ratio waits for the reader and says so', async () => {
  saveSettings({ requests: { freeOnly: true } });
  releases = [release('Caleb Thorne - Copper Saints epub [VIP]'), release('Caleb Thorne - Copper Saints epub')];
  const held = await settled(add(6, 'Copper Saints', 'searching'), 'choose');
  assert.match(held.detail!, /^Found on MyAnonaMouse, but it isn’t freeleech\./);
  assert.equal(held.releases.filter((r) => r.vip).length, 1);
  releases.push(release('Caleb Thorne - The Moth Collector epub', { indexerFlags: ['freeleech'] }), release('Caleb Thorne - The Moth Collector EPUB retail', { seeders: 50 }));
  const sent = await settled(add(7, 'The Moth Collector', 'searching'), 'downloading');
  assert.equal(sent.release!.terms, 'free');
});

test('an audiobook in MP3s is handed over as one M4B, or as it is when that fails', { skip: !(await canMake()) && !process.env.CI && 'ffmpeg isn’t installed' }, async () => {
  saveSettings({ requests: { makeM4b: true } });
  const folder = join(root, 'downloads/Undertow');
  for (const n of [1, 2]) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=d=2', join(folder, `0${n}.mp3`)]);
  const good = add(8, 'Undertow', 'pick_files', 'audiobook');
  await requests.pickFiles(good, 'Undertow');
  assert.equal((await settled(good, 'docked')).dockName, 'Caleb Thorne - Undertow.m4b');
  assert.equal(readdirSync(folder).length, 2);
  writeFileSync(join(folder, '03.mp3'), 'not sound');
  const poor = add(9, 'Paper Weather', 'pick_files', 'audiobook');
  await requests.pickFiles(poor, 'Undertow');
  const kept = await settled(poor, 'docked');
  assert.match(kept.detail!, /^Saved as MP3s, because .*03\.mp3/);
  assert.equal(readdirSync(join(root, 'dock', kept.dockName!)).length, 3);
  rmSync(folder, { recursive: true });
});
