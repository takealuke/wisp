# Working on Wisp

Read docs/architecture.md before changing data flow. Keep functions small and testable. Document invariants where a reasonable refactor could break them.

- Keep snapshot reconciliation deterministic. Use injected transports and clocks in tests. The import checks in scripts/boundaries.mjs protect the model, scheduler, delivery and demo.
- A failed or partial listing cannot replace a baseline. A missing listing row or a 404 does not prove deletion.
- Preserve both snapshots on object 404. Exclude unavailable entries from digest totals, previews and acknowledgement using the same eligibility check. Verify recovery after restart, unchanged reads and reversions.
- Withhold previews during scans and on failure until a complete scan is saved. Never expose stale titles in fallback messages.
- Keep scans serialized with delivery. Save observed changes before posting. Advance a nonempty slot only after a valid Discord receipt. Persistence failures stop the service.
- Never log transport exceptions, IDs, state or workspace data. Check guild and channel before reading summary state.
- Use synthetic fixtures only. Never open a real .env, start the service, register commands or send live messages during verification.
- Add regression coverage for behavior changes. For delivery work use .agents/skills/verify-delivery/SKILL.md.
- Run npm run check. Report what ran, what failed and anything unverified. Explain changes to permissions or recovery behavior before proposing a release.
