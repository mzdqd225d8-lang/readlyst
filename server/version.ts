import { readFileSync } from 'node:fs';
import { callJson, type ServiceError } from './fetch.ts';
import { getRaw, setRaw, settings } from './settings.ts';

const REPO = 'mzdqd225d8-lang/readlyst';
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

export function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number)) as [number[], number[]];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

interface Seen { latest: string | null; at: number; error: string | null }
export function versionReport() {
  const seen = getRaw<Seen>('latestVersion');
  const checks = settings().updates.check;
  return {
    version, checks, at: seen?.at ?? null, error: checks ? seen?.error ?? null : null,
    update: checks && seen?.latest && isNewer(seen.latest, version) ? seen.latest : null,
    notes: seen?.latest ? `https://github.com/${REPO}/releases/tag/v${seen.latest}` : null,
  };
}

/** Reads the number of the newest release from GitHub, once a day. Nothing about this install is sent. */
export async function checkVersion(now = false): Promise<void> {
  const seen = getRaw<Seen>('latestVersion');
  if (!now && (!settings().updates.check || (seen && Date.now() - seen.at < (seen.error ? 1 : 24) * 36e5))) return;
  try {
    const { tag_name: tag } = await callJson<{ tag_name?: string }>(`https://api.github.com/repos/${REPO}/releases/latest`, { service: 'GitHub', timeoutMs: 15_000, fixedAddress: true, headers: { accept: 'application/vnd.github+json' } });
    const latest = /^v?(\d+\.\d+\.\d+)$/.exec(tag ?? '')?.[1] ?? null;
    setRaw('latestVersion', { latest, at: Date.now(), error: latest ? null : 'GitHub has no release to compare with' });
  } catch (err) {
    const { status, message } = err as ServiceError;
    setRaw('latestVersion', { latest: seen?.latest ?? null, at: Date.now(), error: status === 404 ? 'There is no release on GitHub yet.' : status ? 'GitHub isn’t answering that right now. Readlyst tries again in an hour.' : message });
  }
}
