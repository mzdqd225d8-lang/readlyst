import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.ts';

/** One spelling for comparing names: case, accents, punctuation and "&" do not count. */
export const key = (name: string): string => name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^\p{L}\p{N}+]+/gu, ' ').trim();

const SMALL = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);
export const titleCase = (name: string): string => name.trim().split(/\s+/)
  .map((word, i) => (i > 0 && SMALL.has(word.toLowerCase()) ? word.toLowerCase() : word.charAt(0).toUpperCase() + word.slice(1))).join(' ');

/** "MM", "M/M Romance", "MMM", "FF", "MMF" and so on. Not "MFM", where the two men are not a couple. */
export function isPairing(name: string): boolean {
  const text = key(name).replace(/\b([mf]) (?=[mf]\b)/g, '$1');
  return text.split(' ').some((word) => /^[mf]*(mm|ff)[mf]*$/.test(word));
}

const LGBTQ = 'LGBTQ+';
/** Says who a book is about rather than what kind of story it is, so it never uses up a place. */
const UNCOUNTED = new Set([LGBTQ]);

/** A list of preferred names, each with the other spellings that mean the same thing. */
export class Vocabulary {
  readonly names: Set<string>;
  private readonly byKey = new Map<string, string>();

  constructor(entries: Record<string, string[]>) {
    this.names = new Set(Object.keys(entries));
    for (const [name, others] of Object.entries(entries)) {
      if (!Array.isArray(others)) throw new Error(`“${name}” needs a list of other spellings, or [] for none`);
      for (const other of others) this.byKey.set(key(String(other)), name);
    }
    // A preferred name always means itself, even where another entry lists it as an alias.
    for (const name of this.names) this.byKey.set(key(name), name);
  }

  find(name: string): string | null {
    return this.byKey.get(key(name)) ?? (this.names.has(LGBTQ) && isPairing(name) ? LGBTQ : null);
  }

  /** Also reads store paths such as "Fiction / Fantasy / Epic", which name several at once. */
  findAll(name: string): string[] {
    const whole = this.find(name);
    if (whole) return [whole];
    const parts = name.split(/\s*(?:\/|>|--|;|,)\s*/);
    return parts.length < 2 ? [] : [...new Set(parts.map((p) => this.find(p)).filter((p) => p !== null))];
  }
}

export interface Lists { genres: Vocabulary; tropes: Vocabulary; warnings: Vocabulary; isJunk: (name: string) => boolean }

/** Words that say nothing about what a book is. In "Fiction / General" every part has to be one. */
function junkTest(names: string[]) {
  if (!Array.isArray(names)) throw new Error('it has to be a list of words');
  const keys = new Set(names.map((n) => key(String(n))));
  return (name: string) => keys.has(key(name)) || name.split(/[/>;,]/).every((part) => keys.has(key(part)));
}

/** Lists in the reader's own data/genres folder win over the ones that come with Readlyst. */
export function loadLists(own = join(config.dataDir, 'genres')): Lists {
  const load = <T, R>(file: string, build: (entries: T) => R): R => {
    for (const dir of [own, join(import.meta.dirname, 'genre-lists')]) {
      let text: string;
      try { text = readFileSync(join(dir, file), 'utf8'); } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw err;
      }
      try { return build(JSON.parse(text) as T); } catch (err) { throw new Error(`Your ${file} can’t be used: ${(err as Error).message}`); }
    }
    throw new Error(`${file} is missing`);
  };
  const list = (file: string) => load(file, (entries: Record<string, string[]>) => new Vocabulary(entries));
  return { genres: list('genres.json'), tropes: list('tropes.json'), warnings: list('warnings.json'), isJunk: load('junk.json', junkTest) };
}

export interface Snapshot { title: string; authors: string[]; genres: string[]; tags: string[]; lockedFields: string[] }
/** What the sources said about a book, sorted into the lists. `unknown` holds the names no list has. */
export interface Found { genres: string[]; tropes: string[]; warnings: string[]; unknown: string[] }
export interface Change { genres: string[] | null; addTags: string[] }
export interface Options { maxGenres: number; lgbtq: boolean; tropes: boolean; warnings: boolean; warningPrefix: string }
type Labelled = Pick<Snapshot, 'genres' | 'tags' | 'lockedFields'>;

const NOTHING: Found = { genres: [], tropes: [], warnings: [], unknown: [] };
/** Readers file scores such as "Spice 4/5" under content warnings. */
const isHeatRating = (name: string) => /^(spice|spicy|steam|steamy|heat)\b/i.test(name) || /\d\s*\/\s*\d/.test(name);
export const sameList = (a: string[], b: string[]): boolean => a.length === b.length && a.toSorted().join('\n') === b.toSorted().join('\n');

/**
 * What a book should change to. The same answer is given when a change is shown and when it is written.
 * Genres and tags a book already has always stay, apart from words that aren't genres.
 */
export function plan(book: Labelled, found: Found | null, lists: Lists, options: Options, excluded: string[] = []): Change | null {
  const { genres, tropes, warnings } = found ?? NOTHING;
  const skip = new Set(excluded.map(key));

  let newGenres: string[] | null = null;
  if (!book.lockedFields.includes('genres')) {
    const missing = missingLabels(book, found, lists, options, excluded);
    const target = needsTidying(book.genres, lists, excluded) ? targetGenres(book.genres, [...genres, ...missing], lists, options, excluded) : [...book.genres, ...missing];
    // No answer is not a reason to empty a book's genres.
    if (target.length && !sameList(target, book.genres)) newGenres = target;
  }

  const addTags: string[] = [];
  if (!book.lockedFields.includes('tags')) {
    const have = new Set(book.tags.map(key));
    const prefix = options.warningPrefix ? `${options.warningPrefix} ` : '';
    for (const name of [...(options.tropes ? tropes : []), ...(options.warnings ? warnings.filter((w) => !isHeatRating(w)).map((w) => prefix + w) : [])]) {
      if (have.has(key(name)) || skip.has(key(name))) continue;
      have.add(key(name));
      addTags.push(name);
    }
  }
  return newGenres || addTags.length ? { genres: newGenres, addTags } : null;
}

/**
 * The genres a book should have: every one it has now, in the list's spelling, minus words that aren't genres
 * and whatever the reader left out. Sources never take a genre off, they only fill the places left.
 */
export function targetGenres(current: string[], offered: string[], lists: Lists, { maxGenres, lgbtq }: Options, excluded: string[] = []): string[] {
  const listed = (name: string) => lists.genres.findAll(name);
  const skip = new Set(excluded.flatMap((name) => [name, ...listed(name)]).map(key));
  const allowed = (name: string) => !skip.has(key(name));
  const own = current.flatMap((name) => {
    // Says more than LGBTQ+ alone, so it stays and LGBTQ+ goes beside it.
    if (isPairing(name)) return [name, ...(lgbtq ? listed(name) : [])];
    if (listed(name).length) return listed(name);
    return lists.isJunk(name) ? [] : [name];
  });
  const target = new Set(own.filter(allowed));
  let places = maxGenres - [...target].filter((name) => !UNCOUNTED.has(name)).length;
  for (const name of offered.flatMap(listed).filter(allowed)) {
    if (target.has(name)) continue;
    if (UNCOUNTED.has(name)) { if (lgbtq) target.add(name); } else if (places-- > 0) target.add(name);
  }
  return [...target];
}

/** LGBTQ+ for a book whose own tags or sources say so ("MM Romance"), even when its genres are otherwise left alone. */
export function missingLabels(book: Labelled, found: Found | null, lists: Lists, { lgbtq }: Options, excluded: string[] = []): string[] {
  if (!lgbtq || book.lockedFields.includes('genres')) return [];
  const skip = new Set(excluded.map(key));
  const named = [...book.genres, ...book.tags, ...(found?.genres ?? []), ...(found?.unknown ?? [])].flatMap((name) => lists.genres.find(name) ?? []);
  const has = new Set(book.genres.filter((name) => !isPairing(name)).flatMap((name) => lists.genres.findAll(name)));
  return [...new Set(named)].filter((name) => UNCOUNTED.has(name) && !has.has(name) && !skip.has(key(name)));
}

/** Genres without second spellings or words that aren't genres are taken as set on purpose, and left alone. */
export function needsTidying(genres: string[], lists: Lists, excluded: string[] = []): boolean {
  const skip = new Set(excluded.map(key));
  return !genres.length || genres.some((name) => {
    if (skip.has(key(name))) return true;
    if (lists.genres.names.has(name) || isPairing(name)) return false;
    return lists.genres.findAll(name).length > 0 || lists.isJunk(name);
  });
}
