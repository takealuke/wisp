# Contributing

Start with [the architecture](docs/architecture.md). Use Node 22.12+ or 24 and run `npm ci --ignore-scripts`. Work against synthetic fixtures. The suite uses temporary directories and one ephemeral loopback listener. It needs no API keys.

| Command | Purpose |
| --- | --- |
| `npm run demo` | Render a fictional digest locally |
| `npm run format` | Apply the pinned formatter |
| `npm run check` | Check formatting, module boundaries, strict types, compilation and tests |
| `npm run build && node --test dist/test/delivery.test.js` | Exercise receipt and restart behavior |
| `npm audit` | Query the npm advisory service for dependency findings |

For a behavior change, explain the failure mode, include a regression test, and describe any effect on stored state or operating permissions. Keep public examples fictional. For changes to delivery guarantees, update the decision record and use the [delivery checklist](.agents/skills/verify-delivery/SKILL.md).

Before sharing a revision, review `git diff --cached` and the file inventory. Run `gitleaks dir --redact .` on a clean export and `gitleaks git --redact .` on any commit history. Review findings locally. A pattern scan cannot establish redistribution rights or detect all private data.
