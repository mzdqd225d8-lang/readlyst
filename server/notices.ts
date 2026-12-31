import type { Kind, RequestStatus } from './types.ts';
import { isNudge } from './waiting.ts';

/** Deciding what is worth a message, and how it reads. Sending is in notify.ts. */
export type NoticeKind = 'ready' | 'needs' | 'reminders' | 'series';
export interface Note { title: string; message: string; /** Where in Readlyst it leads. */ path: string }
export interface Noticed { id: number; title: string; kind: Kind; status: RequestStatus; detail: string | null; remindAt: number | null; notified: string | null }

const NEEDS: RequestStatus[] = ['choose', 'pick_files', 'failed', 'missing'];

/** Names the moment a request is at, so each one is told once. Null while there is nothing to tell. */
export function momentOf(r: Pick<Noticed, 'status' | 'remindAt'>, now = Date.now()): string | null {
  if (r.status === 'docked' || NEEDS.includes(r.status)) return r.status;
  return isNudge(r, now) ? `nudge:${r.remindAt}` : null;
}
export const kindOf = (moment: string): NoticeKind => (moment === 'docked' ? 'ready' : moment.startsWith('nudge') ? 'reminders' : 'needs');

const TITLES: Record<Exclude<NoticeKind, 'series'>, [string, string]> = {
  ready: ['Ready to import', 'books are ready to import'],
  needs: ['Needs you', 'requests need you'],
  reminders: ['Reminder', 'books still not found'],
};
const ASKS: Partial<Record<RequestStatus, string>> = { choose: 'Pick a release.', pick_files: 'Pick the files.', missing: 'It left the Book Dock, but isn’t in BookOrbit.' };

/** Everything of one sort goes in a single message, so a whole series doesn't buzz ten times. */
export function compose(kind: Exclude<NoticeKind, 'series'>, items: Noticed[]): Note {
  const [one, many] = TITLES[kind];
  const books = new Map<string, Noticed[]>();
  for (const r of items) books.set(r.title, [...(books.get(r.title) ?? []), r]);
  const name = (rs: Noticed[]) => `${rs[0]!.title} (${rs.map((r) => r.kind).join(' and ')})`;
  if (items.length === 1) {
    const r = items[0]!;
    const tail = kind === 'needs' ? ` ${r.status === 'failed' ? r.detail ?? '' : ASKS[r.status] ?? ''}`.trimEnd() : kind === 'reminders' ? ' still isn’t in your sources. Try a manual search or a magnet link.' : ' is in BookOrbit’s Book Dock.';
    return { title: one, message: `${name([r])}${kind === 'needs' ? '.' : ''}${tail}`, path: `/requests/${r.id}` };
  }
  const lines = [...books.values()].map(name);
  const more = lines.length - 8;
  const title = kind === 'needs' ? `${items.length} ${many}` : `${books.size === 1 ? one : `${books.size} ${many}`}`;
  return { title, message: [...lines.slice(0, 8), ...(more > 0 ? [`and ${more} more`] : [])].join('\n'), path: '/requests' };
}
