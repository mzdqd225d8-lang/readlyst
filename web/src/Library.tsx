import { keepPreviousData, useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { SeriesAsk } from './Tracker.tsx';
import { ArrowDownUp, ArrowLeft, ArrowRight, ListFilter, ListPlus, RefreshCw, Search, Tags } from 'lucide-react';
import { useDeferredValue, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, client, type Kind, type Library, type ShelfCard, type State } from './api.ts';
import { Dialog, Empty, isFuture, missingKinds, Problem, SHELVES, Shelf, Spinner, Tile, TileSkeletons } from './parts.tsx';

const SOURCES = [['all', 'Everything'], ['bookorbit', 'In BookOrbit'], ['hardcover', 'Your Hardcover']] as const;
const ROW_NAMES: Record<string, string> = { ...SHELVES, new: 'Recently added to BookOrbit', none: 'Not on a Hardcover shelf', all: 'All books' };
const WANT: Record<string, Kind> = { 'need-audiobook': 'audiobook', 'need-ebook': 'ebook' };
const keyOf = (b: ShelfCard) => (b.id ? `h${b.id}` : `b${b.owned?.id}`);

/** Ticks off which books of a shelf or filter to request. */
function BulkAsk({ query, name, want, onClose }: { query: string; name: string; want?: Kind; onClose: () => void }) {
  const list = useQuery({ queryKey: ['library', 'all', query], queryFn: () => api<Library>(`/library?${query}`), staleTime: 0 });
  if (!list.data) return <Dialog title={`Request from ${name}`} onClose={onClose}><h2>{name}</h2>{list.isError ? <Problem error={list.error} /> : <Spinner label="Listing the books" />}</Dialog>;
  const books = list.data.items.filter((b) => b.id && missingKinds(b).length);
  return <SeriesAsk list lens={want} series={{ name, out: books.filter((b) => !isFuture(b)), coming: books.filter((b) => isFuture(b)) }} onClose={onClose} />;
}

export function LibraryPage() {
  const [params, setParams] = useSearchParams();
  const source = params.get('source') ?? 'all';
  const [text, setText] = useState(params.get('q') ?? '');
  const q = useDeferredValue(text);
  const change = (old: URLSearchParams, patch: Record<string, string>) => {
    const next = new URLSearchParams(old);
    for (const [k, v] of Object.entries(patch)) if (v) next.set(k, v); else next.delete(k);
    return next;
  };
  const set = (patch: Record<string, string>) => setParams((old) => change(old, patch), { replace: true });
  const to = (patch: Record<string, string>) => `/library?${change(params, patch)}`;
  useEffect(() => { if (q !== (params.get('q') ?? '')) set({ q }); }, [q]);

  const state = useQuery<State>({ queryKey: ['state'], enabled: false });
  const shelf = params.get('shelf') ?? '';
  const format = params.get('format') ?? '';
  const unmatched = params.get('unmatched') === '1';
  // Shelves side by side until the reader opens one or looks for something in particular.
  const inRows = !shelf && !params.get('q') && !unmatched;
  const asked = change(params, { shelf: shelf === 'all' ? '' : shelf, rows: inRows ? '1' : '' }).toString();
  const list = useInfiniteQuery({
    queryKey: ['library', asked], initialPageParam: 0, placeholderData: keepPreviousData,
    queryFn: ({ pageParam }) => { const p = new URLSearchParams(asked); p.set('page', String(pageParam)); return api<Library>(`/library?${p}`); },
    getNextPageParam: (last) => (last.more ? last.page + 1 : undefined),
  });
  const sync = useMutation({ mutationFn: () => api('/library/sync', 'POST'), onSuccess: () => client.invalidateQueries({ queryKey: ['state'] }) });
  const first = list.data?.pages[0];
  const rows = first?.rows;
  const books = list.data?.pages.flatMap((p) => p.items) ?? [];
  const report = state.data?.sync;
  const connected = state.data?.connected;
  const waiting = state.data?.genres?.waiting ?? 0;
  const lacking = source === 'bookorbit' ? !connected?.bookorbit && 'BookOrbit' : source === 'hardcover' ? !connected?.hardcover && 'Hardcover' : !connected?.bookorbit && !connected?.hardcover && 'BookOrbit and Hardcover';
  const [asking, setAsking] = useState<string | null>(null);
  // Offered where most of what is shown lacks something, and on any single shelf.
  const offers = (key: string) => key !== 'new' || Boolean(WANT[format]);
  const several = (key: string) => offers(key) && !unmatched && <button className="quiet" onClick={() => setAsking(key)} aria-label={`Request several from ${ROW_NAMES[key]}`}><ListPlus size={16} aria-hidden />Request several</button>;
  const tile = (b: ShelfCard, eager: boolean, row = shelf) => (
    <Tile key={keyOf(b)} book={b} action eager={eager} want={WANT[format]} note={b.shelf && source !== 'bookorbit' && !SHELVES[Number(row)] ? SHELVES[b.shelf] : b.series ? `${b.series.name}${b.series.position != null ? ` #${b.series.position}` : ''}` : undefined} />);

  return (
    <>
      <header className="page-head"><h1>Library</h1>
        <span className="row-links">{connected?.bookorbit && <Link className="quiet" to="/genres"><Tags size={15} aria-hidden />Genres{waiting > 0 && ` (${waiting} to review)`}</Link>}
        <button className="quiet" onClick={() => sync.mutate()} disabled={report?.running}><RefreshCw size={15} className={report?.running ? 'spin' : ''} aria-hidden />{report?.running ? 'Syncing' : 'Sync now'}</button></span>
      </header>
      <div className="library-top">
        <div className="tabs big" role="group" aria-label="Which library">
          {SOURCES.map(([key, label]) => <button key={key} aria-pressed={source === key} onClick={() => set({ source: key === 'all' ? '' : key, shelf: '', missing: '', unmatched: '' })}>{label}{first && <small>{first.counts[key]}</small>}</button>)}
        </div>
        <div className="search"><Search size={17} aria-hidden /><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search" aria-label="Search your library" /></div>
      </div>
      <div className="filters">
        <label className="labelled"><span><ListFilter size={15} aria-hidden />Show</span>
          <select value={format} onChange={(e) => set({ format: e.target.value })}>
            <option value="">All versions</option>
            <optgroup label="Missing a version"><option value="need-audiobook">Ebook but no audiobook</option><option value="need-ebook">Audiobook but no ebook</option></optgroup>
            <optgroup label="Has"><option value="both">Both versions</option><option value="ebook">Ebook</option><option value="audiobook">Audiobook</option></optgroup>
            {first && first.formats.length > 0 && <optgroup label="File type">{first.formats.map((f) => <option key={f} value={f}>{f.toUpperCase()}</option>)}</optgroup>}
          </select></label>
        <label className="labelled"><span><ArrowDownUp size={15} aria-hidden />Sort by</span>
          <select value={params.get('sort') ?? 'added'} onChange={(e) => set({ sort: e.target.value === 'added' ? '' : e.target.value })}>
            <option value="added">Newest first</option><option value="title">Title</option><option value="author">Author</option><option value="rating">Rating</option>
          </select></label>
        {source === 'bookorbit' && <label className="switch"><input type="checkbox" checked={unmatched} onChange={(e) => set({ unmatched: e.target.checked ? '1' : '' })} /><i aria-hidden />No Hardcover match</label>}
        {source === 'hardcover' && <label className="switch"><input type="checkbox" checked={params.get('missing') === '1'} onChange={(e) => set({ missing: e.target.checked ? '1' : '' })} /><i aria-hidden />Not in BookOrbit</label>}
        {inRows && first && first.total > 0 && <Link className="quiet see-all" to={to({ shelf: 'all' })}>See all {first.total} in one list<ArrowRight size={15} aria-hidden /></Link>}
      </div>
      {source !== 'hardcover' && report?.bookorbit && <Problem error={`BookOrbit didn’t sync: ${report.bookorbit}`} />}
      {source !== 'bookorbit' && report?.hardcover && <Problem error={`Hardcover didn’t sync: ${report.hardcover}`} />}
      {shelf && <header className="shelf-head"><Link className="quiet" to={to({ shelf: '' })}><ArrowLeft size={16} aria-hidden />All shelves</Link><h2>{ROW_NAMES[shelf] ?? 'Books'}{first && !rows && <small>{first.total}</small>}</h2>{several(shelf)}</header>}
      {list.isError ? <Problem error={list.error} retry={() => void list.refetch()} /> : lacking && !first?.total ? (
        <Empty title={`Connect ${lacking}`}><p>Your books show up here once Readlyst can read them.</p><Link className="button" to="/settings">Open Settings</Link></Empty>
      ) : list.isPending ? <div className="grid"><TileSkeletons n={12} /></div> : !first?.total ? (
        report?.running ? <Spinner label="Reading your libraries" /> : <Empty title="No books match"><p>Try a different filter, or sync if you’ve just added something.</p></Empty>
      ) : rows ? rows.map((r, n) => (
        <section className="library-row" key={r.key}>
          <header className="section-head"><h2>{ROW_NAMES[r.key]}<small>{r.total}</small></h2><span className="row-links">{several(r.key)}<Link className="quiet" to={to({ shelf: r.key })} aria-label={`See all in ${ROW_NAMES[r.key]}`}>See all<ArrowRight size={15} aria-hidden /></Link></span></header>
          <Shelf label={ROW_NAMES[r.key]!}>{r.items.map((b, i) => tile(b, n < 2 && i < 8, r.key))}</Shelf>
        </section>)) : (
        <>
          <div className="grid">{books.map((b, i) => tile(b, i < 12))}</div>
          {list.hasNextPage && <button className="button second more" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>{list.isFetchingNextPage ? 'Loading…' : `Show more (${first!.total - books.length} left)`}</button>}
        </>
      )}
      {asking && <BulkAsk query={change(params, { shelf: asking === 'all' ? '' : asking, all: '1' }).toString()} name={ROW_NAMES[asking] ?? 'Books'} want={WANT[format]} onClose={() => setAsking(null)} />}
    </>
  );
}

export function SearchPage() {
  const [params] = useSearchParams();
  const q = params.get('q') ?? '';
  const found = useQuery({ queryKey: ['search', q], queryFn: () => api<{ items: ShelfCard[] }>(`/search?q=${encodeURIComponent(q)}`), enabled: q.length > 1 });
  return (
    <>
      <header className="page-head"><h1>Results for “{q}”</h1></header>
      {found.isError ? <Problem error={found.error} retry={() => void found.refetch()} /> : !found.data ? <div className="grid"><TileSkeletons n={12} /></div>
        : found.data.items.length ? <div className="grid">{found.data.items.map((b) => <Tile key={b.id} book={b} action />)}</div>
          : <Empty title="Hardcover has nothing by that name"><p>Check the spelling, or try the author.</p></Empty>}
    </>
  );
}
