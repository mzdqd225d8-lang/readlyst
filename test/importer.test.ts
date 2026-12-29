import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'readlyst-'));
Object.assign(process.env, { DATA_DIR: join(root, 'data'), DOWNLOADS_DIR: join(root, 'downloads'), BOOK_DOCK_DIR: join(root, 'dock'), SETTLE_SECONDS: '0' });
mkdirSync(join(root, 'downloads')); mkdirSync(join(root, 'dock'));
const { insideDownloads, isSettled, listDownloads, spotDownload, safeName, sendToDock } = await import('../server/importer.ts');
const { localPath } = await import('../server/clients.ts');
const { db } = await import('../server/db.ts');
test.after(() => db.close());

const book = (title: string): any => ({ id: 1, title, subtitle: null, authors: ['Mara Ellison'], series: null });
const put = (path: string, text = 'x') => { const full = join(root, path); mkdirSync(dirname(full), { recursive: true }); writeFileSync(full, text); return full; };
const dock = () => readdirSync(join(root, 'dock')).sort();

test('a single ebook is copied under a clean name and the original stays', async () => {
  const file = put('downloads/One/tidewrit.EPUB');
  put('downloads/One/info.nfo');
  assert.equal(await sendToDock(join(root, 'downloads/One'), book('Tide: Writ'), 'ebook', false), 'Mara Ellison - Tide Writ.epub');
  assert.ok(existsSync(file));
  assert.equal(await sendToDock(join(root, 'downloads/One'), book('Tide: Writ'), 'ebook', false), 'Mara Ellison - Tide Writ (2).epub');
  assert.ok(!dock().some((n) => n.startsWith('.')));
});

test('an audiobook keeps its parts and cover, and moving clears the source', async () => {
  for (const f of ['CD1/01.mp3', 'CD1/02.mp3', 'CD2/01.mp3', 'cover.jpg']) put(`downloads/Audio/${f}`);
  const name = await sendToDock(join(root, 'downloads/Audio'), book('Emberwood'), 'audiobook', true);
  assert.deepEqual(readdirSync(join(root, 'dock', name), { recursive: true }).sort(), ['CD1', 'CD1/01.mp3', 'CD1/02.mp3', 'CD2', 'CD2/01.mp3', 'cover.jpg']);
  assert.ok(!existsSync(join(root, 'downloads/Audio')));
});

test('a private download doesn’t shut BookOrbit out of the copy', async () => {
  const mode = (path: string) => (statSync(join(root, path)).mode & 0o777).toString(8);
  for (const f of ['01.mp3', 'More/02.mp3']) chmodSync(put(`downloads/Private/${f}`), 0o600);
  const name = await sendToDock(join(root, 'downloads/Private'), book('Saltmarsh'), 'audiobook', false);
  assert.deepEqual([mode(`dock/${name}`), mode(`dock/${name}/More`), mode(`dock/${name}/01.mp3`), mode(`dock/${name}/More/02.mp3`)], ['775', '775', '664', '664']);
  assert.equal(mode('downloads/Private/01.mp3'), '600');
});

test('only the wanted book is taken from a bundle', async () => {
  for (const f of ['Emberwood.epub', 'Emberwood Rising.epub', 'Ashwood.epub']) put(`downloads/Pack/${f}`);
  assert.equal(await sendToDock(join(root, 'downloads/Pack'), book('Ashwood'), 'ebook', false), 'Mara Ellison - Ashwood.epub');
  assert.equal(await sendToDock(join(root, 'downloads/Pack'), book('Emberwood'), 'ebook', false), 'Mara Ellison - Emberwood.epub');
});

test('packed or empty downloads fail with a reason and leave nothing behind', async () => {
  put('downloads/Packed/book.rar');
  const before = dock();
  await assert.rejects(sendToDock(join(root, 'downloads/Packed'), book('X'), 'ebook', false), /still packed/);
  assert.deepEqual(dock(), before);
});

test('nothing outside the downloads folder can be reached', async () => {
  put('secret/book.epub');
  symlinkSync(join(root, 'secret'), join(root, 'downloads/link'));
  await assert.rejects(insideDownloads(join(root, 'downloads/link/book.epub')), /outside/);
  await assert.rejects(insideDownloads(join(root, 'downloads/../secret')), /outside/);
  assert.ok(!(await listDownloads()).some((e) => e.path.startsWith('link')));
  assert.equal(localPath('/data/torrents/A/b.epub', '/data/torrents'), join(root, 'downloads/A/b.epub'));
  assert.equal(localPath('/data/other/b.epub', '/data/torrents'), null);
  assert.equal(localPath('/data/torrents/../../etc/x', '/data/torrents'), null);
});

test('file names are safe on any system', () => {
  assert.equal(safeName('../a/b: c?*'), 'a b c');
  assert.equal(safeName('...'), 'Book');
  assert.ok(Buffer.byteLength(safeName('é'.repeat(300))) <= 180);
});

test('without a download client, a finished download is recognised by its name', async () => {
  const release: any = { title: 'Mara Ellison - Tidewrit (2027) [EPUB]' };
  const find = () => spotDownload(release, book('Tidewrit'), 'ebook', Date.now());
  put('downloads/Something Else/other.epub');
  assert.equal(await find(), null);
  const file = put('downloads/books/Mara.Ellison.Tidewrit.2027.EPUB/tidewrit.epub');
  assert.equal(await find(), join(root, 'downloads/books/Mara.Ellison.Tidewrit.2027.EPUB'));
  assert.equal(await spotDownload(release, book('Tidewrit'), 'ebook', Date.now() + 3600e3), null, 'older files are not mistaken for it');
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(await isSettled(dirname(file)));
  put('downloads/books/Mara.Ellison.Tidewrit.2027.EPUB/extra.mp3.part');
  assert.ok(!(await isSettled(dirname(file))));
});
