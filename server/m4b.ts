import { spawn } from 'node:child_process';
import { open, mkdir, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { availableParallelism, setPriority } from 'node:os';
import { basename, extname, join, relative } from 'node:path';
import { bookDetail } from './books.ts';
import { config } from './config.ts';
import { cardsByIds } from './hardcover.ts';
import { dockName, filesUnder, folderProblem, freeName, listMp3, reveal } from './importer.ts';
import { safeFetch } from './safe-fetch.ts';
import type { Card } from './types.ts';

/** Joins MP3s into one M4B: each file is encoded on its own, then all are put end to end with chapters, details and a cover. */
type Row = Record<string, any>;
const bad = (message: string, statusCode = 400) => Object.assign(new Error(message), { statusCode });

// ---- running ffmpeg ----

/** Downloads can be anything under a book's name, so ffmpeg may open local files only and is told what each one is. */
const LOCAL = ['-protocol_whitelist', 'file,pipe'];
const MP3 = [...LOCAL, '-f', 'mp3'];

function run(program: 'ffmpeg' | 'ffprobe', args: string[], { signal, onLine }: { signal?: AbortSignal; onLine?: (line: string) => void } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH }, signal, killSignal: 'SIGKILL' });
    // The rest of the server, and whoever is listening to something, comes first.
    if (child.pid) try { setPriority(child.pid, 10); } catch { /* it has already ended */ }
    let out = '';
    let err = '';
    let rest = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      if (!onLine) { out += text; return; }
      const lines = (rest + text).split('\n');
      rest = lines.pop()!;
      lines.forEach(onLine);
    });
    child.stderr.setEncoding('utf8').on('data', (text: string) => { err = (err + text).slice(-2000); });
    child.on('error', (e: NodeJS.ErrnoException) => reject(e.code === 'ENOENT' ? new Error('ffmpeg isn’t installed here. It comes with Readlyst’s Docker image.') : e));
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err.trim().split('\n').at(-1) || `${program} stopped with ${code}`))));
  });
}

let working: Promise<boolean> | null = null;
/** Whether ffmpeg is here at all, for those who run Readlyst without its Docker image. */
export const canMake = (): Promise<boolean> => (working ??= Promise.all([run('ffmpeg', ['-version']), run('ffprobe', ['-version'])]).then(() => true, () => false));

/** Does something with every item, a few at a time, in order. Stops at the first failure. */
async function each<T, R>(items: T[], atOnce: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]!, i); }
  }));
  return out;
}

// ---- reading what is there ----

export interface Part {
  path: string; name: string; seconds: number; tag: string | null; disc: number; track: number | null;
  /** Chapters inside the file itself. */
  marks: { title: string; start: number }[];
  kbps: number; channels: number; rate: number; tags: Record<string, string>; hasCover: boolean;
}

async function probe(path: string, name: string): Promise<Part> {
  let data: Row;
  try {
    data = JSON.parse(await run('ffprobe', ['-v', 'error', ...MP3, '-of', 'json', '-show_format', '-show_streams', '-show_chapters', path]));
  } catch { throw new Error(`${name} can’t be read as an MP3`); }
  const audio = (data.streams ?? []).find((s: Row) => s.codec_type === 'audio');
  const seconds = Number(data.format?.duration ?? audio?.duration);
  if (!audio || !(seconds > 0)) throw new Error(`${name} has no sound in it`);
  const tags = Object.fromEntries(Object.entries({ ...audio.tags, ...data.format?.tags } as Row).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const marks = (data.chapters ?? []).map((c: Row) => ({ title: String(c.tags?.title ?? '').trim(), start: Number(c.start_time) })).filter((m: { start: number }) => m.start >= 0 && m.start < seconds);
  return {
    path, name, seconds, tag: tags.title || null, disc: parseInt(tags.disc ?? '', 10) || 1, track: parseInt(tags.track ?? '', 10) || null, marks: marks.length > 1 ? marks : [],
    kbps: Math.round(Number(audio.bit_rate ?? data.format?.bit_rate ?? 0) / 1000), channels: audio.channels ?? 2, rate: Number(audio.sample_rate) || 44100, tags,
    hasCover: (data.streams ?? []).some((s: Row) => s.codec_type === 'video'),
  };
}

const isMp3 = (path: string) => extname(path).toLowerCase() === '.mp3' && !/\bsample\b/i.test(basename(path));
const byName = (a: Part, b: Part) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' });
const byTrack = (a: Part, b: Part) => a.disc - b.disc || a.track! - b.track!;

/** Track numbers are only an order when every file has one and no two are the same. */
export function trackOrder(parts: Part[]): Part[] | null {
  if (parts.some((p) => p.track === null) || new Set(parts.map((p) => `${p.disc}.${p.track}`)).size !== parts.length) return null;
  return parts.toSorted(byTrack);
}

const stem = (name: string) => basename(name, extname(name));
const EMPTY_NAME = /^(track|file|audio|untitled)?[\s._-]*\d*$/i;

/** A title for each file: from its tags if they tell the files apart, then from the file names, then simply numbered. */
export function chapterTitles(parts: Pick<Part, 'name' | 'tag'>[]): string[] {
  const useful = (titles: string[]) => titles.every((t) => t && !EMPTY_NAME.test(t)) && new Set(titles.map((t) => t.toLowerCase())).size === titles.length;
  const tags = parts.map((p) => p.tag ?? '');
  if (parts.length > 1 && useful(tags)) return tags;
  const stems = parts.map((p) => stem(p.name));
  if (stems.length > 1) {
    let same = 0;
    while (same < stems[0]!.length && stems.every((s) => s[same] === stems[0]![same])) same++;
    // Only whole words are shared: "Part 1" and "Prologue" both start with a P.
    while (same > 0 && /[\p{L}\p{N}]/u.test(stems[0]![same - 1]!)) same--;
    const names = stems.map((s) => s.slice(same).replace(/^[\d\s._()-]+/, '').replace(/_/g, ' ').trim());
    if (useful(names)) return names;
  }
  return parts.map((_, i) => `Chapter ${i + 1}`);
}

export interface Mark { title: string; start: number }
/** Where each chapter starts, by the real length of what was encoded. Files with chapters of their own keep them. */
export function placeChapters(parts: Pick<Part, 'marks'>[], titles: string[], lengths: number[]): Mark[] {
  const out: Mark[] = [];
  let at = 0;
  parts.forEach((p, i) => {
    if (p.marks.length) {
      const inside = p.marks.filter((m) => m.start < lengths[i]!);
      inside.forEach((m, n) => out.push({ title: m.title || `${titles[i]}, part ${n + 1}`, start: n ? at + m.start : at }));
    } else out.push({ title: titles[i]!, start: at });
    at += lengths[i]!;
  });
  return out;
}

export const sources = async () => {
  const problem = (await folderProblem()).downloads;
  if (problem) throw bad(problem);
  return listMp3();
};

async function partsOf(root: string, files: string[]): Promise<Part[]> {
  const mp3 = files.filter(isMp3);
  if (!mp3.length) throw bad('There are no MP3s in there');
  if (mp3.length > 2000) throw bad('That is more than 2,000 files, which can’t be one book. Pick a folder inside it.');
  return (await each(mp3, 4, (path) => probe(path, relative(root, path) || basename(path)))).sort(byName);
}

const downloads = async (path: string) => {
  try { return await filesUnder(join(config.downloadsDir, path)); } catch { throw bad('Readlyst can’t find that in the downloads folder', 404); }
};

/** What would go into the M4B, for the reader to check before it is made. */
export async function inspect(path: string) {
  const { root, files } = await downloads(path);
  const parts = await partsOf(root, files);
  const tracks = trackOrder(parts);
  const tags = parts[0]!.tags;
  const list = (order: Part[]) => { const titles = chapterTitles(order); return order.map((p, i) => ({ name: p.name, seconds: p.seconds, title: titles[i]!, inside: p.marks.length })); };
  return {
    path, seconds: parts.reduce((n, p) => n + p.seconds, 0), byName: list(parts),
    // Offered only when it would make a difference.
    byTrack: tracks && tracks.some((p, i) => p !== parts[i]) ? list(tracks) : null,
    guess: { title: tags.album || tags.title || stem(path), author: tags.album_artist || tags.artist || '', narrator: narratorIn(tags) ?? '' },
  };
}

// ---- making it ----

export interface Details { title: string; subtitle?: string | null; authors: string[]; narrator?: string | null; series?: { name: string; position: number | null } | null; year?: number | null; description?: string | null; genres?: string[]; cover?: string | null }
export interface Plan { root: string; files: string[]; order: 'name' | 'track'; /** The reader's own chapter titles, one for each file. */ titles?: string[]; details: Details }

const escape = (text: string) => text.replace(/[\\=;#\n]/g, (c) => `\\${c}`);
/** Under the names BookOrbit reads them by. */
export function metadata(d: Details, chapters: Mark[], seconds: number): string {
  const author = d.authors.join('; ');
  const tags: Record<string, string | number | null | undefined> = {
    title: d.title, album: d.title, artist: author, album_artist: author, composer: d.narrator, date: d.year, genre: d.genres?.length ? d.genres.join('; ') : 'Audiobook',
    description: d.description?.slice(0, 250), synopsis: d.description, comment: d.description, show: d.series?.name, episode_id: d.series?.position, media_type: 2,
  };
  const ms = (s: number) => Math.round(s * 1000);
  return [';FFMETADATA1', ...Object.entries(tags).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => `${k}=${escape(String(v))}`),
    ...chapters.flatMap((c, i) => ['[CHAPTER]', 'TIMEBASE=1/1000', `START=${ms(c.start)}`, `END=${ms(chapters[i + 1]?.start ?? seconds)}`, `title=${escape(c.title)}`])].join('\n') + '\n';
}

/** Audiobooks keep the narrator under composer. A music tagger may have put the author there too. */
const narratorIn = (tags: Record<string, string>) => (tags.composer && tags.composer !== (tags.album_artist || tags.artist) ? tags.composer : null);

/** The middle of the road for each measure, so one odd file doesn't decide for the whole book. */
const usual = (values: number[]) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]!;

type Say = (progress: number, step: string) => void;
/** Returns the finished file's name in the Book Dock. */
async function build(plan: Plan, signal: AbortSignal, say: Say): Promise<string> {
  say(0, 'Reading the files');
  const named = await partsOf(plan.root, plan.files);
  const parts = plan.order === 'track' ? trackOrder(named) ?? named : named;
  const titles = plan.titles?.length === parts.length ? plan.titles : parts.length === 1 ? [plan.details.title] : chapterTitles(parts);
  const total = parts.reduce((n, p) => n + p.seconds, 0);
  const channels = parts.every((p) => p.channels === 1) ? 1 : 2;
  const rate = [22050, 24000, 32000, 44100, 48000].find((r) => r >= usual(parts.map((p) => p.rate))) ?? 48000;
  const kbps = Math.max(channels === 1 ? 32 : 48, Math.min(channels === 1 ? 96 : 192, usual(parts.map((p) => p.kbps || 64))));
  const need = (total * kbps * 1000) / 8 * 2.2;
  const { bavail, bsize } = await statfs(config.dockDir);
  if (bavail * bsize < need) throw new Error(`The Book Dock’s disk needs about ${Math.ceil(need / 1e9)} GB free to make this`);

  const staging = join(config.dockDir, `.readlyst-${Date.now()}`);
  await mkdir(staging, { recursive: true });
  try {
    const done = new Array<number>(parts.length).fill(0);
    const report = () => say(Math.min(0.97, (done.reduce((a, b) => a + b, 0) / total) * 0.97), 'Making one M4B');
    report();
    const piece = (i: number) => join(staging, `${i}.m4a`);
    const lengths = await each(parts, Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))), async (p, i) => {
      try {
        await run('ffmpeg', ['-nostdin', '-v', 'error', '-nostats', '-progress', 'pipe:1', ...MP3, '-i', p.path, '-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1',
          '-ar', String(rate), '-ac', String(channels), '-c:a', 'aac', '-b:a', `${kbps}k`, '-f', 'mp4', piece(i)], {
          signal, onLine: (line) => { const us = /^out_time_us=(\d+)/.exec(line)?.[1]; if (us) { done[i] = Math.min(p.seconds, Number(us) / 1e6); report(); } },
        });
      } catch (err) { signal.throwIfAborted(); throw new Error(`${p.name} couldn’t be converted: ${(err as Error).message}`); }
      done[i] = p.seconds;
      return Number((await run('ffprobe', ['-v', 'error', ...LOCAL, '-of', 'csv=p=0', '-show_entries', 'stream=duration', piece(i)], { signal })).trim());
    });
    if (lengths.some((s) => !(s > 0))) throw new Error('One of the files came out empty');

    say(0.97, 'Adding chapters and the cover');
    const cover = await coverFor(plan, parts, staging, signal);
    await writeFile(join(staging, 'list.txt'), parts.map((_, i) => `file '${i}.m4a'\n`).join(''));
    await writeFile(join(staging, 'details.txt'), metadata({ ...plan.details, narrator: plan.details.narrator || narratorIn(parts[0]!.tags) }, placeChapters(parts, titles, lengths), lengths.reduce((a, b) => a + b, 0)));
    await run('ffmpeg', ['-nostdin', '-v', 'error', ...LOCAL, '-f', 'concat', '-i', join(staging, 'list.txt'), ...LOCAL, '-f', 'ffmetadata', '-i', join(staging, 'details.txt'), ...(cover ? [...LOCAL, '-f', 'jpeg_pipe', '-i', cover] : []),
      '-map', '0:a', ...(cover ? ['-map', '2:v', '-c:v', 'copy', '-disposition:v:0', 'attached_pic'] : []), '-map_metadata', '1', '-map_chapters', '1', '-c:a', 'copy', '-movflags', '+faststart', '-f', 'ipod', join(staging, 'book.m4b')], { signal });
    signal.throwIfAborted();
    const target = await freeName(dockName(plan.details), '.m4b');
    await rename(join(staging, 'book.m4b'), join(staging, target));
    await reveal(staging, target);
    return target;
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

const PICTURES: [string, (b: Buffer) => boolean][] = [['jpeg_pipe', (b) => b.readUInt16BE(0) === 0xffd8], ['png_pipe', (b) => b.readUInt32BE(0) === 0x89504e47], ['webp_pipe', (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP']];

/** The audiobook's own cover, square as it should be: beside the files, then inside them. Otherwise the one on Hardcover. */
async function coverFor(plan: Plan, parts: Part[], staging: string, signal: AbortSignal): Promise<string | null> {
  const out = join(staging, 'cover.jpg');
  const shrink = ['-frames:v', '1', '-vf', "scale='min(1400,iw)':-2", '-q:v', '3', '-update', '1', '-f', 'image2', '-y', out];
  const use = async (path: string) => {
    const head = Buffer.alloc(12);
    const file = await open(path);
    try { await file.read(head, 0, 12); } finally { await file.close(); }
    const type = PICTURES.find(([, is]) => is(head))?.[0];
    if (!type) throw new Error('Not a picture');
    await run('ffmpeg', ['-nostdin', '-v', 'error', ...LOCAL, '-f', type, '-i', path, ...shrink], { signal });
  };
  const beside = plan.files.filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort((a, b) => Number(/^(cover|folder|front)\b/i.test(basename(b))) - Number(/^(cover|folder|front)\b/i.test(basename(a))));
  const inside = parts.find((p) => p.hasCover);
  const tries = [
    ...beside.slice(0, 1).map((f) => () => use(f)),
    ...(inside ? [() => run('ffmpeg', ['-nostdin', '-v', 'error', ...MP3, '-i', inside.path, '-map', '0:v:0', ...shrink], { signal })] : []),
    ...(plan.details.cover ? [async () => {
      const { response } = await safeFetch(plan.details.cover!, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]), allowPrivate: false });
      const body = Buffer.from(await response.arrayBuffer());
      if (!response.ok || body.length > 15e6) throw new Error('No cover');
      await writeFile(join(staging, 'found'), body);
      await use(join(staging, 'found'));
    }] : []),
  ];
  for (const attempt of tries) try { await attempt(); return out; } catch { signal.throwIfAborted(); }
  // A book without a cover is still a book.
  return null;
}

// ---- the queue ----

export interface Job { id: string; title: string; state: 'waiting' | 'active' | 'done' | 'failed'; step: string; progress: number; dockName: string | null; error: string | null; at: number }
interface Held extends Job { stop: AbortController }
const jobs = new Map<string, Held>();
const line: Held[] = [];
const plans = new Map<string, Plan>();
let busy = false;

export const jobOf = (id: string): Job | undefined => jobs.get(id);
/** Those started from the M4B page. A request shows its own. */
export const listJobs = (): Job[] => [...jobs.values()].filter((j) => !j.id.startsWith('request-')).map(({ stop: _, ...j }) => j).sort((a, b) => b.at - a.at);

export function startJob(id: string, plan: Plan): void {
  dropJob(id);
  const job: Held = { id, title: plan.details.title, state: 'waiting', step: 'Waiting for another book to finish', progress: 0, dockName: null, error: null, at: Date.now(), stop: new AbortController() };
  jobs.set(id, job);
  plans.set(id, plan);
  line.push(job);
  void next();
}

async function next(): Promise<void> {
  if (busy) return;
  const job = line.shift();
  if (!job) return;
  busy = true;
  try {
    job.stop.signal.throwIfAborted();
    job.state = 'active';
    job.dockName = await build(plans.get(job.id)!, job.stop.signal, (progress, step) => { job.progress = progress; job.step = step; });
    Object.assign(job, { state: 'done', progress: 1, step: 'In BookOrbit’s Book Dock, ready to import' });
  } catch (err) {
    Object.assign(job, { state: 'failed', error: (err as Error).message });
    if (!job.stop.signal.aborted) console.error(`M4B of "${job.title}": ${job.error}`);
  } finally {
    busy = false;
    if (jobs.get(job.id) === job) plans.delete(job.id);
    void next();
  }
}

/** Stops it if it still runs. What it already put in the Book Dock stays there. */
export function dropJob(id: string): void {
  jobs.get(id)?.stop.abort(new Error('Cancelled'));
  jobs.delete(id);
  plans.delete(id);
  const at = line.findIndex((j) => j.id === id);
  if (at >= 0) line.splice(at, 1);
}

/** Everything Hardcover knows that belongs in the file. Without an answer, the book's card is enough. */
export async function detailsOf(card: Card): Promise<Details> {
  const found = await bookDetail(card.id).catch(() => null);
  const more = found && 'title' in found ? found : null;
  return { title: card.title, subtitle: card.subtitle, authors: card.authors, series: card.series, year: card.year, cover: card.cover, description: more?.description ?? null, genres: more?.genres.slice(0, 5).map((g) => g.name) };
}

let count = 0;
/** Starts one from the M4B page. */
export async function make(body: Row): Promise<{ id: string }> {
  if (!(await canMake())) throw bad('ffmpeg isn’t installed here. It comes with Readlyst’s Docker image.', 409);
  const problem = (await folderProblem()).dock;
  if (problem) throw bad(problem, 409);
  const { root, files } = await downloads(String(body.path ?? ''));
  const text = (v: unknown, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const card = Number.isSafeInteger(body.hardcoverId) ? (await cardsByIds([body.hardcoverId])).get(body.hardcoverId) : undefined;
  const known = card ? await detailsOf(card) : null;
  const title = text(body.title) || known?.title;
  if (!title) throw bad('Give the book a title');
  const titles = Array.isArray(body.titles) ? body.titles.map((t: unknown) => text(t)) : undefined;
  const mp3 = files.filter(isMp3).length;
  if (titles && titles.length !== mp3) throw bad('The files in that folder have changed. Open it again.', 409);
  const author = text(body.author);
  const id = `own-${++count}`;
  startJob(id, {
    root, files, order: body.order === 'track' ? 'track' : 'name', titles: titles?.map((t, i) => t || `Chapter ${i + 1}`),
    details: { ...known, title, authors: author ? author.split(/\s*;\s*/).filter(Boolean) : known?.authors ?? [], narrator: text(body.narrator) || null },
  });
  return { id };
}
