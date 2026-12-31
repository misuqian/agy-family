# agy-family

**A local-database usage sync and family quota dashboard for Google Antigravity.**

[简体中文](./README.md) · **English**

> This version reads numeric usage data from local conversation databases. Account checks use `agy login --status`. Quota refreshes prefer `agy usage --json` and fall back to one `agy usage` call if JSON is unavailable. Joining a family group attempts to register only Stop and PreInvocation hooks. Run `agy-family hook install` if that automatic installation fails.
>
> The project does not install StatusLine, read OAuth or refresh tokens, access Keychain or Credential Manager, read AGY credential files, call Cloud Code, use `agy -p`, or use `agy --settings`.

## Features

- Reads local timestamps, models, token counts, and estimated cost fields only.
- Attributes each record by its timestamp before sending hourly usage to the family board.
- Estimates new input and output tokens per second and per hour, excluding cache reads. The board uses the current hour or the previous six complete hours. Total usage includes cache reads.
- Requires a bound Google email when inviting a member.
- Verifies the current account before join and rejects a mismatched account.
- Merges consecutive local account windows and keeps account logs locally.
- Counts only the bound family account. Personal, signed-out, and failed-check windows are excluded.
- Lets an administrator set the family statistics start time in UTC+8. The server stores Unix milliseconds and historical usage is recalculated after changes.
- Uses local system notifications for quota warnings. macOS uses system notifications, Ubuntu/Linux desktops use `notify-send`, and Windows uses a message box. Ubuntu requires `libnotify-bin` and a desktop session. PreInvocation can stop a request only when a cached server lock is active.

## AGY command boundary

| Purpose | Allowed command |
| --- | --- |
| Account check | `agy login --status` |
| Quota refresh | `agy usage --json` first, then `agy usage` once if JSON is unavailable |

Rate limits, permission or subscription errors, timeouts and detected account changes stop the refresh. Verified local usage can still sync if quota collection fails.

## Reading the dashboard

- Family and member totals add new input, output and cached input. Output includes thinking tokens. The cache hit rate is the fraction of all input served from cache. CSV exports include exact counts for all three categories.
- Estimated API cost uses current USD rates for uncached input, cached input and output. Flash and Lite have separate prices. Previews can inherit the base price. The dashboard sums all hours before rounding the total, the two highest-cost models and the remaining models combined to cents independently.
- The official balance card shows weekly and five-hour balances separately for Gemini and Claude/GPT. The JSON fields `remaining_fraction` and `reset_time` take precedence over rounded display text. Each reading is timestamped in milliseconds when the successful command starts. The reset time comes from AGY.
- Weekly usage is allocated by weighted reference cost within each pool. Carbon defaults to an estimated 3× weight based on [upstream observations](https://github.com/xy-tuoren/agy-family/issues/50#issuecomment-7883320954). Managers can adjust it under Quotas & rules → Reference pricing. API prices, total tokens and official balances stay unchanged. For example, if Gemini has 80.3% left and one member provisionally accounts for all 19.7% consumed, that member has used about 26.3% of a 75% allocation. Backfills can change this estimate. Five-hour balances are displayed separately.
- A single contributor accounts for 100% of reported costs. Without a weekly reading the board shows “Weekly quota pending” and that share alone causes no overage. Explicit zero allocations, separate cost caps and Credits pools retain their own rules.
- If a weekly pool shows “Pending”, expand a member to see why. Run `agy-family sync --full --days 31` on the device that used that pool to backfill missing records, or `agy-family sync --refresh-quota` for a stale balance. Shares recalculate automatically for each pool.

## Hook behavior

Joining verifies the account and reuses a matching weekly reading collected within two hours if the window has not reset. Otherwise the first sync requests a live reading. Join also installs the hooks automatically. If installation fails, retry manually.

```sh
agy-family hook install
```

Each Stop hook immediately counts tokens and estimates costs from local SQLite records. For a matching account, the client saves outstanding usage locally for the next upload. On the first Stop, after five minutes, or once additional local reference cost reaches 1% of the known family daily budget, the hook checks the AGY account and starts a batch upload. The threshold is an estimate. Each eligible batch requests one live quota refresh per matching account, shared across manager and member roles. Ordinary `sync` and `sync --watch` attach available cached readings with their original observation times. A bound manager can also pick up a pending refresh request from the dashboard. After upgrading the CLI, existing members can run `agy-family sync --refresh-quota` without rejoining. A quiet period produces no scheduled upload. Run `agy-family sync` to send the last batch manually.

The dashboard's watch and quiet sync interval (15–3600 seconds, default 180) affects `sync --watch`, ordinary `sync --quiet` attempts and board presence. Stop independently applies the five-minute and 1% rules.

For a manually started monitor, run `agy-family sync --watch` in the current terminal. It is never installed as a resident task and is never started by a Hook.

PreInvocation reads local lock state only. It does not read credentials or call a network API. There is no resident monitor, LaunchAgent, Windows task, AGY process polling, StatusLine integration, or independent timer.

The default policy only sends notifications. With auto-lock enabled, managers are exempt by default. An explicit manual lock takes priority. When a single pool is locked, select the other pool explicitly. Auto and unknown models pause. A provisional lock can be lifted on the next sync after a backfill. Significant usage after a lock may trigger a `lock.bypassed` audit event.

Leaving the last family removes the hooks. To remove them manually:

```sh
agy-family hook uninstall
```

## Account switching

After switching AGY accounts, run:

```sh
agy-family account check
```

This local check uses the email from `agy login --status`. Run it before the next turn to avoid applying the previous account's usage or lock state. Run `agy-family sync` to update the dashboard immediately. Without a manual check, the next Stop Hook that reaches its report boundary checks the account. Consecutive observations for the same account are merged. A changed, signed-out, or failed observation starts a new local interval. Private account details remain on the member device.

## Invite and join

Invites require the member's bound Google email.

```sh
agy-family invite "Alice" --email "alice@gmail.com" --quota 20
agy-family join "agyfam://join?d=..."
```

Joining first runs `agy login --status` and compares the SHA-256 email hash with the invitation. A mismatch or missing login rejects the join.

## Family statistics start time

Open **Manage family → Quotas & rules → Family statistics start time** and save the value in UTC+8. Clear it to remove the cutoff. The database stores Unix milliseconds. A start at 14:35 excludes earlier steps before hourly aggregation.

- Records before the start time are ignored.
- Records between the start time and the first account check use the bound email as an estimated attribution.
- Later records use observed account windows.
- Personal, signed-out, and failed-check intervals are excluded.
- The next sync recalculates available history, up to 400 days. Without a balance snapshot at the cutoff, historical allocation remains an estimate.

The full plan is in [`docs/AGY_FAMILY_LATEST_PLAN.md`](./docs/AGY_FAMILY_LATEST_PLAN.md).

## Deployment

### Install the CLI from source

After cloning the repository, run this from its root directory:

```sh
git clone https://github.com/misuqian/agy-family.git
cd agy-family
npm install -g .
agy-family --help
```

For development, `npm link` keeps the command connected to the working tree:

```sh
npm link
agy-family doctor --offline --json
```

Node.js `>=22.13.0` is required. Add npm's global bin directory to `PATH` if the shell cannot find `agy-family`.

### Update a source checkout

| Action | Command |
| --- | --- |
| Sync with cached quota | `agy-family sync` |
| Refresh quota and sync | `agy-family sync --refresh-quota` |
| Update the CLI and sync | `agy-family sync --update` |
| Update and refresh quota | `agy-family sync --update --refresh-quota` |

Only an explicit `sync --update` fetches the current branch from the misuqian/agy-family origin. A clean checkout and fast-forward are required. On failure the CLI reports an error, syncs the existing revision and exits with a nonzero status. With `--watch` the update runs once at startup. Older versions can run `git pull --ff-only` in the original checkout followed by `agy-family sync`.

For a CLI linked to that checkout, the next Hook runs the updated code automatically. No reinstall or rejoin is needed. Restart any running `sync --watch` process. If the checkout moved, the Node executable changed paths or the CLI still points to an old copy, run `npm link`, `agy-family hook install` and `agy-family hook status` in the new checkout.

Each device shows the first seven characters of the last reported agy-family commit. Click to copy the full hash. Uncommitted files do not change the hash. Unavailable hashes are omitted.

### Installation prompt

Give this prompt to an AI agent:

```text
Clone https://github.com/misuqian/agy-family.git, enter the agy-family repository root, run `npm install -g .`, run `agy-family hook install`, then run `agy-family hook status` to confirm that the Stop and PreInvocation Hooks are installed.
```

### Cloudflare and local hosting

The CLI deploys the dashboard bundled with this checkout to the deployer's Cloudflare Workers and D1 account. For an existing deployment, verify the target with `agy-family host show` and redeploy with `agy-family deploy`. Updating local files alone leaves the live board unchanged.

```sh
agy-family deploy
```

Node.js and SQLite run on the machine where the command is started.

```sh
agy-family serve --port 8787
```

Docker users can build from the checkout with `bash scripts/docker-deploy.sh`.

## Privacy and outbound requests

- The board stores the invited email and hash. Sync sends account status, hourly usage, a device identifier, version, agy-family commit hash, counters, pseudonymous session totals and optional matching quota snapshots. The server can record request IPs. Other account emails and their hashes stay on the device. No prompts, replies, code, paths or AGY credentials are uploaded.
- The dashboard makes no release queries. Cloudflare observability is enabled by default. The server and CLI fetch public prices from models.dev or the LiteLLM price list on GitHub via GET without member data.
- Optional notification webhooks may receive member names, partial device identifiers and usage or integrity alerts. Manual deployment hooks require confirmation and can use a separate deployment token. Neither is required for CLI deployment.
