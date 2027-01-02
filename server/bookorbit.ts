import { call, callJson, ServiceError } from './fetch.ts';
import { AUDIO_FORMATS } from './match.ts';
import { settings, type Settings } from './settings.ts';
import type { OrbitBook } from './types.ts';

type Row = Record<string, any>;
const COMIC = ['cbz', 'cbr', 'cb7', 'cbt'];

function connection(from: Settings = settings()) {
  const { url, apiKey } = from.bookorbit;
  if (!url || !apiKey) throw new ServiceError('BookOrbit is not connected yet');
  return { url, headers: { 'X-Api-Key': apiKey, accept: 'application/json' } };
}

export async function testBookOrbit(from: Settings): Promise<string> {
  const { url, headers } = connection(from);
  const me = await callJson<Row>(`${url}/api/v1/auth/me`, { service: 'BookOrbit', headers });
  const page = await query(0, 1, from);
  const name = me.username ?? me.user?.username ?? me.name;
  return `Connected${name ? ` as ${name}` : ''}, ${page.total} ${page.total === 1 ? 'book' : 'books'}`;
}

function query(page: number, size: number, from?: Settings): Promise<{ items: Row[]; total: number }> {
  const { url, headers } = connection(from);
  return callJson(`${url}/api/v1/books/query`, {
    service: 'BookOrbit', method: 'POST', timeoutMs: 60_000,
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ sort: [{ field: 'addedAt', dir: 'desc' }], pagination: { page, size } }),
  });
}

export function toOrbitBook(row: Row): OrbitBook {
  const files = (row.files ?? []).filter((f: Row) => f.format && (!f.role || f.role === 'primary' || f.role === 'content'));
  const formats = [...new Set<string>(files.map((f: Row) => String(f.format).toLowerCase()))];
  const kinds = new Set(formats.map((f) => (AUDIO_FORMATS.includes(f) ? 'audiobook' : COMIC.includes(f) ? 'comic' : 'ebook')));
  return {
    id: row.id, title: row.title ?? 'Untitled', subtitle: row.subtitle ?? null, authors: row.authors ?? [],
    formats, kinds: [...kinds], hardcoverSlug: row.hardcoverId ?? null, isbn13: row.isbn13 ?? null,
    series: row.seriesName ?? null, seriesIndex: row.seriesIndex == null ? null : Number(row.seriesIndex) || null,
    year: row.publishedYear ?? null, genres: row.genres ?? [], hasCover: Boolean(row.hasCover),
    coverVersion: String(row.coverVersion ?? ''), addedAt: row.addedAt ?? null,
    tags: row.tags ?? [], lockedFields: row.lockedFields ?? [], present: !row.status || row.status === 'present',
  };
}

export async function allOrbitBooks(): Promise<OrbitBook[]> {
  const books = new Map<number, OrbitBook>();
  for (let page = 0; page < 5000; page++) {
    const { items, total } = await query(page, 200);
    for (const row of items) books.set(row.id, toOrbitBook(row));
    if (!items.length || (page + 1) * 200 >= total) break;
  }
  return [...books.values()];
}

export async function orbitDetail(id: number): Promise<Row> {
  const { url, headers } = connection();
  return callJson<Row>(`${url}/api/v1/books/${id}`, { service: 'BookOrbit', headers });
}

export async function orbitCover(id: number): Promise<Response> {
  const { url, headers } = connection();
  return call(`${url}/api/v1/books/${id}/thumbnail`, { service: 'BookOrbit', headers: { ...headers, accept: 'image/*' } });
}

export function orbitLink(id: number): string | null {
  const { publicUrl, url } = settings().bookorbit;
  const base = publicUrl || url;
  return base ? `${base}/book/${id}` : null;
}

// ---- genres and tags ----

let nextCall = 0;
/** BookOrbit allows 120 calls a minute, and the rest of Readlyst needs some of them. */
async function spaced(gapMs = 600): Promise<void> {
  const wait = nextCall - Date.now();
  nextCall = Math.max(Date.now(), nextCall) + gapMs;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

const NO_EDIT = 'Readlyst’s BookOrbit key can’t edit books. Make a new key with “Read and write” access and the “Edit metadata” permission, and enter it in Settings.';
/** The key is the problem, so the same would happen with every other book. */
export class KeyRefused extends ServiceError {}

async function patch(path: string, body: unknown): Promise<Response> {
  const { url, headers } = connection();
  return call(`${url}/api/v1/books/${path}`, { service: 'BookOrbit', method: 'PATCH', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

/** Writes genres and tags. With `lockedFields`, BookOrbit's list of locked fields is replaced too. */
export async function saveLabels(id: number, metadata: { genres?: string[]; tags?: string[] }, lockedFields: string[] | null): Promise<Row> {
  await spaced();
  const res = await (lockedFields ? patch(`${id}/metadata-and-locks`, { metadata, lockedFields }) : patch(`${id}/metadata`, metadata));
  const text = await res.text();
  if (res.status === 401) throw new KeyRefused('BookOrbit refused the key. It may have expired.', 401);
  if (res.status === 403) throw new KeyRefused(NO_EDIT, 403);
  if (!res.ok) throw new ServiceError(res.status === 429 ? 'BookOrbit is getting too many requests. Try again in a minute.' : `BookOrbit answered ${res.status}`, res.status);
  return JSON.parse(text) as Row;
}

export async function labelsNow(id: number): Promise<Row> {
  await spaced();
  return orbitDetail(id);
}

/** Why the key can't change books, or null when it can. */
export async function editProblem(): Promise<string | null> {
  const { url, headers } = connection();
  const me = await callJson<Row>(`${url}/api/v1/auth/me`, { service: 'BookOrbit', headers });
  const may: unknown = me.permissions ?? me.user?.permissions;
  if (Array.isArray(may) && !may.includes('*') && !may.includes('library_edit_metadata')) return NO_EDIT;
  // A key that may only read still lists its permissions. There is no book 0, so this changes nothing either way.
  const res = await patch('0/metadata', {});
  void res.body?.cancel();
  return res.status === 403 ? NO_EDIT : null;
}

/** The metadata sources that are turned on in BookOrbit. */
export async function orbitProviders(): Promise<string[]> {
  const { url, headers } = connection();
  return (await callJson<Row[]>(`${url}/api/v1/metadata-fetch/providers`, { service: 'BookOrbit', headers })).map((p) => String(p.key));
}

/** What one of BookOrbit's own metadata sources finds for a book. It answers as a stream of events. */
export async function orbitSearch(provider: string, book: { id: number; title: string; authors: string[] }): Promise<{ candidates: Row[]; problem: string | null }> {
  const { url, headers } = connection();
  const query = new URLSearchParams({ providers: provider, bookId: String(book.id), title: book.title, mediaKind: 'ebook', ...(book.authors[0] ? { author: book.authors[0] } : {}) });
  await spaced();
  const res = await call(`${url}/api/v1/metadata-fetch/stream?${query}`, { service: 'BookOrbit', headers: { ...headers, accept: 'text/event-stream' }, timeoutMs: 90_000 });
  const text = await res.text();
  if (!res.ok) throw new ServiceError(`BookOrbit answered ${res.status}`, res.status);
  const events = readEvents(text);
  return { candidates: events.filter((e) => e.type === 'message').map((e) => e.data), problem: events.find((e) => e.type === 'provider-status')?.data.outcome ?? null };
}

export function readEvents(text: string): { type: string; data: Row }[] {
  return text.split(/\r?\n\r?\n/).flatMap((block) => {
    const field = (name: string) => block.split(/\r?\n/).filter((line) => line.startsWith(`${name}:`)).map((line) => line.slice(name.length + 1).replace(/^ /, '')).join('\n');
    const data = field('data');
    return data ? [{ type: field('event') || 'message', data: JSON.parse(data) as Row }] : [];
  });
}
