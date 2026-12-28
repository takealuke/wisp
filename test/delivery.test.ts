import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deliverSlot } from '../src/delivery.js';
import { pending, reconcile, snapshot } from '../src/model.js';
import { loadState, saveState } from '../src/store.js';
import { Anytype } from '../src/anytype.js';
import { config } from '../src/config.js';

const target = config({
  ANYTYPE_SPACE_ID: 'studio',
  DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/123/mock',
});
const slot = { city: 'UTC', at: 100 };

test('ambiguous webhook success survives restart and a confirmed retry clears pending work', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'wisp-recovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'state.json');
  const initial = reconcile(await loadState(file, 'test'), {}, 0);
  const page = snapshot(
    { formatVersion: '2.0', id: 'p', properties: { name: 'Board', private_note: 'SENTINEL' } },
    [],
  );
  const state = reconcile(initial, { p: page }, 1);
  await saveState(file, state);
  for (const response of [
    new Response(null, { status: 204 }),
    Response.json({ id: 'invalid' }),
    Response.json({}, { status: 503 }),
  ]) {
    const result = await deliverSlot(state, slot, target, {
      timeoutMs: 500,
      attempts: 1,
      fetcher: async () => response,
    });
    assert.equal(result, 'retry');
    assert.equal(state.digestLastAt, undefined);
    assert.ok(state.deliveryRetryAt > Date.now());
    assert.ok(pending(state.entries.p!));
  }
  await saveState(file, state);
  const restarted = await loadState(file, 'test');
  assert.equal(restarted.deliveryRetryAt, state.deliveryRetryAt);
  const outcome = await deliverSlot(restarted, slot, target, {
    timeoutMs: 500,
    fetcher: async (_, init) => {
      assert.doesNotMatch(String(init?.body), /SENTINEL/);
      return Response.json({ id: '111111111111111111' });
    },
  });
  assert.equal(outcome, 'sent');
  await saveState(file, restarted);
  const final = await loadState(file, 'test');
  assert.equal(final.digestLastAt, slot.at);
  assert.equal(final.deliveryRetryAt, 0);
  assert.equal(pending(final.entries.p!), false);
  assert.equal(
    await deliverSlot(final, { ...slot, at: 200 }, target, {
      timeoutMs: 500,
      fetcher: async () => assert.fail('unexpected send'),
    }),
    'empty',
  );
});

test('invalid Anytype responses do not log private fields or object identifiers', async (t) => {
  const logs: unknown[][] = [];
  for (const key of ['log', 'warn', 'error'] as const)
    t.mock.method(console, key, (...args: unknown[]) => logs.push(args));
  const api = new Anytype(target, {
    timeoutMs: 500,
    fetcher: async () => Response.json({ formatVersion: 'bad', name: 'SENTINEL' }),
  });
  await assert.rejects(api.object('SENTINEL'), /Incomplete/);
  assert.deepEqual(logs, []);
});
