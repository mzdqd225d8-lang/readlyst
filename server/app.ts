import { existsSync } from 'node:fs';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { checkLogin, closeSession, cookie, createAccount, hasAccount, openSession, readCookie, validSession } from './auth.ts';
import { orbitCover, testBookOrbit } from './bookorbit.ts';
import { bookDetail, bookReviews, orbitOnly, searchBooks, seriesDetail, similarBooks } from './books.ts';
import { testQbittorrent, testSabnzbd } from './clients.ts';
import { config } from './config.ts';
import { cacheClear, cacheExpire } from './db.ts';
import { discover, chooseTastes, genreBooks } from './discover.ts';
import { ServiceError } from './fetch.ts';
import { changeAll, changeOne, genreAccess, genrePage, genresWaiting, leaveOut, replanGenres, skipGenres, startGenreScan } from './genres.ts';
import { whoAmI, withFreshAnswers } from './hardcover.ts';
import { folderProblem } from './importer.ts';
import { browse, chooseMatch, syncLibraries, syncReport, type LibraryQuery } from './library.ts';
import { setFollow } from './following.ts';
import { listDetail, readerLists } from './lists.ts';
import * as m4b from './m4b.ts';
import { notifyProblem, testDiscord, testNtfy, testTelegram } from './notify.ts';
import { readShelving, shelve } from './shelve.ts';
import * as plugins from './plugins.ts';
import { testProwlarr } from './prowlarr.ts';
import * as requests from './requests.ts';
import { folderChecks, type Check } from './checks.ts';
import { getRaw, setRaw, maskedSettings, mergeSettings, saveSettings, settings, type Settings } from './settings.ts';
import { checkVersion, versionReport } from './version.ts';
import { trackSeries } from './tracker.ts';
import type { Change } from './genre-rules.ts';
import type { Kind } from './types.ts';

type Id = { Params: { id: string } };
/** The only routes that answer without signing in: these, and the web app's own files. */
const PUBLIC = new Set(['/api/state', '/api/setup', '/api/login', '/api/health', '/*']);

const num = (value: unknown): number => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw Object.assign(new Error('That is not a valid number'), { statusCode: 400 });
  return n;
};

const TESTS: Record<string, (s: Settings) => Promise<string>> = {
  hardcover: async (s) => {
    if (!s.hardcover.token) throw new ServiceError('Paste a Hardcover token first');
    return `Connected as ${(await whoAmI(s.hardcover.token)).username}`;
  },
  bookorbit: testBookOrbit, prowlarr: testProwlarr, qbittorrent: testQbittorrent, sabnzbd: testSabnzbd,
  ntfy: testNtfy, discord: testDiscord, telegram: testTelegram,
};

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, trustProxy: true, bodyLimit: 256 * 1024 });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer').header('X-Frame-Options', 'SAMEORIGIN');
    // Always decide by the matched route.
    const route = req.routeOptions.url;
    // No route means the web app's start page or "not found", which hold nothing private.
    if (route === undefined || route === '/*') return;
    reply.header('Cache-Control', 'no-store');
    // Pages on other sites can't send JSON here without the browser asking first, which it is never allowed to.
    if (req.method !== 'GET' && req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(String(req.headers['sec-fetch-site']))) {
      return reply.code(403).send({ error: 'Requests from other sites are not allowed' });
    }
    if (!PUBLIC.has(route) && !validSession(readCookie(req.headers.cookie))) return reply.code(401).send({ error: 'Sign in first' });
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const code = err.statusCode ?? (err instanceof ServiceError ? 502 : 500);
    if (code === 500) console.error(err);
    void reply.code(code).send({ error: code === 500 ? unexpected(err, req.headers.cookie) : err.message });
  });

  /** Says what happened to whoever is signed in, and nothing to anyone else. */
  const unexpected = (err: Error, cookies: string | undefined) => (validSession(readCookie(cookies)) ? `Something went wrong in Readlyst: ${err.message}` : 'Something went wrong in Readlyst. The container log has the details.');

  // ---- signing in ----
  const secure = (req: { protocol: string }) => req.protocol === 'https';
  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/state', async (req) => {
    const signedIn = validSession(readCookie(req.headers.cookie));
    if (!signedIn) return { setUp: hasAccount(), signedIn };
    const s = settings();
    return {
      setUp: true, signedIn, sync: syncReport(), update: versionReport().update, welcome: getRaw<boolean>('welcome') === true, genres: { on: s.genres.on, waiting: genresWaiting() },
      connected: { hardcover: Boolean(s.hardcover.token), bookorbit: Boolean(s.bookorbit.url && s.bookorbit.apiKey), prowlarr: Boolean(s.prowlarr.url && s.prowlarr.apiKey), qbittorrent: Boolean(s.qbittorrent.url) },
    };
  });
  app.post<{ Body: { username?: string; password?: string; code?: string } }>('/api/setup', async (req, reply) => {
    createAccount(String(req.body?.username ?? ''), String(req.body?.password ?? ''), req.body?.code === undefined ? undefined : String(req.body.code));
    setRaw('welcome', true);
    return reply.header('Set-Cookie', cookie(openSession(), secure(req))).send({ ok: true });
  });
  app.post<{ Body: { username?: string; password?: string } }>('/api/login', async (req, reply) => {
    if (!checkLogin(String(req.body?.username ?? ''), String(req.body?.password ?? ''))) return reply.code(401).send({ error: 'Wrong username or password' });
    return reply.header('Set-Cookie', cookie(openSession(), secure(req))).send({ ok: true });
  });
  app.post('/api/logout', async (req, reply) => {
    closeSession(readCookie(req.headers.cookie));
    return reply.header('Set-Cookie', cookie('', secure(req))).send({ ok: true });
  });

  // ---- settings ----
  app.get('/api/settings', async () => ({ settings: maskedSettings(), notifyProblem: notifyProblem(), folders: { ...(await folderProblem()), downloadsDir: config.downloadsDir, dockDir: config.dockDir } }));
  app.put<{ Body: Record<string, Record<string, unknown>> }>('/api/settings', async (req) => {
    const before = settings();
    let after = saveSettings(req.body);
    // Links in messages need this server's address, and whoever is setting it up is using it right now.
    const from = URL.parse(String(req.headers.origin ?? ''));
    if ((req.body?.ntfy || req.body?.discord || req.body?.telegram) && !after.notify.address && from && !/^(localhost|127\.|\[::1)/.test(from.hostname)) after = saveSettings({ notify: { address: from.origin } });
    if (before.hardcover.token !== after.hardcover.token) cacheClear('hc:');
    if (JSON.stringify([before.hardcover, before.bookorbit]) !== JSON.stringify([after.hardcover, after.bookorbit])) cacheClear('discover:');
    if (JSON.stringify([before.hardcover, before.bookorbit]) !== JSON.stringify([after.hardcover, after.bookorbit])) void syncLibraries();
    if (JSON.stringify(before.genres) !== JSON.stringify(after.genres)) {
      replanGenres();
      if (after.genres.on && !before.genres.on) startGenreScan();
    }
    return { settings: maskedSettings() };
  });
  app.post<{ Params: { service: string }; Body: Record<string, Record<string, unknown>> }>('/api/settings/test/:service', async (req) => {
    const test = Object.hasOwn(TESTS, req.params.service) ? TESTS[req.params.service] : undefined;
    if (!test) throw Object.assign(new Error('Unknown service'), { statusCode: 404 });
    try { return { ok: true, message: await test(mergeSettings(req.body ?? {})) }; } catch (err) { return { ok: false, message: (err as Error).message }; }
  });

  app.get('/api/version', async () => versionReport());
  app.post('/api/version/check', async () => { await checkVersion(true); return versionReport(); });
  app.post('/api/welcome/done', async () => { setRaw('welcome', false); return { ok: true }; });
  /** Tries every connection and folder at once. */
  app.get('/api/checks', async (): Promise<{ items: Check[] }> => {
    const s = settings();
    const names: [string, string, boolean][] = [['hardcover', 'Hardcover', Boolean(s.hardcover.token)], ['bookorbit', 'BookOrbit', Boolean(s.bookorbit.url)], ['prowlarr', 'Prowlarr', Boolean(s.prowlarr.url)], ['qbittorrent', 'qBittorrent', Boolean(s.qbittorrent.url)], ['sabnzbd', 'SABnzbd', Boolean(s.sabnzbd.url)]];
    const services = names.filter(([, , on]) => on).map(async ([key, name]): Promise<Check> => {
      try { return { key, name, ok: true, message: await TESTS[key]!(s) }; } catch (err) { return { key, name, ok: false, message: (err as Error).message }; }
    });
    const [checked, folders] = await Promise.all([Promise.all(services), folderChecks(s)]);
    return { items: [...checked, ...folders] };
  });

  // ---- source plugins ----
  type Named = { Params: { type: string } };
  const code = { bodyLimit: 1024 * 1024 };
  const sourceOf = (body: unknown) => String((body as { source?: string } | undefined)?.source ?? '');
  app.get('/api/plugins', async () => ({ items: plugins.listPlugins() }));
  app.post('/api/plugins/check', code, async (req) => plugins.checkPlugin(sourceOf(req.body)));
  app.post('/api/plugins', code, async (req) => plugins.installPlugin(sourceOf(req.body)));
  app.put<Named & { Body: Record<string, unknown> }>('/api/plugins/:type', async (req) => { await plugins.configurePlugin(req.params.type, req.body ?? {}); return { ok: true }; });
  app.post<Named>('/api/plugins/:type/test', async (req) => plugins.testPlugin(req.params.type));
  app.post<Named>('/api/plugins/:type/update', async (req) => plugins.updatePlugin(req.params.type));
  app.delete<Named>('/api/plugins/:type', async (req) => { plugins.removePlugin(req.params.type); return { ok: true }; });

  // ---- books ----
  app.get<{ Querystring: LibraryQuery }>('/api/library', async (req) => browse(req.query));
  app.post('/api/library/sync', async () => { void syncLibraries(); return syncReport(); });
  app.get('/api/discover', async () => discover());
  app.post('/api/discover/refresh', async () => discover(true));
  app.post<{ Body: { ids?: unknown } }>('/api/discover/tastes', async (req) => {
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map(num))] : [];
    if (ids.length > 30) throw Object.assign(new Error('Pick up to 30 books'), { statusCode: 400 });
    return chooseTastes(ids);
  });
  app.get<{ Querystring: { name?: string } }>('/api/discover/genre', async (req) => ({ items: await genreBooks(String(req.query.name ?? '')) }));
  app.get<{ Querystring: { q?: string } }>('/api/search', async (req) => ({ items: await searchBooks(String(req.query.q ?? '')) }));
  app.get<Id>('/api/books/:id', async (req) => {
    const id = num(req.params.id);
    return (req.query as { fresh?: string }).fresh ? withFreshAnswers(() => bookDetail(id)) : bookDetail(id);
  });
  app.get<Id>('/api/books/:id/reviews', async (req) => ({ items: await bookReviews(num(req.params.id)) }));
  app.get<Id>('/api/books/:id/similar', async (req) => ({ items: await similarBooks(num(req.params.id)) }));
  app.post<Id & { Body: { shelf?: unknown; rating?: unknown } | null }>('/api/books/:id/shelf', async (req) => shelve(num(req.params.id), readShelving(req.body)));
  app.put<Id & { Body: { kinds?: unknown } | null }>('/api/series/:id/follow', async (req) => {
    const kinds = Array.isArray(req.body?.kinds) ? [...new Set(req.body.kinds)] : null;
    if (!kinds || kinds.some((k) => k !== 'ebook' && k !== 'audiobook')) throw Object.assign(new Error('Choose ebook, audiobook or both'), { statusCode: 400 });
    return setFollow(num(req.params.id), kinds as Kind[]);
  });
  app.get('/api/lists', async (req) => ((req.query as { fresh?: string }).fresh ? withFreshAnswers(readerLists) : readerLists()));
  app.get<Id>('/api/lists/:id', async (req) => {
    const id = num(req.params.id);
    return (req.query as { fresh?: string }).fresh ? withFreshAnswers(() => listDetail(id)) : listDetail(id);
  });
  app.get<Id>('/api/series/:id', async (req) => seriesDetail(num(req.params.id)));
  app.get('/api/series-tracker', async (req) => {
    if ((req.query as { fresh?: string }).fresh) cacheExpire('series:');
    return trackSeries();
  });
  app.put<Id & { Body: { hardcoverId?: number | null } }>('/api/bookorbit/:id/match', async (req) => {
    const to = req.body?.hardcoverId;
    chooseMatch(num(req.params.id), to === null || to === 0 ? to : num(to));
    return { ok: true };
  });
  app.get<Id>('/api/bookorbit/:id', async (req) => orbitOnly(num(req.params.id)));
  app.get<Id>('/api/covers/bookorbit/:id', async (req, reply) => {
    const res = await orbitCover(num(req.params.id));
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !/^image\/(jpeg|png|webp|avif|gif)/.test(type) || !res.body) { void res.body?.cancel(); return reply.code(404).send({ error: 'No cover' }); }
    return reply.header('Cache-Control', 'private, max-age=604800').type(type).send(Readable.fromWeb(res.body as ReadableStream));
  });

  // ---- requests ----
  app.get('/api/requests', async () => ({ items: requests.listRequests() }));
  app.get('/api/requests/files', async () => ({ items: await requests.pickable() }));
  app.get<Id>('/api/requests/:id/files', async (req) => ({ items: await requests.pickable(num(req.params.id)) }));
  app.get<Id>('/api/requests/:id', async (req) => requests.getRequest(num(req.params.id)));
  app.post<{ Body: { hardcoverId?: number; kind?: Kind } }>('/api/requests', async (req) => {
    const kind = req.body?.kind;
    if (kind !== 'ebook' && kind !== 'audiobook') throw Object.assign(new Error('Choose ebook or audiobook'), { statusCode: 400 });
    return requests.createRequest(num(req.body?.hardcoverId), kind);
  });
  app.post<Id & { Body: { magnet?: string } }>('/api/requests/:id/magnet', async (req) => requests.useMagnet(num(req.params.id), String(req.body?.magnet ?? '')));
  app.post<{ Body: { items?: unknown } }>('/api/requests/bulk', async (req) => {
    const items = (Array.isArray(req.body?.items) ? req.body.items : []) as { hardcoverId?: unknown; kind?: unknown; magnet?: unknown; pack?: unknown }[];
    const asks = items.map((i) => ({ hardcoverId: num(i?.hardcoverId), kind: i?.kind as Kind, magnet: String(i?.magnet ?? ''), pack: i?.pack === true }));
    if (!asks.length || asks.some((a) => a.kind !== 'ebook' && a.kind !== 'audiobook')) throw Object.assign(new Error('Choose at least one book and one format'), { statusCode: 400 });
    if (asks.length > 400) throw Object.assign(new Error('That is more than 400 at once. Request them in smaller groups.'), { statusCode: 400 });
    return requests.requestAll(asks);
  });
  app.post<Id & { Body: { guid?: string; indexerId?: number } }>('/api/requests/:id/choose', async (req) =>
    requests.chooseRelease(num(req.params.id), String(req.body?.guid ?? ''), num(req.body?.indexerId)));
  app.post<Id & { Body: { title?: string; author?: string } | null }>('/api/requests/:id/search', async (req) => {
    const word = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const words = { title: word(req.body?.title), author: word(req.body?.author) };
    if (!words.title && words.author) throw Object.assign(new Error('Enter a title, or a word from it'), { statusCode: 400 });
    return requests.searchAgain(num(req.params.id), words.title ? words : undefined);
  });
  app.post<Id & { Body: { checkDays?: unknown; remindDays?: unknown } | null }>('/api/requests/:id/waiting', async (req) => requests.setWaiting(num(req.params.id), req.body ?? {}));
  app.post('/api/requests/clear', async () => ({ cleared: requests.clearCompleted() }));
  app.post<Id>('/api/requests/:id/imported', async (req) => requests.markImported(num(req.params.id)));
  app.post<Id>('/api/requests/:id/retry', async (req) => requests.retry(num(req.params.id)));
  app.post<Id & { Body: { path?: string } }>('/api/requests/:id/files', async (req) => requests.pickFiles(num(req.params.id), String(req.body?.path ?? '')));
  app.delete<Id>('/api/requests/:id', async (req) => { requests.deleteRequest(num(req.params.id)); return { ok: true }; });

  // ---- genres ----
  const kindOf = (body: unknown): 'apply' | 'undo' => ((body as { undo?: unknown } | null)?.undo === true ? 'undo' : 'apply');
  app.get<{ Querystring: { status?: string; page?: string } }>('/api/genres', async (req) => genrePage(req.query));
  app.get('/api/genres/access', async () => genreAccess());
  app.post<{ Body: { everything?: unknown } | null }>('/api/genres/scan', async (req) => {
    if (!settings().genres.on) throw Object.assign(new Error('Turn on genre suggestions first'), { statusCode: 400 });
    return { started: startGenreScan({ everything: req.body?.everything === true }) };
  });
  app.post<{ Body: { undo?: unknown } | null }>('/api/genres/all', async (req) => { changeAll(kindOf(req.body)); return { ok: true }; });
  app.post<Id & { Body: { undo?: unknown; seen?: Change } | null }>('/api/genres/:id', async (req) => changeOne(kindOf(req.body), num(req.params.id), req.body?.seen));
  app.post<Id & { Body: { skip?: unknown } | null }>('/api/genres/:id/skip', async (req) => { skipGenres(num(req.params.id), req.body?.skip === true); return { ok: true }; });
  app.post<Id & { Body: { name?: unknown } | null }>('/api/genres/:id/leave-out', async (req) => { leaveOut(num(req.params.id), String(req.body?.name ?? '').slice(0, 200)); return { ok: true }; });

  // ---- making M4Bs ----
  app.get('/api/m4b', async () => ({ ready: await m4b.canMake(), jobs: m4b.listJobs() }));
  app.get('/api/m4b/sources', async () => ({ items: await m4b.sources() }));
  app.get<{ Querystring: { path?: string } }>('/api/m4b/inspect', async (req) => m4b.inspect(String(req.query.path ?? '')));
  app.post<{ Body: Record<string, unknown> | null }>('/api/m4b', async (req) => m4b.make(req.body ?? {}));
  app.delete<Id>('/api/m4b/:id', async (req) => { m4b.dropJob(req.params.id); return { ok: true }; });

  // ---- the web app ----
  if (existsSync(config.webDir)) {
    await app.register(fastifyStatic, {
      root: config.webDir, cacheControl: false,
      setHeaders: (res, path) => { res.header('Cache-Control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'); },
    });
  }
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/') || req.method !== 'GET' || !existsSync(config.webDir)) return reply.code(404).send({ error: 'Not found' });
    return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
  });
  return app;
}
