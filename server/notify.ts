import { config } from './config.ts';
import { db } from './db.ts';
import { call, ServiceError } from './fetch.ts';
import { compose, kindOf, momentOf, type Note, type Noticed, type NoticeKind } from './notices.ts';
import { getRaw, saveSettings, setRaw, settings, type Settings } from './settings.ts';

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

async function toNtfy(s: Settings, note: Note): Promise<void> {
  const { url, topic, token } = s.ntfy;
  const res = await call(`${url || 'https://ntfy.sh'}/`, {
    service: 'ntfy', method: 'POST', timeoutMs: 15_000, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ topic, title: note.title, message: clip(note.message, 1500), tags: ['books'], ...(link(s, note) ? { click: link(s, note) } : {}) }),
  });
  void res.body?.cancel();
  if (res.status === 401 || res.status === 403) throw new ServiceError('ntfy refused the access token, or this topic needs one', res.status);
  if (res.status === 429) throw new ServiceError('ntfy’s message limit is used up for now', 429);
  if (!res.ok) throw new ServiceError(`ntfy answered ${res.status}. Check the address and topic.`, res.status);
}

async function toDiscord(s: Settings, note: Note): Promise<void> {
  const url = link(s, note);
  const res = await call(s.discord.webhook, {
    service: 'Discord', method: 'POST', timeoutMs: 15_000, fixedAddress: true, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ embeds: [{ title: clip(note.title, 250), description: clip(note.message, 2000), color: 0xff8f6b, ...(url ? { url } : {}) }], allowed_mentions: { parse: [] } }),
  });
  void res.body?.cancel();
  if ([401, 403, 404].includes(res.status)) throw new ServiceError('Discord doesn’t know this webhook any more. Create a new one.', res.status);
  if (!res.ok) throw new ServiceError(`Discord answered ${res.status}`, res.status);
}

interface Answer { ok: boolean; result?: any; description?: string; error_code?: number }

/** The token is part of Telegram's addresses, so nothing here may put an address in an error. */
async function telegram(token: string, method: string, body: Record<string, unknown>): Promise<Answer['result']> {
  const res = await call(`${config.telegramUrl}/bot${token}/${method}`, { service: 'Telegram', method: 'POST', timeoutMs: 15_000, fixedAddress: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const answer = await res.json().catch(() => null) as Answer | null;
  if (answer?.ok) return answer.result;
  const why = answer?.description ?? '';
  if (res.status === 401 || res.status === 404) throw new ServiceError('Telegram doesn’t know this bot token. Copy it again from BotFather.', res.status);
  if (res.status === 403) throw new ServiceError('The bot isn’t allowed to write in that chat. Open it in Telegram and press Start, or add it to the group again.', 403);
  if (res.status === 409) throw new ServiceError('Another program is using this bot. Make a separate bot for Readlyst.', 409);
  if (/chat not found/i.test(why)) throw new ServiceError('Telegram can’t find that chat. Send the bot a message, clear the chat here, then test again.', 400);
  throw new ServiceError(`Telegram answered ${res.status}${why ? `: ${why}` : ''}`, res.status);
}

async function toTelegram(s: Settings, note: Note): Promise<void> {
  const url = link(s, note);
  // Sent as plain text, so nothing in a title can be read as formatting.
  await telegram(s.telegram.botToken, 'sendMessage', { chat_id: s.telegram.chat, text: [note.title, clip(note.message, 2000), ...(url ? [url] : [])].join('\n\n'), link_preview_options: { is_disabled: true } });
}

/** The chat the bot heard from last: someone writing to it, or a group it was added to. */
export function lastChat(updates: any[]): { id: string; name: string } | null {
  for (const u of updates.toReversed()) {
    const chat = (u.message ?? u.channel_post ?? u.my_chat_member)?.chat;
    if (chat?.id != null && !['left', 'kicked'].includes(u.my_chat_member?.new_chat_member?.status)) return { id: String(chat.id), name: chat.title ?? chat.first_name ?? chat.username ?? 'your chat' };
  }
  return null;
}

const link = (s: Settings, note: Note) => (s.notify.address ? s.notify.address + note.path : null);
const channels = (s: Settings) => [...(s.ntfy.topic ? [toNtfy] : []), ...(s.discord.webhook ? [toDiscord] : []), ...(s.telegram.botToken && s.telegram.chat ? [toTelegram] : [])];
export const canNotify = () => channels(settings()).length > 0;

/** Counts as sent once any channel has it, since repeating it would double it there. */
async function deliver(note: Note): Promise<void> {
  const s = settings();
  const done = await Promise.allSettled(channels(s).map((send) => send(s, note)));
  const failed = done.flatMap((d) => (d.status === 'rejected' ? [(d.reason as Error).message] : []));
  if ((getRaw('notifyProblem') ?? null) !== (failed.join('. ') || null)) setRaw('notifyProblem', failed.join('. ') || null);
  if (failed.length === done.length) throw new Error(failed.join('. '));
}
export const notifyProblem = () => (canNotify() ? getRaw<string | null>('notifyProblem') ?? null : null);

/** For news that isn't about where a request stands. A message that can't be sent is only logged. */
export async function tell(kind: NoticeKind, note: Note): Promise<void> {
  if (!canNotify() || !settings().notify[kind]) return;
  await deliver(note).catch((err: Error) => console.error('Notification:', err.message));
}

let retryAt = 0;
/** A test that arrives means waiting messages can go out now. */
const worksAgain = () => { retryAt = 0; setRaw('notifyProblem', null); };

const TEST: Note = { title: 'Readlyst is connected', message: 'You’ll hear from it here when a book is ready or needs you.', path: '/requests' };
export const testNtfy = async (s: Settings) => {
  if (!s.ntfy.topic) throw new ServiceError('Enter a topic first');
  await toNtfy(s, TEST);
  worksAgain();
  return `Test sent to ${s.ntfy.topic}. It should be on your phone now.`;
};
export const testDiscord = async (s: Settings) => {
  if (!s.discord.webhook) throw new ServiceError('Paste a webhook address first');
  await toDiscord(s, TEST);
  worksAgain();
  return 'Test sent. Look in the channel.';
};

export const testTelegram = async (s: Settings) => {
  const { botToken } = s.telegram;
  if (!botToken) throw new ServiceError('Paste the bot token first');
  let found = null;
  if (!s.telegram.chat) {
    found = lastChat(await telegram(botToken, 'getUpdates', { offset: -100, limit: 100, timeout: 0 }));
    if (!found) throw new ServiceError('The token works. Now open your bot in Telegram, press Start or send it any message, then press Save and test again.');
    s.telegram.chat = found.id;
  }
  await toTelegram(s, TEST);
  if (found) saveSettings({ telegram: { chat: found.id } });
  worksAgain();
  return `Test sent${found ? ` to ${found.name}` : ''}. Look in Telegram.`;
};

const mark = (id: number, moment: string | null) => db.prepare('UPDATE requests SET notified = ? WHERE id = ?').run(moment, id);

/** Tells the reader about requests that have reached a point where something is up to them. */
export async function announce(): Promise<void> {
  const rows = db.prepare("SELECT id, kind, status, detail, card, remind_at, notified FROM requests WHERE status IN ('docked','choose','pick_files','failed','missing','not_found') OR notified IS NOT NULL").all() as Record<string, any>[];
  const s = settings();
  const on = channels(s).length > 0;
  const fresh = new Map<Exclude<NoticeKind, 'series'>, (Noticed & { moment: string })[]>();
  for (const row of rows) {
    const r: Noticed = { id: row.id, kind: row.kind, status: row.status, detail: row.detail, title: JSON.parse(row.card).title, remindAt: row.remind_at, notified: row.notified };
    const moment = momentOf(r);
    if (moment === r.notified) continue;
    const kind = moment ? kindOf(moment) : null;
    // Whatever happened while messages were off is old news by the time they're turned on.
    if (!moment || !on || !s.notify[kind!]) mark(r.id, moment);
    else fresh.set(kind as 'ready', [...(fresh.get(kind as 'ready') ?? []), { ...r, moment }]);
  }
  if (!fresh.size || retryAt > Date.now()) return;
  for (const [kind, items] of fresh) {
    try { await deliver(compose(kind, items)); } catch (err) {
      console.error('Notification:', (err as Error).message);
      retryAt = Date.now() + 10 * 60e3;
      return;
    }
    for (const r of items) mark(r.id, r.moment);
  }
}

/** The reader is looking at this request right now, so its state needs no message. */
export function seen(id: number): void {
  const row = db.prepare('SELECT status, remind_at FROM requests WHERE id = ?').get(id) as Record<string, any> | undefined;
  if (row) mark(id, momentOf({ status: row.status, remindAt: row.remind_at }));
}
