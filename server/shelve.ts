import { ServiceError } from './fetch.ts';
import { cardsByIds, hardcover, urgently, whoAmI } from './hardcover.ts';
import { noteShelf } from './library.ts';

type Row = Record<string, any>;
export interface Shelving { shelf?: number; /** Null takes the rating away. */ rating?: number | null }

const bad = (message: string) => Object.assign(new Error(message), { statusCode: 400 });
const READ = 3;

export function readShelving(body: { shelf?: unknown; rating?: unknown } | null | undefined): Shelving {
  const out: Shelving = {};
  if (body?.shelf !== undefined) {
    if (!Number.isInteger(body.shelf) || (body.shelf as number) < 1 || (body.shelf as number) > 5) throw bad('Pick a shelf from the list');
    out.shelf = body.shelf as number;
  }
  if (body?.rating !== undefined) {
    const r = body.rating;
    if (r !== null && !(typeof r === 'number' && r >= 0.5 && r <= 5 && Number.isInteger(r * 2))) throw bad('Ratings go from half a star to five');
    out.rating = r as number | null;
  }
  if (!Object.keys(out).length) throw bad('Pick a shelf or a rating');
  return out;
}

/** Only what differs is sent: setting a book to Reading or Read again would start another read on Hardcover. */
export function changes(now: { status_id: number; rating: number | null } | undefined, wish: Shelving): { status_id?: number; rating?: number | null } {
  const shelf = wish.shelf ?? (now ? undefined : READ);
  return {
    ...(shelf !== undefined && shelf !== now?.status_id ? { status_id: shelf } : {}),
    ...(wish.rating !== undefined && wish.rating !== (now?.rating ?? null) ? { rating: wish.rating } : {}),
  };
}

const RESULT = '{ error user_book { status_id rating date_added } }';

/** Puts a book on one of the reader's Hardcover shelves, or rates it. Nothing is ever removed there. */
export const shelve = (id: number, wish: Shelving) => urgently(() => change(id, wish));

async function change(id: number, wish: Shelving): Promise<{ shelf: number; myRating: number | null }> {
  const card = (await cardsByIds([id])).get(id);
  if (!card) throw Object.assign(new Error('Hardcover has no book with that number'), { statusCode: 404 });
  const me = await whoAmI();
  // Asked fresh, because the shelf may have changed on Hardcover since the last sync.
  const { user_books: found } = await hardcover<{ user_books: Row[] }>(
    'query MyCopy($me: Int!, $id: Int!) { user_books(where: {user_id: {_eq: $me}, _or: [{book_id: {_eq: $id}}, {book: {canonical_id: {_eq: $id}}}]}, order_by: {id: asc}, limit: 10) { id book_id status_id rating date_added } }', { me: me.id, id: card.id });
  const row = found.find((r) => r.book_id === card.id) ?? found[0];
  const now = row && { status_id: row.status_id as number, rating: row.rating == null ? null : Number(row.rating) };
  const patch = changes(now, wish);
  let saved: Row = row ?? {};
  if (Object.keys(patch).length) {
    const data = await (row
      ? hardcover<{ done: Row }>(`mutation Shelve($id: Int!, $object: UserBookUpdateInput!) { done: update_user_book(id: $id, object: $object) ${RESULT} }`, { id: row.id, object: patch }, { write: true })
      : hardcover<{ done: Row }>(`mutation Shelve($object: UserBookCreateInput!) { done: insert_user_book(object: $object) ${RESULT} }`, { object: { book_id: card.id, ...patch } }, { write: true }));
    if (data.done?.error) throw new ServiceError(`Hardcover: ${data.done.error}`);
    saved = { ...row, ...patch, ...data.done?.user_book };
  }
  const result = { shelf: saved.status_id as number, myRating: saved.rating == null ? null : Number(saved.rating) };
  noteShelf(card, result.shelf, result.myRating, saved.date_added ?? null);
  return result;
}
