import { db } from './db.ts';

export interface Settings {
  hardcover: { token: string };
  bookorbit: { url: string; publicUrl: string; apiKey: string };
  prowlarr: { url: string; apiKey: string };
  qbittorrent: { url: string; username: string; password: string; path: string; category: string };
  sabnzbd: { url: string; apiKey: string; path: string };
  requests: {
    /** Send the best match straight away when its title and author line up exactly. */
    autoGrab: boolean;
    /** What happens to a finished download: torrents keep seeding under "auto". */
    transfer: 'auto' | 'copy' | 'move';
    /** Leave the choice to the reader when a release would count against their ratio or is only for VIPs. */
    freeOnly: boolean;
    /** Turn audiobooks that come as MP3s into one M4B with chapters. */
    makeM4b: boolean;
    ebookFormats: string[];
    audioFormats: string[];
  };
  genres: {
    /** Look up the genres of BookOrbit's books and suggest tidier ones. */
    on: boolean;
    /** Write suggestions without waiting for the reader, for books a source knows. */
    autoApply: boolean;
    maxGenres: number;
    lgbtq: boolean;
    tropes: boolean;
    warnings: boolean;
    warningPrefix: string;
    /** Stop a metadata refresh in BookOrbit from changing genres that were written. */
    lock: boolean;
    goodreads: boolean;
    /** A metadata provider made for BookOrbit, such as Romance.io's. */
    provider: string;
  };
  ntfy: { url: string; topic: string; token: string };
  discord: { webhook: string };
  /** The chat is found from the last message the bot was sent, so most people never type it. */
  telegram: { botToken: string; chat: string };
  /** What is worth a message, and the address its links open. */
  notify: { ready: boolean; needs: boolean; reminders: boolean; series: boolean; address: string };
  /** Look for a new Readlyst once a day. */
  updates: { check: boolean };
  /** How old Discover may get before it is fetched again. 0 means only on request. */
  discover: { refreshHours: number };
}

export const SECRET_MASK = '••••••••';
const SECRETS: Record<string, string[]> = {
  hardcover: ['token'], bookorbit: ['apiKey'], prowlarr: ['apiKey'], qbittorrent: ['password'], sabnzbd: ['apiKey'],
  ntfy: ['token'], discord: ['webhook'], telegram: ['botToken'],
};

const DEFAULTS: Settings = {
  hardcover: { token: '' },
  bookorbit: { url: '', publicUrl: '', apiKey: '' },
  prowlarr: { url: '', apiKey: '' },
  qbittorrent: { url: '', username: '', password: '', path: '/downloads', category: '' },
  sabnzbd: { url: '', apiKey: '', path: '/downloads' },
  requests: { autoGrab: true, transfer: 'auto', freeOnly: false, makeM4b: false, ebookFormats: ['epub', 'azw3', 'mobi', 'pdf'], audioFormats: ['m4b', 'mp3'] },
  genres: { on: false, autoApply: false, maxGenres: 3, lgbtq: true, tropes: true, warnings: true, warningPrefix: 'CW:', lock: false, goodreads: true, provider: '' },
  ntfy: { url: 'https://ntfy.sh', topic: '', token: '' },
  discord: { webhook: '' },
  telegram: { botToken: '', chat: '' },
  notify: { ready: true, needs: true, reminders: true, series: true, address: '' },
  updates: { check: true },
  discover: { refreshHours: 24 },
};

export function getRaw<T>(key: string): T | undefined {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as T) : undefined;
}

export function setRaw(key: string, value: unknown): void {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
}

export function settings(): Settings {
  const out = structuredClone(DEFAULTS) as unknown as Record<string, Record<string, unknown>>;
  for (const key of Object.keys(DEFAULTS)) Object.assign(out[key]!, getRaw(key) ?? {});
  return out as unknown as Settings;
}

export function maskedSettings(): Settings {
  const out = settings() as unknown as Record<string, Record<string, unknown>>;
  for (const [group, keys] of Object.entries(SECRETS)) {
    for (const key of keys) if (out[group]![key]) out[group]![key] = SECRET_MASK;
  }
  return out as unknown as Settings;
}

function cleanValue(key: string, value: unknown, current: unknown): unknown {
  if (typeof current === 'boolean') return Boolean(value);
  if (typeof current === 'number') {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 && n <= 8760 ? Math.round(n) : current;
  }
  if (Array.isArray(current)) return Array.isArray(value) ? value.map(String).slice(0, 12) : current;
  const text = String(value ?? '').trim();
  if (key === 'transfer') return ['auto', 'copy', 'move'].includes(text) ? text : current;
  if (key === 'url' || key === 'publicUrl' || key === 'address' || key === 'provider') {
    if (!text) return '';
    const url = URL.parse(/^https?:\/\//i.test(text) ? text : `http://${text}`);
    if (!url) throw Object.assign(new Error(`"${text}" is not a web address`), { statusCode: 400 });
    return url.href.replace(/\/+$/, '');
  }
  if (key === 'webhook') {
    if (text && !/^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+$/.test(text)) throw Object.assign(new Error('That isn’t a Discord webhook address. It starts with https://discord.com/api/webhooks/'), { statusCode: 400 });
    return text;
  }
  if (key === 'botToken') {
    if (text && !/^\d+:[\w-]{30,}$/.test(text)) throw Object.assign(new Error('That isn’t a bot token. BotFather’s looks like 123456789:AAF… with a colon in it.'), { statusCode: 400 });
    return text;
  }
  if (key === 'chat') {
    if (text && !/^(-?\d+|@\w{4,})$/.test(text)) throw Object.assign(new Error('A chat is a number, or a channel’s @name. Leave it empty and Readlyst finds it.'), { statusCode: 400 });
    return text;
  }
  if (key === 'topic') {
    // People paste the whole address as often as the name at the end of it.
    const topic = text.replace(/\/+$/, '').split('/').at(-1)!;
    if (topic && !/^[-_A-Za-z0-9]{1,64}$/.test(topic)) throw Object.assign(new Error('A topic can only have letters, numbers, dashes and underscores'), { statusCode: 400 });
    return topic;
  }
  if (key === 'token') return text.replace(/^["']|["']$/g, '').replace(/^bearer\s+/i, '');
  return text;
}

/** Merges a partial update. A masked secret means "leave it as it is". */
export function mergeSettings(patch: Record<string, Record<string, unknown>>): Settings {
  const next = settings() as unknown as Record<string, Record<string, unknown>>;
  for (const group of Object.keys(DEFAULTS)) {
    if (!patch?.[group] || typeof patch[group] !== 'object') continue;
    const wasUrl = next[group]!.url;
    for (const [key, value] of Object.entries(patch[group])) {
      if (!(key in next[group]!) || value === SECRET_MASK) continue;
      next[group]![key] = cleanValue(key, value, next[group]![key]);
    }
    // A changed address must not keep a secret the reader didn't re-enter: saving or testing would
    // otherwise send the old key or password to the new host. Clear it so it has to be entered again.
    if ('url' in next[group]! && next[group]!.url !== wasUrl) {
      for (const secret of SECRETS[group] ?? []) {
        const given = patch[group]![secret];
        if (given === undefined || given === SECRET_MASK) next[group]![secret] = '';
      }
    }
  }
  return next as unknown as Settings;
}

export function saveSettings(patch: Record<string, Record<string, unknown>>): Settings {
  const next = mergeSettings(patch);
  for (const group of Object.keys(DEFAULTS)) setRaw(group, next[group as keyof Settings]);
  return next;
}
