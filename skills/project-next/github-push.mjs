// One interactive Windows request, one confirmed GitHub branch update.
// No CLI options, saved approvals, shell interpolation or automatic retries.
import childProcess from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dialog = String.raw`
$ErrorActionPreference = 'Stop'
if (-not [Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) { exit 2 }
Add-Type -AssemblyName System.Windows.Forms
$result = [System.Windows.Forms.MessageBox]::Show(
  $env:AUTOSKILLS_PUSH_DISPLAY, 'AutoSkills — 确认推送到 GitHub',
  [System.Windows.Forms.MessageBoxButtons]::YesNo,
  [System.Windows.Forms.MessageBoxIcon]::Warning,
  [System.Windows.Forms.MessageBoxDefaultButton]::Button2)
if ($result -ne [System.Windows.Forms.DialogResult]::Yes) { exit 3 }
[Console]::Write('confirmed')
`;

function run(exe, args, env, timeout = 15000) {
  const result = childProcess.spawnSync(exe, args, {
    env, shell: false, windowsHide: true, timeout, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // Git errors may contain credentials. Do not print raw diagnostics.
  if (result.error || result.signal || result.status !== 0 || typeof result.stdout !== 'string') {
    throw Error('命令失败或超时');
  }
  return result.stdout.replace(/\r?\n$/, '');
}

function assertInteractive() {
  const e = process.env;
  if (process.platform !== 'win32' || !e.CODEX_THREAD_ID || e.AUTOSKILLS_UNATTENDED ||
      e.CI || e.SSH_CONNECTION || e.SSH_TTY || e.GITHUB_ACTIONS || process.argv.length !== 2) {
    throw Error('仅限 Windows 本地交互式 Codex，不接受命令行参数。');
  }
}

function snapshot(git) {
  const root = git('rev-parse', '--show-toplevel');
  const url = git('config', '--get-all', 'remote.origin.url');
  const ref = git('symbolic-ref', '--quiet', 'HEAD');
  const oid = git('rev-parse', '--verify', 'HEAD^{commit}');
  const unsafeDisplay = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;
  if (unsafeDisplay.test(root) || path.relative(process.cwd(), root) !== '') {
    throw Error('请在目标仓库根目录发起请求。');
  }
  if (!/^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,104}$/.test(url) ||
      /\/\.+(?:git)?$/i.test(url) || git('remote', 'get-url', '--all', 'origin') !== url) {
    throw Error('需要唯一、无凭据且未经改写的 GitHub HTTPS origin。');
  }
  if (!/^refs\/heads\/[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/.test(ref) ||
      !/^[0-9a-f]{40}$/.test(oid) || git('check-ref-format', ref) !== '') {
    throw Error('需要有效的当前分支和完整提交号。');
  }
  // An explicit URL may itself name a remote. pushInsteadOf can also change the destination.
  const keys = git('config', '--null', '--name-only', '--list').split('\0');
  if (keys.some(key => /^url\..*\.(push)?insteadof$/is.test(key) ||
      /^remote\.https:\/\//i.test(key) || /^http\..+\.followredirects$/is.test(key))) {
    throw Error('检测到 Git 地址改写、地址同名远端或按地址设置的重定向，停止推送。');
  }
  return { root, url, ref, oid };
}

export function main() {
  assertInteractive();
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never',
    GIT_ASKPASS: '', GIT_ALLOW_PROTOCOL: 'https', GIT_NO_REPLACE_OBJECTS: '1' };
  const system = path.join(process.env.SystemRoot, 'System32');
  const gitExe = run(path.join(system, 'where.exe'), ['$PATH:git.exe'], env).split(/\r?\n/)[0];
  if (!path.isAbsolute(gitExe)) throw Error('未找到 Git。');
  const git = (...args) => run(gitExe, ['-c', 'http.followRedirects=false', '-c', 'core.askPass=', ...args], env, 120000);
  const target = snapshot(git);
  const { root, url, ref, oid } = target;
  const display = [
    '是否仅推送这一次？请核对项目、地址和提交。', '',
    '本地仓库  ' + root, '目标地址  ' + url, '目标分支  ' + ref, '提交  ' + oid, '',
    '将发送该提交及远端缺少的历史。选“否”或等待两分钟取消。',
  ].join('\r\n');
  let reply;
  try {
    reply = run(path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', dialog],
      { ...env, AUTOSKILLS_PUSH_DISPLAY: display }, 120000);
  } catch {
    throw Error('未获得窗口确认（取消、不可用或超时），没有推送。');
  }
  if (reply !== 'confirmed') throw Error('未获得窗口确认，没有推送。');
  assertInteractive();
  if (JSON.stringify(snapshot(git)) !== JSON.stringify(target)) {
    throw Error('确认期间仓库、地址、分支或提交发生变化，没有推送。');
  }
  try {
    // Force an object expression. A plain hex string could also be a local ref name.
    git('push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no', '--', url, oid + '^{commit}:' + ref);
    if (git('ls-remote', '--exit-code', '--refs', '--', url, ref) !== oid + '\t' + ref) throw Error();
  } catch {
    throw Error('已经尝试一次推送，远端结果未核实。请检查分支、权限或本人登录状态，不自动重试。');
  }
  return '远端已核实 ' + url + ' ' + ref + ' ' + oid;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(main());
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
