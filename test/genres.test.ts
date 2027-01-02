import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

type Row = Record<string, any>;
const data = mkdtempSync(join(tmpdir(), 'readlyst-genres-'));
process.env.DATA_DIR = data;

// ---- stand-ins for BookOrbit and Hardcover ----
const book = (id: number, title: string, genres: string[], tags: string[] = [], more: Row = {}) => ({ id, title, authors: ['Ada Quill'], genres, tags, lockedFields: [] as string[], status: 'present', hardcoverId: `b${id}`, files: [], ...more });
const shelf: Row[] = [
  book(1, 'Salt and Ember', ['Fiction / Fantasy', 'Audiobook']), book(2, 'The Quiet Orbit', ['Romance', 'Fantasy', 'Horror', 'Mystery'], ['MM Romance']),
  book(3, 'Locked Tight', ['sci-fi'], [], { lockedFields: ['genres', 'tags'] }), book(4, 'Nobody Knows It', ['Kindle', 'LGBT'], [], { hardcoverId: null }), book(5, 'Turned Down', ['Novel']),
];
let access: 'write' | 'read' = 'write';
const writes: Row[] = [];
const server = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const send = (code: number, value: unknown) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
  const sent = body ? JSON.parse(body) as Row : {};
  if (req.url === '/graphql') {
    const all = shelf.filter((b) => b.hardcoverId).map((b) => ({ id: b.id + 100, slug: b.hardcoverId, title: b.title, users_count: 50, description: 'x', cached_image: { url: 'https://x/y.jpg' }, canonical: null, cached_tags: {
      Genre: [{ tag: 'Fantasy', count: 90 }, { tag: 'Adventure', count: 40 }, { tag: 'Romance', count: 30 }, { tag: 'Horror', count: 1 }],
      Tag: [{ tag: 'enemies-to-lovers', count: 3 }, { tag: 'Zombie Apocalypse', count: 2 }, { tag: 'blue covers', count: 1 }], 'Content Warning': [{ tag: 'death', count: 2 }, { tag: 'Spice 4/5', count: 1 }] } }));
    if (/query Me/.test(sent.query)) return send(200, { data: { me: [{ id: 1, username: 'r' }] } });
    if (/user_books/.test(sent.query)) return send(200, { data: { user_books: [] } });
    if (/search\(/.test(sent.query)) return send(200, { data: { search: { results: { hits: [] } } } });
    return send(200, { data: { editions: [], books: all.filter((b) => sent.variables.ids?.includes(b.id) || sent.variables.slugs?.includes(b.slug)) } });
  }
  const [, id, what] = /\/books\/(\d+)(?:\/(.+))?$/.exec(req.url!) ?? [];
  if (req.url!.endsWith('/auth/me')) return send(200, { username: 'r', permissions: ['library_edit_metadata'] });
  if (req.url!.endsWith('/books/query')) return send(200, { items: shelf, total: shelf.length });
  if (req.method === 'PATCH' && access === 'read') return send(403, { errorCode: 'API_KEY_READ_ONLY' });
  const row = shelf.find((b) => b.id === Number(id));
  if (!row) return send(404, {});
  if (req.method === 'PATCH') {
    writes.push({ id: row.id, ...sent });
    Object.assign(row, what === 'metadata' ? sent : { ...sent.metadata, lockedFields: sent.lockedFields });
  }
  send(200, row);
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
process.env.HARDCOVER_API_URL = `${at}/graphql`;
after(() => { server.closeAllConnections(); server.close(); });

const own = join(data, 'genres');
mkdirSync(own);
writeFileSync(join(own, 'state.json'), JSON.stringify({ books: { 5: { id: 5, status: 'skipped', book: { title: 'Turned Down', authors: [], genres: ['Novel'], tags: [], lockedFields: [] }, excluded: ['Romance'], undo: [] } } }));

const { isPairing, key, loadLists, plan } = await import('../server/genre-rules.ts');
const { combine, readHardcover, sameBook } = await import('../server/genre-sources.ts');
const { readEvents } = await import('../server/bookorbit.ts');
const { saveSettings } = await import('../server/settings.ts');
const genres = await import('../server/genres.ts');

const lists = loadLists();
const options = { maxGenres: 3, lgbtq: true, tropes: true, warnings: true, warningPrefix: 'CW:' };
const found = { genres: ['Fantasy', 'Romance', 'Action & Adventure', 'Horror'], tropes: ['Enemies to Lovers'], warnings: ['Death'], unknown: [] };
const labelled = (g: string[], tags: string[] = [], lockedFields: string[] = []) => ({ genres: g, tags, lockedFields });
const only = (g: string[], unknown: string[] = []) => ({ genres: g, tropes: [], warnings: [], unknown });

test('no spelling is claimed by two entries of one list', () => {
  for (const file of ['genres', 'tropes', 'warnings']) {
    const owner = new Map<string, string>();
    for (const [name, others] of Object.entries(JSON.parse(readFileSync(new URL(`../server/genre-lists/${file}.json`, import.meta.url), 'utf8')) as Record<string, string[]>)) {
      for (const k of new Set([name, ...others].map(key))) { assert.ok(!owner.has(k), `${file}: “${k}” is in both ${owner.get(k)} and ${name}`); owner.set(k, name); }
    }
  }
});

test('messy genres are tidied and filled up, and tags are only added', () => {
  assert.deepEqual(plan(labelled(['Fiction / Fantasy / Epic', 'Audiobook'], ['My shelf', 'enemies-to-lovers']), found, lists, options), { genres: ['Fantasy', 'Epic Fantasy', 'Romance'], addTags: ['CW: Death'] });
  assert.equal(plan(labelled(['Horror']), only(['Fantasy']), lists, options), null);
  assert.equal(plan(labelled(['x'], [], ['genres', 'tags']), found, lists, options), null);
  assert.deepEqual(plan(labelled(['Horror']), found, lists, { ...options, tropes: false, warnings: false }), null);
});

test('a genre a book has is never taken off, however many there are', () => {
  for (const has of [['LGBTQ+', 'Romance', 'Urban Fantasy', 'Contemporary', 'Young Adult', 'Paranormal'], ['Family', 'LGBTQ+', 'Contemporary'], ['Romance', 'Contemporary', 'Erotica', 'LGBTQ+']]) {
    assert.equal(plan(labelled(has), only(['Young Adult', 'Dystopian']), lists, options), null);
    const tidied = plan(labelled([...has, 'Audiobook']), only(['Young Adult', 'Dystopian']), lists, options)!.genres!;
    assert.ok(!tidied.includes('Audiobook'));
    for (const name of has) assert.ok(tidied.includes(name), name);
  }
  assert.equal(plan(labelled(['Kindle Unlimited']), null, lists, options), null);
});

test('any MM, MMM or FF name suggests LGBTQ+, unless that is turned off or left out', () => {
  for (const name of ['MM', 'M/M', 'MM Romance', 'M M Romance', 'mmm', 'M/M/M', 'MMF', 'FF Romance', 'Gay MM']) {
    assert.deepEqual(plan(labelled(['Horror', name]), null, lists, options)?.genres, ['Horror', name, 'LGBTQ+'], name);
    assert.deepEqual(plan(labelled(['Horror'], [name]), null, lists, options)?.genres, ['Horror', 'LGBTQ+'], name);
    assert.deepEqual(plan(labelled(['Horror']), only([], [name]), lists, options)?.genres, ['Horror', 'LGBTQ+'], name);
    assert.equal(plan(labelled(['Horror', name]), only([], [name]), lists, { ...options, lgbtq: false }), null, name);
  }
  for (const name of ['MF', 'M/F Romance', 'MFM', 'Comma', 'Mmorpg', 'FMF']) assert.ok(!isPairing(name), name);
  assert.equal(plan(labelled(['Horror'], ['MM']), null, lists, options, ['LGBTQ+']), null);
});

test('matching wants the same title, author and volume', () => {
  const b = (title: string, ...authors: string[]) => ({ title, authors });
  assert.ok(sameBook(b('The Long Tide: Book One', 'Quill, Ada'), b('The Long Tide (Tides #1)', 'Ada Quill')));
  assert.ok(sameBook(b('The Long Tide', 'AB Quill'), b('The Long Tide', 'A. B. Quill')));
  assert.ok(!sameBook(b('The Gift', 'Ada Quill'), b('The Gift', 'Bo Marsh')));
  assert.ok(!sameBook(b('Tides: Volume 1', 'Ada Quill'), b('Tides: Volume 2', 'Ada Quill')));
});

test('reader labels become tags in one spelling', () => {
  for (const category of ['Tag', 'Genre']) {
    const names = ['fast-burn', 'hea', 'HFN', 'Hurt/Comfort', 'angst', 'Zombie Apocalypse', 'zombies'];
    const said = combine([readHardcover({ slug: 's', title: 'T', cached_tags: { [category]: names.map((tag) => ({ tag, count: 1 })) } }, lists)]);
    assert.deepEqual(said.tropes.toSorted(), ['Angst', 'Fast Burn', 'HEA', 'HFN', 'Hurt/Comfort', 'Zombies'], category);
  }
});

test('BookOrbit’s stream of answers is read', () => {
  assert.deepEqual(readEvents('id: 1\ndata: {"title":"A"}\n\nevent: provider-status\ndata: {"outcome":"throttled"}\n\n'), [{ type: 'message', data: { title: 'A' } }, { type: 'provider-status', data: { outcome: 'throttled' } }]);
});

const settled = async () => { for (let i = 0; i < 400; i++) { await new Promise((r) => setTimeout(r, 50)); const p = genres.genrePage({}); if (!p.scan.running && !p.job.running) return p; } throw new Error('never finished'); };
const shown = (status: string, id: number) => genres.genrePage({ status }).books.find((b) => b.id === id);

test('a library is looked up, reviewed, written and undone', async () => {
  saveSettings({ hardcover: { token: 't' }, bookorbit: { url: at, apiKey: 'k' }, genres: { on: true, goodreads: false } });
  genres.startGenreScan();
  const page = await settled();
  assert.equal(page.scan.problem, null);
  assert.deepEqual(page.counts, { pending: 3, applied: 0, clean: 1, unmatched: 0, skipped: 1, error: 0 });
  assert.equal(writes.length, 0);
  assert.deepEqual(shown('pending', 1)?.proposal, { genres: ['Fantasy', 'Action & Adventure', 'Romance'], addTags: ['Enemies to Lovers', 'Zombies', 'CW: Death'] });
  assert.deepEqual(shown('pending', 2)?.proposal?.genres, ['Romance', 'Fantasy', 'Horror', 'Mystery', 'LGBTQ+']);
  // Not on Hardcover, so only what it has is tidied.
  assert.deepEqual(shown('pending', 4)?.proposal, { genres: ['LGBTQ+'], addTags: [] });

  genres.leaveOut(1, 'Romance');
  const seen = shown('pending', 1)!.proposal!;
  assert.deepEqual(seen.genres, ['Fantasy', 'Action & Adventure']);
  assert.deepEqual(await genres.changeOne('apply', 1, { ...seen, genres: ['Something', 'else'] }), { result: 'changed' });
  assert.equal(writes.length, 0);
  // Somebody else, such as the separate tool, got there first.
  shelf[0]!.tags = ['Zombies'];
  assert.deepEqual(await genres.changeOne('apply', 1, seen), { result: 'changed' });
  assert.deepEqual(await genres.changeOne('apply', 1, shown('pending', 1)!.proposal!), { result: 'applied' });
  assert.deepEqual(shelf[0]!.tags, ['Zombies', 'Enemies to Lovers', 'CW: Death']);

  shelf[0]!.tags.push('Mine');
  await genres.changeOne('undo', 1);
  assert.deepEqual([shelf[0]!.genres, shelf[0]!.tags], [['Fiction / Fantasy', 'Audiobook'], ['Zombies', 'Mine']]);
  assert.equal(genres.genrePage({}).counts.skipped, 2);

  genres.changeAll('apply');
  const done = await settled();
  assert.equal(done.job.summary, '2 applied.');
  assert.deepEqual(shelf[2]!.genres, ['sci-fi']);
  genres.startGenreScan();
  assert.equal((await settled()).counts.pending, 0);
});

test('a key that can only read is told apart, and nothing is lost', async () => {
  assert.equal((await genres.genreAccess()).problem, null);
  access = 'read';
  assert.match((await genres.genreAccess()).problem!, /can’t edit books/);
  genres.skipGenres(1, false);
  await assert.rejects(genres.changeOne('apply', 1), /can’t edit books/);
  assert.ok(shown('pending', 1));
});
