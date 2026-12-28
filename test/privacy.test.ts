import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Anytype } from '../src/anytype.js';
import { summaryReply } from '../src/commands.js';
import { config } from '../src/config.js';
import { deliverSlot } from '../src/delivery.js';
import { digestMessage } from '../src/discord.js';
import { pending, reconcile, snapshot, type State } from '../src/model.js';
import { loadState, saveState } from '../src/store.js';

const target = config({
  ANYTYPE_SPACE_ID: 'studio',
  DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/123/mock',
});
const slot = { city: 'UTC', at: 100 };
const empty: State = {
  version: 2,
  scope: 'test',
  initialized: false,
  entries: {},
  scanRetryAt: 0,
  deliveryRetryAt: 0,
};
const page = (name: string, id = 'hidden') => ({ formatVersion: '2.0', id, properties: { name } });
const baseline = reconcile(empty, { hidden: snapshot(page('Original'), []) }, 1);
const edited = reconcile(baseline, { hidden: snapshot(page('Confidential'), []) }, 2);

/** Listing includes the page even when the subsequent object read fails. */
async function scan(state: State, status: number, name = 'Confidential') {
  const api = new Anytype(target, {
    timeoutMs: 500,
    attempts: 1,
    pause: async () => {},
    fetcher: async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith('/studio')) return Response.json({ id: 'studio' });
      if (path.endsWith('/objects'))
        return Response.json({ data: [{ id: 'hidden' }], has_more: false });
      if (path.endsWith('/visible')) return Response.json(page('Public', 'visible'));
      assert.ok(path.endsWith('/hidden'));
      return Response.json(status === 200 ? page(name) : {}, { status });
    },
  });
  return reconcile(state, await api.scan(state), 3);
}

const preview = (state: State) => summaryReply({ state, lastScanAt: 3 }, 'studio');

test('404 keeps a pending edit private across an empty slot and restart until the same page returns', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wisp-private-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'state.json');
  const hidden = await scan(edited, 404);
  assert.equal(digestMessage(hidden, 'studio', slot), undefined);
  assert.equal(preview(hidden).embeds, undefined);
  let posts = 0;
  const result = await deliverSlot(hidden, slot, target, {
    timeoutMs: 500,
    attempts: 1,
    fetcher: async () => {
      posts++;
      return Response.json({});
    },
  });
  assert.equal(posts, 0);
  assert.equal(result, 'empty');
  assert.equal(hidden.digestLastAt, slot.at);
  await saveState(file, hidden);
  const restored = await loadState(file, 'test');
  assert.equal(preview(restored).embeds, undefined);
  assert.ok(pending(restored.entries.hidden!));
  assert.deepEqual(restored.entries.hidden!.delivered, edited.entries.hidden!.delivered);
  const visible = await scan(restored, 200);
  assert.match(preview(visible).embeds![0]!.description, /Confidential/);
  assert.equal(preview(restored).embeds, undefined, 'recovery must not mutate prior state');
});

test('mixed digest and summary count and acknowledge only available changes', async () => {
  const mixed = reconcile(edited, { visible: snapshot(page('Public', 'visible'), []) }, 2);
  const hidden = await scan(mixed, 404);
  const previewBody = JSON.stringify(preview(hidden));
  let payload = '';
  const result = await deliverSlot(hidden, slot, target, {
    timeoutMs: 500,
    fetcher: async (_, init) => {
      payload = String(init?.body);
      return Response.json({ id: '111111111111111111' });
    },
  });
  assert.equal(result, 'sent');
  for (const body of [previewBody, payload]) {
    assert.match(body, /1 object changed/);
    assert.match(body, /Public/);
    assert.doesNotMatch(body, /Confidential|Original|hidden/);
  }
  assert.ok(pending(hidden.entries.hidden!));
  assert.equal(pending(hidden.entries.visible!), false);
  const recovered = await scan(hidden, 200, 'Revised');
  const description = preview(recovered).embeds![0]!.description;
  assert.match(description, /Revised/);
  assert.doesNotMatch(description, /Public|Confidential/);
});

test('a reversion during repeated 404s is silent on recovery; initial 404 and forbidden reads fail closed', async () => {
  await assert.rejects(scan(empty, 404), /404/);
  await assert.rejects(scan(edited, 403), /403/);
  const hidden = await scan(await scan(edited, 404), 404);
  assert.equal(preview(hidden).embeds, undefined);
  assert.equal(preview(await scan(hidden, 200, 'Original')).embeds, undefined);
});

test('in-progress and failed scans cannot expose a cached preview', () => {
  assert.equal(summaryReply({ state: edited }, 'studio').embeds, undefined);
  const reply = preview({ ...edited, scanRetryAt: 4000 });
  assert.equal(reply.embeds, undefined);
  assert.match(reply.content!, /retrying/);
});

test('a hidden new page remains pending after recovery and a confirmed deletion keeps its original semantics', async () => {
  const created = reconcile(
    { ...empty, initialized: true },
    { hidden: snapshot(page('New page'), []) },
    1,
  );
  const unavailable = await scan(created, 404);
  assert.equal(preview(unavailable).embeds, undefined);
  assert.match(
    preview(await scan(unavailable, 200, 'New page')).embeds![0]!.description,
    /New object/,
  );
  assert.equal(preview(await scan(unavailable, 410)).embeds, undefined);
  const deleted = await scan(await scan(edited, 404), 410);
  const description = preview(deleted).embeds![0]!.description;
  assert.match(description, /Deleted/);
  assert.doesNotMatch(description, /Confidential|object.any.coop/);
});

test('legacy v2 state remains readable and invalid availability markers fail closed', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wisp-marker-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'state.json');
  await saveState(file, edited);
  const legacy = await loadState(file, 'test');
  assert.match(preview(legacy).embeds![0]!.description, /Confidential/);
  await writeFile(
    file,
    JSON.stringify({
      ...legacy,
      entries: { hidden: { ...legacy.entries.hidden, unavailable: 'bad' } },
    }),
  );
  await assert.rejects(loadState(file, 'test'), /availability marker/);
});
