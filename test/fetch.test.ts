import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { call } from '../server/fetch.ts';
import { isOut } from '../server/match.ts';

async function flaky(drops: number) {
  let seen = 0;
  const server = createServer((req, res) => { if (++seen <= drops) req.socket.destroy(); else res.end('ok'); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen: () => seen, close: () => { server.closeAllConnections(); server.close(); } };
}

test('a dropped connection is tried again when the call only reads', async () => {
  const s = await flaky(2);
  assert.equal(await (await call(s.url, { service: 'Test' })).text(), 'ok');
  assert.equal(s.seen(), 3);
  s.close();
});

test('a call that changes something is never sent twice', async () => {
  const s = await flaky(1);
  await assert.rejects(call(s.url, { service: 'Test', method: 'POST', body: '{}' }), /Could not reach Test/);
  assert.equal(s.seen(), 1);
  s.close();
});

test('an outside service that stays away does not blame the address', async () => {
  await assert.rejects(call('http://nowhere.invalid', { service: 'Hardcover', fixedAddress: true }), (e: Error) => /after three tries/.test(e.message) && !/Check the address/.test(e.message));
});

test('a book counts as out by its date, then its year, and undated ones are announced', () => {
  const on = (releaseDate: string | null, year: number | null) => isOut({ releaseDate, year }, '2026-12-29');
  assert.deepEqual([on('2026-12-29', 2026), on('2026-12-30', 2026), on(null, 2020), on(null, 2027), on(null, null)], [true, false, true, false, false]);
});
