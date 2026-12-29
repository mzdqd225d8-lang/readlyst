import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareRelease, sameAuthor, scoreRelease, titleForms } from '../server/match.ts';

const book = (title: string, author: string, extra = {}) => ({ title, subtitle: null, authors: [author], series: null, ...extra });
const dune = book('Dune', 'Frank Herbert', { series: { id: 1, name: 'Dune', position: 1 } });
const verdict = (name: string, wanted = dune, kind: 'ebook' | 'audiobook' = 'ebook') => compareRelease(name, wanted, kind).match;

test('exact releases in the usual naming styles', () => {
  for (const name of ['Frank Herbert - Dune (1965) [EPUB]', 'Frank.Herbert.Dune.1965.Retail.EPUB.eBook-GRP', 'Dune by Frank Herbert epub', 'Frank Herbert - Dune 01 - Dune.epub', 'Herbert, Frank - Dune (retail) (azw3)']) {
    assert.equal(verdict(name), 'exact', name);
  }
  assert.equal(verdict('Frank Herbert - Dune [Unabridged] 64kbps M4B read by Some Narrator', dune, 'audiobook'), 'exact');
});

test('another book in the series, a bundle or an adaptation is never exact', () => {
  for (const name of ['Frank Herbert - Dune Messiah epub', 'Frank Herbert - Dune 1-6 epub', 'Dune The Graphic Novel - Frank Herbert epub', 'Frank Herbert - Dune [German] epub', 'Dune epub']) {
    assert.equal(verdict(name), 'partial', name);
  }
});

test('wrong title or wrong medium is dropped', () => {
  assert.equal(verdict('Frank Herbert - Whipping Star epub'), 'none');
  assert.equal(verdict('Frank Herbert - Dune M4B'), 'none');
  assert.equal(verdict('Frank Herbert - Dune epub', dune, 'audiobook'), 'none');
});

test('scoring prefers the first format and refuses dead torrents', () => {
  const base = { guid: 'g', indexerId: 1, indexer: 'i', size: 2e6, protocol: 'torrent' as const, seeders: 5, ageDays: 1, infoHash: null, infoUrl: null };
  const score = (title: string, extra = {}) => scoreRelease({ ...base, title, ...extra }, dune, 'ebook', ['epub', 'mobi'])!;
  assert.ok(score('Frank Herbert - Dune epub').score > score('Frank Herbert - Dune mobi').score);
  assert.equal(score('Frank Herbert - Dune epub', { seeders: 0 }).match, 'partial');
});

test('titles and authors compare across spellings', () => {
  assert.deepEqual(titleForms('The Hobbit', 'There & Back'), ['hobbit', 'hobbit there and back']);
  assert.ok(sameAuthor('Ursula K. Le Guin', 'Ursula Le Guin'));
  assert.ok(!sameAuthor('Smith', 'Zadie Smith'));
});
