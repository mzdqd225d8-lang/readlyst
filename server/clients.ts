import { isAbsolute, join, normalize as normalizePath, relative } from 'node:path';
import { config } from './config.ts';
import { call, callJson, ServiceError } from './fetch.ts';
import type { Magnet } from './magnet.ts';
import { tokens } from './match.ts';
import { settings, type Settings } from './settings.ts';
import type { Release } from './types.ts';

type Row = Record<string, any>;

export interface Download {
  ref: string;
  progress: number;
  state: 'active' | 'complete' | 'failed';
  message: string | null;
  /** Where the client says the files are, as this container sees them. */
  path: string | null;
  /** The folders a torrent may be in, as the client names them: where it is saved, and where it waits until it is complete. */
  folders?: string[];
}

/** The share of words two release names have in common. */
export function nameOverlap(a: string, b: string): number {
  const [x, y] = [new Set(tokens(a)), new Set(tokens(b))];
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / Math.max(1, x.size + y.size - shared);
}

/** Turns the client's own path into the matching one under this container's downloads folder. */
export function localPath(clientPath: string, clientRoot: string): string | null {
  const root = normalizePath(clientRoot.replaceAll('\\', '/') || '/').replace(/\/+$/, '') || '/';
  const inside = relative(root, normalizePath(clientPath.replaceAll('\\', '/')));
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) return null;
  return join(config.downloadsDir, inside);
}

// ---- qBittorrent ----

let session = { for: '', cookie: '' };

async function qbittorrent(from: Settings, path: string): Promise<Row[]> {
  const { url, username, password } = from.qbittorrent;
  const headers = { referer: url, origin: url };
  const who = JSON.stringify([url, username, password]);
  const login = async () => {
    session = { for: who, cookie: '' };
    if (!username && !password) return;
    const res = await call(`${url}/api/v2/auth/login`, {
      service: 'qBittorrent', method: 'POST', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username, password }).toString(),
    });
    const text = await res.text();
    if (!res.ok || /fails/i.test(text)) { session.for = ''; throw new ServiceError('qBittorrent refused the username or password'); }
    session.cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  };
  const ask = () => callJson<Row[]>(`${url}/api/v2/${path}`, { service: 'qBittorrent', headers: { ...headers, ...(session.cookie ? { cookie: session.cookie } : {}) } });
  const reused = session.for === who;
  if (!reused) await login();
  try { return await ask(); } catch (err) {
    if (!reused || (err as ServiceError).status !== 403) throw err;
    await login();
    return ask();
  }
}

const WAITING: Record<string, string> = {
  stalledDL: 'Stalled, waiting for seeders', metaDL: 'Looking for someone who is sharing it', forcedMetaDL: 'Looking for someone who is sharing it',
  pausedDL: 'Paused in qBittorrent', stoppedDL: 'Paused in qBittorrent', queuedDL: 'Queued in qBittorrent',
};

const hashOf = (t: Row) => [t.hash, t.infohash_v1, t.infohash_v2].filter(Boolean).map((h: string) => h.toLowerCase());

async function findTorrent(release: Release, ref: string | null, grabbedAt: number): Promise<Download | null> {
  const s = settings();
  const all = await qbittorrent(s, 'torrents/info');
  const wanted = ref ?? release.infoHash;
  let hit = wanted ? all.find((t) => hashOf(t).includes(wanted)) : undefined;
  if (!hit && !ref) {
    hit = all.map((t) => ({ t, fit: nameOverlap(t.name ?? '', release.title), recent: t.added_on * 1000 > grabbedAt - 60_000 }))
      .filter(({ fit, recent }) => fit >= (recent ? 0.5 : 0.95)).sort((a, b) => b.fit - a.fit)[0]?.t;
  }
  if (!hit) return null;
  const failed = ['error', 'missingFiles'].includes(hit.state);
  const complete = hit.progress >= 1 && !['moving', 'checkingUP', 'checkingResumeData', 'checkingDL'].includes(hit.state);
  return {
    ref: String(hit.hash).toLowerCase(), progress: hit.progress ?? 0, state: failed ? 'failed' : complete ? 'complete' : 'active',
    message: failed ? `qBittorrent reports “${hit.state}”` : WAITING[hit.state] ?? null,
    path: hit.content_path ? localPath(hit.content_path, s.qbittorrent.path) : null,
    folders: [hit.save_path, hit.download_path].filter(Boolean),
  };
}

/** A few of the finished torrents and where they would be for Readlyst, to see whether both look at the same folder. */
export async function finishedDownloads(s: Settings): Promise<{ finished: { path: string; local: string | null }[]; savePath: string | null; saveInside: boolean }> {
  const all = await qbittorrent(s, 'torrents/info');
  const root = s.qbittorrent.path;
  const finished = all.filter((t) => t.progress >= 1 && t.content_path && !['missingFiles', 'error', 'moving'].includes(t.state))
    .sort((a, b) => (b.completion_on ?? 0) - (a.completion_on ?? 0)).slice(0, 25).map((t) => ({ path: String(t.content_path), local: localPath(t.content_path, root) }));
  const savePath = finished.length ? null : await qbittorrent(s, 'app/preferences').then((p) => String((p as Row).save_path ?? '') || null, () => null);
  return { finished, savePath, saveInside: savePath !== null && localPath(`${savePath}/x`, root) !== null };
}

/** Hands over a torrent file directly, for releases that didn't come through Prowlarr. */
export async function addTorrent(file: Buffer): Promise<void> {
  const s = settings();
  if (!s.qbittorrent.url) throw new ServiceError('This source gives torrents, so connect qBittorrent in Settings first');
  await qbittorrent(s, 'torrents/info?limit=1');
  await add(s, 'name="torrents"; filename="book.torrent"\r\nContent-Type: application/x-bittorrent', file);
}

/**
 * Hands over a magnet link, and tells whether it is new. One that is there already is left alone, so its download
 * can simply be followed. A new one waits once its list of files is known, until arrange() says which to download.
 */
export async function addMagnet(magnet: Magnet): Promise<boolean> {
  const s = settings();
  if (!s.qbittorrent.url) throw new ServiceError('Magnet links go to qBittorrent, so connect it under Settings > Downloads first');
  const there = async () => (await qbittorrent(s, 'torrents/info')).some((t) => hashOf(t).includes(magnet.hash));
  if (await there()) return false;
  try { await add(s, 'name="urls"', Buffer.from(magnet.uri), { stopCondition: 'MetadataReceived' }); } catch (err) {
    // A busy client may take the link and still answer too late, or not at all.
    if (!(await there().catch(() => false))) throw err;
  }
  return true;
}

export interface TorrentFile { index: number; name: string; size: number; progress: number; wanted: boolean }

/** What is inside a torrent. Empty until qBittorrent has found out from the people sharing it. */
export async function torrentFiles(hash: string): Promise<TorrentFile[]> {
  const list = await qbittorrent(settings(), `torrents/files?hash=${hash}`).catch((err: ServiceError) => { if (err.status === 404 || err.status === 409) return []; throw err; });
  return list.map((f, i) => ({ index: f.index ?? i, name: String(f.name).replaceAll('\\', '/'), size: f.size ?? 0, progress: f.progress ?? 0, wanted: f.priority !== 0 }));
}

/**
 * Has the files that were asked for downloaded, and starts the torrent if it was waiting for that. With "others" off,
 * the rest is left out, except what is already complete: that carries on being shared.
 */
export async function arrange(hash: string, files: TorrentFile[], wanted: Set<string>, others: boolean): Promise<void> {
  const s = settings();
  const priority = async (ids: number[], to: number) => {
    for (let i = 0; i < ids.length; i += 5000) await command(s, 'torrents/filePrio', { hash, id: ids.slice(i, i + 5000).join('|'), priority: String(to) });
  };
  await priority(files.filter((f) => wanted.has(f.name) && !f.wanted).map((f) => f.index), 1);
  if (!others) await priority(files.filter((f) => !wanted.has(f.name) && f.wanted && f.progress < 1).map((f) => f.index), 0);
}

export async function startTorrent(hash: string): Promise<void> {
  // Called "resume" before qBittorrent 5.
  await command(settings(), 'torrents/start', { hashes: hash }).catch((err: ServiceError) => { if (err.status !== 404) throw err; return command(settings(), 'torrents/resume', { hashes: hash }); });
}

async function command(s: Settings, path: string, form: Record<string, string>): Promise<void> {
  const res = await call(`${s.qbittorrent.url}/api/v2/${path}`, {
    service: 'qBittorrent', method: 'POST', body: new URLSearchParams(form).toString(),
    headers: { referer: s.qbittorrent.url, origin: s.qbittorrent.url, 'content-type': 'application/x-www-form-urlencoded', ...(session.cookie ? { cookie: session.cookie } : {}) },
  });
  if (!res.ok) throw new ServiceError(`qBittorrent answered ${res.status}`, res.status);
}

async function add(s: Settings, header: string, content: Buffer, more: Record<string, string> = {}): Promise<void> {
  const edge = `readlyst${Date.now()}`;
  const category = s.qbittorrent.category.replace(/[\r\n]/g, '');
  const fields = Object.entries({ ...(category ? { category } : {}), ...more });
  const body = Buffer.concat([
    Buffer.from(`${fields.map(([k, v]) => `--${edge}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join('')}--${edge}\r\nContent-Disposition: form-data; ${header}\r\n\r\n`),
    content, Buffer.from(`\r\n--${edge}--\r\n`),
  ]);
  const res = await call(`${s.qbittorrent.url}/api/v2/torrents/add`, {
    service: 'qBittorrent', method: 'POST', body,
    headers: { referer: s.qbittorrent.url, origin: s.qbittorrent.url, 'content-type': `multipart/form-data; boundary=${edge}`, ...(session.cookie ? { cookie: session.cookie } : {}) },
  });
  const text = await res.text();
  // Already having it is fine: the download can be followed all the same.
  if (res.status !== 409 && (!res.ok || /^fails/i.test(text))) throw new ServiceError(`qBittorrent didn't accept it${res.ok ? '' : ` (${res.status})`}`);
}

// ---- SABnzbd ----

async function sabnzbd(from: Settings, mode: string): Promise<Row> {
  const { url, apiKey } = from.sabnzbd;
  const params = new URLSearchParams({ mode, output: 'json', apikey: apiKey, limit: '200' });
  const body = await callJson<Row>(`${url}/api?${params}`, { service: 'SABnzbd' });
  if (body.status === false || body.error) throw new ServiceError(`SABnzbd: ${body.error ?? 'request refused'}`);
  return body;
}

async function findUsenet(release: Release, ref: string | null, grabbedAt: number): Promise<Download | null> {
  const s = settings();
  const fits = (id: string, name: string) => (ref ? id === ref : nameOverlap(name, release.title) >= 0.8);
  const queued = ((await sabnzbd(s, 'queue')).queue?.slots ?? []).find((q: Row) => fits(q.nzo_id, q.filename));
  if (queued) return { ref: queued.nzo_id, progress: Number(queued.percentage) / 100 || 0, state: 'active', message: null, path: null };
  const done = ((await sabnzbd(s, 'history')).history?.slots ?? [])
    .find((h: Row) => fits(h.nzo_id, h.name) && (ref || !h.completed || h.completed * 1000 > grabbedAt - 60_000));
  if (!done) return null;
  if (done.status === 'Failed') return { ref: done.nzo_id, progress: 1, state: 'failed', message: done.fail_message || 'SABnzbd could not complete it', path: null };
  if (done.status !== 'Completed') return { ref: done.nzo_id, progress: 0.99, state: 'active', message: 'Unpacking', path: null };
  return { ref: done.nzo_id, progress: 1, state: 'complete', message: null, path: done.storage ? localPath(done.storage, s.sabnzbd.path) : null };
}

interface Known { ref: string; name: string }
const torrentsNow = async (): Promise<Known[]> =>
  (await qbittorrent(settings(), 'torrents/info')).map((t) => ({ ref: String(t.hash).toLowerCase(), name: t.name ?? '' }));
const usenetNow = async (): Promise<Known[]> => {
  const [queue, history] = [await sabnzbd(settings(), 'queue'), await sabnzbd(settings(), 'history')];
  return [...(queue.queue?.slots ?? []), ...(history.history?.slots ?? [])].map((x: Row) => ({ ref: x.nzo_id, name: x.filename ?? x.name ?? '' }));
};

interface Tracker { name: string; find: typeof findTorrent; now: () => Promise<Known[]> }

/** The client that reports on this kind of release, when one is connected. */
export function trackerFor(protocol: Release['protocol']): Tracker | null {
  const s = settings();
  if (protocol === 'torrent' && s.qbittorrent.url) return { name: 'qBittorrent', find: findTorrent, now: torrentsNow };
  if (protocol === 'usenet' && s.sabnzbd.url && s.sabnzbd.apiKey) return { name: 'SABnzbd', find: findUsenet, now: usenetNow };
  return null;
}

let sending: Promise<unknown> = Promise.resolve();

/**
 * Sends a release and works out which download it became. A torrent's own name often has little in common
 * with its listing, so the reliable sign is what appeared in the client right after sending. Sends take
 * turns, so two requests are never mistaken for each other.
 */
export function sendAndIdentify(release: Release, send: () => Promise<void>): Promise<string | null> {
  const run = sending.then(async () => {
    const tracker = trackerFor(release.protocol);
    const before = tracker ? await tracker.now().then((l) => new Set(l.map((k) => k.ref)), () => null) : null;
    await send();
    if (!tracker || !before) return release.infoHash;
    if (release.protocol === 'torrent' && release.infoHash) return release.infoHash;
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const fresh = (await tracker.now().catch(() => [])).filter((k) => !before.has(k.ref));
      if (fresh.length === 1) return fresh[0]!.ref;
      // Something else was added in the same moment, so the names have to decide.
      const best = fresh.map((k) => ({ k, fit: nameOverlap(k.name, release.title) })).sort((a, b) => b.fit - a.fit)[0];
      if (best && best.fit >= 0.5) return best.k.ref;
    }
    return null;
  });
  sending = run.catch(() => undefined);
  return run;
}

export async function testQbittorrent(from: Settings): Promise<string> {
  if (!from.qbittorrent.url) throw new ServiceError('Enter the qBittorrent address first');
  const list = await qbittorrent(from, 'torrents/info?limit=500');
  return `Connected, ${list.length} ${list.length === 1 ? 'torrent' : 'torrents'}`;
}

export async function testSabnzbd(from: Settings): Promise<string> {
  if (!from.sabnzbd.url) throw new ServiceError('Enter the SABnzbd address first');
  await sabnzbd(from, 'queue');
  return 'Connected';
}
