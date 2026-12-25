// Local subscription quota cache and family-manager bindings.
// The only AGY quota command is implemented in official-quota.mjs. This module
// never reads credentials, settings, hooks, status lines, or Cloud Code APIs.

import { accessSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { normalizeSha256Hex, maskEmailHint } from './account.mjs';
import { readJsonSafe, writeJsonAtomic } from './fs-json.mjs';
import { normalizeBaseUrl, sameBoardUrl } from './invite.mjs';
import { isSqliteBusyError, renameFileAtomic, withSqliteFileLock } from './quiet-sqlite-warning.mjs';
import { normalizeQuotaSource, QUOTA_WINDOWS } from './quota-windows.mjs';
export { isSqliteBusyError, renameFileAtomic, withSqliteFileLock };

const EPOCH_SENTINEL_MS = 86_400_000;
const RESET_TOLERANCE_MS = 5_000;
const EARLY_RESET_GRACE_MS = 5 * 60 * 1000;
const MAX_CACHE_AGE_MS = 6 * 60 * 60 * 1000;

export function normalizePlanTier(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const up = s.toUpperCase();
  if (up === 'ULTRA' || up.includes('ULTRA')) return 'Google AI Ultra';
  if (up === 'PRO' || up.includes('PRO')) return 'Google AI Pro';
  if (up === 'FREE') return 'Free';
  return s.slice(0, 40);
}

export function masterConfigPath(home = homedir()) {
  return join(home, '.config', 'agy-family', 'master.json');
}

export function localQuotaCachePath(home = homedir()) {
  return join(home, '.config', 'agy-family', 'quota-cache.json');
}

export function withQuotaCacheLock(home = homedir(), run, opts) {
  const parent = join(home, '.config', 'agy-family');
  const file = join(parent, 'quota-cache.lock.db');
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('Unsafe quota cache lock.');
  return withSqliteFileLock(file, run, opts);
}

function readSavedHostCount(home = homedir()) {
  const dir = join(home, '.config', 'agy-family');
  const reg = readJsonSafe(join(dir, 'hosts.json'));
  if (reg && typeof reg === 'object' && Array.isArray(reg.hosts)) {
    return reg.hosts.filter((h) => h && typeof h === 'object').length;
  }
  const legacy = readJsonSafe(join(dir, 'host.json'));
  return legacy && typeof legacy === 'object' && (legacy.url || legacy.workerName) ? 1 : 0;
}

function safeNormalizeBoardUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    return normalizeBaseUrl(rawUrl);
  } catch {
    return '';
  }
}

function normalizeMasterBinding(raw, { defaultUnscopedOrigin = undefined } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const emailHash = normalizeSha256Hex(raw.emailHash || '');
  const emailAddress = raw.emailAddress ? String(raw.emailAddress).trim().toLowerCase() : '';
  const maskedEmail = String(raw.maskedEmail || (emailAddress ? maskEmailHint(emailAddress) : '') || '').trim();
  const planTier = raw.planTier ? String(raw.planTier).trim() : '';
  const hasExplicitUrlProp = Object.prototype.hasOwnProperty.call(raw, 'url') && raw.url !== undefined && raw.url !== null;
  if (hasExplicitUrlProp && (typeof raw.url !== 'string' || !raw.url.trim())) return null;
  const rawUrlTrimmed = hasExplicitUrlProp ? raw.url.trim() : '';
  const url = safeNormalizeBoardUrl(rawUrlTrimmed);
  // Never silently strip a non-empty unnormalizable URL into an unscoped binding.
  if (rawUrlTrimmed && !url) return null;
  const hostId = String(raw.hostId || '').trim();
  if (!emailHash && !url && !emailAddress && raw.maskedEmail === undefined && raw.emailHash === undefined) {
    return null;
  }
  const boundAtNum = Number(raw.boundAt);
  const ambiguous = !url && Boolean(raw.ambiguous);
  const rawOrigin = raw.unscopedOrigin || defaultUnscopedOrigin;
  const unscopedOrigin =
    !url && !ambiguous && (rawOrigin === 'no-host' || rawOrigin === 'no-host-verified' || rawOrigin === 'legacy')
      ? rawOrigin
      : undefined;
  return {
    ...(url ? { url } : {}),
    ...(hostId ? { hostId } : {}),
    emailHash,
    ...(emailAddress ? { emailAddress } : {}),
    maskedEmail,
    ...(planTier ? { planTier } : {}),
    ...(ambiguous ? { ambiguous: true } : {}),
    ...(unscopedOrigin ? { unscopedOrigin } : {}),
    ...(Number.isFinite(boundAtNum) && boundAtNum > 0 ? { boundAt: Math.floor(boundAtNum) } : {}),
  };
}

export function readMasterRegistry({ home = homedir() } = {}) {
  const raw = readJsonSafe(masterConfigPath(home));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { version: 2, activeKey: '', installedStop: false, bindings: [], isLegacyV1: false, exists: false };
  }
  if (Array.isArray(raw.bindings)) {
    const bindings = [];
    const seenUrls = new Set();
    const seenUnscopedHashes = new Set();
    for (const item of raw.bindings) {
      const norm = normalizeMasterBinding(item);
      if (!norm) continue;
      if (norm.url) {
        if (seenUrls.has(norm.url)) continue;
        seenUrls.add(norm.url);
      } else {
        const key = `${norm.ambiguous ? 'a' : 'u'}:${norm.emailHash}`;
        if (seenUnscopedHashes.has(key)) continue;
        seenUnscopedHashes.add(key);
      }
      bindings.push(norm);
    }
    return {
      version: 2,
      activeKey: safeNormalizeBoardUrl(raw.activeKey || ''),
      installedStop: Boolean(raw.installedStop),
      bindings,
      isLegacyV1: false,
      exists: true,
    };
  }
  const single = normalizeMasterBinding(raw, { defaultUnscopedOrigin: raw.url ? undefined : 'legacy' });
  return {
    version: 2,
    activeKey: single?.url || '',
    installedStop: Boolean(raw.installedStop),
    bindings: single ? [single] : [],
    isLegacyV1: true,
    exists: true,
  };
}

export function writeMasterRegistry(registry, { home = homedir() } = {}) {
  const fp = masterConfigPath(home);
  const list = Array.isArray(registry?.bindings)
    ? registry.bindings.map((b) => normalizeMasterBinding(b)).filter(Boolean)
    : [];
  if (list.length === 0) {
    if (existsSync(fp)) rmSync(fp, { force: true });
    return null;
  }
  const activeKey = safeNormalizeBoardUrl(registry?.activeKey || '');
  let mirror = null;
  if (activeKey) {
    mirror = list.find((b) => b.url && sameBoardUrl(b.url, activeKey) && !b.ambiguous) || null;
  } else if (list.length === 1 && !list[0].url && !list[0].ambiguous) {
    // Only mirror an unscoped (0-host) binding when no active host URL exists.
    // Never auto-promote a pinned board's binding when the active host is unbound.
    mirror = list[0];
  }
  const out = {
    ...(mirror ? { ...mirror } : {}),
    version: 2,
    ...(activeKey ? { activeKey } : {}),
    ...(registry?.installedStop ? { installedStop: true } : {}),
    bindings: list,
  };
  writeJsonAtomic(fp, out, 0o600);
  return out;
}

export function listMasterConfigs({ home = homedir() } = {}) {
  return readMasterRegistry({ home }).bindings;
}

export function readMasterConfig({ home = homedir(), url = '' } = {}) {
  const reg = readMasterRegistry({ home });
  if (reg.bindings.length === 0) return null;
  if (url) {
    const norm = safeNormalizeBoardUrl(url);
    if (!norm) return null;
    return reg.bindings.find((b) => b.url && sameBoardUrl(b.url, norm)) || null;
  }
  if (reg.activeKey) {
    return reg.bindings.find((b) => b.url && sameBoardUrl(b.url, reg.activeKey) && !b.ambiguous) || null;
  }
  if (reg.bindings.length === 1 && !reg.bindings[0].url && !reg.bindings[0].ambiguous) {
    return reg.bindings[0];
  }
  return null;
}

export function resolveMasterConfigForBoard({
  home = homedir(),
  url = '',
  hosts = undefined,
  hostCount = 0,
  soleHostUrl = '',
  masterReg = null,
} = {}) {
  const reg = masterReg || readMasterRegistry({ home });
  if (reg.bindings.length === 0) return { binding: null, status: 'unbound' };
  const rawUrlTrimmed = String(url || '').trim();
  const norm = rawUrlTrimmed ? safeNormalizeBoardUrl(rawUrlTrimmed) : '';
  // Never treat a non-empty invalid URL as "no URL provided" (which could hit implicit-single).
  if (rawUrlTrimmed && !norm) return { binding: null, status: 'unbound' };
  if (norm) {
    const exact = reg.bindings.find((b) => b.url && sameBoardUrl(b.url, norm));
    if (exact) return { binding: exact, status: 'pinned' };
  }
  const effectiveCount = Array.isArray(hosts) ? hosts.length : hostCount;
  const effectiveSoleUrl = safeNormalizeBoardUrl(
    soleHostUrl || (Array.isArray(hosts) && hosts.length === 1 ? hosts[0]?.url || '' : ''),
  );
  const unscoped = reg.bindings.filter((b) => !b.url);
  const amb = unscoped.find((b) => b.ambiguous);
  if (amb) return { binding: null, status: 'ambiguous-legacy', ambiguousBinding: amb };
  const pending = unscoped.find((b) => !b.ambiguous);
  if (pending) {
    const otherPinned = reg.bindings.some((b) => b.url && (!norm || !sameBoardUrl(b.url, norm)));
    if (effectiveCount === 0 && !norm && !otherPinned) {
      return { binding: pending, status: 'implicit-single', needsPin: false };
    }
    if (effectiveCount === 1 && !otherPinned) {
      const canImplicitSingle =
        reg.isLegacyV1 || pending.unscopedOrigin === 'legacy' || pending.unscopedOrigin === 'no-host-verified';
      if (canImplicitSingle) {
        if (!norm || (effectiveSoleUrl && sameBoardUrl(norm, effectiveSoleUrl))) {
          return { binding: pending, status: 'implicit-single', needsPin: Boolean(norm) };
        }
        return { binding: null, status: 'unbound' };
      }
      // Unconfirmed preview v2 `no-host` entries cannot be distinguished structurally from
      // invalid preview-version records; require explicit confirmation via bind/unlink.
      return { binding: null, status: 'ambiguous-legacy', ambiguousBinding: pending };
    }
    if (effectiveCount >= 2 || otherPinned) {
      return { binding: null, status: 'ambiguous-legacy', ambiguousBinding: pending };
    }
  }
  return { binding: null, status: 'unbound' };
}

function getSoleHost(hosts) {
  if (!Array.isArray(hosts) || hosts.length !== 1) return null;
  const sole = hosts[0];
  const url = safeNormalizeBoardUrl(sole?.url || '');
  return url ? { id: sole?.id || '', url } : null;
}

export function resolveEffectiveMasterBindings({ home = homedir(), hosts = undefined, masterReg = null } = {}) {
  const reg = masterReg || readMasterRegistry({ home });
  const sole = getSoleHost(hosts);
  if (!sole || reg.bindings.length === 0) return reg.bindings;
  const resolved = resolveMasterConfigForBoard({ home, url: sole.url, hosts, masterReg: reg });
  if (resolved.status !== 'implicit-single' || !resolved.binding) return reg.bindings;
  return reg.bindings.map((b) => {
    if (b === resolved.binding) {
      const pinned = { ...b, url: sole.url, ...(sole.id ? { hostId: sole.id } : {}) };
      delete pinned.unscopedOrigin;
      return pinned;
    }
    return b;
  });
}

function freezeBinding(binding) {
  const frozen = { ...binding, ambiguous: true };
  delete frozen.unscopedOrigin;
  return frozen;
}

export function freezeLegacyMasterIfAmbiguous({ home = homedir(), hostCount = 0 } = {}) {
  if (hostCount < 2) return false;
  const reg = readMasterRegistry({ home });
  if (!reg.exists || reg.bindings.length === 0) return false;
  let changed = false;
  const nextBindings = reg.bindings.map((b) => {
    if (!b.url && !b.ambiguous) {
      changed = true;
      return freezeBinding(b);
    }
    return b;
  });
  if (!changed) return false;
  writeMasterRegistry({ ...reg, bindings: nextBindings }, { home });
  return true;
}

export function syncMasterActiveMirror({ home = homedir(), url = '', hostCount = 0 } = {}) {
  const reg = readMasterRegistry({ home });
  if (!reg.exists || reg.bindings.length === 0) return false;
  const nextActiveKey = safeNormalizeBoardUrl(url || '');
  let changed = false;
  const nextBindings = reg.bindings.map((b) => {
    if (hostCount >= 2 && !b.url && !b.ambiguous) {
      changed = true;
      return freezeBinding(b);
    }
    return b;
  });
  if (!changed && (reg.isLegacyV1 || reg.activeKey === nextActiveKey)) return false;
  writeMasterRegistry({ ...reg, activeKey: nextActiveKey, bindings: nextBindings }, { home });
  return true;
}

export function reconcileMasterBeforeHostAdd({
  home = homedir(),
  existingHosts = [],
  newUrl = '',
  replacedUrl = '',
} = {}) {
  const reg = readMasterRegistry({ home });
  if (!reg.exists || reg.bindings.length === 0) return { changed: false };
  const normNew = safeNormalizeBoardUrl(newUrl || '');
  const normReplaced = safeNormalizeBoardUrl(replacedUrl || '');
  const prevCount = Array.isArray(existingHosts) ? existingHosts.length : 0;

  let removed = null;
  let pinned = null;
  let pinnedHost = null;
  let markedAmbiguous = null;
  let changed = false;

  const isExistingSameUrl = Boolean(normNew && existingHosts.some((h) => sameBoardUrl(h?.url, normNew)));
  const isReplacingUrl = Boolean(normReplaced && normNew && !sameBoardUrl(normReplaced, normNew));
  const nextBindings = [];

  for (const b of reg.bindings) {
    if (isReplacingUrl && b.url && sameBoardUrl(b.url, normReplaced)) {
      removed = b;
      changed = true;
      continue;
    }
    if (!b.url && !b.ambiguous) {
      if (isReplacingUrl) {
        if (prevCount <= 1 && !isMasterBindingAmbiguous(b, prevCount)) {
          removed = b;
          changed = true;
          continue;
        }
        const frozen = freezeBinding(b);
        nextBindings.push(frozen);
        markedAmbiguous = frozen;
        changed = true;
        continue;
      }
      if (!isExistingSameUrl && prevCount === 1) {
        const sole = existingHosts[0];
        const soleUrl = safeNormalizeBoardUrl(sole?.url || '');
        if ((reg.isLegacyV1 || b.unscopedOrigin === 'legacy') && soleUrl) {
          const updated = { ...b, url: soleUrl, ...(sole?.id ? { hostId: sole.id } : {}) };
          delete updated.unscopedOrigin;
          nextBindings.push(updated);
          pinned = updated;
          pinnedHost = sole;
          changed = true;
          continue;
        }
        const frozen = freezeBinding(b);
        nextBindings.push(frozen);
        markedAmbiguous = frozen;
        changed = true;
        continue;
      }
      if (prevCount >= 2) {
        const frozen = freezeBinding(b);
        nextBindings.push(frozen);
        markedAmbiguous = frozen;
        changed = true;
        continue;
      }
    }
    nextBindings.push(b);
  }

  if (changed) {
    const nextActiveKey = normNew || reg.activeKey;
    writeMasterRegistry({ ...reg, activeKey: nextActiveKey, bindings: nextBindings }, { home });
  }
  return { changed, removed, pinned, pinnedHost, markedAmbiguous, remainingBindings: nextBindings, hadInstalledStop: reg.installedStop };
}

export function reconcileMasterBeforeHostRemove({
  home = homedir(),
  existingHosts = [],
  removedUrl = '',
  nextActiveUrl = '',
} = {}) {
  const reg = readMasterRegistry({ home });
  if (!reg.exists || reg.bindings.length === 0) {
    return { changed: false, removed: null, markedAmbiguous: null, remainingBindings: [], hadInstalledStop: false };
  }
  const normRemoved = safeNormalizeBoardUrl(removedUrl || '');
  const prevCount = Array.isArray(existingHosts) ? existingHosts.length : 0;
  let removed = null;
  let markedAmbiguous = null;
  let changed = false;
  const nextBindings = [];

  for (const b of reg.bindings) {
    if (b.url && normRemoved && sameBoardUrl(b.url, normRemoved)) {
      removed = b;
      changed = true;
      continue;
    }
    if (!b.url && !b.ambiguous) {
      if (prevCount >= 2 || isMasterBindingAmbiguous(b, prevCount)) {
        const frozen = freezeBinding(b);
        nextBindings.push(frozen);
        markedAmbiguous = frozen;
        changed = true;
        continue;
      }
      removed = b;
      changed = true;
      continue;
    }
    nextBindings.push(b);
  }

  const nextActiveKey = safeNormalizeBoardUrl(nextActiveUrl || '');
  if (changed || (!reg.isLegacyV1 && reg.activeKey !== nextActiveKey)) {
    writeMasterRegistry({ ...reg, activeKey: nextActiveKey, bindings: nextBindings }, { home });
    changed = true;
  }
  return { changed, removed, markedAmbiguous, remainingBindings: nextBindings, hadInstalledStop: reg.installedStop };
}

export function upsertMasterConfig(
  entry,
  { home = homedir(), force = false, activeUrl = undefined, installedStop = undefined, hostCount = 0, hosts = undefined } = {},
) {
  const reg = readMasterRegistry({ home });
  const effectiveCount = Array.isArray(hosts) ? hosts.length : hostCount;
  if (String(entry?.url || '').trim()) {
    normalizeBaseUrl(entry.url);
  }
  const norm = normalizeMasterBinding(entry, {
    defaultUnscopedOrigin: entry?.url ? undefined : effectiveCount === 0 ? 'no-host-verified' : 'no-host',
  });
  if (!norm?.emailHash) throw new Error('Specify a valid master email or run "agy-family account check".');

  let movedFrom = null;
  const baseBindings = resolveEffectiveMasterBindings({ home, hosts, masterReg: reg }).map((b) => {
    if (effectiveCount >= 2 && !b.url && !b.ambiguous && normalizeSha256Hex(b.emailHash) !== norm.emailHash) {
      return freezeBinding(b);
    }
    return b;
  });

  let nextBindings;
  if (norm.url) {
    const conflict = baseBindings.find(
      (b) => b.url && !sameBoardUrl(b.url, norm.url) && normalizeSha256Hex(b.emailHash) === norm.emailHash,
    );
    if (conflict && !force) {
      const err = new Error(
        `Master account ${norm.maskedEmail || `#${norm.emailHash.slice(0, 6)}`} is already bound to "${conflict.hostId || conflict.url}" (${conflict.url}). Pass --force to move it.`,
      );
      err.code = 'MASTER_BINDING_CONFLICT';
      err.conflict = conflict;
      throw err;
    }
    movedFrom = conflict || null;
    nextBindings = baseBindings.filter((b) => {
      if (b.url && sameBoardUrl(b.url, norm.url)) return false;
      if (conflict && b.url && sameBoardUrl(b.url, conflict.url)) return false;
      if (!b.url && normalizeSha256Hex(b.emailHash) === norm.emailHash) return false;
      if (!b.url && !b.ambiguous && effectiveCount === 0) return false;
      return true;
    });
    nextBindings.push(norm);
  } else {
    nextBindings = baseBindings.filter((b) => {
      if (!b.url && !b.ambiguous) return false;
      if (!b.url && normalizeSha256Hex(b.emailHash) === norm.emailHash) return false;
      return true;
    });
    nextBindings.push(norm);
  }

  const keptSet = new Set(nextBindings);
  const replacedHashes = [
    ...new Set(
      baseBindings
        .filter((b) => !keptSet.has(b))
        .map((b) => normalizeSha256Hex(b?.emailHash || ''))
        .filter((h) => h && h !== norm.emailHash),
    ),
  ];

  const nextActiveKey = activeUrl !== undefined ? safeNormalizeBoardUrl(activeUrl) : reg.activeKey;
  const nextInstalledStop = installedStop !== undefined ? Boolean(installedStop) : reg.installedStop;
  const saved = writeMasterRegistry(
    { ...reg, activeKey: nextActiveKey, installedStop: nextInstalledStop, bindings: nextBindings },
    { home },
  );
  return { saved, binding: norm, movedFrom, replacedHashes, filePath: masterConfigPath(home) };
}

export function updateMasterBindingHostId({ home = homedir(), url = '', hostId = '' } = {}) {
  const normUrl = safeNormalizeBoardUrl(url || '');
  const cleanId = String(hostId || '').trim();
  if (!normUrl || !cleanId) return false;
  const reg = readMasterRegistry({ home });
  if (!reg.exists || reg.bindings.length === 0) return false;
  let changed = false;
  const nextBindings = reg.bindings.map((b) => {
    if (b.url && sameBoardUrl(b.url, normUrl) && b.hostId !== cleanId) {
      changed = true;
      return { ...b, hostId: cleanId };
    }
    return b;
  });
  if (!changed) return false;
  writeMasterRegistry({ ...reg, bindings: nextBindings }, { home });
  return true;
}

export function isMasterBindingAmbiguous(binding, hostCount = 0) {
  if (!binding) return false;
  if (binding.ambiguous) return true;
  if (binding.url) return false;
  const count = Number(hostCount) || 0;
  return count >= 2 || (count >= 1 && binding.unscopedOrigin !== 'legacy' && binding.unscopedOrigin !== 'no-host-verified');
}

export function formatMasterBindingLabel(binding, allBindings = []) {
  if (!binding) return '';
  const hash = normalizeSha256Hex(binding.emailHash || '');
  const base = binding.maskedEmail || (binding.emailAddress ? maskEmailHint(binding.emailAddress) : '') || (hash ? `#${hash.slice(0, 6)}` : 'hash only');
  if (hash && binding.maskedEmail && Array.isArray(allBindings)) {
    const dup = allBindings.some(
      (b) => b && b.maskedEmail === binding.maskedEmail && normalizeSha256Hex(b.emailHash || '') !== hash,
    );
    if (dup) return `${base} (#${hash.slice(0, 6)})`;
  }
  return base;
}

export function pruneQuotaCacheAccounts({ home = homedir(), emailHashes = [] } = {}) {
  const drop = new Set(emailHashes.map((h) => normalizeSha256Hex(h)).filter(Boolean));
  if (drop.size === 0) return false;
  return withQuotaCacheLock(home, () => {
    const qFp = localQuotaCachePath(home);
    const raw = readJsonSafe(qFp);
    if (!raw || typeof raw !== 'object' || !raw.accounts || typeof raw.accounts !== 'object') return false;
    let changed = false;
    const nextAccounts = { ...raw.accounts };
    for (const h of drop) {
      if (Object.prototype.hasOwnProperty.call(nextAccounts, h)) {
        delete nextAccounts[h];
        changed = true;
      }
    }
    if (!changed) return false;
    const remainingKeys = Object.keys(nextAccounts);
    if (remainingKeys.length === 0) {
      rmSync(qFp, { force: true });
      return true;
    }
    const nextLast = drop.has(normalizeSha256Hex(raw.lastAccountKey || '')) ? remainingKeys[0] : raw.lastAccountKey;
    writeLocalQuotaCache({ ...raw, lastAccountKey: nextLast, accounts: nextAccounts }, { home });
    return true;
  });
}

export function writeMasterConfig(data, { home = homedir() } = {}) {
  const fp = masterConfigPath(home);
  writeJsonAtomic(fp, data, 0o600);
  return fp;
}

export function removeMasterConfig({
  home = homedir(),
  url = '',
  legacy = false,
  implicit = false,
  all = false,
  keepQuotaCache = false,
  activeUrl = undefined,
} = {}) {
  const fp = masterConfigPath(home);
  if (all || (!url && !legacy && !implicit)) {
    const hadCfg = existsSync(fp);
    if (hadCfg) rmSync(fp, { force: true });
    if (!keepQuotaCache) {
      withQuotaCacheLock(home, () => {
        const qFp = localQuotaCachePath(home);
        if (existsSync(qFp)) rmSync(qFp, { force: true });
      });
    }
    return hadCfg;
  }
  const reg = readMasterRegistry({ home });
  if (!reg.exists || reg.bindings.length === 0) return false;
  const norm = safeNormalizeBoardUrl(url || '');
  const kept = reg.bindings.filter((b) => {
    if (legacy) return Boolean(b.url);
    if (implicit) return Boolean(b.url) || Boolean(b.ambiguous);
    return !(b.url && norm && sameBoardUrl(b.url, norm));
  });
  if (kept.length === reg.bindings.length) return false;
  const nextActiveKey =
    kept.length === 0 ? '' : activeUrl !== undefined ? safeNormalizeBoardUrl(activeUrl) : reg.activeKey;
  writeMasterRegistry({ ...reg, activeKey: nextActiveKey, bindings: kept }, { home });
  return true;
}


export function readLocalQuotaCache({ home = homedir() } = {}) {
  const raw = readJsonSafe(localQuotaCachePath(home));
  return raw && typeof raw === 'object' ? raw : null;
}

export function writeLocalQuotaCache(cacheObj, { home = homedir() } = {}) {
  const fp = localQuotaCachePath(home);
  writeJsonAtomic(fp, cacheObj, 0o600);
  return fp;
}

function normalizeBucketEntry(raw, observedAt, defaultSource = '') {
  if (!raw || typeof raw !== 'object' || raw.disabled) return null;
  const fraction = raw.remaining_fraction ?? raw.remainingFraction;
  const value = fraction ?? raw.remaining;
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const f = Number(value);
  if (!Number.isFinite(f) || f < 0 || f > (fraction == null ? 100 : 1)) return null;
  // Keep the JSON fraction intact until the final percentage is displayed.
  const remainingFraction = f > 1 ? f / 100 : f;
  const rawReset = raw.reset_ts ?? raw.resetAt ?? raw.reset_time ?? raw.resetTime ?? null;
  let resetTime = null;
  let resetTs = null;
  if (rawReset !== null && rawReset !== undefined && rawReset !== '') {
    const ms = typeof rawReset === 'number' ? rawReset : Date.parse(String(rawReset));
    if (Number.isFinite(ms) && ms > EPOCH_SENTINEL_MS && ms <= 8.64e15) {
      resetTs = Math.round(ms);
      resetTime = new Date(resetTs).toISOString();
    }
  }
  return {
    remainingFraction,
    ...(resetTime ? { resetTime } : {}),
    ...(resetTs ? { resetTs } : {}),
    observedAt: Math.min(Number(raw.observedAt) || observedAt, observedAt),
    source: normalizeQuotaSource(raw.source || defaultSource),
  };
}

function pickFresherQuotaBucket(incoming, cached, now) {
  if (cached && cached.observedAt > now) cached = null;
  if (!incoming) {
    if (!cached) return null;
    if (now - (Number(cached.observedAt) || 0) > MAX_CACHE_AGE_MS) return null;
    // Never preserve an expired cached bucket when a fresh payload omits it (prevents 6h unthrottled polling loops).
    if (cached.resetTs && cached.resetTs <= now) return null;
    return cached;
  }
  if (!cached) return incoming;
  if (cached.observedAt > incoming.observedAt && cached.observedAt <= now) return cached;
  if (now - (Number(cached.observedAt) || 0) > MAX_CACHE_AGE_MS) return incoming;
  const inTs = incoming.resetTs || null;
  const caTs = cached.resetTs || null;
  if (inTs && caTs) {
    if (caTs > inTs + RESET_TOLERANCE_MS) return cached;
    if (inTs > caTs + RESET_TOLERANCE_MS || incoming.observedAt > cached.observedAt) return incoming;
    return cached.remainingFraction < incoming.remainingFraction - 1e-6 ? cached : incoming;
  }
  if (!inTs && caTs && caTs > now && incoming.remainingFraction >= 0.999 && cached.remainingFraction < 0.999) {
    // Allow genuine early resets (incoming >5 min newer than cached) while still blocking short propagation races.
    const cachedObs = Number(cached.observedAt) || 0;
    const incomingObs = Number(incoming.observedAt) || now;
    if (incomingObs - cachedObs <= EARLY_RESET_GRACE_MS) {
      return cached;
    }
  }
  return incoming;
}

// The CLI may return only one pool. Keep other unexpired readings for this
// account with their own observation times, never with the new timestamp.
export function mergeUsageBuckets(incoming, previous, now, { observedAt = now, textFallback = false } = {}) {
  const merged = {};
  const previousAt = Number(previous?.observedAt || previous?.updatedAt);
  for (const { id } of QUOTA_WINDOWS) {
    const next = normalizeBucketEntry(incoming?.[id], observedAt, 'agy-usage');
    const cached = previous?.source === 'agy-usage' && previousAt > 0
      ? normalizeBucketEntry(previous.buckets?.[id], previousAt, 'agy-usage') : null;
    // The text table truncates resets to minutes. Keep the exact JSON reset
    // for that minute so a lower balance isn't rejected as an older cycle.
    if (textFallback && next?.resetTs && cached?.resetTs && next.resetTs === Math.floor(cached.resetTs / 60_000) * 60_000) {
      next.resetTs = cached.resetTs;
      next.resetTime = cached.resetTime;
    }
    const bucket = pickFresherQuotaBucket(next, cached, now);
    if (bucket) merged[id] = bucket;
  }
  return merged;
}

function normalizeBucketsForOutput(rawBuckets, observedAt, now, source) {
  if (!rawBuckets || typeof rawBuckets !== 'object') return null;
  const out = {};
  for (const { id: key } of QUOTA_WINDOWS) {
    const b = normalizeBucketEntry(rawBuckets[key], observedAt, source);
    if (b && b.observedAt <= now && now - b.observedAt <= MAX_CACHE_AGE_MS) {
      out[key] = {
        remainingFraction: b.remainingFraction,
        ...(b.resetTime ? { resetTime: b.resetTime } : {}),
        observedAt: b.observedAt,
        source: b.source,
      };
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function extractLocalSubscriptionQuota({
  home = homedir(),
  masterConfig = undefined,
  expectedEmailHash = '',
  now = Date.now(),
} = {}) {
  const cleanExpectedPre = normalizeSha256Hex(expectedEmailHash);
  let mCfg;
  if (masterConfig !== undefined) {
    mCfg = masterConfig;
  } else {
    const hostCount = readSavedHostCount(home);
    const allMasters = listMasterConfigs({ home }).filter((b) => !isMasterBindingAmbiguous(b, hostCount));
    if (cleanExpectedPre) {
      mCfg = allMasters.find((b) => normalizeSha256Hex(b.emailHash || '') === cleanExpectedPre) || null;
    } else if (allMasters.length === 1) {
      mCfg = allMasters[0];
    } else {
      mCfg = null;
    }
  }
  const rawCache = readLocalQuotaCache({ home });
  const cache = rawCache && typeof rawCache === 'object' ? rawCache : null;

  const pickSlot = (key) => {
    if (!key || !cache?.accounts || typeof cache.accounts !== 'object') return null;
    const slot = cache.accounts[key];
    return slot && typeof slot === 'object' ? slot : null;
  };

  let slot = null;
  let isMasterExplicit = false;

  const mHash = normalizeSha256Hex(mCfg?.emailHash || '');
  const cleanExpected = normalizeSha256Hex(expectedEmailHash);
  // Only allow master.json to satisfy this board when either no expectedEmailHash is set
  // or master.json's bound account explicitly matches expectedEmailHash. Prevents leaking another
  // account's quota/email to an unrelated family board when master.json has an empty emailHash!
  const masterAppliesToBoard = Boolean(mCfg && (!cleanExpected || (mHash && mHash === cleanExpected)));
  // Priority 1: Explicitly bound Master Account (when applicable to this board)
  if (masterAppliesToBoard && cache) {
    slot = (mHash && pickSlot(mHash)) || (!mHash && pickSlot(cache.lastAccountKey)) || (!mHash && pickSlot('default')) || null;
    if (slot) isMasterExplicit = true;
  }

  // Priority 2: Expected family member emailHash
  if (!slot && cleanExpected && cache) {
    slot = pickSlot(cleanExpected);
  }

  // Priority 3: Unbound single-account fallback (legacy flat cache or lastAccountKey when no email hash bound)
  if (!slot && !cleanExpected && !mHash && cache) {
    if (cache.buckets && typeof cache.buckets === 'object') {
      slot = cache;
    } else {
      slot = pickSlot(cache.lastAccountKey) || pickSlot('default');
    }
  }

  if (!slot) return null;
  const obs = Number(slot.observedAt || slot.updatedAt);
  if (!obs || obs > now || now - obs > MAX_CACHE_AGE_MS) return null;
  const buckets = normalizeBucketsForOutput(slot.buckets, obs, now, slot.source);
  if (!buckets) return null;

  const resolvedEmailHash = normalizeSha256Hex(slot.emailHash || (isMasterExplicit ? mHash : '') || cleanExpected || '');
  if (cleanExpected && resolvedEmailHash && resolvedEmailHash !== cleanExpected) {
    return null;
  }
  return {
    emailHash: resolvedEmailHash,
    planTier: normalizePlanTier(slot.planTier || slot.tier || (isMasterExplicit ? mCfg?.planTier : '') || ''),
    accountLabel: String(slot.accountLabel || (isMasterExplicit ? mCfg?.maskedEmail : '') || ''),
    source: String(slot.source || 'agy-usage'),
    isMasterExplicit,
    observedAt: Math.max(...Object.values(buckets).map(b => b.observedAt)),
    buckets,
  };
}

export async function pushMasterQuotaToServer({
  url,
  adminKey,
  quota,
  fetchFn = globalThis.fetch,
  timeoutMs = 15_000,
} = {}) {
  const base = normalizeBaseUrl(url);
  if (!adminKey) throw new Error('Admin Key is required to push master subscription quota.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(`${base}/api/admin/master-quota`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Key': String(adminKey).trim(),
      },
      body: JSON.stringify(quota),
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    if (!res.ok) {
      const err = new Error(json?.error || `HTTP ${res.status}: ${text.slice(0, 160)}`);
      err.status = res.status;
      if (json?.code) err.code = String(json.code);
      throw err;
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

export function formatResetCountdown(resetAtMs, now = Date.now()) {
  if (!resetAtMs || !Number.isFinite(resetAtMs) || resetAtMs <= now) return '';
  const mins = Math.ceil((resetAtMs - now) / 60_000);
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const remM = mins % 60;
  if (h < 24) return remM > 0 ? `${h}h${remM}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const remH = h % 24;
  return remH > 0 ? `${d}d${remH}h` : `${d}d`;
}

function isExecutableFile(fp, platform = process.platform) {
  if (!fp || !isAbsolute(fp) || !existsSync(fp)) return false;
  try {
    if (!statSync(fp).isFile()) return false;
    if (platform === 'win32') return true;
    accessSync(fp, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function getEnvValueCaseInsensitive(env, name) {
  if (!env || typeof env !== 'object') return '';
  if (env[name] !== undefined) return String(env[name] || '');
  const lower = name.toLowerCase();
  for (const k of Object.keys(env)) {
    if (k.toLowerCase() === lower) return String(env[k] || '');
  }
  return '';
}

export function resolveAgyCliBinary({
  home = homedir(), env = process.env, platform = process.platform, allowConPtyShim = false,
} = {}) {
  const override = getEnvValueCaseInsensitive(env, 'AGY_BIN').trim();
  if (override) return isExecutableFile(override, platform) ? override : null;
  const sep = platform === 'win32' ? ';' : ':';
  const name = platform === 'win32' ? 'agy.exe' : 'agy';
  const localAppData = getEnvValueCaseInsensitive(env, 'LOCALAPPDATA') || join(home, 'AppData', 'Local');
  const searchDirs = [
    join(home, '.local', 'bin'),
    join(home, '.gemini', 'bin'),
    join(home, '.gemini', 'antigravity-cli', 'bin'),
    ...(platform === 'win32'
      ? [
          join(localAppData, 'agy', 'bin'),
          join(localAppData, 'Programs', 'antigravity'),
          join(localAppData, 'Programs', 'Antigravity'),
          join(localAppData, 'Programs', 'Antigravity', 'bin'),
          join(localAppData, 'antigravity-cli'),
          join(localAppData, 'Google', 'Antigravity'),
        ]
      : platform === 'darwin'
        ? ['/opt/homebrew/bin', '/usr/local/bin']
        : ['/usr/local/bin', '/usr/bin']),
    ...getEnvValueCaseInsensitive(env, 'PATH')
      .split(sep)
      .map(d => d.replace(/^"|"$/g, ''))
      .filter(Boolean),
  ];
  const seen = new Set();
  let shim = null;
  for (const dir of searchDirs) {
    const key = platform === 'win32' ? dir.toLowerCase() : dir;
    if (seen.has(key)) continue;
    seen.add(key);
    const candidate = join(dir, name);
    if (isExecutableFile(candidate, platform)) return candidate;
    // Only the legacy ConPTY runner understands command launchers. Always
    // prefer a native executable, including one in a later search directory.
    if (!shim && platform === 'win32' && allowConPtyShim) {
      shim = ['agy.cmd', 'agy.bat'].map(file => join(dir, file)).find(file => isExecutableFile(file, platform)) || null;
    }
  }
  return shim;
}
