import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseUsage, refreshOfficialQuota } from '../packages/core/src/official-quota.mjs';
import { mergeUsageBuckets, writeLocalQuotaCache, readLocalQuotaCache } from '../packages/core/src/quota.mjs';
import { hasFreshWeeklyQuota } from '../packages/cli/src/quota-refresh.mjs';
import { accountWindowsPath } from '../packages/core/src/account-windows.mjs';
import { writeJsonAtomic } from '../packages/core/src/fs-json.mjs';

const observedAt = Date.parse('2026-12-25T10:06:00Z');
const rawJson = readFileSync(new URL('./fixtures/agy-usage.json', import.meta.url), 'utf8');
const rawText = [
  'Quota:',
  'Gemini Models\u00a0\u00a0  Weekly Limit Remaining     80%   2026-12-31 21:42 CST',
  'Gemini Models\tFive Hour Limit Remaining\t90%\t2026-12-25 20:42 CST',
  'Claude and GPT models  Weekly Limit Remaining     75%   2027-01-01 00:20 CST',
  'Claude and GPT models  Five Hour Limit Remaining  100%',
].join('\r\n\r\n');

function newHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'agy-usage-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test('quota comes from the structured buckets, ignoring rounded response text and token counters', () => {
  const { quota } = parseUsage(rawJson);
  assert.equal(quota['gemini-weekly'].remaining_fraction, 0.8026366829872131);
  assert.equal(quota['gemini-weekly'].reset_time, '2026-12-31T13:42:34Z');
  assert.equal(quota['gemini-5h'].remaining_fraction, 0.9046725630760193);
  assert.equal(quota['3p-weekly'].remaining_fraction, 0.7546648979187012);
  assert.equal(quota['3p-5h'].remaining_fraction, 1);
  assert.equal(quota['3p-5h'].reset_time, undefined);
  assert.equal(parseUsage(JSON.stringify({ response: rawText, usage: { total_tokens: 1 } })), null);
  assert.equal(parseUsage(rawJson.replace('"name": "usage"', '"name": "other"')), null);
  const invalid = JSON.parse(rawJson);
  assert.equal(parseUsage(JSON.stringify({ ...invalid, num_turns: 1 })), null);
  invalid.command.data.groups.push(invalid.command.data.groups[0]);
  assert.equal(parseUsage(JSON.stringify(invalid)), null);
});

test('text reset times use local CST and handle midnight across New Year', () => {
  const prior = process.env.TZ;
  try {
    process.env.TZ = 'Asia/Shanghai';
    const { quota } = parseUsage(rawText);
    assert.equal(quota['gemini-weekly'].reset_time, '2026-12-31T13:42:00.000Z');
    assert.equal(quota['gemini-5h'].reset_time, '2026-12-25T12:42:00.000Z');
    assert.equal(quota['3p-weekly'].reset_time, '2026-12-31T16:20:00.000Z');
    assert.equal(quota['3p-5h'].reset_time, undefined);
    process.env.TZ = 'America/Chicago';
    assert.equal(parseUsage(rawText).quota['gemini-weekly'].reset_time, '2027-01-01T03:42:00.000Z');
  } finally {
    if (prior === undefined) delete process.env.TZ;
    else process.env.TZ = prior;
  }
});

test('join accepts only a fresh weekly window for its own verified account', t => {
  const home = newHome(t);
  const key = 'a'.repeat(64);
  const now = observedAt;
  const fresh = () => hasFreshWeeklyQuota({ home, expectedEmailHash: key, now });
  const save = (id, attrs = {}, emailHash = key) => writeLocalQuotaCache({ accounts: { [emailHash]: {
    emailHash, source: 'agy-usage', observedAt, buckets: { [id]: { remainingFraction: 0.8, ...attrs } },
  } } }, { home });
  assert.equal(fresh(), false);
  save('gemini-5h');
  assert.equal(fresh(), false);
  save('gemini-weekly', {}, 'b'.repeat(64));
  assert.equal(fresh(), false);
  save('gemini-weekly', { observedAt: now - 2 * 3600_000 - 1 });
  assert.equal(fresh(), false);
  save('gemini-weekly', { resetTime: new Date(now - 1).toISOString() });
  assert.equal(fresh(), false);
  save('gemini-weekly');
  assert.equal(fresh(), true);
});

test('each quota observation uses the start of the successful command, including a fallback', {
  skip: process.platform === 'win32' && 'fixture uses a POSIX executable',
}, async t => {
  const home = newHome(t);
  const bin = join(home, 'agy');
  const key = 'a'.repeat(64);
  writeJsonAtomic(accountWindowsPath(home), { windows: [{ from: 1, status: 'observed', emailHash: key }] });
  writeFileSync(bin, [
    '#!/usr/bin/env node',
    'const fs = require("node:fs");',
    'fs.appendFileSync("started", Date.now() + "\\n");',
    'if (!process.argv.includes("--json")) console.log("Gemini weekly 70%");',
    'else if (!process.env.FALLBACK) console.log(JSON.stringify({groups:[{buckets:[{id:"gemini-weekly",remaining_fraction:0.8}]}]}));',
  ].join('\n'), { mode: 0o700 });
  for (const FALLBACK of ['', '1']) {
    writeFileSync(join(home, 'started'), '');
    const start = Date.now();
    const result = await refreshOfficialQuota({ home, expectedEmailHash: key, explicit: true,
      env: { ...process.env, AGY_BIN: bin, FALLBACK } });
    const started = readFileSync(join(home, 'started'), 'utf8').trim().split('\n').map(Number);
    assert.equal(started.length, FALLBACK ? 2 : 1);
    const at = result.quota.observedAt;
    assert.ok(at >= (FALLBACK ? started[0] : start) && at <= started.at(-1));
    assert.equal(result.quota.buckets['gemini-weekly'].observedAt, at);
    const cache = readLocalQuotaCache({ home });
    assert.equal(cache.accounts[key].observedAt, at);
    assert.equal(cache.observedAt, at);
    assert.ok(cache.accounts[key].updatedAt >= started.at(-1));
  }
});

test('a slow response cannot replace a later command or redate another pool', () => {
  const previous = { source: 'agy-usage', observedAt: observedAt + 20, buckets: {
    'gemini-weekly': { remainingFraction: 0.8, observedAt: observedAt + 20 },
  } };
  const merged = mergeUsageBuckets({
    'gemini-weekly': { remaining_fraction: 0.6 }, '3p-weekly': { remaining_fraction: 0.5 },
  }, previous, observedAt + 100, { observedAt });
  assert.equal(merged['gemini-weekly'].remainingFraction, 0.8);
  assert.equal(merged['gemini-weekly'].observedAt, observedAt + 20);
  assert.equal(merged['3p-weekly'].observedAt, observedAt);
});

test('usage fallback reads a single text table and respects refusals and account changes', {
  skip: process.platform === 'win32' && 'fixture uses a POSIX executable',
}, async t => {
  const home = newHome(t);
  const bin = join(home, 'agy');
  const log = join(home, 'commands');
  const key = 'a'.repeat(64);
  const record = emailHash => ({ windows: [{ from: observedAt - 1, status: 'observed', emailHash }] });
  writeJsonAtomic(accountWindowsPath(home), record(key));
  writeFileSync(join(home, 'other-account'), JSON.stringify(record('b'.repeat(64))));
  writeFileSync(join(home, 'json'), rawJson);
  writeFileSync(join(home, 'mismatch'), JSON.stringify({ ...JSON.parse(rawJson), email: 'private@example.test' }));
  const table = rawText.replaceAll(' CST', ' +0800');
  writeFileSync(join(home, 'text'), table);
  writeFileSync(bin, [
    '#!/bin/sh',
    'echo "$*" >> commands',
    'case "$*" in',
    '  "usage --json")',
    '    case "$MODE" in',
    '      ok) cat json ;;',
    '      unsupported) echo "unknown flag --json" >&2; exit 2 ;;',
    '      malformed) echo "{" ;;',
    '      limit) echo "HTTP 429" >&2; exit 1 ;;',
    '      denied) echo "PERMISSION_DENIED" >&2; exit 1 ;;',
    '      loggedout) echo "invalid_grant" >&2; exit 1 ;;',
    '      mismatch) cat mismatch ;;',
    '      trial) echo "Error #3501" >&2; exit 1 ;;',
    '      subscription) echo "SUBSCRIPTION_REQUIRED" ;;',
    '      timeout) exec sleep 2 ;;',
    '      switch) cp other-account .config/agy-family/account-windows.json ;;',
    '    esac ;;',
    '  "usage") test "$MODE" = empty || cat text ;;',
    '  *) exit 3 ;;',
    'esac',
  ].join('\n'), { mode: 0o700 });
  const run = async (mode, expectedCalls) => {
    writeFileSync(log, '');
    const result = await refreshOfficialQuota({ home, now: observedAt, explicit: true, expectedEmailHash: key,
      timeoutMs: mode === 'timeout' ? 200 : 3000, env: { ...process.env, MODE: mode, AGY_BIN: bin } });
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), expectedCalls, mode);
    return result;
  };
  const once = ['usage --json'];
  const fallback = [...once, 'usage'];
  for (const mode of ['unsupported', 'malformed']) {
    const result = await run(mode, fallback);
    assert.equal(result.format, 'text');
    const data = result.quota.buckets;
    assert.equal(data['gemini-weekly'].remainingFraction, 0.8);
    assert.equal(data['gemini-5h'].remainingFraction, 0.9);
    assert.equal(data['3p-weekly'].remainingFraction, 0.75);
    assert.equal(data['3p-5h'].remainingFraction, 1);
    assert.equal(data['3p-5h'].resetTime, undefined);
  }
  const exact = await run('ok', once);
  assert.equal(exact.format, 'json');
  const reset = exact.quota.buckets['gemini-weekly'].resetTime;
  assert.equal(reset, '2026-12-31T13:42:34.000Z');
  writeFileSync(join(home, 'text'), table.replace('80%', '70%'));
  const reduced = await run('malformed', fallback);
  assert.equal(reduced.quota.buckets['gemini-weekly'].remainingFraction, 0.7);
  assert.equal(reduced.quota.buckets['gemini-weekly'].resetTime, reset);
  const cache = readLocalQuotaCache({ home });
  assert.equal((await run('empty', fallback)).captured, false);
  for (const [mode, reason] of [
    ['limit', 'rate-limited'], ['denied', 'forbidden'], ['loggedout', 'forbidden'],
    ['subscription', 'subscription-required'], ['trial', 'subscription-required'],
    ['timeout', 'timeout'], ['mismatch', 'account-changed'], ['switch', 'account-changed'],
  ]) {
    assert.equal((await run(mode, once)).reason, reason);
  }
  assert.deepEqual(readLocalQuotaCache({ home }), cache);
});
