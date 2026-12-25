// Local runtime and sync diagnostics. This command never inspects AGY integration state,
// credentials, settings, or token stores.
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AGY_FAMILY_VERSION, defaultConversationRoots, readJsonSafe } from '../../core/src/index.mjs';
import { readAccountWindows } from '../../core/src/account-windows.mjs';
import { loadSqliteSync } from '../../core/src/quiet-sqlite-warning.mjs';
import { readClientMemberships, resolveMembershipStateDir } from './client-state.mjs';
import { inspectPendingSyncQueue, readLastSyncError } from './pending-sync.mjs';

export function resolveActiveSyncError(home, stateDir) {
  const err = readLastSyncError({ home, stateDir });
  if (!err || !err.message) return null;
  const lastRes = readJsonSafe(join(stateDir, 'last-result.json'));
  const savedAt = Number(lastRes?.localSavedAt || lastRes?.syncedAt || 0);
  return savedAt > 0 && err.at > 0 && savedAt >= err.at ? null : err;
}

export async function runFamilyDoctor({ home = homedir(), offline = false, now = Date.now() } = {}) {
  const checks = [];
  const warnings = [];
  const errors = [];
  let sqliteAvailable = false;
  let sqliteError = '';
  try { sqliteAvailable = typeof loadSqliteSync()?.DatabaseSync === 'function'; } catch (err) { sqliteError = String(err?.message || err); }
  checks.push({ id: 'runtime', ok: sqliteAvailable, summary: sqliteAvailable ? `Node.js ${process.version} · node:sqlite OK` : `Node.js ${process.version} · node:sqlite 不可用 (${sqliteError || 'requires Node.js >= 22.13'})` });
  if (!sqliteAvailable) errors.push('本机 Node.js 缺少内置 node:sqlite。');

  const roots = defaultConversationRoots(home);
  let totalDbs = 0;
  for (const root of roots) {
    if (!existsSync(root.dir)) continue;
    try { totalDbs += readdirSync(root.dir).filter((name) => name.endsWith('.db')).length; } catch { warnings.push(`无法读取对话目录：${root.source}`); }
  }
  checks.push({ id: 'conversations', ok: true, totalDbs, summary: `本地对话库：${totalDbs} 个 SQLite 文件` });

  const accountState = readAccountWindows({ home });
  checks.push({ id: 'account-windows', ok: true, windows: accountState.windows.length, checks: accountState.checks.length, summary: `账号区间：${accountState.windows.length} 个，检查记录：${accountState.checks.length} 条` });
  if (!accountState.checks.length) warnings.push('尚未执行账号检查。切号后可运行 agy-family account check。');

  const memberships = readClientMemberships(home).memberships;
  const membershipReports = memberships.map((membership) => {
    const stateDir = resolveMembershipStateDir(home, membership);
    const queue = inspectPendingSyncQueue({ home, stateDir, now });
    const error = resolveActiveSyncError(home, stateDir);
    return { id: membership.id, name: membership.memberName || membership.id, queue, error: error ? error.message : null };
  });
  checks.push({ id: 'memberships', ok: membershipReports.every((item) => !item.error), count: membershipReports.length, summary: `已加入家庭组：${membershipReports.length} 个` });
  return { version: AGY_FAMILY_VERSION, checks, warnings, errors, accountWindows: accountState, memberships: membershipReports, offline };
}

export function formatDoctorReport(report) {
  const lines = [`agy-family doctor v${report.version || AGY_FAMILY_VERSION}`];
  for (const check of report.checks || []) lines.push(`${check.ok ? '✓' : '✗'} ${check.summary}`);
  for (const warning of report.warnings || []) lines.push(`⚠ ${warning}`);
  for (const error of report.errors || []) lines.push(`✗ ${error}`);
  return lines.join('\n');
}
