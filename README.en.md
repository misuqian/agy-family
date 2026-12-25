# agy-family

**A local-database usage sync and family quota dashboard for Google Antigravity.**

[简体中文](./README.md) · **English**

> This version reads numeric usage data from local conversation databases. It uses only two official read-only AGY commands. Account checks run through `agy login --status`, and quota refreshes run through `agy usage`. Joining a family group attempts to register only Stop and PreInvocation hooks. Run `agy-family hook install` if that automatic installation fails.
>
> The project does not install StatusLine, read OAuth or refresh tokens, access Keychain or Credential Manager, read AGY credential files, call Cloud Code, use `agy -p`, use `agy --settings`, or use `agy usage --json`.

## Features

- Reads local timestamps, models, token counts, and estimated cost fields only.
- Uploads anonymous hourly usage buckets after account attribution and family start-time filtering.
- Shows Token/s and hourly projection estimates from aggregated dashboard buckets.
- Requires a bound Google email when inviting a member.
- Verifies the current account before join and rejects a mismatched account.
- Merges consecutive local account windows and keeps account logs locally.
- Counts only the bound family account. Personal, signed-out, and failed-check windows are excluded.
- Lets an administrator set the family statistics start time in UTC+8. The server stores Unix milliseconds and historical usage is recalculated after changes.
- Uses local system notifications for quota warnings. PreInvocation can stop a request only when a cached server lock is active.

## AGY command boundary

| Purpose | Allowed command |
| --- | --- |
| Account check | `agy login --status` |
| Quota refresh | `agy usage` |

No other AGY command is used for account identity or quota collection.

## Hook behavior

Joining a family group attempts to install the hooks automatically. If installation fails, retry manually.

```sh
agy-family hook install
```

Each Stop Hook invocation scans local usage. When the five-minute report window expires, it checks the account and starts one batched upload. A cumulative local usage change of at least one percent of the known quota also triggers an account check and upload. Changes inside the five-minute window are merged.

For a manually started monitor, run `agy-family sync --watch` in the current terminal. It is never installed as a resident task and is never started by a Hook.

PreInvocation reads local lock state only. It does not read credentials or call a network API. There is no resident monitor, LaunchAgent, Windows task, AGY process polling, StatusLine integration, or independent timer.

Remove the hooks with:

```sh
agy-family hook uninstall
```

## Account switching

After switching AGY accounts, run:

```sh
agy-family account check
```

The command is allowed at any time. Without a manual check, the next Stop Hook that reaches its report boundary checks the account. Consecutive observations for the same account are merged. A changed, signed-out, or failed observation starts a new local interval. Private account details remain on the member device.

## Invite and join

Invites require the member's bound Google email.

```sh
agy-family invite "Alice" --email "alice@gmail.com" --quota 20
agy-family join "agyfam://join?d=..."
```

Joining first runs `agy login --status` and compares the SHA-256 email hash with the invitation. A mismatch or missing login rejects the join.

## Family statistics start time

The administrator selects the start time in UTC+8. The database stores Unix milliseconds.

- Records before the start time are ignored.
- Records between the start time and the first account check use the bound email as an estimated attribution.
- Later records use observed account windows.
- Personal, signed-out, and failed-check intervals are excluded.
- Changing the start time clears the local incremental baseline so historical usage is recalculated.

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

Give this prompt to an AI agent:

```text
Clone https://github.com/misuqian/agy-family.git, enter the agy-family repository root, run `npm install -g .`, run `agy-family hook install`, then run `agy-family hook status` to confirm that the Stop and PreInvocation Hooks are installed.
```

Cloudflare Workers and D1 deploy to the deployer's own Cloudflare account.

```sh
npm i -g agy-family
agy-family deploy
```

Node.js and SQLite run on the machine where the command is started.

```sh
npm i -g agy-family
agy-family serve --port 8787
```

## Privacy boundary

The client sends only anonymous hourly numeric usage buckets protected by the member token and server permissions. It does not upload prompts, replies, code, file paths, Google credentials, OAuth tokens, or raw email addresses.
