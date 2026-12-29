import { createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { config } from './config.ts';
import { safeName } from './importer.ts';
import { AUDIO_FORMATS, EBOOK_FORMATS } from './match.ts';
import { pluginFile } from './plugins.ts';
import { safeFetch } from './safe-fetch.ts';
import type { Release } from './types.ts';

/** Files a plugin points to are fetched here by Readlyst itself, since no download client is involved. */
export const DIRECT_DIR = join(config.dataDir, 'plugin-downloads');
const MAX_BYTES = 8 * 1024 ** 3;
const IDLE_MS = 120_000;
const AT_ONCE = 2;

export interface Fetching { state: 'waiting' | 'active' | 'done' | 'failed'; progress: number | null; path: string; error: string | null }
interface Job extends Fetching { stop: AbortController }
const jobs = new Map<number, Job>();
const line: (() => void)[] = [];
let active = 0;

async function turn(): Promise<void> {
  if (active >= AT_ONCE) await new Promise<void>((r) => line.push(r)); else active++;
}
const leave = () => { const next = line.shift(); if (next) next(); else active--; };

export const directStatus = (id: number): Fetching | undefined => jobs.get(id);

export function startDirect(id: number, release: Release): void {
  dropJob(id);
  const job: Job = { state: 'waiting', progress: null, path: join(DIRECT_DIR, `${id}-${Date.now()}`), error: null, stop: new AbortController() };
  jobs.set(id, job);
  void (async () => {
    await turn();
    try {
      job.stop.signal.throwIfAborted();
      job.state = 'active';
      await fetchTo(release, job);
      job.state = 'done';
    } catch (err) {
      job.state = 'failed';
      job.error = (err as Error).message;
      await rm(job.path, { recursive: true, force: true });
    } finally { leave(); }
  })();
}

function dropJob(id: number) { const job = jobs.get(id); job?.stop.abort(new Error('Cancelled')); jobs.delete(id); return job; }
/** Stops the download if it still runs, and removes what it fetched. */
export function clearDirect(id: number): void {
  const job = dropJob(id);
  if (job) void rm(job.path, { recursive: true, force: true }).catch(() => undefined);
}
/** Downloads don't outlive the process; a request still waiting for one starts it again. */
export const sweepDirect = () => rm(DIRECT_DIR, { recursive: true, force: true }).catch(() => undefined);

async function fetchTo(release: Release, job: Job): Promise<void> {
  const file = await pluginFile(release);
  const idle = new AbortController();
  let watch = setTimeout(() => idle.abort(new Error('The download stopped sending data')), IDLE_MS);
  const alive = () => { watch.refresh(); };
  const signal = AbortSignal.any([job.stop.signal, idle.signal]);
  try {
    const { response } = await safeFetch(file.url, { signal, allowPrivate: file.allowPrivate, headers: { 'User-Agent': 'Readlyst' } });
    if (!response.ok || !response.body) throw new Error(`${release.indexer} answered ${response.status} instead of sending the file`);
    if (/^text\/html\b/i.test(response.headers.get('content-type') ?? '')) { void response.body.cancel(); throw new Error(`${release.indexer} sent a web page instead of the file. Its download limit may be used up, or the link has expired.`); }
    const stated = response.headers.get('content-encoding') ? null : Number(response.headers.get('content-length')) || null;
    const total = stated ?? file.size;
    if (total && total > MAX_BYTES) throw new Error('The file is larger than 8 GB');
    await mkdir(job.path, { recursive: true });
    const given = safeName(file.fileName || release.title);
    const known = [...EBOOK_FORMATS, ...AUDIO_FORMATS, 'zip', 'rar', '7z'];
    const target = join(job.path, known.includes(extname(given).slice(1).toLowerCase()) || !file.format ? given : `${given}.${file.format.replace(/[^a-z0-9]/g, '')}`);
    let got = 0;
    const meter = new Transform({ transform(part: Buffer, _e, done) {
      got += part.length; alive();
      if (total) job.progress = Math.min(0.99, got / total);
      done(got > MAX_BYTES ? new Error('The file is larger than 8 GB') : null, part);
    } });
    await pipeline(Readable.fromWeb(response.body as never), meter, createWriteStream(target), { signal });
    if (!got || (stated && got !== stated)) throw new Error('The download was cut short');
    if (extname(target).toLowerCase() === '.zip') { await unpack(target, job.path, signal, alive); await rm(target); }
  } catch (err) {
    throw signal.aborted ? signal.reason : err;
  } finally { clearTimeout(watch); }
}

/** Takes the book files out of a zip. Names that point outside the folder are refused by the reader itself. */
export async function unpack(zip: string, folder: string, signal: AbortSignal, alive: () => void = () => undefined): Promise<void> {
  const wanted = new RegExp(`\\.(${[...EBOOK_FORMATS, ...AUDIO_FORMATS, 'jpe?g', 'png', 'webp', 'opf', 'cue'].join('|')})$`, 'i');
  const archive = await yauzl.openPromise(zip);
  const { size } = await stat(zip);
  let out = 0;
  let files = 0;
  try {
    for await (const entry of archive.eachEntry()) {
      if (entry.fileName.endsWith('/') || !wanted.test(entry.fileName) || /(^|\/)(\.|__MACOSX)/.test(entry.fileName)) continue;
      out += entry.uncompressedSize;
      if (++files > 5000 || out > MAX_BYTES || out > size * 200 + 50e6) throw new Error('The zip unpacks to far more than a book would');
      const to = join(folder, ...entry.fileName.split('/').map((part) => safeName(part)));
      await mkdir(dirname(to), { recursive: true });
      const meter = new Transform({ transform(part, _e, done) { alive(); done(null, part); } });
      await pipeline(await archive.openReadStreamPromise(entry), meter, createWriteStream(to), { signal });
    }
  } finally { archive.close(); }
  if (!files) throw new Error('The zip has no book files in it');
}
