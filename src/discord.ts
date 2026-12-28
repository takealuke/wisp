import { webhookUrl } from './config.js';
import { requestJson, type RequestOptions } from './http.js';
import { eligibleForDigest, stable, type Entry, type State } from './model.js';
import type { DigestSlot } from './digest.js';

/** Escape user-authored Markdown and suppress notifications via allowed_mentions below. */
function text(value: string, max = 180): string {
  return value
    .replace(/[\r\n]/g, ' ')
    .replace(/([\\`*_{}\[\]()<>~|])/g, '\\$1')
    .slice(0, max);
}
export interface NotificationMessage {
  embeds: Array<{
    title: string;
    description: string;
    color: number;
    url?: string;
    footer: { text: string };
  }>;
}

const styles = {
  'New object': { symbol: '✨' },
  Updated: { symbol: '✏️' },
  Archived: { symbol: '📦' },
  Restored: { symbol: '↩️' },
  Deleted: { symbol: '🗑️' },
};

/** Lifecycle labels describe the net change since the previous delivery. */
function changeKind(entry: Entry): keyof typeof styles {
  const before = entry.delivered,
    after = entry.current;
  return !after
    ? 'Deleted'
    : !before
      ? 'New object'
      : before.archived !== after.archived
        ? after.archived
          ? 'Archived'
          : 'Restored'
        : 'Updated';
}

/** Anytype's browser landing page hands the object link to the installed app. */
export function objectLink(objectId: string, spaceId: string): string {
  return `https://object.any.coop/${encodeURIComponent(objectId)}?spaceId=${encodeURIComponent(spaceId)}`;
}

/** Concise change categories rather than a full per-property diff for each page. */
function digestDetails(entry: Entry): string {
  const before = entry.delivered,
    after = entry.current;
  if (!before || !after) return '';
  const changes: string[] = [];
  if (before.title !== after.title) changes.push('renamed');
  if (before.bodyHash !== after.bodyHash) changes.push('content');
  if (stable(before.properties) !== stable(after.properties)) changes.push('properties');
  if (stable(before.fields) !== stable(after.fields) && before.title === after.title)
    changes.push('metadata');
  return changes.length ? ` · ${changes.join(', ')}` : '';
}

/** One bounded card per scheduled digest, including counts for every eligible change.
 * Long digests show an explicit overflow count instead of flooding the channel.
 * This summarizes net changes, not every intermediate edit or edit authorship.
 */
export function digestMessage(
  state: State,
  spaceId: string,
  slot: DigestSlot,
): NotificationMessage | undefined {
  const entries = Object.values(state.entries).filter(eligibleForDigest);
  if (!entries.length) return undefined;
  entries.sort((a, b) =>
    (a.current ?? a.delivered)!.title.localeCompare((b.current ?? b.delivered)!.title),
  );
  const counts = new Map<keyof typeof styles, number>();
  for (const entry of entries) {
    const kind = changeKind(entry);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const totals = [...counts]
    .map(([kind, count]) => `${styles[kind].symbol} ${count} ${kind.toLowerCase()}`)
    .join(' · ');
  let description = `**${entries.length} object${entries.length === 1 ? '' : 's'} changed**\n${totals}\n\n`;
  let shown = 0;
  for (const entry of entries) {
    const item = (entry.current ?? entry.delivered)!;
    const kind = changeKind(entry);
    const title = text(item.title, 100);
    const label = entry.current ? `[${title}](${objectLink(item.id, spaceId)})` : title;
    const line = `${styles[kind].symbol} ${label} — ${kind}${digestDetails(entry)}\n`;
    if (description.length + line.length > 3700) break;
    description += line;
    shown++;
  }
  if (shown < entries.length)
    description += `\n…plus ${entries.length - shown} other changed objects, included in the totals above.`;
  return {
    embeds: [
      {
        title: `☀️ ${slot.city} morning digest`,
        description,
        color: 0x6366f1,
        footer: { text: 'Wisp • Net changes since the previous digest • 7 a.m. local schedule' },
      },
    ],
  };
}

export async function send(
  webhook: string,
  content: string | NotificationMessage,
  options: RequestOptions,
): Promise<void> {
  const receipt = await requestJson(
    webhookUrl(webhook),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(typeof content === 'string' ? { content } : content),
        allowed_mentions: { parse: [] },
      }),
    },
    options,
  );
  // wait=true should return the created message. Ambiguous success must stay pending.
  const id = (receipt as { id?: unknown } | null)?.id;
  if (typeof id !== 'string' || !/^\d{17,20}$/.test(id))
    throw new Error('Missing Discord message receipt');
}
