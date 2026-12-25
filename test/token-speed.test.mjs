import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTokenSpeedPrediction } from '../packages/server-core/src/token-speed.mjs';

const HOUR = 60 * 60 * 1000;

test('token speed prefers current-hour usage and projects one hour', () => {
  const now = 10 * HOUR + 30 * 60 * 1000;
  const result = computeTokenSpeedPrediction([
    { hourMs: 10 * HOUR, tokens: 60_000 },
    { hourMs: 9 * HOUR, tokens: 1_000_000 },
  ], now);
  assert.equal(result.confidence, 'current-hour');
  assert.equal(result.tokensPerSecond, 33.333);
  assert.equal(result.tokensPerHour, 120_000);
  assert.equal(result.projectedTokens24h, 2_880_000);
  assert.equal(result.stale, false);
});

test('token speed falls back to the previous six complete hours when current hour is empty', () => {
  const now = 10 * HOUR + 30 * 60 * 1000;
  const result = computeTokenSpeedPrediction([
    { hourMs: 9 * HOUR, tokens: 360_000 },
  ], now);
  assert.equal(result.confidence, 'rolling-6h');
  assert.equal(result.tokensPerSecond, 16.667);
  assert.equal(result.tokensPerHour, 60_000);
  assert.equal(result.stale, false);
});

test('token speed returns no estimate when the sample window has no usage', () => {
  const result = computeTokenSpeedPrediction([], 10 * HOUR);
  assert.equal(result.tokensPerSecond, null);
  assert.equal(result.confidence, 'none');
});

test('token rates exclude cache reads before averaging or projecting', () => {
  const now = 18 * HOUR + HOUR / 2;
  const result = computeTokenSpeedPrediction([
    { hourMs: 18 * HOUR, tokens: 7_423_200, cacheReadTokens: 7_243_200, outputTokens: 30_000 },
  ], now);
  assert.equal(result.tokensPerSecond, 100);
  assert.equal(result.tokensPerMinute, 6_000);
  assert.equal(result.tokensPerHour, 360_000);
  assert.equal(result.projectedTokens24h, 8_640_000);
  assert.equal(result.sampleTokens, 180_000);
  assert.equal(result.sampleOutputTokens, 30_000);
  assert.equal(result.sampleCacheReadTokens, 7_243_200);
});

test('six complete hours include the left boundary even mid-hour and ignore cache-only activity', () => {
  const now = 18 * HOUR + 41 * 60_000;
  const cacheOnly = { hourMs: 18 * HOUR, tokens: 100_000, cacheReadTokens: 100_000 };
  assert.equal(computeTokenSpeedPrediction([cacheOnly], now).tokensPerSecond, null);
  const result = computeTokenSpeedPrediction([
    { hourMs: 11 * HOUR, tokens: 99_000_000 },
    { hourMs: 12 * HOUR, tokens: 226_000, cacheReadTokens: 10_000 },
    { hourMs: 15 * HOUR, tokens: 648_000, cacheReadTokens: 432_000 },
    cacheOnly,
    { hourMs: 19 * HOUR, tokens: 1_000_000 },
  ], now);
  assert.equal(result.confidence, 'stale');
  assert.equal(result.stale, true);
  assert.equal(result.lastActivityAt, 16 * HOUR);
  assert.equal(result.sampleTokens, 432_000);
  assert.equal(result.sampleCacheReadTokens, 442_000);
  assert.equal(result.sampleWindowMs, 6 * HOUR);
  assert.equal(result.tokensPerSecond, 20);
});
