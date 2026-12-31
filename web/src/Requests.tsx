import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, AudioLines, Bell, BookOpen, Check, ChevronRight, CopyPlus, ExternalLink, FileCheck2, Headphones, Magnet, RotateCcw, Search, TextSearch, Trash2 } from 'lucide-react';
import { useState, type CSSProperties } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, refreshBooks, type Entry, type Release, type RequestFull, type RequestItem, type RequestStatus } from './api.ts';
import { bookLink, Cover, Dialog, Empty, MagnetField, Problem, size, Spinner, STATUS } from './parts.tsx';

const NEEDS: RequestStatus[] = ['choose', 'pick_files', 'failed', 'missing'];
/** A book that isn't found yet counts as needing the reader from the day they asked to be reminded. */
export const needsReader = (r: RequestItem) => r.nudge || NEEDS.includes(r.status);

/** A book sits under the first of these that any of its formats is in, so nothing that needs the reader is hidden. */
const STAGES: [string, RequestStatus[]][] = [
  ['Needs you', NEEDS],
  ['On the way', ['searching', 'downloading', 'importing', 'not_found']],
  ['Ready to import in BookOrbit', ['docked']],
  ['Completed', ['done']],
];
const inStage = (r: RequestItem, stage: number) => (stage === 0 ? needsReader(r) : STAGES[stage]![1].includes(r.status));
const first = (requests: RequestItem[], stage: number) => requests.find((r) => inStage(r, stage))!;
const kindName = (kind: string) => (kind === 'ebook' ? 'Ebook' : 'Audiobook');
/** Ebook before audiobook, and the latest first when a format was asked for twice. */
const inOrder = (a: RequestItem, b: RequestItem) => b.kind.localeCompare(a.kind) || b.id - a.id;

function byBook(items: RequestItem[]) {
  const held = new Map<number, RequestItem[]>();
  for (const r of items) held.set(r.hardcoverId, [...(held.get(r.hardcoverId) ?? []), r]);
  return [...held.values()].map((requests) => ({
    book: requests[0]!.book, requests: requests.sort(inOrder), stage: STAGES.findIndex((_, stage) => requests.some((r) => inStage(r, stage))),
  }));
}

const KindIcon = ({ kind }: { kind: string }) => (kind === 'ebook' ? <BookOpen size={14} aria-hidden /> : <Headphones size={14} aria-hidden />);

function Progress({ r }: { r: Pick<RequestItem, 'status' | 'progress'> }) {
  if (!(r.status === 'downloading' || (r.status === 'importing' && r.progress !== 1)) || r.progress == null) return null;
  const pct = Math.round(r.progress * 100);
  return <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Download"><i style={{ width: `${pct}%` }} /><span>{pct}%</span></div>;
}

const NUDGE = 'You asked for a reminder: nobody has it yet, so try a manual search or a magnet link of your own.';
const shortDate = (at: number) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const StatusBadge = ({ r }: { r: Pick<RequestItem, 'status' | 'nudge'> }) => <span className={`badge ${r.nudge ? 'choose' : r.status}`}>{r.nudge ? 'Reminder' : STATUS[r.status]}</span>;

/** What happens while no source has the book: how often Readlyst looks again, and when to tell the reader to look elsewhere. */
function Waiting({ r }: { r: Pick<RequestItem, 'id' | 'checkDays' | 'remindAt' | 'nextAt' | 'nudge'> }) {
  const save = useMutation({ mutationFn: (wish: { checkDays?: number | null; remindDays?: number | null }) => api(`/requests/${r.id}/waiting`, 'POST', wish), onSettled: refreshBooks });
  const days = (value: string) => (value === '' ? null : Number(value));
  const set = Boolean(r.remindAt);
  return (
    <div className="waiting">
      <label className="field">Check my sources<select value={r.checkDays ?? ''} disabled={save.isPending} onChange={(e) => save.mutate({ checkDays: days(e.target.value) })}>
        <option value="">Automatically</option><option value="1">Every day</option><option value="3">Every 3 days</option><option value="7">Every week</option><option value="14">Every 2 weeks</option><option value="30">Every month</option></select>
        <small className="muted">{r.nextAt ? `Next check ${new Date(r.nextAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}. ` : ''}Automatic is twice a day, or once a day before a book is out.</small></label>
      <label className="field">Remind me to look elsewhere<select value={set ? 'set' : ''} disabled={save.isPending} onChange={(e) => save.mutate({ remindDays: days(e.target.value) })}>
        {set && <option value="set" disabled>{r.nudge ? 'Due now' : `On ${shortDate(r.remindAt!)}`}</option>}<option value="">{set ? 'Remove the reminder' : 'No reminder'}</option><option value="3">In 3 days</option><option value="7">In a week</option><option value="14">In 2 weeks</option><option value="30">In a month</option></select>
        <small className="muted">If it still isn’t found by then, it moves to Needs you. Readlyst keeps checking either way.</small></label>
      {save.isError && <Problem error={save.error} />}
    </div>
  );
}

/** Pressed twice, so a whole list isn't cleared by accident. Nothing but the list changes. */
function ClearCompleted({ count }: { count: number }) {
  const [sure, setSure] = useState(false);
  const clear = useMutation({ mutationFn: () => api('/requests/clear', 'POST', {}), onSettled: refreshBooks });
  if (clear.isError) return <Problem error={clear.error} />;
  return sure ? <span className="row-links"><button className="quiet danger" autoFocus disabled={clear.isPending} onClick={() => clear.mutate()}>Clear {count} {count === 1 ? 'book' : 'books'} from this list</button><button className="quiet" onClick={() => setSure(false)}>Keep</button></span>
    : <button className="quiet" onClick={() => setSure(true)}><Trash2 size={15} aria-hidden />Clear completed</button>;
}

export function RequestsPage() {
  const [waiting, setWaiting] = useState<number | null>(null);
  const list = useQuery({ queryKey: ['requests'], queryFn: () => api<{ items: RequestItem[] }>('/requests'), refetchInterval: 5000 });
  if (list.isError) return <Problem error={list.error} retry={() => void list.refetch()} />;
  if (!list.data) return <Spinner label="Loading requests" />;
  const books = byBook(list.data.items);
  const later = list.data.items.find((r) => r.id === waiting && r.status === 'not_found');
  return (
    <>
      <header className="page-head"><h1>Requests</h1><Link className="quiet" to="/m4b"><AudioLines size={16} aria-hidden />M4B maker</Link></header>
      {!books.length && <Empty title="No requests yet"><p>Use Add to Library on any book and Readlyst goes looking for it.</p><Link className="button" to="/library?source=hardcover&missing=1">See what’s missing from BookOrbit</Link></Empty>}
      {STAGES.map(([title], stage) => {
        const group = books.filter((b) => b.stage === stage);
        return group.length > 0 && <section key={title}><header className="section-head"><h2>{title}</h2>{stage === 3 && <ClearCompleted count={group.length} />}</header>
          <ul className="request-list">{group.map(({ book, requests }) => (
            <li key={requests[0]!.hardcoverId} style={{ '--tone': book.color ?? undefined } as CSSProperties}>
              <Link className="request-cover" to={`/requests/${first(requests, stage).id}`} tabIndex={-1} aria-hidden><Cover book={book} /></Link>
              <div className="request-book"><div><h3><Link to={`/requests/${first(requests, stage).id}`}>{book.title}</Link></h3><p>{book.authors.join(', ')}</p></div>
                {requests.some((r) => r.status === 'done') && book.owned?.url && <a className="button second" href={book.owned.url} target="_blank" rel="noreferrer" aria-label={`View ${book.title} in BookOrbit`}>View in BookOrbit<ExternalLink size={15} aria-hidden /></a>}</div>
              <ul className={`request-formats ${stage > 1 ? 'brief' : ''}`}>{requests.map((r) => (
                <li key={r.id}><Link to={`/requests/${r.id}`}>
                  <span className="format-name"><KindIcon kind={r.kind} />{kindName(r.kind)}</span><StatusBadge r={r} />
                  <span className="format-detail">{!['done', 'docked'].includes(r.status) && (r.nudge ? NUDGE : r.detail)}<Progress r={r} /></span><ChevronRight size={17} aria-hidden /></Link>
                  {r.status === 'not_found' && <button className={`quiet later ${r.remindAt && !r.nudge ? 'on' : ''}`} onClick={() => setWaiting(r.id)} aria-label={`When to check again for ${book.title}, ${kindName(r.kind)}`}><Bell size={15} aria-hidden />{r.remindAt && !r.nudge ? shortDate(r.remindAt) : 'Remind me'}</button>}</li>))}</ul>
            </li>))}
          </ul></section>;
      })}
      {later && <Dialog title={`Waiting for ${later.book.title}`} onClose={() => setWaiting(null)}><h2>{later.book.title}</h2><p className="muted kind-line"><KindIcon kind={later.kind} />{kindName(later.kind)}</p><Waiting r={later} /></Dialog>}
    </>
  );
}

/** What it costs, for trackers that count ratio. */
function Terms({ release: { terms, vip } }: { release: Pick<Release, 'terms' | 'vip'> }) {
  return <>{vip && <span className="term vip" title="Your account on this tracker may need VIP to download it">VIP</span>}{terms && <span className={`term ${terms}`}>{terms === 'free' ? 'Freeleech' : terms === 'half' ? 'Half freeleech' : 'Not freeleech'}</span>}</>;
}

function ReleaseRow({ release, best, busy, onPick }: { release: Release; best: boolean; busy: boolean; onPick: () => void }) {
  return (
    <li><div><h3>{release.title}</h3>
      <p className="facts">{release.format && <b>{release.format.toUpperCase()}</b>}<Terms release={release} />{release.size > 0 && <span>{size(release.size)}</span>}{release.author && <span>by {release.author}</span>}<span>{release.indexer}</span>
        <span>{release.protocol === 'usenet' ? 'Usenet' : release.protocol === 'direct' ? 'Direct download' : release.seeders == null ? 'Torrent' : `${release.seeders} seeders`}</span>{release.ageDays != null && <span>{release.ageDays} days old</span>}
        {release.infoUrl && <a href={release.infoUrl} target="_blank" rel="noreferrer">Details<ExternalLink size={12} aria-hidden /></a>}</p>
      {release.notes.length > 0 && <p className="release-notes">{release.notes.join('. ')}</p>}</div>
      <button className={best ? 'button' : 'button second'} disabled={busy} onClick={onPick}>Download</button></li>
  );
}

function FilePicker({ id, pack, onDone }: { id: number; pack: boolean; onDone: () => void }) {
  const [text, setText] = useState('');
  const files = useQuery({ queryKey: ['files', id], queryFn: () => api<{ items: Entry[] }>(`/requests/${id}/files`) });
  const pick = useMutation({ mutationFn: (path: string) => api(`/requests/${id}/files`, 'POST', { path }), onSettled: onDone });
  if (files.isError) return <Problem error={files.error} />;
  if (!files.data) return <Spinner label={pack ? 'Looking in the torrent' : 'Looking in your downloads folder'} />;
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = files.data.items.filter((f) => words.every((w) => f.path.toLowerCase().includes(w)));
  return (
    <>{pick.isError && <Problem error={pick.error} />}
      {files.data.items.length > 12 && <div className="search pick-search"><Search size={17} aria-hidden /><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search these files" aria-label="Search these files" /></div>}
      {fits.length ? <ul className="release-list">{fits.slice(0, 100).map((f) => (
        <li key={f.path}><div><h3>{pack ? f.name : f.path}</h3><p className="facts"><span>{f.bookFiles} {f.bookFiles === 1 ? 'file' : 'files'}</span><span>{size(f.size)}</span>{f.changedAt > 0 && <span>{new Date(f.changedAt).toLocaleString()}</span>}</p></div>
          <button className="button second" disabled={pick.isPending} onClick={() => pick.mutate(f.path)}>Use this</button></li>))}{fits.length > 100 && <li className="muted">Showing 100 of {fits.length.toLocaleString()}. Search to narrow it down.</li>}</ul> : words.length ? <p className="muted">No file has that in its name.</p> : <p className="muted">There are no ebooks or audiobooks in the downloads folder.</p>}</>
  );
}

/** Starts afresh when switching between formats, so a half-typed link never carries over to the other one. */
export function RequestPage() {
  const id = Number(useParams().id);
  return <OneRequest key={id} id={id} />;
}

function OneRequest({ id }: { id: number }) {
  const go = useNavigate();
  const query = useQuery({ queryKey: ['request', id], queryFn: () => api<RequestFull>(`/requests/${id}`), refetchInterval: 3000 });
  const all = useQuery({ queryKey: ['requests'], queryFn: () => api<{ items: RequestItem[] }>('/requests') });
  const [files, setFiles] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [words, setWords] = useState<{ title: string; author: string } | null>(null);
  const formats = (all.data?.items ?? []).filter((x) => x.hardcoverId === query.data?.hardcoverId).sort(inOrder);
  const other = formats.find((x) => x.id !== id && x.status !== 'done');
  const refresh = () => { void refreshBooks(); };
  const find = useMutation({ mutationFn: () => api(`/requests/${id}/search`, 'POST', words), onSuccess: () => setFiles(false), onSettled: refresh });
  const act = useMutation({ mutationFn: ({ path, body }: { path: string; body?: unknown }) => api(`/requests/${id}/${path}`, 'POST', body ?? {}), onSettled: refresh });
  const useLink = useMutation({ mutationFn: () => api(`/requests/${id}/magnet`, 'POST', { magnet: link }), onSuccess: () => setLink(null), onSettled: refresh });
  const drop = useMutation({ mutationFn: () => api(`/requests/${id}`, 'DELETE'), onSuccess: () => { refresh(); go(other ? `/requests/${other.id}` : '/requests', { replace: true }); } });
  if (query.isError) return <Problem error={query.error} />;
  if (!query.data) return <Spinner label="Opening the request" />;
  const r = query.data;
  const over = r.status === 'done';
  const handed = ['docked', 'missing'].includes(r.status);
  const started = Boolean(r.grabbedAt) && !over && !handed;
  return (
    <>
      <Link to="/requests" className="quiet back"><ArrowLeft size={16} aria-hidden />All requests</Link>
      <div className="request-head"><Link to={bookLink(r.book)}><Cover book={r.book} eager /></Link>
        <div><StatusBadge r={r} /><h1>{r.book.title}</h1><p className="by">{r.book.authors.join(', ')}</p>
          {formats.length > 1 ? <nav className="tabs format-tabs" aria-label="Formats">{formats.map((x) => <Link key={x.id} to={`/requests/${x.id}`} replace data-instant aria-current={x.id === id ? 'page' : undefined}><KindIcon kind={x.kind} />{kindName(x.kind)}<small>{STATUS[x.id === id ? r.status : x.status]}</small></Link>)}</nav>
            : <p className="muted kind-line"><KindIcon kind={r.kind} />{kindName(r.kind)}</p>}
          {r.nudge && <p>{NUDGE}</p>}
          {r.detail && <p>{r.detail}</p>}<Progress r={r} />
          {r.release && <p className="muted release-name">{r.release.title} <Terms release={r.release} /></p>}
          {r.dockName && r.status === 'docked' && <p className="muted release-name">Saved in the Book Dock as {r.dockName}</p>}
          {act.isError && <Problem error={act.error} />}
          <div className="row">
            {r.status === 'done' && r.book.owned?.url && <a className="button" href={r.book.owned.url} target="_blank" rel="noreferrer">View in BookOrbit<ExternalLink size={16} aria-hidden /></a>}
            {r.status === 'docked' && r.dockUrl && <a className="button" href={r.dockUrl} target="_blank" rel="noreferrer">Import it in BookOrbit<ExternalLink size={16} aria-hidden /></a>}
            {r.status === 'missing' && r.release && <button className="button second" disabled={act.isPending} onClick={() => act.mutate({ path: 'retry' })}><CopyPlus size={16} aria-hidden />Copy the download again</button>}
            {['failed', 'not_found'].includes(r.status) && <button className="button" disabled={act.isPending} onClick={() => act.mutate({ path: 'retry' })}><RotateCcw size={16} aria-hidden />Try again</button>}
            {!over && !['importing', 'not_found'].includes(r.status) && <button className={`button ${r.status === 'missing' ? '' : 'second'}`} disabled={act.isPending || r.status === 'searching'} onClick={() => act.mutate({ path: 'search' })}><Search size={16} aria-hidden />{act.isPending && act.variables.path === 'search' ? 'Searching…' : 'Search again'}</button>}
            {!over && r.status !== 'importing' && <button className="button second" onClick={() => { setWords(words ? null : { title: r.book.title, author: r.book.authors[0] ?? '' }); setLink(null); find.reset(); }} aria-expanded={words !== null}><TextSearch size={16} aria-hidden />Manual search</button>}
            {!over && r.status !== 'importing' && <button className="button second" onClick={() => { setWords(null); setLink(link === null ? '' : null); useLink.reset(); }} aria-expanded={link !== null}><Magnet size={16} aria-hidden />Use a magnet link</button>}
            {started && <button className="button second" onClick={() => setFiles(!files)} aria-expanded={files}><FileCheck2 size={16} aria-hidden />Pick the files myself</button>}
            {handed && <button className="quiet" disabled={act.isPending} onClick={() => act.mutate({ path: 'imported' })}><Check size={15} aria-hidden />Mark as imported</button>}
            <button className="quiet" disabled={drop.isPending} onClick={() => drop.mutate()}><Trash2 size={15} aria-hidden />{over || handed ? 'Clear from list' : 'Cancel request'}</button>
          </div>
          {words && !over && <form className="magnet-form" onSubmit={(e) => { e.preventDefault(); find.mutate(); }}>
            <div className="pair"><label className="field">Title<input value={words.title} onChange={(e) => setWords({ ...words, title: e.target.value })} required maxLength={200} spellCheck={false} /></label>
              <label className="field">Author<input value={words.author} onChange={(e) => setWords({ ...words, author: e.target.value })} maxLength={200} spellCheck={false} /></label></div>
            <p className="muted small">Asks Prowlarr and your plugins with exactly these words. Clear the author to search more widely.</p>
            {find.isError && <Problem error={find.error} />}
            <button className="button" disabled={find.isPending || !words.title.trim()}><Search size={16} aria-hidden />{find.isPending ? 'Searching…' : 'Search'}</button></form>}
          {link !== null && !over && <form className="magnet-form" onSubmit={(e) => { e.preventDefault(); useLink.mutate(); }}>
            <MagnetField value={link} onChange={setLink} />{useLink.isError && <Problem error={useLink.error} />}
            <button className="button" disabled={useLink.isPending || !link.trim()}>{useLink.isPending ? 'Sending…' : 'Send to qBittorrent'}</button></form>}
          {r.status === 'not_found' && <Waiting r={r} />}
          {started && r.release?.protocol !== 'direct' && <p className="muted small">Cancelling here leaves the download in your download client.</p>}
        </div></div>
      {(files || r.status === 'pick_files') && !over && <section><header className="section-head"><h2>{r.inPack ? 'In the torrent' : 'Your downloads folder'}</h2></header><FilePicker id={id} pack={r.inPack} onDone={refresh} /></section>}
      {!over && !handed && r.releases.length > 0 && <section><header className="section-head"><h2>{r.releases.length} {r.releases.length === 1 ? 'release' : 'releases'} found</h2></header>
        <ul className="release-list">{r.releases.map((x, i) => <ReleaseRow key={`${x.indexerId}${x.guid}`} release={x} best={i === 0 && r.status === 'choose'} busy={act.isPending} onPick={() => act.mutate({ path: 'choose', body: { guid: x.guid, indexerId: x.indexerId } })} />)}</ul></section>}
    </>
  );
}
