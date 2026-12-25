import { homedir } from 'node:os';
import { refreshSubscriptionQuota } from '../../core/src/official-quota.mjs';
import { observedAccountHash, readAccountWindows } from '../../core/src/account-windows.mjs';
import { normalizeSha256Hex } from '../../core/src/account.mjs';

export function quotaRefreshHint(reason) {
  switch (reason) {
    case 'agy-not-found': return '未找到官方 agy 可执行文件。';
    case 'account-changed': return '切换到家庭组账号后，请运行 agy-family account check。';
    case 'subscription-required': return '请在官方客户端确认订阅是否有效。';
    case 'forbidden': return '官方客户端未获额度访问权限，请检查当前 AGY 账号。';
    case 'invalid-response': return 'agy usage 返回内容无法解析。';
    case 'rate-limited': return 'AGY 暂时限流，请稍后再试。';
    default: return '额度读取只允许执行一次 agy usage。';
  }
}

// Deliberately no login/logout command. Account identity is checked by
// `agy-family account check`, while quota refresh uses only `agy usage`.
export async function requestQuota({ home = homedir(), expectedEmailHash, automatic = false, requests, quiet = false, explicit = false }) {
  const key = normalizeSha256Hex(expectedEmailHash);
  if (!key || observedAccountHash(Date.now(), readAccountWindows({ home })) !== key) {
    return { captured: false, requested: false, reason: 'account-changed' };
  }
  if (requests?.has(key)) return requests.get(key);
  const work = refreshSubscriptionQuota({ home, expectedEmailHash: key, automatic, explicit }).then((result) => {
    if (!quiet && !result.captured && !automatic) console.warn(`! Quota refresh failed (${result.reason}). ${quotaRefreshHint(result.reason)}`);
    if (!quiet && result.captured) console.log('✓ Live subscription quota via agy usage.');
    return { ...result, requested: explicit === true };
  });
  requests?.set(key, work);
  return work;
}
