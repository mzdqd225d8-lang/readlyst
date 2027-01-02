import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink, RefreshCw, Settings2, Undo2, X } from 'lucide-react';
import { useEffect, useState, type CSSProperties } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, client, type Genres, type SettingsPage, type State } from './api.ts';
import { bookLink, Cover, Empty, Problem, Spinner } from './parts.tsx';

type Item = Genres['books'][number];
type Status = Genres['status'];
const TABS: [Status, string][] = [['pending', 'To review'], ['applied', 'Applied'], ['clean', 'Nothing to do'], ['unmatched', 'Not found'], ['skipped', 'Skipped'], ['error', 'Problems']];
const NONE: Record<Status, string> = {
  pending: 'Nothing to review', applied: 'Nothing applied yet', clean: 'No books here', unmatched: 'Every book was found', skipped: 'Nothing skipped', error: 'No problems',
};
const reload = () => Promise.all([client.invalidateQueries({ queryKey: ['genres'] }), client.invalidateQueries({ queryKey: ['state'] })]);
const books = (n: number) => `${n} ${n === 1 ? 'book' : 'books'}`;

/** Suggests tidy genres and tags for BookOrbit's books, for the reader to check before they are written. */
export function GenresPage() {
  const [params, setParams] = useSearchParams();
  const asked = `status=${params.get('status') ?? 'pending'}&page=${params.get('page') ?? 0}`;
  const page = useQuery({
    queryKey: ['genres', asked], queryFn: () => api<Genres>(`/genres?${asked}`), staleTime: 0, placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.scan.running || q.state.data?.job.running ? 2000 : false),
  });
  const state = useQuery<State>({ queryKey: ['state'], enabled: false });
  const open = (patch: Record<string, string>) => setParams(Object.entries(patch).filter(([, v]) => v), { replace: true });
  return (
    <div className="maker genres">
      <title>Genres · Readlyst</title>
      <Link to="/library" className="quiet back"><ArrowLeft size={16} aria-hidden />Library</Link>
      <header className="page-head"><h1>Genres</h1>{page.data?.on && <Link className="quiet" to="/settings/genres"><Settings2 size={16} aria-hidden />Options</Link>}</header>
      {page.isError ? <Problem error={page.error} retry={() => void page.refetch()} /> : !page.data ? <Spinner label="Opening genres" />
        : state.data?.connected && !state.data.connected.bookorbit ? <Empty title="Connect BookOrbit first"><p>Genres are suggested for the books you have there.</p><Link className="button" to="/settings/libraries">Open Settings</Link></Empty>
        : page.data.on ? <Review data={page.data} open={open} /> : <Start hardcover={state.data?.connected?.hardcover !== false} />}
    </div>
  );
}

function Start({ hardcover }: { hardcover: boolean }) {
  const start = useMutation({
    mutationFn: () => api<Pick<SettingsPage, 'settings'>>('/settings', 'PUT', { genres: { on: true } }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ['settings'] }); await reload(); },
  });
  return (
    <section className="card"><h2>Tidy up the genres in BookOrbit</h2>
      <p>Readlyst looks up each of your books on Hardcover and Goodreads, and suggests up to three genres from one consistent list. Tropes and content warnings are suggested as tags. You check each book before anything changes.</p>
      <ul className="plain"><li>A genre a book already has is never taken off. It may be respelled, so Sci-Fi becomes Science Fiction. Words that aren’t genres, such as Audiobook, are removed.</li><li>Tags a book already has always stay, and anything locked in BookOrbit isn’t touched.</li><li>Every change can be undone here.</li></ul>
      {!hardcover && <p className="muted">Hardcover isn’t connected, so only Goodreads would be asked. <Link to="/settings/libraries">Connect it in Settings</Link> for more.</p>}
      <div className="row"><button className="button" disabled={start.isPending} onClick={() => start.mutate()}>{start.isPending ? 'Starting…' : 'Look up my books'}</button><Link className="quiet" to="/settings/genres">See the options</Link></div>
      {start.isError && <Problem error={start.error} />}
    </section>
  );
}

function Review({ data, open }: { data: Genres; open: (patch: Record<string, string>) => void }) {
  const { scan, job, counts, status } = data;
  // Asked once a visit: it tries the key for real.
  const access = useQuery({ queryKey: ['genre-access'], queryFn: () => api<{ problem: string | null }>('/genres/access'), staleTime: 60_000 });
  const look = useMutation({ mutationFn: (everything: boolean) => api('/genres/scan', 'POST', { everything }), onSettled: reload });
  const all = useMutation({ mutationFn: (undo: boolean) => api('/genres/all', 'POST', { undo }), onSettled: reload });
  // Other pages show how many are waiting.
  useEffect(() => { void client.invalidateQueries({ queryKey: ['state'] }); }, [counts.pending, scan.running]);
  const said = scan.running ? (scan.total ? `Looking up books: ${scan.done} of ${scan.total}` : 'Reading your library') : scan.at ? `Last checked ${new Date(scan.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : 'Not checked since Readlyst started';
  return (
    <>
      <div className="genre-status"><p className="muted" role="status">{said}</p>
        <span className="row-links"><button className="quiet" disabled={scan.running || look.isPending} onClick={() => look.mutate(false)}><RefreshCw size={15} className={scan.running ? 'spin' : ''} aria-hidden />Check for new books</button>
          <button className="quiet" disabled={scan.running || look.isPending} onClick={() => look.mutate(true)}>Look everything up again</button></span></div>
      {access.data?.problem && <div className="problem" role="alert"><span>{access.data.problem} You can already review the suggestions. <Link to="/settings/libraries">Open Settings</Link></span></div>}
      {scan.problem && scan.problem !== access.data?.problem && <Problem error={`The last check stopped. ${scan.problem}`} />}
      {scan.notice && <p className="muted small">{scan.notice}</p>}
      {(look.isError || all.isError) && <Problem error={look.error ?? all.error} />}
      <div className="filters"><div className="tabs" role="group" aria-label="Which books">{TABS.filter(([key]) => key === 'pending' || key === status || counts[key]).map(([key, label]) => <button key={key} aria-pressed={status === key} onClick={() => open({ status: key === 'pending' ? '' : key })}>{label}<small>{counts[key]}</small></button>)}</div></div>
      {job.running ? <div className="problem calm" role="status"><Spinner label={`${job.kind === 'apply' ? 'Applying' : 'Undoing'}: ${job.done} of ${job.total}. You can leave this page.`} /></div>
        : job.problem ? <Problem error={`${job.summary ?? ''} ${job.problem}`} /> : job.summary && <p className="sent" role="status">{job.summary}</p>}
      {data.total > 1 && !job.running && (status === 'pending' || status === 'applied') && <Confirm key={status} text={status === 'pending' ? `Apply all ${data.total}` : `Undo all ${data.total}`} sure={`${status === 'pending' ? 'Yes, change' : 'Yes, undo'} ${books(data.total)}`} run={() => all.mutate(status === 'applied')} />}
      {data.books.length ? <ul className="genre-list">{data.books.map((b) => <GenreBook key={b.id} book={b} busy={job.running} />)}</ul>
        : <Empty title={scan.running && status === 'pending' ? 'Books show up here as they’re found' : NONE[status]} />}
      {data.pages > 1 && <div className="row centred pager"><button className="button second" disabled={!data.page} onClick={() => { open({ status, page: String(data.page - 1) }); scrollTo(0, 0); }}>Previous</button><span className="muted">Page {data.page + 1} of {data.pages}</span><button className="button second" disabled={data.page + 1 >= data.pages} onClick={() => { open({ status, page: String(data.page + 1) }); scrollTo(0, 0); }}>Next</button></div>}
      {data.unknown.length > 0 && <details className="source"><summary>Labels that aren’t on any list</summary><p className="muted small">Hardcover and Goodreads use these too, and they’re ignored. The README says how to add one to your own list.</p><ul className="tags soft">{data.unknown.map((u) => <li key={u.name}>{u.name} ({u.count})</li>)}</ul></details>}
    </>
  );
}

/** A second press confirms, so one stray tap can't change the whole library. */
function Confirm({ text, sure, run }: { text: string; sure: string; run: () => void }) {
  const [armed, setArmed] = useState(false);
  return <div className="row">{armed ? <><button className="button" onClick={() => { setArmed(false); run(); }}>{sure}</button><button className="quiet" onClick={() => setArmed(false)}>Cancel</button></> : <button className="button second" onClick={() => setArmed(true)}>{text}</button>}</div>;
}

function GenreBook({ book, busy }: { book: Item; busy: boolean }) {
  const act = useMutation({ mutationFn: ({ path = '', body }: { path?: string; body: unknown }) => api<{ result?: string }>(`/genres/${book.id}${path}`, 'POST', body), onSettled: reload });
  const off = busy || act.isPending;
  const next = book.proposal?.genres ?? book.genres;
  const pending = book.status === 'pending';
  const chip = (name: string, kind: 'new' | 'kept' | 'gone', change: boolean) => {
    const out = book.excluded.includes(name);
    return <li key={name} className={kind}>{name}{kind === 'new' && <span className="sr"> (new)</span>}{kind === 'gone' && <span className="sr"> (removed)</span>}
      {change && <button disabled={off} onClick={() => act.mutate({ path: '/leave-out', body: { name } })} aria-label={`${out ? 'Keep' : 'Leave out'} ${name}`} title={out ? 'Keep it' : 'Leave it out'}>{out ? <Undo2 size={13} /> : <X size={13} />}</button>}</li>;
  };
  const open = pending && !book.lockedFields.includes('genres');
  const title = book.card ? <Link to={bookLink(book.card)}>{book.title}</Link> : book.title;
  return (
    <li style={{ '--tone': book.card?.color ?? undefined } as CSSProperties}>
      <div className="request-cover"><Cover book={book.card ?? { title: book.title, authors: book.authors, cover: null, color: null }} /></div>
      <div className="genre-book"><h3>{title}</h3><p className="muted">{book.authors.join(', ') || 'Unknown author'}</p>
        <p className="muted small">{book.matches.length ? book.matches.map((m, i) => <span key={m.source}>{i ? ', ' : 'From '}{m.url ? <a href={m.url} target="_blank" rel="noreferrer">{m.source}<ExternalLink size={12} aria-hidden /></a> : m.source}</span>) : pending ? 'No source knows this book, so this only uses what it already has.' : 'No source knows this book.'}</p>
        <dl>
          <div><dt>Genres</dt><dd><ul className="tags">{book.genres.map((g) => chip(g, next.includes(g) ? 'kept' : 'gone', open && (next.includes(g) || book.excluded.includes(g))))}{next.filter((g) => !book.genres.includes(g)).map((g) => chip(g, 'new', open))}{!book.genres.length && !next.length && <li className="kept">None</li>}</ul></dd></div>
          {(book.tags.length > 0 || Boolean(book.proposal?.addTags.length)) && <div><dt>Tags</dt><dd><ul className="tags">{book.tags.map((t) => chip(t, 'kept', false))}{book.proposal?.addTags.map((t) => chip(t, 'new', pending))}</ul></dd></div>}
          {pending && book.excluded.some((n) => !book.genres.includes(n)) && <div><dt>Left out</dt><dd><ul className="tags">{book.excluded.filter((n) => !book.genres.includes(n)).map((n) => chip(n, 'gone', true))}</ul></dd></div>}
        </dl>
        {act.data?.result === 'changed' && <p className="note" role="status">This book changed in the meantime. Look at it again.</p>}
        {act.isError ? <Problem error={act.error} /> : book.error && <p className="note small">{book.error}</p>}
        <div className="row">
          {pending && <><button className="button" disabled={off} onClick={() => act.mutate({ body: { seen: book.proposal } })} aria-label={`Apply to ${book.title}`}>{act.isPending ? 'Saving…' : 'Apply'}</button><button className="quiet" disabled={off} onClick={() => act.mutate({ path: '/skip', body: { skip: true } })} aria-label={`Skip ${book.title}`}>Skip</button></>}
          {book.status === 'skipped' && <button className="quiet" disabled={off} onClick={() => act.mutate({ path: '/skip', body: { skip: false } })}>Review again</button>}
          {book.canUndo && <button className="quiet" disabled={off} onClick={() => act.mutate({ body: { undo: true } })}><Undo2 size={15} aria-hidden />Undo last change</button>}
        </div>
      </div>
    </li>
  );
}
