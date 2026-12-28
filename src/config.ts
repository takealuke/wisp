import { resolve } from 'node:path';

export interface BotConfig {
  token: string;
  applicationId: string;
  guildId: string;
  channelId: string;
}

/** All four settings are required when enabling the optional summary command. */
export function botConfig(env: NodeJS.ProcessEnv = process.env): BotConfig | undefined {
  const keys = [
    'DISCORD_BOT_TOKEN',
    'DISCORD_APPLICATION_ID',
    'DISCORD_GUILD_ID',
    'DISCORD_CHANNEL_ID',
  ] as const;
  if (!keys.some((key) => env[key]?.trim())) return undefined;
  for (const key of keys) {
    if (!env[key]?.trim()) throw new Error(`Set ${key} to enable /summary`);
    if (key !== 'DISCORD_BOT_TOKEN' && !/^\d{17,20}$/.test(env[key]!.trim()))
      throw new Error(`Invalid ${key}`);
  }
  return {
    token: env.DISCORD_BOT_TOKEN!.trim(),
    applicationId: env.DISCORD_APPLICATION_ID!.trim(),
    guildId: env.DISCORD_GUILD_ID!.trim(),
    channelId: env.DISCORD_CHANNEL_ID!.trim(),
  };
}

export interface Config {
  apiUrl: string;
  apiKey: string;
  spaceId: string;
  webhook: string;
  pollMs: number;
  digestZones: string[];
  requestIntervalMs: number;
  timeoutMs: number;
  stateFile: string;
  lockPort: number;
  ignoredKeys: string[];
}

/** Parse only non-secret settings here so helper commands need fewer credentials. */
export function config(env: NodeJS.ProcessEnv = process.env): Config {
  const integer = (key: string, fallback: number, minimum = 1): number => {
    const value = Number(env[key] ?? fallback);
    if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`Invalid ${key}`);
    return value;
  };
  const api = new URL(env.ANYTYPE_API_URL || 'http://127.0.0.1:31009');
  if (
    !['http:', 'https:'].includes(api.protocol) ||
    api.username ||
    api.password ||
    api.search ||
    api.hash ||
    api.pathname !== '/'
  ) {
    throw new Error('ANYTYPE_API_URL must be an HTTP(S) origin without credentials or a path');
  }
  if (api.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(api.hostname)) {
    throw new Error('Use HTTPS for a non-local Anytype API');
  }
  const result: Config = {
    apiUrl: api.origin,
    apiKey: env.ANYTYPE_API_KEY || '',
    spaceId: env.ANYTYPE_SPACE_ID || '',
    webhook: env.DISCORD_WEBHOOK_URL || '',
    pollMs: integer('POLL_INTERVAL_MS', 30000),
    digestZones: (env.DIGEST_TIME_ZONES ?? 'UTC').split(',').map((zone) => zone.trim()),
    requestIntervalMs: integer('ANYTYPE_REQUEST_INTERVAL_MS', 1100),
    timeoutMs: integer('REQUEST_TIMEOUT_MS', 15000),
    stateFile: resolve(env.STATE_FILE || './data/state-v2.json'),
    lockPort: integer('LOCK_PORT', 31019),
    ignoredKeys: (
      env.IGNORE_PROPERTY_KEYS ?? 'last_opened_date,last_modified_date,last_modified_by'
    )
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
  if (result.lockPort > 65535) throw new Error('Invalid lock port');
  return result;
}

export function requireAnytype(c: Config, space = true): void {
  if (!c.apiKey || (space && !c.spaceId))
    throw new Error('Set ANYTYPE_API_KEY and ANYTYPE_SPACE_ID in .env');
}

/** Reject accidental token disclosure to a non-Discord destination. */
export function webhookUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Set DISCORD_WEBHOOK_URL in .env');
  }
  if (
    url.protocol !== 'https:' ||
    !['discord.com', 'canary.discord.com', 'ptb.discord.com'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    !/^\/api(?:\/v\d+)?\/webhooks\/\d+\/[\w-]+$/.test(url.pathname)
  ) {
    throw new Error('DISCORD_WEBHOOK_URL must be an official Discord webhook URL');
  }
  url.searchParams.set('wait', 'true');
  return url.toString();
}
