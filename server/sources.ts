import { pluginsFor, searchPlugin } from './plugins.ts';
import { findReleases as searchProwlarr, hiddenBy } from './prowlarr.ts';
import { settings } from './settings.ts';
import type { Card, Kind, Release, Words } from './types.ts';

const prowlarrOn = () => { const { url, apiKey } = settings().prowlarr; return Boolean(url && apiKey); };
export const hasSource = (kind: Kind): boolean => prowlarrOn() || pluginsFor(kind).length > 0;

/** Asks Prowlarr and every plugin at the same time. One source failing doesn't lose what the others found. */
export async function findReleases(book: Card, kind: Kind, words?: Words): Promise<{ releases: Release[]; problems: string[]; /** Why there could be more than this. */ hidden: string[] }> {
  const asked = [...(prowlarrOn() ? [searchProwlarr(book, kind, words)] : []), ...pluginsFor(kind).map((p) => searchPlugin(p, book, kind, words))];
  if (!asked.length) throw new Error('No source for this. Connect Prowlarr or turn on a plugin in Settings.');
  const answers = await Promise.allSettled(asked);
  const problems = answers.flatMap((a) => (a.status === 'rejected' ? [(a.reason as Error).message] : []));
  if (problems.length === answers.length) throw new Error(problems.join('. '));
  const releases = answers.flatMap((a) => (a.status === 'fulfilled' ? a.value : [])).sort((a, b) => b.score - a.score).slice(0, 60)
    .map((r) => (words ? { ...r, asked: words } : r));
  return { releases, problems, hidden: prowlarrOn() ? await hiddenBy() : [] };
}
