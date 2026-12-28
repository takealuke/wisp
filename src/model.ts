import { createHash } from 'node:crypto';

export interface Snapshot {
  id: string;
  title: string;
  archived: boolean;
  fields: Record<string, unknown>;
  properties: Record<string, { name: string; value: unknown }>;
  bodyHash: string;
}
export interface Entry {
  /** Absent in older v2 files. A 404 freezes both snapshots until a definitive read. */
  unavailable?: true;
  delivered: Snapshot | null;
  current: Snapshot | null;
  firstChanged: number;
  lastChanged: number;
}
export interface State {
  version: 2;
  scope: string;
  initialized: boolean;
  entries: Record<string, Entry>;
  deliveryRetryAt: number;
  scanRetryAt: number;
  /** Last processed digest slot; absent in pre-digest state files. */
  digestLastAt?: number;
}

/** Stable key order avoids changes caused only by JSON serialization ordering. */
export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid API or state object');
  return value as Record<string, unknown>;
}

/** Map only arrays of objects; preserve unexpected shapes for change detection. */
function mapObjects(
  value: unknown,
  transform: (item: Record<string, unknown>) => Record<string, unknown>,
): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? transform(item as Record<string, unknown>)
      : item,
  );
}

/** Ignore regenerated sort-entry identities only at blocks[].views[].sorts[].id.
 * Keep all configuration and array order. Copy each edited object so raw API
 * responses remain available unchanged for diagnostics.
 */
function normalizeBlocks(blocks: unknown[]): unknown {
  return mapObjects(blocks, (block) =>
    !Array.isArray(block.views)
      ? block
      : {
          ...block,
          views: mapObjects(block.views, (view) =>
            !Array.isArray(view.sorts)
              ? view
              : {
                  ...view,
                  sorts: mapObjects(view.sorts, (sort) => {
                    const { id: _id, ...configuration } = sort;
                    return configuration;
                  }),
                },
          ),
        },
  );
}

/** Parse a full API v2 AnyBlock document. Empty properties/blocks may be omitted.
 * ETags and reference legends are transport metadata, not content. Preserve block
 * order and property array order: without a property schema, arrays may be ordered.
 * Representation warnings fail closed rather than recording a lossy baseline.
 */
export function snapshot(raw: unknown, ignored: string[]): Snapshot {
  const object = record(raw);
  if (object.formatVersion !== '2.0' || typeof object.id !== 'string' || !object.id) {
    throw new Error('Incomplete Anytype v2 object response');
  }
  if (
    object.warnings !== undefined &&
    (!Array.isArray(object.warnings) || object.warnings.length)
  ) {
    throw new Error('Anytype returned object representation warnings; retaining previous state');
  }
  const values = object.properties === undefined ? {} : record(object.properties);
  const legend =
    object.property_internal_keys === undefined ? {} : record(object.property_internal_keys);
  const blocks = object.blocks ?? [];
  if (!Array.isArray(blocks)) throw new Error('Invalid AnyBlock blocks');
  for (const block of blocks) record(block);
  const properties: Snapshot['properties'] = Object.create(null);
  for (const [key, value] of Object.entries(values)) {
    if (ignored.includes(key) || key === 'name') continue;
    const label = key.replace(/_/g, ' ');
    properties[key] = { name: label.charAt(0).toUpperCase() + label.slice(1), value };
  }
  if (object.type !== undefined && typeof object.type !== 'string')
    throw new Error('Invalid AnyBlock type');
  const title = typeof values.name === 'string' && values.name ? values.name : 'Untitled';
  // The export preserves isArchived; the legend identifies its spelling even
  // if a build uses another key vocabulary. Do not infer it from a missing row.
  const archiveKey =
    Object.keys(legend).find((key) => legend[key] === 'isArchived') ?? 'is_archived';
  const content = {
    blocks: normalizeBlocks(blocks),
    root: object.root ?? null,
    query_source: object.query_source ?? null,
    collection_items: object.collection_items ?? [],
    store: object.store ?? null,
    items: object.items ?? [],
    type_settings: object.type_settings ?? null,
    property_settings: object.property_settings ?? null,
  };
  return {
    id: object.id,
    title: title.slice(0, 300),
    archived: values[archiveKey] === true,
    fields: {
      name: title,
      icon: object.icon ?? null,
      cover: object.cover ?? null,
      type: object.type ?? null,
      kind: object.kind ?? null,
      template_for: object.template_for ?? null,
    },
    properties,
    bodyHash: createHash('sha256').update(stable(content)).digest('hex'),
  };
}

export function pending(entry: Entry): boolean {
  return stable(entry.delivered) !== stable(entry.current);
}

// Rendering and acknowledgement must always select the same pending entries.
export function eligibleForDigest(entry: Entry): boolean {
  return !entry.unavailable && pending(entry);
}

/** null means confirmed deletion. An unavailable read carries no new snapshot. */
export type Scan = Record<string, Snapshot | null | 'unavailable'>;

/** Pure reconciliation: only a complete scan is committed, and the first scan is silent. */
export function reconcile(state: State, scan: Scan, now: number): State {
  const next = structuredClone(state);
  for (const [id, current] of Object.entries(scan)) {
    if (!Object.hasOwn(next.entries, id) && id in next.entries)
      throw new Error('Reserved object ID');
    const old = next.entries[id];
    if (current === 'unavailable') {
      if (old) old.unavailable = true;
      continue;
    }
    // An unchanged snapshot is still evidence that the page is readable again.
    if (old) delete old.unavailable;
    if (!old) {
      if (!current) continue;
      next.entries[id] = {
        delivered: state.initialized ? null : current,
        current,
        firstChanged: now,
        lastChanged: now,
      };
    } else if (stable(old.current) !== stable(current)) {
      if (!pending(old)) old.firstChanged = now;
      old.current = current;
      old.lastChanged = now;
    }
  }
  next.initialized = true;
  return next;
}
