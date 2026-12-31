import { CARD, currentCard, hardcover, urgently, whoAmI } from './hardcover.ts';
import { decorate } from './library.ts';
import { plainText } from './books.ts';
import type { Card, ShelfCard } from './types.ts';

type Row = Record<string, any>;
const HOUR = 36e5;
const LIST = 'id name slug description books_count ranked user { id username }';
/** The order its owner gave it, then the order the books were added in. */
const ORDER = 'order_by: [{position: asc_nulls_last}, {id: asc}]';

export interface ListCard {
  id: number; name: string; description: string | null; count: number; ranked: boolean;
  /** Whose list it is, when it isn't the reader's own. */
  by: string | null; url: string | null; covers: Pick<Card, 'id' | 'title' | 'authors' | 'cover' | 'color'>[];
}
export interface ListedBook extends ShelfCard { place: number }

const toList = (row: Row, me: number): ListCard => ({
  id: row.id, name: row.name || 'Untitled list', description: row.description ? plainText(row.description) || null : null, count: row.books_count ?? 0, ranked: Boolean(row.ranked),
  by: row.user?.id === me ? null : row.user?.username ?? null,
  url: row.user?.username && row.slug ? `https://hardcover.app/@${encodeURIComponent(row.user.username)}/lists/${encodeURIComponent(row.slug)}` : null,
  covers: (row.list_books ?? []).filter((x: Row) => x.book).map((x: Row) => { const { id, title, authors, cover, color } = currentCard(x.book); return { id, title, authors, cover, color }; }),
});

/** The reader's own Hardcover lists, and other people's that they follow. */
export async function readerLists(): Promise<{ mine: ListCard[]; followed: ListCard[] }> {
  const me = await whoAmI();
  const data = await urgently(() => hardcover<{ mine: Row[]; followed: Row[] }>(
    `query Lists($me: Int!) {
      mine: lists(where: {user_id: {_eq: $me}}, order_by: {updated_at: desc}, limit: 100) { ${LIST} list_books(${ORDER}, limit: 5) { book { ${CARD} canonical { ${CARD} } } } }
      followed: followed_lists(where: {user_id: {_eq: $me}}, order_by: {created_at: desc}, limit: 100) { list { ${LIST} list_books(${ORDER}, limit: 5) { book { ${CARD} canonical { ${CARD} } } } } }
    }`, { me: me.id }, { ttlMs: HOUR }));
  return { mine: data.mine.map((r) => toList(r, me.id)), followed: data.followed.filter((r) => r.list && r.list.user?.id !== me.id).map((r) => toList(r.list, me.id)) };
}

const MOST = 2000;
export async function listDetail(id: number): Promise<ListCard & { books: ListedBook[] }> {
  const me = await whoAmI();
  const page = (offset: number) => urgently(() => hardcover<{ lists?: Row[]; list_books: Row[] }>(
    `query ListBooks($id: Int!, $offset: Int!) {
      lists(where: {id: {_eq: $id}}, limit: 1) { ${LIST} }
      list_books(where: {list_id: {_eq: $id}}, ${ORDER}, limit: 250, offset: $offset) { position book { ${CARD} canonical { ${CARD} } } }
    }`, { id, offset }, { ttlMs: HOUR }));
  const first = await page(0);
  const list = first.lists?.[0];
  if (!list) throw Object.assign(new Error('That list doesn’t exist, or its owner keeps it private'), { statusCode: 404 });
  const rows = first.list_books;
  for (let got = rows.length; got === 250 && rows.length < MOST;) { const next = (await page(rows.length)).list_books; rows.push(...next); got = next.length; }
  // A merged duplicate and the real entry can both be on it, and are one book.
  const books = new Map<number, Card>();
  for (const row of rows) if (row.book) { const card = currentCard(row.book); if (!books.has(card.id)) books.set(card.id, card); }
  return { ...toList(list, me.id), books: decorate([...books.values()]).map((b, i) => ({ ...b, place: i + 1 })) };
}
