import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  hookReportStatePath,
  maybeShowQuotaReminder,
  REPORT_INTERVAL_MS,
  runStopHookLocal,
  showLocalQuotaReminder,
  triggerHookReport,
} from '../packages/cli/src/hook-runtime.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeClientMemberships, writeLockStateFromSyncResult } from '../packages/cli/src/client-state.mjs';
import { accountWindowsPath } from '../packages/core/src/account-windows.mjs';
import { evaluateMemberLockState } from '../packages/server-core/src/stats/caps-lock.mjs';
import { readJsonSafe, writeJsonAtomic } from '../packages/core/src/fs-json.mjs';
import {
  buildPreInvocationBlock,
  installSafeAgyHooks,
  readHookStatus,
  runPreInvocationHook,
  uninstallSafeAgyHooks,
} from '../packages/cli/src/hook.mjs';

function fakeChild() {
  return { unref() {} };
}

test('local reminders distinguish a personal weekly limit from the share of reported costs', t => {
  const home = mkdtempSync(join(os.tmpdir(), 'agy-family-reminder-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const messages = [];
  const remind = member => maybeShowQuotaReminder({
    home, cfg: { url: 'https://fixture.test' },
    result: { member: { name: 'Alice', quotaPct: 20, ...member } },
    notify: ({ message }) => messages.push(message),
  });
  const weekly = { quotaMode: 'subscription', limitingQuotaPool: 'gemini', quotaStatus: 'over', quotaUsedPct: 105 };
  assert.equal(remind(weekly).notified, true);
  assert.match(messages[0], /Gemini 周池已超额，个人限额已用 105%（分配比例 20%）/);
  assert.equal(remind(weekly).reason, 'deduped');
  assert.equal(remind({ quotaMode: 'relative', quotaStatus: 'ok', sharePct: 100, quotaUsedPct: null }).notified, false);
  assert.equal(remind({ quotaMode: 'relative', quotaStatus: 'warn', sharePct: 24, quotaUsedPct: 120 }).notified, true);
  assert.match(messages[1], /费用占比为 24%，超过分配目标 20%/);
  assert.doesNotMatch(messages[1], /120%|周池/);
});

test('Ubuntu reminders use notify-send through the desktop session', t => {
  const home = mkdtempSync(join(os.tmpdir(), 'agy-family-ubuntu-reminder-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const calls = [];
  const sent = maybeShowQuotaReminder({
    home,
    cfg: { url: 'https://fixture.test' },
    result: { member: { name: 'Alice', quotaStatus: 'over', quotaPct: 20, quotaUsedPct: 105 } },
    now: Date.now(),
    platform: 'linux',
    notify: ({ title, message, platform }) => {
      calls.push({ title, message, platform });
      return true;
    },
  });
  // maybeShowQuotaReminder's notification callback is intentionally isolated
  // here. The lower-level command shape is covered by showLocalQuotaReminder.
  assert.equal(sent.notified, true);
  assert.equal(calls[0].platform, 'linux');

  const spawned = [];
  assert.equal(showLocalQuotaReminder({
    platform: 'linux',
    title: '额度提醒',
    message: '已超额 20%',
    spawnFn: (...args) => {
      spawned.push(args);
      return { unref() {} };
    },
  }), true);
  assert.deepEqual(spawned[0].slice(0, 2), [
    'notify-send',
    ['--app-name=agy-family', '--urgency=normal', '额度提醒', '已超额 20%'],
  ]);
});

test('local reminders clear stale over-quota results after the official weekly reset', t => {
  const home = mkdtempSync(join(os.tmpdir(), 'agy-family-reminder-reset-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const now = Date.now();
  const messages = [];
  const cfg = { url: 'https://fixture.test' };
  const stale = {
    member: {
      name: 'Alice',
      quotaMode: 'subscription',
      quotaPct: 20,
      quotaStatus: 'over',
      quotaUsedPct: 148,
      limitingQuotaPool: 'gemini',
      resetAt: now - 1,
    },
  };
  const cleared = maybeShowQuotaReminder({
    home, cfg, result: stale, totals: { usd: 999 }, now,
    notify: ({ message }) => messages.push(message),
  });
  assert.deepEqual(cleared, { notified: false, reason: 'quota-reset' });
  assert.deepEqual(messages, []);
  assert.equal(readJsonSafe(join(home, '.config/agy-family/local-reminder.json')).status, 'ok');

  const staleWithFreshLocalQuota = maybeShowQuotaReminder({
    home, cfg, result: stale, totals: { usd: 999 }, quotaResetAt: now + 120_000, now,
    notify: ({ message }) => messages.push(message),
  });
  assert.deepEqual(staleWithFreshLocalQuota, { notified: false, reason: 'quota-reset' });
  assert.deepEqual(messages, []);

  const active = {
    ...stale,
    member: { ...stale.member, resetAt: now + 60_000 },
  };
  const notified = maybeShowQuotaReminder({
    home, cfg, result: active, totals: { usd: 12.34 }, now,
    notify: ({ message }) => messages.push(message),
  });
  assert.equal(notified.notified, true);
  assert.match(messages[0], /本周期本机约 \$12\.34/);

  const noResetInServerResult = { member: { ...stale.member } };
  delete noResetInServerResult.member.resetAt;
  const fromLocalUsage = maybeShowQuotaReminder({
    home, cfg, result: noResetInServerResult, totals: { usd: 3.21 }, quotaResetAt: now + 120_000, now,
    notify: ({ message }) => messages.push(message),
  });
  assert.equal(fromLocalUsage.notified, true);
  assert.match(messages[1], /本周期本机约 \$3\.21/);
});

test('Hook report waits five minutes and keeps one last-report timestamp', async () => {
  const home = mkdtempSync(join(os.tmpdir(), 'agy-family-hook-report-'));
  const calls = [];
  try {
    const first = await triggerHookReport({
      home,
      cliPath: '/tmp/agy-family.mjs',
      now: 1_000,
      spawnFn: (...args) => { calls.push(args); return fakeChild(); },
    });
    assert.equal(first.started, true);
    assert.equal(calls.length, 1);
    const blocked = await triggerHookReport({
      home,
      cliPath: '/tmp/agy-family.mjs',
      now: 1_000 + REPORT_INTERVAL_MS - 1,
      spawnFn: (...args) => { calls.push(args); return fakeChild(); },
    });
    assert.equal(blocked.started, false);
    assert.equal(calls.length, 1);
    const next = await triggerHookReport({
      home,
      cliPath: '/tmp/agy-family.mjs',
      now: 1_000 + REPORT_INTERVAL_MS,
      spawnFn: (...args) => { calls.push(args); return fakeChild(); },
    });
    assert.equal(next.started, true);
    assert.equal(calls.length, 2);
    assert.equal(readJsonSafe(hookReportStatePath(home)).lastReportAt, 1_000 + REPORT_INTERVAL_MS);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('concurrent Stop events check the account and dispatch only once per batch', async t => {
  const home = mkdtempSync(join(os.tmpdir(), 'agy-family-stop-race-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let checks = 0;
  const attempts = [];
  const stop = (now, localUsd) => triggerHookReport({
    home, cliPath: '/tmp/agy-family.mjs', now, localUsd, quotaBase: 100, scope: 'test-family',
    beforeReport: async () => { checks++; await new Promise(resolve => setImmediate(resolve)); },
    spawnFn: (_exe, args, options) => {
      assert.equal(options.env.AGY_FAMILY_HOOK_CHILD, '1');
      attempts.push(args.slice(1));
      return fakeChild();
    },
  });
  for (const [now, total, count] of [[1000, 1, 1], [2000, 1.5, 0], [3000, 2, 1], [3000 + REPORT_INTERVAL_MS, 2, 1]]) {
    const reports = await Promise.all(Array.from({ length: 8 }, () => stop(now, total)));
    assert.equal(reports.filter(r => r.started).length, count);
  }
  assert.equal(checks, 3);
  assert.deepEqual(attempts, Array(3).fill(['sync', '--refresh-quota', '--quiet']));
});

test('local usage delta can force a report before the five-minute interval', async () => {
  const home = mkdtempSync(join(os.tmpdir(), 'agy-family-hook-threshold-'));
  try {
    const first = await triggerHookReport({
      home,
      cliPath: '/tmp/agy-family.mjs',
      now: 1_000,
      localUsd: 10,
      quotaBase: 100,
      spawnFn: () => fakeChild(),
    });
    assert.equal(first.started, true);
    const forced = await triggerHookReport({
      home,
      cliPath: '/tmp/agy-family.mjs',
      now: 2_000,
      localUsd: 11.01,
      quotaBase: 100,
      spawnFn: () => fakeChild(),
    });
    assert.equal(forced.started, true);
    assert.equal(forced.thresholdReached, true);
    const next = localUsd => triggerHookReport({
      home, cliPath: '/tmp/agy-family.mjs', now: 3_000, localUsd, quotaBase: 1, spawnFn: () => fakeChild(),
    });
    assert.equal((await next(11.0199999)).started, false);
    const exact = await next(11.02);
    assert.equal(exact.usageDelta, 0.01);
    assert.equal(exact.thresholdReached, true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('safe Hook installation preserves Stop and PreInvocation only', () => {
  const home = mkdtempSync(join(os.tmpdir(), 'agy-family-hook-install-'));
  try {
    const installed = installSafeAgyHooks({ home, cliPath: 'C:\\agy\\agy-family.mjs', nodePath: 'C:\\node\\node.exe', platform: 'win32' });
    assert.deepEqual(installed.events, ['Stop', 'PreInvocation']);
    const status = readHookStatus({ home });
    assert.equal(status.stop, true);
    assert.equal(status.preInvocation, true);
    assert.equal('statusLine' in status, false);
    assert.equal(uninstallSafeAgyHooks({ home }).removed, true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('pre-invocation hook blocks only an active cached lock', () => {
  const home = mkdtempSync(join(os.tmpdir(), 'agy-family-hook-'));
  try {
    assert.deepEqual(runPreInvocationHook({ home, payload: { modelName: 'gemini' } }), {});
    assert.equal(buildPreInvocationBlock('blocked').terminationBehavior, 'terminate');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('Stop Hook does not require a process scan and does not skip when AGY process detection is unavailable', async () => {
  const home = mkdtempSync(join(os.tmpdir(), 'agy-family-hook-passive-'));
  try {
    const result = await runStopHookLocal({ home, cliPath: '/test/agy-family.mjs', now: 1_000,
      spawnFn: () => assert.fail('no family registered') });
    assert.equal(result.accountChecked, false);
    assert.equal(result.report.reason, 'not-joined');
    assert.equal(readJsonSafe(hookReportStatePath(home)), null);
    assert.equal(result.skipped, '');
    assert.equal(result.results.length, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('PreInvocation enforces the matching cached pool only, including a real hook-run invocation', t => {
  const home = mkdtempSync(join(os.tmpdir(), 'agy-family-lock-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const now = Date.now();
  const first = { id: 'primary', url: 'https://board.test', memberId: 'a', token: 'test-a', expectedEmailHash: 'a'.repeat(64) };
  const second = { id: 'b', stateDir: 'memberships/b', url: 'https://second.test', memberId: 'b', token: 'test-b', expectedEmailHash: 'b'.repeat(64) };
  writeClientMemberships(home, { activeId: first.id, memberships: [first, second] });
  const observe = (emailHash, status = 'observed') => writeJsonAtomic(accountWindowsPath(home), {
    windows: [{ from: now - 1000, emailHash, status }],
  });
  const policy = (poolKey, role = 'member') => evaluateMemberLockState({
    member: { role }, now, settings: { overQuotaAction: 'auto-lock' }, quotaMode: 'subscription', quotaPct: 20,
    subscriptionUsage: Object.fromEntries(['gemini', 'thirdParty'].map(key => [key, {
      poolKey: key, available: true, status: key === poolKey ? 'over' : 'ok',
      provisional: true, memberUsd: 20, memberSteps: 60, resetAt: now + 60_000,
    }])),
  });
  const cache = (cfg, lock, syncedAt = now, role = 'member') =>
    writeLockStateFromSyncResult({ member: { id: cfg.memberId, role, lock }, syncedAt }, { home, cfg, now });
  const hook = (modelName, at = now) => runPreInvocationHook({ home, now: at, payload: { modelName } });
  assert.equal(cache(first, policy('gemini')), true);
  assert.equal(cache(second, policy('thirdParty')), true);
  assert.deepEqual(hook('Gemini'), {}, 'no account observation yet');
  observe(first.expectedEmailHash);
  assert.equal(policy('gemini').provisional, true);
  assert.equal(hook('MODEL_PLACEHOLDER_M532').terminationBehavior, 'terminate');
  assert.equal(hook('auto').terminationBehavior, 'terminate');
  for (const model of ['Claude', 'Opus', 'Sonnet', 'Haiku', 'Fable', 'GPT', 'Model #1400']) assert.deepEqual(hook(model), {});
  assert.deepEqual(hook('Gemini', now + 60_000), {}, 'expired lock');
  const proc = spawnSync(process.execPath, [
    fileURLToPath(new URL('../packages/cli/bin/agy-family.mjs', import.meta.url)), 'hook-run', 'pre-invocation',
  ], { env: { ...process.env, HOME: home, USERPROFILE: home, AGY_BIN: join(home, 'missing') },
    input: JSON.stringify({ model: 'gemini', lastUserInput: 'private user prompt' }), encoding: 'utf8', timeout: 5000 });
  assert.equal(proc.status, 0, proc.stderr);
  const result = JSON.parse(proc.stdout);
  assert.equal(result.terminationBehavior, 'terminate');
  assert.match(result.injectSteps[0].errorMessage.userMessage, /Gemini.*agy-family account check/);
  assert.doesNotMatch(proc.stdout, /systemMessage|private user prompt|test-a/);
  observe(second.expectedEmailHash);
  assert.deepEqual(hook('gemini'), {});
  assert.equal(hook('claude').terminationBehavior, 'terminate');
  observe('c'.repeat(64));
  assert.deepEqual(hook('gemini'), {});
  assert.deepEqual(hook('claude'), {});
  for (const status of ['unknown', 'signed-out']) {
    observe(first.expectedEmailHash, status);
    assert.deepEqual(hook('gemini'), {});
  }
  observe(first.expectedEmailHash);
  assert.equal(cache(first, policy(null), now + 1), true);
  assert.equal(cache(first, policy('gemini'), now), false, 'late stale response must not override unlock');
  assert.deepEqual(hook('gemini'), {});
  assert.equal(policy('gemini', 'manager').locked, false);
  assert.equal(cache(first, policy('gemini'), now + 2, 'manager'), true);
  assert.deepEqual(hook('gemini'), {});
  assert.equal(cache(first, { source: 'manual', locked: true }, now + 3, 'manager'), true);
  assert.equal(hook('gemini').terminationBehavior, 'terminate');
  for (const changed of [{ url: second.url }, { memberId: 'other' }, { expectedEmailHash: 'd'.repeat(64) }]) {
    observe(changed.expectedEmailHash || first.expectedEmailHash);
    writeClientMemberships(home, { memberships: [{ ...first, ...changed }] });
    assert.deepEqual(hook('gemini'), {});
  }
});
