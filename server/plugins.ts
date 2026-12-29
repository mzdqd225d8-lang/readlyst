import { fork, type ChildProcess } from 'node:child_process';
import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config as app } from './config.ts';
import { db } from './db.ts';
import { sameAuthor, scoreRelease, tokens } from './match.ts';
import { readLimited, safeFetch } from './safe-fetch.ts';
import { SECRET_MASK, settings } from './settings.ts';
import type { Card, Kind, Release, Words } from './types.ts';

type Row = Record<string, any>;
export interface PluginField { key: string; type: 'boolean' | 'string' | 'number'; label: string; hint?: string; default?: boolean | string | number; format?: 'list'; options?: string[] }
export interface PluginInfo {
  type: string; label: string; version: string | null; mediaKinds: Kind[]; requiresCredential: boolean; credentialLabel: string;
  delivers: 'file' | 'torrent'; defaultBaseUrl: string; baseUrlHint: string | null; fields: PluginField[]; update: { manifestUrl: string; key: string } | null; keepalive: boolean;
  categories: Record<Kind, number[]>;
}
interface Stored { id: number; type: string; enabled: boolean; baseUrl: string; credential: string; allowPrivate: boolean; options: Record<string, unknown>; info: PluginInfo; lastError: string | null }

const ROOT = join(app.dataDir, 'plugins', 'indexers');
const RUNNER = join(import.meta.dirname, 'plugin-runner.mjs');
const MAX_SOURCE = 512 * 1024;
const MAX_ANSWER = 16 * 1024 * 1024;
export const PLUGIN_IDS = 1_000_000;
const bad = (message: string, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const fileOf = (type: string) => join(ROOT, type, 'index.mjs');

// ---- running a plugin ----

interface Call { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; source: Stored | null; signal: AbortController }

class Runner {
  readonly #child: ChildProcess;
  readonly #calls = new Map<number, Call>();
  readonly #ready: Promise<void>;
  #stderr = '';
  #next = 0;
  dead = false;

  constructor(path: string) {
    const file = realpathSync(path);
    this.#child = fork(RUNNER, [file], {
      env: {}, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'json',
      execArgv: ['--permission', `--allow-fs-read=${realpathSync(RUNNER)}`, `--allow-fs-read=${file}`, '--max-old-space-size=256', '--disable-warning=ExperimentalWarning'],
    });
    this.#child.stderr!.on('data', (d) => { this.#stderr = (this.#stderr + d).slice(-4000); });
    this.#ready = new Promise((resolve, reject) => {
      const slow = setTimeout(() => { reject(new Error('It did not finish loading')); this.stop(); }, 8000);
      this.#child.once('message', () => { clearTimeout(slow); resolve(); });
      this.#child.once('error', (err) => { clearTimeout(slow); reject(err); });
      this.#child.once('exit', () => {
        clearTimeout(slow);
        this.dead = true;
        const why = /^\w*Error(?: \[[^\]]+\])?: (.+)$/m.exec(this.#stderr)?.[1]?.slice(0, 200) ?? 'It stopped unexpectedly';
        reject(new Error(why));
        for (const id of [...this.#calls.keys()]) this.#finish(id, new Error(why));
      });
    });
    this.#ready.catch(() => undefined);
    this.#child.on('message', (m: Row) => { void this.#hear(m); });
  }

  #finish(id: number, error: Error | null, value?: unknown) {
    const held = this.#calls.get(id);
    if (!held) return;
    this.#calls.delete(id);
    clearTimeout(held.timer);
    held.signal.abort();
    if (error) held.reject(error); else held.resolve(value);
  }

  #tell(message: Row) { if (this.#child.connected) this.#child.send(message, () => undefined); }

  async #hear(m: Row) {
    if (m.type === 'result') return this.#finish(m.id, m.error ? Object.assign(new Error(m.error.message), { failure: m.error.failure }) : null, m.value);
    if (m.type === 'log') return void console.log(`plugin: ${String(m.message).replace(/[\r\n]+/g, ' ').slice(0, 300)}`);
    if (m.type !== 'fetch' && m.type !== 'credential') return;
    const held = this.#calls.get(m.id);
    try {
      if (!held?.source) throw new Error('This call is over');
      const value = m.type === 'credential' ? rotate(held.source, m.credential) : await this.#fetch(held, m);
      this.#tell({ type: 'answer', ask: m.ask, value });
    } catch (err) {
      this.#tell({ type: 'answer', ask: m.ask, error: { message: (err as Error).message, name: (err as Error).name } });
    }
  }

  async #fetch(held: Call, { url, init }: Row) {
    const { response, url: at, redirected } = await safeFetch(url, {
      ...init, allowPrivate: held.source!.allowPrivate, signal: AbortSignal.any([held.signal.signal, AbortSignal.timeout(25_000)]),
    });
    const body = await readLimited(response, MAX_ANSWER);
    // The body is already decoded, so the headers that described its packed form no longer hold.
    const headers = [...response.headers].filter(([k]) => k !== 'content-encoding' && k !== 'content-length');
    return { status: response.status, statusText: response.statusText, headers, body: body.toString('base64'), url: at, redirected };
  }

  async call<T>(method: string, source: Stored | null, args: Row, timeoutMs: number): Promise<T> {
    await this.#ready;
    const id = ++this.#next;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#finish(id, new Error('It did not answer in time'));
        this.#tell({ type: 'stop', id });
        // Stuck code can't hear that, so a plugin with nothing else to do is started afresh next time.
        if (!this.#calls.size) this.stop();
      }, timeoutMs);
      this.#calls.set(id, { resolve, reject, timer, source, signal: new AbortController() });
      this.#tell({ type: 'call', id, method, args, timeoutMs });
    });
  }

  stop() { this.dead = true; this.#child.kill('SIGKILL'); }
}

const runners = new Map<string, Runner>();
const halt = (type: string) => { runners.get(type)?.stop(); runners.delete(type); };
export const stopPlugins = () => { for (const type of [...runners.keys()]) halt(type); };

async function use<T>(source: Stored, method: string, args: Row, timeoutMs: number): Promise<T> {
  let runner = runners.get(source.type);
  if (!runner || runner.dead) runners.set(source.type, runner = new Runner(fileOf(source.type)));
  return runner.call<T>(method, source, {
    ...args,
    config: {
      id: source.id, name: source.info.label, baseUrl: source.baseUrl, credential: source.credential || null, allowPrivateAddress: source.allowPrivate,
      categories: source.info.categories, settings: { ...defaults(source.info), ...source.options },
    },
  }, timeoutMs);
}

// ---- what a plugin says about itself ----

const text = (v: unknown, max = 500): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;
const defaults = (info: PluginInfo) => Object.fromEntries(info.fields.filter((f) => f.default !== undefined).map((f) => [f.key, f.default]));

export function readInfo(d: Row): PluginInfo {
  const need = (ok: unknown, why: string) => { if (!ok) throw bad(`This isn’t a plugin Readlyst can use: ${why}`); };
  need(d.apiVersion === 1, d.apiVersion === undefined ? 'it doesn’t say which plugin version it is written for' : `it is written for plugin version ${d.apiVersion}, and Readlyst speaks version 1`);
  need(typeof d.type === 'string' && /^[a-z0-9][a-z0-9-]{0,29}$/.test(d.type), 'its type is missing or malformed');
  need(text(d.label), 'it has no name');
  need(d.version === undefined || (typeof d.version === 'string' && VERSION.test(d.version)), 'its version number is malformed');
  need(d.can?.search && d.can.test, 'it can’t search or can’t be tested');
  need(Boolean(d.can.resolveFile) !== Boolean(d.can.fetchTorrentFile), 'it must offer either files or torrents');
  need(typeof d.requiresCredential === 'boolean', 'it doesn’t say whether it needs an account');
  const kinds = (['ebook', 'audiobook'] as const).filter((k) => Array.isArray(d.mediaKinds) && d.mediaKinds.includes(k));
  need(kinds.length, 'it has neither ebooks nor audiobooks');
  const fields = (Array.isArray(d.settingsFields) ? d.settingsFields : []).map((f: Row): PluginField => {
    need(/^[a-zA-Z][a-zA-Z0-9]{0,39}$/.test(f?.key) && !(f.key in {}) && ['boolean', 'string', 'number'].includes(f.type) && text(f.label), 'one of its settings is malformed');
    return {
      key: f.key, type: f.type, label: text(f.label, 100)!, ...(text(f.hint) ? { hint: text(f.hint)! } : {}), ...(typeof f.default === f.type ? { default: f.default } : {}),
      ...(f.type === 'string' && f.format === 'list' ? { format: 'list', ...(Array.isArray(f.options) ? { options: f.options.map(String).slice(0, 100) } : {}) } : {}),
    };
  });
  const update = d.update && /^https:\/\//.test(d.update.manifestUrl ?? '') && /^[A-Za-z0-9_-]{43}$/.test(d.update.ed25519PublicKey ?? '') ? { manifestUrl: String(d.update.manifestUrl), key: String(d.update.ed25519PublicKey) } : null;
  const numbers = (v: unknown, or: number[]) => (Array.isArray(v) && v.length ? v.map(Number).filter(Number.isInteger) : or);
  return {
    type: d.type, label: text(d.label, 60)!, version: d.version ?? null, mediaKinds: kinds, requiresCredential: d.requiresCredential,
    credentialLabel: d.credentialKind === 'sessionId' ? 'Session ID' : 'API key', delivers: d.can.resolveFile ? 'file' : 'torrent',
    defaultBaseUrl: text(d.defaultBaseUrl) ?? '', baseUrlHint: text(d.baseUrlHint), fields, update, keepalive: Boolean(d.can.keepalive),
    categories: { ebook: numbers(d.defaultCategories?.ebook, [7000]), audiobook: numbers(d.defaultCategories?.audiobook, [3030]) },
  };
}

/** Loads the file in a throwaway process and reports what it claims to be. */
async function inspect(source: string): Promise<PluginInfo> {
  const size = Buffer.byteLength(source);
  if (!size) throw bad('That file is empty');
  if (size > MAX_SOURCE) throw bad('That file is too large to be a plugin');
  mkdirSync(ROOT, { recursive: true });
  const folder = join(ROOT, `.check-${randomUUID()}`);
  mkdirSync(folder);
  try {
    writeFileSync(join(folder, 'index.mjs'), source);
    const runner = new Runner(join(folder, 'index.mjs'));
    try { return readInfo(await runner.call<Row>('describe', null, {}, 5000)); } finally { runner.stop(); }
  } catch (err) {
    throw (err as { statusCode?: number }).statusCode ? err : bad(`That file can’t be loaded as a plugin: ${(err as Error).message}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// ---- installed plugins ----

const fromRow = (r: Row): Stored => ({
  id: r.id, type: r.type, enabled: Boolean(r.enabled), baseUrl: r.base_url, credential: r.credential, allowPrivate: Boolean(r.allow_private),
  options: JSON.parse(r.options), info: JSON.parse(r.info), lastError: r.last_error,
});
const all = () => (db.prepare('SELECT * FROM plugins ORDER BY id').all() as Row[]).map(fromRow);
function get(type: string): Stored {
  const row = db.prepare('SELECT * FROM plugins WHERE type = ?').get(type) as Row | undefined;
  if (!row) throw bad('That plugin is not installed', 404);
  return fromRow(row);
}
const usable = (p: Stored) => p.enabled && Boolean(p.baseUrl) && (!p.info.requiresCredential || Boolean(p.credential));
export const pluginsFor = (kind: Kind) => all().filter((p) => usable(p) && p.info.mediaKinds.includes(kind));

function rotate(source: Stored, credential: string): null {
  // Only if nobody has typed in a new one since this call began.
  if (db.prepare('UPDATE plugins SET credential = ? WHERE id = ? AND credential = ?').run(credential, source.id, source.credential).changes) source.credential = credential;
  return null;
}
const note = (p: Stored, error: string | null) => { db.prepare('UPDATE plugins SET last_error = ? WHERE id = ?').run(error, p.id); };

export const listPlugins = () => all().map(({ credential, ...p }) => ({ ...p, options: { ...defaults(p.info), ...p.options }, credential: credential ? SECRET_MASK : '', ready: usable({ ...p, credential }) }));

export async function checkPlugin(source: string) {
  const info = await inspect(source);
  const old = all().find((p) => p.type === info.type);
  return { info, replaces: old ? { version: old.info.version } : null };
}

function keep(info: PluginInfo, source: string): void {
  mkdirSync(join(ROOT, info.type), { recursive: true });
  writeFileSync(`${fileOf(info.type)}.new`, source, { mode: 0o600 });
  renameSync(`${fileOf(info.type)}.new`, fileOf(info.type));
  halt(info.type);
  // New plugins start switched off, until someone has looked at their settings.
  db.prepare(`INSERT INTO plugins (type, enabled, base_url, credential, allow_private, options, info) VALUES (?, 0, ?, '', 0, '{}', ?)
    ON CONFLICT(type) DO UPDATE SET info = excluded.info, last_error = NULL`).run(info.type, info.defaultBaseUrl, JSON.stringify(info));
}

export async function installPlugin(source: string) {
  const info = await inspect(source);
  keep(info, source);
  return { type: info.type };
}

export function removePlugin(type: string): void {
  get(type);
  halt(type);
  db.prepare('DELETE FROM plugins WHERE type = ?').run(type);
  rmSync(join(ROOT, type), { recursive: true, force: true });
}

/** Picks up plugin folders copied in by hand, laid out as BookOrbit has them. */
export async function loadPlugins(): Promise<void> {
  let names: string[] = [];
  try { names = readdirSync(ROOT); } catch { return; }
  const known = new Set(all().map((p) => p.type));
  for (const name of names) {
    if (name.startsWith('.')) { rmSync(join(ROOT, name), { recursive: true, force: true }); continue; }
    if (known.has(name)) continue;
    try {
      const source = readFileSync(join(ROOT, name, 'index.mjs'), 'utf8');
      const info = await inspect(source);
      if (info.type !== name) throw new Error(`its folder should be called ${info.type}`);
      keep(info, source);
    } catch (err) { console.error(`plugin ${name}:`, (err as Error).message); }
  }
}

function clean(field: PluginField, value: unknown): unknown {
  if (field.type === 'boolean') return value === true;
  if (field.type === 'number') { const n = Number(value); return value === '' || !Number.isFinite(n) ? field.default : n; }
  const given = String(value ?? '').slice(0, 2000);
  if (!field.options) return given;
  const allowed = new Set(field.options);
  return given.split(',').map((x) => x.trim()).filter((x) => allowed.has(x)).join(',');
}

export async function configurePlugin(type: string, patch: Row): Promise<void> {
  const p = get(type);
  const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : p.enabled;
  let { baseUrl, credential } = p;
  if (typeof patch.baseUrl === 'string') {
    const url = URL.parse(patch.baseUrl.trim());
    if (!url || !/^https?:$/.test(url.protocol)) throw bad('Enter the full address, starting with https://');
    baseUrl = url.href.replace(/\/+$/, '');
  }
  // A new address must not be sent the old one's key, so it has to be entered again.
  if (typeof patch.credential === 'string' && patch.credential !== SECRET_MASK) credential = patch.credential.trim();
  else if (baseUrl !== p.baseUrl) credential = '';
  const allowPrivate = typeof patch.allowPrivate === 'boolean' ? patch.allowPrivate : p.allowPrivate;
  const options = { ...p.options };
  if (patch.options && typeof patch.options === 'object') for (const f of p.info.fields) if (f.key in patch.options) options[f.key] = clean(f, patch.options[f.key]);
  if (enabled && !p.enabled && !usable({ ...p, enabled, baseUrl, credential })) throw bad(`Add its ${baseUrl ? p.info.credentialLabel : 'address'} before turning it on`);
  db.prepare('UPDATE plugins SET enabled = ?, base_url = ?, credential = ?, allow_private = ?, options = ?, last_error = NULL WHERE id = ?')
    .run(Number(enabled), baseUrl, credential, Number(allowPrivate), JSON.stringify(options), p.id);
  // Whatever it remembered, such as a signed-in session, belongs to the old settings.
  if (baseUrl !== p.baseUrl || credential !== p.credential || allowPrivate !== p.allowPrivate || !enabled) halt(type);
}

export async function testPlugin(type: string): Promise<{ ok: boolean; message: string }> {
  const p = get(type);
  if (p.info.requiresCredential && !p.credential) return { ok: false, message: `Add its ${p.info.credentialLabel} first` };
  try {
    const out = await use<Row | null>(p, 'test', {}, 40_000);
    const error = out?.success === true ? null : text(out?.error) ?? 'It didn’t say why';
    note(p, error);
    return { ok: !error, message: error ?? `Connected${text(out!.indexerName, 60) ? ` to ${text(out!.indexerName, 60)}` : ''}` };
  } catch (err) { note(p, (err as Error).message); return { ok: false, message: (err as Error).message }; }
}

// ---- updates, signed by whoever publishes the plugin ----

export function newer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split(/[-+]/)[0]!.split('.').map(Number)) as [number[], number[]];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return b.includes('-') && !a.includes('-');
}

export function verifySource(source: Buffer, manifest: Row, key: string): boolean {
  if (createHash('sha256').update(source).digest('hex') !== String(manifest.sha256).toLowerCase()) return false;
  try { return verify(null, source, createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' }), Buffer.from(String(manifest.signature), 'base64')); } catch { return false; }
}

export async function updatePlugin(type: string): Promise<{ message: string }> {
  const p = get(type);
  const { update, version, label } = p.info;
  if (!update) throw bad(`${label} has no update address. Install its newer file instead.`);
  const download = async (url: string, max: number) => {
    if (!url.startsWith('https://')) throw bad('The update address isn’t secure');
    const { response } = await safeFetch(url, { signal: AbortSignal.timeout(25_000), allowPrivate: false });
    if (!response.ok) throw bad(`The update address answered ${response.status}`, 502);
    return readLimited(response, max);
  };
  let manifest: Row;
  try { manifest = JSON.parse((await download(update.manifestUrl, 64 * 1024)).toString()); } catch (err) { throw bad(`Couldn’t check for an update: ${(err as Error).message}`, 502); }
  if (manifest.schemaVersion !== 1 || manifest.type !== type || !VERSION.test(manifest.version ?? '')) throw bad('The update address sent something unexpected', 502);
  if (version && !newer(manifest.version, version)) return { message: `Up to date, version ${version}` };
  const source = await download(String(manifest.sourceUrl), MAX_SOURCE);
  if (!verifySource(source, manifest, update.key)) throw bad('The update isn’t signed by the plugin’s publisher, so it wasn’t installed', 502);
  const info = await inspect(source.toString('utf8'));
  if (info.type !== type || info.version !== manifest.version) throw bad('The update isn’t what it claims to be, so it wasn’t installed', 502);
  keep(info, source.toString('utf8'));
  return { message: `Updated to version ${info.version}` };
}

let kept = Date.now();
/** Some sites end a session that goes unused, so their plugins check in every six hours. */
export function keepPluginsAlive(): void {
  if (Date.now() - kept < 6 * 36e5) return;
  kept = Date.now();
  for (const p of all()) if (usable(p) && p.info.keepalive) use(p, 'keepalive', {}, 60_000).catch((err: Error) => note(p, err.message));
}

// ---- searching and fetching ----

const count = (v: unknown): number | null => { const n = typeof v === 'string' && v.trim() ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null; };

/** Turns a plugin's result into a release, scored like Prowlarr's. The site states title, author and format apart, so those are compared rather than its display name. */
export function toRelease(raw: Row, p: { id: number; type: string; info: Pick<PluginInfo, 'label' | 'delivers'>; credential: string }, book: Card, kind: Kind, preferred: string[], anyTitle = false): Release | null {
  const guid = text(raw?.guid, 4000) ?? (typeof raw?.guid === 'number' ? String(raw.guid) : null);
  const title = text(raw?.title, 1000);
  if (!guid || !title) return null;
  const stated = text(raw.author, 300);
  // "Mary Wollstonecraft Shelley" and "Mary Shelley" are the same person, so the fuller name shouldn't count against it.
  const author = stated && (book.authors.find((a) => sameAuthor(a, stated)) ?? stated);
  const format = text(raw.format, 20)?.toLowerCase() ?? null;
  // Judged by surname, so initials and other spellings of a first name aren't taken for somebody else.
  const surnames = book.authors.map((a) => tokens(a).at(-1)).filter(Boolean);
  const otherAuthor = Boolean(stated && surnames.length && !surnames.some((s) => tokens(stated).includes(s!)));
  const compared = [otherAuthor ? null : author, text(raw.bookTitle, 1000) ?? title].filter(Boolean).join(' - ') + (format ? ` ${format}` : '');
  const info = text(raw.infoUrl, 4000);
  const release = scoreRelease({
    guid, title, indexerId: PLUGIN_IDS + p.id, indexer: p.info.label, size: count(raw.sizeBytes) ?? 0, protocol: p.info.delivers === 'file' ? 'direct' : 'torrent', seeders: count(raw.seeders),
    ageDays: null, infoHash: /^[0-9a-f]{40}$/i.test(raw.infoHash ?? '') ? raw.infoHash.toLowerCase() : null,
    infoUrl: info && /^https?:\/\//i.test(info) && !(p.credential && info.includes(p.credential)) ? info : null,
  }, book, kind, preferred, compared, anyTitle);
  if (!release) return null;
  if (otherAuthor) release.notes = ['Different author', ...release.notes.filter((n) => n !== 'Author not named')];
  const language = text(raw.language, 20)?.toLowerCase();
  const extra = [
    language && !/^en(g|glish)?\b/.test(language) && `Language: ${language}`,
    raw.abridged === true && 'Abridged', raw.vipOnly === true && 'Needs a paid account there',
  ].filter((x): x is string => Boolean(x) && !release.notes.includes(x as string));
  return { ...release, notes: [...release.notes, ...extra], match: extra.length || otherAuthor ? 'partial' : release.match, score: release.score - extra.length * 15 - (otherAuthor ? 20 : 0), author: stated, otherAuthor, plugin: { type: p.type, raw } };
}

export async function searchPlugin(p: Stored, book: Card, kind: Kind, words?: Words): Promise<Release[]> {
  const prefs = settings().requests;
  const query = { title: words?.title ?? book.title, author: (words ? words.author : book.authors[0]) || null, isbn13: null, isbn13s: [], mediaKind: kind, language: null, limit: 50 };
  try {
    const found = await use<Row[]>(p, 'search', { query }, 45_000);
    if (!Array.isArray(found)) throw new Error('It sent something that isn’t a list');
    note(p, null);
    return found.slice(0, 200).flatMap((raw) => toRelease(raw, p, book, kind, kind === 'ebook' ? prefs.ebookFormats : prefs.audioFormats, Boolean(words)) ?? []);
  } catch (err) {
    note(p, (err as Error).message);
    throw new Error(`${p.info.label}: ${(err as Error).message}`);
  }
}

export interface PluginFile { url: string; fileName: string; format: string | null; size: number | null; allowPrivate: boolean }
export async function pluginFile(release: Release): Promise<PluginFile> {
  const p = get(release.plugin!.type);
  const out = await use<Row | null>(p, 'resolveFile', { release: release.plugin!.raw }, 60_000);
  const url = text(out?.url, 8000);
  if (!url) throw new Error(`${p.info.label} gave no download address`);
  return { url, fileName: text(out!.fileName, 300) ?? '', format: text(out!.format, 20)?.toLowerCase() ?? null, size: count(out!.sizeBytes), allowPrivate: p.allowPrivate };
}
export async function pluginTorrent(release: Release): Promise<Buffer> {
  const bytes = Buffer.from(await use<string>(get(release.plugin!.type), 'fetchTorrentFile', { release: release.plugin!.raw }, 60_000), 'base64');
  if (bytes[0] !== 0x64 || bytes.length > 10 * 1024 * 1024) throw new Error(`${release.indexer} sent something that isn’t a torrent`);
  return bytes;
}
