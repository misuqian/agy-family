import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkActiveAccount, readAccountWindows, attributeTimestamp } from '../packages/core/src/account-windows.mjs';
import { parseUsage, refreshOfficialQuota } from '../packages/core/src/official-quota.mjs';
import { extractLocalSubscriptionQuota, mergeUsageBuckets } from '../packages/core/src/quota.mjs';

function fakeAgy(home, emailRef) {
  const bin = join(home, 'agy');
  const log = join(home, 'calls.log');
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nif [ "$1" = login ]; then printf 'Signed in as %s (Google OAuth).\\n' "$(cat '${emailRef}')"; fi\nif [ "$*" = "usage --json" ]; then printf '%s\\n' '{"groups":[{"buckets":[{"id":"gemini-weekly","remaining_fraction":0.73}]}]}'; fi\n`);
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

test('concurrent automatic and manual checks preserve local history without duplicate automatic probes', {
  skip: process.platform === 'win32' && 'fixture uses a POSIX executable',
}, async t => {
  const home = mkdtempSync(join(tmpdir(), 'agy-family-check-race-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const email = join(home, 'email');
  writeFileSync(email, 'alice@example.org');
  const fake = fakeAgy(home, email);
  const env = { ...process.env, AGY_BIN: fake.bin };
  const results = await Promise.all([true, true, false, false].map((automatic, i) =>
    checkActiveAccount({ home, env, now: 1000 + i, automatic })));
  assert.deepEqual(results.map(r => r.checked), [true, false, true, true]);
  const state = readAccountWindows({ home });
  assert.deepEqual(state.checks.map(c => c.checkedAt), [1000, 1002, 1003]);
  assert.equal(state.windows.length, 1);
  assert.equal(state.windows[0].from, 1000);
  assert.deepEqual(readFileSync(fake.log, 'utf8').trim().split('\n'), Array(3).fill('login --status'));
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

test('official quota refresh executes usage --json exactly once', async () => {
  const parsed = parseUsage('{"groups":[{"buckets":[{"id":"gemini-weekly","remaining_fraction":0.73}]}]}');
  assert.equal(parsed.quota['gemini-weekly'].remaining_fraction, 0.73);
  const home = mkdtempSync(join(tmpdir(), 'agy-family-quota-'));
  const email = join(home, 'email');
  writeFileSync(email, 'alice@example.com');
  const fake = fakeAgy(home, email);
  const result = await refreshOfficialQuota({ home, env: { ...process.env, AGY_BIN: fake.bin }, explicit: true });
  assert.equal(result.captured, true);
  assert.deepEqual(readFileSync(fake.log, 'utf8').trim().split('\n'), ['usage --json']);
});

test('usage rejects failed or malformed snapshots and preserves valid partial pools at their original time', () => {
  assert.equal(parseUsage('{"status":"ERROR","message":"Gemini weekly 75%"}'), null);
  assert.equal(parseUsage('HTTP 429: Gemini weekly 100%'), null);
  assert.equal(parseUsage('Gemini weekly 101%'), null);
  for (const remainingFraction of [null, '', ' ', false, -1, 1.1]) {
    assert.equal(parseUsage(JSON.stringify({ groups: [{ buckets: [{ id: 'gemini-weekly', remainingFraction }] }] })), null);
  }
  const now = Date.now();
  const previous = { source: 'agy-usage', observedAt: now - 1000, buckets: {
    '3p-weekly': { remaining_fraction: 0.7 },
    '3p-5h': { remaining_fraction: 0.3, reset_time: new Date(now - 1).toISOString() },
  } };
  const next = parseUsage('Gemini weekly \x1b[32m62%\x1b[0m').quota;
  const merged = mergeUsageBuckets(next, previous, now);
  assert.equal(merged['3p-weekly'].observedAt, now - 1000);
  assert.equal(merged['3p-weekly'].remainingFraction, 0.7);
  assert.equal(merged['3p-5h'], undefined);
  assert.equal(merged['gemini-weekly'].observedAt, now);
  assert.equal(mergeUsageBuckets(next, previous, now + 7 * 3_600_000)['3p-weekly'], undefined);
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

test('family sync uses the observed AGY account for join, lock, dual-pool quota and switch-back', {
  skip: process.platform === 'win32' && 'fixture uses a POSIX executable',
}, async t => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { fileURLToPath } = await import('node:url');
  const { DatabaseSync } = await import('node:sqlite');
  const { makeStepMetadata } = await import('./fixtures/usage.mjs');
  const { hashEmailSha256 } = await import('../packages/core/src/account.mjs');
  const { runPreInvocationHook, readHookStatus } = await import('../packages/cli/src/hook.mjs');
  const { startNodeServer } = await import('../packages/server-node/src/server.mjs');
  const home = mkdtempSync(join(tmpdir(), 'agy-family-local-cli-'));
  const server = await startNodeServer({ host: '127.0.0.1', port: 0, dbPath: ':memory:', adminKey: 'local-test' });
  t.after(async () => { await server.close(); rmSync(home, { recursive: true, force: true }); });
  const url = 'http://127.0.0.1:' + server.port;
  const request = async (path, method = 'GET', body) => {
    const res = await fetch(url + '/api/' + path, { method, headers: {
      'Content-Type': 'application/json', 'X-Admin-Key': 'local-test',
    }, body: JSON.stringify(body) });
    assert.ok(res.ok, String(res.status));
    return res.json();
  };
  const account = 'family@example.com';
  const personal = 'personal@example.com';
  const created = await request('admin/members', 'POST', { name: 'Family', email: account, quotaPct: 75 });
  const memberPath = 'admin/members/' + created.member.id;
  const start = Date.now() - 60_000;
  await request('admin/settings', 'PATCH', { familyStartAt: start, syncIntervalSeconds: 3600 });
  await request(memberPath, 'PATCH', { lockMode: 'locked' });
  const file = join(home, 'email');
  const bin = join(home, 'agy');
  const log = join(home, 'calls.log');
  const usage = JSON.parse(readFileSync(new URL('./fixtures/agy-usage.json', import.meta.url), 'utf8'));
  // Keep the sample's countdown valid whenever this test runs.
  const offset = Date.now() - Date.parse('2026-12-25T10:06:00Z');
  for (const group of usage.command.data.groups) for (const b of group.buckets) {
    if (b.reset_time) b.reset_time = new Date(Date.parse(b.reset_time) + offset).toISOString();
  }
  writeFileSync(join(home, 'usage.json'), JSON.stringify(usage));
  writeFileSync(bin, [
    '#!/bin/sh',
    'HOME="$(dirname "$0")"',
    'echo "$*" >> "$HOME/calls.log"',
    'case "$*" in',
    '  "login --status") echo "Signed in as $(cat "$HOME/email") (Google OAuth)." ; test ! -f "$HOME/fail" ;;',
    '  "usage --json") cat "$HOME/usage.json" ;;',
    '  *) exit 1 ;;',
    'esac',
  ].join('\n'), { mode: 0o700 });
  const calls = () => readFileSync(log, 'utf8').trim().split('\n');
  const state = join(home, '.config', 'agy-family');
  const readState = name => JSON.parse(readFileSync(join(state, name + '.json'), 'utf8'));
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, 'pricing-cache.json'), JSON.stringify({ rates: {}, fetchedAt: Date.now() }));
  const root = join(home, '.gemini', 'antigravity-cli', 'conversations');
  mkdirSync(root, { recursive: true });
  function record(tsMs, input) {
    const db = new DatabaseSync(join(root, 'test.db'));
    db.exec('CREATE TABLE IF NOT EXISTS steps (step_type INTEGER, status INTEGER, metadata BLOB)');
    db.prepare('INSERT INTO steps VALUES (15,3,?)').run(makeStepMetadata({ tsMs, input, output: 0, cacheRead: 0, thinking: 0 }));
    db.close();
  }
  const cliPath = fileURLToPath(new URL('../packages/cli/bin/agy-family.mjs', import.meta.url));
  const cli = (...args) => promisify(execFile)(process.execPath, [cliPath, ...args], {
      env: { ...process.env, HOME: home, USERPROFILE: home, AGY_BIN: bin, AGY_TEST_PROFILE: '1' },
      timeout: 15_000,
    });
  const boardStatus = async () => (await request('board')).members[0].accountStatus;
  const hook = () => runPreInvocationHook({ home, payload: { modelName: 'Gemini' } });
  record(start - 1, 999_999);
  record(start, 100);
  writeFileSync(file, account);
  await cli('join', created.inviteUri);
  assert.deepEqual(calls(), ['login --status', 'usage --json']);
  assert.equal(readHookStatus({ home }).preInvocation, true);
  assert.equal(await boardStatus(), 'verified');
  assert.equal(hook().terminationBehavior, 'terminate');
  assert.equal(readState('last-payload').account.attribution.estimatedBuckets, 1);
  assert.equal(readState('last-payload').buckets[0].inputTokens, 100);
  const pools = readState('last-payload').subscriptionQuota.buckets;
  assert.equal(pools['gemini-weekly'].remainingFraction, 0.8026366829872131);
  assert.equal(pools['3p-weekly'].remainingFraction, 0.7546648979187012);
  assert.equal(pools['gemini-weekly'].resetTime, usage.command.data.groups[0].buckets[0].reset_time);
  assert.equal(pools['3p-5h'].resetTime, undefined);
  const board = await request('board');
  assert.equal(board.summary.quotaMode, 'subscription');
  const quota = board.masterSubscriptionQuota;
  assert.equal(quota.windowObservedAt['gemini-weekly'], pools['gemini-weekly'].observedAt);
  assert.equal(quota.gemini.weeklyPct, 80.3);
  assert.equal(quota.gemini.fiveHourPct, 90.5);
  assert.equal(quota.thirdParty.weeklyPct, 75.5);
  assert.equal(quota.thirdParty.fiveHourPct, 100);
  const firstMember = board.members[0];
  assert.equal(firstMember.sharePct, 100);
  const { gemini, thirdParty } = firstMember.subscriptionUsage;
  assert.equal(gemini.quotaPct, 75);
  assert.equal(gemini.memberPoolPct, 19.7);
  assert.equal(gemini.quotaUsedPct, 26.3);
  assert.equal(gemini.status, 'ok');
  assert.equal(thirdParty.status, 'pending', 'no Claude/GPT usage to allocate');
  const status = await cli('status');
  assert.match(status.stdout, /Gemini ≈19\.7% \/ 75% · Claude\/GPT pending \/ 75%/);
  assert.deepEqual(calls(), ['login --status', 'usage --json'], 'status reads the board without calling AGY');
  record(Date.now(), 200);
  writeFileSync(file, personal);
  const other = await cli('account', 'check');
  assert.match(other.stdout, /不匹配/);
  assert.ok(!other.stdout.includes(personal));
  assert.deepEqual(hook(), {});
  assert.equal(await boardStatus(), 'verified', 'manual check changes the local state only');
  record(Date.now(), 999_999);
  await cli('sync', '--refresh-quota');
  assert.equal(await boardStatus(), 'mismatch');
  const mismatch = readState('last-payload');
  assert.deepEqual(mismatch.buckets, []);
  assert.equal(mismatch.odometer, null);
  assert.ok(!mismatch.subscriptionQuota && !mismatch.sessionWatermarks);
  assert.ok(!JSON.stringify(mismatch).includes(hashEmailSha256(personal)));
  assert.ok(!JSON.stringify(mismatch).includes(personal));
  writeFileSync(file, account);
  writeFileSync(join(home, 'fail'), '1');
  assert.match((await cli('account', 'check')).stdout, /未核验/);
  record(Date.now(), 999_999);
  await cli('sync', '--refresh-quota');
  assert.equal(await boardStatus(), 'unknown');
  assert.deepEqual(readState('last-payload').buckets, []);
  assert.deepEqual(hook(), {}, 'do not use an email printed by a failed process');
  rmSync(join(home, 'fail'));
  assert.match((await cli('account', 'check')).stdout, /账号匹配/);
  assert.equal(hook().terminationBehavior, 'terminate');
  record(Date.now(), 300);
  await request(memberPath, 'PATCH', { lockMode: 'unlocked' });
  await cli('sync');
  assert.equal(await boardStatus(), 'verified');
  assert.deepEqual(hook(), {});
  const back = readState('last-payload');
  assert.equal((await server.db.get('SELECT SUM(input_tokens) AS n FROM usage_buckets')).n, 600);
  assert.equal(back.odometer.allTimeSteps, 3);
  assert.equal(back.sessionWatermarks[0].steps, 3);
  assert.equal((await request('board?period=7d')).members[0].steps, 3);
  assert.deepEqual(calls(), ['login --status', 'usage --json', 'login --status', 'login --status', 'login --status']);

  // Exercise the actual child command with two extreme board intervals.
  // Capture dispatch so the test waits for every child before deleting HOME.
  const { runStopHookLocal, REPORT_INTERVAL_MS } = await import('../packages/cli/src/hook-runtime.mjs');
  const previousBin = process.env.AGY_BIN;
  t.after(() => {
    if (previousBin === undefined) delete process.env.AGY_BIN;
    else process.env.AGY_BIN = previousBin;
  });
  process.env.AGY_BIN = bin;
  const stop = async () => {
    const children = [];
    const result = await runStopHookLocal({ home, cliPath, platform: 'linux', spawnFn(exe, args, options) {
      children.push(promisify(execFile)(exe, args, {
        cwd: home, timeout: 15_000,
        env: { ...options.env, HOME: home, USERPROFILE: home, AGY_TEST_PROFILE: '1' },
      }));
      return {};
    } });
    await Promise.all(children);
    assert.equal(children.length, result.report.started ? 1 : 0);
    return result;
  };
  assert.equal(readState('sync-schedule').intervalSeconds, 3600);
  await cli('sync', '--refresh-quota', '--quiet');
  assert.equal(calls().length, 5, 'an ordinary quiet upload is throttled');
  const first = await stop();
  assert.equal(first.report.started, true);
  assert.equal(first.accountChecked, true);
  assert.deepEqual(calls().slice(5), ['login --status', 'usage --json']);
  const firstReport = readState('hook-report-state');
  assert.equal(firstReport.quotaBaseUsd, readState('last-result').pool.todayCapUsd);
  record(Date.now(), 1_000_000);
  const early = await stop();
  assert.equal(early.report.thresholdReached, true);
  assert.equal(early.accountChecked, true);
  assert.deepEqual(calls().slice(7), ['login --status', 'usage --json'], 'the 1% threshold bypasses a 3600s quiet throttle');
  assert.equal((await server.db.get('SELECT SUM(input_tokens) AS n FROM usage_buckets')).n, 1_000_600);
  await request('admin/settings', 'PATCH', { syncIntervalSeconds: 15 });
  const adjustElapsed = ms => writeFileSync(join(state, 'hook-report-state.json'), JSON.stringify({
    ...readState('hook-report-state'), lastReportAt: Date.now() - ms,
  }));
  adjustElapsed(REPORT_INTERVAL_MS);
  assert.equal((await stop()).report.started, true);
  assert.deepEqual(calls().slice(9), ['login --status', 'usage --json'], 'the 5m boundary also bypasses the 3600s quiet throttle');
  assert.equal(readState('sync-schedule').intervalSeconds, 15);
  adjustElapsed(16_000);
  const localBefore = readState('local-stats');
  record(Date.now(), 10);
  const firstLocal = await stop();
  assert.equal(firstLocal.report.started, false);
  assert.equal(readState('local-stats').tokens, localBefore.tokens + 10);
  assert.equal(readState('local-stats').pendingBuckets, 1);
  record(Date.now(), 20);
  const blocked = await stop();
  assert.equal(readState('local-stats').steps, localBefore.steps + 2);
  assert.equal(readState('local-stats').tokens, localBefore.tokens + 30);
  assert.equal(readState('local-stats').pendingBuckets, 1);
  assert.equal((await server.db.get('SELECT SUM(input_tokens) AS n FROM usage_buckets')).n, 1_000_600);
  assert.equal(blocked.accountChecked, false);
  assert.equal(blocked.report.started, false);
  assert.equal(calls().length, 11, '15s board setting never shortens the 5m Stop window');

  adjustElapsed(REPORT_INTERVAL_MS);
  assert.equal((await stop()).report.started, true);
  assert.equal((await server.db.get('SELECT SUM(input_tokens) AS n FROM usage_buckets')).n, 1_000_630);
  assert.equal(existsSync(join(state, 'pending-buckets.json')), false);
  assert.deepEqual(calls().slice(11), ['login --status', 'usage --json']);
  await cli('leave');
  assert.equal(readHookStatus({ home }).installed, false);
  assert.equal(existsSync(join(state, 'hook-report-state.json')), false);
  assert.ok(readAccountWindows({ home }).checks.length > 0, 'leaving preserves the local account history');
  writeFileSync(file, personal);
  await assert.rejects(cli('join', created.inviteUri), /与邀请码绑定邮箱不一致/);
  writeFileSync(join(home, 'fail'), '1');
  await assert.rejects(cli('join', created.inviteUri), /无法确认当前 AGY 账号/);
  assert.equal(existsSync(join(state, 'client.json')), false);
  assert.equal(readHookStatus({ home }).installed, false);
  assert.deepEqual(calls().slice(13), ['login --status', 'login --status']);
  await cli('hook', 'install');
  await cli('uninstall');
  assert.equal(readHookStatus({ home }).installed, false);
  assert.equal(existsSync(join(state, 'account-windows.json')), false);
});
