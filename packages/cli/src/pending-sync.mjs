// Shared local locks and error reporting. Stop saves usage to the member's
// pending-buckets.json. Only a later eligible Stop or the CLI can upload it.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { readJsonSafe, writeJsonAtomic } from '../../core/src/fs-json.mjs';
import { loadSqliteSync } from '../../core/src/quiet-sqlite-warning.mjs';
import { withSqliteFileLock } from '../../core/src/quota.mjs';

const resolveStateDir = (home, stateDir = '') => stateDir || join(home, '.config', 'agy-family');

export function hasHttpProxyEnv(env = process.env) {
  if (!env || typeof env !== 'object') return false;
  return [env.HTTPS_PROXY, env.https_proxy, env.HTTP_PROXY, env.http_proxy].some(
    (v) => typeof v === 'string' && v.trim() !== '',
  );
}

export function supportsNodeUseEnvProxy() {
  return Boolean(process.allowedNodeEnvironmentFlags?.has?.('--use-env-proxy'));
}

function lastSyncErrorPath(home, stateDir = '') {
  return join(resolveStateDir(home, stateDir), 'last-sync-error.json');
}

function sanitizeSyncErrorMessage(raw) {
  return String(raw || '')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:agf|adm|agt|ags)_[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

export function recordLastSyncError({ home = homedir(), stateDir = '', error = '', code = '', now = Date.now() } = {}) {
  const message = sanitizeSyncErrorMessage(error);
  if (!message) return;
  try {
    writeJsonAtomic(
      lastSyncErrorPath(home, stateDir),
      {
        message,
        ...(code ? { code: String(code).slice(0, 48) } : {}),
        at: now,
      },
      { mode: 0o600, pretty: false },
    );
  } catch {
    // Non-fatal on read-only filesystem.
  }
}

export function clearLastSyncError({ home = homedir(), stateDir = '' } = {}) {
  try {
    const fp = lastSyncErrorPath(home, stateDir);
    if (existsSync(fp)) rmSync(fp, { force: true });
  } catch {
    // Non-fatal.
  }
}

export function readLastSyncError({ home = homedir(), stateDir = '' } = {}) {
  const data = readJsonSafe(lastSyncErrorPath(home, stateDir));
  if (!data || typeof data !== 'object' || !data.message) return null;
  return {
    message: sanitizeSyncErrorMessage(data.message),
    code: typeof data.code === 'string' ? data.code : '',
    at: Number(data.at) || 0,
  };
}

export function inspectPendingSyncQueue({ home = homedir(), stateDir = '' } = {}) {
  const saved = readJsonSafe(join(resolveStateDir(home, stateDir), 'pending-buckets.json'));
  return Array.isArray(saved?.buckets) && saved.buckets.length
    ? { queued: true, pendingBuckets: saved.buckets.length } : null;
}

export function pendingScope(cfg) {
  if (!cfg?.url || !cfg.token) return null;
  return cfg.syncScope || createHash('sha256').update(JSON.stringify([cfg.url.replace(/\/+$/, ''), cfg.token])).digest('hex');
}

// Manual sync, watch and local snapshots share the same checkpoints.
// SQLite releases this separate writer lock automatically if the uploader exits.
export async function withClientSyncLock(home, run, { stateDir = '', skipIfBusy = false } = {}) {
  const { DatabaseSync } = loadSqliteSync();
  const dir = resolveStateDir(home, stateDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, 'upload-lock.db');
  const db = new DatabaseSync(path);
  try { chmodSync(path, 0o600); } catch {}
  try {
    for (;;) {
      try {
        db.exec('BEGIN IMMEDIATE');
        break;
      } catch (err) {
        if (err.errcode !== 5) throw err;
        if (skipIfBusy) return null;
        await sleep(150);
      }
    }
    return await run();
  } finally {
    db.close();
  }
}

// Cross-process mutex serializing read-modify-write mutations on ~/.config/agy-family/
// so parallel multi-group workers and foreground join/leave never clobber each other.
export function withClientConfigLock(home = homedir(), run) {
  return withSqliteFileLock(join(home, '.config', 'agy-family', 'client-config.lock.db'), run);
}
