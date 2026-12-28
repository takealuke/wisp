# 001 · Persist before sending and acknowledge on receipt

**Decision.** Favor a possible duplicate over silently losing an observed change.

The state file and Discord are separate systems. There is no shared transaction. A process can stop between a successful HTTP request and the next durable write.

| Interruption | On restart |
| --- | --- |
| Before a successful scan is saved | Scan again from the previous state |
| After saving a scan, before posting | The change is still pending |
| After Discord accepts, before a valid receipt or durable acknowledgement | The digest may be sent twice |
| After saving acknowledgement | The same slot is skipped |

The webhook request sets `wait=true`. Wisp checks for a message ID before advancing. A 204 response or malformed receipt leaves pending work intact. Retries observe server cooldowns. Empty slots advance without a call.

The schedule cursor and each page’s delivery history are independent. A 404 hides that page from the message, totals and acknowledgement, even when a different page is sent successfully. An overflowed title still counts toward the digest and is acknowledged. An unavailable one does neither. See the [privacy regression tests](../../test/privacy.test.ts).

An earlier acknowledgement would avoid some duplicates at the cost of lost messages. An append-only event queue would increase storage and still could not recover edits between polls. Wisp instead coalesces pending snapshots, so a later edit or reversion can change a retry. The guarantee applies to retrying pending net changes, not to replaying every event or identical message bytes.

[Regression test](../../test/delivery.test.ts) · [Verify the decision](../../.agents/skills/verify-delivery/SKILL.md)
