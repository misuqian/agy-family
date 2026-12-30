import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregateHourlyBuckets, HOUR_MS } from '../packages/core/src/buckets.mjs';
import { estimateUsageUsd, lookupQuotaMultiplier, lookupRates } from '../packages/core/src/pricing.mjs';
import { MODEL_ENUM_MAP } from '../packages/core/src/protobuf.mjs';
import { bucketKey, diffSyncBuckets } from '../packages/core/src/sync.mjs';
import { hashEmailSha256 } from '../packages/core/src/account.mjs';
import { createApp } from '../packages/server-core/src/index.mjs';
import {
  buildBoardCsv, buildEffectivePricingTable, computeBucketCostParts, computeSubscriptionQuotaAllocation,
  evaluateCapStatus, evaluateMemberLockState, resolveFamilyQuotas,
} from '../packages/server-core/src/stats.mjs';
import { createSqliteAdapter } from '../packages/server-node/src/db-sqlite.mjs';

const hour = Date.UTC(2026, 11, 29, 12);
const now = hour + 30 * 60_000;
const rate = { input: 0.2, output: 1, cacheRead: 0.02 };
const lookup = (name, opts) => lookupRates(name, { useLocalSources: false, ...opts });

test('prices isolate model variants at every tier while preserving explicit aliases and one-way preview inheritance', () => {
  for (const model of new Set(Object.values(MODEL_ENUM_MAP))) {
    assert.equal(lookup(model)?.source, 'builtin', model);
  }
  for (const [override, model, expected] of [
    ['gemini-3-5-flash-lite', 'Gemini 3.5 Flash', 1.5],
    ['gemini-3-5-flash', 'Gemini 3.5 Flash Lite', 0.3],
    ['gemini-3-flash-preview', 'Gemini 3 Flash', 0.5],
    ['gemini-3-1-flash-lite', 'Gemini 3.1 Flash Image', 0.3],
    ['claude-opus-5-5', 'Claude Opus 5', 5],
    ['claude-opus-5', 'Claude Opus 5.5', 4],
    ['gemini-4-carbon-preview', 'Gemini 4 Carbon', 4],
    ['gemini-4-carbon-20261201', 'Gemini 4 Carbon', 4],
    ['claude-opus-5-2026-12-01', 'Claude Opus 5', 5],
  ]) {
    const rates = { [override]: rate };
    for (const opts of [{ customPricing: rates }, { pricingCache: { rates } }]) {
      assert.equal(lookup(model, opts).input, expected, override + ' -> ' + model);
      assert.equal(lookup(override, opts).input, 0.2);
    }
  }
  const customPricing = { 'gemini-4-carbon': rate, 'gemini-3-flash': rate };
  for (const model of ['Gemini Carbon', 'Gemini 4 Carbon (High)', 'google/gemini-4-carbon-20261201',
    'Gemini 4 Carbon (Thinking)', 'Gemini 3 Flash Preview', 'gemini-3-flash-exp-05-06']) {
    assert.equal(lookup(model, { customPricing }).source, 'custom', model);
  }
  const preview = { ...rate, input: 0.7 };
  assert.equal(lookup('Gemini 3 Flash Preview', {
    customPricing: { ...customPricing, 'gemini-3-flash-preview': preview },
  }).input, 0.7);
  for (const name of ['Gemini', 'Claude', 'Model #9999', 'unrelated-provider', 'Gemini 3.5 Flash Unknown']) {
    assert.equal(lookup(name), null, name);
    assert.equal(lookup(name, { fallback: true }).isFallback, true, name);
  }
  assert.equal(lookupQuotaMultiplier('carbonized').multiplier, 1);
  assert.equal(lookupQuotaMultiplier('Custom Carbon Wrapper').multiplier, 3);
  assert.equal(lookupQuotaMultiplier('Gemini 4 Carbon', { quotaMultipliers: { 'gemini-4-carbon-20261201': 4 } }).multiplier, 3);
});

test('admin table quotes the same inherited, cached, and explicitly free prices as the board', () => {
  const settings = {
    customPricing: {
      'gemini-3-flash': rate,
      'gemini-4-carbon': { input: 1, output: 2 },
      'gemini-4-hydrogen': { input: 1, output: 2, cacheRead: 0 },
    },
    pricingCache: { source: 'models.dev', rates: {
      'gemini-3-flash-preview': { ...rate, input: 0.7 },
      'gemini-4-carbon': { ...rate, cacheRead: 0.04 },
      'gemini-4-neon': { ...rate, input: 1.2 },
    } },
  };
  const table = buildEffectivePricingTable(settings);
  for (const [model, input, cacheRead, source, isCustom] of [
    ['gemini-3-flash', 0.2, 0.02, 'custom', true],
    ['gemini-3-flash-preview', 0.2, 0.02, 'custom', false],
    ['gemini-4-carbon', 1, 0.04, 'custom', true],
    ['gemini-4-neon', 1.2, 0.02, 'models.dev', false],
    ['gemini-4-hydrogen', 1, 0, 'custom', true],
  ]) {
    const row = table.find(r => r.id === model);
    assert.deepEqual([row.input, row.cacheRead, row.source, row.isCustom], [input, cacheRead, source, isCustom]);
    const parts = computeBucketCostParts({ model, input_tokens: 1_000_000, cache_read_tokens: 1_000_000 }, settings);
    assert.equal(parts.inputUsd, row.input);
    assert.equal(parts.cacheReadUsd, row.cacheRead);
  }
  assert.equal(lookup('Gemini 3 Flash Preview 05-06', { pricingCache: settings.pricingCache }).input, 0.7);
  assert.equal(lookup('Gemini 4 Carbon', { customPricing: settings.customPricing }).cacheRead, 0.2);
});

test('new prices and precision alone never queue acknowledged hours, including on upgrade', () => {
  const bucket = { hourMs: hour, source: 'cli', model: 'Gemini 4 Carbon',
    inputTokens: 10, outputTokens: 0, cacheReadTokens: 0, thinkingTokens: 0, steps: 1, estUsd: 0.00004 };
  const oldAck = { [bucketKey(bucket)]: '10:0:0:0:1:0' };
  const currentAck = diffSyncBuckets([bucket]).nextSyncedHashes;
  for (const ack of [oldAck, currentAck]) {
    assert.equal(diffSyncBuckets([{ ...bucket, estUsd: 0.2 }], ack).changedBuckets, 0);
    assert.equal(diffSyncBuckets([bucket], ack, { fullSync: true }).changedBuckets, 1);
    for (const field of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'thinkingTokens', 'steps']) {
      assert.equal(diffSyncBuckets([{ ...bucket, [field]: bucket[field] + 1 }], ack).changedBuckets, 1, field);
    }
  }
});

test('API cost uses the same raw token rates as local aggregation and never adds thinking or the Carbon quota weight', () => {
  const rows = [
    ['Gemini Helium', 24_715_800, 2_784_300, 364_331_500, 85.2808125],
    ['Gemini 4 Carbon', 3_600_000, 331_200, 85_147_200, 38.05344],
    ['Claude Opus 5.5', 2_030_000, 310_000, 8_920_000, 16.104],
  ];
  for (const [model, input, output, cacheRead, expected] of rows) {
    const row = { model, input_tokens: input, output_tokens: output, cache_read_tokens: cacheRead, thinking_tokens: 5000 };
    const parts = computeBucketCostParts(row);
    assert.equal(parts.usd, expected);
    assert.equal(parts.quotaWeightUsd, expected * (model === 'Gemini 4 Carbon' ? 3 : 1));
    assert.equal(estimateUsageUsd({ model, input, output, cacheRead, useLocalSources: false }), expected);
  }
  const [bucket] = aggregateHourlyBuckets([{ ts: hour, input: 10, model: 'Gemini 4 Carbon' }], { now });
  assert.equal(bucket.estUsd, 0.00004);
  const csv = buildBoardCsv({ members: [{ usedUsd: bucket.estUsd, sources: { cliUsd: bucket.estUsd } }] });
  const [header, values] = csv.trim().split(/\r?\n/).map(line => line.split(','));
  assert.equal(values[header.indexOf('Est. USD')], '0.00004');
  assert.equal(values[header.indexOf('CLI USD')], '0.00004');
});

test('pricing corrections apply to both weekly shares and automatic locks without changing the official balance', () => {
  const membersRaw = [{ id: 'a', quota_pct: 50 }, { id: 'b', quota_pct: 50 }];
  const devices = membersRaw.map(({ id }) => ({ member_id: id, device_id: id, through_at: now }));
  const buckets = ['Gemini 3.5 Flash', 'Gemini 3.5 Flash Lite'].map((model, i) => ({
    member_id: membersRaw[i].id, device_id: membersRaw[i].id, bucket_hour_ms: hour, model,
    input_tokens: 10_000_000, steps: 100,
  }));
  const settings = { customPricing: { 'gemini-3-5-flash-lite': rate }, overQuotaAction: 'auto-lock' };
  const masterSubscriptionQuota = {
    configured: true, observedAt: now, source: 'agy-usage', planTier: 'Google AI Pro',
    gemini: { weeklyPct: 32, weeklyResetAt: now + 5 * 24 * HOUR_MS },
  };
  const allocate = () => computeSubscriptionQuotaAllocation({
    masterSubscriptionQuota, membersRaw, devices, settings, buckets, now, quotasMap: resolveFamilyQuotas(membersRaw),
  }).byMemberId;
  const shares = allocate();
  for (const [id, usd, pct, status] of [['a', 15, 60, 'over'], ['b', 2, 8, 'ok']]) {
    const member = shares.get(id);
    assert.equal(member.gemini.poolRemainingPct, 32);
    assert.equal(member.gemini.memberDisplayUsd, usd);
    assert.equal(member.gemini.memberPoolPct, pct);
    assert.equal(member.gemini.status, status);
    const lock = evaluateMemberLockState({
      member: { id, role: 'member' }, settings, quotaMode: 'subscription',
      quotaStatus: member.quotaStatus, quotaPct: 50, subscriptionUsage: member, now,
    });
    assert.equal(lock.locked, status === 'over');
  }
  buckets[0].model = 'Gemini 4 Carbon';
  buckets[0].input_tokens = 500_000; // $2 API at 3×, vs $2 of Lite at 1×
  const weighted = allocate();
  assert.equal(weighted.get('a').gemini.memberDisplayUsd, 2);
  assert.equal(weighted.get('a').gemini.memberUsd, 6);
  assert.equal(weighted.get('a').gemini.memberPoolPct, 51);
  assert.equal(weighted.get('b').gemini.memberPoolPct, 17);
  settings.quotaMultipliers = { 'gemini-4-carbon': 1 };
  const unweighted = allocate();
  assert.equal(unweighted.get('a').gemini.memberDisplayUsd, 2);
  assert.equal(unweighted.get('a').gemini.memberPoolPct, 34);
  assert.equal(unweighted.get('a').gemini.status, 'ok');
});

test('rounding the display to 100% does not lock a member just below the USD cap', () => {
  const usd = input => computeBucketCostParts({ model: 'Gemini 4 Carbon', input_tokens: input }).usd;
  assert.equal(evaluateCapStatus(usd(199_999), 1).status, 'ok');
  assert.equal(evaluateCapStatus(usd(200_000), 1).status, 'warn');
  assert.equal(evaluateCapStatus(usd(249_999), 1).status, 'warn');
  assert.equal(evaluateCapStatus(usd(250_000), 1).status, 'over');
});

test('weekly allocation weights 1,000 small rows and 50 larger rows by their exact costs', () => {
  const membersRaw = [{ id: 'a', quota_pct: 50 }, { id: 'b', quota_pct: 50 }];
  const devices = [];
  const buckets = [];
  const report = (member_id, device_id, count, model, input_tokens) => {
    devices.push({ member_id, device_id, through_at: now });
    for (let i = 0; i < count; i++) {
      buckets.push({ member_id, device_id, model, input_tokens, steps: 20, bucket_hour_ms: hour - i * HOUR_MS });
    }
  };
  for (let i = 0; i < 8; i++) report('a', 'device_' + i, 125, 'Gemini 3 Flash', 3_893_010);
  report('b', 'device_b', 50, 'Gemini 4 Carbon', 9_732_525);
  const allocate = rows => computeSubscriptionQuotaAllocation({
    buckets: rows, devices, membersRaw, now, quotasMap: resolveFamilyQuotas(membersRaw),
    masterSubscriptionQuota: { configured: true, observedAt: now, source: 'agy-usage',
      planTier: 'Google AI Pro', gemini: { weeklyPct: 32, weeklyResetAt: now + 24 * HOUR_MS } },
  }).byMemberId;
  for (const rows of [buckets, [...buckets].reverse()]) {
    const members = allocate(rows);
    const a = members.get('a').gemini;
    const b = members.get('b').gemini;
    assert.equal(a.memberDisplayUsd, 1946.505);
    assert.equal(b.memberDisplayUsd, 1946.505);
    assert.equal(b.memberUsd, 5839.515);
    assert.equal(a.memberPoolPct, 17);
    assert.equal(b.memberPoolPct, 51);
  }
});

async function createPricingFixture(t) {
  const db = createSqliteAdapter(':memory:');
  t.after(() => db.close());
  const app = createApp({ db, adminKey: 'local', nowFn: () => now });
  const request = async (path, body, token, method = body ? 'POST' : 'GET') => {
    const res = await app(new Request('https://test.invalid/api/' + path, {
      method, body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : { 'X-Admin-Key': 'local' }) },
    }));
    assert.ok(res.ok, path + ' returned ' + res.status);
    return res.json();
  };
  const email = 'demo@example.test';
  const { member, token } = await request('admin/members', { name: 'Demo', email, usageSince: null });
  const sync = (buckets, deviceId = 'fixture_device') => request('sync', {
    deviceId, account: { status: 'verified', emailHash: hashEmailSha256(email) }, buckets,
  }, token);
  return { db, member, request, sync };
}

test('1,000 hours across two devices agree with a single calculation at the half-cent boundary', async t => {
  const { member, request, sync } = await createPricingFixture(t);
  const rows = Array.from({ length: 500 }, (_, i) => ({
    hourMs: hour - i * HOUR_MS, model: 'Gemini 3 Flash', inputTokens: 3_893_010, steps: 20, source: 'cli',
  }));
  await sync(rows, 'fixture_a');
  await sync(rows, 'fixture_b');
  const board = await request('board?period=30d');
  const detail = await request('board/member/' + member.id + '?period=30d');
  const expected = 3_893_010 * 1000 * 0.5 / 1_000_000;
  assert.equal(expected, 1946.505);
  assert.equal(board.summary.totalTokens, 3_893_010_000);
  for (const amount of [board.summary.totalUsd, board.tokensBreakdown.inputUsd, board.tokensBreakdown.cliUsd,
    board.members[0].usedUsd, board.members[0].topModels[0].usd, board.modelBreakdown[0].usd,
    detail.periodUsd, detail.caps.cycleUsedUsd, detail.modelBreakdown[0].usd]) {
    assert.equal(amount, expected);
  }
  for (const device of detail.devices) assert.equal(device.totalUsd, expected / 2);
});

test('hourly costs survive sync, source filtering, per-device rollups, caps and replays of previously rounded rows', async t => {
  const { member, request, sync } = await createPricingFixture(t);
  const row = { hourMs: hour, model: 'Gemini 4 Carbon', inputTokens: 10, steps: 1, source: 'cli', estUsd: 999 };
  const tiny = Array.from({ length: 200 }, (_, i) => ({ ...row, hourMs: hour - i * HOUR_MS }));
  await sync([...tiny, { ...row, source: 'desktop', inputTokens: 2000 }]);
  await sync(tiny);
  const board = await request('board?period=30d');
  assert.equal(board.summary.totalUsd, 0.016);
  assert.equal(board.tokensBreakdown.cliUsd, 0.008);
  assert.equal(board.tokensBreakdown.desktopUsd, 0.008);
  assert.equal(board.tokensBreakdown.cliSharePct, 50);
  const query = '?period=30d&source=cli';
  const cli = await request('board' + query);
  const detail = await request('board/member/' + member.id + query);
  for (const total of [cli.summary.totalUsd, cli.tokensBreakdown.inputUsd, cli.members[0].usedUsd,
    cli.modelBreakdown[0].usd, detail.modelBreakdown[0].usd, detail.periodUsd, detail.devices[0].totalUsd]) {
    assert.equal(total, 0.008);
  }
  assert.equal(cli.hourly.at(-1).usd, 0.00004);
  assert.equal(cli.hourly.at(-1).byMember[0].usd, 0.00004);
  assert.equal(cli.dailyTrend.at(-1).usd, 0.00084);
  assert.equal(detail.daily7d.at(-1).usd, 0.00084);
  assert.equal(detail.caps.dailyUsedUsd, 0.00884);
});

test('sync only counts new consumption when checking for activity after a manual lock', async t => {
  const { db, member, request, sync } = await createPricingFixture(t);
  // Reprice a previously acknowledged hour after a manual lock. The old
  // estimate differs by > $0.05, but the new step adds just one token.
  const paid = { hourMs: hour, model: 'Gemini 4 Carbon', source: 'cli', inputTokens: 100_000, steps: 100 };
  await sync([paid]);
  await db.run("UPDATE members SET lock_mode = 'locked', locked_at = ? WHERE id = ?", [now - 4 * 60_000, member.id]);
  await request('admin/settings', { customPricing: { 'gemini-4-carbon': { input: 8, output: 20, cacheRead: 0.2 } } }, null, 'PATCH');
  const bypassCount = async () => (await db.get("SELECT COUNT(*) AS n FROM integrity_events WHERE kind = 'lock.bypassed'")).n;
  await sync([{ ...paid, inputTokens: 100_001, steps: 101 }]);
  assert.equal(await bypassCount(), 0);
  await sync([{ ...paid, inputTokens: 102_001, steps: 102 }]);
  assert.equal(await bypassCount(), 1);
});
