// Family board aggregation, member drill-down payloads, offline member alerts, and CSV export.

import { estimateCacheSavedUsd, isKnownModelRate, UsdSum } from '../../../core/src/pricing.mjs';
import { normalizeModelName } from '../../../core/src/protobuf.mjs';
import { normalizeUsageSource, USAGE_SOURCES } from '../../../core/src/usage-sources.mjs';
import { safeVersion } from '../../../core/src/version-recovery.mjs';
import { ARCHIVED_DEVICE_ID, resolveEffectiveMinClientVersion, runBatchRead } from '../http-utils.mjs';
import { compareSemverStr } from '../quota-alerts.mjs';
import { MAX_FAMILY_MEMBERS } from '../schema.mjs';
import { familyUsageParams, familyUsageSql, deviceCoverageSql } from '../usage-coverage.mjs';
import { sendDedupedAlert } from '../webhooks.mjs';
import {
  buildPublicQuotaMultipliersSummary,
  computeBucketCostParts,
  computeBucketUsdServer,
  DAY_MS,
  formatBoardEmail,
  formatBoardIp,
  formatShortDeviceTag,
  HOUR_MS,
  maskEmailDisplay,
  roundPct,
  roundQuotaDisplayPct,
  roundUsd,
} from './pricing-format.mjs';
import {
  computeSubscriptionQuotaAllocation,
  evaluateQuotaProgress,
  loadAllSubscriptionQuotas,
  memberPinnedQuotaPct,
  reconcileFamilySubscriptionQuota,
  resolveFamilyPoolQuotas,
  resolveFamilyQuotas,
} from './quota-reconcile.mjs';
import { computeTokenSpeedPrediction } from '../token-speed.mjs';
import {
  computeCreditsReconciliation,
  computeCycleInfo,
  computeMemberCapsFromBuckets,
  computeMemberCapsSnapshot,
  evaluateCapStatus,
  evaluateMemberLockState,
  getPeriodWindow,
  loadSettings,
  normalizeOverQuotaAction,
  resolveMemberCap,
} from './caps-lock.mjs';

const DEFAULT_ONLINE_WINDOW_MS = 15 * 60 * 1000;

export function resolveOnlineWindowMs(settings = null) {
  const syncSec = Math.max(15, Number(settings?.syncIntervalSeconds) || 180);
  const offlineMs = Math.max(1, Number(settings?.offlineAlertHours) || 48) * HOUR_MS;
  return Math.min(offlineMs, Math.max(DEFAULT_ONLINE_WINDOW_MS, syncSec * 2 * 1000));
}

export function evaluateMemberPresence(lastSeenAt, { now = Date.now(), settings = null } = {}) {
  const offlineThresholdMs = Math.max(1, Number(settings?.offlineAlertHours) || 48) * HOUR_MS;
  const onlineWindowMs = resolveOnlineWindowMs(settings);
  const ts = Number(lastSeenAt) || 0;
  if (!ts) {
    return { presence: 'offline', online: false, idle: false, offline: true, onlineWindowMs };
  }
  const ageMs = Math.max(0, now - ts);
  if (ageMs <= onlineWindowMs) {
    return { presence: 'online', online: true, idle: false, offline: false, onlineWindowMs };
  }
  if (ageMs <= offlineThresholdMs) {
    return { presence: 'idle', online: false, idle: true, offline: false, onlineWindowMs };
  }
  return { presence: 'offline', online: false, idle: false, offline: true, onlineWindowMs };
}

// Sum the same cost components for the family, each member and their detail view.
class UsageCosts {
  amount = new UsdSum();
  input = new UsdSum();
  output = new UsdSum();
  cacheRead = new UsdSum();
  cacheSaved = new UsdSum();

  add(parts, savedUsd) {
    this.amount.add(parts.usd);
    this.input.add(parts.inputUsd);
    this.output.add(parts.outputUsd);
    this.cacheRead.add(parts.cacheReadUsd);
    this.cacheSaved.add(savedUsd);
  }

  breakdown() {
    return {
      inputUsd: this.input.total,
      outputUsd: this.output.total,
      cacheReadUsd: this.cacheRead.total,
      cacheSavedUsd: this.cacheSaved.total,
    };
  }
}

function emptySourceTotals() {
  return Object.fromEntries(USAGE_SOURCES.map((source) => [source + 'Usd', new UsdSum()]));
}

function emptyTokenCounts() {
  return { tokens: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
}

// Cached input is separate from new input. Thinking is already part of output.
function addTokenCounts(target, input, output, cached) {
  target.inputTokens += input;
  target.outputTokens += output;
  target.cacheReadTokens += cached;
  target.tokens += input + output + cached;
}

function addModelUsage(models, model, parts, input, output, cached, thinking, steps) {
  let row = models.get(model);
  if (!row) {
    const { isEstimated, ...rate } = parts.rate;
    row = { model, ...emptyTokenCounts(), thinkingTokens: 0, steps: 0, usd: new UsdSum(), isEstimated, rate };
    models.set(model, row);
  }
  addTokenCounts(row, input, output, cached);
  row.thinkingTokens += thinking;
  row.steps += steps;
  row.usd.add(parts.usd);
}

function finalizeModelBreakdown(models, totalUsd) {
  return Array.from(models.values(), m => ({
    ...m,
    usd: m.usd.total,
    sharePct: totalUsd > 0 ? roundPct((m.usd.total / totalUsd) * 100) : 0,
  })).sort((a, b) => b.usd - a.usd);
}

function buildActiveVersionBlockedKeysFromRows(rows, effectiveMin) {
  const activeKeys = new Set();
  if (!effectiveMin) return activeKeys;
  for (const r of rows || []) {
    const v = safeVersion(r.blocked_version);
    if (!v || compareSemverStr(v, effectiveMin) < 0) {
      activeKeys.add(`${r.member_id}\0${r.device_id}`);
    }
  }
  return activeKeys;
}

function isVersionBlockedEventActive(ev, activeKeys) {
  if (!ev || ev.kind !== 'version.blocked') return true;
  if (!activeKeys || activeKeys.size === 0) return false;
  if (ev.device_id) {
    return activeKeys.has(`${ev.member_id}\0${ev.device_id}`);
  }
  const prefix = `${ev.member_id}\0`;
  for (const key of activeKeys) {
    if (key.startsWith(prefix)) return true;
  }
  return false;
}

function sourceAmounts(totals) {
  const result = {};
  for (const source of USAGE_SOURCES) {
    const key = source + 'Usd';
    if (key in totals) result[key] = totals[key].total;
  }
  return result;
}

function sourceBreakdown(totals, pctSuffix = 'Pct') {
  const result = sourceAmounts(totals);
  const total = Object.values(result).reduce((sum, usd) => sum + usd, 0);
  for (const source of USAGE_SOURCES) {
    const usd = result[source + 'Usd'];
    result[source + pctSuffix] = total ? roundPct(100 * usd / total) : 0;
  }
  return result;
}

export async function buildBoardPayload(
  db,
  {
    period = 'today',
    from = '',
    to = '',
    source = 'all',
    envDefaults = {},
    now = Date.now(),
    preloadedSettings = null,
    outRaw = null,
  } = {},
) {
  const settings = preloadedSettings || (await loadSettings(db, envDefaults));
  const familyStartAtMs = Number(settings.familyStartAt) > 0 ? Math.floor(Number(settings.familyStartAt)) : 0;
  const sourceFilter = USAGE_SOURCES.includes(source) ? source : 'all';
  const offsetMs = (Number(settings.timezoneOffsetMin) || 0) * 60 * 1000;
  const win = getPeriodWindow(period, {
    now,
    timezoneOffsetMin: settings.timezoneOffsetMin,
    cycleResetDay: settings.cycleResetDay,
    from,
    to,
  });
  const cycleInfo = computeCycleInfo({
    now,
    timezoneOffsetMin: settings.timezoneOffsetMin,
    cycleResetDay: settings.cycleResetDay,
  });
  const sevenDaysStart = getPeriodWindow('7d', {
    now,
    timezoneOffsetMin: settings.timezoneOffsetMin,
    cycleResetDay: settings.cycleResetDay,
  }).startMs;
  const todayStartMs = getPeriodWindow('today', {
    now,
    timezoneOffsetMin: settings.timezoneOffsetMin,
    cycleResetDay: settings.cycleResetDay,
  }).startMs;

  // Daily trend spans selected custom range (up to 45d), 30d for 30d, cycle start->today for cycle, or 7d.
  let trendStartMs = sevenDaysStart;
  let trendEndDayStartMs = todayStartMs;
  if (win.period === '30d') {
    trendStartMs = win.startMs;
  } else if (win.period === 'cycle') {
    trendStartMs = Math.max(cycleInfo.cycleStartMs, todayStartMs - 30 * DAY_MS);
  } else if (win.period === 'custom') {
    const customEndDay = win.endMs + 1 - DAY_MS;
    trendEndDayStartMs = customEndDay;
    trendStartMs = Math.max(win.startMs, customEndDay - 44 * DAY_MS);
  }
  const trendDaysCount = Math.max(1, Math.min(45, Math.floor((trendEndDayStartMs - trendStartMs) / DAY_MS) + 1));
  const trendEndMs = trendStartMs + trendDaysCount * DAY_MS - 1;

  // Previous comparison window of equal duration for period-over-period delta badge
  let prevStartMs = win.startMs - DAY_MS;
  let prevEndMs = win.startMs - 1;
  let comparisonLabelKey = 'yesterday';
  if (win.period === 'today') {
    prevStartMs = todayStartMs - DAY_MS;
    prevEndMs = todayStartMs - 1;
    comparisonLabelKey = 'yesterday';
  } else if (win.period === 'yesterday') {
    prevStartMs = win.startMs - DAY_MS;
    prevEndMs = win.startMs - 1;
    comparisonLabelKey = 'prevDay';
  } else if (win.period === '7d') {
    prevStartMs = win.startMs - 7 * DAY_MS;
    prevEndMs = win.startMs - 1;
    comparisonLabelKey = 'prev7d';
  } else if (win.period === '30d') {
    prevStartMs = win.startMs - 30 * DAY_MS;
    prevEndMs = win.startMs - 1;
    comparisonLabelKey = 'prev30d';
  } else if (win.period === 'cycle') {
    const span = Math.max(DAY_MS, win.endMs - win.startMs + 1);
    prevStartMs = win.startMs - span;
    prevEndMs = win.startMs - 1;
    comparisonLabelKey = 'prevCycle';
  } else {
    const span = Math.max(DAY_MS, (win.days || 1) * DAY_MS);
    prevStartMs = win.startMs - span;
    prevEndMs = win.startMs - 1;
    comparisonLabelKey = 'prevRange';
  }

  const queryStart = Math.max(familyStartAtMs || 0, Math.min(win.startMs, trendStartMs, cycleInfo.cycleStartMs, prevStartMs, now - 8 * DAY_MS));
  const queryEnd = Math.max(win.endMs, trendEndMs, prevEndMs, now + HOUR_MS);
  const integritySince = now - 7 * DAY_MS;
  const effectiveMinClientVersion = resolveEffectiveMinClientVersion(settings.minClientVersion);

  // Batch all independent read queries into a single D1 round-trip to stay well below
  // Cloudflare Workers Free Tier's 50-subrequest limit even on complex sync requests.
  const boardReadStmts = [
    {
      sql: 'SELECT id, name, role, color, quota_pct, quota_pct_gemini, quota_pct_3p, expected_email_hash, email_hint, email_address, last_account_status, daily_cap_usd, weekly_cap_usd, cycle_cap_usd, active, created_at, last_seen_at, last_client_kind, last_client_version, lock_mode, lock_reason, lock_until, locked_at FROM members WHERE active = 1 ORDER BY created_at ASC',
    },
    {
      sql: `SELECT member_id, device_id, bucket_hour_ms, source, model, input_tokens, output_tokens, cache_read_tokens, thinking_tokens, steps, est_usd, updated_at FROM ${familyUsageSql} WHERE bucket_hour_ms >= ? AND bucket_hour_ms <= ?`,
      params: [...familyUsageParams(settings), queryStart, queryEnd],
    },
    {
      sql: 'SELECT member_id, device_id, kind, severity, detected_at FROM integrity_events WHERE detected_at >= ?',
      params: [integritySince],
      optional: true,
    },
    { sql: deviceCoverageSql, optional: true },
    { sql: 'SELECT * FROM subscription_quotas', optional: true },
    { sql: 'SELECT * FROM quota_pool_changes', optional: true },
    {
      sql: "SELECT id, pool, mode, drop_pct, remaining_pct, reported_usd, detected_at FROM quota_drop_snapshots WHERE mode IN ('unattributed', 'acute', 'cycle') AND detected_at >= ? ORDER BY detected_at ASC",
      params: [now - 15 * DAY_MS],
      optional: true,
    },
    {
      sql: 'SELECT id, balance, note, recorded_at FROM credit_snapshots ORDER BY recorded_at DESC LIMIT 12',
      optional: true,
    },
  ];
  if (effectiveMinClientVersion) {
    boardReadStmts.push({
      sql: 'SELECT member_id, device_id, blocked_version FROM device_version_state WHERE blocked_at IS NOT NULL AND success_at IS NULL',
      optional: true,
    });
  }
  const boardReadResults = await runBatchRead(db, boardReadStmts);
  const membersRaw = boardReadResults[0] || [];
  const buckets = boardReadResults[1] || [];
  let integrityRows = boardReadResults[2] || [];
  const knownDeviceRows = boardReadResults[3] || [];
  const subQuotaRows = boardReadResults[4] || [];
  const rawSubPoolChanges = boardReadResults[5] || [];
  const rawSubDropSnapshots = boardReadResults[6] || [];
  const creditSnapshotRows = boardReadResults[7] || [];
  const versionBlockedRows = effectiveMinClientVersion ? boardReadResults[8] || [] : [];

  const quotasMap = resolveFamilyQuotas(membersRaw);

  const knownDevicesByMember = new Map();
  const retiredDevicesByMember = new Map();
  for (const kd of knownDeviceRows || []) {
    if (kd.device_id === ARCHIVED_DEVICE_ID) continue;
    if (kd.retired_at != null) {
      if (kd.device_id) {
        let rSet = retiredDevicesByMember.get(kd.member_id);
        if (!rSet) {
          rSet = new Set();
          retiredDevicesByMember.set(kd.member_id, rSet);
        }
        rSet.add(kd.device_id);
      }
      continue;
    }
    const entry = knownDevicesByMember.get(kd.member_id) || { ids: new Set(), latest: null, list: [] };
    if (kd.device_id) entry.ids.add(kd.device_id);
    if (!entry.latest) entry.latest = kd;
    entry.list.push(kd);
    knownDevicesByMember.set(kd.member_id, entry);
  }

  const byMember = new Map();
  for (const m of membersRaw || []) {
    byMember.set(m.id, {
      id: m.id,
      name: m.name,
      color: m.color || '#2383e2',
      costs: new UsageCosts(),
      liveToday: new UsdSum(),
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      thinkingTokens: 0,
      usedTokens: 0,
      steps: 0,
      devices: new Set(),
      models: new Map(),
      sources: emptySourceTotals(),
      lastSeenAt: m.last_seen_at || null,
      lastClientKind: m.last_client_kind || null,
      lastClientVersion: m.last_client_version || null,
    });
  }

  // Build 24h timeline slots (exact 00:00..23:00 for single-day yesterday/custom, rolling 24h otherwise)
  const curHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const hourlyMap = new Map();
  const firstHour = win.period === 'yesterday' || (win.period === 'custom' && win.days === 1)
    ? win.startMs : curHour - 23 * HOUR_MS;
  for (let i = 0; i < 24; i++) {
    const hourMs = firstHour + i * HOUR_MS;
    hourlyMap.set(hourMs, { hourMs, usd: new UsdSum(), ...emptyTokenCounts(), steps: 0, _members: new Map() });
  }

  // Build daily trend slots
  const dailyTrendMap = new Map();
  for (let i = 0; i < trendDaysCount; i++) {
    const dayUtc = trendStartMs + i * DAY_MS;
    const localD = new Date(dayUtc + offsetMs);
    const label = `${String(localD.getUTCMonth() + 1).padStart(2, '0')}-${String(localD.getUTCDate()).padStart(2, '0')}`;
    dailyTrendMap.set(dayUtc, {
      dayStartMs: dayUtc,
      label,
      usd: new UsdSum(),
      ...emptyTokenCounts(),
      steps: 0,
      ...emptySourceTotals(),
      _members: new Map(),
    });
  }

  const globalModels = new Map();
  const costs = new UsageCosts();
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalThinkingTokens = 0;
  let totalTokens = 0;
  let totalSteps = 0;
  const sourceTotals = emptySourceTotals();
  const cycleCost = new UsdSum();
  const previousCost = new UsdSum();
  let prevTotalTokens = 0;

  const rateLookupOpts = {
    customPricing: settings.customPricing || null,
    pricingCache: settings.pricingCache || null,
    useLocalSources: false,
  };

  const addSlotMember = (slot, memberObj, usd, tok) => {
    if (!slot || !memberObj || (usd <= 0 && tok <= 0)) return;
    const prev = slot._members.get(memberObj.id) || {
      id: memberObj.id,
      name: memberObj.name,
      color: memberObj.color,
      usd: new UsdSum(),
      tokens: 0,
    };
    prev.usd.add(usd);
    prev.tokens += tok;
    slot._members.set(memberObj.id, prev);
  };

  const bucketsByMember = new Map();
  const liveTodayCost = new UsdSum();

  for (const b of buckets || []) {
    const memberObj = byMember.get(b.member_id) || null;
    if (memberObj) {
      let mBuckets = bucketsByMember.get(b.member_id);
      if (!mBuckets) {
        mBuckets = [];
        bucketsByMember.set(b.member_id, mBuckets);
      }
      mBuckets.push(b);
      if (b.bucket_hour_ms >= todayStartMs && b.bucket_hour_ms <= now) {
        const liveUsd = computeBucketUsdServer(b, settings);
        liveTodayCost.add(liveUsd);
        memberObj.liveToday.add(liveUsd);
      }
    }

    const src = normalizeUsageSource(b.source);
    if (sourceFilter !== 'all' && src !== sourceFilter) continue;

    const hourKey = Math.floor(b.bucket_hour_ms / HOUR_MS) * HOUR_MS;
    const inHourly = hourlyMap.has(hourKey);
    const inTrend = b.bucket_hour_ms >= trendStartMs && b.bucket_hour_ms <= trendEndMs;
    const inCycle = b.bucket_hour_ms >= cycleInfo.cycleStartMs;
    const inPrev = b.bucket_hour_ms >= prevStartMs && b.bucket_hour_ms <= prevEndMs;
    const inWin = b.bucket_hour_ms >= win.startMs && b.bucket_hour_ms <= win.endMs;
    if (!inHourly && !inTrend && !inCycle && !inPrev && !inWin) continue;

    const inp = Number(b.input_tokens) || 0;
    const out = Number(b.output_tokens) || 0;
    const cached = Number(b.cache_read_tokens) || 0;
    const thinking = Number(b.thinking_tokens) || 0;
    const tok = inp + out + cached;
    const parts = computeBucketCostParts(b, settings);
    const usd = parts.usd;
    const steps = Number(b.steps) || 0;
    const modName = normalizeModelName(b.model);
    const savedUsd = estimateCacheSavedUsd({ model: modName, cacheRead: cached, ...rateLookupOpts });

    if (inHourly && memberObj) {
      const slot = hourlyMap.get(hourKey);
      slot.usd.add(usd);
      addTokenCounts(slot, inp, out, cached);
      slot.steps += steps;
      addSlotMember(slot, memberObj, usd, tok);
    }

    if (inTrend && memberObj) {
      const dayIdx = Math.floor((b.bucket_hour_ms - trendStartMs) / DAY_MS);
      const dayKey = trendStartMs + dayIdx * DAY_MS;
      const dSlot = dailyTrendMap.get(dayKey);
      if (dSlot) {
        dSlot.usd.add(usd);
        addTokenCounts(dSlot, inp, out, cached);
        dSlot.steps += steps;
        dSlot[src + 'Usd'].add(usd);
        addSlotMember(dSlot, memberObj, usd, tok);
      }
    }

    if (b.bucket_hour_ms >= cycleInfo.cycleStartMs && memberObj) {
      cycleCost.add(usd);
    }

    if (b.bucket_hour_ms >= prevStartMs && b.bucket_hour_ms <= prevEndMs && memberObj) {
      previousCost.add(usd);
      prevTotalTokens += tok;
    }

    if (b.bucket_hour_ms < win.startMs || b.bucket_hour_ms > win.endMs) continue;

    if (!memberObj) continue;

    memberObj.costs.add(parts, savedUsd);
    memberObj.inputTokens += inp;
    memberObj.outputTokens += out;
    memberObj.cacheReadTokens += cached;
    memberObj.thinkingTokens += thinking;
    memberObj.usedTokens += tok;
    memberObj.steps += steps;
    const retiredSet = retiredDevicesByMember.get(b.member_id);
    if (b.device_id && b.device_id !== ARCHIVED_DEVICE_ID && (!retiredSet || !retiredSet.has(b.device_id))) {
      memberObj.devices.add(b.device_id);
    }
    memberObj.sources[src + 'Usd'].add(usd);
    sourceTotals[src + 'Usd'].add(usd);

    if (!memberObj.models.has(modName)) memberObj.models.set(modName, new UsdSum());
    memberObj.models.get(modName).add(usd);
    addModelUsage(globalModels, modName, parts, inp, out, cached, thinking, steps);

    costs.add(parts, savedUsd);
    totalInputTokens += inp;
    totalOutputTokens += out;
    totalCacheReadTokens += cached;
    totalThinkingTokens += thinking;
    totalTokens += tok;
    totalSteps += steps;
  }

  if ((integrityRows || []).some((ev) => ev.kind === 'version.blocked')) {
    const activeBlockedKeys = buildActiveVersionBlockedKeysFromRows(versionBlockedRows, effectiveMinClientVersion);
    integrityRows = (integrityRows || []).filter((ev) => isVersionBlockedEventActive(ev, activeBlockedKeys));
  }
  const riskIntegrityRows = (integrityRows || []).filter((ev) => ev.severity !== 'info');
  const integrityByMember = new Map();
  for (const ev of riskIntegrityRows) {
    integrityByMember.set(ev.member_id, (integrityByMember.get(ev.member_id) || 0) + 1);
  }

  const totalUsd = costs.amount.total;
  const liveTodayTotalUsd = liveTodayCost.total;
  const cycleUsedUsd = cycleCost.total;
  const onlineWindowMs = resolveOnlineWindowMs(settings);
  const onlineWindowMinutes = Math.max(1, Math.round(onlineWindowMs / 60_000));
  const monthlyPlanCost = Math.max(0, Number(settings.monthlyPlanCost) || 0);
  const monthlyPlanCurrency = ['USD', 'CNY', 'EUR', 'JPY'].includes(String(settings.monthlyPlanCurrency || 'USD').toUpperCase())
    ? String(settings.monthlyPlanCurrency || 'USD').toUpperCase()
    : 'USD';
  const { masterSubscriptionQuota, memberQuotasById } = reconcileFamilySubscriptionQuota(subQuotaRows, membersRaw, now);
  const poolTotalCredits = masterSubscriptionQuota.configured ? 0 : Math.max(0, Number(settings.poolTotalCredits) || 0);
  const creditsPerUsd = Math.max(1, Number(settings.creditsPerUsd) || 100);
  const activeMemberCount = (membersRaw || []).length;
  const maskPublicEmail = Boolean(settings.maskPublicEmail);
  const maskPublicIp = Boolean(settings.maskPublicIp);
  const subPoolChanges = masterSubscriptionQuota.configured ? rawSubPoolChanges : [];
  const subDropSnapshots = masterSubscriptionQuota.configured ? rawSubDropSnapshots : [];
  const subAlloc =
    poolTotalCredits === 0
      ? computeSubscriptionQuotaAllocation({
          masterSubscriptionQuota,
          buckets,
          membersRaw,
          devices: knownDeviceRows,
          changes: subPoolChanges,
          dropSnapshots: subDropSnapshots,
          quotasMap,
          quotasByPool: resolveFamilyPoolQuotas(membersRaw),
          settings,
          now,
        })
      : { active: false, pools: null, primaryResetAt: null, primaryResetInMs: null, maxPoolConsumedPct: null, byMemberId: new Map() };
  const quotaMode = poolTotalCredits > 0 ? 'pool' : subAlloc.active ? 'subscription' : 'relative';
  const capsByMemberId = new Map();

  const members = (membersRaw || []).map((raw) => {
    const agg = byMember.get(raw.id);
    const usedUsd = agg.costs.amount.total;
    const capUsd = resolveMemberCap(raw, win.period, settings);
    const capEval = evaluateCapStatus(usedUsd, capUsd, settings.warnPct);
    const liveCaps = computeMemberCapsFromBuckets(bucketsByMember.get(raw.id) || [], raw, settings, now);
    capsByMemberId.set(raw.id, liveCaps);
    const qAlloc = quotasMap.get(raw.id) || { quotaPct: 100 / Math.max(1, activeMemberCount), isAutoQuota: true };
    const qEval = evaluateQuotaProgress({
      usedUsd,
      totalUsd,
      quotaPct: qAlloc.quotaPct,
      memberCount: activeMemberCount,
      poolTotalCredits,
      creditsPerUsd,
      warnPct: settings.warnPct,
    });
    const liveQEval =
      win.period === 'today' && sourceFilter === 'all'
        ? qEval
        : evaluateQuotaProgress({
            usedUsd: agg.liveToday.total,
            totalUsd: liveTodayTotalUsd,
            quotaPct: qAlloc.quotaPct,
            memberCount: activeMemberCount,
            poolTotalCredits,
            creditsPerUsd,
            warnPct: settings.warnPct,
          });
    const subMember = quotaMode === 'subscription' ? subAlloc.byMemberId.get(raw.id) || null : null;
    // Subscription mode reports the limiting pool's share (per-pool overrides); other modes keep the single share.
    const effectiveQuotaPct = subMember ? subMember.quotaPct : qAlloc.quotaPct;
    const effectiveIsAutoQuota = subMember ? subMember.isAutoQuota : qAlloc.isAutoQuota;
    const effectivePoolUsedPct = subMember ? subMember.poolUsedPct : qEval.poolUsedPct;
    const effectiveQuotaUsedPct = subMember ? subMember.quotaUsedPct : qEval.quotaUsedPct;
    const effectiveQuotaStatus = subMember ? subMember.quotaStatus : qEval.quotaStatus;
    // Always evaluate live lock status from unfiltered daily/weekly/cycle caps and live quota state
    // so viewing historical periods (`yesterday`, `custom`) or source filters (`cli`) never misreports locks.
    const memberLock = evaluateMemberLockState({
      member: raw,
      settings,
      quotaMode,
      quotaStatus: subMember ? subMember.quotaStatus : liveQEval.quotaStatus,
      quotaProvisional: Boolean(subMember?.provisional),
      quotaPct: effectiveQuotaPct,
      subscriptionUsage: subMember ? { gemini: subMember.gemini, thirdParty: subMember.thirdParty, pendingMembers: subMember.pendingMembers } : null,
      capStatus: liveCaps.capStatus,
      capReason: liveCaps.capReason,
      resetAt: subMember?.resetAt || null,
      now,
    });
    const sharePct = qEval.sharePct;
    const presenceState = evaluateMemberPresence(agg.lastSeenAt, { now, settings });
    const cacheDenom = agg.inputTokens + agg.cacheReadTokens;
    const cacheHitPct = cacheDenom > 0 ? Math.round((agg.cacheReadTokens / cacheDenom) * 1000) / 10 : 0;
    const estPlanSplit = monthlyPlanCost > 0 && totalUsd > 0 ? Math.round((monthlyPlanCost * (usedUsd / totalUsd)) * 100) / 100 : 0;
    const topModels = Array.from(agg.models.entries())
      .map(([model, cost]) => ({
        model,
        usd: cost.total,
        sharePct: usedUsd > 0 ? roundPct((cost.total / usedUsd) * 100) : 0,
        isEstimated: !isKnownModelRate(model, rateLookupOpts),
      }))
      .sort((a, b) => b.usd - a.usd)
      .slice(0, 4);

    const knownDev = knownDevicesByMember.get(raw.id) || null;
    const mergedDeviceIds = new Set(agg.devices);
    if (knownDev) {
      for (const did of knownDev.ids) mergedDeviceIds.add(did);
    }
    const latestDev = knownDev?.latest || null;
    const lastDeviceTag = formatShortDeviceTag(latestDev?.device_id);
    const lastDeviceFirstSeenAt = Number(latestDev?.first_seen_at) || null;
    const isNewDevice = Boolean(
      latestDev && mergedDeviceIds.size >= 2 && lastDeviceFirstSeenAt && now - lastDeviceFirstSeenAt <= 24 * HOUR_MS,
    );
    const recentDevices = (knownDev?.list || []).map((kd) => ({
      tag: formatShortDeviceTag(kd.device_id),
      platform: kd.platform || '',
      clientCommitHash: kd.client_commit_hash || null,
      lastSeenAt: Number(kd.last_seen_at) || null,
      firstSeenAt: Number(kd.first_seen_at) || null,
      usageThroughAt: Number(kd.through_at) || null,
    }));

    return {
      id: raw.id,
      name: raw.name,
      role: raw.role === 'manager' ? 'manager' : 'member',
      color: raw.color || '#2383e2',
      usedUsd,
      ...agg.costs.breakdown(),
      usedTokens: agg.usedTokens,
      inputTokens: agg.inputTokens,
      outputTokens: agg.outputTokens,
      cacheReadTokens: agg.cacheReadTokens,
      thinkingTokens: agg.thinkingTokens,
      cacheHitPct,
      estPlanSplit,
      steps: agg.steps,
      quotaPct: roundQuotaDisplayPct(effectiveQuotaPct),
      isAutoQuota: effectiveIsAutoQuota,
      poolUsedPct: effectivePoolUsedPct,
      quotaUsedPct: effectiveQuotaUsedPct,
      quotaStatus: effectiveQuotaStatus,
      quotaProvisional: Boolean(subMember?.provisional),
      limitingQuotaPool: subMember ? subMember.limitingPool : null,
      subscriptionUsage: subMember ? { gemini: subMember.gemini, thirdParty: subMember.thirdParty, limitingPool: subMember.limitingPool, provisional: Boolean(subMember.provisional), pendingMembers: subMember.pendingMembers || [] } : null,
      usedCreditsEst: qEval.usedCreditsEst,
      quotaCredits: qEval.quotaCredits,
      capUsd,
      capPct: capEval.pct,
      capStatus: capEval.status,
      sharePct,
      deviceCount: mergedDeviceIds.size,
      lastDeviceTag,
      lastDeviceFirstSeenAt,
      isNewDevice,
      recentDevices,
      lastPlatform: latestDev?.platform || '',
      lastIp: formatBoardIp(latestDev?.last_ip || '', maskPublicIp),
      lastMaskedIp: formatBoardIp(latestDev?.last_ip || '', maskPublicIp),
      lastCountry: latestDev?.last_country || '',
      lastCity: maskPublicIp ? '' : (latestDev?.last_city || ''),
      sources: sourceBreakdown(agg.sources),
      topModels,
      lastSeenAt: agg.lastSeenAt,
      lastClientKind: agg.lastClientKind || latestDev?.client_kind || null,
      lastClientVersion: agg.lastClientVersion || latestDev?.client_version || null,
      lastClientCommitHash: latestDev?.client_commit_hash || null,
      presence: presenceState.presence,
      online: presenceState.online,
      accountBound: Boolean(raw.expected_email_hash),
      email: formatBoardEmail(raw.email_address, raw.email_hint, maskPublicEmail),
      emailHint: formatBoardEmail(raw.email_address, raw.email_hint, maskPublicEmail),
      accountStatus: raw.expected_email_hash ? raw.last_account_status || 'unknown' : 'unbound',
      lock: memberLock,
      integrityFlags7d: integrityByMember.get(raw.id) || 0,
      subscriptionQuota: (() => {
        const mq = memberQuotasById.get(raw.id);
        if (!mq || !mq.configured) return null;
        return {
          planTier: mq.planTier || '',
          status: mq.status,
          observedAt: mq.observedAt,
          stale: mq.stale,
          gemini: mq.gemini,
          thirdParty: mq.thirdParty,
        };
      })(),
    };
  });

  members.sort((a, b) => b.usedUsd - a.usedUsd || b.usedTokens - a.usedTokens || a.name.localeCompare(b.name));

  const totalCapUsd = roundUsd(members.reduce((sum, m) => sum + (m.capUsd > 0 ? m.capUsd : 0), 0));
  const overCapCount = members.filter((m) => m.capStatus === 'over').length;
  const warnCapCount = members.filter((m) => m.capStatus === 'warn').length;
  const overQuotaCount = members.filter((m) => m.quotaStatus === 'over').length;
  const warnQuotaCount = members.filter((m) => m.quotaStatus === 'warn').length;
  const pendingQuotaCount = members.filter((m) => m.quotaStatus === 'pending').length;
  const onlineCount = members.filter((m) => m.presence === 'online').length;
  const idleCount = members.filter((m) => m.presence === 'idle').length;
  const offlineCount = members.filter((m) => m.presence === 'offline').length;
  const activeUsedCount = members.filter((m) => m.usedUsd > 0).length;
  const isLowSampleRelative = quotaMode === 'relative' && (totalUsd < 5.0 || activeUsedCount <= 1);

  const modelBreakdown = finalizeModelBreakdown(globalModels, totalUsd);

  const globalCacheDenom = totalInputTokens + totalCacheReadTokens;
  const globalCacheHitPct = globalCacheDenom > 0 ? Math.round((totalCacheReadTokens / globalCacheDenom) * 1000) / 10 : 0;
  const thinkingShareOfOutPct = totalOutputTokens > 0 ? roundPct((totalThinkingTokens / totalOutputTokens) * 100) : 0;

  const prevTotalUsd = previousCost.total;
  const deltaUsdPct = prevTotalUsd > 0 ? roundPct(((totalUsd - prevTotalUsd) / prevTotalUsd) * 100) : null;
  const deltaTokensPct = prevTotalTokens > 0 ? roundPct(((totalTokens - prevTotalTokens) / prevTotalTokens) * 100) : null;

  const windowDaysForAvg =
    win.period === 'today' ? 1 : win.period === '7d' ? 7 : win.period === '30d' ? 30 : Math.max(1, cycleInfo.daysElapsedExact);
  const dailyAvgUsd = roundUsd(totalUsd / windowDaysForAvg);
  const projectedCycleUsd = roundUsd((cycleUsedUsd / Math.max(0.25, cycleInfo.daysElapsedExact)) * cycleInfo.daysTotal);
  const projectedCyclePoolPct =
    poolTotalCredits > 0 ? roundPct(((projectedCycleUsd * creditsPerUsd) / poolTotalCredits) * 100) : null;

  const creditsReconciliation = await computeCreditsReconciliation(
    db,
    membersRaw,
    settings,
    cycleInfo,
    creditSnapshotRows,
  );

  if (outRaw && typeof outRaw === 'object') {
    outRaw.settings = settings;
    outRaw.membersRaw = membersRaw;
    outRaw.poolChanges = subPoolChanges;
    outRaw.dropSnapshots = rawSubDropSnapshots;
    outRaw.buckets = buckets;
    outRaw.bucketsRange = { startMs: queryStart, endMs: queryEnd };
    outRaw.capsByMemberId = capsByMemberId;
  }

  const estUsedCredits = Math.round(totalUsd * creditsPerUsd);
  const poolUsedPct =
    poolTotalCredits > 0
      ? roundPct((estUsedCredits / poolTotalCredits) * 100)
      : subAlloc.active
        ? subAlloc.maxPoolConsumedPct
        : null;
  const measuredPoolUsedPct =
    poolTotalCredits > 0 &&
    creditsReconciliation?.latest &&
    Number(creditsReconciliation.latest.balance) <= poolTotalCredits
      ? roundPct(((poolTotalCredits - Math.max(0, Number(creditsReconciliation.latest.balance))) / poolTotalCredits) * 100)
      : null;

  const finalizeSlotMembers = (slot) => {
    const { _members, ...rest } = slot;
    const byMember = Array.from(_members.values(), m => ({ ...m, usd: m.usd.total }))
      .sort((a, b) => b.usd - a.usd || b.tokens - a.tokens);
    return { ...rest, ...sourceAmounts(slot), usd: slot.usd.total, byMember };
  };

  const hourlyList = Array.from(hourlyMap.values()).map(finalizeSlotMembers);
  const hourlyTotalUsd = hourlyList.reduce((s, h) => s + (Number(h.usd) || 0), 0);
  for (const h of hourlyList) {
    h.sharePct = hourlyTotalUsd > 0 ? roundPct(((Number(h.usd) || 0) / hourlyTotalUsd) * 100) : 0;
    h.poolPct = poolTotalCredits > 0 ? roundPct((((Number(h.usd) || 0) * creditsPerUsd) / poolTotalCredits) * 100) : null;
  }
  const tokenSpeedPrediction = computeTokenSpeedPrediction(
    win.startMs <= now && now <= win.endMs ? hourlyList : [], now,
  );

  const dailyTrendList = Array.from(dailyTrendMap.values()).map(finalizeSlotMembers);
  const trendTotalUsd = dailyTrendList.reduce((s, d) => s + (Number(d.usd) || 0), 0);
  for (const d of dailyTrendList) {
    d.sharePct = trendTotalUsd > 0 ? roundPct(((Number(d.usd) || 0) / trendTotalUsd) * 100) : 0;
    d.poolPct = poolTotalCredits > 0 ? roundPct((((Number(d.usd) || 0) * creditsPerUsd) / poolTotalCredits) * 100) : null;
  }

  const mgrRow = (membersRaw || []).find((m) => m.role === 'manager') || null;
  let publicMasterQuota = masterSubscriptionQuota;
  if (masterSubscriptionQuota && masterSubscriptionQuota.configured) {
    const rawLbl = String(masterSubscriptionQuota.accountLabel || '').trim();
    const unmaskedLbl =
      !maskPublicEmail && mgrRow?.email_address && (!rawLbl || rawLbl === mgrRow.email_hint)
        ? mgrRow.email_address
        : rawLbl;
    const finalLbl = maskPublicEmail ? maskEmailDisplay(unmaskedLbl) : unmaskedLbl;
    publicMasterQuota = {
      ...masterSubscriptionQuota,
      accountLabel: finalLbl,
    };
  }

  return {
    boardTitle: settings.boardTitle,
    period: win.period,
    source: sourceFilter,
    windowStartMs: win.startMs,
    windowEndMs: win.endMs,
    window: {
      startMs: win.startMs,
      endMs: win.endMs,
      fromDate: win.fromDate,
      toDate: win.toDate,
      days: win.days,
    },
    generatedAt: now,
    rules: {
      maxMembers: MAX_FAMILY_MEMBERS,
      quotaMode,
      poolTotalCredits,
      creditsPerUsd,
      defaultDailyCapUsd: Number(settings.defaultDailyCapUsd) || 0,
      defaultWeeklyCapUsd: Number(settings.defaultWeeklyCapUsd) || 0,
      defaultCycleCapUsd: Number(settings.defaultCycleCapUsd) || 0,
      cycleResetDay: Number(settings.cycleResetDay) || 1,
      warnPct: Number(settings.warnPct) || 80,
      offlineAlertHours: Number(settings.offlineAlertHours) || 48,
      timezoneOffsetMin: Number(settings.timezoneOffsetMin) || 480,
      monthlyPlanCost,
      monthlyPlanCurrency,
      pricingSource: settings.pricingCache?.source || 'builtin',
      pricingCount: Object.keys(settings.pricingCache?.rates || {}).length,
      pricingUpdatedAt: settings.pricingCache?.fetchedAt || null,
      quotaMultipliers: buildPublicQuotaMultipliersSummary(settings),
      maskPublicEmail,
      maskPublicIp,
      minClientVersion: resolveEffectiveMinClientVersion(settings.minClientVersion),
      minClientVersionMode:
        String(settings.minClientVersion || '').trim().toLowerCase() === 'latest'
          ? 'latest'
          : resolveEffectiveMinClientVersion(settings.minClientVersion)
            ? 'pinned'
            : 'off',
      overQuotaAction: normalizeOverQuotaAction(settings.overQuotaAction),
    },
    cycleInfo: {
      ...cycleInfo,
      cycleUsedUsd,
      dailyAvgUsd,
      projectedCycleUsd,
      projectedCyclePoolPct,
    },
    summary: {
      quotaMode,
      poolTotalCredits,
      creditsPerUsd,
      estUsedCredits,
      poolUsedPct,
      measuredPoolUsedPct,
      subscriptionPools: subAlloc.active ? subAlloc.pools : null,
      quotaWindows: subAlloc.quotaWindows || [],
      quotaResetAt: subAlloc.active ? subAlloc.primaryResetAt : null,
      quotaResetInMs: subAlloc.active ? subAlloc.primaryResetInMs : null,
      totalUsd,
      totalCapUsd,
      totalTokens,
      totalSteps,
      memberCount: members.length,
      maxMembers: MAX_FAMILY_MEMBERS,
      onlineCount,
      idleCount,
      offlineCount,
      onlineWindowMinutes,
      activeUsedCount,
      isLowSampleRelative,
      warnQuotaCount,
      overQuotaCount,
      lockedCount: members.filter((m) => m.lock?.locked).length,
      deferredLockCount: members.filter((m) => !m.lock?.locked && m.lock?.deferred).length,
      overQuotaAction: normalizeOverQuotaAction(settings.overQuotaAction),
      pendingQuotaCount,
      warnCapCount,
      overCapCount,
      integrityFlags7d: riskIntegrityRows.length,
    },
    comparison: {
      prevTotalUsd,
      prevTotalTokens,
      deltaUsdPct,
      deltaTokensPct,
      labelKey: comparisonLabelKey,
    },
    tokensBreakdown: {
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      cacheReadTokens: totalCacheReadTokens,
      thinkingTokens: totalThinkingTokens,
      thinkingShareOfOutPct,
      ...costs.breakdown(),
      totalTokens,
      cacheHitPct: globalCacheHitPct,
      ...sourceBreakdown(sourceTotals, 'SharePct'),
    },
    tokenSpeedPrediction,
    members,
    hourly: hourlyList,
    dailyTrend: dailyTrendList,
    modelBreakdown,
    creditsReconciliation,
    masterSubscriptionQuota: publicMasterQuota,
  };
}

export async function checkOfflineMembersAndAlert(
  db,
  { envDefaults = {}, now = Date.now(), fetchFn = globalThis.fetch } = {},
) {
  const settings = await loadSettings(db, envDefaults);
  const thresholdHours = Math.max(1, Number(settings.offlineAlertHours) || 48);
  const thresholdMs = thresholdHours * HOUR_MS;
  const dailyWin = getPeriodWindow('today', {
    now,
    timezoneOffsetMin: settings.timezoneOffsetMin,
    cycleResetDay: settings.cycleResetDay,
  });

  const activeMembers = await db.all(
    'SELECT id, name, quota_pct, quota_pct_gemini, quota_pct_3p, created_at, last_seen_at FROM members WHERE active = 1 ORDER BY created_at ASC',
  );

  const offlineMembers = [];
  const alertedMembers = [];

  for (const m of activeMembers || []) {
    // Skip never-synced 0% quota members (e.g. web-only Google Family members without Antigravity).
    // Per-pool overrides inherit `quota_pct`, so this matches `quota_pct = 0` unless a pool share was re-enabled.
    if (memberPinnedQuotaPct(m, 'gemini') === 0 && memberPinnedQuotaPct(m, 'thirdParty') === 0 && !m.last_seen_at) continue;
    const refTs = m.last_seen_at || m.created_at || now;
    const elapsedMs = now - refTs;
    if (elapsedMs <= thresholdMs) continue;

    const offlineHours = Math.floor(elapsedMs / HOUR_MS);
    offlineMembers.push({
      id: m.id,
      name: m.name,
      lastSeenAt: m.last_seen_at || null,
      offlineHours,
    });

    const res = await sendDedupedAlert({
      db,
      alertKey: `offline:${m.id}:${dailyWin.dateKey}`,
      kind: 'member.offline',
      title: `[${settings.boardTitle}] 成员采集端离线提醒`,
      message: m.last_seen_at
        ? `${m.name} 已连续 ${offlineHours} 小时未同步用量（超过约定阈值 ${thresholdHours}h），请确认 agy-family 同步服务是否正常运行。`
        : `${m.name} 加入已满 ${offlineHours} 小时但尚未完成首次同步，请确认是否已执行 agy-family join 加入家庭组。`,
      settings,
      payload: { memberId: m.id, memberName: m.name, offlineHours, thresholdHours },
      now,
      fetchFn,
    });
    if (!res.deduped) {
      alertedMembers.push(m.name);
    }
  }

  return {
    checkedAt: now,
    thresholdHours,
    offlineCount: offlineMembers.length,
    offlineMembers,
    alertedMembers,
  };
}

export async function buildMemberDetailPayload(
  db,
  memberId,
  { period = 'today', from = '', to = '', source = 'all', envDefaults = {}, now = Date.now(), preloadedSettings = null } = {},
) {
  const member = await db.get(
    'SELECT id, name, role, color, quota_pct, quota_pct_gemini, quota_pct_3p, expected_email_hash, email_hint, email_address, last_account_status, daily_cap_usd, weekly_cap_usd, cycle_cap_usd, active, created_at, last_seen_at, last_client_kind, last_client_version, lock_mode, lock_reason, lock_until, locked_at FROM members WHERE id = ? AND active = 1',
    [memberId],
  );
  if (!member) return null;

  const settings = preloadedSettings || (await loadSettings(db, envDefaults));
  const familyStartAtMs = Number(settings.familyStartAt) > 0 ? Math.floor(Number(settings.familyStartAt)) : 0;
  const maskPublicEmail = Boolean(settings.maskPublicEmail);
  const maskPublicIp = Boolean(settings.maskPublicIp);

  const win = getPeriodWindow(period, {
    now,
    timezoneOffsetMin: settings.timezoneOffsetMin,
    cycleResetDay: settings.cycleResetDay,
    from,
    to,
  });
  const todayWin = getPeriodWindow('today', {
    now,
    timezoneOffsetMin: settings.timezoneOffsetMin,
    cycleResetDay: settings.cycleResetDay,
  });
  const weeklyWin = getPeriodWindow('7d', {
    now,
    timezoneOffsetMin: settings.timezoneOffsetMin,
    cycleResetDay: settings.cycleResetDay,
  });
  const cycleWin = getPeriodWindow('cycle', {
    now,
    timezoneOffsetMin: settings.timezoneOffsetMin,
    cycleResetDay: settings.cycleResetDay,
  });

  const earliestGroupWin = Math.max(familyStartAtMs || 0, Math.min(todayWin.startMs, weeklyWin.startMs, cycleWin.startMs, win.startMs, now - 8 * DAY_MS));
  const latestGroupWin = Math.max(win.endMs, now + HOUR_MS);
  const effectiveMin = resolveEffectiveMinClientVersion(settings.minClientVersion);

  const detailReadStmts = [
    {
      sql: 'SELECT id, name, role, quota_pct, quota_pct_gemini, quota_pct_3p, expected_email_hash, email_address, email_hint, last_account_status, active FROM members WHERE active = 1 ORDER BY created_at ASC',
    },
    { sql: 'SELECT * FROM subscription_quotas', optional: true },
    {
      sql: `SELECT member_id, device_id, bucket_hour_ms, source, model, input_tokens, output_tokens, cache_read_tokens, thinking_tokens, steps, est_usd, updated_at FROM ${familyUsageSql} WHERE bucket_hour_ms >= ? AND bucket_hour_ms <= ?`,
      params: [...familyUsageParams(settings), earliestGroupWin, latestGroupWin],
    },
    { sql: deviceCoverageSql, optional: true },
    { sql: 'SELECT * FROM quota_pool_changes', optional: true },
    {
      sql: "SELECT id, pool, mode, drop_pct, remaining_pct, reported_usd, detected_at FROM quota_drop_snapshots WHERE mode IN ('unattributed', 'acute', 'cycle') AND detected_at >= ? ORDER BY detected_at ASC",
      params: [now - 15 * DAY_MS],
      optional: true,
    },
    {
      sql: 'SELECT id, member_id, device_id, kind, severity, summary, detected_at FROM integrity_events WHERE member_id = ? ORDER BY detected_at DESC LIMIT 10',
      params: [member.id],
      optional: true,
    },
  ];
  if (effectiveMin) {
    detailReadStmts.push({
      sql: 'SELECT member_id, device_id, blocked_version FROM device_version_state WHERE member_id = ? AND blocked_at IS NOT NULL AND success_at IS NULL',
      params: [member.id],
      optional: true,
    });
  }
  const detailResults = await runBatchRead(db, detailReadStmts);
  const activeMembers = detailResults[0] || [];
  const detailQuotaRows = detailResults[1] || [];
  const groupRows = detailResults[2] || [];
  const allDevices = detailResults[3] || [];
  const rawDetailPoolChanges = detailResults[4] || [];
  const rawDetailDropSnapshots = detailResults[5] || [];
  const rawIntegrityRows = detailResults[6] || [];
  const detailBlockedRows = effectiveMin ? detailResults[7] || [] : [];

  const quotasMap = resolveFamilyQuotas(activeMembers);
  const qAlloc = quotasMap.get(member.id) || { quotaPct: 100 / Math.max(1, activeMembers.length), isAutoQuota: true };
  const { masterSubscriptionQuota } = reconcileFamilySubscriptionQuota(detailQuotaRows, activeMembers, now);
  const poolTotalCredits = masterSubscriptionQuota.configured ? 0 : Math.max(0, Number(settings.poolTotalCredits) || 0);
  const creditsPerUsd = Math.max(1, Number(settings.creditsPerUsd) || 100);

  // Filter the displayed window, models and charts only. Locks, caps and
  // weekly allocations always use all of the member's reported sources.
  const sourceFilter = USAGE_SOURCES.includes(source) ? source : 'all';
  const matchesSource = row => sourceFilter === 'all' || normalizeUsageSource(row.source) === sourceFilter;
  const memberAllRows = groupRows.filter((r) => r.member_id === member.id);
  const caps = computeMemberCapsFromBuckets(memberAllRows, member, settings, now);

  // Compute group totals across today / 7d / cycle + selected window for percentage share comparison
  const activeIdSet = new Set((activeMembers || []).map((m) => m.id));
  const groupToday = new UsdSum();
  const groupWeekly = new UsdSum();
  const groupCycle = new UsdSum();
  const groupPeriod = new UsdSum();
  for (const gr of groupRows || []) {
    if (!activeIdSet.has(gr.member_id)) continue;
    const u = computeBucketUsdServer(gr, settings);
    if (gr.bucket_hour_ms >= todayWin.startMs) groupToday.add(u);
    if (gr.bucket_hour_ms >= weeklyWin.startMs) groupWeekly.add(u);
    if (gr.bucket_hour_ms >= cycleWin.startMs) groupCycle.add(u);
    if (gr.bucket_hour_ms >= win.startMs && gr.bucket_hour_ms <= win.endMs && matchesSource(gr)) groupPeriod.add(u);
  }

  const offsetMs = (Number(settings.timezoneOffsetMin) || 0) * 60 * 1000;
  const sevenDaysStart = weeklyWin.startMs;
  const queryStart = Math.max(familyStartAtMs || 0, Math.min(win.startMs, sevenDaysStart, now - 24 * HOUR_MS));
  const rows = memberAllRows.filter((r) => r.bucket_hour_ms >= queryStart && r.bucket_hour_ms <= latestGroupWin && matchesSource(r));

  const curHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const hourlyMap = new Map();
  for (let i = 23; i >= 0; i--) {
    const h = curHour - i * HOUR_MS;
    hourlyMap.set(h, { hourMs: h, usd: new UsdSum(), ...emptyTokenCounts(), steps: 0 });
  }

  const dailyMap = new Map();
  for (let i = 6; i >= 0; i--) {
    const dayUtc = sevenDaysStart + (6 - i) * DAY_MS;
    const localD = new Date(dayUtc + offsetMs);
    const label = `${String(localD.getUTCMonth() + 1).padStart(2, '0')}-${String(localD.getUTCDate()).padStart(2, '0')}`;
    dailyMap.set(dayUtc, { dayStartMs: dayUtc, label, usd: new UsdSum(), ...emptyTokenCounts(), steps: 0 });
  }

  const models = new Map();
  const deviceMap = new Map();
  const sources = emptySourceTotals();
  const costs = new UsageCosts();
  let periodInputTokens = 0;
  let periodOutputTokens = 0;
  let periodCacheReadTokens = 0;
  let periodThinkingTokens = 0;
  let periodTokens = 0;
  let periodSteps = 0;

  const detailRateOpts = {
    customPricing: settings.customPricing || null,
    pricingCache: settings.pricingCache || null,
    useLocalSources: false,
  };

  const retiredMemberDeviceIds = new Set(
    allDevices
      .filter((d) => d.member_id === member.id && d.retired_at != null && d.device_id)
      .map((d) => d.device_id),
  );

  for (const b of rows || []) {
    const inp = Number(b.input_tokens) || 0;
    const out = Number(b.output_tokens) || 0;
    const cached = Number(b.cache_read_tokens) || 0;
    const thinking = Number(b.thinking_tokens) || 0;
    const tok = inp + out + cached;
    const parts = computeBucketCostParts(b, settings);
    const usd = parts.usd;
    const steps = Number(b.steps) || 0;
    const modName = normalizeModelName(b.model);
    const savedUsd = estimateCacheSavedUsd({ model: modName, cacheRead: cached, ...detailRateOpts });

    const hourKey = Math.floor(b.bucket_hour_ms / HOUR_MS) * HOUR_MS;
    if (hourlyMap.has(hourKey)) {
      const slot = hourlyMap.get(hourKey);
      slot.usd.add(usd);
      addTokenCounts(slot, inp, out, cached);
      slot.steps += steps;
    }

    if (b.bucket_hour_ms >= sevenDaysStart) {
      const dayIdx = Math.floor((b.bucket_hour_ms - sevenDaysStart) / DAY_MS);
      const dayKey = sevenDaysStart + dayIdx * DAY_MS;
      if (dailyMap.has(dayKey)) {
        const dSlot = dailyMap.get(dayKey);
        dSlot.usd.add(usd);
        addTokenCounts(dSlot, inp, out, cached);
        dSlot.steps += steps;
      }
    }

    if (b.bucket_hour_ms < win.startMs || b.bucket_hour_ms > win.endMs) continue;
    const sourceKey = normalizeUsageSource(b.source) + 'Usd';
    sources[sourceKey].add(usd);
    const devId = String(b.device_id || 'unknown');
    if (devId !== ARCHIVED_DEVICE_ID && !retiredMemberDeviceIds.has(devId)) {
      const dev = deviceMap.get(devId) || {
        deviceId: devId,
        ...emptySourceTotals(),
        totalUsd: new UsdSum(),
        ...emptyTokenCounts(),
        steps: 0,
        lastUpdatedAt: 0,
      };
      dev[sourceKey].add(usd);
      dev.totalUsd.add(usd);
      addTokenCounts(dev, inp, out, cached);
      dev.steps += steps;
      dev.lastUpdatedAt = Math.max(dev.lastUpdatedAt, Number(b.updated_at) || b.bucket_hour_ms);
      deviceMap.set(devId, dev);
    }

    costs.add(parts, savedUsd);
    periodInputTokens += inp;
    periodOutputTokens += out;
    periodCacheReadTokens += cached;
    periodThinkingTokens += thinking;
    periodTokens += tok;
    periodSteps += steps;

    addModelUsage(models, modName, parts, inp, out, cached, thinking, steps);
  }

  const periodUsd = costs.amount.total;
  const modelBreakdown = finalizeModelBreakdown(models, periodUsd);

  const knownDeviceMap = new Map();
  for (const kd of allDevices.filter((d) => d.member_id === member.id && d.device_id !== ARCHIVED_DEVICE_ID)) {
    knownDeviceMap.set(kd.device_id, kd);
    if (!deviceMap.has(kd.device_id) && kd.retired_at == null) {
      deviceMap.set(kd.device_id, {
        deviceId: kd.device_id,
        ...emptySourceTotals(),
        totalUsd: new UsdSum(),
        ...emptyTokenCounts(),
        steps: 0,
        lastUpdatedAt: Number(kd.last_seen_at) || 0,
      });
    }
  }

  const devices = Array.from(deviceMap.values())
    .map((d) => {
      const meta = knownDeviceMap.get(d.deviceId) || null;
      const tag = formatShortDeviceTag(d.deviceId);
      return {
        ...d,
        ...sourceAmounts(d),
        totalUsd: d.totalUsd.total,
        deviceId: tag,
        deviceTag: tag,
        usageThroughAt: Number(meta?.through_at) || null,
        platform: meta?.platform || '',
        clientKind: meta?.client_kind || '',
        clientVersion: meta?.client_version || '',
        clientCommitHash: meta?.client_commit_hash || null,
        ip: formatBoardIp(meta?.last_ip || '', maskPublicIp),
        maskedIp: formatBoardIp(meta?.last_ip || '', maskPublicIp),
        country: meta?.last_country || '',
        city: maskPublicIp ? '' : (meta?.last_city || ''),
        lastUpdatedAt: Math.max(Number(d.lastUpdatedAt) || 0, Number(meta?.last_seen_at) || 0),
        sharePct: periodUsd > 0 ? roundPct((d.totalUsd.total / periodUsd) * 100) : 0,
      };
    })
    .sort((a, b) => b.totalUsd - a.totalUsd || b.lastUpdatedAt - a.lastUpdatedAt);

  const daily7dList = Array.from(dailyMap.values(), d => ({ ...d, usd: d.usd.total }));
  const daily7dTotalUsd = daily7dList.reduce((s, d) => s + (Number(d.usd) || 0), 0);
  for (const d of daily7dList) {
    d.sharePct = daily7dTotalUsd > 0 ? roundPct(((Number(d.usd) || 0) / daily7dTotalUsd) * 100) : 0;
  }

  const detailPoolChanges = masterSubscriptionQuota.configured ? rawDetailPoolChanges : [];
  const detailDropSnapshots = masterSubscriptionQuota.configured ? rawDetailDropSnapshots : [];
  const subAllocDetail =
    poolTotalCredits === 0
      ? computeSubscriptionQuotaAllocation({
          masterSubscriptionQuota,
          buckets: groupRows,
          membersRaw: activeMembers,
          devices: allDevices,
          changes: detailPoolChanges,
          dropSnapshots: detailDropSnapshots,
          quotasMap,
          quotasByPool: resolveFamilyPoolQuotas(activeMembers),
          settings,
          now,
        })
      : { active: false, byMemberId: new Map() };
  const subDetailMember = subAllocDetail.active ? subAllocDetail.byMemberId.get(member.id) || null : null;

  const evalCommon = {
    quotaPct: qAlloc.quotaPct,
    memberCount: activeMembers.length,
    poolTotalCredits,
    creditsPerUsd,
    warnPct: settings.warnPct,
  };
  const quota = {
    quotaMode: poolTotalCredits > 0 ? 'pool' : subAllocDetail.active ? 'subscription' : 'relative',
    quotaPct: roundQuotaDisplayPct(subDetailMember ? subDetailMember.quotaPct : qAlloc.quotaPct),
    isAutoQuota: subDetailMember ? subDetailMember.isAutoQuota : qAlloc.isAutoQuota,
    poolTotalCredits,
    ...(subDetailMember ? { subscription: subDetailMember } : {}),
    period: evaluateQuotaProgress({ usedUsd: periodUsd, totalUsd: groupPeriod.total, ...evalCommon }),
    today: evaluateQuotaProgress({ usedUsd: caps.dailyUsedUsd, totalUsd: groupToday.total, ...evalCommon }),
    weekly: evaluateQuotaProgress({ usedUsd: caps.weeklyUsedUsd, totalUsd: groupWeekly.total, ...evalCommon }),
    cycle: evaluateQuotaProgress({ usedUsd: caps.cycleUsedUsd, totalUsd: groupCycle.total, ...evalCommon }),
  };

  const cacheDenom = periodInputTokens + periodCacheReadTokens;
  const cacheHitPct = cacheDenom > 0 ? Math.round((periodCacheReadTokens / cacheDenom) * 1000) / 10 : 0;

  let recentIntegrityEvents = [];
  {
    let filteredRows = rawIntegrityRows || [];
    if (filteredRows.some((ev) => ev.kind === 'version.blocked')) {
      const activeBlockedKeys = buildActiveVersionBlockedKeysFromRows(detailBlockedRows, effectiveMin);
      filteredRows = filteredRows.filter((ev) => isVersionBlockedEventActive(ev, activeBlockedKeys));
    }
    recentIntegrityEvents = filteredRows.slice(0, 5).map(({ id, kind, severity, summary, detected_at }) => ({
      id,
      kind,
      severity,
      summary,
      detected_at,
    }));
  }

  const presenceState = evaluateMemberPresence(member.last_seen_at, { now, settings });
  const memberLock = evaluateMemberLockState({
    member,
    settings,
    quotaMode: quota.quotaMode,
    quotaStatus: subDetailMember ? subDetailMember.quotaStatus : quota.today.quotaStatus,
    quotaProvisional: Boolean(subDetailMember?.provisional),
    quotaPct: subDetailMember ? subDetailMember.quotaPct : qAlloc.quotaPct,
    subscriptionUsage: subDetailMember ? { gemini: subDetailMember.gemini, thirdParty: subDetailMember.thirdParty, pendingMembers: subDetailMember.pendingMembers || [] } : null,
    capStatus: caps.capStatus,
    capReason: caps.capReason,
    resetAt: subDetailMember?.resetAt || null,
    now,
  });

  return {
    id: member.id,
    name: member.name,
    role: member.role === 'manager' ? 'manager' : 'member',
    color: member.color || '#2383e2',
    period: win.period,
    source: sourceFilter,
    presence: presenceState.presence,
    online: presenceState.online,
    accountBound: Boolean(member.expected_email_hash),
    email: formatBoardEmail(member.email_address, member.email_hint, maskPublicEmail),
    emailHint: formatBoardEmail(member.email_address, member.email_hint, maskPublicEmail),
    accountStatus: member.expected_email_hash ? member.last_account_status || 'unknown' : 'unbound',
    lock: memberLock,
    lastSeenAt: member.last_seen_at || null,
    lastClientKind: member.last_client_kind || null,
    lastClientVersion: member.last_client_version || null,
    deviceCount: devices.length,
    devices,
    periodUsd,
    periodTokens,
    periodSteps,
    tokensBreakdown: {
      inputTokens: periodInputTokens,
      outputTokens: periodOutputTokens,
      cacheReadTokens: periodCacheReadTokens,
      thinkingTokens: periodThinkingTokens,
      thinkingShareOfOutPct: periodOutputTokens > 0 ? roundPct((periodThinkingTokens / periodOutputTokens) * 100) : 0,
      ...costs.breakdown(),
      totalTokens: periodTokens,
      cacheHitPct,
    },
    sources: sourceBreakdown(sources),
    quota,
    caps,
    hourly: Array.from(hourlyMap.values(), h => ({ ...h, usd: h.usd.total })),
    daily7d: daily7dList,
    modelBreakdown,
    recentIntegrityEvents,
  };
}

function csvCell(val) {
  let s = String(val ?? '');
  // Neutralize Excel / Sheets formula injection (DDE / = + - @ prefixes)
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) return `"${s.replaceAll('"', '""')}"`;
  return s;
}

export function buildBoardCsv(board) {
  const usd = new Intl.NumberFormat('en-US', { useGrouping: false, minimumFractionDigits: 4, maximumFractionDigits: 10 });
  const hasPlanSplit = Number(board.rules?.monthlyPlanCost || 0) > 0;
  const cur = board.rules?.monthlyPlanCurrency || 'USD';
  const header = [
    'Member',
    'Online',
    'Account Status',
    'Period',
    'Share %',
    'Quota Share %',
    'Quota Used %',
    'Quota Status',
    'Est. USD',
    'Cap USD',
    'Cap %',
    'Cap Status',
    'Tokens',
    'Steps',
    'Desktop IDE USD',
    'CLI USD',
    'Devices',
    'Top Models',
    'Cache Hit %',
    ...(hasPlanSplit ? [`Plan Split (${cur})`] : []),
    'Orca USD',
    'T3 Code USD',
    'ACP USD',
    'Uncached Input Tokens',
    'Output Tokens',
    'Cached Input Tokens',
  ];
  const lines = [header.map(csvCell).join(',')];
  for (const m of board.members || []) {
    const modelsStr = (m.topModels || [])
      .map((x) => `${x.model} (${x.sharePct !== undefined ? `${x.sharePct}%` : `$${Number(x.usd).toFixed(2)}`})`)
      .join('; ');
    lines.push(
      [
        m.name,
        m.presence || (m.online ? 'online' : 'offline'),
        m.accountStatus || 'unbound',
        board.period,
        Number(m.sharePct || 0).toFixed(1),
        Number(m.quotaPct || 0).toFixed(1),
        m.quotaStatus === 'pending' || m.quotaUsedPct == null ? '' : Number(m.quotaUsedPct).toFixed(1),
        m.quotaStatus || 'ok',
        usd.format(m.usedUsd || 0),
        Number(m.capUsd || 0).toFixed(2),
        Number(m.capPct || 0).toFixed(1),
        m.capStatus,
        m.usedTokens || 0,
        m.steps || 0,
        usd.format(m.sources?.desktopUsd || 0),
        usd.format(m.sources?.cliUsd || 0),
        m.deviceCount || 0,
        modelsStr,
        Number(m.cacheHitPct || 0).toFixed(1),
        ...(hasPlanSplit ? [Number(m.estPlanSplit || 0).toFixed(2)] : []),
        usd.format(m.sources?.orcaUsd || 0),
        usd.format(m.sources?.t3codeUsd || 0),
        usd.format(m.sources?.acpUsd || 0),
        m.inputTokens || 0,
        m.outputTokens || 0,
        m.cacheReadTokens || 0,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
