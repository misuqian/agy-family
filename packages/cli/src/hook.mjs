// Minimal official AGY hook integration.
// Only Stop and PreInvocation are registered. Stop performs local-only quota
// statistics. PreInvocation reads the cached lock snapshot and can terminate a
// locked invocation without making a network request. No StatusLine, token,
// credential, prompt mutation, or model proxy logic belongs here.

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AGY_FAMILY_VERSION } from '../../core/src/version.mjs';
import { writeJsonAtomic, readJsonSafe } from '../../core/src/fs-json.mjs';
import { clientConfigDir, readClientMemberships, resolveMembershipStateDir } from './client-state.mjs';
import { runStopHookLocal } from './hook-runtime.mjs';

export const AGY_HOOK_NAME = 'agy-family';
// The implementation below intentionally contains only the latest
// Stop / PreInvocation behavior.
export const FAMILY_HOOK_NAME = AGY_HOOK_NAME;
export const HOOK_CLIENT_VERSION = AGY_FAMILY_VERSION;
export { clientConfigDir };

export function agyHooksPath(home = homedir()) {
  return join(home, '.gemini', 'config', 'hooks.json');
}

function readHooks(home) {
  const path = agyHooksPath(home);
  if (!existsSync(path)) return { path, data: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
    return { path, data: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {} };
  } catch {
    throw new Error(`Cannot parse ${path}`);
  }
}

export function buildHookCommand(nodePath = process.execPath, cliPath, event, platform = process.platform) {
  if (!['stop', 'pre-invocation'].includes(event)) throw new Error(`Unsupported hook event: ${event}`);
  const quote = value => platform === 'win32'
    ? `"${String(value).replaceAll('"', '\\"')}"`
    : `'${String(value).replaceAll("'", "'\\''")}'`;
  return `${quote(nodePath)} ${quote(cliPath)} hook-run ${event}`;
}

export function installSafeAgyHooks({
  home = homedir(),
  cliPath,
  nodePath = process.execPath,
  platform = process.platform,
} = {}) {
  if (!cliPath) throw new Error('CLI path is required for AGY Hook installation.');
  const { path, data } = readHooks(home);
  const next = { ...data };
  next[AGY_HOOK_NAME] = {
    Stop: [{ type: 'command', command: buildHookCommand(nodePath, cliPath, 'stop', platform), timeout: 10 }],
    PreInvocation: [{ type: 'command', command: buildHookCommand(nodePath, cliPath, 'pre-invocation', platform), timeout: 3 }],
  };
  mkdirSync(join(home, '.gemini', 'config'), { recursive: true, mode: 0o700 });
  writeJsonAtomic(path, next, 0o600);
  return { path, events: ['Stop', 'PreInvocation'] };
}

export function uninstallSafeAgyHooks({ home = homedir() } = {}) {
  const { path, data } = readHooks(home);
  if (!Object.prototype.hasOwnProperty.call(data, AGY_HOOK_NAME)) return { removed: false, path };
  const next = { ...data };
  delete next[AGY_HOOK_NAME];
  writeJsonAtomic(path, next, 0o600);
  return { removed: true, path };
}

export function readHookStatus({ home = homedir() } = {}) {
  const { path, data } = readHooks(home);
  const entry = data[AGY_HOOK_NAME];
  return {
    path,
    installed: Boolean(entry),
    stop: Boolean(entry?.Stop),
    preInvocation: Boolean(entry?.PreInvocation),
  };
}

function readCachedLock(home, cfg) {
  const dir = resolveMembershipStateDir(home, cfg);
  const lock = readJsonSafe(join(dir, 'lock-state.json'));
  const result = readJsonSafe(join(dir, 'last-result.json'));
  return { lock, result };
}

function lockIsActive(lock, now = Date.now()) {
  if (!lock || lock.locked !== true) return false;
  const until = Number(lock.until) || 0;
  return !until || until > now;
}

function modelPool(modelName) {
  const model = String(modelName || '').toLowerCase();
  if (/claude|anthropic|third[-_ ]?party/.test(model)) return 'thirdParty';
  if (/gemini|google/.test(model)) return 'gemini';
  return '';
}

function lockApplies(lock, modelName, now = Date.now()) {
  if (!lockIsActive(lock, now)) return false;
  const pools = Array.isArray(lock.lockedPools) ? lock.lockedPools : [];
  if (pools.length === 0) return true;
  const pool = modelPool(modelName);
  return !pool || pools.includes(pool);
}

export function buildPreInvocationBlock(message) {
  return {
    errorMessage: { userMessage: String(message || '当前家庭组额度已暂停使用。').slice(0, 1000) },
    terminationBehavior: 'terminate',
  };
}

// Narrow aliases for the Hook installation entry points.
export function installAntigravityIntegration({
  home = homedir(),
  executable = process.execPath,
  cliPath,
  platform = process.platform,
} = {}) {
  const result = installSafeAgyHooks({ home, cliPath, nodePath: executable, platform });
  return { hooksFile: result.path, installed: true, events: result.events };
}

export function uninstallAntigravityIntegration({ home = homedir() } = {}) {
  const result = uninstallSafeAgyHooks({ home });
  return { hooksFile: result.path, removedHook: result.removed };
}

export function inspectAntigravityIntegration({ home = homedir() } = {}) {
  const result = readHookStatus({ home });
  return {
    hooksFile: result.path,
    hookInstalled: result.installed,
    hookEnabled: result.installed,
    parseError: null,
  };
}

export async function handleStop({ home = homedir(), cliPath, now = Date.now(), spawnFn } = {}) {
  return runStopHookLocal({ home, cliPath, now, spawnFn, quiet: true });
}

export function handlePreInvocation(payload, { home = homedir(), now = Date.now() } = {}) {
  return runPreInvocationHook({ home, payload, now });
}

export function runPreInvocationHook({
  home = homedir(),
  payload = {},
  now = Date.now(),
} = {}) {
  const memberships = readClientMemberships(home).memberships.filter((m) => m?.url && m?.token);
  const modelName = payload.modelName || payload.model || '';
  for (const cfg of memberships) {
    const { lock, result } = readCachedLock(home, cfg);
    const role = String(lock?.role || result?.member?.role || cfg?.role || '').toLowerCase();
    if (role === 'manager') continue;
    const activeLock = lock?.lock || result?.member?.lock || lock;
    if (lockApplies(activeLock, modelName, now)) {
      const name = result?.member?.name || cfg.memberName || '家庭成员';
      const pool = Array.isArray(activeLock.lockedPools) && activeLock.lockedPools.length === 1
        ? (activeLock.lockedPools[0] === 'thirdParty' ? '第三方模型池' : 'Gemini 模型池')
        : '家庭组额度';
      return buildPreInvocationBlock(`${name}的${pool}已达到限制，当前请求已暂停。请联系管理员确认额度或等待额度周期重置。`);
    }
  }
  return {};
}

export async function runHookEvent({ event, home = homedir(), payload = {}, now = Date.now(), cliPath = '' } = {}) {
  if (event === 'stop') return runStopHookLocal({ home, now, quiet: true, cliPath });
  if (event === 'pre-invocation') return runPreInvocationHook({ home, payload, now });
  throw new Error(`Unsupported AGY Hook event: ${event}`);
}
