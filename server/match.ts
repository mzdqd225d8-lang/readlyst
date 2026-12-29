import type { Card, Kind, Release } from './types.ts';

export function normalize(text: string): string {
  return text
    .normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['‘’ʼ`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
export const tokens = (text: string): string[] => normalize(text).split(' ').filter(Boolean);

/** The ways one book's title may be written elsewhere: with or without its subtitle or leading article. */
export function titleForms(title: string, subtitle?: string | null): string[] {
  const forms = new Set<string>();
  for (const raw of [title, subtitle ? `${title} ${subtitle}` : '']) {
    const form = normalize(raw).replace(/^(the|a|an) (?=.)/, '');
    if (form) forms.add(form);
  }
  return [...forms];
}

/** Same name, allowing for a middle name or initial. One lone word never matches a longer name. */
export function sameAuthor(a: string, b: string): boolean {
  const [small, large] = [new Set(tokens(a)), new Set(tokens(b))].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  if (!small.size) return false;
  for (const token of small) if (!large.has(token)) return false;
  return small.size === large.size || small.size >= 2;
}

export const sharesAuthor = (a: string[], b: string[]): boolean => a.some((x) => b.some((y) => sameAuthor(x, y)));

export const AUDIO_FORMATS = ['m4b', 'mp3', 'm4a', 'opus', 'ogg', 'flac'];
export const EBOOK_FORMATS = ['epub', 'kepub', 'azw3', 'azw', 'mobi', 'pdf', 'fb2', 'djvu', 'cbz', 'cbr', 'cb7'];

export const NOISE = new Set(
  ('ebook ebooks book books novel audio audiobook audiobooks unabridged retail english eng en by the a an and of vol volume no ' +
    'complete digital true proper repack kbps vbr cbr m4b mp3 m4a opus ogg flac aac 32k 64k 128k 192k 320k epub kepub azw3 azw mobi pdf fb2 djvu cbz cb7 v1 v2 nmr').split(' '),
);
const FOREIGN = new Set('german deutsch french francais spanish espanol italian italiano dutch nederlands polish russian portuguese swedish danish norwegian finnish czech hungarian turkish japanese chinese korean hoerbuch horbuch'.split(' '));

type Wanted = Pick<Card, 'title' | 'subtitle' | 'authors' | 'series'>;

function without(list: string[], remove: string[]): string[] {
  const out = [...list];
  for (const token of remove) {
    const at = out.indexOf(token);
    if (at >= 0) out.splice(at, 1);
  }
  return out;
}

export function detectFormat(words: string[], kind: Kind): string | null {
  return (kind === 'ebook' ? EBOOK_FORMATS : AUDIO_FORMATS).find((format) => words.includes(format)) ?? null;
}

/**
 * Compares a release name with the wanted book. "exact" means that nothing is left over once the title,
 * author, series and the usual packaging words are taken out, so "Dune Messiah" never passes for "Dune".
 */
export function compareRelease(name: string, book: Wanted, kind: Kind): { match: 'exact' | 'partial' | 'none'; notes: string[]; format: string | null } {
  const notes: string[] = [];
  const all = tokens(name);
  const format = detectFormat(all, kind);
  const other = detectFormat(all, kind === 'ebook' ? 'audiobook' : 'ebook');
  if (!format && (other || (kind === 'ebook' && all.some((w) => w.startsWith('audiobook'))))) return { match: 'none', notes: ['Wrong format'], format };

  const title = tokens(book.title);
  if (!title.length || !title.every((w) => all.includes(w))) return { match: 'none', notes: ['Different title'], format };

  let body = name;
  if (!/\s/.test(name.trim())) body = body.replace(/-[A-Za-z0-9]+$/, '');
  body = body.replace(/\b(read|narrated)[ ._]by\b.*$/i, '').replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g, ' ');
  let rest = tokens(body);
  if (!title.every((w) => rest.includes(w))) rest = all;

  rest = without(rest, title);
  rest = without(rest, tokens(book.subtitle ?? ''));
  for (const author of book.authors) rest = without(rest, tokens(author));
  if (book.series) rest = without(rest, tokens(book.series.name));
  rest = rest.filter((w) => !NOISE.has(w) && !/^(19|20)\d\d$/.test(w) && !/^\d+kbps$/.test(w));
  const position = book.series?.position;
  if (position != null) rest = rest.filter((w) => !(/^\d+$/.test(w) && Number(w) === position));

  const byAuthor = book.authors.some((author) => {
    const words = tokens(author).filter((w) => w.length > 1);
    const surname = words.at(-1);
    return surname ? all.includes(surname) : false;
  });
  if (!byAuthor) notes.push('Author not named');
  const foreign = all.find((w) => FOREIGN.has(w) && !title.includes(w));
  if (foreign) notes.push(`Marked ${foreign}`);
  if (all.includes('abridged')) notes.push('Abridged');
  if (rest.length) notes.push(`Also says “${rest.slice(0, 5).join(' ')}”`);
  return { match: notes.length ? 'partial' : 'exact', notes, format };
}

export function scoreRelease(
  release: Omit<Release, 'format' | 'match' | 'notes' | 'score'>, book: Wanted, kind: Kind, preferred: string[], compared = release.title, anyTitle = false,
): Release | null {
  const { match, notes, format } = compareRelease(compared, book, kind);
  // Someone searching by hand decides for themselves which title is right, but the wrong format never works out.
  if (match === 'none' && !(anyTitle && notes[0] === 'Different title')) return null;
  const mb = release.size / 1e6;
  if (release.size && kind === 'ebook' && mb > 600) notes.push('Very large, may be a bundle');
  if (release.size && kind === 'audiobook' && mb < 15) notes.push('Very small for an audiobook');
  if (release.protocol === 'torrent' && release.seeders === 0) notes.push('No seeders');
  const rank = format ? preferred.indexOf(format) : -1;
  if (format && rank < 0) notes.push(`${format.toUpperCase()} isn't in your preferred formats`);
  let score = match === 'exact' ? 100 : match === 'partial' ? 40 : 20;
  score += rank >= 0 ? 20 - rank * 4 : format ? 0 : 4;
  score += release.protocol === 'torrent' ? Math.min(release.seeders ?? 0, 50) / 5 : 6;
  score -= notes.length * 5;
  return { ...release, format, notes, match: notes.length ? 'partial' : 'exact', score: Math.round(score * 10) / 10 };
}

/** Out already. A book Hardcover has no date for at all counts as announced, not as missing. */
export function isOut(card: Pick<Card, 'releaseDate' | 'year'>, today = new Date().toISOString().slice(0, 10)): boolean {
  if (card.releaseDate) return card.releaseDate <= today;
  return card.year != null && card.year <= Number(today.slice(0, 4));
}
