import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import { db } from './db.ts';
import { getRaw, setRaw } from './settings.ts';

interface Account { username: string; salt: string; hash: string }
const DAYS = 60;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const derive = (password: string, salt: string) => scryptSync(password, Buffer.from(salt, 'hex'), 64);

export const hasAccount = (): boolean => Boolean(getRaw<Account>('account'));

/**
 * A one-time code, shown in the container log on first start, that whoever creates the first account
 * must quote. Without it, a stranger who reaches a fresh install before its owner does could claim the
 * login. It lives only in memory, so a restart (before setup) issues a new one, and it stops mattering
 * once an account exists. The address can't be trusted for this (trustProxy makes X-Forwarded-For
 * spoofable), so a code the owner reads from the log is used instead.
 */
let code: string | null = null;
export function setupCode(): string | null {
  if (hasAccount()) return (code = null);
  return (code ??= Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('')).join('-'));
}
/** No letters or numbers that look alike, because people type this by hand. */
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** Spaces, dashes and capitals don't matter. */
const bare = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '');

export function createAccount(username: string, password: string, givenCode?: string): void {
  if (hasAccount()) throw Object.assign(new Error('Readlyst is already set up'), { statusCode: 409 });
  const expected = setupCode();
  if (expected && bare(givenCode ?? '') !== bare(expected)) {
    throw Object.assign(new Error(givenCode?.trim() ? 'That isn’t the current setup code. Readlyst makes a new one each time it starts, so use the last one in its log.' : 'Enter the setup code shown in the container log'), { statusCode: 403 });
  }
  if (!username.trim()) throw Object.assign(new Error('Choose a username'), { statusCode: 400 });
  if (password.length < 8) throw Object.assign(new Error('Use at least 8 characters for the password'), { statusCode: 400 });
  const salt = randomBytes(16).toString('hex');
  setRaw('account', { username: username.trim(), salt, hash: derive(password, salt).toString('hex') });
  code = null;
}

let failures: number[] = [];
export function checkLogin(username: string, password: string): boolean {
  failures = failures.filter((t) => t > Date.now() - 5 * 60e3);
  if (failures.length >= 10) throw Object.assign(new Error('Too many attempts. Wait five minutes.'), { statusCode: 429 });
  const account = getRaw<Account>('account');
  if (!account) return false;
  const ok = timingSafeEqual(derive(password, account.salt), Buffer.from(account.hash, 'hex')) && username.trim().toLowerCase() === account.username.toLowerCase();
  if (!ok) failures.push(Date.now());
  return ok;
}

export function openSession(): string {
  const token = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)').run(digest(token), Date.now() + DAYS * 864e5);
  return token;
}
export const validSession = (token: string | undefined): boolean =>
  Boolean(token && db.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?').get(digest(token), Date.now()));
export const closeSession = (token: string | undefined): void => { if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest(token)); };

export const cookie = (token: string, secure: boolean): string =>
  `readlyst=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? DAYS * 86400 : 0}${secure ? '; Secure' : ''}`;
export const readCookie = (header: string | undefined): string | undefined => header?.match(/(?:^|;\s*)readlyst=([^;]+)/)?.[1];
