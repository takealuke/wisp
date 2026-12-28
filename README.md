# Wisp

**A morning digest of changes in Anytype, delivered to Discord.**

I built Wisp for a collaboration between Philadelphia and Tokyo. We shared an Anytype space, and I wanted a quick way to see what had changed overnight without getting a notification for every edit.

For us, “morning” happens twice. At 7 a.m. in each city, Wisp sends one message with the changes since the last digest. If nothing changed, it stays quiet.

## The pages nobody edited

Wisp kept flagging pages that looked exactly the way we'd left them. The difference was in the data Anytype returned. A view could have the same sort rules in the same order, but the rules came back with fresh IDs.

Here's a simplified example of the same rule on two reads.

```diff
- { "id": "generated-a", "property": "name", "direction": "asc" }
+ { "id": "fresh-id",    "property": "name", "direction": "asc" }
```

The new ID changed the page's content hash. Wisp treated that as an edit.

The fix was small. Before hashing a page, Wisp skips just the ID at `blocks[].views[].sorts[].id`. Changing the sort direction, choosing another property, or moving one rule ahead of another still counts as an edit.

[See the comparison code](src/model.ts#L63-L81) · [Read the regression test](test/service.test.ts#L110)

## A morning digest

![Example digest showing an updated field guide, a deleted sketchbook and new tide tables](docs/digest.svg)

*Illustration using fictional pages and the default UTC schedule.*

Wisp runs alongside Anytype Desktop. It reads one space through the v2 API and saves a local snapshot. The first scan is silent. After that, Wisp compares the latest snapshot with the one it last reported. If someone makes ten edits and then undoes them all before the next digest, the page drops out of the message.

```mermaid
flowchart LR
  A[Read space] --> B[Compare snapshots]
  B --> C[(Local state)]
  C -->|7 a.m.| D[Discord]
  D -->|Message ID| C
```

Wisp saves pending changes before posting. If Discord accepts a message but the reply gets lost, Wisp may send a duplicate. I chose that risk over silently dropping an update.

| What happens when… | Where to look |
| --- | --- |
| A pending page becomes inaccessible? | [Privacy rules](SECURITY.md#unavailable-pages) and [recovery tests](test/privacy.test.ts) |
| A page disappears from a listing? | [Scan logic](src/anytype.ts) and [API tests](test/service.test.ts) |
| Wisp restarts without a delivery receipt? | [Delivery decision](docs/decisions/001-delivery.md) and [restart test](test/delivery.test.ts) |
| Philadelphia switches to daylight saving time? | [Scheduler](src/digest.ts) and [clock tests](test/digest.test.ts) |

This works best for small spaces. At the default request rate, scanning 100 pages takes about two minutes. Polling can miss intermediate edits, and a long digest shows totals for every eligible change but only as many titles as fit. [More on these limits](docs/architecture.md)

## Try it offline

Use Node.js 22.12+ or 24 on macOS or Linux. After installing dependencies, you can print the example digest and run the tests without credentials or external services.

```sh
npm ci --ignore-scripts
npm run demo
npm run check
```

## Connect a space

Anytype’s [v2 API](https://developers.anytype.io/docs/reference/v2/anytype-api/) is in prerelease. Changes to the response format may require a Wisp update.

After the steps above, run `cp -n .env.example .env` and `chmod 600 .env`. With Anytype Desktop running and synced, add a read-only v2 key scoped to one space as `ANYTYPE_API_KEY`.

Run `npm run spaces` to find the full `ANYTYPE_SPACE_ID`. Set it and `DISCORD_WEBHOOK_URL` in `.env`. To use the Philadelphia–Tokyo schedule, set this line in the same file.

```dotenv
DIGEST_TIME_ZONES=America/New_York,Asia/Tokyo
```

Choose a channel whose members may see page titles and links containing space and object IDs. Local state includes property values. Review [privacy and security](SECURITY.md) before running `npm start`.

[Configuration and optional /summary command](docs/operations.md) · [Contributing](CONTRIBUTING.md) · [Agent guide](AGENTS.md) · [Delivery verification skill](.agents/skills/verify-delivery/SKILL.md) · [MIT license](LICENSE)
