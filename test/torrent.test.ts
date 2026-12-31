import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import type { Card, Kind } from '../server/types.ts';

const root = mkdtempSync(join(tmpdir(), 'readlyst-'));
Object.assign(process.env, { DATA_DIR: join(root, 'data'), DOWNLOADS_DIR: join(root, 'downloads'), BOOK_DOCK_DIR: join(root, 'dock') });
for (const d of ['downloads', 'dock']) mkdirSync(join(root, d), { recursive: true });
const { db } = await import('../server/db.ts');
const { call, ServiceError } = await import('../server/fetch.ts');
const { pickBefore, Unsure } = await import('../server/pack.ts');
const requests = await import('../server/requests.ts');
const { saveSettings } = await import('../server/settings.ts');

// Stands in for qBittorrent, as 5.x answers.
interface File { index: number; name: string; size: number; priority: number; progress: number }
let torrent: { state: string; files: File[]; stop: boolean } | null = null;
let known: string[] = [];
let calls: string[] = [];
let cutOff = false;
const HASH = 'ab'.repeat(20);
const LINK = `magnet:?xt=urn:btih:${HASH}&dn=Huge+Library`;
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d)).on('end', () => {
    const path = req.url!.split('?')[0]!.replace('/api/v2/torrents/', '');
    const form = new URLSearchParams(body);
    if (req.method === 'POST') calls.push(path);
    const json = (x: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(x)); };
    if (path === 'info') return json(torrent ? [{ hash: HASH, name: 'Huge Library', state: torrent.state, progress: 0, save_path: '/downloads', content_path: '/downloads/Huge Library' }] : []);
    if (path === 'files') return json(torrent!.files);
    if (path === 'add') {
      torrent = { state: 'metaDL', files: [], stop: body.includes('MetadataReceived') };
      if (!cutOff) return res.end('Ok.');
      res.writeHead(200, { 'content-length': '50' }); res.write('Ok'); setTimeout(() => res.destroy(), 20); return;
    }
    if (path === 'filePrio') for (const i of form.get('id')!.split('|')) torrent!.files[Number(i)]!.priority = Number(form.get('priority'));
    if (path === 'start') torrent!.state = 'downloading';
    return res.end('');
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
after(() => { server.closeAllConnections(); server.close(); });
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
saveSettings({ qbittorrent: { url, path: '/downloads' } });

const metadata = () => { torrent!.files = known.map((name, index) => ({ index, name, size: 4, priority: 1, progress: 0 })); torrent!.state = 'stoppedDL'; };
const finish = (name: string) => {
  const path = join(root, 'downloads', name);
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, 'book');
  torrent!.files.find((f) => f.name === name)!.progress = 1;
};
const wanted = () => torrent!.files.filter((f) => f.priority).map((f) => f.name);
const card = (id: number, title: string, author = 'Caleb Thorne'): Card => ({ id, slug: String(id), title, subtitle: null, authors: [author], cover: null, color: null, rating: null, ratingsCount: 0, readers: 0, releaseDate: null, year: 2020, compilation: false, series: null, hasEbook: true, hasAudio: true });
const add = (id: number, title: string, kind: Kind = 'ebook') => Number(db.prepare("INSERT INTO requests (hardcover_id, kind, status, card, created_at, updated_at) VALUES (?, ?, 'choose', ?, 1, 1)").run(id, kind, JSON.stringify(card(id, title))).lastInsertRowid);
beforeEach(() => { torrent = null; calls = []; cutOff = false; db.exec('DELETE FROM requests'); known = ['Huge Library/Caleb Thorne - Undertow.epub', 'Huge Library/Caleb Thorne - Low Tide.epub', 'Huge Library/Odd Name.epub', 'Huge Library/Mara Ellison/Saltmarsh.epub']; });

test('only the book that was asked for is downloaded', async () => {
  const id = add(1, 'Undertow');
  await requests.useMagnet(id, LINK);
  assert.ok(torrent!.stop, 'nothing may be downloaded before the files are chosen');
  await requests.tick();
  assert.deepEqual(calls, ['add']);
  metadata(); await requests.tick();
  assert.deepEqual([wanted(), torrent!.state], [[known[0]], 'downloading']);
  await requests.tick();
  assert.equal(requests.getRequest(id).status, 'downloading');
  finish(known[0]!); await requests.tick();
  assert.equal(requests.getRequest(id).status, 'docked');
  assert.deepEqual(readdirSync(join(root, 'dock')), ['Caleb Thorne - Undertow.epub']);

  // A second book from the same torrent adds its file and leaves the rest as it is, whatever the reader ticked since.
  torrent!.files[3]!.priority = 1;
  const next = add(2, 'Low Tide');
  await requests.useMagnet(next, LINK); await requests.tick();
  assert.deepEqual(wanted(), [known[0], known[1], known[3]]);
});

test('an uncertain one waits for the reader, with nothing downloaded', async () => {
  const id = add(3, 'The Lamplighter');
  await requests.useMagnet(id, LINK);
  metadata(); await requests.tick();
  assert.deepEqual([requests.getRequest(id).status, torrent!.state], ['pick_files', 'stoppedDL']);
  assert.equal((await requests.pickable(id)).filter((e) => !e.isFolder).length, 4);
  await requests.pickFiles(id, known[2]!);
  assert.deepEqual([wanted(), torrent!.state], [[known[2]], 'downloading']);
  finish(known[2]!); await requests.tick();
  assert.equal(requests.getRequest(id).status, 'docked');
});

test('a torrent that was there already keeps everything it was downloading', async () => {
  torrent = { state: 'downloading', files: [], stop: false }; metadata();
  const id = add(4, 'Undertow');
  await requests.useMagnet(id, LINK); await requests.tick();
  assert.equal(wanted().length, 4);
  finish(known[0]!); await requests.tick();
  assert.equal(requests.getRequest(id).status, 'docked');
});

test('a link that qBittorrent took counts, even when its answer broke off', async () => {
  cutOff = true;
  const id = add(5, 'Undertow');
  assert.equal((await requests.useMagnet(id, LINK)).status, 'downloading');
  torrent = null;
  await assert.rejects(call(`${url}/api/v2/torrents/add`, { service: 'qBittorrent', method: 'POST', body: 'x' }).then((r) => r.text()), (e: Error) => e instanceof ServiceError && /broke off/.test(e.message));
});

test('files are chosen by name alone', () => {
  const pick = (title: string, names: string[], kind: Kind = 'ebook', author?: string) => pickBefore(names, card(9, title, author), kind, [], false);
  assert.equal(pick('Undertow', ['Undertow/book.epub', 'Undertow/cover.jpg']), null);
  assert.equal(pick('Undertow', ['Caleb Thorne - Undertow/CD1/01.mp3', 'Caleb Thorne - Undertow/CD2/01.mp3'], 'audiobook'), null);
  assert.equal(pick('Undertow', ['Undertow/Beginning/01.mp3', 'Undertow/Ending/01.mp3'], 'audiobook'), null);
  assert.deepEqual(pick('Undertow', ['Lib/Caleb Thorne/Undertow/01.mp3', 'Lib/Caleb Thorne/Undertow/02.mp3', 'Lib/Caleb Thorne/Low Tide/01.mp3'], 'audiobook'), ['Lib/Caleb Thorne/Undertow/01.mp3', 'Lib/Caleb Thorne/Undertow/02.mp3']);
  // The same title by somebody else.
  assert.deepEqual(pick('Undertow', ['Lib/Mara Ellison - Undertow.epub', 'Lib/Caleb Thorne/Undertow.epub', 'Lib/Caleb Thorne/Undertow.mobi']), ['Lib/Caleb Thorne/Undertow.epub', 'Lib/Caleb Thorne/Undertow.mobi']);
  assert.throws(() => pick('Undertow', ['Lib/Mara Ellison - Undertow.epub', 'Lib/Low Tide.epub']), Unsure);
  assert.throws(() => pick('Undertow', ['Lib/a.epub', 'Lib/b.epub']), Unsure);
  assert.throws(() => pick('Undertow', ['Lib/a.epub'], 'audiobook'), /no audiobook/);
});
