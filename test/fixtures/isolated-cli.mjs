// Preload for CLI subprocess tests. Use the fixture profile and loopback board only.
import childProcess from 'node:child_process';
import os from 'node:os';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';

os.homedir = () => process.env.AGY_TEST_PROFILE;
// Never let the fixture run an agy from the developer's PATH or another profile.
process.env.AGY_BIN = join(os.homedir(), '.gemini', 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy');
const disallowNativeProbe = () => { throw new Error('Native credential and quota probes are disabled in CLI tests'); };
childProcess.execFileSync = disallowNativeProbe;
childProcess.spawn = disallowNativeProbe;
// Use a mock executable for account-only fixtures on macOS and Windows. No
// real CLI, credentials, or external services are accessed by these tests.
const login = join(os.homedir(), 'fixture-login');
if (existsSync(login)) {
  process.env.AGY_BIN = process.execPath;
  const mock = () => { throw new Error('Unexpected subprocess'); };
  mock[promisify.custom] = async (exe, args) => {
    if (exe !== process.execPath) throw new Error('Unexpected executable');
    const command = args.join(' ');
    appendFileSync(join(os.homedir(), 'fixture-calls'), command + '\n');
    if (process.env.AGY_TEST_EMPTY_QUOTA && ['usage --json', 'usage'].includes(command)) {
      return { stdout: '', stderr: '' };
    }
    if (command === 'usage --json') {
      const groups = [{ buckets: [{ id: 'gemini-weekly', remaining_fraction: 0.78 }] }];
      return { stdout: JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups } } }), stderr: '' };
    }
    if (command !== 'login --status') throw new Error('Unexpected AGY command');
    return { stdout: 'Signed in as ' + readFileSync(login, 'utf8') + ' (Google OAuth).', stderr: '' };
  };
  childProcess.execFile = mock;
  childProcess.spawn = (exe, args, options) => {
    if (exe !== process.execPath || options.env.AGY_FAMILY_HOOK_CHILD !== '1') throw new Error('Unexpected Hook command');
    appendFileSync(join(os.homedir(), 'fixture-hook'), JSON.stringify(args.slice(1)) + '\n');
    return { unref() {} };
  };
}
syncBuiltinESMExports();
const fetchLocal = globalThis.fetch;
const allowedOrigins = new Set(String(process.env.AGY_TEST_BOARD_ORIGIN || '').split(',').filter(Boolean));
globalThis.fetch = (url, options) => {
  if (!allowedOrigins.has(new URL(url).origin)) throw new Error('External network disabled in CLI tests');
  return fetchLocal(url, options);
};
