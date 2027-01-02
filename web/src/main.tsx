import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/figtree';
import './style.css';
import './theme.ts';
import { QueryClientProvider, useMutation, useQuery } from '@tanstack/react-query';
import { ChevronLeft, Compass, Inbox, LibraryBig, ListChecks, ListOrdered, Search, Settings2 } from 'lucide-react';
import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router';
import { api, client, type RequestItem, type State } from './api.ts';
import { BookPage, OrbitBookPage, SeriesPage } from './Book.tsx';
import { DiscoverPage } from './Discover.tsx';
import { LibraryPage, SearchPage } from './Library.tsx';
import { ListPage, ListsPage } from './Lists.tsx';
import { GenresPage } from './Genres.tsx';
import { MakerPage } from './Maker.tsx';
import { useGlide } from './motion.ts';
import { AskProvider, Empty, Problem, Spinner } from './parts.tsx';
import { RequestPage, RequestsPage, needsReader } from './Requests.tsx';
import { TrackerPage } from './Tracker.tsx';
import { SettingsPage } from './Settings.tsx';
import { WelcomePage } from './Welcome.tsx';

function Mark() {
  return <svg viewBox="0 0 38 36" width="26" height="25" aria-hidden><path d="M0 0h8v36H0z" fill="#ff8f6b" /><path d="M11 6h7v30h-7z" fill="#74d4cf" /><path d="m21.6 5.7 7.7-2.1 8 30-7.7 2z" fill="#f0c35e" /></svg>;
}

function SearchBox() {
  const [params] = useSearchParams();
  const { pathname } = useLocation();
  const go = useNavigate();
  const given = pathname === '/search' ? params.get('q') ?? '' : '';
  const [text, setText] = useState(given);
  useEffect(() => setText(given), [given]);
  return (
    <form className="search" role="search" onSubmit={(e) => { e.preventDefault(); if (text.trim().length > 1) go(`/search?q=${encodeURIComponent(text.trim())}`); }}>
      <Search size={17} aria-hidden /><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Find any book on Hardcover" aria-label="Find any book on Hardcover" />
    </form>
  );
}

const TOP = ['/', '/library', '/series', '/lists', '/requests'];

/** A Home Screen app has no browser buttons, so pages below the main ones get their own way back. */
function Leave() {
  const { pathname, key } = useLocation();
  const go = useNavigate();
  if (TOP.includes(pathname) || pathname.startsWith('/settings')) return null;
  return <button className="icon leave" aria-label="Back" onClick={() => (key === 'default' ? go('/') : go(-1))}><ChevronLeft size={24} aria-hidden /></button>;
}

function Shell() {
  const { pathname } = useLocation();
  const nav = useRef<HTMLElement>(null);
  const glide = useGlide();
  useLayoutEffect(() => { scrollTo({ top: 0, behavior: 'instant' }); }, [pathname]);
  // The marker slides from one page's name to the next.
  useLayoutEffect(() => {
    const place = () => {
      const on = nav.current?.querySelector<HTMLElement>('a.active');
      nav.current?.style.setProperty('--at', on ? `${on.offsetLeft}px` : '0px');
      nav.current?.style.setProperty('--wide', on ? `${on.offsetWidth}px` : '0px');
    };
    place();
    const watch = new ResizeObserver(place);
    if (nav.current) for (const el of [nav.current, ...nav.current.children]) watch.observe(el);
    return () => watch.disconnect();
  }, [pathname]);
  const requests = useQuery({ queryKey: ['requests'], queryFn: () => api<{ items: RequestItem[] }>('/requests'), refetchInterval: 15_000 });
  const update = useQuery<State>({ queryKey: ['state'], enabled: false }).data?.update;
  const waiting = new Set(requests.data?.items.filter(needsReader).map((r) => r.hardcoverId)).size;
  return (
    <div className="app" onClickCapture={glide}>
      <div className="ambient" aria-hidden />
      <a className="skip" href="#main">Skip to content</a>
      <header className="bar">
        <Leave /><Link to="/" className="brand" aria-label="Readlyst"><Mark /><span>Readlyst</span></Link>
        <nav aria-label="Main" ref={nav}>
          <NavLink to="/" end><Compass size={19} aria-hidden /><span>Discover</span></NavLink>
          <NavLink to="/library"><LibraryBig size={19} aria-hidden /><span>Library</span></NavLink>
          <NavLink to="/series"><ListChecks size={19} aria-hidden /><span>Series</span></NavLink>
          <NavLink to="/lists"><ListOrdered size={19} aria-hidden /><span>Lists</span></NavLink>
          <NavLink to="/requests"><Inbox size={19} aria-hidden /><span>Requests</span>{waiting > 0 && <em aria-label={`${waiting} need you`}>{waiting}</em>}</NavLink>
          <NavLink to="/settings" className={({ isActive }) => `to-settings ${isActive ? 'active' : ''}`}><Settings2 size={19} aria-hidden /><span>Settings</span>{update && <em className="dot" aria-label={`Readlyst ${update} is available`} />}</NavLink>
        </nav>
        <SearchBox />
        <NavLink to="/settings" className={({ isActive }) => `icon gear ${isActive ? 'active' : ''}`} aria-label={update ? `Settings. Readlyst ${update} is available` : 'Settings'}><Settings2 size={22} aria-hidden />{update && <em aria-hidden />}</NavLink>
      </header>
      <main id="main">
        <Routes>
          <Route path="/" element={<DiscoverPage />} />
          <Route path="/library" element={<LibraryPage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/book/:id" element={<BookPage />} />
          <Route path="/bookorbit/:id" element={<OrbitBookPage />} />
          <Route path="/series" element={<TrackerPage />} />
          <Route path="/series/:id" element={<SeriesPage />} />
          <Route path="/lists" element={<ListsPage />} />
          <Route path="/lists/:id" element={<ListPage />} />
          <Route path="/genres" element={<GenresPage />} />
          <Route path="/m4b" element={<MakerPage />} />
          <Route path="/requests" element={<RequestsPage />} />
          <Route path="/requests/:id" element={<RequestPage />} />
          <Route path="/settings/:section?" element={<SettingsPage />} />
          <Route path="*" element={<Empty title="There’s nothing on this page"><Link className="button" to="/">Go to Discover</Link></Empty>} />
        </Routes>
      </main>
    </div>
  );
}

function Door({ setUp }: { setUp: boolean }) {
  const enter = useMutation({
    mutationFn: (form: FormData) => api(setUp ? '/login' : '/setup', 'POST', Object.fromEntries(form)),
    onSuccess: () => { if (!setUp) history.replaceState(null, '', '/'); return client.invalidateQueries(); },
  });
  return (
    <main className="door">
      <form onSubmit={(e) => { e.preventDefault(); enter.mutate(new FormData(e.currentTarget)); }}>
        <div className="brand"><Mark />Readlyst</div>
        <h1>{setUp ? 'Welcome back' : 'Set up Readlyst'}</h1>
        {!setUp && <p className="muted">Create the login for this server. Next, a few short steps connect Hardcover, BookOrbit and your downloads.</p>}
        <label>Username<input name="username" autoComplete="username" required autoFocus /></label>
        <label>Password<input name="password" type="password" autoComplete={setUp ? 'current-password' : 'new-password'} minLength={setUp ? undefined : 8} required /></label>
        {!setUp && <small className="muted">At least 8 characters.</small>}
        {!setUp && <label>Setup code<input name="code" autoComplete="off" required /></label>}
        {!setUp && <small className="muted">It’s in Readlyst’s log. To see it, run <code>docker compose logs readlyst</code>.</small>}
        {enter.isError && <Problem error={enter.error} />}
        <button className="button" disabled={enter.isPending}>{setUp ? 'Sign in' : 'Create login'}</button>
      </form>
    </main>
  );
}

function Gate() {
  const state = useQuery({ queryKey: ['state'], queryFn: () => api<State>('/state'), refetchInterval: (q) => (q.state.data?.sync?.running ? 2000 : 60_000) });
  const syncedAt = state.data?.sync?.at;
  useEffect(() => { if (syncedAt) void client.invalidateQueries({ predicate: (q) => ['library', 'discover', 'book', 'series', 'tracker', 'lists'].includes(String(q.queryKey[0])) }); }, [syncedAt]);
  if (state.isPending) return <main className="door"><Spinner label="Opening Readlyst" /></main>;
  if (!state.data) return <main className="door"><Problem error={state.error} retry={() => void state.refetch()} /></main>;
  if (!state.data.signedIn) return <Door setUp={state.data.setUp} />;
  return (
    <BrowserRouter><Routes>
      <Route path="/welcome" element={<WelcomePage connected={state.data.connected} />} />
      <Route path="*" element={state.data.welcome ? <WelcomePage connected={state.data.connected} /> : <AskProvider><Shell /></AskProvider>} />
    </Routes></BrowserRouter>);
}

createRoot(document.getElementById('root')!).render(<StrictMode><QueryClientProvider client={client}><Gate /></QueryClientProvider></StrictMode>);
