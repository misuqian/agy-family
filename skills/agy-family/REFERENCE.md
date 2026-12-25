# agy-family Reference Manual

Detailed command reference, deployment alternatives, multi-group management, quota synchronization model, and troubleshooting decision tree for AI agents operating `agy-family`.

## 1. Complete CLI Command Reference

### Overview & Passwordless Access
- `agy-family ls [--offline] [--json]` — List all hosted and joined family groups, URLs, bound accounts, members, and hook status.
- `agy-family account check` — Run `agy login --status` and save the observation locally. The matching member can sync. No other Google account on the machine determines attribution.
- `agy-family open [group] [--joined] [--link] [--readonly] [--ttl 60]` — Open a board via a one-time CLI login ticket (sets a 7-day `HttpOnly` cookie; `--link` prints a 5-minute single-use URL for mobile).

### Member Commands
- `agy-family join <invite>` — Verify the active AGY email against the board binding, install the Stop and PreInvocation hooks and perform the initial sync. A fresh weekly reading for the same account is reused for up to two hours or until reset. If none is available, join fetches one.
- `agy-family sync [--update] [--dry-run] [--watch] [--full] [--refresh-quota] [--no-probe] [--quiet]` — Scan local usage and upload deltas with matching cached quota. Use `--refresh-quota` for one live check. `--no-probe` skips live checks and pending admin requests.
- `agy-family status [--period today|7d|cycle|30d] [--group <name|index>] [--url <url>] [--view-key <key>]` — Print family leaderboard and personal quota progress in terminal.
- `agy-family audit` — Print the exact last uploaded JSON payload (`~/.config/agy-family/last-payload.json`).
- `agy-family pricing [sync]` — Inspect or refresh the 3-tier pricing table (`customPricing` > live `models.dev` / `litellm` cache > built-in rates).
- `agy-family hook install`, `agy-family hook status`, `agy-family hook uninstall` — Manage just this project's hooks in `~/.gemini/config/hooks.json`.
- `agy-family sync --update` explicitly fast-forwards the current branch from the misuqian/agy-family origin and syncs with the new code. Add `--refresh-quota` for a live reading. Failed updates sync the existing revision with an error status. For older clients run `git pull --ff-only` and `npm install -g .`. Deploy the board separately with `agy-family deploy`.
- `agy-family leave` — Disconnect this device and delete the local member token and member sync caches.
- `agy-family uninstall [--purge-hosts]` — Remove local integrations and member configuration (preserves saved hosted-board `host.json`/`hosts.json` admin keys unless `--purge-hosts` is passed).

### Manager / Hosting Commands
- `agy-family deploy [--name agy-family] [--title "..."] [--admin-key <key>] [--rotate-key] [--self|--no-self] [--member <name>] [--email <gmail>] [--wizard|--no-wizard] [--no-master] [--open|--no-open]` — Interactive first-time `↑/↓` wizard or one-command idempotent upgrade on Cloudflare Workers + D1 (stages worker bundle internally in `0700` temp dir, runs D1 migrations, sets secrets, syncs live pricing).
- `agy-family host [show|ls|use <group>|link|unlink [group]] [--reveal-key]` — Manage multiple hosted family boards on one machine (`adminKey` is redacted by default in `show`, `ls --json`, and routine deploy upgrades; `--reveal-key` explicitly prints it — never run `--reveal-key` inside AI chats).
  - Link an existing browser-deployed or Docker board:
    `agy-family host link --url https://<your-board> --admin-key <adm_key> [--name <alias>] [--force]` (omitting `--name` auto-disambiguates colliding hostname prefixes; reusing `--name` or `workerName` for a different URL requires `--force`; binding two aliases to the same URL is rejected).
  - `agy-family host unlink <group>` removes that board's local host and manager binding.
- `agy-family master bind --email <address>` — Associate a manager email with a hosted board. Use `master status` for diagnostics or `master sync --refresh` for a fresh reading. Live quota requires a matching AGY account.
- `agy-family invite <name> --email <gmail> [--group <group>] [--quota <pct>] [--quota-gemini <pct>] [--quota-claude <pct>] [--role member|manager]` — Create a member slot (max 6 active members: 1 manager + up to 5 members) and print a ready-to-paste join command. `--quota-gemini` / `--quota-claude` optionally override the share for one subscription weekly pool (omitted = inherit `--quota`, `0` = no share in that pool).
- `agy-family serve [--port 8787] [--db path] [--admin-key <key>] [--title "..."]` — Run the zero-dependency Node.js built-in SQLite server locally or on a VPS.

## 2. Alternative Deployment Options

### Option A: 1-Click Browser Deploy to Cloudflare Workers + D1
1. Direct the user to:
   `https://deploy.workers.cloudflare.com/?url=https://github.com/misuqian/agy-family`
2. Cloudflare forks the repo, provisions a free D1 database, prompts for `AGY_FAMILY_ADMIN_KEY`, and deploys (schema initializes automatically on first request).
3. Optional: link the deployed URL locally with `agy-family host link --url <url> --admin-key <key>` so the manager can run `agy-family invite`, `agy-family open`, and `agy-family deploy` from CLI.

### Option B: Docker / VPS Self-Hosting

Build from the checked-out source. The script keeps an existing configuration in `~/agy-family/.env` or creates a new one with a random admin key.

```sh
git clone https://github.com/misuqian/agy-family.git
cd agy-family
bash scripts/docker-deploy.sh
```

The default bind address is `127.0.0.1:8787`. Set `TRUST_PROXY=1` only behind a trusted reverse proxy.

### Option C: Local Quick Run
```sh
agy-family serve --port 8787
# Or inside a cloned repo:
HOST=127.0.0.1 npm run serve
```

## 3. Architecture, Quota Math & Sync Mechanics

- **Quota readings** — Each eligible Stop batch refreshes the matching AGY account once with `agy usage --json`. Manager and member roles share the result. Only unavailable JSON permits one text fallback via `agy usage`. Never retry refusals, rate limits or timeouts. The successful command's start time is the observation timestamp in milliseconds. AGY supplies the separate reset time.
- **Reported costs** — One contributor has 100% of reported costs. Without a weekly reading that percentage alone triggers no overage. Five-hour balances are displayed separately.

- **Shared Weekly Pool Attribution**: Google One AI Pro / AI Ultra family members share the same weekly Gemini and Claude/GPT (`3p`) reset windows. The server reconciles master and verified member quota observations monotonically (`reconcileFamilySubscriptionQuota`), computes total pool consumed (`100% - weeklyRemainingPct`), and splits it across members in proportion to each member's weighted API reference cost in that pool since `weeklyResetAt - 7d`.
- **Member progress** — If a member is allocated 20% of the pool and consumes 21% of it, their own allocation is 105% used. The board identifies the model pool. Carbon has an estimated 3× subscription weight, editable under reference pricing. Token counts and reference costs retain their original values.
- **Usage speed** — Count new input and output per second of elapsed time, excluding cache reads. Prefer the current hour with a 60-second minimum, then the previous six complete hours. Total tokens include cache reads.
- **Step scanning** reads `steps WHERE step_type IN (15, 23) AND status IN (3, 5, 6, 7) AND metadata IS NOT NULL` in read-only mode. Including `status = 5` retains turns archived by Antigravity automatic context compaction so long sessions stay strictly monotonic without undercounting or false rollback alarms.
- **Account isolation** — Filter SQLite steps by the family start time and local AGY account windows before aggregation. Pre-check history after the cutoff is estimated. Personal and unknown windows are excluded. After a switch, run `agy-family account check` immediately.
- **Sync policy** — Every Stop scans local usage. The first Stop, five elapsed minutes or a change of at least 1% of the known family reference budget triggers an account check and batched report. The board interval (15–3600 seconds, default 180) applies to manual `sync --watch`, ordinary quiet syncs and online status. No service is installed.
- **Device Identity Telemetry**: Each machine persists an anonymous ID in `~/.config/agy-family/device-id`. Public board endpoints (`/api/board` and `/api/board/member/:id`) expose only a privacy-safe 4-char suffix (`#xxxx`), platform, CLI version, agy-family source commit hash (shortened in the UI, click to copy), IP/geo (masked by default unless manager enables full display), registered device count, and a 24h `新设备` badge when a member switches to a 2nd+ device (full `deviceId` is admin-only).
- **Security Hardening (`>= v0.6.40`)**:
  - Admin web sessions use `HttpOnly`, `SameSite=Lax`, `Secure` (HTTPS + HSTS) cookies bound to `sha256(AGY_FAMILY_ADMIN_KEY)` (rotating the admin key immediately revokes active admin cookies; cookies cannot self-renew; dashboard never stores `AGY_FAMILY_ADMIN_KEY` in `sessionStorage`).
  - Failed auth attempts are rate-limited across admin, `/api/auth/me`, `/api/auth/ticket`, `/auth/enter`, and `/api/sync`.
  - Webhooks reject non-HTTPS, embedded credentials, non-443 ports, redirects, and numeric IPv4/IPv6 private/link-local/CGNAT/NAT64/IPv4-mapped/metadata targets, with an 8 KB response cap.
  - The dashboard makes no release queries. Public price refreshes use GET. Configure optional notification and deployment endpoints only on trusted systems. See the [privacy notes](../../README.en.md#privacy-and-outbound-requests).

### Native fork recovery

Desktop App, standalone IDE and CLI reconcile shared steps separately before account filtering. The client matches metadata digests across databases and retains repeated occurrences inside one database. Only numeric copy counts enter the correction report.

1. Update the board first. Apply `0020_native_fork_dedup.sql` for D1. Node.js upgrades its SQLite schema automatically.
2. Keep the device identity, membership, original conversations and local sync state. Update the affected client and run `agy-family sync --full --no-probe` with the family account active. By default this covers 31 days. For a longer history, set `--days N` on the first corrected sync.
3. Verify step counts and reference costs on the board. If an older board already acknowledged a corrected scan, the upgraded board can request the affected hours again on the next sync. Historical audit events are retained.

The board accepts one correction per device with sufficient copy counts, a complete scan, no decrease in the conversation file count and no recorded client downgrade. Unrelated hours and later syncs retain the ordinary high-water protection.

## 4. Troubleshooting

- **Stale board** — Inspect `agy-family hook status`, then `agy-family sync`. Use `sync --refresh-quota` to refresh the quota once on the matching account. Upgrade the deployer's local checkout and redeploy to change the web UI.
- **Unverified or mismatched** — Check the active account inside AGY and run `agy-family account check`. Check the invited email with the family manager. A private account stays excluded.
- **Revoked invite** — Use a new invitation for the same bound email.
- **Lock remains after correction** — Run `agy-family sync` to obtain a new lock snapshot. When just one pool is locked, explicitly choose the other pool.
- **HTTP 426** — Check the optional minimum client version set by the administrator and install the updated source on the affected machine.

## 5. Local state

Files under `~/.config/agy-family/` may be private. Keep `client.json`, `hosts.json`, `host.json`, `master.json`, account observations and any invitation or one-time access URL private.

- `account-windows.json` records the observed windows and check history.
- `hook-report-state.json` tracks the most recent batch and reference cost.
- `sync-schedule.json` stores the board interval for watch and quiet syncs.
- `quota-cache.json` stores quota snapshots from `agy usage --json` or its text fallback.
- `last-payload.json` and `last-result.json` contain usage reports and responses. Inspect locally via `agy-family audit`. Do not publish them.
