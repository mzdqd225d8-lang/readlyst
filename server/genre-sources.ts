import { orbitProviders, orbitSearch } from './bookorbit.ts';
import { callJson, ServiceError } from './fetch.ts';
import { titleCase, type Found, type Lists } from './genre-rules.ts';
import { hardcover, safeUrl, tagsIn } from './hardcover.ts';
import { normalize, titleForms, tokens } from './match.ts';

type Row = Record<string, any>;
export interface Match { source: string; title: string; url: string | null }
/** Genres and tropes carry how strongly the source leans on them, so several sources can be weighed. */
export interface Answer { match: Match; genres: Map<string, number>; tropes: Map<string, number>; warnings: Set<string>; unknown: Set<string> }
export interface Wanted { id: number; title: string; authors: string[] }

const answer = (match: Match): Answer => ({ match, genres: new Map(), tropes: new Map(), warnings: new Set(), unknown: new Set() });
const raise = (map: Map<string, number>, name: string, weight: number) => map.set(name, Math.max(map.get(name) ?? 0, weight));

/** Files a name that could be a genre, a trope or a warning. */
function file(to: Answer, lists: Lists, name: string, weight: number) {
  const genres = lists.genres.findAll(name);
  for (const genre of genres) raise(to.genres, genre, weight);
  const trope = lists.tropes.find(name);
  if (trope) raise(to.tropes, trope, weight);
  if (genres.length || trope) return;
  const warning = lists.warnings.find(name);
  if (warning) to.warnings.add(warning);
  else if (!lists.isJunk(name)) to.unknown.add(name);
}

/** A label a handful of readers used on a book thousands shelved is noise. */
const MIN_SHARE = 0.05;

export function readHardcover(row: Row, lists: Lists): Answer {
  const to = answer({ source: 'Hardcover', title: row.title ?? '', url: `https://hardcover.app/books/${row.slug}` });
  const genres = tagsIn(row.cached_tags, 'Genre');
  const top = Math.max(1, ...genres.map((g) => g.count));
  for (const { name, count } of genres) if (count / top >= MIN_SHARE) file(to, lists, name, count / top);
  for (const { name } of tagsIn(row.cached_tags, 'Tag')) {
    // Free-form reader tags name tropes well, but are too loose to decide a genre.
    const trope = lists.tropes.find(name);
    if (trope) raise(to.tropes, trope, 0.5); else to.unknown.add(name);
  }
  // Warnings are never dropped for being unknown to the list.
  for (const { name } of tagsIn(row.cached_tags, 'Content Warning')) to.warnings.add(lists.warnings.find(name) ?? titleCase(name));
  return to;
}

/** Hundreds of books in one question, through the matches the library already has. */
export async function askHardcover(ids: number[], lists: Lists): Promise<Map<number, Answer>> {
  if (!ids.length) return new Map();
  const { books } = await hardcover<{ books: Row[] }>('query Labels($ids: [Int!]!, $n: Int!) { books(where: {id: {_in: $ids}}, limit: $n) { id slug title cached_tags } }', { ids, n: ids.length });
  return new Map(books.map((row) => [row.id as number, readHardcover(row, lists)]));
}

/** "The Way of Kings: Book One (Stormlight #1)" and "Way of Kings" are the same title. */
const mainTitle = (title: string) => {
  const cut = title.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').split(/:|\s[-–—]\s/)[0]!;
  return titleForms(cut.trim() ? cut : title)[0] ?? '';
};
const volumes = (title: string) => tokens(title).filter((w) => /^\d+$/.test(w)).join(' ');
/** Sites disagree about initials ("TJ", "T. J."), so beside an equal title the surname is enough. */
const surname = (name: string) => tokens(name.includes(',') ? name.split(',')[0]! : name).filter((w) => !['jr', 'sr', 'ii', 'iii', 'phd', 'md'].includes(w)).at(-1) ?? '';

export function sameBook(book: Pick<Wanted, 'title' | 'authors'>, other: { title?: string | null; authors?: string[] | null }): boolean {
  const title = other.title ?? '';
  if (!mainTitle(book.title) || mainTitle(book.title) !== mainTitle(title)) return false;
  // Volumes of one series can share everything before the colon.
  const [a, b] = [volumes(book.title), volumes(title)];
  if (a && b && a !== b) return false;
  if (!book.authors.length) return normalize(book.title) === normalize(title);
  const wanted = new Set(book.authors.map(surname).filter(Boolean));
  return (other.authors ?? []).some((name) => wanted.has(surname(name)));
}

export interface Source { name: string; find: (book: Wanted) => Promise<Answer | null> }

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const BREAK_MS = 15 * 60e3;
let breakUntil = 0;
let nextAt = 0;

/** BookOrbit's own connection to Goodreads, so it needs no set-up here. Null when it's turned off there. */
export async function goodreads(lists: Lists, gapMs = 3000): Promise<Source | null> {
  if (!(await orbitProviders()).includes('goodreads')) return null;
  return {
    name: 'Goodreads',
    async find(book) {
      const rest = () => new ServiceError('Goodreads needs a short break. This book is tried again at the next check.');
      if (Date.now() < breakUntil) throw rest();
      // BookOrbit reads Goodreads' web pages, which shuts out callers in a hurry.
      const wait = nextAt - Date.now();
      nextAt = Math.max(Date.now(), nextAt) + gapMs;
      if (wait > 0) await sleep(wait);
      const { candidates, problem } = await orbitSearch('goodreads', book);
      const hit = candidates.find((c) => c.genres?.length && sameBook(book, c));
      if (hit) {
        const to = answer({ source: 'Goodreads', title: hit.title, url: safeUrl(hit.sourceUrl) });
        for (const name of hit.genres) file(to, lists, String(name), 0.5);
        return to;
      }
      if (!problem) return null;
      if (problem === 'throttled') { breakUntil = Date.now() + BREAK_MS; throw rest(); }
      throw new ServiceError('Goodreads didn’t answer. This book is tried again at the next check.');
    },
  };
}

/** Any metadata provider made for BookOrbit, such as the ready-made one for Romance.io. */
export function provider(url: string, lists: Lists): Source {
  const name = new URL(url).hostname;
  return {
    name,
    async find(book) {
      const query = new URLSearchParams({ query: book.title, mediaType: 'book', limit: '5', ...(book.authors[0] ? { author: book.authors[0] } : {}) });
      const said = await callJson<Row>(`${url}/search?${query}`, { service: name, timeoutMs: 60_000, headers: { accept: 'application/json' } });
      const hit = (said.matches ?? []).find((m: Row) => sameBook(book, m));
      if (!hit) { if (said.partial) throw new ServiceError(`${name} gave an incomplete answer`); return null; }
      const to = answer({ source: name, title: hit.title, url: safeUrl(hit.url) });
      for (const g of hit.genres ?? []) if (typeof g === 'string' && !/^spice:/i.test(g)) file(to, lists, g, 0.5);
      return to;
    },
  };
}

/** One set of findings from several sources. A name keeps the best weight any source gave it. */
export function combine(answers: Answer[]): Found {
  const merge = (field: 'genres' | 'tropes') => {
    const all = new Map<string, number>();
    for (const a of answers) for (const [name, weight] of a[field]) raise(all, name, weight);
    return [...all].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  };
  return {
    genres: merge('genres'), tropes: merge('tropes'),
    warnings: [...new Set(answers.flatMap((a) => [...a.warnings]))].sort(), unknown: [...new Set(answers.flatMap((a) => [...a.unknown]))],
  };
}
