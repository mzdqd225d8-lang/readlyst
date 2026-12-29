import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isCadence, isNudge, isReminder, retimed, waitMs, waitText } from '../server/waiting.ts';

test('a book is looked for as often as the reader asked, or as often as makes sense', () => {
  assert.equal(waitMs(null, false), 12 * 36e5);
  assert.equal(waitMs(null, true), 24 * 36e5);
  assert.equal(waitMs(7, true), 7 * 24 * 36e5);
  assert.ok(isCadence(null) && isCadence(30) && !isCadence(2) && !isCadence('7') && !isCadence(undefined));
  assert.ok(isReminder(14) && isReminder(null) && !isReminder(1) && !isReminder(-3));
});

test('the message follows the new rhythm, whatever version wrote it', () => {
  const weekly = waitText(7, false);
  assert.equal(retimed('Nothing in your sources yet. Readlyst checks again twice a day.', weekly), 'Nothing in your sources yet. Readlyst checks again every week.');
  assert.equal(retimed('Not out yet. Readlyst checks your sources once a day. Prowlarr: no answer', weekly), 'Not out yet. Readlyst checks again every week. Prowlarr: no answer');
  assert.equal(retimed('Prowlarr is away', weekly), 'Prowlarr is away. Readlyst checks again every week.');
});

test('a reminder only counts while the book is still missing', () => {
  assert.ok(isNudge({ status: 'not_found', remindAt: 5 }, 5));
  assert.ok(!isNudge({ status: 'not_found', remindAt: 6 }, 5));
  assert.ok(!isNudge({ status: 'downloading', remindAt: 5 }, 9));
  assert.ok(!isNudge({ status: 'not_found', remindAt: null }, 9));
});
