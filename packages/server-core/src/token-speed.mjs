// Token throughput estimates derived from already aggregated hourly usage.
// The source data has hour precision, so every value is explicitly an estimate.

export const TOKEN_SPEED_FALLBACK_WINDOW_MS = 6 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

function round(value, digits = 3) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const scale = 10 ** digits;
  return Math.round(n * scale) / scale;
}

/**
 * Estimate current token throughput from hourly buckets.
 * Current-hour data is preferred because it best represents the active pace.
 * When the current hour is empty, the function falls back to a six-hour wall
 * clock average and marks the result stale when the last bucket is older than
 * one hour.
 */
export function computeTokenSpeedPrediction(
  hourly = [],
  now = Date.now(),
  { fallbackWindowMs = TOKEN_SPEED_FALLBACK_WINDOW_MS } = {},
) {
  const endMs = Number(now);
  if (!Number.isFinite(endMs) || endMs <= 0) {
    return { tokensPerSecond: null, tokensPerMinute: null, tokensPerHour: null, sampleTokens: 0, confidence: 'none' };
  }

  const currentHourMs = Math.floor(endMs / HOUR_MS) * HOUR_MS;
  const fallbackMs = Math.max(HOUR_MS, Number(fallbackWindowMs) || TOKEN_SPEED_FALLBACK_WINDOW_MS);
  const fallbackStartMs = endMs - fallbackMs;
  const rows = (Array.isArray(hourly) ? hourly : [])
    .map((row) => ({
      hourMs: Number(row?.hourMs),
      tokens: Math.max(0, Number(row?.tokens) || 0),
    }))
    .filter((row) => Number.isFinite(row.hourMs) && row.hourMs >= fallbackStartMs && row.hourMs <= currentHourMs)
    .sort((a, b) => a.hourMs - b.hourMs);

  const current = rows.find((row) => row.hourMs === currentHourMs);
  const lastActive = rows.filter((row) => row.tokens > 0).at(-1) || null;
  const useCurrentHour = Boolean(current && current.tokens > 0);
  const sampleTokens = useCurrentHour
    ? current.tokens
    : rows.reduce((sum, row) => sum + row.tokens, 0);
  if (sampleTokens <= 0) {
    return {
      tokensPerSecond: null,
      tokensPerMinute: null,
      tokensPerHour: null,
      projectedTokens24h: null,
      sampleTokens: 0,
      sampleWindowMs: useCurrentHour ? Math.max(60_000, endMs - currentHourMs) : fallbackMs,
      lastActivityAt: null,
      stale: false,
      confidence: 'none',
    };
  }

  const sampleWindowMs = useCurrentHour
    ? Math.max(60_000, endMs - currentHourMs)
    : fallbackMs;
  const tokensPerSecond = sampleTokens / (sampleWindowMs / 1000);
  const lastActivityAt = lastActive ? Math.min(endMs, lastActive.hourMs + HOUR_MS) : null;
  const stale = !useCurrentHour && lastActivityAt != null && endMs - lastActivityAt > HOUR_MS;
  return {
    tokensPerSecond: round(tokensPerSecond, 3),
    tokensPerMinute: round(tokensPerSecond * 60, 1),
    tokensPerHour: Math.round(tokensPerSecond * 3600),
    projectedTokens24h: Math.round(tokensPerSecond * 24 * 3600),
    sampleTokens,
    sampleWindowMs,
    lastActivityAt,
    stale,
    confidence: useCurrentHour ? 'current-hour' : (stale ? 'stale' : 'rolling-6h'),
  };
}
