import { lookup } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Agent, fetch as send } from 'undici';

/** Addresses that are not on the public internet, including the IPv6 forms that wrap or tunnel an IPv4 one. */
const inside = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) inside.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2001::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) inside.addSubnet(net, bits, 'ipv6');

export const isPrivate = (address: string): boolean => {
  const bare = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = isIP(bare);
  return family === 0 || inside.check(bare, family === 4 ? 'ipv4' : 'ipv6');
};

const REFUSED = 'That address is on your home network, which this plugin may not reach';

// The check runs on the address the connection then uses, so a name can't answer differently the second time.
const publicOnly: LookupFunction = (host, options, done) => {
  lookup(host, { ...options, all: true }, (err, found) => {
    if (err) return done(err, '', 0);
    if (!found.length || found.some((f) => isPrivate(f.address))) return done(Object.assign(new Error(REFUSED), { code: 'PRIVATE_ADDRESS' }), '', 0);
    if (options.all) done(null, found); else done(null, found[0]!.address, found[0]!.family);
  });
};
const connect = { timeout: 20_000, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 1500 };
const open = new Agent({ connect, connections: 4 });
const guarded = new Agent({ connect: { ...connect, lookup: publicOnly }, connections: 4 });

export interface SafeInit { method?: string; headers?: Record<string, string>; body?: string; redirect?: string; signal: AbortSignal; allowPrivate: boolean }
export interface SafeAnswer { response: Response; url: string; redirected: boolean }

/** Fetches an address a plugin chose. Every redirect is checked too, and sign-in headers never follow it to another site. */
export async function safeFetch(address: string, { method = 'GET', headers = {}, body, redirect, signal, allowPrivate }: SafeInit): Promise<SafeAnswer> {
  let url = parse(address);
  for (let hop = 0; hop < 6; hop++) {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!allowPrivate && isIP(host) && isPrivate(host)) throw new Error(REFUSED);
    let response: Response;
    try {
      response = (await send(url, { method, headers, body, redirect: 'manual', signal, dispatcher: allowPrivate ? open : guarded })) as unknown as Response;
    } catch (err) {
      if (signal.aborted) throw signal.reason;
      const cause = (err as Error).cause as { code?: string; message?: string } | undefined;
      throw new Error(cause?.code === 'PRIVATE_ADDRESS' ? REFUSED : `Could not reach ${url.host}${cause?.code ? ` (${cause.code})` : ''}`);
    }
    const to = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
    if (!to || redirect === 'manual') return { response, url: url.href, redirected: hop > 0 };
    void response.body?.cancel().catch(() => undefined);
    const next = parse(new URL(to, url).href);
    if (response.status === 303 || (response.status < 303 && method === 'POST')) { method = 'GET'; body = undefined; }
    if (next.origin !== url.origin) headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !/^(authorization|cookie|proxy-authorization)$/i.test(k)));
    url = next;
  }
  throw new Error('Too many redirects');
}

function parse(address: string): URL {
  const url = URL.parse(address);
  if (!url || !/^https?:$/.test(url.protocol)) throw new Error('That is not a web address');
  return url;
}

export async function readLimited(response: Response, max: number): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of (response.body ?? []) as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > max) throw new Error('The answer was too large');
    parts.push(part);
  }
  return Buffer.concat(parts);
}
