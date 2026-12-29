import { useMutation, useQuery } from '@tanstack/react-query';
import { Bell, BellRing, CalendarClock, Check, Magnet, Plus, RefreshCw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, client, refreshBooks, type Kind, type ShelfCard, type State, type Tracker } from './api.ts';
import { bookLink, Cover, Dialog, Empty, FormatPicker, Formats, kindsOf, lacking, lastFormat, longDate, MagnetFields, Problem, requestBooks, Sent, Spinner, STATUS, type Links } from './parts.tsx';

type Tracked = Tracker['series'][number];
type Lens = Kind | '';

const has = (b: ShelfCard, lens: Lens) => (lens ? Boolean(b.owned?.kinds.includes(lens)) : Boolean(b.owned));
const asked = (b: ShelfCard, lens: Lens) => b.requests.find((r) => !lens || r.kind === lens);
const gaps = (s: Tracked, lens: Lens) => s.out.filter((b) => !has(b, lens) && !asked(b, lens));
const complete = (s: Tracked, lens: Lens) => s.out.every((b) => has(b, lens));

const VIEWS: { key: string; label: string; test: (s: Tracked, lens: Lens) => boolean; none: string }[] = [
  { key: 'all', label: 'All', test: () => true, none: 'None of your books belong to a series on Hardcover.' },
  { key: 'missing', label: 'Missing books', test: (s, l) => !complete(s, l), none: 'Nothing is missing from your series.' },
  { key: 'complete', label: 'Complete', test: complete, none: 'No complete series yet.' },
  { key: 'coming', label: 'Coming soon', test: (s) => s.coming.length > 0, none: 'No new books are announced in your series.' },
  { key: 'following', label: 'Following', test: (s) => Boolean(s.following), none: 'You aren’t following any series yet. Press Follow on one, and Readlyst requests its new books for you.' },
  { key: 'read', label: 'Read, not in BookOrbit', test: (s, l) => s.allRead && !complete(s, l), none: 'Every series you’ve finished on Hardcover is in BookOrbit.' },
];

export function TrackerPage() {
  const [params, setParams] = useSearchParams();
  const state = useQuery<State>({ queryKey: ['state'], enabled: false });
  const connected = state.data?.connected;
  const page = useQuery({ queryKey: ['tracker'], queryFn: () => api<Tracker>('/series-tracker'), enabled: Boolean(connected?.hardcover) });
  const refresh = useMutation({ mutationFn: () => api<Tracker>('/series-tracker?fresh=1'), onSuccess: (d) => client.setQueryData(['tracker'], d) });
  const [asking, setAsking] = useState<Tracked | null>(null);
  const [text, setText] = useState('');
  if (!connected?.hardcover) return <Empty title="Connect Hardcover to track series"><p>Hardcover knows which books each series has and when the next one is due.</p><Link className="button" to="/settings">Open Settings</Link></Empty>;
  const view = VIEWS.find((v) => v.key === params.get('show')) ?? VIEWS[0]!;
  const lens = (['ebook', 'audiobook'].includes(params.get('format') ?? '') ? params.get('format') : '') as Lens;
  const set = (key: string, value: string) => setParams((old) => { const next = new URLSearchParams(old); if (value) next.set(key, value); else next.delete(key); return next; }, { replace: true });
  const all = page.data?.series ?? [];
  const needle = text.trim().toLowerCase();
  const shown = all.filter((s) => view.test(s, lens) && (!needle || `${s.name} ${s.author}`.toLowerCase().includes(needle)));
  if (view.key === 'coming') shown.sort((a, b) => (a.coming[0]!.releaseDate ?? '9').localeCompare(b.coming[0]!.releaseDate ?? '9'));
  const unmatched = page.data?.unmatched ?? 0;
  return (
    <>
      <header className="page-head"><h1>Series</h1>
        <button className="quiet" onClick={() => refresh.mutate()} disabled={refresh.isPending}><RefreshCw size={15} className={refresh.isPending ? 'spin' : ''} aria-hidden />{refresh.isPending ? 'Checking Hardcover' : 'Check for new books'}</button>
      </header>
      <div className="filters">
        <div className="tabs" role="group" aria-label="Which series">{VIEWS.map((v) => <button key={v.key} aria-pressed={v === view} onClick={() => set('show', v.key === 'all' ? '' : v.key)}>{v.label}{page.data && <small>{all.filter((s) => v.test(s, lens)).length}</small>}</button>)}</div>
        <select aria-label="Count a book as mine when I have" value={lens} onChange={(e) => set('format', e.target.value)}><option value="">In any format</option><option value="ebook">As ebooks</option><option value="audiobook">As audiobooks</option></select>
        <input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search" aria-label="Search your series" />
      </div>
      {refresh.isError && <Problem error={refresh.error} />}
      {unmatched > 0 && <p className="muted small unmatched">{unmatched} BookOrbit {unmatched === 1 ? 'book has' : 'books have'} no Hardcover match, so {unmatched === 1 ? 'its' : 'their'} series can’t be tracked. <Link to="/library?source=bookorbit&unmatched=1">Match {unmatched === 1 ? 'it' : 'them'}</Link></p>}
      {page.isError ? <Problem error={page.error} retry={() => void page.refetch()} /> : !page.data ? <Spinner label="Checking your series on Hardcover" />
        : shown.length ? shown.map((s) => <Track key={s.id} series={s} lens={lens} onAsk={() => setAsking(s)} />) : <Empty title={needle ? 'No series match' : view.none} />}
      {asking && <SeriesAsk series={asking} lens={lens} onClose={() => setAsking(null)} />}
    </>
  );
}

const due = (b: ShelfCard) => (b.releaseDate ? `Coming\n${new Date(`${b.releaseDate}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}` : b.year ? `Coming\n${b.year}` : 'Coming\nNo date yet');

function Track({ series: s, lens, onAsk }: { series: Tracked; lens: Lens; onAsk: () => void }) {
  const missing = gaps(s, lens);
  const next = s.coming[0];
  const facts = [
    s.author, `${s.out.filter((b) => has(b, lens)).length} of ${s.out.length} in BookOrbit`, s.allRead && 'all read',
    next && (next.releaseDate ? `next out ${longDate(next.releaseDate)}` : 'more announced'),
  ].filter(Boolean);
  const mark = (b: ShelfCard, coming: boolean) => {
    const request = asked(b, lens);
    if (has(b, lens)) return { cls: '', note: '' };
    if (request) return { cls: 'asked', note: STATUS[request.status] };
    return coming ? { cls: 'soon', note: due(b) } : { cls: 'gone', note: lens && b.owned ? `No ${lens}` : 'Missing' };
  };
  const openings = [...missing, ...s.coming.filter((b) => !has(b, lens) && !asked(b, lens))];
  return (
    <article className="track">
      <header><div><h2><Link to={`/series/${s.id}`}>{s.name}</Link></h2><p>{facts.join(', ')}</p></div>
        <div className="track-actions"><FollowButton series={s} />
        {openings.length > 0 ? <button className={`button ${missing.length ? '' : 'second'}`} onClick={onAsk}><Plus size={17} aria-hidden />{missing.length ? `Request ${missing.length} missing` : 'Request upcoming'}</button>
          : complete(s, lens) && <span className="badge done"><Check size={13} aria-hidden />Complete</span>}</div>
      </header>
      <div className="strip" tabIndex={0} role="group" aria-label={`Books in ${s.name}`}>
        {[...s.out.map((b) => ({ b, ...mark(b, false) })), ...s.coming.map((b) => ({ b, ...mark(b, true) }))].map(({ b, cls, note }) => (
          <Link key={b.id} to={bookLink(b)} className={cls} title={b.title} aria-label={[b.title, `book ${b.series?.position}`, b.owned && `in BookOrbit as ${b.owned.formats.join(' and ')}`, note].filter(Boolean).join(', ').replace('\n', ' ')}><Cover book={b} /><b>{b.series?.position}</b>{note && <span className="state">{cls === 'soon' && <CalendarClock size={13} aria-hidden />}{note}</span>}{b.owned && <Formats formats={b.owned.formats} />}</Link>))}
      </div>
    </article>
  );
}

/** Opens the choice of formats that new books in a series are requested in. */
export function FollowButton({ series }: { series: { id: number; name: string; following: Kind[] | null } }) {
  const [open, setOpen] = useState(false);
  const on = series.following;
  return (
    <><button className={`button second ${on ? 'following' : ''}`} onClick={() => setOpen(true)} aria-label={on ? `Following ${series.name}` : `Follow ${series.name}`}>{on ? <BellRing size={16} aria-hidden /> : <Bell size={16} aria-hidden />}{on ? 'Following' : 'Follow'}</button>
      {open && <FollowDialog series={series} onClose={() => setOpen(false)} />}</>
  );
}

function FollowDialog({ series: { id, name, following }, onClose }: { series: { id: number; name: string; following: Kind[] | null }; onClose: () => void }) {
  const [format, setFormat] = useState<Kind | 'both'>(following ? (following.length > 1 ? 'both' : following[0]!) : lastFormat());
  const save = useMutation({ mutationFn: (kinds: Kind[]) => api(`/series/${id}/follow`, 'PUT', { kinds }), onSuccess: async () => { await refreshBooks(); onClose(); } });
  return (
    <Dialog title={`Follow ${name}`} onClose={onClose}>
      <h2>{following ? `Following ${name}` : `Follow ${name}?`}</h2>
      <p className="muted">When a new book in this series comes out, Readlyst requests it for you. Books that are already out aren’t requested.</p>
      <form className="series-ask" onSubmit={(e) => { e.preventDefault(); save.mutate(kindsOf(format)); }}>
        <FormatPicker value={format} onChange={setFormat} />
        {save.isError && <Problem error={save.error} />}
        <div className="row"><button className="button" disabled={save.isPending}>{save.isPending ? 'Saving…' : following ? 'Save' : 'Follow'}</button>
          {following && <button type="button" className="quiet" disabled={save.isPending} onClick={() => save.mutate([])}>Stop following</button>}</div>
      </form>
    </Dialog>
  );
}

/** Asks for several books of a series at once. Released ones you lack are ticked; upcoming ones are yours to add. */
export function SeriesAsk({ series, lens = '', list, onClose }: { series: Pick<Tracked, 'name' | 'out' | 'coming'>; lens?: Lens; /** Any books, not one series: nothing is ticked beforehand. */ list?: boolean; onClose: () => void }) {
  // Kept as it was when opened, so the list doesn't change under the reader's hands.
  const [{ name, out, coming }] = useState(series);
  const [links, setLinks] = useState<ReadonlyMap<number, Links>>(new Map());
  const [pack, setPack] = useState<Links | null>(null);
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const [format, setFormat] = useState<Kind | 'both'>(lens || lastFormat());
  const [changed, setChanged] = useState<ReadonlyMap<number, boolean>>(new Map());
  const kinds = kindsOf(format);
  const [text, setText] = useState('');
  const all = [...out, ...coming].filter((b) => lacking(b, kinds).length);
  const needle = text.trim().toLowerCase();
  const books = needle ? all.filter((b) => `${b.title} ${b.authors.join(' ')} ${b.series?.name ?? ''}`.toLowerCase().includes(needle)) : all;
  const picked = (b: ShelfCard) => changed.get(b.id!) ?? (!list && out.includes(b) && !has(b, lens));
  const chosen = all.filter(picked);
  /** A book's own link comes first, then the series one. Books that aren't out can't be in a torrent yet. */
  const linkFor = (b: ShelfCard, kind: Kind) => {
    const own = links.get(b.id!)?.[kind]?.trim();
    const shared = out.includes(b) && pack?.[kind]?.trim();
    return own ? { magnet: own } : shared ? { magnet: shared, pack: true } : { magnet: '' };
  };
  const send = useMutation({ mutationFn: () => requestBooks(chosen.flatMap((b) => lacking(b, kinds).map((kind) => ({ hardcoverId: b.id!, kind, ...linkFor(b, kind) })))), onSettled: refreshBooks });
  /** Opening a book's magnet boxes means wanting the book, so that ticks it too. */
  const toggle = (b: ShelfCard) => {
    const next = new Set(opened);
    if (!next.delete(b.id!)) { next.add(b.id!); setChanged(new Map(changed).set(b.id!, true)); }
    setOpened(next);
  };
  const every = books.length > 0 && books.every(picked);
  const note = (b: ShelfCard): ReactNode => [list && b.authors[0], coming.includes(b) && (b.releaseDate ? `out ${longDate(b.releaseDate)}` : 'no date yet'), b.owned && `you have the ${b.owned.kinds.join(' and ')}`].filter(Boolean).join(', ');
  return (
    <Dialog title={`Request ${name}`} onClose={onClose}>
      <h2>{name}</h2>
      {send.isSuccess ? <Sent result={send.data} onClose={onClose} /> : (
        <form className="series-ask" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
          <FormatPicker value={format} onChange={setFormat} />
          {all.length ? <div>
            {list && all.length > 12 && <label className="field"><span className="sr">Search this list</span><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search this list" /></label>}
            <div className="pick-tools"><button type="button" className="quiet" onClick={() => setChanged(new Map([...changed, ...books.map((b) => [b.id!, !every] as const)]))}>{every ? 'Clear all' : `Select all${list ? ` ${books.length}` : ''}`}</button>
              {!list && <button type="button" className="quiet" aria-expanded={pack !== null} onClick={() => setPack(pack ? null : {})}><Magnet size={15} aria-hidden />{pack ? 'Remove series magnet' : 'One magnet for the series'}</button>}</div>
            {pack && <div className="pack"><MagnetFields kinds={kinds} links={pack} onChange={setPack} />
              <p className="muted small">Used for every ticked book that’s already out. Readlyst picks out each book’s files and asks you if it isn’t sure.</p></div>}
            <ul className="pick-list">{books.map((b) => (
              <li key={b.id}><label><input type="checkbox" checked={picked(b)} onChange={(e) => setChanged(new Map(changed).set(b.id!, e.target.checked))} /><span>{list ? '' : `${b.series?.position}. `}{b.title}{note(b) && <small>{note(b)}</small>}</span></label>
                <button type="button" className={`icon ${lacking(b, kinds).some((k) => links.get(b.id!)?.[k]?.trim()) ? 'filled' : ''}`} title="Use a magnet link" aria-label={`Use a magnet link for ${b.title}`} aria-expanded={opened.has(b.id!)} onClick={() => toggle(b)}><Magnet size={16} aria-hidden /></button>
                {opened.has(b.id!) && <MagnetFields kinds={lacking(b, kinds)} links={links.get(b.id!) ?? {}} empty={pack ? 'Empty: use the series magnet' : undefined} onChange={(l) => setLinks(new Map(links).set(b.id!, l))} />}</li>))}
            </ul></div> : <p className="muted">You already have or requested every book in this format.</p>}
          {chosen.some((b) => coming.includes(b)) && <p className="muted small">Readlyst checks your sources every day for books that aren’t out yet.</p>}
          {send.isError && <Problem error={send.error} />}
          <button className="button" disabled={!chosen.length || send.isPending}>{send.isPending ? 'Sending…' : `Request ${chosen.length} ${chosen.length === 1 ? 'book' : 'books'}${format === 'both' ? ' in both formats' : ''}`}</button>
        </form>
      )}
    </Dialog>
  );
}
