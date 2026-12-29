import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMagnet } from '../server/magnet.ts';

const hex = '0123456789abcdef0123456789abcdef01234567';

test('reads the hash, name and size of a magnet link', () => {
  assert.deepEqual(parseMagnet(`  magnet:?xt=urn:btih:${hex.toUpperCase()}&amp;dn=A+Quiet%20Tide&xl=1200 `),
    { hash: hex, name: 'A Quiet Tide', size: 1200, uri: `magnet:?xt=urn:btih:${hex.toUpperCase()}&dn=A+Quiet%20Tide&xl=1200` });
  assert.equal(parseMagnet('magnet:?xt=urn:btih:AERUKZ4JVPG66AJDIVTYTK6N54ASGRLH').hash, hex);
  const v2 = 'ab'.repeat(32);
  assert.equal(parseMagnet(`magnet:?xt=urn:btmh:1220${v2}`).hash, v2);
  assert.equal(parseMagnet(`magnet:?xt.1=urn:btmh:1220${v2}&xt.2=urn:btih:${hex}`).hash, hex, 'a hybrid goes by its first-version hash');
});

test('refuses anything that is not one complete magnet link', () => {
  for (const text of ['', 'https://example.com/a.torrent', 'magnet:?dn=No+hash', 'magnet:?xt=urn:btih:1234', `magnet:?xt=urn:btih:${hex}\nhttp://example.com/other`]) {
    assert.throws(() => parseMagnet(text), { statusCode: 400 }, text);
  }
});
