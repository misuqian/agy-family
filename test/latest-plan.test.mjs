import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkActiveAccount, readAccountWindows, attributeTimestamp } from '../packages/core/src/account-windows.mjs';
import { parseUsage, refreshOfficialQuota } from '../packages/core/src/official-quota.mjs';
import { extractLocalSubscriptionQuota } from '../packages/core/src/quota.mjs';

function fakeAgy(home, emailRef) {
  const bin = join(home, 'agy');
  const log = join(home, 'calls.log');
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nif [ "$1" = login ]; then printf 'Signed in as %s (Google OAuth).\\n' "$(cat '${emailRef}')"; fi\nif [ "$1" = usage ]; then printf '%s\\n' '{"groups":[{"buckets":[{"id":"gemini-weekly","remaining_fraction":0.73}]}]}'; fi\n`);
  chmodSync(bin, 0o700);
  return { bin, log };
}

test('account windows throttle automatic checks and merge the same account', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-family-window-'));
  const email = join(home, 'email');
  writeFileSync(email, 'alice@example.com');
  const fake = fakeAgy(home, email);
  const env = { ...process.env, AGY_BIN: fake.bin };
  const first = await checkActiveAccount({ home, env, automatic: true, now: 1_000 });
  assert.equal(first.checked, true);
  const skipped = await checkActiveAccount({ home, env, automatic: true, now: 2_000 });
  assert.equal(skipped.checked, false);
  const forced = await checkActiveAccount({ home, env, automatic: false, force: true, now: 3_000 });
  assert.equal(forced.checked, true);
  const state = readAccountWindows({ home });
  assert.equal(state.windows.length, 1);
  assert.equal(state.checks.length, 2);
  assert.equal(readFileSync(fake.log, 'utf8').trim().split('\n').length, 2);
});

test('account windows create a new interval after an account change', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-family-window-change-'));
  const email = join(home, 'email');
  writeFileSync(email, 'alice@example.com');
  const fake = fakeAgy(home, email);
  const env = { ...process.env, AGY_BIN: fake.bin };
  await checkActiveAccount({ home, env, force: true, automatic: false, now: 1_000 });
  writeFileSync(email, 'bob@example.com');
  await checkActiveAccount({ home, env, force: true, automatic: false, now: 2_000 });
  const state = readAccountWindows({ home });
  assert.equal(state.windows.length, 2);
  assert.equal(state.windows[0].to, 2_000);
  assert.equal(state.windows[1].to, null);
});

test('family start attribution ignores earlier records and marks the pre-check estimate', () => {
  const state = {
    checks: [{ checkedAt: 2_000, emailHash: 'a'.repeat(64) }],
    windows: [{ from: 2_000, to: null, emailHash: 'a'.repeat(64), status: 'observed' }],
  };
  assert.equal(attributeTimestamp(1_500, { state, expectedEmailHash: 'a'.repeat(64), familyStartAt: 1_000 }).provenance, 'estimated-before-first-check');
  assert.equal(attributeTimestamp(900, { state, expectedEmailHash: 'a'.repeat(64), familyStartAt: 1_000 }).decision, 'before-start');
  assert.equal(attributeTimestamp(2_500, { state, expectedEmailHash: 'a'.repeat(64), familyStartAt: 1_000 }).decision, 'member');
});

test('official quota parser accepts usage output and refresh executes only usage', async () => {
  const parsed = parseUsage('{"groups":[{"buckets":[{"id":"gemini-weekly","remaining_fraction":0.73}]}]}');
  assert.equal(parsed.quota['gemini-weekly'].remaining_fraction, 0.73);
  const home = mkdtempSync(join(tmpdir(), 'agy-family-quota-'));
  const email = join(home, 'email');
  writeFileSync(email, 'alice@example.com');
  const fake = fakeAgy(home, email);
  const result = await refreshOfficialQuota({ home, env: { ...process.env, AGY_BIN: fake.bin }, explicit: true });
  assert.equal(result.captured, true);
  assert.deepEqual(readFileSync(fake.log, 'utf8').trim().split('\n'), ['usage']);
});

test('quota extraction ignores AGY-side caches and only accepts agy-family usage snapshots', () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-family-quota-boundary-'));
  try {
    const agyBarDir = join(home, '.gemini', 'config', 'agy-bar');
    mkdirSync(join(agyBarDir, 'accounts'), { recursive: true });
    writeFileSync(join(agyBarDir, 'quota-cache.json'), JSON.stringify({ accounts: { abc: { updatedAt: Date.now(), buckets: { 'gemini-weekly': { remaining_fraction: 0.2 } } } } }));
    assert.equal(extractLocalSubscriptionQuota({ home, now: Date.now() }), null);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
