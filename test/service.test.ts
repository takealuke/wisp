import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config, webhookUrl } from '../src/config.js';
import { HttpError, requestJson, retryDelay, type Transport } from '../src/http.js';
import { snapshot, reconcile, pending, stable, type State } from '../src/model.js';
import { Anytype } from '../src/anytype.js';
import { digestMessage, send, objectLink } from '../src/discord.js';
import { loadState, saveState, scope, acquireLock } from '../src/store.js';

const c = config({
  ANYTYPE_API_KEY: 'secret',
  ANYTYPE_SPACE_ID: 'space',
  DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/123/secret',
});
// Fixture follows the published AnyBlock 2.0 document, not the v1 wrapper.
const raw = (name = 'Decision', status = 'Proposed', body = 'body') => ({
  formatVersion: '2.0',
  id: 'one',
  etag: 'revision-1',
  type: 'page',
  properties: { name, decision_status: [status], last_opened_date: new Date().toISOString() },
  blocks: [{ id: 'block-1', type: 'paragraph', text: body }],
});
const snap = (status = 'Proposed') => snapshot(raw('Decision', status), c.ignoredKeys);
const empty = (): State => ({
  version: 2,
  scope: scope(c),
  initialized: false,
  entries: {},
  scanRetryAt: 0,
  deliveryRetryAt: 0,
});
const baseline = () => reconcile(empty(), { one: snap() }, 0);
const response = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const cardFor = (state: State) => digestMessage(state, 'space', { city: 'UTC', at: 0 })!.embeds[0]!;
const noWait = async () => {};

test('first startup is silent; new objects and property updates become pending', () => {
  const first = baseline();
  assert.equal(pending(first.entries.one!), false);
  const updated = reconcile(first, { one: snap('Accepted'), two: { ...snap(), id: 'two' } }, 100);
  assert.equal(pending(updated.entries.one!), true);
  assert.equal(pending(updated.entries.two!), true);
  assert.equal(pending(first.entries.one!), false, 'reconciliation does not mutate input');
  assert.match(cardFor(updated).description, /Updated · properties/);
  assert.doesNotMatch(cardFor(updated).description, /Proposed|Accepted/);
});

test('multiple edits preserve change times and a full reversion cancels delivery', () => {
  let state = reconcile(baseline(), { one: snap('A') }, 100);
  state = reconcile(state, { one: snap('B') }, 200);
  assert.equal(state.entries.one!.firstChanged, 100);
  assert.equal(state.entries.one!.lastChanged, 200);
  state = reconcile(state, { one: snap() }, 300);
  assert.equal(pending(state.entries.one!), false);
});

test('body-only edits detected; read timestamps and property ordering ignored', () => {
  const a = raw(),
    b = raw();
  b.properties = Object.fromEntries(Object.entries(b.properties).reverse()) as typeof b.properties;
  b.etag = 'revision-2';
  assert.equal(stable(snapshot(a, c.ignoredKeys)), stable(snapshot(b, c.ignoredKeys)));
  assert.notEqual(
    stable(snap()),
    stable(snapshot(raw('Decision', 'Proposed', 'new body'), c.ignoredKeys)),
  );
  assert.throws(() => snapshot({ id: 'one', properties: [] }, []), /Incomplete/);
});

test('v2 empty documents, archive property, and ordered blocks are normalized correctly', () => {
  const minimal = { formatVersion: '2.0', id: 'one', etag: 'e1' };
  assert.equal(snapshot(minimal, []).title, 'Untitled');
  assert.equal(
    stable(snapshot(minimal, [])),
    stable(snapshot({ ...minimal, properties: {}, blocks: [] }, [])),
  );
  const archived = { ...raw(), properties: { ...raw().properties, is_archived: true } };
  assert.equal(snapshot(archived, []).archived, true);
  const alternate = {
    ...raw(),
    property_internal_keys: { bin_flag: 'isArchived' },
    properties: { bin_flag: true },
  };
  assert.equal(snapshot(alternate, []).archived, true);
  const a = {
    ...raw(),
    blocks: [
      { id: 'a', type: 'paragraph', text: 'first' },
      { id: 'b', type: 'paragraph', text: 'second' },
    ],
  };
  const b = { ...a, blocks: [...a.blocks].reverse() };
  assert.notEqual(snapshot(a, []).bodyHash, snapshot(b, []).bodyHash);
  assert.notEqual(
    snapshot({ ...a, cover: { format: 'color', color: 'red' } }, []).fields.cover,
    null,
  );
  assert.throws(() => snapshot({ object: raw() }, []), /Incomplete/);
  assert.throws(
    () => snapshot({ ...raw(), warnings: [{ message: 'Unsupported block omitted' }] }, []),
    /warnings/,
  );
});

test('sort identity churn is silent without hiding configuration changes or mutating raw data', () => {
  const document = {
    ...raw(),
    blocks: [
      {
        id: 'block',
        views: [
          {
            id: 'view',
            sorts: [
              { id: 'generated-a', property: 'name', direction: 'asc' },
              { id: 'generated-b', property: 'status', direction: 'desc' },
            ],
          },
        ],
      },
    ],
  };
  const original = structuredClone(document);
  const first = snapshot(document, c.ignoredKeys);
  const changedIds = structuredClone(document);
  changedIds.blocks[0]!.views[0]!.sorts[0]!.id = 'fresh-id';
  const next = snapshot(changedIds, c.ignoredKeys);
  assert.equal(next.bodyHash, first.bodyHash);
  const state = reconcile(empty(), { one: first }, 0);
  assert.equal(pending(reconcile(state, { one: next }, 100).entries.one!), false);
  assert.deepEqual(document, original, 'hashing preserves the raw response');

  const edits: Array<(doc: typeof document) => void> = [
    (doc) => {
      doc.blocks[0]!.views[0]!.sorts[0]!.direction = 'desc';
    },
    (doc) => {
      doc.blocks[0]!.views[0]!.sorts[0]!.property = 'created';
    },
    (doc) => {
      doc.blocks[0]!.views[0]!.sorts.reverse();
    },
    (doc) => {
      doc.blocks[0]!.views[0]!.sorts.pop();
    },
    (doc) => {
      doc.blocks[0]!.views[0]!.sorts.push({ id: 'new', property: 'created', direction: 'asc' });
    },
    (doc) => {
      doc.blocks[0]!.id = 'different-block';
    },
    (doc) => {
      doc.blocks[0]!.views[0]!.id = 'different-view';
    },
  ];
  for (const edit of edits) {
    const edited = structuredClone(document);
    edit(edited);
    const result = snapshot(edited, c.ignoredKeys);
    assert.notEqual(result.bodyHash, first.bodyHash);
    assert.equal(pending(reconcile(state, { one: result }, 100).entries.one!), true);
  }
});

test('v1 state is rejected; an upgrade must establish a deliberate fresh baseline', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'notifier-upgrade-'));
  const file = join(dir, 'state.json');
  try {
    await writeFile(file, JSON.stringify({ ...baseline(), version: 1 }));
    await assert.rejects(loadState(file, scope(c)), /incompatible/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('space-restricted read-only key can list full IDs; access denial cannot overwrite baseline', async () => {
  const requests: string[] = [];
  const api = new Anytype(c, {
    timeoutMs: 100,
    pause: noWait,
    attempts: 1,
    fetcher: async (url, init) => {
      const u = new URL(String(url));
      requests.push(u.pathname);
      assert.equal(init?.method ?? 'GET', 'GET');
      if (u.pathname === '/v2/spaces') {
        assert.equal(u.searchParams.get('ids'), 'full');
        return response({
          data: [{ id: 'full-cid.replication-key', name: 'Demo Studio' }],
          has_more: false,
          has_not_granted_spaces: true,
        });
      }
      return response({ status: 403, code: 'forbidden' }, 403);
    },
  });
  assert.equal((await api.list('/spaces'))[0]!.name, 'Demo Studio');
  const state = baseline();
  await assert.rejects(api.scan(state), /403/);
  assert.equal(pending(state.entries.one!), false);
  assert.deepEqual(requests, ['/v2/spaces', '/v2/spaces/space']);
});

test('v2 listing warnings cannot commit a partial baseline', async () => {
  const api = new Anytype(c, {
    timeoutMs: 100,
    pause: noWait,
    fetcher: async () =>
      response({ data: [], has_more: false, warnings: [{ message: 'Store still loading' }] }),
  });
  await assert.rejects(api.list('/spaces'), /warnings/);
});

test('archive, restore, confirmed deletion and create-then-delete have correct semantics', () => {
  let state = reconcile(baseline(), { one: { ...snap(), archived: true } }, 100);
  assert.match(cardFor(state).description, /Archived/);
  state.entries.one!.delivered = state.entries.one!.current;
  state = reconcile(state, { one: snap() }, 200);
  assert.match(cardFor(state).description, /Restored/);
  state = reconcile(state, { one: null }, 300);
  assert.match(cardFor(state).description, /Deleted/);
  const transient = reconcile(
    reconcile(reconcile(empty(), {}, 0), { one: snap() }, 100),
    { one: null },
    200,
  );
  assert.equal(pending(transient.entries.one!), false);
});

test('atomic state survives restart including pending changes and cooldowns; corruption fails closed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'notifier-'));
  const file = join(dir, 'state.json');
  try {
    const state = reconcile(baseline(), { one: snap('Accepted') }, 123);
    state.deliveryRetryAt = 987654;
    await saveState(file, state);
    const loaded = await loadState(file, scope(c));
    assert.equal(
      stable(loaded),
      stable(state),
      'JSON persistence preserves values, not object prototypes',
    );
    assert.equal(pending(loaded.entries.one!), true);
    loaded.entries.one!.delivered = loaded.entries.one!.current;
    await saveState(file, loaded);
    assert.equal(pending((await loadState(file, scope(c))).entries.one!), false);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await readFile(file, 'utf8')).includes('secret'), false);
    await assert.rejects(loadState(file, 'wrong-scope'), /incompatible/);
    await writeFile(file, '{broken');
    await assert.rejects(loadState(file, scope(c)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('pagination uses returned row count, reads full objects, and preserves known IDs missing from listing', async () => {
  const paths: string[] = [];
  const fetcher: Transport = async (url, init) => {
    assert.equal(new Headers(init?.headers).get('Anytype-Version'), null);
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer secret');
    assert.equal(init?.method ?? 'GET', 'GET');
    assert.ok(new URL(String(url)).pathname.startsWith('/v2/'));
    const path = new URL(String(url)).pathname + new URL(String(url)).search;
    paths.push(path);
    if (path.endsWith('/spaces/space')) return response({ space: { id: 'space' } });
    if (path.includes('offset=0')) return response({ data: [{ id: 'two' }], has_more: true });
    if (path.includes('offset=1')) return response({ data: [{ id: 'three' }], has_more: false });
    assert.equal(new URL(String(url)).searchParams.get('ids'), 'full');
    const id = new URL(String(url)).pathname.split('/').at(-1);
    return response({ ...raw(), id });
  };
  const scan = await new Anytype(c, { timeoutMs: 100, fetcher, pause: noWait }).scan(baseline());
  assert.deepEqual(Object.keys(scan).sort(), ['one', 'three', 'two']);
  assert.ok(paths.some((path) => path.includes('offset=1')));
});

test('410 confirms deletion; 404 retains known state; 500 aborts the whole scan', async () => {
  for (const status of [410, 404, 500]) {
    const fetcher: Transport = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith('/spaces/space')) return response({ space: { id: 'space' } });
      if (path.endsWith('/objects')) return response({ data: [], has_more: false });
      return response({}, status);
    };
    const api = new Anytype(c, { timeoutMs: 100, fetcher, pause: noWait, attempts: 1 });
    const state = baseline();
    if (status === 500) await assert.rejects(api.scan(state), /500/);
    else {
      const scan = await api.scan(state);
      assert.equal(scan.one, status === 410 ? null : 'unavailable');
      assert.equal(reconcile(state, scan, 100).entries.one!.current === null, status === 410);
    }
    assert.equal(pending(state.entries.one!), false);
  }
});

test('malformed or non-advancing pagination cannot establish a baseline', async () => {
  const fetcher: Transport = async () => response({ data: [], has_more: true });
  await assert.rejects(
    new Anytype(c, { timeoutMs: 100, fetcher, pause: noWait }).list('/spaces'),
    /advance/,
  );
});

test('HTTP retries 429 and 503, honors fractional cooldown, and avoids retrying 401', async () => {
  let calls = 0;
  const delays: number[] = [];
  const fetcher: Transport = async () =>
    ++calls === 1
      ? response({ retry_after: 2.5 }, 429)
      : calls === 2
        ? response({}, 503)
        : response({ ok: true });
  assert.deepEqual(
    await requestJson(
      'https://example.invalid',
      {},
      {
        timeoutMs: 100,
        fetcher,
        pause: async (ms) => {
          delays.push(ms);
        },
      },
    ),
    { ok: true },
  );
  assert.equal(calls, 3);
  assert.ok(delays[0]! >= 2500);
  calls = 0;
  await assert.rejects(
    requestJson(
      'https://example.invalid',
      {},
      {
        timeoutMs: 100,
        fetcher: async () => {
          calls++;
          return response({}, 401);
        },
      },
    ),
    /401/,
  );
  assert.equal(calls, 1);
  assert.equal(retryDelay(new Headers({ 'retry-after': '2' }), { retry_after: 4 }), 4000);
  assert.equal(
    retryDelay(new Headers({ 'retry-after': 'Thu, 01 Jan 1970 00:00:10 GMT' }), {}, 0),
    10000,
  );
});

test('long cooldowns reach scheduler; network failures retry and redact details', async () => {
  await assert.rejects(
    requestJson(
      'https://example.invalid',
      {},
      {
        timeoutMs: 100,
        fetcher: async () => response({ retry_after: 120 }, 429),
      },
    ),
    (error) => error instanceof HttpError && error.retryMs === 120000,
  );
  let calls = 0;
  await assert.rejects(
    requestJson(
      'https://example.invalid',
      {},
      {
        timeoutMs: 100,
        pause: noWait,
        fetcher: async () => {
          calls++;
          throw new Error('secret-token');
        },
      },
    ),
    (error) => error instanceof Error && !error.message.includes('secret-token'),
  );
  assert.equal(calls, 4);
});

test('Discord payload is bounded, mention-safe and waits for server confirmation', async () => {
  const state = reconcile(
    baseline(),
    {
      one: {
        ...snap('Accepted'),
        title: '@everyone **spoof**',
        properties: Object.fromEntries(
          Array.from({ length: 40 }, (_, i) => [
            `p${i}`,
            { name: 'x'.repeat(200), value: 'y'.repeat(1000) },
          ]),
        ),
      },
    },
    100,
  );
  const content = digestMessage(state, 'space', { city: 'UTC', at: 0 })!;
  const card = content.embeds[0]!;
  assert.ok(card.description.length <= 4096);
  assert.ok(card.title.length <= 256);
  assert.ok(card.description.includes('https://object.any.coop/one?spaceId=space'));
  assert.ok(!card.description.includes('yyyyy'));
  let posted = false;
  await send(c.webhook, content, {
    timeoutMs: 100,
    fetcher: async (url, init) => {
      assert.equal(new URL(String(url)).searchParams.get('wait'), 'true');
      const payload = JSON.parse(String(init?.body));
      assert.deepEqual(payload.allowed_mentions, { parse: [] });
      assert.deepEqual(payload.embeds, content.embeds);
      assert.equal(payload.flags, undefined);
      posted = true;
      return response({ id: '444444444444444444' });
    },
  });
  assert.equal(posted, true);
  assert.throws(() => webhookUrl('https://example.com/api/webhooks/123/secret'));
});

test('new objects keep encoded browser links and test posts disable mentions', async () => {
  const state = reconcile(baseline(), { two: { ...snap(), id: 'two' } }, 1);
  assert.match(cardFor(state).description, /New object/);
  const link = new URL(objectLink('object/with?characters', 'space&value'));
  assert.equal(link.pathname, '/object%2Fwith%3Fcharacters');
  assert.equal(link.searchParams.get('spaceId'), 'space&value');
  await send(c.webhook, 'Test notification', {
    timeoutMs: 100,
    fetcher: async (_url, init) => {
      const payload = JSON.parse(String(init?.body));
      assert.equal(payload.content, 'Test notification');
      assert.equal(payload.embeds, undefined);
      assert.deepEqual(payload.allowed_mentions, { parse: [] });
      return response({ id: '444444444444444444' });
    },
  });
});

test('single-instance guard releases after close', async () => {
  const first = await acquireLock(0);
  const address = first.address();
  assert.ok(address && typeof address === 'object');
  await assert.rejects(acquireLock(address.port), /lock/);
  await new Promise<void>((resolve) => first.close(() => resolve()));
  const second = await acquireLock(address.port);
  await new Promise<void>((resolve) => second.close(() => resolve()));
});
