import { call, callJson, ServiceError } from './fetch.ts';
import { scoreRelease, normalize } from './match.ts';
import { settings, type Settings } from './settings.ts';
import type { Card, Kind, Release, Words } from './types.ts';

type Row = Record<string, any>;
const CATEGORY: Record<Kind, number> = { ebook: 7000, audiobook: 3030 };

function connection(from: Settings = settings()) {
  const { url, apiKey } = from.prowlarr;
  if (!url || !apiKey) throw new ServiceError('Prowlarr is not connected yet');
  return { url, headers: { 'X-Api-Key': apiKey, accept: 'application/json' } };
}

export async function testProwlarr(from: Settings): Promise<string> {
  const { url, headers } = connection(from);
  const get = (path: string) => callJson<Row[]>(`${url}/api/v1/${path}`, { service: 'Prowlarr', headers });
  await get('system/status');
  const [indexers, clients] = await Promise.all([get('indexer'), get('downloadclient')]);
  const on = indexers.filter((i) => i.enable).length;
  const ready = clients.filter((c) => c.enable).length;
  if (!on) throw new ServiceError('Connected, but Prowlarr has no enabled indexers. Add one there first.');
  if (!ready) throw new ServiceError('Connected, but Prowlarr has no download client. Add one in Prowlarr under Settings > Download Clients.');
  return `Connected, ${on} ${on === 1 ? 'indexer' : 'indexers'} and ${ready} download ${ready === 1 ? 'client' : 'clients'}`;
}

async function search(text: string, kind: Kind): Promise<Row[]> {
  const { url, headers } = connection();
  const params = new URLSearchParams({ query: text, type: 'search', categories: String(CATEGORY[kind]), limit: '100' });
  return callJson<Row[]>(`${url}/api/v1/search?${params}`, { service: 'Prowlarr', headers, timeoutMs: 120_000 });
}

/** Searches by author and title, then by title alone when that finds nothing that fits exactly. A reader's own words are used as they are. */
export async function findReleases(book: Card, kind: Kind, words?: Words): Promise<Release[]> {
  const prefs = settings().requests;
  const preferred = kind === 'ebook' ? prefs.ebookFormats : prefs.audioFormats;
  const found = new Map<string, Release>();
  const title = normalize(book.title);
  for (const text of words ? [`${words.author} ${words.title}`.trim()] : [`${normalize(book.authors[0] ?? '')} ${title}`.trim(), title]) {
    for (const row of await search(text, kind)) {
      if (!row.guid || !row.indexerId || !row.title) continue;
      const release = scoreRelease({
        guid: row.guid, indexerId: row.indexerId, indexer: row.indexer ?? 'Indexer', title: row.title, size: row.size ?? 0,
        protocol: row.protocol === 'usenet' ? 'usenet' : 'torrent', seeders: row.seeders ?? null,
        ageDays: row.age ?? null, infoHash: row.infoHash?.toLowerCase() || null,
        infoUrl: /^https?:\/\//i.test(row.infoUrl ?? '') ? row.infoUrl : null,
      }, book, kind, preferred, undefined, Boolean(words));
      if (release) found.set(`${release.indexerId}:${release.guid}`, release);
    }
    if ([...found.values()].some((r) => r.match === 'exact')) break;
  }
  return [...found.values()].sort((a, b) => b.score - a.score).slice(0, 40);
}

/** Has Prowlarr pass the release to its own download client. */
export async function grab(release: Release): Promise<void> {
  const { url, headers } = connection();
  const res = await call(`${url}/api/v1/search`, {
    service: 'Prowlarr', method: 'POST', timeoutMs: 90_000, headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ guid: release.guid, indexerId: release.indexerId }),
  });
  if (res.ok) { void res.body?.cancel(); return; }
  const body = await res.text();
  let message = '';
  try { const json = JSON.parse(body); message = json.message ?? json[0]?.errorMessage ?? ''; } catch { /* not JSON */ }
  throw new ServiceError(res.status === 404 ? 'expired' : `Prowlarr could not send it to the download client${message ? `: ${message}` : ` (${res.status})`}`, res.status);
}
