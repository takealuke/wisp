import { Client, Events, MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import type { BotConfig } from './config.js';
import { digestMessage, type NotificationMessage } from './discord.js';
import { requestJson, type RequestOptions } from './http.js';
import type { State } from './model.js';

export interface SummaryView {
  state: State;
  lastScanAt?: number;
}
export interface SummaryReply {
  content?: string;
  embeds?: NotificationMessage['embeds'];
  allowedMentions: { parse: [] };
}

/** Pure preview: never acknowledges changes or advances the digest schedule. */
export function summaryReply(view: SummaryView, spaceId: string): SummaryReply {
  const { state, lastScanAt } = view;
  const allowedMentions = { parse: [] as [] };
  if (state.scanRetryAt) {
    return {
      content: 'Wisp is retrying a failed scan. Previews will resume after a complete scan.',
      allowedMentions,
    };
  }
  if (!state.initialized || lastScanAt === undefined) {
    return {
      content: 'Wisp is waiting for a complete scan. Please try again shortly.',
      allowedMentions,
    };
  }
  const digest = digestMessage(state, spaceId, { at: lastScanAt, city: 'Latest' });
  const scanNote = `Latest completed scan: <t:${Math.floor(lastScanAt / 1000)}:R>.`;
  if (!digest)
    return { content: `No changes to show since the last digest.\n${scanNote}`, allowedMentions };
  const embed = digest.embeds[0]!;
  embed.title = '📋 Latest summary';
  embed.footer = { text: 'Wisp • Private preview • Scheduled digests unchanged' };
  return { content: scanNote, embeds: digest.embeds, allowedMentions };
}

type SummaryInteraction = Pick<
  ChatInputCommandInteraction,
  'guildId' | 'channelId' | 'reply' | 'deferReply' | 'editReply'
>;

/** Reject other servers, channels and DMs before reading any Anytype state; defer privately first. */
export async function handleSummary(
  interaction: SummaryInteraction,
  config: BotConfig,
  spaceId: string,
  read: () => SummaryView,
): Promise<void> {
  if (interaction.guildId !== config.guildId || interaction.channelId !== config.channelId) {
    await interaction.reply({
      content: 'Use /summary in the configured Wisp channel.',
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await interaction.editReply(summaryReply(read(), spaceId));
}

/** Upsert only /summary, leaving any other application commands untouched. */
export async function registerSummary(config: BotConfig, options: RequestOptions): Promise<void> {
  const headers = { Authorization: `Bot ${config.token}`, 'Content-Type': 'application/json' };
  const application = (await requestJson(
    'https://discord.com/api/v10/oauth2/applications/@me',
    { headers },
    options,
  )) as { id?: string };
  if (application?.id !== config.applicationId)
    throw new Error('Discord application ID does not match the bot token');
  await requestJson(
    `https://discord.com/api/v10/applications/${config.applicationId}/guilds/${config.guildId}/commands`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'summary',
        description: 'Privately preview changes pending for the next Wisp digest',
        type: 1,
      }),
    },
    options,
  );
}

/** Discord.js handles Gateway heartbeats/reconnects; no privileged intents needed.
 * SDK exceptions may carry request data, so only fixed messages reach the log.
 */
export async function startSummaryBot(
  config: BotConfig,
  spaceId: string,
  read: () => SummaryView,
  signal: AbortSignal,
): Promise<() => void> {
  const client = new Client({ intents: [] });
  const stop = () => {
    client.destroy();
  };
  signal.addEventListener('abort', stop, { once: true });
  client.on(Events.Error, () => console.error('Discord command connection error.'));
  client.on(Events.ShardError, () => console.error('Discord command gateway error; reconnecting.'));
  client.on(Events.InteractionCreate, (interaction) => {
    if (!interaction.isChatInputCommand() || interaction.commandName !== 'summary') return;
    void handleSummary(interaction, config, spaceId, read).catch(() => {
      console.error('Could not answer /summary; please try again.');
    });
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), 30000);
      client.once(Events.ClientReady, () => {
        if (client.application?.id !== config.applicationId)
          reject(new Error('application mismatch'));
        else resolve();
      });
      void client.login(config.token).catch(reject);
    });
    signal.throwIfAborted();
    console.log('Discord /summary listener connected.');
  } catch {
    stop();
    signal.removeEventListener('abort', stop);
    throw new Error(
      'Discord command login failed; check the bot token, application ID, and network connection',
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
  return () => {
    signal.removeEventListener('abort', stop);
    stop();
  };
}
