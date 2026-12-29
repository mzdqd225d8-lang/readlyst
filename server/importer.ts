import { constants, type Stats } from 'node:fs';
import { access, chmod, copyFile, lstat, mkdir, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import { config } from './config.ts';
import { AUDIO_FORMATS, compareRelease, EBOOK_FORMATS, tokens } from './match.ts';
import { nameOverlap } from './clients.ts';
import { pickFromPack, type PackBook } from './pack.ts';
import type { Card, Kind, Release } from './types.ts';

const PARTIAL = /\.(!qb|part|partial|crdownload|aria2|tmp|!ut|bc!)$/i;
const ARCHIVE = /\.(rar|zip|7z|r\d\d)$/i;
const EXTRAS = /^(cover|folder)\.(jpe?g|png|webp)$|\.(opf|cue)$/i;

interface Found { path: string; size: number; mtime: number; ctime: number }

export async function folderProblem(): Promise<{ downloads: string | null; dock: string | null }> {
  const check = async (dir: string, mode: number, what: string) => {
    try {
      if (!(await stat(dir)).isDirectory()) return `${dir} is not a folder`;
      await access(dir, mode);
      return null;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'ENOENT' ? `${what} is not mounted at ${dir}` : `Readlyst can't ${mode & constants.W_OK ? 'write to' : 'read'} ${dir}`;
    }
  };
  return {
    downloads: await check(config.downloadsDir, constants.R_OK | constants.X_OK, 'The downloads folder'),
    dock: await check(config.dockDir, constants.R_OK | constants.W_OK | constants.X_OK, 'BookOrbit’s Book Dock folder'),
  };
}

/** Refuses anything that resolves outside the downloads folder, links included. */
export async function insideDownloads(path: string, folder = config.downloadsDir): Promise<string> {
  const [root, real] = await Promise.all([realpath(folder), realpath(path)]);
  if (!real.startsWith(root + sep)) throw new Error('That is outside the downloads folder');
  return real;
}

async function filesIn(path: string, depth = 0): Promise<Found[]> {
  const info: Stats = await lstat(path);
  if (info.isFile()) return [{ path, size: info.size, mtime: info.mtimeMs, ctime: info.ctimeMs }];
  if (!info.isDirectory() || depth > 6) return [];
  const out: Found[] = [];
  for (const name of await readdir(path)) if (!name.startsWith('.')) out.push(...(await filesIn(join(path, name), depth + 1)));
  return out;
}

const formatOf = (path: string) => extname(path).slice(1).toLowerCase();

export interface Entry { path: string; name: string; isFolder: boolean; bookFiles: number; size: number; changedAt: number }

/** What a person could pick by hand: the top of the downloads folder and one level inside plain subfolders. */
export async function listDownloads(): Promise<Entry[]> {
  const out: Entry[] = [];
  const visit = async (dir: string, deep: boolean) => {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      if (item.name.startsWith('.')) continue;
      const path = join(dir, item.name);
      // One chapter out of an audiobook folder is never what someone means to pick.
      if (!deep && !item.isDirectory() && AUDIO_FORMATS.includes(formatOf(item.name))) continue;
      const files = await filesIn(path).catch(() => []);
      const books = files.filter((f) => [...AUDIO_FORMATS, ...EBOOK_FORMATS].includes(formatOf(f.path)));
      if (books.length) {
        out.push({
          path: relative(config.downloadsDir, path), name: item.name, isFolder: item.isDirectory(), bookFiles: books.length,
          size: files.reduce((n, f) => n + f.size, 0), changedAt: Math.max(...files.map((f) => f.ctime)),
        });
      }
      if (deep && item.isDirectory()) await visit(path, false);
    }
  };
  await visit(config.downloadsDir, true);
  return out.sort((a, b) => b.changedAt - a.changedAt).slice(0, 200);
}

/** What a person could pick inside a series torrent: each folder with this kind of book in it, and each file. */
export async function listPack(root: string, kind: Kind): Promise<Entry[]> {
  const real = await insideDownloads(root);
  const formats = kind === 'ebook' ? EBOOK_FORMATS : AUDIO_FORMATS;
  const files = (await filesIn(real)).filter((f) => formats.includes(formatOf(f.path)));
  const from = await realpath(config.downloadsDir);
  const folders = new Map<string, Found[]>();
  for (const f of files) for (let dir = dirname(f.path); dir.startsWith(real + sep); dir = dirname(dir)) folders.set(dir, [...(folders.get(dir) ?? []), f]);
  const entry = (path: string, isFolder: boolean, held: Found[]): Entry => ({
    path: relative(from, path), name: relative(real, path) || basename(path), isFolder, bookFiles: held.length,
    size: held.reduce((n, f) => n + f.size, 0), changedAt: Math.max(...held.map((f) => f.ctime)),
  });
  // A folder of MP3s is one audiobook, so its chapters aren't offered one by one.
  const loose = files.filter((f) => kind === 'ebook' || formatOf(f.path) === 'm4b' || dirname(f.path) === real || f.path === real);
  return [...[...folders].map(([dir, held]) => entry(dir, true, held)), ...loose.map((f) => entry(f.path, false, [f]))]
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).slice(0, 500);
}

/** Without a client to ask, finds the entry that arrived after the request and carries the release's name. */
export async function spotDownload(release: Release, book: Card, kind: Kind, grabbedAt: number): Promise<string | null> {
  const recent = (await listDownloads()).filter((e) => e.changedAt > grabbedAt - 60_000);
  const scored = recent.map((e) => {
    const name = e.isFolder ? e.name : e.name.slice(0, -extname(e.name).length || undefined);
    const fit = nameOverlap(name, release.title);
    return { e, fit: fit >= 0.8 ? fit : compareRelease(e.name, book, kind).match === 'exact' ? 0.7 : 0 };
  }).filter((x) => x.fit > 0).sort((a, b) => b.fit - a.fit || a.e.path.length - b.e.path.length);
  return scored[0] ? join(config.downloadsDir, scored[0].e.path) : null;
}

/** True once nothing under the path is partial or has changed for a while. */
export async function isSettled(path: string): Promise<boolean> {
  const files = await filesIn(path);
  return files.length > 0 && files.every((f) => !PARTIAL.test(f.path) && f.mtime < Date.now() - config.settleSeconds * 1000 && f.ctime < Date.now() - config.settleSeconds * 1000);
}

export function safeName(text: string): string {
  const cleaned = text.replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[._\s]+|[.\s]+$/g, '');
  let out = cleaned;
  while (Buffer.byteLength(out) > 180) out = out.slice(0, -1);
  return out.trim() || 'Book';
}

/** Picks this book's files out of a download, leaving samples, other books and other formats behind. */
export function chooseFiles(paths: string[], book: Card, kind: Kind): string[] {
  const formats = kind === 'ebook' ? EBOOK_FORMATS : AUDIO_FORMATS;
  const books = paths.filter((p) => formats.includes(formatOf(p)) && !/\bsample\b/i.test(basename(p)));
  if (kind === 'audiobook') return books;
  const stems = new Set(books.map((p) => tokens(basename(p, extname(p))).join(' ')));
  if (stems.size <= 1) return books;
  const wanted = tokens(book.title);
  const named = books.filter((p) => { const words = tokens(basename(p)); return wanted.every((w) => words.includes(w)); });
  // In a series bundle several names contain the title, so an exact one wins when there is one.
  const exact = named.filter((p) => compareRelease(basename(p, extname(p)), { ...book, authors: [] }, kind).notes.every((n) => n === 'Author not named'));
  return exact.length ? exact : named.length ? named : books;
}

async function copy(from: string, to: string): Promise<void> {
  // A real copy, never a hard link: BookOrbit writes details into its files, which would corrupt a seeding torrent.
  await copyFile(from, to, constants.COPYFILE_FICLONE);
  if ((await stat(from)).size !== (await stat(to)).size) throw new Error(`Copy of ${basename(from)} is incomplete`);
}

/**
 * A copy keeps the permissions the download client gave the original, which can shut BookOrbit out.
 * So whoever can use the dock folder can use what's put in it, and never less than its owner and group.
 */
export async function openUp(path: string, dockMode: number): Promise<void> {
  const info = await lstat(path);
  const folder = info.isDirectory();
  // Some shares set permissions themselves and refuse changes, so a refusal is no reason to stop.
  await chmod(path, folder ? 0o775 | (dockMode & 0o2777) : 0o664 | (dockMode & 0o666)).catch(() => undefined);
  if (folder) for (const name of await readdir(path)) await openUp(join(path, name), dockMode);
}

async function freeName(name: string, ext: string): Promise<string> {
  for (let n = 1; ; n++) {
    const candidate = `${name}${n > 1 ? ` (${n})` : ''}${ext}`;
    try { await lstat(join(config.dockDir, candidate)); } catch { return candidate; }
  }
}

/**
 * Puts the finished files in BookOrbit's Book Dock. They are gathered in a dot folder, which the dock
 * ignores, and renamed into view in one step so BookOrbit never sees half a book.
 */
export async function sendToDock(source: string, book: Card, kind: Kind, move: boolean, folder?: string, pack?: PackBook[]): Promise<string> {
  const real = await insideDownloads(source, folder);
  const all = await filesIn(real);
  if (!all.length) throw new Error('The download has no files in it');
  const paths = all.map((f) => f.path);
  const formats = kind === 'ebook' ? EBOOK_FORMATS : AUDIO_FORMATS;
  const picked = pack && paths.some((p) => formats.includes(formatOf(p))) ? pickFromPack(real, paths, book, kind, pack) : null;
  const chosen = picked?.files ?? chooseFiles(paths, book, kind);
  if (!chosen.length) {
    const packed = all.some((f) => ARCHIVE.test(f.path));
    throw new Error(packed ? `The download is still packed (${extname(all.find((f) => ARCHIVE.test(f.path))!.path)}). Unpack it, then pick the files.` : `The download has no ${kind} files in it`);
  }
  const name = safeName(`${book.authors[0] ? `${book.authors[0]} - ` : ''}${book.title}`);
  const extras = chosen.length > 1 ? picked?.extras ?? paths.filter((p) => EXTRAS.test(basename(p))) : [];
  const staging = join(config.dockDir, `.readlyst-${Date.now()}`);
  await mkdir(staging, { recursive: true });
  let target: string;
  try {
    if (chosen.length === 1) {
      target = await freeName(name, extname(chosen[0]!).toLowerCase());
      await copy(chosen[0]!, join(staging, target));
    } else {
      const base = picked?.base ?? ((await stat(real)).isDirectory() ? real : dirname(real));
      target = await freeName(name, '');
      for (const path of [...chosen, ...extras]) {
        const to = join(staging, target, relative(base, path));
        await mkdir(dirname(to), { recursive: true });
        await copy(path, to);
      }
    }
    await openUp(join(staging, target), (await stat(config.dockDir)).mode);
    await rename(join(staging, target), join(config.dockDir, target));
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
  const saved = await lstat(join(config.dockDir, target));
  console.log(`Book Dock: saved "${target}" (${chosen.length} ${chosen.length === 1 ? 'file' : 'files'}, owner ${saved.uid}:${saved.gid}, permissions ${(saved.mode & 0o777).toString(8)})`);
  // Originals go only once every file is safely in the dock.
  if (move) {
    for (const path of [...chosen, ...extras]) await rm(path, { force: true }).catch(() => undefined);
    if (!(await filesIn(real).catch(() => [])).length) await rm(real, { recursive: true, force: true }).catch(() => undefined);
  }
  return target;
}
