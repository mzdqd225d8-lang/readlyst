import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowUpCircle, Bell, Bookmark, Check as CheckIcon, CircleHelp, Compass, Download, ExternalLink, Library, LogOut, Moon, Palette, Radar, RefreshCw, ShieldCheck, Smartphone, Sun, Tags, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, NavLink, useParams } from 'react-router';
import { api, client, mustReenter, type Check, type Settings, type SettingsPage as Page, type State, type Version } from './api.ts';
import { Problem, Spinner } from './parts.tsx';
import { Plugins } from './Plugins.tsx';
import { setTheme, useTheme } from './theme.ts';

const JOIN_LINK = 'https://hardcover.app/join';
export const TOKEN_LINK = 'https://hardcover.app/account/api/keys/new?scope=read:me:content+read:library+read:catalog+read:vibes+read:lists+write:library';
export type Group = keyof Settings;
type Draft = Record<string, Record<string, unknown>>;

const SECTIONS: { key: string; label: string; about: string; icon: typeof Library; groups: Group[] }[] = [
  { key: 'libraries', label: 'Libraries', about: 'Hardcover, BookOrbit', icon: Library, groups: ['hardcover', 'bookorbit'] },
  { key: 'sources', label: 'Sources', about: 'Prowlarr, plugins', icon: Radar, groups: ['prowlarr'] },
  { key: 'downloads', label: 'Downloads', about: 'qBittorrent, SABnzbd', icon: Download, groups: ['qbittorrent', 'sabnzbd'] },
  { key: 'requests', label: 'Requests', about: 'Formats, automatic picks', icon: Bookmark, groups: ['requests'] },
  { key: 'genres', label: 'Genres', about: 'Tidy genres in BookOrbit', icon: Tags, groups: ['genres'] },
  { key: 'notifications', label: 'Notifications', about: 'Phone, Discord, Telegram', icon: Bell, groups: ['ntfy', 'discord', 'telegram', 'notify'] },
  { key: 'checks', label: 'Checks', about: 'Test everything and the folders', icon: ShieldCheck, groups: [] },
  { key: 'discover', label: 'Discover', about: 'How often it refreshes', icon: Compass, groups: ['discover'] },
  { key: 'appearance', label: 'Appearance', about: 'Light or dark, Home Screen', icon: Palette, groups: [] },
  { key: 'updates', label: 'Updates', about: 'Version, how to update', icon: ArrowUpCircle, groups: ['updates'] },
];

export function SettingsPage() {
  const page = useQuery({ queryKey: ['settings'], queryFn: () => api<Page>('/settings'), staleTime: Infinity });
  if (page.isError) return <Problem error={page.error} retry={() => void page.refetch()} />;
  if (!page.data) return <Spinner label="Loading settings" />;
  return <Form page={page.data} />;
}

const newTopic = () => `readlyst-${[...crypto.getRandomValues(new Uint8Array(12))].map((n) => 'abcdefghjkmnpqrstuvwxyz23456789'[n % 31]).join('')}`;
const MESSAGES = [['ready', 'A book is ready to import'], ['needs', 'A request needs me, or has stopped'], ['reminders', 'A reminder is due'], ['series', 'A new book is out in a series I follow']] as const;

/** The form for each service, shared by this page and the setup steps. */
export function useServices(page: Page, onTested?: (group: Group, ok: boolean) => void) {
  const [draft, setDraft] = useState<Draft>(page.settings as unknown as Draft);
  const set = (group: Group, key: string, value: unknown) => setDraft((d) => ({ ...d, [group]: { ...d[group], [key]: value } }));
  const field = (group: Group, key: string, label: string, extra: { type?: string; placeholder?: string; hint?: ReactNode } = {}) => {
    const again = mustReenter(draft[group]![key], (page.settings as unknown as Draft)[group]!.url, draft[group]!.url);
    return <label>{label}<input type={extra.type ?? 'text'} value={again ? '' : String(draft[group]![key] ?? '')} placeholder={again ? 'Enter it again for the new address' : extra.placeholder} autoComplete={extra.type === 'password' ? 'new-password' : 'off'} spellCheck={false}
      onFocus={(e) => { if (extra.type === 'password') e.target.select(); }} onChange={(e) => set(group, key, e.target.value)} />{extra.hint && <small>{extra.hint}</small>}</label>;
  };
  const { folders } = page;
  const card = { draft, onTested, onSaved: (saved: Settings, group: Group) => setDraft((d) => ({ ...d, [group]: saved[group] as unknown as Record<string, unknown> })) };
  const cards = {
    hardcover: <Service group="hardcover" title="Hardcover" {...card} intro={<>Book details, your shelves, recommendations, reviews and Vibes. No account yet? <a href={JOIN_LINK} target="_blank" rel="noreferrer">Join Hardcover for free<ExternalLink size={13} aria-hidden /></a>. Then <a href={TOKEN_LINK} target="_blank" rel="noreferrer">create a token with the right permissions<ExternalLink size={13} aria-hidden /></a> and paste it here.</>}>
        {field('hardcover', 'token', 'API token', { type: 'password' })}
      </Service>,
    bookorbit: <Service group="bookorbit" title="BookOrbit" {...card} intro="Shows what you already have. In BookOrbit, create a key under Settings > You > API keys. Read access is enough, unless you use Genres: that needs “Read and write” access and the “Edit metadata” permission.">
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
    ntfy: <Service group="ntfy" title="Phone and desktop, through ntfy" optional {...card} intro={<>Install the free <a href="https://ntfy.sh" target="_blank" rel="noreferrer">ntfy app<ExternalLink size={13} aria-hidden /></a> on your phone, add a subscription there, and enter the same topic here.</>}>
        {field('ntfy', 'topic', 'Topic', { placeholder: 'readlyst-k3v9x2', hint: <>Anyone who knows the topic can read the messages, so make it hard to guess. <button type="button" className="quiet" onClick={() => set('ntfy', 'topic', newTopic())}>Make one for me</button></> })}
        {field('ntfy', 'url', 'Server', { hint: 'Leave this as it is unless you run your own ntfy.' })}
        {field('ntfy', 'token', 'Access token', { type: 'password', hint: 'Only for a topic you’ve protected.' })}
      </Service>,
    discord: <Service group="discord" title="Discord" optional {...card} intro="In Discord, open the channel’s settings, then Integrations > Webhooks. Create a webhook and copy its address.">
        {field('discord', 'webhook', 'Webhook address', { type: 'password' })}
      </Service>,
    telegram: <Service group="telegram" title="Telegram" optional {...card} intro={<>In Telegram, message <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather<ExternalLink size={13} aria-hidden /></a>, send <b>/newbot</b> and follow its questions. Paste the token it gives you here. Then open your new bot, press <b>Start</b>, and test.</>}>
        {field('telegram', 'botToken', 'Bot token', { type: 'password' })}
        {field('telegram', 'chat', 'Chat', { placeholder: 'Found when you test', hint: 'Leave empty to use the chat that wrote to the bot last. For a group, add the bot to it first. To change it later, clear this and test again.' })}
      </Service>,
  };
  return { draft, set, card, cards, field };
}

function Form({ page }: { page: Page }) {
  const { draft, set, card, cards, field } = useServices(page);
  const leave = useMutation({ mutationFn: () => api('/logout', 'POST', {}), onSuccess: () => { client.clear(); location.href = '/'; } });
  const state = useQuery<State>({ queryKey: ['state'], enabled: false });
  const { folders } = page;
  const { section } = useParams();
  const at = SECTIONS.find((s) => s.key === section) ?? SECTIONS[0]!;
  const edited = (group: Group) => JSON.stringify(draft[group]) !== JSON.stringify(page.settings[group]);
  const toggle = (group: Group, key: string, label: string, hint?: string) => <><label className="switch"><input type="checkbox" checked={Boolean(draft[group]![key])} onChange={(e) => set(group, key, e.target.checked)} /><i aria-hidden />{label}</label>{hint && <small className="muted">{hint}</small>}</>;
  const alert = (s: (typeof SECTIONS)[number]) => (s.groups.some(edited) ? 'Unsaved changes' : s.key === 'checks' && (folders.downloads || folders.dock) ? 'A folder needs attention' : s.key === 'notifications' && page.notifyProblem ? 'Not getting through' : s.key === 'updates' && state.data?.update ? `${state.data.update} is available` : null);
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
          {at.key === 'notifications' && <>
            {page.notifyProblem && <Problem error={`The last message didn’t arrive. ${page.notifyProblem}`} />}
            {cards.ntfy}{cards.discord}{cards.telegram}
            <Service group="notify" title="What to tell me" {...card}>
              {MESSAGES.map(([key, label]) => <label key={key} className="switch"><input type="checkbox" checked={Boolean(draft.notify![key])} onChange={(e) => set('notify', key, e.target.checked)} /><i aria-hidden />{label}</label>)}
              {field('notify', 'address', 'Readlyst’s address', { placeholder: location.origin, hint: 'Where a message leads when you tap it. Use an address your phone can open.' })}
            </Service>
          </>}
          {at.key === 'requests' && <>
      <Service group="requests" title="Requests" {...card}>
        <label className="switch"><input type="checkbox" checked={Boolean(draft.requests!.autoGrab)} onChange={(e) => set('requests', 'autoGrab', e.target.checked)} /><i aria-hidden />Download the best release automatically</label>
        <small className="muted">Only when its title and author match exactly. Otherwise you pick.</small>
        <label className="switch"><input type="checkbox" checked={Boolean(draft.requests!.freeOnly)} onChange={(e) => set('requests', 'freeOnly', e.target.checked)} /><i aria-hidden />Ask me first when it isn’t freeleech</label>
        <small className="muted">For private trackers. A book that would count against your ratio, or is for VIPs, waits under Needs you and says so.</small>
        <label className="switch"><input type="checkbox" checked={Boolean(draft.requests!.makeM4b)} onChange={(e) => set('requests', 'makeM4b', e.target.checked)} /><i aria-hidden />Turn MP3 audiobooks into one M4B</label>
        <small className="muted">With chapters, details and a cover, before it goes to BookOrbit. The MP3s you downloaded stay as they are. For MP3s you already have, use the <Link to="/m4b">M4B maker</Link>.</small>
        <label>When a download finishes<select value={String(draft.requests!.transfer)} onChange={(e) => set('requests', 'transfer', e.target.value)}>
          <option value="auto">Copy torrents so they keep seeding, move Usenet</option><option value="copy">Always copy</option><option value="move">Always move</option></select></label>
        <label>Ebook formats, best first<input value={(draft.requests!.ebookFormats as string[]).join(', ')} onChange={(e) => set('requests', 'ebookFormats', e.target.value.toLowerCase().split(/[,\s]+/))} /></label>
        <label>Audiobook formats, best first<input value={(draft.requests!.audioFormats as string[]).join(', ')} onChange={(e) => set('requests', 'audioFormats', e.target.value.toLowerCase().split(/[,\s]+/))} /></label>
      </Service>
          </>}
          {at.key === 'appearance' && <Appearance />}
          {at.key === 'genres' && <Service group="genres" title="Genres" {...card} intro={<>Looks up BookOrbit’s books and suggests tidy genres, with tropes and content warnings as tags. You review them on the <Link to="/genres">Genres page</Link>. Writing them needs a BookOrbit key that may edit metadata.</>}>
            {toggle('genres', 'on', 'Suggest genres')}
            <label>Add genres until a book has<select value={String(draft.genres!.maxGenres)} onChange={(e) => set('genres', 'maxGenres', Number(e.target.value))}>{[1, 2, 3, 4, 5, 6, 8, 10].map((n) => <option key={n} value={n}>{n}</option>)}</select><small>Genres a book already has are never taken off, even when there are more.</small></label>
            {toggle('genres', 'lgbtq', 'Suggest LGBTQ+ for books marked MM, FF and similar', 'It comes on top of the number above.')}
            {toggle('genres', 'tropes', 'Add tropes as tags', 'Such as Enemies to Lovers or Found Family.')}
            {toggle('genres', 'warnings', 'Add content warnings as tags', 'They come from readers, so a book without any isn’t certain to be free of them.')}
            {Boolean(draft.genres!.warnings) && field('genres', 'warningPrefix', 'Text before a content warning', { hint: 'With CW: the tag becomes CW: Violence.' })}
            {toggle('genres', 'goodreads', 'Ask Goodreads too', 'Through BookOrbit, which has to have Goodreads turned on. This takes 5 to 10 seconds a book. Hardcover alone takes seconds for a whole library.')}
            {field('genres', 'provider', 'Another source', { placeholder: 'http://romanceio:8080', hint: 'Optional. The address of a metadata provider made for BookOrbit, such as the one for Romance.io. It receives each book’s title and author.' })}
            {toggle('genres', 'lock', 'Lock genres after writing them', 'A metadata refresh in BookOrbit then leaves them alone.')}
            {toggle('genres', 'autoApply', 'Apply suggestions without review', 'For books a source knows, including those waiting for review now. You can still undo them.')}
          </Service>}
          {at.key === 'updates' && <><Updates /><Service group="updates" title="Looking for updates" {...card} intro="Once a day, Readlyst asks GitHub for the number of the newest version. It sends nothing about you or your books, and never updates by itself.">
            <label className="switch"><input type="checkbox" checked={Boolean(draft.updates!.check)} onChange={(e) => set('updates', 'check', e.target.checked)} /><i aria-hidden />Tell me when there’s a new version</label>
          </Service></>}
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

const LOOKS = [['light', 'Light', Sun], ['dark', 'Dark', Moon], ['device', 'Auto', Smartphone]] as const;

function Appearance() {
  const theme = useTheme();
  return (
    <>
      <section className="card appearance"><h2>Look</h2>
        <div className="tabs" role="group" aria-label="Look">{LOOKS.map(([key, label, Icon]) => <button key={key} type="button" aria-pressed={theme === key} onClick={() => setTheme(key)}><Icon size={16} aria-hidden />{label}</button>)}</div>
        <p className="muted small">Auto follows this device’s own light or dark setting. The choice is saved on this device only, so your phone and computer can differ.</p>
      </section>
      <section className="card"><h2>On your iPhone’s Home Screen</h2>
        <p className="muted">Readlyst then opens full screen from its own icon, without Safari’s bars.</p>
        <ol className="home-steps"><li>Open Readlyst in Safari and tap Share.</li><li>Tap <b>Add to Home Screen</b>.</li><li>Leave <b>Open as Web App</b> on, then tap <b>Add</b>.</li></ol>
      </section>
    </>
  );
}

const UPDATE = 'docker compose pull; docker compose up -d';

function Updates() {
  const report = useQuery({ queryKey: ['version'], queryFn: () => api<Version>('/version') });
  const look = useMutation({ mutationFn: () => api<Version>('/version/check', 'POST', {}), onSuccess: (v) => { client.setQueryData(['version'], v); void client.invalidateQueries({ queryKey: ['state'] }); } });
  const [copied, setCopied] = useState(false);
  if (report.isError) return <Problem error={report.error} />;
  if (!report.data) return <Spinner label="Reading the version" />;
  const { version, update, notes, error, at } = report.data;
  return (
    <section className="card"><div className="card-head"><h2>{update ? `Readlyst ${update} is available` : `Readlyst ${version}`}</h2><button type="button" className="quiet" disabled={look.isPending} onClick={() => look.mutate()}><RefreshCw size={15} className={look.isPending ? 'spin' : ''} aria-hidden />Check now</button></div>
      {update ? <p className="muted">You have {version}.{notes && <> <a href={notes} target="_blank" rel="noreferrer">What’s new<ExternalLink size={13} aria-hidden /></a></>}</p> : error ? <p className="muted">Couldn’t check for a newer version. {error}</p> : at ? <p className="muted">This is the newest version.</p> : null}
      <p>To update, run this in your Readlyst folder. Your settings and books stay as they are.</p>
      <div className="command"><code>{UPDATE}</code>{navigator.clipboard && <button type="button" className="button second" onClick={() => void navigator.clipboard.writeText(UPDATE).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy'}</button>}</div>
      {look.isError && <Problem error={look.error} />}
    </section>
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
  const testable = !['requests', 'genres', 'discover', 'notify', 'updates'].includes(group);
  const save = useMutation({
    mutationFn: async () => {
      const patch = { [group]: draft[group]! };
      const saved = await api<{ settings: Settings }>('/settings', 'PUT', patch);
      const filled = Object.entries(draft[group]!).some(([k, v]) => (group === 'ntfy' ? k === 'topic' : ['url', 'token', 'apiKey', 'webhook', 'botToken'].includes(k)) && v);
      const test = testable && filled ? await api<{ ok: boolean; message: string }>(`/settings/test/${group}`, 'POST', {}) : null;
      // Testing Telegram fills in the chat, which the form should then show.
      return { saved: group === 'telegram' && test?.ok ? await api<{ settings: Settings }>('/settings') : saved, test };
    },
    onSuccess: ({ saved, test }) => {
      client.setQueryData<Page>(['settings'], (p) => p && { ...p, settings: saved.settings });
      onSaved(saved.settings, group);
      if (['ntfy', 'discord', 'telegram', 'notify'].includes(group)) void client.invalidateQueries({ queryKey: ['settings'] });
      onTested?.(group, Boolean(test?.ok));
      void client.invalidateQueries({ queryKey: ['state'] });
      void client.invalidateQueries({ queryKey: ['genre-access'] });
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
