import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, BookOpen, Check, Clock3, Download, Headphones, Images, LoaderCircle, Magnet, Plus, Star, TriangleAlert, X } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { tint } from './motion.ts';
import { Link } from 'react-router';
import { api, refreshBooks, type Ask, type Asked, type Kind, type RequestStatus, type ShelfCard, type State } from './api.ts';

export const SHELVES: Record<number, string> = { 1: 'Want to read', 2: 'Reading', 3: 'Read', 4: 'Paused', 5: 'Did not finish' };
const AUDIO = ['m4b', 'mp3', 'm4a', 'opus', 'ogg', 'flac'];
const COMIC = ['cbz', 'cbr', 'cb7', 'cbt'];
export const STATUS: Record<RequestStatus, string> = {
  searching: 'Searching', choose: 'Pick a release', not_found: 'Not found yet', downloading: 'Downloading', pick_files: 'Pick the files',
  importing: 'Copying', docked: 'Ready to import', missing: 'Not in BookOrbit', done: 'Completed', failed: 'Stopped',
};

export const bookLink = (book: ShelfCard) => (book.id ? `/book/${book.id}` : `/bookorbit/${book.owned?.id}`);
export const compact = (n: number) => Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
export const longDate = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
export const isFuture = (book: ShelfCard) => Boolean(book.releaseDate && book.releaseDate > new Date().toISOString().slice(0, 10));
export const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);

export function Cover({ book, eager }: { book: Pick<ShelfCard, 'cover' | 'title' | 'authors' | 'color'>; eager?: boolean }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [book.cover]);
  if (book.cover && !broken) {
    return <img className="cover" src={book.cover} alt="" loading={eager ? 'eager' : 'lazy'} decoding="async" referrerPolicy="no-referrer" onError={() => setBroken(true)} style={{ backgroundColor: book.color ?? undefined }} />;
  }
  return <div className="cover cover-blank" aria-hidden><b>{book.title}</b><span>{book.authors[0]}</span></div>;
}

const glimpses = new Map<number, ShelfCard>();
/** A book's page shows what its cover already told, instead of nothing, until the rest is there. */
export const glimpseOf = (id: number) => glimpses.get(id);

/** For links to a book's page: the cover that was pressed becomes the one on that page. */
export const opening = (book: ShelfCard) => ({
  onClick: (e: { currentTarget: HTMLElement }) => {
    if (book.id) glimpses.set(book.id, book);
    document.querySelectorAll<HTMLElement>('.book-cover .cover').forEach((c) => { c.style.viewTransitionName = 'none'; });
    const cover = e.currentTarget.closest('.tile, .hero, .list-row, .strip a')?.querySelector<HTMLElement>('.cover');
    if (cover) { cover.style.viewTransitionName = 'cover'; setTimeout(() => { cover.style.viewTransitionName = ''; }, 900); }
  },
});

/** Leans a cover towards the pointer, with light moving over it, and lets its colour into the page. */
export const lean = (color: string | null) => ({
  onPointerEnter: (e: PointerEvent<HTMLElement>) => { if (e.pointerType === 'mouse') tint(color); },
  onPointerMove: (e: PointerEvent<HTMLElement>) => {
    if (e.pointerType !== 'mouse') return;
    const box = e.currentTarget.getBoundingClientRect();
    const [x, y] = [(e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height];
    const s = e.currentTarget.style;
    s.setProperty('--x', x.toFixed(3)); s.setProperty('--y', Math.min(1, y).toFixed(3));
  },
  onPointerLeave: (e: PointerEvent<HTMLElement>) => { e.currentTarget.style.removeProperty('--x'); e.currentTarget.style.removeProperty('--y'); },
});

export function Formats({ formats }: { formats: string[] }) {
  return (
    <span className="formats">
      {formats.map((f) => {
        const kind = AUDIO.includes(f) ? 'audio' : COMIC.includes(f) ? 'comic' : 'ebook';
        const Icon = kind === 'audio' ? Headphones : kind === 'comic' ? Images : BookOpen;
        return <span key={f} className={`format ${kind}`} title={kind === 'audio' ? 'Audiobook' : kind === 'comic' ? 'Comic' : 'Ebook'}><Icon size={12} aria-hidden />{f.toUpperCase()}</span>;
      })}
    </span>
  );
}

export function Rating({ value, count }: { value: number | null; count?: number }) {
  if (value == null || value === 0) return null;
  return <span className="rating" aria-label={`${value.toFixed(1)} out of 5 stars`}><Star size={13} aria-hidden />{value.toFixed(1)}{count ? <small>{compact(count)}</small> : null}</span>;
}

export function Stars({ value }: { value: number }) {
  return <span className="stars" role="img" aria-label={`${value} out of 5 stars`}><i style={{ width: `${(value / 5) * 100}%` }}>★★★★★</i>★★★★★</span>;
}

export function RequestBadge({ request }: { request: ShelfCard['requests'][number] }) {
  const Icon = ['failed', 'missing'].includes(request.status) ? TriangleAlert : request.status === 'docked' ? Check : request.status === 'not_found' ? Clock3 : Download;
  return <Link to={`/requests/${request.id}`} className={`badge ${request.status}`}><Icon size={13} aria-hidden />{STATUS[request.status]}</Link>;
}

export const missingKinds = (book: Pick<ShelfCard, 'owned' | 'requests'>): Kind[] =>
  (['ebook', 'audiobook'] as const).filter((k) => !book.owned?.kinds.includes(k) && !book.requests.some((r) => r.kind === k));

export function Tile({ book, note, action, eager, want }: { book: ShelfCard; note?: ReactNode; action?: boolean; eager?: boolean; /** The version to offer when only the other one is there. */ want?: Kind }) {
  const ask = useAsk();
  const asked = want && book.requests.find((r) => r.kind === want);
  return (
    <article className="tile">
      <Link to={bookLink(book)} className="tile-link" {...opening(book)}>
        <div className="tile-cover" style={{ '--tone': book.color ?? undefined } as CSSProperties} {...lean(book.color)}><Cover book={book} eager={eager} /></div>
        <h3>{book.title}</h3>
        <p>{book.authors.slice(0, 2).join(', ') || 'Unknown author'}</p>
      </Link>
      {note && <p className="note">{note}</p>}
      <div className="tile-foot">
        {book.owned ? <Formats formats={book.owned.formats} /> : book.requests[0] ? <RequestBadge request={book.requests[0]} /> : action && book.id ? (
          <button className="add" onClick={() => ask(book)}><Plus size={15} aria-hidden />Add to Library</button>
        ) : <Rating value={book.rating} />}
        {want && book.owned && (asked ? <RequestBadge request={asked} /> : book.id ? <button className="add" onClick={() => ask(book, want)}><Plus size={15} aria-hidden />Add {want}</button> : <Link className="add" to={bookLink(book)}>Match to Hardcover</Link>)}
      </div>
    </article>
  );
}

export function Shelf({ children, label }: { children: ReactNode; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [ends, setEnds] = useState({ start: true, end: true });
  const measure = () => {
    const el = ref.current;
    if (el) setEnds({ start: el.scrollLeft < 8, end: el.scrollLeft + el.clientWidth > el.scrollWidth - 8 });
  };
  useEffect(() => {
    measure();
    const watch = new ResizeObserver(measure);
    if (ref.current) watch.observe(ref.current);
    return () => watch.disconnect();
  }, [children]);
  const move = (dir: number) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.85, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  return (
    <div className="shelf-wrap">
      <div className="shelf" ref={ref} onScroll={measure} role="group" aria-label={label} tabIndex={0}>{children}</div>
      {!ends.start && <button className="nudge left" onClick={() => move(-1)} aria-label={`Scroll ${label} back`}><ArrowLeft size={18} /></button>}
      {!ends.end && <button className="nudge right" onClick={() => move(1)} aria-label={`Scroll ${label} on`}><ArrowRight size={18} /></button>}
    </div>
  );
}

export const Spinner = ({ label }: { label: string }) => <div className="spinner" role="status"><LoaderCircle size={20} aria-hidden />{label}</div>;
export const Problem = ({ error, retry }: { error: unknown; retry?: () => void }) => (
  <div className="problem" role="alert"><TriangleAlert size={18} aria-hidden /><span>{error instanceof Error ? error.message : String(error)}</span>{retry && <button className="quiet" onClick={retry}>Try again</button>}</div>
);
export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => <div className="empty"><h2>{title}</h2>{children}</div>;
export const TileSkeletons = ({ n = 8 }: { n?: number }) => <>{Array.from({ length: n }, (_, i) => <div key={i} className="tile skeleton" aria-hidden><div className="tile-cover"><div className="cover" /></div><h3 /><p /></div>)}</>;

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => { if (e.target === ref.current) ref.current.close(); }} aria-label={title}>
      <div className="dialog-body"><button className="icon close" onClick={() => ref.current?.close()} aria-label="Close"><X size={18} /></button>{children}</div>
    </dialog>
  );
}

// ---- asking for a book, from anywhere ----

const AskContext = createContext<(book: ShelfCard, kind?: Kind) => void>(() => undefined);
export const useAsk = () => useContext(AskContext);

export function AskProvider({ children }: { children: ReactNode }) {
  const [asked, setAsked] = useState<{ book: ShelfCard; kind?: Kind } | null>(null);
  return (
    <AskContext.Provider value={(book, kind) => setAsked({ book, kind })}>
      {children}
      {asked && <AskDialog key={asked.book.id} {...asked} onClose={() => setAsked(null)} />}
    </AskContext.Provider>
  );
}

/** What a magnet link can still bring in: anything not yet downloaded, even when it is already asked for. */
export const magnetKinds = (book: Pick<ShelfCard, 'owned' | 'requests'>): Kind[] =>
  (['ebook', 'audiobook'] as const).filter((k) => !book.owned?.kinds.includes(k) && !book.requests.some((r) => r.kind === k && ['importing', 'docked'].includes(r.status)));

/** The box for a magnet link, or where to connect qBittorrent when there is nothing to send it to. */
export function MagnetField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const state = useQuery<State>({ queryKey: ['state'], enabled: false });
  if (state.data?.connected && !state.data.connected.qbittorrent) return <p className="muted">Magnet links go to qBittorrent. <Link to="/settings/downloads" onClick={(e) => e.currentTarget.closest('dialog')?.close()}>Connect it in Settings</Link> first.</p>;
  return <label className="field magnet">Magnet link<input value={value} onChange={(e) => onChange(e.target.value)} placeholder="magnet:?xt=urn:btih:…" autoComplete="off" spellCheck={false} autoFocus /></label>;
}

export type Links = Partial<Record<Kind, string>>;

/** A magnet box for each format. With several, any left empty is searched for as usual. */
export function MagnetFields({ kinds, links, onChange, empty = 'Empty: search for it' }: { kinds: Kind[]; links: Links; onChange: (links: Links) => void; empty?: string }) {
  const state = useQuery<State>({ queryKey: ['state'], enabled: false });
  if (kinds.length < 2 || (state.data?.connected && !state.data.connected.qbittorrent)) return <MagnetField value={links[kinds[0]!] ?? ''} onChange={(v) => onChange({ ...links, [kinds[0]!]: v })} />;
  return (
    <div className="magnets">
      {kinds.map((k, i) => <label key={k} className="field"><span>{k === 'ebook' ? <BookOpen size={16} className="is-ebook" aria-hidden /> : <Headphones size={16} className="is-audio" aria-hidden />}{k === 'ebook' ? 'Ebook' : 'Audiobook'} magnet link</span>
        <input value={links[k] ?? ''} onChange={(e) => onChange({ ...links, [k]: e.target.value })} placeholder={empty} autoComplete="off" spellCheck={false} autoFocus={i === 0} /></label>)}
      <p className="muted small">If one torrent has both, paste its link in both boxes.</p>
    </div>
  );
}

export const lacking = (book: ShelfCard, kinds: Kind[]) => missingKinds(book).filter((k) => kinds.includes(k));

type Format = Kind | 'both';
export const kindsOf = (format: Format): Kind[] => (format === 'both' ? ['ebook', 'audiobook'] : [format]);
/** The format picked last time is offered first next time. */
export const lastFormat = (): Format => { const f = localStorage.getItem('format'); return f === 'audiobook' || f === 'both' ? f : 'ebook'; };

export function FormatPicker({ value, onChange, blocked }: { value: Format; onChange: (f: Format) => void; blocked?: (f: Format) => string | false }) {
  return (
    <fieldset className="kinds"><legend>Which format?</legend>
      {(['ebook', 'audiobook', 'both'] as const).map((f) => {
        const why = blocked?.(f);
        return (
          <label key={f}>
            <input type="radio" name="format" checked={value === f} disabled={Boolean(why)} onChange={() => { localStorage.setItem('format', f); onChange(f); }} />
            <span className="kind-icons">{f !== 'audiobook' && <BookOpen size={20} className="is-ebook" aria-hidden />}{f !== 'ebook' && <Headphones size={20} className="is-audio" aria-hidden />}</span>
            <b>{f === 'ebook' ? 'Ebook' : f === 'audiobook' ? 'Audiobook' : 'Both'}</b>{why && <small>{why}</small>}
          </label>
        );
      })}
    </fieldset>
  );
}

export const requestBooks = (items: Ask[]) => api<Asked>('/requests/bulk', 'POST', { items });

function AskDialog({ book, kind, onClose }: { book: ShelfCard; kind?: Kind; onClose: () => void }) {
  // Fixed when the dialog opens, so sending a request doesn't rearrange it.
  const [searchable] = useState(() => missingKinds(book));
  const [linkable] = useState(() => magnetKinds(book));
  const [byLink, setByLink] = useState(!searchable.length);
  const [links, setLinks] = useState<Links>({});
  const open = byLink ? linkable : searchable;
  const blocked = (f: Format) => {
    const gone = kindsOf(f).find((k) => !open.includes(k));
    return gone ? (f === 'both' ? `Has the ${gone}` : book.owned?.kinds.includes(gone) ? 'In BookOrbit' : byLink ? 'Downloaded' : 'Requested') : false;
  };
  const [wanted, setWanted] = useState<Format>(kind ?? lastFormat());
  const format = [wanted, 'ebook' as const, 'audiobook' as const].find((f) => !blocked(f)) ?? 'ebook';
  const send = useMutation({
    mutationFn: () => requestBooks(kindsOf(format).map((kind) => ({ hardcoverId: book.id!, kind, magnet: (byLink && links[kind]) || '' }))),
    onSettled: refreshBooks,
  });
  return (
    <Dialog title={`Add ${book.title}`} onClose={onClose}>
      <div className="ask">
        <Cover book={book} />
        <div>
          <h2>{book.title}</h2>
          <p className="muted">{book.authors.join(', ')}</p>
          {send.isSuccess ? <Sent result={send.data} onClose={onClose} /> : (
            <form onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
              {searchable.length > 0 && linkable.length > 0 && <div className="tabs" role="group" aria-label="How to get it">
                <button type="button" aria-pressed={!byLink} onClick={() => { setByLink(false); send.reset(); }}>Search for it</button><button type="button" aria-pressed={byLink} onClick={() => { setByLink(true); send.reset(); }}><Magnet size={15} aria-hidden />Magnet link</button></div>}
              <FormatPicker value={format} onChange={setWanted} blocked={blocked} />
              {byLink && <MagnetFields kinds={kindsOf(format)} links={links} onChange={setLinks} />}
              {!byLink && isFuture(book) && <p className="muted">Out {longDate(book.releaseDate!)}. Readlyst checks your sources every day until it appears.</p>}
              {send.isError && <Problem error={send.error} />}
              <button className="button" disabled={!open.length || send.isPending || (byLink && !kindsOf(format).some((k) => links[k]?.trim()))}>{send.isPending ? 'Sending…' : byLink && format !== 'both' ? 'Send to qBittorrent' : 'Add to Library'}</button>
            </form>
          )}
        </div>
      </div>
    </Dialog>
  );
}

const plural = (n: number) => `${n} ${n === 1 ? 'request' : 'requests'}`;

export function Sent({ result: { ids, searching, linked, failed }, onClose }: { result: Asked; onClose: () => void }) {
  const n = ids.length;
  const said = !n ? 'Nothing to request: it’s all in BookOrbit already.'
    : linked && searching ? `${plural(n)} made: ${linked} sent to qBittorrent, ${searching} being searched for.`
    : linked ? `${n === 1 ? 'Sent' : `${plural(n)} sent`} to qBittorrent.`
    : `${n === 1 ? 'Requested' : `${plural(n)} made`}. Readlyst is searching your sources.`;
  return (
    <>
      <p className="sent" role="status"><Check size={18} aria-hidden />{said}</p>
      {failed.map((f) => <Problem key={`${f.title}${f.kind}`} error={`${f.title}, ${f.kind}: ${f.message}`} />)}
      <div className="row">{n > 0 && <Link className="button" to={n === 1 ? `/requests/${ids[0]}` : '/requests'} onClick={onClose}>{n === 1 ? 'View Request' : 'View Requests'}</Link>}<button className="quiet" onClick={onClose}>Close</button></div>
    </>
  );
}
