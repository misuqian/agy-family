// Shared by CLI and servers, including Workers. Only these four windows affect family shares.
export const QUOTA_WINDOWS = Object.freeze([
  { id: 'gemini-5h', field: 'gemini5h', column: 'gemini_5h' },
  { id: 'gemini-weekly', field: 'geminiWeekly', column: 'gemini_weekly' },
  { id: '3p-5h', field: 'thirdParty5h', column: 'third_party_5h' },
  { id: '3p-weekly', field: 'thirdPartyWeekly', column: 'third_party_weekly' },
]);
export const QUOTA_STALE_MS = 2 * 60 * 60 * 1000;

export function quotaWindowProblem(quota, id) {
  if (quota?.windowVerified?.[id] === false) return 'unverified-quota';
  if (quota?.windowStale?.[id] ?? quota?.stale) return 'stale-quota';
  return null;
}

// Origin describes how a measurement was obtained. Account verification is server-owned.
export const QUOTA_SOURCES = Object.freeze([
  'agy-usage',
]);

export function normalizeQuotaSource(source) {
  return QUOTA_SOURCES.includes(source) ? source : 'sync';
}

// The dashboard and PreInvocation must agree on which subscription pool a model uses.
export function classifyQuotaPoolForModel(rawModel) {
  const model = String(rawModel || '').toLowerCase();
  if (/claude|opus|sonnet|haiku|fable|gpt|anthropic|third[-_ ]?party/.test(model)) return 'thirdParty';
  return /gemini|google/.test(model) ? 'gemini' : null;
}
