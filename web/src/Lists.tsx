import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink, LayoutGrid, ListPlus, ListOrdered, Plus, RefreshCw, Search } from 'lucide-react';
import { useDeferredValue, useEffect, useState, type CSSProperties } from 'react';
import { Link, useParams } from 'react-router';
import { api, client, type BookList, type Lists, type State } from './api.ts';
import { tint } from './motion.ts';
import { bookLink, Cover, Empty, Formats, isFuture, longDate, missingKinds, opening, Problem, Rating, RequestBadge, Spinner, Tile, useAsk } from './parts.tsx';
import { TOKEN_LINK } from './Settings.tsx';
import { SeriesAsk } from './Tracker.tsx';

type Card = Lists['mine'][number];
const books = (n: number) => `${n} ${n === 1 ? 'book' : 'books'}`;

/** Tokens made before Readlyst showed lists can't read them, and only the reader can make a new one. */
function ListProblem({ error, retry }: { error: Error; retry: () => void }) {
  if (!/missing a permission/.test(error.message)) return <Problem error={error} retry={retry} />;
  return (
    <Empty title="Your Hardcover token can’t read lists yet">
      <p>Lists need one more permission. Make a new token with this link, which has the right boxes ticked, then paste it into Settings.</p>
      <div className="row centred"><a className="button" href={TOKEN_LINK} target="_blank" rel="noreferrer">Make a new token<ExternalLink size={16} aria-hidden /></a><Link className="button second" to="/settings/libraries">Open Settings</Link><button className="quiet" onClick={retry}>Try again</button></div>
    </Empty>
  );
}

const Connect = () => <Empty title="Connect Hardcover to see your lists"><p>The lists you make there and the ones you follow show up here.</p><Link className="button" to="/settings/libraries">Open Settings</Link></Empty>;

export function ListsPage() {
  const on = useQuery<State>({ queryKey: ['state'], enabled: false }).data?.connected?.hardcover;
  const page = useQuery({ queryKey: ['lists'], queryFn: () => api<Lists>('/lists'), enabled: Boolean(on) });
  const refresh = useMutation({ mutationFn: () => api<Lists>('/lists?fresh=1'), onSuccess: (d) => client.setQueryData(['lists'], d) });
  if (!on) return <Connect />;
  const group = (title: string, lists: Card[], none: string) => (
    <section className="list-group"><header className="section-head"><h2>{title}</h2></header>
      {lists.length ? <div className="list-cards">{lists.map((l) => <ListTile key={l.id} list={l} />)}</div> : <p className="muted">{none}</p>}</section>
  );
  return (
    <>
      <header className="page-head"><h1>Lists</h1>{page.data && <button className="quiet" onClick={() => refresh.mutate()} disabled={refresh.isPending}><RefreshCw size={15} className={refresh.isPending ? 'spin' : ''} aria-hidden />{refresh.isPending ? 'Asking Hardcover' : 'Refresh'}</button>}</header>
      {refresh.isError && <Problem error={refresh.error} />}
      {page.isError ? <ListProblem error={page.error} retry={() => void page.refetch()} /> : !page.data ? <Spinner label="Fetching your lists from Hardcover" /> : <>
        {group('Your lists', page.data.mine, 'You haven’t made any lists on Hardcover yet.')}
        {group('Lists you follow', page.data.followed, 'Follow someone’s list on Hardcover and it appears here.')}</>}
    </>
  );
}

function ListTile({ list }: { list: Card }) {
  const color = list.covers.find((c) => c.color)?.color ?? null;
  return (
    <Link to={`/lists/${list.id}`} className="list-card" style={{ '--tone': color ?? undefined } as CSSProperties} onPointerEnter={(e) => { if (e.pointerType === 'mouse') tint(color); }}>
      <div className="spread" aria-hidden>{list.covers.slice(0, 5).map((c) => <Cover key={c.id} book={c} />)}{!list.covers.length && <ListOrdered size={30} />}</div>
      <div><h3>{list.name}</h3><p>{[books(list.count), list.by && `by ${list.by}`].filter(Boolean).join(', ')}</p>{list.description && <p className="list-about">{list.description}</p>}</div>
    </Link>
  );
}

const PAGE = 100;

export function ListPage() {
  const id = Number(useParams().id);
  const ask = useAsk();
  const page = useQuery({ queryKey: ['lists', id], queryFn: () => api<BookList>(`/lists/${id}`) });
  const refresh = useMutation({ mutationFn: () => api<BookList>(`/lists/${id}?fresh=1`), onSuccess: (d) => client.setQueryData(['lists', id], d) });
  const [look, setLook] = useState(() => (localStorage.getItem('list-look') === 'covers' ? 'covers' : 'list'));
  const [lacking, setLacking] = useState(false);
  const [text, setText] = useState('');
  const [most, setMost] = useState(PAGE);
  const [asking, setAsking] = useState(false);
  const needle = useDeferredValue(text.trim().toLowerCase());
  const color = page.data?.books.find((b) => b.color)?.color ?? null;
  useEffect(() => tint(color), [color]);
  const back = <Link to="/lists" className="quiet back"><ArrowLeft size={16} aria-hidden />All lists</Link>;
  if (page.isError) return <>{back}<ListProblem error={page.error} retry={() => void page.refetch()} /></>;
  if (!page.data) return <>{back}<Spinner label="Opening the list" /></>;
  const list = page.data;
  const have = list.books.filter((b) => b.owned).length;
  const shown = list.books.filter((b) => (!lacking || !b.owned) && (!needle || `${b.title} ${b.authors.join(' ')} ${b.series?.name ?? ''}`.toLowerCase().includes(needle)));
  const wanted = list.books.filter((b) => missingKinds(b).length);
  const pick = (next: 'list' | 'covers') => { localStorage.setItem('list-look', next); setLook(next); };
  return (
    <>
      <title>{`${list.name} · Readlyst`}</title>
      {back}
      <header className="list-head"><h1>{list.name}</h1>
        <p className="facts">{list.by && <span>by {list.by}</span>}<span>{books(list.books.length)}</span><span>{have} in BookOrbit</span>{list.url && <a className="quiet" href={list.url} target="_blank" rel="noreferrer">See it on Hardcover<ExternalLink size={14} aria-hidden /></a>}</p>
        {list.description && <p className="list-about">{list.description}</p>}
        <div className="row head-actions">{wanted.length > 0 && <button className="button" onClick={() => setAsking(true)}><ListPlus size={17} aria-hidden />Request several</button>}
          <button className="quiet" onClick={() => refresh.mutate()} disabled={refresh.isPending}><RefreshCw size={15} className={refresh.isPending ? 'spin' : ''} aria-hidden />{refresh.isPending ? 'Asking Hardcover' : 'Refresh'}</button></div>
        {refresh.isError && <Problem error={refresh.error} />}
      </header>
      {list.books.length > 0 && <div className="filters">
        <div className="tabs" role="group" aria-label="Show as"><button aria-pressed={look === 'list'} onClick={() => pick('list')}><ListOrdered size={16} aria-hidden />List</button><button aria-pressed={look === 'covers'} onClick={() => pick('covers')}><LayoutGrid size={16} aria-hidden />Covers</button></div>
        <label className="switch"><input type="checkbox" checked={lacking} onChange={(e) => setLacking(e.target.checked)} /><i aria-hidden />Not in BookOrbit</label>
        {list.books.length > 12 && <div className="search"><Search size={17} aria-hidden /><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search this list" aria-label="Search this list" /></div>}
      </div>}
      {!shown.length ? <Empty title={!list.books.length ? 'This list is empty' : lacking && !needle ? 'It’s all in BookOrbit' : 'No books match'} />
        : look === 'covers' ? <div className="grid">{shown.slice(0, most).map((b) => <Tile key={b.id} book={b} note={list.ranked ? `Number ${b.place}` : undefined} action />)}</div>
        : <ol className="book-list">{shown.slice(0, most).map((b) => (
          <li key={b.id} value={b.place} className="list-row" style={{ '--tone': b.color ?? undefined } as CSSProperties} onPointerEnter={(e) => { if (e.pointerType === 'mouse') tint(b.color); }}>
            <span className="place" aria-hidden>{b.place}</span>
            <Link to={bookLink(b)} {...opening(b)} className="list-cover" tabIndex={-1} aria-hidden><Cover book={b} /></Link>
            <div className="list-book"><h3><Link to={bookLink(b)} {...opening(b)}>{b.title}</Link></h3><p>{b.authors.slice(0, 2).join(', ') || 'Unknown author'}</p>
              <p className="facts"><Rating value={b.rating} />{b.series && <Link to={`/series/${b.series.id}`}>{b.series.name}{b.series.position != null && ` #${b.series.position}`}</Link>}{isFuture(b) ? <span>Out {longDate(b.releaseDate!)}</span> : b.year && <span>{b.year}</span>}</p></div>
            <div className="list-state">{b.owned && <Formats formats={b.owned.formats} />}{b.requests.map((r) => <RequestBadge key={r.id} request={r} />)}
              {!b.owned && !b.requests.length && <button className="add" onClick={() => ask(b)}><Plus size={15} aria-hidden />Add to Library</button>}</div>
          </li>))}</ol>}
      {shown.length > most && <button className="button second more" onClick={() => setMost(most + PAGE)}>Show more ({shown.length - most} left)</button>}
      {asking && <SeriesAsk list series={{ name: list.name, out: wanted.filter((b) => !isFuture(b)), coming: wanted.filter((b) => isFuture(b)) }} onClose={() => setAsking(false)} />}
    </>
  );
}
