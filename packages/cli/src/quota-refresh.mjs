import { homedir } from 'node:os';
import { refreshSubscriptionQuota } from '../../core/src/official-quota.mjs';
import { observedAccountHash, readAccountWindows } from '../../core/src/account-windows.mjs';
import { normalizeSha256Hex } from '../../core/src/account.mjs';
import { extractLocalSubscriptionQuota } from '../../core/src/quota.mjs';
import { QUOTA_STALE_MS } from '../../core/src/quota-windows.mjs';

export function hasFreshWeeklyQuota({ home = homedir(), expectedEmailHash, now = Date.now() }) {
  const key = normalizeSha256Hex(expectedEmailHash);
  if (!key) return false;
  const quota = extractLocalSubscriptionQuota({ home, expectedEmailHash: key, now });
  if (quota?.emailHash !== key || quota.source !== 'agy-usage') return false;
  return ['gemini-weekly', '3p-weekly'].some(id => {
    const bucket = quota.buckets[id];
    return bucket?.observedAt >= now - QUOTA_STALE_MS &&
      (!bucket.resetTime || Date.parse(bucket.resetTime) > now);
  });
}

export function quotaRefreshHint(reason) {
  switch (reason) {
    case 'agy-not-found': return '未找到官方 agy 可执行文件。';
    case 'account-changed': return '切换到家庭组账号后，请运行 agy-family account check。';
    case 'subscription-required': return '请在官方客户端确认订阅是否有效。';
    case 'forbidden': return '官方客户端未获额度访问权限，请检查当前 AGY 账号。';
    case 'invalid-response': return '未能解析 AGY 返回的额度。';
    case 'cache-failed': return '无法保存本地额度快照。';
    case 'rate-limited': return 'AGY 暂时限流，请稍后再试。';
    default: return '本次未能读取 AGY 额度。';
  }
}

// Deliberately no login/logout command. Account identity is checked by
// `agy-family account check`, quota refresh prefers JSON and falls back to the text table.
export async function requestQuota({ home = homedir(), expectedEmailHash, automatic = false, requests, quiet = false, explicit = false }) {
  const key = normalizeSha256Hex(expectedEmailHash);
  if (!key || observedAccountHash(Date.now(), readAccountWindows({ home })) !== key) {
    return { captured: false, requested: false, reason: 'account-changed' };
  }
  if (requests?.has(key)) return requests.get(key);
  const work = refreshSubscriptionQuota({ home, expectedEmailHash: key, automatic, explicit }).then((result) => {
    if (!quiet && !result.captured && !automatic) console.warn(`! Quota refresh failed (${result.reason}). ${quotaRefreshHint(result.reason)}`);
    if (!quiet && result.captured) console.log(result.format === 'text' ? '✓ Live subscription quota via agy usage (text fallback).' : '✓ Live subscription quota via agy usage --json.');
    return { ...result, requested: explicit === true };
  });
  requests?.set(key, work);
  return work;
}
