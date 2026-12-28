import { deliverSlot } from './delivery.js';
import { botConfig, config, requireAnytype, webhookUrl } from './config.js';
import { registerSummary, startSummaryBot } from './commands.js';
import { Anytype } from './anytype.js';
import { send } from './discord.js';
import { HttpError, sleep } from './http.js';
import { reconcile } from './model.js';
import { createSchedule } from './digest.js';
import { acquireLock, loadState, saveState, scope } from './store.js';

/** Only controlled messages are logged: never fetch exceptions containing webhook tokens. */
function failure(area: string, error: unknown): void {
  console.error(
    `${new Date().toISOString()} ${area}: ${error instanceof HttpError ? error.message : 'request or validation failed'}; retry scheduled.`,
  );
}

async function main(): Promise<void> {
  const c = config();
  const command = process.argv[2] ?? 'run';
  const controller = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => controller.abort());
  const options = { timeoutMs: c.timeoutMs, signal: controller.signal };
  if (command === 'register-commands') {
    const bot = botConfig();
    if (!bot) throw new Error('Set Discord bot settings in .env first');
    await registerSummary(bot, options);
    console.log('/summary registered in the configured Discord server.');
    return;
  }
  const api = new Anytype(c, options);
  if (command === 'test-notification') {
    await send(
      c.webhook,
      '**Anytype notifier test**\nWebhook connection succeeded. No synchronization state was changed.',
      options,
    );
    console.log('Test notification sent.');
    return;
  }
  requireAnytype(c, command !== 'spaces');
  if (command === 'spaces') {
    console.log(
      JSON.stringify(
        (await api.list('/spaces')).map((s) => ({ id: s.id, name: s.name })),
        null,
        2,
      ),
    );
    return;
  }
  if (command !== 'run') throw new Error('Unknown command');
  webhookUrl(c.webhook);
  const dueDigestSlot = createSchedule(c.digestZones);
  const lock = await acquireLock(c.lockPort);
  let stopBot: (() => void) | undefined;
  try {
    let state = await loadState(c.stateFile, scope(c));
    let lastScanAt: number | undefined;
    const bot = botConfig();
    if (bot)
      stopBot = await startSummaryBot(
        bot,
        c.spaceId,
        () => ({ state, lastScanAt }),
        controller.signal,
      );
    // Existing pending changes survive migration, but wait for the next morning slot.
    if (state.digestLastAt === undefined) {
      state.digestLastAt = Date.now();
      await saveState(c.stateFile, state);
    }
    let nextScan = 0,
      scanFailures = 0;
    console.log(
      'Monitoring started. Digests at 07:00 in configured time zones; empty digests skipped.',
    );
    while (!controller.signal.aborted) {
      if (Date.now() >= Math.max(nextScan, state.scanRetryAt)) {
        // Hide cached previews while access is being rechecked, even on a partial scan.
        lastScanAt = undefined;
        let scanned: Awaited<ReturnType<Anytype['scan']>> | undefined;
        try {
          scanned = await api.scan(state);
        } catch (error) {
          if (controller.signal.aborted) break;
          failure('Anytype', error);
          const backoff = Math.min(300000, c.pollMs * 2 ** Math.min(scanFailures++, 5));
          state.scanRetryAt =
            Date.now() + Math.max(backoff, error instanceof HttpError ? error.retryMs : 0);
          await saveState(c.stateFile, state);
        }
        if (scanned) {
          const baseline = !state.initialized;
          state = reconcile(state, scanned, Date.now());
          state.scanRetryAt = 0;
          await saveState(c.stateFile, state); // Persistence failures are fatal, never swallowed as API failures.
          lastScanAt = Date.now();
          if (baseline)
            console.log(
              `Baseline saved: ${Object.keys(state.entries).length} objects; no notifications sent.`,
            );
          scanFailures = 0;
        }
        nextScan = Date.now() + c.pollMs;
      }
      // A failed scan retains pending data and delays delivery until scanning recovers.
      const slot = dueDigestSlot(state.digestLastAt!, Date.now());
      if (
        slot &&
        state.initialized &&
        state.scanRetryAt === 0 &&
        Date.now() >= state.deliveryRetryAt
      ) {
        const outcome = await deliverSlot(state, slot, c, options);
        await saveState(c.stateFile, state);
        console.log('Digest outcome:', outcome);
      }
      await sleep(500, controller.signal);
    }
  } finally {
    stopBot?.();
    lock.close();
  }
}

main().catch((error) => {
  if (error instanceof Error && error.name === 'AbortError') return;
  // Parser errors may contain state excerpts. Never print arbitrary error text.
  console.error(
    'Wisp stopped. Check configuration, state permissions, lock port and service access.',
  );
  process.exitCode = 1;
});
