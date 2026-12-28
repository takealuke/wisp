import { setTimeout as delay } from 'node:timers/promises';

export type Transport = typeof fetch;
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;
export const sleep: Sleep = async (ms, signal) => {
  await delay(ms, undefined, { signal });
};

/** Errors intentionally omit URLs, response bodies, and credentials. */
export class HttpError extends Error {
  constructor(
    public status: number,
    public retryMs = 0,
  ) {
    super(`HTTP ${status}`);
  }
  get transient(): boolean {
    return this.status === 429 || this.status >= 500;
  }
}

/** Retry-After may be seconds or an HTTP date; Discord also supplies retry_after. */
export function retryDelay(headers: Headers, body: unknown, now = Date.now()): number {
  const header = headers.get('retry-after');
  const seconds = header === null ? NaN : Number(header);
  const fromHeader = Number.isFinite(seconds)
    ? seconds * 1000
    : header
      ? Date.parse(header) - now
      : 0;
  const value = (body as { retry_after?: unknown } | null)?.retry_after;
  const fromBody = typeof value === 'number' ? value * 1000 : 0;
  return Math.max(
    0,
    Number.isFinite(fromHeader) ? fromHeader : 0,
    Number.isFinite(fromBody) ? fromBody : 0,
  );
}

export interface RequestOptions {
  timeoutMs: number;
  signal?: AbortSignal;
  fetcher?: Transport;
  pause?: Sleep;
  attempts?: number;
}

/** Bounded immediate retries; long server cooldowns are returned to the persistent scheduler. */
export async function requestJson(
  url: string,
  init: RequestInit,
  options: RequestOptions,
): Promise<unknown> {
  const fetcher = options.fetcher ?? fetch;
  const pause = options.pause ?? sleep;
  const attempts = options.attempts ?? 4;
  for (let attempt = 0; attempt < attempts; attempt++) {
    options.signal?.throwIfAborted();
    try {
      const signal = AbortSignal.any([
        AbortSignal.timeout(options.timeoutMs),
        ...(options.signal ? [options.signal] : []),
      ]);
      const response = await fetcher(url, { ...init, redirect: 'error', signal });
      const text = await response.text();
      let body: unknown;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
      if (!response.ok) throw new HttpError(response.status, retryDelay(response.headers, body));
      if (text && body === null) throw new Error('Invalid JSON response');
      return body;
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error instanceof HttpError && (!error.transient || error.retryMs > 60000)) throw error;
      if (attempt === attempts - 1) {
        if (error instanceof HttpError) throw error;
        throw new Error('Network, timeout, or response error');
      }
      const backoff = Math.min(30000, 1000 * 2 ** attempt + Math.random() * 500);
      await pause(
        Math.max(backoff, error instanceof HttpError ? error.retryMs : 0),
        options.signal,
      );
    }
  }
  throw new Error('Request attempts exhausted');
}
