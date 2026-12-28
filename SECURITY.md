# Security and privacy

Use a dedicated read-only key scoped to one space. Treat the Discord webhook URL and optional bot token as credentials. Keep the local API on loopback. Protect the service account, state directory, backups and terminal history.

## Data boundaries

- **On disk:** state contains titles, IDs, property values, metadata, content fingerprints, previous snapshots and retry times. It is unencrypted. New state files use mode 0600. Wisp cannot repair an existing directory's permissions.
- **In Discord:** titles, links containing object and space IDs, change categories and totals can reach everyone with access to the webhook channel. Mentions are suppressed. A title itself can contain sensitive information.
- **In the bot:** a matching server and channel are required before /summary accesses state. Ephemeral replies reduce visibility. Use Discord permissions to control who can invoke it.
- **In logs:** normal operation uses counts, fixed descriptions and status codes. The explicit spaces command prints names and IDs. Do not share raw output.

Never commit real configuration, state, diagnostic dumps, archives, recordings of private spaces or webhook receipts. If a secret escapes, revoke or rotate it immediately and review access before cleaning up history.

## Unavailable pages

If an object read returns 404, Wisp keeps the previous snapshots on disk but omits the page from scheduled posts, totals and `/summary`. A later successful read restores eligibility for any remaining changes. An explicit 410 can report a deletion using the previously acknowledged title, without a link. A page never reported or baselined produces no deletion notice.

Wisp checks access when it scans. It cannot detect changes in permissions between reads, recall posts or cancel an in-flight message. Previews pause during a scan and after a scan failure. Keep Discord permissions aligned with the space and protect local state even after access changes.

## Reporting

Contact the maintainer privately via [Luke Walker's portfolio](https://takealuke.com). Include the affected revision, impact and a minimal synthetic reproduction. Do not open a public issue containing private data or an unpatched sensitive finding.
