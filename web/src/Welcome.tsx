import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, PartyPopper } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { api, client, type SettingsPage as Page, type State } from './api.ts';
import { Problem, Spinner } from './parts.tsx';
import { Checks, useServices, type Group } from './Settings.tsx';

type Connected = NonNullable<State['connected']>;
interface Step { key: string; name: string; group?: keyof Connected & Group; title: string; why: ReactNode; without?: string }

const STEPS: Step[] = [
  { key: 'hardcover', name: 'Hardcover', group: 'hardcover', title: 'Where the books come from', why: 'Hardcover is a free site for readers. Readlyst gets every cover, description, series and suggestion from it, so this is the one connection it can’t do without.', without: 'Without Hardcover, Readlyst has no books to show. You can add it later in Settings.' },
  { key: 'bookorbit', name: 'BookOrbit', group: 'bookorbit', title: 'What you already have', why: 'Readlyst looks in your BookOrbit library to show which books you have and in which formats, so it never requests one twice.', without: 'Readlyst won’t know which books you own. New ones still go to the Book Dock folder.' },
  { key: 'prowlarr', name: 'Prowlarr', group: 'prowlarr', title: 'Where to look for books', why: 'When you request a book, Readlyst asks the indexers you’ve set up in Prowlarr.', without: 'You can still use source plugins, under Settings > Sources, or your own magnet links.' },
  { key: 'qbittorrent', name: 'qBittorrent', group: 'qbittorrent', title: 'How they get here', why: 'Readlyst follows each download and hands the finished book to BookOrbit. Torrents are copied, never moved, so they keep seeding.', without: 'Prowlarr can still use its own download client, but there’s no live progress and magnet links won’t work.' },
  { key: 'checks', name: 'Check', title: 'Check that it all fits together', why: 'This tries every connection, and both folders from your .env file. A wrong folder is the most common reason a finished book never arrives.' },
];

/** The first-run steps. Each one saves by itself, so leaving halfway loses nothing. */
export function WelcomePage({ connected }: { connected?: Connected }) {
  const page = useQuery({ queryKey: ['settings'], queryFn: () => api<Page>('/settings'), staleTime: Infinity });
  if (page.isError) return <main className="door"><Problem error={page.error} retry={() => void page.refetch()} /></main>;
  if (!page.data || !connected) return <main className="door"><Spinner label="Opening the setup" /></main>;
  return <Steps page={page.data} connected={connected} />;
}

function Steps({ page, connected }: { page: Page; connected: Connected }) {
  const go = useNavigate();
  const [at, setAt] = useState(() => Math.max(0, STEPS.findIndex((s) => !s.group || !connected[s.group])));
  // What the last test said wins over what is merely filled in.
  const [tested, setTested] = useState<Partial<Record<Group, boolean>>>({});
  const { cards } = useServices(page, (group, ok) => setTested((t) => ({ ...t, [group]: ok })));
  const finish = useMutation({
    mutationFn: () => api('/welcome/done', 'POST', {}),
    onSuccess: async () => { client.setQueryData<State>(['state'], (s) => s && { ...s, welcome: false }); await client.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'settings' }); go('/'); },
  });
  const step = STEPS[at]!;
  const done = (s: Step) => Boolean(s.group && (tested[s.group] ?? connected[s.group]));
  const move = (to: number) => { setAt(to); scrollTo(0, 0); };
  const last = at === STEPS.length - 1;
  return (
    <main className="welcome">
      <header className="page-head"><h1>Set up Readlyst</h1><button className="quiet" disabled={finish.isPending} onClick={() => finish.mutate()}>{last ? '' : 'Finish later'}</button></header>
      <ol className="steps">{STEPS.map((s, i) => (
        <li key={s.key}><button aria-current={i === at ? 'step' : undefined} className={done(s) ? 'done' : ''} onClick={() => move(i)}><i>{done(s) ? <Check size={14} aria-label="Connected" /> : i + 1}</i>{s.name}</button></li>))}</ol>
      <div className="welcome-step" key={step.key}>
        <h2>{step.title}</h2><p className="muted">{step.why}</p>
        {step.group ? cards[step.group] : <section className="card"><Checks /></section>}
        {step.group && !done(step) && step.without && <p className="muted small">Skipping this? {step.without}</p>}
      </div>
      {finish.isError && <Problem error={finish.error} />}
      <div className="row welcome-nav">
        {at > 0 && <button className="button second" onClick={() => move(at - 1)}><ArrowLeft size={16} aria-hidden />Back</button>}
        {last ? <button className="button" disabled={finish.isPending} onClick={() => finish.mutate()}><PartyPopper size={17} aria-hidden />Start using Readlyst</button>
          : <button className={`button ${done(step) ? '' : 'second'}`} onClick={() => move(at + 1)}>{done(step) ? 'Continue' : 'Skip for now'}<ArrowRight size={16} aria-hidden /></button>}
      </div>
    </main>
  );
}
