import { chownSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.ts';

/**
 * Container entry point. Starts as root only to take ownership of its own data folder, then carries on as
 * PUID:PGID, so files handed to BookOrbit belong to the user BookOrbit runs as.
 */
if (process.getuid?.() === 0 && process.env.PUID) {
  const uid = Number(process.env.PUID);
  const gid = Number(process.env.PGID ?? process.env.PUID);
  if (!Number.isInteger(uid) || !Number.isInteger(gid)) throw new Error('PUID and PGID must be numbers');
  const own = (path: string) => {
    const info = lstatSync(path);
    if (info.uid !== uid || info.gid !== gid) chownSync(path, uid, gid);
    if (info.isDirectory()) for (const name of readdirSync(path)) own(join(path, name));
  };
  mkdirSync(config.dataDir, { recursive: true });
  own(config.dataDir);
  process.setgroups!([gid]);
  process.setgid!(gid);
  process.setuid!(uid);
}
await import('./main.ts');
