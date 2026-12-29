import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { cacheGet, cacheSet } from './db.ts';
import { config } from './config.ts';
import { call, ServiceError } from './fetch.ts';
import { settings } from './settings.ts';
import type { Card } from './types.ts';

/** Everything a cover tile needs. */
export const CARD = `
  id slug title subtitle rating ratings_count users_count release_date release_year compilation
  default_audio_edition_id default_ebook_edition_id cached_image cached_contributors
  featured_book_series { position series { id name } }
`;

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

// Hardcover allows 60 a minute with a burst of 10, so calls are spaced once the burst is spent.
let allowance = 8;
let refilledAt = Date.now();
let queue: Promise<void> = Promise.resolve();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const urgent = new AsyncLocalStorage<boolean>();
/** For something the reader is waiting on. It goes ahead of the queue, using the room left between our burst and Hardcover's. */
export const urgently = <T>(fn: () => Promise<T>): Promise<T> => urgent.run(true, fn);

function takeTurn(): Promise<void> {
  if (urgent.getStore()) { allowance -= 1; return Promise.resolve(); }
  queue = queue.then(async () => {
    const now = Date.now();
    allowance = Math.min(8, allowance + (now - refilledAt) / 1000);
    refilledAt = now;
    if (allowance < 1) {
      await sleep((1 - allowance) * 1000);
      allowance = 1;
      refilledAt = Date.now();
    }
    allowance -= 1;
  });
  return queue;
}

const skipCache = new AsyncLocalStorage<boolean>();
/** Runs something that wants current answers. Saved ones are still used if Hardcover can't be reached. */
export const withFreshAnswers = <T>(fn: () => Promise<T>): Promise<T> => skipCache.run(true, fn);

export interface QueryOptions { ttlMs?: number; token?: string; /** It changes something, so it must never be sent twice. */ write?: boolean }

export async function hardcover<T = Row>(query: string, variables: Record<string, unknown> = {}, { ttlMs = 0, token, write }: QueryOptions = {}): Promise<T> {
  const key = token ?? settings().hardcover.token;
  if (!key) throw new ServiceError('Hardcover is not connected yet');
  const hash = createHash('sha256').update(JSON.stringify([key, query, variables])).digest('hex');
  const cacheKey = `hc:${hash}`;
  if (ttlMs && !skipCache.getStore()) {
    const hit = cacheGet<T>(cacheKey);
    if (hit) return hit;
  }
  try {
    const data = await send<T>(query, variables, key, write);
    if (ttlMs) cacheSet(cacheKey, data, ttlMs);
    return data;
  } catch (err) {
    const stale = ttlMs ? cacheGet<T>(cacheKey, true) : undefined;
    if (stale) return stale;
    throw err;
  }
}

async function send<T>(query: string, variables: Record<string, unknown>, key: string, write = false): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    await takeTurn();
    const res = await call(config.hardcoverUrl, {
      service: 'Hardcover', method: 'POST', timeoutMs: 40_000, readOnly: !write, fixedAddress: true,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ query, variables }),
    });
    const text = await res.text();
    if (res.status === 429 || res.status === 503) {
      const wait = Number(res.headers.get('retry-after')) || 5 * (attempt + 1);
      if (attempt < 2 && wait <= 60) { await sleep(wait * 1000); continue; }
      throw new ServiceError(res.status === 429 ? 'Hardcover’s request limit is used up for now. Try again later.' : 'Hardcover is temporarily unavailable', res.status);
    }
    let body: Row = {};
    try { body = JSON.parse(text); } catch { /* reported below */ }
    if (res.status === 401) throw new ServiceError('Hardcover refused the token. It may have expired.', 401);
    if (write && (body.error === 'insufficient_scope' || res.status === 403)) throw new ServiceError('Your Hardcover token can only read, so Readlyst can’t change your shelves yet. Create a new token in Settings.', 403);
    if (body.error === 'insufficient_scope') throw new ServiceError(`The Hardcover token is missing a permission: ${body.scope ?? body.error_description}`, 403);
    if (!res.ok) throw new ServiceError(`Hardcover answered ${res.status}${body.message || body.error ? `: ${body.message ?? body.error}` : ''}`, res.status);
    if (body.errors?.length) throw new ServiceError(`Hardcover: ${body.errors[0].message ?? body.errors[0]}`);
    if (!body.data) throw new ServiceError('Hardcover sent an empty answer');
    return body.data as T;
  }
}

export function authorsOf(contributors: unknown): string[] {
  if (!Array.isArray(contributors)) return [];
  const main = contributors.filter((c: Row) => !c?.contribution || /^author$/i.test(c.contribution));
  return [...new Set((main.length ? main : contributors.slice(0, 1)).map((c: Row) => c?.author?.name ?? c?.name).filter(Boolean) as string[])];
}

export function toCard(row: Row): Card {
  const link = row.featured_book_series;
  return {
    id: row.id, slug: row.slug ?? String(row.id), title: row.title ?? 'Untitled', subtitle: row.subtitle || null,
    authors: authorsOf(row.cached_contributors).slice(0, 4),
    cover: safeUrl(row.cached_image?.url), color: /^#[0-9a-f]{6}$/i.test(row.cached_image?.color ?? '') ? row.cached_image.color : null,
    rating: row.rating == null ? null : Number(row.rating), ratingsCount: row.ratings_count ?? 0, readers: row.users_count ?? 0,
    releaseDate: row.release_date ?? null, year: row.release_year ?? null, compilation: Boolean(row.compilation),
    series: link?.series ? { id: link.series.id, name: link.series.name, position: link.position ?? null } : null,
    hasEbook: row.default_ebook_edition_id != null, hasAudio: row.default_audio_edition_id != null,
  };
}

/** The entry a merged duplicate now points to, or the book itself. */
export const currentCard = (row: Row): Card => toCard(row.canonical ?? row);

export const safeUrl = (url: unknown): string | null => (typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null);

export interface TagEntry { name: string; count: number; spoiler: boolean }

/** `cached_tags` is keyed by category; the exact spelling is matched loosely since the API is in beta. */
export function tagsIn(cached: unknown, category: string): TagEntry[] {
  if (!cached || typeof cached !== 'object') return [];
  const wanted = category.toLowerCase().replace(/[^a-z]/g, '');
  const found = Object.entries(cached as Row).find(([key]) => key.toLowerCase().replace(/[^a-z]/g, '').replace(/s$/, '') === wanted);
  if (!Array.isArray(found?.[1])) return [];
  return found[1]
    .map((t: Row | string) => (typeof t === 'string'
      ? { name: t, count: 1, spoiler: false }
      : { name: String(t.tag ?? t.name ?? ''), count: Number(t.count ?? 1), spoiler: Number(t.spoilerRatio ?? t.spoiler_ratio ?? 0) >= 0.5 }))
    .filter((t: TagEntry) => t.name)
    .sort((a: TagEntry, b: TagEntry) => b.count - a.count);
}

export function idList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => Number(typeof v === 'object' && v ? (v as Row).id : v)).filter(Number.isInteger);
}

const HOUR = 36e5;

export async function cardsByIds(ids: number[]): Promise<Map<number, Card>> {
  const out = new Map<number, Card>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 400) {
    const slice = unique.slice(i, i + 400);
    const data = await hardcover<{ books: Row[] }>(
      `query Cards($ids: [Int!]!, $n: Int!) { books(where: {id: {_in: $ids}}, limit: $n) { ${CARD} canonical { ${CARD} } } }`,
      { ids: slice, n: slice.length }, { ttlMs: 12 * HOUR });
    for (const row of data.books) out.set(row.id, currentCard(row));
  }
  return out;
}

export async function whoAmI(token?: string): Promise<{ id: number; username: string }> {
  const data = await hardcover<{ me: Row[] | Row }>('query Me { me { id username } }', {}, token ? { token } : { ttlMs: 24 * HOUR });
  const me = Array.isArray(data.me) ? data.me[0] : data.me;
  if (!me?.id) throw new ServiceError('Hardcover did not say whose token this is');
  return me as { id: number; username: string };
}
