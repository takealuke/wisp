import type { Config } from './config.js';
import { acknowledgeDigest, type DigestSlot } from './digest.js';
import { digestMessage, send } from './discord.js';
import { HttpError, type RequestOptions } from './http.js';
import type { State } from './model.js';

/** Caller serializes scans and durably saves the result before the next tick.
 * A timeout after acceptance can duplicate a digest. Never discard uncertain work.
 */
export async function deliverSlot(
  state: State,
  slot: DigestSlot,
  target: Pick<Config, 'spaceId' | 'webhook'>,
  options: RequestOptions,
): Promise<'sent' | 'empty' | 'retry'> {
  const digest = digestMessage(state, target.spaceId, slot);
  if (digest) {
    try {
      await send(target.webhook, digest, options);
    } catch (error) {
      options.signal?.throwIfAborted();
      const permanent = error instanceof HttpError && !error.transient;
      const cooldown = error instanceof HttpError ? error.retryMs : 0;
      state.deliveryRetryAt = Date.now() + Math.max(permanent ? 3600000 : 60000, cooldown);
      return 'retry';
    }
  }
  acknowledgeDigest(state, slot);
  return digest ? 'sent' : 'empty';
}
