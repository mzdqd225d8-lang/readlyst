import { QueryClient } from '@tanstack/react-query';
import type { discover } from '../../server/discover.ts';
import type { bookReviews, orbitOnly, seriesDetail } from '../../server/books.ts';
import type { browse, SyncReport } from '../../server/library.ts';
import type { Ask, Asked, getRequest, listRequests } from '../../server/requests.ts';
import type { Entry } from '../../server/importer.ts';
import type { Settings } from '../../server/settings.ts';
import type { listDetail, readerLists } from '../../server/lists.ts';
import type { inspect, Job } from '../../server/m4b.ts';
import type { genrePage } from '../../server/genres.ts';
import type { trackSeries } from '../../server/tracker.ts';
import type { checkPlugin, listPlugins } from '../../server/plugins.ts';
import type { versionReport } from '../../server/version.ts';
import type { ShelfCard } from '../../server/types.ts';

export type { ShelfCard, Kind, Release, RequestStatus } from '../../server/types.ts';
export type { Settings, Entry, Ask, Asked };
export type { Check } from '../../server/checks.ts';
export type Library = Awaited<ReturnType<typeof browse>>;
export type Discover = Awaited<ReturnType<typeof discover>>;
export type Series = Awaited<ReturnType<typeof seriesDetail>>;
export type Version = ReturnType<typeof versionReport>;
export type Tracker = Awaited<ReturnType<typeof trackSeries>>;
export type Lists = Awaited<ReturnType<typeof readerLists>>;
export type BookList = Awaited<ReturnType<typeof listDetail>>;
export type Mp3Book = Awaited<ReturnType<typeof inspect>>;
export type Genres = ReturnType<typeof genrePage>;
export type { Job };
export type Plugin = ReturnType<typeof listPlugins>[number];
export type PluginCheck = Awaited<ReturnType<typeof checkPlugin>>;
export type Review = Awaited<ReturnType<typeof bookReviews>>[number];
export type OrbitOnly = Awaited<ReturnType<typeof orbitOnly>>;
export type RequestItem = ReturnType<typeof listRequests>[number];
export type RequestFull = ReturnType<typeof getRequest>;
export interface Tag { name: string; count: number; spoiler: boolean }
export interface Book extends ShelfCard {
  id: number; redirect?: number; description: string | null; pages: number | null; audioSeconds: number | null;
  reviewsCount: number; readCount: number; distribution: { stars: number; count: number }[];
  genres: Tag[]; moods: Tag[]; warnings: Tag[];
  allSeries: { id: number; name: string; position: number | null; count: number | null }[]; hardcoverUrl: string;
}
export interface State {
  setUp: boolean; signedIn: boolean; sync?: SyncReport;
  /** The newer version that can be installed, if there is one. */
  update?: string | null;
  /** A new install whose owner hasn't been through the setup steps yet. */
  welcome?: boolean;
  /** Genre suggestions: whether they're on, and how many books wait to be reviewed. */
  genres?: { on: boolean; waiting: number };
  connected?: { hardcover: boolean; bookorbit: boolean; prowlarr: boolean; qbittorrent: boolean };
}
export interface SettingsPage {
  settings: Settings; /** Why the last message didn't arrive. */ notifyProblem: string | null; folders: { downloads: string | null; dock: string | null; downloadsDir: string; dockDir: string };
}

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => { throw new Error('Can’t reach Readlyst. Is the container running?'); });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') void client.invalidateQueries({ queryKey: ['state'] });
  if (!res.ok) throw new Error(data.error ?? `Readlyst answered ${res.status}`);
  return data as T;
}

export const client = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: false, refetchOnWindowFocus: false } },
});
/** Everything that shows a book's status goes stale together. */
export const refreshBooks = () => client.invalidateQueries({ predicate: (q) => !['settings', 'state', 'plugins', 'genre-access'].includes(String(q.queryKey[0])) });

const SAVED_SECRET = '••••••••';
const plain = (url: unknown) => String(url ?? '').trim().replace(/^http:\/\//i, '').replace(/\/+$/, '').toLowerCase();
/** The server forgets a saved key when its address changes, so the form shows that before it is saved. */
export const mustReenter = (secret: unknown, savedUrl: unknown, url: unknown): boolean => secret === SAVED_SECRET && plain(savedUrl) !== plain(url);
