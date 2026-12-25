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

test('token speed falls back to a rolling six-hour estimate when current hour is empty', () => {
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
