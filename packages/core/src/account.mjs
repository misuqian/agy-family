// Account hashing and local attribution.
// Identity is obtained only from the explicit `agy login --status` observer in
// account-windows.mjs. This module never reads tokens, keychains, settings, or
// Antigravity state databases.

import { createHash } from 'node:crypto';
import { estimateUsageUsd } from './pricing.mjs';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const EMAIL_BASIC_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LEDGER_RETENTION_MS = 35 * 24 * 60 * 60 * 1000;

export function normalizeEmail(rawEmail) {
  const s = String(rawEmail || '').trim().toLowerCase();
  return s && EMAIL_BASIC_RE.test(s) ? s : '';
}

export function isSha256Hex(value) {
  return SHA256_HEX_RE.test(String(value || '').trim());
}

export function normalizeSha256Hex(value) {
  const s = String(value || '').trim().toLowerCase();
  return SHA256_HEX_RE.test(s) ? s : '';
}

export function hashEmailSha256(rawEmail) {
  const email = normalizeEmail(rawEmail);
  return email ? createHash('sha256').update(email).digest('hex') : null;
}

export function maskEmailHint(rawEmail) {
  const email = normalizeEmail(rawEmail);
  if (!email) return '';
  const at = email.indexOf('@');
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length <= 1) return `***@${domain}`;
  if (local.length === 2) return `${local[0]}***@${domain}`;
  return `${local.slice(0, 2)}***@${domain}`;
}

export function accountHashAtTimestamp(timestamp, accountState) {
  const t = Number(timestamp);
  if (!Number.isFinite(t)) return null;
  const windows = Array.isArray(accountState?.windows) ? accountState.windows : [];
  for (let i = windows.length - 1; i >= 0; i--) {
    const window = windows[i];
    const from = Number(window?.from);
    const to = Number(window?.to) || 0;
    if (Number.isFinite(from) && t >= from && (!to || t < to)) return normalizeSha256Hex(window?.emailHash) || null;
  }
  return null;
}

// Kept as a narrow explicit input adapter for callers that already have a
// status result. It does not inspect local files or process credentials.
export function detectLocalActiveAccountHash() {
  return { emailHash: null, source: 'account-window-only', bySource: {}, strictBySource: {} };
}

// Hosted stores are never authenticated through local credential material.
// The scanner may still read their numeric SQLite buckets when the caller has
// explicitly opted in, and account attribution remains based on account windows.
export function inspectHostedRootAuth() {
  return { kind: 'unverified', authType: '', emailHash: null };
}

function makeRawSnap(b) {
  return {
    in: Math.max(0, Math.round(Number(b.inputTokens) || 0)),
    out: Math.max(0, Math.round(Number(b.outputTokens) || 0)),
    cache: Math.max(0, Math.round(Number(b.cacheReadTokens) || 0)),
    think: Math.max(0, Math.round(Number(b.thinkingTokens) || 0)),
    steps: Math.max(0, Math.round(Number(b.steps) || 0)),
  };
}

function parseFingerprintSnap(fp) {
  if (typeof fp !== 'string' || !fp) return { in: 0, out: 0, cache: 0, think: 0, steps: 0 };
  const parts = fp.split(':');
  return {
    in: Math.max(0, Math.round(Number(parts[0]) || 0)),
    out: Math.max(0, Math.round(Number(parts[1]) || 0)),
    cache: Math.max(0, Math.round(Number(parts[2]) || 0)),
    think: Math.max(0, Math.round(Number(parts[3]) || 0)),
    steps: Math.max(0, Math.round(Number(parts[4]) || 0)),
  };
}

function pruneMapByHour(obj, minHourMs) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const [key, value] of Object.entries(obj)) {
    const hourMs = Number(String(key).split('|')[0]);
    if (Number.isFinite(hourMs) && hourMs >= minHourMs && value && typeof value === 'object') {
      out[key] = {
        in: Math.max(0, Number(value.in) || 0),
        out: Math.max(0, Number(value.out) || 0),
        cache: Math.max(0, Number(value.cache) || 0),
        think: Math.max(0, Number(value.think) || 0),
        steps: Math.max(0, Number(value.steps) || 0),
      };
    }
  }
  return out;
}

function mergeAttributedBuckets(list) {
  const map = new Map();
  for (const bucket of list || []) {
    const key = `${bucket.hourMs}|${bucket.source}|${bucket.model}`;
    const prev = map.get(key);
    if (!prev) {
      const { surface: _surface, ...clean } = bucket;
      map.set(key, { ...clean });
      continue;
    }
    prev.inputTokens += bucket.inputTokens;
    prev.outputTokens += bucket.outputTokens;
    prev.cacheReadTokens += bucket.cacheReadTokens;
    prev.thinkingTokens += bucket.thinkingTokens;
    prev.steps += bucket.steps;
    prev.estUsd = estimateUsageUsd({
      model: prev.model,
      input: prev.inputTokens,
      output: prev.outputTokens,
      cacheRead: prev.cacheReadTokens,
    });
  }
  return [...map.values()].sort((a, b) => a.hourMs - b.hourMs || a.source.localeCompare(b.source) || a.model.localeCompare(b.model));
}

export function applyAccountAttributionFilter(
  rawBuckets = [],
  {
    expectedEmailHash = '',
    activeEmailHash = '',
    activeBySource = null,
    syncedHashes = null,
    ledger = null,
    multiGroup = false,
    now = Date.now(),
  } = {},
) {
  const expected = normalizeSha256Hex(expectedEmailHash);
  const primaryActive = normalizeSha256Hex(activeEmailHash);
  const hasAnySurfaceTag = (rawBuckets || []).some(
    (b) => b && b.source === 'desktop' && (b.surface === 'desktopApp' || b.surface === 'ide'),
  );

  if (!expected) {
    return {
      buckets: hasAnySurfaceTag ? mergeAttributedBuckets(rawBuckets || []) : rawBuckets || [],
      accountStatus: 'unbound',
      pausedByMismatch: false,
      hasMismatchSource: false,
      hasDeferredUnknown: false,
      verifiedBucketKeys: new Set(),
      nextLedger: ledger || null,
    };
  }

  const minHourMs = now - LEDGER_RETENTION_MS;
  const validPrev =
    ledger &&
    typeof ledger === 'object' &&
    normalizeSha256Hex(ledger.expectedEmailHash) === expected &&
    Boolean(ledger.initialized);

  const nextLastRaw = validPrev ? pruneMapByHour(ledger.lastRaw, minHourMs) : {};
  const nextExcluded = validPrev ? pruneMapByHour(ledger.excluded, minHourMs) : {};
  const prevSynced = syncedHashes && typeof syncedHashes === 'object' ? syncedHashes : {};

  // Track whether both Desktop App and 2.x IDE contributed to the same (hourMs, model) so
  // single-surface upgrades inherit legacy `hour|desktop|model` ledger state cleanly while
  // coexisting dual-surface hours stay strictly isolated per surface.
  const desktopSurfaceCountByLegacyKey = new Map();
  if (hasAnySurfaceTag) {
    for (const b of rawBuckets || []) {
      if (b && b.source === 'desktop' && (b.surface === 'desktopApp' || b.surface === 'ide')) {
        const legacyKey = `${b.hourMs}|desktop|${b.model}`;
        let sSet = desktopSurfaceCountByLegacyKey.get(legacyKey);
        if (!sSet) {
          sSet = new Set();
          desktopSurfaceCountByLegacyKey.set(legacyKey, sSet);
        }
        sSet.add(b.surface);
      }
    }
  }

  let hasMismatchSource = Boolean(primaryActive && primaryActive !== expected);
  let hasDeferredUnknown = false;
  const verifiedBucketKeys = new Set();
  const adjusted = [];

  for (const b of rawBuckets || []) {
    const hasSurface = Boolean(b.source === 'desktop' && (b.surface === 'desktopApp' || b.surface === 'ide'));
    const legacyKey = `${b.hourMs}|${b.source}|${b.model}`;
    const key = hasSurface ? `${b.hourMs}|${b.source}:${b.surface}|${b.model}` : legacyKey;
    const isSingleDesktopSurface = !hasSurface || (desktopSurfaceCountByLegacyKey.get(legacyKey)?.size || 0) <= 1;

    // One-time seamless migration of legacy combined `hour|desktop|model` ledger entry when only 1 surface exists.
    if (hasSurface && isSingleDesktopSurface && validPrev && !nextLastRaw[key] && nextLastRaw[legacyKey]) {
      nextLastRaw[key] = nextLastRaw[legacyKey];
      if (nextExcluded[legacyKey] && !nextExcluded[key]) {
        nextExcluded[key] = nextExcluded[legacyKey];
      }
      delete nextLastRaw[legacyKey];
      delete nextExcluded[legacyKey];
    }

    const cur = makeRawSnap(b);
    let rawSourceActive = primaryActive;
    if (activeBySource && typeof activeBySource === 'object') {
      if (hasSurface) {
        const surfaceHash = normalizeSha256Hex(activeBySource[b.surface]);
        const desktopFallback = normalizeSha256Hex(activeBySource.desktop);
        rawSourceActive = surfaceHash || desktopFallback || primaryActive;
      } else if (b.source in activeBySource) {
        rawSourceActive = activeBySource[b.source];
      }
    }
    const sourceActive = normalizeSha256Hex(rawSourceActive);

    if (sourceActive && sourceActive !== expected) {
      hasMismatchSource = true;
      const syncedFallback = isSingleDesktopSurface
        ? parseFingerprintSnap(prevSynced[legacyKey])
        : { in: 0, out: 0, cache: 0, think: 0, steps: 0 };
      if (!validPrev) {
        nextExcluded[key] = {
          in: Math.max(0, cur.in - syncedFallback.in),
          out: Math.max(0, cur.out - syncedFallback.out),
          cache: Math.max(0, cur.cache - syncedFallback.cache),
          think: Math.max(0, cur.think - syncedFallback.think),
          steps: Math.max(0, cur.steps - syncedFallback.steps),
        };
      } else {
        const prev = nextLastRaw[key] || syncedFallback;
        const ex = nextExcluded[key] || { in: 0, out: 0, cache: 0, think: 0, steps: 0 };
        nextExcluded[key] = {
          in: ex.in + Math.max(0, cur.in - prev.in),
          out: ex.out + Math.max(0, cur.out - prev.out),
          cache: ex.cache + Math.max(0, cur.cache - prev.cache),
          think: ex.think + Math.max(0, cur.think - prev.think),
          steps: ex.steps + Math.max(0, cur.steps - prev.steps),
        };
      }
      nextLastRaw[key] = cur;
      continue;
    }

    // On a multi-group machine (#17), if a surface's active account is temporarily unknown (`!sourceActive`),
    // never let another group's active Desktop/IDE login claim that surface's unattributed delta (nor poison `excluded`).
    // Hold `nextLastRaw[key]` at its previous verified watermark until the surface's identity resolves.
    if (!sourceActive && multiGroup) {
      const prevRaw = validPrev ? nextLastRaw[key] : null;
      if (!prevRaw) {
        if (cur.in + cur.out + cur.cache > 0 || cur.steps > 0) {
          hasDeferredUnknown = true;
        }
        continue;
      }
      if (
        cur.in > prevRaw.in ||
        cur.out > prevRaw.out ||
        cur.cache > prevRaw.cache ||
        cur.think > prevRaw.think ||
        cur.steps > prevRaw.steps
      ) {
        hasDeferredUnknown = true;
      }
      const ex = nextExcluded[key] || { in: 0, out: 0, cache: 0, think: 0, steps: 0 };
      const inputTokens = Math.max(0, prevRaw.in - ex.in);
      const outputTokens = Math.max(0, prevRaw.out - ex.out);
      const cacheReadTokens = Math.max(0, prevRaw.cache - ex.cache);
      const thinkingTokens = Math.max(0, prevRaw.think - ex.think);
      const steps = Math.max(0, prevRaw.steps - ex.steps);
      if (inputTokens + outputTokens + cacheReadTokens === 0 && steps === 0) continue;
      verifiedBucketKeys.add(legacyKey);
      adjusted.push({
        hourMs: b.hourMs,
        source: b.source,
        model: b.model,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        thinkingTokens,
        steps: Math.max(1, steps),
        estUsd: estimateUsageUsd({
          model: b.model,
          input: inputTokens,
          output: outputTokens,
          cacheRead: cacheReadTokens,
        }),
      });
      continue;
    }

    nextLastRaw[key] = cur;
    const ex = nextExcluded[key] || { in: 0, out: 0, cache: 0, think: 0, steps: 0 };
    const inputTokens = Math.max(0, cur.in - ex.in);
    const outputTokens = Math.max(0, cur.out - ex.out);
    const cacheReadTokens = Math.max(0, cur.cache - ex.cache);
    const thinkingTokens = Math.max(0, cur.think - ex.think);
    const steps = Math.max(0, cur.steps - ex.steps);

    if (inputTokens + outputTokens + cacheReadTokens === 0 && steps === 0) continue;

    if (sourceActive === expected) {
      verifiedBucketKeys.add(legacyKey);
    }

    adjusted.push({
      hourMs: b.hourMs,
      source: b.source,
      model: b.model,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      thinkingTokens,
      steps: Math.max(1, steps),
      estUsd: estimateUsageUsd({
        model: b.model,
        input: inputTokens,
        output: outputTokens,
        cacheRead: cacheReadTokens,
      }),
    });
  }

  const finalBuckets = hasAnySurfaceTag ? mergeAttributedBuckets(adjusted) : adjusted;

  let accountStatus = 'unknown';
  let pausedByMismatch = false;
  if (primaryActive) {
    if (primaryActive === expected) {
      accountStatus = 'verified';
    } else {
      accountStatus = 'mismatch';
      pausedByMismatch = true;
    }
  }

  return {
    buckets: finalBuckets,
    accountStatus,
    pausedByMismatch,
    hasMismatchSource,
    hasDeferredUnknown,
    verifiedBucketKeys,
    nextLedger: {
      expectedEmailHash: expected,
      initialized: true,
      lastRaw: nextLastRaw,
      excluded: nextExcluded,
      updatedAt: now,
    },
  };
}
