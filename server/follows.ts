import { db } from './db.ts';
import type { Card, Kind } from './types.ts';

export interface Follow { id: number; name: string; kinds: Kind[]; /** Positions in the series that have been dealt with. */ known: number[]; since: string }
type Row = Record<string, any>;

export const follows = (): Map<number, Follow> => new Map((db.prepare('SELECT * FROM follows').all() as Row[])
  .map((r) => [r.series_id, { id: r.series_id, name: r.name, kinds: JSON.parse(r.kinds), known: JSON.parse(r.known), since: r.since }]));
export const saveFollow = (f: Follow) => { db.prepare('INSERT OR REPLACE INTO follows (series_id, name, kinds, known, since) VALUES (?, ?, ?, ?, ?)').run(f.id, f.name, JSON.stringify(f.kinds), JSON.stringify(f.known), f.since); };
export const dropFollow = (id: number) => { db.prepare('DELETE FROM follows WHERE series_id = ?').run(id); };

type Dated = Pick<Card, 'releaseDate' | 'year' | 'series'>;
const at = (b: Dated) => b.series?.position ?? 0;

/** The books that are out when following starts. One with only this year as its date may still be coming. */
export const knownAtStart = (books: Dated[], today: string): number[] =>
  books.filter((b) => (b.releaseDate ? b.releaseDate <= today : b.year != null && b.year < Number(today.slice(0, 4)))).map(at);

/**
 * Splits books nobody has dealt with into new releases, and old ones that Hardcover only listed later.
 * Books go by their place in the series, since Hardcover may swap one entry of a book for another.
 */
export function arrivals<T extends Dated>(follow: Pick<Follow, 'known' | 'since'>, books: T[], today: string): { fresh: T[]; old: number[] } {
  const start = new Date(new Date(`${follow.since}T12:00:00Z`).getTime() - 30 * 864e5).toISOString().slice(0, 10);
  const out = books.filter((b) => b.releaseDate && b.releaseDate <= today && !follow.known.includes(at(b)));
  return { fresh: out.filter((b) => b.releaseDate! >= start), old: out.filter((b) => b.releaseDate! < start).map(at) };
}
