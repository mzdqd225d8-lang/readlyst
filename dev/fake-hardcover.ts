/**
 * A stand-in for Hardcover's API that runs queries against Hardcover's published schema, so a query that
 * uses a field or filter the real API doesn't have fails here too. Every book, reader and review is invented.
 *
 *   HARDCOVER_SCHEMA=path/to/hardcover-docs/schema.graphql node dev/fake-hardcover.ts
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { buildSchema, graphql, GraphQLScalarType } from 'graphql';

type Row = Record<string, any>;
const port = Number(process.env.FAKE_PORT ?? 8790);
const self = process.env.FAKE_PUBLIC ?? `http://localhost:${port}`;

const authors = ['Mara Ellison', 'Tobias Renn', 'Ines Okafor', 'Caleb Thorne', 'Suki Hartmann', 'Dario Velez', 'Wren Castellan', 'Priya Lindqvist', 'Otto Marsh', 'Lena Farrow']
  .map((name, i) => ({ id: i + 1, name, slug: name.toLowerCase().replace(' ', '-') }));
const seriesList = [
  { name: 'The Salt Cartographers', author: 1, genres: ['Fantasy', 'Adventure'], books: ['The Drowned Meridian', 'A Compass of Bone', 'The Last Soundings', 'Tidewrit'] },
  { name: 'Hollow Station', author: 2, genres: ['Science Fiction', 'Mystery'], books: ['Hollow Station', 'The Quiet Airlock', 'Orbit of Glass', 'Station Zero'] },
  { name: 'The Lamplighter Inquests', author: 3, genres: ['Mystery', 'Historical'], books: ['A Wick Burns Low', 'The Tallow Murders', 'Smoke Over Canal Street'] },
  { name: 'Emberwood', author: 7, genres: ['Fantasy', 'Romance'], books: ['Emberwood', 'Ashwood', 'Greenwood Rising'] },
  { name: 'Low Gravity', author: 6, genres: ['Science Fiction', 'Humor'], books: ['Terminal Drift', 'Soft Landing', 'Escape Velocity Blues'] },
  { name: 'The Winter Parliament', author: 5, genres: ['Fantasy', 'Politics'], books: ['Rooks in Session', 'The Owl Dissents', 'A Murder of Ministers'] },
];
const singles: [string, number, string[]][] = [
  ['What the Orchard Kept', 8, ['Literary Fiction']], ['Small Hours at the Marigold', 10, ['Romance']], ['The Cartilage Museum', 4, ['Horror']],
  ['Everything We Buried in June', 8, ['Literary Fiction']], ['Nine Ways to Leave a Harbour', 10, ['Literary Fiction']], ['The Beekeeper’s Arithmetic', 9, ['Historical']],
  ['Paper Weather', 5, ['Fantasy']], ['Static Bloom', 2, ['Science Fiction']], ['The House with Nine Clocks', 4, ['Horror', 'Mystery']], ['Copper Saints', 3, ['Historical']],
  ['A Field Guide to Leaving', 8, ['Literary Fiction']], ['Night Bus to Verity', 6, ['Science Fiction']], ['The Glassblower’s Daughter', 9, ['Historical', 'Romance']],
  ['Undertow', 4, ['Thriller']], ['The Moth Collector', 3, ['Mystery']], ['Lantern Weather', 7, ['Fantasy']], ['The Understudy', 10, ['Romance']], ['Saltmarsh', 9, ['Literary Fiction']],
];
const palette = [['#1f4e5f', '#f2b880'], ['#7a2e3a', '#f6d6ad'], ['#233d2c', '#e6c85c'], ['#3a2c5a', '#f29ca3'], ['#c4572f', '#fbe3c0'], ['#14213d', '#fca311'], ['#5b7b7a', '#fef6e4'], ['#2d2a32', '#ddd92a'], ['#8c5e58', '#f4e9da'], ['#0b6e6e', '#ffd9c0']];
const ahead = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);

const books: Row[] = [];
const bookSeries: Row[] = [];
function addBook(title: string, authorId: number, genres: string[], date: string, extra: Row = {}): Row {
  const id = 100 + books.length;
  const author = authors[authorId - 1]!;
  const readers = 40 + ((id * 7919) % 9000);
  const book: Row = {
    id, slug: title.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, ''), title, subtitle: null, compilation: false, canonical_id: null, headline: null,
    description: `<p>When a letter arrives with no sender, everything ${author.name.split(' ')[0]}’s heroine believed about her family comes undone. What starts as a search for one missing name turns into a journey across a country that has forgotten how to tell the truth.</p><p>${title} is a story about inheritance, stubborn hope and the maps we draw to find our way home.</p>`,
    release_date: date, release_year: Number(date.slice(0, 4)), pages: 240 + (id % 9) * 37, audio_seconds: 28000 + (id % 11) * 1900,
    rating: 3.4 + ((id * 13) % 14) / 10, ratings_count: Math.floor(readers / 3), reviews_count: 5, users_count: readers, users_read_count: Math.floor(readers / 2),
    ratings_distribution: [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5].map((r) => ({ rating: r, count: Math.round((readers / 12) * r * r * 0.12) })),
    default_ebook_edition_id: id * 10, default_audio_edition_id: id * 10 + 1, cached_image: { url: `${self}/covers/${id}.svg`, color: palette[id % 10]![0], width: 400, height: 600 },
    cached_contributors: [{ author: { ...author, image: null }, contribution: null }], contributions: [{ author_id: authorId, author }],
    cached_tags: {
      Genre: genres.map((tag, i) => ({ tag, tagSlug: tag.toLowerCase(), category: 'Genre', count: 40 - i * 9, spoilerRatio: 0 })),
      Mood: ['reflective', 'mysterious', 'hopeful'].map((tag, i) => ({ tag, category: 'Mood', count: 12 - i, spoilerRatio: 0 })),
      'Content Warning': id % 5 === 0 ? [] : [{ tag: 'Grief', count: 9, spoilerRatio: 0 }, { tag: 'Violence', count: 6, spoilerRatio: 0.1 }, { tag: 'Death of parent', count: 4, spoilerRatio: 0.8 }],
    },
    book_series: [], featured_book_series: null, _genres: genres, ...extra,
  };
  books.push(book);
  return book;
}
const series: Row[] = seriesList.map((s, i) => {
  const row: Row = { id: 500 + i, name: s.name, slug: s.name.toLowerCase().replaceAll(' ', '-'), description: `The ${s.name} books follow one crew through a changing world.`, is_completed: i % 2 === 0, primary_books_count: s.books.length, author: authors[s.author - 1], book_series: [] };
  s.books.forEach((title, n) => {
    const last = n === s.books.length - 1;
    const book = addBook(title, s.author, s.genres, last && i !== 4 ? ahead(20 + i * 24) : `${2014 + n + i}-0${1 + (i % 8)}-14`);
    const link = { id: bookSeries.length + 1, position: n + 1, featured: true, compilation: false, series_id: row.id, book_id: book.id, series: row, book };
    bookSeries.push(link);
    row.book_series.push(link);
    book.book_series.push(link);
    book.featured_book_series = link;
  });
  return row;
});
singles.forEach(([title, author, genres], i) => addBook(title, author, genres, i >= 15 ? ahead(12 + (i - 15) * 33) : `${2009 + i}-05-0${1 + (i % 9)}`));
for (const book of books) {
  const near = books.filter((b) => b !== book).map((b) => ({ b, s: b._genres.filter((g: string) => book._genres.includes(g)).length * 3 + (b.cached_contributors[0].author.id === book.cached_contributors[0].author.id ? 2 : 0) + ((b.id * book.id) % 10) / 10 }));
  book.cached_similar_book_ids = near.sort((x, y) => y.s - x.s).slice(0, 24).map(({ b }) => b.id);
}
authors.push({ id: 11, name: 'Mary Shelley', slug: 'mary-shelley' });
addBook('Frankenstein', 11, ['Horror'], '1818-01-01');
// A duplicate that was merged into the real entry, an empty one nobody has merged yet, and a series read to the end.
const real = books.find((b) => b.title === 'The Moth Collector')!;
const empty = { description: null, cached_image: {}, users_count: 1, ratings_count: 0, rating: null, book_series: [], featured_book_series: null, cached_similar_book_ids: [] };
addBook('The Moth Collector', 3, [], '2023-05-01', { ...empty, slug: 'the-moth-collector-1', canonical_id: real.id, canonical: real, book_status_id: 4 });
addBook('Copper Saints', 3, [], '2018-05-01', { ...empty, slug: 'copper-saints-1' });
const find = (title: string) => books.find((b) => b.title === title)!;
const me = { id: 7, username: 'demo-reader', name: 'Demo Reader' };
const readers = ['fernweh', 'pagesandtea', 'nightshelf', 'ottoreads', 'quietstacks'].map((username, i) => ({ id: 20 + i, username, name: null, cached_image: {} }));
const shelf: [string, number, number | null][] = [
  ['The Drowned Meridian', 3, 5], ['A Compass of Bone', 3, 4.5], ['The Last Soundings', 1, null], ['Hollow Station', 3, 4], ['The Quiet Airlock', 2, null], ['What the Orchard Kept', 3, 4.5],
  ['The Cartilage Museum', 5, 2], ['Paper Weather', 1, null], ['Copper Saints', 1, null], ['Undertow', 3, 3], ['Nine Ways to Leave a Harbour', 1, null], ['Static Bloom', 1, null],
  ['Terminal Drift', 3, 4], ['Soft Landing', 3, 4], ['Escape Velocity Blues', 3, 5],
];
const userBooks: Row[] = (process.env.FAKE_EMPTY ? [] : shelf).map(([title, status_id, rating], i) => ({ id: i + 1, user_id: me.id, user: me, book_id: find(title).id, book: find(title), status_id, rating, date_added: `2026-${String(1 + (i % 12)).padStart(2, '0')}-11`, has_review: false, privacy_setting_id: 1, likes_count: 0 }));
const words = [
  'I read the last hundred pages in one sitting and then went straight back to the first chapter. The way the two timelines fold into each other is the best thing I’ve seen all year.',
  'Slow to start, but the middle third is wonderful.\n\nThe side characters carry it, and the setting feels lived in rather than built for the plot.',
  'Lovely sentences, thin ending. I still think about the scene at the harbour.',
  'The narrator turns out to be the brother all along, which I did not see coming at all.',
];
for (const book of books) words.forEach((text, i) => userBooks.push({
  id: book.id * 10 + i, user_id: readers[i]!.id, user: readers[i], book_id: book.id, book, status_id: 3, rating: [5, 4, 3.5, 4][i], date_added: '2026-02-01', has_review: true,
  review: `<p>${text}</p>`, review_raw: text, review_has_spoilers: i === 3, likes_count: 48 - i * 13, reviewed_at: '2026-03-04T10:00:00', privacy_setting_id: 1,
}));
const byGenre = (genre: string) => books.filter((b) => b._genres.includes(genre) || b.id % 6 === 0).map((b) => b.id);
const vibes: Row[] = [
  { id: 1, title: 'Top Picks', slug: 'top-picks', description: null, vibe_type: 3, user: me, user_id: me.id, cached_book_ids: byGenre('Fantasy') },
  { id: 2, title: 'Because you read Hollow Station', slug: 'because', description: null, vibe_type: 2, user: me, user_id: me.id, cached_book_ids: byGenre('Science Fiction') },
  { id: 3, title: 'Foggy harbours', slug: 'foggy-harbours', description: 'Slow, salt-stained books with a secret in the cellar.', vibe_type: 0, user: me, user_id: me.id, cached_book_ids: byGenre('Mystery') },
  { id: 4, title: 'One-sitting reads', slug: 'one-sitting', description: 'Short, sharp and done by midnight.', vibe_type: 0, user: readers[0], user_id: 20, featured: true, privacy_setting_id: 1, featured_at: '2026-11-01', cached_book_ids: byGenre('Literary Fiction') },
].map((v) => ({ featured: false, featured_at: null, privacy_setting_id: 3, updated_at: '2026-12-01', ...v }));

const lists: Row[] = ([
  [1, me, 'Rainy weekend', 'Short books with a storm in them.', false, ['Paper Weather', 'Undertow', 'Lantern Weather', 'Static Bloom', 'Emberwood', 'The Moth Collector']],
  [2, me, 'Best of the decade', null, true, ['The Drowned Meridian', 'Hollow Station', 'What the Orchard Kept', 'Emberwood', 'A Wick Burns Low', 'Terminal Drift', 'Copper Saints', 'Rooks in Session', 'Saltmarsh']],
  [3, me, 'Nothing yet', null, false, []],
  [4, readers[0], 'Harbours and lighthouses', 'Everything I could find that smells of salt.', false, ['Nine Ways to Leave a Harbour', 'The Drowned Meridian', 'Tidewrit', 'The Last Soundings', 'Saltmarsh']],
  [5, readers[2], 'Hugo-ish', 'Science fiction that deserved a prize.', true, ['Orbit of Glass', 'Station Zero', 'Night Bus to Verity', 'Soft Landing']],
] as [number, Row, string, string | null, boolean, string[]][]).map(([id, user, name, description, ranked, titles]) => ({
  id, user, user_id: user.id, name, slug: name.toLowerCase().replace(/[^a-z]+/g, '-'), description, ranked, books_count: titles.length, public: id !== 1, updated_at: `2026-12-0${id}`,
  list_books: titles.map((title, i) => ({ id: id * 100 + i, list_id: id, position: ranked ? i + 1 : null, book: find(title), book_id: find(title).id })),
}));
const followedLists: Row[] = [4, 5].map((id) => ({ id, user_id: me.id, list_id: id, list: lists.find((l) => l.id === id), created_at: `2026-11-0${id}` }));

// ---- a small reading of Hasura's filters ----
const cmp = (a: any, b: any) => (typeof a === 'string' && typeof b === 'string' ? a.localeCompare(b) : Number(a) - Number(b));
function matches(row: any, where: Row | undefined): boolean {
  return Object.entries(where ?? {}).every(([key, cond]) => {
    if (key === '_and') return cond.every((c: Row) => matches(row, c));
    if (key === '_or') return cond.some((c: Row) => matches(row, c));
    if (key === '_not') return !matches(row, cond);
    const value = row?.[key];
    if (Object.keys(cond).some((k) => k.startsWith('_') && !['_and', '_or', '_not'].includes(k))) {
      return Object.entries(cond as Row).every(([op, want]) => {
        if (op === '_is_null') return (value == null) === want;
        if (value == null) return false;
        if (op === '_eq') return value === want;
        if (op === '_neq') return value !== want;
        if (op === '_in') return want.includes(value);
        const d = cmp(value, want);
        if (op === '_gt') return d > 0; if (op === '_gte') return d >= 0; if (op === '_lt') return d < 0; if (op === '_lte') return d <= 0;
        throw new Error(`fake: no ${op}`);
      });
    }
    return Array.isArray(value) ? value.some((v) => matches(v, cond)) : value != null && matches(value, cond);
  });
}
function select(rows: Row[], args: Row): Row[] {
  let out = rows.filter((r) => matches(r, args.where));
  for (const order of [args.order_by ?? []].flat().reverse()) {
    for (const [key, dir] of Object.entries(order)) {
      const nested = typeof dir === 'object';
      const [field, way] = nested ? Object.entries(dir as Row)[0]! : [key, dir as string];
      const read = (r: Row) => (nested ? r[key]?.[field] : r[field]);
      out = out.toSorted((a, b) => (read(a) == null ? 1 : read(b) == null ? -1 : cmp(read(a), read(b)) * (String(way).startsWith('desc') ? -1 : 1)));
    }
  }
  return out.slice(args.offset ?? 0, (args.offset ?? 0) + Math.min(args.limit ?? 1000, 1000));
}

/** Changes to the demo reader's shelves, kept until this stops. */
const change = (row: Row, object: Row) => { Object.assign(row, object); return { id: row.id, error: null, user_book: row }; };
const insertBook = ({ object }: Row) => {
  const row: Row = { id: 1e6 + userBooks.length, user_id: me.id, user: me, book: books.find((b) => b.id === object.book_id), rating: null, date_added: ahead(0), has_review: false, privacy_setting_id: 1, likes_count: 0 };
  userBooks.push(row);
  return change(row, object);
};
const schema = buildSchema(readFileSync(process.env.HARDCOVER_SCHEMA!, 'utf8'), { assumeValidSDL: true });
const listArgs = (rows: Row[]) => (args: Row) => select(rows, args);
const root: Row = {
  insert_user_book: insertBook, update_user_book: ({ id, object }: Row) => change(userBooks.find((b) => b.id === id)!, object),
  me: () => [me], books: listArgs(books), user_books: listArgs(userBooks), vibes: listArgs(vibes), lists: listArgs(lists), followed_lists: listArgs(followedLists), list_books: listArgs(lists.flatMap((l) => l.list_books)), series: listArgs(series), book_series: listArgs(bookSeries),
  editions: () => [], books_by_pk: ({ id }: Row) => books.find((b) => b.id === id) ?? null, series_by_pk: ({ id }: Row) => series.find((s) => s.id === id) ?? null,
  books_trending: ({ limit, duration }: Row) => ({ ids: books.filter((b) => b.users_count > 40 && b.release_date < ahead(0)).toSorted((a, b) => (duration === 'all' ? b.users_count - a.users_count : b.id * 31 % 17 - a.id * 31 % 17)).slice(0, limit).map((b) => b.id), error: null }),
  search: ({ query, per_page, fields }: Row) => {
    if (fields === 'genres') return { ids: books.filter((b) => b._genres.includes(query)).map((b) => b.id), error: null };
    const need = query.toLowerCase().split(/\s+/);
    const hits = books.filter((b) => need.every((w: string) => `${b.title} ${b.cached_contributors[0].author.name}`.toLowerCase().includes(w))).slice(0, per_page);
    return { ids: hits.map((h) => h.id), error: null, results: { found: hits.length, hits: hits.map((h) => ({ document: { id: String(h.id), title: h.title, users_count: h.users_count, author_names: [h.cached_contributors[0].author.name] } })) } };
  },
};
for (const type of Object.values(schema.getTypeMap())) if (type instanceof GraphQLScalarType && !['Int', 'Float', 'String', 'Boolean', 'ID'].includes(type.name)) type.serialize = (v) => v;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
export function coverSvg(book: Row): string {
  const [bg, fg] = palette[book.id % 10]!;
  const lines = book.title.split(' ').reduce((acc: string[], w: string) => { const last = acc.at(-1); if (last && `${last} ${w}`.length <= 11) acc[acc.length - 1] = `${last} ${w}`; else acc.push(w); return acc; }, []);
  const r = (n: number) => ((book.id * 97 * (n + 3)) % 100) / 100;
  const art = [
    Array.from({ length: 7 }, (_, i) => `<circle cx="${200 + (r(1) - .5) * 160}" cy="190" r="${30 + i * 26}" fill="none" stroke="${fg}" stroke-width="7" opacity="${1 - i * .12}"/>`).join(''),
    Array.from({ length: 9 }, (_, i) => `<path d="M0 ${70 + i * 30} q100 ${-60 * r(i)} 200 0 t200 0" stroke="${fg}" stroke-width="8" fill="none" opacity="${.35 + i * .07}"/>`).join(''),
    `<circle cx="${110 + r(2) * 180}" cy="130" r="72" fill="${fg}"/><path d="M0 330 L130 ${170 + r(4) * 60} L230 300 L320 ${190 + r(5) * 50} L400 320 V360 H0z" fill="#0006"/>`,
    Array.from({ length: 6 }, (_, i) => `<rect x="${40 + i * 55}" y="${70 + r(i) * 130}" width="36" height="${100 + r(i + 5) * 130}" fill="${fg}" opacity="${.4 + r(i + 2) * .6}"/>`).join(''),
  ][book.id % 4];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 600"><rect width="400" height="600" fill="${bg}"/>${art}<g fill="${fg}" font-family="Georgia,serif" font-weight="700" font-size="52">${lines.map((l: string, i: number) => `<text x="34" y="${548 - (lines.length - i) * 54}">${esc(l)}</text>`).join('')}</g><text x="36" y="560" fill="${fg}" font-family="Helvetica,Arial" font-size="23">${book.cached_contributors[0].author.name}</text></svg>`;
}

createServer(async (req, res) => {
  const cover = req.url?.match(/^\/covers\/(\d+)\.svg/);
  if (cover) { res.setHeader('content-type', 'image/svg+xml'); res.end(coverSvg(books.find((b) => b.id === Number(cover[1]))!)); return; }
  let body = '';
  for await (const chunk of req) body += chunk;
  res.setHeader('content-type', 'application/json');
  const readOnly = req.headers.authorization === 'Bearer demo-read-token';
  /** A token made before Readlyst asked for lists. */
  const noLists = req.headers.authorization === 'Bearer demo-old-token';
  if (!readOnly && !noLists && req.headers.authorization !== 'Bearer demo-token') { res.statusCode = 401; res.end('{"error":"invalid_token"}'); return; }
  const { query, variables } = JSON.parse(body);
  if (readOnly && query.startsWith('mutation')) { res.statusCode = 403; res.end('{"error":"insufficient_scope","scope":"write:library"}'); return; }
  if (noLists && /\blists\b|list_books/.test(query)) { res.statusCode = 403; res.end('{"error":"insufficient_scope","scope":"read:lists"}'); return; }
  if (process.env.FAKE_LOG) console.log(/query (\w+)/.exec(query)?.[1]);
  const out = await graphql({ schema, source: query, variableValues: variables, rootValue: root, fieldResolver: (src, args, _ctx, info) => {
    const value = src?.[info.fieldName];
    if (typeof value === 'function') return value(args);
    if (Array.isArray(value) && (args.where || args.order_by || args.limit)) return select(value, args);
    return value;
  } });
  if (out.errors) console.error(out.errors.map((e) => e.message).join('\n'));
  res.end(JSON.stringify(out));
}).listen(port, '0.0.0.0', () => console.log(`Stand-in Hardcover on ${port}`));
