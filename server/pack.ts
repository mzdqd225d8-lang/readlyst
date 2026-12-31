import { basename, dirname, extname, relative, sep } from 'node:path';
import { AUDIO_FORMATS, compareRelease, EBOOK_FORMATS, NOISE, normalize, tokens } from './match.ts';
import type { Card, Kind } from './types.ts';

export type PackBook = Pick<Card, 'id' | 'title' | 'subtitle' | 'authors' | 'series'>;
export const packBook = ({ id, title, subtitle, authors, series }: PackBook): PackBook => ({ id, title, subtitle, authors, series });

/** The files couldn't be told apart for certain, so a person has to point at them. */
export class Unsure extends Error {}

const PARTS = new Set('part parts pt cd cds disc discs disk track chapter chapters ch side'.split(' '));
const DISC = /(?:^|[^a-z])(?:cd|dis[ck]|part|pt|side)[\W_]*\d/i;
const SEVERAL = /\b(series|saga|trilogy|collection|collected|complete|box ?set|omnibus|bundle)\b/;
const EXTRAS = /^(cover|folder)\.(jpe?g|png|webp)$|\.(opf|cue)$/i;
const FIELDS = /\s[-–—]+\s|_-_|[:;,|()[\]{}]/;
const formatOf = (path: string) => extname(path).slice(1).toLowerCase();
const bare = (text: string) => normalize(text).replace(/^(the|a|an) (?=.)/, '');

interface Named { book: PackBook; sure: boolean; /** Could just as well be the name of the whole series. */ weak: boolean }
/** "mixed" names several books at once. */
type Name = Named | 'mixed' | null;

function spans(words: string[], phrase: string[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + phrase.length <= words.length; i++) if (phrase.every((w, k) => words[i + k] === w)) out.push([i, i + phrase.length]);
  return out;
}

/** The ways a title is shortened inside its own series: "Harry Potter and the Goblet of Fire" becomes "Goblet of Fire". */
function forms(book: PackBook): string[] {
  const full = bare(book.title);
  const out = [full];
  const series = book.series ? bare(book.series.name) : '';
  const add = (text: string) => { const f = text.replace(/^((and|the|a|an|of|in) )+/, ''); if (f && f !== series && tokens(f).some((w) => !NOISE.has(w) && !PARTS.has(w) && !/^(\d+|one|two|three|four|five|six)$/.test(w))) out.push(f); };
  if (series && full.startsWith(`${series} `)) add(full.slice(series.length + 1));
  if (book.title.includes(':')) for (const piece of book.title.split(':')) add(bare(piece));
  return [...new Set(out)];
}

function reader(books: PackBook[], kind: Kind) {
  const all = books.map((book) => ({ book, forms: forms(book) }));
  // A short form that two books share says nothing about which one it is.
  const uses = new Map<string, number>();
  for (const { forms: f } of all) for (const x of f) uses.set(x, (uses.get(x) ?? 0) + 1);
  for (const x of all) x.forms = x.forms.filter((f, i) => i === 0 || uses.get(f) === 1);
  const seriesNames = [...new Set(books.flatMap((b) => (b.series ? [bare(b.series.name)] : [])))].filter(Boolean);

  return (raw: string, isFile: boolean): Name => {
    const text = (isFile ? raw.replace(/\.m4b$/i, '').replace(/([a-z]{4,})(\d{1,3})(?!\d)/gi, '$1 $2') : raw).replace(/\b(read|narrated)[ ._]by\b.*$/i, '');
    const words = tokens(text);
    let hits = all.flatMap(({ book, forms: f }) => f.flatMap((form) => spans(words, form.split(' ')).map(([from, to]) => ({ book, form, from, to }))));
    const covers = [...hits, ...seriesNames.flatMap((s) => spans(words, s.split(' ')).map(([from, to]) => ({ from, to })))];
    // "Emberwood" inside "Emberwood Rising" isn't a mention of "Emberwood".
    hits = hits.filter((h) => !covers.some((c) => c.to - c.from > h.to - h.from && c.from <= h.from && c.to >= h.to));
    const isSeries = (h: { form: string }) => seriesNames.includes(h.form);
    if (hits.some((h) => !isSeries(h))) hits = hits.filter((h) => !isSeries(h));
    const found = new Set(hits.map((h) => h.book));
    if (found.size > 1) return 'mixed';

    const numbers = (from: string) => [...from.matchAll(/(?<!\d|\d\.)\d{1,3}(?:\.\d{1,2})?(?!\d)/g)].map((m) => Number(m[0]));
    const range = (kind === 'ebook' || !isFile) && [...text.matchAll(/(?<!\d)(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})(?!\d)/gi)].some((m) => Number(m[1]) < Number(m[2]));
    const leftover = (field: string, take: string[]) => {
      let rest = tokens(field);
      for (const phrase of take) for (const [from, to] of spans(rest, phrase.split(' ')).reverse()) rest = [...rest.slice(0, from), ...rest.slice(to)];
      return rest.filter((w) => !NOISE.has(w) && w !== 'series' && !/^\d+$/.test(w) && !(kind === 'audiobook' && PARTS.has(w)));
    };
    const byNumber = (): Name => {
      const n = numbers(text);
      const author = books.flatMap((b) => b.authors).map(normalize);
      if (n.length !== 1 || leftover(text, [...seriesNames, ...author]).length || words.some((w) => PARTS.has(w))) return null;
      if (!seriesNames.some((s) => spans(words, s.split(' ')).length) && !/\b(book|vol|volume)\b|#/i.test(text.replace(/[_.]/g, ' '))) return null;
      // Numbered MP3s are nearly always chapters rather than books.
      if (isFile && kind === 'audiobook' && formatOf(raw) !== 'm4b') return null;
      const book = books.find((b) => b.series?.position === n[0]);
      return book ? { book, sure: true, weak: false } : null;
    };

    const hit = hits.sort((a, b) => b.to - b.from - (a.to - a.from))[0];
    if (!hit) return byNumber();
    const { book, form } = hit;
    const take = [form, ...seriesNames, ...(book.subtitle ? [normalize(book.subtitle)] : []), ...book.authors.map(normalize)];
    const named = (field: string) => spans(tokens(field), form.split(' ')).length > 0 && !leftover(field, take).length;
    const others = numbers(text.replace(/(?<!\d)(19|20)\d\d(?!\d)/g, ' '));
    if (range || (!others.length && SEVERAL.test(words.join(' ')) && !SEVERAL.test(form))) return 'mixed';
    if (isSeries(hit)) {
      if (!others.length) return { book, sure: named(text) || text.split(FIELDS).some(named), weak: !isFile };
      if (!others.includes(book.series?.position ?? NaN)) return byNumber();
      if (isFile && kind === 'audiobook' && formatOf(raw) !== 'm4b') return { book, sure: false, weak: false };
    }
    return { book, sure: named(text) || text.split(FIELDS).some(named), weak: false };
  };
}

export interface Picked { files: string[]; extras: string[]; base: string }

/**
 * Finds one book's files inside a download that holds a whole series. Every file is given to the book its own
 * name or its folder names, and nothing is guessed: a book that can't be told apart is left for a person to pick.
 */
export function pickFromPack(root: string, paths: string[], target: PackBook, kind: Kind, series: PackBook[]): Picked {
  const same = (b: PackBook) => b.id === target.id || bare(b.title) === bare(target.title);
  const books = [target, ...series.filter((b) => !same(b))];
  const read = reader(books, kind);
  const formats = kind === 'ebook' ? EBOOK_FORMATS : AUDIO_FORMATS;
  const files = paths.filter((p) => formats.includes(formatOf(p)) && !/\bsample\b/i.test(basename(p)));
  const single = paths.length === 1 && paths[0] === root;
  const stem = (p: string) => basename(p, extname(p));
  const nameOf = new Map(files.map((p) => [p, read(basename(p).replace(/\.[^.]+$/, (x) => (kind === 'audiobook' && x.toLowerCase() === '.m4b' ? x : '')), true)]));

  /** What a folder says about everything in it, taking over from the folder above when it says nothing itself. */
  interface Owner extends Named { dir: string }
  const folders = new Map<string, Owner | null>();
  const maybe = new Set<string>();
  const folder = (dir: string): Owner | null => {
    if (single || dir === root || relative(root, dir).startsWith('..')) return null;
    if (folders.has(dir)) return folders.get(dir)!;
    const above = folder(dirname(dir));
    const own = read(basename(dir), false);
    let out: Owner | null = above;
    if (own === 'mixed') out = null;
    else if (own && own.sure) out = !above || above.weak || above.book !== own.book ? { ...own, dir } : above;
    else if (own && !(above && !above.weak && above.book === own.book)) { out = null; if (own.book === target) maybe.add(dir); }
    folders.set(dir, out);
    return out;
  };

  const sureOf = (p: string) => { const n = nameOf.get(p); return n && n !== 'mixed' && n.sure ? n.book : null; };
  const inside = new Map<string, Set<PackBook>>();
  for (const p of files) { const b = sureOf(p); if (b) inside.set(dirname(p), (inside.get(dirname(p)) ?? new Set()).add(b)); }
  const collection = (dir: string) => (inside.get(dir)?.size ?? 0) > 1;
  const holdsOthers = (o: Owner) => files.some((p) => p.startsWith(o.dir + sep) && ((sureOf(p) ?? o.book) !== o.book || nameOf.get(p) === 'mixed' || (folder(dirname(p))?.book ?? null) !== o.book));

  const byFile: string[] = [];
  const byFolder: { path: string; dir: string }[] = [];
  let known = false;
  for (const p of files) {
    const own = nameOf.get(p) ?? null;
    let over = folder(dirname(p));
    if (over?.weak && holdsOthers(over)) over = null;
    if (kind === 'audiobook' && over && !over.weak && !collection(dirname(p))) {
      known = true;
      if (over.book === target) byFolder.push({ path: p, dir: over.dir });
      continue;
    }
    if (own === 'mixed') { known = true; continue; }
    if (own?.sure) { known = true; if (own.book === target) byFile.push(p); continue; }
    if (own && own.book !== over?.book) { known = true; if (own.book === target) maybe.add(p); continue; }
    if (over && !(kind === 'audiobook' && collection(dirname(p)))) { known = true; if (over.book === target) byFolder.push({ path: p, dir: over.dir }); }
  }

  const unsure = (why: string) => new Unsure(`${why} Pick the right files yourself, or search for this book instead.`);
  const what = kind === 'ebook' ? 'ebook' : 'audiobook';
  let chosen: string[];
  if (kind === 'ebook') {
    // A file with the book's name on it beats a map or a booklet that only shares its folder.
    chosen = byFile.length ? byFile : byFolder.map((x) => x.path);
    if (!byFile.length && new Set(chosen.map(stem)).size > 1) throw unsure('This book’s folder has several ebooks in it, so Readlyst can’t tell which one is right.');
  } else {
    const format = AUDIO_FORMATS.find((f) => [...byFile, ...byFolder.map((x) => x.path)].some((p) => formatOf(p) === f));
    const units = new Set<string>();
    chosen = [];
    for (const { path, dir } of byFolder) if (formatOf(path) === format) { chosen.push(path); units.add(dir); }
    const loose = byFile.filter((p) => formatOf(p) === format);
    for (const p of loose) { chosen.push(p); units.add(dirname(p)); }
    const twice = (units.size > 1 && ![...units].every((u) => DISC.test(basename(u)))) || loose.filter((p) => !/\d/.test(stem(p))).length > 1;
    if (twice) throw unsure('The torrent has more than one version of this audiobook.');
  }
  if (!chosen.length && !known && !maybe.size && files.length) {
    // Nothing inside names any book, so this may be a torrent of just the one its own name says.
    const top = read(basename(root), false);
    if (top && top !== 'mixed' && top.sure && !top.weak && top.book === target && (kind === 'audiobook' || new Set(files.map(stem)).size === 1)) return { files, extras: paths.filter((p) => EXTRAS.test(basename(p))), base: single ? dirname(root) : root };
  }
  if (!chosen.length) {
    const near = [...maybe].slice(0, 2).map((p) => `“${basename(p)}”`).join(' or ');
    throw unsure(near ? `Readlyst isn’t certain which ${what} in this torrent is the right one. It could be ${near}.` : `Readlyst couldn’t find this ${what} in the torrent.`);
  }
  if (kind === 'ebook') {
    const best = new Map<string, string>();
    for (const p of [...chosen].sort((a, b) => basename(a).length - basename(b).length || a.localeCompare(b))) if (!best.has(formatOf(p))) best.set(formatOf(p), p);
    chosen = [...best.values()];
  }
  let base = dirname(chosen[0]!);
  while (!chosen.every((p) => p.startsWith(base + sep))) base = dirname(base);
  const extras = kind === 'audiobook' && byFolder.length ? paths.filter((p) => EXTRAS.test(basename(p)) && p.startsWith(base + sep) && folder(dirname(p))?.book === target) : [];
  return { files: chosen, extras, base };
}

const ARCHIVE = /\.(rar|zip|7z|r\d\d)$/i;

/** Whether these files are more than one book: ebooks with different names, or audiobooks in different places. */
export function holdsSeveral(books: string[], kind: Kind): boolean {
  if (kind === 'ebook') return new Set(books.map((p) => normalize(basename(p, extname(p))))).size > 1;
  const single = (p: string) => formatOf(p) === 'm4b' && books.some((o) => o !== p && formatOf(o) === 'm4b' && dirname(o) === dirname(p));
  return new Set(books.map((p) => (single(p) ? p : DISC.test(basename(dirname(p))) ? dirname(dirname(p)) : dirname(p)))).size > 1;
}

/**
 * Which files of a torrent to download for one book, going by their names alone, or null for all of them. Unlike
 * after a download, nobody said that the torrent holds a series, so one that looks like a single book is taken whole.
 */
export function pickBefore(names: string[], book: Card, kind: Kind, series: PackBook[], pack: boolean): string[] | null {
  const formats = kind === 'ebook' ? EBOOK_FORMATS : AUDIO_FORMATS;
  const books = names.filter((n) => formats.includes(formatOf(n)) && !/\bsample\b/i.test(basename(n)));
  if (!books.length) {
    if (names.some((n) => ARCHIVE.test(n))) return null;
    throw new Error(`There is no ${kind} in this torrent`);
  }
  if (!pack && !holdsSeveral(books, kind)) return null;
  const tops = new Set(names.map((n) => n.split('/')[0]!));
  const top = names.length === 1 ? names[0]! : tops.size === 1 && names.every((n) => n.includes('/')) ? [...tops][0]! : '';
  if (!pack && kind === 'audiobook' && top) { const { match, notes } = compareRelease(top, book, kind); if (match !== 'none' && notes.every((x) => x === 'Author not named')) return null; }
  const at = (n: string) => `/torrent/${n}`;
  // In a whole library, books by the same author come first: another one's may share the title.
  const surnames = book.authors.flatMap((a) => tokens(a).filter((w) => w.length > 1).slice(-1));
  const byAuthor = (n: string) => surnames.some((w) => tokens(n).includes(w));
  const near = !pack && books.some(byAuthor) ? names.filter(byAuthor) : names;
  /** Says no more than the title, so it isn't by somebody else. */
  const plain = (n: string) => compareRelease(basename(kind === 'ebook' || formatOf(n) === 'm4b' ? n : dirname(n)), { ...book, authors: [] }, kind).notes.every((x) => x === 'Author not named');
  try {
    const { files, extras } = pickFromPack(top ? at(top) : '/torrent', near.map(at), book, kind, series);
    if (!pack && !files.every((p) => byAuthor(p) || plain(p))) throw new Unsure('By another author');
    return [...files, ...extras].map((p) => p.slice('/torrent/'.length));
  } catch (err) {
    if (!(err instanceof Unsure)) throw err;
    // The one file or folder that names both the book and its author, without saying anything else.
    const sure = near.filter((n) => books.includes(n)).filter((n) => [kind === 'ebook' ? n : dirname(n)].some((p) => [basename(p), `${basename(dirname(p))} - ${basename(p)}`].some((name) => compareRelease(name, book, kind).match === 'exact')));
    if (sure.length && !holdsSeveral(sure, kind)) return sure;
    throw new Unsure(`This torrent has ${books.length.toLocaleString('en')} ${kind} files, and Readlyst isn’t certain which are this book. Pick the right one and only that is downloaded.`);
  }
}
