// A single quota request prefers `agy usage --json`. Only unavailable JSON
// permits one text fallback. No credentials or third-party quota API.

import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { mkdirSync } from 'node:fs';
import { promisify, stripVTControlCharacters } from 'node:util';
import { observedAccountHash, readAccountWindows } from './account-windows.mjs';
import { hashEmailSha256, normalizeSha256Hex } from './account.mjs';
import { extractLocalSubscriptionQuota, mergeUsageBuckets, readLocalQuotaCache, resolveAgyCliBinary, withQuotaCacheLock, writeLocalQuotaCache } from './quota.mjs';
import { QUOTA_WINDOWS } from './quota-windows.mjs';

const execFileAsync = promisify(execFile);
const DISABLED = 'explicit-refresh-required';

function failure(reason = DISABLED) {
  return { captured: false, reason, quota: null };
}

function safeEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env || {}).filter(([key]) => !/^AGY_FAMILY_/i.test(key)));
}

// Return only a small public error code. AGY's raw error text may be private.
function usageErrorCode(raw) {
  const text = String(raw || '');
  if (/\bSUBSCRIPTION_REQUIRED\b|#3501\b/i.test(text)) return 'subscription-required';
  if (/\b(?:RESOURCE_EXHAUSTED|RATE[ _-]?LIMIT(?:ED|_EXCEEDED)?|TOO MANY REQUESTS|(?:HTTP\s*)?429)\b/i.test(text)) return 'rate-limited';
  if (/\b(?:PERMISSION[ _]DENIED|FORBIDDEN|UNAUTHENTICATED|UNAUTHORIZED|INVALID_GRANT|NOT (?:LOGGED|SIGNED) IN|(?:HTTP\s*)?40[13])\b/i.test(text)) return 'forbidden';
  if (/\b(?:TIMEOUT|TIMED OUT|DEADLINE[ _]EXCEEDED|ETIMEDOUT)\b/i.test(text)) return 'timeout';
  return '';
}

// The human-readable response rounds percentages and localizes timestamps.
// Only structured buckets carry the actual remaining fractions and UTC resets.
function parseUsageJson(raw, expectedEmailHash) {
  let json;
  try { json = JSON.parse(String(raw || '').trim()); } catch { return null; }
  if (!json || json.error || json.success === false || (json.status && json.status !== 'SUCCESS')) return null;
  if ((json.num_turns ?? 0) !== 0 || (json.command && json.command.name !== 'usage')) return null;
  const root = json?.command?.data || json?.data || json;
  // A returned email can invalidate a reading, never establish the login.
  if (expectedEmailHash && [root.email, json.email].some(email => email && hashEmailSha256(email) !== expectedEmailHash)) {
    return { error: 'account-changed' };
  }
  if (root.error || !Array.isArray(root.groups)) return null;
  const quota = {};
  for (const group of root.groups) {
    for (const bucket of Array.isArray(group?.buckets) ? group.buckets : []) {
      if (!bucket || bucket.disabled) continue;
      const id = bucket.id || bucket.bucketId || bucket.bucket_id;
      const fraction = bucket.remaining_fraction ?? bucket.remainingFraction;
      if (typeof fraction !== 'number' && (typeof fraction !== 'string' || !fraction.trim())) continue;
      const value = Number(fraction);
      if (!QUOTA_WINDOWS.some((window) => window.id === id) || !Number.isFinite(value) || value < 0 || value > 1) continue;
      if (quota[id]) return null;
      quota[id] = { remaining_fraction: value, reset_time: bucket.reset_time || bucket.resetTime };
    }
  }
  return Object.keys(quota).length ? { quota, plan_tier: root.plan_tier || root.planTier || '' } : null;
}

function parseTextReset(value) {
  const parts = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}(?::\d{2})?)(?: ([A-Za-z]+|[+-]\d{2}:?\d{2}))?$/.exec(value);
  if (!parts) return undefined;
  const [, day, time, zone = ''] = parts;
  const wallTime = day + 'T' + time;
  const local = new Date(wallTime);
  if (!Number.isFinite(local.getTime())) return undefined;
  // AGY prints local times. Prefer a matching local abbreviation (e.g. US
  // Central); Date.parse alone always interprets China Standard Time as UTC−6.
  const localZone = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' })
    .formatToParts(local).find(part => part.type === 'timeZoneName')?.value;
  if (!zone || zone === localZone) return local.toISOString();
  const offset = zone === 'CST' ? '+08:00' : /^(UTC|GMT|Z)$/.test(zone) ? 'Z' : zone;
  if (!/^(?:Z|[+-]\d{2}:?\d{2})$/.test(offset)) return undefined;
  const timestamp = Date.parse(wallTime + offset);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined;
}

export function parseUsageText(raw) {
  const text = stripVTControlCharacters(String(raw || ''));
  if (usageErrorCode(text)) return null;
  const quota = {};
  for (const line of text.split(/\r?\n/)) {
    const row = line.trim().replace(/\s+/g, ' ');
    const match = /^(Gemini(?: models)?|Claude(?: and GPT)?(?: models)?|third[ -]party|3p) (weekly|week|five[ -]hour|5h|5-hour)(?: limit remaining)?\s*:?\s*(\d+(?:\.\d+)?)\s*%(?: left)?(?: (\d{4}-\d\d-\d\d .+))?$/i.exec(row);
    if (!match || Number(match[3]) > 100) continue;
    const family = /^gemini/i.test(match[1]) ? 'gemini' : '3p';
    const window = /^week/i.test(match[2]) ? 'weekly' : '5h';
    quota[family + '-' + window] = {
      remaining_fraction: Number(match[3]) / 100,
      reset_time: parseTextReset(match[4]),
    };
  }
  return Object.keys(quota).length ? { quota, plan_tier: '' } : null;
}

export function parseUsage(raw) {
  return parseUsageJson(raw) || parseUsageText(raw);
}

function storeSnapshot({ home, expectedEmailHash, parsed, format, observedAt, now }) {
  const key = normalizeSha256Hex(expectedEmailHash) || 'default';
  const previous = readLocalQuotaCache({ home });
  const accounts = previous?.accounts && typeof previous.accounts === 'object' ? { ...previous.accounts } : {};
  const buckets = mergeUsageBuckets(parsed.quota, accounts[key], now, { observedAt, textFallback: format === 'text' });
  const latest = Math.max(...Object.values(buckets).map(bucket => bucket.observedAt));
  accounts[key] = {
    ...(accounts[key] && typeof accounts[key] === 'object' ? accounts[key] : {}),
    emailHash: key === 'default' ? '' : key,
    planTier: parsed.plan_tier || accounts[key]?.planTier || '',
    source: 'agy-usage',
    observedAt: latest,
    updatedAt: now,
    buckets,
  };
  writeLocalQuotaCache({
    ...(previous && typeof previous === 'object' ? previous : {}),
    version: 1,
    accounts,
    lastAccountKey: key,
    observedAt: latest,
    source: 'agy-usage',
  }, { home });
  return extractLocalSubscriptionQuota({ home, expectedEmailHash: key === 'default' ? '' : key, now });
}

export async function readAgyVersion({ home = homedir(), env = process.env, platform = process.platform, timeoutMs = 8_000 } = {}) {
  const bin = resolveAgyCliBinary({ home, env, platform });
  if (!bin) return { ok: false, reason: 'agy-not-found', version: '' };
  try {
    const result = await execFileAsync(bin, ['--version'], { cwd: home, timeout: timeoutMs, maxBuffer: 64 * 1024, windowsHide: true, shell: false, encoding: 'utf8', env: safeEnv(env) });
    return { ok: true, version: String(result.stdout || result.stderr || '').trim().slice(0, 80) };
  } catch {
    return { ok: false, reason: 'version-failed', version: '' };
  }
}

export async function refreshOfficialQuota(options = {}) {
  if (options.explicit !== true) return failure();
  const home = options.home || homedir();
  try { mkdirSync(home, { recursive: true, mode: 0o700 }); } catch {}
  const bin = resolveAgyCliBinary({ home, env: options.env || process.env, platform: options.platform || process.platform });
  if (!bin) return failure('agy-not-found');
  const expected = normalizeSha256Hex(options.expectedEmailHash);
  const accountMatches = () => !expected || observedAccountHash(options.now || Date.now(), readAccountWindows({ home })) === expected;
  const execOptions = {
    cwd: home,
    timeout: Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 15_000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
    shell: false,
    encoding: 'utf8',
    env: safeEnv(options.env || process.env),
  };

  for (const format of ['json', 'text']) {
    if (!accountMatches()) return failure('account-changed');
    const json = format === 'json';
    // Each attempt is its own observation. Response latency and cache lock
    // contention must not make an earlier command appear newer.
    const observedAt = options.now || Date.now();
    let result;
    try {
      result = await execFileAsync(bin, json ? ['usage', '--json'] : ['usage'], execOptions);
    } catch (error) {
      if (error?.killed || error?.code === 'ETIMEDOUT') return failure('timeout');
      const reason = usageErrorCode(error?.stderr) || usageErrorCode(error?.stdout);
      if (reason) return failure(reason);
      // Older CLI versions may exit nonzero for an unsupported option.
      if (json && Number.isInteger(error?.code)) continue;
      return failure('usage-failed');
    }
    const parsed = json ? parseUsageJson(result.stdout, expected) : parseUsageText(result.stdout);
    if (parsed?.error) return failure(parsed.error);
    if (!parsed) {
      const reason = usageErrorCode(result.stdout) || usageErrorCode(result.stderr);
      if (reason) return failure(reason);
      continue;
    }
    try {
      return await withQuotaCacheLock(home, () => {
        // An account check can finish while AGY is running or the cache is locked.
        const now = options.now || Date.now();
        if (!accountMatches()) return failure('account-changed');
        const quota = storeSnapshot({ home, expectedEmailHash: expected, parsed, format, observedAt, now });
        return quota ? { captured: true, reason: 'captured', format, quota } : failure('empty-quota');
      });
    } catch {
      return failure('cache-failed');
    }
  }
  return failure('invalid-response');
}

export async function refreshSubscriptionQuota(options = {}) {
  return refreshOfficialQuota(options);
}
