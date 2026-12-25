// Stop computes local usage and schedules eligible syncs. PreInvocation reads only
// local account windows and the matching board's most recent lock snapshot.

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { observedAccountHash, readAccountWindows } from '../../core/src/account-windows.mjs';
import { normalizeModelName } from '../../core/src/protobuf.mjs';
import { classifyQuotaPoolForModel } from '../../core/src/quota-windows.mjs';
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

function lockIsActive(lock, now = Date.now()) {
  if (!lock || lock.locked !== true) return false;
  const until = Number(lock.until) || 0;
  return !until || until > now;
}

function lockApplies(lock, modelName, now = Date.now()) {
  if (!lockIsActive(lock, now)) return false;
  const pools = Array.isArray(lock.lockedPools) ? lock.lockedPools : [];
  if (pools.length === 0) return true;
  // Auto and unknown models may route to a locked pool.
  const pool = classifyQuotaPoolForModel(normalizeModelName(modelName));
  return !pool || pools.includes(pool);
}

export function buildPreInvocationBlock(message) {
  return {
    injectSteps: [{ errorMessage: { userMessage: String(message || '当前家庭组额度已暂停使用。').slice(0, 1000) } }],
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
  const active = observedAccountHash(now, readAccountWindows({ home }));
  if (!active) return {};
  const modelName = payload?.modelName || payload?.model || '';
  for (const cfg of readClientMemberships(home).memberships) {
    if (!cfg.url || !cfg.token || cfg.expectedEmailHash !== active) continue;
    const snapshot = readJsonSafe(join(resolveMembershipStateDir(home, cfg), 'lock-state.json'));
    if (snapshot?.url !== cfg.url || (cfg.memberId && snapshot.memberId !== cfg.memberId)) continue;
    if (snapshot.expectedEmailHash && snapshot.expectedEmailHash !== active) continue;
    const lock = snapshot.lock;
    if ((snapshot.role || cfg.role) === 'manager' && lock?.source !== 'manual') continue;
    if (!lockApplies(lock, modelName, now)) continue;
    const reason = lock.source === 'manual' ? '管理员已手动暂停此家庭账号。'
      : lock.lockedPools?.length === 1
        ? (lock.lockedPools[0] === 'thirdParty' ? '第三方模型池已超额，可手动选择 Gemini。' : 'Gemini 模型池已超额，可手动选择第三方模型。')
        : '家庭组额度已达到限制。';
    return buildPreInvocationBlock(reason + '如已切换账号，请运行 agy-family account check。额度调整后可运行 agy-family sync 更新。');
  }
  return {};
}

export async function runHookEvent({ event, home = homedir(), payload = {}, now = Date.now(), cliPath = '' } = {}) {
  if (event === 'stop') {
    await runStopHookLocal({ home, now, quiet: true, cliPath });
    return {};
  }
  if (event === 'pre-invocation') return runPreInvocationHook({ home, payload, now });
  throw new Error(`Unsupported AGY Hook event: ${event}`);
}
