# Running Wisp

Start with the [quick start](../README.md#connect-a-space) and [.env.example](../.env.example). Use a local filesystem on macOS or Linux. No launch agent or background service is installed automatically.

## Configuration

| Variable | Meaning |
| --- | --- |
| ANYTYPE_API_URL | Defaults to http://127.0.0.1:31009. Remote origins require HTTPS. Only use a host trusted with the key |
| ANYTYPE_API_KEY, ANYTYPE_SPACE_ID | Read-only key and full space ID |
| DISCORD_WEBHOOK_URL | Incoming webhook for a restricted channel |
| DIGEST_TIME_ZONES | One to twelve comma-separated IANA zones. Default UTC. Example `America/New_York,Asia/Tokyo` |
| POLL_INTERVAL_MS | Pause after a scan, default 30000 |
| ANYTYPE_REQUEST_INTERVAL_MS | Spacing between API reads, default 1100 |
| REQUEST_TIMEOUT_MS | Per-attempt timeout, default 15000 |
| STATE_FILE | Defaults to `./data/state-v2.json`. Keep it private and outside cloud sync |
| LOCK_PORT | Loopback lock, default 31019. Give each instance a distinct file and port |
| IGNORE_PROPERTY_KEYS | Comma-separated property keys excluded from comparison, listed in the example |

The schedule follows 07:00 wall time. Simultaneous slots collapse to one and share a baseline. A skipped local 07:00 has no slot. Changing time zones reuses the saved cursor. First startup establishes a silent baseline.

## Optional Discord command

Webhook delivery works without a bot. For an ephemeral preview, create a Discord application with a bot, authorize it for the intended server with bot and application command scopes, and restrict channel access and command permissions to approved users. No privileged gateway intents are requested.

Set all four values together: `DISCORD_APPLICATION_ID`, `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID`, and `DISCORD_CHANNEL_ID`. Use the exact channel ID. A thread has its own ID. Wisp checks both server and channel before reading state. Anyone permitted to invoke the command there can preview pending titles. The webhook destination is configured separately.

After building, `npm run register:commands` writes the server's /summary command. Run it once deliberately, then restart Wisp. Between scans the command shows the last scan time and eligible changes. It waits for a saved scan after startup or failure and shows no page data during a scan. On large spaces, try again after the scan finishes. A 404 hides a page across restarts without clearing its pending edit.

## Recovery

- Stop with Ctrl+C or SIGTERM. A supervisor should use the repository as the working directory and run `npm start` as an unprivileged user.
- `npm run spaces` prints private names and IDs. `npm run test:notification` sends a real message. Neither belongs in CI.
- After an API upgrade, check the response contract with synthetic fixtures before trusting a new baseline. Wisp expects v2 and AnyBlock 2.0.
- For a startup failure check the local API, environment settings, file permissions, state compatibility and port availability. Never paste state or tokens into a bug report.
- For a changed webhook, origin, space or ignored keys, stop the service and preserve the old state privately. Use a new state path for a deliberate silent baseline. Pending changes do not migrate automatically. Never run two instances against one state file.
- For corruption restore a trusted compatible backup while stopped. Starting fresh loses pending changes. A rotated secret takes priority over retaining delivery history.
