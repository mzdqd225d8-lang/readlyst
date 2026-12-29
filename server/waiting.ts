/** How often a book that nobody has yet is looked for again. */
const HOUR = 36e5;
const CADENCE: Record<number, string> = { 1: 'once a day', 3: 'every 3 days', 7: 'every week', 14: 'every 2 weeks', 30: 'every month' };

export const isCadence = (days: unknown): days is number | null => days === null || (typeof days === 'number' && days in CADENCE);
export const isReminder = (days: unknown): days is number | null => days === null || (typeof days === 'number' && [3, 7, 14, 30].includes(days));

/** Twice a day unless the reader chose otherwise, and daily for a book that isn't out. */
export const waitMs = (days: number | null, due: boolean): number => (days ? days * 24 : due ? 24 : 12) * HOUR;
export const waitText = (days: number | null, due: boolean): string => `Readlyst checks again ${days ? CADENCE[days] : due ? 'once a day' : 'twice a day'}.`;
/** Puts a new rhythm in a message that already names one. */
export const retimed = (detail: string | null, text: string): string => (/Readlyst checks[^.]*\./.test(detail ?? '') ? detail!.replace(/Readlyst checks[^.]*\./, text) : [detail?.replace(/[^.!?]$/, '$&.'), text].filter(Boolean).join(' '));

/** The reader asked to be nudged about this one, and the day has come. */
export const isNudge = (r: { status: string; remindAt: number | null }, now = Date.now()): boolean => r.status === 'not_found' && r.remindAt != null && r.remindAt <= now;
