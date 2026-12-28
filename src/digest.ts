import { eligibleForDigest, type State } from './model.js';

export interface DigestSlot {
  at: number;
  city: string;
}
const minute = 60_000;
const horizon = 48 * 60 * minute;

/** Search wall-clock minutes to handle DST and fractional UTC offsets.
 * Cache the latest morning so idle polling only checks newly elapsed minutes.
 */
export function createSchedule(zones: string[]) {
  if (!zones.length || zones.length > 12) throw new Error('Expected 1–12 digest time zones');
  const clocks = zones.map((timeZone) => ({
    city: timeZone.split('/').at(-1)!.replaceAll('_', ' '),
    formatter: new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }),
  }));
  let cached: DigestSlot | undefined;
  let through = -Infinity;

  /** After downtime only the latest slot matters. Simultaneous slots share a digest. */
  return function dueDigestSlot(lastAt: number, now: number): DigestSlot | undefined {
    const current = Math.floor(now / minute) * minute;
    if (current < through) {
      cached = undefined;
      through = -Infinity;
    }
    for (let at = current; at > Math.max(through, current - horizon); at -= minute) {
      const match = clocks.find((clock) => clock.formatter.format(at) === '07:00');
      if (match) {
        cached = { at, city: match.city };
        break;
      }
    }
    through = current;
    return cached && cached.at > lastAt ? cached : undefined;
  };
}

/** Commit only after Discord accepts the digest (or an empty slot is skipped). */
export function acknowledgeDigest(state: State, slot: DigestSlot): void {
  for (const entry of Object.values(state.entries)) {
    if (eligibleForDigest(entry)) entry.delivered = structuredClone(entry.current);
  }
  state.digestLastAt = slot.at;
  state.deliveryRetryAt = 0;
}
