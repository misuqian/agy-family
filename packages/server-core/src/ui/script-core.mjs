// Client i18n dictionary, reactive state, formatters, guide modal, skeleton, and fetchBoard.

import { SERVER_VERSION } from '../http-utils.mjs';
import { INSTALL_COMMAND } from '../../../core/src/invite.mjs';
import { renderVersionReports } from './version-recovery.mjs';
import { safeVersion } from '../../../core/src/version-recovery.mjs';
import { formatPendingWindow } from '../../../core/src/quota-display.mjs';
import { computeInverseQuotaAllocation } from '../weekly-snapshots.mjs';

export function renderScriptCore({ serverVersion = SERVER_VERSION } = {}) {
  return `const __name = (target) => target;
const INSTALL_COMMAND = ${JSON.stringify(INSTALL_COMMAND)};
const DEFAULT_SERVER_VERSION = ${JSON.stringify(String(serverVersion || SERVER_VERSION).replace(/^v/i, '').trim())};
const safeVersion = ${safeVersion.toString()};
const renderVersionReports = ${renderVersionReports.toString()};
document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-recovery-copy], [data-commit-hash]');
  if (!button) return;
  try {
    await copyText(button.dataset.commitHash || button.dataset.recoveryCopy);
    showToast(button.dataset.commitHash ? (lang === 'zh' ? '已复制完整提交号' : 'Full commit hash copied') : (lang === 'zh' ? '已复制' : 'Copied'));
  } catch {
    showToast(lang === 'zh' ? '复制失败' : 'Copy failed', 'err');
  }
});
const formatPendingWindow = ${formatPendingWindow.toString()};
const computeInverseQuotaAllocation = ${computeInverseQuotaAllocation.toString()};
const I18N = {
  zh: {
    today: '今日', week: '近 7 天', cycle: '本周期', days30: '30 天',
    srcAll: '全部', srcIde: '桌面 IDE', chart24h: '24 小时', chartDaily: '按日走势',
    guideBtn: '加入指南', admin: '家庭组管理', exportCsv: '导出 CSV', lock: '锁定退出',
    heroSpend: '家庭组总用量', kpiQuota: '配额状态', kpiCache: 'API 估算价格', kpiMaster: '官方剩余额度', bindMasterLink: '立即同步',
    tokenInput: '未缓存输入', tokenOutput: '输出', tokenCached: '缓存命中输入',
    tokenSum: '总量 = 未缓存输入 + 输出 + 缓存命中输入。输出包含思考 Token。',
    tokenHitRate: '缓存命中率 = 缓存命中输入 ÷ 全部输入',
    membersPanelTitle: '成员配额与已上报用量',
    colMember: '家庭成员', colCap: '分配份额与进度', colUsd: '已上报费用占比', colTokens: 'Tokens / 轮次', colMix: '主要模型与端',
    reportedShareHelp: '按当前筛选范围内已上报的 API 参考费用计算占比，不含周池分摊倍率。',
    hourlyTitle: '最近 24 小时用量占比节律',
    modelTitle: '模型使用占比', modelSub: '三级缓存定价 · 金额仅作参考',
    pricingTierLbl: '模型参考单价与额度倍率（自定义 / models.dev / 内置）',
    syncPricingBtn: '同步最新定价',
    privacyNote: '隐私承诺：客户端仅只读扫描本地 SQLite 数值元数据，绝不上传 Prompt、代码、文件路径或 Google 凭据。',
    ok: '份额内', warn: '略超份额', over: '超出份额', online: '在线', idle: '闲置', offline: '离线', never: '尚未同步',
    adminPanel: '家庭组管理', unlockHead: '解锁家庭组管理控制台',
    adminKeyLbl: '输入部署时生成的管理员密钥 (AGY_FAMILY_ADMIN_KEY)', unlock: '解锁控制台',
    tabMembers: '家庭成员', tabMaster: '主号订阅', tabSnapshots: '历史用量快照', tabRules: '配额与规则', tabNotify: '通知设置', tabAudit: '防篡改审计',
    snapshotsHead: '每周池用量快照',
    snapshotsIntro: '系统在每次周额度重置前自动封存 Gemini 与 Claude 各池成员消耗比例；可回看每周明细，或任选一周一键反向生成配额。',
    addMember: '添加家庭成员', name: '成员姓名 / 昵称', roleLbl: '家庭组角色', roleMember: '家庭成员', roleManager: '主号（家庭组管理员）',
    roleManagerShort: '主号', color: '标识色',
    quotaPctLbl: '配额比例 (%)',
    quotaPctGeminiLbl: 'Gemini 池份额 (%)', quotaPct3pLbl: 'Claude / 第三方池份额 (%)',
    poolQuotaPh: '留空沿用总份额 · 0 = 不分配该池', poolQuotaNote: '仅订阅模式（Gemini / Claude 周池分开核算）生效，每个池单独合计 100%。',
    emailLbl: 'AGY 登录邮箱（必填，服务端保存绑定邮箱和哈希）',
    acctVerified: '✓ AGY 账号匹配', acctMismatch: '非家庭组号 · 免计', acctPending: '待核验',
    genInvite: '创建成员并生成邀请码', memberList: '已添加成员',
    masterQuotaHead: '订阅额度与采集时间', clearMasterQuota: '清除记录',
    masterQuickSyncHead: '刷新订阅额度', requestQuotaRefresh: '请求主号刷新', copyCmd: '复制',
    rulesNoteShort: 'Google 家庭组最多 6 人 · 总额 100% · 支持 0% 仅网页端成员',
    rulesNoteMore: '规则说明',
    rulesNote: '遵循 Google 家庭组规则（最多 6 人：1 位主号 + 最多 5 位家庭成员）。成员总额 100%：支持手动指定单人比例，未指定成员自动继承剩余份额；可将仅享受网页端（如 Gemini Web / Google One）、不含 Antigravity 额度的成员设为 0%，不占共享池份额且不阻断校准，一旦误用 Antigravity 将立即标红超额。限额随主号周额度重置自动归零，历史用量永久保留。',
    secGeneralSync: '基础与同步',
    secAccessPrivacy: '访问与隐私',
    secPricing: '参考定价',
    secUnit: '秒',
    boardNameLbl: '家庭组看板名称', accessModeLbl: '看板访问权限',
    accessCliOnlyShort: '仅限成员登录',
    accessPublicShort: '公开只读',
    overQuotaActionLbl: '超额处理（需启用 AGY Hook）',
    policyNotifyTitle: '仅提醒通知',
    policyNotifyDesc: '超额发提醒，不自动拦截',
    policyAutoLockTitle: '超额自动锁',
    policyAutoLockDesc: '客户端自动拦截，重置自动恢复',
    policyManualLockTitle: '仅手动锁定',
    policyManualLockDesc: '仅拦截管理员手动锁定的成员',
    recommendedTag: '推荐',
    autoLockFullSyncLbl: '用量同步核实后再自动锁定',
    autoLockFullSyncDesc: '仅限订阅模式。开启后，暂估超额只提醒，Gemini 和 Claude 分别核实。设备长期离线会推迟该池的自动锁定，不影响手动锁定和独立费用上限。',
    overQuotaActionHint: '默认仅提醒。开启自动锁后，只有最近核验的 AGY 账号匹配绑定邮箱才会拦截，管理员默认豁免。单池超额时可手选另一池，自动选模或未知模型会暂停。已上报用量较大时，暂估超额也可能锁定，补传后若未超额，客户端下次同步解锁。锁定后仍有明显新增用量可能触发 lock.bypassed 高危告警。',
    maskEmailLbl: '页面邮箱脱敏', maskIpLbl: '页面 IP 脱敏',
    unlimitedPoolsLbl: '不限量周池（仅订阅模式）', unlimitedGeminiLbl: 'Gemini 周池不限量', unlimitedClaudeLbl: 'Claude / 第三方周池不限量',
    unlimitedPoolDesc: '照常统计用量，但不判超额、不提醒、不自动锁（独立费用上限仍生效）', unlimitedTag: '不限量',
    warnPct: '份额预警比例 (%)', offlineHrs: '离线判定 (h)',
    syncIntervalLbl: '监控与静默同步间隔',
    familyStartAtLbl: '家庭组统计起始时间', familyStartAtHint: '按北京时间填写。保存后，成员下次同步时会从此时间重新统计。留空取消家庭组起算限制。',
    syncIntervalHintLbl: '同步说明',
    syncIntervalHint: '此设置影响 sync --watch、普通静默同步和在线状态判定，不改变 Stop Hook 的上报间隔。每次 Stop 都在本地统计，首次触发、距上批满 5 分钟或新增参考费用达到家庭日预算的 1% 时，检查 AGY 账号并批量上报。',
    tzLbl: '统计时区',
    viewKeyLbl: '家庭组查看密码（留空则公开，新邀请码自动携带）',
    minClientVerLbl: '最低客户端版本（可选，留空不限制）', triggerDeploy: '触发部署',
    notifySubhead: '群通知（Webhook）', webhookTypeLbl: '平台',
    notifyIntro: '保存 Webhook 后，系统会向指定地址发送额度、离线及审计告警。通知可能包含成员名、部分设备标识和用量。请只填写可信地址。',
    saveNotify: '保存通知设置',
    integrityTitle: '防篡改审计与离线巡检', checkOffline: '立即检查离线', clearIntegrity: '清空记录',
    alertsTitle: '近期通知记录',
    save: '保存配置', testWebhook: '发送测试通知', edit: '编辑', pause: '停用', resume: '恢复',
    lockMember: '锁定', unlockMember: '解锁', lockedTag: '已手动锁', autoLockedTag: '已自动锁', exemptTag: '已豁免',
    lockModeLbl: '客户端锁定状态', lockReasonLbl: '锁定原因（选填，将展示给成员）',
    usageSinceLbl: '用量起计时间（留空则不限制，忽略早于该小时的历史用量）',
    purgeBeforeSinceLbl: '同时清理起计时间之前已入库的历史用量',
    newMemberUsageSinceNowLbl: '仅从现在开始统计（拉新进组成员请勾选，避免计入入组前 31 天历史）',
    rotate: '重置码', del: '移除', saveMember: '保存', cancel: '取消',
    copyInvite: '复制邀请码', copied: '已复制', pausedTag: '已停用',
    guideTitle: '加入家庭组',
  },
  en: {
    today: 'Today', week: '7 days', cycle: 'Cycle', days30: '30 days',
    srcAll: 'All', srcIde: 'IDE', chart24h: '24h', chartDaily: 'Daily',
    guideBtn: 'How to join', admin: 'Manage family', exportCsv: 'Export CSV', lock: 'Lock',
    heroSpend: 'Family group usage', kpiQuota: 'Quota status', kpiCache: 'Estimated API cost', kpiMaster: 'Remaining quota', bindMasterLink: 'Sync now',
    tokenInput: 'New input', tokenOutput: 'Output', tokenCached: 'Cached input',
    tokenSum: 'Total = new input + output + cached input. Output includes thinking tokens.',
    tokenHitRate: 'Cache hit rate = cached input ÷ all input',
    membersPanelTitle: 'Member quotas & reported usage',
    colMember: 'Family member', colCap: 'Quota & progress', colUsd: 'Reported cost share', colTokens: 'Tokens / steps', colMix: 'Primary model & client',
    reportedShareHelp: 'Share of reported API reference costs in this view, excluding weekly pool weights.',
    hourlyTitle: '24-hour usage share rhythm',
    modelTitle: 'Model usage share', modelSub: '3-tier pricing · USD as ref',
    pricingTierLbl: 'Model reference pricing & quota multipliers',
    syncPricingBtn: 'Sync live pricing',
    privacyNote: 'Privacy guarantee: clients read only numeric SQLite stats — zero prompts, code, paths, or Google tokens leave your device.',
    ok: 'Balanced', warn: 'Above share', over: 'Over share', online: 'Online', idle: 'Idle', offline: 'Offline', never: 'No sync yet',
    adminPanel: 'Family manager', unlockHead: 'Unlock Family Group Console',
    adminKeyLbl: 'Enter your manager secret (AGY_FAMILY_ADMIN_KEY)', unlock: 'Unlock console',
    tabMembers: 'Members', tabMaster: 'Master quota', tabSnapshots: 'Usage snapshots', tabRules: 'Quotas & rules', tabNotify: 'Notifications', tabAudit: 'Integrity audit',
    snapshotsHead: 'Weekly pool usage snapshots',
    snapshotsIntro: 'Automatically snapshots per-member Gemini & Claude pool shares before each weekly reset. Review past cycles or rebalance quotas from any week in one click.',
    addMember: 'Add family member', name: 'Name', roleLbl: 'Role', roleMember: 'Family member', roleManager: 'Master (Family Manager)',
    roleManagerShort: 'Master', color: 'Color',
    quotaPctLbl: 'Quota share (%)',
    quotaPctGeminiLbl: 'Gemini pool share (%)', quotaPct3pLbl: 'Claude / 3rd-party pool share (%)',
    poolQuotaPh: 'Blank = inherit overall share · 0 = disable pool', poolQuotaNote: 'Subscription mode only (Gemini / Claude weekly pools); each pool sums to 100% on its own.',
    emailLbl: 'AGY email (required, stored with its hash on the server)',
    acctVerified: '✓ AGY account matches', acctMismatch: 'Other acct · paused', acctPending: 'Acct pending',
    genInvite: 'Add member & generate invite', memberList: 'Current members',
    masterQuotaHead: 'Subscription quota and last readings', clearMasterQuota: 'Clear',
    masterQuickSyncHead: 'Refresh quota', requestQuotaRefresh: 'Request refresh', copyCmd: 'Copy',
    rulesNoteShort: 'Up to 6 members · 100% total share · 0% supported for web-only members',
    rulesNoteMore: 'Details',
    rulesNote: 'Follows Google Family Group rules (up to 6: 1 master + 5 members). Total share is 100%: pin custom % per member and unassigned members auto-inherit the remainder; set 0% for web-only members (e.g. Gemini Web / Google One) who do not share Antigravity quota — excluded from pool split and offline/coverage noise, while any Antigravity usage immediately flags over-quota. Limits auto-reset with the master weekly quota while usage history stays recorded.',
    secGeneralSync: 'General & sync',
    secAccessPrivacy: 'Access & privacy',
    secPricing: 'Reference pricing',
    secUnit: 'sec',
    boardNameLbl: 'Board title', accessModeLbl: 'Board access',
    accessCliOnlyShort: 'Members only',
    accessPublicShort: 'Public read-only',
    overQuotaActionLbl: 'Over-quota policy (requires AGY hooks)',
    policyNotifyTitle: 'Notify only',
    policyNotifyDesc: 'Alert on over-quota without blocking',
    policyAutoLockTitle: 'Auto-lock',
    policyAutoLockDesc: 'Block client until quota resets',
    policyManualLockTitle: 'Manual lock only',
    policyManualLockDesc: 'Block only manually locked members',
    recommendedTag: 'Recommended',
    autoLockFullSyncLbl: 'Wait for usage sync before auto-locking',
    autoLockFullSyncDesc: 'Subscriptions only. Provisional overages trigger alerts only. Gemini and Claude are verified separately. Offline devices can delay a pool lock, but not manual locks or individual spending caps.',
    overQuotaActionHint: 'Notify only by default. Auto-lock checks the last verified AGY account against the bound email and exempts managers by default. If one pool is locked, explicitly select the other pool. Auto and unknown models pause. Substantial provisional usage can trigger a lock. If a backfill clears the overage, the next sync releases it. Significant new usage while locked may trigger a high-severity lock.bypassed alert.',
    maskEmailLbl: 'Mask emails on board', maskIpLbl: 'Mask IP addresses on board',
    unlimitedPoolsLbl: 'Unlimited weekly pools (subscription mode)', unlimitedGeminiLbl: 'Gemini weekly pool unlimited', unlimitedClaudeLbl: 'Claude / 3rd-party weekly pool unlimited',
    unlimitedPoolDesc: 'Usage is still tracked, but never flagged over, alerted or auto-locked (explicit USD caps still apply)', unlimitedTag: 'Unlimited',
    warnPct: 'Share warn %', offlineHrs: 'Offline hours',
    syncIntervalLbl: 'Watch & quiet sync interval',
    familyStartAtLbl: 'Family statistics start time', familyStartAtHint: 'Enter Beijing time. Members recalculate usage from this time on their next sync. Clear to remove the family cutoff.',
    syncIntervalHintLbl: 'Sync interval',
    syncIntervalHint: 'Controls sync --watch, ordinary quiet syncs and online status. Stop has a separate schedule. Each Stop scans locally. The first Stop, five minutes since the last batch or new estimated costs reaching 1% of the family daily budget triggers an AGY account check and upload.',
    tzLbl: 'Timezone',
    viewKeyLbl: 'Family group view key (optional; auto-carried in new invites)',
    minClientVerLbl: 'Minimum client version (optional, leave blank for no limit)', triggerDeploy: 'Trigger deployment',
    notifySubhead: 'Group notifications (Webhook)', webhookTypeLbl: 'Platform',
    notifyIntro: 'After you save a webhook, quota, offline and integrity alerts may include member names, partial device IDs and usage. Use a trusted destination.',
    saveNotify: 'Save notification settings',
    integrityTitle: 'Integrity audit & offline check', checkOffline: 'Check offline now', clearIntegrity: 'Clear log',
    alertsTitle: 'Recent alerts',
    save: 'Save changes', testWebhook: 'Send test alert', edit: 'Edit', pause: 'Pause', resume: 'Resume',
    lockMember: 'Lock', unlockMember: 'Unlock', lockedTag: 'Manual lock', autoLockedTag: 'Auto-locked', exemptTag: 'Exempt',
    lockModeLbl: 'Client lock status', lockReasonLbl: 'Lock reason (optional, shown to member)',
    usageSinceLbl: 'Count usage from (blank = no cutoff; buckets before this hour are ignored)',
    purgeBeforeSinceLbl: 'Also purge existing buckets recorded before this cutoff',
    newMemberUsageSinceNowLbl: 'Count usage from now only (check when adding a new member to skip prior 31d history)',
    rotate: 'Rotate', del: 'Remove', saveMember: 'Save', cancel: 'Cancel',
    copyInvite: 'Copy invite', copied: 'Copied', pausedTag: 'Paused',
    guideTitle: 'Join the family group',
  },
};

let lang = localStorage.getItem('agf_lang') || (navigator.language?.startsWith('zh') ? 'zh' : 'en');
let theme = localStorage.getItem('agf_theme') || 'light';
let period = 'today';
let customFrom = '';
let customTo = '';
let boardTzOffsetMin = 480;
let calYear = new Date().getFullYear();
let calMonth = new Date().getMonth();
let draftFrom = '';
let draftTo = '';
let hoverDay = '';
let sourceFilter = 'all';
let sortKey = 'usd';
let sortDir = 'desc';
let chartMode = 'hourly';
let chartModeManual = false;
let lastBoardData = null;
let adminKey = '';
try { sessionStorage.removeItem('agf_admin_key'); } catch {}
let isAdminSession = false;
function hasAdminAuth() {
  return Boolean(adminKey || isAdminSession);
}
let expandedMemberId = null;
let focusedMemberDetail = null;
let pinnedD7ByMember = {};
let latestInviteUri = '';
let adminMembersCache = [];
let adminQuotaHistory = null;
let adminSnapshotPoolFilter = 'all';
let adminPricingTable = [];
let adminCustomPricing = {};
let adminQuotaMultipliers = {};
let adminServerVersion = '';
let adminClientVersionOptions = [];
let savedDeployHookUrl = '';
let pendingClearDeployHookToken = false;
let editingPriceId = '';
function compareSemver(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  return 0;
}
function renderCommitTag(hash) {
  if (!hash || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash)) return '';
  const tip = (lang === 'zh' ? '点击复制 agy-family 提交号 ' : 'Copy agy-family commit ') + hash;
  return '<button type="button" class="ntag ntag-ver commit-hash mono" data-commit-hash="' + esc(hash) +
    '" aria-label="' + esc(tip) + '" title="' + esc(tip) + '">' +
    '<svg width="12" height="12" viewBox="0 0 16 16" stroke="currentColor" stroke-width="1.5" fill="none" aria-hidden="true"><path d="M0 8h4m8 0h4"/><circle cx="8" cy="8" r="4"/></svg>' +
    esc(hash.slice(0, 7)) + '</button>';
}
function renderClientVersionTag(kind, version, hash) {
  const ver = String(version || '').trim();
  if (!ver) return renderCommitTag(hash);
  const label = kind === 'extension' ? (lang === 'zh' ? '插件 ' : 'IDE ') : kind === 'cli' ? 'CLI ' : '';
  return '<span class="ntag ntag-ver mono">' + esc(label + 'v' + ver) + '</span>' + renderCommitTag(hash);
}
function formatPendingMembersShort(names, maxNames) {
  const arr = Array.isArray(names)
    ? names.map((x) => String(x || '').trim()).filter(Boolean)
    : [];
  if (!arr.length) return '';
  const limit = Number(maxNames) > 0 ? Number(maxNames) : 2;
  const shown = arr.slice(0, limit).map((n) => (n.length > 16 ? n.slice(0, 15) + '…' : n));
  const sep = lang === 'zh' ? '、' : ', ';
  if (arr.length <= limit) return shown.join(sep);
  return lang === 'zh'
    ? shown.join(sep) + ' 等 ' + arr.length + ' 人'
    : shown.join(sep) + ' +' + (arr.length - limit);
}
function renderMemberLockTag(lockInfo, opts) {
  if (!lockInfo) return '';
  const lockSvg = '<span class="ntag-lock-ico" aria-hidden="true"><svg width="10" height="10" viewBox="0 0 16 16" fill="none"><rect x="3" y="7" width="10" height="7" rx="1.8" stroke="currentColor" stroke-width="1.6"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></span>';
  const clockSvg = '<span class="ntag-lock-ico" aria-hidden="true"><svg width="10" height="10" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5"/><path d="M8 4.8V8.2L10.3 9.7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></span>';
  const pendingArr = Array.isArray(lockInfo.pendingMembers)
    ? lockInfo.pendingMembers.map((x) => String(x || '').trim()).filter(Boolean)
    : [];
  const pendingShort = formatPendingMembersShort(pendingArr, 2);
  const pendingFull = pendingArr.join(lang === 'zh' ? '、' : ', ');
  if (lockInfo.locked) {
    const scopedPool = Array.isArray(lockInfo.lockedPools) && lockInfo.lockedPools.length === 1 ? lockInfo.lockedPools[0] : null;
    const isManual = lockInfo.source === 'manual';
    const label = isManual
      ? t('lockedTag')
      : scopedPool === 'thirdParty'
        ? (lang === 'zh' ? '已自动锁（仅限 Claude 池）' : 'Auto-locked (Claude only)')
        : scopedPool === 'gemini'
          ? (lang === 'zh' ? '已自动锁（仅限 Gemini 池）' : 'Auto-locked (Gemini only)')
          : t('autoLockedTag');
    let tip = isManual
      ? (lang === 'zh' ? '管理员手动锁定' : 'Manually locked by manager')
      : scopedPool === 'thirdParty'
        ? (lang === 'zh' ? 'Claude 池超额自动锁定（Gemini 池仍可正常使用，重置后自动恢复）' : 'Claude auto-locked (Gemini pool remains usable until reset)')
        : scopedPool === 'gemini'
          ? (lang === 'zh' ? 'Gemini 池超额自动锁定（Claude 池仍可正常使用，重置后自动恢复）' : 'Gemini auto-locked (Claude pool remains usable until reset)')
          : (lang === 'zh' ? '超额自动锁定（重置后自动恢复）' : 'Auto-locked due to quota limit');
    if (!isManual && lockInfo.provisional) {
      tip += lang === 'zh'
        ? '；基于当前大量已上报消耗触发，待 ' + (pendingFull || '其他成员') + ' 同步后若核实未超额将自动解除'
        : '; triggered by substantial reported usage, and auto-releases if ' + (pendingFull || 'unsynced peers') + ' sync and bring share under 100%';
    }
    if (lockInfo.reason) tip += ' · ' + lockInfo.reason;
    return '<span class="ntag ntag-over" title="' + esc(tip) + '">' + lockSvg + '<span>' + esc(label) + '</span></span>';
  }
  if (lockInfo.deferred) {
    const defPools = Array.isArray(lockInfo.deferredPools) ? lockInfo.deferredPools : [];
    const poolPrefix = defPools.length === 1
      ? (defPools[0] === 'thirdParty' ? 'Claude ' : 'Gemini ')
      : '';
    if (lockInfo.deferReason === 'unattributed') {
      const uPct = Number(lockInfo.unattributedPct) || 0;
      const uNoteZh = uPct > 0 ? '（已剥离 ' + uPct + '%）' : '';
      const uNoteEn = uPct > 0 ? ' (' + uPct + '% separated)' : '';
      const label = lang === 'zh'
        ? '暂缓自动锁（存在未归因消耗）'
        : 'Auto-lock held · unattributed';
      const tip = lang === 'zh'
        ? poolPrefix + '该池存在未归因消耗' + uNoteZh + '，为避免误锁已上报成员已暂缓自动锁定（管理员可在后台核查未接入设备或手动锁定）'
        : poolPrefix + 'Unattributed pool consumption detected' + uNoteEn + '; auto-lock is held to avoid locking reporting members (manager can inspect or lock manually)';
      return '<span class="ntag ntag-warn ntag-lock-note" title="' + esc(tip) + '">' + clockSvg + '<span>' + esc(label) + '</span></span>';
    }
    const label = lang === 'zh'
      ? (pendingShort ? '暂缓自动锁（待 ' + pendingShort + ' 同步）' : '暂缓自动锁（待全员同步）')
      : (pendingShort ? 'Auto-lock held · awaiting ' + pendingShort : 'Auto-lock held · awaiting sync');
    const tip = lang === 'zh'
      ? poolPrefix + '当前估算已超额，暂缓自动锁定，等待 ' + (pendingFull || '未同步成员') + ' 同步核实（管理员也可在后台手动锁定）'
      : poolPrefix + 'Estimated over quota; auto-lock held while awaiting sync from ' + (pendingFull || 'unsynced members') + ' (manager can still lock manually)';
    return '<span class="ntag ntag-warn ntag-lock-note" title="' + esc(tip) + '">' + clockSvg + '<span>' + esc(label) + '</span></span>';
  }
  if (opts && opts.showExempt && lockInfo.mode === 'unlocked') {
    return '<span class="ntag ntag-good">' + esc(t('exemptTag')) + '</span>';
  }
  return '';
}
let lastBoardMembers = {};
let pendingAdminTab = '';
let currentAdminTab = 'members';
// Cursor DESIGN.md signature AI-timeline pastel palette for in-product visualizations
const CURSOR_TIMELINE_COLORS = ['#dfa88f', '#9fc9a2', '#9fbbe0', '#c0a8dd', '#c08532', '#a09c92'];

const searchParams = new URLSearchParams(location.search);
const searchKey = searchParams.get('key');
let urlKey = searchKey || localStorage.getItem('agf_view_key') || '';
if (searchKey) {
  localStorage.setItem('agf_view_key', searchKey);
  searchParams.delete('key');
  const nextQs = searchParams.toString();
  try {
    history.replaceState(null, '', location.pathname + (nextQs ? '?' + nextQs : '') + location.hash);
  } catch {}
}

const hashMeMatch = (location.hash || '').match(/me=([^&]+)/);
let myMemberId = hashMeMatch ? decodeURIComponent(hashMeMatch[1]) : (localStorage.getItem('agf_me_id') || '');
if (hashMeMatch) localStorage.setItem('agf_me_id', myMemberId);

function viewHeaders() {
  return urlKey ? { 'X-View-Key': urlKey } : {};
}

function applyTheme() {
  document.documentElement.dataset.theme = theme;
  const tb = document.getElementById('themeBtn');
  if (tb) {
    tb.innerHTML = theme === 'dark'
      ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="4.2" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.8V5M12 19V21.2M4.8 4.8L6.4 6.4M17.6 17.6L19.2 19.2M2.8 12H5M19 12H21.2M4.8 19.2L6.4 17.6M17.6 6.4L19.2 4.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>'
      : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20.2 14.5A8.2 8.2 0 0 1 9.5 3.8A8.5 8.5 0 1 0 20.2 14.5Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
  }
}
applyTheme();

const t = (k) => (I18N[lang] && I18N[lang][k]) || I18N.en[k] || k;
const esc = (s) => String(s ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const usdFormat = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', useGrouping: false });
const fmtUsd = (n) => usdFormat.format(Number(n) || 0);
const fmtPct = (pct, val) => (Number(val) > 0 && Number(pct) < 0.1 ? '<0.1%' : (Number(pct) || 0) + '%');
const fmtMoney = (n, cur) => {
  const sym = { USD: '$', CNY: '¥', EUR: '€', JPY: '¥' }[cur || 'USD'] || '$';
  const v = Number(n) || 0;
  return sym + (cur === 'JPY' ? Math.round(v) : v.toFixed(2));
};
const fmtTok = (n) => {
  n = Number(n) || 0;
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  return String(n);
};
const fmtAgo = (ts) => {
  if (!ts) return t('never');
  const diff = Math.max(0, Date.now() - ts);
  const m = Math.floor(diff / 60000);
  if (m < 1) return lang === 'zh' ? '刚刚' : 'just now';
  if (m < 60) return lang === 'zh' ? m + ' 分钟前' : m + 'm ago';
  const h = Math.floor(m / 60);
  if (h < 24) return lang === 'zh' ? h + ' 小时前' : h + 'h ago';
  const d = Math.floor(h / 24);
  return lang === 'zh' ? d + ' 天前' : d + 'd ago';
};

let toastTimer = null;
function showToast(message, kind = 'ok') {
  const box = document.getElementById('toast');
  const txt = document.getElementById('toastText');
  if (!box || !txt) return;
  txt.textContent = message;
  box.className = 'toast show' + (kind === 'err' ? ' err' : '');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    box.classList.remove('show');
  }, 2400);
}

async function copyText(str) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(str);
      return true;
    } catch {
      // Fall through to legacy textarea selection copy.
    }
  }
  const ta = document.createElement('textarea');
  ta.value = str;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } finally {
    document.body.removeChild(ta);
  }
  if (!ok) throw new Error('Clipboard unavailable');
  return true;
}

function updateAdminHeaderTitle() {
  const map = { members: 'tabMembers', master: 'tabMaster', snapshots: 'tabSnapshots', rules: 'tabRules', notify: 'tabNotify', audit: 'tabAudit' };
  const el = document.getElementById('adminActiveTitle');
  if (el) el.textContent = hasAdminAuth() ? t(map[currentAdminTab] || 'adminPanel') : t('adminPanel');
}

// Subscription mode: "G x% · C y%" when a member's two weekly pools have different shares,
// "∞" when every available pool is unlimited, else ''.
function splitPoolShareText(m) {
  const gp = m?.subscriptionUsage?.gemini;
  const cp = m?.subscriptionUsage?.thirdParty;
  const avail = [gp, cp].filter((p) => p?.available);
  if (avail.length > 0 && avail.every((p) => p.unlimited)) return '∞';
  const g = gp?.unlimited ? '∞' : gp?.quotaPct;
  const c = cp?.unlimited ? '∞' : cp?.quotaPct;
  if (g == null || c == null || g === c) return '';
  return 'G ' + g + (g === '∞' ? '' : '%') + ' · C ' + c + (c === '∞' ? '' : '%');
}

function fmtResetCountdown(ms) {
  if (!ms || !Number.isFinite(Number(ms)) || Number(ms) <= 0) return '';
  const mins = Math.ceil(Number(ms) / 60000);
  if (mins < 60) return mins + 'm';
  const h = Math.floor(mins / 60);
  const remM = mins % 60;
  if (h < 24) return remM > 0 ? h + 'h' + remM + 'm' : h + 'h';
  const d = Math.floor(h / 24);
  const remH = h % 24;
  return remH > 0 ? d + 'd' + remH + 'h' : d + 'd';
}

function fmtResetTimeShort(resetAtMs, withDate) {
  if (!resetAtMs || !Number.isFinite(Number(resetAtMs))) return '';
  const dt = new Date(Number(resetAtMs));
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  if (!withDate) return hh + ':' + mm;
  return (dt.getMonth() + 1) + '/' + dt.getDate() + ' ' + hh + ':' + mm;
}

function quotaWindowInfo(mq, key) {
  const zh = lang === 'zh';
  const origin = mq.windowSource?.[key] || mq.source;
  const source = ({
    'agy-usage': 'AGY CLI', manual: zh ? '手动录入' : 'Manual',
  })[origin] || (zh ? '家庭组同步' : 'Family sync');
  const observed = mq.windowObservedAt?.[key] || mq.observedAt;
  const stale = mq.windowStale?.[key] ?? mq.stale;
  const verified = mq.windowVerified?.[key] !== false;
  const label = !verified ? (zh ? '未核验' : 'Unverified') : stale ? (zh ? '已过期' : 'Stale') :
    origin === 'manual' ? (zh ? '管理员' : 'Admin') : (zh ? '已核验' : 'Verified');
  return { warn: stale || !verified, text: [source, fmtAgo(observed), label].join(' · '),
    time: observed ? new Date(observed).toLocaleString() : '' };
}
function mqHealthCls(pct) {
  if (pct === null || pct === undefined) return '';
  const n = Number(pct);
  if (n <= 0.5) return 'limited';
  if (n <= 20) return 'low';
  return 'ok';
}

function applyI18n() {
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  document.getElementById('langBtn').textContent = lang === 'zh' ? 'EN' : '中文';
  document.querySelector('th.col-share').title = t('reportedShareHelp');
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const k = el.getAttribute('data-i18n');
    if (I18N[lang][k]) el.textContent = I18N[lang][k];
  });
  const pt = document.getElementById('rangePresetsTitle');
  if (pt) pt.textContent = lang === 'zh' ? '快捷范围' : 'Presets';
  const yb = document.getElementById('presetYesterdayBtn');
  if (yb) yb.textContent = lang === 'zh' ? '昨日' : 'Yesterday';
  const ab = document.getElementById('calApplyBtn');
  if (ab) ab.textContent = lang === 'zh' ? '应用' : 'Apply';
  const newQuotaEl = document.getElementById('newQuotaPct');
  if (newQuotaEl) {
    newQuotaEl.placeholder = lang === 'zh' ? '留空自动均分 · 0 = 仅网页端不分配' : 'Blank = auto-equal · 0 = web-only (no share)';
  }
  const tpBtn = document.getElementById('togglePricingEditorBtn');
  if (tpBtn) tpBtn.textContent = lang === 'zh' ? '查看 / 自定义单价与倍率' : 'View / Edit rates & weights';
  const psIn = document.getElementById('pricingSearchInput');
  if (psIn) psIn.placeholder = lang === 'zh' ? '搜索模型（如 gemini-4 / opus / flash）' : 'Search models (e.g. gemini-4 / opus / flash)';
  const puCap = document.getElementById('pricingUnitCaption');
  if (puCap) puCap.textContent = lang === 'zh' ? '$/1M In / Out / Cache · 额度倍率 ×' : '$/1M In / Out / Cache · Quota weight ×';
  if (typeof renderPricingEditor === 'function' && document.getElementById('pricingEditorBox')?.classList.contains('open')) {
    renderPricingEditor();
  }
  const advSum = document.getElementById('advancedRulesSummary');
  if (advSum) advSum.textContent = lang === 'zh' ? '高级设置（时区 / 预警 / 离线 / 最低版本门禁 / 一键部署 Hook / 查看密码）' : 'Advanced (Timezone / Warn / Offline / Min Version / Deploy Hook / View Key)';
  const mqDesc = document.getElementById('masterCliGuideDesc');
  if (mqDesc) {
    mqDesc.textContent = lang === 'zh'
      ? '主号设备下次同步时领取刷新请求，10 分钟内有效。也可以在已绑定的主号或成员电脑上运行下方命令。'
      : 'The linked manager device picks up the request on its next sync. Requests expire in 10 minutes. To refresh immediately, run the command on a linked manager or member computer.';
  }
  const arSel = document.getElementById('autoRefreshSelect');
  if (arSel) {
    arSel.title = lang === 'zh' ? '页面自动刷新间隔' : 'Auto-refresh interval';
    arSel.setAttribute('aria-label', arSel.title);
    const offOpt = arSel.querySelector('option[value="0"]');
    if (offOpt) offOpt.textContent = lang === 'zh' ? '关闭' : 'Off';
  }
  const rfBtn = document.getElementById('refreshBtn');
  if (rfBtn) rfBtn.title = lang === 'zh' ? '立即刷新' : 'Refresh now';
  const updLine = document.getElementById('updatedLine');
  if (updLine) {
    updLine.title = lang === 'zh'
      ? '上次刷新看板的时间。成员数据来自 Stop Hook 或手动同步。'
      : 'Last board refresh time (members upload from Stop Hooks or a manually started sync --watch)';
  }
  const minVerEl = document.getElementById('setMinClientVer');
  if (minVerEl) {
    minVerEl.placeholder = lang === 'zh'
      ? '选择版本 / 输入筛选 / latest（留空不限制）'
      : 'Pick version / type to filter / latest (blank = off)';
  }
  const clearMinBtn = document.getElementById('clearMinClientVerBtn');
  if (clearMinBtn) {
    const lbl = lang === 'zh' ? '清空（不限制）' : 'Clear (unrestricted)';
    clearMinBtn.title = lbl;
    clearMinBtn.setAttribute('aria-label', lbl);
  }
  const toggleMinBtn = document.getElementById('toggleMinClientVerBtn');
  if (toggleMinBtn) {
    const lbl = lang === 'zh' ? '展开版本列表' : 'Toggle version list';
    toggleMinBtn.title = lbl;
    toggleMinBtn.setAttribute('aria-label', lbl);
  }
  syncCustomSelects();
  if (typeof syncMinClientVerUi === 'function') syncMinClientVerUi();
  if (typeof syncRulesControlsUi === 'function') syncRulesControlsUi();
  updateRangeTriggerLabel(lastBoardData?.window || null);
  updateAdminHeaderTitle();
  renderGuideBody();
  const dhUrlLbl = document.getElementById('deployHookUrlLbl');
  if (dhUrlLbl) dhUrlLbl.textContent = lang === 'zh' ? '一键云端部署 Hook URL（选填 · 仅 HTTPS）' : 'One-click Deploy Hook URL (optional · HTTPS only)';
  const dhHint = document.getElementById('deployHookHint');
  if (dhHint) dhHint.textContent = lang === 'zh'
    ? '保存后需手动确认才会发出部署请求。更换地址会清除原部署 Token。'
    : 'Deployment requires confirmation after saving. Changing the URL clears the previous deploy token.';
  const dhTokLbl = document.getElementById('deployHookTokenLbl');
  if (dhTokLbl) dhTokLbl.textContent = lang === 'zh' ? 'Deploy Hook Bearer Token（选填 · 仅服务端保存）' : 'Deploy Hook Bearer Token (optional · stored server-side only)';
  const dhClrBtn = document.getElementById('clearDeployHookTokenBtn');
  if (dhClrBtn) dhClrBtn.textContent = lang === 'zh' ? '清除已存 Token' : 'Clear saved token';
  const vkInp = document.getElementById('setViewKey');
  if (vkInp && !vkInp.dataset.customPlaceholder) {
    vkInp.placeholder = lang === 'zh' ? '留空不加密' : 'Leave blank for public';
  }
  const dhTokInp = document.getElementById('setDeployHookToken');
  if (dhTokInp && !pendingClearDeployHookToken) {
    dhTokInp.placeholder = lang === 'zh' ? '留空不传或保持已存 Token' : 'Leave blank or keep saved token';
  }
  const whSel = document.getElementById('setWebhookType');
  if (whSel) {
    const autoOpt = whSel.querySelector('option[value="auto"]');
    if (autoOpt) autoOpt.textContent = lang === 'zh' ? '自动识别' : 'Auto-detect';
    const ddOpt = whSel.querySelector('option[value="dingtalk"]');
    if (ddOpt) ddOpt.textContent = lang === 'zh' ? '钉钉' : 'DingTalk';
    const wcOpt = whSel.querySelector('option[value="wecom"]');
    if (wcOpt) wcOpt.textContent = lang === 'zh' ? '企业微信' : 'WeCom';
    updateCustomSelectTrigger(whSel);
  }
}

function renderGuideBody() {
  const el = document.getElementById('guideBody');
  if (!el) return;
  const zh = lang === 'zh';
  el.innerHTML =
    '<div class="guide-card"><strong>' + (zh ? '安装 CLI' : 'Install the CLI') + '</strong>' +
      '<p>' + (zh ? '需要 Git 和 Node.js ≥ 22.13。已从此仓库安装的成员可跳过这一步。' : 'Requires Git and Node.js ≥ 22.13. Skip this step if you installed from this repository.') + '</p>' +
      '<div class="code-block mono">' + esc(INSTALL_COMMAND) + '</div></div>' +
    '<div class="guide-card"><strong>' + (zh ? '用邀请绑定的邮箱登录 AGY' : 'Sign in to AGY with your invited email') + '</strong>' +
      '<p>' + (zh ? '将下方示例替换为管理员发来的邀请码。加入成功后会自动安装 Hook。' : 'Replace the example URI with your private invite. Joining installs the hooks automatically.') + '</p>' +
      '<div class="code-block mono">agy-family join "agyfam://join?d=..."</div></div>' +
    '<div class="guide-card"><strong>' + (zh ? '切换账号后' : 'After switching accounts') + '</strong>' +
      '<p>' + (zh ? '立即检查账号，避免将个人用量计入家庭组。' : 'Check the active account immediately to keep personal usage out of the family total.') + '</p>' +
      '<div class="code-block mono">agy-family account check</div></div>';
}

let hasLoadedBoard = false;
let boardReqSeq = 0;
let detailReqSeq = 0;
let topProgressDoneTimer = null;
let fetchDimTimer = null;

function setTopProgress(loading) {
  const bar = document.getElementById('topProgress');
  if (!bar) return;
  if (topProgressDoneTimer) {
    clearTimeout(topProgressDoneTimer);
    topProgressDoneTimer = null;
  }
  if (loading) {
    bar.classList.remove('finishing');
    bar.classList.add('active');
  } else {
    bar.classList.add('finishing');
    topProgressDoneTimer = setTimeout(() => {
      bar.classList.remove('active', 'finishing');
    }, 220);
  }
}

function buildBoardQueryParams() {
  const qs = new URLSearchParams({ period });
  if (period === 'custom' && customFrom) {
    qs.set('from', customFrom);
    qs.set('to', customTo || customFrom);
  }
  if (sourceFilter !== 'all') qs.set('source', sourceFilter);
  return qs;
}

function clearTabLoadingSpinners() {
  document.querySelectorAll('.seg-group button.is-tab-loading, .range-trigger.is-tab-loading').forEach((b) => {
    b.classList.remove('is-tab-loading');
  });
}

async function withBtnLoading(btn, fn) {
  if (!btn) return fn();
  if (btn.classList.contains('btn-loading')) return;
  btn.classList.add('btn-loading');
  btn.setAttribute('aria-busy', 'true');
  const prevDisabled = btn.disabled;
  btn.disabled = true;
  try {
    return await fn();
  } finally {
    btn.classList.remove('btn-loading');
    btn.removeAttribute('aria-busy');
    btn.disabled = prevDisabled || btn.dataset.seatFull === '1';
  }
}

function triggerReveal(el) {
  if (!el) return;
  el.classList.remove('agf-reveal');
  void el.offsetWidth;
  el.classList.add('agf-reveal');
}

function renderInitialSkeleton() {
  const hero = document.getElementById('heroTotalUsd');
  if (hero) hero.innerHTML = '<span class="skel" style="width:140px;height:26px"></span>';
  const heroSub = document.getElementById('heroCapContext');
  if (heroSub) heroSub.innerHTML = '<span class="skel" style="width:128px;height:12px"></span>';
  const qMain = document.getElementById('kpiQuotaMain');
  if (qMain) qMain.innerHTML = '<span class="skel" style="width:88px;height:22px;border-radius:999px"></span>';
  const qSub = document.getElementById('kpiQuotaSub');
  if (qSub) qSub.innerHTML = '<span class="skel" style="width:116px;height:12px"></span>';
  const cVal = document.getElementById('kpiCacheVal');
  if (cVal) cVal.innerHTML = '<span class="skel" style="width:78px;height:26px"></span>';
  const cSub = document.getElementById('kpiCacheSub');
  if (cSub) cSub.innerHTML = '<span class="skel" style="width:108px;height:12px"></span>';
  const mBody = document.getElementById('kpiMasterBody');
  if (mBody) mBody.innerHTML = '<div style="display:flex;flex-direction:column;gap:6px;margin-top:4px"><span class="skel" style="width:100%;height:12px"></span><span class="skel" style="width:82%;height:12px"></span></div>';
  const mSub = document.getElementById('kpiMasterSub');
  if (mSub) mSub.innerHTML = '<span class="skel" style="width:98px;height:12px"></span>';

  const tbody = document.getElementById('memberRows');
  if (tbody) {
    tbody.innerHTML = [0, 1].map(() =>
      '<tr>' +
        '<td><div class="member-cell"><span class="skel" style="width:8px;height:8px;border-radius:50%"></span><div><div class="skel" style="width:110px;height:13px;margin-bottom:6px"></div><div class="skel" style="width:74px;height:10px"></div></div></div></td>' +
        '<td><div class="meter-box"><div class="skel" style="width:100%;height:10px;margin-bottom:6px"></div><div class="skel" style="width:100%;height:5px;border-radius:999px"></div></div></td>' +
        '<td class="c"><div class="skel" style="display:block;margin:0 auto 5px;width:46px;height:14px"></div><div class="skel" style="display:block;margin:0 auto;width:64px;height:10px"></div></td>' +
        '<td class="c"><div class="skel" style="display:block;margin:0 auto 5px;width:60px;height:14px"></div><div class="skel" style="display:block;margin:0 auto;width:76px;height:10px"></div></td>' +
        '<td class="c"><div class="skel" style="display:block;margin:0 auto 5px;width:120px;height:13px"></div><div class="skel" style="display:block;margin:0 auto;width:54px;height:10px"></div></td>' +
      '</tr>'
    ).join('');
  }
  const ml = document.getElementById('modelList');
  if (ml) {
    ml.innerHTML = [86, 48].map((w) =>
      '<div class="model-row">' +
        '<div class="model-top"><span class="skel" style="width:124px;height:12px"></span><span class="skel" style="width:74px;height:12px"></span></div>' +
        '<div class="model-bar-bg"><span class="skel" style="width:' + w + '%;height:5px;display:block"></span></div>' +
      '</div>'
    ).join('');
  }
}

let boardInFlight = false;
let boardAbortCtrl = null;
let boardAuthGated = false;
let lastBoardEtag = '';
let lastBoardQueryKey = '';
let consecutiveBoardErrors = 0;
let lastExpandedDetailFp = '';

function computeMemberDetailFp(d, memberId) {
  if (!d || !memberId || !Array.isArray(d.members)) return '';
  const m = d.members.find((x) => x.id === memberId);
  if (!m) return '';
  return [
    d.period || '',
    d.source || 'all',
    d.window?.fromDate || '',
    d.window?.toDate || '',
    m.lastSeenAt || 0,
    m.usedTokens || 0,
    m.inputTokens || 0,
    m.outputTokens || 0,
    m.cacheReadTokens || 0,
    m.thinkingTokens || 0,
    m.steps || 0,
    m.usedUsd || 0,
    m.integrityFlags7d || 0,
    m.updateDeviceCount || 0,
    m.lock?.locked ? 1 : 0,
    m.quotaUsedPct || 0,
  ].join('|');
}

async function fetchBoard(opts) {
  const triggerBtn = opts && opts.triggerBtn ? opts.triggerBtn : null;
  const silent = Boolean(opts && opts.silent);
  if (silent && (boardInFlight || boardAuthGated)) return;
  if (!silent && boardAbortCtrl) {
    try { boardAbortCtrl.abort(); } catch {}
  }
  if (autoRefreshTimer) {
    clearTimeout(autoRefreshTimer);
    autoRefreshTimer = null;
  }

  const seq = ++boardReqSeq;
  const rfBtn = document.getElementById('refreshBtn');
  const dot = document.getElementById('syncDot');
  const shell = document.getElementById('app');
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timedOut = false;
  const timeoutId = ctrl ? setTimeout(() => { timedOut = true; try { ctrl.abort(); } catch {} }, 15000) : null;
  boardInFlight = true;
  boardAbortCtrl = ctrl;
  if (dot) dot.classList.add('fetching');

  if (!silent) {
    if (rfBtn) rfBtn.classList.add('spinning');
    setTopProgress(true);
    clearTabLoadingSpinners();
    if (triggerBtn) triggerBtn.classList.add('is-tab-loading');
    if (!hasLoadedBoard) {
      renderInitialSkeleton();
    } else if (shell) {
      if (fetchDimTimer) clearTimeout(fetchDimTimer);
      fetchDimTimer = setTimeout(() => {
        if (seq === boardReqSeq) shell.classList.add('is-fetching');
      }, 80);
    }
  }

  const qs = buildBoardQueryParams();
  const qsStr = qs.toString();
  const reqHeaders = viewHeaders();
  if (silent && hasLoadedBoard && lastBoardEtag && lastBoardQueryKey === qsStr) {
    reqHeaders['If-None-Match'] = lastBoardEtag;
  }
  try {
    const res = await fetch('/api/board?' + qsStr, {
      headers: reqHeaders,
      redirect: 'error',
      credentials: 'same-origin',
      cache: 'no-store',
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    if (seq !== boardReqSeq) return;
    if (res.status === 304 && hasLoadedBoard) {
      consecutiveBoardErrors = 0;
      boardAuthGated = false;
      lastBoardFetchedAt = Date.now();
      if (dot) {
        dot.classList.remove('error');
        dot.title = '';
      }
      const updEl = document.getElementById('updatedLine');
      if (updEl) {
        updEl.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      }
      return;
    }
    if (res.status === 401 || res.status === 429) {
      boardAuthGated = true;
      const errJson = await res.json().catch(() => ({}));
      const authMode = errJson.authMode || 'view-key';
      if (authMode === 'cli-only') {
        const lockSvg = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" style="color:var(--primary);margin-bottom:8px"><rect x="4" y="11" width="16" height="10" rx="2.5" stroke="currentColor" stroke-width="1.7"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
        document.getElementById('app').innerHTML =
          '<div class="gate">' + lockSvg +
            '<h2 style="font-size:17px;font-weight:600;margin:0">' + esc(lang === 'zh' ? '仅限家庭组成员访问' : 'Members-only family board') + '</h2>' +
            '<p style="color:var(--body);font-size:12.5px;line-height:1.6;margin:8px 0 14px">' +
              esc(lang === 'zh'
                ? '该看板已启用 CLI 零密码鉴权，无需输入密码。请在已加入家庭组的电脑终端执行：'
                : 'This board uses passwordless CLI authentication. Run the command below on any enrolled device:') +
            '</p>' +
            '<div style="display:flex;align-items:center;gap:8px;margin-bottom:14px">' +
              '<div class="code-block mono" style="flex:1;margin:0;text-align:left">agy-family open</div>' +
              '<button type="button" class="btn btn-primary" id="copyOpenCmdBtn" style="flex-shrink:0">' + esc(lang === 'zh' ? '复制' : 'Copy') + '</button>' +
            '</div>' +
            '<div style="font-size:11.5px;color:var(--muted);margin-bottom:14px">' +
              esc(lang === 'zh'
                ? '或手机临时访问：在电脑运行 agy-family open --link 生成一次性链接。'
                : 'On mobile? Run "agy-family open --link" on desktop for a 5-minute single-use link.') +
            '</div>' +
            '<details class="adv-details" style="text-align:left"><summary>' + esc(lang === 'zh' ? '管理员应急密钥解锁' : 'Manager emergency key unlock') + '</summary>' +
              '<div class="adv-details-body">' +
                '<div class="field"><input id="gateAdminKey" type="password" class="mono" placeholder="adm_..." /></div>' +
                '<button type="button" class="btn btn-sm btn-primary" id="gateAdminUnlockBtn">' + esc(lang === 'zh' ? '验证并进入' : 'Unlock') + '</button>' +
                '<div id="gateAdminErr" class="msg-line" style="color:var(--danger)"></div>' +
              '</div>' +
            '</details>' +
          '</div>';
        document.getElementById('copyOpenCmdBtn')?.addEventListener('click', async () => {
          try {
            await copyText('agy-family open');
            showToast(lang === 'zh' ? '已复制 agy-family open' : 'Copied agy-family open');
          } catch {}
        });
        document.getElementById('gateAdminUnlockBtn')?.addEventListener('click', async () => {
          const btn = document.getElementById('gateAdminUnlockBtn');
          const keyVal = (document.getElementById('gateAdminKey')?.value || '').trim();
          const errEl = document.getElementById('gateAdminErr');
          if (errEl) errEl.textContent = '';
          if (!keyVal) return;
          await withBtnLoading(btn, async () => {
            const r = await fetch('/api/auth/admin-session', {
              method: 'POST',
              credentials: 'same-origin',
              redirect: 'error',
              headers: { 'Content-Type': 'application/json', 'X-Admin-Key': keyVal, 'X-Requested-With': 'agy-family' },
              body: '{}',
            });
            const j = await r.json().catch(() => ({}));
            if (!r.ok) {
              if (errEl) errEl.textContent = j.error || 'Invalid admin key';
              return;
            }
            location.reload();
          });
        });
        document.getElementById('gateAdminKey')?.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') document.getElementById('gateAdminUnlockBtn')?.click();
        });
        return;
      }

      document.getElementById('app').innerHTML =
        '<div class="gate"><h2 style="font-size:16px;font-weight:600">' + esc(lang === 'zh' ? '需要家庭组查看密码' : 'Family group view key required') +
        '</h2><p style="color:var(--body);font-size:12.5px;margin:8px 0 14px">' +
        esc(res.status === 429 ? (errJson.error || 'Too many attempts, please retry shortly.') : (lang === 'zh' ? '该家庭组看板已开启查看密码保护。' : 'This board is protected by a shared view key.')) +
        '</p><div class="field"><input id="vk" type="password" class="mono" placeholder="View Key" /></div>' +
        '<button class="btn btn-primary" id="vkSubmit">' + esc(lang === 'zh' ? '进入看板' : 'Continue') + '</button></div>';
      document.getElementById('vkSubmit').addEventListener('click', () => {
        const v = document.getElementById('vk').value.trim();
        localStorage.setItem('agf_view_key', v);
        location.reload();
      });
      return;
    }
    if (!res.ok) {
      throw new Error('HTTP ' + res.status);
    }
    const data = await res.json();
    if (seq !== boardReqSeq) return;
    consecutiveBoardErrors = 0;
    boardAuthGated = false;
    lastBoardEtag = res.headers.get('etag') || '';
    lastBoardQueryKey = qsStr;
    if (dot) {
      dot.classList.remove('error');
      dot.title = '';
    }
    if (data.viewer) {
      isAdminSession = Boolean(data.viewer.isAdmin);
      if (data.viewer.memberId && !myMemberId) {
        myMemberId = data.viewer.memberId;
      }
    }
    const isTabOrManual = !silent && hasLoadedBoard;
    hasLoadedBoard = true;
    lastBoardFetchedAt = Date.now();
    lastBoardData = data;
    renderBoard(data, { silent });
    if (isTabOrManual) {
      triggerReveal(document.getElementById('memberRows'));
      triggerReveal(document.getElementById('modelList'));
    }
    if (expandedMemberId) {
      const nextFp = computeMemberDetailFp(data, expandedMemberId);
      if (!silent || !lastExpandedDetailFp || nextFp !== lastExpandedDetailFp) {
        lastExpandedDetailFp = nextFp;
        loadMemberDetail(expandedMemberId, { silent });
      }
    } else {
      lastExpandedDetailFp = '';
    }
  } catch (err) {
    if (seq === boardReqSeq && (timedOut || err?.name !== 'AbortError')) {
      consecutiveBoardErrors += 1;
      if (dot) {
        dot.classList.add('error');
        dot.title = lang === 'zh'
          ? '刷新失败（' + (timedOut ? '请求超时' : (err?.message || '网络异常')) + '），将自动重试'
          : 'Refresh failed (' + (timedOut ? 'timeout' : (err?.message || 'network error')) + '), retrying automatically';
      }
    }
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    if (seq === boardReqSeq) {
      boardInFlight = false;
      if (boardAbortCtrl === ctrl) boardAbortCtrl = null;
      if (dot) dot.classList.remove('fetching');
      if (!silent) {
        if (fetchDimTimer) {
          clearTimeout(fetchDimTimer);
          fetchDimTimer = null;
        }
        if (shell) shell.classList.remove('is-fetching');
        clearTabLoadingSpinners();
        setTopProgress(false);
        if (rfBtn) setTimeout(() => rfBtn.classList.remove('spinning'), 220);
      }
      if (!boardAuthGated) scheduleAutoRefresh();
    }
  }
}
`;
}
