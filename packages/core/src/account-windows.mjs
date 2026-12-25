// Local account observations used for coarse attribution. The only AGY identity
// command this module runs is `agy login --status`, either manually or through
// a Hook-triggered check. Generic automatic callers are throttled to 10 minutes,
// while a Stop Hook may force the check at its five-minute report boundary.
// No token, keychain, settings, hook, or network API is read.

import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { hashEmailSha256, maskEmailHint, normalizeEmail, normalizeSha256Hex } from './account.mjs';
import { readJsonSafe, writeJsonAtomic } from './fs-json.mjs';
import { resolveAgyCliBinary } from './quota.mjs';
import { withSqliteFileLock } from './quiet-sqlite-warning.mjs';

const execFileAsync = promisify(execFile);
export const ACCOUNT_CHECK_INTERVAL_MS = 10 * 60 * 1000;

export function accountWindowsPath(home = homedir()) {
  return join(home, '.config', 'agy-family', 'account-windows.json');
}

function cleanCheck(raw) {
  if (!raw || !Number.isFinite(Number(raw.checkedAt))) return null;
  return {
    checkedAt: Number(raw.checkedAt),
    emailHash: normalizeSha256Hex(raw.emailHash) || null,
    maskedEmail: String(raw.maskedEmail || '').slice(0, 120),
    status: String(raw.status || 'unknown').slice(0, 24),
    source: 'agy-login-status',
  };
}

function cleanWindow(raw) {
  if (!raw || !Number.isFinite(Number(raw.from))) return null;
  return {
    from: Math.max(0, Number(raw.from)),
    to: Number.isFinite(Number(raw.to)) && Number(raw.to) > 0 ? Number(raw.to) : null,
    emailHash: normalizeSha256Hex(raw.emailHash) || null,
    maskedEmail: String(raw.maskedEmail || '').slice(0, 120),
    status: String(raw.status || (raw.emailHash ? 'observed' : 'unknown')).slice(0, 24),
    source: 'agy-login-status',
  };
}

export function readAccountWindows({ home = homedir() } = {}) {
  const raw = readJsonSafe(accountWindowsPath(home));
  return {
    version: 1,
    lastCheckedAt: Number(raw?.lastCheckedAt) || 0,
    lastAutomaticCheckAt: Number(raw?.lastAutomaticCheckAt) || 0,
    checks: Array.isArray(raw?.checks) ? raw.checks.map(cleanCheck).filter(Boolean) : [],
    windows: Array.isArray(raw?.windows) ? raw.windows.map(cleanWindow).filter(Boolean) : [],
  };
}

function parseStatusOutput(raw) {
  const text = String(raw || '');
  const match = text.match(/Signed in as\s+([^\s<>]+)\s+\(Google OAuth\)/i);
  const email = normalizeEmail(match?.[1] || '');
  if (email) return { email, emailHash: hashEmailSha256(email), maskedEmail: maskEmailHint(email), status: 'observed' };
  if (/not signed in|signed out|not logged in|no active login/i.test(text)) {
    return { email: '', emailHash: null, maskedEmail: '', status: 'signed-out' };
  }
  return { email: '', emailHash: null, maskedEmail: '', status: 'unknown' };
}

export async function readAgyLoginStatus({ home = homedir(), env = process.env, platform = process.platform, timeoutMs = 10_000 } = {}) {
  const bin = resolveAgyCliBinary({ home, env, platform });
  if (!bin) return { ok: false, reason: 'agy-not-found', email: '', emailHash: null, maskedEmail: '', status: 'unknown' };
  try {
    const result = await execFileAsync(bin, ['login', '--status'], {
      cwd: home,
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
      windowsHide: true,
      shell: false,
      encoding: 'utf8',
      env: Object.fromEntries(Object.entries(env || {}).filter(([key]) => !/^AGY_FAMILY_/i.test(key))),
    });
    return { ok: true, ...parseStatusOutput(`${result.stdout || ''}\n${result.stderr || ''}`) };
  } catch (error) {
    // Never accept an email printed by a failed or interrupted command.
    return { ok: false, reason: error?.killed || error?.code === 'ETIMEDOUT' ? 'timeout' : 'status-failed',
      email: '', emailHash: null, maskedEmail: '', status: 'unknown' };
  }
}

function writeState(home, state) {
  writeJsonAtomic(accountWindowsPath(home), state, 0o600);
}

export function accountAt(timestamp, state) {
  const t = Number(timestamp);
  if (!Number.isFinite(t)) return null;
  const windows = Array.isArray(state?.windows) ? state.windows : [];
  for (let i = windows.length - 1; i >= 0; i -= 1) {
    const w = windows[i];
    if (t >= w.from && (!w.to || t < w.to)) return w;
  }
  return null;
}

export function observedAccountHash(timestamp, state) {
  const current = accountAt(timestamp, state);
  return current?.status === 'observed' ? normalizeSha256Hex(current.emailHash) : '';
}

// A manual check and an automatic Stop can overlap. Serialize the status
// lookup and append together so a slower command cannot overwrite newer checks.
export async function checkActiveAccount({ home = homedir(), ...options } = {}) {
  const lock = join(home, '.config', 'agy-family', 'account-windows.lock.db');
  return withSqliteFileLock(lock, () => checkAccountLocked({ home, ...options }));
}

async function checkAccountLocked({
  home, force = false, automatic = true, now = Date.now(),
  minIntervalMs = ACCOUNT_CHECK_INTERVAL_MS, env, platform,
} = {}) {
  const state = readAccountWindows({ home });
  if (!force && automatic && state.lastAutomaticCheckAt > 0 && now >= state.lastAutomaticCheckAt && now - state.lastAutomaticCheckAt < minIntervalMs) {
    return { checked: false, skipped: 'interval', current: accountAt(now, state), state };
  }
  const observed = await readAgyLoginStatus({ home, env, platform });
  const nextHash = normalizeSha256Hex(observed.emailHash) || null;
  const windows = state.windows.map((w) => ({ ...w }));
  const current = windows.length ? windows[windows.length - 1] : null;
  const same = current && current.emailHash === nextHash && current.status === observed.status;
  if (!same) {
    if (current && !current.to) current.to = now;
    windows.push({
      from: now,
      to: null,
      emailHash: nextHash,
      maskedEmail: observed.maskedEmail || '',
      status: observed.status,
      source: 'agy-login-status',
    });
  }
  const next = {
    version: 1,
    lastCheckedAt: now,
    lastAutomaticCheckAt: automatic ? now : state.lastAutomaticCheckAt,
    checks: [...state.checks, {
      checkedAt: now,
      emailHash: nextHash,
      maskedEmail: observed.maskedEmail || '',
      status: observed.status,
      source: 'agy-login-status',
    }],
    windows,
  };
  writeState(home, next);
  return { checked: true, current: accountAt(now, next), state: next, observed };
}

export function attributeTimestamp(timestamp, {
  state,
  expectedEmailHash = '',
  familyStartAt = 0,
} = {}) {
  const t = Number(timestamp);
  const start = Number(familyStartAt) > 0 ? Number(familyStartAt) : 0;
  const expected = normalizeSha256Hex(expectedEmailHash);
  if (!Number.isFinite(t) || (start && t < start)) return { decision: 'before-start', emailHash: null, provenance: 'ignored' };
  const window = accountAt(t, state);
  if (window) {
    if (window.status !== 'observed' || !window.emailHash) return { decision: 'unknown', emailHash: null, provenance: 'observed' };
    if (expected && window.emailHash !== expected) return { decision: 'personal', emailHash: window.emailHash, provenance: 'observed', window };
    return { decision: 'member', emailHash: window.emailHash, provenance: 'observed', window };
  }
  const firstCheck = Array.isArray(state?.checks) && state.checks.length ? Number(state.checks[0].checkedAt) : 0;
  if (start && (!firstCheck || t < firstCheck) && expected) {
    return { decision: 'member', emailHash: expected, provenance: 'estimated-before-first-check' };
  }
  return { decision: 'unknown', emailHash: null, provenance: 'unobserved' };
}
