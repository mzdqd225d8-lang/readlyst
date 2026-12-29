import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickFromPack, Unsure, type PackBook } from '../server/pack.ts';

const make = (series: string, titles: string[]): PackBook[] => titles.map((title, i) => ({ id: i + 1, title, subtitle: null, authors: ['Mara Ellison'], series: { id: 9, name: series, position: i + 1 } }));
const crown = make('The Hollow Crown', ['Emberwood', 'Emberwood Rising', 'Ashwood', 'Tide: Writ']);
const run = (books: PackBook[], n: number, kind: 'ebook' | 'audiobook', files: string[], root = '/d/The Hollow Crown (1-4)') => {
  const { files: got, extras, base } = pickFromPack(root, files.map((f) => `${root}/${f}`), books[n - 1]!, kind, books);
  return { files: got.map((f) => f.slice(root.length + 1)).sort(), extras: extras.map((f) => f.slice(root.length + 1)), base: base.slice(root.length + 1) };
};
const take = (...a: Parameters<typeof run>) => run(...a).files;

test('numbered folders of MP3s each go to their own book, with discs and cover', () => {
  const files = ['01 - Emberwood/CD1/01.mp3', '01 - Emberwood/CD2/01.mp3', '01 - Emberwood/cover.jpg', '02 - Emberwood Rising/01 Ashwood.mp3', '02 - Emberwood Rising/02 The Gate.mp3', 'Book 3/001.mp3', 'Book 3/002.mp3', 'cover.jpg'];
  assert.deepEqual(run(crown, 1, 'audiobook', files), { files: ['01 - Emberwood/CD1/01.mp3', '01 - Emberwood/CD2/01.mp3'], extras: ['01 - Emberwood/cover.jpg'], base: '01 - Emberwood' });
  assert.deepEqual(take(crown, 2, 'audiobook', files), ['02 - Emberwood Rising/01 Ashwood.mp3', '02 - Emberwood Rising/02 The Gate.mp3']);
  assert.deepEqual(take(crown, 3, 'audiobook', files), ['Book 3/001.mp3', 'Book 3/002.mp3']);
  assert.throws(() => take(crown, 4, 'audiobook', files), (e: Error) => e instanceof Unsure && /couldn’t find/.test(e.message));
});

test('flat files are told apart by title or number, whatever is around them', () => {
  const audio = ['Mara Ellison - Emberwood (Unabridged).m4b', 'The Hollow Crown 02.m4b', 'Hollow Crown, Book 3 - Ashwood - Read by Scott Vane.m4b', 'Mara Ellison - [Hollow Crown 04] - Tide - Writ.m4b'];
  audio.forEach((f, i) => assert.deepEqual(take(crown, i + 1, 'audiobook', audio), [f]));
  const parts = ['Emberwood 01.mp3', 'Emberwood 02.mp3', 'Emberwood_Rising_01.mp3', 'Emberwood_Rising_02.mp3'];
  assert.deepEqual(take(crown, 1, 'audiobook', parts), parts.slice(0, 2));
  assert.deepEqual(take(crown, 2, 'audiobook', parts), parts.slice(2));
});

test('one torrent with both formats gives each its own files', () => {
  const files = ['Ebooks/01 Emberwood.epub', 'Ebooks/01 Emberwood.mobi', 'Ebooks/02 Emberwood Rising.epub', 'Audiobooks/Emberwood/Part 1.mp3', 'Audiobooks/Emberwood/Map.pdf', 'Audiobooks/Emberwood Rising/Part 1.mp3'];
  assert.deepEqual(take(crown, 1, 'ebook', files), files.slice(0, 2));
  assert.deepEqual(take(crown, 1, 'audiobook', files), ['Audiobooks/Emberwood/Part 1.mp3']);
  assert.deepEqual(take(crown, 2, 'ebook', files), ['Ebooks/02 Emberwood Rising.epub']);
});

test('a book named like its series is not confused with the rest', () => {
  const dune = make('Dune', ['Dune', 'Dune Messiah', 'Children of Dune']);
  const flat = ['Dune 1 - Dune.epub', 'Dune 2 - Dune Messiah.epub', 'Dune 03.epub'];
  flat.forEach((f, i) => assert.deepEqual(take(dune, i + 1, 'ebook', flat, '/d/Dune'), [f]));
  const nested = ['Dune/Dune/01.mp3', 'Dune/Dune Messiah/01.mp3', 'Dune/Children of Dune/01.mp3'];
  assert.deepEqual(take(dune, 1, 'audiobook', nested, '/d/Pack'), ['Dune/Dune/01.mp3']);
  assert.deepEqual(take(dune, 2, 'audiobook', nested, '/d/Pack'), ['Dune/Dune Messiah/01.mp3']);
  assert.throws(() => take(dune, 1, 'audiobook', ['Dune/x.mp3', 'Dune/Dune Messiah/01.mp3'], '/d/Pack'), Unsure);
  assert.throws(() => take(dune, 1, 'audiobook', ['Dune 01.mp3', 'Dune 02.mp3', 'Dune 03.mp3'], '/d/Dune'), Unsure);
});

test('long titles are known by their short form', () => {
  const potter = make('Harry Potter', ['Harry Potter and the Goblet of Fire', 'Harry Potter and the Half-Blood Prince']);
  const files = ['HP 4 - Goblet of Fire.epub', 'Harry Potter and the Half-Blood Prince.epub'];
  assert.deepEqual(take(potter, 1, 'ebook', files), [files[0]]);
  assert.deepEqual(take(potter, 2, 'ebook', files), [files[1]]);
});

test('anything uncertain is left for a person', () => {
  const ask = (n: number, kind: 'ebook' | 'audiobook', files: string[], why: RegExp) => assert.throws(() => take(crown, n, kind, files), (e: Error) => e instanceof Unsure && why.test(e.message));
  ask(3, 'ebook', ['Emberwood.epub', 'Ashwood Companion.epub'], /could be “Ashwood Companion.epub”/);
  ask(1, 'ebook', ['The Hollow Crown 1-3.epub'], /couldn’t find/);
  ask(1, 'ebook', ['Emberwood & Ashwood.epub'], /couldn’t find/);
  ask(1, 'audiobook', ['Emberwood (Anna Reed)/1.mp3', 'Emberwood (Full Cast)/1.mp3'], /more than one version/);
  ask(1, 'audiobook', ['01.mp3', '02.mp3', '03.mp3'], /couldn’t find/);
});

test('both versions of an audiobook give only one, and a lone book is known by the torrent’s name', () => {
  assert.deepEqual(take(crown, 1, 'audiobook', ['M4B/Emberwood.m4b', 'MP3/Emberwood/1.mp3', 'MP3/Ashwood/1.mp3']), ['M4B/Emberwood.m4b']);
  assert.deepEqual(take(crown, 1, 'audiobook', ['01.mp3', '02.mp3'], '/d/Mara Ellison - Emberwood (2020)'), ['01.mp3', '02.mp3']);
  assert.deepEqual(pickFromPack('/d/Ashwood.epub', ['/d/Ashwood.epub'], crown[2]!, 'ebook', crown), { files: ['/d/Ashwood.epub'], extras: [], base: '/d' });
});
