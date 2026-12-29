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
