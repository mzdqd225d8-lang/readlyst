import { arrivals, dropFollow, follows, knownAtStart, saveFollow } from './follows.ts';
import { ownedKinds } from './library.ts';
import { tell } from './notify.ts';
import { createRequest, isRequested } from './requests.ts';
import { listSeries } from './tracker.ts';
import type { Kind } from './types.ts';

const today = () => new Date().toISOString().slice(0, 10);

/** Requests every new book of a series in these formats from now on. No formats means stop. */
export async function setFollow(id: number, kinds: Kind[]): Promise<{ following: Kind[] | null }> {
  if (!kinds.length) { dropFollow(id); return { following: null }; }
  const held = follows().get(id);
  if (held) saveFollow({ ...held, kinds });
  else {
    const [series] = await listSeries([id]);
    if (!series) throw Object.assign(new Error('Hardcover has no series with that number'), { statusCode: 404 });
    saveFollow({ id, name: series.name, kinds, known: knownAtStart(series.books, today()), since: today() });
  }
  return { following: kinds };
}

let checkedAt = 0;
/** Series lists are at most a day old, so this mostly notices that a known date has come. */
export async function checkFollowed(): Promise<void> {
  const mine = follows();
  if (!mine.size || Date.now() - checkedAt < 30 * 60e3) return;
  checkedAt = Date.now();
  for (const series of await listSeries([...mine.keys()])) {
    const { fresh, old } = arrivals(mine.get(series.id)!, series.books, today());
    const done = [...old];
    for (const book of fresh) {
      const wanted = mine.get(series.id)!.kinds.filter((k) => !ownedKinds(book).includes(k) && !isRequested(book.id, k));
      try { for (const kind of wanted) await createRequest(book.id, kind); } catch (err) {
        // Left as it was, so the next check tries again.
        console.error(`Following ${series.name}:`, (err as Error).message);
        continue;
      }
      done.push(book.series!.position!);
      if (wanted.length) await tell('series', { title: `New in ${series.name}`, message: `${book.title} is out. Readlyst is looking for the ${wanted.join(' and ')}.`, path: `/book/${book.id}` });
    }
    // Read again, because the reader may have stopped or changed it meanwhile.
    const now = follows().get(series.id);
    if (now && done.length) saveFollow({ ...now, known: [...new Set([...now.known, ...done])] });
  }
}
