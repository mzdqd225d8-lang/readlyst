import { onePerPosition } from './books.ts';
import { cacheGet, cacheSet } from './db.ts';
import { CARD, cardsByIds, hardcover } from './hardcover.ts';
import { decorate, hardcoverShelf, orbitBooks } from './library.ts';
import { follows } from './follows.ts';
import { isOut } from './match.ts';
import type { Card, Kind, ShelfCard } from './types.ts';

type Row = Record<string, any>;
interface Listed { id: number; name: string; author: string | null; completed: boolean; books: Card[] }
export interface TrackedSeries extends Omit<Listed, 'books'> {
  /** Numbered books that are out, and those announced or due. */
  out: ShelfCard[]; coming: ShelfCard[];
  /** Every released book is on your Hardcover "Read" shelf. */
  allRead: boolean;
  /** The formats new books are requested in, when it is followed. */
  following: Kind[] | null;
}

const HOUR = 36e5;
const READ = 3;

export const isMain = (card: Card) => Number.isInteger(card.series?.position) && card.series!.position! > 0 && !card.compilation;

export async function listSeries(ids: number[]): Promise<Listed[]> {
  const held = new Map<number, Listed>();
  for (const id of ids) { const hit = cacheGet<Listed>(`series:${id}`); if (hit) held.set(id, hit); }
  const wanted = ids.filter((id) => !held.has(id));
  const groups = Array.from({ length: Math.ceil(wanted.length / 25) }, (_, i) => wanted.slice(i * 25, (i + 1) * 25));
  await Promise.all(groups.map(async (group) => {
    try {
      const data = await hardcover<{ series: Row[] }>(
        `query Track($ids: [Int!]!) { series(where: {id: {_in: $ids}}, limit: 25) {
          id name is_completed author { name }
          book_series(where: {position: {_gte: 1}, book: {canonical_id: {_is_null: true}, compilation: {_eq: false}}}, order_by: {position: asc}, limit: 250) { position book { ${CARD} } }
        } }`, { ids: group });
      for (const row of data.series) {
        const books = onePerPosition(row.book_series, { id: row.id, name: row.name }).filter(isMain);
        const listed: Listed = { id: row.id, name: row.name, author: row.author?.name ?? books[0]?.authors[0] ?? null, completed: Boolean(row.is_completed), books };
        cacheSet(`series:${row.id}`, listed, 24 * HOUR);
        held.set(row.id, listed);
      }
    } catch (err) {
      // Yesterday's list beats none while Hardcover is out of reach.
      for (const id of group) { const old = cacheGet<Listed>(`series:${id}`, true); if (old) held.set(id, old); }
      if (!group.some((id) => held.has(id))) throw err;
    }
  }));
  return ids.flatMap((id) => held.get(id) ?? []);
}

export async function trackSeries() {
  const shelf = hardcoverShelf();
  const mine = orbitBooks();
  const have = new Set<number>();
  const read = new Set<number>();
  for (const { card, shelf: on } of shelf.values()) if (on === READ && card.series) read.add(card.series.id);
  const ids = [...new Set(mine.flatMap((b) => b.hardcoverId ?? []))];
  const cards = await cardsByIds(ids.filter((id) => !shelf.has(id)));
  for (const id of ids) { const s = (shelf.get(id)?.card ?? cards.get(id))?.series; if (s) have.add(s.id); }

  const followed = follows();
  const listed = await listSeries([...new Set([...have, ...read, ...followed.keys()])]);
  const series = listed.flatMap((s): TrackedSeries[] => {
    const books = decorate(s.books);
    const out = books.filter((b) => isOut(b));
    const coming = books.filter((b) => !isOut(b));
    const allRead = out.length > 0 && out.every((b) => b.shelf === READ);
    const following = followed.get(s.id)?.kinds ?? null;
    if (!following && (books.length < 2 || (!have.has(s.id) && !allRead))) return [];
    return [{ id: s.id, name: s.name, author: s.author, completed: s.completed, out, coming, allRead, following }];
  });
  series.sort((a, b) => a.name.replace(/^(the|a|an)\s+/i, '').localeCompare(b.name.replace(/^(the|a|an)\s+/i, ''), undefined, { sensitivity: 'base', numeric: true }));
  return { series, unmatched: mine.filter((b) => !b.hardcoverId).length };
}
