import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { buildApp } from './app.ts';
import { setupCode } from './auth.ts';
import { config } from './config.ts';
import { cachePrune, db } from './db.ts';
import { refreshDiscoverIfDue } from './discover.ts';
import { checkGenres } from './genres.ts';
import { checkFollowed } from './following.ts';
import { loadIndex } from './library.ts';
import { sweepDirect } from './direct.ts';
import { announce } from './notify.ts';
import { keepPluginsAlive, loadPlugins, stopPlugins } from './plugins.ts';
import { checkVersion } from './version.ts';
import { tick } from './requests.ts';

loadIndex();
cachePrune();
// Leftovers of a copy that a restart cut short.
for (const name of await readdir(config.dockDir).catch(() => [])) {
  if (/^\.readlyst-\d+$/.test(name)) await rm(join(config.dockDir, name), { recursive: true, force: true });
}

await sweepDirect();
await loadPlugins();

const app = await buildApp();
await app.listen({ port: config.port, host: config.host });
console.log(`Readlyst is running on port ${config.port}`);

// Until the first account exists, show the code needed to create it, so only someone who can read this log can.
const code = setupCode();
if (code) console.log(`Setup code (enter it when you create your login): ${code}`);

const beat = () => tick().then(checkFollowed).then(announce).then(refreshDiscoverIfDue).then(keepPluginsAlive).then(() => checkVersion()).then(checkGenres).catch((err) => console.error('tick:', err));
const timer = setInterval(beat, config.tickSeconds * 1000);
setInterval(cachePrune, 864e5).unref();
void beat();

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, async () => {
    clearInterval(timer);
    stopPlugins();
    await app.close();
    db.close();
    process.exit(0);
  });
}
