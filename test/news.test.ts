import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Noticed } from '../server/notices.ts';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'readlyst-'));
const { compose, momentOf } = await import('../server/notices.ts');
const { arrivals, knownAtStart } = await import('../server/follows.ts');
const { changes, readShelving } = await import('../server/shelve.ts');
const { mergeSettings } = await import('../server/settings.ts');
const { lastChat } = await import('../server/notify.ts');
const { isNewer } = await import('../server/version.ts');

const r = (over: Partial<Noticed>): Noticed => ({ id: 1, title: 'Undertow', kind: 'ebook', status: 'docked', detail: null, remindAt: null, notified: null, ...over });
const book = (position: number, releaseDate: string | null, year: number | null = null) => ({ releaseDate, year, series: { id: 1, name: 'S', position } });

test('only the points where something is up to the reader are worth a message', () => {
  assert.equal(momentOf(r({})), 'docked');
  assert.equal(momentOf(r({ status: 'downloading' })), null);
  assert.equal(momentOf(r({ status: 'not_found', remindAt: 5 }), 4), null);
  assert.equal(momentOf(r({ status: 'not_found', remindAt: 5 }), 6), 'nudge:5');
});

test('several requests share one message, and formats of a book share a line', () => {
  assert.deepEqual(compose('ready', [r({})]), { title: 'Ready to import', message: 'Undertow (ebook) is in BookOrbit’s Book Dock.', path: '/requests/1' });
  assert.equal(compose('needs', [r({ status: 'failed', detail: 'The download failed' })]).message, 'Undertow (ebook). The download failed');
  assert.equal(compose('ready', [r({}), r({ id: 2, kind: 'audiobook' })]).message, 'Undertow (ebook and audiobook)');
  const many = compose('ready', Array.from({ length: 11 }, (_, i) => r({ id: i, title: `Book ${i}` })));
  assert.equal(many.title, '11 books are ready to import');
  assert.ok(many.message.endsWith('Book 7 (ebook)\nand 3 more'));
});

test('following a series starts with what is out, and leaves doubtful dates open', () => {
  assert.deepEqual(knownAtStart([book(1, '2020-01-01'), book(2, null, 2025), book(3, null, 2026), book(4, '2027-02-01'), book(5, null)], '2026-12-29'), [1, 2]);
});

test('a new release is told from an old book that was only listed later', () => {
  const follow = { known: [1], since: '2026-12-29' };
  const books = [book(1, '2020-01-01'), book(2, '2015-01-01'), book(3, '2027-02-01'), book(4, null, 2027)];
  assert.deepEqual(arrivals(follow, books, '2027-01-31'), { fresh: [], old: [2] });
  assert.deepEqual(arrivals(follow, books, '2027-02-01'), { fresh: [books[2]], old: [2] });
});

test('Hardcover is only sent what differs, so a book read once is not marked read twice', () => {
  assert.deepEqual(changes({ status_id: 3, rating: null }, { shelf: 3, rating: 4.5 }), { rating: 4.5 });
  assert.deepEqual(changes({ status_id: 3, rating: 4 }, { shelf: 3, rating: 4 }), {});
  assert.deepEqual(changes(undefined, { rating: 5 }), { status_id: 3, rating: 5 });
  assert.deepEqual(changes({ status_id: 2, rating: 4 }, { rating: null }), { rating: null });
  assert.throws(() => readShelving({ shelf: 6 }));
  assert.throws(() => readShelving({ rating: 4.2 }));
  assert.throws(() => readShelving({}));
});

test('message addresses are checked, and only Discord can be a Discord webhook', () => {
  assert.equal(mergeSettings({ ntfy: { topic: 'https://ntfy.sh/readlyst-abc/' } }).ntfy.topic, 'readlyst-abc');
  assert.throws(() => mergeSettings({ ntfy: { topic: 'two words' } }));
  assert.equal(mergeSettings({ discord: { webhook: 'https://discord.com/api/webhooks/12/a-B_c' } }).discord.webhook, 'https://discord.com/api/webhooks/12/a-B_c');
  for (const webhook of ['http://discord.com/api/webhooks/1/a', 'https://discord.com.example.org/api/webhooks/1/a', 'https://example.org/']) assert.throws(() => mergeSettings({ discord: { webhook } }));
});

test('the Telegram chat is the one the bot heard from last, unless it was removed there', () => {
  const said = { message: { chat: { id: 42, first_name: 'Ada' } } };
  const added = { my_chat_member: { chat: { id: -100, title: 'Book club' }, new_chat_member: { status: 'member' } } };
  const removed = { my_chat_member: { chat: { id: -100, title: 'Book club' }, new_chat_member: { status: 'left' } } };
  assert.equal(lastChat([]), null);
  assert.deepEqual(lastChat([said, added]), { id: '-100', name: 'Book club' });
  assert.deepEqual(lastChat([said, removed]), { id: '42', name: 'Ada' });
  assert.throws(() => mergeSettings({ telegram: { botToken: 'nope' } }));
  assert.throws(() => mergeSettings({ telegram: { chat: 'Ada' } }));
  assert.equal(mergeSettings({ telegram: { chat: ' -100123 ' } }).telegram.chat, '-100123');
});

test('versions compare as numbers', () => {
  assert.ok(isNewer('0.11.0', '0.9.5') && isNewer('1.0.0', '0.99.9'));
  assert.ok(!isNewer('0.11.0', '0.11.0') && !isNewer('0.9.0', '0.11.0'));
});
