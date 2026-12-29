/**
 * Runs one source plugin in a process of its own. Readlyst starts it with an empty environment and Node's
 * permission model, so the plugin can't read files, start programs or see Readlyst's keys and database.
 * Everything it asks of the network goes back to Readlyst, which checks the address first.
 *
 * The object a plugin exports and the `host` it is given follow version 1 of BookOrbit's plugin contract.
 */
import { pathToFileURL } from 'node:url';

const send = process.send.bind(process);
const waiting = new Map();
const running = new Map();
let calls = 0;

const ask = (message) => new Promise((resolve, reject) => {
  const ask = ++calls;
  waiting.set(ask, { resolve, reject });
  send({ ...message, ask });
});

function rebuild({ status, statusText, headers, body, url, redirected }) {
  const empty = status === 204 || status === 205 || status === 304;
  const response = new Response(empty ? null : Buffer.from(body, 'base64'), { status, statusText, headers });
  Object.defineProperties(response, { url: { value: url }, redirected: { value: redirected } });
  return response;
}

const failure = (message, extra) => Object.assign(new Error(message), extra);

function hostFor(id, signal) {
  const host = {
    fetch: async (url, init = {}) => {
      signal.throwIfAborted();
      const headers = init.headers ? Object.fromEntries(new Headers(init.headers)) : {};
      const body = init.body == null ? undefined : String(init.body);
      return rebuild(await ask({ type: 'fetch', id, url: String(url), init: { method: init.method, headers, body, redirect: init.redirect } }));
    },
    logger: { log: (m) => send({ type: 'log', message: String(m) }), warn: (m) => send({ type: 'log', message: String(m) }) },
    buildSearchText: ({ title, author }) => {
      const bare = title.replace(/[([{][^)\]}]*[)\]}]/g, ' ').replace(/\s+/g, ' ').trim();
      return [bare || title.trim(), author].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    },
    saveCredential: async (credential) => { await ask({ type: 'credential', id, credential: String(credential) }); },
    fail: (kind, message) => failure(message, { failure: kind }),
  };
  return host;
}

const plugin = await import(pathToFileURL(process.argv[2]).href).then((m) => m.default ?? {});

function describe() {
  const has = (name) => typeof plugin[name] === 'function';
  const { apiVersion, version, update, type, label, requiresCredential, credentialKind, mediaKinds, seedsBack, usesCategories, defaultCategories, defaultBaseUrl, baseUrlHint, settingsFields } = plugin;
  return {
    apiVersion, version, update, type, label, requiresCredential, credentialKind, mediaKinds, seedsBack, usesCategories, defaultCategories, defaultBaseUrl, baseUrlHint, settingsFields,
    can: { search: has('search'), test: has('test'), resolveFile: has('resolveFile'), fetchTorrentFile: has('fetchTorrentFile'), keepalive: has('keepalive') },
  };
}

async function run({ id, method, args, timeoutMs }) {
  if (method === 'describe') return describe();
  const stop = new AbortController();
  running.set(id, stop);
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(timeoutMs)]);
  try {
    const host = hostFor(id, signal);
    const { config, query, release } = args;
    if (method === 'search') return await plugin.search(query, config, host, signal);
    if (method === 'test') return await plugin.test(config, host);
    if (method === 'resolveFile') return await plugin.resolveFile(release, config, host, signal);
    if (method === 'fetchTorrentFile') return Buffer.from(await plugin.fetchTorrentFile(release, config, host)).toString('base64');
    if (method === 'keepalive') { await plugin.keepalive(config, host); return null; }
    throw new Error(`Unknown call ${method}`);
  } finally {
    running.delete(id);
  }
}

process.on('message', (message) => {
  if (message.type === 'answer') {
    const held = waiting.get(message.ask);
    waiting.delete(message.ask);
    if (message.error) held?.reject(failure(message.error.message, message.error)); else held?.resolve(message.value);
  } else if (message.type === 'stop') running.get(message.id)?.abort();
  else if (message.type === 'call') {
    run(message).then(
      (value) => send({ type: 'result', id: message.id, value: value ?? null }),
      (err) => send({ type: 'result', id: message.id, error: { message: String(err?.message ?? err).slice(0, 500), failure: err?.failure, name: err?.name } }),
    );
  }
});
process.on('disconnect', () => process.exit());
send({ type: 'ready' });
