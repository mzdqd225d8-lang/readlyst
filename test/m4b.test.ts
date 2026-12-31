import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'readlyst-'));
Object.assign(process.env, { DATA_DIR: join(root, 'data'), DOWNLOADS_DIR: join(root, 'downloads'), BOOK_DOCK_DIR: join(root, 'dock') });
for (const d of ['downloads/Salt', 'downloads/Bad', 'dock']) mkdirSync(join(root, d), { recursive: true });
const m4b = await import('../server/m4b.ts');
const ready = await m4b.canMake();
// It may be missing on somebody's own computer, but never where a release is made.
const skip = !ready && !process.env.CI && 'ffmpeg isn’t installed';

const named = (...names: string[]) => names.map((name) => ({ name, tag: null }));

test('chapters are named after what tells the files apart', () => {
  assert.deepEqual(m4b.chapterTitles([{ name: '1.mp3', tag: 'Prologue' }, { name: '2.mp3', tag: 'The Quay' }]), ['Prologue', 'The Quay']);
  // The same title on every file is the book's.
  assert.deepEqual(m4b.chapterTitles([{ name: 'Salt - 01 - Dawn.mp3', tag: 'Salt' }, { name: 'Salt - 02 - Dusk.mp3', tag: 'Salt' }]), ['Dawn', 'Dusk']);
  assert.deepEqual(m4b.chapterTitles(named('Salt 01.mp3', 'Salt 02.mp3')), ['Chapter 1', 'Chapter 2']);
  assert.deepEqual(m4b.chapterTitles(named('Part one.mp3', 'Prologue.mp3')), ['Part one', 'Prologue']);
  assert.deepEqual(m4b.chapterTitles([{ name: 'a.mp3', tag: 'Track 1' }, { name: 'b.mp3', tag: 'Track 2' }]), ['a', 'b']);
});

test('chapters start where the file before them really ended, and a file’s own chapters are kept', () => {
  assert.deepEqual(m4b.placeChapters([{ marks: [] }, { marks: [{ title: 'Two', start: 0.02 }, { title: '', start: 30 }, { title: 'Past the end', start: 99 }] }, { marks: [] }], ['One', 'File', 'Last'], [10, 50, 5]),
    [{ title: 'One', start: 0 }, { title: 'Two', start: 10 }, { title: 'File, part 2', start: 40 }, { title: 'Last', start: 60 }]);
});

test('details can’t break out of their line', () => {
  const text = m4b.metadata({ title: 'A = B; #1\n[CHAPTER]', authors: ['X', 'Y'], series: { name: 'S', position: 2 } }, [{ title: 'One', start: 0 }], 3);
  assert.ok(text.includes('title=A \\= B\\; \\#1\\\n[CHAPTER]\n'));
  assert.ok(text.includes('START=0\nEND=3000\ntitle=One'));
  assert.ok(text.includes('show=S\nepisode_id=2'));
});

const ffmpeg = (...args: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
const until = async (id: string) => {
  for (let i = 0; i < 300; i++) { const job = m4b.jobOf(id)!; if (['done', 'failed'].includes(job.state)) return job; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('It never finished');
};

test('MP3s become one M4B with chapters, details and a cover', { skip }, async () => {
  const folder = join(root, 'downloads/Salt');
  ffmpeg('-f', 'lavfi', '-i', 'color=c=teal:s=300x300', '-frames:v', '1', join(folder, 'cover.jpg'));
  const lengths = [4.3, 6.1, 3.7];
  // File 10 comes last, not second.
  ['1', '2', '10'].forEach((n, i) => ffmpeg('-f', 'lavfi', '-i', `sine=f=${300 + i * 200}:d=${lengths[i]}`, '-ac', '1', '-b:a', '64k', '-metadata', `title=${['Prologue', 'The Quay', 'Salt'][i]}`, '-metadata', 'album=Saltmarsh', '-metadata', 'artist=Mara Ellison', '-metadata', 'composer=Jo Reader', join(folder, `Salt ${n}.mp3`)));
  const seen = await m4b.inspect('Salt');
  assert.deepEqual(seen.byName.map((p) => p.title), ['Prologue', 'The Quay', 'Salt']);
  assert.deepEqual(seen.guess, { title: 'Saltmarsh', author: 'Mara Ellison', narrator: 'Jo Reader' });
  const { id } = await m4b.make({ path: 'Salt', title: 'Saltmarsh', author: 'Mara Ellison', titles: ['Start', 'The Quay', 'Salt'] });
  const job = await until(id);
  assert.equal(job.error, null);
  assert.equal(job.dockName, 'Mara Ellison - Saltmarsh.m4b');
  assert.deepEqual(readdirSync(join(root, 'dock')), ['Mara Ellison - Saltmarsh.m4b']);
  assert.equal(readdirSync(folder).length, 4);
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json', '-show_format', '-show_streams', '-show_chapters', join(root, 'dock', job.dockName!)]).toString());
  assert.deepEqual(info.chapters.map((c: { tags: { title: string } }) => c.tags.title), ['Start', 'The Quay', 'Salt']);
  assert.ok(Math.abs(info.chapters[2].start_time - 10.4) < 0.2, info.chapters[2].start_time);
  assert.ok(Math.abs(info.format.duration - 14.1) < 0.3, info.format.duration);
  assert.equal(info.format.tags.album, 'Saltmarsh');
  assert.equal(info.format.tags.composer, 'Jo Reader');
  assert.ok(info.streams.some((s: { disposition: { attached_pic: number } }) => s.disposition.attached_pic));
});

test('something that only looks like an MP3 is refused, and nothing reaches the dock', { skip }, async () => {
  // A playlist would have ffmpeg open whatever it names.
  writeFileSync(join(root, 'downloads/Bad/1.mp3'), `#EXTM3U\n#EXTINF:5,\nfile:///etc/passwd\n`);
  await assert.rejects(m4b.inspect('Bad'), /1\.mp3/);
  await assert.rejects(m4b.inspect('../data'), /can’t find that/);
  copyFileSync(join(root, 'downloads/Salt/Salt 1.mp3'), join(root, 'downloads/Bad/2.mp3'));
  const { id } = await m4b.make({ path: 'Bad', title: 'Bad' });
  assert.match((await until(id)).error!, /1\.mp3/);
  assert.equal(readdirSync(join(root, 'dock')).length, 1);
});
