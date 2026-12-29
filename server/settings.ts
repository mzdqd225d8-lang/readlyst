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
    ebookFormats: string[];
    audioFormats: string[];
  };
  /** How old Discover may get before it is fetched again. 0 means only on request. */
  discover: { refreshHours: number };
}

export const SECRET_MASK = '••••••••';
const SECRETS: Record<string, string[]> = {
  hardcover: ['token'], bookorbit: ['apiKey'], prowlarr: ['apiKey'], qbittorrent: ['password'], sabnzbd: ['apiKey'],
};

const DEFAULTS: Settings = {
  hardcover: { token: '' },
  bookorbit: { url: '', publicUrl: '', apiKey: '' },
  prowlarr: { url: '', apiKey: '' },
  qbittorrent: { url: '', username: '', password: '', path: '/downloads', category: '' },
  sabnzbd: { url: '', apiKey: '', path: '/downloads' },
  requests: { autoGrab: true, transfer: 'auto', ebookFormats: ['epub', 'azw3', 'mobi', 'pdf'], audioFormats: ['m4b', 'mp3'] },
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
  if (key === 'url' || key === 'publicUrl') {
    if (!text) return '';
    const url = URL.parse(/^https?:\/\//i.test(text) ? text : `http://${text}`);
    if (!url) throw Object.assign(new Error(`"${text}" is not a web address`), { statusCode: 400 });
    return url.href.replace(/\/+$/, '');
  }
  if (key === 'token') return text.replace(/^["']|["']$/g, '').replace(/^bearer\s+/i, '');
  return text;
}

/** Merges a partial update. A masked secret means "leave it as it is". */
export function mergeSettings(patch: Record<string, Record<string, unknown>>): Settings {
  const next = settings() as unknown as Record<string, Record<string, unknown>>;
  for (const group of Object.keys(DEFAULTS)) {
    if (!patch?.[group] || typeof patch[group] !== 'object') continue;
    for (const [key, value] of Object.entries(patch[group])) {
      if (!(key in next[group]!) || value === SECRET_MASK) continue;
      next[group]![key] = cleanValue(key, value, next[group]![key]);
    }
  }
  return next as unknown as Settings;
}

export function saveSettings(patch: Record<string, Record<string, unknown>>): Settings {
  const next = mergeSettings(patch);
  for (const group of Object.keys(DEFAULTS)) setRaw(group, next[group as keyof Settings]);
  return next;
}
