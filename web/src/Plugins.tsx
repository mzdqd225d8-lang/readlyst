import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, ExternalLink, Plug, RefreshCw, Trash2, TriangleAlert, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, client, mustReenter, type Plugin, type PluginCheck } from './api.ts';
import { Dialog, Problem, Spinner } from './parts.tsx';

const reload = () => client.invalidateQueries({ queryKey: ['plugins'] });
const media = (kinds: string[]) => kinds.map((k) => `${k}s`).join(' and ');

export function Plugins() {
  const list = useQuery({ queryKey: ['plugins'], queryFn: () => api<{ items: Plugin[] }>('/plugins') });
  const input = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState('');
  const check = useMutation({ mutationFn: async (file: File) => { const text = await file.text(); setSource(text); return api<PluginCheck>('/plugins/check', 'POST', { source: text }); } });
  return (
    <section className="card" id="plugins">
      <div className="card-head"><h2>Source plugins<small>Optional</small></h2>
        <button className="button second" disabled={check.isPending} onClick={() => input.current?.click()}><Upload size={16} aria-hidden />{check.isPending ? 'Checking…' : 'Install plugin'}</button>
        <input ref={input} type="file" accept=".mjs,.js" hidden aria-label="Plugin file" onChange={(e) => { const f = e.target.files?.[0]; if (f) check.mutate(f); e.target.value = ''; }} /></div>
      <p className="muted">Sites Readlyst searches alongside Prowlarr. BookOrbit’s source plugins work here too. <a href="https://github.com/orbit-plugins/bookorbit-open-plugins" target="_blank" rel="noreferrer">Browse open library plugins<ExternalLink size={13} aria-hidden /></a></p>
      {check.isError && <Problem error={check.error} />}
      {list.isError ? <Problem error={list.error} /> : !list.data ? <Spinner label="Loading plugins" /> : list.data.items.map((p) => <PluginRow key={`${p.type}${p.info.version}`} plugin={p} />)}
      {check.data && <InstallDialog found={check.data} source={source} onClose={() => check.reset()} />}
    </section>
  );
}

function InstallDialog({ found: { info, replaces }, source, onClose }: { found: PluginCheck; source: string; onClose: () => void }) {
  const install = useMutation({ mutationFn: () => api('/plugins', 'POST', { source }), onSuccess: async () => { await reload(); onClose(); } });
  return (
    <Dialog title={`Install ${info.label}`} onClose={onClose}>
      <h2>{replaces ? 'Replace' : 'Install'} {info.label}?</h2>
      <p className="muted">{[info.version && `Version ${info.version}${replaces?.version ? `, you have ${replaces.version}` : ''}`, `finds ${media(info.mediaKinds)}`, info.requiresCredential && 'needs an account'].filter(Boolean).join(', ')}</p>
      <div className="plugin-warning"><TriangleAlert size={18} aria-hidden /><p>Only install code you trust. Readlyst keeps plugins away from your files, keys and database, but they still run on your server.</p></div>
      <details className="source"><summary>Read the code</summary><pre tabIndex={0}>{source}</pre></details>
      {install.isError && <Problem error={install.error} />}
      <div className="row"><button className="button" disabled={install.isPending} onClick={() => install.mutate()}>{install.isPending ? 'Installing…' : replaces ? 'Replace' : 'Install'}</button><button className="quiet" onClick={onClose}>Cancel</button></div>
    </Dialog>
  );
}

function PluginRow({ plugin: p }: { plugin: Plugin }) {
  const path = `/plugins/${p.type}`;
  const [open, setOpen] = useState(!p.ready && !p.enabled);
  const [draft, setDraft] = useState({ baseUrl: p.baseUrl, credential: p.credential, allowPrivate: p.allowPrivate, options: p.options });
  const [removing, setRemoving] = useState(false);
  const toggle = useMutation({ mutationFn: (enabled: boolean) => api(path, 'PUT', { enabled }), onSettled: reload });
  const save = useMutation({ mutationFn: async () => { await api(path, 'PUT', draft); return api<{ ok: boolean; message: string }>(`${path}/test`, 'POST', {}); }, onSettled: reload });
  const update = useMutation({ mutationFn: () => api<{ message: string }>(`${path}/update`, 'POST', {}), onSettled: reload });
  const remove = useMutation({ mutationFn: () => api(path, 'DELETE'), onSettled: reload });
  const option = (key: string, value: unknown) => setDraft({ ...draft, options: { ...draft.options, [key]: value } });
  const again = mustReenter(draft.credential, p.baseUrl, draft.baseUrl);
  const error = toggle.error ?? update.error ?? remove.error;
  return (
    <div className="plugin">
      <div className="plugin-head"><Plug size={20} aria-hidden />
        <div><h3>{p.info.label}{p.info.version && <small>{p.info.version}</small>}</h3><p>{media(p.info.mediaKinds)}, {p.info.delivers === 'file' ? 'downloaded by Readlyst' : 'sent to qBittorrent'}</p></div>
        <label className="switch"><input type="checkbox" checked={p.enabled} disabled={toggle.isPending} onChange={(e) => toggle.mutate(e.target.checked)} /><i aria-hidden /><span className="sr">Search {p.info.label}</span></label></div>
      {error && <Problem error={error} />}
      {p.enabled && p.lastError && !save.data && <p className="result bad"><TriangleAlert size={16} aria-hidden /><span>{p.lastError}</span></p>}
      {update.data && <p className="result good" role="status"><Check size={16} aria-hidden /><span>{update.data.message}</span></p>}
      <div className="row"><button className="quiet" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide settings' : 'Settings'}</button>
        {p.info.update && <button className="quiet" disabled={update.isPending} onClick={() => update.mutate()}><RefreshCw size={14} className={update.isPending ? 'spin' : ''} aria-hidden />Check for update</button>}
        {removing ? <><button className="quiet danger" disabled={remove.isPending} onClick={() => remove.mutate()}>Remove it and its settings</button><button className="quiet" onClick={() => setRemoving(false)}>Keep it</button></> : <button className="quiet" onClick={() => setRemoving(true)}><Trash2 size={14} aria-hidden />Remove</button>}</div>
      {open && <form className="plugin-form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <label>Address<input value={draft.baseUrl} onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })} spellCheck={false} required />{p.info.baseUrlHint && <small>{p.info.baseUrlHint}</small>}</label>
        {p.info.requiresCredential && <label>{p.info.credentialLabel}<input type="password" autoComplete="new-password" value={again ? '' : draft.credential} placeholder={again ? 'Enter it again for the new address' : undefined} onFocus={(e) => e.target.select()} onChange={(e) => setDraft({ ...draft, credential: e.target.value })} /></label>}
        {p.info.fields.map((f) => {
          const value = draft.options[f.key];
          if (f.type === 'boolean') return <div key={f.key} className="plugin-switch"><label className="switch"><input type="checkbox" checked={value === true} onChange={(e) => option(f.key, e.target.checked)} /><i aria-hidden />{f.label}</label>{f.hint && <small className="muted">{f.hint}</small>}</div>;
          if (f.options) {
            const on = String(value ?? '').split(',').map((x) => x.trim()).filter(Boolean);
            return <fieldset key={f.key} className="choices"><legend>{f.label}</legend>{f.options.map((o) => <label key={o}><input type="checkbox" checked={on.includes(o)} onChange={(e) => option(f.key, (e.target.checked ? [...on, o] : on.filter((x) => x !== o)).join(','))} />{o}</label>)}{f.hint && <small className="muted">{f.hint}</small>}</fieldset>;
          }
          return <label key={f.key}>{f.label}<input type={f.type === 'number' ? 'number' : 'text'} step="any" value={String(value ?? '')} onChange={(e) => option(f.key, e.target.value)} />{f.hint && <small>{f.hint}</small>}</label>;
        })}
        <div className="plugin-switch"><label className="switch"><input type="checkbox" checked={draft.allowPrivate} onChange={(e) => setDraft({ ...draft, allowPrivate: e.target.checked })} /><i aria-hidden />Let it reach addresses on my home network</label><small className="muted">Only for a source you host yourself.</small></div>
        <div className="row"><button className="button" disabled={save.isPending}>{save.isPending ? 'Checking…' : 'Save and test'}</button>
          {save.data && !save.isPending && <p className={`result ${save.data.ok ? 'good' : 'bad'}`} role="status">{save.data.ok ? <Check size={16} aria-hidden /> : <TriangleAlert size={16} aria-hidden />}<span>{save.data.message}{save.data.ok && !p.enabled && '. Turn it on to search it.'}</span></p>}</div>
        {save.isError && <Problem error={save.error} />}
      </form>}
    </div>
  );
}
