import test from 'node:test';
import assert from 'node:assert/strict';
import { createSchedule, acknowledgeDigest } from '../src/digest.js';
import { digestMessage } from '../src/discord.js';
import { snapshot, reconcile, pending, type State } from '../src/model.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { saveState, loadState } from '../src/store.js';

const dueDigestSlot = createSchedule(['America/New_York', 'Asia/Tokyo']);
const at = (date: string) => Date.parse(date);
const empty = (): State => ({
  version: 2,
  scope: 'test',
  initialized: false,
  entries: {},
  scanRetryAt: 0,
  deliveryRetryAt: 0,
});
const page = (name = 'Page', body = 'original') =>
  snapshot(
    {
      formatVersion: '2.0',
      id: 'page',
      properties: { name },
      blocks: [{ id: 'b', text: body }],
    },
    [],
  );

test('7 a.m. scheduling follows New York DST and Tokyo across dates', () => {
  const cases = [
    ['2026-11-22T11:59:59Z', '2026-11-22T12:00:00Z', 'New York'],
    ['2026-07-22T10:59:59Z', '2026-07-22T11:00:00Z', 'New York'],
    ['2026-11-22T21:59:59Z', '2026-11-22T22:00:00Z', 'Tokyo'],
    ['2026-03-08T06:00:00Z', '2026-03-08T11:00:00Z', 'New York'],
    ['2026-11-01T05:00:00Z', '2026-11-01T12:00:00Z', 'New York'],
  ];
  for (const [now, expected, city] of cases) {
    assert.deepEqual(dueDigestSlot(at(now!), at(expected!)), { at: at(expected!), city });
  }
  assert.deepEqual(dueDigestSlot(at('2026-11-22T12:00:00Z'), at('2026-11-22T22:00:00Z')), {
    at: at('2026-11-22T22:00:00Z'),
    city: 'Tokyo',
  });
});

test('due slots wait until scheduled time, catch up once, and do not repeat', () => {
  const cursor = at('2026-11-22T00:00:00Z');
  assert.equal(dueDigestSlot(cursor, at('2026-11-22T11:59:59Z')), undefined);
  assert.deepEqual(dueDigestSlot(cursor, at('2026-11-22T12:00:00Z')), {
    at: at('2026-11-22T12:00:00Z'),
    city: 'New York',
  });
  const caughtUp = dueDigestSlot(cursor, at('2026-11-25T23:00:00Z'))!;
  assert.deepEqual(caughtUp, { at: at('2026-11-25T22:00:00Z'), city: 'Tokyo' });
  assert.equal(dueDigestSlot(caughtUp.at, at('2026-11-25T23:00:00Z')), undefined);
});

test('digests coalesce edits, skip reversions, and acknowledge only on success', async () => {
  const slot = { at: at('2026-11-22T12:00:00Z'), city: 'New York' };
  let state = reconcile(empty(), { page: page() }, 0);
  state.digestLastAt = slot.at - 3600000;
  assert.equal(digestMessage(state, 'space', slot), undefined);
  state = reconcile(state, { page: page('Page', 'edit one') }, 100);
  state = reconcile(state, { page: page('Page', 'edit two') }, 200);
  const digest = digestMessage(state, 'space', slot)!;
  assert.match(digest.embeds[0]!.description, /1 object changed/);
  assert.match(digest.embeds[0]!.description, /Updated · content/);
  assert.match(digest.embeds[0]!.description, /https:\/\/object.any.coop\/page\?spaceId=space/);
  assert.equal(
    pending(state.entries.page!),
    true,
    'rendering or a failed send must not acknowledge',
  );
  const dir = await mkdtemp(join(tmpdir(), 'wisp-digest-'));
  try {
    const file = join(dir, 'state.json');
    await saveState(file, state);
    const restarted = await loadState(file, 'test');
    assert.equal(pending(restarted.entries.page!), true);
    assert.equal(restarted.digestLastAt, state.digestLastAt);
    acknowledgeDigest(restarted, slot);
    await saveState(file, restarted);
    const delivered = await loadState(file, 'test');
    assert.equal(pending(delivered.entries.page!), false);
    assert.equal(delivered.digestLastAt, slot.at);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  state = reconcile(state, { page: page() }, 300);
  assert.equal(digestMessage(state, 'space', slot), undefined, 'fully reverted edits are silent');
});

test('large digests remain one bounded card with explicit overflow and lifecycle totals', () => {
  let state = reconcile(empty(), {}, 0);
  const scan = Object.fromEntries(
    Array.from({ length: 100 }, (_, i) => [
      String(i),
      { ...page('Long page title '.repeat(15)), id: String(i) },
    ]),
  );
  state = reconcile(state, scan, 100);
  const digest = digestMessage(state, 'space', { at: 100, city: 'Tokyo' })!;
  assert.equal(digest.embeds.length, 1);
  const card = digest.embeds[0]!;
  assert.ok(card.description.length <= 4096);
  assert.match(card.description, /100 objects changed/);
  assert.match(card.description, /100 new object/);
  assert.match(card.description, /other changed objects/);
  acknowledgeDigest(state, { at: 100, city: 'Tokyo' });
  assert.ok(Object.values(state.entries).every((entry) => !pending(entry)));
  state = reconcile(state, { '0': null }, 200);
  const deletion = digestMessage(state, 'space', { at: 200, city: 'New York' })!.embeds[0]!;
  assert.match(deletion.description, /Deleted/);
  assert.ok(!deletion.description.includes('https://object.any.coop'));
});

test('quarter-hour offsets, identical slots, and invalid zones', () => {
  const due = createSchedule(['Asia/Kathmandu', 'Asia/Kathmandu']);
  const time = at('2026-03-10T01:15:00Z');
  assert.equal(due(time - 1000, time - 1), undefined);
  assert.deepEqual(due(time - 1000, time), { at: time, city: 'Kathmandu' });
  assert.equal(due(time, time + 60000), undefined);
  assert.throws(() => createSchedule(['Invalid/Zone']), RangeError);
});
