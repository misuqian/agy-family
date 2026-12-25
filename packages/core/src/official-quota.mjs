// Narrow AGY command boundary. Quota refresh executes exactly `agy usage` once
// for an explicit refresh. It never starts login, reads credentials, changes
// settings, installs hooks, or calls Cloud Code APIs.

import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { mkdirSync } from 'node:fs';
import { promisify } from 'node:util';
import { observedAccountHash, readAccountWindows } from './account-windows.mjs';
import { normalizeSha256Hex } from './account.mjs';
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

function parseJsonObject(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch {}
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(text.slice(start, end + 1)); } catch {}
  }
  return null;
}

// Return only a small public error code. AGY's raw error text may be private.
function usageErrorCode(raw) {
  const text = String(raw || '');
  if (/\bSUBSCRIPTION_REQUIRED\b/i.test(text)) return 'subscription-required';
  if (/\b(?:RESOURCE_EXHAUSTED|RATE_LIMIT(?:ED|_EXCEEDED)?|TOO MANY REQUESTS|HTTP\s*429)\b/i.test(text)) return 'rate-limited';
  if (/\b(?:PERMISSION_DENIED|FORBIDDEN|HTTP\s*403)\b/i.test(text)) return 'forbidden';
  return '';
}

function parseUsageText(raw) {
  const text = String(raw || '').replace(/\x1b\[[0-9;]*m/g, '');
  const quota = {};
  const patterns = [
    [/gemini[^\n]*(?:5h|5-hour|five.?hour)[^\n]*?(\d+(?:\.\d+)?)%/i, 'gemini-5h'],
    [/gemini[^\n]*(?:weekly|week)[^\n]*?(\d+(?:\.\d+)?)%/i, 'gemini-weekly'],
    [/(?:claude|third.?party|3p)[^\n]*(?:5h|5-hour|five.?hour)[^\n]*?(\d+(?:\.\d+)?)%/i, '3p-5h'],
    [/(?:claude|third.?party|3p)[^\n]*(?:weekly|week)[^\n]*?(\d+(?:\.\d+)?)%/i, '3p-weekly'],
  ];
  for (const [pattern, id] of patterns) {
    const match = text.match(pattern);
    if (match && Number(match[1]) <= 100) quota[id] = { remaining_fraction: Number(match[1]) / 100 };
  }
  return Object.keys(quota).length ? { quota, plan_tier: '' } : null;
}

export function parseUsage(raw) {
  const json = parseJsonObject(raw);
  const root = json?.command?.data || json?.data || json;
  if (usageErrorCode(raw) || json?.error || root?.error || json?.success === false || json?.status === 'ERROR') return null;
  if (root) {
    const quota = {};
    const groups = Array.isArray(root.groups) ? root.groups : [];
    for (const group of groups) {
      for (const bucket of Array.isArray(group?.buckets) ? group.buckets : []) {
        if (!bucket || bucket.disabled) continue;
        const id = bucket.id || bucket.bucketId || bucket.bucket_id;
        const fraction = bucket.remaining_fraction ?? bucket.remainingFraction;
        if (typeof fraction !== 'number' && (typeof fraction !== 'string' || !fraction.trim())) continue;
        if (!QUOTA_WINDOWS.some((window) => window.id === id) || !Number.isFinite(Number(fraction))) continue;
        const value = Number(fraction);
        if (value < 0 || value > 1) continue;
        quota[id] = { remaining_fraction: value, reset_time: bucket.reset_time || bucket.resetTime };
      }
    }
    if (Object.keys(quota).length) return { quota, plan_tier: root.plan_tier || root.planTier || '' };
    return null;
  }
  return parseUsageText(raw);
}

function storeSnapshot({ home, expectedEmailHash, parsed, now = Date.now() }) {
  const key = normalizeSha256Hex(expectedEmailHash) || 'default';
  const previous = readLocalQuotaCache({ home });
  const accounts = previous?.accounts && typeof previous.accounts === 'object' ? { ...previous.accounts } : {};
  accounts[key] = {
    ...(accounts[key] && typeof accounts[key] === 'object' ? accounts[key] : {}),
    emailHash: key === 'default' ? '' : key,
    planTier: parsed.plan_tier || accounts[key]?.planTier || '',
    source: 'agy-usage',
    observedAt: now,
    updatedAt: now,
    buckets: mergeUsageBuckets(parsed.quota, accounts[key], now),
  };
  writeLocalQuotaCache({
    ...(previous && typeof previous === 'object' ? previous : {}),
    version: 1,
    accounts,
    lastAccountKey: key,
    observedAt: now,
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
  try {
    const result = await execFileAsync(bin, ['usage'], {
      cwd: home,
      timeout: Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 15_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      shell: false,
      encoding: 'utf8',
      env: safeEnv(options.env || process.env),
    });
    const raw = `${result.stdout || ''}\n${result.stderr || ''}`;
    const parsed = parseUsage(raw);
    if (!parsed) return failure(usageErrorCode(raw) || 'invalid-response');
    const expected = normalizeSha256Hex(options.expectedEmailHash);
    return await withQuotaCacheLock(home, () => {
      // An account check can finish while AGY is running or the cache is locked.
      const now = options.now || Date.now();
      if (expected && observedAccountHash(now, readAccountWindows({ home })) !== expected) return failure('account-changed');
      const quota = storeSnapshot({ home, expectedEmailHash: expected, parsed, now });
      return quota ? { captured: true, reason: 'captured', quota } : failure('empty-quota');
    });
  } catch (error) {
    if (error?.killed || error?.code === 'ETIMEDOUT') return failure('timeout');
    return failure(usageErrorCode(error?.stderr) || usageErrorCode(error?.stdout) || 'usage-failed');
  }
}

export async function refreshSubscriptionQuota(options = {}) {
  return refreshOfficialQuota(options);
}
