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
 * Average new input and output over wall-clock time. Board totals also include
 * cache reads, which must be removed before choosing the active sample.
 * We don't have generation durations. With no current-hour activity, use
 * complete hours so both edges of the sample align with the available data.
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
  const fallbackHours = Math.max(1, Math.round((Number(fallbackWindowMs) || TOKEN_SPEED_FALLBACK_WINDOW_MS) / HOUR_MS));
  const fallbackMs = fallbackHours * HOUR_MS;
  const fallbackStartMs = currentHourMs - fallbackMs;
  const rows = (Array.isArray(hourly) ? hourly : [])
    .map((row) => {
      const cacheReadTokens = Math.max(0, Number(row?.cacheReadTokens) || 0);
      return {
        hourMs: Number(row?.hourMs),
        tokens: Math.max(0, (Number(row?.tokens) || 0) - cacheReadTokens),
        outputTokens: Math.max(0, Number(row?.outputTokens) || 0),
        cacheReadTokens,
      };
    })
    .filter((row) => Number.isFinite(row.hourMs) && row.hourMs >= fallbackStartMs && row.hourMs <= currentHourMs)
    .sort((a, b) => a.hourMs - b.hourMs);

  const current = rows.find((row) => row.hourMs === currentHourMs);
  const lastActive = rows.filter((row) => row.tokens > 0).at(-1) || null;
  const useCurrentHour = Boolean(current && current.tokens > 0);
  const sample = useCurrentHour ? [current] : rows.filter(row => row.hourMs < currentHourMs);
  const sampleTokens = sample.reduce((sum, row) => sum + row.tokens, 0);
  if (sampleTokens <= 0) {
    return {
      tokensPerSecond: null,
      tokensPerMinute: null,
      tokensPerHour: null,
      projectedTokens24h: null,
      sampleTokens: 0,
      sampleWindowMs: fallbackMs,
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
    sampleOutputTokens: sample.reduce((sum, row) => sum + row.outputTokens, 0),
    sampleCacheReadTokens: sample.reduce((sum, row) => sum + row.cacheReadTokens, 0),
    sampleWindowMs,
    lastActivityAt,
    stale,
    confidence: useCurrentHour ? 'current-hour' : (stale ? 'stale' : `rolling-${fallbackHours}h`),
  };
}
