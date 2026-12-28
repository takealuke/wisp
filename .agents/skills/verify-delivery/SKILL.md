---
name: verify-delivery
description: Verify Wisp webhook acknowledgement, clock behavior and restart recovery after changes to transport, schedules, state, or delivery.
---

Read docs/decisions/001-delivery.md and trace the changed path through main.ts.
Use only injected fetchers, temporary state and synthetic snapshots.

1. Run `npm run build`, then `node --test dist/test/delivery.test.js dist/test/digest.test.js dist/test/service.test.js dist/test/privacy.test.js dist/test/commands.test.js`.
2. Confirm a timeout, malformed receipt or transient error leaves the slot unacknowledged. Check persisted state after reloading, including the cooldown.
3. Confirm a valid receipt clears only eligible pending changes and advances the cursor. Check the next empty slot makes no request.
4. Check a 404 before delivery, including mixed and hidden-only slots. Verify no hidden title, link or count reaches Discord or /summary. Reload state and confirm recovery and reversion. Check failed scans withhold previews and a 410 follows the documented deletion policy.
5. For a changed failure path add a test at that boundary. Avoid real waits by injecting a transport, pause or timestamp. Include a synthetic sentinel if payload or logging behavior changed.
6. Run `npm run check`. Summarize evidence by test name and state transition. Identify remaining duplicate-delivery windows and any skipped checks.

Never use test:notification or a running service to complete this procedure.
