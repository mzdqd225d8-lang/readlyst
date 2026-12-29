import { onePerPosition, plainText } from './books.ts';
import { cacheClear, cacheGet, cacheSet } from './db.ts';
import { CARD, cardsByIds, hardcover, idList, toCard, whoAmI, withFreshAnswers } from './hardcover.ts';
import { decorate, hardcoverShelf, orbitBooks, syncLibraries, syncReport } from './library.ts';
import { getRaw, setRaw, settings } from './settings.ts';
import type { Card, ShelfCard } from './types.ts';

type Row = Record<string, any>;
type Reasoned = Card & { reason?: string; blurb?: string | null };
const HOUR = 36e5;
export const today = () => new Date().toISOString().slice(0, 10);

interface Seed { id: number; title: string; weight: number; seriesId: number | null; authors: string[] }
interface SeriesPick { id: number; name: string; author: string | null; count: number | null; completed: boolean | null; reason: string; books: Reasoned[] }
interface Pools { fromLibrary: boolean; seeds: Seed[]; series: Set<number>; seen: Set<number>; ranked: { id: number; because: Seed; standalone: Seed | null }[] }

const SHELF_WEIGHT: Record<number, number> = { 1: 1, 2: 1.6, 3: 1, 4: 0.6, 5: -0.6 };

/** How much each known book says about taste. Loved books count most; disliked ones push away. */
async function gatherSeeds(): Promise<Omit<Pools, 'ranked'>> {
  const shelf = hardcoverShelf();
  const seeds: (Seed & { at: string })[] = [];
  const series = new Set<number>();
  for (const [id, item] of shelf) {
    let weight = SHELF_WEIGHT[item.shelf] ?? 0.8;
    if (item.myRating != null) weight = item.myRating >= 4.5 ? 2.6 : item.myRating >= 4 ? 2 : item.myRating >= 3 ? 0.7 : -1;
    seeds.push({ id, title: item.card.title, weight, seriesId: item.card.series?.id ?? null, authors: item.card.authors, at: item.addedAt ?? '' });
    if (item.card.series && weight > 0) series.add(item.card.series.id);
  }
  const extra = orbitBooks().filter((b) => b.hardcoverId && !shelf.has(b.hardcoverId));
  const cards = await cardsByIds(extra.map((b) => b.hardcoverId!).slice(0, 2000));
  for (const book of extra) {
    const card = cards.get(book.hardcoverId!);
    if (!card) continue;
    seeds.push({ id: card.id, title: card.title, weight: 1, seriesId: card.series?.id ?? null, authors: card.authors, at: book.addedAt ?? '' });
    if (card.series) series.add(card.series.id);
  }
  const fromLibrary = seeds.length > 0;
  // Books picked on the starter page only count while there is no library to go by.
  if (!fromLibrary) for (const card of (await cardsByIds(tastes())).values()) {
    seeds.push({ id: card.id, title: card.title, weight: 2, seriesId: card.series?.id ?? null, authors: card.authors, at: '' });
    if (card.series) series.add(card.series.id);
  }
  seeds.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight) || b.at.localeCompare(a.at));
  return { fromLibrary, seeds: seeds.slice(0, 160), series, seen: new Set(seeds.map((s) => s.id)) };
}

async function rankCandidates(): Promise<Pools> {
  const base = await gatherSeeds();
  const score = new Map<number, number>();
  const because = new Map<number, { seed: Seed; part: number }>();
  const standalone = new Map<number, { seed: Seed; part: number }>();
  for (let i = 0; i < base.seeds.length; i += 80) {
    const group = base.seeds.slice(i, i + 80);
    const data = await hardcover<{ books: Row[] }>(
      'query Alike($ids: [Int!]!) { books(where: {id: {_in: $ids}}, limit: 80) { id cached_similar_book_ids } }',
      { ids: group.map((s) => s.id) }, { ttlMs: 24 * HOUR });
    const similar = new Map(data.books.map((b) => [b.id as number, idList(b.cached_similar_book_ids)]));
    for (const seed of group) {
      (similar.get(seed.id) ?? []).forEach((id, rank) => {
        if (base.seen.has(id)) return;
        const part = seed.weight / Math.sqrt(rank + 2);
        score.set(id, (score.get(id) ?? 0) + part);
        if (part <= 0) return;
        if (part > (because.get(id)?.part ?? 0)) because.set(id, { seed, part });
        if (seed.seriesId == null && part > (standalone.get(id)?.part ?? 0)) standalone.set(id, { seed, part });
      });
    }
  }
  const ranked = [...score].filter(([id, s]) => s > 0 && because.has(id)).sort((a, b) => b[1] - a[1])
    .map(([id]) => ({ id, because: because.get(id)!.seed, standalone: standalone.get(id)?.seed ?? null }));
  return { ...base, ranked };
}

async function booksForYou(pools: Pools, cards: Map<number, Card>): Promise<Reasoned[]> {
  const perAuthor = new Map<string, number>();
  const perSeries = new Set<number>();
  const out: Reasoned[] = [];
  for (const { id, because } of pools.ranked) {
    const card = cards.get(id);
    if (!card || card.compilation || (card.releaseDate && card.releaseDate > today())) continue;
    // Book four of a series nobody here has started is no recommendation; those go under series.
    if (card.series && !pools.series.has(card.series.id) && (card.series.position ?? 1) > 1) continue;
    if (card.series && perSeries.has(card.series.id)) continue;
    const author = card.authors[0] ?? '';
    if ((perAuthor.get(author) ?? 0) >= 3) continue;
    perAuthor.set(author, (perAuthor.get(author) ?? 0) + 1);
    if (card.series) perSeries.add(card.series.id);
    out.push({ ...card, reason: `Because of ${because.title}` });
    if (out.length === 36) break;
  }
  return out;
}

/** The first sentences of a description, up to about four lines on the page. */
export function shorten(text: string, max = 300): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const stop = Math.max(...['. ', '! ', '? ', '.” ', '." '].map((s) => { const at = cut.lastIndexOf(s); return at < 0 ? -1 : at + s.length - 1; }));
  return stop > max * 0.45 ? cut.slice(0, stop) : `${cut.slice(0, cut.lastIndexOf(' ')).replace(/[\s,;:–—-]+$/, '')}…`;
}

/** Descriptions for the books that can be featured: the first few, with spares for any that drop out. */
async function withBlurbs(books: Reasoned[]): Promise<Reasoned[]> {
  const top = books.slice(0, 14);
  if (!top.length) return books;
  const data = await hardcover<{ books: Row[] }>('query Blurbs($ids: [Int!]!) { books(where: {id: {_in: $ids}}, limit: 14) { id description headline } }', { ids: top.map((b) => b.id) }, { ttlMs: 24 * HOUR })
    .catch(() => ({ books: [] as Row[] }));
  const found = new Map(data.books.map((b) => [b.id as number, plainText(b.description) || b.headline]));
  return books.map((b, i) => (i < top.length ? { ...b, blurb: found.get(b.id) ? shorten(found.get(b.id)) : null } : b));
}

async function seriesForYou(pools: Pools, cards: Map<number, Card>): Promise<SeriesPick[]> {
  const tally = new Map<number, { score: number; because: Seed }>();
  pools.ranked.slice(0, 500).forEach(({ id, because }, rank) => {
    const series = cards.get(id)?.series;
    if (!series || pools.series.has(series.id)) return;
    const part = (because.seriesId ? 1.5 : 1) / Math.sqrt(rank + 4);
    const held = tally.get(series.id);
    if (held) held.score += part; else tally.set(series.id, { score: part, because });
  });
  const picks = [...tally].sort((a, b) => b[1].score - a[1].score).slice(0, 24);
  if (!picks.length) return [];
  const data = await hardcover<{ series: Row[] }>(
    `query SeriesInfo($ids: [Int!]!) { series(where: {id: {_in: $ids}}, limit: 24) {
      id name primary_books_count is_completed author { name }
      book_series(where: {position: {_gte: 1}, book: {canonical_id: {_is_null: true}, compilation: {_eq: false}}}, order_by: {position: asc}, limit: 40) { position book { ${CARD} } }
    } }`, { ids: picks.map(([id]) => id) }, { ttlMs: 24 * HOUR });
  const info = new Map(data.series.map((s) => [s.id as number, s]));
  return picks.flatMap(([id, { because }]) => {
    const row = info.get(id);
    if (!row) return [];
    const books = onePerPosition(row.book_series, { id, name: row.name }).filter((c) => Number.isInteger(c.series!.position));
    if (books.length < 2) return [];
    return [{
      id, name: row.name, author: row.author?.name ?? books[0]!.authors[0] ?? null, count: row.primary_books_count ?? books.length,
      completed: row.is_completed, reason: `Because of ${because.title}`, books: books.slice(0, 4),
    }];
  }).slice(0, 16);
}

async function upcoming(pools: Pools): Promise<{ inSeries: Reasoned[]; similar: Reasoned[] }> {
  const from = today();
  const until = new Date(Date.now() + 730 * 864e5).toISOString().slice(0, 10);
  const inSeries: Reasoned[] = [];
  const ids = [...pools.series].slice(0, 800);
  if (ids.length) {
    const data = await hardcover<{ book_series: Row[] }>(
      `query NextUp($ids: [Int!]!, $from: date!, $until: date!) {
        book_series(where: {series_id: {_in: $ids}, book: {release_date: {_gt: $from, _lt: $until}, canonical_id: {_is_null: true}}}, order_by: {book: {release_date: asc}}, limit: 150) {
          position series_id series { id name } book { ${CARD} }
        }
      }`, { ids, from, until }, { ttlMs: 12 * HOUR });
    const groups = Map.groupBy(data.book_series.filter((r) => r.series), (r) => r.series_id as number);
    for (const [id, rows] of groups) {
      const name = rows[0]!.series.name as string;
      inSeries.push(...onePerPosition(rows, { id, name }).filter((c) => !c.compilation).map((c) => ({ ...c, reason: `Next in ${name}` })));
    }
  }
  const similar = new Map<number, Reasoned>();
  const pool = pools.ranked.filter((r) => r.standalone).slice(0, 2000);
  const reasons = new Map(pool.map((r) => [r.id, `Similar to ${r.standalone!.title}`]));
  for (let i = 0; i < pool.length; i += 1000) {
    const data = await hardcover<{ books: Row[] }>(
      `query SoonAlike($ids: [Int!]!, $from: date!, $until: date!) {
        books(where: {id: {_in: $ids}, release_date: {_gt: $from, _lt: $until}, canonical_id: {_is_null: true}}, limit: 60) { ${CARD} }
      }`, { ids: pool.slice(i, i + 1000).map((r) => r.id), from, until }, { ttlMs: 12 * HOUR });
    for (const row of data.books) similar.set(row.id, { ...toCard(row), reason: reasons.get(row.id) });
  }
  // Unreleased books have few readers, so similarity lists rarely hold them. Favourite authors fill the gap.
  const authors = [...new Set(pools.seeds.filter((s) => s.weight > 0).flatMap((s) => s.authors.slice(0, 1)))].slice(0, 100);
  if (authors.length) {
    const data = await hardcover<{ books: Row[] }>(
      `query SoonByAuthor($authors: [String!]!, $from: date!, $until: date!) {
        books(where: {contributions: {author: {name: {_in: $authors}}}, release_date: {_gt: $from, _lt: $until}, canonical_id: {_is_null: true}, users_count: {_gte: 3}}, order_by: {users_count: desc}, limit: 60) { ${CARD} }
      }`, { authors, from, until }, { ttlMs: 12 * HOUR });
    for (const row of data.books) {
      const card = toCard(row);
      const author = card.authors.find((a) => authors.includes(a));
      if (author && !similar.has(card.id)) similar.set(card.id, { ...card, reason: `New from ${author}` });
    }
  }
  const taken = new Set(inSeries.map((c) => c.id));
  const byDate = (a: Card, b: Card) => (a.releaseDate ?? '').localeCompare(b.releaseDate ?? '');
  return { inSeries: inSeries.sort(byDate).slice(0, 40), similar: [...similar.values()].filter((c) => !taken.has(c.id) && !c.compilation).sort(byDate).slice(0, 40) };
}

export interface Vibe { id: number; title: string; description: string | null; by: string | null; ids: number[]; url: string | null }

async function vibes(): Promise<{ mine: Vibe[]; featured: Vibe[] }> {
  const me = await whoAmI();
  const fields = 'id title slug description vibe_type cached_book_ids user { username }';
  const data = await hardcover<{ mine: Row[]; featured: Row[] }>(
    `query Vibes($me: Int!) {
      mine: vibes(where: {user_id: {_eq: $me}}, order_by: [{vibe_type: desc}, {updated_at: desc}], limit: 20) { ${fields} }
      featured: vibes(where: {featured: {_eq: true}, privacy_setting_id: {_eq: 1}, user_id: {_neq: $me}}, order_by: {featured_at: desc_nulls_last}, limit: 8) { ${fields} }
    }`, { me: me.id }, { ttlMs: 6 * HOUR });
  const shape = (v: Row): Vibe => ({
    id: v.id, title: v.title, description: v.description || null, by: v.user?.username ?? null, ids: idList(v.cached_book_ids),
    url: v.user?.username ? `https://hardcover.app/@${encodeURIComponent(v.user.username)}/vibes/${encodeURIComponent(v.slug)}` : null,
  });
  return { mine: data.mine.map(shape), featured: data.featured.map(shape) };
}

// ---- for someone with no books yet ----

const tastes = () => getRaw<number[]>('tastes') ?? [];
const hasLibrary = () => hardcoverShelf().size > 0 || orbitBooks().some((b) => b.hardcoverId);

/** Remembers a few books the reader enjoyed, which stand in for a library until there is one. */
export async function chooseTastes(ids: number[]) {
  setRaw('tastes', ids);
  await building?.catch(() => undefined);
  if (!hasLibrary()) cacheClear('discover:');
  return discover();
}

interface Starter { popular: Reasoned[]; fresh: Card[]; soon: Card[]; loved: Card[] }

/** What everyone else is reading, for when Readlyst knows nothing about this reader. */
async function starter(): Promise<Starter> {
  const day = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);
  const lists = await hardcover<{ month: Row; ever: Row; fresh: Row[]; soon: Row[] }>(
    `query Starter($now: date!, $since: date!, $until: date!) {
      month: books_trending(duration: month, limit: 40) { ids }
      ever: books_trending(duration: all, limit: 60) { ids }
      fresh: books(where: {release_date: {_gte: $since, _lte: $now}, canonical_id: {_is_null: true}, compilation: {_eq: false}}, order_by: {users_count: desc}, limit: 30) { ${CARD} }
      soon: books(where: {release_date: {_gt: $now, _lt: $until}, canonical_id: {_is_null: true}, compilation: {_eq: false}}, order_by: {users_count: desc}, limit: 30) { ${CARD} }
    }`, { now: today(), since: day(-60), until: day(270) }, { ttlMs: 12 * HOUR });
  const [month, ever] = [idList(lists.month?.ids), idList(lists.ever?.ids)];
  const cards = await cardsByIds([...month, ...ever]);
  const pick = (ids: number[]) => [...new Map(ids.flatMap((id) => cards.get(id) ?? []).map((c) => [c.id, c])).values()];
  const popular = pick(month);
  const seen = new Set(popular.map((c) => c.id));
  return {
    popular: await withBlurbs(popular.map((c) => ({ ...c, reason: 'Popular this month' }))), loved: pick(ever).filter((c) => !seen.has(c.id)),
    fresh: lists.fresh.map(toCard), soon: lists.soon.map(toCard).sort((a, b) => (a.releaseDate ?? '').localeCompare(b.releaseDate ?? '')),
  };
}

export const GENRES = ['Fantasy', 'Science Fiction', 'Mystery', 'Thriller', 'Romance', 'Horror', 'Historical Fiction', 'Literary Fiction', 'Young Adult', 'Biography', 'History', 'Self Help'];

/** The most widely read books of one genre. */
export async function genreBooks(name: string): Promise<ShelfCard[]> {
  if (!GENRES.includes(name)) throw Object.assign(new Error('Pick a genre from the list'), { statusCode: 400 });
  const data = await hardcover<{ search: Row }>(
    'query Genre($q: String!) { search(query: $q, query_type: "Book", fields: "genres", weights: "1", typos: "0", sort: "users_count:desc", per_page: 30, page: 1) { ids error } }',
    { q: name }, { ttlMs: 24 * HOUR });
  if (data.search?.error) throw new Error(`Hardcover: ${data.search.error}`);
  const ids = idList(data.search?.ids);
  const cards = await cardsByIds(ids);
  return decorate([...new Map(ids.flatMap((id) => cards.get(id) ?? []).map((c) => [c.id, c])).values()]);
}

type Section<T> = { data: T | null; error: string | null };
interface Stored {
  at: number;
  /** Set when part of the last refresh failed; that part is tried again before the next one is due. */
  failedAt?: number | null;
  books: Section<Reasoned[]>;
  series: Section<SeriesPick[]>;
  upcoming: Section<{ inSeries: Reasoned[]; similar: Reasoned[] }>;
  vibes: Section<{ mine: (Omit<Vibe, 'ids'> & { books: Card[] })[]; featured: (Omit<Vibe, 'ids'> & { books: Card[] })[] }>;
  seeds: number;
  /** False when the suggestions come from books picked by hand, or from nothing at all. Missing in pages saved before 0.10. */
  fromLibrary?: boolean;
  starter?: Section<Starter> | null;
}

async function section<T>(fn: () => Promise<T>): Promise<Section<T>> {
  try { return { data: await fn(), error: null }; } catch (err) {
    console.error('discover:', (err as Error).message);
    return { data: null, error: (err as Error).message };
  }
}

async function build(): Promise<Stored> {
  const pools = await rankCandidates();
  const cards = section(() => cardsByIds(pools.ranked.slice(0, 500).map((r) => r.id)));
  const need = async () => { const c = await cards; if (!c.data) throw new Error(c.error!); return c.data; };
  const [books, series, soon, mood, first] = await Promise.all([
    section(async () => withBlurbs(await booksForYou(pools, await need()))),
    section(async () => seriesForYou(pools, await need())),
    section(() => upcoming(pools)),
    section(async () => {
      const { mine, featured } = await vibes();
      const all = await cardsByIds([...mine, ...featured].flatMap((v) => v.ids.slice(0, 24)));
      const fill = (list: Vibe[]) => list.map(({ ids, ...v }) => ({ ...v, books: ids.slice(0, 24).flatMap((id) => all.get(id) ?? []) })).filter((v) => v.books.length);
      return { mine: fill(mine), featured: fill(featured) };
    }),
    pools.fromLibrary ? null : section(starter),
  ]);
  const sections = { books, series, upcoming: soon, vibes: mood };
  const failed = Object.values(sections).some((x) => x.error) || Boolean(first?.error);
  // A part that couldn't be fetched keeps showing what it had.
  const old = cacheGet<Stored>('discover:page', true);
  const keep = <T>(now: Section<T>, before?: Section<T>): Section<T> => (now.error && before?.data ? { data: before.data, error: null } : now);
  const stored: Stored = {
    at: Object.values(sections).every((x) => x.error) && old ? old.at : Date.now(), failedAt: failed ? Date.now() : null, seeds: pools.seeds.length, fromLibrary: pools.fromLibrary, starter: first && keep(first, old?.starter ?? undefined),
    books: keep(books, old?.books), series: keep(series, old?.series), upcoming: keep(soon, old?.upcoming), vibes: keep(mood, old?.vibes),
  };
  cacheSet('discover:page', stored, 3650 * 864e5);
  return stored;
}

let building: Promise<Stored> | null = null;
let gaveUpAt = 0;
let trouble: string | null = null;

function rebuild(): Promise<Stored> {
  building ??= (async () => {
    // Right after setup the shelves are still coming in, and suggestions without them would be empty.
    if (syncReport().running || !syncReport().at) await syncLibraries();
    return withFreshAnswers(build);
  })().then((page) => { trouble = null; return page; }, (err) => { gaveUpAt = Date.now(); trouble = (err as Error).message; throw err; })
    .finally(() => { building = null; });
  return building;
}

/** Time for new titles, going by the setting. Failures wait an hour, so a bad connection isn't hammered. */
function isDue(page: Stored): boolean {
  const lastTry = Math.max(page.failedAt ?? 0, gaveUpAt);
  if (Date.now() - lastTry < HOUR) return false;
  if (page.failedAt) return true;
  // Saved by a version that didn't fetch descriptions yet.
  if (page.books.data?.length && page.books.data[0]!.blurb === undefined) return true;
  const every = settings().discover.refreshHours;
  return every > 0 && Date.now() - page.at > every * HOUR;
}
/** Made without a library, and now there is one, or made before there was a starter page. */
const isOutgrown = (page: Stored) => !(page.fromLibrary ?? page.seeds > 0) && (!page.starter || (hasLibrary() && (syncReport().at ?? 0) > page.at));

/** Run by the timer, so new titles are usually ready before anyone opens the page. */
export function refreshDiscoverIfDue(): void {
  const page = cacheGet<Stored>('discover:page', true);
  if (settings().hardcover.token && page && isDue(page)) rebuild().catch(() => undefined);
}

export async function discover(fresh = false) {
  const held = cacheGet<Stored>('discover:page', true);
  // The saved page is shown at once, even while a new one is being made.
  const page = held && !isOutgrown(held) ? held : await rebuild();
  if (held === page && (fresh || isDue(page))) rebuild().catch(() => undefined);
  const now = today();
  // The page can be a day or more old, so what has been bought, shelved or released since drops out here.
  const unread = (list: ShelfCard[]) => list.filter((b) => !b.owned && b.shelf == null);
  const due = (list: Reasoned[]) => decorate(list.filter((b) => !b.releaseDate || b.releaseDate > now));
  const withBooks = <T extends { books: Reasoned[] }>(list: T[]) => list.map((x): Omit<T, 'books'> & { books: ShelfCard[] } => ({ ...x, books: decorate(x.books) }));
  return {
    // Only for someone with nothing to go by. A library, however small, always takes its place.
    starter: page.starter && !hasLibrary() ? {
      error: page.starter.error, genres: GENRES, tastes: decorate([...(await cardsByIds(tastes()).catch(() => new Map<number, Card>())).values()]),
      sync: syncReport().bookorbit ?? syncReport().hardcover,
      data: page.starter.data && { popular: unread(decorate(page.starter.data.popular)), loved: decorate(page.starter.data.loved), fresh: unread(decorate(page.starter.data.fresh)), soon: due(page.starter.data.soon) },
    } : null,
    at: page.at, seeds: page.seeds, refreshing: building !== null, trouble,
    books: { error: page.books.error, data: page.books.data && unread(decorate(page.books.data)) },
    series: { error: page.series.error, data: page.series.data && withBooks(page.series.data) },
    upcoming: { error: page.upcoming.error, data: page.upcoming.data && { inSeries: due(page.upcoming.data.inSeries), similar: due(page.upcoming.data.similar) } },
    vibes: { error: page.vibes.error, data: page.vibes.data && { mine: withBooks(page.vibes.data.mine), featured: withBooks(page.vibes.data.featured) } },
  };
}
