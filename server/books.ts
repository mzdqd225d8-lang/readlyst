import { orbitDetail } from './bookorbit.ts';
import { CARD, cardsByIds, hardcover, idList, safeUrl, tagsIn, toCard } from './hardcover.ts';
import { decorate, orbitBooks, orbitCard, searchDocuments } from './library.ts';
import { ServiceError } from './fetch.ts';
import { follows } from './follows.ts';
import { isMain } from './tracker.ts';
import type { Card, ShelfCard } from './types.ts';

type Row = Record<string, any>;
const HOUR = 36e5;

export function plainText(html: unknown): string {
  return String(html ?? '')
    .replace(/<\s*br\s*\/?>/gi, '\n').replace(/<\/\s*(p|div|li|h\d|blockquote)\s*>/gi, '\n\n').replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export async function bookDetail(id: number) {
  const { books_by_pk: row } = await hardcover<{ books_by_pk: Row | null }>(
    `query Book($id: Int!) { books_by_pk(id: $id) {
      ${CARD} description headline pages audio_seconds reviews_count users_read_count ratings_distribution cached_tags canonical_id
      book_series(order_by: {featured: desc}) { position series { id name primary_books_count } }
    } }`, { id }, { ttlMs: 6 * HOUR });
  if (!row) throw Object.assign(new ServiceError('Hardcover has no book with that number'), { statusCode: 404 });
  if (row.canonical_id && row.canonical_id !== id) return { redirect: row.canonical_id as number };
  const [card] = decorate([toCard(row)]);
  const tags = (name: string, max: number) => tagsIn(row.cached_tags, name).slice(0, max);
  return {
    ...card!,
    description: plainText(row.description) || row.headline || null,
    pages: row.pages ?? null, audioSeconds: row.audio_seconds ?? null,
    reviewsCount: row.reviews_count ?? 0, readCount: row.users_read_count ?? 0,
    distribution: distribution(row.ratings_distribution),
    genres: tags('Genre', 8), moods: tags('Mood', 6), warnings: tags('Content Warning', 14),
    allSeries: (row.book_series ?? []).filter((s: Row) => s.series).map((s: Row) => ({ id: s.series.id, name: s.series.name, position: s.position, count: s.series.primary_books_count })),
    hardcoverUrl: `https://hardcover.app/books/${encodeURIComponent(card!.slug)}`,
  };
}

function distribution(value: unknown): { stars: number; count: number }[] {
  const rows: [number, number][] = Array.isArray(value)
    ? value.map((v: Row) => [Number(v.rating), Number(v.count)])
    : Object.entries((value ?? {}) as Row).map(([k, v]) => [Number(k), Number(v)]);
  const buckets = [5, 4, 3, 2, 1].map((stars) => ({ stars, count: 0 }));
  for (const [rating, count] of rows) {
    if (!(rating > 0) || !Number.isFinite(count)) continue;
    // Half stars count towards the star they complete, so 4.5 sits with 5.
    const bucket = buckets.find((b) => b.stars === Math.min(5, Math.ceil(rating)));
    if (bucket) bucket.count += count;
  }
  return buckets;
}

export async function bookReviews(id: number) {
  const data = await hardcover<{ user_books: Row[] }>(
    `query Reviews($id: Int!) {
      user_books(where: {book_id: {_eq: $id}, has_review: {_eq: true}, privacy_setting_id: {_eq: 1}}, order_by: [{likes_count: desc}, {id: desc}], limit: 8) {
        id rating review review_raw review_has_spoilers likes_count reviewed_at user { name username cached_image }
      }
    }`, { id }, { ttlMs: 12 * HOUR });
  return data.user_books.map((r) => ({
    id: r.id, rating: r.rating == null ? null : Number(r.rating), text: plainText(r.review_raw || r.review), spoilers: Boolean(r.review_has_spoilers),
    likes: r.likes_count ?? 0, at: r.reviewed_at ?? null,
    by: r.user?.name || r.user?.username || 'A reader', avatar: safeUrl(r.user?.cached_image?.url),
    url: r.user?.username ? `https://hardcover.app/@${encodeURIComponent(r.user.username)}` : null,
  })).filter((r) => r.text);
}

export async function similarBooks(id: number): Promise<ShelfCard[]> {
  const data = await hardcover<{ books_by_pk: Row | null }>(
    'query Similar($id: Int!) { books_by_pk(id: $id) { cached_similar_book_ids } }', { id }, { ttlMs: 24 * HOUR });
  const ids = idList(data.books_by_pk?.cached_similar_book_ids).filter((x) => x !== id).slice(0, 18);
  const cards = await cardsByIds(ids);
  return decorate(ids.flatMap((x) => cards.get(x) ?? []));
}

export async function seriesDetail(id: number) {
  const { series_by_pk: row } = await hardcover<{ series_by_pk: Row | null }>(
    `query Series($id: Int!) { series_by_pk(id: $id) {
      id name slug description is_completed primary_books_count author { name }
      book_series(where: {book: {canonical_id: {_is_null: true}}}, order_by: {position: asc_nulls_last}, limit: 300) { position book { ${CARD} } }
    } }`, { id }, { ttlMs: 12 * HOUR });
  if (!row) throw Object.assign(new ServiceError('Hardcover has no series with that number'), { statusCode: 404 });
  const cards = onePerPosition(row.book_series, { id: row.id, name: row.name });
  return {
    id: row.id, name: row.name, author: row.author?.name ?? null, description: plainText(row.description) || null,
    completed: row.is_completed as boolean | null, primaryCount: row.primary_books_count as number | null,
    hardcoverUrl: `https://hardcover.app/series/${encodeURIComponent(row.slug)}`,
    following: follows().get(id)?.kinds ?? null,
    main: decorate(cards.filter(isMain)),
    extras: decorate(cards.filter((c) => !isMain(c))),
  };
}

/** Translations and duplicates share a position, so the most widely shelved book stands for it. */
export function onePerPosition(rows: Row[], series: { id: number; name: string }): Card[] {
  const best = new Map<string, Card>();
  for (const row of rows ?? []) {
    if (!row.book) continue;
    const card: Card = { ...toCard(row.book), series: { ...series, position: row.position ?? null } };
    const key = row.position == null || card.compilation ? `x${card.id}` : `p${row.position}`;
    const held = best.get(key);
    if (!held || held.readers < card.readers) best.set(key, card);
  }
  return [...best.values()].sort((a, b) => (a.series!.position ?? 1e9) - (b.series!.position ?? 1e9));
}

export async function searchBooks(text: string): Promise<ShelfCard[]> {
  if (text.trim().length < 2) return [];
  const ids = (await searchDocuments(text.trim(), 30)).map((d) => Number(d.id)).filter(Number.isInteger);
  const cards = await cardsByIds(ids);
  // Merged duplicates all lead to one entry, which should be listed once.
  return decorate([...new Map(ids.flatMap((id) => cards.get(id) ?? []).map((c) => [c.id, c])).values()]);
}

/** For BookOrbit books Hardcover doesn't know: whatever BookOrbit itself has on them. */
export async function orbitOnly(id: number) {
  const book = orbitBooks().find((b) => b.id === id);
  if (!book) throw Object.assign(new ServiceError('That book is no longer in BookOrbit'), { statusCode: 404 });
  const detail = await orbitDetail(id).catch(() => ({}) as Row);
  return { ...orbitCard(book), description: plainText(detail.description) || null, pages: detail.pageCount ?? null, genres: book.genres };
}
