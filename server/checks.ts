import { randomUUID } from 'node:crypto';
import { lstat, readdir, stat, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { finishedDownloads } from './clients.ts';
import { config } from './config.ts';
import { folderProblem } from './importer.ts';
import { editProblem } from './bookorbit.ts';
import type { Settings } from './settings.ts';

/** ok is null when there is nothing wrong, but nothing to prove it with either. */
export interface Check { key: string; name: string; ok: boolean | null; message: string; fix?: string; command?: string }

const INSPECT = 'docker inspect qbittorrent --format "{{range .Mounts}}{{println .Source .Destination}}{{end}}"';
const ENV = 'In Readlyst’s .env file';

async function dockCheck(problem: string | null): Promise<Check> {
  const base = { key: 'dock', name: 'BookOrbit’s Book Dock' };
  const fix = `${ENV}, set BOOK_DOCK_PATH to the folder on your computer that BookOrbit uses as its Book Dock, such as C:/Docker/bookorbit/data/book-dock. A path from inside a container, such as /data/book-dock, won’t work. Then run docker compose up -d.`;
  if (problem) return { ...base, ok: false, message: problem, fix };
  // Permissions can look fine and still refuse, so this writes a real file. BookOrbit ignores names that start with a dot.
  const probe = join(config.dockDir, `.readlyst-check-${randomUUID()}`);
  let mine;
  try { await writeFile(probe, 'ok'); mine = await lstat(probe); await rm(probe); } catch {
    await rm(probe, { force: true }).catch(() => undefined);
    return { ...base, ok: false, message: 'Readlyst can see the folder but can’t save files in it', fix: `${ENV}, set PUID and PGID to the same numbers BookOrbit uses. Then run docker compose up -d.` };
  }
  // BookOrbit usually owns its dock. A folder of root's says nothing: that is what Docker Desktop and new folders show.
  const dock = await stat(config.dockDir);
  if (dock.uid !== 0 && dock.uid !== mine.uid) {
    return { ...base, ok: null, message: `Readlyst can save files in it, but as user ${mine.uid}:${mine.gid}, while the folder belongs to ${dock.uid}:${dock.gid}. BookOrbit may not be able to file or delete them.`, fix: `${ENV}, set PUID=${dock.uid} and PGID=${dock.gid} if those are the numbers BookOrbit uses. Then run docker compose up -d.` };
  }
  return { ...base, ok: true, message: 'Readlyst can save files in it. Make sure it’s the folder BookOrbit watches: Readlyst can’t see that from here.' };
}

async function downloadsCheck(problem: string | null, s: Settings): Promise<Check[]> {
  const base = { key: 'downloads', name: 'Downloads folder' };
  const fix = `${ENV}, set DOWNLOADS_PATH to the folder on your computer where finished downloads are saved, such as C:/Media/Downloads. A path from inside a container, such as /downloads, won’t work. Then run docker compose up -d.`;
  if (problem) return [{ ...base, ok: false, message: problem, fix, command: INSPECT }];
  const empty = !(await readdir(config.downloadsDir).catch(() => [])).length;
  const own: Check = empty
    ? { ...base, ok: null, message: 'Readlyst can open it, but it’s empty. That’s fine if you haven’t downloaded anything yet. If you have, it’s the wrong folder.', fix, command: INSPECT }
    : { ...base, ok: true, message: 'Readlyst can read it' };
  if (!s.qbittorrent.url) return [own];

  const shared = { key: 'shared', name: 'Same folder as qBittorrent' };
  let known;
  try { known = await finishedDownloads(s); } catch { return [own]; }
  if (known.finished.length) {
    const found = await Promise.all(known.finished.map(async (d) => d.local !== null && lstat(d.local).then(() => true, () => false)));
    if (found.some(Boolean)) return [own, { ...shared, ok: true, message: 'Readlyst can see books and files that qBittorrent has finished' }];
    const first = known.finished[0]!;
    return [own, first.local === null
      ? { ...shared, ok: false, message: `qBittorrent saves to ${first.path}, which isn’t inside ${s.qbittorrent.path}`, fix: 'In the qBittorrent settings here, change “Downloads folder inside qBittorrent” to the folder those paths start with, usually /downloads.' }
      : { ...shared, ok: false, message: `qBittorrent has finished ${first.path}, but Readlyst can’t see it`, fix: `${ENV}, DOWNLOADS_PATH has to be the folder on your computer that qBittorrent knows as ${s.qbittorrent.path}. The command below lists qBittorrent’s folders: your computer’s on the left, qBittorrent’s own on the right.`, command: INSPECT }];
  }
  if (known.savePath !== null && !known.saveInside) return [own, { ...shared, ok: false, message: `qBittorrent saves to ${known.savePath}, which isn’t inside ${s.qbittorrent.path}`, fix: 'In the qBittorrent settings here, change “Downloads folder inside qBittorrent” to match.' }];
  return [own, { ...shared, ok: null, message: 'qBittorrent has no finished downloads yet, so this can only be confirmed after the first one' }];
}

async function genresCheck(s: Settings): Promise<Check[]> {
  if (!s.genres.on || !s.bookorbit.apiKey) return [];
  const problem = await editProblem().catch((err: Error) => err.message);
  return [{ key: 'genres', name: 'Changing genres in BookOrbit', ok: !problem, message: problem ?? 'The key may edit books' }];
}

export async function folderChecks(s: Settings): Promise<Check[]> {
  const problems = await folderProblem();
  return [...(await downloadsCheck(problems.downloads, s)), await dockCheck(problems.dock), ...(await genresCheck(s))];
}
