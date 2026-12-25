import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  hookReportStatePath,
  REPORT_INTERVAL_MS,
  runStopHookLocal,
  triggerHookReport,
} from '../packages/cli/src/hook-runtime.mjs';
import { readJsonSafe } from '../packages/core/src/fs-json.mjs';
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
      force: true,
      spawnFn: () => fakeChild(),
    });
    assert.equal(forced.started, true);
    assert.equal(forced.thresholdReached, true);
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
    const result = await runStopHookLocal({ home, cliPath: '', now: 1_000 });
    assert.equal(result.skipped, '');
    assert.equal(result.results.length, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
