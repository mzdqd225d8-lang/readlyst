import { useMutation, useQuery } from '@tanstack/react-query';
import { BookOpen, ExternalLink, EyeOff, Headphones, Heart, Link2, Plus, RefreshCw, ShieldAlert, Star } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { api, client, refreshBooks, type Book, type OrbitOnly, type Review, type Series, type ShelfCard, type Tag } from './api.ts';
import { FollowButton, SeriesAsk } from './Tracker.tsx';
import { tint } from './motion.ts';
import { isOut } from '../../server/match.ts';
import { compact, Cover, Dialog, Empty, Formats, isFuture, longDate, missingKinds, glimpseOf, Problem, RequestBadge, Shelf, SHELVES, Spinner, Stars, Tile, TileSkeletons, useAsk } from './parts.tsx';

function Ownership({ book, children }: { book: ShelfCard; children?: ReactNode }) {
  const ask = useAsk();
  const open = missingKinds(book);
  return (
    <div className="ownership">
      {(book.owned || book.requests.length > 0) && <div className="haves">
        {book.owned && <div className="have"><span>In BookOrbit</span><Formats formats={book.owned.formats} />{book.owned.url && <a className="quiet" href={book.owned.url} target="_blank" rel="noreferrer">Open<ExternalLink size={14} aria-hidden /></a>}</div>}
        {book.requests.map((r) => <div className="have" key={r.id}><span>{r.kind === 'ebook' ? 'Ebook' : 'Audiobook'} request</span><RequestBadge request={r} /></div>)}
      </div>}
      {book.id && !book.owned && open.length > 0 && <button className="button" onClick={() => ask(book)}><Plus size={17} aria-hidden />Add to Library</button>}
      {book.id && book.owned && open.map((k) => <button key={k} className="button" onClick={() => ask(book, k)}>{k === 'ebook' ? <BookOpen size={16} aria-hidden /> : <Headphones size={16} aria-hidden />}Add the {k}</button>)}
      {children}
    </div>
  );
}

function MatchLink({ book }: { book: ShelfCard }) {
  const [fixing, setFixing] = useState(false);
  return (
    <><button className="quiet" onClick={() => setFixing(true)}><Link2 size={15} aria-hidden />{book.id ? 'Wrong match?' : 'Find it on Hardcover'}</button>
      {fixing && <MatchDialog book={book} onClose={() => setFixing(false)} />}</>
  );
}

/** Ties a BookOrbit book to a Hardcover entry picked by hand. */
function MatchDialog({ book, onClose }: { book: ShelfCard; onClose: () => void }) {
  const entries = book.owned!.entries;
  const go = useNavigate();
  const [entryId, setEntryId] = useState(entries[0]!.id);
  const entry = entries.find((e) => e.id === entryId)!;
  const [text, setText] = useState(`${entry.title} ${entry.authors[0] ?? ''}`.trim());
  const [q, setQ] = useState(text);
  const found = useQuery({ queryKey: ['search', q], queryFn: () => api<{ items: ShelfCard[] }>(`/search?q=${encodeURIComponent(q)}`), enabled: q.length > 1 });
  const pick = useMutation({
    mutationFn: (hardcoverId: number | null) => api(`/bookorbit/${entryId}/match`, 'PUT', { hardcoverId }),
    onSuccess: async (_, id) => { await refreshBooks(); onClose(); go(id ? `/book/${id}` : `/bookorbit/${entryId}`, { replace: true }); },
  });
  return (
    <Dialog title="Match to Hardcover" onClose={onClose}>
      <h2>Which book is this on Hardcover?</h2>
      <p className="muted">Your choice sticks, and syncing won’t change it.</p>
      {entries.length > 1 && <label className="field">BookOrbit entry<select value={entryId} onChange={(e) => setEntryId(Number(e.target.value))}>{entries.map((e) => <option key={e.id} value={e.id}>{e.title} ({e.formats.join(', ').toUpperCase()})</option>)}</select></label>}
      <form className="match-search" onSubmit={(e) => { e.preventDefault(); setQ(text.trim()); }}><input type="search" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search Hardcover" /><button className="button second">Search</button></form>
      {pick.isError && <Problem error={pick.error} />}
      {found.isError ? <Problem error={found.error} /> : !found.data ? <Spinner label="Searching Hardcover" /> : !found.data.items.length ? <p className="muted">Nothing found. Try only the title.</p> : (
        <ul className="match-list">{found.data.items.map((b) => (
          <li key={b.id}><button disabled={pick.isPending || b.id === book.id} onClick={() => pick.mutate(b.id)}><Cover book={b} />
            <span><b>{b.title}</b><small>{[b.authors.slice(0, 2).join(', '), b.year].filter(Boolean).join(', ')}</small><small>{b.id === book.id ? 'Matched now' : `${compact(b.readers)} ${b.readers === 1 ? 'reader' : 'readers'}`}</small></span></button></li>))}
        </ul>)}
      <div className="row"><button className="quiet" disabled={pick.isPending} onClick={() => pick.mutate(null)}>Match it automatically</button><button className="quiet" disabled={pick.isPending} onClick={() => pick.mutate(0)}>It isn’t on Hardcover</button></div>
    </Dialog>
  );
}

function Description({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 700;
  return <div className="description"><div className={long && !open ? 'clip' : ''}>{text.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}</div>{long && <button className="quiet" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Read on'}</button>}</div>;
}

function Warnings({ tags }: { tags: Tag[] }) {
  const [shown, setShown] = useState(false);
  const spoilers = tags.filter((t) => t.spoiler);
  const list = shown ? tags : tags.filter((t) => !t.spoiler);
  return (
    <section className="warnings"><h2><ShieldAlert size={18} aria-hidden />Content warnings</h2>
      {tags.length ? <ul className="tags">{list.map((t) => <li key={t.name}>{t.name}</li>)}</ul> : <p className="muted">Hardcover readers haven’t added any for this book. That doesn’t mean there are none.</p>}
      {spoilers.length > 0 && !shown && <button className="quiet" onClick={() => setShown(true)}><EyeOff size={15} aria-hidden />Show {spoilers.length} that may spoil the story</button>}
    </section>
  );
}

function ReviewCard({ review }: { review: Review }) {
  const [reveal, setReveal] = useState(!review.spoilers);
  const [open, setOpen] = useState(false);
  const long = review.text.length > 420;
  return (
    <article className="review">
      <header>{review.avatar ? <img src={review.avatar} alt="" referrerPolicy="no-referrer" loading="lazy" /> : <span className="initial" aria-hidden>{review.by[0]}</span>}
        <div>{review.url ? <a href={review.url} target="_blank" rel="noreferrer">{review.by}</a> : <b>{review.by}</b>}{review.rating != null && <Stars value={review.rating} />}</div>
        {review.likes > 0 && <span className="likes" aria-label={`${review.likes} likes`}><Heart size={14} aria-hidden />{compact(review.likes)}</span>}
      </header>
      {reveal ? <><p className={long && !open ? 'clip' : ''}>{review.text}</p>{long && <button className="quiet" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Read on'}</button>}</>
        : <button className="quiet" onClick={() => setReveal(true)}><EyeOff size={15} aria-hidden />This review has spoilers. Show it</button>}
    </article>
  );
}

function Scores({ book }: { book: Book }) {
  const most = Math.max(1, ...book.distribution.map((d) => d.count));
  return (
    <div className="scores">
      <div><strong>{book.rating ? book.rating.toFixed(1) : '–'}</strong>{book.rating ? <Stars value={book.rating} /> : null}<small>{book.ratingsCount.toLocaleString()} ratings</small></div>
      <dl>{book.distribution.map((d) => <div key={d.stars}><dt>{d.stars}<span className="sr"> stars</span></dt><dd><i style={{ width: `${(d.count / most) * 100}%` }} /><span className="sr">{d.count}</span></dd></div>)}</dl>
    </div>
  );
}

/** The reader's own shelf and rating on Hardcover, both changeable from here. */
function Mine({ book }: { book: Book }) {
  const save = useMutation({
    mutationFn: (wish: { shelf?: number; rating?: number | null }) => api<{ shelf: number; myRating: number | null }>(`/books/${book.id}/shelf`, 'POST', wish),
    onSuccess: (now) => { client.setQueryData<Book>(['book', book.id], (b) => b && { ...b, ...now }); return refreshBooks(); },
  });
  const [over, setOver] = useState<number | null>(null);
  const rating = save.isPending && save.variables.rating !== undefined ? save.variables.rating : book.myRating;
  const lit = over ?? rating ?? 0;
  return (
    <div className="mine">
      <label>Your shelf<select value={(save.isPending && save.variables.shelf) || book.shelf || ''} disabled={save.isPending} onChange={(e) => save.mutate({ shelf: Number(e.target.value) })}>
        {!book.shelf && <option value="" disabled>Not on a shelf</option>}{Object.entries(SHELVES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <div className="rate" role="group" aria-label={`Your rating${rating ? `: ${rating} stars` : ''}`} onPointerLeave={() => setOver(null)}><span>Your rating</span>
        <span className="rate-stars">{[1, 2, 3, 4, 5].map((n) => (
          <span key={n} className="rate-star"><Star size={24} aria-hidden /><i style={{ width: `${Math.max(0, Math.min(1, lit - n + 1)) * 100}%` }}><Star size={24} aria-hidden /></i>
            {[n - 0.5, n].map((v) => <button key={v} type="button" disabled={save.isPending} aria-pressed={rating === v} aria-label={`${v} stars`} onPointerEnter={(e) => { if (e.pointerType === 'mouse') setOver(v); }} onClick={() => { setOver(null); if (v !== rating) save.mutate({ rating: v }); }} />)}</span>))}</span>
        {rating ? <><b>{rating}</b><button type="button" className="quiet" disabled={save.isPending} onClick={() => save.mutate({ rating: null })}>Clear</button></> : null}</div>
      {!book.shelf && <small className="muted">Rating it also puts it on your Read shelf.</small>}
      {save.isError && <div className="mine-problem"><Problem error={save.error} />{/token can only read/.test(save.error.message) && <Link className="button second" to="/settings/libraries">Open Settings</Link>}</div>}
    </div>
  );
}

export function BookPage() {
  const id = Number(useParams().id);
  const detail = useQuery({ queryKey: ['book', id], queryFn: () => api<Book>(`/books/${id}`) });
  const reviews = useQuery({ queryKey: ['reviews', id], queryFn: () => api<{ items: Review[] }>(`/books/${id}/reviews`) });
  const similar = useQuery({ queryKey: ['similar', id], queryFn: () => api<{ items: ShelfCard[] }>(`/books/${id}/similar`) });
  const reload = useMutation({ mutationFn: () => api<Book>(`/books/${id}?fresh=1`), onSuccess: (d) => client.setQueryData(['book', id], d) });
  const early = detail.data?.redirect ? undefined : detail.data ?? glimpseOf(id);
  useEffect(() => tint(early?.color ?? null), [early?.color]);
  if (detail.isError) return <Problem error={detail.error} retry={() => void detail.refetch()} />;
  if (!detail.data) return !early ? <Spinner label="Opening the book" /> : (
    <div className="book">{early.cover && <img className="glow" src={early.cover} alt="" referrerPolicy="no-referrer" />}
      <div className="book-top"><div className="book-cover"><Cover key={id} book={early} eager /></div><div className="book-main"><h1>{early.title}</h1><p className="by">{early.authors.join(', ')}</p><Spinner label="Opening the book" /></div></div></div>);
  const book = detail.data;
  if (book.redirect) return <Navigate to={`/book/${book.redirect}`} replace />;
  const facts = [
    book.releaseDate ? (isFuture(book) ? `Out ${longDate(book.releaseDate)}` : longDate(book.releaseDate)) : book.year,
    book.pages && `${book.pages} pages`, book.audioSeconds && `${Math.floor(book.audioSeconds / 3600)} h ${Math.round((book.audioSeconds % 3600) / 60)} min audio`,
  ].filter(Boolean);
  return (
    <div className="book">
      <title>{`${book.title} · Readlyst`}</title>
      {book.cover && <img className="glow" src={book.cover} alt="" referrerPolicy="no-referrer" />}
      <div className="book-top">
        <div className="book-cover"><Cover key={id} book={book} eager /></div>
        <div className="book-main">
          {book.allSeries.length > 0 && <p className="in-series">{book.allSeries.slice(0, 3).map((s) => <Link key={s.id} to={`/series/${s.id}`}>{s.name}{s.position != null && ` #${s.position}`}</Link>)}</p>}
          <h1>{book.title}</h1>
          {book.subtitle && <p className="subtitle">{book.subtitle}</p>}
          <p className="by">{book.authors.join(', ')}</p>
          <div className="facts">{book.rating ? <span className="big-rating"><Stars value={book.rating} /><b>{book.rating.toFixed(1)}</b></span> : null}{facts.map((f) => <span key={String(f)}>{f}</span>)}{book.owned && <MatchLink book={book} />}</div>
          <Ownership book={book}>
            <a className="button hardcover" href={book.hardcoverUrl} target="_blank" rel="noreferrer"><ExternalLink size={16} aria-hidden />Hardcover</a>
            <button className="button reload" onClick={() => reload.mutate()} disabled={reload.isPending}><RefreshCw size={16} className={reload.isPending ? 'spin' : ''} aria-hidden />Refresh Details</button>
          </Ownership>
          {reload.isError && <Problem error={reload.error} />}
          <Mine key={book.id} book={book} />
          {book.description ? <Description text={book.description} /> : <p className="muted">Hardcover has no description for this book yet.</p>}
        </div>
        <aside className="book-side" aria-label="Genres, moods and content warnings">
          {book.genres.length > 0 && <div><h2>Genres</h2><ul className="tags">{book.genres.map((t) => <li key={t.name}>{t.name}</li>)}</ul></div>}
          {book.moods.length > 0 && <div><h2>Moods</h2><ul className="tags soft">{book.moods.map((t) => <li key={t.name}>{t.name}</li>)}</ul></div>}
          <Warnings key={book.id} tags={book.warnings} />
        </aside>
      </div>
      <section><header className="section-head"><h2>Hardcover reviews</h2></header>
        <div className="reviews"><Scores book={book} />
          {reviews.isError ? <Problem error={reviews.error} /> : !reviews.data ? <Spinner label="Fetching popular reviews" /> : reviews.data.items.length ? <div className="review-list">{reviews.data.items.map((r) => <ReviewCard key={r.id} review={r} />)}</div> : <p className="muted">No written reviews yet.</p>}
        </div>
      </section>
      <section><header className="section-head"><h2>Similar books</h2></header>
        {similar.isError ? <Problem error={similar.error} /> : similar.data && !similar.data.items.length ? <p className="muted">Hardcover hasn’t found similar books yet.</p> : <Shelf label="Similar books">{similar.data ? similar.data.items.map((b) => <Tile key={b.id} book={b} />) : <TileSkeletons />}</Shelf>}
      </section>
    </div>
  );
}

export function OrbitBookPage() {
  const id = Number(useParams().id);
  const detail = useQuery({ queryKey: ['book', 'orbit', id], queryFn: () => api<OrbitOnly>(`/bookorbit/${id}`) });
  if (detail.isError) return <Problem error={detail.error} />;
  if (!detail.data) return <Spinner label="Opening the book" />;
  const book = detail.data;
  if (book.id) return <Navigate to={`/book/${book.id}`} replace />;
  return (
    <div className="book"><div className="book-top"><div className="book-cover"><Cover book={book} eager /></div>
      <div className="book-main"><h1>{book.title}</h1>{book.subtitle && <p className="subtitle">{book.subtitle}</p>}<p className="by">{book.authors.join(', ')}</p><Ownership book={book}><MatchLink book={book} /></Ownership>
        {book.description && <Description text={book.description} />}
        <p className="muted">Readlyst couldn’t match this one to Hardcover, so there are no reviews or similar books. Use “Find it on Hardcover” above to pick the right one.</p>
      </div>
      {book.genres.length > 0 && <aside className="book-side" aria-label="Genres"><div><h2>Genres</h2><ul className="tags">{book.genres.map((g) => <li key={g}>{g}</li>)}</ul></div></aside>}</div></div>
  );
}

export function SeriesPage() {
  const id = Number(useParams().id);
  const [asking, setAsking] = useState(false);
  const query = useQuery({ queryKey: ['series', id], queryFn: () => api<Series>(`/series/${id}`) });
  if (query.isError) return <Problem error={query.error} retry={() => void query.refetch()} />;
  if (!query.data) return <Spinner label="Opening the series" />;
  const s = query.data;
  const have = s.main.filter((b) => b.owned).length;
  const out = s.main.filter((b) => isOut(b));
  const coming = s.main.filter((b) => !isOut(b));
  const wanted = s.main.some((b) => missingKinds(b).length);
  const label = (b: ShelfCard) => [b.series?.position != null && `Book ${b.series.position}`, !isOut(b) && (b.releaseDate ? `coming ${longDate(b.releaseDate)}` : b.year ? `coming ${b.year}` : 'coming, no date yet')].filter(Boolean).join(', ');
  return (
    <>
      <header className="series-head"><h1>{s.name}</h1><p className="by">{s.author}</p>
        <p className="facts"><span>{s.main.length || s.primaryCount} books{s.completed ? ', complete' : ''}</span><span>{have} in BookOrbit</span><a className="quiet" href={s.hardcoverUrl} target="_blank" rel="noreferrer">See it on Hardcover<ExternalLink size={14} aria-hidden /></a></p>
        <div className="row head-actions">{wanted && <button className="button" onClick={() => setAsking(true)}><Plus size={17} aria-hidden />Request books</button>}<FollowButton series={s} /></div>
        {asking && <SeriesAsk series={{ name: s.name, out, coming }} onClose={() => setAsking(false)} />}
        {s.description && <Description text={s.description} />}</header>
      {s.main.length ? <div className="grid">{s.main.map((b) => <Tile key={b.id} book={b} note={label(b)} action />)}</div> : <Empty title="No numbered books listed" />}
      {s.extras.length > 0 && <section><header className="section-head"><h2>Novellas and collections</h2></header><div className="grid">{s.extras.map((b) => <Tile key={b.id} book={b} note={label(b) || 'Collection'} action />)}</div></section>}
    </>
  );
}
