---
name: agy-family
description: Install, deploy or operate the misuqian/agy-family dashboard. Use for invitations, joining, AGY account checks, quota reports and sync diagnostics.
---

# agy-family operations

Use Node.js 22.13 or later. Keep invitations, bearer tokens, admin keys and private account logs out of chat and logs. Use only `agy login --status` for account identity and prefer `agy usage --json` for live quota. Fall back once to `agy usage` only when JSON is unavailable. Respect rate limits, permissions and timeouts. Do not read AGY credential files or set up an additional login.

## Install from this repository

```sh
git clone https://github.com/misuqian/agy-family.git
cd agy-family
npm install -g .
```

In an existing checkout, install from the repository root. To explicitly update and sync a clean source checkout run `agy-family sync --update`. For older versions use `git pull --ff-only` then `npm install -g .`. Ordinary syncs and hooks never update the checkout. Check the installed hooks with `agy-family hook status`.

## Family manager

- Run `agy-family host show` to check an existing target. `agy-family deploy` uses the local Worker bundle and deploys to the signed-in Cloudflare account. Keep the existing Worker and D1 binding when updating.
- For an initial deployment the interactive wizard offers to join as manager. To deploy only the dashboard, use `agy-family deploy --no-self`.
- Run `agy-family invite "Alice" --email "alice@example.com" --quota 20`. Share the invitation privately with that member.
- Choose **Manage family → Quotas & rules** to set the UTC+8 start time, quotas and optional auto-lock. The dashboard's watch interval does not change the Stop hook policy.

## Members

- Sign in to AGY with the invited email, then run `agy-family join "agyfam://join?d=..."`. Join verifies the account and installs Stop and PreInvocation. Retry with `agy-family hook install` if needed.
- After switching AGY accounts, run `agy-family account check` before the next turn. Run `agy-family sync` to update the dashboard immediately. Other accounts and failed checks pause family usage.
- Use `agy-family status --period 7d` or `agy-family open`. Use `agy-family doctor --offline --json` for local diagnostics. Run `agy-family sync --refresh-quota` for one live quota refresh.
- To stop participating, run `agy-family leave`. Leaving the last group automatically removes this client's hooks.

See [REFERENCE.md](REFERENCE.md) for deployment options, reporting rules and recovery steps.
