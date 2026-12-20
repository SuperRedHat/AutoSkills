// One interactive Windows request, one confirmed GitHub branch update.
// No CLI options, saved approvals, shell interpolation or automatic retries.
import childProcess from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
// The push itself may take longer than any other Git call; the rest keep the two minutes they had.
const GIT_TIMEOUT_MS = 120000;
const PUSH_TIMEOUT_MS = 600000;
const unsafeDisplay = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;
// Caller variables that pick another repository, config, Git program or certificate check (GIT_, SSL_CERT_),
// that write keys or traces (SSLKEYLOGFILE, GCM_TRACE), or that load code into Git's TLS library (OPENSSL_: its
// config can name a module to load), into PowerShell or into a .NET credential helper (COR_, CORECLR_, COMPLUS_,
// DOTNET_, APPDOMAIN_MANAGER_, PSModulePath); and the names this entry sets itself. Windows names ignore case,
// so they are matched that way. PATH, the profile folders and the proxy variables stay: Git cannot work without
// the first two, and the proxy is shown in the window.
// Git for Windows also starts its own sh for a credential helper (tried: one named in the config, as the stock
// "manager" is, a ! command line and a .cmd file) and for hooks, and its own perl for hooks written in Perl.
// Measured on Git 2.42.0.windows.2 with bash 5.2.15 and perl 5.36.1 (AS3-418): planted code runs there through
// SHELLOPTS=xtrace with PS4, an exported function (BASH_FUNC_name%%), BASH_ENV (bash hooks), CDPATH (a hook
// that steps into a folder) and PERL5OPT with PERLLIB or PERL5DB. sh, bash and perl try to load the library
// LD_PRELOAD names when they start (tried with a missing file only: each ends with a fatal error before it
// runs anything, and Git goes on as if the hook had passed). sh runs a .cmd helper with the program ComSpec
// names, so ComSpec is set from the system folder like SystemRoot. ENV, PROMPT_COMMAND and PERL5LIB (Git
// unsets it) ran nothing in that measurement and BASHOPTS was not tried; they go as the same family. Plain Git
// asks through SSH_ASKPASS when GIT_ASKPASS is not set; here GIT_ASKPASS is set, and the name goes as well.
// Not dropped: the variables of interpreters Git does not bring (NODE_OPTIONS, PYTHONPATH and the like, for hooks
// in those languages), MSYS and CYGWIN (error_start ran nothing in the one crash tried), CURL_SSL_BACKEND (it
// did not change the TLS library of this Git), and the folders HOME, HOMEDRIVE with HOMEPATH and XDG_CONFIG_HOME,
// which choose the global Git config: a value the user keeps there cannot be told from one a caller sets.
const droppedEnv = /^(GIT_.*|OPENSSL_.*|SSL_CERT_FILE|SSL_CERT_DIR|SSLKEYLOGFILE|GCM_TRACE.*|COR_.*|CORECLR_.*|COMPLUS_.*|DOTNET_.*|APPDOMAIN_MANAGER_.*|PSModulePath|BASH_.*|BASHOPTS|SHELLOPTS|ENV|PS4|PROMPT_COMMAND|CDPATH|LD_PRELOAD|PERL5.*|PERLLIB|SSH_ASKPASS.*|ComSpec|SystemRoot|windir|GCM_INTERACTIVE|AUTOSKILLS_PUSH_DISPLAY)$/is;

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

function run(exe, args, env, timeout = 15000, unsetIsEmpty = false) {
  const result = childProcess.spawnSync(exe, args, {
    env, shell: false, windowsHide: true, timeout, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // git config exits 1 and prints nothing when the key is not set.
  if (unsetIsEmpty && result.status === 1 && !result.error && !result.signal && !result.stdout) return '';
  // Git errors may contain credentials. Do not print raw diagnostics.
  if (result.error || result.signal || result.status !== 0 || typeof result.stdout !== 'string') {
    throw Object.assign(Error('命令失败或超时'), { timedOut: result.error?.code === 'ETIMEDOUT' });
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

/** The folder Windows loaded ntdll.dll from. Unlike SystemRoot, a caller cannot point it elsewhere. */
function systemDirectory() {
  const report = process.report;
  // Where Node knows the switch, leave the network out of the report: only the list of loaded files is read.
  const known = Boolean(report) && 'excludeNetwork' in report;
  const before = known ? report.excludeNetwork : undefined;
  let files;
  try {
    if (known) report.excludeNetwork = true;
    files = report.getReport().sharedObjects;
  } catch {
    files = null;
  } finally {
    if (known) report.excludeNetwork = before;
  }
  const ntdll = Array.isArray(files) && files.find(file => typeof file === 'string' &&
    /^[A-Za-z]:\\(?:[^\\]+\\)*(?:System32|SysWOW64)\\ntdll\.dll$/i.test(file));
  if (!ntdll || unsafeDisplay.test(ntdll)) throw Error('无法确定 Windows 系统目录，没有推送。');
  return path.dirname(ntdll);
}

/** The caller's value of a variable, whatever the case of its name (where two spellings exist, the one a child gets). */
function envValue(name) {
  const key = Object.keys(process.env).filter(k => k.toLowerCase() === name.toLowerCase()).sort()[0];
  return key ? String(process.env[key] ?? '') : '';
}

/**
 * Scheme (as it is written), host and port of a proxy setting; a user name or password is never shown. Only the plain forms are
 * read (scheme://user:password@host:port, with the scheme and the user part optional, and no @ / \ ? # or
 * blank inside the user part), so that this reading and curl's cannot differ; anything else stops the push.
 */
function shownProxy(value) {
  const text = value.trim();
  if (!text) return '';
  const found = unsafeDisplay.test(value) ? null :
    /^(?:([A-Za-z][A-Za-z0-9+.-]*):\/\/)?(?:[^\s/\\@?#]*@)?([A-Za-z0-9._-]+|\[[0-9A-Fa-f:.]+\])(?::([0-9]{1,5}))?\/?$/.exec(text);
  if (!found) throw Error('无法识别 Git 将使用的代理，停止推送。');
  return (found[1] || 'http') + '://' + found[2].toLowerCase() + (found[3] ? ':' + found[3] : '');
}

function snapshot(git, gitConfig) {
  const root = git('rev-parse', '--show-toplevel');
  const url = git('config', '--get-all', 'remote.origin.url');
  const ref = git('symbolic-ref', '--quiet', 'HEAD');
  const oid = git('rev-parse', '--verify', 'HEAD^{commit}');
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
  // An explicit URL may itself name a remote. pushInsteadOf can also change the destination, and
  // http.curloptResolve can send the host name to another address.
  const keys = git('config', '--null', '--name-only', '--list').split('\0');
  if (keys.some(key => /^url\..*\.(push)?insteadof$/is.test(key) ||
      /^remote\.https:\/\//i.test(key) || /^http\..+\.followredirects$/is.test(key) ||
      /^http\.(.+\.)?curloptresolve$/is.test(key))) {
    throw Error('检测到 Git 地址改写、地址同名远端、按地址设置的重定向或指定解析，停止推送。');
  }
  // http.<url>.sslVerify outranks any -c option, so ask Git which value applies to this URL. Not set (nothing
  // printed) and true keep the check; anything else stops here, and so does a value Git cannot read.
  if (!['', 'true'].includes(gitConfig('--bool', '--get-urlmatch', 'http.sslverify', url))) {
    throw Error('Git 对该地址关闭了证书校验，停止推送。');
  }
  // A proxy is allowed and shown. Git asks its config first, then the variables curl reads. An exception list
  // (NO_PROXY) is not read here, and an http.proxy set to nothing (Git then uses no proxy) reads like one that is
  // not set: a proxy may be shown that Git will not use for this host, never the other way round.
  const proxy = shownProxy(gitConfig('--get-urlmatch', 'http.proxy', url) ||
    envValue('HTTPS_PROXY') || envValue('ALL_PROXY'));
  return { root, url, ref, oid, proxy };
}

export function main() {
  assertInteractive();
  const system = systemDirectory();
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !droppedEnv.test(key))),
    SystemRoot: path.dirname(system), windir: path.dirname(system), ComSpec: path.join(system, 'cmd.exe'),
    GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never',
    GIT_ASKPASS: '', GIT_ALLOW_PROTOCOL: 'https', GIT_NO_REPLACE_OBJECTS: '1',
  };
  const gitExe = run(path.join(system, 'where.exe'), ['$PATH:git.exe'], env).split(/\r?\n/)[0];
  if (!path.isAbsolute(gitExe) || unsafeDisplay.test(gitExe)) throw Error('未找到 Git。');
  const prefix = ['-c', 'http.followRedirects=false', '-c', 'core.askPass='];
  const git = (...args) => run(gitExe, [...prefix, ...args], env, GIT_TIMEOUT_MS);
  const gitConfig = (...args) => run(gitExe, [...prefix, 'config', ...args], env, GIT_TIMEOUT_MS, true);
  const target = snapshot(git, gitConfig);
  const { root, url, ref, oid, proxy } = target;
  const display = [
    '是否仅推送这一次？请核对项目、地址和提交。', '',
    '本地仓库  ' + root, '目标地址  ' + url, '目标分支  ' + ref, '提交  ' + oid,
    '所用 Git  ' + gitExe, ...(proxy ? ['经代理  ' + proxy] : []), '',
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
  if (JSON.stringify(snapshot(git, gitConfig)) !== JSON.stringify(target)) {
    throw Error('确认期间仓库、地址、分支、提交或代理发生变化，没有推送。');
  }
  const unverified = '已经尝试一次推送，远端结果未核实。请检查分支、权限或本人登录状态，不自动重试。';
  try {
    // Force an object expression. A plain hex string could also be a local ref name.
    run(gitExe, [...prefix, 'push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no', '--', url, oid + '^{commit}:' + ref],
      env, PUSH_TIMEOUT_MS);
  } catch (error) {
    // At the limit Windows ends only the process Node started: the Git helpers under it may still finish the
    // push. Nothing is read back and nothing is sent again.
    throw Error(error.timedOut
      ? '已经尝试一次推送：超过十分钟没有结束，已停止等待，远端结果未核实。后台的 Git 可能仍在发送，请稍后核对远端，不自动重试。'
      : unverified);
  }
  try {
    if (git('ls-remote', '--exit-code', '--refs', '--', url, ref) !== oid + '\t' + ref) throw Error();
  } catch {
    throw Error(unverified);
  }
  return '远端已核实 ' + url + ' ' + ref + ' ' + oid;
}

// Both sides by real path, as in the hooks: Node gives the main module its real path, so a start through a
// junction or symlink would otherwise skip main() and exit 0 without a word.
const invokedDirectly = (() => {
  if (!process.argv[1]) return false;
  let a, b;
  try { a = fs.realpathSync(path.resolve(process.argv[1])); b = fs.realpathSync(SELF); } catch { return false; }
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
})();
if (invokedDirectly) {
  try {
    console.log(main());
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
