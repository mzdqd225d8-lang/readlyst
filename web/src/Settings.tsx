import { useMutation, useQuery } from '@tanstack/react-query';
import { Bookmark, Check as CheckIcon, CircleHelp, Compass, Download, ExternalLink, Library, LogOut, Radar, RefreshCw, ShieldCheck, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, NavLink, useParams } from 'react-router';
import { api, client, type Check, type Settings, type SettingsPage as Page } from './api.ts';
import { Problem, Spinner } from './parts.tsx';
import { Plugins } from './Plugins.tsx';

const JOIN_LINK = 'https://hardcover.app/join';
const TOKEN_LINK = 'https://hardcover.app/account/api/keys/new?scope=read:me:content+read:library+read:catalog+read:vibes';
export type Group = keyof Settings;
type Draft = Record<string, Record<string, unknown>>;

const SECTIONS: { key: string; label: string; about: string; icon: typeof Library; groups: Group[] }[] = [
  { key: 'libraries', label: 'Libraries', about: 'Hardcover, BookOrbit', icon: Library, groups: ['hardcover', 'bookorbit'] },
  { key: 'sources', label: 'Sources', about: 'Prowlarr, plugins', icon: Radar, groups: ['prowlarr'] },
  { key: 'downloads', label: 'Downloads', about: 'qBittorrent, SABnzbd', icon: Download, groups: ['qbittorrent', 'sabnzbd'] },
  { key: 'requests', label: 'Requests', about: 'Formats, automatic picks', icon: Bookmark, groups: ['requests'] },
  { key: 'checks', label: 'Checks', about: 'Test everything and the folders', icon: ShieldCheck, groups: [] },
  { key: 'discover', label: 'Discover', about: 'How often it refreshes', icon: Compass, groups: ['discover'] },
];

export function SettingsPage() {
  const page = useQuery({ queryKey: ['settings'], queryFn: () => api<Page>('/settings'), staleTime: Infinity });
  if (page.isError) return <Problem error={page.error} retry={() => void page.refetch()} />;
  if (!page.data) return <Spinner label="Loading settings" />;
  return <Form page={page.data} />;
}

/** The form for each service, shared by this page and the setup steps. */
export function useServices(page: Page, onTested?: (group: Group, ok: boolean) => void) {
  const [draft, setDraft] = useState<Draft>(page.settings as unknown as Draft);
  const set = (group: Group, key: string, value: unknown) => setDraft((d) => ({ ...d, [group]: { ...d[group], [key]: value } }));
  const field = (group: Group, key: string, label: string, extra: { type?: string; placeholder?: string; hint?: ReactNode } = {}) => (
    <label>{label}<input type={extra.type ?? 'text'} value={String(draft[group]![key] ?? '')} placeholder={extra.placeholder} autoComplete={extra.type === 'password' ? 'new-password' : 'off'} spellCheck={false}
      onFocus={(e) => { if (extra.type === 'password') e.target.select(); }} onChange={(e) => set(group, key, e.target.value)} />{extra.hint && <small>{extra.hint}</small>}</label>
  );
  const { folders } = page;
  const card = { draft, onTested, onSaved: (saved: Settings, group: Group) => setDraft((d) => ({ ...d, [group]: saved[group] as unknown as Record<string, unknown> })) };
  const cards = {
    hardcover: <Service group="hardcover" title="Hardcover" {...card} intro={<>Book details, your shelves, recommendations, reviews and Vibes. No account yet? <a href={JOIN_LINK} target="_blank" rel="noreferrer">Join Hardcover for free<ExternalLink size={13} aria-hidden /></a>. Then <a href={TOKEN_LINK} target="_blank" rel="noreferrer">create a token with the right permissions<ExternalLink size={13} aria-hidden /></a> and paste it here.</>}>
        {field('hardcover', 'token', 'API token', { type: 'password' })}
      </Service>,
    bookorbit: <Service group="bookorbit" title="BookOrbit" {...card} intro="Shows what you already have. In BookOrbit, create a key under Settings > You > API keys. Read access is enough.">
        {field('bookorbit', 'url', 'Address', { placeholder: 'http://bookorbit:3000', hint: 'As Readlyst reaches it. On the same Docker network that’s the container name.' })}
        {field('bookorbit', 'publicUrl', 'Address in your browser', { placeholder: 'https://books.example.com', hint: 'For the links that open a book in BookOrbit. Leave empty if it’s the same.' })}
        {field('bookorbit', 'apiKey', 'API key', { type: 'password' })}
      </Service>,
    prowlarr: <Service group="prowlarr" title="Prowlarr" {...card} intro="Searches your indexers and passes releases to the download client you’ve set up in Prowlarr. The key is under Settings > General.">
        {field('prowlarr', 'url', 'Address', { placeholder: 'http://prowlarr:9696' })}
        {field('prowlarr', 'apiKey', 'API key', { type: 'password' })}
      </Service>,
    qbittorrent: <Service group="qbittorrent" title="qBittorrent" optional {...card} intro="Shows live progress and tells Readlyst exactly when a torrent is done. Magnet links and torrent plugins need it.">
        {field('qbittorrent', 'url', 'Address', { placeholder: 'http://qbittorrent:8080' })}
        <div className="pair">{field('qbittorrent', 'username', 'Username')}{field('qbittorrent', 'password', 'Password', { type: 'password' })}</div>
        {field('qbittorrent', 'path', 'Downloads folder inside qBittorrent', { hint: `The path qBittorrent uses for the folder Readlyst sees as ${folders.downloadsDir}.` })}
        {field('qbittorrent', 'category', 'Category for magnet links and plugin torrents', { hint: 'Optional. Torrents from Prowlarr use the category set there.' })}
      </Service>,
    sabnzbd: <Service group="sabnzbd" title="SABnzbd" optional folds {...card} intro="Shows live progress for Usenet downloads.">
        {field('sabnzbd', 'url', 'Address', { placeholder: 'http://sabnzbd:8080' })}{field('sabnzbd', 'apiKey', 'API key', { type: 'password' })}
        {field('sabnzbd', 'path', 'Downloads folder inside SABnzbd', { hint: `The path SABnzbd uses for the folder Readlyst sees as ${folders.downloadsDir}.` })}
      </Service>,
  };
  return { draft, set, card, cards };
}

function Form({ page }: { page: Page }) {
  const { draft, set, card, cards } = useServices(page);
  const leave = useMutation({ mutationFn: () => api('/logout', 'POST', {}), onSuccess: () => { client.clear(); location.href = '/'; } });
  const { folders } = page;
  const { section } = useParams();
  const at = SECTIONS.find((s) => s.key === section) ?? SECTIONS[0]!;
  const edited = (group: Group) => JSON.stringify(draft[group]) !== JSON.stringify(page.settings[group]);
  const alert = (s: (typeof SECTIONS)[number]) => (s.groups.some(edited) ? 'Unsaved changes' : s.key === 'checks' && (folders.downloads || folders.dock) ? 'A folder needs attention' : null);
  return (
    <div className="settings">
      <header className="page-head"><h1>Settings</h1><button className="quiet" onClick={() => leave.mutate()}><LogOut size={15} aria-hidden />Sign out</button></header>
      <div className="settings-body">
        <nav className="settings-menu" aria-label="Settings sections">{SECTIONS.map((s) => (
          <NavLink key={s.key} to={`/settings/${s.key}`} className={s === at ? 'active' : ''} aria-current={s === at ? 'page' : undefined}><s.icon size={18} aria-hidden /><span><b>{s.label}</b><small className={alert(s) ? 'alert' : ''}>{alert(s) ?? s.about}</small></span></NavLink>))}
        </nav>
        <div className="settings-cards">
          {at.key === 'libraries' && <>{cards.hardcover}{cards.bookorbit}</>}
          {at.key === 'sources' && <>{cards.prowlarr}<Plugins /></>}
          {at.key === 'downloads' && <>{cards.qbittorrent}{cards.sabnzbd}</>}
          {at.key === 'checks' && <section className="card"><Checks /><p className="muted small">Prefer to be walked through it? <Link to="/welcome">Open the setup steps again</Link>. Nothing you’ve entered is lost.</p></section>}
          {at.key === 'requests' && <>
      <Service group="requests" title="Requests" {...card}>
        <label className="switch"><input type="checkbox" checked={Boolean(draft.requests!.autoGrab)} onChange={(e) => set('requests', 'autoGrab', e.target.checked)} /><i aria-hidden />Download the best release automatically</label>
        <small className="muted">Only when its title and author match exactly. Otherwise you pick.</small>
        <label>When a download finishes<select value={String(draft.requests!.transfer)} onChange={(e) => set('requests', 'transfer', e.target.value)}>
          <option value="auto">Copy torrents so they keep seeding, move Usenet</option><option value="copy">Always copy</option><option value="move">Always move</option></select></label>
        <label>Ebook formats, best first<input value={(draft.requests!.ebookFormats as string[]).join(', ')} onChange={(e) => set('requests', 'ebookFormats', e.target.value.toLowerCase().split(/[,\s]+/))} /></label>
        <label>Audiobook formats, best first<input value={(draft.requests!.audioFormats as string[]).join(', ')} onChange={(e) => set('requests', 'audioFormats', e.target.value.toLowerCase().split(/[,\s]+/))} /></label>
      </Service>
          </>}
          {at.key === 'discover' && <>
      <Service group="discover" title="Discover" {...card} intro="Suggestions are saved, so opening the page doesn’t ask Hardcover again. You can always refresh it from the page itself.">
        <label>Fetch new titles<select value={String(draft.discover!.refreshHours)} onChange={(e) => set('discover', 'refreshHours', Number(e.target.value))}>
          <option value="6">Every 6 hours</option><option value="12">Every 12 hours</option><option value="24">Every 24 hours</option><option value="72">Every 3 days</option><option value="168">Once a week</option><option value="0">Only when I refresh</option></select></label>
      </Service>
          </>}
        </div>
      </div>
    </div>
  );
}

/** Tries every connection and folder, and says what to change where something is wrong. */
export function Checks() {
  const all = useQuery({ queryKey: ['checks'], queryFn: () => api<{ items: Check[] }>('/checks'), staleTime: 0, gcTime: 0 });
  return (
    <>
      <div className="card-head"><h2>Checks</h2><button type="button" className="quiet" disabled={all.isFetching} onClick={() => void all.refetch()}><RefreshCw size={15} className={all.isFetching ? 'spin' : ''} aria-hidden />{all.isFetching ? 'Checking' : 'Check again'}</button></div>
      {all.isError ? <Problem error={all.error} /> : !all.data ? <Spinner label="Trying each connection and folder" /> : (
        <ul className="checks">{all.data.items.map((c) => (
          <li key={c.key} className={c.ok ? 'good' : c.ok === false ? 'bad' : 'unsure'}>{c.ok ? <CheckIcon size={17} aria-hidden /> : c.ok === false ? <TriangleAlert size={17} aria-hidden /> : <CircleHelp size={17} aria-hidden />}
            <div><b>{c.name}</b><p>{c.message}</p>{c.fix && <p className="fix">{c.fix}</p>}{c.command && <code>{c.command}</code>}</div></li>))}
        </ul>)}
    </>
  );
}

function Service({ group, title, intro, optional, folds, draft, onSaved, onTested, children }: { group: Group; title: string; intro?: ReactNode; optional?: boolean; folds?: boolean; draft: Draft; onSaved: (saved: Settings, group: Group) => void; onTested?: (group: Group, ok: boolean) => void; children: ReactNode }) {
  const testable = !['requests', 'discover'].includes(group);
  const save = useMutation({
    mutationFn: async () => {
      const patch = { [group]: draft[group]! };
      const saved = await api<{ settings: Settings }>('/settings', 'PUT', patch);
      const filled = Object.entries(draft[group]!).some(([k, v]) => ['url', 'token', 'apiKey'].includes(k) && v);
      return { saved, test: testable && filled ? await api<{ ok: boolean; message: string }>(`/settings/test/${group}`, 'POST', {}) : null };
    },
    onSuccess: ({ saved, test }) => {
      client.setQueryData<Page>(['settings'], (p) => p && { ...p, settings: saved.settings });
      onSaved(saved.settings, group);
      onTested?.(group, Boolean(test?.ok));
      void client.invalidateQueries({ queryKey: ['state'] });
    },
  });
  const result = save.data;
  const [open, setOpen] = useState(!folds || Boolean(draft[group]!.url));
  if (!open) {
    return <section className="card"><div className="card-head"><h2>{title}<small>Not connected</small></h2><button className="button second" onClick={() => setOpen(true)}>Set up</button></div>{intro && <p className="muted">{intro}</p>}</section>;
  }
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <h2>{title}{optional && <small>Optional</small>}</h2>{intro && <p className="muted">{intro}</p>}
      {children}
      <div className="row"><button className="button" disabled={save.isPending}>{save.isPending ? 'Checking…' : testable ? 'Save and test' : 'Save'}</button>
        {result && !save.isPending && (result.test ? <p className={`result ${result.test.ok ? 'good' : 'bad'}`} role="status">{result.test.ok ? <CheckIcon size={16} aria-hidden /> : <TriangleAlert size={16} aria-hidden />}<span>{result.test.message}</span></p> : <p className="result good" role="status"><CheckIcon size={16} aria-hidden /><span>Saved</span></p>)}</div>
      {save.isError && <Problem error={save.error} />}
    </form>
  );
}
