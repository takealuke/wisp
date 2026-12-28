import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageFlags } from 'discord.js';
import { botConfig, type BotConfig } from '../src/config.js';
import { handleSummary, registerSummary, summaryReply } from '../src/commands.js';
import { snapshot, reconcile, type State } from '../src/model.js';

const config: BotConfig = {
  token: 'test-token',
  applicationId: '111111111111111111',
  guildId: '222222222222222222',
  channelId: '333333333333333333',
};
const empty = (): State => ({
  version: 2,
  scope: 'test',
  initialized: false,
  entries: {},
  scanRetryAt: 0,
  deliveryRetryAt: 0,
});
const page = (body: string) =>
  snapshot(
    { formatVersion: '2.0', id: 'page', properties: { name: 'Test' }, blocks: [{ text: body }] },
    [],
  );
const baseline = () => reconcile(empty(), { page: page('original') }, 100);

test('optional command settings validate completeness and snowflake IDs without exposing secrets', () => {
  assert.equal(botConfig({}), undefined);
  assert.throws(() => botConfig({ DISCORD_BOT_TOKEN: 'secret' }), /Set DISCORD_APPLICATION_ID/);
  assert.throws(
    () => botConfig({ DISCORD_BOT_TOKEN: 'secret', DISCORD_APPLICATION_ID: 'bad' }),
    /Invalid DISCORD_APPLICATION_ID/,
  );
  assert.deepEqual(
    botConfig({
      DISCORD_BOT_TOKEN: config.token,
      DISCORD_APPLICATION_ID: config.applicationId,
      DISCORD_GUILD_ID: config.guildId,
      DISCORD_CHANNEL_ID: config.channelId,
    }),
    config,
  );
});

test('summary previews are bounded, read-only, and identify scan freshness', () => {
  assert.match(summaryReply({ state: baseline() }, 'space').content!, /a complete scan/);
  assert.match(
    summaryReply({ state: baseline(), lastScanAt: 1000 }, 'space').content!,
    /No changes to show/,
  );
  const state = reconcile(baseline(), { page: page('edited') }, 200);
  state.digestLastAt = 50;
  const original = JSON.stringify(state);
  const reply = summaryReply({ state, lastScanAt: 2000 }, 'space');
  assert.equal(reply.embeds![0]!.title, '📋 Latest summary');
  assert.match(reply.content!, /<t:2:R>/);
  assert.match(reply.embeds![0]!.description, /1 object changed/);
  assert.deepEqual(reply.allowedMentions, { parse: [] });
  assert.equal(
    JSON.stringify(state),
    original,
    'preview must not acknowledge or modify pending state',
  );
});

test('summary requires both configured server and channel before accessing state and always defers privately', async () => {
  const events: Array<[string, unknown]> = [];
  const fake = (guildId: string | null, channelId: string) =>
    ({
      guildId,
      channelId,
      reply: async (body: unknown) => {
        events.push(['reply', body]);
      },
      deferReply: async (body: unknown) => {
        events.push(['defer', body]);
      },
      editReply: async (body: unknown) => {
        events.push(['edit', body]);
      },
    }) as unknown as Parameters<typeof handleSummary>[0];
  for (const [guild, channel] of [
    [null, config.channelId],
    ['wrong', config.channelId],
    [config.guildId, 'wrong'],
  ] as const) {
    await handleSummary(fake(guild, channel), config, 'space', () => {
      throw new Error('must not access state');
    });
    const last = events.at(-1)!;
    assert.equal(last[0], 'reply');
    assert.equal((last[1] as { flags: number }).flags, MessageFlags.Ephemeral);
  }
  events.length = 0;
  await handleSummary(fake(config.guildId, config.channelId), config, 'space', () => {
    assert.equal(events[0]![0], 'defer');
    return { state: baseline(), lastScanAt: 1000 };
  });
  assert.deepEqual(
    events.map(([event]) => event),
    ['defer', 'edit'],
  );
  assert.equal((events[0]![1] as { flags: number }).flags, MessageFlags.Ephemeral);
});

test('registration checks token ownership and upserts only the summary command', async () => {
  const calls: string[] = [];
  await registerSummary(config, {
    timeoutMs: 100,
    fetcher: async (url, init) => {
      calls.push(String(url));
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bot test-token');
      if (calls.length === 1) return Response.json({ id: config.applicationId });
      assert.equal(init?.method, 'POST', 'do not bulk-overwrite other commands');
      assert.equal(JSON.parse(String(init?.body)).name, 'summary');
      return Response.json({ id: 'command' });
    },
  });
  assert.equal(
    calls[1],
    `https://discord.com/api/v10/applications/${config.applicationId}/guilds/${config.guildId}/commands`,
  );
  await assert.rejects(
    registerSummary(config, {
      timeoutMs: 100,
      fetcher: async () => Response.json({ id: 'wrong' }),
    }),
    /does not match/,
  );
});
