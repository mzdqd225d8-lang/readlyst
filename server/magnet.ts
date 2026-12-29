export interface Magnet { hash: string; name: string | null; size: number; uri: string }

const bad = (message: string) => Object.assign(new Error(message), { statusCode: 400 });
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function fromBase32(text: string): string {
  let bits = '';
  for (const c of text.toUpperCase()) bits += BASE32.indexOf(c).toString(2).padStart(5, '0');
  return bits.match(/.{4}/g)!.map((b) => parseInt(b, 2).toString(16)).join('');
}

/** Reads a pasted magnet link, or says what is wrong with it. */
export function parseMagnet(text: string): Magnet {
  // Links copied out of a page's source still have their ampersands escaped.
  const uri = text.trim().replaceAll('&amp;', '&');
  if (!/^magnet:\?/i.test(uri)) throw bad('That isn’t a magnet link. It should start with magnet:?');
  if (uri.length > 20_000 || /[\s\u0000-\u001f]/.test(uri)) throw bad('Paste one magnet link, without spaces or line breaks');
  const params = new URLSearchParams(uri.slice(uri.indexOf('?') + 1));
  const topics = [...params].filter(([k]) => /^xt(\.\d+)?$/i.test(k)).map(([, v]) => v);
  const pick = (pattern: RegExp) => topics.map((t) => pattern.exec(t)?.[1]).find(Boolean);
  const plain = pick(/^urn:btih:([0-9a-f]{40})$/i);
  const short = pick(/^urn:btih:([a-z2-7]{32})$/i);
  const second = pick(/^urn:btmh:1220([0-9a-f]{64})$/i);
  const hash = plain ?? (short && fromBase32(short)) ?? second;
  if (!hash) throw bad('That magnet link is incomplete. Copy it again from where you found it.');
  const size = Number(params.get('xl'));
  return { hash: hash.toLowerCase(), name: params.get('dn')?.trim().slice(0, 300) || null, size: Number.isSafeInteger(size) && size > 0 ? size : 0, uri };
}
