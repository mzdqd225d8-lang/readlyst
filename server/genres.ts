import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { editProblem, KeyRefused, labelsNow, saveLabels } from './bookorbit.ts';
import { config } from './config.ts';
import { db, tx } from './db.ts';
import { ServiceError } from './fetch.ts';
import { key, loadLists, missingLabels, needsTidying, plan, sameList, targetGenres, type Change, type Found, type Lists, type Options, type Snapshot } from './genre-rules.ts';
import { askHardcover, combine, goodreads, provider, type Answer, type Match, type Source } from './genre-sources.ts';
import { keptOffHardcover, noteLabels, orbitBooks, orbitCard, orbitReadAt, syncBookOrbit, syncLibraries, syncReport, type OrbitRow } from './library.ts';
import { settings } from './settings.ts';

type Row = Record<string, any>;
/**
 * `pending` has a change to review, `applied` was written, `clean` needs nothing, `unmatched` was in no source,
 * `skipped` was turned down, `error` is tried again at the next check.
 */
export type GenreStatus = 'pending' | 'applied' | 'clean' | 'unmatched' | 'skipped' | 'error';
const STATUSES: GenreStatus[] = ['pending', 'applied', 'clean', 'unmatched', 'skipped', 'error'];
interface Undo { at: string; genresBefore: string[] | null; genresAfter: string[] | null; addedTags: string[]; newLocks: string[] }
interface Entry {
  id: number; status: GenreStatus; book: Snapshot; checkedAt: string;
  /** The Hardcover book it was looked up as. Left out when that isn't known. */
  hardcoverId?: number | null;
  found: Found | null; matches: Match[]; proposal: Change | null; excluded: string[]; undo: Undo[]; error: string | null; retry: boolean;
}

// ---- what is remembered about each book ----

let held: Map<number, Entry> | null = null;
const write = db.prepare('INSERT OR REPLACE INTO genre_books (id, entry) VALUES (?, ?)');
const save = (entry: Entry) => { entries().set(entry.id, entry); write.run(entry.id, JSON.stringify(entry)); };

function entries(): Map<number, Entry> {
  if (!held) {
    held = new Map((db.prepare('SELECT entry FROM genre_books').all() as Row[]).map((r) => { const e = JSON.parse(r.entry) as Entry; return [e.id, e]; }));
    if (!held.size) bringOver();
  }
  return held;
}

/** Carries on from the separate BookOrbit Genre Manager, when its state.json has been copied to data/genres. */
function bringOver(): void {
  let text: string;
  try { text = readFileSync(join(config.dataDir, 'genres', 'state.json'), 'utf8'); } catch { return; }
  try {
    const old = Object.values((JSON.parse(text) as { books: Record<string, Row> }).books).filter((e) => Number.isInteger(e.id) && STATUSES.includes(e.status) && e.book);
    tx(() => {
      for (const e of old) {
        const found = e.found ? { genres: e.found.genres ?? [], tropes: e.found.tropes ?? [], warnings: e.found.warnings ?? [], unknown: e.found.unmapped ?? [] } : null;
        save({ id: e.id, status: e.status, book: { title: e.book.title ?? '', authors: e.book.authors ?? [], genres: e.book.genres ?? [], tags: e.book.tags ?? [], lockedFields: e.book.lockedFields ?? [] }, checkedAt: e.checkedAt ?? new Date(0).toISOString(), found, matches: (e.matches ?? []).map((m: Row) => ({ source: String(m.source), title: String(m.title ?? ''), url: m.url ?? null })), proposal: e.proposal ?? null, excluded: e.excluded ?? [], undo: e.undo ?? [], error: null, retry: Boolean(e.retry) });
      }
    });
    console.log(`Genres: carried on from the Genre Manager with ${old.length} books`);
  } catch (err) { held = new Map(); console.error('Genres: state.json could not be used:', (err as Error).message); }
}

// ---- deciding ----

let lists: Lists | null = null;
const words = () => (lists ??= loadLists());
const options = (): Options => { const g = settings().genres; return { ...g, maxGenres: Math.max(1, g.maxGenres) }; };
const snapshot = (b: Row): Snapshot => ({
  title: b.title ?? 'Untitled', authors: (b.authors ?? []).map((a: Row | string) => (typeof a === 'string' ? a : a.name)),
  genres: b.genres ?? [], tags: b.tags ?? [], lockedFields: b.lockedFields ?? [],
});

/** Genres an earlier set of rules took off a book that today's would have left on it. */
function lostGenres({ book, found, undo, excluded }: Entry): string[] | null {
  const last = undo.at(-1);
  if (!last?.genresBefore || !last.genresAfter || !sameList(book.genres, last.genresAfter) || book.lockedFields.includes('genres')) return null;
  const kept = targetGenres([...last.genresBefore, ...book.genres], [], words(), options(), excluded);
  return kept.some((name) => !book.genres.includes(name)) ? targetGenres([...book.genres, ...kept], found?.genres ?? [], words(), options(), excluded) : null;
}

function planFor(entry: Entry): Change | null {
  const lost = lostGenres(entry);
  return lost ? { genres: lost, addTags: [] } : plan(entry.book, entry.found, words(), options(), entry.excluded);
}

function replan(entry: Entry): void {
  entry.proposal = planFor(entry);
  if (entry.proposal) entry.status = 'pending';
  else if (entry.status === 'pending') entry.status = entry.matches.length ? 'clean' : 'unmatched';
}

/** Follows edits made in BookOrbit since the last look, without asking the sources again. */
function refresh(entry: Entry, row: OrbitRow): void {
  const before = JSON.stringify(entry);
  const changed = !sameList(entry.book.genres, row.genres) || !sameList(entry.book.tags, row.tags ?? []);
  entry.book = snapshot(row);
  if (entry.hardcoverId === undefined) entry.hardcoverId = row.hardcoverId;
  const was = entry.status;
  if (was === 'pending' || (was === 'applied' && lostGenres(entry))) replan(entry);
  else if (['applied', 'clean', 'unmatched'].includes(was)) {
    // A metadata refresh in BookOrbit can bring messy genres back to a book that was tidied here.
    if (missingLabels(entry.book, entry.found, words(), options(), entry.excluded).length || (changed && was !== 'unmatched' && needsTidying(entry.book.genres, words()))) replan(entry);
  }
  if (JSON.stringify(entry) !== before) save(entry);
}

/** After a change to the settings, so that what waits for review is what would be written. */
export function replanGenres(): void {
  lists = null;
  const all = [...entries().values()];
  tx(() => {
    for (const entry of all) if (['pending', 'clean', 'unmatched'].includes(entry.status)) { replan(entry); save(entry); }
  });
}

// ---- looking books up ----

const scan = { running: false, done: 0, total: 0, at: null as number | null, problem: null as string | null, /** A source that isn't being asked, and why. */ notice: null as string | null };
let readAtScan: number | null = null;
const MONTH = 30 * 864e5;

export function startGenreScan({ everything = false, sync = 'all' as 'all' | 'bookorbit' | 'none' } = {}): boolean {
  if (scan.running) return false;
  // A state.json may have been put there since the last look.
  if (!held?.size) held = null;
  Object.assign(scan, { running: true, done: 0, total: 0, problem: null, notice: null });
  void runScan(everything, sync)
    .catch((err: Error) => { scan.problem = err.message; console.error('genres:', err.message); })
    .finally(() => { scan.running = false; scan.at = Date.now(); });
  return true;
}

/** Looks at new books whenever BookOrbit's list has been read again. */
export function checkGenres(): void {
  if (!settings().genres.on || scan.running) return;
  if (readAtScan === null) startGenreScan({ sync: 'bookorbit' });
  else if (orbitReadAt() > readAtScan) startGenreScan({ sync: 'none' });
}

async function runScan(everything: boolean, sync: 'all' | 'bookorbit' | 'none'): Promise<void> {
  lists = null;
  const before = orbitReadAt();
  readAtScan ??= 0;
  if (sync === 'all') await syncLibraries(); else if (sync === 'bookorbit') await syncBookOrbit();
  if (sync !== 'none' && orbitReadAt() === before) throw new ServiceError(syncReport().bookorbit ?? 'BookOrbit’s books couldn’t be read. They’re tried again after the next sync.');
  readAtScan = orbitReadAt();

  const due: OrbitRow[] = [];
  const books = orbitBooks();
  const known = entries();
  tx(() => {
    for (const row of books) {
      if (row.present === false) continue;
      const entry = known.get(row.id);
      if (entry) refresh(entry, row);
      if (!entry || isDue(entry, row, everything)) due.push(row);
    }
    const there = new Set(books.map((b) => b.id));
    for (const id of [...known.keys()]) if (!there.has(id)) { known.delete(id); db.prepare('DELETE FROM genre_books WHERE id = ?').run(id); }
  });
  const { goodreads: useGoodreads, provider: address } = settings().genres;
  if (settings().genres.autoApply) {
    const again = new Set(due.map((b) => b.id));
    await writeUnseen([...entries().values()].filter((e) => e.status === 'pending' && e.matches.length && !again.has(e.id)).map((e) => e.id));
  }

  scan.total = due.length;
  if (!due.length) return;
  const others: Source[] = address ? [provider(address, words())] : [];
  if (useGoodreads) {
    const source = await goodreads(words());
    if (source) others.push(source);
    else scan.notice = 'Goodreads is turned off in BookOrbit, so it isn’t asked. To use it, turn it on there under Settings > Metadata > Providers.';
  }
  const withHardcover = Boolean(settings().hardcover.token);
  for (let i = 0; i < due.length; i += 200) {
    const group = due.slice(i, i + 200);
    const answers = withHardcover ? await askHardcover([...new Set(group.flatMap((b) => b.hardcoverId ?? []))], words()) : new Map<number, Answer>();
    for (const row of group) {
      if (!settings().genres.on) return;
      await lookUp(row, answers.get(row.hardcoverId ?? 0) ?? null, others);
      scan.done++;
    }
  }
}

function isDue(entry: Entry, row: OrbitRow, everything: boolean): boolean {
  if (entry.status === 'skipped') return false;
  if (everything || entry.status === 'error' || entry.retry) return true;
  // Matched, or matched to another book. A match that is only missing for a moment changes nothing.
  if (entry.hardcoverId !== undefined && row.hardcoverId !== entry.hardcoverId && (row.hardcoverId || keptOffHardcover(row.id))) return true;
  return entry.status === 'unmatched' && Date.now() - Date.parse(entry.checkedAt) > MONTH;
}

async function lookUp(row: OrbitRow, hardcover: Answer | null, others: Source[]): Promise<void> {
  const answers = hardcover ? [hardcover] : [];
  const problems: string[] = [];
  for (const source of others) {
    try {
      const said = await source.find(row);
      if (said) answers.push(said);
    } catch (err) { problems.push((err as Error).message); }
  }
  // Read only now: the reader may have left something out while the sources were being asked.
  const old = entries().get(row.id);
  if (old?.status === 'skipped') return;
  const entry: Entry = {
    id: row.id, status: old?.status ?? 'clean', book: snapshot(row), hardcoverId: row.hardcoverId, checkedAt: new Date().toISOString(),
    found: old?.found ?? null, matches: old?.matches ?? [], proposal: null, excluded: old?.excluded ?? [], undo: old?.undo ?? [], error: problems.join(' ') || null, retry: problems.length > 0,
  };
  // With no answer at all, what was known before still counts, and so do the book's own genres and tags.
  if (answers.length || !problems.length) { entry.found = combine(answers); entry.matches = answers.map((a) => a.match); }
  entry.proposal = planFor(entry);
  if (entry.proposal) entry.status = 'pending';
  else if (!answers.length && problems.length) entry.status = 'error';
  else entry.status = !answers.length ? 'unmatched' : old?.status === 'applied' ? 'applied' : 'clean';
  save(entry);
  // Only a book that a source knows is written without the reader looking.
  if (settings().genres.autoApply && entry.proposal && answers.length) await writeUnseen([row.id]);
}

/** For automatic mode. A key that can't edit is said once, and the suggestions stay for review. */
async function writeUnseen(ids: number[]): Promise<void> {
  if (!ids.length || scan.problem) return;
  const { problem } = await writeAll(ids, applyOne);
  if (problem) scan.problem = problem;
}

// ---- writing ----

type Result = 'applied' | 'undone' | 'changed' | 'nothing' | 'failed';
const job = { running: false, kind: 'apply' as 'apply' | 'undo', done: 0, total: 0, summary: null as string | null, problem: null as string | null };
let busy: Promise<unknown> = Promise.resolve();

/** Writes to BookOrbit one book at a time, so two clicks can't cross. Stops when the key is the problem. */
function writeAll(ids: number[], work: (id: number) => Promise<Result>, step?: () => void): Promise<{ results: Result[]; problem: string | null }> {
  const run = busy.then(async () => {
    const results: Result[] = [];
    let problem: string | null = null;
    for (const id of ids) {
      try { results.push(await work(id)); } catch (err) {
        problem = (err as Error).message;
        if (err instanceof KeyRefused) break;
        results.push('failed');
        const entry = entries().get(id);
        if (entry) save({ ...entry, error: problem });
      }
      step?.();
    }
    return { results, problem };
  });
  busy = run.catch(() => undefined);
  return run;
}

async function applyOne(id: number, seen?: string): Promise<Result> {
  const entry = entries().get(id);
  if (entry?.status !== 'pending') return 'nothing';
  const expected = seen ?? JSON.stringify(entry.proposal);
  entry.book = snapshot(await labelsNow(id));
  const now = planFor(entry);
  if (!now || JSON.stringify(now) !== expected) { replan(entry); save(entry); return 'changed'; }
  const { genres, addTags } = now;
  const { genres: before, tags, lockedFields } = entry.book;
  const newLocks = settings().genres.lock && genres ? ['genres'] : [];
  const saved = await saveLabels(id, { ...(genres ? { genres } : {}), ...(addTags.length ? { tags: [...tags, ...addTags] } : {}) }, newLocks.length ? [...lockedFields, ...newLocks] : null);
  entry.undo.push({ at: new Date().toISOString(), genresBefore: genres ? before : null, genresAfter: genres, addedTags: addTags, newLocks });
  Object.assign(entry, { status: 'applied', proposal: null, error: null });
  keep(entry, saved);
  return 'applied';
}

/** Takes back the last change made here and keeps anything the reader did after it. */
async function undoOne(id: number): Promise<Result> {
  const entry = entries().get(id);
  const last = entry?.undo.at(-1);
  if (!entry || !last) return 'nothing';
  const now = snapshot(await labelsNow(id));
  const added = new Set(last.addedTags.map(key));
  const restore = last.genresBefore && last.genresAfter && sameList(now.genres, last.genresAfter) ? last.genresBefore : null;
  const saved = await saveLabels(id, { ...(restore ? { genres: restore } : {}), ...(added.size ? { tags: now.tags.filter((t) => !added.has(key(t))) } : {}) },
    last.newLocks.length ? now.lockedFields.filter((f) => !last.newLocks.includes(f)) : null);
  entry.undo.pop();
  Object.assign(entry, { status: 'skipped', proposal: null, error: null });
  keep(entry, saved);
  return 'undone';
}

function keep(entry: Entry, saved: Row): void {
  entry.book = snapshot(saved);
  save(entry);
  noteLabels(entry.id, entry.book);
}

function summary(results: Result[]): string {
  const n = (r: Result) => results.filter((x) => x === r).length;
  return [n('applied') && `${n('applied')} applied.`, n('undone') && `${n('undone')} undone.`,
    n('changed') && `${n('changed')} changed since you saw ${n('changed') === 1 ? 'it' : 'them'}, so look again.`, n('failed') && `${n('failed')} failed.`].filter(Boolean).join(' ') || 'Nothing to do.';
}

/** One book, as the reader saw it. Anything that changed in the meantime is shown again instead of written. */
export async function changeOne(kind: 'apply' | 'undo', id: number, seen?: Change) {
  const { results, problem } = await writeAll([id], kind === 'undo' ? undoOne : (book) => applyOne(book, seen && JSON.stringify({ genres: seen.genres, addTags: seen.addTags })));
  if (problem) throw new ServiceError(problem);
  return { result: results[0]! };
}

/** All of them takes about a second a book, so it carries on by itself and the page follows along. */
export function changeAll(kind: 'apply' | 'undo'): void {
  if (job.running) throw Object.assign(new Error('Wait for the current changes to finish'), { statusCode: 409 });
  const ids = idsWith(kind === 'apply' ? 'pending' : 'applied');
  Object.assign(job, { running: true, kind, done: 0, total: ids.length, summary: null, problem: null });
  void writeAll(ids, kind === 'apply' ? applyOne : undoOne, () => { job.done++; })
    .then(({ results, problem }) => { job.summary = summary(results); job.problem = problem; }, (err: Error) => { job.problem = err.message; })
    .finally(() => { job.running = false; });
}

// ---- the page ----

const entryOf = (id: number): Entry => {
  const entry = entries().get(id);
  if (!entry) throw Object.assign(new Error('That book is no longer in BookOrbit'), { statusCode: 404 });
  return entry;
};

/** Leaves a single name out of a book for good, or lets it back in. */
export function leaveOut(id: number, name: string): void {
  const entry = entryOf(id);
  entry.excluded = entry.excluded.includes(name) ? entry.excluded.filter((n) => n !== name) : [...entry.excluded, name];
  replan(entry);
  save(entry);
}

export function skipGenres(id: number, skip: boolean): void {
  const entry = entryOf(id);
  if (skip) { if (entry.status === 'pending') entry.status = 'skipped'; } else if (entry.status === 'skipped') { entry.status = 'pending'; replan(entry); }
  save(entry);
}

const idsWith = (status: GenreStatus) => [...entries().values()].filter((e) => e.status === status).map((e) => e.id);
export const genresWaiting = (): number => (settings().genres.on ? idsWith('pending').length : 0);
export const genreAccess = async () => ({ problem: await editProblem() });

const PAGE = 30;
export function genrePage(query: { status?: string; page?: string }) {
  const status = STATUSES.find((s) => s === query.status) ?? 'pending';
  const all = [...entries().values()];
  const unknown = new Map<string, number>();
  for (const e of all) for (const name of e.found?.unknown ?? []) unknown.set(name, (unknown.get(name) ?? 0) + 1);
  const list = all.filter((e) => e.status === status).sort((a, b) => a.book.title.localeCompare(b.book.title, undefined, { numeric: true }));
  const pages = Math.max(1, Math.ceil(list.length / PAGE));
  const page = Math.min(pages - 1, Math.max(0, Number(query.page) || 0));
  const rows = new Map(orbitBooks().map((b) => [b.id, b]));
  return {
    on: settings().genres.on, scan: { ...scan }, job: { ...job }, status, page, pages, total: list.length,
    counts: Object.fromEntries(STATUSES.map((s) => [s, all.filter((e) => e.status === s).length])) as Record<GenreStatus, number>,
    books: list.slice(page * PAGE, (page + 1) * PAGE).map((e) => {
      const row = rows.get(e.id);
      return { id: e.id, ...e.book, card: row ? orbitCard(row) : null, status: e.status, proposal: e.proposal, excluded: e.excluded, matches: e.matches, error: e.error, canUndo: e.undo.length > 0 };
    }),
    unknown: [...unknown].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([name, count]) => ({ name, count })),
  };
}
