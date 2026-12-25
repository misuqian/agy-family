import { readFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { normalizeCommitHash } from '../../core/src/version.mjs';

function readText(path) {
  try { return readFileSync(path, 'utf8').trim(); } catch { return ''; }
}

// Read only agy-family's own checkout. Stop can run inside an unrelated
// project, so never walk up from cwd or use the caller's Git environment.
export function readSourceCommit(packageRoot) {
  try {
    let gitDir = join(packageRoot, '.git');
    const entry = statSync(gitDir, { throwIfNoEntry: false });
    if (!entry) {
      const pkg = JSON.parse(readText(join(packageRoot, 'package.json')));
      return pkg.name === 'agy-family' ? normalizeCommitHash(pkg.gitHead) : '';
    }
    if (entry.isFile()) {
      const target = /^gitdir: (.+)$/.exec(readText(gitDir));
      if (!target) return '';
      gitDir = resolve(packageRoot, target[1]);
    }
    const head = readText(join(gitDir, 'HEAD'));
    if (!head.startsWith('ref: ')) return normalizeCommitHash(head);
    const ref = head.slice(5);
    if (!ref.startsWith('refs/heads/') || ref.includes('..') || /[\\:\s]/.test(ref)) return '';
    const common = resolve(gitDir, readText(join(gitDir, 'commondir')) || '.');
    const loose = readText(join(common, ref));
    if (loose) return normalizeCommitHash(loose);
    for (const line of readText(join(common, 'packed-refs')).split(/\r?\n/)) {
      const [hash, name] = line.split(' ');
      if (name === ref) return normalizeCommitHash(hash);
    }
  } catch { /* A missing or unreadable revision must not block sync. */ }
  return '';
}

// Only invoked by an explicit sync --update. Do not inherit another
// repository's index/worktree when the CLI is launched from a Git hook.
export function updateSourceCheckout(packageRoot) {
  if (!statSync(join(packageRoot, '.git'), { throwIfNoEntry: false })) {
    throw new Error('当前 CLI 未关联 Git 源码，请在克隆的 agy-family 目录运行 npm link。');
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:GIT_|AGY_FAMILY_)/i.test(name)));
  env.GIT_TERMINAL_PROMPT = '0';
  const git = (args, message, timeout = 5_000) => {
    const res = spawnSync('git', args, {
      cwd: packageRoot, env, encoding: 'utf8', shell: false, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'], timeout,
    });
    if (res.error?.code === 'ENOENT') throw new Error('未找到 Git。');
    if (res.status !== 0) throw new Error(message);
    return res.stdout.trim();
  };
  const checkClean = () => {
    if (git(['status', '--porcelain', '--untracked-files=normal'], '无法检查源码目录。')) {
      throw new Error('agy-family 有未提交的改动，请先处理后再更新。');
    }
  };
  const currentBranch = () => git(['symbolic-ref', '--quiet', 'HEAD'], '请先在 agy-family 中切换到要更新的分支。');
  const branch = currentBranch();
  if (!branch.startsWith('refs/heads/')) throw new Error('无法识别当前源码分支。');
  checkClean();
  const url = git(['remote', 'get-url', 'origin'], '未配置 origin。');
  if (!/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)misuqian\/agy-family(?:\.git)?\/?$/i.test(url)) {
    throw new Error('请确认 agy-family 的 origin 指向 github.com/misuqian/agy-family。');
  }
  const before = readSourceCommit(packageRoot);
  if (!before) throw new Error('无法读取当前提交号。');
  const target = 'refs/remotes/origin/' + branch.slice('refs/heads/'.length);
  git(['fetch', '--no-tags', '--no-recurse-submodules', 'origin', branch + ':' + target],
    '拉取失败，请检查网络和 origin 上的同名分支。', 30_000);
  const after = normalizeCommitHash(git(['rev-parse', '--verify', target + '^{commit}'], '无法读取远端提交号。'));
  if (!after || currentBranch() !== branch || readSourceCommit(packageRoot) !== before) {
    throw new Error('拉取期间分支或提交发生变化，请重试。');
  }
  if (before === after) return { before, after };
  checkClean();
  git(['merge-base', '--is-ancestor', before, after], '本地有独立提交，无法快进，请先处理分支差异。');
  git(['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', after], '无法安全快进，请检查源码目录。', 15_000);
  return { before, after };
}
