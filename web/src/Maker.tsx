import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, AudioLines, Check, Folder, Music, Search, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api, client, type Entry, type Job, type Mp3Book, type ShelfCard } from './api.ts';
import { Cover, Empty, Problem, size, Spinner } from './parts.tsx';

const clock = (s: number) => { const [h, m, sec] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), Math.floor(s % 60)]; return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(sec).padStart(2, '0')}`; };
const files = (n: number) => `${n} ${n === 1 ? 'MP3' : 'MP3s'}`;

/** Joins the MP3s of an audiobook into one M4B with chapters. */
export function MakerPage() {
  const [params] = useSearchParams();
  const path = params.get('path');
  const page = useQuery({ queryKey: ['m4b'], queryFn: () => api<{ ready: boolean; jobs: Job[] }>('/m4b'), refetchInterval: (q) => (q.state.data?.jobs.some((j) => ['waiting', 'active'].includes(j.state)) ? 1500 : false) });
  return (
    <div className="maker">
      <title>M4B maker · Readlyst</title>
      {path ? <Link to="/m4b" className="quiet back"><ArrowLeft size={16} aria-hidden />All MP3s</Link> : <Link to="/requests" className="quiet back"><ArrowLeft size={16} aria-hidden />Requests</Link>}
      <header className="page-head"><h1>M4B maker</h1></header>
      {page.isError ? <Problem error={page.error} retry={() => void page.refetch()} /> : !page.data ? <Spinner label="Opening the M4B maker" /> : !page.data.ready
        ? <Empty title="ffmpeg isn’t installed"><p>Readlyst’s Docker image comes with it. If you run Readlyst another way, install ffmpeg and restart.</p></Empty>
        : path ? <Plan key={path} path={path} /> : <><p className="muted lead">Turns an audiobook’s MP3s into one M4B with chapters, details and a cover, and puts it in BookOrbit’s Book Dock. Your MP3s stay where they are.</p><Jobs jobs={page.data.jobs} /><Sources /></>}
    </div>
  );
}

function Jobs({ jobs }: { jobs: Job[] }) {
  const drop = useMutation({ mutationFn: (id: string) => api(`/m4b/${id}`, 'DELETE'), onSettled: () => client.invalidateQueries({ queryKey: ['m4b'], exact: true }) });
  if (!jobs.length) return null;
  return (
    <ul className="jobs" aria-label="M4Bs being made">{jobs.map((j) => {
      const going = ['waiting', 'active'].includes(j.state);
      const pct = Math.round(j.progress * 100);
      return (
        <li key={j.id} className={j.state}><span className="job-icon" aria-hidden>{j.state === 'done' ? <Check size={20} /> : j.state === 'failed' ? <X size={20} /> : <AudioLines size={20} />}</span>
          <div><h3>{j.title}</h3><p className="muted">{j.error ?? j.step}</p>
            {j.state === 'active' && <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`Making ${j.title}`}><i style={{ width: `${pct}%` }} /><span>{pct}%</span></div>}</div>
          <button className="quiet" disabled={drop.isPending} onClick={() => drop.mutate(j.id)} aria-label={`${going ? 'Cancel' : 'Clear'} ${j.title}`}>{going ? 'Cancel' : 'Clear'}</button></li>);
    })}</ul>
  );
}

function Sources() {
  const list = useQuery({ queryKey: ['m4b', 'sources'], queryFn: () => api<{ items: Entry[] }>('/m4b/sources'), staleTime: 0 });
  const [text, setText] = useState('');
  const needle = text.trim().toLowerCase();
  const shown = list.data?.items.filter((f) => f.name.toLowerCase().includes(needle)) ?? [];
  return (
    <section><header className="section-head"><h2>MP3s in your downloads folder</h2>{(list.data?.items.length ?? 0) > 8 && <div className="search"><Search size={17} aria-hidden /><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search" aria-label="Search these folders" /></div>}</header>
      {list.isError ? <Problem error={list.error} retry={() => void list.refetch()} /> : !list.data ? <Spinner label="Looking for MP3s" /> : !shown.length ? <p className="muted">{needle ? 'No folder has that in its name.' : 'There are none. Put the MP3s of one book in a folder there, then open this page again.'}</p>
        : <ul className="sources">{shown.map((f) => (
          <li key={f.path}><Link to={`/m4b?path=${encodeURIComponent(f.path)}`}>{f.isFolder ? <Folder size={20} aria-hidden /> : <Music size={20} aria-hidden />}<span><b>{f.name}</b><small>{files(f.bookFiles)}, {size(f.size)}, {new Date(f.changedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</small></span></Link></li>))}</ul>}
    </section>
  );
}

function Plan({ path }: { path: string }) {
  const book = useQuery({ queryKey: ['m4b', 'inspect', path], queryFn: () => api<Mp3Book>(`/m4b/inspect?path=${encodeURIComponent(path)}`), staleTime: Infinity });
  if (book.isError) return <Problem error={book.error} retry={() => void book.refetch()} />;
  if (!book.data) return <Spinner label="Reading the MP3s" />;
  return <PlanForm book={book.data} />;
}

function PlanForm({ book }: { book: Mp3Book }) {
  const go = useNavigate();
  const [details, setDetails] = useState(book.guess);
  const [match, setMatch] = useState<ShelfCard | null>(null);
  const [order, setOrder] = useState<'name' | 'track'>('name');
  const parts = order === 'track' ? book.byTrack! : book.byName;
  // Kept by file, so a title stays with its file when the order changes.
  const [titles, setTitles] = useState<Record<string, string>>({});
  const titleOf = (p: (typeof parts)[number]) => titles[p.name] ?? p.title;
  const start = useMutation({
    mutationFn: () => api('/m4b', 'POST', { path: book.path, ...details, order, titles: parts.map(titleOf), hardcoverId: match?.id ?? null }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ['m4b'], exact: true }); go('/m4b'); },
  });
  const field = (key: keyof typeof details, label: string, required = false) => <label className="field">{label}<input value={details[key]} required={required} maxLength={300} spellCheck={false} onChange={(e) => setDetails({ ...details, [key]: e.target.value })} /></label>;
  return (
    <form className="plan" onSubmit={(e) => { e.preventDefault(); start.mutate(); }}>
      <p className="muted release-name">{book.path}, {files(book.byName.length)}, {clock(book.seconds)}</p>
      <div className="card"><h2>Details</h2>
        <div className="pair">{field('title', 'Title', true)}{field('author', 'Author')}{field('narrator', 'Narrator')}</div>
        <Match query={`${book.guess.title} ${book.guess.author}`.trim()} match={match} onPick={(b) => { setMatch(b); if (b) setDetails({ ...details, title: b.title, author: b.authors.join('; ') }); }} />
      </div>
      <div className="card"><div className="card-head"><h2>Chapters<small>{parts.length} {parts.length === 1 ? 'file' : 'files'}</small></h2><button type="button" className="quiet" onClick={() => setTitles(Object.fromEntries(parts.map((p, i) => [p.name, `Chapter ${i + 1}`])))}>Number them instead</button></div>
        {book.byTrack && <label>Order<select value={order} onChange={(e) => setOrder(e.target.value as 'name' | 'track')}><option value="name">By file name</option><option value="track">By track number</option></select><small>The file names and the track numbers disagree, so check which order is right.</small></label>}
        <ol className="chapters">{parts.map((p, i) => (
          <li key={p.name}><span>{i + 1}</span><input value={titleOf(p)} maxLength={300} spellCheck={false} aria-label={`Title of chapter ${i + 1}, ${p.name}`} title={p.name} onChange={(e) => setTitles({ ...titles, [p.name]: e.target.value })} /><small>{p.inside > 1 ? `${p.inside} chapters inside, ` : ''}{clock(p.seconds)}</small></li>))}</ol>
      </div>
      {start.isError && <Problem error={start.error} />}
      <div className="row"><button className="button" disabled={start.isPending || !details.title.trim()}><AudioLines size={17} aria-hidden />{start.isPending ? 'Starting…' : 'Make the M4B'}</button><Link className="quiet" to="/m4b">Back</Link></div>
    </form>
  );
}

/** The Hardcover book it is, for the cover and everything the MP3s don't say. */
function Match({ query, match, onPick }: { query: string; match: ShelfCard | null; onPick: (book: ShelfCard | null) => void }) {
  const [text, setText] = useState(query);
  const [q, setQ] = useState(query);
  const found = useQuery({ queryKey: ['search', q], queryFn: () => api<{ items: ShelfCard[] }>(`/search?q=${encodeURIComponent(q)}`), enabled: q.length > 1 && !match });
  if (match) return <div className="matched"><Cover book={match} /><div><b>{match.title}</b><p className="muted">{match.authors.join(', ')}</p><p className="muted small">The cover, series, description, genres and year come from Hardcover.</p><button type="button" className="quiet" onClick={() => onPick(null)}>Pick another</button></div></div>;
  const search = () => setQ(text.trim());
  return (
    <div><h3>Which book is it on Hardcover?</h3><p className="muted small">Optional. It adds the cover, series, description, genres and year.</p>
      <div className="match-search"><input type="search" value={text} aria-label="Search Hardcover" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } }} /><button type="button" className="button second" onClick={search}>Search</button></div>
      {found.isError ? <Problem error={found.error} /> : found.isFetching ? <Spinner label="Searching Hardcover" /> : found.data && (found.data.items.length ? <ul className="match-list">{found.data.items.slice(0, 8).map((b) => (
        <li key={b.id}><button type="button" onClick={() => onPick(b)}><Cover book={b} /><span><b>{b.title}</b><small>{[b.authors.slice(0, 2).join(', '), b.year].filter(Boolean).join(', ')}</small></span></button></li>))}</ul> : <p className="muted">Nothing found. Try only the title.</p>)}
    </div>
  );
}
