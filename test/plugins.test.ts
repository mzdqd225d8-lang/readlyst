import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash, sign } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Card } from '../server/types.ts';

const root = mkdtempSync(join(tmpdir(), 'readlyst-plugins-'));
process.env.DATA_DIR = root;
process.env.TOP_SECRET = 'do not leak';
const plugins = await import('../server/plugins.ts');
const { isPrivate } = await import('../server/safe-fetch.ts');

const server = createServer((req, res) => {
  if (req.url === '/hop') { res.writeHead(302, { location: '/end' }).end(); return; }
  res.setHeader('set-cookie', ['a=1', 'b=2']);
  res.end(JSON.stringify({ url: req.url, cookie: req.headers.cookie ?? null }));
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => { plugins.stopPlugins(); server.closeAllConnections(); server.close(); });

const make = (type: string, search: string, extra = '') => `export default { apiVersion: 1, version: '1.0.0', type: '${type}', label: 'Test ${type}', requiresCredential: false, credentialKind: null,
  mediaKinds: ['ebook'], usesCategories: false, seedsBack: false, defaultBaseUrl: '${base}', ${extra}
  async test() { return { success: true }; }, async resolveFile() { return { url: '${base}/f', fileName: 'f.epub', sizeBytes: 1, format: 'epub' }; },
  async search(query, config, host, signal) { ${search} } };`;
const book = { id: 1, title: 'Tidewrit', subtitle: null, authors: ['Mara Ellison'], series: null } as unknown as Card;
const row = (title: string) => `[{ guid: '1', title: ${title}, bookTitle: 'Tidewrit', author: 'Mara Ellison', format: 'epub', sizeBytes: 5e5, seeders: null, leechers: null }]`;

async function install(type: string, search: string, allowPrivate = true) {
  await plugins.installPlugin(make(type, search));
  await plugins.configurePlugin(type, { enabled: true, allowPrivate });
  return plugins.pluginsFor('ebook').find((p) => p.type === type)!;
}

test('a plugin searches through Readlyst, with redirects, cookies and the final address intact', async () => {
  const p = await install('good', `const r = await host.fetch(config.baseUrl + '/hop'); const j = await r.json();
    return ${row("[r.status, new URL(r.url).pathname, r.redirected, r.headers.getSetCookie().length, host.buildSearchText({ title: 'Dune (Deluxe)', author: 'F H' }), j.url].join('|')")};`);
  const [found] = await plugins.searchPlugin(p, book, 'ebook');
  assert.equal(found!.title, '200|/end|true|2|Dune F H|/end');
  assert.equal(found!.match, 'exact');
  assert.equal(found!.protocol, 'direct');
});

test('a plugin cannot read files, start programs or see the environment', async () => {
  const p = await install('nosy', `const tries = [];
    for (const go of [async () => (await import('node:fs')).readFileSync('${root}/readlyst.db').length, async () => (await import('node:fs')).readFileSync('/proc/self/environ'), async () => (await import('node:child_process')).execSync('id').toString(), async () => process.env.TOP_SECRET ?? 'unset'])
      tries.push(await go().catch((e) => e.code));
    return ${row("tries.join()")};`);
  assert.equal((await plugins.searchPlugin(p, book, 'ebook'))[0]!.title, 'ERR_ACCESS_DENIED,ERR_ACCESS_DENIED,ERR_ACCESS_DENIED,unset');
});

test('a plugin’s key is not kept for a new address', async () => {
  await plugins.installPlugin(make('moved', 'return [];'));
  const key = () => plugins.listPlugins().find((p) => p.type === 'moved')!.credential;
  await plugins.configurePlugin('moved', { baseUrl: 'https://one.example', credential: 'secret' });
  await plugins.configurePlugin('moved', { baseUrl: 'https://one.example/', credential: key() });
  assert.equal(key(), '••••••••');
  await plugins.configurePlugin('moved', { baseUrl: 'https://two.example', credential: key() });
  assert.equal(key(), '');
});

test('home network addresses are refused unless allowed', async () => {
  const p = await install('local', `return host.fetch(config.baseUrl).then(() => []);`, false);
  await assert.rejects(plugins.searchPlugin(p, book, 'ebook'), /home network/);
  const byName = await install('byname', `return host.fetch(config.baseUrl.replace('127.0.0.1', 'localhost')).then(() => []);`, false);
  await assert.rejects(plugins.searchPlugin(byName, book, 'ebook'), /home network/);
  for (const a of ['10.1.2.3', '192.168.1.9', '127.0.0.1', '::1', '::ffff:10.0.0.1', '[fd00::1]', 'fe80::1', '169.254.169.254', '64:ff9b::a00:1']) assert.equal(isPrivate(a), true, a);
  for (const a of ['1.1.1.1', '2606:4700::1111', '172.32.0.1']) assert.equal(isPrivate(a), false, a);
});

test('a crash or an error is reported, and the next search starts the plugin again', async () => {
  const p = await install('fragile', `if (query.title === 'Crash') process.exit(3); if (query.title === 'Fail') throw host.fail('throttled', 'is rate limiting us'); return ${row("'ok'")};`);
  await assert.rejects(plugins.searchPlugin(p, { ...book, title: 'Crash' }, 'ebook'), /Test fragile: It stopped/);
  await assert.rejects(plugins.searchPlugin(p, { ...book, title: 'Fail' }, 'ebook'), /rate limiting/);
  assert.equal((await plugins.searchPlugin(p, book, 'ebook')).length, 1);
});

test('files that are not plugins are turned away', async () => {
  await assert.rejects(plugins.checkPlugin('this is not code'), /can’t be loaded/);
  await assert.rejects(plugins.checkPlugin('export default {}'), /isn’t a plugin/);
  await assert.rejects(plugins.checkPlugin(make('later', '').replace('apiVersion: 1', 'apiVersion: 2')), /version 2/);
  await assert.rejects(plugins.checkPlugin(make('../up', '')), /malformed/);
  await assert.rejects(plugins.checkPlugin(`await new Promise(() => {}); ${make('hang', '')}`), /can’t be loaded/);
});

test('an update counts only when it is newer and signed by the publisher', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ format: 'jwk' }).x!;
  const source = Buffer.from('code');
  const manifest = { sha256: createHash('sha256').update(source).digest('hex'), signature: sign(null, source, privateKey).toString('base64') };
  assert.equal(plugins.verifySource(source, manifest, key), true);
  assert.equal(plugins.verifySource(Buffer.from('cod3'), manifest, key), false);
  assert.equal(plugins.verifySource(source, manifest, generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x!), false);
  assert.deepEqual([plugins.newer('1.10.0', '1.9.9'), plugins.newer('1.0.0', '1.0.0'), plugins.newer('1.0.0', '1.0.1'), plugins.newer('1.0.0', '1.0.0-beta')], [true, false, false, true]);
});

test('a result by somebody else is named as such, and a search by hand keeps other titles', () => {
  const source = { id: 1, type: 'x', info: { label: 'X', delivers: 'file' as const }, credential: '' };
  const raw = { guid: '1', title: 'Tidewrit', author: 'Christa Faust', format: 'epub', sizeBytes: 5e5 };
  const other = plugins.toRelease(raw, source, book, 'ebook', ['epub'])!;
  assert.deepEqual([other.otherAuthor, other.author, other.notes, other.match], [true, 'Christa Faust', ['Different author'], 'partial']);
  for (const author of ['Mara Ellison', 'Ellison, Mara', 'M. Ellison', 'Mara Q. Ellison; Jo Reed']) assert.equal(plugins.toRelease({ ...raw, author }, source, book, 'ebook', ['epub'])!.otherAuthor, false, author);
  assert.equal(plugins.toRelease({ ...raw, author: 'Mara Ellison' }, source, book, 'ebook', ['epub'])!.match, 'exact');
  const renamed = { ...raw, title: 'The Tide Writes', author: 'Mara Ellison' };
  assert.equal(plugins.toRelease(renamed, source, book, 'ebook', ['epub']), null);
  assert.deepEqual(plugins.toRelease(renamed, source, book, 'ebook', ['epub'], true)!.notes, ['Different title']);
  assert.equal(plugins.toRelease({ ...renamed, format: 'mp3' }, source, book, 'ebook', ['epub'], true), null, 'never the wrong format');
});
