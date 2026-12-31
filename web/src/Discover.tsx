import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, ChevronLeft, ChevronRight, ExternalLink, Pause, Play, Plus, RefreshCw, Search } from 'lucide-react';
import { useDeferredValue, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { api, client, type Discover, type ShelfCard, type State } from './api.ts';
import { bookLink, compact, Cover, Empty, longDate, Problem, Rating, Shelf, Tile, TileSkeletons, opening, useAsk, lean } from './parts.tsx';
import { tint } from './motion.ts';

type Series = NonNullable<Discover['series']['data']>[number];

export function DiscoverPage() {
  const state = useQuery<State>({ queryKey: ['state'], enabled: false });
  const on = state.data?.connected?.hardcover;
  const page = useQuery({ queryKey: ['discover'], queryFn: () => api<Discover>('/discover'), enabled: Boolean(on), staleTime: 5 * 60_000, refetchInterval: (q) => (q.state.data?.refreshing ? 3000 : false) });
  const refresh = useMutation({ mutationFn: () => api<Discover>('/discover/refresh', 'POST'), onSuccess: (d) => client.setQueryData(['discover'], d) });
  if (!on) {
    return <Empty title="Connect Hardcover to start discovering"><p>Recommendations, upcoming books and Vibes all come from Hardcover. A free account is enough.</p><Link className="button" to="/welcome">Set it up</Link></Empty>;
  }
  if (page.isError) return <Problem error={page.error} retry={() => void page.refetch()} />;
  if (!page.data) {
    return <><div className="hero skeleton" aria-hidden /><p className="muted" role="status">Reading your shelves and looking for matches. The first time can take a minute.</p><section><Shelf label="Loading"><TileSkeletons /></Shelf></section></>;
  }
  const { books, series, upcoming, vibes, seeds, trouble } = page.data;
  const refreshing = refresh.isPending || page.data.refreshing;
  const found = books.data ?? [];
  const featured = found.slice(0, Math.max(1, Math.min(6, Math.floor(found.length / 2))));
  const rest = found.slice(featured.length);
  if (page.data.starter && !seeds) return <Starter starter={page.data.starter} vibes={vibes} trouble={trouble} />;
  if (!seeds) return <Empty title="Your shelves are empty so far"><p>Add a few books on Hardcover or in BookOrbit and recommendations appear here.</p><Link className="button" to="/settings">Check connections</Link></Empty>;
  return (
    <>
      {trouble && !refreshing && <Problem error={`The last refresh didn’t work, so these are the titles from before. ${trouble}`} retry={() => refresh.mutate()} />}
      {featured.length > 0 && <Featured key={page.data.at} books={featured} />}
      <Section title="Books you might like" error={books.error} empty={!rest.length && 'Nothing new to suggest yet. Rate a few books on Hardcover to give Readlyst more to go on.'}
        aside={<button className="quiet" onClick={() => refresh.mutate()} disabled={refreshing} title={`Fetched ${new Date(page.data.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`}><RefreshCw size={15} className={refreshing ? 'spin' : ''} aria-hidden />{refreshing ? 'Fetching new titles' : `Updated ${ago(page.data.at)}`}</button>}>
        <Shelf label="Books you might like">{rest.map((b, i) => <Tile key={b.id} book={b} note={b.reason} eager={i < 8} />)}</Shelf>
      </Section>
      <Section title="Series you might like" error={series.error} empty={!series.data?.length && 'No new series to suggest yet.'}>
        <Shelf label="Series you might like">{series.data?.map((s) => <SeriesCard key={s.id} series={s} />)}</Shelf>
      </Section>
      <Upcoming data={upcoming.data} error={upcoming.error} />
      <Vibes data={vibes.data} error={vibes.error} />
      {page.data.starter && <StarterRows starter={page.data.starter} />}
    </>
  );
}

type StarterData = NonNullable<Discover['starter']>;

/** Discover for someone Readlyst knows nothing about yet: what others read, and a way to say what they like. */
function Starter({ starter, vibes, trouble }: { starter: StarterData; vibes: Discover['vibes']; trouble: string | null }) {
  const popular = starter.data?.popular ?? [];
  return (
    <>
      {(starter.sync || trouble) && <Problem error={starter.sync ? `Your library couldn’t be read, so these are general suggestions. ${starter.sync}` : trouble} />}
      {popular.length > 0 && <Featured books={popular.slice(0, 6)} />}
      <Tastes starter={starter} />
      <StarterRows starter={starter} skip={6} />
      <Vibes data={vibes.data} error={vibes.error} />
    </>
  );
}

function StarterRows({ starter, skip = 0 }: { starter: StarterData; skip?: number }) {
  const row = (title: string, books: ShelfCard[] = [], note?: (b: ShelfCard) => string | undefined) => books.length > 0 && <Section title={title}><Shelf label={title}>{books.map((b) => <Tile key={b.id} book={b} note={note?.(b)} action />)}</Shelf></Section>;
  if (starter.error) return <Problem error={starter.error} />;
  return (
    <>
      {row('Popular this month', starter.data?.popular.slice(skip))}
      {row('New releases', starter.data?.fresh, (b) => (b.releaseDate ? `Out since ${dayMonth(b.releaseDate)}` : undefined))}
      {row('Most awaited', starter.data?.soon, (b) => (b.releaseDate ? `Out ${longDate(b.releaseDate)}` : undefined))}
      <Genres names={starter.genres} />
      {skip === 0 && <Tastes starter={starter} />}
    </>
  );
}

const dayMonth = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });

function Genres({ names }: { names: string[] }) {
  const [picked, setPicked] = useState(names[0]!);
  const list = useQuery({ queryKey: ['discover', 'genre', picked], queryFn: () => api<{ items: ShelfCard[] }>(`/discover/genre?name=${encodeURIComponent(picked)}`), staleTime: 10 * 60_000 });
  return (
    <Section title="Browse by genre">
      <div className="vibes" role="group" aria-label="Genres">{names.map((g) => <button key={g} aria-pressed={g === picked} onClick={() => setPicked(g)}>{g}</button>)}</div>
      {list.isError ? <Problem error={list.error} retry={() => void list.refetch()} /> : list.data && !list.data.items.length ? <p className="muted">Hardcover lists no books under {picked}.</p>
        : <Shelf label={picked} key={picked}>{list.data ? list.data.items.map((b) => <Tile key={b.id} book={b} action />) : <TileSkeletons />}</Shelf>}
    </Section>
  );
}

/** Picking a few loved books gives personal suggestions without filling any shelves. */
function Tastes({ starter }: { starter: StarterData }) {
  const [chosen, setChosen] = useState<ShelfCard[]>(starter.tastes);
  const [text, setText] = useState('');
  const q = useDeferredValue(text.trim());
  const found = useQuery({ queryKey: ['search', q], queryFn: () => api<{ items: ShelfCard[] }>(`/search?q=${encodeURIComponent(q)}`), enabled: q.length > 2 });
  const save = useMutation({ mutationFn: (ids: number[]) => api<Discover>('/discover/tastes', 'POST', { ids }), onSuccess: (d) => { client.setQueryData(['discover'], d); scrollTo(0, 0); } });
  const has = (b: ShelfCard) => chosen.some((c) => c.id === b.id);
  const flip = (b: ShelfCard) => setChosen(has(b) ? chosen.filter((c) => c.id !== b.id) : [...chosen, b]);
  const offered = q.length > 2 ? found.data?.items ?? [] : [...(starter.data?.loved ?? []), ...(starter.data?.popular ?? [])];
  const shown = [...chosen, ...offered.filter((b) => !has(b))].slice(0, chosen.length + 24);
  const before = starter.tastes.length;
  return (
    <section className="tastes">
      <h2>{before ? 'Your picks' : 'Which of these have you enjoyed?'}</h2>
      <p className="muted">{before ? 'Your suggestions come from these. Change them whenever you like.' : 'Pick three or more, and Readlyst suggests books and series to match. This stays in Readlyst and doesn’t change anything on Hardcover.'} Once you have books on Hardcover or in BookOrbit, those are used instead.</p>
      <div className="search"><Search size={17} aria-hidden /><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search for a book you loved" aria-label="Search for a book you loved" /></div>
      {found.isError && <Problem error={found.error} />}
      <div className="taste-list" role="group" aria-label="Books">{shown.map((b) => (
        <button key={b.id} type="button" aria-pressed={has(b)} aria-label={`${b.title} by ${b.authors.join(', ')}`} title={b.title} onClick={() => flip(b)}><Cover book={b} />{has(b) && <i><Check size={18} aria-hidden /></i>}</button>))}</div>
      {q.length > 2 && found.data && !found.data.items.length && <p className="muted">Hardcover has nothing by that name.</p>}
      {save.isError && <Problem error={save.error} />}
      <div className="row"><button className="button" disabled={save.isPending || (!before && chosen.length < 3)} onClick={() => save.mutate(chosen.map((b) => b.id!))}>{save.isPending ? 'Finding books for you…' : before ? 'Update my suggestions' : 'Suggest books for me'}</button>
        <span className="muted">{chosen.length ? `${chosen.length} picked` : ''}</span></div>
    </section>
  );
}

function ago(at: number): string {
  const minutes = Math.round((Date.now() - at) / 60e3);
  const f = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  return minutes < 2 ? 'just now' : minutes < 60 ? f.format(-minutes, 'minute') : minutes < 48 * 60 ? f.format(-Math.round(minutes / 60), 'hour') : f.format(-Math.round(minutes / 1440), 'day');
}

function Section({ title, aside, error, empty, children }: { title: string; aside?: ReactNode; error?: string | null; empty?: string | false; children: ReactNode }) {
  return <section><header className="section-head"><h2>{title}</h2>{aside}</header>{error ? <Problem error={error} /> : empty ? <p className="muted">{empty}</p> : children}</section>;
}

const TURN = 8000;

/** The top suggestions, one at a time. They turn by themselves until the reader is pointing at one or stops them. */
function Featured({ books }: { books: ShelfCard[] }) {
  const [at, setAt] = useState(0);
  const [stopped, setStopped] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [held, setHeld] = useState(false);
  const touch = useRef<number | null>(null);
  const go = (n: number) => setAt((n + books.length) % books.length);
  const current = Math.min(at, books.length - 1);
  useEffect(() => tint(books[current]?.color ?? null), [books, current]);
  useEffect(() => {
    if (stopped || held || books.length < 2) return;
    // Nobody is looking at it behind a dialog or in a tab in the background.
    const timer = setInterval(() => { if (!document.hidden && !document.querySelector('dialog[open]')) setAt((n) => (n + 1) % books.length); }, TURN);
    return () => clearInterval(timer);
  }, [at, stopped, held, books.length]);
  return (
    <div className={`heroes ${stopped ? 'stopped' : held ? 'held' : ''}`} role="region" aria-roledescription="carousel" aria-label="Featured books"
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHeld(true); }} onPointerLeave={() => setHeld(false)}
      onFocus={(e) => { if (e.target.matches(':focus-visible')) setHeld(true); }} onBlur={() => setHeld(false)}
      onTouchStart={(e) => { touch.current = e.touches[0]!.clientX; }}
      onTouchEnd={(e) => { const moved = e.changedTouches[0]!.clientX - (touch.current ?? 0); if (books.length > 1 && Math.abs(moved) > 50) go(current + (moved < 0 ? 1 : -1)); }}>
      {books.map((b, i) => <Hero key={b.id} book={b} hidden={i !== current} />)}
      {books.length > 1 && <div className="hero-nav">
        <button className="icon" onClick={() => go(current - 1)} aria-label="Previous book"><ChevronLeft size={18} /></button>
        {books.map((b, i) => <button key={b.id} className="dot" aria-current={i === current} aria-label={`${b.title}, ${i + 1} of ${books.length}`} onClick={() => go(i)} />)}
        <button className="icon" onClick={() => go(current + 1)} aria-label="Next book"><ChevronRight size={18} /></button>
        <button className="icon" onClick={() => setStopped(!stopped)} aria-label={stopped ? 'Turn by themselves' : 'Stop turning'}>{stopped ? <Play size={15} /> : <Pause size={15} />}</button>
      </div>}
    </div>
  );
}

function Hero({ book, hidden }: { book: ShelfCard; hidden: boolean }) {
  const ask = useAsk();
  return (
    <div className="hero" inert={hidden}>
      {book.cover && <img className="glow" src={book.cover} alt="" referrerPolicy="no-referrer" />}
      <Link to={bookLink(book)} className="hero-cover" {...opening(book)} {...lean(book.color)} tabIndex={-1} aria-hidden><Cover book={book} eager /></Link>
      <div className="hero-text">
        <p className="note">{book.reason}</p>
        <h1><Link to={bookLink(book)} {...opening(book)}>{book.title}</Link></h1>
        <p className="by">{book.authors.join(', ')}</p>
        <p className="facts"><Rating value={book.rating} />{book.readers > 0 && <span>{compact(book.readers)} readers</span>}{book.series && <Link to={`/series/${book.series.id}`}>{book.series.name}{book.series.position != null && ` #${book.series.position}`}</Link>}</p>
        {book.blurb && <p className="blurb">{book.blurb}</p>}
        <div className="row">{!book.requests.length && <button className="button" onClick={() => ask(book)}><Plus size={17} aria-hidden />Add to Library</button>}<Link className="button second" to={bookLink(book)} {...opening(book)}>About this book</Link></div>
      </div>
    </div>
  );
}

function SeriesCard({ series }: { series: Series }) {
  return (
    <Link to={`/series/${series.id}`} className="series-card">
      <div className="fan">{series.books.slice(0, 3).map((b) => <Cover key={b.id} book={b} />)}</div>
      <h3>{series.name}</h3>
      <p>{[series.author, series.count && `${series.count} books`, series.completed && 'complete'].filter(Boolean).join(', ')}</p>
      <p className="note">{series.reason}</p>
    </Link>
  );
}

function Upcoming({ data, error }: { data: Discover['upcoming']['data']; error: string | null }) {
  const [tab, setTab] = useState<'inSeries' | 'similar' | null>(null);
  const shown = tab ?? (data?.inSeries.length ? 'inSeries' : 'similar');
  const list = data?.[shown] ?? [];
  return (
    <Section title="Upcoming books" error={error} aside={data && (
      <div className="tabs" role="group" aria-label="Which upcoming books">
        <button aria-pressed={shown === 'inSeries'} onClick={() => setTab('inSeries')}>In your series</button>
        <button aria-pressed={shown === 'similar'} onClick={() => setTab('similar')}>Like your books</button>
      </div>)}
      empty={!list.length && (shown === 'inSeries' ? 'No new books announced in series you follow.' : 'No upcoming books close to yours right now.')}>
      <Shelf label="Upcoming books" key={shown}>{list.map((b) => (
        <div className="due" key={b.id}>
          <time dateTime={b.releaseDate!}><b>{new Date(`${b.releaseDate}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</b>{b.releaseDate!.slice(0, 4)}</time>
          <Tile book={b} note={b.reason} />
        </div>))}
      </Shelf>
    </Section>
  );
}

function Vibes({ data, error }: { data: Discover['vibes']['data']; error: string | null }) {
  const all = [...(data?.mine ?? []), ...(data?.featured ?? [])];
  const [picked, setPicked] = useState<number | null>(null);
  const vibe = all.find((v) => v.id === picked) ?? all[0];
  return (
    <Section title="Vibes" error={error} empty={!all.length && 'Hardcover hasn’t made any Vibes for you yet. They appear once you’ve shelved a few books there.'}
      aside={vibe?.url && <a className="quiet" href={vibe.url} target="_blank" rel="noreferrer">Open on Hardcover<ExternalLink size={14} aria-hidden /></a>}>
      <div className="vibes" role="group" aria-label="Vibes">
        {all.map((v) => <button key={v.id} aria-pressed={v.id === vibe?.id} onClick={() => setPicked(v.id)}>{v.title}{data?.featured.includes(v) && <small>Featured</small>}</button>)}
      </div>
      {vibe && <>{vibe.description && <p className="muted vibe-text">{vibe.description}</p>}<Shelf label={vibe.title} key={vibe.id}>{vibe.books.map((b) => <Tile key={b.id} book={b} />)}</Shelf></>}
    </Section>
  );
}
