import type { Config } from './config.js';
import { HttpError, requestJson, sleep, type RequestOptions } from './http.js';
import { record, snapshot, type Scan, type Snapshot, type State } from './model.js';

/** Sequential, paced reads stay within the documented sustained API rate. */
export class Anytype {
  private nextRequest = 0;
  constructor(
    private c: Config,
    private options: RequestOptions,
  ) {}

  async get(path: string): Promise<unknown> {
    await (this.options.pause ?? sleep)(
      Math.max(0, this.nextRequest - Date.now()),
      this.options.signal,
    );
    this.nextRequest = Date.now() + this.c.requestIntervalMs;
    return requestJson(
      `${this.c.apiUrl}/v2${path}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.c.apiKey}`,
        },
      },
      this.options,
    );
  }

  /** Honor has_more and reject broken pagination rather than accepting a partial baseline. */
  async list(path: string): Promise<Record<string, unknown>[]> {
    const found = new Map<string, Record<string, unknown>>();
    for (let offset = 0, page = 0; page < 10000; page++) {
      const response = record(await this.get(`${path}?ids=full&limit=100&offset=${offset}`));
      if (
        response.warnings !== undefined &&
        (!Array.isArray(response.warnings) || response.warnings.length)
      ) {
        throw new Error('Anytype returned an incomplete listing with warnings');
      }
      if (!Array.isArray(response.data) || typeof response.has_more !== 'boolean')
        throw new Error('Invalid v2 pagination');
      const before = found.size;
      for (const value of response.data) {
        const item = record(value);
        if (typeof item.id !== 'string' || !item.id) throw new Error('Invalid listed object');
        found.set(item.id, item);
      }
      if (!response.has_more) return [...found.values()];
      if (!response.data.length || found.size === before)
        throw new Error('Pagination did not advance');
      offset += response.data.length;
    }
    throw new Error('Pagination safety limit exceeded');
  }

  async object(id: string): Promise<Snapshot | null> {
    try {
      const document = await this.get(
        `/spaces/${encodeURIComponent(this.c.spaceId)}/objects/${encodeURIComponent(id)}?ids=full`,
      );

      const result = snapshot(document, this.c.ignoredKeys);
      if (result.id !== id) throw new Error('Object ID mismatch');
      return result;
    } catch (error) {
      // V2 documents 404, not a distinct deletion status. Never infer deletion from it.
      // Retain explicit 410 handling for a server that does provide HTTP Gone.
      if (error instanceof HttpError && error.status === 410) return null;
      throw error;
    }
  }

  /** Read known IDs even if omitted by a moving paginated listing. 404 is NOT deletion. */
  async scan(state: State): Promise<Scan> {
    const path = `/spaces/${encodeURIComponent(this.c.spaceId)}`;
    await this.get(path); // Loss of space access must not turn into mass deletions.
    const listed = await this.list(`${path}/objects`);
    const ids = new Set(listed.map((item) => String(item.id)));
    for (const [id, entry] of Object.entries(state.entries)) if (entry.current) ids.add(id);
    const result: Scan = Object.create(null);
    for (const id of ids) {
      try {
        result[id] = await this.object(id);
      } catch (error) {
        if (error instanceof HttpError && error.status === 404 && state.initialized) {
          result[id] = 'unavailable';
          continue;
        }
        throw error;
      }
    }
    return result;
  }
}
