# From a scan to a receipt

One process owns a state file. The [main loop](../src/main.ts) serializes scans and deliveries, so acknowledgement cannot accidentally include a scan completed while a post was in flight. The bot reads a preview without advancing the cursor.

## Input boundary

[The adapter](../src/anytype.ts) checks access to the space, walks offset pages by the number of returned rows and reads listed objects plus previously known active IDs. It uses GET requests. A moving list is not a point-in-time snapshot. A later scan can discover a new page missed during pagination.

| Observation | Decision |
| --- | --- |
| Missing space access, listing warnings, malformed page, non-advancing pagination | Abort the scan and retain the previous baseline |
| AnyBlock representation warning or unexpected format | Reject the scan |
| Object 404 during initial baseline | Retry later |
| Object 404 after initialization | Mark a known entry unavailable and retain its snapshots. Skip unknown objects until readable |
| Explicit object 410 | Treat as gone if the server provides that signal |

## Availability and pending changes

A 404 can leave an edit pending but ineligible for delivery. Wisp persists the optional `unavailable` flag in v2 state and retries known active IDs even if absent from the listing. Older v2 entries lack the flag. On startup the service scans before exposing a preview or sending a digest.

Rendering and acknowledgement share [one eligibility check](../src/model.ts). A slot containing only unavailable changes advances silently. Other pages can be delivered independently. A successful read clears the flag even if the snapshot is identical to the cached one. Comparison against the last acknowledged snapshot then picks up a remaining change or suppresses a full reversion. A 410 resolves the entry as a deletion under the [privacy rules](../SECURITY.md#unavailable-pages).

The bot withholds previews from the start of each scan until a complete scan has been saved. This also covers a 404 followed by a failure later in the scan.

## Comparison

[The model](../src/model.ts) fingerprints normalized block content. It preserves array order, sorts object keys, and discards regenerated sort IDs only at the specific nested sort path. The page title, metadata and selected property values remain in local state. Each entry stores both the current and delivered snapshots. A fully reverted edit therefore cancels itself.

## Ownership and recovery

[The store](../src/store.ts) binds state to the API origin, space, webhook and ignored keys. Writes use a private temporary file in the same directory, sync, rename, then sync the parent directory. A loopback port deters a second instance using the same port. It does not coordinate multiple hosts or processes using different ports.

A scan failure persists a cooldown and gates delivery until scanning recovers. A delivery failure leaves the cursor in place. An error persisting state stops the process. See [decision 001](decisions/001-delivery.md).

## Limits

A full scan performs at least one object read per listed page. At the default 1.1-second spacing, 100 pages take roughly two minutes before retries or slow responses. Polling starts again after the configured delay. A scan crossing 07:00 delays delivery. Each scan and preview can require memory proportional to workspace size. Use a small, trusted space.
