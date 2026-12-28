import { mkdir, open, readFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import type { Config } from './config.js';
import { record, type State } from './model.js';

/** Bind state to its source, destination, and normalization settings without saving secrets. */
export function scope(c: Config): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'v2-anyblock-2.0',
        c.apiUrl,
        c.spaceId,
        c.webhook,
        [...c.ignoredKeys].sort(),
      ]),
    )
    .digest('hex');
}

export async function loadState(file: string, identity: string): Promise<State> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return {
      version: 2,
      scope: identity,
      initialized: false,
      entries: {},
      deliveryRetryAt: 0,
      scanRetryAt: 0,
    };
  }
  const value = record(JSON.parse(raw));
  if (
    value.digestLastAt !== undefined &&
    (typeof value.digestLastAt !== 'number' ||
      !Number.isFinite(value.digestLastAt) ||
      value.digestLastAt < 0)
  ) {
    throw new Error('Corrupt digest schedule state');
  }
  if (
    value.version !== 2 ||
    value.scope !== identity ||
    typeof value.initialized !== 'boolean' ||
    typeof value.deliveryRetryAt !== 'number' ||
    typeof value.scanRetryAt !== 'number'
  ) {
    throw new Error('State incompatible with configuration; restore it or choose a new STATE_FILE');
  }
  for (const [id, rawEntry] of Object.entries(record(value.entries))) {
    const entry = record(rawEntry);
    if (entry.unavailable !== undefined && entry.unavailable !== true)
      throw new Error('Invalid availability marker');
    if (typeof entry.firstChanged !== 'number' || typeof entry.lastChanged !== 'number')
      throw new Error('Corrupt state');
    for (const key of ['current', 'delivered']) {
      if (entry[key] === null) continue;
      const item = record(entry[key]);
      if (
        item.id !== id ||
        typeof item.title !== 'string' ||
        typeof item.bodyHash !== 'string' ||
        typeof item.archived !== 'boolean'
      )
        throw new Error('Corrupt snapshot');
      record(item.fields);
      record(item.properties);
    }
  }
  return value as unknown as State;
}

/** Same-directory atomic replacement, with private permissions and durable file contents. */
export async function saveState(file: string, state: State): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  const handle = await open(temp, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(state));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temp, file);
  const directory = await open(dirname(file), 'r');
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

/** An OS-owned loopback socket releases automatically after a crash; no stale lock files. */
export async function acquireLock(port: number): Promise<Server> {
  const server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once('error', () =>
      reject(new Error('Single-instance lock unavailable; another monitor may be running')),
    );
    server.listen(port, '127.0.0.1', resolve);
  });
  return server;
}
