import { Agent, fetch as send, type RequestInit as SendInit } from 'undici';

/**
 * Connections are kept open and reused, and a new one gets longer than Node's 10 seconds. Home DNS servers and
 * half-working IPv6 inside Docker regularly need more than that for an outside address.
 */
const agent = new Agent({
  connect: { timeout: 20_000, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 1500 },
  keepAliveTimeout: 60_000, keepAliveMaxTimeout: 300_000, connections: 4,
});

/** Failures that happen before anything was sent, so trying again can never repeat an action. */
const NOT_SENT = new Set(['UND_ERR_CONNECT_TIMEOUT', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH']);
/** Dropped halfway. Only worth repeating for calls that change nothing. */
const DROPPED = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET']);

export class ServiceError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export interface RequestOptions extends RequestInit {
  service: string;
  timeoutMs?: number;
  /** The call only reads, so it may be repeated after a dropped connection. */
  readOnly?: boolean;
  /** Outside services have a fixed address, so "check the address" would be the wrong advice. */
  fixedAddress?: boolean;
}

/**
 * Calls a configured service and turns failures into sentences a person can act on. Redirects are
 * reported rather than followed, so a key is never forwarded to an address nobody entered.
 */
export async function call(url: string, { service, timeoutMs = 30_000, readOnly, fixedAddress, ...init }: RequestOptions): Promise<Response> {
  const repeatable = readOnly ?? (init.method ?? 'GET') === 'GET';
  for (let attempt = 1; ; attempt++) {
    try {
      return await once(url, init, service, timeoutMs);
    } catch (err) {
      if (err instanceof ServiceError) throw err;
      const code = codeOf(err);
      const again = NOT_SENT.has(code) || (repeatable && DROPPED.has(code));
      if (again && attempt < 3) {
        await new Promise((r) => setTimeout(r, attempt * 1000));
        continue;
      }
      if ((err as Error).name === 'TimeoutError') throw new ServiceError(`${service} did not answer in time`);
      const tried = again ? ' after three tries' : '';
      throw new ServiceError(fixedAddress
        ? `Could not reach ${service}${tried} (${code || 'network error'}). This is usually the server's internet or DNS, and Readlyst will try again.`
        : `Could not reach ${service}${tried}${code ? ` (${code})` : ''}. Check the address.`);
    }
  }
}

function codeOf(err: unknown): string {
  const cause = (err as Error).cause as { code?: string; errors?: { code?: string }[] } | undefined;
  return cause?.code ?? cause?.errors?.[0]?.code ?? (err as { code?: string }).code ?? '';
}

async function once(url: string, init: RequestInit, service: string, timeoutMs: number): Promise<Response> {
  const res = (await send(url, {
      ...(init as SendInit),
      dispatcher: agent,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'User-Agent': 'Readlyst/0.13', ...(init.headers as Record<string, string>) },
  })) as unknown as Response;
  if (res.status >= 300 && res.status < 400) {
    const to = res.headers.get('location') ?? 'another address';
    void res.body?.cancel();
    throw new ServiceError(`${service} redirected to ${to}. Enter that address instead.`, res.status);
  }
  // An answer that breaks off halfway fails in the same words as one that never came.
  const text = res.text.bind(res);
  res.text = () => text().catch((err: Error) => { throw new ServiceError(err.name === 'TimeoutError' ? `${service} did not answer in time` : `${service} broke off its answer`); });
  return res;
}

export async function callJson<T>(url: string, options: RequestOptions): Promise<T> {
  const res = await call(url, options);
  const text = await res.text();
  if (res.status === 401 || res.status === 403) throw new ServiceError(`${options.service} refused the key or password`, res.status);
  if (!res.ok) throw new ServiceError(`${options.service} answered ${res.status}`, res.status);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ServiceError(`${options.service} sent something that isn't JSON. Check the address points at ${options.service} itself.`);
  }
}
