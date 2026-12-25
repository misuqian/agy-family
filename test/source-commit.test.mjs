import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { readSourceCommit, updateSourceCheckout } from '../packages/cli/src/source-commit.mjs';
import { normalizeCommitHash } from '../packages/core/src/version.mjs';
import { adminApiRequest } from '../packages/cli/src/host.mjs';
import { startNodeServer } from '../packages/server-node/src/server.mjs';

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agy-family-source-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('commit metadata stays scoped to the installed package, including worktrees and detached HEAD', t => {
  const dir = workspace(t);
  const main = join(dir, '.git');
  const worktree = join(main, 'worktrees', 'member');
  const source = join(dir, 'member');
  mkdirSync(worktree, { recursive: true });
  mkdirSync(source);
  writeFileSync(join(main, 'HEAD'), 'f'.repeat(40));
  assert.equal(readSourceCommit(source), '', 'never search a parent project');
  assert.throws(() => updateSourceCheckout(source), /未关联 Git/);
  const first = 'a'.repeat(40), second = 'b'.repeat(64);
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'agy-family', gitHead: first }));
  assert.equal(readSourceCommit(source), first);
  writeFileSync(join(source, '.git'), 'gitdir: ../.git/worktrees/member\n');
  writeFileSync(join(worktree, 'commondir'), '../..\n');
  writeFileSync(join(worktree, 'HEAD'), 'ref: refs/heads/release/main\n');
  writeFileSync(join(main, 'packed-refs'), second + ' refs/heads/release/main\n');
  assert.equal(readSourceCommit(source), second);
  mkdirSync(join(main, 'refs', 'heads', 'release'), { recursive: true });
  writeFileSync(join(main, 'refs', 'heads', 'release', 'main'), first);
  assert.equal(readSourceCommit(source), first);
  writeFileSync(join(worktree, 'HEAD'), second);
  assert.equal(readSourceCommit(source), second);
  writeFileSync(join(worktree, 'HEAD'), 'ref: refs/heads/../../HEAD');
  assert.equal(readSourceCommit(source), '');
  for (const v of [null, false, [first], '0000000', '0'.repeat(40), first + 'x', 'x'.repeat(64)]) {
    assert.equal(normalizeCommitHash(v), '');
  }
});

test('only sync --update fast-forwards the CLI and runs the new source once before reporting', {
  skip: process.platform === 'win32' || spawnSync('git', ['--version']).status !== 0,
}, async t => {
  const dir = workspace(t);
  const remote = join(dir, 'upstream'), source = join(dir, 'installed'), bin = join(dir, 'bin');
  for (const d of [remote, bin]) mkdirSync(d);
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, AGY_TEST_PROFILE: dir,
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[k];
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgSign=false', ...args], { cwd, env, encoding: 'utf8' }).trim();
  const commit = (cwd, message) => {
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-qm', message);
    return git(cwd, 'rev-parse', 'HEAD');
  };
  git(remote, 'init', '-q', '-b', 'feature/member');
  for (const pkg of ['cli', 'core', 'server-core', 'server-node']) {
    cpSync(new URL('../packages/' + pkg, import.meta.url), join(remote, 'packages', pkg), { recursive: true });
  }
  const first = commit(remote, 'first');
  git(dir, 'clone', '-q', remote, source);
  const entry = 'packages/cli/bin/agy-family.mjs';
  const upstream = join(remote, entry);
  writeFileSync(upstream, readFileSync(upstream, 'utf8') + '\nconsole.log("updated CLI executed");\n');
  const second = commit(remote, 'second');
  const calls = join(dir, 'git-calls');
  writeFileSync(calls, '');
  // Only the URL display is stubbed. Fetch and merge run against a local Git clone.
  writeFileSync(join(bin, 'git'), [
    '#!/bin/sh',
    'echo "$1" >> "$TEST_GIT_CALLS"',
    'if [ "$1" = remote ] && [ "$TEST_ORIGIN" = trusted ]; then echo https://github.com/misuqian/agy-family.git; exit 0; fi',
    'PATH="$TEST_PATH" exec git "$@"',
  ].join('\n'), { mode: 0o700 });
  const agy = join(bin, 'agy');
  writeFileSync(agy, [
    '#!/bin/sh',
    'echo "$*" >> "$HOME/agy-calls"',
    'case "$*" in',
    '  "login --status") echo "Signed in as member@example.test (Google OAuth)." ;;',
    '  "usage --json") echo \'{"groups":[{"buckets":[{"id":"gemini-weekly","remaining_fraction":0.80}]}]}\' ;;',
    '  *) exit 1 ;;',
    'esac',
  ].join('\n'), { mode: 0o700 });
  const server = await startNodeServer({ host: '127.0.0.1', port: 0, dbPath: ':memory:', adminKey: 'fixture' });
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.port;
  const created = await adminApiRequest({ url, adminKey: 'fixture', path: '/api/admin/members', method: 'POST',
    body: { name: 'Member', email: 'member@example.test' } });
  const cliEnv = { ...env, TEST_PATH: env.PATH, PATH: bin + ':' + env.PATH, AGY_BIN: agy, TEST_GIT_CALLS: calls,
    GIT_DIR: join(remote, '.git'), TEST_ORIGIN: 'trusted' };
  const run = (...args) => promisify(execFile)(process.execPath, [join(source, entry), ...args],
    { cwd: remote, env: cliEnv, timeout: 20000 });
  const payload = () => JSON.parse(readFileSync(join(dir, '.config', 'agy-family', 'last-payload.json'), 'utf8'));
  await run('join', created.inviteUri);
  assert.equal(payload().client.commitHash, first);
  await run('sync');
  assert.equal(readFileSync(calls, 'utf8'), '');
  await assert.rejects(run('sync', '--dry-run', '--update'), /--dry-run/);
  cliEnv.AGY_FAMILY_HOOK_CHILD = '1';
  await assert.rejects(run('sync', '--update'), /Hook/);
  delete cliEnv.AGY_FAMILY_HOOK_CHILD;
  assert.equal(readFileSync(calls, 'utf8'), '');
  git(source, 'switch', '--detach', '-q');
  await assert.rejects(run('sync', '--update'), /切换到要更新的分支/);
  assert.equal(readSourceCommit(source), first);
  assert.doesNotMatch(readFileSync(calls, 'utf8'), /fetch/);
  git(source, 'switch', '-q', 'feature/member');
  cliEnv.TEST_ORIGIN = 'unknown';
  await assert.rejects(run('sync', '--update'), /origin/);
  assert.doesNotMatch(readFileSync(calls, 'utf8'), /fetch/);
  cliEnv.TEST_ORIGIN = 'trusted';
  const res = await run('sync', '--update', '--refresh-quota');
  assert.match(res.stdout, /updated CLI executed/);
  assert.equal(payload().client.commitHash, second);
  assert.equal(readSourceCommit(source), second);
  assert.equal((readFileSync(calls, 'utf8').match(/fetch/g) || []).length, 1);
  assert.deepEqual(readFileSync(join(dir, 'agy-calls'), 'utf8').trim().split('\n'), ['login --status', 'usage --json', 'usage --json']);
  const board = await (await fetch(url + '/api/board')).json();
  assert.equal(board.members[0].lastClientCommitHash, second);
  assert.equal(board.members[0].recentDevices[0].clientCommitHash, second);
  assert.match((await run('sync', '--update')).stdout, /已是最新提交/);
  writeFileSync(join(source, 'work.txt'), 'keep');
  await assert.rejects(run('sync', '--update'), /未提交/);
  assert.equal(readFileSync(join(source, 'work.txt'), 'utf8'), 'keep');
  const local = commit(source, 'local');
  writeFileSync(join(remote, 'remote.txt'), 'remote');
  commit(remote, 'third');
  await assert.rejects(run('sync', '--update'), /无法快进/);
  assert.equal(readSourceCommit(source), local);
  assert.equal(payload().client.commitHash, local, 'update failures still sync the local revision');
});
