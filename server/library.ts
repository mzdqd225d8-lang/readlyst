import { allOrbitBooks, orbitLink } from './bookorbit.ts';
import { db, tx } from './db.ts';
import { CARD, cardsByIds, currentCard, hardcover, tagsIn, whoAmI } from './hardcover.ts';
import { sharesAuthor, titleForms, normalize, tokens } from './match.ts';
import { getRaw, setRaw, settings } from './settings.ts';
import type { Card, Kind, OrbitBook, Owned, RequestStatus, ShelfCard } from './types.ts';

type Row = Record<string, any>;
interface Shelved { card: Card; shelf: number; myRating: number | null; addedAt: string | null; genres: string[] }
export interface OrbitRow extends OrbitBook { hardcoverId: number | null }

// ---- in-memory index over the two synced libraries ----

let orbit: OrbitRow[] = [];
let shelved = new Map<number, Shelved>();
let byHardcover = new Map<number, OrbitRow[]>();
let byTitle = new Map<string, OrbitRow[]>();

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value); else map.set(key, [value]);
}

export function loadIndex(): void {
  orbit = (db.prepare('SELECT data, hardcover_id FROM bookorbit_books').all() as Row[])
    .map((r) => ({ ...(JSON.parse(r.data) as OrbitBook), hardcoverId: r.hardcover_id }));
  shelved = new Map((db.prepare('SELECT * FROM hardcover_books').all() as Row[]).map((r) => [r.id, {
    card: JSON.parse(r.card), shelf: r.shelf, myRating: r.my_rating, addedAt: r.added_at, genres: JSON.parse(r.genres),
  }]));
  byHardcover = new Map();
  byTitle = new Map();
  const refused = new Set((db.prepare('SELECT orbit_id FROM match_choices WHERE hardcover_id = 0').all() as Row[]).map((r) => r.orbit_id));
  for (const book of orbit) {
    if (book.hardcoverId) push(byHardcover, book.hardcoverId, book);
    else if (!refused.has(book.id)) for (const form of titleForms(book.title, book.subtitle)) push(byTitle, form, book);
  }
}

export const orbitBooks = (): readonly OrbitRow[] => orbit;
export const hardcoverShelf = (): ReadonlyMap<number, Shelved> => shelved;

function owners(card: Card): OrbitRow[] {
  const direct = byHardcover.get(card.id) ?? [];
  const named = titleForms(card.title, card.subtitle)
    .flatMap((form) => byTitle.get(form) ?? [])
    .filter((book) => sharesAuthor(book.authors, card.authors));
  return [...new Set([...direct, ...named])];
}

function owned(books: OrbitRow[]): Owned | null {
  if (!books.length) return null;
  return {
    id: books[0]!.id, url: orbitLink(books[0]!.id),
    entries: books.map(({ id, title, authors, formats }) => ({ id, title, authors, formats })),
    formats: [...new Set(books.flatMap((b) => b.formats))], kinds: [...new Set(books.flatMap((b) => b.kinds))],
  };
}

function openRequests(): Map<number, ShelfCard['requests']> {
  const map = new Map<number, ShelfCard['requests']>();
  for (const r of db.prepare("SELECT id, hardcover_id, kind, status FROM requests WHERE status != 'done' ORDER BY id").all() as Row[]) {
    push(map, r.hardcover_id, { id: r.id, kind: r.kind as Kind, status: r.status as RequestStatus });
  }
  return map;
}

/** Adds what this household has, shelved and asked for to plain Hardcover cards. */
export function decorate(cards: (Card & { reason?: string })[]): ShelfCard[] {
  const requests = openRequests();
  return cards.map((card) => {
    const mine = shelved.get(card.id);
    return {
      ...card, owned: owned(owners(card)), shelf: mine?.shelf ?? null, myRating: mine?.myRating ?? null,
      addedAt: mine?.addedAt ?? null, requests: requests.get(card.id) ?? [],
    };
  });
}

export const ownedKinds = (card: Card): string[] => owned(owners(card))?.kinds ?? [];

export function orbitCard(book: OrbitRow): ShelfCard {
  return {
    id: book.hardcoverId, slug: book.hardcoverSlug ?? '', title: book.title, subtitle: book.subtitle, authors: book.authors,
    cover: book.hasCover ? `/api/covers/bookorbit/${book.id}?v=${encodeURIComponent(book.coverVersion)}` : null, color: null,
    rating: null, ratingsCount: 0, readers: 0, releaseDate: null, year: book.year, compilation: false,
    series: book.series ? { id: 0, name: book.series, position: book.seriesIndex } : null,
    hasEbook: book.kinds.includes('ebook'), hasAudio: book.kinds.includes('audiobook'),
    owned: owned([book]), shelf: null, myRating: null, addedAt: book.addedAt, requests: [],
  };
}

// ---- library page ----

export interface LibraryQuery {
  all?: string; source?: string; q?: string; format?: string; shelf?: string; missing?: string; unmatched?: string; sort?: string; page?: string; rows?: string;
}
const PAGE = 60;
const ROW = 24;
/** The rows of the Library page, in order. "new" is what BookOrbit has, latest first. */
const ROWS = ['2', 'new', '1', '3', '4', '5', 'none'];
const onRow = (c: ShelfCard, row: string) => (row === 'new' ? Boolean(c.owned) : row === 'none' ? !c.shelf : c.shelf === Number(row));

export async function browse(query: LibraryQuery) {
  const source = query.source === 'bookorbit' || query.source === 'hardcover' ? query.source : 'all';
  const hc = decorate([...shelved.values()].map((s) => s.card));
  let items: ShelfCard[];
  if (source === 'hardcover') items = hc;
  else {
    const requests = openRequests();
    const groups = new Map<string, OrbitRow[]>();
    // An ebook and an audiobook of one book can be two BookOrbit entries; they share one tile here.
    for (const book of orbit) push(groups, book.hardcoverId ? `h${book.hardcoverId}` : `b${book.id}`, book);
    // Books tied to a shelf by title alone, before the next sync has matched them for good.
    const byName = new Map(hc.flatMap((c) => (c.owned?.entries ?? []).map((e) => [e.id, c.id!] as const)));
    items = [...groups.values()].map((books) => {
      const first = books[0]!;
      const mine = shelved.get(first.hardcoverId ?? byName.get(first.id) ?? 0);
      const card = orbitCard(first);
      const withCover = books.find((b) => b.hasCover);
      return {
        ...card, cover: withCover ? orbitCard(withCover).cover : mine?.card.cover ?? null, owned: owned(books),
        // A version that came later makes the book new again.
        addedAt: books.map((b) => b.addedAt ?? '').sort().at(-1) || null,
        rating: mine?.card.rating ?? null, shelf: mine?.shelf ?? null, myRating: mine?.myRating ?? null,
        requests: (first.hardcoverId && requests.get(first.hardcoverId)) || [],
      };
    });
    if (source === 'all') items.push(...hc.filter((c) => !c.owned));
  }

  const counts = { all: orbitCount() + hc.filter((c) => !c.owned).length, bookorbit: orbitCount(), hardcover: hc.length };
  const needle = normalize(query.q ?? '');
  if (needle) items = items.filter((c) => normalize([c.title, c.subtitle, ...c.authors, c.series?.name].filter(Boolean).join(' ')).includes(needle));
  const has = (c: ShelfCard, kind: string) => Boolean(c.owned?.kinds.includes(kind));
  // One version is there and the other isn't, which is what someone completing a library looks for.
  if (query.format === 'need-audiobook') items = items.filter((c) => has(c, 'ebook') && !has(c, 'audiobook'));
  else if (query.format === 'need-ebook') items = items.filter((c) => has(c, 'audiobook') && !has(c, 'ebook'));
  else if (query.format === 'both') items = items.filter((c) => has(c, 'ebook') && has(c, 'audiobook'));
  else if (query.format) items = items.filter((c) => has(c, query.format!) || c.owned?.formats.includes(query.format!));
  if (query.unmatched === '1') items = items.filter((c) => !c.id);
  if (query.missing === '1') items = items.filter((c) => !c.owned);

  const text = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  const bare = (t: string) => t.replace(/^(the|a|an)\s+/i, '');
  const sorts: Record<string, (a: ShelfCard, b: ShelfCard) => number> = {
    added: (a, b) => (b.addedAt ?? '').localeCompare(a.addedAt ?? ''),
    title: (a, b) => text(bare(a.title), bare(b.title)),
    author: (a, b) => text(a.authors[0]?.split(' ').at(-1) ?? '~', b.authors[0]?.split(' ').at(-1) ?? '~') || text(a.series?.name ?? '', b.series?.name ?? '') || (a.series?.position ?? 0) - (b.series?.position ?? 0),
    rating: (a, b) => (b.myRating ?? b.rating ?? 0) - (a.myRating ?? a.rating ?? 0),
  };
  items.sort(sorts[query.sort ?? 'added'] ?? sorts.added);
  if (query.shelf) {
    items = items.filter((c) => onRow(c, query.shelf!));
    if (query.shelf === 'new' && !query.sort) items.sort(byOrbit);
  }
  // Every match at once, for ticking off which ones to request.
  if (query.all === '1') return { items: items.slice(0, 3000), rows: null, total: items.length, page: 0, more: false, counts, formats: [] as string[] };
  const page = Math.max(0, Number(query.page) || 0);
  const formats = [...new Set(orbit.flatMap((b) => b.formats))].sort();
  if (query.rows === '1') {
    const rows = ROWS.filter((key) => key !== 'new' || source !== 'hardcover').map((key) => {
      const all = items.filter((c) => onRow(c, key));
      return { key, total: all.length, items: (key === 'new' ? all.sort(byOrbit) : all).slice(0, ROW) };
    }).filter((r) => r.total);
    const filled = await withCovers(rows.flatMap((r) => r.items));
    let at = 0;
    return { items: [] as ShelfCard[], rows: rows.map((r) => ({ ...r, items: filled.slice(at, at += r.items.length) })), total: items.length, page: 0, more: false, counts, formats };
  }
  const shown = await withCovers(items.slice(page * PAGE, (page + 1) * PAGE));
  return { items: shown, rows: null, total: items.length, page, more: (page + 1) * PAGE < items.length, counts, formats };
}

const byOrbit = (a: ShelfCard, b: ShelfCard) => (b.addedAt ?? '').localeCompare(a.addedAt ?? '');

async function withCovers(shown: ShelfCard[]): Promise<ShelfCard[]> {
  // Books known to Hardcover but on no shelf there still get its cover and rating.
  const unshelved = shown.filter((c) => c.id && !shelved.has(c.id));
  const extra = unshelved.length ? await cardsByIds(unshelved.map((c) => c.id!)).catch(() => null) : null;
  return shown.map((c) => { const hit = c.id ? extra?.get(c.id) : undefined; return hit ? { ...c, cover: c.cover ?? hit.cover, color: c.color ?? hit.color, rating: c.rating ?? hit.rating } : c; });
}

const orbitCount = () => new Set(orbit.map((b) => (b.hardcoverId ? `h${b.hardcoverId}` : `b${b.id}`))).size;

/** Keeps the shelves here in step with a change just made on Hardcover, without a whole sync. */
export function noteShelf(card: Card, shelf: number, myRating: number | null, addedAt: string | null): void {
  const held = shelved.get(card.id);
  db.prepare('INSERT OR REPLACE INTO hardcover_books (id, shelf, my_rating, added_at, genres, card) VALUES (?, ?, ?, ?, ?, ?)')
    .run(card.id, shelf, myRating, addedAt ?? held?.addedAt ?? new Date().toISOString().slice(0, 10), JSON.stringify(held?.genres ?? []), JSON.stringify(card));
  loadIndex();
  // A sync under way may have read the old shelf already.
  if (running) void running.then(() => syncLibraries());
}

// ---- syncing ----

export interface SyncReport { at: number | null; running: boolean; bookorbit: string | null; hardcover: string | null }
let running: Promise<void> | null = null;
let partial: Promise<void> | null = null;
let readAt = 0;
/** When BookOrbit's books were last read without a problem. */
export const orbitReadAt = (): number => readAt;

export function syncReport(): SyncReport {
  const last = getRaw<Omit<SyncReport, 'running'>>('lastSync');
  return { at: last?.at ?? null, bookorbit: last?.bookorbit ?? null, hardcover: last?.hardcover ?? null, running: running !== null };
}

export function syncLibraries(): Promise<void> {
  running ??= (partial ?? Promise.resolve()).then(runSync).finally(() => { running = null; });
  return running;
}

async function runSync(): Promise<void> {
  const s = settings();
  const attempt = async (on: boolean, fn: () => Promise<void>) => {
    if (!on) return null;
    try { await fn(); return null; } catch (err) { return (err as Error).message; }
  };
  const hc = await attempt(Boolean(s.hardcover.token), syncHardcover);
  const bo = await attempt(Boolean(s.bookorbit.url && s.bookorbit.apiKey), syncOrbit);
  loadIndex();
  if (s.hardcover.token && !hc && !bo) await attempt(true, matchOrbit);
  loadIndex();
  setRaw('lastSync', { at: Date.now(), hardcover: hc, bookorbit: bo });
}

/** Reads only BookOrbit again, for when a book has just been imported there. If it can't be reached, everything stays as it was. */
export function syncBookOrbit(): Promise<void> {
  if (running) return running;
  partial ??= syncOrbit().then(loadIndex).catch((err: Error) => console.error('BookOrbit:', err.message)).finally(() => { partial = null; });
  return partial;
}

/**
 * Finds the BookOrbit entry an imported request became, and ties it to the Hardcover book that was asked for.
 * BookOrbit may have written the title a little differently, so either title may be the longer one.
 */
export function claimImport(card: Card, kind: Kind): boolean {
  if (ownedKinds(card).includes(kind)) return true;
  const chosen = new Set((db.prepare('SELECT orbit_id FROM match_choices').all() as Row[]).map((r) => r.orbit_id as number));
  const forms = titleForms(card.title, card.subtitle);
  const wanted = tokens(card.title);
  const candidates = orbit.filter((b) => b.kinds.includes(kind) && !chosen.has(b.id) && sharesAuthor(b.authors, card.authors));
  const exact = candidates.filter((b) => titleForms(b.title, b.subtitle).some((f) => forms.includes(f)));
  // A longer title could be another book of the series, so it only counts without a Hardcover match of its own.
  const close = candidates.filter((b) => !b.hardcoverId && wanted.length > 1 && normalize(b.title).startsWith(normalize(card.title)));
  const hit = exact[0] ?? (close.length === 1 ? close[0] : undefined);
  if (!hit) return false;
  db.prepare('UPDATE bookorbit_books SET hardcover_id = ? WHERE id = ?').run(card.id, hit.id);
  loadIndex();
  return true;
}

async function syncOrbit(): Promise<void> {
  const books = await allOrbitBooks();
  readAt = Date.now();
  tx(() => {
    const known = new Map((db.prepare('SELECT id, data, hardcover_id, match_tried_at FROM bookorbit_books').all() as Row[]).map((r) => [r.id, r]));
    db.exec('DELETE FROM bookorbit_books');
    const insert = db.prepare('INSERT INTO bookorbit_books (id, data, hardcover_id, match_tried_at) VALUES (?, ?, ?, ?)');
    for (const book of books) {
      const old = known.get(book.id);
      const was = old ? (JSON.parse(old.data) as OrbitBook) : null;
      // Corrected details in BookOrbit deserve a fresh match.
      const same = was && was.title === book.title && was.hardcoverSlug === book.hardcoverSlug && was.isbn13 === book.isbn13 && was.authors.join() === book.authors.join();
      insert.run(book.id, JSON.stringify(book), same ? old!.hardcover_id : null, same ? old!.match_tried_at : null);
    }
  });
}

async function syncHardcover(): Promise<void> {
  const me = await whoAmI();
  const rows: Row[] = [];
  for (let offset = 0; offset < 100_000;) {
    const data = await hardcover<{ user_books: Row[] }>(
      `query Shelf($me: Int!, $offset: Int!) {
        user_books(where: {user_id: {_eq: $me}}, order_by: {id: asc}, limit: 250, offset: $offset) {
          status_id rating date_added book { ${CARD} cached_tags canonical { ${CARD} } }
        }
      }`, { me: me.id, offset });
    if (!data.user_books.length) break;
    rows.push(...data.user_books);
    offset += data.user_books.length;
  }
  tx(() => {
    db.exec('DELETE FROM hardcover_books');
    const insert = db.prepare('INSERT OR REPLACE INTO hardcover_books (id, shelf, my_rating, added_at, genres, card) VALUES (?, ?, ?, ?, ?, ?)');
    // A shelf can hold both a merged duplicate and the real entry. The real one goes last, so it wins.
    for (const row of rows.toSorted((a, b) => Number(!a.book?.canonical) - Number(!b.book?.canonical))) {
      if (!row.book || row.status_id === 6) continue;
      const card = currentCard(row.book);
      insert.run(card.id, row.status_id, row.rating == null ? null : Number(row.rating), row.date_added ?? null,
        JSON.stringify(tagsIn(row.book.cached_tags, 'Genre').slice(0, 5).map((t) => t.name)), JSON.stringify(card));
    }
  });
}

const chunks = <T>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
const LOOK = 'id slug title canonical_id users_count description cached_image canonical { id users_count description cached_image }';
/** Hardly anyone has it and it has no cover or no description: the mark of an empty duplicate. */
const isThin = (row: Row) => (row.users_count ?? 0) < 10 && (!row.cached_image?.url || !row.description);

/**
 * Ties BookOrbit books to Hardcover. Links made by hand always win. Existing links are checked on every sync,
 * so a duplicate merged on Hardcover is followed to the entry that was kept, and links to near-empty entries
 * are swapped for a fuller entry of the same book when there is one.
 */
async function matchOrbit(): Promise<void> {
  const save = db.prepare('UPDATE bookorbit_books SET hardcover_id = ?, match_tried_at = ? WHERE id = ?');
  const choices = new Map((db.prepare('SELECT * FROM match_choices').all() as Row[]).map((r) => [r.orbit_id as number, r.hardcover_id as number]));
  const tried = new Map((db.prepare('SELECT id, match_tried_at FROM bookorbit_books').all() as Row[]).map((r) => [r.id as number, r.match_tried_at as number | null]));
  const due = (book: OrbitRow) => (tried.get(book.id) ?? 0) < Date.now() - 14 * 864e5;
  const open = new Map<number, OrbitRow>();
  const doubtful: { book: OrbitRow; id: number }[] = [];
  const link = (book: OrbitRow, id: number) => { save.run(id, tried.get(book.id) ?? null, book.id); open.delete(book.id); };
  /** Links through a looked-up row, following merges and noting entries too empty to trust. */
  const linkRow = (book: OrbitRow, row: Row) => {
    const now = row.canonical ?? row;
    link(book, now.id);
    if (isThin(now) && !choices.has(book.id) && due(book)) doubtful.push({ book, id: now.id });
  };

  for (const book of orbit) {
    const chosen = choices.get(book.id);
    if (chosen === 0) save.run(null, null, book.id);
    else if (chosen) book.hardcoverId = chosen;
    if (chosen !== 0 && !book.hardcoverId) open.set(book.id, book);
  }
  const linked = orbit.filter((b) => b.hardcoverId && choices.get(b.id) !== 0);
  for (const ids of chunks([...new Set(linked.map((b) => b.hardcoverId!))], 300)) {
    const data = await hardcover<{ books: Row[] }>(`query Check($ids: [Int!]!) { books(where: {id: {_in: $ids}}, limit: 300) { ${LOOK} } }`, { ids });
    const found = new Map(data.books.map((b) => [b.id as number, b]));
    for (const book of linked.filter((b) => ids.includes(b.hardcoverId!))) {
      const row = found.get(book.hardcoverId!);
      if (row) linkRow(book, row);
      else { save.run(null, null, book.id); open.set(book.id, book); }
    }
  }

  for (const group of chunks([...open.values()].filter((b) => b.hardcoverSlug), 300)) {
    const slugs = group.map((b) => b.hardcoverSlug!);
    const data = await hardcover<{ books: Row[] }>(
      `query BySlug($slugs: [String!]!, $ids: [Int!]!) { books(where: {_or: [{slug: {_in: $slugs}}, {id: {_in: $ids}}]}, limit: 700) { ${LOOK} } }`,
      { slugs, ids: slugs.filter((s) => /^\d{1,9}$/.test(s)).map(Number) });
    const found = new Map(data.books.flatMap((b) => [[String(b.slug), b], [String(b.id), b]] as [string, Row][]));
    for (const book of group) if (found.has(book.hardcoverSlug!)) linkRow(book, found.get(book.hardcoverSlug!)!);
  }

  const shelfByTitle = new Map<string, Card[]>();
  for (const { card } of shelved.values()) for (const form of titleForms(card.title, card.subtitle)) push(shelfByTitle, form, card);
  for (const book of [...open.values()]) {
    const hits = titleForms(book.title, book.subtitle).flatMap((f) => shelfByTitle.get(f) ?? []).filter((c) => sharesAuthor(c.authors, book.authors));
    if (hits.length) link(book, hits.sort((a, b) => b.readers - a.readers)[0]!.id);
  }

  for (const group of chunks([...open.values()].filter((b) => b.isbn13 && due(b)), 200)) {
    const isbn = (b: OrbitRow) => b.isbn13!.replace(/\D/g, '');
    const data = await hardcover<{ editions: Row[] }>(
      `query ByIsbn($isbns: [String!]!) { editions(where: {isbn_13: {_in: $isbns}}, limit: 1000) { isbn_13 book { ${LOOK} } } }`, { isbns: group.map(isbn) });
    const best = new Map<string, Row>();
    for (const e of data.editions) if (e.book && (best.get(e.isbn_13)?.users_count ?? -1) < e.book.users_count) best.set(e.isbn_13, e.book);
    for (const book of group) if (best.has(isbn(book))) linkRow(book, best.get(isbn(book))!);
  }

  const looked = (book: OrbitRow, id: number | null) => save.run(id, Date.now(), book.id);
  for (const { book, id } of doubtful.slice(0, 20)) {
    const [best] = await sameBook(book);
    looked(book, best && best.id !== id && best.readers >= 10 ? best.id : id);
  }
  for (const book of [...open.values()].filter(due).slice(0, 30)) looked(book, (await sameBook(book))[0]?.id ?? null);
}

/** Hardcover entries with this book's title and author, the one most readers have first. */
async function sameBook(book: OrbitRow): Promise<{ id: number; readers: number }[]> {
  const forms = titleForms(book.title, book.subtitle);
  return (await searchDocuments(`${book.title} ${book.authors[0] ?? ''}`.trim(), 15))
    .filter((d) => sharesAuthor(d.author_names ?? [], book.authors) && titleForms(d.title ?? '', d.subtitle).some((f) => forms.includes(f)))
    .map((d) => ({ id: Number(d.id), readers: Number(d.users_count ?? 0) })).sort((a, b) => b.readers - a.readers);
}

/** Keeps a book here in step with genres and tags just written to BookOrbit, without a whole sync. */
export function noteLabels(id: number, labels: Pick<OrbitBook, 'genres' | 'tags' | 'lockedFields'>): void {
  const book = orbit.find((b) => b.id === id);
  if (!book) return;
  Object.assign(book, labels);
  const { hardcoverId, ...data } = book;
  db.prepare('UPDATE bookorbit_books SET data = ? WHERE id = ?').run(JSON.stringify(data), id);
}

/** The reader said that this book isn't on Hardcover. */
export const keptOffHardcover = (id: number): boolean => Boolean(db.prepare('SELECT 1 FROM match_choices WHERE orbit_id = ? AND hardcover_id = 0').get(id));

/** Sets a match by hand: an id, 0 for "not on Hardcover", or null to go back to matching automatically. */
export function chooseMatch(orbitId: number, hardcoverId: number | null): void {
  if (!orbit.some((b) => b.id === orbitId)) throw Object.assign(new Error('That book is no longer in BookOrbit'), { statusCode: 404 });
  if (hardcoverId === null) db.prepare('DELETE FROM match_choices WHERE orbit_id = ?').run(orbitId);
  else db.prepare('INSERT OR REPLACE INTO match_choices (orbit_id, hardcover_id) VALUES (?, ?)').run(orbitId, hardcoverId);
  db.prepare('UPDATE bookorbit_books SET hardcover_id = ?, match_tried_at = NULL WHERE id = ?').run(hardcoverId || null, orbitId);
  loadIndex();
  // A sync that was already under way read the old choice, so let it finish and match once more.
  if (running) void running.then(() => syncLibraries()); else if (hardcoverId === null) void syncLibraries();
}

export async function searchDocuments(text: string, count: number): Promise<Row[]> {
  const data = await hardcover<{ search: Row }>(
    'query Find($q: String!, $n: Int!) { search(query: $q, query_type: "Book", per_page: $n, page: 1) { ids results error } }',
    { q: text.slice(0, 200), n: count }, { ttlMs: 36e5 });
  const results = typeof data.search?.results === 'string' ? JSON.parse(data.search.results) : data.search?.results;
  return (results?.hits ?? []).map((h: Row) => h.document).filter(Boolean);
}
