import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { seriesDetail } from './books.ts';
import { config } from './config.ts';
import { db } from './db.ts';
import { ServiceError } from './fetch.ts';
import { cardsByIds } from './hardcover.ts';
import { bookFiles, clearSource, folderProblem, insideDownloads, isSettled, isWhole, listDownloads, listPack, listTorrent, sendToDock, spotDownload } from './importer.ts';
import { claimImport, decorate, orbitReadAt, ownedKinds, syncBookOrbit, syncLibraries, syncReport } from './library.ts';
import { clearDirect, DIRECT_DIR, directStatus, startDirect } from './direct.ts';
import { canMake, detailsOf, dropJob, jobOf, startJob } from './m4b.ts';
import { parseMagnet, type Magnet } from './magnet.ts';
import { pluginTorrent } from './plugins.ts';
import { packBook, pickBefore, Unsure, type PackBook } from './pack.ts';
import { grab } from './prowlarr.ts';
import { findReleases, hasSource } from './sources.ts';
import { seen } from './notify.ts';
import { settings } from './settings.ts';
import { addMagnet, addTorrent, arrange, localPath, sendAndIdentify, startTorrent, torrentFiles, trackerFor, type Download, type TorrentFile } from './clients.ts';
import type { Card, Kind, Release, RequestStatus, Words } from './types.ts';
import { isCadence, isNudge, isReminder, retimed, waitMs, waitText } from './waiting.ts';

type Row = Record<string, any>;
interface Request {
  id: number; hardcoverId: number; kind: Kind; status: RequestStatus; detail: string | null; progress: number | null;
  card: Card; releases: Release[]; release: Release | null; clientRef: string | null; dockName: string | null;
  grabbedAt: number | null; nextAt: number | null; checkDays: number | null; remindAt: number | null; createdAt: number; updatedAt: number;
}

const fromRow = (r: Row): Request => ({
  id: r.id, hardcoverId: r.hardcover_id, kind: r.kind, status: r.status, detail: r.detail, progress: r.progress,
  card: JSON.parse(r.card), releases: r.releases ? JSON.parse(r.releases) : [], release: r.release ? JSON.parse(r.release) : null,
  clientRef: r.client_ref, dockName: r.dock_name, grabbedAt: r.grabbed_at, nextAt: r.next_at, checkDays: r.check_days, remindAt: r.remind_at, createdAt: r.created_at, updatedAt: r.updated_at,
});

const bad = (message: string, statusCode = 400) => Object.assign(new Error(message), { statusCode });

function get(id: number): Request {
  const row = db.prepare('SELECT * FROM requests WHERE id = ?').get(id) as Row | undefined;
  if (!row) throw bad('That request no longer exists', 404);
  return fromRow(row);
}
export const isRequested = (hardcoverId: number, kind: Kind) => Boolean(db.prepare("SELECT 1 FROM requests WHERE hardcover_id = ? AND kind = ? AND status != 'done'").get(hardcoverId, kind));
const exists = (id: number) => Boolean(db.prepare('SELECT 1 FROM requests WHERE id = ?').get(id));

const COLUMNS: Record<string, string> = {
  status: 'status', detail: 'detail', progress: 'progress', releases: 'releases', release: 'release',
  clientRef: 'client_ref', dockName: 'dock_name', grabbedAt: 'grabbed_at', nextAt: 'next_at', checkDays: 'check_days', remindAt: 'remind_at',
};
function update(id: number, patch: Partial<Request>): void {
  const entries = Object.entries(patch).filter(([k]) => k in COLUMNS);
  const values = entries.map(([, v]) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v ?? null)) as (string | number | null)[];
  db.prepare(`UPDATE requests SET ${entries.map(([k]) => `${COLUMNS[k]} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...values, Date.now(), id);
}

export function view(r: Request) {
  const { card, ...rest } = r;
  // A plugin's own record can hold signed links, which are nobody's business but the server's.
  const plain = ({ plugin: _, pack: __, only: ___, ...x }: Release) => x;
  const { publicUrl, url } = settings().bookorbit;
  // Fresher than what the last round wrote down.
  const job = r.status === 'importing' ? jobOf(jobId(r.id)) : undefined;
  if (job && ['waiting', 'active'].includes(job.state)) Object.assign(rest, { detail: job.step, progress: job.progress });
  return { ...rest, releases: r.releases.map(plain), release: r.release && plain(r.release), inPack: Boolean(r.release?.pack?.path) || r.release?.choice === 'ask', nudge: isNudge(r), book: decorate([card])[0]!, dockUrl: publicUrl || url ? `${publicUrl || url}/book-dock` : null };
}
export const listRequests = () => (db.prepare('SELECT * FROM requests ORDER BY id DESC LIMIT 500').all() as Row[]).map((r) => {
  const { releases, ...rest } = view(fromRow(r));
  return { ...rest, releaseCount: releases.length };
});
export const getRequest = (id: number) => view(get(id));

export async function createRequest(hardcoverId: number, kind: Kind) {
  if (!hasSource(kind)) throw bad(`Connect Prowlarr or turn on a plugin with ${kind}s in Settings before requesting this`);
  const card = (await cardsByIds([hardcoverId])).get(hardcoverId);
  if (!card) throw bad('Hardcover has no book with that number', 404);
  // The card is the entry a merged duplicate now points to, so its number is the one to go by.
  const open = db.prepare("SELECT id FROM requests WHERE hardcover_id = ? AND kind = ? AND status != 'done'").get(card.id, kind) as Row | undefined;
  if (open) return getRequest(open.id);
  if (ownedKinds(card).includes(kind)) throw bad(`BookOrbit already has the ${kind} of this`, 409);
  const now = Date.now();
  const { lastInsertRowid } = db.prepare("INSERT INTO requests (hardcover_id, kind, status, card, created_at, updated_at) VALUES (?, ?, 'searching', ?, ?, ?)")
    .run(card.id, kind, JSON.stringify(card), now, now);
  queueSearch(Number(lastInsertRowid));
  return getRequest(Number(lastInsertRowid));
}

const LATE: RequestStatus[] = ['importing', 'done'];
/** Starting over leaves behind what the last download was and where it was saved. */
const AFRESH: Partial<Request> = { release: null, dockName: null, clientRef: null, grabbedAt: null, progress: null };
const handedOver = (r: Request) => ['docked', 'missing'].includes(r.status);
const tooLate = () => bad('This one has already been downloaded', 409);

export interface Ask { hardcoverId: number; kind: Kind; magnet: string; /** The link holds the whole series, not only this book. */ pack?: boolean }
export interface Asked { ids: number[]; searching: number; linked: number; skipped: number; failed: { title: string; kind: Kind; message: string }[] }

/** Several books and formats at once, each found by searching or through a magnet link of its own. */
export async function requestAll(asks: Ask[]): Promise<Asked> {
  // A mistyped link is caught before anything has been sent.
  const plan = asks.map((a) => ({ ...a, magnet: a.magnet.trim() ? parseMagnet(a.magnet) : null }));
  const cards = await cardsByIds(asks.map((a) => a.hardcoverId));
  const out: Asked = { ids: [], searching: 0, linked: 0, skipped: 0, failed: [] };
  // The same link given for several books can only be one torrent with all of them in it.
  const shared = new Map<string, Set<number>>();
  for (const { hardcoverId, magnet } of plan) if (magnet) shared.set(magnet.hash, (shared.get(magnet.hash) ?? new Set()).add(hardcoverId));
  const isPack = (a: (typeof plan)[number]) => Boolean(a.magnet && (a.pack || shared.get(a.magnet.hash)!.size > 1));
  const pack = await seriesOf(plan.filter(isPack).flatMap((a) => cards.get(a.hardcoverId) ?? []));
  const refused = new Set<string>();
  for (const ask of plan) {
    const { hardcoverId, kind, magnet } = ask;
    const card = cards.get(hardcoverId);
    if (!card || ownedKinds(card).includes(kind)) { out.skipped++; continue; }
    if (magnet && refused.has(magnet.hash)) continue;
    try {
      out.ids.push(magnet ? await requestByMagnet(card, kind, magnet, isPack(ask) ? pack : undefined) : (await createRequest(hardcoverId, kind)).id);
      if (magnet) out.linked++; else out.searching++;
    } catch (err) {
      // One refusal says it for every book that was going to use the same link.
      const all = isPack(ask) && err instanceof ServiceError;
      if (all) refused.add(magnet!.hash);
      out.failed.push({ title: all ? 'The whole-series link' : card.title, kind, message: (err as Error).message });
    }
  }
  // Nothing at all went through, so it reads better as one plain error.
  if (!out.ids.length && out.failed.length) throw bad(out.failed[0]!.message, 409);
  return out;
}

/** Every book in the series these belong to, so that a file of another one is never mistaken for a book that was asked for. */
async function seriesOf(cards: Card[]): Promise<PackBook[]> {
  const found = new Map(cards.map((c) => [c.id, packBook(c)]));
  for (const id of new Set(cards.flatMap((c) => c.series?.id ?? []))) {
    const series = await seriesDetail(id).catch(() => null);
    for (const c of [...(series?.main ?? []), ...(series?.extras ?? [])]) if (c.id && !found.has(c.id)) found.set(c.id, packBook({ ...c, id: c.id }));
  }
  return [...found.values()];
}

/** The books that may share this request's torrent, or undefined when it is only for this one. */
function packOf(r: Request): PackBook[] | undefined {
  const ref = r.clientRef;
  const others = ref ? (db.prepare('SELECT card FROM requests WHERE client_ref = ? AND hardcover_id != ?').all(ref, r.hardcoverId) as Row[]).map((x) => packBook(JSON.parse(x.card))) : [];
  if (!r.release?.pack && !others.length) return undefined;
  return [...new Map([...others, ...(r.release?.pack?.books ?? [])].map((b) => [b.id, b])).values()];
}

/** Whether another request still needs files from the same download. */
const isShared = (r: Request) => Boolean(r.clientRef && db.prepare("SELECT 1 FROM requests WHERE client_ref = ? AND id != ? AND status NOT IN ('docked', 'missing', 'done')").get(r.clientRef, r.id));

/** Every request that gets its files from this torrent. */
const sharing = (hash: string): Request[] => (db.prepare('SELECT * FROM requests WHERE client_ref = ?').all(hash) as Row[]).map(fromRow);

/** Has qBittorrent download these files for a request, or everything when none are named. */
async function claim(r: Request, hash: string, files: TorrentFile[], only: string[] | null): Promise<void> {
  const others = sharing(r.clientRef!).filter((x) => x.id !== r.id && x.release?.choice === 'done');
  // Only the first to choose leaves files out. By the next one, the reader may have ticked more of them in qBittorrent.
  const keepRest = !only || !r.release!.ours || others.length > 0;
  if (only || r.release!.ours) await arrange(hash, files, new Set(only ?? files.map((f) => f.name)), keepRest);
  if (r.release!.ours && !others.length) await startTorrent(hash);
  if (!overtaken(r)) update(r.id, { release: { ...r.release!, choice: 'done', only: only ?? undefined }, status: 'downloading', progress: null, detail: only ? `Downloading only this book’s ${only.length === 1 ? 'file' : `${only.length} files`}` : 'Downloading in qBittorrent' });
}

/** Works out which files of a magnet link's torrent are the book, before any of the rest is downloaded. False while its list of files isn't known. */
async function chooseInTorrent(r: Request, hash: string): Promise<boolean> {
  const files = await torrentFiles(hash);
  if (!files.length) return false;
  const pack = r.release!.pack?.books;
  let only: string[] | null;
  try { only = pickBefore(files.map((f) => f.name), r.card, r.kind, pack ?? (await seriesOf([r.card])), Boolean(pack)); } catch (err) {
    if (err instanceof Unsure && !overtaken(r)) update(r.id, { release: { ...r.release!, choice: 'ask' } });
    throw err;
  }
  if (!overtaken(r)) await claim(r, hash, files, only);
  return true;
}

/** Files that can't be told apart need a person; anything else is a failure. */
const stopped = (err: unknown): Partial<Request> => ({ status: err instanceof Unsure ? 'pick_files' : 'failed', detail: (err as Error).message });

/** Gets a book from a magnet link the reader found, in place of a search. One already asked for switches over to it. */
async function requestByMagnet(card: Card, kind: Kind, magnet: Magnet, pack?: PackBook[]): Promise<number> {
  const openId = () => (db.prepare("SELECT id FROM requests WHERE hardcover_id = ? AND kind = ? AND status != 'done'").get(card.id, kind) as Row | undefined)?.id as number | undefined;
  const open = openId();
  if (open && [...LATE, 'docked'].includes(get(open).status)) throw tooLate();
  // Nothing is recorded until qBittorrent has taken it, so a refusal leaves everything as it was.
  const fresh = await addMagnet(magnet);
  let id = openId();
  if (!id) {
    const now = Date.now();
    id = Number(db.prepare("INSERT INTO requests (hardcover_id, kind, status, card, created_at, updated_at) VALUES (?, ?, 'choose', ?, ?, ?)")
      .run(card.id, kind, JSON.stringify(card), now, now).lastInsertRowid);
  }
  await followMagnet(id, magnet, fresh, pack);
  return id;
}

export async function useMagnet(id: number, text: string) {
  const magnet = parseMagnet(text);
  if (LATE.includes(get(id).status)) throw tooLate();
  await followMagnet(id, magnet, await addMagnet(magnet));
  return getRequest(id);
}

async function followMagnet(id: number, magnet: Magnet, fresh: boolean, pack?: PackBook[]): Promise<void> {
  const take = () => {
    const r = get(id);
    if (LATE.includes(r.status)) throw tooLate();
    clearDirect(id);
    // The link itself isn't kept: it can carry a private tracker key, and the hash is enough to follow it.
    const release: Release = {
      guid: `magnet:${magnet.hash}`, indexerId: 0, indexer: 'Your magnet link', title: magnet.name ?? `${r.card.title} ${r.card.authors[0] ?? ''}`.trim(),
      size: magnet.size, protocol: 'torrent', seeders: null, ageDays: null, infoHash: magnet.hash, infoUrl: null, format: null, match: 'partial', notes: [], score: 0, choice: 'wait', ours: fresh || sharing(magnet.hash).some((x) => x.id !== id && x.release?.ours),
      ...(pack ? { pack: { books: pack } } : {}),
    };
    update(id, { status: 'downloading', release, grabbedAt: Date.now(), clientRef: magnet.hash, dockName: null, progress: null, nextAt: null, detail: 'Sent to qBittorrent. Readlyst picks out this book once the list of files arrives.' });
  };
  // A search can take a minute and has nothing to finish once there is a link, so it is overtaken rather than waited for.
  if (['searching', 'not_found'].includes(get(id).status)) take();
  else await exclusive(id, async () => take());
}

/** True when a magnet link took over while this step was still waiting for an answer. */
const overtaken = (r: Request) => !exists(r.id) || get(r.id).grabbedAt !== r.grabbedAt;

// Asking for a whole series at once shouldn't send every search to the sources in the same second.
const waitingSearches = new Set<number>();
let searching = 0;
function queueSearch(id?: number): void {
  if (id) waitingSearches.add(id);
  while (searching < 2 && waitingSearches.size) {
    const [next] = waitingSearches;
    waitingSearches.delete(next!);
    searching++;
    void work(next!).finally(() => { searching--; queueSearch(); });
  }
}

export function deleteRequest(id: number): void {
  stopMaking(id);
  clearDirect(id);
  db.prepare('DELETE FROM requests WHERE id = ?').run(id);
}

// ---- moving a request along ----

const busy = new Map<number, Promise<unknown>>();
/** One step at a time per request, so a click and the timer never both send the same release. Clicks wait their turn. */
async function exclusive<T>(id: number, fn: () => Promise<T>): Promise<T> {
  while (busy.has(id)) await busy.get(id)!.catch(() => undefined);
  const run = fn();
  busy.set(id, run);
  try { return await run; } finally { busy.delete(id); }
}

async function work(id: number): Promise<void> {
  if (busy.has(id) || !exists(id)) return;
  await exclusive(id, async () => {
    const r = get(id);
    try {
      if (r.status === 'searching') await search(r);
      else if (r.status === 'not_found' && (r.nextAt ?? 0) <= Date.now()) await search(r);
      else if (r.status === 'downloading') await follow(r);
      else if (r.status === 'importing') await (making.has(id) ? finishMaking(r) : deliver(r, null));
      else if (r.status === 'docked') await checkImport(r);
      else if (r.status === 'missing' && claimImport(r.card, r.kind)) update(id, { status: 'done', detail: null });
    } catch (err) {
      if (!overtaken(r)) update(id, stopped(err));
    }
  }).catch(() => undefined);
}

const HOUR = 36e5;

const OTHERS = 'Only found books with this title by other authors.';
const NOTHING = 'Nothing in your sources yet.';
const notOut = (r: Request) => Boolean(r.card.releaseDate && r.card.releaseDate > new Date().toISOString().slice(0, 10));
/** What a request that found nothing says, and when it looks again. */
const waiting = (r: Request, why: string, problems: string[]): Partial<Request> => ({
  status: 'not_found', nextAt: Date.now() + waitMs(r.checkDays, notOut(r)), detail: [why, waitText(r.checkDays, notOut(r)), ...problems].join(' '),
});

/** How often to look again, and when to tell the reader to try elsewhere. Leaving one out keeps it as it is. */
export function setWaiting(id: number, wish: { checkDays?: unknown; remindDays?: unknown }) {
  const r = get(id);
  if (r.status !== 'not_found') throw bad('This one isn’t waiting for a source any more', 409);
  const patch: Partial<Request> = {};
  if (wish.checkDays !== undefined) {
    if (!isCadence(wish.checkDays)) throw bad('Pick how often to check from the list');
    Object.assign(patch, { checkDays: wish.checkDays, nextAt: Date.now() + waitMs(wish.checkDays, notOut(r)), detail: retimed(r.detail, waitText(wish.checkDays, notOut(r))) });
  }
  if (wish.remindDays !== undefined) {
    if (!isReminder(wish.remindDays)) throw bad('Pick when to be reminded from the list');
    patch.remindAt = wish.remindDays === null ? null : Date.now() + wish.remindDays * 24 * HOUR;
  }
  if (Object.keys(patch).length) update(id, patch);
  return getRequest(id);
}

async function search(r: Request): Promise<void> {
  let releases: Release[];
  let problems: string[];
  let hidden: string[];
  try {
    ({ releases, problems, hidden } = await findReleases(r.card, r.kind));
  } catch (err) {
    // Sources being down for a while shouldn't end a request that has been waiting for weeks.
    if (r.status !== 'not_found') throw err;
    if (overtaken(r)) return;
    update(r.id, { detail: (err as Error).message, nextAt: Date.now() + HOUR });
    return;
  }
  if (overtaken(r)) return;
  if (!releases.length) {
    update(r.id, { ...waiting(r, notOut(r) ? 'Not out yet.' : NOTHING, [...hidden, ...problems]), releases: [] });
    return;
  }
  if (releases.every((x) => x.otherAuthor)) {
    // Books that merely share the title aren't a find, so the request stays open and keeps being checked.
    update(r.id, { ...waiting(r, OTHERS, [...hidden, ...problems]), releases });
    return;
  }
  update(r.id, { releases });
  const { autoGrab, freeOnly } = settings().requests;
  const exact = releases.filter((x) => x.match === 'exact');
  const best = freeOnly ? exact.find((x) => !costs(x)) : exact[0];
  if (autoGrab && best) await send(r, best);
  else update(r.id, { status: 'choose', detail: pickText(releases, exact) });
}

/** Freeleech for this reader is free even when it is VIP, because Prowlarr takes their class into account. */
const costs = (x: Release) => x.terms === 'full' || x.terms === 'half' || (x.vip && x.terms !== 'free');

/** What the reader is choosing between, and whether what was found costs ratio or is only for VIPs. */
export function pickText(releases: Release[], exact: Release[]): string {
  const said = exact.length ? 'Pick the release you want.' : 'No release matches for certain. Pick the right one if it’s here, or try a manual search.';
  const offers = exact.length ? exact : releases;
  if (!offers.length || !offers.every(costs)) return said;
  const sites = [...new Set(offers.map((x) => x.indexer))].join(' and ');
  return `Found on ${sites}, but ${offers.every((x) => x.vip) ? 'it’s for VIPs' : 'it isn’t freeleech'}. ${said}`;
}

async function send(r: Request, release: Release): Promise<void> {
  const grabbedAt = Date.now();
  clearDirect(r.id);
  if (release.protocol === 'direct') {
    startDirect(r.id, release);
    update(r.id, { status: 'downloading', release, grabbedAt, clientRef: null, progress: null, detail: `Getting it from ${release.indexer}` });
    return;
  }
  let clientRef: string | null;
  if (release.plugin) clientRef = await sendAndIdentify(release, async () => addTorrent(await pluginTorrent(release)));
  else try {
    clientRef = await sendAndIdentify(release, () => grab(release));
  } catch (err) {
    if ((err as ServiceError).status !== 404) throw err;
    // Prowlarr only remembers search results for a while, so look again and send the same release.
    const again = (await findReleases(r.card, r.kind, release.asked)).releases.find((x) => x.guid === release.guid && x.indexerId === release.indexerId);
    if (!again) throw new Error('That release is no longer on the indexer. Search again.');
    clientRef = await sendAndIdentify(again, () => grab(again));
  }
  if (overtaken(r)) return;
  update(r.id, { status: 'downloading', release, grabbedAt, clientRef, progress: null, detail: 'Sent to your download client' });
}

async function follow(r: Request): Promise<void> {
  const release = r.release!;
  if (release.protocol === 'direct') return followDirect(r, release);
  const grabbedAt = r.grabbedAt ?? r.createdAt;
  const tracker = trackerFor(release.protocol);
  let path: string | null = null;
  if (tracker) {
    let found;
    try { found = await tracker.find(release, r.clientRef, grabbedAt); } catch (err) {
      update(r.id, { detail: `${(err as Error).message}. Still trying.` });
      return;
    }
    if (found && release.choice && release.choice !== 'done') {
      // qBittorrent may file it under another of its hashes than the one in the link.
      if (found.ref !== r.clientRef) { db.prepare('UPDATE requests SET client_ref = ? WHERE client_ref = ?').run(found.ref, r.clientRef); r = get(r.id); }
      let chosen;
      try { chosen = await chooseInTorrent(r, found.ref); } catch (err) {
        if (!(err instanceof ServiceError)) throw err;
        update(r.id, { detail: `${err.message}. Still trying.` });
        return;
      }
      if (chosen) return;
    }
    if (found?.state === 'failed') throw new Error(found.message ?? 'The download failed');
    if (found && release.only) return followFiles(r, found, release.only);
    if (found?.state === 'active') {
      update(r.id, { clientRef: found.ref, progress: found.progress, detail: found.message ?? `Downloading in ${tracker.name}` });
      return;
    }
    // Without its list of files, a torrent can't be finished, whatever its state says.
    if (found && release.choice && release.choice !== 'done') { update(r.id, { detail: 'Waiting for the list of files' }); return; }
    if (found) {
      path = found.path;
      update(r.id, { clientRef: found.ref, progress: 1 });
      if (!path) throw new Error(`${tracker.name} finished it, but outside the folder path set in Settings. Check that path, then retry.`);
      if (!(await insideDownloads(path).catch(() => null))) throw new Error(`${tracker.name} finished it, but Readlyst can't see ${path}. Check that both use the same downloads folder.`);
    }
  }
  if (!path) {
    const problem = (await folderProblem()).downloads;
    if (problem) { update(r.id, { detail: `${problem}, so Readlyst can't tell when this finishes` }); return; }
    path = await spotDownload(release, r.card, r.kind, grabbedAt);
    if (!path) {
      const waited = Date.now() - grabbedAt;
      update(r.id, waited > 24 * HOUR
        ? { status: 'pick_files', detail: 'Readlyst hasn’t recognised the finished download. Pick it from your downloads folder.' }
        : { detail: tracker && waited > 10 * 60e3 ? `Not showing in ${tracker.name} yet` : 'Waiting for the finished files' });
      return;
    }
    if (!(await isSettled(path))) { update(r.id, { detail: 'Files are arriving' }); return; }
  }
  await deliver(get(r.id), path, undefined, true);
}

/** Follows only this book's files, so it neither waits for the rest of the torrent nor trusts what was said before they were added. */
async function followFiles(r: Request, found: Download, only: string[]): Promise<void> {
  const mine = (await torrentFiles(found.ref).catch(() => [])).filter((f) => only.includes(f.name));
  if (mine.length < only.length) { update(r.id, { detail: 'Waiting for qBittorrent' }); return; }
  const total = mine.reduce((n, f) => n + f.size, 0);
  const progress = total ? mine.reduce((n, f) => n + f.size * f.progress, 0) / total : 1;
  if (mine.some((f) => f.progress < 1)) { update(r.id, { progress, detail: found.message && progress === 0 ? found.message : `Downloading only this book’s ${only.length === 1 ? 'file' : `${only.length} files`}` }); return; }
  const root = settings().qbittorrent.path;
  const places = (found.folders ?? []).map((dir) => mine.map((f) => localPath(`${dir}/${f.name}`, root)));
  for (const paths of places) {
    if (!(await Promise.all(paths.map((p, i) => (p ? isWhole(p, mine[i]!.size) : false)))).every(Boolean)) continue;
    update(r.id, { progress: 1 });
    return deliver(get(r.id), paths[0]!, undefined, false, false, paths as string[]);
  }
  if (found.state !== 'complete') { update(r.id, { progress: 1, detail: 'Waiting for qBittorrent to finish with the files' }); return; }
  if (!places.some((paths) => paths.every(Boolean))) throw new Error('qBittorrent finished it, but outside the folder path set in Settings. Check that path, then retry.');
  throw new Error(`qBittorrent finished it, but Readlyst can’t see ${places[0]?.[0]}. Check that both use the same downloads folder.`);
}

async function followDirect(r: Request, release: Release): Promise<void> {
  const job = directStatus(r.id);
  // Nothing under way means Readlyst restarted or this is a retry, so fetch it again.
  if (!job) return startDirect(r.id, release);
  if (job.state === 'failed') { clearDirect(r.id); throw new Error(job.error!); }
  if (job.state !== 'done') {
    update(r.id, { progress: job.progress, detail: job.state === 'waiting' ? 'Waiting for other downloads to finish' : `Downloading from ${release.indexer}` });
    return;
  }
  // While an M4B is being made from them, the files are still needed.
  try { await deliver(r, job.path, DIRECT_DIR); } finally { if (!making.has(r.id)) clearDirect(r.id); }
}

const jobId = (id: number) => `request-${id}`;
/** Requests whose MP3s are being made into one M4B, and how to hand them over as they are if that doesn't work out. */
const making = new Map<number, { path: string; folder?: string; whole: boolean; only?: string[]; real: string; used: string[] }>();
function stopMaking(id: number): void { making.delete(id); dropJob(jobId(id)); }

/** Starts making an M4B when the reader wants that and the download is all MP3s. */
async function tryMaking(r: Request, path: string, folder: string | undefined, whole: boolean, pack: PackBook[] | undefined, only?: string[]): Promise<boolean> {
  if (r.kind !== 'audiobook' || !settings().requests.makeM4b || !(await canMake())) return false;
  const { real, chosen, extras, base } = await bookFiles(path, r.card, r.kind, folder, pack, only);
  if (chosen.some((f) => !/\.mp3$/i.test(f))) return false;
  const details = await detailsOf(r.card);
  if (!exists(r.id)) return true;
  making.set(r.id, { path, folder, whole, only, real, used: [...chosen, ...extras] });
  startJob(jobId(r.id), { root: base, files: [...chosen, ...extras], order: 'name', details });
  update(r.id, { status: 'importing', detail: 'Making one M4B', progress: 0 });
  return true;
}

async function finishMaking(r: Request): Promise<void> {
  const job = jobOf(jobId(r.id));
  const from = making.get(r.id)!;
  if (job && ['waiting', 'active'].includes(job.state)) return;
  stopMaking(r.id);
  if (job?.state === 'done') {
    update(r.id, { status: 'docked', dockName: job.dockName, progress: 1, detail: 'One M4B with chapters, in BookOrbit’s Book Dock and ready to import' });
    if (from.folder) clearDirect(r.id);
    else if (takesAway(r)) await clearSource(from.real, from.used);
    return;
  }
  // The book matters more than its format.
  try {
    await deliver(r, from.path, from.folder, from.whole, true, from.only);
    if (exists(r.id)) update(r.id, { detail: `Saved as MP3s, because the M4B couldn’t be made: ${job?.error ?? 'it was interrupted'}` });
  } finally { if (from.folder) clearDirect(r.id); }
}

/** Taking files away would break the torrent for the other books that still have to come out of it. */
function takesAway(r: Request): boolean {
  const { transfer } = settings().requests;
  return !isShared(r) && (transfer === 'move' || (transfer === 'auto' && r.release?.protocol === 'usenet'));
}

async function deliver(r: Request, path: string | null, folder?: string, whole = false, asIs = false, only?: string[]): Promise<void> {
  if (!path) {
    // Restarted halfway through a copy: the dot folder is swept at startup, so begin that step again.
    update(r.id, { status: r.release ? 'downloading' : 'pick_files' });
    return;
  }
  const problem = (await folderProblem()).dock;
  if (problem) throw new Error(problem);
  const pack = whole ? packOf(r) : undefined;
  // Remembered so that its files can be offered one by one if this book can't be told apart.
  if (pack) update(r.id, { release: { ...r.release!, pack: { books: pack, path } } });
  update(r.id, { status: 'importing', detail: 'Copying to BookOrbit', progress: 1 });
  if (!asIs && (await tryMaking(r, path, folder, whole, pack, only))) return;
  const dockName = await sendToDock(path, r.card, r.kind, takesAway(r) || Boolean(folder), folder, pack, only);
  if (exists(r.id)) update(r.id, { status: 'docked', dockName, detail: 'In BookOrbit’s Book Dock, ready to import' });
}

const leftDock = new Map<number, number>();
let askedOrbitAt = 0;

/** A book that has left the Book Dock was most likely just imported, so BookOrbit is asked straight away. */
async function checkImport(r: Request): Promise<void> {
  const finish = () => { leftDock.delete(r.id); update(r.id, { status: 'done', detail: null }); };
  if (ownedKinds(r.card).includes(r.kind)) return finish();
  const there = r.dockName ? await lstat(join(config.dockDir, r.dockName)).then(() => true, (err: NodeJS.ErrnoException) => err.code !== 'ENOENT') : true;
  const { url, apiKey } = settings().bookorbit;
  if (there || !url || !apiKey) { leftDock.delete(r.id); return; }
  if (!leftDock.has(r.id)) leftDock.set(r.id, Date.now());
  // Eager for ten minutes; after that the ordinary sync is soon enough.
  if (Date.now() - leftDock.get(r.id)! < 10 * 60e3 && Date.now() - askedOrbitAt > 20_000) {
    askedOrbitAt = Date.now();
    await syncBookOrbit();
  }
  if (!exists(r.id)) return;
  if (claimImport(r.card, r.kind)) return finish();
  const left = leftDock.get(r.id)!;
  // Only once BookOrbit has been read well after the file went, so a slow import is never called missing.
  if (Date.now() - left > 10 * 60e3 && orbitReadAt() > left + 5 * 60e3) {
    leftDock.delete(r.id);
    update(r.id, { status: 'missing', detail: 'It left the Book Dock, but hasn’t appeared in your BookOrbit library. The file may have been deleted. Search for it again, or mark it as imported if you have it.' });
    return;
  }
  update(r.id, { detail: 'It has left the Book Dock. Waiting for it to appear in your BookOrbit library.' });
}

export const chooseRelease = (id: number, guid: string, indexerId: number) => exclusive(id, async () => {
  const r = get(id);
  if (LATE.includes(r.status) || r.status === 'docked') throw tooLate();
  const release = r.releases.find((x) => x.guid === guid && x.indexerId === indexerId);
  if (!release) throw bad('That release is no longer listed. Search again.');
  try { await send(r, release); } catch (err) { update(id, { status: 'failed', detail: (err as Error).message }); }
  seen(id);
  return getRequest(id);
});

export const searchAgain = (id: number, words?: Words) => exclusive(id, async () => {
  const r = get(id);
  if (r.status === 'importing') throw bad('The files are being copied right now', 409);
  const { releases, problems, hidden } = await findReleases(r.card, r.kind, words);
  // A search of one's own that finds nothing is only a wrong guess, so everything stays as it was.
  if (words && !releases.length) throw bad([`Nothing found for “${[words.title, words.author].filter(Boolean).join(', ')}”. Try fewer words, or leave out the author.`, ...problems].join(' '), 404);
  if (words && LATE.includes(get(id).status)) throw tooLate();
  clearDirect(id);
  if (handedOver(r)) { leftDock.delete(id); update(id, AFRESH); }
  // Searching again always hands the choice over: the automatic pick has had its turn.
  update(id, releases.length && !(!words && releases.every((x) => x.otherAuthor))
    ? { status: 'choose', releases, detail: [pickText(releases, releases.filter((x) => x.match === 'exact')), ...problems].join(' '), nextAt: null }
    : { ...waiting(r, releases.length ? OTHERS : NOTHING, [...hidden, ...problems]), releases });
  seen(id);
  return getRequest(id);
});

/** Picks up a failed request where it stopped: the hand-off if a release was sent, otherwise the search. */
export function retry(id: number) {
  const r = get(id);
  if (r.status === 'missing') {
    if (!r.release || !r.grabbedAt) throw bad('Search for it again instead', 409);
    update(id, { status: 'downloading', dockName: null, detail: 'Checking the download again' });
    void work(id);
    return getRequest(id);
  }
  if (!['failed', 'not_found'].includes(r.status)) throw bad('Only a stopped request can be retried', 409);
  update(id, r.status === 'failed' && r.grabbedAt ? { status: 'downloading', detail: 'Checking the download again' } : { status: 'searching', detail: null });
  if (r.status === 'failed' && r.grabbedAt) void work(id); else queueSearch(id);
  return getRequest(id);
}

/** For a book that is in BookOrbit under a name Readlyst doesn't recognise. */
export function markImported(id: number) {
  if (!handedOver(get(id))) throw bad('Only a book that was handed to BookOrbit can be marked as imported', 409);
  leftDock.delete(id);
  update(id, { status: 'done', detail: null });
  return getRequest(id);
}

/** Clears what the Completed list shows: books with nothing left to do in any format. Only the entries go, never a file. */
export function clearCompleted(): number {
  return Number(db.prepare("DELETE FROM requests WHERE status = 'done' AND hardcover_id NOT IN (SELECT hardcover_id FROM requests WHERE status != 'done')").run().changes);
}

export async function pickable(id?: number) {
  const asking = id ? get(id) : undefined;
  if (asking?.release?.choice === 'ask') return listTorrent(await torrentFiles(asking.clientRef!), asking.kind, asking.card.title);
  const problem = (await folderProblem()).downloads;
  if (problem) throw bad(problem);
  const inside = id ? get(id).release?.pack?.path : undefined;
  const items = inside ? await listPack(inside, get(id!).kind).catch(() => []) : [];
  return items.length ? items : listDownloads();
}

export const pickFiles = (id: number, entry: string) => exclusive(id, async () => {
  const r = get(id);
  if (['importing', 'docked', 'done'].includes(r.status)) throw bad('This one has already been handed to BookOrbit', 409);
  if (r.release?.choice === 'ask') {
    const files = await torrentFiles(r.clientRef!);
    const only = files.filter((f) => f.name === entry || f.name.startsWith(`${entry}/`)).map((f) => f.name);
    if (!only.length) throw bad('That isn’t in the torrent any more. Open this page again.', 409);
    await claim(r, r.clientRef!, files, only);
    seen(id);
    return getRequest(id);
  }
  const path = await insideDownloads(join(config.downloadsDir, entry)).catch(() => { throw bad('Readlyst can’t find that in the downloads folder'); });
  clearDirect(id);
  try { await deliver(r, path); } catch (err) { update(id, stopped(err)); }
  seen(id);
  return getRequest(id);
});

let ticking = false;
export async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const rows = db.prepare("SELECT id, status FROM requests WHERE status IN ('searching','downloading','importing','docked','missing') OR (status = 'not_found' AND next_at <= ?) ORDER BY id").all(Date.now()) as { id: number; status: RequestStatus }[];
    // Searches can take a minute each, so they queue on the side and never hold up downloads that are ready.
    for (const { id, status } of rows) if (status === 'searching' || status === 'not_found') queueSearch(id); else await work(id);
    // BookOrbit decides when a docked book becomes a library book, so keep looking while any wait there.
    const age = Date.now() - (syncReport().at ?? 0);
    const docked = db.prepare("SELECT 1 FROM requests WHERE status = 'docked'").get();
    const s = settings();
    if ((s.hardcover.token || s.bookorbit.apiKey) && age > (docked ? 10 * 60e3 : 6 * HOUR)) void syncLibraries();
  } finally {
    ticking = false;
  }
}
