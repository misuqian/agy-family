// Passive AGY Hook runtime. There is no resident monitor in the latest design.
// Stop invokes local statistics, then decides whether the five-minute report
// interval or the one-percent usage threshold requires an account check/report.

import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AGY_FAMILY_VERSION, buildSyncPayload, getOrCreateSharedDeviceId, listMasterConfigs, roundUsd, UsdSum, withSqliteFileLock } from '../../core/src/index.mjs';
import { checkActiveAccount, readAccountWindows } from '../../core/src/account-windows.mjs';
import { readJsonSafe, writeJsonAtomic } from '../../core/src/fs-json.mjs';
import { readClientMemberships, resolveMembershipStateDir, stageLocalTurnSnapshot } from './client-state.mjs';

export const REPORT_INTERVAL_MS = 5 * 60 * 1000;
export const QUOTA_CHANGE_THRESHOLD = 0.01;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function stateRoot(home = homedir()) {
  return join(home, '.config', 'agy-family');
}

export function localStatsPath(home, cfg) {
  return join(resolveMembershipStateDir(home, cfg), 'local-stats.json');
}

export function localReminderPath(home, cfg) {
  return join(resolveMembershipStateDir(home, cfg), 'local-reminder.json');
}

export function hookReportStatePath(home = homedir()) {
  return join(stateRoot(home), 'hook-report-state.json');
}

function safeText(value, max = 240) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
}

function escapeAppleScript(value) {
  return safeText(value, 500).replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

export function showLocalQuotaReminder({
  title = 'AGY 家庭组额度提醒',
  message = '',
  platform = process.platform,
  spawnFn = spawn,
} = {}) {
  const cleanTitle = safeText(title, 120) || 'AGY 家庭组额度提醒';
  const cleanMessage = safeText(message, 500);
  if (!cleanMessage) return false;
  try {
    if (platform === 'darwin') {
      const script = `display notification "${escapeAppleScript(cleanMessage)}" with title "${escapeAppleScript(cleanTitle)}"`;
      const child = spawnFn('osascript', ['-e', script], { detached: true, stdio: 'ignore' });
      child.unref?.();
      return true;
    }
    if (platform === 'win32') {
      const encodedMessage = Buffer.from(cleanMessage, 'utf16le').toString('base64');
      const encodedTitle = Buffer.from(cleanTitle, 'utf16le').toString('base64');
      const command = [
        'Add-Type -AssemblyName PresentationFramework;',
        `$m=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encodedMessage}'));`,
        `$t=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encodedTitle}'));`,
        '[System.Windows.MessageBox]::Show($m,$t) | Out-Null',
      ].join(' ');
      const child = spawnFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', command], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.unref?.();
      return true;
    }
    if (platform === 'linux') {
      // Ubuntu/GNOME and most Linux desktop environments expose the standard
      // D-Bus notification service through libnotify's notify-send command.
      // Keep the title and body as separate argv values so shell quoting is
      // never involved. The hook inherits the user's desktop D-Bus session.
      const child = spawnFn('notify-send', [
        '--app-name=agy-family',
        '--urgency=normal',
        cleanTitle,
        cleanMessage,
      ], { detached: true, stdio: 'ignore' });
      child.unref?.();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function estimateLocalTotals(buckets = [], { fromAt = 0 } = {}) {
  const usd = new UsdSum();
  let steps = 0;
  let tokens = 0;
  for (const bucket of buckets) {
    if (fromAt > 0 && Number(bucket?.hourMs) < fromAt) continue;
    usd.add(Math.max(0, Number(bucket?.estUsd) || 0));
    steps += Math.max(0, Number(bucket?.steps) || 0);
    tokens += Math.max(0, Number(bucket?.inputTokens) || 0) + Math.max(0, Number(bucket?.outputTokens) || 0) + Math.max(0, Number(bucket?.cacheReadTokens) || 0);
  }
  return { usd: usd.total, steps, tokens };
}

function resetTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function memberQuotaResetAt(member) {
  return resetTimestamp(member?.resetAt) || resetTimestamp(member?.lock?.until);
}

function payloadQuotaResetAt(payload, member) {
  const pool = member?.limitingQuotaPool === 'thirdParty' ? '3p-weekly' : 'gemini-weekly';
  const bucket = payload?.subscriptionQuota?.buckets?.[pool];
  return resetTimestamp(bucket?.resetTime || bucket?.resetTs);
}

function resolveQuotaResetAt(member, payload, now = Date.now()) {
  const memberAt = memberQuotaResetAt(member);
  const payloadAt = payloadQuotaResetAt(payload, member);
  // Prefer the server result while it is current. A fresh local AGY reading
  // can replace it only when the last server result still points at a reset
  // that has already passed.
  if (memberAt > now) return memberAt;
  if (payloadAt > now) return payloadAt;
  return memberAt || payloadAt;
}

function currentQuotaCycleStartAt(member, now = Date.now()) {
  const resetAt = memberQuotaResetAt(member);
  if (!resetAt) return 0;
  if (resetAt > now) return Math.max(0, resetAt - WEEK_MS);
  // The server result can still contain the previous cycle after AGY has
  // crossed the official reset. Advance that boundary by whole weekly windows
  // so old buckets never re-enter the local total while a fresh quota reading
  // is still pending.
  const elapsedWeeks = Math.floor((now - resetAt) / WEEK_MS);
  return resetAt + elapsedWeeks * WEEK_MS;
}

function reportFingerprint(payload, totals) {
  const buckets = (payload?.buckets || []).map((b) => [b.hourMs, b.source, b.model, b.inputTokens, b.outputTokens, b.cacheReadTokens, b.steps, b.estUsd]);
  return JSON.stringify({ totals, buckets });
}

function readLastResult(home, cfg) {
  return readJsonSafe(join(resolveMembershipStateDir(home, cfg), 'last-result.json')) || null;
}

function quotaReminderText(result, totals) {
  const member = result?.member || {};
  const status = member.quotaStatus;
  const quota = member.quotaPct ?? 100;
  const name = safeText(member.name || '成员', 60);
  const localUsd = Number(totals?.usd || 0).toFixed(2);
  if (member.quotaMode === 'relative' && member.sharePct != null) {
    return `${name} 的组内已上报费用占比为 ${member.sharePct}%，超过分配目标 ${quota}%。本机累计约 $${localUsd}。`;
  }
  const model = member.limitingQuotaPool === 'thirdParty' ? 'Claude/GPT ' : member.limitingQuotaPool === 'gemini' ? 'Gemini ' : '';
  const pool = member.quotaMode === 'subscription'
    ? model + '周池'
    : '家庭额度池';
  const progress = quota === 0
    ? '未分配额度，已产生用量'
    : member.quotaUsedPct != null
      ? `个人限额已用 ${member.quotaUsedPct}%（分配比例 ${quota}%）`
      : `分配比例 ${quota}%`;
  const alert = status === 'over' ? '已超额' : '接近上限';
  return `${name} ${pool}${alert}，${progress}。本周期本机约 $${localUsd}。`;
}

export function maybeShowQuotaReminder({ home = homedir(), cfg, result = null, totals = null, quotaResetAt = 0, now = Date.now(), platform = process.platform, notify = showLocalQuotaReminder } = {}) {
  if (!cfg?.url || !result?.member) return { notified: false, reason: 'no-result' };
  const status = String(result.member.quotaStatus || '').toLowerCase();
  const reminderFile = localReminderPath(home, cfg);
  const prev = readJsonSafe(reminderFile) || {};
  const memberResetAt = memberQuotaResetAt(result.member);
  const resetAt = memberResetAt || resetTimestamp(quotaResetAt);
  if (['warn', 'over'].includes(status) && memberResetAt > 0 && memberResetAt <= now) {
    if (prev.status !== 'ok' || prev.resetAt !== resetAt) {
      writeJsonAtomic(reminderFile, { status: 'ok', resetAt, clearedAt: now }, 0o600);
    }
    return { notified: false, reason: 'quota-reset' };
  }
  if (!['warn', 'over'].includes(status)) {
    if (prev.status) writeJsonAtomic(reminderFile, { status: 'ok', clearedAt: now }, 0o600);
    return { notified: false, reason: 'within-quota' };
  }
  const key = [status, resetAt || '', result.member.limitingQuotaPool || ''].join('|');
  if (prev.key === key && now - Number(prev.notifiedAt || 0) < 6 * 60 * 60 * 1000) return { notified: false, reason: 'deduped' };
  const sent = Boolean(notify({ title: 'AGY 家庭组额度提醒', message: quotaReminderText(result, totals), platform }));
  writeJsonAtomic(reminderFile, { key, status, notifiedAt: now, sent }, 0o600);
  return { notified: sent, reason: sent ? 'shown' : 'notification-failed' };
}

function historyLookbackDays(cfg, now) {
  const start = Number(cfg?.familyStartAt) || 0;
  if (!start || start >= now) return 31;
  return Math.min(400, Math.max(31, Math.ceil((now - start) / (24 * 60 * 60 * 1000)) + 1));
}

export async function runLocalQuotaStats({ home = homedir(), cfg, now = Date.now(), platform = process.platform, notify = true } = {}) {
  if (!cfg?.url || !cfg?.token) return { skipped: 'not-joined' };
  const stateDir = resolveMembershipStateDir(home, cfg);
  const previous = readJsonSafe(localStatsPath(home, cfg));
  const result = await buildSyncPayload({
    deviceId: getOrCreateSharedDeviceId({ home, fallbackId: cfg.deviceId || '', persist: true }),
    clientKind: 'cli',
    clientVersion: AGY_FAMILY_VERSION,
    home,
    fileCache: readJsonSafe(join(stateDir, 'scan-cache.json')),
    syncedHashes: null,
    expectedEmailHash: cfg.expectedEmailHash || '',
    accountWindows: readAccountWindows({ home }),
    familyStartAt: cfg.familyStartAt || 0,
    trustHostedSources: Boolean(cfg.trustHostedSources),
    fullSync: false,
    lookbackDays: historyLookbackDays(cfg, now),
    usageSince: cfg.usageSince ?? null,
    stateDir,
    refreshPersonalQuota: false,
    persistCache: true,
    now,
  });
  if (result.scan?.nextCache && result.scan.cacheDirty !== false) writeJsonAtomic(join(stateDir, 'scan-cache.json'), result.scan.nextCache, 0o600);
  const pendingBuckets = await stageLocalTurnSnapshot({ home, cfg, ...result });
  const previousResult = readLastResult(home, cfg);
  const cycleResetAt = resolveQuotaResetAt(previousResult?.member, result.payload, now);
  const cycleStartAt = currentQuotaCycleStartAt({ resetAt: cycleResetAt }, now);
  const totals = estimateLocalTotals(result.payload.buckets, { fromAt: cycleStartAt });
  const fingerprint = reportFingerprint(result.payload, totals);
  const changed = previous?.fingerprint !== fingerprint;
  const stats = { version: 1, updatedAt: now, changed, pendingBuckets, accountStatus: result.stats.accountStatus, bucketCount: result.payload.buckets.length, ...totals, fingerprint };
  writeJsonAtomic(localStatsPath(home, cfg), stats, 0o600);
  if (notify && result.stats.accountStatus === 'verified') maybeShowQuotaReminder({ home, cfg, result: previousResult, totals, quotaResetAt: cycleResetAt, now, platform });
  return { skipped: '', stats, payload: result.payload, scan: result.scan };
}

// Use the family reference budget only. AGY reports a remaining percentage,
// so the cost of local steps cannot identify an exact drop in that percentage.
function quotaBaseUsd(home, cfg) {
  const pool = readLastResult(home, cfg)?.pool;
  const total = Number(pool?.todayCapUsd ?? pool?.totalCapUsd);
  return Number.isFinite(total) && total > 0 ? total : 0;
}

export async function triggerHookReport({
  home = homedir(), cliPath, now = Date.now(), spawnFn = spawn, force = false,
  localUsd = null, quotaBase = 0, scope = '', beforeReport,
} = {}) {
  if (!cliPath) return { started: false, reason: 'missing-cli-path' };
  const path = hookReportStatePath(home);
  // Stop may arrive simultaneously from several AGY sessions. Reserve the
  // batch before launching either CLI process, without locking the local scan.
  const lockFile = join(stateRoot(home), 'hook-report.lock.db');
  const claim = await withSqliteFileLock(lockFile, () => {
    const previous = readJsonSafe(path) || {};
    const lastReportAt = Number(previous.lastReportAt) || 0;
    const hasReading = Number.isFinite(localUsd) && localUsd >= 0;
    const threshold = hasReading && quotaBase > 0 ? roundUsd(quotaBase * QUOTA_CHANGE_THRESHOLD) : 0;
    const sameScope = (previous.scope || '') === scope;
    const usageDelta = hasReading && sameScope && Number.isFinite(previous.lastReportedUsd)
      ? roundUsd(localUsd - previous.lastReportedUsd) : 0;
    const thresholdReached = threshold > 0 && usageDelta >= threshold;
    const detail = { thresholdReached, usageDelta, threshold };
    if (!force && !thresholdReached && lastReportAt > 0 && now >= lastReportAt && now - lastReportAt < REPORT_INTERVAL_MS) {
      return { started: false, reason: 'report-interval', lastReportAt, ...detail };
    }
    writeJsonAtomic(path, {
      version: 1, lastAttemptAt: now, lastReportAt: now,
      scope: hasReading ? scope : previous.scope,
      lastReportedUsd: hasReading ? localUsd : previous.lastReportedUsd,
      quotaBaseUsd: quotaBase,
    }, 0o600);
    return { started: true, lastReportAt: now, ...detail, previous };
  });
  if (!claim.started) return claim;
  const { previous, ...report } = claim;
  try {
    await beforeReport?.();
    const child = spawnFn(process.execPath, [cliPath, 'sync', '--refresh-quota', '--quiet'], {
      cwd: home,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, AGY_FAMILY_HOOK_CHILD: '1' },
    });
    child.unref?.();
    return report;
  } catch (error) {
    const message = safeText(error?.message || error);
    await withSqliteFileLock(lockFile, () => {
      if (readJsonSafe(path)?.lastReportAt === now) {
        writeJsonAtomic(path, { ...previous, lastAttemptAt: now, error: message }, 0o600);
      }
    });
    return { started: false, reason: 'spawn-failed', error: message };
  }
}

export async function runStopHookLocal({ home = homedir(), cliPath = '', platform = process.platform, now = Date.now(), quiet = true, spawnFn = spawn } = {}) {
  const memberships = readClientMemberships(home).memberships.filter((m) => m?.url && m?.token);
  const results = [];
  if (!memberships.length && !listMasterConfigs({ home }).length) {
    if (!quiet) console.log('No joined family membership to scan.');
    return { skipped: '', accountChecked: false, results, report: { started: false, reason: 'not-joined' } };
  }
  let localUsd = null;
  let quotaBase = 0;
  let scope = '';
  for (const cfg of memberships) {
    try {
      const stats = await runLocalQuotaStats({ home, cfg, now, platform, notify: true });
      results.push({ id: cfg.id || cfg.memberId || cfg.url, stats: stats.skipped || 'ok' });
      if (stats.stats?.accountStatus === 'verified' && stats.scan?.complete) {
        localUsd = stats.stats.usd;
        quotaBase = quotaBaseUsd(home, cfg);
        scope = JSON.stringify([cfg.id, cfg.memberId, cfg.expectedEmailHash, cfg.familyStartAt, cfg.usageSince]);
      }
    } catch (error) {
      results.push({ id: cfg.id || cfg.memberId || cfg.url, stats: 'error', error: safeText(error?.message || error) });
    }
  }
  let accountChecked = false;
  const report = await triggerHookReport({
    home, cliPath, now, localUsd, quotaBase, scope, spawnFn,
    beforeReport: async () => {
      // The child reuses this automatic check, including an unsuccessful result.
      const account = await checkActiveAccount({ home, automatic: true, force: true, now });
      accountChecked = account.checked;
    },
  });
  return { skipped: '', accountChecked, results, report };
}
